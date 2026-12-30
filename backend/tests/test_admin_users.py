"""Создание учётных записей администратором в `/admin` (v0.7.6)."""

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
NEW_PASSWORD = "another-password"


@asynccontextmanager
async def _app_client() -> AsyncIterator[AsyncClient]:
    engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(engine, expire_on_commit=False)

    async def override_session() -> AsyncIterator[AsyncSession]:
        async with factory() as session:
            yield session

    # Регистрация закрыта: проверяем именно создание через админку.
    app = create_app(
        Settings(environment="test", auth_allow_anonymous=True, registration_enabled=False)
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


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


async def _register_admin(client: AsyncClient) -> str:
    """Первая учётная запись создаётся и при закрытой регистрации и получает админа."""
    response = await client.post(
        f"{API}/auth/register",
        json={
            "email": "admin@example.com",
            "password": PASSWORD,
            "display_name": "Анна Админова",
            "username": "admin",
        },
    )
    assert response.status_code == 201, response.text
    token: str = response.json()["token"]
    return token


CREATE_PAYLOAD: dict[str, Any] = {
    "last_name": "Иванов",
    "first_name": "Пётр",
    "middle_name": "Сергеевич",
    "position": "Аналитик",
    "username": "petr",
    "email": "petr@example.com",
    "password": NEW_PASSWORD,
}


async def test_admin_creates_user_with_closed_registration(client: AsyncClient) -> None:
    token = await _register_admin(client)

    closed = await client.post(
        f"{API}/auth/register",
        json={"email": "self@example.com", "password": PASSWORD, "display_name": "Сам Себе"},
    )
    assert closed.status_code == 403

    response = await client.post(f"{API}/admin/users", headers=_bearer(token), json=CREATE_PAYLOAD)
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["display_name"] == "Иванов Пётр Сергеевич"
    assert body["position"] == "Аналитик"
    assert body["is_admin"] is False
    assert body["is_active"] is True
    assert body["must_set_password"] is False

    login = await client.post(
        f"{API}/auth/login",
        json={"email": "petr@example.com", "password": NEW_PASSWORD},
    )
    assert login.status_code == 200, login.text
    assert login.json()["user"]["username"] == "petr"

    audit = await client.get(
        f"{API}/admin/audit", headers=_bearer(token), params={"action": "user.create"}
    )
    assert audit.status_code == 200
    assert audit.json()[0]["subject_name"] == "Иванов Пётр Сергеевич"


async def test_create_user_checks_duplicates_and_needs_login(client: AsyncClient) -> None:
    token = await _register_admin(client)
    first = await client.post(f"{API}/admin/users", headers=_bearer(token), json=CREATE_PAYLOAD)
    assert first.status_code == 201, first.text

    same_email = await client.post(
        f"{API}/admin/users",
        headers=_bearer(token),
        json={**CREATE_PAYLOAD, "username": "petr2"},
    )
    assert same_email.status_code == 409
    assert same_email.json()["detail"]["code"] == "EmailTaken"

    same_username = await client.post(
        f"{API}/admin/users",
        headers=_bearer(token),
        json={**CREATE_PAYLOAD, "email": "petr2@example.com"},
    )
    assert same_username.status_code == 409
    assert same_username.json()["detail"]["code"] == "UsernameTaken"

    no_login = await client.post(
        f"{API}/admin/users",
        headers=_bearer(token),
        json={"password": NEW_PASSWORD, "first_name": "Без Входа"},
    )
    assert no_login.status_code == 422

    short = await client.post(
        f"{API}/admin/users",
        headers=_bearer(token),
        json={"username": "shortpass", "password": "123"},
    )
    assert short.status_code == 422


async def test_only_admin_creates_users(client: AsyncClient) -> None:
    token = await _register_admin(client)
    created = await client.post(f"{API}/admin/users", headers=_bearer(token), json=CREATE_PAYLOAD)
    assert created.status_code == 201, created.text

    member = await client.post(
        f"{API}/auth/login",
        json={"email": "petr@example.com", "password": NEW_PASSWORD},
    )
    member_token = member.json()["token"]

    as_member = await client.post(
        f"{API}/admin/users",
        headers=_bearer(member_token),
        json={"username": "third", "password": NEW_PASSWORD},
    )
    assert as_member.status_code == 403
    assert as_member.json()["detail"]["code"] == "AdminRequired"
