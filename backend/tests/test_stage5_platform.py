"""5.5.4–5.6.1: уведомления модулей, справочник, публичные ссылки, нотации."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any, cast

import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory
from app.api.deps import get_session
from app.core.config import Settings
from app.core.contracts import notify
from app.core.notations import all_notations, detect_notation
from app.db.base import Base
from app.db.models import DiagramShare
from app.main import create_app
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

API = "/api/v1"
PASSWORD = "correct-horse-battery"


@asynccontextmanager
async def _env() -> AsyncIterator[tuple[AsyncClient, async_sessionmaker[AsyncSession]]]:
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


async def _register(client: AsyncClient, email: str, name: str) -> dict[str, Any]:
    response = await client.post(
        f"{API}/auth/register",
        json={"email": email, "password": PASSWORD, "display_name": name},
    )
    assert response.status_code == 201, response.text
    return cast(dict[str, Any], response.json())


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
async def env() -> AsyncIterator[tuple[AsyncClient, async_sessionmaker[AsyncSession]]]:
    async with _env() as value:
        yield value


async def test_directory_and_account_based_grant_and_transfer(env: Any) -> None:
    client, _factory = env
    alice = await _register(client, "alice@example.com", "Алиса")
    bob = await _register(client, "bob@example.com", "Борис")
    headers = _bearer(alice["token"])

    directory = await client.get(f"{API}/directory/users", headers=_bearer(bob["token"]))
    assert directory.status_code == 200, directory.text
    assert {item["email"] for item in directory.json()} == {"alice@example.com", "bob@example.com"}

    created = await client.post(f"{API}/diagrams", json={"title": "Схема"}, headers=headers)
    diagram_id = created.json()["id"]
    granted = await client.put(
        f"{API}/diagrams/{diagram_id}/acl",
        json={"user_id": bob["user"]["id"], "role": "commenter"},
        headers=headers,
    )
    assert granted.status_code == 200, granted.text
    assert granted.json()[0]["user_id"] == bob["user"]["id"]

    transferred = await client.post(
        f"{API}/diagrams/{diagram_id}/transfer",
        json={"user_id": bob["user"]["id"]},
        headers=headers,
    )
    assert transferred.status_code == 200, transferred.text
    assert transferred.json()["owner_id"] == bob["user"]["id"]


async def test_notify_deduplicates_and_appears_in_center(env: Any) -> None:
    client, factory = env
    user = await _register(client, "user@example.com", "Пользователь")
    async with factory() as session:
        first = await notify(
            session,
            user_id=user["user"]["id"],
            module="tasks",
            title="Задача согласована",
            url="/modules/tasks/tasks/1",
            dedupe_key="task-1-approved",
        )
        second = await notify(
            session,
            user_id=user["user"]["id"],
            module="tasks",
            title="Задача согласована",
            dedupe_key="task-1-approved",
        )
        await session.commit()
        assert first.created is True
        assert second.created is False
        assert first.id == second.id

    page = await client.get(f"{API}/notifications", headers=_bearer(user["token"]))
    assert page.status_code == 200, page.text
    item = page.json()["items"][0]
    assert item["kind"] == "module"
    assert item["module"] == "tasks"
    assert item["title"] == "Задача согласована"
    assert item["url"] == "/modules/tasks/tasks/1"


async def test_public_share_shows_url_password_and_expiry(env: Any) -> None:
    client, factory = env
    owner = await _register(client, "owner@example.com", "Владелец")
    headers = _bearer(owner["token"])
    created = await client.post(f"{API}/diagrams", json={"title": "Публичная"}, headers=headers)
    diagram_id = created.json()["id"]
    expires_at = (datetime.now(UTC) + timedelta(hours=2)).isoformat()

    share = await client.post(
        f"{API}/diagrams/{diagram_id}/shares",
        json={"label": "Клиент", "password": "secret", "expires_at": expires_at},
        headers=headers,
    )
    assert share.status_code == 201, share.text
    payload = share.json()
    token = payload["token"]

    listed = await client.get(f"{API}/diagrams/{diagram_id}/shares", headers=headers)
    assert listed.status_code == 200, listed.text
    assert listed.json()[0]["path"] == f"/p/{token}"
    assert listed.json()[0]["has_password"] is True

    locked = await client.get(f"{API}/public/diagrams/{token}")
    assert locked.status_code == 401
    assert locked.json()["detail"]["code"] == "PasswordRequired"

    wrong = await client.post(f"{API}/public/diagrams/{token}/unlock", json={"password": "nope"})
    assert wrong.status_code == 403
    opened = await client.post(f"{API}/public/diagrams/{token}/unlock", json={"password": "secret"})
    assert opened.status_code == 200, opened.text
    assert opened.json()["title"] == "Публичная"

    past = await client.post(
        f"{API}/diagrams/{diagram_id}/shares",
        json={"expires_at": (datetime.now(UTC) - timedelta(minutes=1)).isoformat()},
        headers=headers,
    )
    assert past.status_code == 422

    # У старых ссылок токен не сохранялся: перевыпуск возвращает адрес.
    async with factory() as session:
        row = await session.get(DiagramShare, payload["id"])
        assert row is not None
        row.token = None
        await session.commit()
    rotated = await client.post(
        f"{API}/diagrams/{diagram_id}/shares/{payload['id']}/token", headers=headers
    )
    assert rotated.status_code == 200, rotated.text
    assert rotated.json()["token"] != token
    assert rotated.json()["path"] == f"/p/{rotated.json()['token']}"


async def test_notations_are_extensible_without_core_changes() -> None:
    client_app = create_app(
        Settings(environment="test", auth_allow_anonymous=True, registration_enabled=True)
    )
    assert client_app is not None

    async with _env() as (client, _factory):
        response = await client.get(f"{API}/notations")
        assert response.status_code == 200, response.text
        names = [item["name"] for item in response.json()]
        assert names == ["process", "choreography"]

        user = await _register(client, "notation@example.com", "Нотация")
        created = await client.post(
            f"{API}/diagrams",
            json={"title": "Обмен", "notation": "choreography"},
            headers=_bearer(user["token"]),
        )
        assert created.status_code == 201, created.text
        assert created.json()["diagram_type"] == "choreography"

    class Extra:
        name = "custom"
        title = "Своя"
        diagram_type = "custom"
        description = "Модульная нотация"
        icon = "custom"
        builtin = False
        create_document = staticmethod(lambda name: None)
        detect = staticmethod(lambda document: False)

    module = SimpleNamespace(notations=(Extra(),))
    specs = all_notations([module])
    assert [spec.name for spec in specs] == ["process", "choreography", "custom"]
    assert detect_notation.__name__ == "detect_notation"


def test_migration_chain_keeps_legacy_module_revision() -> None:
    config = Config("alembic.ini")
    script = ScriptDirectory.from_config(config)
    revision = script.get_revision("0005")
    assert revision is not None
    assert revision.down_revision == "0004"
    assert "migrations/versions" in str(revision.path).replace("\\", "/")
