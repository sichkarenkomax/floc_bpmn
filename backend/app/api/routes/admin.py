"""4.10 и 4.12: админ-настройки безопасности, пользователи и группы доступа."""

from __future__ import annotations

from app.api.deps import get_current_user, get_session
from app.core.acl import Principal
from app.core.events import USER_CREATED
from app.core.events import publish as publish_event
from app.core.security import hash_password
from app.core.security_settings import (
    SecurityPolicy,
    load_security_policy,
    save_security_policy,
)
from app.db.models import (
    AccessGroup,
    AccessGroupMember,
    AuditEvent,
    DiagramAcl,
    Folder,
    FolderGroupAccess,
    ModulePermissionGrant,
    SecuritySetting,
    User,
    UserSession,
)
from app.schemas.admin import (
    AccessGroupCreate,
    AccessGroupRead,
    AccessGroupUpdate,
    AdminFolderRead,
    AdminUserCreate,
    AdminUserRead,
    AdminUserUpdate,
    AuditEventRead,
    FolderGrantCreate,
    FolderGrantRead,
    GroupMemberAdd,
    GroupMemberRead,
    SecurityRead,
    SecurityUpdate,
)
from app.schemas.auth import compose_display_name, normalize_name_part, split_display_name
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from sqlalchemy import Delete, delete, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession


async def require_admin(principal: Principal = Depends(get_current_user)) -> Principal:
    if not principal.is_admin:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={"code": "AdminRequired", "message": "нужны права администратора"},
        )
    return principal


router = APIRouter(prefix="/admin", tags=["admin"], dependencies=[Depends(require_admin)])


async def _folder_paths(session: AsyncSession) -> dict[str, tuple[str, str]]:
    """id папки → (имя, полный путь). Нужно и группам, и проверкам."""
    rows = (await session.execute(select(Folder.id, Folder.name, Folder.parent_id))).all()
    names = {row_id: name for row_id, name, _ in rows}
    parents = {row_id: parent for row_id, _, parent in rows}
    paths: dict[str, tuple[str, str]] = {}
    for folder_id, name in names.items():
        parts = [name]
        current = parents.get(folder_id)
        seen = {folder_id}
        while current is not None and current not in seen:
            seen.add(current)
            parts.append(names.get(current, "Папка"))
            current = parents.get(current)
        paths[folder_id] = (name, " / ".join(reversed(parts)))
    return paths


async def _group_read(
    session: AsyncSession,
    group: AccessGroup,
    paths: dict[str, tuple[str, str]] | None = None,
) -> AccessGroupRead:
    paths = paths or await _folder_paths(session)
    members = (
        await session.execute(
            select(User.id, User.email, User.username, User.display_name)
            .join(AccessGroupMember, AccessGroupMember.user_id == User.id)
            .where(AccessGroupMember.group_id == group.id)
            .order_by(User.display_name, User.email)
        )
    ).all()
    grants = (
        await session.execute(
            select(FolderGroupAccess.folder_id, FolderGroupAccess.role).where(
                FolderGroupAccess.group_id == group.id
            )
        )
    ).all()
    return AccessGroupRead(
        id=group.id,
        name=group.name,
        parent_id=group.parent_id,
        created_at=group.created_at,
        members=[
            GroupMemberRead(id=member_id, email=email, username=username, display_name=name)
            for member_id, email, username, name in members
        ],
        folders=[
            FolderGrantRead(
                folder_id=folder_id,
                folder_name=paths.get(folder_id, ("Папка", "Папка"))[0],
                folder_path=paths.get(folder_id, ("Папка", "Папка"))[1],
                role=role,
            )
            for folder_id, role in grants
        ],
    )


@router.post("/users", response_model=AdminUserRead, status_code=status.HTTP_201_CREATED)
async def create_user(
    payload: AdminUserCreate,
    session: AsyncSession = Depends(get_session),
    admin: Principal = Depends(require_admin),
) -> AdminUserRead:
    """Создаёт учётную запись без открытой регистрации.

    Пароль задаёт администратор и передаёт его пользователю сам.
    """
    if payload.email is not None:
        taken = await session.scalar(select(User.id).where(User.email == payload.email))
        if taken is not None:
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
    display_name = (
        compose_display_name(payload.last_name, payload.first_name, payload.middle_name)
        or (payload.display_name or "").strip()
        or payload.username
        or (payload.email or "").split("@")[0]
    )
    user = User(
        email=payload.email,
        username=payload.username,
        display_name=display_name,
        last_name=normalize_name_part(payload.last_name),
        first_name=normalize_name_part(payload.first_name),
        middle_name=normalize_name_part(payload.middle_name),
        position=payload.position,
        password_hash=hash_password(payload.password),
        is_admin=payload.is_admin,
    )
    session.add(user)
    await session.flush()
    session.add(
        AuditEvent(
            actor_id=admin.id,
            actor_name=admin.display_name,
            action="user.create",
            subject_type="user",
            subject_id=user.id,
            subject_name=user.display_name,
            details={"username": user.username, "email": user.email, "is_admin": user.is_admin},
        )
    )
    await session.commit()
    await session.refresh(user)
    await publish_event(USER_CREATED, {"user_id": user.id, "email": user.email})
    return AdminUserRead(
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
        is_active=user.is_active,
        must_set_password=user.must_set_password,
        created_at=user.created_at,
    )


