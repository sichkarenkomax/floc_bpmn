"""Схемы 4.9–4.12: публичные ссылки, безопасность, раскладки, группы."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas.acl import ShareRole
from app.schemas.auth import (
    normalize_avatar,
    normalize_email,
    normalize_position,
    normalize_username,
)

LayoutSection = Literal[
    "element", "stages", "style", "attributes", "assignee", "script", "flow", "behavior"
]
LayoutField = Literal["name", "id", "type", "documentation"]


class PublicShareCreate(BaseModel):
    label: str = Field(default="", max_length=120)
    #: Пароль необязателен; при выдаче сохраняется только scrypt-хеш.
    password: str | None = Field(default=None, min_length=4, max_length=128)
    #: Срок действия, выбранный в календаре; NULL — бессрочная ссылка.
    expires_at: datetime | None = None
    #: Совместимость с прежним API: срок жизни в минутах.
    expires_in_minutes: int | None = Field(default=None, ge=1, le=525_600)


class PublicShareRead(BaseModel):
    id: str
    label: str
    #: Адрес можно посмотреть позже; у старых ссылок токен не сохранён.
    token: str | None = None
    path: str | None = None
    has_password: bool = False
    expires_at: datetime | None = None
    created_by: str | None
    created_at: datetime


class PublicShareCreated(PublicShareRead):
    token: str
    path: str


class PublicShareUnlock(BaseModel):
    password: str = Field(min_length=1, max_length=128)


class PublicDiagramRead(BaseModel):
    id: str
    title: str
    description: str | None
    diagram_type: str
    etag: str | None
    updated_at: datetime
    xml: str


class DirectoryUserRead(BaseModel):
    id: str
    email: str | None
    username: str | None = None
    display_name: str
    position: str | None = None
    avatar: str | None = None


class AdminUserRead(BaseModel):
    id: str
    email: str | None
    username: str | None = None
    display_name: str
    last_name: str = ""
    first_name: str = ""
    middle_name: str = ""
    position: str | None = None
    avatar: str | None = None
    is_admin: bool
    is_active: bool
    must_set_password: bool = False
    created_at: datetime
    groups: list[str] = Field(default_factory=list)


class AdminUserUpdate(BaseModel):
    """Админ может изменить любые поля профиля, включая логин, пароль и аватар."""

    username: str | None = Field(default=None, max_length=64)
    email: str | None = Field(default=None, max_length=320)
    display_name: str | None = Field(default=None, min_length=1, max_length=255)
    last_name: str | None = Field(default=None, max_length=255)
    first_name: str | None = Field(default=None, max_length=255)
    middle_name: str | None = Field(default=None, max_length=255)
    position: str | None = Field(default=None, max_length=255)
    avatar: str | None = None
    password: str | None = Field(default=None, min_length=8, max_length=256)
    is_admin: bool | None = None
    is_active: bool | None = None

    @field_validator("username")
    @classmethod
    def _valid_username(cls, value: str | None) -> str | None:
        if value is None or not value.strip():
            return None
        return normalize_username(value)

    @field_validator("email")
    @classmethod
    def _valid_email(cls, value: str | None) -> str | None:
        if value is None or not value.strip():
            return None
        return normalize_email(value)

    @field_validator("avatar")
    @classmethod
    def _valid_avatar(cls, value: str | None) -> str | None:
        return normalize_avatar(value)

    @field_validator("position")
    @classmethod
    def _valid_position(cls, value: str | None) -> str | None:
        return normalize_position(value)


class AdminUserCreate(BaseModel):
    """Админ создаёт учётную запись сразу с паролем и сам сообщает его пользователю."""

    email: str | None = Field(default=None, max_length=320)
    username: str | None = Field(default=None, max_length=64)
    display_name: str | None = Field(default=None, max_length=255)
    last_name: str | None = Field(default=None, max_length=255)
    first_name: str | None = Field(default=None, max_length=255)
    middle_name: str | None = Field(default=None, max_length=255)
    position: str | None = Field(default=None, max_length=255)
    password: str = Field(min_length=8, max_length=256)
    is_admin: bool = False

    @field_validator("username")
    @classmethod
    def _valid_username(cls, value: str | None) -> str | None:
        if value is None or not value.strip():
            return None
        return normalize_username(value)

    @field_validator("email")
    @classmethod
    def _valid_email(cls, value: str | None) -> str | None:
        if value is None or not value.strip():
            return None
        return normalize_email(value)

    @field_validator("position")
    @classmethod
    def _valid_position(cls, value: str | None) -> str | None:
        return normalize_position(value)

    @model_validator(mode="after")
    def _need_login(self) -> AdminUserCreate:
        if self.email is None and self.username is None:
            msg = "укажите логин или email: без них пользователь не войдёт"
            raise ValueError(msg)
        return self


class AdminFolderRead(BaseModel):
    id: str
    name: str
    path: str
    owner_id: str


class GroupMemberRead(BaseModel):
    id: str
    email: str | None
    username: str | None = None
    display_name: str


class FolderGrantRead(BaseModel):
    folder_id: str
    folder_name: str
    folder_path: str
    role: str


class AccessGroupRead(BaseModel):
    id: str
    name: str
    parent_id: str | None
    created_at: datetime
    members: list[GroupMemberRead] = Field(default_factory=list)
    folders: list[FolderGrantRead] = Field(default_factory=list)


class AccessGroupCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    parent_id: str | None = None


class AccessGroupUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    parent_id: str | None = None


class GroupMemberAdd(BaseModel):
    user_id: str


class FolderGrantCreate(BaseModel):
    folder_id: str
    role: ShareRole = "viewer"


class SecurityRead(BaseModel):
    rate_limit_enabled: bool
    rate_limit_per_minute: int
    rate_limit_write_per_minute: int
    request_timeout_seconds: float
    max_request_body_bytes: int
    hsts_enabled: bool
    content_security_policy: str
    markdown_image_hosts: list[str]
    headers: dict[str, str] = Field(default_factory=dict)
    updated_at: datetime | None = None
    updated_by: str | None = None


class SecurityUpdate(BaseModel):
    rate_limit_enabled: bool
    rate_limit_per_minute: int = Field(ge=1, le=100_000)
    rate_limit_write_per_minute: int = Field(ge=1, le=100_000)
    request_timeout_seconds: float = Field(ge=1, le=300)
    max_request_body_bytes: int = Field(ge=1024, le=512 * 1024 * 1024)
    hsts_enabled: bool
    content_security_policy: str = Field(min_length=1, max_length=2000)
    markdown_image_hosts: list[str] = Field(default_factory=list, max_length=50)


class PropertiesLayoutPayload(BaseModel):
    sections: list[LayoutSection] = Field(min_length=1)
    fields: list[LayoutField] = Field(min_length=1)
    width: int | None = Field(default=None, ge=240, le=520)

    @field_validator("sections", "fields")
    @classmethod
    def _unique(cls, value: list[str]) -> list[str]:
        if len(value) != len(set(value)):
            msg = "идентификаторы раскладки не должны повторяться"
            raise ValueError(msg)
        return value


class PropertiesLayoutRead(BaseModel):
    layout: PropertiesLayoutPayload
    configured: bool = False
    updated_at: datetime | None = None
    updated_by: str | None = None


class PublicConfigRead(BaseModel):
    markdown_image_hosts: list[str] = Field(default_factory=list)
    configured: bool = False


class AuditEventRead(BaseModel):
    """Событие 4.16–4.17; имена — снимок на момент действия."""

    model_config = ConfigDict(from_attributes=True)

    id: str
    actor_id: str | None
    actor_name: str | None
    action: str
    subject_type: str
    subject_id: str
    subject_name: str | None
    details: dict[str, Any] = Field(default_factory=dict)
    created_at: datetime


class UserPreferencesRead(BaseModel):
    """Личные настройки 4.18: произвольный JSON клиента."""

    values: dict[str, Any] = Field(default_factory=dict)
    updated_at: datetime | None = None


class UserPreferencesUpdate(BaseModel):
    values: dict[str, Any] = Field(default_factory=dict, max_length=200)


__all__ = [
    "AuditEventRead",
    "AccessGroupCreate",
    "AdminFolderRead",
    "AccessGroupRead",
    "AccessGroupUpdate",
    "AdminUserRead",
    "AdminUserUpdate",
    "DirectoryUserRead",
    "FolderGrantCreate",
    "FolderGrantRead",
    "GroupMemberAdd",
    "GroupMemberRead",
    "PropertiesLayoutPayload",
    "PropertiesLayoutRead",
    "PublicConfigRead",
    "PublicDiagramRead",
    "PublicShareCreate",
    "PublicShareCreated",
    "PublicShareRead",
    "PublicShareUnlock",
    "SecurityRead",
    "SecurityUpdate",
    "UserPreferencesRead",
    "UserPreferencesUpdate",
]
