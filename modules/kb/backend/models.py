"""Таблицы модуля «База знаний» (префикс kb_).

Пользователи и диаграммы живут в ядре: модуль хранит только их id.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from app.core.contracts import Base
from sqlalchemy import DateTime, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

#: Статусы версии страницы: новая, в разработке, на согласовании, действующая.
NEW = "new"
DRAFT = "draft"
REVIEW = "review"
ACTIVE = "active"
VERSION_STATUSES: tuple[str, ...] = (NEW, DRAFT, REVIEW, ACTIVE)

#: Роли доступа к странице или папке.
ROLE_VIEWER = "viewer"
ROLE_EDITOR = "editor"
ACL_ROLES: tuple[str, ...] = (ROLE_VIEWER, ROLE_EDITOR)

#: Типы объекта с правами и виды субъекта.
TARGET_FOLDER = "folder"
TARGET_PAGE = "page"
SUBJECT_USER = "user"
SUBJECT_GROUP = "group"


def _uuid() -> str:
    return str(uuid.uuid4())


def _now() -> datetime:
    return datetime.now(UTC)


class KbSpace(Base):
    """Пространство страниц базы знаний."""

    __tablename__ = "kb_space"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    name: Mapped[str] = mapped_column(String(255), unique=True)
    description: Mapped[str] = mapped_column(Text, default="")
    created_by: Mapped[str | None] = mapped_column(String(36), default=None)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now
    )


class KbFolder(Base):
    """Папка внутри пространства; вложенность через `parent_id`."""

    __tablename__ = "kb_folder"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    space_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("kb_space.id", ondelete="CASCADE"), index=True
    )
    parent_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("kb_folder.id", ondelete="SET NULL"), default=None, index=True
    )
    name: Mapped[str] = mapped_column(String(255))
    created_by: Mapped[str | None] = mapped_column(String(36), default=None)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now
    )


class KbPage(Base):
    """Страница базы знаний.

    `active_version` — номер действующей версии: её видят читатели. Номер
    растёт только при публикации редакции, поэтому счётчик считает лишь
    действующие версии. `version` хранит тот же номер для совместимости.
    `content_md` — рабочая копия (последняя правка).
    """

    __tablename__ = "kb_page"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    space_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("kb_space.id", ondelete="CASCADE"), index=True
    )
    folder_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("kb_folder.id", ondelete="SET NULL"), default=None, index=True
    )
    title: Mapped[str] = mapped_column(String(255))
    content_md: Mapped[str] = mapped_column(Text, default="")
    version: Mapped[int] = mapped_column(Integer, default=1)
    active_version: Mapped[int] = mapped_column(Integer, default=1)
    created_by: Mapped[str | None] = mapped_column(String(36), default=None)
    updated_by: Mapped[str | None] = mapped_column(String(36), default=None)
    #: Ответственный за страницу: назначается из числа пользователей.
    owner_id: Mapped[str | None] = mapped_column(String(36), default=None)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now
    )


class KbPageVersion(Base):
    """Сохранённая версия страницы (история правок).

    `version` — номер действующей версии, к которой относится правка.
    `revision` — номер редакции: 0 у самой действующей версии, 1, 2, … у
    промежуточных. Метка версии: `1` или `1.2`.
    """

    __tablename__ = "kb_page_version"
    __table_args__ = (
        UniqueConstraint("page_id", "version", "revision", name="uq_kb_page_version"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    page_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("kb_page.id", ondelete="CASCADE"), index=True
    )
    version: Mapped[int] = mapped_column(Integer)
    #: Номер редакции внутри действующей версии: 0 — сама версия, дальше 1, 2, …
    revision: Mapped[int] = mapped_column(Integer, default=0)
    title: Mapped[str] = mapped_column(String(255))
    content_md: Mapped[str] = mapped_column(Text, default="")
    author_id: Mapped[str | None] = mapped_column(String(36), default=None)
    #: Автор версии, заданный вручную (например, автор исходного документа).
    author_name: Mapped[str | None] = mapped_column(String(255), default=None)
    #: Статус версии: draft (в разработке), review (на согласовании), active.
    status: Mapped[str] = mapped_column(String(16), default=DRAFT)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class KbPageLink(Base):
    """Привязка страницы к диаграмме или конкретному элементу BPMN."""

    __tablename__ = "kb_page_link"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    page_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("kb_page.id", ondelete="CASCADE"), index=True
    )
    diagram_id: Mapped[str] = mapped_column(String(64), index=True)
    element_id: Mapped[str | None] = mapped_column(String(128), default=None)
    created_by: Mapped[str | None] = mapped_column(String(36), default=None)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class KbPageRef(Base):
    """Связь страницы с другой страницей базы знаний."""

    __tablename__ = "kb_page_ref"
    __table_args__ = (UniqueConstraint("page_id", "target_page_id", name="uq_kb_page_ref_pair"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    page_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("kb_page.id", ondelete="CASCADE"), index=True
    )
    target_page_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("kb_page.id", ondelete="CASCADE"), index=True
    )
    created_by: Mapped[str | None] = mapped_column(String(36), default=None)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class KbComment(Base):
    """Комментарий к странице: пишется без режима редактора."""

    __tablename__ = "kb_comment"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    page_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("kb_page.id", ondelete="CASCADE"), index=True
    )
    body: Mapped[str] = mapped_column(Text, default="")
    author_id: Mapped[str | None] = mapped_column(String(36), default=None)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class KbAcl(Base):
    """Право пользователя или группы на страницу либо папку.

    Правило на папке наследуется вложенными папками и страницами. Если у
    страницы и её папок нет правил, действуют права модуля (`kb.read`,
    `kb.edit`).
    """

    __tablename__ = "kb_acl"
    __table_args__ = (
        UniqueConstraint(
            "target_type", "target_id", "subject_type", "subject_id", name="uq_kb_acl_entry"
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    target_type: Mapped[str] = mapped_column(String(16), index=True)
    target_id: Mapped[str] = mapped_column(String(36), index=True)
    subject_type: Mapped[str] = mapped_column(String(16))
    subject_id: Mapped[str] = mapped_column(String(36))
    role: Mapped[str] = mapped_column(String(16), default=ROLE_VIEWER)
    created_by: Mapped[str | None] = mapped_column(String(36), default=None)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