@router.get("/users", response_model=list[AdminUserRead])
async def list_users(
    session: AsyncSession = Depends(get_session),
    query: str = Query(default="", max_length=320),
    role: str = Query(default="all", pattern="^(all|admin|member|inactive)$"),
    sort: str = Query(default="name", pattern="^(name|email|created)$"),
) -> list[AdminUserRead]:
    statement = select(User)
    term = query.strip().lower()
    if term:
        statement = statement.where(
            or_(
                func.lower(User.email).contains(term),
                func.lower(User.username).contains(term),
                func.lower(User.display_name).contains(term),
                func.lower(User.last_name).contains(term),
                func.lower(User.first_name).contains(term),
                func.lower(User.middle_name).contains(term),
                func.lower(User.position).contains(term),
            )
        )
    if role == "admin":
        statement = statement.where(User.is_admin.is_(True))
    elif role == "member":
        statement = statement.where(User.is_admin.is_(False), User.is_active.is_(True))
    elif role == "inactive":
        statement = statement.where(User.is_active.is_(False))
    order = {
        "name": (User.display_name, User.email),
        "email": (User.email,),
        "created": (User.created_at.desc(),),
    }[sort]
    users = list((await session.scalars(statement.order_by(*order))).all())
    if not users:
        return []
    memberships = (
        await session.execute(
            select(AccessGroupMember.user_id, AccessGroup.name)
            .join(AccessGroup, AccessGroup.id == AccessGroupMember.group_id)
            .where(AccessGroupMember.user_id.in_([user.id for user in users]))
        )
    ).all()
    by_user: dict[str, list[str]] = {}
    for user_id, group_name in memberships:
        by_user.setdefault(user_id, []).append(group_name)
    return [
        AdminUserRead(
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
            is_active=user.is_active,
            must_set_password=user.must_set_password,
            created_at=user.created_at,
            groups=sorted(by_user.get(user.id, [])),
        )
        for user in users
    ]


@router.patch("/users/{user_id}", response_model=AdminUserRead)
async def update_user(
    user_id: str,
    payload: AdminUserUpdate,
    session: AsyncSession = Depends(get_session),
    admin: Principal = Depends(require_admin),
) -> AdminUserRead:
    user = await session.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="пользователь не найден")
    if user.id == admin.id and payload.is_admin is False:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": "SelfDemote", "message": "нельзя снять права с самого себя"},
        )
    if payload.is_admin is not None:
        if not payload.is_admin and user.is_admin:
            admins = await session.scalar(
                select(func.count()).select_from(User).where(User.is_admin.is_(True))
            )
            if (admins or 0) <= 1:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail={"code": "LastAdmin", "message": "должен остаться хотя бы один админ"},
                )
        user.is_admin = payload.is_admin
    if payload.is_active is not None:
        if user.id == admin.id and payload.is_active is False:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={"code": "SelfDisable", "message": "нельзя отключить самого себя"},
            )
        user.is_active = payload.is_active
        if not payload.is_active:
            await session.execute(delete_sessions(user.id))

    fields = payload.model_fields_set
    if "username" in fields:
        if payload.username is not None:
            taken = await session.scalar(
                select(User.id).where(User.username == payload.username, User.id != user.id)
            )
            if taken is not None:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail={
                        "code": "UsernameTaken",
                        "message": "пользователь с таким логином уже есть",
                    },
                )
        user.username = payload.username
    if "email" in fields:
        if payload.email is not None:
            taken = await session.scalar(
                select(User.id).where(User.email == payload.email, User.id != user.id)
            )
            if taken is not None:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail={"code": "EmailTaken", "message": "пользователь с таким email уже есть"},
                )
        user.email = payload.email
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
        user.position = payload.position
    if "avatar" in fields:
        user.avatar = payload.avatar
    if payload.password is not None:
        user.password_hash = hash_password(payload.password)
        user.must_set_password = False
        # Сброс чужого пароля завершает все сессии пользователя; свою — не трогаем.
        if user.id != admin.id:
            await session.execute(delete_sessions(user.id))

    await session.commit()
    await session.refresh(user)
    return AdminUserRead(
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
        is_active=user.is_active,
        must_set_password=user.must_set_password,
        created_at=user.created_at,
    )


