"""Админка модулей: каталог GitHub, установка, включение и удаление.

Файлы модуля пишутся в `MODULES_DIR` (постоянная папка установки). Установка,
включение, выключение, обновление и удаление сразу применяются в работающем
backend: роуты модулей заменяются через `sync_installed_modules`.
"""

from __future__ import annotations

import asyncio
import urllib.error
from collections.abc import AsyncIterator
from contextlib import suppress
from datetime import UTC, datetime
from typing import Literal

from app.api.deps import get_session
from app.api.routes.admin import require_admin
from app.api.routes.maintenance import _updater_configured, _updater_request
from app.core.acl import Principal
from app.core.config import Settings, get_settings
from app.core.contracts import ModuleSpec
from app.core.module_manager import (
    InstalledModule,
    ModuleInstallError,
    fetch_catalog,
    find_installed,
    install_from_catalog,
    list_installed,
    remove_module,
    set_enabled,
)
from app.core.module_manifest import ModulePermissionSpec, version_tuple
from app.core.module_permissions import SUBJECT_GROUP, SUBJECT_USER
from app.core.module_runtime import sync_installed_modules
from app.db.models import AccessGroup, ModuleInstallation, ModulePermissionGrant, User
from app.migrate import downgrade_module_migrations, module_migration_state
from app.schemas.module import (
    ModuleActionResult,
    ModuleAdminItem,
    ModuleAdminList,
    ModuleInstallRequest,
    ModulePermissionAccess,
    ModulePermissionGrantRequest,
    ModulePermissionInfo,
    ModulePermissionList,
    ModulePermissionSubjectInfo,
    ModuleRestartResult,
    ModuleUninstallRequest,
)
from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import bindparam, inspect, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

router = APIRouter(
    prefix="/admin/modules",
    tags=["modules-admin"],
    dependencies=[Depends(require_admin)],
)

#: 8: операции, меняющие файлы модулей, маршруты и таблицы, идут по одной.
_OPERATIONS_LOCK = asyncio.Lock()


def _permissions_info(permissions: list[ModulePermissionSpec]) -> list[ModulePermissionInfo]:
    return [ModulePermissionInfo(key=item.key, title=item.title) for item in permissions]


def _installed_item(item: InstalledModule, app_version: str) -> ModuleAdminItem:
    manifest = item.manifest
    return ModuleAdminItem(
        id=manifest.id,
        name=manifest.name,
        version=manifest.version,
        description=manifest.description,
        permissions=_permissions_info(manifest.permissions),
        min_core_version=manifest.min_core_version,
        installed=True,
        installed_version=manifest.version,
        installed_enabled=item.enabled,
        update_available=False,
        compatible=manifest.compatible_with(app_version),
        has_frontend=manifest.frontend_entry is not None,
        source=item.source,
        checksum=item.checksum,
        installed_at=item.installed_at,
    )


def _upgrade_or_stamp(settings: Settings, item: InstalledModule) -> None:
    """Применяет миграции модуля; если таблицы уже есть — только помечает их."""
    from app.migrate import apply_migrations, stamp_core_migrations, stamp_module_migrations

    for attempt in range(3):
        try:
            apply_migrations(settings)
            return
        except Exception as exc:
            last = exc
            if "already exists" not in str(exc).lower() or attempt == 2:
                raise
            if attempt == 0:
                stamped = stamp_module_migrations(settings, item.manifest.id)
            else:
                stamped = stamp_core_migrations(settings)
            if not stamped:
                raise
    raise last


async def _apply_module_migrations(settings: Settings, item: InstalledModule) -> None:
    """Применяет миграции модуля, если они есть, без перезапуска backend."""
    if item.manifest.migrations is None:
        return

    try:
        await asyncio.to_thread(_upgrade_or_stamp, settings, item)
    except Exception as exc:  # ошибка схемы БД должна быть видна администратору
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail={
                "code": "MigrationFailed",
                "message": f"модуль установлен, но миграции не применились: {exc}",
            },
        ) from exc


def _has_version_table(sync_session: Session) -> bool:
    return inspect(sync_session.get_bind()).has_table("alembic_version")


