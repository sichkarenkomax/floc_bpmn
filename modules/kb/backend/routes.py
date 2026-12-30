"""API модуля «База знаний»: пространства, папки, страницы и права.

Права модуля проверяет ядро: чтение — `kb.read`, изменение — `kb.edit`.
Права на отдельные страницы и папки считает `access.py`.
"""

from __future__ import annotations

from datetime import UTC, datetime

from app.core.contracts import (
    Principal,
    get_session,
    require_module_permission,
)
from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from . import subroutes
from .access import (
    DENIED,
    OPEN,
    ROLE_EDITOR,
    ROLE_VIEWER,
    PageAccess,
    can_edit,
    can_read,
    folder_role,
    load_page_access,
)
from .markdown import content_matches, extract_toc, lint_markdown, snippet
from .models import (
    ACTIVE,
    DRAFT,
    NEW,
    KbAcl,
    KbComment,
    KbFolder,
    KbPage,
    KbPageLink,
    KbPageRef,
    KbPageVersion,
    KbSpace,
)
from .names import subject_options, user_names
from .schemas import (
    FolderCreate,
    FolderInfo,
    FolderUpdate,
    LinkCreate,
    LinkInfo,
    LintIssueInfo,
    LintReport,
    LintRequest,
    PageCreate,
    PageDetail,
    PageMatch,
    PageSummary,
    PageUpdate,
    SpaceCreate,
    SpaceInfo,
    SpaceUpdate,
    SubjectInfo,
    SubjectList,
    TocItem,
    VersionSummary,
)

MODULE_ID = "kb"
router = APIRouter(prefix="/kb", tags=["kb"])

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


def _link_info(link: KbPageLink) -> LinkInfo:
    return LinkInfo(
        id=link.id,
        diagram_id=link.diagram_id,
        element_id=link.element_id,
        created_at=link.created_at,
    )


def version_label(version: int, revision: int) -> str:
    """Метка версии: `1` у действующей версии, `1.2` у второй редакции."""
    return f"{version}" if revision <= 0 else f"{version}.{revision}"


def _next_revision_of(version: int, versions: list[KbPageVersion]) -> int:
    """Следующий номер редакции для действующей версии."""
    used = [item.revision for item in versions if item.version == version]
    return max(used, default=0) + 1


def _version_summary(version: KbPageVersion, names: dict[str, str]) -> VersionSummary:
    return VersionSummary(
        version=version.version,
        revision=version.revision,
        label=version_label(version.version, version.revision),
        title=version.title,
        author_id=version.author_id,
        author_name=version.author_name or names.get(version.author_id or ""),
        status=version.status or DRAFT,
        created_at=version.created_at,
    )


def _role_name(role: str) -> str:
    return ROLE_VIEWER if role == DENIED else ROLE_EDITOR if role == OPEN else role


def _ts(value: datetime | None) -> float:
    """Метка времени для сортировки; сравнивает и наивные, и зонные даты."""
    return value.timestamp() if value is not None else 0.0


def _require_page(access: PageAccess, page_id: str) -> None:
    if not can_read(access, page_id):
        raise _not_found("PageNotFound", "страница не найдена")


def _require_edit(access: PageAccess, page_id: str) -> None:
    if not can_edit(access, page_id):
        raise _forbidden("PageReadOnly", "нет права изменять страницу")


async def _get_space(session: AsyncSession, space_id: str) -> KbSpace:
    space = await session.get(KbSpace, space_id)
    if space is None:
        raise _not_found("SpaceNotFound", "пространство не найдено")
    return space


async def _get_page(session: AsyncSession, page_id: str) -> KbPage:
    page = await session.get(KbPage, page_id)
    if page is None:
        raise _not_found("PageNotFound", "страница не найдена")
    return page


async def _get_folder(session: AsyncSession, folder_id: str) -> KbFolder:
    folder = await session.get(KbFolder, folder_id)
    if folder is None:
        raise _not_found("FolderNotFound", "папка не найдена")
    return folder


async def _page_links(session: AsyncSession, page_id: str) -> list[KbPageLink]:
    rows = await session.scalars(
        select(KbPageLink)
        .where(KbPageLink.page_id == page_id)
        .order_by(KbPageLink.created_at, KbPageLink.id)
    )
    return list(rows.all())


