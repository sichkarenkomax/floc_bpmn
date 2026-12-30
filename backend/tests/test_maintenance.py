"""Обслуживание: резервные копии БД и обновление из интерфейса."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import pytest
from app.api.deps import get_session
from app.api.routes import maintenance
from app.core.config import Settings, get_settings
from app.db.base import Base
from app.main import create_app
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

API = "/api/v1"


@asynccontextmanager
async def _app_client(settings: Settings | None = None) -> AsyncIterator[AsyncClient]:
    engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(engine, expire_on_commit=False)

    async def override_session() -> AsyncIterator[AsyncSession]:
        async with factory() as session:
            yield session

    config = settings or Settings(
        environment="test", auth_allow_anonymous=True, registration_enabled=True
    )
    app = create_app(config)
    app.dependency_overrides[get_session] = override_session
    app.dependency_overrides[get_settings] = lambda: config
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        yield client
    await engine.dispose()


@pytest.fixture
async def client(tmp_path: Any) -> AsyncIterator[AsyncClient]:
    settings = Settings(
        environment="test",
        auth_allow_anonymous=True,
        registration_enabled=True,
        backup_dir=str(tmp_path),
        database_url="sqlite+aiosqlite://",
    )
    async with _app_client(settings) as async_client:
        yield async_client


async def test_maintenance_endpoints_require_admin() -> None:
    settings = Settings(environment="production", auth_allow_anonymous=False)
    async with _app_client(settings) as api:
        for path in (f"{API}/admin/backups", f"{API}/admin/update/status"):
            response = await api.get(path)
            assert response.status_code == 401
        started = await api.post(f"{API}/admin/update", json={})
        assert started.status_code == 401
        assert (
            await api.delete(f"{API}/admin/backups/floc-db-20261218-120000.sql.gz")
        ).status_code == 401


async def test_backups_on_sqlite_unavailable(client: AsyncClient) -> None:
    listing = await client.get(f"{API}/admin/backups")
    assert listing.status_code == 200
    assert listing.json() == []

    created = await client.post(f"{API}/admin/backups")
    assert created.status_code == 503
    assert created.json()["detail"]["code"] == "BackupUnavailable"


async def test_backup_name_is_validated(client: AsyncClient, tmp_path: Any) -> None:
    settings = Settings(
        environment="test",
        auth_allow_anonymous=True,
        registration_enabled=True,
        backup_dir=str(tmp_path),
        database_url="sqlite+aiosqlite://",
    )
    backup = tmp_path / "floc-db-20261218-120000.sql.gz"
    backup.write_bytes(b"dump")
    async with _app_client(settings) as api:
        listing = await api.get(f"{API}/admin/backups")
        assert listing.status_code == 200
        names = [item["name"] for item in listing.json()]
        assert names == [backup.name]

        bad = await api.get(f"{API}/admin/backups/..%2Fsecret/download")
        assert bad.status_code == 404
        deleted = await api.delete(f"{API}/admin/backups/{backup.name}")
        assert deleted.status_code == 204
        assert not backup.exists()


async def test_update_unavailable_without_updater(client: AsyncClient) -> None:
    status = await client.get(f"{API}/admin/update/status")
    assert status.status_code == 200
    body = status.json()
    assert body["available"] is False
    assert body["state"] == "unavailable"

    started = await client.post(f"{API}/admin/update", json={})
    assert started.status_code == 503


async def test_update_proxy_calls_updater(monkeypatch: Any) -> None:
    settings = Settings(
        environment="test",
        auth_allow_anonymous=True,
        registration_enabled=True,
        update_updater_url="http://updater:8090",
        update_updater_token="secret",
        backup_dir="/tmp/floc-backups-test",
    )

    calls: list[tuple[str, str, dict[str, object] | None]] = []

    def fake_request(
        _settings: Settings, method: str, path: str, payload: dict[str, object] | None = None
    ) -> dict[str, object]:
        calls.append((method, path, payload))
        if path == "/status":
            return {"available": True, "state": "idle"}
        return {
            "available": True,
            "state": "starting",
            "version": str((payload or {}).get("version")),
        }

    monkeypatch.setattr(maintenance, "_updater_request", fake_request)
    async with _app_client(settings) as api:
        status = await api.get(f"{API}/admin/update/status")
        assert status.json() == {
            "available": True,
            "running": False,
            "state": "idle",
            "version": None,
            "message": None,
            "progress": 0,
            "started_at": None,
            "finished_at": None,
            "log": "",
        }
        started = await api.post(f"{API}/admin/update", json={"version": "v0.5.0"})
        assert started.status_code == 200
        assert started.json()["state"] == "starting"
        assert started.json()["version"] == "v0.5.0"

        # Патч-версия из четырёх чисел принимается (v0.6.3.2).
        four = await api.post(f"{API}/admin/update", json={"version": "v0.6.3.2"})
        assert four.status_code == 200
        assert four.json()["version"] == "v0.6.3.2"

        bad = await api.post(f"{API}/admin/update", json={"version": "latest; rm -rf /"})
        assert bad.status_code == 400
        assert bad.json()["detail"]["code"] == "BadVersion"
        assert "latest; rm -rf /" in bad.json()["detail"]["message"]
    assert ("POST", "/run", {"version": "v0.5.0"}) in calls


async def test_update_terminal_status_is_cleared_after_read(monkeypatch: Any) -> None:
    settings = Settings(
        environment="test",
        auth_allow_anonymous=True,
        registration_enabled=True,
        update_updater_url="http://updater:8090",
        update_updater_token="secret",
    )
    calls: list[tuple[str, str]] = []

    def fake_request(
        _settings: Settings, method: str, path: str, payload: dict[str, object] | None = None
    ) -> dict[str, object]:
        calls.append((method, path))
        if path == "/status":
            return {
                "available": True,
                "state": "failed",
                "version": "v0.6.9",
                "progress": 40,
                "message": "ошибка обновления (код 1)",
            }
        return {"ok": True}

    monkeypatch.setattr(maintenance, "_updater_request", fake_request)
    async with _app_client(settings) as api:
        failed = await api.get(f"{API}/admin/update/status")
        assert failed.status_code == 200
        body = failed.json()
        assert body["state"] == "failed"
        assert body["running"] is False
        assert body["message"] == "ошибка обновления (код 1)"
    assert calls == [("GET", "/status"), ("POST", "/clear")]


async def test_update_running_status_is_not_cleared(monkeypatch: Any) -> None:
    settings = Settings(
        environment="test",
        auth_allow_anonymous=True,
        registration_enabled=True,
        update_updater_url="http://updater:8090",
        update_updater_token="secret",
    )
    calls: list[tuple[str, str]] = []

    def fake_request(
        _settings: Settings, method: str, path: str, payload: dict[str, object] | None = None
    ) -> dict[str, object]:
        calls.append((method, path))
        return {"available": True, "state": "running", "progress": 55}

    monkeypatch.setattr(maintenance, "_updater_request", fake_request)
    async with _app_client(settings) as api:
        running = await api.get(f"{API}/admin/update/status")
        assert running.json()["running"] is True
    assert calls == [("GET", "/status")]


async def test_update_without_version_and_without_github(monkeypatch: Any) -> None:
    settings = Settings(
        environment="test",
        auth_allow_anonymous=True,
        registration_enabled=True,
        update_updater_url="http://updater:8090",
        update_updater_token="secret",
    )

    async def no_release(_settings: Settings, *, refresh: bool = False) -> None:
        return None

    monkeypatch.setattr(maintenance, "_fetch_latest", no_release)
    async with _app_client(settings) as api:
        unknown = await api.post(f"{API}/admin/update", json={})
    assert unknown.status_code == 502
    assert unknown.json()["detail"]["code"] == "VersionUnknown"
