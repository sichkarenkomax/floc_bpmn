"""Схемы ключей доступа внешних клиентов."""

from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, Field


class ApiTokenCreate(BaseModel):
    """Запрос на выпуск ключа."""

    name: str = Field(min_length=1, max_length=120)
    #: Разрешённые инструменты; пустой список — все доступные пользователю.
    scopes: list[str] = Field(default_factory=list, max_length=64)
    #: Срок жизни в днях; 0 — без срока.
    ttl_days: int = Field(default=90, ge=0, le=365)


class ApiTokenRead(BaseModel):
    """Ключ без секрета."""

    id: str
    name: str
    prefix: str = ""
    scopes: list[str] = Field(default_factory=list)
    created_at: datetime
    expires_at: datetime | None = None
    last_used_at: datetime | None = None


class ApiTokenCreated(ApiTokenRead):
    """Ответ на создание: единственный раз показывает сам ключ."""

    token: str


__all__ = ["ApiTokenCreate", "ApiTokenCreated", "ApiTokenRead"]