async def _page_versions(session: AsyncSession, page_id: str) -> list[KbPageVersion]:
    rows = await session.scalars(
        select(KbPageVersion)
        .where(KbPageVersion.page_id == page_id)
        .order_by(KbPageVersion.version.desc(), KbPageVersion.revision.desc())
    )
    return list(rows.all())


async def _page_detail(
    session: AsyncSession,
    page: KbPage,
    access: PageAccess,
    principal: Principal,
) -> PageDetail:
    space = await session.get(KbSpace, page.space_id)
    folder = await session.get(KbFolder, page.folder_id) if page.folder_id else None
    versions = await _page_versions(session, page.id)
    active = next(
        (item for item in versions if item.version == page.active_version and item.revision == 0),
        versions[-1] if versions else None,
    )
    # Черновик — только запись новее действующей версии: старые версии — история.
    drafts = [
        item
        for item in versions
        if item.status != ACTIVE and (item.version, item.revision) > (page.active_version, 0)
    ]
    active_content = active.content_md if active is not None else page.content_md
    role = access.role_for(page.id)
    names = await user_names(
        session,
        {item.author_id or "" for item in versions}
        | {page.created_by or "", page.updated_by or "", page.owner_id or ""},
    )
    return PageDetail(
        id=page.id,
        space_id=page.space_id,
        space_name=space.name if space is not None else "",
        folder_id=page.folder_id,
        folder_name=folder.name if folder is not None else "",
        title=page.title,
        content_md=page.content_md,
        version=page.active_version,
        active_version=page.active_version,
        active_label=version_label(page.active_version, 0),
        draft_label=version_label(drafts[0].version, drafts[0].revision) if drafts else None,
        next_version_label=version_label(
            page.active_version, _next_revision_of(page.active_version, versions)
        ),
        active_title=active.title if active is not None else page.title,
        active_content_md=active_content,
        active_status=active.status if active is not None else DRAFT,
        has_draft=bool(drafts),
        created_at=page.created_at,
        updated_at=page.updated_at,
        created_by=page.created_by,
        updated_by=page.updated_by,
        created_by_name=names.get(page.created_by or ""),
        updated_by_name=names.get(page.updated_by or ""),
        owner_id=page.owner_id,
        owner_name=names.get(page.owner_id or "") if page.owner_id else None,
        my_role=_role_name(role),
        toc=[
            TocItem(id=item.id, level=item.level, text=item.text)
            for item in extract_toc(active_content)
        ],
        links=[_link_info(link) for link in await _page_links(session, page.id)],
        versions=[_version_summary(item, names) for item in versions],
        related=await subroutes.page_refs_out(session, page.id, access),
        backlinks=await subroutes.page_refs_in(session, page.id, access),
        comments=await subroutes.page_comments(
            session, page.id, principal, can_edit(access, page.id)
        ),
        lint=[
            LintIssueInfo(
                line=item.line,
                rule_id=item.rule_id,
                severity=item.severity,
                message=item.message,
            )
            for item in lint_markdown(page.content_md)
        ],
    )


async def _add_link(
    session: AsyncSession,
    page: KbPage,
    payload: LinkCreate,
    principal: Principal,
) -> KbPageLink:
    existing = await session.scalar(
        select(KbPageLink).where(
            KbPageLink.page_id == page.id,
            KbPageLink.diagram_id == payload.diagram_id,
            KbPageLink.element_id == payload.element_id,
        )
    )
    if existing is not None:
        return existing
    link = KbPageLink(
        page_id=page.id,
        diagram_id=payload.diagram_id,
        element_id=payload.element_id,
        created_by=principal.id,
    )
    session.add(link)
    return link


async def _folder_info(session: AsyncSession, folder: KbFolder, principal: Principal) -> FolderInfo:
    count = await session.scalar(
        select(func.count()).select_from(KbPage).where(KbPage.folder_id == folder.id)
    )
    role = await folder_role(session, principal, folder)
    return FolderInfo(
        id=folder.id,
        space_id=folder.space_id,
        parent_id=folder.parent_id,
        name=folder.name,
        page_count=int(count or 0),
        my_role=_role_name(role),
        created_at=folder.created_at,
        updated_at=folder.updated_at,
    )


