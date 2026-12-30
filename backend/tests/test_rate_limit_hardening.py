"""Пункт 3 аудита: доверие XFF, ограниченная память лимитера, общий Redis."""

from __future__ import annotations

import logging
import time
from typing import Any

import pytest
from app.core.middleware import RateLimitMiddleware
from app.core.rate_limit import MemoryRateLimiter, RateLimitStore
from starlette.responses import JSONResponse
from starlette.types import Receive, Scope, Send


async def _receive() -> dict[str, Any]:
    return {"type": "http.request", "body": b"", "more_body": False}


async def _endpoint(scope: Scope, receive: Receive, send: Send) -> None:
    await JSONResponse({"ok": True})(scope, receive, send)


def _scope(method: str = "GET", path: str = "/api/v1/diagrams") -> dict[str, Any]:
    return {
        "type": "http",
        "method": method,
        "path": path,
        "headers": [],
        "client": ("203.0.113.7", 1234),
        "http_version": "1.1",
        "scheme": "http",
        "query_string": b"",
        "server": ("test", 80),
    }


async def _call(middleware: Any, scope: dict[str, Any]) -> list[dict[str, Any]]:
    messages: list[dict[str, Any]] = []

    async def send(message: dict[str, Any]) -> None:
        messages.append(message)

    await middleware(scope, _receive, send)
    return messages


def _middleware(*, trust_proxy: bool = True, limit: int = 1) -> RateLimitMiddleware:
    return RateLimitMiddleware(
        _endpoint,
        per_minute=10,
        write_per_minute=limit,
        trust_proxy=trust_proxy,
        trusted_proxies=["10.0.0.0/8"],
    )


@pytest.mark.asyncio
async def test_spoofed_forwarded_for_does_not_change_limit_key() -> None:
    middleware = _middleware()
    first = _scope("PUT")
    first["headers"] = [(b"x-real-ip", b"1.2.3.4"), (b"x-forwarded-for", b"1.2.3.4")]
    assert (await _call(middleware, first))[0]["status"] == 200

    # Недоверенный сосед: другие значения заголовков не создают новый бакет.
    second = _scope("PUT")
    second["headers"] = [(b"x-real-ip", b"8.8.8.8"), (b"x-forwarded-for", b"8.8.8.8")]
    assert (await _call(middleware, second))[0]["status"] == 429


@pytest.mark.asyncio
async def test_trusted_proxy_uses_address_added_by_proxy() -> None:
    middleware = _middleware()
    base = _scope("PUT")
    base["client"] = ("10.1.2.3", 5000)

    base["headers"] = [(b"x-forwarded-for", b"6.6.6.6, 198.51.100.5")]
    assert (await _call(middleware, base))[0]["status"] == 200

    # Клиентский адрес в цепочке другой, но последний адрес тот же — тот же ключ.
    spoofed = _scope("PUT")
    spoofed["client"] = ("10.1.2.3", 5001)
    spoofed["headers"] = [(b"x-forwarded-for", b"7.7.7.7, 198.51.100.5")]
    assert (await _call(middleware, spoofed))[0]["status"] == 429

    other = _scope("PUT")
    other["client"] = ("10.1.2.3", 5002)
    other["headers"] = [(b"x-forwarded-for", b"6.6.6.6, 198.51.100.9")]
    assert (await _call(middleware, other))[0]["status"] == 200


def test_memory_limiter_removes_stale_keys() -> None:
    limiter = MemoryRateLimiter()
    limiter.hit("ip:1.1.1.1:read", 10)
    limiter.hit("ip:2.2.2.2:read", 10)
    assert len(limiter) == 2

    limiter.sweep(time.monotonic() + 120)

    assert len(limiter) == 0


@pytest.mark.asyncio
async def test_redis_counter_is_shared_between_workers() -> None:
    from fakeredis import FakeServer
    from fakeredis.aioredis import FakeRedis

    server = FakeServer()
    first_client = FakeRedis(server=server, decode_responses=True)
    second_client = FakeRedis(server=server, decode_responses=True)
    first = RateLimitStore(redis_factory=lambda: first_client)
    second = RateLimitStore(redis_factory=lambda: second_client)

    assert (await first.hit("ip:1.1.1.1:read", 2)).allowed is True
    assert (await second.hit("ip:1.1.1.1:read", 2)).allowed is True
    blocked = await first.hit("ip:1.1.1.1:read", 2)
    assert blocked.allowed is False
    assert blocked.retry_after >= 1

    keys = await first_client.keys("floc:ratelimit:*")
    assert keys
    assert await first_client.ttl(keys[0]) > 0
    await first_client.aclose()
    await second_client.aclose()


@pytest.mark.asyncio
async def test_redis_unavailable_falls_back_to_local_limiter(
    caplog: pytest.LogCaptureFixture,
) -> None:
    def broken() -> Any:
        raise ConnectionError("redis is down")

    store = RateLimitStore(redis_factory=broken)
    with caplog.at_level(logging.WARNING):
        assert (await store.hit("ip:1.1.1.1:read", 1)).allowed is True
    assert "Redis недоступен" in caplog.text
    assert (await store.hit("ip:1.1.1.1:read", 1)).allowed is False
