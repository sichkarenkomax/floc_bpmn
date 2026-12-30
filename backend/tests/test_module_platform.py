"""Платформа внешних модулей: каталог, установка, состояние и загрузка (v0.7)."""

from __future__ import annotations

import hashlib
import io
import json
import sqlite3
import tarfile
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import pytest
from app.api.deps import get_session
from app.core.config import Settings, get_settings
from app.core.module_manager import read_state, write_state
from app.core.module_manifest import ModuleManifest, version_at_least
from app.db.base import Base
from app.main import create_app
from httpx import ASGITransport, AsyncClient
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

API = "/api/v1"

BACKEND_SOURCE = """from fastapi import APIRouter


def create_module():
    from app.core.contracts import ModuleSpec

    router = APIRouter(prefix="/demo", tags=["demo"])

    @router.get("/ping")
    async def ping() -> dict[str, str]:
        return {"ok": "1"}

    return ModuleSpec(name="demo", title="Демо", table_prefix="demo_", router=router)
"""

FRONTEND_SOURCE = "export default function Demo() { return null; }\n"


def _archive_bytes(files: dict[str, bytes]) -> bytes:
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as archive:
        for name, data in files.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            archive.addfile(info, io.BytesIO(data))
    return buffer.getvalue()


def _module_files(
    *,
    module_id: str = "demo",
    version: str = "0.1.0",
    min_core_version: str = "0.6.0",
    extra: dict[str, bytes] | None = None,
) -> dict[str, bytes]:
    manifest = {
        "id": module_id,
        "name": "Демо",
        "version": version,
        "description": "Тестовый модуль",
        "min_core_version": min_core_version,
        "permissions": [{"key": f"{module_id.removesuffix('x')}.read", "title": "Чтение"}],
        "backend": "backend",
        "frontend_entry": "frontend/module.js",
    }
    files = {
        "module.json": json.dumps(manifest, ensure_ascii=False).encode("utf-8"),
        "backend/__init__.py": BACKEND_SOURCE.encode("utf-8"),
        "frontend/module.js": FRONTEND_SOURCE.encode("utf-8"),
    }
    if extra:
        files.update(extra)
    return files


def _write_catalog(
    tmp_path: Path,
    *,
    files: dict[str, bytes] | None = None,
    sha256: str | None = None,
    entry_overrides: dict[str, Any] | None = None,
) -> tuple[Path, str]:
    data = _archive_bytes(files or _module_files())
    digest = sha256 or hashlib.sha256(data).hexdigest()
    archive = tmp_path / "module.tar.gz"
    archive.write_bytes(data)
    entry: dict[str, Any] = {
        "id": "demo",
        "name": "Демо",
        "version": "0.1.0",
        "description": "Тестовый модуль",
        "min_core_version": "0.6.0",
        "permissions": [{"key": "demo.read", "title": "Чтение"}],
        "frontend_entry": "frontend/module.js",
        "download_url": archive.as_uri(),
        "sha256": digest,
    }
    if entry_overrides:
        entry.update(entry_overrides)
    catalog = tmp_path / "catalog.json"
    catalog.write_text(json.dumps({"modules": [entry]}, ensure_ascii=False), encoding="utf-8")
    return catalog, digest


@asynccontextmanager
async def _app_client(settings: Settings) -> AsyncIterator[AsyncClient]:
    engine = create_async_engine(settings.database_url, poolclass=StaticPool)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(engine, expire_on_commit=False)

    async def override_session() -> AsyncIterator[AsyncSession]:
        async with factory() as session:
            yield session

    app = create_app(settings)
    app.dependency_overrides[get_session] = override_session
    app.dependency_overrides[get_settings] = lambda: settings
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        yield client
    await engine.dispose()


def _settings(tmp_path: Path, catalog: Path) -> Settings:
    return Settings(
        environment="test",
        auth_allow_anonymous=True,
        registration_enabled=True,
        modules_dir=str(tmp_path / "modules"),
        modules_catalog_url=catalog.as_uri(),
        database_url="sqlite+aiosqlite://",
    )


def test_manifest_validation_and_compatibility() -> None:
    manifest = ModuleManifest.model_validate(
        {
            "id": "kb",
            "name": "База знаний",
            "version": "0.1.0",
            "min_core_version": "0.7.0",
            "permissions": [{"key": "kb.read", "title": "Чтение"}],
        }
    )
    assert manifest.compatible_with("0.7.0")
    assert not manifest.compatible_with("0.6.3.3")
    assert version_at_least("0.7.0", "0.7")
    with pytest.raises(ValidationError):
        ModuleManifest.model_validate({"id": "KB", "name": "x", "version": "1"})
    with pytest.raises(ValidationError):
        ModuleManifest.model_validate(
            {"id": "kb", "name": "x", "version": "1", "backend": "../secret"}
        )


