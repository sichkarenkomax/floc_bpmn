"""Паспорт внешнего модуля (`module.json`) и каталог модулей.

Модуль лежит отдельным пакетом вне ядра: в GitHub — `modules/<id>/`, на
сервере — в каталоге `MODULES_DIR/installed/<id>/<version>/`. Ядро читает
паспорт, проверяет совместимость версий и безопасность путей до загрузки кода.
"""

from __future__ import annotations

import re
from pathlib import PurePosixPath

from pydantic import BaseModel, Field, field_validator

_ID_RE = re.compile(r"^[a-z][a-z0-9_-]{0,47}$")
_PERMISSION_RE = re.compile(r"^[a-z][a-z0-9_.-]{0,63}$")
_ICON_RE = re.compile(r"^[a-z][a-z0-9_-]{0,23}$")


def version_tuple(value: str) -> tuple[int, ...]:
    numbers = tuple(int(part) for part in re.findall(r"\d+", value.lstrip("vV")))
    return numbers or (0,)


def version_at_least(current: str, minimum: str) -> bool:
    """Проверяет `current >= minimum`; пустой минимум — совместимо."""
    if not minimum.strip():
        return True
    left = list(version_tuple(current))
    right = list(version_tuple(minimum))
    width = max(len(left), len(right))
    left += [0] * (width - len(left))
    right += [0] * (width - len(right))
    return tuple(left) >= tuple(right)


def _safe_relative(value: str) -> str:
    path = PurePosixPath(value.replace("\\", "/"))
    if not path.parts or path.is_absolute() or ".." in path.parts:
        raise ValueError("путь должен быть относительным и без ..")
    return path.as_posix()


def _validate_module_id(value: str) -> str:
    if not _ID_RE.match(value):
        raise ValueError("id модуля: строчные латинские буквы, цифры, - и _")
    return value


class ModulePermissionSpec(BaseModel):
    key: str = Field(min_length=2, max_length=64)
    title: str = Field(min_length=1, max_length=128)

    @field_validator("key")
    @classmethod
    def _validate_key(cls, value: str) -> str:
        if not _PERMISSION_RE.match(value):
            raise ValueError("некорректный ключ права")
        return value


class ModuleManifest(BaseModel):
    """Паспорт установленного модуля (`module.json`)."""

    id: str
    name: str = Field(min_length=1, max_length=128)
    version: str = Field(min_length=1, max_length=64)
    description: str = ""
    min_core_version: str = ""
    permissions: list[ModulePermissionSpec] = Field(default_factory=list)
    backend: str | None = None
    frontend_entry: str | None = None
    migrations: str | None = None
    #: Ключ иконки из набора ядра (`book`, `terminal`, ...). Неизвестный
    #: ключ ядро показывает общей иконкой модуля.
    icon: str | None = None

    @field_validator("icon")
    @classmethod
    def _validate_icon(cls, value: str | None) -> str | None:
        if value is None or value.strip() == "":
            return None
        if not _ICON_RE.match(value):
            raise ValueError("иконка: строчные латинские буквы, цифры, - и _")
        return value

    @field_validator("id")
    @classmethod
    def _validate_id(cls, value: str) -> str:
        return _validate_module_id(value)

    @field_validator("backend", "frontend_entry", "migrations")
    @classmethod
    def _validate_path(cls, value: str | None) -> str | None:
        if value is None or value.strip() == "":
            return None
        return _safe_relative(value)

    def compatible_with(self, app_version: str) -> bool:
        return version_at_least(app_version, self.min_core_version)


class CatalogEntry(BaseModel):
    """Модуль в каталоге `modules/catalog.json`."""

    id: str
    name: str
    version: str
    description: str = ""
    min_core_version: str = ""
    permissions: list[ModulePermissionSpec] = Field(default_factory=list)
    frontend_entry: str | None = None
    icon: str | None = None
    download_url: str = Field(min_length=1)
    sha256: str = Field(min_length=64, max_length=64)

    @field_validator("id")
    @classmethod
    def _validate_id(cls, value: str) -> str:
        return _validate_module_id(value)

    @field_validator("sha256")
    @classmethod
    def _validate_sha(cls, value: str) -> str:
        lowered = value.lower()
        if len(lowered) != 64 or any(char not in "0123456789abcdef" for char in lowered):
            raise ValueError("sha256: 64 шестнадцатеричных символа")
        return lowered

    @field_validator("frontend_entry")
    @classmethod
    def _validate_frontend(cls, value: str | None) -> str | None:
        if value is None or value.strip() == "":
            return None
        return _safe_relative(value)


class CatalogFile(BaseModel):
    modules: list[CatalogEntry] = Field(default_factory=list)


__all__ = [
    "CatalogEntry",
    "CatalogFile",
    "ModuleManifest",
    "ModulePermissionSpec",
    "version_at_least",
    "version_tuple",
]
