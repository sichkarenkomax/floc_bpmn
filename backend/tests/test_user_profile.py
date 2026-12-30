"""Профиль пользователя, аватары, пароли и удаление учётных записей."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import pytest
from app.api.deps import get_session
from app.core.config import Settings
from app.db.base import Base
from app.db.models import User
from app.main import create_app
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

API = "/api/v1"
PASSWORD = "correct-horse-battery"
AVATAR = (
    "data:image/png;base64,"
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
)


@asynccontextmanager
async def _app_client() -> AsyncIterator[tuple[AsyncClient, async_sessionmaker[AsyncSession]]]:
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
        yield client, factory
    await engine.dispose()


@pytest.fixture
async def client() -> AsyncIterator[AsyncClient]:
    async with _app_client() as (async_client, _):
        yield async_client


async def _register(client: AsyncClient, email: str, name: str, username: str) -> dict[str, Any]:
    response = await client.post(
        f"{API}/auth/register",
        json={"email": email, "password": PASSWORD, "display_name": name, "username": username},
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


async def test_profile_fields_avatar_and_password(client: AsyncClient) -> None:
    session = await _register(client, "user@example.com", "Иван Иванов", "ivan")
    token = session["token"]
    assert session["user"]["position"] is None
    assert session["user"]["avatar"] is None

    updated = await client.patch(
        f"{API}/auth/me",
        json={"display_name": "Иван Петров", "position": "Аналитик"},
        headers=_bearer(token),
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["display_name"] == "Иван Петров"
    assert updated.json()["position"] == "Аналитик"

    avatar = await client.put(f"{API}/auth/avatar", json={"avatar": AVATAR}, headers=_bearer(token))
    assert avatar.status_code == 200, avatar.text
    assert avatar.json()["avatar"] == AVATAR

    bad_avatar = await client.put(
        f"{API}/auth/avatar", json={"avatar": "data:text/plain;base64,aGk="}, headers=_bearer(token)
    )
    assert bad_avatar.status_code == 422

    wrong = await client.post(
        f"{API}/auth/password",
        json={"current_password": "wrong-password", "new_password": "new-password-123"},
        headers=_bearer(token),
    )
    assert wrong.status_code == 400

    changed = await client.post(
        f"{API}/auth/password",
        json={"current_password": PASSWORD, "new_password": "new-password-123"},
        headers=_bearer(token),
    )
    assert changed.status_code == 200, changed.text

    old_login = await client.post(f"{API}/auth/login", json={"email": "ivan", "password": PASSWORD})
    assert old_login.status_code == 401
    new_login = await client.post(
        f"{API}/auth/login", json={"email": "ivan", "password": "new-password-123"}
    )
    assert new_login.status_code == 200, new_login.text

    me = await client.get(f"{API}/auth/me", headers=_bearer(new_login.json()["token"]))
    assert me.json()["position"] == "Аналитик"
    assert me.json()["avatar"] == AVATAR

    cleared = await client.put(f"{API}/auth/avatar", json={"avatar": None}, headers=_bearer(token))
    assert cleared.status_code == 200
    assert cleared.json()["avatar"] is None


async def test_admin_edits_and_deletes_users(client: AsyncClient) -> None:
    admin = await _register(client, "admin@example.com", "Админ", "admin")
    member = await _register(client, "member@example.com", "Пользователь", "member")
    admin_token = admin["token"]
    member_id = member["user"]["id"]
    member_token = member["token"]

    forbidden = await client.patch(
        f"{API}/admin/users/{member_id}", json={"position": "X"}, headers=_bearer(member_token)
    )
    assert forbidden.status_code == 403

    edited = await client.patch(
        f"{API}/admin/users/{member_id}",
        json={
            "username": "member-new",
            "display_name": "Новое Имя",
            "position": "Ведущий аналитик",
            "avatar": AVATAR,
            "password": "reset-password-123",
        },
        headers=_bearer(admin_token),
    )
    assert edited.status_code == 200, edited.text
    body = edited.json()
    assert body["username"] == "member-new"
    assert body["display_name"] == "Новое Имя"
    assert body["position"] == "Ведущий аналитик"
    assert body["avatar"] == AVATAR

    # Сброс пароля завершает старые сессии пользователя.
    assert (await client.get(f"{API}/auth/me", headers=_bearer(member_token))).status_code == 401
    relogin = await client.post(
        f"{API}/auth/login", json={"email": "member-new", "password": "reset-password-123"}
    )
    assert relogin.status_code == 200, relogin.text

    # Нельзя удалить себя и последнего админа.
    self_delete = await client.delete(
        f"{API}/admin/users/{admin['user']['id']}", headers=_bearer(admin_token)
    )
    assert self_delete.status_code == 409

    deleted = await client.delete(f"{API}/admin/users/{member_id}", headers=_bearer(admin_token))
    assert deleted.status_code == 204
    users = await client.get(f"{API}/admin/users", headers=_bearer(admin_token))
    assert [item["username"] for item in users.json()] == ["admin"]

    # Схемы удалённого пользователя остаются с подписью владельца.
    old_login = await client.post(
        f"{API}/auth/login", json={"email": "member", "password": PASSWORD}
    )
    assert old_login.status_code == 401


async def test_admin_without_password_sets_it_on_first_login() -> None:
    async with _app_client() as (client, factory):
        async with factory() as session:
            session.add(
                User(
                    username="root",
                    email=None,
                    display_name="root",
                    password_hash="",
                    must_set_password=True,
                    is_admin=True,
                )
            )
            await session.commit()

        # Пустой пароль пускает только к установке пароля.
        login = await client.post(f"{API}/auth/login", json={"email": "root", "password": ""})
        assert login.status_code == 200, login.text
        body = login.json()
        assert body["user"]["must_set_password"] is True
        token = body["token"]

        blocked = await client.get(f"{API}/admin/users", headers=_bearer(token))
        assert blocked.status_code == 403
        assert blocked.json()["detail"]["code"] == "PasswordSetupRequired"

        me = await client.get(f"{API}/auth/me", headers=_bearer(token))
        assert me.status_code == 200

        too_short = await client.post(
            f"{API}/auth/set-password",
            json={"new_password": "short"},
            headers=_bearer(token),
        )
        assert too_short.status_code == 422

        set_password = await client.post(
            f"{API}/auth/set-password",
            json={"new_password": "root-password-123"},
            headers=_bearer(token),
        )
        assert set_password.status_code == 200, set_password.text
        assert set_password.json()["must_set_password"] is False

        users = await client.get(f"{API}/admin/users", headers=_bearer(token))
        assert users.status_code == 200
        second = await client.post(
            f"{API}/auth/set-password",
            json={"new_password": "another-password-123"},
            headers=_bearer(token),
        )
        assert second.status_code == 409

        async with factory() as session:
            user = await session.scalar(select(User).where(User.username == "root"))
            assert user is not None
            assert user.must_set_password is False
            assert user.password_hash
