"""MCP-инструменты «Базы знаний».

Модуль регистрирует их в реестре ядра (`app.core.mcp_tools`) из
`create_module()`. MCP-модуль отдаёт их клиентам; права проверяет ядро по
`permission` инструмента (`kb.read` / `kb.edit`).

Запись возвращает метаданные сохранённого текста (`content_length`,
`content_sha256`, версии и `has_draft`), чтобы клиент мог проверить, что
сохранилось ровно то, что он отправил. Длинные страницы пишутся частями:
`append_kb_page` и `patch_kb_page`.
"""

from __future__ import annotations

import hashlib
from datetime import UTC, datetime
from typing import Any

from app.core.acl import Principal
from app.core.mcp_tools import McpTool, McpToolError
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from .access import can_edit, can_read, load_page_access
from .limits import MAX_CONTENT_MESSAGE, content_too_large
from .markdown import lint_markdown, snippet
from .models import ACTIVE, DRAFT, NEW, KbPage, KbPageVersion, KbSpace

MODULE_ID = "kb"
MAX_TITLE = 255
MAX_CONTENT_INFO = "до 512 КиБ UTF-8"


def _bad(message: str) -> McpToolError:
    return McpToolError(message)


def _text(arguments: dict[str, Any], key: str) -> str:
    value = arguments.get(key)
    return value.strip() if isinstance(value, str) else ""


def _label(version: int, revision: int) -> str:
    """Метка версии: `1` у действующей, `1.2` у второй редакции."""
    return f"{version}" if revision <= 0 else f"{version}.{revision}"


def _sha256(content: str) -> str:
    return hashlib.sha256(content.encode("utf-8")).hexdigest()


def _byte_length(content: str) -> int:
    return len(content.encode("utf-8"))


def _check_content(content: str) -> None:
    if content_too_large(content):
        raise _bad(MAX_CONTENT_MESSAGE)


def _lint(content: str) -> list[dict[str, Any]]:
    return [
        {
            "line": item.line,
            "rule_id": item.rule_id,
            "severity": item.severity,
            "message": item.message,
        }
        for item in lint_markdown(content)
    ]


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


async def _active_version(session: AsyncSession, page: KbPage) -> KbPageVersion | None:
    return await session.scalar(
        select(KbPageVersion).where(
            KbPageVersion.page_id == page.id,
            KbPageVersion.version == page.active_version,
            KbPageVersion.revision == 0,
        )
    )


async def _latest_version(session: AsyncSession, page: KbPage) -> KbPageVersion | None:
    """Последняя версия страницы: с ней работает правка."""
    return await session.scalar(
        select(KbPageVersion)
        .where(KbPageVersion.page_id == page.id)
        .order_by(KbPageVersion.version.desc(), KbPageVersion.revision.desc())
        .limit(1)
    )


async def _active_content(session: AsyncSession, page: KbPage) -> tuple[KbPageVersion | None, str]:
    version = await _active_version(session, page)
    return version, version.content_md if version is not None else page.content_md


async def _latest_content(session: AsyncSession, page: KbPage) -> tuple[KbPageVersion | None, str]:
    version = await _latest_version(session, page)
    return version, version.content_md if version is not None else page.content_md


def _draft_version(
    page: KbPage, latest: KbPageVersion | None, active: KbPageVersion | None
) -> KbPageVersion | None:
    if latest is None or latest.status == ACTIVE:
        return None
    if active is not None and latest.id == active.id:
        return None
    if (latest.version, latest.revision) <= (page.active_version, 0):
        return None
    return latest


async def _page_result(
    session: AsyncSession,
    page: KbPage,
    space: KbSpace | None,
    *,
    include_draft: bool = True,
    changed: bool | None = None,
) -> dict[str, Any]:
    """Ответ с Markdown, размерами, хэшами, версиями и проверкой Markdown."""
    latest = await _latest_version(session, page)
    active = await _active_version(session, page)
    latest_content = latest.content_md if latest is not None else page.content_md
    active_content = active.content_md if active is not None else page.content_md
    draft = _draft_version(page, latest, active)
    has_draft = draft is not None
    returned_content = latest_content if include_draft else active_content
    returned_title = (
        page.title if include_draft else (active.title if active is not None else page.title)
    )
    returned_status = "draft" if include_draft and has_draft else "active"
    payload: dict[str, Any] = {
        **_page_summary(page, space),
        "title": returned_title,
        "content_md": returned_content,
        "content_length": _byte_length(returned_content),
        "content_sha256": _sha256(returned_content),
        "active_title": active.title if active is not None else page.title,
        "active_content_md": active_content,
        "active_content_length": _byte_length(active_content),
        "active_content_sha256": _sha256(active_content),
        "active_status": active.status if active is not None else NEW,
        "has_draft": has_draft,
        "status": returned_status,
        "draft_version_id": draft.id if draft is not None else None,
        "active_version_id": active.id if active is not None else None,
        "lint": _lint(returned_content),
    }
    if changed is not None:
        payload["changed"] = changed
    return payload


