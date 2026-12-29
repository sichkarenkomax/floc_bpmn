"""Модуль «База знаний»: точка входа backend (`create_module`)."""

from __future__ import annotations

from app.core.contracts import ModuleSpec
from app.core.mcp_tools import register_tools
from fastapi import APIRouter

from .mcp import tools as mcp_tools
from .routes import router


def create_module() -> ModuleSpec:
    """Паспорт модуля для ядра: роуты `/api/v1/kb/...` и префикс таблиц `kb_`."""
    # Страницы базы знаний доступны агентам через MCP-модуль.
    register_tools("kb", mcp_tools())
    return ModuleSpec(
        name="kb",
        title="База знаний",
        table_prefix="kb_",
        router=router,
        description=(
            "Страницы документации процессов: пространства, Markdown, оглавление, "
            "версии, привязка к диаграммам, MCP-инструменты."
        ),
    )


__all__ = ["create_module", "router", "APIRouter"]
