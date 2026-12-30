"""4.17: массовая выдача и отзыв доступа сразу на несколько схем.

Группе права пишутся на папки схем и наследуются вложенными папками.
Отдельному пользователю — прямой ACL на каждую выбранную схему.
"""

from __future__ import annotations

from app.api.deps import get_current_user, get_session
from app.core.acl import Principal, diagram_role
from app.core.audit import record_audit
from app.db.models import (
    AccessGroup,
    Diagram,
    DiagramAcl,
    Folder,
    FolderGroupAccess,
    User,
)
from app.schemas.acl import BulkAccessItem, BulkAccessRequest, BulkAccessResult
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

router = APIRouter(prefix="/access", tags=["access"])

_RANK: dict[str, int] = {"viewer": 0, "commenter": 1, "editor": 2, "owner": 3}


async def _folder(
    session: AsyncSession, cache: dict[str, Folder | None], folder_id: str | None
) -> Folder | None:
    """Папка по id с кешем на один запрос: список схем может быть длинным."""
    if folder_id is None:
        return None
    if folder_id not in cache:
        cache[folder_id] = await session.get(Folder, folder_id)
    return cache[folder_id]


@router.post("/bulk", response_model=BulkAccessResult)
async def bulk_access(
    payload: BulkAccessRequest,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(get_current_user),
) -> BulkAccessResult:
    """Атомарно выдаёт или отзывает доступ группе или пользователю.

    Сначала проверяются все схемы и права актора; при любой ошибке не
    изменяется ни одна схема/папка, а в `items` возвращается причина.
    """
    if bool(payload.group_id) == bool(payload.user_id):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={"code": "TargetRequired", "message": "укажите группу или пользователя"},
        )

    group: AccessGroup | None = None
    target_user: User | None = None
    if payload.group_id:
        group = await session.get(AccessGroup, payload.group_id)
        if group is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail={"code": "GroupNotFound", "message": "группа не найдена"},
            )
    else:
        target_user = await session.get(User, payload.user_id or "")
        if target_user is None or not target_user.is_active:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail={"code": "UserNotFound", "message": "пользователь не найден"},
            )

    ids = list(dict.fromkeys(payload.diagram_ids))
    diagrams: dict[str, Diagram] = {}
    items: list[BulkAccessItem] = []
    folders: dict[str, Folder | None] = {}
    for diagram_id in ids:
        diagram = await session.get(Diagram, diagram_id)
        if diagram is None or diagram.deleted_at is not None:
            items.append(
                BulkAccessItem(
                    diagram_id=diagram_id,
                    title="—",
                    ok=False,
                    message="схема не найдена",
                )
            )
            continue
        diagrams[diagram_id] = diagram
        role = await diagram_role(session, diagram, principal)
        if role != "owner":
            items.append(
                BulkAccessItem(
                    diagram_id=diagram.id,
                    title=diagram.title,
                    folder_id=diagram.folder_id,
                    ok=False,
                    message="нужны права владельца схемы",
                )
            )
            continue
        if group is not None and diagram.folder_id is None:
            items.append(
                BulkAccessItem(
                    diagram_id=diagram.id,
                    title=diagram.title,
                    ok=False,
                    message="схема без папки: права группы выдаются на папку",
                )
            )
            continue
        if group is not None:
            # Права группы пишутся на папку целиком, поэтому владение схемой
            # в чужой папке не даёт права ей распоряжаться (пункт 1 аудита).
            folder = await _folder(session, folders, diagram.folder_id)
            if folder is None:
                items.append(
                    BulkAccessItem(
                        diagram_id=diagram.id,
                        title=diagram.title,
                        folder_id=diagram.folder_id,
                        ok=False,
                        message="папка схемы не найдена",
                    )
                )
                continue
            if folder.owner_id != principal.id and not principal.is_admin:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail={
                        "code": "FolderForbidden",
                        "message": "нужны права на папку схемы, а не только на схему",
                    },
                )
        if target_user is not None and target_user.id == diagram.owner_id:
            items.append(
                BulkAccessItem(
                    diagram_id=diagram.id,
                    title=diagram.title,
                    folder_id=diagram.folder_id,
                    ok=False,
                    message="пользователь уже владеет схемой",
                )
            )
            continue
        if payload.role is not None and _RANK[payload.role] > _RANK[role]:
            items.append(
                BulkAccessItem(
                    diagram_id=diagram.id,
                    title=diagram.title,
                    folder_id=diagram.folder_id,
                    ok=False,
                    message="нельзя выдать права больше своих",
                )
            )
            continue
        items.append(
            BulkAccessItem(
                diagram_id=diagram.id,
                title=diagram.title,
                folder_id=diagram.folder_id,
                ok=True,
            )
        )

    if any(not item.ok for item in items):
        return BulkAccessResult(
            applied=False,
            group_id=payload.group_id,
            user_id=payload.user_id,
            role=payload.role,
            items=items,
        )

    folder_ids: list[str] = []
    if group is not None:
        folder_ids = sorted(
            {diagram.folder_id for diagram in diagrams.values() if diagram.folder_id}
        )
        for item in items:
            folder = await _folder(session, folders, item.folder_id)
            item.folder_name = folder.name if folder is not None else None
            if payload.role is None:
                item.message = f"доступ отозван у папки «{item.folder_name}»"
            else:
                item.message = (
                    f"доступ на папку «{item.folder_name}» (наследуется вложенными папками)"
                )
        for folder_id in folder_ids:
            existing = await session.scalar(
                select(FolderGroupAccess).where(
                    FolderGroupAccess.group_id == group.id,
                    FolderGroupAccess.folder_id == folder_id,
                )
            )
            if payload.role is None:
                if existing is not None:
                    await session.delete(existing)
            elif existing is None:
                session.add(
                    FolderGroupAccess(group_id=group.id, folder_id=folder_id, role=payload.role)
                )
            else:
                existing.role = payload.role
    else:
        assert target_user is not None
        for item in items:
            existing = await session.scalar(
                select(DiagramAcl).where(
                    DiagramAcl.diagram_id == item.diagram_id,
                    DiagramAcl.user_id == target_user.id,
                )
            )
            if payload.role is None:
                if existing is not None:
                    await session.delete(existing)
                item.message = "доступ пользователя к схеме отозван"
            elif existing is None:
                session.add(
                    DiagramAcl(
                        diagram_id=item.diagram_id,
                        user_id=target_user.id,
                        role=payload.role,
                    )
                )
                item.message = "доступ выдан пользователю"
            else:
                existing.role = payload.role
                item.message = "роль пользователя обновлена"

    if group is not None:
        subject_id = group.id
        subject_name = group.name
    else:
        assert target_user is not None
        subject_id = target_user.id
        subject_name = target_user.display_name
    await record_audit(
        session,
        principal,
        action="diagram.group_access_bulk" if group is not None else "diagram.user_access_bulk",
        subject_type="group" if group is not None else "user",
        subject_id=subject_id,
        subject_name=subject_name,
        details={
            "role": payload.role,
            "folder_ids": folder_ids,
            "diagram_ids": list(diagrams),
            "diagram_count": len(diagrams),
        },
    )
    await session.commit()
    return BulkAccessResult(
        applied=True,
        group_id=payload.group_id,
        user_id=payload.user_id,
        role=payload.role,
        items=items,
    )


__all__ = ["router"]