@router.delete("/users/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_user(
    user_id: str,
    session: AsyncSession = Depends(get_session),
    admin: Principal = Depends(require_admin),
) -> Response:
    """Удаляет учётную запись. Схемы остаются с подписью прежнего владельца."""
    user = await session.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="пользователь не найден")
    if user.id == admin.id:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": "SelfDelete", "message": "нельзя удалить самого себя"},
        )
    if user.is_admin:
        admins = await session.scalar(
            select(func.count()).select_from(User).where(User.is_admin.is_(True))
        )
        if (admins or 0) <= 1:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={"code": "LastAdmin", "message": "должен остаться хотя бы один админ"},
            )
    session.add(
        AuditEvent(
            actor_id=admin.id,
            actor_name=admin.display_name,
            action="user.delete",
            subject_type="user",
            subject_id=user.id,
            subject_name=user.display_name,
            details={"username": user.username, "email": user.email},
        )
    )
    await session.execute(delete_sessions(user.id))
    await session.execute(delete(AccessGroupMember).where(AccessGroupMember.user_id == user.id))
    await session.execute(delete(DiagramAcl).where(DiagramAcl.user_id == user.id))
    await session.execute(
        delete(ModulePermissionGrant).where(
            ModulePermissionGrant.subject_type == "user",
            ModulePermissionGrant.subject_id == user.id,
        )
    )
    await session.delete(user)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def delete_sessions(user_id: str) -> Delete:
    return delete(UserSession).where(UserSession.user_id == user_id)


@router.get("/audit", response_model=list[AuditEventRead])
async def list_audit(
    limit: int = Query(default=100, ge=1, le=500),
    action: str | None = Query(default=None, max_length=64),
    session: AsyncSession = Depends(get_session),
) -> list[AuditEventRead]:
    """4.16–4.17: журнал передач владения и массовых прав.

    Новые события сверху; фильтр по действию — для узкой проверки.
    """
    query = select(AuditEvent).order_by(AuditEvent.created_at.desc()).limit(limit)
    if action:
        query = query.where(AuditEvent.action == action)
    rows = (await session.scalars(query)).all()
    return [AuditEventRead.model_validate(row) for row in rows]


@router.get("/folders", response_model=list[AdminFolderRead])
async def list_all_folders(session: AsyncSession = Depends(get_session)) -> list[AdminFolderRead]:
    paths = await _folder_paths(session)
    folders = (await session.execute(select(Folder).order_by(Folder.name))).scalars().all()
    return [
        AdminFolderRead(
            id=folder.id,
            name=folder.name,
            path=paths.get(folder.id, (folder.name, folder.name))[1],
            owner_id=folder.owner_id,
        )
        for folder in folders
    ]


@router.get("/groups", response_model=list[AccessGroupRead])
async def list_groups(session: AsyncSession = Depends(get_session)) -> list[AccessGroupRead]:
    paths = await _folder_paths(session)
    groups = list((await session.scalars(select(AccessGroup).order_by(AccessGroup.name))).all())
    return [await _group_read(session, group, paths) for group in groups]


async def _load_group(session: AsyncSession, group_id: str) -> AccessGroup:
    group = await session.get(AccessGroup, group_id)
    if group is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="группа не найдена")
    return group


async def _ensure_no_group_cycle(
    session: AsyncSession, group: AccessGroup, parent_id: str | None
) -> None:
    current = parent_id
    seen: set[str] = set()
    while current is not None:
        if current == group.id:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={"code": "GroupCycle", "message": "нельзя вложить группу в саму себя"},
            )
        if current in seen:
            return
        seen.add(current)
        parent = await session.get(AccessGroup, current)
        current = parent.parent_id if parent is not None else None


@router.post("/groups", response_model=AccessGroupRead, status_code=status.HTTP_201_CREATED)
async def create_group(
    payload: AccessGroupCreate,
    session: AsyncSession = Depends(get_session),
    admin: Principal = Depends(require_admin),
) -> AccessGroupRead:
    if payload.parent_id is not None:
        await _load_group(session, payload.parent_id)
    group = AccessGroup(
        name=payload.name.strip(),
        parent_id=payload.parent_id,
        created_by=admin.id,
    )
    session.add(group)
    await session.commit()
    await session.refresh(group)
    return await _group_read(session, group)


@router.patch("/groups/{group_id}", response_model=AccessGroupRead)
async def update_group(
    group_id: str,
    payload: AccessGroupUpdate,
    session: AsyncSession = Depends(get_session),
) -> AccessGroupRead:
    group = await _load_group(session, group_id)
    if payload.name is not None:
        group.name = payload.name.strip()
    if "parent_id" in payload.model_fields_set:
        if payload.parent_id is not None:
            await _load_group(session, payload.parent_id)
        await _ensure_no_group_cycle(session, group, payload.parent_id)
        group.parent_id = payload.parent_id
    await session.commit()
    await session.refresh(group)
    return await _group_read(session, group)


