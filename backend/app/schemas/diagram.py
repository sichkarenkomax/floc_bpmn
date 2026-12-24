"""Схемы запросов и ответов для диаграмм."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

DiagramStatus = Literal["draft", "approved", "archived"]


class DiagramCreate(BaseModel):
    title: str = Field(min_length=1, max_length=255)
    description: str | None = Field(default=None, max_length=5000)
    status: DiagramStatus = "draft"
    #: Если XML не передан, создаётся пустая диаграмма.
    bpmn_xml: str | None = None
    #: Имя нотации из реестра (5.6.1); по умолчанию — process.
    notation: str | None = Field(default=None, max_length=64)


class DiagramUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=255)
    #: Пустая строка очищает описание; отсутствие поля — не трогает его.
    description: str | None = Field(default=None, max_length=5000)
    status: DiagramStatus | None = None
    #: NULL очищает переопределение и возвращает глобальную политику.
    version_retention_days: int | None = Field(default=None, ge=1, le=3650)
    version_limit: int | None = Field(default=None, ge=1, le=10_000)


class DiagramRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    title: str
    description: str | None
    status: str
    #: `process` (в том числе для старых схем) или `choreography`.
    diagram_type: Literal["process", "choreography"] = "process"
    folder_id: str | None = None
    deleted_at: datetime | None = None
    owner_id: str | None
    #: 4.16: имя владельца для карточки и шапки. Снимок, поэтому остаётся,
    #: даже если учётную запись удалили.
    owner_name: str | None = None
    owner_avatar: str | None = None
    owner_deleted: bool = False
    etag: str | None
    current_version_id: str | None
    version_retention_days: int | None = None
    version_limit: int | None = None
    created_at: datetime
    updated_at: datetime


class DiagramList(BaseModel):
    items: list[DiagramRead]
    total: int


class VersionRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    diagram_id: str
    message: str | None
    reason: str = "manual"
    pinned: bool = False
    author_id: str | None
    author_name: str | None = None
    size: int = 0
    is_current: bool = False
    created_at: datetime


class VersionCreate(BaseModel):
    #: Необязательная подпись контрольной точки; пусто — «Ручное сохранение».
    message: str | None = Field(default=None, max_length=255)


class VersionUpdate(BaseModel):
    pinned: bool


class VersionFieldChange(BaseModel):
    field: str
    before: str | None
    after: str | None


class VersionElementChange(BaseModel):
    id: str
    type: str
    name: str | None = None
    fields: list[VersionFieldChange] = Field(default_factory=list)


class VersionDiffRead(BaseModel):
    base_id: str
    target_id: str
    added: list[VersionElementChange]
    removed: list[VersionElementChange]
    changed: list[VersionElementChange]
    truncated: bool = False


class BpmnSaved(BaseModel):
    etag: str
    version_id: str


class BpmnContent(BaseModel):
    """Для клиентов, которым удобнее JSON, чем text/xml."""

    xml: str


class TransferOwnership(BaseModel):
    """4.16: передача владения выбором аккаунта (email — совместимость)."""

    user_id: str | None = Field(default=None, max_length=64)
    email: str | None = Field(default=None, min_length=3, max_length=320)


DiagramBulkAction = Literal["delete", "restore", "move"]


class DiagramBulkRequest(BaseModel):
    """Атомарное действие над несколькими схемами (1.8.4)."""

    action: DiagramBulkAction
    ids: list[str] = Field(min_length=1, max_length=100)
    #: Для `move`: папка назначения; `null` — убрать из папки.
    folder_id: str | None = None


class DiagramBulkResult(BaseModel):
    updated: int


class FolderCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    parent_id: str | None = None


class FolderUpdate(BaseModel):
    #: Оба поля необязательны: PATCH умеет переименовать, переместить или и то,
    #: и другое. Явный `parent_id: null` поднимает папку на верхний уровень.
    name: str | None = Field(default=None, min_length=1, max_length=120)
    parent_id: str | None = None


class FolderRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    owner_id: str
    parent_id: str | None = None
    created_at: datetime
    updated_at: datetime
