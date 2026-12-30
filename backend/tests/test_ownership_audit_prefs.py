"""4.16–4.18: владелец, аудит, массовые права и личные настройки."""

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


async def test_owner_is_visible_mine_filter_and_transfer_is_audited(
    client: AsyncClient,
) -> None:
    alice = await _register(client, "alice@example.com", "Алиса")
    bob = await _register(client, "bob@example.com", "Борис")

    created = await client.post(
        f"{API}/diagrams", json={"title": "Схема Алисы"}, headers=_bearer(alice["token"])
    )
    assert created.status_code == 201, created.text
    diagram = created.json()
    diagram_id = diagram["id"]
    assert diagram["owner_name"] == "Алиса"

    # Борис не видит чужую схему, фильтр «мои» у Алисы её возвращает.
    assert (await client.get(f"{API}/diagrams", headers=_bearer(bob["token"]))).json()["total"] == 0
    mine = await client.get(f"{API}/diagrams?mine=true", headers=_bearer(alice["token"]))
    assert [item["id"] for item in mine.json()["items"]] == [diagram_id]

    denied = await client.post(
        f"{API}/diagrams/{diagram_id}/transfer",
        json={"email": "bob@example.com"},
        headers=_bearer(bob["token"]),
    )
    assert denied.status_code == 403

    transferred = await client.post(
        f"{API}/diagrams/{diagram_id}/transfer",
        json={"email": "bob@example.com"},
        headers=_bearer(alice["token"]),
    )
    assert transferred.status_code == 200, transferred.text
    assert transferred.json()["owner_id"] == bob["user"]["id"]
    assert transferred.json()["owner_name"] == "Борис"

    # Алиса — первый зарегистрированный администратор, ей доступен журнал.
    audit = await client.get(f"{API}/admin/audit", headers=_bearer(alice["token"]))
    assert audit.status_code == 200, audit.text
    event = next(item for item in audit.json() if item["action"] == "diagram.owner_transfer")
    assert event["subject_id"] == diagram_id
    assert event["details"]["from_name"] == "Алиса"
    assert event["details"]["to_name"] == "Борис"


async def test_bulk_group_access_is_atomic_and_inherited(client: AsyncClient) -> None:
    admin = await _register(client, "admin@example.com", "Админ")
    member = await _register(client, "member@example.com", "Участник")
    headers = _bearer(admin["token"])

    group = await client.post(f"{API}/admin/groups", json={"name": "Отдел"}, headers=headers)
    assert group.status_code == 201, group.text
    group_id = group.json()["id"]
    added = await client.put(
        f"{API}/admin/groups/{group_id}/members",
        json={"user_id": member["user"]["id"]},
        headers=headers,
    )
    assert added.status_code == 200, added.text

    folder = await client.post(f"{API}/folders", json={"name": "Процессы"}, headers=headers)
    folder_id = folder.json()["id"]
    first = await client.post(f"{API}/diagrams", json={"title": "Первая"}, headers=headers)
    second = await client.post(f"{API}/diagrams", json={"title": "Вторая"}, headers=headers)
    ids = [first.json()["id"], second.json()["id"]]
    moved = await client.post(
        f"{API}/diagrams/bulk",
        json={"action": "move", "ids": ids, "folder_id": folder_id},
        headers=headers,
    )
    assert moved.status_code == 200, moved.text

    granted = await client.post(
        f"{API}/access/bulk",
        json={"diagram_ids": ids, "group_id": group_id, "role": "editor"},
        headers=headers,
    )
    assert granted.status_code == 200, granted.text
    body = granted.json()
    assert body["applied"] is True
    assert all(item["ok"] for item in body["items"])

    visible = await client.get(f"{API}/diagrams", headers=_bearer(member["token"]))
    assert {item["id"] for item in visible.json()["items"]} == set(ids)

    # Схема без папки ломает всю операцию: ни одна папка не меняется.
    loose = await client.post(f"{API}/diagrams", json={"title": "Без папки"}, headers=headers)
    failed = await client.post(
        f"{API}/access/bulk",
        json={"diagram_ids": [ids[0], loose.json()["id"]], "group_id": group_id, "role": None},
        headers=headers,
    )
    assert failed.status_code == 200, failed.text
    assert failed.json()["applied"] is False
    assert [item["ok"] for item in failed.json()["items"]] == [True, False]

    # Отзыв прошёл не был: участник по-прежнему видит схемы.
    still_visible = await client.get(f"{API}/diagrams", headers=_bearer(member["token"]))
    assert {item["id"] for item in still_visible.json()["items"]} == set(ids)

    revoked = await client.post(
        f"{API}/access/bulk",
        json={"diagram_ids": ids, "group_id": group_id, "role": None},
        headers=headers,
    )
    assert revoked.json()["applied"] is True
    after = await client.get(f"{API}/diagrams", headers=_bearer(member["token"]))
    assert after.json()["total"] == 0

    audit = await client.get(f"{API}/admin/audit", headers=headers)
    actions = [item["action"] for item in audit.json()]
    assert actions.count("diagram.group_access_bulk") == 2


async def test_personal_preferences_are_per_account(client: AsyncClient) -> None:
    alice = await _register(client, "alice@example.com", "Алиса")
    bob = await _register(client, "bob@example.com", "Борис")

    saved = await client.put(
        f"{API}/settings/preferences",
        json={"values": {"theme": "dark", "shortcuts": {"save": "Ctrl+S"}}},
        headers=_bearer(alice["token"]),
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["values"]["theme"] == "dark"

    alice_read = await client.get(f"{API}/settings/preferences", headers=_bearer(alice["token"]))
    assert alice_read.json()["values"]["theme"] == "dark"

    bob_read = await client.get(f"{API}/settings/preferences", headers=_bearer(bob["token"]))
    assert bob_read.json()["values"] == {}
