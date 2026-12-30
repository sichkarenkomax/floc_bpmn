"""MCP-инструменты «Базы знаний».

Модуль регистрирует их в реестре ядра (`app.core.mcp_tools`) из
`create_module()`. MCP-модуль отдаёт их клиентам; права проверяет ядро по
`permission` инструмента (`kb.read` / `kb.edit`).
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from app.core.acl import Principal
from app.core.mcp_tools import McpTool, McpToolError
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from .access import can_edit, can_read, load_page_access
from .markdown import snippet
from .models import ACTIVE, DRAFT, NEW, KbPage, KbPageVersion, KbSpace

MODULE_ID = "kb"
MAX_TITLE = 255
MAX_CONTENT = 512 * 1024


def _bad(message: str) -> McpToolError:
    return McpToolError(message)


def _text(arguments: dict[str, Any], key: str) -> str:
    value = arguments.get(key)
    return value.strip() if isinstance(value, str) else ""


def _label(version: int, revision: int) -> str:
    """Метка версии: `1` у действующей, `1.2` у второй редакции."""
    return f"{version}" if revision <= 0 else f"{version}.{revision}"


def _page_summary(page: KbPage, space: KbSpace | None) -> dict[str, Any]:
    return {
        "id": page.id,
        "space_id": page.space_id,
        "space": space.name if space is not None else None,
        "title": page.title,
        "version": page.active_version,
        "active_version": page.active_version,
        "active_label": _label(page.active_version, 0),
        "updated_at": page.updated_at.isoformat() if page.updated_at else None,
        "updated_by": page.updated_by,
    }


async def _next_revision(session: AsyncSession, page: KbPage) -> int:
    """Следующий номер редакции действующей версии."""
    value = await session.scalar(
        select(func.max(KbPageVersion.revision)).where(
            KbPageVersion.page_id == page.id,
            KbPageVersion.version == page.active_version,
        )
    )
    return int(value or 0) + 1


async def _active_content(session: AsyncSession, page: KbPage) -> tuple[KbPageVersion | None, str]:
    version = await session.scalar(
        select(KbPageVersion).where(
            KbPageVersion.page_id == page.id,
            KbPageVersion.version == page.active_version,
            KbPageVersion.revision == 0,
        )
    )
    return version, version.content_md if version is not None else page.content_md


async def _latest_content(session: AsyncSession, page: KbPage) -> tuple[KbPageVersion | None, str]:
    """Последняя версия страницы: с ней работает правка."""
    version = await session.scalar(
        select(KbPageVersion)
        .where(KbPageVersion.page_id == page.id)
        .order_by(KbPageVersion.version.desc(), KbPageVersion.revision.desc())
        .limit(1)
    )
    return version, version.content_md if version is not None else page.content_md


async def list_spaces(
    session: AsyncSession, principal: Principal, arguments: dict[str, Any]
) -> Any:
    """Пространства базы знаний с числом страниц."""
    _ = principal, arguments
    rows = (
        await session.execute(
            select(KbSpace, func.count(KbPage.id))
            .outerjoin(KbPage, KbPage.space_id == KbSpace.id)
            .group_by(KbSpace.id)
            .order_by(KbSpace.name)
        )
    ).all()
    return {
        "items": [
            {
                "id": space.id,
                "name": space.name,
                "description": space.description,
                "pages": pages,
            }
            for space, pages in rows
        ]
    }


async def search(session: AsyncSession, principal: Principal, arguments: dict[str, Any]) -> Any:
    """Поиск страниц по заголовку и тексту."""
    _ = principal
    query = _text(arguments, "query")
    if not query:
        raise _bad("нужен query")
    limit = arguments.get("limit", 20)
    if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= 100:
        raise _bad("limit должен быть числом от 1 до 100")
    pattern = f"%{query}%"
    rows = (
        await session.scalars(
            select(KbPage)
            .where(or_(KbPage.title.ilike(pattern), KbPage.content_md.ilike(pattern)))
            .order_by(KbPage.updated_at.desc())
        )
    ).all()
    access = await load_page_access(session, principal)
    items = []
    for page in rows:
        if not can_read(access, page.id):
            continue
        if len(items) >= limit:
            break
        space = await session.get(KbSpace, page.space_id)
        _version, content = await _latest_content(session, page)
        items.append(
            {
                **_page_summary(page, space),
                "snippet": snippet(content),
            }
        )
    return {"query": query, "items": items}


async def get_page(session: AsyncSession, principal: Principal, arguments: dict[str, Any]) -> Any:
    """Страница целиком: Markdown, метаданные, версия."""
    _ = principal
    page_id = _text(arguments, "page_id")
    if not page_id:
        raise _bad("нужен page_id")
    page = await session.get(KbPage, page_id)
    if page is None:
        raise _bad("страница не найдена")
    access = await load_page_access(session, principal)
    if not can_read(access, page.id):
        raise _bad("страница не найдена")
    space = await session.get(KbSpace, page.space_id)
    _latest, content = await _latest_content(session, page)
    active, active_content = await _active_content(session, page)
    return {
        **_page_summary(page, space),
        "title": page.title,
        "content_md": content,
        "active_title": active.title if active is not None else page.title,
        "active_content_md": active_content,
        "active_status": active.status if active is not None else NEW,
        "has_draft": page.content_md != active_content
        or bool(
            await session.scalar(
                select(func.count())
                .select_from(KbPageVersion)
                .where(KbPageVersion.page_id == page.id, KbPageVersion.status != ACTIVE)
            )
        ),
        "created_at": page.created_at.isoformat() if page.created_at else None,
    }


async def _space_by_name_or_id(session: AsyncSession, raw: str) -> KbSpace:
    if not raw:
        raise _bad("нужен space")
    space = await session.get(KbSpace, raw)
    if space is None:
        space = await session.scalar(select(KbSpace).where(KbSpace.name == raw))
    if space is None:
        raise _bad(f"пространство не найдено: {raw}")
    return space


async def create_page(
    session: AsyncSession, principal: Principal, arguments: dict[str, Any]
) -> Any:
    """Создать страницу в пространстве (`space` — id или имя)."""
    space = await _space_by_name_or_id(session, _text(arguments, "space"))
    title = _text(arguments, "title")
    if not title:
        raise _bad("нужен title")
    if len(title) > MAX_TITLE:
        raise _bad(f"title длиннее {MAX_TITLE} символов")
    content = arguments.get("content_md") or ""
    if not isinstance(content, str):
        raise _bad("content_md должен быть строкой")
    if len(content.encode("utf-8")) > MAX_CONTENT:
        raise _bad("content_md больше 512 КиБ")
    now = datetime.now(UTC)
    page = KbPage(
        space_id=space.id,
        title=title,
        content_md=content,
        version=1,
        active_version=1,
        created_by=principal.id,
        updated_by=principal.id,
        created_at=now,
        updated_at=now,
    )
    session.add(page)
    await session.flush()
    session.add(
        KbPageVersion(
            page_id=page.id,
            version=1,
            revision=0,
            title=title,
            content_md=content,
            author_id=principal.id,
            created_at=now,
            status=NEW,
        )
    )
    await session.commit()
    await session.refresh(page)
    return {
        **_page_summary(page, space),
        "content_md": page.content_md,
        "active_version": 1,
    }


async def update_page(
    session: AsyncSession, principal: Principal, arguments: dict[str, Any]
) -> Any:
    """Изменить заголовок или текст; создаёт новую версию."""
    page_id = _text(arguments, "page_id")
    if not page_id:
        raise _bad("нужен page_id")
    page = await session.get(KbPage, page_id)
    if page is None:
        raise _bad("страница не найдена")
    access = await load_page_access(session, principal)
    if not can_edit(access, page.id):
        raise _bad("нет права изменять страницу")
    title = arguments.get("title")
    content = arguments.get("content_md")
    if title is not None and not isinstance(title, str):
        raise _bad("title должен быть строкой")
    if content is not None and not isinstance(content, str):
        raise _bad("content_md должен быть строкой")
    new_title = title.strip() if isinstance(title, str) and title.strip() else page.title
    if len(new_title) > MAX_TITLE:
        raise _bad(f"title длиннее {MAX_TITLE} символов")
    new_content = content if isinstance(content, str) else page.content_md
    if len(new_content.encode("utf-8")) > MAX_CONTENT:
        raise _bad("content_md больше 512 КиБ")
    if new_title == page.title and new_content == page.content_md:
        space = await session.get(KbSpace, page.space_id)
        return {**_page_summary(page, space), "content_md": page.content_md, "changed": False}
    now = datetime.now(UTC)
    page.title = new_title
    page.content_md = new_content
    page.updated_by = principal.id
    page.updated_at = now
    session.add(
        KbPageVersion(
            page_id=page.id,
            version=page.active_version,
            revision=await _next_revision(session, page),
            title=new_title,
            content_md=new_content,
            author_id=principal.id,
            created_at=now,
            status=DRAFT,
        )
    )
    await session.commit()
    await session.refresh(page)
    space = await session.get(KbSpace, page.space_id)
    return {
        **_page_summary(page, space),
        "content_md": page.content_md,
        "active_version": page.active_version,
        "changed": True,
    }


def tools() -> list[McpTool]:
    """Инструменты модуля для реестра ядра."""
    return [
        McpTool(
            name="list_kb_spaces",
            description="Пространства базы знаний FLOC с числом страниц.",
            input_schema={"type": "object", "properties": {}, "additionalProperties": False},
            module_id=MODULE_ID,
            permission="kb.read",
            handler=list_spaces,
            kind="read",
        ),
        McpTool(
            name="search_kb",
            description="Поиск страниц базы знаний по заголовку и тексту.",
            input_schema={
                "type": "object",
                "properties": {
                    "query": {"type": "string"},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 100},
                },
                "required": ["query"],
                "additionalProperties": False,
            },
            module_id=MODULE_ID,
            permission="kb.read",
            handler=search,
            kind="read",
        ),
        McpTool(
            name="get_kb_page",
            description="Страница базы знаний целиком в Markdown.",
            input_schema={
                "type": "object",
                "properties": {"page_id": {"type": "string"}},
                "required": ["page_id"],
                "additionalProperties": False,
            },
            module_id=MODULE_ID,
            permission="kb.read",
            handler=get_page,
            kind="read",
        ),
        McpTool(
            name="create_kb_page",
            description="Создать страницу базы знаний в пространстве.",
            input_schema={
                "type": "object",
                "properties": {
                    "space": {"type": "string", "description": "id или имя пространства"},
                    "title": {"type": "string"},
                    "content_md": {"type": "string"},
                },
                "required": ["space", "title"],
                "additionalProperties": False,
            },
            module_id=MODULE_ID,
            permission="kb.edit",
            handler=create_page,
            kind="write",
        ),
        McpTool(
            name="update_kb_page",
            description="Изменить заголовок или Markdown страницы; создаёт версию в разработке.",
            input_schema={
                "type": "object",
                "properties": {
                    "page_id": {"type": "string"},
                    "title": {"type": "string"},
                    "content_md": {"type": "string"},
                },
                "required": ["page_id"],
                "additionalProperties": False,
            },
            module_id=MODULE_ID,
            permission="kb.edit",
            handler=update_page,
            kind="write",
        ),
    ]


__all__ = ["create_page", "get_page", "list_spaces", "search", "tools", "update_page"]
