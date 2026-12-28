"""Модуль «База знаний»: точка входа backend (`create_module`)."""

from __future__ import annotations

from app.core.contracts import ModuleSpec
from fastapi import APIRouter

from .routes import router


def create_module() -> ModuleSpec:
    """Паспорт модуля для ядра: роуты `/api/v1/kb/...` и префикс таблиц `kb_`."""
    return ModuleSpec(
        name="kb",
        title="База знаний",
        table_prefix="kb_",
        router=router,
        description=(
            "Страницы документации процессов: пространства, Markdown, оглавление, "
            "версии, привязка к диаграммам."
        ),
    )


__all__ = ["create_module", "router", "APIRouter"]
