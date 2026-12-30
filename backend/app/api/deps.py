"""Зависимости FastAPI."""

from __future__ import annotations

from collections.abc import AsyncIterator
from datetime import UTC, datetime

from app.core.acl import Principal, Role, ensure_diagram_access
from app.core.config import Settings
from app.core.db import get_session_factory
from app.core.security import API_TOKEN_PREFIX, token_hash
from app.db.models import ApiToken, Diagram, User, UserSession
from fastapi import Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

#: Идентификатор локального пользователя без входа (совместимость до 4.1).
LOCAL_USER_ID = "local"

_ANONYMOUS = Principal(
    id=LOCAL_USER_ID,
    email=None,
    display_name="Локальный пользователь",
    is_admin=True,
    is_anonymous=True,
)


async def get_session() -> AsyncIterator[AsyncSession]:
    """Сессия на один запрос; коммит делает роут, откат — контекстный менеджер."""
    async with get_session_factory()() as session:
        yield session


def _unauthorized(message: str = "нужен вход в систему") -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail={"code": "Unauthorized", "message": message},
        headers={"WWW-Authenticate": "Bearer"},
    )


async def principal_from_token(
    token: str,
    settings: Settings,
    session: AsyncSession,
) -> Principal:
    """Пользователь по bearer-токену; нужен и HTTP-запросам, и WebSocket.

    Без токена всегда 401. Анонимный администратор остаётся только для
    тестов при явном `AUTH_ALLOW_ANONYMOUS=true`; включить его в local,
    staging или production нельзя. Токен с префиксом `floc_` — ключ доступа
    внешнего клиента; остальные — сессия пользователя.
    """
    if not token.strip():
        if settings.auth_allow_anonymous and settings.environment == "test":
            return _ANONYMOUS
        raise _unauthorized()

    cleaned = token.strip()
    if cleaned.lower().startswith(API_TOKEN_PREFIX):
        return await _principal_from_api_token(cleaned, session)

    row = await session.scalar(
        select(UserSession).where(UserSession.token_hash == token_hash(cleaned))
    )
    now = datetime.now(UTC)
    expires_at = row.expires_at if row is not None else None
    if expires_at is not None and expires_at.tzinfo is None:
        # SQLite не хранит таймзону; значения пишутся в UTC.
        expires_at = expires_at.replace(tzinfo=UTC)
    if row is None or expires_at is None or expires_at <= now:
        raise _unauthorized("сессия истекла или не найдена")
    user = await session.get(User, row.user_id)
    if user is None or not user.is_active:
        raise _unauthorized("учётная запись недоступна")
    return Principal(
        id=user.id,
        email=user.email,
        username=user.username,
        display_name=user.display_name,
        is_admin=user.is_admin,
        must_set_password=user.must_set_password,
        avatar=user.avatar,
    )


async def _principal_from_api_token(token: str, session: AsyncSession) -> Principal:
    """Пользователь по ключу доступа (MCP и внешние клиенты)."""
    row = await session.scalar(select(ApiToken).where(ApiToken.token_hash == token_hash(token)))
    now = datetime.now(UTC)
    expires_at = row.expires_at if row is not None else None
    if expires_at is not None and expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=UTC)
    if row is None or (expires_at is not None and expires_at <= now):
        raise _unauthorized("ключ доступа не найден или истёк")
    user = await session.get(User, row.user_id)
    if user is None or not user.is_active:
        raise _unauthorized("учётная запись недоступна")
    last_used = row.last_used_at
    if last_used is not None and last_used.tzinfo is None:
        last_used = last_used.replace(tzinfo=UTC)
    if last_used is None or (now - last_used).total_seconds() > 300:
        row.last_used_at = now
        await session.commit()
    return Principal(
        id=user.id,
        email=user.email,
        username=user.username,
        display_name=user.display_name,
        is_admin=user.is_admin,
        avatar=user.avatar,
        token_id=row.id,
        token_scopes=tuple(row.scopes or ()),
    )


async def get_current_user(
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> Principal:
    """Пользователь по `Authorization: Bearer <token>`."""
    header = request.headers.get("authorization", "")
    scheme, _, token = header.partition(" ")
    if scheme.lower() != "bearer":
        token = ""
    principal = await principal_from_token(token, request.app.state.settings, session)
    if principal.must_set_password:
        # Пока пароль не задан, пускаем только к /auth/me, смене пароля и выходу.
        path = request.url.path.rstrip("/")
        prefix = f"{request.app.state.settings.api_prefix}/auth"
        allowed = {f"{prefix}/me", f"{prefix}/set-password", f"{prefix}/logout"}
        if path not in allowed:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail={
                    "code": "PasswordSetupRequired",
                    "message": "сначала задайте пароль",
                },
            )
    return principal


async def get_optional_user(
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> Principal | None:
    """Пользователь, если запрос авторизован; иначе `None` (публичные роуты).

    Нужен там, где анонимный доступ разрешён, но отдельное действие — нет:
    например, принудительное обновление кеша релизов (10).
    """
    header = request.headers.get("authorization", "")
    scheme, _, token = header.partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        return None
    try:
        return await principal_from_token(token, request.app.state.settings, session)
    except HTTPException:
        return None


class DiagramAccess:
    """Проверяет роль текущего пользователя на `{diagram_id}`.

    Зависимость ставится на роут: до выполнения обработчика она загружает
    диаграмму (404 если нет) и требует указанную роль (403 если не хватает).
    """

    def __init__(self, minimum: Role) -> None:
        self.minimum = minimum

    async def __call__(
        self,
        request: Request,
        session: AsyncSession = Depends(get_session),
        principal: Principal = Depends(get_current_user),
    ) -> Diagram:
        diagram_id = request.path_params.get("diagram_id")
        if not diagram_id:
            raise _unauthorized()
        diagram = await session.get(Diagram, diagram_id)
        if diagram is None or diagram.deleted_at is not None:
            # Корзина: для остальных роутов удалённая схема не существует.
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="диаграмма не найдена"
            )
        await ensure_diagram_access(session, diagram, principal, self.minimum)
        request.state.diagram = diagram
        request.state.principal = principal
        return diagram


viewer_access = DiagramAccess("viewer")
commenter_access = DiagramAccess("commenter")
editor_access = DiagramAccess("editor")
owner_access = DiagramAccess("owner")


__all__ = [
    "LOCAL_USER_ID",
    "DiagramAccess",
    "commenter_access",
    "editor_access",
    "get_current_user",
    "get_optional_user",
    "get_session",
    "owner_access",
    "principal_from_token",
    "viewer_access",
]