async def test_install_enable_disable_uninstall_flow(tmp_path: Path) -> None:
    catalog, _digest = _write_catalog(tmp_path)
    settings = _settings(tmp_path, catalog)

    async with _app_client(settings) as api:
        assert (await api.get(f"{API}/modules")).json() == []
        assert (await api.get(f"{API}/demo/ping")).status_code == 404

        listing = await api.get(f"{API}/admin/modules")
        assert listing.status_code == 200
        body = listing.json()
        assert body["catalog_checked"] is True
        assert body["catalog_error"] is None
        assert body["items"][0]["id"] == "demo"
        assert body["items"][0]["installed"] is False
        assert body["items"][0]["permissions"] == [{"key": "demo.read", "title": "Чтение"}]

        installed = await api.post(f"{API}/admin/modules/demo/install", json={})
        assert installed.status_code == 200, installed.text
        payload = installed.json()
        assert payload["version"] == "0.1.0"
        assert payload["installed"] is True
        assert payload["enabled"] is True
        assert payload["restart_required"] is False

        state = read_state(settings)
        assert state["demo"]["version"] == "0.1.0"
        assert state["demo"]["enabled"] is True
        root = tmp_path / "modules" / "installed" / "demo" / "0.1.0"
        assert (root / "module.json").is_file()
        assert (root / "frontend" / "module.js").is_file()

        asset = await api.get(f"{API}/modules/demo/assets/frontend/module.js")
        assert asset.status_code == 200
        assert asset.text == FRONTEND_SOURCE
        hidden = await api.get(f"{API}/modules/demo/assets/backend/__init__.py")
        assert hidden.status_code == 404
        traversal = await api.get(f"{API}/modules/demo/assets/frontend/%2e%2e/%2e%2e/module.json")
        assert traversal.status_code == 404

        # Модуль включился без перезапуска backend.
        modules = (await api.get(f"{API}/modules")).json()
        assert [item["name"] for item in modules] == ["demo"]
        assert modules[0]["version"] == "0.1.0"
        assert modules[0]["source"] == "installed"
        assert modules[0]["has_frontend"] is True
        assert modules[0]["permissions"] == [{"key": "demo.read", "title": "Чтение"}]
        assert (await api.get(f"{API}/demo/ping")).json() == {"ok": "1"}

        disabled = await api.post(f"{API}/admin/modules/demo/disable")
        assert disabled.status_code == 200
        assert disabled.json()["enabled"] is False
        assert disabled.json()["restart_required"] is False
        assert (await api.get(f"{API}/modules")).json() == []
        assert (await api.get(f"{API}/demo/ping")).status_code == 404

        enabled = await api.post(f"{API}/admin/modules/demo/enable")
        assert enabled.status_code == 200
        assert enabled.json()["restart_required"] is False
        assert (await api.get(f"{API}/demo/ping")).status_code == 200

        removed = await api.post(f"{API}/admin/modules/demo/uninstall")
        assert removed.status_code == 200
        assert removed.json()["installed"] is False
        assert removed.json()["restart_required"] is False
        assert read_state(settings) == {}
        assert not (tmp_path / "modules" / "installed" / "demo").exists()
        assert (await api.get(f"{API}/modules")).json() == []
        assert (await api.get(f"{API}/demo/ping")).status_code == 404

    # После перезапуска backend состояние сохраняется.
    async with _app_client(settings) as api:
        assert (await api.get(f"{API}/demo/ping")).status_code == 404
        assert (await api.get(f"{API}/modules")).json() == []


async def test_update_reloads_module_without_restart(tmp_path: Path) -> None:
    catalog, _digest = _write_catalog(tmp_path)
    settings = _settings(tmp_path, catalog)
    async with _app_client(settings) as api:
        first = await api.post(f"{API}/admin/modules/demo/install", json={})
        assert first.status_code == 200, first.text
        assert (await api.get(f"{API}/demo/ping")).json() == {"ok": "1"}

        new_source = BACKEND_SOURCE.replace('"1"', '"2"')
        files = _module_files(
            version="0.2.0",
            extra={"backend/__init__.py": new_source.encode("utf-8")},
        )
        _write_catalog(tmp_path, files=files, entry_overrides={"version": "0.2.0"})
        second = await api.post(f"{API}/admin/modules/demo/install", json={"version": "0.2.0"})
        assert second.status_code == 200, second.text
        assert second.json()["version"] == "0.2.0"
        assert second.json()["restart_required"] is False
        assert (await api.get(f"{API}/modules")).json()[0]["version"] == "0.2.0"
        assert (await api.get(f"{API}/demo/ping")).json() == {"ok": "2"}


