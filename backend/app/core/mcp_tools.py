"""Реестр MCP-инструментов: ядро и модули объявляют свои инструменты.

Модуль регистрирует инструменты из `create_module()`; MCP-модуль отдаёт их
клиентам по протоколу JSON-RPC. Так «База знаний» попадает в MCP, не импортируя
внутренности ядра и не завися от порядка загрузки модулей.

Права: у инструмента есть `module_id` и `permission`. MCP-модуль требует
`mcp.read` для вызова и отдельно проверяет право самого модуля.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Iterable
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.acl import Principal


class McpToolError(Exception):
    """Ошибка инструмента: текст уходит клиенту как `isError`."""

    def __init__(self, message: str, code: int = -32602) -> None:
        super().__init__(message)
        self.message = message
        self.code = code


ToolHandler = Callable[[AsyncSession, Principal, dict[str, Any]], Awaitable[Any]]


@dataclass(frozen=True)
class McpTool:
    """Описание инструмента в стиле MCP `tools/list`."""

    name: str
    description: str
    input_schema: dict[str, Any]
    module_id: str
    permission: str
    handler: ToolHandler
    #: `read` или `write`: подсказка для интерфейса выбора областей ключа.
    kind: str = "read"
    tags: tuple[str, ...] = field(default=())

    def as_dict(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "description": self.description,
            "inputSchema": self.input_schema,
        }


_registry: dict[str, McpTool] = {}


def register_tools(module_id: str, tools: Iterable[McpTool]) -> None:
    """Регистрирует инструменты модуля; повторная загрузка заменяет их."""
    clear_module(module_id)
    for tool in tools:
        _registry[tool.name] = tool


def clear_module(module_id: str) -> None:
    for name in [key for key, tool in _registry.items() if tool.module_id == module_id]:
        _registry.pop(name, None)


def prune_modules(keep: Iterable[str]) -> None:
    """Оставляет инструменты только указанных модулей."""
    alive = set(keep)
    for name in [key for key, tool in _registry.items() if tool.module_id not in alive]:
        _registry.pop(name, None)


def all_tools() -> list[McpTool]:
    return [_registry[name] for name in sorted(_registry)]


def get_tool(name: str) -> McpTool | None:
    return _registry.get(name)


def reset() -> None:
    """Только для тестов: очищает реестр."""
    _registry.clear()


__all__ = [
    "McpTool",
    "McpToolError",
    "ToolHandler",
    "all_tools",
    "clear_module",
    "get_tool",
    "prune_modules",
    "register_tools",
    "reset",
]