async def _detach_module_migrations(
    session: AsyncSession,
    settings: Settings,
    module_id: str,
) -> None:
    """Убирает ревизии модуля из `alembic_version`; таблицы модуля остаются.

    Иначе `alembic upgrade heads` на старте backend не найдёт файлы ревизий и
    API перестанет подниматься после удаления модуля.
    """
    revisions, parent = await asyncio.to_thread(module_migration_state, settings, module_id)
    if not revisions:
        return
    if not await session.run_sync(_has_version_table):
        return
    rows = set((await session.execute(text("select version_num from alembic_version"))).scalars())
    if not rows & set(revisions):
        return
    remaining = rows - set(revisions)
    if not remaining and parent is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "MigrationDetached",
                "message": "у модуля своя ветка миграций; удалите его вместе с данными",
            },
        )
    await session.execute(
        text("delete from alembic_version where version_num in :revs").bindparams(
            bindparam("revs", expanding=True)
        ),
        {"revs": list(revisions)},
    )
    if not remaining and parent is not None:
        await session.execute(
            text("insert into alembic_version (version_num) values (:rev)"),
            {"rev": parent},
        )
    await session.commit()


async def _drop_module_data(settings: Settings, module_id: str) -> None:
    """Откатывает миграции модуля: таблицы модуля и их данные удаляются."""
    try:
        await asyncio.to_thread(downgrade_module_migrations, settings, module_id)
    except Exception as exc:  # ошибка схемы БД не должна ломать старт backend
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail={
                "code": "MigrationFailed",
                "message": f"не удалось откатить миграции модуля: {exc}",
            },
        ) from exc


def _error(exc: ModuleInstallError) -> HTTPException:
    if exc.code == "ModuleNotInstalled":
        code = status.HTTP_404_NOT_FOUND
    elif exc.code == "DownloadFailed":
        code = status.HTTP_502_BAD_GATEWAY
    else:
        code = status.HTTP_400_BAD_REQUEST
    return HTTPException(status_code=code, detail={"code": exc.code, "message": str(exc)})


async def _sync_db(session: AsyncSession, item: InstalledModule) -> None:
    now = datetime.now(UTC)
    row = await session.get(ModuleInstallation, item.manifest.id)
    if row is None:
        row = ModuleInstallation(
            module_id=item.manifest.id,
            version=item.manifest.version,
            enabled=item.enabled,
            source=item.source,
            checksum=item.checksum,
            installed_at=now,
            updated_at=now,
        )
        session.add(row)
    else:
        row.version = item.manifest.version
        row.enabled = item.enabled
        row.source = item.source
        row.checksum = item.checksum
        row.updated_at = now
    await session.commit()


@router.post(
    "/restart",
    response_model=ModuleRestartResult,
    summary="Перезапустить backend после установки модуля",
)
async def restart_backend(settings: Settings = Depends(get_settings)) -> ModuleRestartResult:
    if not _updater_configured(settings):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "code": "RestartUnavailable",
                "message": (
                    "перезапуск из интерфейса доступен только в production-профиле "
                    "с сервисом updater"
                ),
            },
        )
    try:
        payload = await asyncio.to_thread(_updater_request, settings, "POST", "/restart", {})
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail={"code": "RestartFailed", "message": f"не удалось перезапустить backend: {exc}"},
        ) from exc
    return ModuleRestartResult(restarting=bool(payload.get("restarting", True)))


