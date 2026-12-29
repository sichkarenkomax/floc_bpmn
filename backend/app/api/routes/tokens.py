"""Ключи доступа внешних клиентов (MCP): список, выпуск и отзыв.

Ключ виден клиенту один раз — в ответе на создание. Дальше хранится только
SHA-256. Области (`scopes`) ограничивают набор MCP-инструментов: пустой
список означает «все инструменты, доступные пользователю».
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from app.api.deps import get_current_user, get_session
from app.core.acl import Principal
from app.core.module_permissions import granted_permission_keys
from app.core.security import new_api_token, token_hash
from app.db.models import ApiToken
from app.schemas.token import ApiTokenCreate, ApiTokenCreated, ApiTokenRead
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

router = APIRouter(prefix="/tokens", tags=["tokens"])

#: Максимальный срок жизни ключа.
MAX_TTL_DAYS = 365
_PREFIX_LEN = 12


def _as_utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)


def _read(row: ApiToken) -> ApiTokenRead:
    return ApiTokenRead(
        id=row.id,
        name=row.name,
        prefix=row.token_prefix,
        scopes=list(row.scopes or []),
        created_at=row.created_at,
        expires_at=_as_utc(row.expires_at),
        last_used_at=_as_utc(row.last_used_at),
    )


async def _available_scopes(session: AsyncSession, principal: Principal) -> set[str]:
    """Инструменты, которые пользователь может разрешить ключу."""
    from app.core.mcp_tools import all_tools

    allowed: set[str] = set()
    for tool in all_tools():
        if tool.permission and not await granted_permission_keys(
            session, principal, tool.module_id, (tool.permission,)
        ):
            continue
        allowed.add(tool.name)
    return allowed


@router.get("", response_model=list[ApiTokenRead], summary="Мои ключи доступа")
async def list_tokens(
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(get_current_user),
) -> list[ApiTokenRead]:
    rows = await session.scalars(
        select(ApiToken)
        .where(ApiToken.user_id == principal.id)
        .order_by(ApiToken.created_at.desc())
    )
    return [_read(row) for row in rows.all()]


@router.post(
    "",
    response_model=ApiTokenCreated,
    status_code=status.HTTP_201_CREATED,
    summary="Выпустить ключ доступа",
)
async def create_token(
    payload: ApiTokenCreate,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(get_current_user),
) -> ApiTokenCreated:
    name = payload.name.strip()
    if not name:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail={"code": "InvalidName", "message": "нужно название ключа"},
        )
    scopes = sorted({item.strip() for item in payload.scopes if item.strip()})
    allowed = await _available_scopes(session, principal)
    unknown = [scope for scope in scopes if scope not in allowed]
    if unknown:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={
                "code": "ScopeNotAllowed",
                "message": "нет доступа к инструментам: " + ", ".join(unknown),
                "scopes": unknown,
            },
        )
    ttl_days = payload.ttl_days
    expires_at = datetime.now(UTC) + timedelta(days=ttl_days) if ttl_days else None
    token = new_api_token()
    row = ApiToken(
        user_id=principal.id,
        name=name[:120],
        token_hash=token_hash(token),
        token_prefix=token[:_PREFIX_LEN],
        scopes=scopes,
        expires_at=expires_at,
    )
    session.add(row)
    await session.commit()
    await session.refresh(row)
    return ApiTokenCreated(**_read(row).model_dump(), token=token)


@router.delete("/{token_id}", summary="Отозвать ключ")
async def delete_token(
    token_id: str,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(get_current_user),
) -> dict[str, str]:
    row = await session.get(ApiToken, token_id)
    if row is None or row.user_id != principal.id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "TokenNotFound", "message": "ключ не найден"},
        )
    await session.delete(row)
    await session.commit()
    return {"id": token_id}


__all__ = ["MAX_TTL_DAYS", "router"]