@router.delete("/groups/{group_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_group(group_id: str, session: AsyncSession = Depends(get_session)) -> Response:
    group = await _load_group(session, group_id)
    # Люди и папки не удаляются: группа — только папка пользователей и прав.
    await session.execute(
        update(AccessGroup).where(AccessGroup.parent_id == group.id).values(parent_id=None)
    )
    await session.execute(delete(AccessGroupMember).where(AccessGroupMember.group_id == group.id))
    await session.execute(delete(FolderGroupAccess).where(FolderGroupAccess.group_id == group.id))
    await session.execute(
        delete(ModulePermissionGrant).where(
            ModulePermissionGrant.subject_type == "group",
            ModulePermissionGrant.subject_id == group.id,
        )
    )
    await session.delete(group)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.put("/groups/{group_id}/members", response_model=AccessGroupRead)
async def add_member(
    group_id: str,
    payload: GroupMemberAdd,
    session: AsyncSession = Depends(get_session),
) -> AccessGroupRead:
    group = await _load_group(session, group_id)
    user = await session.get(User, payload.user_id)
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="пользователь не найден")
    exists = await session.scalar(
        select(AccessGroupMember).where(
            AccessGroupMember.group_id == group_id,
            AccessGroupMember.user_id == user.id,
        )
    )
    if exists is None:
        session.add(AccessGroupMember(group_id=group_id, user_id=user.id))
        await session.commit()
    return await _group_read(session, group)


@router.delete("/groups/{group_id}/members/{user_id}", response_model=AccessGroupRead)
async def remove_member(
    group_id: str,
    user_id: str,
    session: AsyncSession = Depends(get_session),
) -> AccessGroupRead:
    group = await _load_group(session, group_id)
    row = await session.scalar(
        select(AccessGroupMember).where(
            AccessGroupMember.group_id == group_id,
            AccessGroupMember.user_id == user_id,
        )
    )
    if row is not None:
        await session.delete(row)
        await session.commit()
    return await _group_read(session, group)


@router.put("/groups/{group_id}/folders", response_model=AccessGroupRead)
async def grant_folder(
    group_id: str,
    payload: FolderGrantCreate,
    session: AsyncSession = Depends(get_session),
) -> AccessGroupRead:
    group = await _load_group(session, group_id)
    folder = await session.get(Folder, payload.folder_id)
    if folder is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="папка не найдена")
    row = await session.scalar(
        select(FolderGroupAccess).where(
            FolderGroupAccess.group_id == group_id,
            FolderGroupAccess.folder_id == folder.id,
        )
    )
    if row is None:
        session.add(FolderGroupAccess(group_id=group_id, folder_id=folder.id, role=payload.role))
    else:
        row.role = payload.role
    await session.commit()
    return await _group_read(session, group)


@router.delete("/groups/{group_id}/folders/{folder_id}", response_model=AccessGroupRead)
async def revoke_folder(
    group_id: str,
    folder_id: str,
    session: AsyncSession = Depends(get_session),
) -> AccessGroupRead:
    group = await _load_group(session, group_id)
    row = await session.scalar(
        select(FolderGroupAccess).where(
            FolderGroupAccess.group_id == group_id,
            FolderGroupAccess.folder_id == folder_id,
        )
    )
    if row is not None:
        await session.delete(row)
        await session.commit()
    return await _group_read(session, group)


async def _security_read(session: AsyncSession, request: Request) -> SecurityRead:
    settings = request.app.state.settings
    policy = await load_security_policy(session, settings)
    request.app.state.security_policy = policy
    row = await session.get(SecuritySetting, "default")
    return SecurityRead(
        **policy.model_dump(),
        headers=policy.effective_headers(),
        updated_at=row.updated_at if row is not None else None,
        updated_by=row.updated_by if row is not None else None,
    )


@router.get("/security", response_model=SecurityRead)
async def get_security(
    request: Request, session: AsyncSession = Depends(get_session)
) -> SecurityRead:
    return await _security_read(session, request)


@router.put("/security", response_model=SecurityRead)
async def update_security(
    payload: SecurityUpdate,
    request: Request,
    session: AsyncSession = Depends(get_session),
    admin: Principal = Depends(require_admin),
) -> SecurityRead:
    try:
        policy = SecurityPolicy.model_validate(payload.model_dump())
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={"code": "InvalidSecurityPolicy", "message": str(exc)},
        ) from exc
    await save_security_policy(session, policy, admin.id)
    request.app.state.security_policy = policy
    return await _security_read(session, request)


__all__ = ["router"]
