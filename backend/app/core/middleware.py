"""HTTP-защита: лимиты запросов, таймауты, размер тела и security headers."""

from __future__ import annotations

import asyncio
import hashlib
import ipaddress
from collections.abc import Callable, Sequence
from typing import Any

from starlette.datastructures import MutableHeaders
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.rate_limit import RateLimitStore
from app.core.security_settings import SecurityPolicy

_WRITE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}


def _networks(raw: Sequence[str]) -> tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...]:
    """Разбирает список доверенных сетей; мусор в конфиге пропускается."""
    parsed: list[ipaddress.IPv4Network | ipaddress.IPv6Network] = []
    for item in raw:
        try:
            parsed.append(ipaddress.ip_network(item.strip(), strict=False))
        except ValueError:
            continue
    return tuple(parsed)


def _address(value: str) -> str | None:
    """Возвращает адрес в нормальном виде или `None`, если это не IP."""
    try:
        return str(ipaddress.ip_address(value.strip()))
    except ValueError:
        return None


class SecurityHeadersMiddleware:
    """Добавляет заголовки, которые не должны зависеть от конкретного роута."""

    def __init__(
        self,
        app: ASGIApp,
        *,
        hsts: bool = False,
        policy: Callable[[], SecurityPolicy] | None = None,
    ) -> None:
        self.app = app
        self.hsts = hsts
        self.policy = policy

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                if self.policy is not None:
                    for name, value in self.policy().effective_headers().items():
                        headers.setdefault(name, value)
                else:
                    headers.setdefault("X-Content-Type-Options", "nosniff")
                    headers.setdefault("Referrer-Policy", "no-referrer")
                    headers.setdefault("X-Frame-Options", "DENY")
                    headers.setdefault("Cross-Origin-Opener-Policy", "same-origin")
                    headers.setdefault(
                        "Permissions-Policy", "camera=(), microphone=(), geolocation=()"
                    )
                    headers.setdefault(
                        "Content-Security-Policy",
                        "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
                    )
                    if self.hsts:
                        headers.setdefault(
                            "Strict-Transport-Security", "max-age=31536000; includeSubDomains"
                        )
            await send(message)

        await self.app(scope, receive, send_with_headers)


class BodySizeLimitMiddleware:
    """Считает реально прочитанные байты тела, а не только `Content-Length`.

    Запрос с `Transfer-Encoding: chunked` не имеет `Content-Length`, поэтому
    раньше обходил лимит (9). Теперь поток чтения обрывается, как только
    прочитано больше допустимого.
    """

    def __init__(
        self,
        app: ASGIApp,
        *,
        limit: int | Callable[[], int],
    ) -> None:
        self.app = app
        self._limit = limit

    def limit(self) -> int:
        return self._limit() if callable(self._limit) else self._limit

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        headers = dict(scope["headers"])
        raw = headers.get(b"content-length")
        if raw is not None:
            try:
                declared = int(raw)
            except ValueError:
                declared = 0
            if declared > self.limit():
                await _too_large(scope, receive, send)
                return

        received = 0
        limit = self.limit()
        state: dict[str, Any] = {"rejected": False}

        async def limited_receive() -> Message:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > limit:
                    state["rejected"] = True
                    raise _BodyTooLarge
            return message

        async def guarded_send(message: Message) -> None:
            if state["rejected"] and message["type"] == "http.response.start":
                return
            await send(message)

        try:
            await self.app(scope, limited_receive, guarded_send)
        except _BodyTooLarge:
            await _too_large(scope, receive, send)


class _BodyTooLarge(Exception):
    """Внутренний сигнал: тело больше лимита, ответ уже отправлен."""


async def _too_large(scope: Scope, receive: Receive, send: Send) -> None:
    response = JSONResponse({"detail": "тело запроса больше допустимого"}, status_code=413)
    await response(scope, receive, send)


