"""Список включённых модулей и раздача файлов интерфейса модуля."""

from __future__ import annotations

import mimetypes

from app.api.deps import get_current_user, get_session, principal_from_token
from app.core.acl import Principal
from app.core.contracts import ModuleSpec
from app.core.module_manager import frontend_asset_path
from app.core.module_permissions import granted_permission_keys
from app.schemas.module import ModuleInfo, ModulePermissionInfo
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

router = APIRouter(tags=["modules"])
_MAX_ASSET_BYTES = 8 * 1024 * 1024


async def _optional_principal(
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> Principal | None:
    """Список модулей публичен; права считаются, только если вход есть."""
    header = request.headers.get("authorization", "")
    scheme, _, token = header.partition(" ")
    token_value = token.strip() if scheme.lower() == "bearer" else ""
    settings = request.app.state.settings
    if not token_value:
        if settings.auth_allow_anonymous and settings.environment == "test":
            return await get_current_user(request, session)
        return None
    try:
        return await principal_from_token(token_value, settings, session)
    except HTTPException:
        return None


@router.get("/modules", response_model=list[ModuleInfo], summary="Включённые модули")
async def list_modules(
    request: Request,
    session: AsyncSession = Depends(get_session),
    principal: Principal | None = Depends(_optional_principal),
) -> list[ModuleInfo]:
    modules: tuple[ModuleSpec, ...] = getattr(request.app.state, "modules", ())
    result: list[ModuleInfo] = []
    for module in modules:
        declared = [item.key for item in module.permissions]
        granted = (
            await granted_permission_keys(session, principal, module.name, declared)
            if principal is not None
            else set()
        )
        result.append(
            ModuleInfo(
                name=module.name,
                title=module.title,
                version=module.version,
                description=module.description,
                source=module.source,
                permissions=[
                    ModulePermissionInfo(key=item.key, title=item.title)
                    for item in module.permissions
                ],
                granted_permissions=[key for key in declared if key in granted],
                has_frontend=module.frontend_entry is not None,
                frontend_entry=module.frontend_entry,
                icon=module.icon,
            )
        )
    return result


@router.get("/modules/{module_id}/assets/{path:path}", summary="Файл интерфейса модуля")
async def module_asset(module_id: str, path: str, request: Request) -> Response:
    settings = request.app.state.settings
    asset = frontend_asset_path(settings, module_id, path)
    if asset is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "AssetNotFound", "message": "файл модуля не найден"},
        )
    size = asset.stat().st_size
    if size > _MAX_ASSET_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail={"code": "AssetTooLarge", "message": "файл модуля слишком большой"},
        )
    media_type = mimetypes.guess_type(asset.name)[0] or "application/octet-stream"
    return Response(
        content=asset.read_bytes(),
        media_type=media_type,
        headers={"Cache-Control": "no-cache"},
    )
