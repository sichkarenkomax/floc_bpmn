"""Версии, связанные страницы, комментарии и права страниц и папок."""

from __future__ import annotations

import difflib

from app.core.contracts import Principal, get_session, require_module_permission
from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from .access import DENIED, can_edit, can_read, folder_role, load_page_access
from .models import (
    ACTIVE,
    DRAFT,
    VERSION_STATUSES,
    KbAcl,
    KbComment,
    KbFolder,
    KbPage,
    KbPageLink,
    KbPageRef,
    KbPageVersion,
)
from .names import group_names, user_names
from .schemas import (
    AclCreate,
    AclInfo,
    AclTargetInfo,
    CommentCreate,
    CommentInfo,
    DiffLine,
    LinkCreate,
    LinkInfo,
    PageRefCreate,
    PageRefInfo,
    VersionDiff,
    VersionInfo,
    VersionUpdate,
)

MODULE_ID = "kb"
router = APIRouter()

_READ = require_module_permission(MODULE_ID, "kb.read")
_EDIT = require_module_permission(MODULE_ID, "kb.edit")


def _not_found(code: str, message: str) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail={"code": code, "message": message},
    )


def _conflict(code: str, message: str) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail={"code": code, "message": message},
    )


def _forbidden(code: str, message: str) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail={"code": code, "message": message},
    )


async def _page(session: AsyncSession, principal: Principal, page_id: str) -> KbPage:
    page = await session.get(KbPage, page_id)
    if page is None:
        raise _not_found("PageNotFound", "страница не найдена")
    access = await load_page_access(session, principal)
    if not can_read(access, page.id):
        raise _not_found("PageNotFound", "страница не найдена")
    return page


async def _page_for_edit(session: AsyncSession, principal: Principal, page_id: str) -> KbPage:
    page = await _page(session, principal, page_id)
    access = await load_page_access(session, principal)
    if not can_edit(access, page.id):
        raise _forbidden("PageReadOnly", "нет права изменять страницу")
    return page


async def _version(
    session: AsyncSession, page_id: str, version: int, revision: int = 0
) -> KbPageVersion:
    row = await session.scalar(
        select(KbPageVersion).where(
            KbPageVersion.page_id == page_id,
            KbPageVersion.version == version,
            KbPageVersion.revision == revision,
        )
    )
    if row is None:
        raise _not_found("VersionNotFound", "версия страницы не найдена")
    return row


def parse_version_key(raw: str) -> tuple[int, int]:
    """Разобрать метку версии: `3` — действующая, `3.2` — вторая редакция."""
    text = raw.strip().lower().removeprefix("v")
    head, _, tail = text.partition(".")
    try:
        version = int(head)
        revision = int(tail) if tail else 0
    except ValueError:
        raise _not_found("VersionNotFound", "версия страницы не найдена") from None
    if version < 1 or revision < 0:
        raise _not_found("VersionNotFound", "версия страницы не найдена")
    return version, revision


async def _version_info(session: AsyncSession, version: KbPageVersion) -> VersionInfo:
    names = await user_names(session, [version.author_id or ""])
    return VersionInfo(
        version=version.version,
        revision=version.revision,
        label=f"{version.version}"
        if version.revision <= 0
        else f"{version.version}.{version.revision}",
        title=version.title,
        content_md=version.content_md,
        author_id=version.author_id,
        author_name=version.author_name or names.get(version.author_id or ""),
        status=version.status or DRAFT,
        created_at=version.created_at,
    )


async def page_refs_out(session: AsyncSession, page_id: str, access: object) -> list[PageRefInfo]:
    rows = (
        await session.execute(
            select(
                KbPageRef.id,
                KbPageRef.target_page_id,
                KbPage.id,
                KbPage.title,
                KbPageRef.created_at,
            )
            .join(KbPage, KbPage.id == KbPageRef.target_page_id)
            .where(KbPageRef.page_id == page_id)
            .order_by(KbPage.title)
        )
    ).all()
    items: list[PageRefInfo] = []
    for ref_id, target_id, row_id, title, created_at in rows:
        if not can_read(access, row_id):  # type: ignore[arg-type]
            continue
        items.append(
            PageRefInfo(
                id=ref_id,
                page_id=target_id,
                page_title=title,
                created_at=created_at,
            )
        )
    return items