async def _save_new_version(
    session: AsyncSession,
    page: KbPage,
    principal: Principal,
    status_value: str = DRAFT,
) -> KbPageVersion:
    """Создать промежуточную версию: номер действующей не меняется.

    Счётчик версий растёт только при публикации редакции, поэтому новая
    запись получает номер действующей версии и следующую редакцию.
    """
    page.updated_by = principal.id
    page.updated_at = datetime.now(UTC)
    versions = await _page_versions(session, page.id)
    version = KbPageVersion(
        page_id=page.id,
        version=page.active_version,
        revision=_next_revision_of(page.active_version, versions),
        title=page.title,
        content_md=page.content_md,
        author_id=principal.id,
        author_name=principal.display_name,
        status=status_value,
    )
    session.add(version)
    return version


@router.get(
    "/spaces",
    response_model=list[SpaceInfo],
    summary="Пространства базы знаний",
    dependencies=[Depends(_READ)],
)
async def list_spaces(
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(_READ),
) -> list[SpaceInfo]:
    spaces = list((await session.scalars(select(KbSpace).order_by(func.lower(KbSpace.name)))).all())
    access = await load_page_access(session, principal)
    rows = (await session.execute(select(KbPage.id, KbPage.space_id))).all()
    counts: dict[str, int] = {}
    for page_id, space_id in rows:
        if can_read(access, page_id):
            counts[space_id] = counts.get(space_id, 0) + 1
    return [
        SpaceInfo(
            id=space.id,
            name=space.name,
            description=space.description,
            page_count=counts.get(space.id, 0),
            created_at=space.created_at,
            updated_at=space.updated_at,
        )
        for space in spaces
    ]


@router.get(
    "/subjects",
    response_model=SubjectList,
    summary="Пользователи и группы для выдачи прав",
    dependencies=[Depends(_READ)],
)
async def list_subjects(session: AsyncSession = Depends(get_session)) -> SubjectList:
    users, groups = await subject_options(session)
    return SubjectList(
        users=[SubjectInfo(id=item_id, name=name) for item_id, name in users],
        groups=[SubjectInfo(id=item_id, name=name) for item_id, name in groups],
    )


@router.post(
    "/spaces",
    response_model=SpaceInfo,
    status_code=status.HTTP_201_CREATED,
    summary="Создать пространство",
)
async def create_space(
    payload: SpaceCreate,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(_EDIT),
) -> SpaceInfo:
    duplicate = await session.scalar(select(KbSpace.id).where(KbSpace.name == payload.name))
    if duplicate is not None:
        raise _conflict("SpaceExists", "пространство с таким названием уже есть")
    space = KbSpace(
        name=payload.name,
        description=payload.description,
        created_by=principal.id,
    )
    session.add(space)
    await session.commit()
    await session.refresh(space)
    return SpaceInfo(
        id=space.id,
        name=space.name,
        description=space.description,
        page_count=0,
        created_at=space.created_at,
        updated_at=space.updated_at,
    )


@router.patch(
    "/spaces/{space_id}",
    response_model=SpaceInfo,
    summary="Изменить пространство",
)
async def update_space(
    space_id: str,
    payload: SpaceUpdate,
    session: AsyncSession = Depends(get_session),
    _principal: Principal = Depends(_EDIT),
) -> SpaceInfo:
    space = await _get_space(session, space_id)
    if payload.name is not None and payload.name != space.name:
        duplicate = await session.scalar(
            select(KbSpace.id).where(KbSpace.name == payload.name, KbSpace.id != space.id)
        )
        if duplicate is not None:
            raise _conflict("SpaceExists", "пространство с таким названием уже есть")
        space.name = payload.name
    if payload.description is not None:
        space.description = payload.description
    space.updated_at = datetime.now(UTC)
    await session.commit()
    count = await session.scalar(
        select(func.count()).select_from(KbPage).where(KbPage.space_id == space.id)
    )
    return SpaceInfo(
        id=space.id,
        name=space.name,
        description=space.description,
        page_count=int(count or 0),
        created_at=space.created_at,
        updated_at=space.updated_at,
    )


