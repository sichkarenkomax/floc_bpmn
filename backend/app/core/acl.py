"""Роли доступа к диаграмме: owner > editor > commenter > viewer (4.1)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import (
    AccessGroupMember,
    Diagram,
    DiagramAcl,
    Folder,
    FolderGroupAccess,
)

Role = Literal["viewer", "commenter", "editor", "owner"]

ROLES: tuple[Role, ...] = ("viewer", "commenter", "editor", "owner")
_RANK: dict[Role, int] = {role: index for index, role in enumerate(ROLES)}


@dataclass(frozen=True)
class Principal:
    """Текущий пользователь запроса.

    `anonymous` включается только в локальном/тестовом окружении: без входа
    в систему приложение работает как однопользовательское (см. настройки).
    """

    id: str
    email: str | None
    display_name: str
    is_admin: bool = False
    is_anonymous: bool = False
    username: str | None = None
    #: Пароль ещё не задан: разрешены только /auth/me, set-password и logout.
    must_set_password: bool = False
    #: Аватар для присутствия на схеме.
    avatar: str | None = None
    #: Ключ доступа: id ключа. `None` — обычная сессия пользователя.
    token_id: str | None = None
    #: Области ключа: разрешённые инструменты. Пустой кортеж — все.
    token_scopes: tuple[str, ...] | None = None


def token_allows(principal: Principal, tool: str) -> bool:
    """Разрешён ли инструмент для текущего ключа (сессия — всегда да)."""
    if principal.token_scopes is None:
        return True
    if not principal.token_scopes:
        return True
    return tool in principal.token_scopes


def role_allows(actual: Role | None, minimum: Role) -> bool:
    return actual is not None and _RANK[actual] >= _RANK[minimum]


def ensure_role(actual: Role | None, minimum: Role) -> None:
    if not role_allows(actual, minimum):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={
                "code": "Forbidden",
                "message": f"нужна роль не ниже {minimum}",
                "required": minimum,
                "actual": actual,
            },
        )


def _higher(first: Role | None, second: Role | None) -> Role | None:
    if first is None:
        return second
    if second is None:
        return first
    return first if _RANK[first] >= _RANK[second] else second


async def group_folder_roles(session: AsyncSession, principal: Principal) -> dict[str, Role]:
    """Эффективные роли пользователя на папках через группы (4.12).

    Грант на папку наследуется всеми вложенными папками; при нескольких
    грантах побеждает старшая роль. Администратору карта не нужна: он и так
    видит всё, поэтому возвращается пустой словарь.
    """
    if principal.is_admin:
        return {}
    group_ids = list(
        (
            await session.scalars(
                select(AccessGroupMember.group_id).where(AccessGroupMember.user_id == principal.id)
            )
        ).all()
    )
    if not group_ids:
        return {}
    grants = (
        await session.execute(
            select(FolderGroupAccess.folder_id, FolderGroupAccess.role).where(
                FolderGroupAccess.group_id.in_(group_ids)
            )
        )
    ).all()
    direct: dict[str, Role] = {}
    for folder_id, grant_role in grants:
        if grant_role not in _RANK:
            continue
        higher = _higher(direct.get(folder_id), grant_role)
        if higher is not None:
            direct[folder_id] = higher
    if not direct:
        return {}

    folders = (await session.execute(select(Folder.id, Folder.parent_id))).all()
    parents = {folder_id: parent_id for folder_id, parent_id in folders}
    result: dict[str, Role] = {}
    for folder_id in parents:
        current: str | None = folder_id
        effective_role: Role | None = None
        seen: set[str] = set()
        while current is not None and current not in seen:
            seen.add(current)
            effective_role = _higher(effective_role, direct.get(current))
            current = parents.get(current)
        if effective_role is not None:
            result[folder_id] = effective_role
    return result


async def diagram_role(
    session: AsyncSession, diagram: Diagram, principal: Principal
) -> Role | None:
    """Роль пользователя на диаграмме; `None` — доступа нет.

    Локальный анонимный режим — администратор: старые диаграммы без `owner_id`
    остаются доступны, а при первом сохранении владелец проставляется.
    """
    if principal.is_admin:
        return "owner"
    if diagram.owner_id == principal.id:
        return "owner"
    acl = await session.scalar(
        select(DiagramAcl).where(
            DiagramAcl.diagram_id == diagram.id,
            DiagramAcl.user_id == principal.id,
        )
    )
    direct = acl.role if acl is not None and acl.role in _RANK else None
    folder_role: Role | None = None
    if diagram.folder_id:
        roles = await group_folder_roles(session, principal)
        folder_role = roles.get(diagram.folder_id)
    return _higher(direct, folder_role)


async def ensure_diagram_access(
    session: AsyncSession,
    diagram: Diagram,
    principal: Principal,
    minimum: Role,
) -> Role:
    role = await diagram_role(session, diagram, principal)
    ensure_role(role, minimum)
    assert role is not None  # для mypy: ensure_role уже бросил бы исключение
    return role


__all__ = [
    "ROLES",
    "Principal",
    "Role",
    "diagram_role",
    "ensure_diagram_access",
    "ensure_role",
    "group_folder_roles",
    "role_allows",
]