async def page_refs_in(session: AsyncSession, page_id: str, access: object) -> list[PageRefInfo]:
    rows = (
        await session.execute(
            select(KbPageRef.id, KbPageRef.page_id, KbPage.title, KbPageRef.created_at)
            .join(KbPage, KbPage.id == KbPageRef.page_id)
            .where(KbPageRef.target_page_id == page_id)
            .order_by(KbPage.title)
        )
    ).all()
    items: list[PageRefInfo] = []
    for ref_id, source_id, title, created_at in rows:
        if not can_read(access, source_id):  # type: ignore[arg-type]
            continue
        items.append(
            PageRefInfo(
                id=ref_id,
                page_id=source_id,
                page_title=title,
                created_at=created_at,
            )
        )
    return items


async def page_comments(
    session: AsyncSession,
    page_id: str,
    principal: Principal,
    can_delete_any: bool,
) -> list[CommentInfo]:
    rows = await session.scalars(
        select(KbComment)
        .where(KbComment.page_id == page_id)
        .order_by(KbComment.created_at, KbComment.id)
    )
    comments = list(rows.all())
    names = await user_names(session, [row.author_id or "" for row in comments])
    return [
        CommentInfo(
            id=row.id,
            body=row.body,
            author_id=row.author_id,
            author_name=names.get(row.author_id or ""),
            created_at=row.created_at,
            can_delete=can_delete_any or row.author_id == principal.id,
        )
        for row in comments
    ]


@router.get(
    "/pages/{page_id}/versions/{version_key}",
    response_model=VersionInfo,
    summary="Текст выбранной версии или её редакции",
    dependencies=[Depends(_READ)],
)
async def get_version(
    page_id: str,
    version_key: str,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(_READ),
) -> VersionInfo:
    page = await _page(session, principal, page_id)
    version = await _version(session, page.id, *parse_version_key(version_key))
    return await _version_info(session, version)


@router.patch(
    "/pages/{page_id}/versions/{version_key}",
    response_model=VersionInfo,
    summary="Задать статус, номер редакции и автора версии",
)
async def update_version(
    page_id: str,
    version_key: str,
    payload: VersionUpdate,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(_EDIT),
) -> VersionInfo:
    page = await _page_for_edit(session, principal, page_id)
    version = await _version(session, page.id, *parse_version_key(version_key))
    if "author_name" in payload.model_fields_set:
        version.author_name = payload.author_name
    if payload.revision is not None and payload.revision != version.revision:
        is_active = version.status == ACTIVE or (
            version.revision == 0 and version.version == page.active_version
        )
        if is_active:
            raise _conflict("VersionActive", "у действующей версии номер редакции не меняют")
        taken = await session.scalar(
            select(func.count())
            .select_from(KbPageVersion)
            .where(
                KbPageVersion.page_id == page.id,
                KbPageVersion.version == version.version,
                KbPageVersion.revision == payload.revision,
            )
        )
        if int(taken or 0) > 0:
            raise _conflict("VersionRevision", "редакция с таким номером уже есть")
        version.revision = payload.revision
    if payload.status is not None and payload.status != version.status:
        new_status = payload.status
        if new_status not in VERSION_STATUSES:
            raise _conflict("VersionStatus", "неизвестный статус версии")
        if version.status == ACTIVE and new_status != ACTIVE:
            raise _conflict(
                "VersionActive",
                "сначала назначьте действующей другую версию",
            )
        if new_status == ACTIVE:
            await session.execute(
                KbPageVersion.__table__.update()
                .where(
                    KbPageVersion.page_id == page.id,
                    KbPageVersion.status.in_((ACTIVE, "new")),
                )
                .values(status=DRAFT)
            )
            last = await session.scalar(
                select(func.max(KbPageVersion.version)).where(KbPageVersion.page_id == page.id)
            )
            major = int(last or 0) + 1
            version.version = major
            version.revision = 0
            page.active_version = major
            page.version = major
        version.status = new_status
    await session.commit()
    await session.refresh(version)
    return await _version_info(session, version)