@router.delete(
    "/spaces/{space_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Удалить пространство со страницами",
)
async def delete_space(
    space_id: str,
    session: AsyncSession = Depends(get_session),
    _principal: Principal = Depends(_EDIT),
) -> Response:
    space = await _get_space(session, space_id)
    page_ids = list(
        (await session.scalars(select(KbPage.id).where(KbPage.space_id == space.id))).all()
    )
    folder_ids = list(
        (await session.scalars(select(KbFolder.id).where(KbFolder.space_id == space.id))).all()
    )
    if page_ids:
        await session.execute(
            delete(KbPageRef).where(
                or_(KbPageRef.page_id.in_(page_ids), KbPageRef.target_page_id.in_(page_ids))
            )
        )
        await session.execute(delete(KbComment).where(KbComment.page_id.in_(page_ids)))
        await session.execute(delete(KbAcl).where(KbAcl.target_id.in_(page_ids)))
        await session.execute(delete(KbPageLink).where(KbPageLink.page_id.in_(page_ids)))
        await session.execute(delete(KbPageVersion).where(KbPageVersion.page_id.in_(page_ids)))
        await session.execute(delete(KbPage).where(KbPage.id.in_(page_ids)))
    if folder_ids:
        await session.execute(delete(KbAcl).where(KbAcl.target_id.in_(folder_ids)))
        await session.execute(delete(KbFolder).where(KbFolder.id.in_(folder_ids)))
    await session.delete(space)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get(
    "/folders",
    response_model=list[FolderInfo],
    summary="Папки пространства",
    dependencies=[Depends(_READ)],
)
async def list_folders(
    space_id: str = Query(min_length=1, max_length=36),
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(_READ),
) -> list[FolderInfo]:
    folders = list(
        (
            await session.scalars(
                select(KbFolder)
                .where(KbFolder.space_id == space_id)
                .order_by(func.lower(KbFolder.name))
            )
        ).all()
    )
    items: list[FolderInfo] = []
    for folder in folders:
        if await folder_role(session, principal, folder) == DENIED:
            continue
        items.append(await _folder_info(session, folder, principal))
    return items


@router.post(
    "/folders",
    response_model=FolderInfo,
    status_code=status.HTTP_201_CREATED,
    summary="Создать папку",
)
async def create_folder(
    payload: FolderCreate,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(_EDIT),
) -> FolderInfo:
    await _get_space(session, payload.space_id)
    if payload.parent_id:
        parent = await _get_folder(session, payload.parent_id)
        if parent.space_id != payload.space_id:
            raise _conflict("FolderSpace", "папка из другого пространства")
        if await folder_role(session, principal, parent) in (DENIED, ROLE_VIEWER):
            raise _forbidden("FolderForbidden", "нет права на родительскую папку")
    folder = KbFolder(
        space_id=payload.space_id,
        parent_id=payload.parent_id,
        name=payload.name,
        created_by=principal.id,
    )
    session.add(folder)
    await session.commit()
    await session.refresh(folder)
    return await _folder_info(session, folder, principal)


@router.patch(
    "/folders/{folder_id}",
    response_model=FolderInfo,
    summary="Переименовать папку или перенести",
)
async def update_folder(
    folder_id: str,
    payload: FolderUpdate,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(_EDIT),
) -> FolderInfo:
    folder = await _get_folder(session, folder_id)
    if await folder_role(session, principal, folder) in (DENIED, ROLE_VIEWER):
        raise _forbidden("FolderReadOnly", "нет права изменять папку")
    if payload.name is not None:
        folder.name = payload.name
    if "parent_id" in payload.model_fields_set:
        if payload.parent_id == folder.id:
            raise _conflict("FolderCycle", "папка не может быть внутри себя")
        if payload.parent_id is not None:
            parent = await _get_folder(session, payload.parent_id)
            if parent.space_id != folder.space_id:
                raise _conflict("FolderSpace", "папка из другого пространства")
            if await folder_role(session, principal, parent) in (DENIED, ROLE_VIEWER):
                raise _forbidden("FolderForbidden", "нет права на папку назначения")
            cursor: str | None = parent.parent_id
            while cursor is not None:
                if cursor == folder.id:
                    raise _conflict("FolderCycle", "папка не может быть внутри себя")
                next_folder = await session.get(KbFolder, cursor)
                cursor = next_folder.parent_id if next_folder is not None else None
        folder.parent_id = payload.parent_id
    folder.updated_at = datetime.now(UTC)
    await session.commit()
    await session.refresh(folder)
    return await _folder_info(session, folder, principal)


