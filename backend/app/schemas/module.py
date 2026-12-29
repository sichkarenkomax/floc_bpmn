"""Схемы платформы модулей: список включённых и управление установкой."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


class ModulePermissionInfo(BaseModel):
    key: str
    title: str


class ModuleInfo(BaseModel):
    """Паспорт включённого модуля для frontend и диагностики."""

    name: str
    title: str
    version: str = ""
    description: str = ""
    source: str = "builtin"
    permissions: list[ModulePermissionInfo] = Field(default_factory=list)
    #: Права, доступные текущему пользователю (у администратора — все).
    granted_permissions: list[str] = Field(default_factory=list)
    has_frontend: bool = False
    frontend_entry: str | None = None
    #: Ключ иконки из набора ядра; null — общая иконка модуля.
    icon: str | None = None


class ModuleAdminItem(BaseModel):
    """Модуль в админке: из каталога GitHub или уже установленный."""

    id: str
    name: str
    version: str | None = None
    description: str = ""
    permissions: list[ModulePermissionInfo] = Field(default_factory=list)
    min_core_version: str = ""
    installed: bool = False
    installed_version: str | None = None
    installed_enabled: bool = False
    update_available: bool = False
    compatible: bool = True
    has_frontend: bool = False
    source: str | None = None
    checksum: str | None = None
    installed_at: str | None = None


class ModuleAdminList(BaseModel):
    items: list[ModuleAdminItem] = Field(default_factory=list)
    catalog_checked: bool = False
    catalog_error: str | None = None


class ModuleInstallRequest(BaseModel):
    version: str | None = Field(default=None, max_length=64)


class ModuleUninstallRequest(BaseModel):
    """Удаление модуля: `drop_data` удаляет таблицы модуля вместе с данными."""

    drop_data: bool = False


class ModuleActionResult(BaseModel):
    module_id: str
    version: str | None = None
    installed: bool = False
    enabled: bool = False
    restart_required: bool = False


class ModuleRestartResult(BaseModel):
    restarting: bool = True


class ModulePermissionSubjectInfo(BaseModel):
    id: str
    label: str
    detail: str = ""


class ModulePermissionAccess(BaseModel):
    key: str
    title: str
    users: list[ModulePermissionSubjectInfo] = Field(default_factory=list)
    groups: list[ModulePermissionSubjectInfo] = Field(default_factory=list)


class ModulePermissionList(BaseModel):
    module_id: str
    module_title: str
    permissions: list[ModulePermissionAccess] = Field(default_factory=list)


class ModulePermissionGrantRequest(BaseModel):
    subject_type: Literal["user", "group"]
    subject_id: str = Field(min_length=1, max_length=64)


__all__ = [
    "ModuleActionResult",
    "ModuleAdminItem",
    "ModuleAdminList",
    "ModuleInfo",
    "ModuleInstallRequest",
    "ModulePermissionAccess",
    "ModulePermissionGrantRequest",
    "ModulePermissionInfo",
    "ModulePermissionList",
    "ModulePermissionSubjectInfo",
    "ModuleRestartResult",
    "ModuleUninstallRequest",
]