@router.get("", response_model=ModuleAdminList, summary="Модули: установленные и доступные")
async def admin_modules(
    refresh: bool = False,
    settings: Settings = Depends(get_settings),
) -> ModuleAdminList:
    catalog, catalog_error = await asyncio.to_thread(fetch_catalog, settings, refresh=refresh)
    installed = {item.manifest.id: item for item in list_installed(settings)}
    items: list[ModuleAdminItem] = []
    seen: set[str] = set()
    for entry in catalog.modules if catalog is not None else []:
        current = installed.get(entry.id)
        seen.add(entry.id)
        update_available = current is not None and version_tuple(entry.version) > version_tuple(
            current.manifest.version
        )
        items.append(
            ModuleAdminItem(
                id=entry.id,
                name=entry.name,
                version=entry.version,
                description=entry.description,
                permissions=_permissions_info(entry.permissions),
                min_core_version=entry.min_core_version,
                installed=current is not None,
                installed_version=current.manifest.version if current else None,
                installed_enabled=current.enabled if current else False,
                update_available=update_available,
                compatible=not entry.min_core_version
                or version_tuple(settings.app_version) >= version_tuple(entry.min_core_version),
                has_frontend=entry.frontend_entry is not None,
                source="catalog",
                checksum=current.checksum if current else entry.sha256,
                installed_at=current.installed_at if current else None,
            )
        )
    for module_id, current in installed.items():
        if module_id in seen:
            continue
        items.append(_installed_item(current, settings.app_version))
    return ModuleAdminList(
        items=items,
        catalog_checked=catalog is not None,
        catalog_error=catalog_error,
    )


async def _serialize_module_operation() -> AsyncIterator[None]:
    """8: установка, включение и удаление идут строго по очереди.

    Блокировка живёт в процессе. При нескольких воркерах нужна внешняя
    блокировка (Redis/БД): сейчас это ограничение описано в документации.
    """
    async with _OPERATIONS_LOCK:
        yield


@router.post(
    "/{module_id}/install",
    response_model=ModuleActionResult,
    summary="Установить модуль из каталога",
    dependencies=[Depends(_serialize_module_operation)],
)
async def install_module(
    module_id: str,
    request: Request,
    payload: ModuleInstallRequest | None = None,
    settings: Settings = Depends(get_settings),
    session: AsyncSession = Depends(get_session),
) -> ModuleActionResult:
    catalog, catalog_error = await asyncio.to_thread(fetch_catalog, settings, refresh=True)
    if catalog is None:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail={
                "code": "CatalogUnavailable",
                "message": catalog_error or "каталог модулей недоступен",
            },
        )
    entry = next((item for item in catalog.modules if item.id == module_id), None)
    if entry is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={
                "code": "ModuleNotFound",
                "message": f"модуль {module_id} не найден в каталоге",
            },
        )
    expected = payload.version if payload is not None else None
    if expected and expected != entry.version:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={
                "code": "VersionMismatch",
                "message": f"в каталоге версия {entry.version}, запрошена {expected}",
            },
        )
    try:
        installed = await asyncio.to_thread(
            install_from_catalog, settings, entry, expected_version=expected
        )
    except ModuleInstallError as exc:
        raise _error(exc) from exc
    try:
        await _sync_db(session, installed)
        await _apply_module_migrations(settings, installed)
    except Exception as exc:  # 8: неудачная миграция не оставляет модуль установленным
        with suppress(Exception):
            await asyncio.to_thread(remove_module, settings, module_id)
        with suppress(Exception):
            row = await session.get(ModuleInstallation, module_id)
            if row is not None:
                await session.delete(row)
                await session.commit()
        sync_installed_modules(request.app)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail={
                "code": "ModuleInstallFailed",
                "message": f"установка модуля {module_id} отменена: миграции не применились",
            },
        ) from exc
    sync_installed_modules(request.app)
    return ModuleActionResult(
        module_id=installed.manifest.id,
        version=installed.manifest.version,
        installed=True,
        enabled=installed.enabled,
        restart_required=False,
    )


@router.post(
    "/{module_id}/enable",
    response_model=ModuleActionResult,
    summary="Включить модуль",
    dependencies=[Depends(_serialize_module_operation)],
)
async def enable_module(
    module_id: str,
    request: Request,
    settings: Settings = Depends(get_settings),
    session: AsyncSession = Depends(get_session),
) -> ModuleActionResult:
    try:
        installed = set_enabled(settings, module_id, True)
    except ModuleInstallError as exc:
        raise _error(exc) from exc
    await _sync_db(session, installed)
    await _apply_module_migrations(settings, installed)
    sync_installed_modules(request.app)
    return ModuleActionResult(
        module_id=module_id,
        version=installed.manifest.version,
        installed=True,
        enabled=True,
        restart_required=False,
    )


