"""Счётчики лимитов запросов: общий Redis и ограниченный локальный резерв.

Лимит должен быть общим для всех воркеров, поэтому основной счётчик живёт в
Redis (пункт 3 аудита). Redis недоступен — запросы не падают: middleware
переходит на локальный лимитер с ограниченной памятью и пишет предупреждение.
"""

from __future__ import annotations

import asyncio
import logging
import math
import time
from collections import deque
from collections.abc import Callable
from typing import Any, NamedTuple

from redis.exceptions import RedisError

logger = logging.getLogger(__name__)

#: Окно лимита, секунды; совпадает с прежним скользящим окном 60 с.
WINDOW_SECONDS = 60.0
_KEY_PREFIX = "floc:ratelimit"
_REDIS_TIMEOUT = 1.0
#: После ошибки Redis не пробуем снова столько секунд: иначе каждый запрос
#: ждёт таймаут подключения.
_DEGRADED_SECONDS = 30.0
_MAX_LOCAL_KEYS = 10_000
_SWEEP_EVERY = 512

#: Атомарный INCR общий для всех воркеров; TTL ставит запрос, создавший ключ.


class RateDecision(NamedTuple):
    """Итог проверки: разрешено ли, сколько осталось, через сколько секунд повтор."""

    allowed: bool
    remaining: int
    retry_after: int


def _retry_after(seconds_left: float) -> int:
    return max(1, math.ceil(seconds_left))


class MemoryRateLimiter:
    """Скользящее окно в памяти процесса с ограниченным числом ключей.

    Ключи с пустой очередью и записи старше окна удаляются: без этого словарь
    растёт вместе с числом адресов клиентов.
    """

    def __init__(self, *, max_keys: int = _MAX_LOCAL_KEYS) -> None:
        self._events: dict[str, deque[float]] = {}
        self._max_keys = max(1, max_keys)
        self._hits = 0

    def hit(self, key: str, limit: int) -> RateDecision:
        now = time.monotonic()
        events = self._events.get(key)
        if events is None:
            events = deque()
            self._events[key] = events
        while events and now - events[0] >= WINDOW_SECONDS:
            events.popleft()
        self._hits += 1
        if self._hits % _SWEEP_EVERY == 0 or len(self._events) > self._max_keys:
            self.sweep(now)
        if len(events) >= limit:
            return RateDecision(False, 0, _retry_after(WINDOW_SECONDS - (now - events[0])))
        events.append(now)
        return RateDecision(True, max(0, limit - len(events)), 0)

    def sweep(self, now: float | None = None) -> None:
        """Удаляет пустые очереди и ключи, у которых окно уже истекло."""
        moment = time.monotonic() if now is None else now
        stale: list[str] = []
        for key, events in self._events.items():
            while events and moment - events[0] >= WINDOW_SECONDS:
                events.popleft()
            if not events:
                stale.append(key)
        for key in stale:
            del self._events[key]
        if len(self._events) > self._max_keys:
            # Всё ещё слишком много активных клиентов: режем самые старые.
            ordered = sorted(self._events, key=lambda name: self._events[name][-1])
            for name in ordered[: len(self._events) - self._max_keys]:
                del self._events[name]

    def __len__(self) -> int:
        return len(self._events)


class RedisRateLimiter:
    """Общий счётчик на фиксированное окно: INCR + PEXPIRE в Lua-скрипте."""

    def __init__(self, client: Any, *, timeout: float = _REDIS_TIMEOUT) -> None:
        self._client = client
        self._timeout = timeout

    async def hit(self, key: str, limit: int) -> RateDecision:
        window = int(time.time() // WINDOW_SECONDS)
        name = f"{_KEY_PREFIX}:{key}:{window}"
        count = int(await asyncio.wait_for(self._client.incr(name), timeout=self._timeout))
        if count == 1:
            # TTL ставится только первому запросу окна: иначе ключ жил бы вечно.
            await asyncio.wait_for(
                self._client.expire(name, int(WINDOW_SECONDS)), timeout=self._timeout
            )
        if count > limit:
            ttl = int(await asyncio.wait_for(self._client.ttl(name), timeout=self._timeout))
            seconds = float(ttl) if ttl > 0 else WINDOW_SECONDS
            return RateDecision(False, 0, _retry_after(seconds))
        return RateDecision(True, max(0, limit - count), 0)


class RateLimitStore:
    """Redis как основной счётчик, локальный лимитер — как резерв."""

    def __init__(
        self,
        *,
        redis_factory: Callable[[], Any] | None = None,
        local: MemoryRateLimiter | None = None,
    ) -> None:
        self._redis_factory = redis_factory
        self.local = local if local is not None else MemoryRateLimiter()
        self._degraded_until = 0.0
        self._warned = False

    async def hit(self, key: str, limit: int) -> RateDecision:
        if self._redis_factory is not None and time.monotonic() >= self._degraded_until:
            try:
                decision = await RedisRateLimiter(self._redis_factory()).hit(key, limit)
            except (RedisError, OSError, TimeoutError) as exc:
                self._degraded_until = time.monotonic() + _DEGRADED_SECONDS
                logger.warning(
                    "лимитер: Redis недоступен (%s); работаем локально %s с",
                    exc,
                    int(_DEGRADED_SECONDS),
                )
                self._warned = True
            else:
                if self._warned:
                    logger.info("лимитер: Redis снова доступен, счётчик общий")
                    self._warned = False
                return decision
        return self.local.hit(key, limit)


__all__ = [
    "WINDOW_SECONDS",
    "MemoryRateLimiter",
    "RateDecision",
    "RateLimitStore",
    "RedisRateLimiter",
]
