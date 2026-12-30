"""Пункты 7, 9 и 11 аудита: сессии при смене пароля, тело запроса, раскладка."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import pytest
from app.api.deps import get_session
from app.api.routes.module_admin import _serialize_module_operation
from app.core.config import Settings
from app.core.middleware import BodySizeLimitMiddleware, RequestTimeoutMiddleware
from app.db.base import Base
from app.export.service import _pdf_bytes
from app.main import create_app
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool
from starlette.responses import JSONResponse
from starlette.types import Message, Receive, Scope, Send

API = "/api/v1"
PASSWORD = "correct-horse-battery"


@asynccontextmanager
async def _client(*, registration_enabled: bool = True) -> AsyncIterator[AsyncClient]:
    engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(engine, expire_on_commit=False)

    async def override_session() -> AsyncIterator[AsyncSession]:
        async with factory() as session:
            yield session

    settings = Settings(
        environment="test",
        auth_allow_anonymous=True,
        registration_enabled=registration_enabled,
    )
    app = create_app(settings)
    app.dependency_overrides[get_session] = override_session
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        yield client
    await engine.dispose()


@pytest.fixture
async def client() -> AsyncIterator[AsyncClient]:
    async with _client() as async_client:
        yield async_client


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


async def _login(client: AsyncClient, email: str, password: str) -> str:
    response = await client.post(f"{API}/auth/login", json={"email": email, "password": password})
    assert response.status_code == 200, response.text
    token: str = response.json()["token"]
    return token


async def test_logout_other_sessions_flag_closes_only_other_sessions(
    client: AsyncClient,
) -> None:
    registered = await client.post(
        f"{API}/auth/register",
        json={"email": "user@example.com", "password": PASSWORD, "display_name": "Пётр"},
    )
    assert registered.status_code == 201, registered.text
    current = registered.json()["token"]
    other = await _login(client, "user@example.com", PASSWORD)

    kept = await client.post(
        f"{API}/auth/password",
        json={
            "current_password": PASSWORD,
            "new_password": "brand-new-secret",
            "logout_other_sessions": False,
        },
        headers=_bearer(current),
    )
    assert kept.status_code == 200, kept.text
    assert (await client.get(f"{API}/auth/me", headers=_bearer(other))).status_code == 200

    closed = await client.post(
        f"{API}/auth/password",
        json={
            "current_password": "brand-new-secret",
            "new_password": "brand-new-secret-2",
            "logout_other_sessions": True,
        },
        headers=_bearer(current),
    )
    assert closed.status_code == 200, closed.text
    assert (await client.get(f"{API}/auth/me", headers=_bearer(other))).status_code == 401
    # Текущая сессия остаётся рабочей.
    assert (await client.get(f"{API}/auth/me", headers=_bearer(current))).status_code == 200


async def test_shared_layout_is_writable_only_by_admin(client: AsyncClient) -> None:
    admin = await client.post(
        f"{API}/auth/register",
        json={"email": "admin@example.com", "password": PASSWORD, "display_name": "Админ"},
    )
    admin_token = admin.json()["token"]
    user = await client.post(
        f"{API}/auth/register",
        json={"email": "user@example.com", "password": PASSWORD, "display_name": "Пётр"},
    )
    user_token = user.json()["token"]

    payload = {"sections": ["element", "style"], "fields": ["name"], "width": 380}
    denied = await client.put(
        f"{API}/settings/properties-layout", json=payload, headers=_bearer(user_token)
    )
    assert denied.status_code == 403, denied.text
    assert denied.json()["detail"]["code"] == "Forbidden"

    allowed = await client.put(
        f"{API}/settings/properties-layout", json=payload, headers=_bearer(admin_token)
    )
    assert allowed.status_code == 200, allowed.text

    # Чтение открыто всем: раскладка нужна для отображения панели.
    read = await client.get(f"{API}/settings/properties-layout")
    assert read.status_code == 200
    assert read.json()["layout"]["width"] == 380


def _scope(
    method: str = "POST", headers: list[tuple[bytes, bytes]] | None = None
) -> dict[str, Any]:
    return {
        "type": "http",
        "method": method,
        "path": "/api/v1/diagrams",
        "headers": headers or [],
        "client": ("203.0.113.7", 1234),
        "http_version": "1.1",
        "scheme": "http",
        "query_string": b"",
        "server": ("test", 80),
    }


async def _collect(app: Any, scope: dict[str, Any], chunks: list[bytes]) -> list[Message]:
    sent: list[Message] = []
    pending = list(chunks)

    async def receive() -> Message:
        if pending:
            return {
                "type": "http.request",
                "body": pending.pop(0),
                "more_body": bool(pending),
            }
        return {"type": "http.disconnect"}

    async def send(message: Message) -> None:
        sent.append(message)

    await app(scope, receive, send)
    return sent


async def test_chunked_body_over_limit_is_rejected() -> None:
    async def endpoint(scope: Scope, receive: Receive, send: Send) -> None:
        while True:
            message = await receive()
            if not message.get("more_body"):
                break
        await JSONResponse({"ok": True})(scope, receive, send)

    middleware = BodySizeLimitMiddleware(endpoint, limit=10)
    scope = _scope(headers=[(b"transfer-encoding", b"chunked")])

    sent = await _collect(middleware, scope, [b"123456", b"789012", b"345678"])

    assert sent[0]["type"] == "http.response.start"
    assert sent[0]["status"] == 413


async def test_chunked_body_within_limit_passes() -> None:
    async def endpoint(scope: Scope, receive: Receive, send: Send) -> None:
        while True:
            message = await receive()
            if not message.get("more_body"):
                break
        await JSONResponse({"ok": True})(scope, receive, send)

    middleware = BodySizeLimitMiddleware(endpoint, limit=10)
    scope = _scope(headers=[(b"transfer-encoding", b"chunked")])

    sent = await _collect(middleware, scope, [b"12345"])

    assert sent[0]["status"] == 200


async def test_timeout_covers_hanging_body_read() -> None:
    async def endpoint(scope: Scope, receive: Receive, send: Send) -> None:
        await asyncio.sleep(5)
        await JSONResponse({"ok": True})(scope, receive, send)

    middleware = RequestTimeoutMiddleware(endpoint, seconds=0.05)

    sent = await _collect(middleware, _scope(), [])

    assert sent[0]["status"] == 504


async def test_registration_is_closed_by_default_after_first_user() -> None:
    async with _client(registration_enabled=False) as client:
        first = await client.post(
            f"{API}/auth/register",
            json={"email": "admin@example.com", "password": PASSWORD},
        )
        assert first.status_code == 201, first.text
        assert first.json()["user"]["is_admin"] is True
        second = await client.post(
            f"{API}/auth/register",
            json={"email": "user@example.com", "password": PASSWORD},
        )
        assert second.status_code == 403, second.text
        assert second.json()["detail"]["code"] == "RegistrationDisabled"


def test_pdf_export_accepts_only_png_within_pixel_limit() -> None:
    import base64
    import io

    from PIL import Image

    def encode(image: Image.Image) -> str:
        buffer = io.BytesIO()
        image.save(buffer, format=image.format or "PNG")
        return base64.b64encode(buffer.getvalue()).decode("ascii")

    jpeg = encode(Image.new("RGB", (16, 16)).convert("RGB"))
    # PNG нужен для успешного пути, JPEG — для отказа.
    buffer = io.BytesIO()
    Image.new("RGB", (16, 16)).save(buffer, format="JPEG")
    jpeg_b64 = base64.b64encode(buffer.getvalue()).decode("ascii")

    with pytest.raises(ValueError, match="PNG"):
        _pdf_bytes(jpeg_b64, page="A4", orientation="portrait")

    assert _pdf_bytes(jpeg, page="A4", orientation="portrait").startswith(b"%PDF")


def test_export_job_store_keeps_memory_bounded() -> None:
    from app.export.jobs import MAX_JOBS_TOTAL, ExportJobStore

    store = ExportJobStore()
    for index in range(MAX_JOBS_TOTAL + 30):
        job = store.create(
            diagram_id=f"diagram-{index}",
            title="Схема",
            fmt="pdf",
            xml="",
            svg=None,
            png_base64=None,
            page="A4",
            orientation="portrait",
        )
        job.status = "done"
        job.content = b"0" * 1024

    assert len(store._jobs) == MAX_JOBS_TOTAL


@pytest.mark.asyncio
async def test_module_operations_run_one_at_a_time() -> None:
    order: list[str] = []

    async def worker(name: str) -> None:
        async for _ in _serialize_module_operation():
            order.append(f"{name}:start")
            await asyncio.sleep(0.01)
            order.append(f"{name}:end")

    await asyncio.gather(worker("a"), worker("b"))

    assert order in (
        ["a:start", "a:end", "b:start", "b:end"],
        ["b:start", "b:end", "a:start", "a:end"],
    )
