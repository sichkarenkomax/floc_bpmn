"""Контракты ядра для прикладных модулей (ADR-006).

Модуль видит только этот файл: базовый класс моделей, зависимость сессии и
описание самого модуля. Внутренности ядра (`app.bpmn`, `app.simulation`,
`app.api.routes`) остаются закрытыми, чтобы включение и выключение модуля
не задевало редактор и его данные.
"""

from __future__ import annotations

from dataclasses import dataclass

from fastapi import APIRouter
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_session
from app.core.acl import Principal
from app.core.module_permissions import (
    granted_permission_keys,
    has_module_permission,
    require_module_permission,
)
from app.core.notations import NotationSpec
from app.db.base import Base
from app.db.models import AccessGroupMember, Notification

__all__ = [
    "Base",
    "ModulePermission",
    "ModuleSpec",
    "NotationSpec",
    "NotificationRef",
    "Principal",
    "get_session",
    "granted_permission_keys",
    "group_ids",
    "has_module_permission",
    "notify",
    "require_module_permission",
]


@dataclass(frozen=True)
class ModulePermission:
    """Право модуля из его паспорта (`module.json`)."""

    key: str
    title: str


@dataclass(frozen=True)
class ModuleSpec:
    """Паспорт модуля: имя, префикс таблиц и router для сборки приложения.

    `notations` позволяет модулю объявить свою нотацию (5.6.1), не трогая ядро.
    """

    name: str
    title: str
    table_prefix: str
    router: APIRouter
    notations: tuple[NotationSpec, ...] = ()
    version: str = ""
    description: str = ""
    permissions: tuple[ModulePermission, ...] = ()
    source: str = "builtin"
    frontend_entry: str | None = None
    checksum: str = ""
    icon: str | None = None


@dataclass(frozen=True)
class NotificationRef:
    id: str
    created: bool


async def group_ids(session: AsyncSession, principal: Principal) -> list[str]:
    """Группы доступа пользователя: модуль учитывает их в своих правилах."""
    rows = await session.scalars(
        select(AccessGroupMember.group_id).where(AccessGroupMember.user_id == principal.id)
    )
    return list(rows.all())


async def notify(
    session: AsyncSession,
    *,
    user_id: str,
    module: str,
    title: str,
    body: str = "",
    url: str | None = None,
    object_type: str | None = None,
    object_id: str | None = None,
    dedupe_key: str | None = None,
    kind: str = "module",
) -> NotificationRef:
    """Создаёт уведомление модуля в общем центре.

    `dedupe_key` делает вызов идемпотентным: повторное событие с тем же ключом
    не создаёт вторую строку. Коммит делает вызывающий модуль; функция только
    `flush`, чтобы вернуть id.
    """
    if dedupe_key:
        existing = await session.scalar(
            select(Notification).where(
                Notification.user_id == user_id,
                Notification.dedupe_key == dedupe_key,
            )
        )
        if existing is not None:
            return NotificationRef(id=existing.id, created=False)
    row = Notification(
        user_id=user_id,
        module=module,
        kind=kind,
        title=title,
        body=body,
        url=url,
        object_type=object_type,
        object_id=object_id,
        dedupe_key=dedupe_key,
    )
    session.add(row)
    await session.flush()
    return NotificationRef(id=row.id, created=True)
