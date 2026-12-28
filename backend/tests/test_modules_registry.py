"""4.0.4: реестр модулей и feature flags `MODULES_ENABLED`."""

from __future__ import annotations

from collections.abc import Iterator

import pytest
from app.core.config import Settings
from app.core.contracts import ModuleSpec
from app.main import create_app
from app.modules import MODULE_REGISTRY, ModuleConfigurationError, load_modules, parse_enabled
from fastapi import APIRouter
from httpx import ASGITransport, AsyncClient

API = "/api/v1"
DEMO_ROUTE = "/api/v1/demo/ping"


def _settings(modules_enabled: str) -> Settings:
    return Settings(modules_enabled=modules_enabled)


def _paths(modules_enabled: str) -> set[str]:
    return set(create_app(_settings(modules_enabled)).openapi()["paths"])


@pytest.fixture
def demo_module() -> Iterator[None]:
    """Временный модуль в реестре: боевых модулей в релизе нет."""
    router = APIRouter(prefix="/demo", tags=["demo"])

    @router.get("/ping")
    async def ping() -> dict[str, str]:
        return {"ok": "1"}

    spec = ModuleSpec(name="demo", title="Демо", table_prefix="demo_", router=router)
    MODULE_REGISTRY["demo"] = lambda: spec
    try:
        yield
    finally:
        MODULE_REGISTRY.pop("demo", None)


def test_empty_flag_is_core_only() -> None:
    assert parse_enabled("") == ()
    assert load_modules("") == ()
    paths = _paths("")
    assert DEMO_ROUTE not in paths


def test_flag_enables_module_lazily(demo_module: None) -> None:
    assert parse_enabled(" demo , demo ") == ("demo",)
    modules = load_modules("demo")
    assert [module.name for module in modules] == ["demo"]
    assert DEMO_ROUTE in _paths("demo")


def test_unknown_module_fails_fast() -> None:
    with pytest.raises(ModuleConfigurationError, match="wiki"):
        load_modules("wiki")


async def test_modules_endpoint_lists_enabled_modules(demo_module: None) -> None:
    app = create_app(_settings("demo"))
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.get(f"{API}/modules")
    assert response.status_code == 200
    rows = response.json()
    assert [(row["name"], row["title"]) for row in rows] == [("demo", "Демо")]
    assert rows[0]["source"] == "builtin"
    assert rows[0]["has_frontend"] is False


async def test_modules_endpoint_is_empty_without_flags() -> None:
    app = create_app(_settings(""))
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.get(f"{API}/modules")
    assert response.status_code == 200
    assert response.json() == []
