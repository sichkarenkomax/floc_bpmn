"""Учётные записи и сессии (4.1)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from app.api.deps import get_current_user, get_session
from app.core.acl import Principal
from app.core.config import Settings
from app.core.events import USER_CREATED
from app.core.events import publish as publish_event
from app.core.security import (
    hash_password,
    new_session_token,
    token_hash,
    verify_password,
)
from app.db.models import User, UserSession
from app.schemas.auth import (
    AvatarUpdate,
    LoginRequest,
    PasswordChange,
    PasswordSet,
    ProfileUpdate,
    RegisterRequest,
    TokenRead,
    UserRead,
    compose_display_name,
    normalize_name_part,
    normalize_position,
    split_display_name,
)
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

router = APIRouter(prefix="/auth", tags=["auth"])

SESSION_COOKIE = "bs_session"


def _user_read(user: User) -> UserRead:
    return UserRead(
        id=user.id,
        email=user.email,
        username=user.username,
        display_name=user.display_name,
        last_name=user.last_name or "",
        first_name=user.first_name or "",
        middle_name=user.middle_name or "",
        position=user.position,
        avatar=user.avatar,
        is_admin=user.is_admin,
        must_set_password=user.must_set_password,
    )


def _principal_read(principal: Principal, user: User | None = None) -> UserRead:
    return UserRead(
        id=principal.id,
        email=principal.email,
        username=principal.username,
        display_name=principal.display_name,
        last_name=(user.last_name if user is not None else None) or "",
        first_name=(user.first_name if user is not None else None) or "",
        middle_name=(user.middle_name if user is not None else None) or "",
        position=user.position if user is not None else None,
        avatar=user.avatar if user is not None else None,
        is_admin=principal.is_admin,
        is_anonymous=principal.is_anonymous,
        must_set_password=principal.must_set_password,
    )


async def _create_session(
    session: AsyncSession, user: User, *, ttl_days: int
) -> tuple[str, datetime]:
    token = new_session_token()
    expires_at = datetime.now(UTC) + timedelta(days=ttl_days)
    session.add(UserSession(user_id=user.id, token_hash=token_hash(token), expires_at=expires_at))
    await session.flush()
    return token, expires_at


@router.post(
    "/register",
    response_model=TokenRead,
    status_code=status.HTTP_201_CREATED,
)
async def register(
    request: Request,
    payload: RegisterRequest,
    session: AsyncSession = Depends(get_session),
) -> TokenRead:
    settings: Settings = request.app.state.settings
    # Первый зарегистрировавшийся становится администратором: иначе в чистой
    # установке некому выдать первую роль. Поэтому закрытая регистрация всё
    # равно пропускает создание самой первой учётной записи.
    is_first = (await session.scalar(select(func.count()).select_from(User))) == 0
    if not settings.registration_enabled and not is_first:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={"code": "RegistrationDisabled", "message": "регистрация закрыта"},
        )
    exists = await session.scalar(select(User.id).where(User.email == payload.email))
    if exists is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": "EmailTaken", "message": "пользователь с таким email уже есть"},
        )
    if payload.username is not None:
        taken = await session.scalar(select(User.id).where(User.username == payload.username))
        if taken is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={
                    "code": "UsernameTaken",
                    "message": "пользователь с таким логином уже есть",
                },
            )
    # Первый зарегистрировавшийся становится администратором: иначе в чистой
    # установке некому выдать первую роль.
    display_name = payload.display_name or payload.username or payload.email.split("@")[0]
    last_name, first_name, middle_name = split_display_name(display_name)
    user = User(
        email=payload.email,
        username=payload.username,
        display_name=display_name,
        last_name=last_name,
        first_name=first_name,
        middle_name=middle_name,
        password_hash=hash_password(payload.password),
        is_admin=is_first,
    )
    session.add(user)
    await session.flush()
    token, expires_at = await _create_session(session, user, ttl_days=settings.session_ttl_days)
    await session.commit()
    await session.refresh(user)
    await publish_event(USER_CREATED, {"user_id": user.id, "email": user.email})
    return TokenRead(token=token, expires_at=expires_at, user=_user_read(user))


@router.post("/login", response_model=TokenRead)
async def login(
    request: Request,
    payload: LoginRequest,
    session: AsyncSession = Depends(get_session),
) -> TokenRead:
    identifier = payload.email
    if "@" in identifier:
        user = await session.scalar(select(User).where(User.email == identifier))
    else:
        user = await session.scalar(select(User).where(User.username == identifier))
    password_ok = False
    if user is not None and user.is_active:
        if user.must_set_password and not user.password_hash:
            # Пароль ещё не задан: пускаем с пустым паролем, дальше клиент
            # обязывает установить пароль (остальные API закрыты до этого).
            password_ok = payload.password == ""
        else:
            password_ok = verify_password(payload.password, user.password_hash)
    if user is None or not password_ok:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={
                "code": "InvalidCredentials",
                "message": "неверный email, логин или пароль",
            },
            headers={"WWW-Authenticate": "Bearer"},
        )
    settings: Settings = request.app.state.settings
    token, expires_at = await _create_session(session, user, ttl_days=settings.session_ttl_days)
    await session.commit()
    return TokenRead(token=token, expires_at=expires_at, user=_user_read(user))


@router.get("/me", response_model=UserRead)
async def me(
    principal: Principal = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> UserRead:
    user = await session.get(User, principal.id) if not principal.is_anonymous else None
    return _principal_read(principal, user)


async def _ensure_unique(
    session: AsyncSession,
    user: User,
    *,
    username: str | None = None,
    email: str | None = None,
) -> None:
    if username is not None:
        taken = await session.scalar(
            select(User.id).where(User.username == username, User.id != user.id)
        )
        if taken is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={
                    "code": "UsernameTaken",
                    "message": "пользователь с таким логином уже есть",
                },
            )
    if email is not None:
        taken = await session.scalar(select(User.id).where(User.email == email, User.id != user.id))
        if taken is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={"code": "EmailTaken", "message": "пользователь с таким email уже есть"},
            )


@router.patch("/me", response_model=UserRead)
async def update_me(
    payload: ProfileUpdate,
    principal: Principal = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> UserRead:
    user = await session.get(User, principal.id)
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="пользователь не найден")
    fields = payload.model_fields_set
    name_fields = {"last_name", "first_name", "middle_name"} & fields
    if name_fields:
        if "last_name" in fields:
            user.last_name = normalize_name_part(payload.last_name)
        if "first_name" in fields:
            user.first_name = normalize_name_part(payload.first_name)
        if "middle_name" in fields:
            user.middle_name = normalize_name_part(payload.middle_name)
        assembled = compose_display_name(user.last_name, user.first_name, user.middle_name)
        if assembled:
            user.display_name = assembled
    elif "display_name" in fields and payload.display_name is not None:
        user.display_name = payload.display_name.strip()
        user.last_name, user.first_name, user.middle_name = split_display_name(user.display_name)
    if "position" in fields:
        user.position = normalize_position(payload.position)
    if "username" in fields:
        await _ensure_unique(session, user, username=payload.username)
        user.username = payload.username
    if "email" in fields:
        await _ensure_unique(session, user, email=payload.email)
        user.email = payload.email
    await session.commit()
    await session.refresh(user)
    return _user_read(user)


@router.put("/avatar", response_model=UserRead)
async def update_avatar(
    payload: AvatarUpdate,
    principal: Principal = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> UserRead:
    user = await session.get(User, principal.id)
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="пользователь не найден")
    user.avatar = payload.avatar
    await session.commit()
    await session.refresh(user)
    return _user_read(user)


def _current_token(request: Request) -> str:
    return request.headers.get("authorization", "").partition(" ")[2].strip()


async def _delete_other_sessions(session: AsyncSession, request: Request, user_id: str) -> None:
    """Удаляет все сессии пользователя, кроме той, с которой пришёл запрос (7)."""
    statement = delete(UserSession).where(UserSession.user_id == user_id)
    token = _current_token(request)
    if token:
        statement = statement.where(UserSession.token_hash != token_hash(token))
    await session.execute(statement)


@router.post("/password", response_model=UserRead)
async def change_password(
    payload: PasswordChange,
    request: Request,
    principal: Principal = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> UserRead:
    user = await session.get(User, principal.id)
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="пользователь не найден")
    if not user.password_hash or not verify_password(payload.current_password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={"code": "WrongPassword", "message": "текущий пароль указан неверно"},
        )
    user.password_hash = hash_password(payload.new_password)
    user.must_set_password = False
    if payload.logout_other_sessions:
        # 7: чужие сессии закрываются, текущая всегда остаётся рабочей.
        await _delete_other_sessions(session, request, user.id)
    await session.commit()
    await session.refresh(user)
    return _user_read(user)


@router.post("/set-password", response_model=UserRead)
async def set_password(
    payload: PasswordSet,
    request: Request,
    principal: Principal = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> UserRead:
    """Первый вход администратора без пароля: задаёт пароль и открывает доступ."""
    user = await session.get(User, principal.id)
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="пользователь не найден")
    if not user.must_set_password:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": "PasswordAlreadySet", "message": "пароль уже задан"},
        )
    user.password_hash = hash_password(payload.new_password)
    user.must_set_password = False
    # Первый вход: остальные сессии закрываются, чтобы старый пустой пароль
    # больше никто не использовал.
    await _delete_other_sessions(session, request, user.id)
    await session.commit()
    await session.refresh(user)
    return _user_read(user)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(
    request: Request,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(get_current_user),
) -> Response:
    """Удаляет текущую сессию; локальный анонимный режим выходить некуда."""
    token = request.headers.get("authorization", "").partition(" ")[2].strip()
    if token:
        row = await session.scalar(
            select(UserSession).where(UserSession.token_hash == token_hash(token))
        )
        if row is not None:
            await session.delete(row)
            await session.commit()
    _ = principal
    return Response(status_code=status.HTTP_204_NO_CONTENT)


__all__ = ["router"]