async def test_install_checksum_and_compatibility_errors(tmp_path: Path) -> None:
    catalog, _digest = _write_catalog(tmp_path, sha256="0" * 64)
    settings = _settings(tmp_path, catalog)
    async with _app_client(settings) as api:
        bad = await api.post(f"{API}/admin/modules/demo/install", json={})
    assert bad.status_code == 400
    assert bad.json()["detail"]["code"] == "ChecksumMismatch"
    assert read_state(settings) == {}

    incompatible_catalog, _ = _write_catalog(
        tmp_path,
        entry_overrides={"min_core_version": "99.0.0"},
    )
    settings = _settings(tmp_path, incompatible_catalog)
    async with _app_client(settings) as api:
        incompatible = await api.post(f"{API}/admin/modules/demo/install", json={})
        unknown = await api.post(f"{API}/admin/modules/other/install", json={})
    assert incompatible.status_code == 400
    assert incompatible.json()["detail"]["code"] == "IncompatibleCore"
    assert unknown.status_code == 404
    assert unknown.json()["detail"]["code"] == "ModuleNotFound"


async def test_install_rejects_unsafe_archive(tmp_path: Path) -> None:
    files = _module_files(extra={"../evil.txt": b"bad"})
    catalog, _digest = _write_catalog(tmp_path, files=files)
    settings = _settings(tmp_path, catalog)
    async with _app_client(settings) as api:
        result = await api.post(f"{API}/admin/modules/demo/install", json={})
    assert result.status_code == 400
    assert result.json()["detail"]["code"] == "UnsafeArchive"
    assert not (tmp_path / "modules" / "evil.txt").exists()
    assert read_state(settings) == {}


async def test_install_requires_admin(tmp_path: Path) -> None:
    catalog, _digest = _write_catalog(tmp_path)
    settings = Settings(
        environment="test",
        auth_allow_anonymous=False,
        registration_enabled=True,
        modules_dir=str(tmp_path / "modules"),
        modules_catalog_url=catalog.as_uri(),
        database_url="sqlite+aiosqlite://",
    )
    async with _app_client(settings) as api:
        response = await api.post(f"{API}/admin/modules/demo/install", json={})
    assert response.status_code == 401


