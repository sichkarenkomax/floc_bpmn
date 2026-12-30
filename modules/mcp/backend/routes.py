"""MCP-сервер поверх JSON-RPC 2.0 (Streamable HTTP, ответ JSON).

Точка входа — `POST /api/v1/mcp`. Авторизация — обычный Bearer-токен сессии
FLOC. Права: `mcp.read` для чтения и проверок, `mcp.write` для создания и
изменения диаграмм. Доступ к самим диаграммам проверяет ACL ядра.
"""

from __future__ import annotations

import hashlib
import json
import logging
import uuid
from datetime import UTC, datetime
from typing import Any

from app.api.deps import get_current_user
from app.bpmn import (
    BpmnError,
    create_empty_document,
    parse_and_validate_bpmn,
    serialize_bpmn,
)
from app.core.acl import (
    Principal,
    Role,
    ensure_diagram_access,
    group_folder_roles,
    role_allows,
    token_allows,
)
from app.core.collab import collab_hub
from app.core.contracts import get_session, has_module_permission
from app.core.mcp_tools import (
    McpTool,
    McpToolError,
    all_tools,
    clear_module,
    get_tool,
    register_tools,
)
from app.db.models import Diagram, DiagramAcl, DiagramVersion
from app.schemas.validation import Finding, ValidationReport
from app.validation import ValidationEngine
from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

MODULE_ID = "mcp"
MODULE_VERSION = "0.4.0"
MAX_XML_BYTES = 5 * 1024 * 1024
_SUPPORTED_PROTOCOLS = ("2024-11-05", "2025-03-26", "2025-06-18")

router = APIRouter(prefix="/mcp", tags=["mcp"])

logger = logging.getLogger(__name__)


class _McpError(Exception):
    """Ошибка протокола: код JSON-RPC и текст."""

    def __init__(self, code: int, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


TOOLS: list[dict[str, Any]] = [
    {
        "name": "list_diagrams",
        "description": "Список доступных диаграмм FLOC.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Фильтр по названию"},
                "limit": {"type": "integer", "minimum": 1, "maximum": 200},
            },
            "additionalProperties": False,
        },
        "permission": "mcp.read",
    },
    {
        "name": "get_diagram",
        "description": "Метаданные и BPMN XML диаграммы по id.",
        "inputSchema": {
            "type": "object",
            "properties": {"diagram_id": {"type": "string"}},
            "required": ["diagram_id"],
            "additionalProperties": False,
        },
        "permission": "mcp.read",
    },
    {
        "name": "validate_xml",
        "description": "Проверить BPMN XML по XSD и правилам FLOC.",
        "inputSchema": {
            "type": "object",
            "properties": {"xml": {"type": "string"}},
            "required": ["xml"],
            "additionalProperties": False,
        },
        "permission": "mcp.read",
    },
    {
        "name": "validate_diagram",
        "description": "Проверить сохранённую диаграмму по правилам FLOC.",
        "inputSchema": {
            "type": "object",
            "properties": {"diagram_id": {"type": "string"}},
            "required": ["diagram_id"],
            "additionalProperties": False,
        },
        "permission": "mcp.read",
    },
    {
        "name": "create_diagram",
        "description": "Создать диаграмму; если XML не передан — пустой процесс.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "title": {"type": "string"},
                "description": {"type": "string"},
                "bpmn_xml": {"type": "string"},
            },
            "required": ["title"],
            "additionalProperties": False,
        },
        "permission": "mcp.write",
    },
    {
        "name": "save_diagram_xml",
        "description": "Сохранить новый BPMN XML в диаграмму.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "diagram_id": {"type": "string"},
                "xml": {"type": "string"},
                "expected_etag": {"type": "string"},
            },
            "required": ["diagram_id", "xml"],
            "additionalProperties": False,
        },
        "permission": "mcp.write",
    },
    {
        "name": "list_diagram_versions",
        "description": "История версий диаграммы: id, сообщение, автор, дата.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "diagram_id": {"type": "string"},
                "limit": {"type": "integer", "minimum": 1, "maximum": 100},
            },
            "required": ["diagram_id"],
            "additionalProperties": False,
        },
        "permission": "mcp.read",
    },
    {
        "name": "get_diagram_version",
        "description": "BPMN XML выбранной версии диаграммы.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "diagram_id": {"type": "string"},
                "version_id": {"type": "string"},
            },
            "required": ["diagram_id", "version_id"],
            "additionalProperties": False,
        },
        "permission": "mcp.read",
    },
]
_TOOL_BY_NAME = {tool["name"]: tool for tool in TOOLS}


