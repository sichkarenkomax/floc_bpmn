"""API модуля «База знаний»: пространства, страницы, версии, поиск и привязки.

Права проверяет общий слой ядра: чтение — `kb.read`, изменение — `kb.edit`.
Ссылки на диаграммы хранятся как id; доступ к диаграмме проверяет ядро при
открытии `/d/{diagramId}?element={elementId}`.
"""

from __future__ import annotations

from datetime import UTC, datetime

from app.core.contracts import (
    Principal,
    get_session,
    require_module_permission,
)
from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from .markdown import extract_toc, snippet
from .models import KbPage, KbPageLink, KbPageVersion, KbSpace
from .schemas import (
    LinkCreate,
    LinkInfo,
    PageCreate,
    PageDetail,
    PageSummary,
    PageUpdate,
    SpaceCreate,
    SpaceInfo,
    SpaceUpdate,
    TocItem,
    VersionInfo,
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


def _link_info(link: KbPageLink) -> LinkInfo:
    return LinkInfo(
        id=link.id,
        diagram_id=link.diagram_id,
        element_id=link.element_id,
        created_at=link.created_at,
    )


def _version_summary(version: KbPageVersion) -> VersionSummary:
    return VersionSummary(
        version=version.version,
        title=version.title,
        author_id=version.author_id,
        created_at=version.created_at,
    )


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
        .order_by(KbPageVersion.version.desc())
    )
    return list(rows.all())


async def _page_detail(session: AsyncSession, page: KbPage) -> PageDetail:
    space = await session.get(KbSpace, page.space_id)
    links = await _page_links(session, page.id)
    versions = await _page_versions(session, page.id)
    return PageDetail(
        id=page.id,
        space_id=page.space_id,
        space_name=space.name if space is not None else "",
        title=page.title,
        content_md=page.content_md,
        version=page.version,
        created_at=page.created_at,
        updated_at=page.updated_at,
        created_by=page.created_by,
        updated_by=page.updated_by,
        toc=[
            TocItem(id=item.id, level=item.level, text=item.text)
            for item in extract_toc(page.content_md)
        ],
        links=[_link_info(link) for link in links],
        versions=[_version_summary(version) for version in versions],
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


@router.get(
    "/spaces",
    response_model=list[SpaceInfo],
    summary="Пространства базы знаний",
    dependencies=[Depends(_READ)],
)
async def list_spaces(session: AsyncSession = Depends(get_session)) -> list[SpaceInfo]:
    spaces = list((await session.scalars(select(KbSpace).order_by(func.lower(KbSpace.name)))).all())
    counts = dict(
        (
            await session.execute(select(KbPage.space_id, func.count()).group_by(KbPage.space_id))
        ).all()
    )
    return [
        SpaceInfo(
            id=space.id,
            name=space.name,
            description=space.description,
            page_count=int(counts.get(space.id, 0)),
            created_at=space.created_at,
            updated_at=space.updated_at,
        )
        for space in spaces
    ]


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
    if page_ids:
        await session.execute(delete(KbPageLink).where(KbPageLink.page_id.in_(page_ids)))
        await session.execute(delete(KbPageVersion).where(KbPageVersion.page_id.in_(page_ids)))
        await session.execute(delete(KbPage).where(KbPage.id.in_(page_ids)))
    await session.delete(space)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get(
    "/pages",
    response_model=list[PageSummary],
    summary="Список и поиск страниц",
    dependencies=[Depends(_READ)],
)
async def list_pages(
    space_id: str | None = Query(default=None, max_length=36),
    diagram_id: str | None = Query(default=None, max_length=64),
    element_id: str | None = Query(default=None, max_length=128),
    q: str | None = Query(default=None, max_length=200),
    session: AsyncSession = Depends(get_session),
) -> list[PageSummary]:
    stmt = select(KbPage).order_by(KbPage.updated_at.desc(), KbPage.title)
    if space_id:
        stmt = stmt.where(KbPage.space_id == space_id)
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
    spaces = list((await session.scalars(select(KbSpace))).all())
    names = {space.id: space.name for space in spaces}
    return [
        PageSummary(
            id=page.id,
            space_id=page.space_id,
            space_name=names.get(page.space_id, ""),
            title=page.title,
            snippet=snippet(page.content_md),
            version=page.version,
            updated_at=page.updated_at,
            updated_by=page.updated_by,
        )
        for page in pages
    ]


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
    page = KbPage(
        space_id=space.id,
        title=payload.title,
        content_md=payload.content_md,
        version=1,
        created_by=principal.id,
        updated_by=principal.id,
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
        )
    )
    for link_payload in payload.links:
        await _add_link(session, page, link_payload, principal)
    await session.commit()
    await session.refresh(page)
    return await _page_detail(session, page)


