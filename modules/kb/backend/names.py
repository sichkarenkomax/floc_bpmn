"""Подписи людей и групп из таблиц ядра.

База знаний хранит только идентификаторы: автора версии, автора комментария,
получателя права. Для понятного интерфейса модуль читает ФИО из таблицы
`user_account` и названия групп из `access_group`.
"""

from __future__ import annotations

from app.db.models import AccessGroup, User
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession


async def user_names(session: AsyncSession, ids: list[str] | set[str]) -> dict[str, str]:
    """ФИО по идентификаторам пользователей: `{id: display_name}`."""
    wanted = [item for item in set(ids) if item]
    if not wanted:
        return {}
    rows = (
        await session.execute(
            select(User.id, User.display_name).where(User.id.in_(wanted))
        )
    ).all()
    return {user_id: name for user_id, name in rows if name}


async def group_names(session: AsyncSession, ids: list[str] | set[str]) -> dict[str, str]:
    """Названия групп доступа: `{id: name}`."""
    wanted = [item for item in set(ids) if item]
    if not wanted:
        return {}
    rows = (
        await session.execute(
            select(AccessGroup.id, AccessGroup.name).where(AccessGroup.id.in_(wanted))
        )
    ).all()
    return {group_id: name for group_id, name in rows if name}


async def subject_options(
    session: AsyncSession,
) -> tuple[list[tuple[str, str]], list[tuple[str, str]]]:
    """Списки для выбора получателя права: `(пользователи, группы)`."""
    users = (
        await session.execute(
            select(User.id, User.display_name)
            .where(User.is_active.is_(True))
            .order_by(User.display_name)
        )
    ).all()
    groups = (
        await session.execute(select(AccessGroup.id, AccessGroup.name).order_by(AccessGroup.name))
    ).all()
    return [(item_id, name) for item_id, name in users if name], [
        (item_id, name) for item_id, name in groups if name
    ]


__all__ = ["group_names", "subject_options", "user_names"]
