"""Схемы обслуживания: резервные копии БД и обновление из интерфейса."""

from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, Field


class BackupRead(BaseModel):
    name: str
    size_bytes: int
    created_at: datetime


class UpdateStatusRead(BaseModel):
    available: bool = False
    running: bool = False
    state: str = "unavailable"
    version: str | None = None
    message: str | None = None
    progress: int = 0
    started_at: datetime | None = None
    finished_at: datetime | None = None
    log: str = ""


class UpdateRunRequest(BaseModel):
    version: str | None = Field(default=None, max_length=64)


__all__ = ["BackupRead", "UpdateRunRequest", "UpdateStatusRead"]
