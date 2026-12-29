"""Менеджер внешних модулей: папка, установка, состояние и загрузка кода.

Пути:
- в GitHub модуль лежит в `modules/<id>/` с `module.json`, `backend/`,
  `frontend/`, `migrations/`;
- на сервере установленные модули лежат в `MODULES_DIR/installed/<id>/<ver>/`,
  состояние установки — в `MODULES_DIR/installed.json` (его читает старт
  приложения без обращения к БД) и дублируется в таблице `module_installation`.

Ядро читает только паспорт и явно указанные точки входа. Пути из паспорта
проверяются, архив распаковывается без ссылок и выхода за пределы каталога.
"""

from __future__ import annotations

import hashlib
import importlib.util
import io
import json
import re
import shutil
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request
import warnings
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from pathlib import Path, PurePosixPath
from typing import Any

from fastapi import APIRouter
from sqlalchemy.exc import SAWarning

from app.core.config import Settings
from app.core.contracts import ModulePermission, ModuleSpec
from app.core.module_manifest import CatalogEntry, CatalogFile, ModuleManifest, version_at_least
from app.db.base import Base

_STATE_NAME = "installed.json"
_CATALOG_TTL_SECONDS = 600.0
_MAX_ARCHIVE_BYTES = 32 * 1024 * 1024
_MAX_UNPACKED_BYTES = 64 * 1024 * 1024
_MAX_ARCHIVE_MEMBERS = 2000
_BACKEND_ALIAS_RE = re.compile(r"[^a-zA-Z0-9_]")
_catalog_cache: dict[str, tuple[float, CatalogFile | None, str | None]] = {}
#: Таблицы, которые модуль добавил в метаданные: при перезагрузке их убираем.
_loaded_tables: dict[str, tuple[str, ...]] = {}


class ModuleInstallError(ValueError):
    """Ошибка установки или проверки модуля с кодом для API."""

    def __init__(self, message: str, code: str = "ModuleInstallError") -> None:
        super().__init__(message)
        self.code = code


@dataclass(frozen=True)
class InstalledModule:
    manifest: ModuleManifest
    root: Path
    enabled: bool
    checksum: str
    source: str
    installed_at: str


def resolve_modules_dir(settings: Settings) -> Path:
    """Каталог модулей: абсолютный путь, cwd или корень репозитория."""
    configured = Path(settings.modules_dir)
    if configured.is_absolute():
        return configured
    candidates = [
        Path.cwd() / configured,
        Path(__file__).resolve().parents[3] / configured,
    ]
    for candidate in candidates:
        if candidate.is_dir():
            return candidate
    return candidates[0]


def installed_root(settings: Settings) -> Path:
    return resolve_modules_dir(settings) / "installed"


def module_version_dir(settings: Settings, module_id: str, version: str) -> Path:
    return installed_root(settings) / module_id / version


def _state_path(settings: Settings) -> Path:
    return resolve_modules_dir(settings) / _STATE_NAME


def read_state(settings: Settings) -> dict[str, dict[str, Any]]:
    path = _state_path(settings)
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    modules = raw.get("modules") if isinstance(raw, dict) else None
    if not isinstance(modules, dict):
        return {}
    return {str(key): value for key, value in modules.items() if isinstance(value, dict)}


