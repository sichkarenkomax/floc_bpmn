"""Пункт 1 аудита: права на папку при массовой выдаче и передаче владения."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import pytest
from app.api.deps import get_session
from app.core.config import Settings
from app.db.base import Base
from app.main import create_app
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

API = "/api/v1"
PASSWORD = "correct-horse-battery"


@asynccontextmanager
async def _client() -> AsyncIterator[AsyncClient]:
    engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(engine, expire_on_commit=False)

    async def override_session() -> AsyncIterator[AsyncSession]:
        async with factory() as session:
            yield session

    app = create_app(
        Settings(environment="test", auth_allow_anonymous=True, registration_enabled=True)
    )
    app.dependency_overrides[get_session] = override_session
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        yield client
    await engine.dispose()


@pytest.fixture
async def client() -> AsyncIterator[AsyncClient]:
    async with _client() as async_client:
        yield async_client


async def _register(client: AsyncClient, email: str, name: str) -> dict[str, Any]:
    response = await client.post(
        f"{API}/auth/register",
        json={"email": email, "password": PASSWORD, "display_name": name},
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


async def _group(client: AsyncClient, headers: dict[str, str], name: str) -> str:
    response = await client.post(f"{API}/admin/groups", json={"name": name}, headers=headers)
    assert response.status_code == 201, response.text
    group_id: str = response.json()["id"]
    return group_id


async def test_owner_of_diagram_cannot_grant_access_to_foreign_folder(
    client: AsyncClient,
) -> None:
    admin = await _register(client, "admin@example.com", "Админ")
    bob = await _register(client, "bob@example.com", "Борис")
    admin_headers = _bearer(admin["token"])

    folder = await client.post(
        f"{API}/folders", json={"name": "Архив админа"}, headers=admin_headers
    )
    folder_id = folder.json()["id"]
    group_id = await _group(client, admin_headers, "Отдел")

    created = await client.post(
        f"{API}/diagrams", json={"title": "Схема Бориса"}, headers=_bearer(bob["token"])
    )
    diagram_id = created.json()["id"]
    # Администратор переносит чужую схему в свою папку.
    moved = await client.post(
        f"{API}/diagrams/bulk",
        json={"action": "move", "ids": [diagram_id], "folder_id": folder_id},
        headers=admin_headers,
    )
    assert moved.status_code == 200, moved.text

    denied = await client.post(
        f"{API}/access/bulk",
        json={"diagram_ids": [diagram_id], "group_id": group_id, "role": "editor"},
        headers=_bearer(bob["token"]),
    )
    assert denied.status_code == 403, denied.text
    assert denied.json()["detail"]["code"] == "FolderForbidden"

    # Администратор управляет папкой: та же операция проходит.
    allowed = await client.post(
        f"{API}/access/bulk",
        json={"diagram_ids": [diagram_id], "group_id": group_id, "role": "editor"},
        headers=admin_headers,
    )
    assert allowed.status_code == 200, allowed.text
    assert allowed.json()["applied"] is True


async def test_transfer_clears_foreign_folder(client: AsyncClient) -> None:
    alice = await _register(client, "alice@example.com", "Алиса")
    bob = await _register(client, "bob@example.com", "Борис")
    alice_headers = _bearer(alice["token"])

    folder = await client.post(f"{API}/folders", json={"name": "Процессы"}, headers=alice_headers)
    folder_id = folder.json()["id"]
    created = await client.post(
        f"{API}/diagrams", json={"title": "Схема Алисы"}, headers=alice_headers
    )
    diagram_id = created.json()["id"]
    await client.post(
        f"{API}/diagrams/bulk",
        json={"action": "move", "ids": [diagram_id], "folder_id": folder_id},
        headers=alice_headers,
    )

    transferred = await client.post(
        f"{API}/diagrams/{diagram_id}/transfer",
        json={"email": "bob@example.com"},
        headers=alice_headers,
    )
    assert transferred.status_code == 200, transferred.text
    assert transferred.json()["owner_id"] == bob["user"]["id"]
    assert transferred.json()["folder_id"] is None

    audit = await client.get(f"{API}/admin/audit", headers=alice_headers)
    event = next(item for item in audit.json() if item["action"] == "diagram.owner_transfer")
    assert event["details"]["folder_cleared"] is True