async def _space_by_name_or_id(session: AsyncSession, raw: str) -> KbSpace:
    if not raw:
        raise _bad("нужен space")
    space = await session.get(KbSpace, raw)
    if space is None:
        space = await session.scalar(select(KbSpace).where(KbSpace.name == raw))
    if space is None:
        raise _bad(f"пространство не найдено: {raw}")
    return space


def _expected_sha(arguments: dict[str, Any]) -> str | None:
    value = arguments.get("expected_sha256")
    if value is None:
        return None
    if not isinstance(value, str) or not value.strip():
        raise _bad("expected_sha256 должен быть непустой строкой")
    return value.strip().lower()


async def _page_for_edit(
    session: AsyncSession, principal: Principal, arguments: dict[str, Any]
) -> KbPage:
    page_id = _text(arguments, "page_id")
    if not page_id:
        raise _bad("нужен page_id")
    page = await session.get(KbPage, page_id)
    if page is None:
        raise _bad("страница не найдена")
    access = await load_page_access(session, principal)
    if not can_edit(access, page.id):
        raise _bad("нет права изменять страницу")
    return page


async def _save_change(
    session: AsyncSession,
    principal: Principal,
    page: KbPage,
    title: str,
    content: str,
    *,
    expected_sha256: str | None,
) -> dict[str, Any]:
    """Сохранить новую редакцию или вернуть changed=false без изменений."""
    if expected_sha256 is not None and expected_sha256 != _sha256(page.content_md):
        raise _bad(
            "конфликт: содержимое страницы изменилось (sha256 не совпал); "
            "прочитайте страницу заново через get_kb_page"
        )
    if len(title) > MAX_TITLE:
        raise _bad(f"title длиннее {MAX_TITLE} символов")
    _check_content(content)
    space = await session.get(KbSpace, page.space_id)
    if title == page.title and content == page.content_md:
        return await _page_result(session, page, space, changed=False)
    now = datetime.now(UTC)
    page.title = title
    page.content_md = content
    page.updated_by = principal.id
    page.updated_at = now
    session.add(
        KbPageVersion(
            page_id=page.id,
            version=page.active_version,
            revision=await _next_revision(session, page),
            title=title,
            content_md=content,
            author_id=principal.id,
            created_at=now,
            status=DRAFT,
        )
    )
    await session.flush()
    await session.commit()
    await session.refresh(page)
    space = await session.get(KbSpace, page.space_id)
    return await _page_result(session, page, space, changed=True)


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
    """Поиск страниц по заголовку и тексту с постраничной выдачей."""
    _ = principal
    query = _text(arguments, "query")
    if not query:
        raise _bad("нужен query")
    limit = arguments.get("limit", 20)
    if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= 100:
        raise _bad("limit должен быть числом от 1 до 100")
    offset = arguments.get("offset", 0)
    if not isinstance(offset, int) or isinstance(offset, bool) or offset < 0:
        raise _bad("offset должен быть целым числом от 0")
    snippet_length = arguments.get("snippet_length", 160)
    if (
        not isinstance(snippet_length, int)
        or isinstance(snippet_length, bool)
        or not 40 <= snippet_length <= 4000
    ):
        raise _bad("snippet_length должен быть числом от 40 до 4000")
    pattern = f"%{query}%"
    stmt = (
        select(KbPage)
        .where(or_(KbPage.title.ilike(pattern), KbPage.content_md.ilike(pattern)))
        .order_by(KbPage.updated_at.desc())
    )
    space_raw = _text(arguments, "space")
    if space_raw:
        space = await _space_by_name_or_id(session, space_raw)
        stmt = stmt.where(KbPage.space_id == space.id)
    rows = (await session.scalars(stmt)).all()
    access = await load_page_access(session, principal)
    accessible = [page for page in rows if can_read(access, page.id)]
    total = len(accessible)
    selected = accessible[offset : offset + limit]
    items = []
    for page in selected:
        space = await session.get(KbSpace, page.space_id)
        _version, content = await _latest_content(session, page)
        items.append(
            {
                **_page_summary(page, space),
                "snippet": snippet(content, snippet_length),
            }
        )
    return {
        "query": query,
        "total": total,
        "offset": offset,
        "limit": limit,
        "has_more": offset + len(items) < total,
        "items": items,
    }


