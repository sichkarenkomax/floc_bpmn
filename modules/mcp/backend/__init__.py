"""Модуль «MCP-сервер»: точка входа backend (`create_module`)."""

from __future__ import annotations

from app.core.contracts import ModuleSpec

from .routes import register_mcp_tools, router


def create_module() -> ModuleSpec:
    """Паспорт модуля для ядра: JSON-RPC точки `/api/v1/mcp`."""
    register_mcp_tools()
    return ModuleSpec(
        name="mcp",
        title="MCP-сервер",
        table_prefix="",
        router=router,
        description=(
            "MCP-сервер для агентов и внешних инструментов: чтение и создание "
            "диаграмм, версии, проверки BPMN, страницы базы знаний."
        ),
    )


__all__ = ["create_module", "router"]