def _etag(xml: str) -> str:
    return hashlib.sha256(xml.encode("utf-8")).hexdigest()[:32]


def _diagram_type(document: Any) -> str:
    return "choreography" if document.choreographies else "process"


def _jsonrpc_error(request_id: Any, code: int, message: str) -> dict[str, Any]:
    return {
        "jsonrpc": "2.0",
        "id": request_id,
        "error": {"code": code, "message": message},
    }


def _tool_result(payload: Any, *, is_error: bool = False) -> dict[str, Any]:
    text = payload if isinstance(payload, str) else json.dumps(payload, ensure_ascii=False)
    result: dict[str, Any] = {
        "content": [{"type": "text", "text": text}],
        "isError": is_error,
    }
    if isinstance(payload, dict) and not is_error:
        result["structuredContent"] = payload
    return result


async def _require(
    session: AsyncSession,
    principal: Principal,
    permission: str,
) -> None:
    if await has_module_permission(session, principal, MODULE_ID, permission):
        return
    raise _McpError(-32001, f"нужно право модуля {permission}")


async def _load_diagram(
    session: AsyncSession, diagram_id: str, principal: Principal, minimum: Role
) -> Diagram:
    diagram = await session.get(Diagram, diagram_id)
    if diagram is None or diagram.deleted_at is not None:
        raise _McpError(-32002, "диаграмма не найдена")
    try:
        await ensure_diagram_access(session, diagram, principal, minimum)
    except Exception as exc:
        raise _McpError(-32001, "нет доступа к диаграмме") from exc
    return diagram


async def _current_xml(session: AsyncSession, diagram: Diagram) -> str:
    if diagram.working_xml is not None:
        return diagram.working_xml
    if diagram.current_version_id is None:
        raise _McpError(-32003, "у диаграммы нет сохранённого XML")
    version = await session.get(DiagramVersion, diagram.current_version_id)
    if version is None:
        raise _McpError(-32003, "текущая версия не найдена")
    return version.xml


def _validate_report(xml: str) -> ValidationReport:
    if len(xml.encode("utf-8")) > MAX_XML_BYTES:
        raise _McpError(-32602, "XML больше 5 МиБ")
    try:
        document, _ = parse_and_validate_bpmn(xml)
    except BpmnError as exc:
        finding = Finding(
            rule_id="BPMN-XSD-001",
            severity="error",
            message=exc.message,
            line=exc.line if exc.line and exc.line >= 1 else None,
            column=exc.column if exc.column and exc.column >= 1 else None,
            hint="исправьте XML",
        )
        return ValidationReport.from_findings([finding], duration_ms=0.0)
    return ValidationEngine().validate(document)


def _diagram_summary(diagram: Diagram) -> dict[str, Any]:
    return {
        "id": diagram.id,
        "title": diagram.title,
        "description": diagram.description,
        "status": diagram.status,
        "diagram_type": diagram.diagram_type,
        "etag": diagram.etag,
        "updated_at": diagram.updated_at.isoformat() if diagram.updated_at else None,
    }


async def _tool_list_diagrams(
    session: AsyncSession, principal: Principal, arguments: dict[str, Any]
) -> Any:
    limit_raw = arguments.get("limit", 50)
    if not isinstance(limit_raw, int) or isinstance(limit_raw, bool) or not 1 <= limit_raw <= 200:
        raise _McpError(-32602, "limit должен быть числом от 1 до 200")
    query_text = str(arguments.get("query") or "").strip()
    shared = select(DiagramAcl.diagram_id).where(DiagramAcl.user_id == principal.id)
    folder_roles = await group_folder_roles(session, principal)
    folder_ids = [
        folder_id for folder_id, role in folder_roles.items() if role_allows(role, "viewer")
    ]
    filters = [Diagram.deleted_at.is_(None)]
    if query_text:
        filters.append(Diagram.title.ilike(f"%{query_text}%"))
    stmt = select(Diagram).where(*filters)
    if not principal.is_admin:
        allowed = or_(Diagram.owner_id == principal.id, Diagram.id.in_(shared))
        if folder_ids:
            allowed = or_(allowed, Diagram.folder_id.in_(folder_ids))
        stmt = stmt.where(allowed)
    rows = list(
        (await session.scalars(stmt.order_by(Diagram.updated_at.desc()).limit(limit_raw))).all()
    )
    return {"items": [_diagram_summary(item) for item in rows]}