@router.delete(
    "/pages/{page_id}/versions/{version_key}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Удалить версию или редакцию",
)
async def delete_version(
    page_id: str,
    version_key: str,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(_EDIT),
) -> Response:
    page = await _page_for_edit(session, principal, page_id)
    version = await _version(session, page.id, *parse_version_key(version_key))
    if version.version == page.active_version and version.revision == 0:
        raise _conflict("VersionActive", "нельзя удалить действующую версию")
    total = await session.scalar(
        select(func.count()).select_from(KbPageVersion).where(KbPageVersion.page_id == page.id)
    )
    if int(total or 0) <= 1:
        raise _conflict("VersionLast", "нельзя удалить последнюю версию")
    await session.delete(version)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get(
    "/pages/{page_id}/compare",
    response_model=VersionDiff,
    summary="Сравнить две версии",
    dependencies=[Depends(_READ)],
)
async def compare_versions(
    page_id: str,
    left: str = Query(description="Метка версии слева, например 1 или 1.2"),
    right: str = Query(description="Метка версии справа, например 2"),
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(_READ),
) -> VersionDiff:
    page = await _page(session, principal, page_id)
    left_version = await _version(session, page.id, *parse_version_key(left))
    right_version = await _version(session, page.id, *parse_version_key(right))
    left_lines = left_version.content_md.splitlines()
    right_lines = right_version.content_md.splitlines()
    matcher = difflib.SequenceMatcher(a=left_lines, b=right_lines)
    lines: list[DiffLine] = []
    added = 0
    removed = 0
    for tag, start_a, end_a, start_b, end_b in matcher.get_opcodes():
        if tag == "equal":
            for offset in range(end_a - start_a):
                lines.append(
                    DiffLine(
                        kind="same",
                        text=left_lines[start_a + offset],
                        left=start_a + offset + 1,
                        right=start_b + offset + 1,
                    )
                )
            continue
        for position in range(start_a, end_a):
            lines.append(
                DiffLine(kind="remove", text=left_lines[position], left=position + 1, right=None)
            )
            removed += 1
        for position in range(start_b, end_b):
            lines.append(
                DiffLine(kind="add", text=right_lines[position], left=None, right=position + 1)
            )
            added += 1
    return VersionDiff(
        left=await _version_info(session, left_version),
        right=await _version_info(session, right_version),
        lines=lines,
        added=added,
        removed=removed,
    )


@router.post(
    "/pages/{page_id}/versions/{version_key}/restore",
    response_model=VersionInfo,
    summary="Восстановить версию как новую в разработке",
)
async def restore_version(
    page_id: str,
    version_key: str,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(_EDIT),
) -> VersionInfo:
    page = await _page_for_edit(session, principal, page_id)
    source = await _version(session, page.id, *parse_version_key(version_key))
    from .routes import _save_new_version

    created = await _save_new_version(session, page, principal)
    created.title = source.title
    created.content_md = source.content_md
    await session.commit()
    await session.refresh(created)
    return await _version_info(session, created)


@router.post(
    "/pages/{page_id}/refs",
    response_model=PageRefInfo,
    status_code=status.HTTP_201_CREATED,
    summary="Связать страницу с другой страницей",
)
async def add_page_ref(
    page_id: str,
    payload: PageRefCreate,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(_EDIT),
) -> PageRefInfo:
    page = await _page_for_edit(session, principal, page_id)
    if payload.target_page_id == page.id:
        raise _conflict("RefSelf", "страница не может ссылаться на себя")
    target = await _page(session, principal, payload.target_page_id)
    existing = await session.scalar(
        select(KbPageRef).where(KbPageRef.page_id == page.id, KbPageRef.target_page_id == target.id)
    )
    if existing is None:
        existing = KbPageRef(page_id=page.id, target_page_id=target.id, created_by=principal.id)
        session.add(existing)
        await session.commit()
        await session.refresh(existing)
    return PageRefInfo(
        id=existing.id,
        page_id=target.id,
        page_title=target.title,
        created_at=existing.created_at,
    )