async def get_page(session: AsyncSession, principal: Principal, arguments: dict[str, Any]) -> Any:
    """Страница целиком: Markdown, метаданные, версии и хэши."""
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
    include_draft = arguments.get("include_draft", True)
    if not isinstance(include_draft, bool):
        raise _bad("include_draft должен быть true или false")
    space = await session.get(KbSpace, page.space_id)
    return await _page_result(session, page, space, include_draft=include_draft)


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
    _check_content(content)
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
    return await _page_result(session, page, space)


async def update_page(
    session: AsyncSession, principal: Principal, arguments: dict[str, Any]
) -> Any:
    """Изменить заголовок или текст; создаёт новую версию в разработке."""
    page = await _page_for_edit(session, principal, arguments)
    title = arguments.get("title")
    content = arguments.get("content_md")
    if title is not None and not isinstance(title, str):
        raise _bad("title должен быть строкой")
    if content is not None and not isinstance(content, str):
        raise _bad("content_md должен быть строкой")
    new_title = title.strip() if isinstance(title, str) and title.strip() else page.title
    new_content = content if isinstance(content, str) else page.content_md
    return await _save_change(
        session,
        principal,
        page,
        new_title,
        new_content,
        expected_sha256=_expected_sha(arguments),
    )


def _parse_edits(arguments: dict[str, Any]) -> list[tuple[str, str, bool]]:
    raw = arguments.get("edits")
    if raw is not None:
        if not isinstance(raw, list) or not raw:
            raise _bad("edits должен быть непустым списком правок")
        parsed: list[tuple[str, str, bool]] = []
        for index, item in enumerate(raw):
            if not isinstance(item, dict):
                raise _bad(f"edits[{index}] должен быть объектом")
            old = item.get("old_text")
            new = item.get("new_text")
            replace_all = item.get("replace_all", False)
            if not isinstance(old, str) or not old:
                raise _bad(f"edits[{index}].old_text должен быть непустой строкой")
            if not isinstance(new, str):
                raise _bad(f"edits[{index}].new_text должен быть строкой")
            if not isinstance(replace_all, bool):
                raise _bad(f"edits[{index}].replace_all должен быть true или false")
            parsed.append((old, new, replace_all))
        return parsed
    old = arguments.get("old_text")
    new = arguments.get("new_text")
    replace_all = arguments.get("replace_all", False)
    if old is None and new is None:
        raise _bad("нужны edits или old_text/new_text")
    if not isinstance(old, str) or not old:
        raise _bad("old_text должен быть непустой строкой")
    if not isinstance(new, str):
        raise _bad("new_text должен быть строкой")
    if not isinstance(replace_all, bool):
        raise _bad("replace_all должен быть true или false")
    return [(old, new, replace_all)]


async def patch_page(session: AsyncSession, principal: Principal, arguments: dict[str, Any]) -> Any:
    """Заменить фрагменты текста без перезаписи всей страницы."""
    page = await _page_for_edit(session, principal, arguments)
    edits = _parse_edits(arguments)
    content = page.content_md
    for old, new, replace_all in edits:
        count = content.count(old)
        if count == 0:
            preview = old[:80].replace("\n", " ")
            raise _bad(f"фрагмент не найден: {preview!r}")
        if count > 1 and not replace_all:
            raise _bad(
                f"фрагмент встречается {count} раз; укажите более длинный фрагмент "
                "или replace_all=true"
            )
        content = content.replace(old, new, -1 if replace_all else 1)
    result = await _save_change(
        session,
        principal,
        page,
        page.title,
        content,
        expected_sha256=_expected_sha(arguments),
    )
    result["applied"] = len(edits)
    return result


async def append_page(
    session: AsyncSession, principal: Principal, arguments: dict[str, Any]
) -> Any:
    """Дописать текст в конец страницы (кусками, без замены всего текста)."""
    page = await _page_for_edit(session, principal, arguments)
    content = arguments.get("content_md")
    if not isinstance(content, str) or content == "":
        raise _bad("нужен непустой content_md")
    separator = arguments.get("separator", "")
    if not isinstance(separator, str):
        raise _bad("separator должен быть строкой")
    result = await _save_change(
        session,
        principal,
        page,
        page.title,
        page.content_md + separator + content,
        expected_sha256=_expected_sha(arguments),
    )
    result["appended_length"] = _byte_length(content)
    return result