async def _tool_get_diagram(
    session: AsyncSession, principal: Principal, arguments: dict[str, Any]
) -> Any:
    diagram_id = str(arguments.get("diagram_id") or "").strip()
    if not diagram_id:
        raise _McpError(-32602, "нужен diagram_id")
    diagram = await _load_diagram(session, diagram_id, principal, "viewer")
    xml = await _current_xml(session, diagram)
    return {**_diagram_summary(diagram), "xml": xml}


async def _tool_validate_xml(
    session: AsyncSession, principal: Principal, arguments: dict[str, Any]
) -> Any:
    _ = session, principal
    xml = arguments.get("xml")
    if not isinstance(xml, str) or not xml.strip():
        raise _McpError(-32602, "нужен xml")
    return _validate_report(xml).model_dump(mode="json")


async def _tool_validate_diagram(
    session: AsyncSession, principal: Principal, arguments: dict[str, Any]
) -> Any:
    diagram_id = str(arguments.get("diagram_id") or "").strip()
    if not diagram_id:
        raise _McpError(-32602, "нужен diagram_id")
    diagram = await _load_diagram(session, diagram_id, principal, "viewer")
    xml = await _current_xml(session, diagram)
    return _validate_report(xml).model_dump(mode="json")


async def _tool_create_diagram(
    session: AsyncSession, principal: Principal, arguments: dict[str, Any]
) -> Any:
    title = str(arguments.get("title") or "").strip()
    if not title:
        raise _McpError(-32602, "нужен title")
    if len(title) > 255:
        raise _McpError(-32602, "title длиннее 255 символов")
    description = arguments.get("description")
    if description is not None and not isinstance(description, str):
        raise _McpError(-32602, "description должен быть строкой")
    xml = arguments.get("bpmn_xml")
    if xml is None:
        document = create_empty_document(title)
        xml = serialize_bpmn(document)
    elif isinstance(xml, str) and xml.strip():
        if len(xml.encode("utf-8")) > MAX_XML_BYTES:
            raise _McpError(-32602, "XML больше 5 МиБ")
        try:
            document, _ = parse_and_validate_bpmn(xml)
        except BpmnError as exc:
            raise _McpError(-32602, f"некорректный BPMN XML: {exc.message}") from exc
    else:
        raise _McpError(-32602, "bpmn_xml должен быть строкой")
    now = datetime.now(UTC)
    diagram = Diagram(
        title=title,
        description=description,
        status="draft",
        diagram_type=_diagram_type(document),
        etag=_etag(xml),
        owner_id=principal.id,
        owner_label=principal.display_name,
        working_xml=xml,
        created_at=now,
        updated_at=now,
    )
    session.add(diagram)
    await session.flush()
    if not principal.is_admin:
        session.add(DiagramAcl(diagram_id=diagram.id, user_id=principal.id, role="owner"))
    version = DiagramVersion(
        diagram_id=diagram.id,
        xml=xml,
        message="Создание через MCP",
        reason="initial",
        author_id=principal.id,
        created_at=now,
    )
    session.add(version)
    await session.flush()
    diagram.current_version_id = version.id
    await session.commit()
    await session.refresh(diagram)
    return {**_diagram_summary(diagram), "xml": xml}


async def _tool_save_diagram_xml(
    session: AsyncSession, principal: Principal, arguments: dict[str, Any]
) -> Any:
    diagram_id = str(arguments.get("diagram_id") or "").strip()
    if not diagram_id:
        raise _McpError(-32602, "нужен diagram_id")
    xml = arguments.get("xml")
    if not isinstance(xml, str) or not xml.strip():
        raise _McpError(-32602, "нужен xml")
    if len(xml.encode("utf-8")) > MAX_XML_BYTES:
        raise _McpError(-32602, "XML больше 5 МиБ")
    expected_etag = arguments.get("expected_etag")
    if expected_etag is not None and not isinstance(expected_etag, str):
        raise _McpError(-32602, "expected_etag должен быть строкой")
    diagram = await _load_diagram(session, diagram_id, principal, "editor")
    if collab_hub.is_open(diagram_id):
        raise _McpError(-32004, "диаграмма открыта для совместного редактирования")
    if expected_etag and expected_etag.strip().strip('"') != diagram.etag:
        raise _McpError(-32005, "диаграмма изменилась: обновите ETag и повторите")
    try:
        document, _ = parse_and_validate_bpmn(xml)
    except BpmnError as exc:
        raise _McpError(-32602, f"некорректный BPMN XML: {exc.message}") from exc
    diagram.working_xml = xml
    diagram.etag = _etag(xml)
    diagram.diagram_type = _diagram_type(document)
    diagram.updated_at = datetime.now(UTC)
    await session.commit()
    await session.refresh(diagram)
    return _diagram_summary(diagram)


