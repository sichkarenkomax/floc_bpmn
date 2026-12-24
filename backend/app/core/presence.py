"""Присутствие и курсоры на диаграмме (4.3).

Один процесс держит комнаты в памяти: кто открыл схему и где его курсор.
Redis pub/sub — необязательный транспорт: если он есть, события комнаты
расходятся между инстансами; если Redis недоступен, локальная комната работает
как есть. Так разработка и тесты не зависят от запущенного Redis, а несколько
воркеров за балансировщиком видят друг друга, когда он поднят.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import math
import time
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

from redis.exceptions import RedisError

from app.core.db import get_redis

logger = logging.getLogger(__name__)

#: Палитра курсоров: цвет выбирается по id пользователя и не меняется.
CURSOR_COLORS: tuple[str, ...] = (
    "#2563eb",
    "#dc2626",
    "#16a34a",
    "#d97706",
    "#7c3aed",
    "#0891b2",
    "#db2777",
    "#4d7c0f",
)

#: Один Redis-канал на комнату, чтобы не читать чужие диаграммы.
PRESENCE_CHANNEL_PREFIX = "bpmn:studio:presence:"

#: Защита от мусора в координатах: миллион пикселей холста — уже перебор.
MAX_CURSOR_COORDINATE = 1_000_000.0

#: Уникальный id инстанса: свои же сообщения из Redis не применяем повторно.
_INSTANCE_ID = uuid.uuid4().hex

Message = dict[str, Any]
Send = Callable[[Message], Awaitable[None]]


def cursor_color(user_id: str) -> str:
    """Стабильный цвет курсора: одинаковый во всех процессах и перезапусках."""
    # Цвет — не секрет, но SHA-1 в CodeQL считается слабым: берём SHA-256.
    digest = hashlib.sha256(user_id.encode("utf-8")).digest()
    return CURSOR_COLORS[digest[0] % len(CURSOR_COLORS)]


@dataclass
class PresenceClient:
    """Одно открытое соединение: у одного пользователя их может быть несколько."""

    connection_id: str
    user_id: str
    name: str
    color: str
    send: Send = field(repr=False)
    avatar: str | None = None

    def as_dict(self) -> Message:
        payload: Message = {
            "connection_id": self.connection_id,
            "user_id": self.user_id,
            "name": self.name,
            "color": self.color,
        }
        if self.avatar:
            payload["avatar"] = self.avatar
        return payload


@dataclass
class PresenceHub:
    """Комнаты присутствия; создаётся один раз на процесс."""

    _rooms: dict[str, dict[str, PresenceClient]] = field(default_factory=dict, init=False)
    _listeners: dict[str, asyncio.Task[None]] = field(default_factory=dict, init=False)
    _lock: asyncio.Lock = field(default_factory=asyncio.Lock, init=False)
    #: После неудачи Redis не трогаем: иначе каждый курсор ждёт DNS/таймаут.
    _redis_retry_at: float = field(default=0.0, init=False)

    async def connect(
        self,
        diagram_id: str,
        *,
        user_id: str,
        name: str,
        avatar: str | None = None,
        send: Send,
        connection_id: str | None = None,
    ) -> PresenceClient:
        """Регистрирует соединение и отправляет ему полный список комнаты."""
        client = PresenceClient(
            connection_id=connection_id or uuid.uuid4().hex,
            user_id=user_id,
            name=name or "Без имени",
            color=cursor_color(user_id),
            avatar=avatar,
            send=send,
        )
        async with self._lock:
            room = self._rooms.setdefault(diagram_id, {})
            room[client.connection_id] = client
            snapshot = [item.as_dict() for item in room.values()]

        await client.send(
            {"type": "presence", "participants": snapshot, "self": client.connection_id}
        )
        await self._broadcast(
            diagram_id,
            {"type": "join", "participant": client.as_dict()},
            exclude=client.connection_id,
        )
        await self._ensure_redis_listener(diagram_id)
        return client

    async def disconnect(self, diagram_id: str, connection_id: str) -> None:
        async with self._lock:
            room = self._rooms.get(diagram_id)
            if room is None or connection_id not in room:
                return
            del room[connection_id]
            empty = not room
            if empty:
                self._rooms.pop(diagram_id, None)

        await self._broadcast(diagram_id, {"type": "leave", "connection_id": connection_id})
        if empty:
            task = self._listeners.pop(diagram_id, None)
            if task is not None:
                task.cancel()

    async def cursor(self, diagram_id: str, connection_id: str, x: float, y: float) -> None:
        """Пересылает курсор остальным участникам комнаты."""
        client = self._rooms.get(diagram_id, {}).get(connection_id)
        if client is None:
            return
        message = {
            "type": "cursor",
            "connection_id": connection_id,
            "user_id": client.user_id,
            "name": client.name,
            "color": client.color,
            "x": x,
            "y": y,
        }
        await self._broadcast(diagram_id, message, exclude=connection_id)

    def participants(self, diagram_id: str) -> list[Message]:
        return [client.as_dict() for client in self._rooms.get(diagram_id, {}).values()]

    def user_ids(self, diagram_id: str) -> set[str]:
        """Уникальные зрители и редакторы, открывшие схему (вкладки схлопываются)."""
        return {client.user_id for client in self._rooms.get(diagram_id, {}).values()}

    async def close(self) -> None:
        tasks = list(self._listeners.values())
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self._listeners.clear()
        self._rooms.clear()

    async def _broadcast(
        self, diagram_id: str, message: Message, *, exclude: str | None = None
    ) -> None:
        room = list(self._rooms.get(diagram_id, {}).values())
        local = [client for client in room if client.connection_id != exclude]
        if local:
            await asyncio.gather(
                *(client.send(message) for client in local), return_exceptions=True
            )
        await self._publish(diagram_id, message)

    def _redis_allowed(self) -> bool:
        return time.monotonic() >= self._redis_retry_at

    def _mark_redis_down(self) -> None:
        self._redis_retry_at = time.monotonic() + 30.0

    async def _publish(self, diagram_id: str, message: Message) -> None:
        if not self._redis_allowed():
            return
        payload = json.dumps(
            {"origin": _INSTANCE_ID, "message": message},
            ensure_ascii=False,
            separators=(",", ":"),
        )
        try:
            await asyncio.wait_for(
                get_redis().publish(PRESENCE_CHANNEL_PREFIX + diagram_id, payload),
                timeout=1.0,
            )
        except (RedisError, OSError, TimeoutError):
            # Redis не поднят — присутствие остаётся локальным.
            self._mark_redis_down()
            logger.debug("presence: Redis недоступен, работаем локально")

    async def _ensure_redis_listener(self, diagram_id: str) -> None:
        if diagram_id in self._listeners or not self._redis_allowed():
            return
        self._listeners[diagram_id] = asyncio.create_task(self._listen(diagram_id))

    async def _listen(self, diagram_id: str) -> None:
        channel = PRESENCE_CHANNEL_PREFIX + diagram_id
        pubsub = None
        try:
            redis = get_redis()
            pubsub = redis.pubsub()
            await asyncio.wait_for(pubsub.subscribe(channel), timeout=1.0)
            while diagram_id in self._rooms:
                message = await asyncio.wait_for(
                    pubsub.get_message(ignore_subscribe_messages=True, timeout=1.0),
                    timeout=2.0,
                )
                if not message or message.get("type") != "message":
                    continue
                try:
                    payload = json.loads(message["data"])
                except (TypeError, ValueError):
                    logger.debug("presence: пропущено битое сообщение Redis")
                    continue
                if payload.get("origin") == _INSTANCE_ID:
                    continue
                forwarded = payload.get("message")
                if isinstance(forwarded, dict):
                    await self._deliver_local(diagram_id, forwarded)
        except (RedisError, OSError, TimeoutError):
            self._mark_redis_down()
            logger.debug("presence: подписка Redis недоступна")
        except asyncio.CancelledError:
            raise
        finally:
            if pubsub is not None:
                try:
                    await pubsub.unsubscribe(channel)
                    await pubsub.close()
                except (RedisError, OSError):
                    pass

    async def _deliver_local(self, diagram_id: str, message: Message) -> None:
        room = list(self._rooms.get(diagram_id, {}).values())
        if not room:
            return
        await asyncio.gather(*(client.send(message) for client in room), return_exceptions=True)


def parse_cursor_message(payload: Any) -> tuple[float, float] | None:
    """Проверяет координаты курсора из сокета; `None` — сообщение мимо."""
    if not isinstance(payload, dict) or payload.get("type") != "cursor":
        return None
    result: list[float] = []
    for name in ("x", "y"):
        value = payload.get(name)
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            return None
        number = float(value)
        if not math.isfinite(number) or abs(number) > MAX_CURSOR_COORDINATE:
            return None
        result.append(number)
    return result[0], result[1]


#: Один хаб на процесс: комнаты общие для всех WebSocket-соединений.
presence_hub = PresenceHub()


__all__ = [
    "CURSOR_COLORS",
    "PRESENCE_CHANNEL_PREFIX",
    "PresenceClient",
    "PresenceHub",
    "cursor_color",
    "parse_cursor_message",
    "presence_hub",
]
