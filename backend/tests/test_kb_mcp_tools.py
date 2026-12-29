"""База знаний через MCP: регистрация инструментов и вызовы JSON-RPC."""

from __future__ import annotations

import json
import shutil
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from app.api.deps import get_session
from app.core.config import Settings, get_settings
from app.core.mcp_tools import all_tools
from app.core.module_manager import write_state
from app.db.base import Base
from app.main import create_app
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

API = "/api/v1"
PASSWORD = "correct-horse-battery"
REPO_ROOT = Path(__file__).resolve().parents[2]
MODULES = {"kb": "0.3.1", "mcp": "0.3.0"}


def _install(tmp_path: Path) -> Settings:
    target = tmp_path / "modules"
    state: dict[str, Any] = {}
    for module_id, version in MODULES.items():
        version_dir = target / "installed" / module_id / version
        version_dir.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(REPO_ROOT / "modules" / module_id, version_dir)
        state[module_id] = {
            "version": version,
            "enabled": True,
            "checksum": "",
            "source": "catalog",
            "installed_at": "",
        }
    settings = Settings(
        environment="test",
        auth_allow_anonymous=False,
        modules_dir=str(target),
        database_url="sqlite+aiosqlite://",
    )
    write_state(settings, state)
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


def _headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}


def _rpc(name: str, arguments: dict[str, Any], request_id: int = 1) -> dict[str, Any]:
    return {
        "jsonrpc": "2.0",
        "id": request_id,
        "method": "tools/call",
        "params": {"name": name, "arguments": arguments},
    }


async def _register(client: AsyncClient, email: str) -> str:
    response = await client.post(
        f"{API}/auth/register",
        json={"email": email, "password": PASSWORD, "display_name": email},
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return str(body["token"])


async def test_kb_tools_are_served_by_mcp(tmp_path: Path) -> None:
    settings = _install(tmp_path)
    engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool)
    factory = async_sessionmaker(engine, expire_on_commit=False)
    try:
        async with _client(settings, factory) as api:
            # Таблицы модулей появляются в metadata после загрузки паспортов.
            async with engine.begin() as connection:
                await connection.run_sync(Base.metadata.create_all)
            token = await _register(api, "kb-mcp@example.com")
            headers = _headers(token)

            registered = {tool.name for tool in all_tools()}
            expected = {
                "list_kb_spaces",
                "search_kb",
                "get_kb_page",
                "create_kb_page",
                "update_kb_page",
            }
            assert expected <= registered

            listing = await api.post(
                f"{API}/mcp",
                json={"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}},
                headers=headers,
            )
            assert listing.status_code == 200, listing.text
            names = [item["name"] for item in listing.json()["result"]["tools"]]
            assert "search_kb" in names
            assert "create_kb_page" in names

            space = await api.post(
                f"{API}/kb/spaces",
                json={"name": "MCP", "description": ""},
                headers=headers,
            )
            assert space.status_code == 201, space.text
            space_id = space.json()["id"]

            created = await api.post(
                f"{API}/mcp",
                json=_rpc(
                    "create_kb_page",
                    {
                        "space": space_id,
                        "title": "Регламент",
                        "content_md": "# Шаги\n\nПроверить заявку.",
                    },
                ),
                headers=headers,
            )
            assert created.status_code == 200, created.text
            created_result = created.json()["result"]
            assert created_result["isError"] is False
            page = json.loads(created_result["content"][0]["text"])
            assert page["version"] == 1
            assert page["space"] == "MCP"

            search = await api.post(
                f"{API}/mcp",
                json=_rpc("search_kb", {"query": "заявку"}),
                headers=headers,
            )
            assert search.status_code == 200
            found = json.loads(search.json()["result"]["content"][0]["text"])
            assert [item["id"] for item in found["items"]] == [page["id"]]

            updated = await api.post(
                f"{API}/mcp",
                json=_rpc(
                    "update_kb_page",
                    {"page_id": page["id"], "content_md": "# Шаги\n\nНовый текст."},
                ),
                headers=headers,
            )
            assert updated.status_code == 200
            updated_page = json.loads(updated.json()["result"]["content"][0]["text"])
            assert updated_page["version"] == 2
            assert updated_page["title"] == "Регламент"

            fetched = await api.post(
                f"{API}/mcp",
                json=_rpc("get_kb_page", {"page_id": page["id"]}),
                headers=headers,
            )
            fetched_page = json.loads(fetched.json()["result"]["content"][0]["text"])
            assert fetched_page["content_md"].endswith("Новый текст.")

            spaces = await api.post(
                f"{API}/mcp",
                json=_rpc("list_kb_spaces", {}),
                headers=headers,
            )
            spaces_body = json.loads(spaces.json()["result"]["content"][0]["text"])
            assert spaces_body["items"][0]["pages"] == 1
    finally:
        await engine.dispose()