async def test_restart_requires_updater_and_proxies(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.api.routes import module_admin

    catalog, _digest = _write_catalog(tmp_path)
    settings = _settings(tmp_path, catalog)
    async with _app_client(settings) as api:
        unavailable = await api.post(f"{API}/admin/modules/restart")
    assert unavailable.status_code == 503
    assert unavailable.json()["detail"]["code"] == "RestartUnavailable"

    calls: list[tuple[str, str, dict[str, object] | None]] = []

    def fake_request(
        _settings: Settings, method: str, path: str, payload: dict[str, object] | None = None
    ) -> dict[str, object]:
        calls.append((method, path, payload))
        return {"ok": True, "restarting": True}

    monkeypatch.setattr(module_admin, "_updater_request", fake_request)
    proxy_settings = Settings(
        environment="test",
        auth_allow_anonymous=True,
        registration_enabled=True,
        modules_dir=str(tmp_path / "modules"),
        modules_catalog_url=catalog.as_uri(),
        update_updater_url="http://updater:8090",
        update_updater_token="secret",
        database_url="sqlite+aiosqlite://",
    )
    async with _app_client(proxy_settings) as api:
        result = await api.post(f"{API}/admin/modules/restart")
    assert result.status_code == 200
    assert result.json() == {"restarting": True}
    assert calls == [("POST", "/restart", {})]


DEMO_MIGRATION = """
import sqlalchemy as sa
from alembic import op

revision = "demo0001"
down_revision = "0025"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table("demo_item", sa.Column("id", sa.String(length=36), primary_key=True))


def downgrade() -> None:
    op.drop_table("demo_item")
"""


def _write_installed_module(settings: Settings) -> Path:
    """Установленный модуль demo с собственной веткой миграций (demo0001)."""
    root = Path(settings.modules_dir) / "installed" / "demo" / "0.1.0"
    (root / "backend").mkdir(parents=True)
    (root / "backend" / "__init__.py").write_text(BACKEND_SOURCE, encoding="utf-8")
    (root / "migrations" / "versions").mkdir(parents=True)
    (root / "migrations" / "versions" / "demo0001_initial.py").write_text(
        DEMO_MIGRATION, encoding="utf-8"
    )
    manifest = {
        "id": "demo",
        "name": "Демо",
        "version": "0.1.0",
        "min_core_version": "0.6.0",
        "permissions": [{"key": "demo.read", "title": "Чтение"}],
        "backend": "backend",
        "migrations": "migrations/versions",
    }
    (root / "module.json").write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
    write_state(
        settings,
        {"demo": {"version": "0.1.0", "enabled": True, "checksum": "test", "source": "catalog"}},
    )
    return root


def _prepare_db(db_path: Path) -> None:
    """База как после применения миграции модуля: ревизия demo0001 и его таблица."""
    with sqlite3.connect(db_path) as connection:
        connection.execute(
            "create table alembic_version (version_num varchar(32) not null primary key)"
        )
        connection.execute("insert into alembic_version (version_num) values ('demo0001')")
        connection.execute("create table demo_item (id varchar(36) not null primary key)")


def _db_state(db_path: Path) -> tuple[list[str], bool]:
    with sqlite3.connect(db_path) as connection:
        versions = [row[0] for row in connection.execute("select version_num from alembic_version")]
        has_item = (
            connection.execute(
                "select name from sqlite_master where type='table' and name='demo_item'"
            ).fetchone()
            is not None
        )
    return versions, has_item


def _file_settings(tmp_path: Path, catalog: Path, db_path: Path) -> Settings:
    return Settings(
        environment="test",
        auth_allow_anonymous=True,
        registration_enabled=True,
        modules_dir=str(tmp_path / "modules"),
        modules_catalog_url=catalog.as_uri(),
        database_url=f"sqlite+aiosqlite:///{db_path}",
    )


async def test_uninstall_without_drop_data_clears_module_revision(tmp_path: Path) -> None:
    catalog, _digest = _write_catalog(tmp_path)
    db_path = tmp_path / "app.db"
    settings = _file_settings(tmp_path, catalog, db_path)
    root = _write_installed_module(settings)
    _prepare_db(db_path)

    async with _app_client(settings) as api:
        response = await api.post(f"{API}/admin/modules/demo/uninstall", json={"drop_data": False})
    assert response.status_code == 200, response.text
    assert response.json()["installed"] is False
    assert not root.exists()
    versions, has_item = _db_state(db_path)
    assert versions == ["0025"]
    assert has_item is True


async def test_uninstall_with_drop_data_rolls_back_module_migrations(tmp_path: Path) -> None:
    catalog, _digest = _write_catalog(tmp_path)
    db_path = tmp_path / "app.db"
    settings = _file_settings(tmp_path, catalog, db_path)
    root = _write_installed_module(settings)
    _prepare_db(db_path)

    async with _app_client(settings) as api:
        response = await api.post(f"{API}/admin/modules/demo/uninstall", json={"drop_data": True})
    assert response.status_code == 200, response.text
    assert not root.exists()
    versions, has_item = _db_state(db_path)
    assert versions == ["0025"]
    assert has_item is False


async def test_reinstall_after_keeping_data_keeps_tables(tmp_path: Path) -> None:
    db_path = tmp_path / "app.db"
    settings_probe = _file_settings(tmp_path, tmp_path / "catalog.json", db_path)
    _write_installed_module(settings_probe)
    _prepare_db(db_path)
    manifest = json.dumps(
        {
            "id": "demo",
            "name": "Демо",
            "version": "0.1.0",
            "min_core_version": "0.6.0",
            "permissions": [{"key": "demo.read", "title": "Чтение"}],
            "backend": "backend",
            "migrations": "migrations/versions",
        },
        ensure_ascii=False,
    ).encode("utf-8")
    files = _module_files(
        extra={
            "module.json": manifest,
            "migrations/versions/demo0001_initial.py": DEMO_MIGRATION.encode("utf-8"),
        }
    )
    catalog, _digest = _write_catalog(tmp_path, files=files)
    settings = _file_settings(tmp_path, catalog, db_path)

    async with _app_client(settings) as api:
        removed = await api.post(f"{API}/admin/modules/demo/uninstall", json={"drop_data": False})
        assert removed.status_code == 200, removed.text
        again = await api.post(f"{API}/admin/modules/demo/install", json={})
    assert again.status_code == 200, again.text
    _versions, has_item = _db_state(db_path)
    assert has_item is True
