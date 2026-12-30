"""4.9–4.12: ссылки, безопасность, общие раскладки и группы доступа."""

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


async def _register(client: AsyncClient, email: str, name: str = "Пользователь") -> dict[str, Any]:
    response = await client.post(
        f"{API}/auth/register",
        json={"email": email, "password": PASSWORD, "display_name": name},
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


async def _diagram(client: AsyncClient, token: str, title: str = "Схема") -> str:
    response = await client.post(f"{API}/diagrams", json={"title": title}, headers=_bearer(token))
    assert response.status_code == 201, response.text
    return str(response.json()["id"])


async def test_public_share_is_read_only_and_revocable(client: AsyncClient) -> None:
    owner = await _register(client, "owner@example.com", "Владелец")
    other = await _register(client, "other@example.com", "Другой")
    diagram_id = await _diagram(client, owner["token"], "Публичная")
    url = f"{API}/diagrams/{diagram_id}/shares"

    assert (
        await client.post(url, json={"label": "Клиент"}, headers=_bearer(other["token"]))
    ).status_code == 403
    created = await client.post(url, json={"label": "Клиент"}, headers=_bearer(owner["token"]))
    assert created.status_code == 201, created.text
    share = created.json()
    assert share["token"]
    assert share["path"] == f"/p/{share['token']}"

    public = await client.get(f"{API}/public/diagrams/{share['token']}")
    assert public.status_code == 200, public.text
    assert public.json()["title"] == "Публичная"
    assert "<bpmn:definitions" in public.json()["xml"]
    assert (await client.get(f"{API}/public/diagrams/unknown")).status_code == 404

    listed = await client.get(url, headers=_bearer(owner["token"]))
    assert [item["label"] for item in listed.json()] == ["Клиент"]
    revoked = await client.delete(f"{url}/{share['id']}", headers=_bearer(owner["token"]))
    assert revoked.status_code == 204
    assert (await client.get(f"{API}/public/diagrams/{share['token']}")).status_code == 404


async def test_admin_security_is_persisted_and_public_config_exposes_hosts(
    client: AsyncClient,
) -> None:
    admin = await _register(client, "admin@example.com", "Админ")
    user = await _register(client, "user@example.com", "Пользователь")

    assert (
        await client.get(f"{API}/admin/security", headers=_bearer(user["token"]))
    ).status_code == 403
    current = await client.get(f"{API}/admin/security", headers=_bearer(admin["token"]))
    assert current.status_code == 200, current.text
    body = current.json()
    assert "Content-Security-Policy" in body["headers"]

    updated = await client.put(
        f"{API}/admin/security",
        headers=_bearer(admin["token"]),
        json={
            **{
                key: body[key]
                for key in (
                    "rate_limit_enabled",
                    "rate_limit_per_minute",
                    "rate_limit_write_per_minute",
                    "request_timeout_seconds",
                    "max_request_body_bytes",
                )
            },
            "hsts_enabled": True,
            "content_security_policy": "default-src 'none'; img-src 'self'",
            "markdown_image_hosts": ["images.example.com"],
        },
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["headers"]["Strict-Transport-Security"]

    health = await client.get(f"{API}/health")
    assert health.headers["content-security-policy"] == "default-src 'none'; img-src 'self'"
    assert health.headers["strict-transport-security"]

    config = await client.get(f"{API}/public/config")
    assert config.json() == {
        "markdown_image_hosts": ["images.example.com"],
        "configured": True,
    }

    bad_host = await client.put(
        f"{API}/admin/security",
        headers=_bearer(admin["token"]),
        json={**updated.json(), "markdown_image_hosts": ["https://bad.example/x"]},
    )
    assert bad_host.status_code == 422


async def test_shared_properties_layout_is_writable_only_by_admin(
    client: AsyncClient,
) -> None:
    admin = await _register(client, "first@example.com", "Первый")
    second = await _register(client, "second@example.com", "Второй")
    layout = {
        "sections": ["element", "style", "flow"],
        "fields": ["name", "documentation"],
        "width": 360,
    }

    denied = await client.put(
        f"{API}/settings/properties-layout",
        json=layout,
        headers=_bearer(second["token"]),
    )
    assert denied.status_code == 403, denied.text

    saved = await client.put(
        f"{API}/settings/properties-layout",
        json=layout,
        headers=_bearer(admin["token"]),
    )
    assert saved.status_code == 200, saved.text
    loaded = await client.get(f"{API}/settings/properties-layout", headers=_bearer(second["token"]))
    assert loaded.json()["layout"] == layout
    assert loaded.json()["updated_by"] == admin["user"]["id"]

    invalid = await client.put(
        f"{API}/settings/properties-layout",
        json={"sections": ["unknown"], "fields": ["name"]},
        headers=_bearer(admin["token"]),
    )
    assert invalid.status_code == 422


async def test_groups_inherit_folder_access_and_keep_people_on_delete(
    client: AsyncClient,
) -> None:
    admin = await _register(client, "admin@example.com", "Админ")
    viewer = await _register(client, "viewer@example.com", "Читатель")

    parent = await client.post(
        f"{API}/folders",
        json={"name": "Проект"},
        headers=_bearer(admin["token"]),
    )
    child = await client.post(
        f"{API}/folders",
        json={"name": "Этап 1", "parent_id": parent.json()["id"]},
        headers=_bearer(admin["token"]),
    )
    diagram_id = await _diagram(client, admin["token"], "Вложенная схема")
    moved = await client.post(
        f"{API}/diagrams/bulk",
        json={"action": "move", "ids": [diagram_id], "folder_id": child.json()["id"]},
        headers=_bearer(admin["token"]),
    )
    assert moved.status_code == 200, moved.text

    assert (
        await client.get(f"{API}/admin/groups", headers=_bearer(viewer["token"]))
    ).status_code == 403
    folders_for_admin = await client.get(f"{API}/admin/folders", headers=_bearer(admin["token"]))
    assert folders_for_admin.status_code == 200
    assert any(item["path"] == "Проект / Этап 1" for item in folders_for_admin.json())
    group = await client.post(
        f"{API}/admin/groups",
        json={"name": "Клиенты"},
        headers=_bearer(admin["token"]),
    )
    assert group.status_code == 201, group.text
    group_id = group.json()["id"]
    member = await client.put(
        f"{API}/admin/groups/{group_id}/members",
        json={"user_id": viewer["user"]["id"]},
        headers=_bearer(admin["token"]),
    )
    assert member.status_code == 200, member.text
    assert member.json()["members"][0]["email"] == "viewer@example.com"

    # Грант на родительскую папку наследуется вложенной.
    grant = await client.put(
        f"{API}/admin/groups/{group_id}/folders",
        json={"folder_id": parent.json()["id"], "role": "viewer"},
        headers=_bearer(admin["token"]),
    )
    assert grant.status_code == 200, grant.text
    diagram_url = f"{API}/diagrams/{diagram_id}"
    assert (await client.get(diagram_url, headers=_bearer(viewer["token"]))).status_code == 200
    assert (await client.get(f"{API}/diagrams", headers=_bearer(viewer["token"]))).json()[
        "total"
    ] == 1
    assert (
        await client.patch(
            diagram_url, json={"title": "Чужая правка"}, headers=_bearer(viewer["token"])
        )
    ).status_code == 403

    # Старшая роль на папке даёт редактирование.
    await client.put(
        f"{API}/admin/groups/{group_id}/folders",
        json={"folder_id": parent.json()["id"], "role": "editor"},
        headers=_bearer(admin["token"]),
    )
    assert (
        await client.patch(
            diagram_url, json={"title": "Правка группы"}, headers=_bearer(viewer["token"])
        )
    ).status_code == 200

    users = await client.get(
        f"{API}/admin/users?role=member&query=viewer", headers=_bearer(admin["token"])
    )
    assert users.status_code == 200
    assert users.json()[0]["groups"] == ["Клиенты"]

    child_group = await client.post(
        f"{API}/admin/groups",
        json={"name": "Филиал", "parent_id": group_id},
        headers=_bearer(admin["token"]),
    )
    assert child_group.status_code == 201, child_group.text
    assert (
        await client.patch(
            f"{API}/admin/groups/{group_id}",
            json={"parent_id": child_group.json()["id"]},
            headers=_bearer(admin["token"]),
        )
    ).status_code == 409

    deleted = await client.delete(f"{API}/admin/groups/{group_id}", headers=_bearer(admin["token"]))
    assert deleted.status_code == 204
    assert (await client.get(diagram_url, headers=_bearer(viewer["token"]))).status_code == 403
    me = await client.get(f"{API}/auth/me", headers=_bearer(viewer["token"]))
    assert me.status_code == 200