def write_state(settings: Settings, state: dict[str, dict[str, Any]]) -> None:
    path = _state_path(settings)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(
        json.dumps({"modules": state}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    tmp.replace(path)


def _parse_manifest(path: Path) -> ModuleManifest:
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise ModuleInstallError(f"не удалось прочитать module.json: {exc}") from exc
    try:
        return ModuleManifest.model_validate(payload)
    except Exception as exc:  # pydantic ValidationError
        raise ModuleInstallError(f"некорректный module.json: {exc}") from exc


def list_installed(settings: Settings) -> list[InstalledModule]:
    """Установленные модули из файла состояния; битые записи пропускаются."""
    state = read_state(settings)
    result: list[InstalledModule] = []
    for module_id, record in sorted(state.items()):
        version = str(record.get("version") or "")
        if not version:
            continue
        root = module_version_dir(settings, module_id, version)
        manifest_path = root / "module.json"
        if not manifest_path.is_file():
            continue
        try:
            manifest = _parse_manifest(manifest_path)
        except ModuleInstallError:
            continue
        if manifest.id != module_id:
            continue
        result.append(
            InstalledModule(
                manifest=manifest,
                root=root,
                enabled=bool(record.get("enabled", True)),
                checksum=str(record.get("checksum") or ""),
                source=str(record.get("source") or "catalog"),
                installed_at=str(record.get("installed_at") or ""),
            )
        )
    return result


def find_installed(settings: Settings, module_id: str) -> InstalledModule | None:
    return next((item for item in list_installed(settings) if item.manifest.id == module_id), None)


def frontend_asset_path(settings: Settings, module_id: str, asset: str) -> Path | None:
    """Файл интерфейса модуля; путь не может выйти за пределы папки модуля.

    Запрошенное имя сравнивается с реальными файлами папки `frontend`:
    возвращается путь из обхода каталога, а не склеенный из ввода пользователя.
    """
    item = find_installed(settings, module_id)
    if item is None or item.manifest.frontend_entry is None:
        return None
    relative = PurePosixPath(asset.replace("\\", "/"))
    if not relative.parts or relative.is_absolute() or ".." in relative.parts:
        return None
    requested = relative.as_posix()
    root = item.root
    frontend_dir = (root / item.manifest.frontend_entry).parent
    if not frontend_dir.is_dir():
        return None
    for count, candidate in enumerate(frontend_dir.rglob("*")):
        if count > 500:
            break
        if candidate.is_symlink() or not candidate.is_file():
            continue
        try:
            name = candidate.relative_to(root).as_posix()
        except ValueError:
            continue
        if name == requested:
            return candidate
    return None


def _purge_backend(alias: str) -> None:
    """Убирает старый код модуля и его таблицы перед повторной загрузкой."""
    for name in [key for key in sys.modules if key == alias or key.startswith(alias + ".")]:
        sys.modules.pop(name, None)
    registry = Base.registry._class_registry  # noqa: SLF001 — очистка старых классов модуля
    module_tree = registry.get("_sa_module_registry")
    contents = getattr(module_tree, "contents", None)
    if isinstance(contents, dict):
        contents.pop(alias, None)
    for key in list(registry):
        value = registry[key]
        if isinstance(value, type) and getattr(value, "__module__", "").startswith(alias):
            registry.pop(key, None)
    for table_name in _loaded_tables.pop(alias, ()):
        table = Base.metadata.tables.get(table_name)
        if table is not None:
            Base.metadata.remove(table)


def load_module_backend(item: InstalledModule) -> ModuleSpec:
    """Загружает backend установленного модуля; повторный вызов заменяет код."""
    manifest = item.manifest
    if manifest.backend is None:
        return ModuleSpec(
            name=manifest.id,
            title=manifest.name,
            table_prefix="",
            router=APIRouter(),
            checksum=item.checksum,
            frontend_entry=manifest.frontend_entry,
            icon=manifest.icon,
        )
    entry = item.root / manifest.backend
    alias = "floc_module_" + _BACKEND_ALIAS_RE.sub("_", manifest.id)
    _purge_backend(alias)
    tables_before = set(Base.metadata.tables)
    if entry.is_dir():
        entry_file = entry / "__init__.py"
        if not entry_file.is_file():
            raise ModuleInstallError(f"нет точки входа backend: {manifest.backend}/__init__.py")
        spec = importlib.util.spec_from_file_location(
            alias,
            entry_file,
            submodule_search_locations=[str(entry)],
        )
    else:
        if not entry.is_file() or entry.suffix != ".py":
            raise ModuleInstallError(f"нет точки входа backend: {manifest.backend}")
        spec = importlib.util.spec_from_file_location(alias, entry)
    if spec is None or spec.loader is None:
        raise ModuleInstallError("не удалось загрузить backend модуля")
    module = importlib.util.module_from_spec(spec)
    sys.modules[alias] = module
    try:
        with warnings.catch_warnings():
            # При перезагрузке модуля его модели объявляются заново в тех же
            # таблицах; старое имя класса в реестре SQLAlchemy ожидаемо заменяется.
            warnings.filterwarnings(
                "ignore",
                message="This declarative base already contains a class",
                category=SAWarning,
            )
            spec.loader.exec_module(module)
            factory = getattr(module, "create_module", None)
            if not callable(factory):
                raise ModuleInstallError("backend модуля должен объявлять create_module()")
            base = factory()
        if not isinstance(base, ModuleSpec):
            raise ModuleInstallError("create_module() должен вернуть ModuleSpec")
    except Exception as exc:
        _purge_backend(alias)
        if isinstance(exc, ModuleInstallError):
            raise
        raise ModuleInstallError(f"ошибка загрузки backend: {exc}") from exc
    _loaded_tables[alias] = tuple(sorted(set(Base.metadata.tables) - tables_before))
    permissions = tuple(
        ModulePermission(key=perm.key, title=perm.title) for perm in manifest.permissions
    )
    return replace(
        base,
        name=manifest.id,
        title=manifest.name,
        version=manifest.version,
        description=manifest.description,
        permissions=permissions,
        source="installed",
        frontend_entry=manifest.frontend_entry,
        checksum=item.checksum,
        icon=manifest.icon,
    )


def load_installed_modules(settings: Settings) -> tuple[tuple[ModuleSpec, ...], list[str]]:
    """Загружает включённые установленные модули; ошибки не роняют ядро."""
    specs: list[ModuleSpec] = []
    errors: list[str] = []
    for item in list_installed(settings):
        if not item.enabled:
            continue
        manifest = item.manifest
        if not manifest.compatible_with(settings.app_version):
            errors.append(
                f"{manifest.id}: нужна версия ядра {manifest.min_core_version}, "
                f"сейчас {settings.app_version}"
            )
            continue
        try:
            specs.append(load_module_backend(item))
        except Exception as exc:  # сторонний модуль не должен ронять старт ядра
            errors.append(f"{manifest.id}: {exc}")
    return tuple(specs), errors


def installed_migration_locations(settings: Settings) -> list[Path]:
    """Папки миграций установленных модулей для Alembic."""
    locations: list[Path] = []
    for item in list_installed(settings):
        if item.manifest.migrations is None:
            continue
        path = item.root / item.manifest.migrations
        if path.is_dir():
            locations.append(path)
    return locations


def catalog_url(settings: Settings) -> str:
    if settings.modules_catalog_url.strip():
        return settings.modules_catalog_url.strip()
    return (
        f"https://raw.githubusercontent.com/{settings.update_repository}/main/modules/catalog.json"
    )


def _fetch_catalog_sync(url: str) -> CatalogFile:
    request = urllib.request.Request(
        url,
        headers={"Accept": "application/json", "User-Agent": "floc-modules"},
    )
    with urllib.request.urlopen(request, timeout=5) as response:  # noqa: S310 — URL из настроек
        payload = json.load(response)
    return CatalogFile.model_validate(payload)


def fetch_catalog(
    settings: Settings, *, refresh: bool = False
) -> tuple[CatalogFile | None, str | None]:
    """Каталог модулей с кешем; при ошибке возвращает текст ошибки."""
    url = catalog_url(settings)
    now = time.monotonic()
    cached = _catalog_cache.get(url)
    if not refresh and cached is not None and now - cached[0] < _CATALOG_TTL_SECONDS:
        return cached[1], cached[2]
    try:
        catalog = _fetch_catalog_sync(url)
    except (urllib.error.URLError, TimeoutError, ValueError, OSError) as exc:
        message = f"каталог модулей недоступен: {exc}"
        _catalog_cache[url] = (now, None, message)
        return None, message
    _catalog_cache[url] = (now, catalog, None)
    return catalog, None


def _download_bytes(url: str) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": "floc-modules"})
    try:
        with urllib.request.urlopen(request, timeout=15) as response:  # noqa: S310
            data: bytes = response.read(_MAX_ARCHIVE_BYTES + 1)
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise ModuleInstallError(
            f"не удалось скачать архив модуля: {exc}", "DownloadFailed"
        ) from exc
    if len(data) > _MAX_ARCHIVE_BYTES:
        raise ModuleInstallError("архив модуля слишком большой", "ArchiveTooLarge")
    return data


def _safe_extract(data: bytes, destination: Path) -> None:
    total = 0
    count = 0
    try:
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
            for member in archive.getmembers():
                count += 1
                if count > _MAX_ARCHIVE_MEMBERS:
                    raise ModuleInstallError("в архиве слишком много файлов", "ArchiveTooLarge")
                name = member.name.replace("\\", "/")
                relative = PurePosixPath(name)
                if relative.is_absolute() or ".." in relative.parts:
                    raise ModuleInstallError("небезопасный путь в архиве", "UnsafeArchive")
                if member.issym() or member.islnk():
                    raise ModuleInstallError("ссылки в архиве запрещены", "UnsafeArchive")
                target = destination.joinpath(*relative.parts)
                if member.isdir():
                    target.mkdir(parents=True, exist_ok=True)
                    continue
                if not member.isfile():
                    continue
                total += member.size
                if total > _MAX_UNPACKED_BYTES:
                    raise ModuleInstallError(
                        "распакованный модуль слишком большой", "ArchiveTooLarge"
                    )
                source = archive.extractfile(member)
                if source is None:
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(source.read())
    except (tarfile.TarError, OSError) as exc:
        raise ModuleInstallError(f"архив модуля повреждён: {exc}", "BadArchive") from exc


def _find_module_root(extracted: Path) -> Path:
    if (extracted / "module.json").is_file():
        return extracted
    candidates = [path.parent for path in extracted.glob("*/module.json")]
    if len(candidates) == 1:
        return candidates[0]
    raise ModuleInstallError("в архиве не найден module.json", "BadArchive")


def install_from_catalog(
    settings: Settings,
    entry: CatalogEntry,
    *,
    expected_version: str | None = None,
) -> InstalledModule:
    """Скачивает, проверяет и распаковывает модуль из каталога."""
    if expected_version and entry.version != expected_version:
        raise ModuleInstallError("версия модуля не совпадает с каталогом", "VersionMismatch")
    if not version_at_least(settings.app_version, entry.min_core_version):
        raise ModuleInstallError(
            f"нужна версия ядра {entry.min_core_version}, сейчас {settings.app_version}",
            "IncompatibleCore",
        )
    data = _download_bytes(entry.download_url)
    digest = hashlib.sha256(data).hexdigest()
    if digest != entry.sha256:
        raise ModuleInstallError("контрольная сумма модуля не совпала", "ChecksumMismatch")
    with tempfile.TemporaryDirectory() as temp:
        extracted = Path(temp) / "extract"
        extracted.mkdir()
        _safe_extract(data, extracted)
        module_root = _find_module_root(extracted)
        manifest = _parse_manifest(module_root / "module.json")
        if manifest.id != entry.id:
            raise ModuleInstallError("id модуля в архиве не совпадает с каталогом", "IdMismatch")
        if manifest.version != entry.version:
            raise ModuleInstallError(
                "версия модуля в архиве не совпадает с каталогом", "VersionMismatch"
            )
        if not manifest.compatible_with(settings.app_version):
            raise ModuleInstallError(
                f"нужна версия ядра {manifest.min_core_version}, сейчас {settings.app_version}",
                "IncompatibleCore",
            )
        if manifest.frontend_entry and not (module_root / manifest.frontend_entry).is_file():
            raise ModuleInstallError("в архиве нет точки входа frontend", "BadArchive")
        target = module_version_dir(settings, manifest.id, manifest.version)
        if target.exists():
            shutil.rmtree(target)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(module_root, target)
        # Старые версии того же модуля больше не нужны: состояние указывает на новую.
        for sibling in target.parent.iterdir():
            if sibling.is_dir() and sibling != target:
                shutil.rmtree(sibling, ignore_errors=True)
    state = read_state(settings)
    state[manifest.id] = {
        "version": manifest.version,
        "enabled": True,
        "checksum": digest,
        "source": "catalog",
        "installed_at": datetime.now(UTC).isoformat(),
    }
    write_state(settings, state)
    return InstalledModule(
        manifest=manifest,
        root=target,
        enabled=True,
        checksum=digest,
        source="catalog",
        installed_at=str(state[manifest.id]["installed_at"]),
    )


def set_enabled(settings: Settings, module_id: str, enabled: bool) -> InstalledModule:
    state = read_state(settings)
    record = state.get(module_id)
    if not isinstance(record, dict):
        raise ModuleInstallError(f"модуль {module_id} не установлен", "ModuleNotInstalled")
    record["enabled"] = enabled
    write_state(settings, state)
    item = find_installed(settings, module_id)
    if item is None:
        raise ModuleInstallError(f"модуль {module_id} не установлен", "ModuleNotInstalled")
    return item


def remove_module(settings: Settings, module_id: str) -> None:
    state = read_state(settings)
    if module_id not in state:
        raise ModuleInstallError(f"модуль {module_id} не установлен", "ModuleNotInstalled")
    state.pop(module_id)
    write_state(settings, state)
    root = installed_root(settings)
    if not root.is_dir():
        return
    for entry in root.iterdir():
        if entry.is_dir() and not entry.is_symlink() and entry.name == module_id:
            shutil.rmtree(entry, ignore_errors=True)


__all__ = [
    "InstalledModule",
    "ModuleInstallError",
    "catalog_url",
    "fetch_catalog",
    "find_installed",
    "frontend_asset_path",
    "install_from_catalog",
    "installed_migration_locations",
    "installed_root",
    "list_installed",
    "load_installed_modules",
    "load_module_backend",
    "module_version_dir",
    "read_state",
    "remove_module",
    "resolve_modules_dir",
    "set_enabled",
    "write_state",
]
