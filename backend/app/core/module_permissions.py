"""Общий слой прав внешних модулей (этап 2).

Права объявляются в паспорте модуля (`module.json`). Администратор выдаёт
право пользователю или группе доступа (4.12). Администратор имеет все права
включённых модулей без отдельной выдачи. Вложенность групп не наследует права:
учитывается прямое членство в группе.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Iterable

from fastapi import Depends, HTTPException, Request, status
from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import ColumnElement

from app.api.deps import get_current_user, get_session
from app.core.acl import Principal
from app.db.models import AccessGroupMember, ModulePermissionGrant

SUBJECT_USER = "user"
SUBJECT_GROUP = "group"


def _subject_filter(principal: Principal) -> ColumnElement[bool]:
    group_ids = select(AccessGroupMember.group_id).where(AccessGroupMember.user_id == principal.id)
    return or_(
        and_(
            ModulePermissionGrant.subject_type == SUBJECT_USER,
            ModulePermissionGrant.subject_id == principal.id,
        ),
        and_(
            ModulePermissionGrant.subject_type == SUBJECT_GROUP,
            ModulePermissionGrant.subject_id.in_(group_ids),
        ),
    )


async def granted_permission_keys(
    session: AsyncSession,
    principal: Principal,
    module_id: str,
    declared_keys: Iterable[str],
) -> set[str]:
    """Права модуля, доступные пользователю (с учётом групп)."""
    declared = set(declared_keys)
    if not declared:
        return set()
    if principal.is_admin:
        return declared
    rows = await session.scalars(
        select(ModulePermissionGrant.permission_key).where(
            ModulePermissionGrant.module_id == module_id,
            _subject_filter(principal),
        )
    )
    return declared.intersection(rows.all())


async def has_module_permission(
    session: AsyncSession,
    principal: Principal,
    module_id: str,
    permission_key: str,
) -> bool:
    """Есть ли у пользователя конкретное право модуля."""
    allowed = await granted_permission_keys(session, principal, module_id, (permission_key,))
    return permission_key in allowed


def require_module_permission(
    module_id: str,
    permission_key: str,
) -> Callable[..., Awaitable[Principal]]:
    """Зависимость FastAPI для роутов модуля.

    Пример для backend-модуля::

        @router.get("/pages", dependencies=[
            Depends(require_module_permission("kb", "kb.read"))
        ])
        async def list_pages(): ...

    Администратор проходит проверку всегда. Обычному пользователю нужно
    право, выданное лично или его группе доступа.
    """

    async def dependency(
        request: Request,
        session: AsyncSession = Depends(get_session),
        principal: Principal = Depends(get_current_user),
    ) -> Principal:
        modules = getattr(request.app.state, "modules", ())
        spec = next((item for item in modules if item.name == module_id), None)
        if spec is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail={
                    "code": "ModuleNotEnabled",
                    "message": f"модуль {module_id} не включён",
                },
            )
        declared = {item.key for item in spec.permissions}
        if permission_key not in declared or not await has_module_permission(
            session, principal, module_id, permission_key
        ):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail={
                    "code": "ModulePermissionDenied",
                    "message": f"нужно право модуля {permission_key}",
                    "module_id": module_id,
                    "permission": permission_key,
                },
            )
        return principal

    return dependency


__all__ = [
    "SUBJECT_GROUP",
    "SUBJECT_USER",
    "granted_permission_keys",
    "has_module_permission",
    "require_module_permission",
]