async def _tool_list_diagram_versions(
    session: AsyncSession, principal: Principal, arguments: dict[str, Any]
) -> Any:
    diagram_id = str(arguments.get("diagram_id") or "").strip()
    if not diagram_id:
        raise _McpError(-32602, "нужен diagram_id")
    limit_raw = arguments.get("limit", 20)
    if not isinstance(limit_raw, int) or isinstance(limit_raw, bool) or not 1 <= limit_raw <= 100:
        raise _McpError(-32602, "limit должен быть числом от 1 до 100")
    diagram = await _load_diagram(session, diagram_id, principal, "viewer")
    rows = await session.scalars(
        select(DiagramVersion)
        .where(DiagramVersion.diagram_id == diagram.id)
        .order_by(DiagramVersion.created_at.desc())
        .limit(limit_raw)
    )
    items = [
        {
            "id": row.id,
            "message": row.message,
            "reason": row.reason,
            "author_id": row.author_id,
            "created_at": row.created_at.isoformat() if row.created_at else None,
            "is_current": row.id == diagram.current_version_id,
        }
        for row in rows.all()
    ]
    return {
        "diagram_id": diagram.id,
        "current_version_id": diagram.current_version_id,
        "items": items,
    }


async def _tool_get_diagram_version(
    session: AsyncSession, principal: Principal, arguments: dict[str, Any]
) -> Any:
    diagram_id = str(arguments.get("diagram_id") or "").strip()
    version_id = str(arguments.get("version_id") or "").strip()
    if not diagram_id or not version_id:
        raise _McpError(-32602, "нужны diagram_id и version_id")
    diagram = await _load_diagram(session, diagram_id, principal, "viewer")
    version = await session.get(DiagramVersion, version_id)
    if version is None or version.diagram_id != diagram.id:
        raise _McpError(-32003, "версия не найдена")
    return {
        "id": version.id,
        "diagram_id": version.diagram_id,
        "message": version.message,
        "reason": version.reason,
        "created_at": version.created_at.isoformat() if version.created_at else None,
        "is_current": version.id == diagram.current_version_id,
        "xml": version.xml,
    }


_TOOL_HANDLERS = {
    "list_diagrams": _tool_list_diagrams,
    "get_diagram": _tool_get_diagram,
    "validate_xml": _tool_validate_xml,
    "validate_diagram": _tool_validate_diagram,
    "create_diagram": _tool_create_diagram,
    "save_diagram_xml": _tool_save_diagram_xml,
    "list_diagram_versions": _tool_list_diagram_versions,
    "get_diagram_version": _tool_get_diagram_version,
}


def _own_tools() -> list[McpTool]:
    """Инструменты ядра-диаграмм, которые отдаёт этот MCP-сервер."""
    return [
        McpTool(
            name=tool["name"],
            description=str(tool["description"]),
            input_schema=dict(tool["inputSchema"]),
            module_id=MODULE_ID,
            permission=str(tool["permission"]),
            handler=_TOOL_HANDLERS[str(tool["name"])],
            kind="write" if tool["permission"] == "mcp.write" else "read",
        )
        for tool in TOOLS
    ]


def _visible_tools(principal: Principal) -> list[McpTool]:
    """Инструменты, разрешённые областями ключа доступа."""
    return [tool for tool in all_tools() if token_allows(principal, tool.name)]


async def _call_tool(
    session: AsyncSession,
    principal: Principal,
    name: str,
    arguments: dict[str, Any],
) -> dict[str, Any]:
    tool = get_tool(name)
    if tool is None:
        return _tool_result(f"неизвестный инструмент: {name}", is_error=True)
    if not token_allows(principal, name):
        return _tool_result(f"нет области ключа для инструмента: {name}", is_error=True)
    try:
        await _require(session, principal, "mcp.read")
        if not await has_module_permission(session, principal, tool.module_id, tool.permission):
            raise _McpError(-32001, f"нужно право модуля {tool.permission}")
        result = await tool.handler(session, principal, arguments)
        return _tool_result(result)
    except _McpError as exc:
        return _tool_result(exc.message, is_error=True)
    except McpToolError as exc:
        return _tool_result(exc.message, is_error=True)
    except Exception:  # ошибка доступа или БД не должна ронять сервер
        # 6: текст исключения и стек остаются в журнале, клиент видит только
        # общее сообщение и код, по которому запись можно найти в логе.
        incident = uuid.uuid4().hex[:12]
        logger.exception("mcp: сбой инструмента %s (incident=%s)", name, incident)
        return _tool_result(
            "внутренняя ошибка сервера; код для обращения в поддержку: " + incident,
            is_error=True,
        )