@router.delete(
    "/folders/{folder_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Удалить папку: папки и страницы перейдут выше",
)
async def delete_folder(
    folder_id: str,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(_EDIT),
) -> Response:
    folder = await _get_folder(session, folder_id)
    if await folder_role(session, principal, folder) in (DENIED, ROLE_VIEWER):
        raise _forbidden("FolderReadOnly", "нет права изменять папку")
    await session.execute(
        update(KbPage).where(KbPage.folder_id == folder.id).values(folder_id=folder.parent_id)
    )
    await session.execute(
        update(KbFolder).where(KbFolder.parent_id == folder.id).values(parent_id=folder.parent_id)
    )
    await session.execute(
        delete(KbAcl).where(KbAcl.target_type == "folder", KbAcl.target_id == folder.id)
    )
    await session.delete(folder)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/lint",
    response_model=LintReport,
    summary="Проверить Markdown страницы",
)
async def lint_page_markdown(
    payload: LintRequest,
    _principal: Principal = Depends(_READ),
) -> LintReport:
    issues = lint_markdown(payload.content_md)
    return LintReport(
        valid=not issues,
        issues=[
            LintIssueInfo(
                line=item.line,
                rule_id=item.rule_id,
                severity=item.severity,
                message=item.message,
            )
            for item in issues
        ],
    )


