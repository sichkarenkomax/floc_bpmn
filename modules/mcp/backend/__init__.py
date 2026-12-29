"""Модуль «MCP-сервер»: точка входа backend (`create_module`)."""

from __future__ import annotations

from app.core.contracts import ModuleSpec

from .routes import router


def create_module() -> ModuleSpec:
    """Паспорт модуля для ядра: JSON-RPC точки `/api/v1/mcp`."""
    return ModuleSpec(
        name="mcp",
        title="MCP-сервер",
        table_prefix="",
        router=router,
        description=(
            "MCP-сервер для агентов и внешних инструментов: чтение и создание "
            "диаграмм, сохранение XML, проверки BPMN."
        ),
    )


__all__ = ["create_module", "router"]