@router.delete(
    "/pages/{page_id}/refs/{ref_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Убрать связь страниц",
)
async def delete_page_ref(
    page_id: str,
    ref_id: str,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(_EDIT),
) -> Response:
    page = await _page_for_edit(session, principal, page_id)
    ref = await session.scalar(
        select(KbPageRef).where(
            KbPageRef.id == ref_id,
            or_(KbPageRef.page_id == page.id, KbPageRef.target_page_id == page.id),
        )
    )
    if ref is None:
        raise _not_found("RefNotFound", "связь не найдена")
    await session.delete(ref)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/pages/{page_id}/comments",
    response_model=CommentInfo,
    status_code=status.HTTP_201_CREATED,
    summary="Добавить комментарий к странице",
)
async def add_comment(
    page_id: str,
    payload: CommentCreate,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(_EDIT),
) -> CommentInfo:
    page = await _page(session, principal, page_id)
    access = await load_page_access(session, principal)
    if not can_edit(access, page.id):
        raise _forbidden("PageReadOnly", "нет права комментировать страницу")
    comment = KbComment(page_id=page.id, body=payload.body, author_id=principal.id)
    session.add(comment)
    await session.commit()
    await session.refresh(comment)
    return CommentInfo(
        id=comment.id,
        body=comment.body,
        author_id=comment.author_id,
        created_at=comment.created_at,
        can_delete=True,
    )


@router.delete(
    "/pages/{page_id}/comments/{comment_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Удалить комментарий",
)
async def delete_comment(
    page_id: str,
    comment_id: str,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(_EDIT),
) -> Response:
    page = await _page(session, principal, page_id)
    comment = await session.scalar(
        select(KbComment).where(KbComment.id == comment_id, KbComment.page_id == page.id)
    )
    if comment is None:
        raise _not_found("CommentNotFound", "комментарий не найден")
    access = await load_page_access(session, principal)
    if comment.author_id != principal.id and not can_edit(access, page.id):
        raise _forbidden("CommentForbidden", "нет права удалить комментарий")
    await session.delete(comment)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


async def _subject_names(session: AsyncSession, rules: list[KbAcl]) -> dict[str, str]:
    """Подписи получателей прав: ФИО людей и названия групп."""
    users = [rule.subject_id for rule in rules if rule.subject_type == "user"]
    groups = [rule.subject_id for rule in rules if rule.subject_type == "group"]
    names = await user_names(session, users)
    names.update(await group_names(session, groups))
    return names


def _acl_info(rule: KbAcl, names: dict[str, str]) -> AclInfo:
    return AclInfo(
        id=rule.id,
        target_type=rule.target_type,
        target_id=rule.target_id,
        subject_type=rule.subject_type,
        subject_id=rule.subject_id,
        subject_name=names.get(rule.subject_id),
        role=rule.role,
        created_at=rule.created_at,
    )


async def _has_inherited_folder_rules(
    session: AsyncSession, target_type: str, target_id: str
) -> bool:
    """Есть ли правила на родительских папках объекта."""
    folder_id: str | None = None
    if target_type == "page":
        page = await session.get(KbPage, target_id)
        folder_id = page.folder_id if page is not None else None
    else:
        folder = await session.get(KbFolder, target_id)
        folder_id = folder.parent_id if folder is not None else None
    seen: set[str] = set()
    while folder_id is not None and folder_id not in seen:
        seen.add(folder_id)
        rules = await session.scalar(
            select(func.count())
            .select_from(KbAcl)
            .where(KbAcl.target_type == "folder", KbAcl.target_id == folder_id)
        )
        if int(rules or 0) > 0:
            return True
        parent = await session.get(KbFolder, folder_id)
        folder_id = parent.parent_id if parent is not None else None
    return False


async def _check_acl_manager(
    session: AsyncSession, principal: Principal, target_type: str, target_id: str
) -> None:
    if principal.is_admin:
        return
    if target_type == "page":
        page = await _page(session, principal, target_id)
        access = await load_page_access(session, principal)
        if not can_edit(access, page.id):
            raise _forbidden("PageForbidden", "нет права задавать права страницы")
        return
    folder = await session.get(KbFolder, target_id)
    if folder is None:
        raise _not_found("FolderNotFound", "папка не найдена")
    if await folder_role(session, principal, folder) in (DENIED, "viewer"):
        raise _forbidden("FolderForbidden", "нет права задавать права папки")