@router.get(
    "/pages",
    response_model=list[PageSummary],
    summary="Список и поиск страниц",
    dependencies=[Depends(_READ)],
)
async def list_pages(
    space_id: str | None = Query(default=None, max_length=36),
    folder_id: str | None = Query(default=None, max_length=36),
    diagram_id: str | None = Query(default=None, max_length=64),
    element_id: str | None = Query(default=None, max_length=128),
    q: str | None = Query(default=None, max_length=200),
    sort: str | None = Query(default=None, max_length=16),
    order: str = Query(default="desc", pattern="^(asc|desc)$"),
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(_READ),
) -> list[PageSummary]:
    stmt = select(KbPage).order_by(KbPage.updated_at.desc(), KbPage.title)
    if space_id:
        stmt = stmt.where(KbPage.space_id == space_id)
    if folder_id:
        stmt = stmt.where(KbPage.folder_id == folder_id)
    query_text = (q or "").strip()
    if query_text:
        pattern = f"%{query_text}%"
        stmt = stmt.where(or_(KbPage.title.ilike(pattern), KbPage.content_md.ilike(pattern)))
    if diagram_id:
        link_filter = [KbPageLink.diagram_id == diagram_id]
        if element_id:
            link_filter.append(KbPageLink.element_id == element_id)
        linked_ids = select(KbPageLink.page_id).where(*link_filter)
        stmt = stmt.where(KbPage.id.in_(linked_ids))
    pages = list((await session.scalars(stmt)).all())
    names = dict((await session.execute(select(KbSpace.id, KbSpace.name))).all())
    access = await load_page_access(session, principal)
    people = await user_names(
        session,
        {page.created_by or "" for page in pages}
        | {page.updated_by or "" for page in pages}
        | {page.owner_id or "" for page in pages},
    )
    active_at: dict[str, datetime] = {}
    if pages:
        page_ids = [page.id for page in pages]
        rows = (
            await session.execute(
                select(
                    KbPageVersion.page_id, KbPageVersion.version, KbPageVersion.created_at
                ).where(KbPageVersion.page_id.in_(page_ids), KbPageVersion.revision == 0)
            )
        ).all()
        by_page: dict[str, dict[int, datetime]] = {}
        for row_page, row_version, row_created in rows:
            by_page.setdefault(row_page, {})[row_version] = row_created
        for page in pages:
            found_at = by_page.get(page.id, {}).get(page.active_version)
            if found_at is not None:
                active_at[page.id] = found_at
    matches: dict[str, list[PageMatch]] = {}
    if query_text:
        for page in pages:
            found_lines = content_matches(page.content_md, query_text)
            if found_lines:
                matches[page.id] = [PageMatch(line=line, text=text) for line, text in found_lines]
    statuses = {
        (row[0], row[1], row[2]): row[3]
        for row in (
            await session.execute(
                select(
                    KbPageVersion.page_id,
                    KbPageVersion.version,
                    KbPageVersion.revision,
                    KbPageVersion.status,
                )
            )
        ).all()
    }
    drafts: dict[str, tuple[int, int]] = {}
    active_versions = {item.id: item.active_version for item in pages}
    for (row_page, row_version, row_revision), row_status in statuses.items():
        if row_status == ACTIVE:
            continue
        active = active_versions.get(row_page, 0)
        if (row_version, row_revision) <= (active, 0):
            continue
        key = drafts.get(row_page)
        if key is None or (row_version, row_revision) > key:
            drafts[row_page] = (row_version, row_revision)
    result: list[PageSummary] = []
    for page in pages:
        if not can_read(access, page.id):
            continue
        active_status = statuses.get((page.id, page.active_version, 0), ACTIVE)
        draft = drafts.get(page.id)
        result.append(
            PageSummary(
                id=page.id,
                space_id=page.space_id,
                space_name=names.get(page.space_id, ""),
                folder_id=page.folder_id,
                title=page.title,
                snippet=snippet(page.content_md),
                version=page.active_version,
                active_version=page.active_version,
                active_label=version_label(page.active_version, 0),
                draft_label=version_label(draft[0], draft[1]) if draft else None,
                active_status=str(active_status or ACTIVE),
                has_draft=draft is not None,
                my_role=_role_name(access.role_for(page.id)),
                created_at=page.created_at,
                updated_at=page.updated_at,
                created_by=page.created_by,
                created_by_name=people.get(page.created_by or ""),
                updated_by=page.updated_by,
                updated_by_name=people.get(page.updated_by or ""),
                owner_id=page.owner_id,
                owner_name=people.get(page.owner_id or "") if page.owner_id else None,
                active_at=active_at.get(page.id),
                matches=matches.get(page.id, []),
            )
        )
    sort_by = (sort or "").strip().lower()
    reverse = order != "asc"
    if sort_by == "title":
        result.sort(key=lambda item: item.title.casefold(), reverse=reverse)
    elif sort_by == "created":
        result.sort(key=lambda item: _ts(item.created_at or item.updated_at), reverse=reverse)
    elif sort_by == "active_at":
        result.sort(key=lambda item: _ts(item.active_at or item.updated_at), reverse=reverse)
    elif sort_by == "owner":
        result.sort(key=lambda item: (item.owner_name or "").casefold(), reverse=reverse)
    elif sort_by == "author":
        result.sort(key=lambda item: (item.updated_by_name or "").casefold(), reverse=reverse)
    elif sort_by == "version":
        result.sort(key=lambda item: item.active_version, reverse=reverse)
    return result


@router.post(
    "/pages",
    response_model=PageDetail,
    status_code=status.HTTP_201_CREATED,
    summary="Создать страницу",
)
async def create_page(
    payload: PageCreate,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(_EDIT),
) -> PageDetail:
    space = await _get_space(session, payload.space_id)
    if payload.folder_id:
        folder = await _get_folder(session, payload.folder_id)
        if folder.space_id != space.id:
            raise _conflict("FolderSpace", "папка из другого пространства")
        if await folder_role(session, principal, folder) in (DENIED, ROLE_VIEWER):
            raise _forbidden("FolderForbidden", "нет права на папку")
    page = KbPage(
        space_id=space.id,
        folder_id=payload.folder_id,
        title=payload.title,
        content_md=payload.content_md,
        version=1,
        active_version=1,
        created_by=principal.id,
        updated_by=principal.id,
        owner_id=principal.id,
    )
    session.add(page)
    await session.flush()
    session.add(
        KbPageVersion(
            page_id=page.id,
            version=1,
            title=page.title,
            content_md=page.content_md,
            author_id=principal.id,
            author_name=principal.display_name,
            status=NEW,
        )
    )
    for link_payload in payload.links:
        await _add_link(session, page, link_payload, principal)
    await session.commit()
    await session.refresh(page)
    return await _page_detail(session, page, await load_page_access(session, principal), principal)


