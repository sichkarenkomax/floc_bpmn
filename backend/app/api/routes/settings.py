"""4.11: общая раскладка панели свойств для команды."""

from __future__ import annotations

from app.api.deps import get_current_user, get_session
from app.core.acl import Principal
from app.db.models import SharedPropertiesLayout, UserPreference
from app.schemas.admin import (
    LayoutField,
    LayoutSection,
    PropertiesLayoutPayload,
    PropertiesLayoutRead,
    UserPreferencesRead,
    UserPreferencesUpdate,
)
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

router = APIRouter(prefix="/settings", tags=["settings"])

DEFAULT_LAYOUT = PropertiesLayoutPayload(
    sections=list(LayoutSection.__args__),  # type: ignore[attr-defined]
    fields=list(LayoutField.__args__),  # type: ignore[attr-defined]
)


@router.get("/properties-layout", response_model=PropertiesLayoutRead)
async def read_layout(session: AsyncSession = Depends(get_session)) -> PropertiesLayoutRead:
    row = await session.get(SharedPropertiesLayout, "default")
    if row is None:
        return PropertiesLayoutRead(layout=DEFAULT_LAYOUT)
    return PropertiesLayoutRead(
        layout=PropertiesLayoutPayload.model_validate(row.payload),
        configured=True,
        updated_at=row.updated_at,
        updated_by=row.updated_by,
    )


@router.put("/properties-layout", response_model=PropertiesLayoutRead)
async def save_layout(
    payload: PropertiesLayoutPayload,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(get_current_user),
) -> PropertiesLayoutRead:
    """Общая раскладка одна для всей команды, поэтому пишет только админ (11)."""
    if not principal.is_admin:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={
                "code": "Forbidden",
                "message": "общую раскладку панели меняет администратор",
            },
        )
    row = await session.get(SharedPropertiesLayout, "default")
    data = payload.model_dump()
    if row is None:
        row = SharedPropertiesLayout(id="default", payload=data, updated_by=principal.id)
        session.add(row)
    else:
        row.payload = data
        row.updated_by = principal.id
    await session.commit()
    await session.refresh(row)
    return PropertiesLayoutRead(
        layout=payload,
        configured=True,
        updated_at=row.updated_at,
        updated_by=row.updated_by,
    )


@router.get("/preferences", response_model=UserPreferencesRead)
async def read_preferences(
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(get_current_user),
) -> UserPreferencesRead:
    """4.18: личные настройки учётной записи (тема, клавиши, вид списка)."""
    row = await session.get(UserPreference, principal.id)
    if row is None:
        return UserPreferencesRead()
    return UserPreferencesRead(values=row.payload, updated_at=row.updated_at)


@router.put("/preferences", response_model=UserPreferencesRead)
async def save_preferences(
    payload: UserPreferencesUpdate,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(get_current_user),
) -> UserPreferencesRead:
    """Заменяет личный набор целиком: клиент присылает полный снимок."""
    row = await session.get(UserPreference, principal.id)
    values = dict(payload.values)
    if row is None:
        row = UserPreference(user_id=principal.id, payload=values)
        session.add(row)
    else:
        row.payload = values
    await session.commit()
    await session.refresh(row)
    return UserPreferencesRead(values=row.payload, updated_at=row.updated_at)


__all__ = ["router"]
