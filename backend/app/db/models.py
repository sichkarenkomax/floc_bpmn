"""Таблицы по ADR-003: диаграмма, версии, права, комментарии, вложения."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from sqlalchemy import (
    JSON,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base


def _uuid() -> str:
    return str(uuid.uuid4())


def _now() -> datetime:
    return datetime.now(UTC)


class User(Base):
    """Учётная запись (4.1). Пароль хранится только как scrypt-хеш."""

    __tablename__ = "user_account"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    #: Логин для входа; необязателен у старых учётных записей. Уникален без учёта регистра.
    username: Mapped[str | None] = mapped_column(String(64), unique=True, index=True)
    #: Email необязателен: администратор при установке может входить только по логину.
    email: Mapped[str | None] = mapped_column(String(320), unique=True, index=True)
    display_name: Mapped[str] = mapped_column(String(255))
    #: Части ФИО (необязательны): из них собирается display_name.
    last_name: Mapped[str | None] = mapped_column(String(255), default=None)
    first_name: Mapped[str | None] = mapped_column(String(255), default=None)
    middle_name: Mapped[str | None] = mapped_column(String(255), default=None)
    #: Должность в организации (необязательно).
    position: Mapped[str | None] = mapped_column(String(255), default=None)
    #: Аватар как data URL (data:image/...;base64,...); NULL — без аватара.
    avatar: Mapped[str | None] = mapped_column(Text, default=None)
    #: Пустой хеш при must_set_password: администратор задаёт пароль при первом входе.
    password_hash: Mapped[str] = mapped_column(String(255))
    must_set_password: Mapped[bool] = mapped_column(default=False)
    is_admin: Mapped[bool] = mapped_column(default=False)
    is_active: Mapped[bool] = mapped_column(default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class UserSession(Base):
    """Серверная сессия: клиент получает токен, в БД лежит только его хеш."""

    __tablename__ = "user_session"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    user_id: Mapped[str] = mapped_column(
        ForeignKey("user_account.id", ondelete="CASCADE"), index=True
    )
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class ApiToken(Base):
    """Ключ доступа для внешних клиентов (MCP и подобные).

    Клиент видит сам ключ один раз при создании; в БД лежит только SHA-256.
    `scopes` — список разрешённых инструментов; пустой список — все инструменты.
    """

    __tablename__ = "api_token"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    user_id: Mapped[str] = mapped_column(
        ForeignKey("user_account.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(120))
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    #: Первые символы ключа для узнаваемости в списке (не секрет).
    token_prefix: Mapped[str] = mapped_column(String(16), default="")
    scopes: Mapped[list[str]] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=None)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=None)


class Folder(Base):
    """Личная папка библиотеки схем (1.8.4); с 1.8.6 — с вложенностью."""

    __tablename__ = "folder"
    __table_args__ = (UniqueConstraint("owner_id", "name", name="uq_folder_owner_name"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    name: Mapped[str] = mapped_column(String(120))
    owner_id: Mapped[str] = mapped_column(String(64), index=True)
    #: Родительская папка; NULL — верхний уровень. Удаление родителя
    #: поднимает вложенные папки на верхний уровень, а не удаляет их.
    parent_id: Mapped[str | None] = mapped_column(
        ForeignKey("folder.id", ondelete="SET NULL"), default=None, index=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now
    )


class Diagram(Base):
    __tablename__ = "diagram"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    title: Mapped[str] = mapped_column(String(255))
    description: Mapped[str | None] = mapped_column(Text, default=None)
    status: Mapped[str] = mapped_column(String(32), default="draft")
    #: Папка библиотеки; удаление папки не удаляет схемы, а оставляет их без
    #: папки. Чужая папка не видна через ACL — папки личные у владельца.
    folder_id: Mapped[str | None] = mapped_column(
        ForeignKey("folder.id", ondelete="SET NULL"), default=None, index=True
    )
    #: Мягкое удаление: схема 30 дней лежит в корзине, затем чистится.
    deleted_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None, index=True
    )
    #: `process` или `choreography`. Выводится из XML при сохранении и нужен
    #: библиотеке, чтобы показывать тип без открытия схемы (1.8.1).
    diagram_type: Mapped[str] = mapped_column(String(32), default="process")
    owner_id: Mapped[str | None] = mapped_column(String(64), default=None)
    #: Снимок имени владельца на момент создания/передачи (4.16). Нужен, когда
    #: учётную запись удалили: схема и аудит сохраняют, кто ею владел.
    owner_label: Mapped[str | None] = mapped_column(String(255), default=None)
    #: id версии хранится без FK: версия и диаграмма ссылаются друг на друга,
    #: а циклические FK усложняют миграции без пользы.
    current_version_id: Mapped[str | None] = mapped_column(String(36), default=None)
    #: 4.7/4.8: рабочая копия, которую обновляют автосохранение и CRDT.
    #: Версии истории неизменяемы и создаются только контрольными точками.
    working_xml: Mapped[str | None] = mapped_column(Text, default=None)
    #: 4.7.2: NULL — использовать глобальный retention; значения — только для схемы.
    version_retention_days: Mapped[int | None] = mapped_column(Integer, default=None)
    version_limit: Mapped[int | None] = mapped_column(Integer, default=None)
    etag: Mapped[str | None] = mapped_column(String(64), default=None)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now
    )

    versions: Mapped[list[DiagramVersion]] = relationship(
        back_populates="diagram", cascade="all, delete-orphan", order_by="DiagramVersion.created_at"
    )


class DiagramVersion(Base):
    __tablename__ = "diagram_version"
    __table_args__ = (Index("ix_diagram_version_diagram_created", "diagram_id", "created_at"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    diagram_id: Mapped[str] = mapped_column(
        ForeignKey("diagram.id", ondelete="CASCADE"), index=True
    )
    xml: Mapped[str] = mapped_column(Text)
    message: Mapped[str | None] = mapped_column(String(255), default=None)
    #: `initial`, `manual`, `participant_left`, `restore`, `autosave`.
    reason: Mapped[str] = mapped_column(String(32), default="manual")
    #: Закреплённая версия не удаляется retention и вручную без открепления.
    pinned: Mapped[bool] = mapped_column(default=False)
    author_id: Mapped[str | None] = mapped_column(String(64), default=None)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)

    diagram: Mapped[Diagram] = relationship(back_populates="versions")


class DiagramCollab(Base):
    """Двоичное состояние CRDT-документа диаграммы (4.4).

    Хранится отдельно от версий: Yjs-обновление неделимо, а версия — это уже
    материализованный XML. После перезапуска сервера комната поднимается из
    этого состояния, поэтому офлайн-правки не теряются.
    """

    __tablename__ = "diagram_collab"

    diagram_id: Mapped[str] = mapped_column(
        ForeignKey("diagram.id", ondelete="CASCADE"), primary_key=True
    )
    state: Mapped[bytes] = mapped_column(LargeBinary)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now
    )


class DiagramAcl(Base):
    __tablename__ = "diagram_acl"
    __table_args__ = (UniqueConstraint("diagram_id", "user_id", name="uq_acl_diagram_user"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    diagram_id: Mapped[str] = mapped_column(
        ForeignKey("diagram.id", ondelete="CASCADE"), index=True
    )
    user_id: Mapped[str] = mapped_column(String(64), index=True)
    role: Mapped[str] = mapped_column(String(32), default="viewer")


class Comment(Base):
    __tablename__ = "comment"
    __table_args__ = (
        Index("ix_comment_diagram_created", "diagram_id", "created_at"),
        Index("ix_comment_diagram_resolved_created", "diagram_id", "resolved_at", "created_at"),
        Index("ix_comment_diagram_author_created", "diagram_id", "author_id", "created_at"),
        Index("ix_comment_diagram_element_created", "diagram_id", "element_id", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    diagram_id: Mapped[str] = mapped_column(
        ForeignKey("diagram.id", ondelete="CASCADE"), index=True
    )
    element_id: Mapped[str | None] = mapped_column(String(255), default=None)
    body: Mapped[str] = mapped_column(Text)
    author_id: Mapped[str | None] = mapped_column(String(64), default=None)
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=None)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class CommentSubscription(Base):
    """Подписка на ветку комментариев элемента (4.5).

    `element_id = ""` — общая ветка диаграммы: пустая строка вместо NULL,
    чтобы уникальный индекс работал одинаково в PostgreSQL и SQLite.
    """

    __tablename__ = "comment_subscription"
    __table_args__ = (
        UniqueConstraint("diagram_id", "element_id", "user_id", name="uq_comment_subscription"),
        Index("ix_comment_subscription_thread", "diagram_id", "element_id"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    diagram_id: Mapped[str] = mapped_column(
        ForeignKey("diagram.id", ondelete="CASCADE"), index=True
    )
    element_id: Mapped[str] = mapped_column(String(255), default="")
    user_id: Mapped[str] = mapped_column(String(36), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class Notification(Base):
    """Единое уведомление: комментарии (4.5) и события модулей (5.5.4).

    Для комментариев заполнены `diagram_id`/`comment_id`, для событий модуля —
    `module`/`object_type`/`object_id` и ссылка `url` на объект. `dedupe_key`
    не даёт модулю создать одно и то же уведомление дважды.
    """

    __tablename__ = "notification"
    __table_args__ = (
        UniqueConstraint("user_id", "comment_id", "kind", name="uq_notification_comment_kind"),
        Index("ix_notification_user_unread", "user_id", "read_at", "created_at"),
        Index("ix_notification_user_dedupe", "user_id", "dedupe_key", unique=True),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    user_id: Mapped[str] = mapped_column(String(36), index=True)
    diagram_id: Mapped[str | None] = mapped_column(
        ForeignKey("diagram.id", ondelete="CASCADE"), default=None, index=True
    )
    comment_id: Mapped[str | None] = mapped_column(
        ForeignKey("comment.id", ondelete="CASCADE"), default=None, index=True
    )
    kind: Mapped[str] = mapped_column(String(16), default="comment")
    module: Mapped[str | None] = mapped_column(String(64), default=None, index=True)
    object_type: Mapped[str | None] = mapped_column(String(64), default=None)
    object_id: Mapped[str | None] = mapped_column(String(64), default=None)
    title: Mapped[str | None] = mapped_column(String(255), default=None)
    body: Mapped[str | None] = mapped_column(Text, default=None)
    url: Mapped[str | None] = mapped_column(String(1024), default=None)
    dedupe_key: Mapped[str | None] = mapped_column(String(255), default=None)
    author_id: Mapped[str | None] = mapped_column(String(36), default=None)
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=None)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class SimulationRun(Base):
    """Сохранённый прогон токена: входные данные и полученный отчёт."""

    __tablename__ = "simulation_run"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    diagram_id: Mapped[str] = mapped_column(
        ForeignKey("diagram.id", ondelete="CASCADE"), index=True
    )
    #: Версия XML, по которой шёл прогон (без FK: версия может исчезнуть).
    version_id: Mapped[str | None] = mapped_column(String(36), default=None)
    variables: Mapped[dict[str, object]] = mapped_column(JSON, default=dict)
    choices: Mapped[dict[str, str | list[str]]] = mapped_column(JSON, default=dict)
    report: Mapped[dict[str, object]] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class TestCase(Base):
    """Тест-кейс симуляции: входные переменные и ожидаемый результат."""

    __tablename__ = "test_case"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    diagram_id: Mapped[str] = mapped_column(
        ForeignKey("diagram.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(255))
    #: Версия XML, к которой привязан кейс; `None` — legacy, текущая версия.
    version_id: Mapped[str | None] = mapped_column(String(36), default=None)
    variables: Mapped[dict[str, object]] = mapped_column(JSON, default=dict)
    choices: Mapped[dict[str, str | list[str]]] = mapped_column(JSON, default=dict)
    expected_steps: Mapped[list[str]] = mapped_column(JSON, default=list)
    expected_variables: Mapped[dict[str, object]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now
    )


class DiagramShare(Base):
    """Публичная read-only ссылка (4.9).

    Токен хранится и в открытом виде: владелец должен иметь возможность
    посмотреть адрес уже выданной ссылки. `token_hash` остаётся для поиска.
    """

    __tablename__ = "diagram_share"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    diagram_id: Mapped[str] = mapped_column(
        ForeignKey("diagram.id", ondelete="CASCADE"), index=True
    )
    token: Mapped[str | None] = mapped_column(String(64), default=None)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    label: Mapped[str] = mapped_column(String(120), default="")
    #: Пароль ссылки хранится scrypt-хешем; NULL — ссылка без пароля.
    password_hash: Mapped[str | None] = mapped_column(String(255), default=None)
    #: Срок действия; после наступления ссылка удаляется.
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=None)
    created_by: Mapped[str | None] = mapped_column(String(64), default=None)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class SecuritySetting(Base):
    """Административная политика безопасности (4.10), одна запись на установку."""

    __tablename__ = "security_setting"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default="default")
    payload: Mapped[dict[str, object]] = mapped_column(JSON, default=dict)
    updated_by: Mapped[str | None] = mapped_column(String(64), default=None)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now
    )


class SharedPropertiesLayout(Base):
    """Общая раскладка свойств команды (4.11), одна запись на установку."""

    __tablename__ = "shared_properties_layout"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default="default")
    payload: Mapped[dict[str, object]] = mapped_column(JSON, default=dict)
    updated_by: Mapped[str | None] = mapped_column(String(64), default=None)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now
    )


class AccessGroup(Base):
    """Группа доступа как папка пользователей (4.12), без оргструктуры."""

    __tablename__ = "access_group"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    name: Mapped[str] = mapped_column(String(120))
    parent_id: Mapped[str | None] = mapped_column(
        ForeignKey("access_group.id", ondelete="SET NULL"), default=None, index=True
    )
    created_by: Mapped[str | None] = mapped_column(String(64), default=None)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now
    )


class AccessGroupMember(Base):
    __tablename__ = "access_group_member"
    __table_args__ = (UniqueConstraint("group_id", "user_id", name="uq_access_group_member"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    group_id: Mapped[str] = mapped_column(
        ForeignKey("access_group.id", ondelete="CASCADE"), index=True
    )
    user_id: Mapped[str] = mapped_column(
        ForeignKey("user_account.id", ondelete="CASCADE"), index=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class AuditEvent(Base):
    """Журнал действий 4.16–4.17: передача владения и массовые права.

    Имена актора и объекта хранятся снимком: удаление пользователя или папки
    не должно стирать историю.
    """

    __tablename__ = "audit_event"
    __table_args__ = (Index("ix_audit_event_created", "created_at"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    actor_id: Mapped[str | None] = mapped_column(String(64), default=None)
    actor_name: Mapped[str | None] = mapped_column(String(255), default=None)
    action: Mapped[str] = mapped_column(String(64), index=True)
    subject_type: Mapped[str] = mapped_column(String(32), default="diagram")
    subject_id: Mapped[str] = mapped_column(String(64))
    subject_name: Mapped[str | None] = mapped_column(String(255), default=None)
    details: Mapped[dict[str, object]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class UserPreference(Base):
    """Личные настройки пользователя (4.18): один JSON на учётную запись.

    `user_id` без FK: в локальном режиме настройки принадлежат псевдопользователю
    `local`, у которого нет строки в `user_account`.
    """

    __tablename__ = "user_preference"

    user_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    payload: Mapped[dict[str, object]] = mapped_column(JSON, default=dict)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now
    )


class FolderGroupAccess(Base):
    """Роль группы на папку схем; вложенные папки наследуют её (4.12, 4.17)."""

    __tablename__ = "folder_group_access"
    __table_args__ = (UniqueConstraint("folder_id", "group_id", name="uq_folder_group_access"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    folder_id: Mapped[str] = mapped_column(ForeignKey("folder.id", ondelete="CASCADE"), index=True)
    group_id: Mapped[str] = mapped_column(
        ForeignKey("access_group.id", ondelete="CASCADE"), index=True
    )
    role: Mapped[str] = mapped_column(String(32), default="viewer")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class Attachment(Base):
    __tablename__ = "attachment"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    diagram_id: Mapped[str] = mapped_column(
        ForeignKey("diagram.id", ondelete="CASCADE"), index=True
    )
    element_id: Mapped[str | None] = mapped_column(String(255), default=None)
    s3_key: Mapped[str] = mapped_column(String(512))
    filename: Mapped[str] = mapped_column(String(255))
    content_type: Mapped[str | None] = mapped_column(String(128), default=None)
    size: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)


class ModuleInstallation(Base):
    """Установленный внешний модуль (v0.7): версия, включение и источник."""

    __tablename__ = "module_installation"

    module_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    version: Mapped[str] = mapped_column(String(64))
    enabled: Mapped[bool] = mapped_column(default=True)
    source: Mapped[str] = mapped_column(String(32), default="catalog")
    checksum: Mapped[str] = mapped_column(String(64), default="")
    installed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_now, onupdate=_now
    )


class ModulePermissionGrant(Base):
    """Право внешнего модуля, выданное пользователю или группе (этап 2)."""

    __tablename__ = "module_permission_grant"
    __table_args__ = (
        UniqueConstraint(
            "module_id",
            "permission_key",
            "subject_type",
            "subject_id",
            name="uq_module_permission_grant",
        ),
        Index("ix_module_permission_grant_subject", "subject_type", "subject_id"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=_uuid)
    module_id: Mapped[str] = mapped_column(String(64), index=True)
    permission_key: Mapped[str] = mapped_column(String(64))
    #: `user` или `group`; subject_id — id из user_account или access_group.
    subject_type: Mapped[str] = mapped_column(String(16))
    subject_id: Mapped[str] = mapped_column(String(64))
    granted_by: Mapped[str | None] = mapped_column(String(64), default=None)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_now)