@router.get(
    "/pages/{page_id}",
    response_model=PageDetail,
    summary="Страница с оглавлением, версиями, связями и комментариями",
    dependencies=[Depends(_READ)],
)
async def get_page(
    page_id: str,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(_READ),
) -> PageDetail:
    page = await _get_page(session, page_id)
    access = await load_page_access(session, principal)
    _require_page(access, page.id)
    return await _page_detail(session, page, access, principal)


@router.patch(
    "/pages/{page_id}",
    response_model=PageDetail,
    summary="Изменить страницу (новая версия в разработке)",
)
async def update_page(
    page_id: str,
    payload: PageUpdate,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(_EDIT),
) -> PageDetail:
    page = await _get_page(session, page_id)
    access = await load_page_access(session, principal)
    _require_page(access, page.id)
    _require_edit(access, page.id)
    changed = False
    content_changed = False
    if payload.space_id is not None and payload.space_id != page.space_id:
        space = await _get_space(session, payload.space_id)
        page.space_id = space.id
        page.folder_id = None
        changed = True
    if "folder_id" in payload.model_fields_set and payload.folder_id != page.folder_id:
        if payload.folder_id is not None:
            folder = await _get_folder(session, payload.folder_id)
            if folder.space_id != page.space_id:
                raise _conflict("FolderSpace", "папка из другого пространства")
            if await folder_role(session, principal, folder) not in (OPEN, ROLE_EDITOR):
                raise _forbidden("FolderForbidden", "нет права на папку")
        page.folder_id = payload.folder_id
        changed = True
    if "owner_id" in payload.model_fields_set and payload.owner_id != page.owner_id:
        if payload.owner_id:
            known = await user_names(session, {payload.owner_id})
            if payload.owner_id not in known:
                raise _conflict("OwnerNotFound", "ответственный не найден")
        page.owner_id = payload.owner_id
        page.updated_by = principal.id
        changed = True
    if payload.title is not None and payload.title != page.title:
        page.title = payload.title
        changed = True
        content_changed = True
    if payload.content_md is not None and payload.content_md != page.content_md:
        page.content_md = payload.content_md
        changed = True
        content_changed = True
    if content_changed:
        await _save_new_version(session, page, principal)
    if changed:
        await session.commit()
        await session.refresh(page)
    return await _page_detail(session, page, await load_page_access(session, principal), principal)


@router.delete(
    "/pages/{page_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Удалить страницу с версиями и ссылками",
)
async def delete_page(
    page_id: str,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(_EDIT),
) -> Response:
    page = await _get_page(session, page_id)
    access = await load_page_access(session, principal)
    _require_page(access, page.id)
    _require_edit(access, page.id)
    await session.execute(
        delete(KbPageRef).where(
            or_(KbPageRef.page_id == page.id, KbPageRef.target_page_id == page.id)
        )
    )
    await session.execute(delete(KbComment).where(KbComment.page_id == page.id))
    await session.execute(
        delete(KbAcl).where(KbAcl.target_type == "page", KbAcl.target_id == page.id)
    )
    await session.execute(delete(KbPageLink).where(KbPageLink.page_id == page.id))
    await session.execute(delete(KbPageVersion).where(KbPageVersion.page_id == page.id))
    await session.delete(page)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get(
    "/pages/{page_id}/versions",
    response_model=list[VersionSummary],
    summary="История версий страницы",
    dependencies=[Depends(_READ)],
)
async def list_versions(
    page_id: str,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(_READ),
) -> list[VersionSummary]:
    page = await _get_page(session, page_id)
    _require_page(await load_page_access(session, principal), page.id)
    versions = await _page_versions(session, page.id)
    names = await user_names(session, {item.author_id or "" for item in versions})
    return [_version_summary(version, names) for version in versions]


router.include_router(subroutes.router)
