"""Создаёт администратора при установке с закрытой регистрацией.

Запуск внутри backend-контейнера:
    FLOC_ADMIN_LOGIN=admin FLOC_ADMIN_PASSWORD=... python -m app.bootstrap_admin
    FLOC_ADMIN_EMAIL=admin@example.com FLOC_ADMIN_PASSWORD=... python -m app.bootstrap_admin

Логин может быть обычным именем входа или email (если содержит «@»).
"""

from __future__ import annotations

import asyncio
import os
import sys

from sqlalchemy import select

from app.core.db import dispose_engine, get_session_factory
from app.core.security import hash_password
from app.db.models import User
from app.schemas.auth import _EMAIL_RE, normalize_username

_EMAIL_MIN = 3
_PASSWORD_MIN = 8


def _split_login(login: str) -> tuple[str | None, str | None]:
    """Возвращает (username, email) из введённого логина."""
    normalized = login.strip().lower()
    if not normalized:
        msg = "нужен логин администратора"
        raise ValueError(msg)
    if "@" in normalized:
        if len(normalized) < _EMAIL_MIN or not _EMAIL_RE.match(normalized):
            msg = "нужен корректный email"
            raise ValueError(msg)
        return None, normalized
    return normalize_username(normalized), None


async def create_admin(login: str, password: str, email: str | None = None) -> tuple[str, str]:
    """Создаёт администратора или обновляет существующего пользователя."""
    username, parsed_email = _split_login(login)
    normalized_email = (email or "").strip().lower() or parsed_email
    if normalized_email is not None and (
        len(normalized_email) < _EMAIL_MIN or not _EMAIL_RE.match(normalized_email)
    ):
        msg = "нужен корректный email"
        raise ValueError(msg)
    if username is None and normalized_email is None:
        msg = "нужен логин или email администратора"
        raise ValueError(msg)
    # Пустой пароль разрешён: администратор задаст его при первом входе.
    if password and len(password) < _PASSWORD_MIN:
        msg = "пароль короче 8 символов"
        raise ValueError(msg)

    async with get_session_factory()() as session:
        user: User | None = None
        if username is not None:
            user = await session.scalar(select(User).where(User.username == username))
        if user is None and normalized_email is not None:
            user = await session.scalar(select(User).where(User.email == normalized_email))
        if user is None:
            user = User(
                email=normalized_email,
                username=username,
                # ФИО не подставляем из логина: администратор задаст его сам в профиле.
                display_name="Администратор",
                password_hash=hash_password(password) if password else "",
                must_set_password=not password,
                is_admin=True,
            )
            session.add(user)
            action = "создан"
        else:
            if username is not None and user.username != username:
                taken = await session.scalar(
                    select(User.id).where(User.username == username, User.id != user.id)
                )
                if taken is not None:
                    msg = "пользователь с таким логином уже есть"
                    raise ValueError(msg)
                user.username = username
            if normalized_email is not None and user.email != normalized_email:
                taken = await session.scalar(
                    select(User.id).where(User.email == normalized_email, User.id != user.id)
                )
                if taken is not None:
                    msg = "пользователь с таким email уже есть"
                    raise ValueError(msg)
                user.email = normalized_email
            user.is_admin = True
            user.is_active = True
            if password:
                user.password_hash = hash_password(password)
                user.must_set_password = False
            action = "обновлён"
        await session.commit()
        identifier = username or normalized_email or login.strip().lower()
    return action, identifier


async def _main() -> int:
    login = os.environ.get("FLOC_ADMIN_LOGIN") or os.environ.get("FLOC_ADMIN_USERNAME") or ""
    email = os.environ.get("FLOC_ADMIN_EMAIL", "")
    if not login:
        # Старый вызов с одним email.
        login = email
        email = ""
    password = os.environ.get("FLOC_ADMIN_PASSWORD", "")
    try:
        action, identifier = await create_admin(login, password, email or None)
    except ValueError as exc:
        print(f"Ошибка: {exc}", file=sys.stderr)
        return 1
    print(f"Администратор {identifier} {action}.")
    if not password:
        print("Пароль не задан: администратор задаст его при первом входе.")
    return 0


async def _run() -> int:
    try:
        return await _main()
    finally:
        # Пул соединений закрываем в том же событийном цикле, где он открыт.
        await dispose_engine()


def main() -> None:
    raise SystemExit(asyncio.run(_run()))


if __name__ == "__main__":
    main()