@router.get(
    "/pages/{page_id}",
    response_model=PageDetail,
    summary="Страница с оглавлением, ссылками и версиями",
    dependencies=[Depends(_READ)],
)
async def get_page(page_id: str, session: AsyncSession = Depends(get_session)) -> PageDetail:
    page = await _get_page(session, page_id)
    return await _page_detail(session, page)


@router.patch(
    "/pages/{page_id}",
    response_model=PageDetail,
    summary="Изменить страницу (новая версия при смене текста или заголовка)",
)
async def update_page(
    page_id: str,
    payload: PageUpdate,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(_EDIT),
) -> PageDetail:
    page = await _get_page(session, page_id)
    changed = False
    if payload.space_id is not None and payload.space_id != page.space_id:
        space = await _get_space(session, payload.space_id)
        page.space_id = space.id
        changed = True
    if payload.title is not None and payload.title != page.title:
        page.title = payload.title
        changed = True
    if payload.content_md is not None and payload.content_md != page.content_md:
        page.content_md = payload.content_md
        changed = True
    if changed:
        page.version += 1
        page.updated_by = principal.id
        page.updated_at = datetime.now(UTC)
        session.add(
            KbPageVersion(
                page_id=page.id,
                version=page.version,
                title=page.title,
                content_md=page.content_md,
                author_id=principal.id,
            )
        )
        await session.commit()
        await session.refresh(page)
    return await _page_detail(session, page)


@router.delete(
    "/pages/{page_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Удалить страницу с версиями и ссылками",
)
async def delete_page(
    page_id: str,
    session: AsyncSession = Depends(get_session),
    _principal: Principal = Depends(_EDIT),
) -> Response:
    page = await _get_page(session, page_id)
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
    page_id: str, session: AsyncSession = Depends(get_session)
) -> list[VersionSummary]:
    page = await _get_page(session, page_id)
    return [_version_summary(version) for version in await _page_versions(session, page.id)]


async def _get_version(session: AsyncSession, page_id: str, version_number: int) -> KbPageVersion:
    version = await session.scalar(
        select(KbPageVersion).where(
            KbPageVersion.page_id == page_id,
            KbPageVersion.version == version_number,
        )
    )
    if version is None:
        raise _not_found("VersionNotFound", "версия страницы не найдена")
    return version


@router.get(
    "/pages/{page_id}/versions/{version_number}",
    response_model=VersionInfo,
    summary="Текст выбранной версии",
    dependencies=[Depends(_READ)],
)
async def get_version(
    page_id: str,
    version_number: int,
    session: AsyncSession = Depends(get_session),
) -> VersionInfo:
    page = await _get_page(session, page_id)
    version = await _get_version(session, page.id, version_number)
    return VersionInfo(
        version=version.version,
        title=version.title,
        content_md=version.content_md,
        author_id=version.author_id,
        created_at=version.created_at,
    )


@router.post(
    "/pages/{page_id}/versions/{version_number}/restore",
    response_model=PageDetail,
    summary="Восстановить версию как новую",
)
async def restore_version(
    page_id: str,
    version_number: int,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(_EDIT),
) -> PageDetail:
    page = await _get_page(session, page_id)
    version = await _get_version(session, page.id, version_number)
    page.title = version.title
    page.content_md = version.content_md
    page.version += 1
    page.updated_by = principal.id
    page.updated_at = datetime.now(UTC)
    session.add(
        KbPageVersion(
            page_id=page.id,
            version=page.version,
            title=page.title,
            content_md=page.content_md,
            author_id=principal.id,
        )
    )
    await session.commit()
    await session.refresh(page)
    return await _page_detail(session, page)


@router.post(
    "/pages/{page_id}/links",
    response_model=LinkInfo,
    summary="Привязать страницу к диаграмме или элементу",
)
async def add_page_link(
    page_id: str,
    payload: LinkCreate,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(_EDIT),
) -> LinkInfo:
    page = await _get_page(session, page_id)
    link = await _add_link(session, page, payload, principal)
    await session.commit()
    await session.refresh(link)
    return _link_info(link)


@router.delete(
    "/pages/{page_id}/links/{link_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Убрать привязку страницы",
)
async def delete_page_link(
    page_id: str,
    link_id: str,
    session: AsyncSession = Depends(get_session),
    _principal: Principal = Depends(_EDIT),
) -> Response:
    page = await _get_page(session, page_id)
    link = await session.scalar(
        select(KbPageLink).where(KbPageLink.id == link_id, KbPageLink.page_id == page.id)
    )
    if link is None:
        raise _not_found("LinkNotFound", "привязка не найдена")
    await session.delete(link)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
