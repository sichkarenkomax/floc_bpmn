"""6.5/6.6: публичные «О программе» и проверка обновлений."""

from __future__ import annotations

from typing import Any

from app.api.routes import updates as updates_route
from app.core.config import Settings
from app.main import create_app
from httpx import ASGITransport, AsyncClient


async def test_about_is_public_and_lists_compatibility_and_build_tools() -> None:
    app = create_app(Settings(environment="production"))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get("/api/v1/about")
    assert response.status_code == 200
    body = response.json()
    assert body["name"].startswith("FLOC")
    assert body["built_with"] == ["Freebuff", "OpenCode"]
    assert any("Bizagi" in item for item in body["compatibility"])
    assert any("StormBPMN" in item for item in body["compatibility"])
    assert body["groups"]


async def test_updates_reports_newer_release(monkeypatch: Any) -> None:
    async def fake_latest(_settings: Settings, *, refresh: bool = False) -> dict[str, Any]:
        return {
            "tag_name": "v0.7",
            "html_url": "https://github.com/example/releases/v0.7",
            "body": "Новая версия",
            "published_at": "2026-12-05T12:00:00Z",
        }

    monkeypatch.setattr(updates_route, "_fetch_latest", fake_latest)
    app = create_app(Settings(environment="production", app_version="0.3.0"))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get("/api/v1/updates")
    assert response.status_code == 200
    body = response.json()
    assert body["update_available"] is True
    assert body["latest_version"] == "0.7"
    assert body["notes"] == "Новая версия"