@router.post("", summary="MCP JSON-RPC 2.0")
async def mcp_endpoint(
    request: Request,
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(get_current_user),
) -> Response:
    """Обработчик JSON-RPC: initialize, tools/list, tools/call, ping."""
    _ = request
    try:
        body = await request.json()
    except ValueError:
        return _json_response(_jsonrpc_error(None, -32700, "некорректный JSON"))
    if not isinstance(body, dict):
        return _json_response(_jsonrpc_error(None, -32600, "ожидается JSON-RPC объект"))
    method = body.get("method")
    request_id = body.get("id")
    is_notification = "id" not in body
    if not isinstance(method, str):
        return _json_response(_jsonrpc_error(request_id, -32600, "нет method"))
    if method.startswith("notifications/"):
        return Response(status_code=202)
    try:
        if method == "initialize":
            await _require(session, principal, "mcp.read")
            params = body.get("params") if isinstance(body.get("params"), dict) else {}
            requested = params.get("protocolVersion")
            protocol = requested if requested in _SUPPORTED_PROTOCOLS else _SUPPORTED_PROTOCOLS[-2]
            visible = ", ".join(tool.name for tool in _visible_tools(principal))
            result: Any = {
                "protocolVersion": protocol,
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "floc-mcp", "version": MODULE_VERSION},
                "instructions": (
                    "FLOC MCP: точные имена инструментов — в tools/list (сейчас: "
                    f"{visible}). Длинные страницы пишите частями: create_kb_page, "
                    "затем append_kb_page или patch_kb_page (до 5 КБ на вызов); "
                    "content_md ограничен 512 КиБ UTF-8. Перед правкой сохраните "
                    "content_sha256 из get_kb_page и передайте его в expected_sha256. "
                    "Проверка Markdown — lint_md, BPMN — validate_xml. Ответы "
                    "инструментов содержат JSON в content[0].text и structuredContent."
                ),
            }
        elif method == "ping":
            result = {}
        elif method == "tools/list":
            await _require(session, principal, "mcp.read")
            result = {"tools": [tool.as_dict() for tool in _visible_tools(principal)]}
        elif method == "resources/list":
            result = {"resources": []}
        elif method == "prompts/list":
            result = {"prompts": []}
        elif method == "tools/call":
            params = body.get("params") if isinstance(body.get("params"), dict) else {}
            name = params.get("name")
            arguments = params.get("arguments")
            if not isinstance(name, str) or not name:
                raise _McpError(-32602, "нет name инструмента")
            if arguments is None:
                arguments = {}
            if not isinstance(arguments, dict):
                raise _McpError(-32602, "arguments должен быть объектом")
            result = await _call_tool(session, principal, name, arguments)
        else:
            raise _McpError(-32601, f"метод не поддерживается: {method}")
    except _McpError as exc:
        if is_notification:
            return Response(status_code=202)
        return _json_response(_jsonrpc_error(request_id, exc.code, exc.message))
    if is_notification:
        return Response(status_code=202)
    return _json_response({"jsonrpc": "2.0", "id": request_id, "result": result})


def _json_response(payload: dict[str, Any]) -> Response:
    return Response(
        content=json.dumps(payload, ensure_ascii=False),
        media_type="application/json",
    )


def register_mcp_tools() -> None:
    """Регистрирует инструменты модуля в реестре ядра (вызывает `create_module`)."""
    clear_module(MODULE_ID)
    register_tools(MODULE_ID, _own_tools())


@router.get("/tools", summary="Инструменты MCP для настройки ключей")
async def list_module_tools(
    session: AsyncSession = Depends(get_session),
    principal: Principal = Depends(get_current_user),
) -> dict[str, Any]:
    """Все инструменты с областями: их показывает страница ключей доступа."""
    await _require(session, principal, "mcp.read")
    items: list[dict[str, Any]] = []
    for tool in all_tools():
        if not await has_module_permission(session, principal, tool.module_id, tool.permission):
            continue
        items.append(
            {
                "name": tool.name,
                "description": tool.description,
                "module": tool.module_id,
                "permission": tool.permission,
                "kind": tool.kind,
            }
        )
    return {"items": items}


@router.get("", summary="Сведения о MCP-сервере")
async def mcp_info() -> dict[str, Any]:
    return {
        "name": "floc-mcp",
        "version": MODULE_VERSION,
        "transport": "streamable-http",
        "endpoint": "/api/v1/mcp",
        "tools": [tool.name for tool in all_tools()],
    }


__all__ = ["TOOLS", "list_module_tools", "register_mcp_tools", "router"]
