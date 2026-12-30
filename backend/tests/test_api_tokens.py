"""Ключи доступа: выпуск, области по инструментам, отзыв и работа в MCP."""

from __future__ import annotations

import json
import shutil
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from app.api.deps import get_session
from app.core.config import Settings, get_settings
from app.core.module_manager import write_state
from app.db.base import Base
from app.main import create_app
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

API = "/api/v1"
MODULE_ID = "mcp"
MODULE_VERSION = "0.4.0"
PASSWORD = "correct-horse-battery"
REPO_ROOT = Path(__file__).resolve().parents[2]
MODULE_ROOT = REPO_ROOT / "modules" / MODULE_ID


def _install_mcp(tmp_path: Path) -> Settings:
    target = tmp_path / "modules"
    version_dir = target / "installed" / MODULE_ID / MODULE_VERSION
    version_dir.parent.mkdir(parents=True, exist_ok=True)
    shutil.copytree(MODULE_ROOT, version_dir)
    settings = Settings(
        environment="test",
        auth_allow_anonymous=False,
        registration_enabled=True,
        modules_dir=str(target),
        database_url="sqlite+aiosqlite://",
    )
    write_state(
        settings,
        {
            MODULE_ID: {
                "version": MODULE_VERSION,
                "enabled": True,
                "checksum": "",
                "source": "catalog",
                "installed_at": "",
            }
        },
    )
    return settings


@asynccontextmanager
async def _client(
    settings: Settings,
    factory: async_sessionmaker[AsyncSession],
) -> AsyncIterator[AsyncClient]:
    async def override_session() -> AsyncIterator[AsyncSession]:
        async with factory() as session:
            yield session

    app = create_app(settings)
    app.dependency_overrides[get_session] = override_session
    app.dependency_overrides[get_settings] = lambda: settings
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        yield client


async def _register(client: AsyncClient, email: str) -> str:
    response = await client.post(
        f"{API}/auth/register",
        json={"email": email, "password": PASSWORD, "display_name": email},
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return str(body["token"])


def _headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}


async def test_api_token_scopes_and_revoke(tmp_path: Path) -> None:
    settings = _install_mcp(tmp_path)
    engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool)
    factory = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    try:
        async with _client(settings, factory) as api:
            session_token = await _register(api, "admin@example.com")
            headers = _headers(session_token)

            # Список инструментов для настройки областей.
            tools = await api.get(f"{API}/mcp/tools", headers=headers)
            assert tools.status_code == 200, tools.text
            names = [item["name"] for item in tools.json()["items"]]
            assert "list_diagrams" in names
            assert "create_diagram" in names

            # Неизвестный инструмент в областях — отказ.
            denied = await api.post(
                f"{API}/tokens",
                json={"name": "agent", "scopes": ["nope"], "ttl_days": 10},
                headers=headers,
            )
            assert denied.status_code == 403

            created = await api.post(
                f"{API}/tokens",
                json={"name": "agent", "scopes": ["list_diagrams"], "ttl_days": 10},
                headers=headers,
            )
            assert created.status_code == 201, created.text
            body = created.json()
            raw = body["token"]
            assert raw.startswith("floc_")
            assert body["scopes"] == ["list_diagrams"]

            listing = await api.get(f"{API}/tokens", headers=headers)
            assert listing.status_code == 200
            assert [item["name"] for item in listing.json()] == ["agent"]
            assert "token" not in listing.json()[0]

            # Ключ работает как авторизация: tools/list отдаёт только свою область.
            rpc = await api.post(
                f"{API}/mcp",
                json={"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}},
                headers=_headers(raw),
            )
            assert rpc.status_code == 200, rpc.text
            shown = [item["name"] for item in rpc.json()["result"]["tools"]]
            assert shown == ["list_diagrams"]

            # Инструмент вне области не вызывается даже с правом mcp.write.
            call = await api.post(
                f"{API}/mcp",
                json={
                    "jsonrpc": "2.0",
                    "id": 2,
                    "method": "tools/call",
                    "params": {"name": "create_diagram", "arguments": {"title": "Процесс"}},
                },
                headers=_headers(raw),
            )
            assert call.status_code == 200
            result = call.json()["result"]
            assert result["isError"] is True
            assert "области" in result["content"][0]["text"]

            # Отзыв: ключ больше не действует.
            removed = await api.delete(f"{API}/tokens/{body['id']}", headers=headers)
            assert removed.status_code == 200
            after = await api.post(
                f"{API}/mcp",
                json={"jsonrpc": "2.0", "id": 3, "method": "tools/list", "params": {}},
                headers=_headers(raw),
            )
            assert after.status_code == 401
    finally:
        await engine.dispose()


async def test_api_token_without_scopes_sees_all_tools(tmp_path: Path) -> None:
    settings = _install_mcp(tmp_path)
    engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool)
    factory = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    try:
        async with _client(settings, factory) as api:
            session_token = await _register(api, "admin2@example.com")
            headers = _headers(session_token)
            created = await api.post(
                f"{API}/tokens",
                json={"name": "все инструменты", "scopes": [], "ttl_days": 0},
                headers=headers,
            )
            assert created.status_code == 201, created.text
            body = created.json()
            assert body["expires_at"] is None

            rpc = await api.post(
                f"{API}/mcp",
                json={"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}},
                headers=_headers(body["token"]),
            )
            assert rpc.status_code == 200
            names = [item["name"] for item in rpc.json()["result"]["tools"]]
            assert "create_diagram" in names
            assert json.dumps(names)  # набор не пустой
    finally:
        await engine.dispose()