@router.post(
    "/{module_id}/disable",
    response_model=ModuleActionResult,
    summary="Выключить модуль",
    dependencies=[Depends(_serialize_module_operation)],
)
async def disable_module(
    module_id: str,
    request: Request,
    settings: Settings = Depends(get_settings),
    session: AsyncSession = Depends(get_session),
) -> ModuleActionResult:
    try:
        installed = set_enabled(settings, module_id, False)
    except ModuleInstallError as exc:
        raise _error(exc) from exc
    await _sync_db(session, installed)
    sync_installed_modules(request.app)
    return ModuleActionResult(
        module_id=module_id,
        version=installed.manifest.version,
        installed=True,
        enabled=False,
        restart_required=False,
    )


@router.post(
    "/{module_id}/uninstall",
    response_model=ModuleActionResult,
    summary="Удалить модуль (код; данные — по выбору: drop_data)",
    dependencies=[Depends(_serialize_module_operation)],
)
async def uninstall_module(
    module_id: str,
    request: Request,
    payload: ModuleUninstallRequest | None = None,
    settings: Settings = Depends(get_settings),
    session: AsyncSession = Depends(get_session),
) -> ModuleActionResult:
    if find_installed(settings, module_id) is None:
        _raise_not_installed(module_id)
    if payload is not None and payload.drop_data:
        await _drop_module_data(settings, module_id)
    else:
        await _detach_module_migrations(session, settings, module_id)
    try:
        remove_module(settings, module_id)
    except ModuleInstallError as exc:
        raise _error(exc) from exc
    row = await session.get(ModuleInstallation, module_id)
    if row is not None:
        await session.delete(row)
        await session.commit()
    sync_installed_modules(request.app)
    return ModuleActionResult(
        module_id=module_id,
        installed=False,
        enabled=False,
        restart_required=False,
    )


def _raise_not_installed(module_id: str) -> None:
    raise _error(ModuleInstallError(f"модуль {module_id} не установлен", "ModuleNotInstalled"))


def _module_permission_defs(
    request: Request,
    settings: Settings,
    module_id: str,
) -> tuple[str, list[tuple[str, str]]]:
    """Название модуля и объявленные права: из загруженного или с сервера."""
    modules: tuple[ModuleSpec, ...] = getattr(request.app.state, "modules", ())
    for module in modules:
        if module.name == module_id:
            return module.title, [(item.key, item.title) for item in module.permissions]
    installed = find_installed(settings, module_id)
    if installed is not None:
        return installed.manifest.name, [
            (item.key, item.title) for item in installed.manifest.permissions
        ]
    raise HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail={"code": "ModuleNotFound", "message": f"модуль {module_id} не найден"},
    )


def _user_label(user: User) -> str:
    return user.display_name or user.username or user.email or user.id


def _user_detail(user: User) -> str:
    if user.email:
        return user.email
    if user.username:
        return user.username
    return ""


async def _permission_list(
    session: AsyncSession,
    module_id: str,
    module_title: str,
    defs: list[tuple[str, str]],
) -> ModulePermissionList:
    rows = list(
        (
            await session.scalars(
                select(ModulePermissionGrant).where(ModulePermissionGrant.module_id == module_id)
            )
        ).all()
    )
    user_ids = {row.subject_id for row in rows if row.subject_type == SUBJECT_USER}
    group_ids = {row.subject_id for row in rows if row.subject_type == SUBJECT_GROUP}
    users: dict[str, User] = {}
    if user_ids:
        found_users = await session.scalars(select(User).where(User.id.in_(user_ids)))
        users = {user.id: user for user in found_users}
    groups: dict[str, AccessGroup] = {}
    if group_ids:
        found_groups = await session.scalars(
            select(AccessGroup).where(AccessGroup.id.in_(group_ids))
        )
        groups = {group.id: group for group in found_groups}
    result: list[ModulePermissionAccess] = []
    for key, title in defs:
        key_rows = [row for row in rows if row.permission_key == key]
        grant_users = sorted(
            (
                ModulePermissionSubjectInfo(
                    id=row.subject_id,
                    label=_user_label(users[row.subject_id]),
                    detail=_user_detail(users[row.subject_id]),
                )
                for row in key_rows
                if row.subject_type == SUBJECT_USER and row.subject_id in users
            ),
            key=lambda item: (item.label.lower(), item.detail.lower()),
        )
        grant_groups = sorted(
            (
                ModulePermissionSubjectInfo(
                    id=row.subject_id,
                    label=groups[row.subject_id].name,
                )
                for row in key_rows
                if row.subject_type == SUBJECT_GROUP and row.subject_id in groups
            ),
            key=lambda item: item.label.lower(),
        )
        result.append(
            ModulePermissionAccess(
                key=key,
                title=title,
                users=grant_users,
                groups=grant_groups,
            )
        )
    return ModulePermissionList(
        module_id=module_id,
        module_title=module_title,
        permissions=result,
    )