async def lint_page(session: AsyncSession, principal: Principal, arguments: dict[str, Any]) -> Any:
    """Проверить Markdown: колонки таблиц и закрытие блоков кода."""
    content = arguments.get("content_md")
    if content is None:
        page_id = _text(arguments, "page_id")
        if not page_id:
            raise _bad("нужен content_md или page_id")
        page = await session.get(KbPage, page_id)
        if page is None:
            raise _bad("страница не найдена")
        access = await load_page_access(session, principal)
        if not can_read(access, page.id):
            raise _bad("страница не найдена")
        _version, content = await _latest_content(session, page)
    if not isinstance(content, str):
        raise _bad("content_md должен быть строкой")
    _check_content(content)
    issues = _lint(content)
    return {
        "valid": not issues,
        "issues": issues,
        "content_length": _byte_length(content),
        "content_sha256": _sha256(content),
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
            description=(
                "Поиск страниц базы знаний по заголовку и тексту. "
                "Возвращает total, offset, has_more и короткие сниппеты."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "query": {"type": "string"},
                    "space": {"type": "string", "description": "id или имя пространства"},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 100},
                    "offset": {"type": "integer", "minimum": 0},
                    "snippet_length": {"type": "integer", "minimum": 40, "maximum": 4000},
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
            description=(
                "Страница базы знаний в Markdown: content_md, активная версия, "
                "хэши и размеры, версии active/draft. По умолчанию отдаёт черновик, "
                "include_draft=false — только действующую версию."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "page_id": {"type": "string"},
                    "include_draft": {"type": "boolean"},
                },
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
            description=(
                f"Создать страницу базы знаний в пространстве. content_md — Markdown "
                f"{MAX_CONTENT_INFO}."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "space": {"type": "string", "description": "id или имя пространства"},
                    "title": {"type": "string"},
                    "content_md": {
                        "type": "string",
                        "description": f"Markdown {MAX_CONTENT_INFO}",
                    },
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
            description=(
                f"Изменить заголовок или весь Markdown страницы (content_md {MAX_CONTENT_INFO}); "
                "создаёт версию в разработке. Для длинных страниц используйте append_kb_page "
                "или patch_kb_page. В ответе — content_length, content_sha256, "
                "draft_version_id, active_version_id, has_draft и lint."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "page_id": {"type": "string"},
                    "title": {"type": "string"},
                    "content_md": {
                        "type": "string",
                        "description": f"Markdown {MAX_CONTENT_INFO}",
                    },
                    "expected_sha256": {
                        "type": "string",
                        "description": (
                            "content_sha256 из get_kb_page; при расхождении — ошибка конфликта"
                        ),
                    },
                },
                "required": ["page_id"],
                "additionalProperties": False,
            },
            module_id=MODULE_ID,
            permission="kb.edit",
            handler=update_page,
            kind="write",
        ),
        McpTool(
            name="patch_kb_page",
            description=(
                "Заменить фрагменты текста страницы без перезаписи всего Markdown. "
                "Передайте edits (список {old_text, new_text, replace_all}) или "
                "old_text/new_text. Создаёт версию в разработке; в ответе — размер, "
                "хэш, версии, has_draft и lint."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "page_id": {"type": "string"},
                    "edits": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "old_text": {"type": "string"},
                                "new_text": {"type": "string"},
                                "replace_all": {"type": "boolean"},
                            },
                            "required": ["old_text", "new_text"],
                            "additionalProperties": False,
                        },
                    },
                    "old_text": {"type": "string"},
                    "new_text": {"type": "string"},
                    "replace_all": {"type": "boolean"},
                    "expected_sha256": {"type": "string"},
                },
                "required": ["page_id"],
                "additionalProperties": False,
            },
            module_id=MODULE_ID,
            permission="kb.edit",
            handler=patch_page,
            kind="write",
        ),
        McpTool(
            name="append_kb_page",
            description=(
                f"Дописать content_md в конец страницы (кусок {MAX_CONTENT_INFO}); "
                "создаёт версию в разработке. separator добавляется перед текстом "
                "(по умолчанию пустой)."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "page_id": {"type": "string"},
                    "content_md": {
                        "type": "string",
                        "description": f"Markdown {MAX_CONTENT_INFO}",
                    },
                    "separator": {"type": "string"},
                    "expected_sha256": {"type": "string"},
                },
                "required": ["page_id", "content_md"],
                "additionalProperties": False,
            },
            module_id=MODULE_ID,
            permission="kb.edit",
            handler=append_page,
            kind="write",
        ),
        McpTool(
            name="lint_md",
            description=(
                "Проверить Markdown (content_md или page_id): колонки таблиц и "
                "закрытие блоков кода. Возвращает valid, issues с номером строки и "
                "content_sha256."
            ),
            input_schema={
                "type": "object",
                "properties": {
                    "content_md": {"type": "string"},
                    "page_id": {"type": "string"},
                },
                "additionalProperties": False,
            },
            module_id=MODULE_ID,
            permission="kb.read",
            handler=lint_page,
            kind="read",
        ),
    ]


__all__ = [
    "append_page",
    "create_page",
    "get_page",
    "lint_page",
    "list_spaces",
    "patch_page",
    "search",
    "tools",
    "update_page",
]
