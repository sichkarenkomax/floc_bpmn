"""Схемы учётных записей и сессий (4.1)."""

from __future__ import annotations

import re
from datetime import datetime

from pydantic import BaseModel, Field, field_validator

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_USERNAME_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{2,63}$")
_AVATAR_RE = re.compile(r"^data:image/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$")
#: Ограничение на data URL аватара: примерно 700 КиБ после base64.
AVATAR_MAX_LENGTH = 1_000_000


def normalize_username(value: str) -> str:
    """Проверяет и приводит логин к нижнему регистру."""
    normalized = value.strip().lower()
    if not _USERNAME_RE.match(normalized):
        msg = "логин: 3–64 символа, латиница, цифры, точка, дефис или подчёркивание"
        raise ValueError(msg)
    return normalized


def normalize_email(value: str) -> str:
    normalized = value.strip().lower()
    if len(normalized) < 3 or not _EMAIL_RE.match(normalized):
        msg = "некорректный адрес электронной почты"
        raise ValueError(msg)
    return normalized


def normalize_avatar(value: str | None) -> str | None:
    """Принимает NULL или data URL картинки в допустимом формате и размере."""
    if value is None or not value.strip():
        return None
    normalized = value.strip()
    if len(normalized) > AVATAR_MAX_LENGTH:
        msg = "аватар слишком большой (максимум ~700 КиБ)"
        raise ValueError(msg)
    if not _AVATAR_RE.match(normalized):
        msg = "аватар должен быть картинкой PNG, JPEG, WebP или GIF"
        raise ValueError(msg)
    return normalized


def normalize_position(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = value.strip()
    return cleaned[:255] if cleaned else None


def normalize_name_part(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = value.strip()
    return cleaned[:255] if cleaned else None


def compose_display_name(
    last_name: str | None, first_name: str | None, middle_name: str | None
) -> str:
    """Собирает ФИО из частей: «Фамилия Имя Отчество» без лишних пробелов."""
    return " ".join(part for part in (last_name, first_name, middle_name) if part).strip()


def split_display_name(value: str) -> tuple[str | None, str | None, str | None]:
    """Раскладывает строку ФИО на фамилию, имя и отчество."""
    parts = value.split()
    last = parts[0] if len(parts) > 0 else None
    first = parts[1] if len(parts) > 1 else None
    middle = " ".join(parts[2:]) if len(parts) > 2 else None
    return last, first, middle


class RegisterRequest(BaseModel):
    email: str = Field(min_length=3, max_length=320)
    password: str = Field(min_length=8, max_length=256)
    display_name: str | None = Field(default=None, max_length=255)
    username: str | None = Field(default=None, max_length=64)

    @field_validator("email")
    @classmethod
    def _valid_email(cls, value: str) -> str:
        return normalize_email(value)

    @field_validator("username")
    @classmethod
    def _valid_username(cls, value: str | None) -> str | None:
        if value is None or not value.strip():
            return None
        return normalize_username(value)


class LoginRequest(BaseModel):
    #: Email или логин: строка с «@» ищется по email, иначе по логину.
    email: str = Field(min_length=3, max_length=320)
    #: Пустой пароль допустим только для учётной записи, ждущей установки пароля.
    password: str = Field(default="", max_length=256)

    @field_validator("email")
    @classmethod
    def _normalize_email(cls, value: str) -> str:
        return value.strip().lower()


class UserRead(BaseModel):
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
    is_anonymous: bool = False
    must_set_password: bool = False


class TokenRead(BaseModel):
    token: str
    expires_at: datetime
    user: UserRead


class ProfileUpdate(BaseModel):
    """Смена собственного профиля; поля необязательны, но хотя бы одно нужно."""

    display_name: str | None = Field(default=None, min_length=1, max_length=255)
    last_name: str | None = Field(default=None, max_length=255)
    first_name: str | None = Field(default=None, max_length=255)
    middle_name: str | None = Field(default=None, max_length=255)
    position: str | None = Field(default=None, max_length=255)
    username: str | None = Field(default=None, max_length=64)
    email: str | None = Field(default=None, max_length=320)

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


class AvatarUpdate(BaseModel):
    avatar: str | None = None

    @field_validator("avatar")
    @classmethod
    def _valid_avatar(cls, value: str | None) -> str | None:
        return normalize_avatar(value)


class PasswordChange(BaseModel):
    current_password: str = Field(min_length=1, max_length=256)
    new_password: str = Field(min_length=8, max_length=256)
    #: 7: закрыть сессии на других устройствах, текущая остаётся рабочей.
    logout_other_sessions: bool = False


class PasswordSet(BaseModel):
    new_password: str = Field(min_length=8, max_length=256)
