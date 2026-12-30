"""4.1: учётные записи, сессии и роли доступа к диаграмме."""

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
async def _app_client(settings: Settings | None = None) -> AsyncIterator[AsyncClient]:
    engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(engine, expire_on_commit=False)

    async def override_session() -> AsyncIterator[AsyncSession]:
        async with factory() as session:
            yield session

    app = create_app(
        settings
        or Settings(environment="test", auth_allow_anonymous=True, registration_enabled=True)
    )
    app.dependency_overrides[get_session] = override_session
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        yield client
    await engine.dispose()


@pytest.fixture
async def client() -> AsyncIterator[AsyncClient]:
    async with _app_client() as async_client:
        yield async_client


async def _register(
    client: AsyncClient, email: str, name: str = "Пользователь"
) -> tuple[str, dict[str, Any]]:
    response = await client.post(
        f"{API}/auth/register",
        json={"email": email, "password": PASSWORD, "display_name": name},
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body["token"], body["user"]


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


async def test_register_login_me_and_logout(client: AsyncClient) -> None:
    token, user = await _register(client, "Owner@Example.com", "Владелец")
    assert user["email"] == "owner@example.com"
    assert user["is_admin"] is True  # первый пользователь — администратор
    assert user["is_anonymous"] is False

    me = await client.get(f"{API}/auth/me", headers=_bearer(token))
    assert me.status_code == 200
    assert me.json()["id"] == user["id"]

    duplicate = await client.post(
        f"{API}/auth/register",
        json={"email": "owner@example.com", "password": PASSWORD},
    )
    assert duplicate.status_code == 409

    bad = await client.post(
        f"{API}/auth/login",
        json={"email": "owner@example.com", "password": "wrong-password"},
    )
    assert bad.status_code == 401

    login = await client.post(
        f"{API}/auth/login",
        json={"email": "OWNER@example.com", "password": PASSWORD},
    )
    assert login.status_code == 200
    second = login.json()["token"]
    assert second != token

    # Выход удаляет только предъявленную сессию, вторая остаётся живой.
    assert (await client.post(f"{API}/auth/logout", headers=_bearer(second))).status_code == 204
    assert (await client.get(f"{API}/auth/me", headers=_bearer(second))).status_code == 401
    assert (await client.get(f"{API}/auth/me", headers=_bearer(token))).status_code == 200

    broken = await client.get(f"{API}/auth/me", headers=_bearer("not-a-token"))
    assert broken.status_code == 401


async def test_login_by_username(client: AsyncClient) -> None:
    created = await client.post(
        f"{API}/auth/register",
        json={
            "email": "first@example.com",
            "username": "First.Admin",
            "password": PASSWORD,
            "display_name": "Первый",
        },
    )
    assert created.status_code == 201, created.text
    user = created.json()["user"]
    assert user["username"] == "first.admin"

    duplicate = await client.post(
        f"{API}/auth/register",
        json={
            "email": "second@example.com",
            "username": "first.admin",
            "password": PASSWORD,
        },
    )
    assert duplicate.status_code == 409

    bad = await client.post(
        f"{API}/auth/register",
        json={"email": "third@example.com", "username": "a b", "password": PASSWORD},
    )
    assert bad.status_code == 422

    by_username = await client.post(
        f"{API}/auth/login",
        json={"email": "FIRST.ADMIN", "password": PASSWORD},
    )
    assert by_username.status_code == 200, by_username.text
    assert by_username.json()["user"]["id"] == user["id"]

    by_email = await client.post(
        f"{API}/auth/login",
        json={"email": "first@example.com", "password": PASSWORD},
    )
    assert by_email.status_code == 200

    me = await client.get(f"{API}/auth/me", headers=_bearer(by_username.json()["token"]))
    assert me.json()["username"] == "first.admin"


async def test_local_requires_login_even_with_legacy_flag() -> None:
    async with _app_client(Settings(environment="local", auth_allow_anonymous=True)) as local:
        assert (await local.get(f"{API}/diagrams")).status_code == 401
        assert (await local.get(f"{API}/notations")).status_code == 200


async def test_production_closes_anonymous_access() -> None:
    async with _app_client(Settings(environment="production")) as strict:
        assert (await strict.get(f"{API}/diagrams")).status_code == 401
        assert (await strict.post(f"{API}/diagrams", json={"title": "Аноним"})).status_code == 401
        assert (
            await strict.post(f"{API}/auth/register", json={"email": "x@y.z", "password": PASSWORD})
        ).status_code == 201


async def test_comment_author_comes_from_session_and_only_author_or_owner_moderates(
    client: AsyncClient,
) -> None:
    owner_token, _ = await _register(client, "owner@example.com", "Владелец")
    author_token, author = await _register(client, "author@example.com", "Автор")
    other_token, other = await _register(client, "other@example.com", "Коллега")

    created = await client.post(
        f"{API}/diagrams", json={"title": "Обсуждение"}, headers=_bearer(owner_token)
    )
    diagram = created.json()
    assert diagram["owner_id"]
    url = f"{API}/diagrams/{diagram['id']}"
    for email in ("author@example.com", "other@example.com"):
        await client.put(
            f"{url}/acl",
            json={"email": email, "role": "commenter"},
            headers=_bearer(owner_token),
        )

    # author_id от клиента игнорируется: автором становится владелец сессии.
    comment = await client.post(
        f"{url}/comments",
        json={"body": "Проверить срок", "author_id": other["id"]},
        headers=_bearer(author_token),
    )
    assert comment.status_code == 201, comment.text
    body = comment.json()
    assert body["author_id"] == author["id"]
    comment_url = f"{url}/comments/{body['id']}"

    # Другой commenter не правит и не удаляет чужой текст, но может закрыть ветку.
    assert (
        await client.patch(comment_url, json={"body": "Подмена"}, headers=_bearer(other_token))
    ).status_code == 403
    assert (await client.delete(comment_url, headers=_bearer(other_token))).status_code == 403
    resolved = await client.patch(
        comment_url, json={"resolved": True}, headers=_bearer(other_token)
    )
    assert resolved.status_code == 200
    assert resolved.json()["resolved_at"] is not None

    # Автор правит свой текст, владелец может изменить и удалить любой.
    assert (
        await client.patch(
            comment_url, json={"body": "Срок согласован"}, headers=_bearer(author_token)
        )
    ).status_code == 200
    assert (
        await client.patch(
            comment_url, json={"body": "Срок согласован владельцем"}, headers=_bearer(owner_token)
        )
    ).status_code == 200
    assert (await client.delete(comment_url, headers=_bearer(owner_token))).status_code == 204


async def test_acl_roles_and_sharing(client: AsyncClient) -> None:
    owner_token, _ = await _register(client, "owner@example.com", "Владелец")
    viewer_token, viewer = await _register(client, "viewer@example.com", "Читатель")
    outsider_token, _ = await _register(client, "outsider@example.com", "Посторонний")

    created = await client.post(
        f"{API}/diagrams", json={"title": "Общая схема"}, headers=_bearer(owner_token)
    )
    assert created.status_code == 201, created.text
    diagram_id = created.json()["id"]
    url = f"{API}/diagrams/{diagram_id}"

    # До выдачи прав посторонний не видит диаграмму.
    assert (await client.get(url, headers=_bearer(viewer_token))).status_code == 403
    assert (await client.get(url, headers=_bearer(outsider_token))).status_code == 403
    listed = await client.get(f"{API}/diagrams", headers=_bearer(viewer_token))
    assert listed.json()["total"] == 0

    # Владелец выдаёт чтение.
    granted = await client.put(
        f"{url}/acl",
        json={"email": "viewer@example.com", "role": "viewer"},
        headers=_bearer(owner_token),
    )
    assert granted.status_code == 200, granted.text
    assert granted.json() == [
        {
            "user_id": viewer["id"],
            "email": "viewer@example.com",
            "display_name": "Читатель",
            "role": "viewer",
        }
    ]

    assert (await client.get(url, headers=_bearer(viewer_token))).status_code == 200
    assert (await client.get(f"{API}/diagrams", headers=_bearer(viewer_token))).json()["total"] == 1
    assert (await client.get(url, headers=_bearer(outsider_token))).status_code == 403

    # Чтения мало для правки и комментария.
    assert (
        await client.patch(url, json={"title": "Чужая правка"}, headers=_bearer(viewer_token))
    ).status_code == 403
    assert (
        await client.post(f"{url}/comments", json={"body": "x"}, headers=_bearer(viewer_token))
    ).status_code == 403

    # editor: правит метаданные и диаграмму, но не удаляет её.
    await client.put(
        f"{url}/acl",
        json={"email": "viewer@example.com", "role": "editor"},
        headers=_bearer(owner_token),
    )
    patched = await client.patch(url, json={"title": "Новое имя"}, headers=_bearer(viewer_token))
    assert patched.status_code == 200
    assert (await client.delete(url, headers=_bearer(viewer_token))).status_code == 403

    # commenter: комментарий от своего имени, правка схемы закрыта.
    await client.put(
        f"{url}/acl",
        json={"email": "viewer@example.com", "role": "commenter"},
        headers=_bearer(owner_token),
    )
    comment = await client.post(
        f"{url}/comments", json={"body": "Замечание"}, headers=_bearer(viewer_token)
    )
    assert comment.status_code == 201, comment.text
    assert comment.json()["author_id"] == viewer["id"]
    assert (
        await client.patch(url, json={"title": "Нет"}, headers=_bearer(viewer_token))
    ).status_code == 403

    # Отзыв доступа немедленно закрывает диаграмму.
    revoked = await client.delete(f"{url}/acl/{viewer['id']}", headers=_bearer(owner_token))
    assert revoked.status_code == 204
    assert (await client.get(url, headers=_bearer(viewer_token))).status_code == 403

    # Чужой не может выдавать права; владелец удаляет диаграмму.
    assert (
        await client.put(
            f"{url}/acl",
            json={"email": "outsider@example.com", "role": "viewer"},
            headers=_bearer(viewer_token),
        )
    ).status_code == 403
    assert (await client.delete(url, headers=_bearer(owner_token))).status_code == 204