class RateLimitMiddleware:
    """Лимит запросов: общий счётчик в Redis, локальный резерв с ограниченной памятью.

    Адрес клиента берётся из заголовков прокси только тогда, когда включено
    доверие прокси и непосредственный сосед входит в доверенные сети. Из
    `X-Forwarded-For` берётся последний адрес: его добавил ближайший прокси, а
    всё, что клиент прислал сам, отбрасывается.
    """

    def __init__(
        self,
        app: ASGIApp,
        *,
        per_minute: int,
        write_per_minute: int,
        trust_proxy: bool,
        enabled: bool = True,
        policy: Callable[[], SecurityPolicy] | None = None,
        redis_factory: Callable[[], Any] | None = None,
        trusted_proxies: Sequence[str] = (),
    ) -> None:
        self.app = app
        self.per_minute = max(1, per_minute)
        self.write_per_minute = max(1, write_per_minute)
        self.trust_proxy = trust_proxy
        self.enabled = enabled
        self.policy = policy
        self._trusted = _networks(trusted_proxies)
        self.store = RateLimitStore(redis_factory=redis_factory)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        policy = self.policy() if self.policy is not None else None
        enabled = policy.rate_limit_enabled if policy is not None else self.enabled
        if scope["type"] != "http" or not enabled:
            await self.app(scope, receive, send)
            return

        path = scope.get("path", "")
        if path.endswith("/health") or path.endswith("/health/ready"):
            await self.app(scope, receive, send)
            return

        method = scope.get("method", "GET")
        write = method in _WRITE_METHODS
        if policy is not None:
            per_minute = policy.rate_limit_per_minute
            write_per_minute = policy.rate_limit_write_per_minute
        else:
            per_minute = self.per_minute
            write_per_minute = self.write_per_minute
        limit = write_per_minute if write else per_minute
        bucket = "write" if write else "read"
        key = f"{self._subject(scope)}:{bucket}"
        decision = await self.store.hit(key, limit)

        if not decision.allowed:
            response = JSONResponse(
                {"detail": {"code": "RateLimited", "message": "слишком много запросов"}},
                status_code=429,
                headers={
                    "Retry-After": str(decision.retry_after),
                    "X-RateLimit-Limit": str(limit),
                    "X-RateLimit-Remaining": "0",
                },
            )
            await response(scope, receive, send)
            return

        remaining = decision.remaining

        async def send_with_limit(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers.setdefault("X-RateLimit-Limit", str(limit))
                headers.setdefault("X-RateLimit-Remaining", str(remaining))
            await send(message)

        await self.app(scope, receive, send_with_limit)

    def _subject(self, scope: Scope) -> str:
        """Анонимные запросы считаем по IP, авторизованные — по токену."""
        headers = dict(scope["headers"])
        authorization = headers.get(b"authorization")
        if authorization:
            digest = hashlib.sha256(authorization).hexdigest()[:24]
            return f"token:{digest}"
        return f"ip:{self._client_ip(scope)}"

    def _client_ip(self, scope: Scope) -> str:
        client = scope.get("client")
        peer = str(client[0]) if client else "unknown"
        if not self.trust_proxy or not self._peer_trusted(peer):
            return peer
        headers = dict(scope["headers"])
        real = headers.get(b"x-real-ip")
        if real is not None:
            address = _address(real.decode("latin-1"))
            if address is not None:
                return address
        forwarded = headers.get(b"x-forwarded-for")
        if forwarded is not None:
            chain = forwarded.decode("latin-1").split(",")
            for candidate in reversed(chain):
                address = _address(candidate)
                if address is not None:
                    return address
        return peer

    def _peer_trusted(self, peer: str) -> bool:
        """Заголовкам прокси верим только от известных сетей."""
        if not self._trusted:
            return False
        address = _address(peer)
        if address is None:
            return False
        parsed = ipaddress.ip_address(address)
        return any(parsed in network for network in self._trusted)


class RequestTimeoutMiddleware:
    """Ограничивает обработку запроса целиком, включая чтение тела.

    Таймер оборачивает само приложение, а не только вызов обработчика, поэтому
    зависшее чтение тела тоже завершается (9).
    """

    def __init__(
        self,
        app: ASGIApp,
        *,
        seconds: float | Callable[[], float],
    ) -> None:
        self.app = app
        self._seconds = seconds

    def seconds(self) -> float:
        return self._seconds() if callable(self._seconds) else self._seconds

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        started = False

        async def guarded_send(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            async with asyncio.timeout(self.seconds()):
                await self.app(scope, receive, guarded_send)
        except TimeoutError:
            if started:
                raise
            response = JSONResponse(
                {
                    "detail": {
                        "code": "RequestTimeout",
                        "message": "запрос выполнялся слишком долго",
                    }
                },
                status_code=504,
            )
            await response(scope, receive, send)


__all__ = [
    "BodySizeLimitMiddleware",
    "RateLimitMiddleware",
    "RequestTimeoutMiddleware",
    "SecurityHeadersMiddleware",
]