@router.get(
    "/{module_id}/permissions",
    response_model=ModulePermissionList,
    summary="Права модуля и выданные доступы",
)
async def module_permissions(
    module_id: str,
    request: Request,
    settings: Settings = Depends(get_settings),
    session: AsyncSession = Depends(get_session),
) -> ModulePermissionList:
    title, defs = _module_permission_defs(request, settings, module_id)
    return await _permission_list(session, module_id, title, defs)


@router.post(
    "/{module_id}/permissions/{permission_key}/grants",
    response_model=ModulePermissionList,
    summary="Выдать право модуля пользователю или группе",
)
async def grant_module_permission(
    module_id: str,
    permission_key: str,
    payload: ModulePermissionGrantRequest,
    request: Request,
    settings: Settings = Depends(get_settings),
    session: AsyncSession = Depends(get_session),
    admin: Principal = Depends(require_admin),
) -> ModulePermissionList:
    title, defs = _module_permission_defs(request, settings, module_id)
    if permission_key not in {key for key, _ in defs}:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={
                "code": "UnknownPermission",
                "message": f"модуль {module_id} не объявляет право {permission_key}",
            },
        )
    if payload.subject_type == SUBJECT_USER:
        user = await session.get(User, payload.subject_id)
        if user is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail={"code": "SubjectNotFound", "message": "пользователь не найден"},
            )
    else:
        group = await session.get(AccessGroup, payload.subject_id)
        if group is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail={"code": "SubjectNotFound", "message": "группа не найдена"},
            )
    existing = await session.scalar(
        select(ModulePermissionGrant.id).where(
            ModulePermissionGrant.module_id == module_id,
            ModulePermissionGrant.permission_key == permission_key,
            ModulePermissionGrant.subject_type == payload.subject_type,
            ModulePermissionGrant.subject_id == payload.subject_id,
        )
    )
    if existing is None:
        session.add(
            ModulePermissionGrant(
                module_id=module_id,
                permission_key=permission_key,
                subject_type=payload.subject_type,
                subject_id=payload.subject_id,
                granted_by=admin.id,
            )
        )
        await session.commit()
    return await _permission_list(session, module_id, title, defs)


@router.delete(
    "/{module_id}/permissions/{permission_key}/grants/{subject_type}/{subject_id}",
    response_model=ModulePermissionList,
    summary="Отозвать право модуля",
)
async def revoke_module_permission(
    module_id: str,
    permission_key: str,
    subject_type: Literal["user", "group"],
    subject_id: str,
    request: Request,
    settings: Settings = Depends(get_settings),
    session: AsyncSession = Depends(get_session),
) -> ModulePermissionList:
    title, defs = _module_permission_defs(request, settings, module_id)
    if permission_key not in {key for key, _ in defs}:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={
                "code": "UnknownPermission",
                "message": f"модуль {module_id} не объявляет право {permission_key}",
            },
        )
    row = await session.scalar(
        select(ModulePermissionGrant).where(
            ModulePermissionGrant.module_id == module_id,
            ModulePermissionGrant.permission_key == permission_key,
            ModulePermissionGrant.subject_type == subject_type,
            ModulePermissionGrant.subject_id == subject_id,
        )
    )
    if row is not None:
        await session.delete(row)
        await session.commit()
    return await _permission_list(session, module_id, title, defs)
