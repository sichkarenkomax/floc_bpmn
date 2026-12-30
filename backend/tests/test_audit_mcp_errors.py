"""Пункт 6 аудита: текст неожиданного исключения не уходит в ответ MCP."""

from __future__ import annotations

import importlib.util
import logging
from pathlib import Path
from types import ModuleType, SimpleNamespace
from typing import Any

import pytest

MODULE_PATH = Path(__file__).resolve().parents[2] / "modules" / "mcp" / "backend" / "routes.py"


def _routes() -> ModuleType:
    spec = importlib.util.spec_from_file_location("mcp_routes_audit", MODULE_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.mark.asyncio
async def test_unexpected_error_is_hidden_from_client_and_logged(
    caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    routes = _routes()
    secret = "connection to db failed: password=hunter2"

    async def boom(session: Any, principal: Any, arguments: dict[str, Any]) -> Any:
        raise RuntimeError(secret)

    tool = SimpleNamespace(name="boom", module_id="mcp", permission="mcp.read", handler=boom)

    async def allow(*args: Any, **kwargs: Any) -> None:
        return None

    async def permit(*args: Any, **kwargs: Any) -> bool:
        return True

    monkeypatch.setattr(routes, "get_tool", lambda name: tool)
    monkeypatch.setattr(routes, "token_allows", lambda principal, name: True)
    monkeypatch.setattr(routes, "_require", allow)
    monkeypatch.setattr(routes, "has_module_permission", permit)

    with caplog.at_level(logging.ERROR, logger=routes.logger.name):
        result = await routes._call_tool(None, object(), "boom", {})

    text = result["content"][0]["text"]
    assert result["isError"] is True
    assert "внутренняя ошибка сервера" in text
    assert secret not in text
    assert "hunter2" not in text
    assert secret in caplog.text
