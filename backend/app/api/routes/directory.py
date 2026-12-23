"""Справочник активных пользователей для выбора аккаунта (4.16–4.17).

Email остаётся в ответе как подпись, но действия выполняются по `id`, чтобы
передача прав не зависела от ручного ввода адреса.
"""

from __future__ import annotations

from app.api.deps import get_current_user, get_session
from app.core.acl import Principal
from app.db.models import User
from app.schemas.admin import DirectoryUserRead
from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

router = APIRouter(prefix="/directory", tags=["directory"])


@router.get("/users", response_model=list[DirectoryUserRead])
async def list_directory_users(
    query: str = Query(default="", max_length=320),
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(get_current_user),
) -> list[DirectoryUserRead]:
    """Активные учётные записи; себя из списка владельца исключает клиент."""
    statement = select(User).where(User.is_active.is_(True))
    needle = query.strip().lower()
    if needle:
        statement = statement.where(
            User.display_name.ilike(f"%{needle}%")
            | User.email.ilike(f"%{needle}%")
            | User.username.ilike(f"%{needle}%")
        )
    users = (await session.scalars(statement.order_by(User.display_name, User.email))).all()
    _ = principal
    return [
        DirectoryUserRead(
            id=user.id,
            email=user.email,
            username=user.username,
            display_name=user.display_name,
            position=user.position,
            avatar=user.avatar,
        )
        for user in users
    ]


__all__ = ["router"]
