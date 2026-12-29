"""Права на страницы и папки базы знаний.

Правило задаётся на папку или страницу: пользователь либо группа получает
роль `viewer` (чтение) или `editor` (чтение и правка). Правило папки
наследуется вложенными папками и страницами; побеждает старшая роль.

Если у страницы и её папок правил нет, действуют права модуля: `kb.read`
для чтения и `kb.edit` для правки. Администратор и автор страницы проходят
всегда.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from app.core.contracts import Principal
from app.db.models import AccessGroupMember
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .models import (
    ACL_ROLES,
    ROLE_EDITOR,
    ROLE_VIEWER,
    SUBJECT_GROUP,
    SUBJECT_USER,
    TARGET_FOLDER,
    TARGET_PAGE,
    KbAcl,
    KbFolder,
    KbPage,
)

#: Правило есть, но роли для пользователя нет: объекта не видно.
DENIED = "denied"
#: Правил нет: работают права модуля.
OPEN = "open"

_RANK = {ROLE_VIEWER: 0, ROLE_EDITOR: 1}


async def _my_group_ids(session: AsyncSession, principal: Principal) -> list[str]:
    """Группы доступа пользователя: таблица ядра `access_group_member`."""
    return list(
        (
            await session.scalars(
                select(AccessGroupMember.group_id).where(AccessGroupMember.user_id == principal.id)
            )
        ).all()
    )


@dataclass
class PageAccess:
    """Права текущего пользователя на страницы и папки.

    `role_for` возвращает роль, `DENIED` или `OPEN`.
    """

    roles: dict[str, str] = field(default_factory=dict)

    def role_for(self, page_id: str) -> str:
        return self.roles.get(page_id, OPEN)


def _best(current: str | None, role: str) -> str:
    if role not in _RANK:
        return current or DENIED
    if current is None or current == DENIED:
        return role
    return role if _RANK[role] > _RANK[current] else current


async def load_page_access(session: AsyncSession, principal: Principal) -> PageAccess:
    """Считает права пользователя на все страницы базы знаний."""
    if principal.is_admin:
        return PageAccess()
    subjects = {(SUBJECT_USER, principal.id)}
    for group_id in await _my_group_ids(session, principal):
        subjects.add((SUBJECT_GROUP, group_id))

    folders = (await session.execute(select(KbFolder.id, KbFolder.parent_id))).all()
    parents = {folder_id: parent_id for folder_id, parent_id in folders}

    rules = list((await session.scalars(select(KbAcl))).all())
    folder_rules: dict[str, list[KbAcl]] = {}
    page_rules: dict[str, list[KbAcl]] = {}
    for rule in rules:
        bucket = folder_rules if rule.target_type == TARGET_FOLDER else page_rules
        bucket.setdefault(rule.target_id, []).append(rule)

    if not folder_rules and not page_rules:
        return PageAccess()

    pages = (await session.execute(select(KbPage.id, KbPage.folder_id, KbPage.created_by))).all()
    roles: dict[str, str] = {}
    for page_id, folder_id, created_by in pages:
        chain_rules: list[KbAcl] = list(page_rules.get(page_id, ()))
        current = folder_id
        seen: set[str] = set()
        while current is not None and current not in seen:
            seen.add(current)
            chain_rules.extend(folder_rules.get(current, ()))
            current = parents.get(current)
        if not chain_rules:
            continue
        if created_by == principal.id or principal.is_anonymous:
            roles[page_id] = ROLE_EDITOR
            continue
        role: str | None = None
        for rule in chain_rules:
            if rule.role not in _RANK:
                continue
            if (rule.subject_type, rule.subject_id) in subjects:
                role = _best(role, rule.role)
        roles[page_id] = role or DENIED
    return PageAccess(roles=roles)


def can_read(access: PageAccess, page_id: str) -> bool:
    return access.role_for(page_id) != DENIED


def can_edit(access: PageAccess, page_id: str) -> bool:
    return access.role_for(page_id) in (OPEN, ROLE_EDITOR)


def can_manage(access: PageAccess, page_id: str) -> bool:
    """Права задаёт тот, кто может править страницу."""
    return can_edit(access, page_id)


async def folder_role(session: AsyncSession, principal: Principal, folder: KbFolder) -> str:
    """Роль пользователя на папке: `viewer`, `editor`, `open` или `denied`."""
    if principal.is_admin or principal.is_anonymous:
        return OPEN
    subjects = {(SUBJECT_USER, principal.id)}
    for group_id in await _my_group_ids(session, principal):
        subjects.add((SUBJECT_GROUP, group_id))
    folder_ids: set[str] = set()
    current: str | None = folder.id
    parents = dict((await session.execute(select(KbFolder.id, KbFolder.parent_id))).all())
    while current is not None and current not in folder_ids:
        folder_ids.add(current)
        current = parents.get(current)
    rules = (
        await session.scalars(
            select(KbAcl).where(KbAcl.target_type == TARGET_FOLDER, KbAcl.target_id.in_(folder_ids))
        )
    ).all()
    if not rules:
        return OPEN
    role: str | None = None
    for rule in rules:
        if (rule.subject_type, rule.subject_id) in subjects:
            role = _best(role, rule.role)
    return role or DENIED


__all__ = [
    "ACL_ROLES",
    "DENIED",
    "OPEN",
    "PageAccess",
    "ROLE_EDITOR",
    "ROLE_VIEWER",
    "TARGET_FOLDER",
    "TARGET_PAGE",
    "SUBJECT_GROUP",
    "SUBJECT_USER",
    "can_edit",
    "can_manage",
    "can_read",
    "folder_role",
    "load_page_access",
]
