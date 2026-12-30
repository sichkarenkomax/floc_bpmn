"""Пункт 10 аудита: анонимный refresh обновлений и частота обращений к GitHub."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import pytest
from app.api.deps import get_session
from app.api.routes import updates as updates_route
from app.core.config import Settings
from app.db.base import Base
from app.main import create_app
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

API = "/api/v1"
PASSWORD = "correct-horse-battery"
RELEASE: dict[str, Any] = {
    "tag_name": "v0.9",
    "html_url": "https://github.com/example/releases/v0.9",
    "body": "Новая версия",
    "published_at": "2026-12-20T12:00:00Z",
}
MODULE_RELEASE: dict[str, Any] = {
    "tag_name": "kb-v0.7.0",
    "html_url": "https://github.com/example/releases/kb-v0.7.0",
    "body": "Релиз модуля",
    "published_at": "2026-12-29T12:00:00Z",
}


@pytest.fixture(autouse=True)
def _clear_update_cache() -> Any:
    updates_route._cache.clear()
    updates_route._last_remote.clear()
    yield
    updates_route._cache.clear()
    updates_route._last_remote.clear()


@asynccontextmanager
async def _client() -> AsyncIterator[AsyncClient]:
    engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(engine, expire_on_commit=False)

    async def override_session() -> AsyncIterator[AsyncSession]:
        async with factory() as session:
            yield session

    app = create_app(Settings(environment="test", app_version="0.1.0"))
    app.dependency_overrides[get_session] = override_session
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        yield client
    await engine.dispose()


@pytest.fixture
async def client() -> AsyncIterator[AsyncClient]:
    async with _client() as async_client:
        yield async_client


async def _admin_token(client: AsyncClient) -> str:
    response = await client.post(
        f"{API}/auth/register",
        json={"email": "admin@example.com", "password": PASSWORD, "display_name": "Админ"},
    )
    assert response.status_code == 201, response.text
    token: str = response.json()["token"]
    return token


def _counting_fetch(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    calls: list[str] = []

    def fake(repository: str) -> dict[str, Any]:
        calls.append(repository)
        return dict(RELEASE)

    monkeypatch.setattr(updates_route, "_fetch_latest_sync", fake)
    return calls


async def test_anonymous_refresh_is_forbidden_and_does_not_call_github(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls = _counting_fetch(monkeypatch)

    response = await client.get(f"{API}/updates?refresh=true")

    assert response.status_code == 403
    assert response.json()["detail"]["code"] == "Forbidden"
    assert calls == []


async def test_anonymous_get_uses_cache(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls = _counting_fetch(monkeypatch)

    first = await client.get(f"{API}/updates")
    second = await client.get(f"{API}/updates")

    assert first.status_code == 200
    assert first.json()["latest_version"] == "0.9"
    assert second.status_code == 200
    assert calls == ["sichkarenkomax/floc_bpmn"]


async def test_admin_can_refresh_but_github_is_throttled(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls = _counting_fetch(monkeypatch)
    token = await _admin_token(client)
    headers = {"Authorization": f"Bearer {token}"}

    first = await client.get(f"{API}/updates?refresh=true", headers=headers)
    assert first.status_code == 200, first.text
    assert len(calls) == 1

    # Повторный refresh в пределах минуты отдаёт кеш и не ходит в GitHub.
    second = await client.get(f"{API}/updates?refresh=true", headers=headers)
    assert second.status_code == 200
    assert len(calls) == 1


def test_module_release_is_not_a_platform_release() -> None:
    assert updates_route.is_platform_release_tag("v0.7.3")
    assert updates_route.is_platform_release_tag("0.7.3")
    assert not updates_route.is_platform_release_tag("kb-v0.7.0")
    assert not updates_route.is_platform_release_tag("mcp-v0.4.0")


def test_module_release_is_skipped_when_platform_release_exists() -> None:
    picked = updates_route.pick_platform_release([MODULE_RELEASE, RELEASE])

    assert picked is not None
    assert picked["tag_name"] == "v0.9"
    assert updates_route.pick_platform_release([MODULE_RELEASE]) is None


async def test_module_release_does_not_offer_platform_update(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def only_module(repository: str) -> dict[str, Any] | None:
        return updates_route.pick_platform_release([MODULE_RELEASE])

    monkeypatch.setattr(updates_route, "_fetch_latest_sync", only_module)

    response = await client.get(f"{API}/updates")

    assert response.status_code == 200
    body = response.json()
    assert body["update_available"] is False
    assert body["checked"] is False
    assert body["latest_version"] == body["current_version"]