@router.get(
    "/acl",
    response_model=AclTargetInfo,
    summary="Права страницы или папки",
    dependencies=[Depends(_READ)],
)
async def get_acl(
    target_type: str = Query(pattern="^(page|folder)$"),
    target_id: str = Query(min_length=1, max_length=36),
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(_READ),
) -> AclTargetInfo:
    await _check_acl_manager(session, principal, target_type, target_id)
    title = ""
    if target_type == "page":
        page = await session.get(KbPage, target_id)
        title = page.title if page is not None else ""
    else:
        folder = await session.get(KbFolder, target_id)
        title = folder.name if folder is not None else ""
    rules = await session.scalars(
        select(KbAcl)
        .where(KbAcl.target_type == target_type, KbAcl.target_id == target_id)
        .order_by(KbAcl.subject_type, KbAcl.created_at)
    )
    rules_list = list(rules.all())
    names = await _subject_names(session, rules_list)
    entries = [_acl_info(rule, names) for rule in rules_list]
    inherited_only = not entries and await _has_inherited_folder_rules(
        session, target_type, target_id
    )
    return AclTargetInfo(
        target_type=target_type,
        target_id=target_id,
        title=title,
        inherited=inherited_only,
        entries=entries,
    )


@router.post(
    "/acl",
    response_model=AclInfo,
    status_code=status.HTTP_201_CREATED,
    summary="Выдать право на страницу или папку",
)
async def add_acl(
    payload: AclCreate,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(_EDIT),
) -> AclInfo:
    await _check_acl_manager(session, principal, payload.target_type, payload.target_id)
    existing = await session.scalar(
        select(KbAcl).where(
            KbAcl.target_type == payload.target_type,
            KbAcl.target_id == payload.target_id,
            KbAcl.subject_type == payload.subject_type,
            KbAcl.subject_id == payload.subject_id,
        )
    )
    if existing is not None:
        existing.role = payload.role
        await session.commit()
        await session.refresh(existing)
        return _acl_info(existing, await _subject_names(session, [existing]))
    rule = KbAcl(
        target_type=payload.target_type,
        target_id=payload.target_id,
        subject_type=payload.subject_type,
        subject_id=payload.subject_id,
        role=payload.role,
        created_by=principal.id,
    )
    session.add(rule)
    await session.commit()
    await session.refresh(rule)
    return _acl_info(rule, await _subject_names(session, [rule]))


@router.delete(
    "/acl/{acl_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Забрать право",
)
async def delete_acl(
    acl_id: str,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(_EDIT),
) -> Response:
    rule = await session.get(KbAcl, acl_id)
    if rule is None:
        raise _not_found("AclNotFound", "правило не найдено")
    await _check_acl_manager(session, principal, rule.target_type, rule.target_id)
    await session.delete(rule)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/pages/{page_id}/links",
    response_model=LinkInfo,
    summary="Привязать страницу к диаграмме или элементу",
    status_code=status.HTTP_200_OK,
)
async def add_link(
    page_id: str,
    payload: LinkCreate,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(_EDIT),
) -> LinkInfo:
    page = await _page(session, principal, page_id)
    access = await load_page_access(session, principal)
    if not can_edit(access, page.id):
        raise _forbidden("PageReadOnly", "нет права изменять страницу")
    link = await session.scalar(
        select(KbPageLink).where(
            KbPageLink.page_id == page.id,
            KbPageLink.diagram_id == payload.diagram_id,
            KbPageLink.element_id == payload.element_id,
        )
    )
    if link is None:
        link = KbPageLink(
            page_id=page.id,
            diagram_id=payload.diagram_id,
            element_id=payload.element_id,
            created_by=principal.id,
        )
        session.add(link)
        await session.commit()
        await session.refresh(link)
    return LinkInfo(
        id=link.id,
        diagram_id=link.diagram_id,
        element_id=link.element_id,
        created_at=link.created_at,
    )


@router.delete(
    "/pages/{page_id}/links/{link_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Убрать привязку страницы",
)
async def delete_link(
    page_id: str,
    link_id: str,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(_EDIT),
) -> Response:
    page = await _page(session, principal, page_id)
    access = await load_page_access(session, principal)
    if not can_edit(access, page.id):
        raise _forbidden("PageReadOnly", "нет права изменять страницу")
    link = await session.scalar(
        select(KbPageLink).where(KbPageLink.id == link_id, KbPageLink.page_id == page.id)
    )
    if link is None:
        raise _not_found("LinkNotFound", "привязка не найдена")
    await session.delete(link)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
