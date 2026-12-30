"""Модуль «MCP-сервер»: манифест, JSON-RPC, права и инструменты."""

from __future__ import annotations

import json
import shutil
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from app.api.deps import get_session
from app.core.config import Settings, get_settings
from app.core.module_manager import write_state
from app.core.module_manifest import ModuleManifest
from app.db.base import Base
from app.main import create_app
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

API = "/api/v1"
MODULE_ID = "mcp"
MODULE_VERSION = "0.4.0"
PASSWORD = "correct-horse-battery"
REPO_ROOT = Path(__file__).resolve().parents[2]
MODULE_ROOT = REPO_ROOT / "modules" / MODULE_ID

MINIMAL_XML = """<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
                  xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
                  xmlns:dc="http://www.omg.org/spec/DD/20100524/DC"
                  id="Definitions_1" targetNamespace="http://bpmn-studio.dev/schema">
  <bpmn:process id="Process_1" name="Процесс" isExecutable="false">
    <bpmn:startEvent id="Start_1" name="Старт">
      <bpmn:outgoing>Flow_1</bpmn:outgoing>
    </bpmn:startEvent>
    <bpmn:endEvent id="End_1" name="Конец">
      <bpmn:incoming>Flow_1</bpmn:incoming>
    </bpmn:endEvent>
    <bpmn:sequenceFlow id="Flow_1" sourceRef="Start_1" targetRef="End_1" />
  </bpmn:process>
  <bpmndi:BPMNDiagram id="Diagram_1">
    <bpmndi:BPMNPlane id="Plane_1" bpmnElement="Process_1">
      <bpmndi:BPMNShape id="Start_1_di" bpmnElement="Start_1">
        <dc:Bounds x="100" y="100" width="36" height="36" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="End_1_di" bpmnElement="End_1">
        <dc:Bounds x="300" y="100" width="36" height="36" />
      </bpmndi:BPMNShape>
      <bpmndi:BPMNEdge id="Flow_1_di" bpmnElement="Flow_1">
        <di:waypoint xmlns:di="http://www.omg.org/spec/DD/20100524/DI" x="136" y="118" />
        <di:waypoint xmlns:di="http://www.omg.org/spec/DD/20100524/DI" x="300" y="118" />
      </bpmndi:BPMNEdge>
    </bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>
</bpmn:definitions>
"""

BAD_XML = """<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
                  id="Definitions_1" targetNamespace="http://bpmn-studio.dev/schema">
  <bpmn:process id="Process_1" isExecutable="false">
    <bpmn:endEvent id="End_1" />
  </bpmn:process>
</bpmn:definitions>
"""


def _install_mcp(tmp_path: Path) -> Settings:
    target = tmp_path / "modules"
    version_dir = target / "installed" / MODULE_ID / MODULE_VERSION
    version_dir.parent.mkdir(parents=True, exist_ok=True)
    shutil.copytree(MODULE_ROOT, version_dir)
    settings = Settings(
        environment="test",
        auth_allow_anonymous=False,
        registration_enabled=True,
        modules_dir=str(target),
        database_url="sqlite+aiosqlite://",
    )
    write_state(
        settings,
        {
            MODULE_ID: {
                "version": MODULE_VERSION,
                "enabled": True,
                "checksum": "",
                "source": "catalog",
                "installed_at": "",
            }
        },
    )
    return settings


@asynccontextmanager
async def _client(
    settings: Settings,
    factory: async_sessionmaker[AsyncSession],
) -> AsyncIterator[AsyncClient]:
    async def override_session() -> AsyncIterator[AsyncSession]:
        async with factory() as session:
            yield session

    app = create_app(settings)
    app.dependency_overrides[get_session] = override_session
    app.dependency_overrides[get_settings] = lambda: settings
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        yield client


async def _register(client: AsyncClient, email: str, name: str) -> tuple[str, dict[str, Any]]:
    response = await client.post(
        f"{API}/auth/register",
        json={"email": email, "password": PASSWORD, "display_name": name},
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return str(body["token"]), body["user"]


def _headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}


def _rpc(method: str, params: dict[str, Any] | None = None, request_id: int = 1) -> dict[str, Any]:
    payload: dict[str, Any] = {"jsonrpc": "2.0", "id": request_id, "method": method}
    if params is not None:
        payload["params"] = params
    return payload


def test_mcp_module_manifest_and_files() -> None:
    manifest = ModuleManifest.model_validate(
        json.loads((MODULE_ROOT / "module.json").read_text(encoding="utf-8"))
    )
    assert manifest.id == "mcp"
    assert manifest.version == "0.4.0"
    assert [item.key for item in manifest.permissions] == ["mcp.read", "mcp.write"]
    assert manifest.compatible_with("0.7.3")
    assert manifest.icon is not None
    assert manifest.backend == "backend"
    assert (MODULE_ROOT / manifest.backend / "__init__.py").is_file()
    assert (MODULE_ROOT / manifest.backend / "routes.py").is_file()
    assert manifest.frontend_entry == "frontend/module.js"
    assert (MODULE_ROOT / manifest.frontend_entry).is_file()


async def test_mcp_jsonrpc_tools_and_permissions(tmp_path: Path) -> None:
    settings = _install_mcp(tmp_path)
    engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool)
    factory = async_sessionmaker(engine, expire_on_commit=False)
    try:
        app = create_app(settings)
        assert app.state.module_errors == []
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)

        async with _client(settings, factory) as api:
            admin_token, admin = await _register(api, "admin@example.com", "Админ")
            reader_token, reader = await _register(api, "reader@example.com", "Читатель")
            admin_h = _headers(admin_token)
            reader_h = _headers(reader_token)
            assert admin["is_admin"] is True
            assert reader["is_admin"] is False

            # Без права mcp.read сервер закрыт.
            denied = await api.post(f"{API}/mcp", json=_rpc("tools/list"), headers=reader_h)
            assert denied.status_code == 200
            assert denied.json()["error"]["code"] == -32001

            init = await api.post(
                f"{API}/mcp",
                json=_rpc("initialize", {"protocolVersion": "2025-03-26"}),
                headers=admin_h,
            )
            assert init.status_code == 200, init.text
            result = init.json()["result"]
            assert result["protocolVersion"] == "2025-03-26"
            assert result["serverInfo"]["name"] == "floc-mcp"
            assert "tools" in result["capabilities"]
            assert "instructions" in result
            assert "tools/list" in result["instructions"]

            # Уведомление не требует ответа.
            note = await api.post(
                f"{API}/mcp",
                json={"jsonrpc": "2.0", "method": "notifications/initialized"},
                headers=admin_h,
            )
            assert note.status_code == 202

            listing = await api.post(f"{API}/mcp", json=_rpc("tools/list"), headers=admin_h)
            assert listing.status_code == 200
            names = [item["name"] for item in listing.json()["result"]["tools"]]
            # Установленный модуль «База знаний» добавляет свои инструменты.
            assert {
                "create_diagram",
                "get_diagram",
                "get_diagram_version",
                "list_diagram_versions",
                "list_diagrams",
                "save_diagram_xml",
                "validate_diagram",
                "validate_xml",
            } <= set(names)

            # Валидация XML без диаграммы.
            valid = await api.post(
                f"{API}/mcp",
                json=_rpc(
                    "tools/call", {"name": "validate_xml", "arguments": {"xml": MINIMAL_XML}}
                ),
                headers=admin_h,
            )
            assert valid.status_code == 200
            report = json.loads(valid.json()["result"]["content"][0]["text"])
            assert report["valid"] is True
            assert valid.json()["result"]["isError"] is False
            assert valid.json()["result"]["structuredContent"]["valid"] is True
            bad = await api.post(
                f"{API}/mcp",
                json=_rpc("tools/call", {"name": "validate_xml", "arguments": {"xml": BAD_XML}}),
                headers=admin_h,
            )
            bad_report = json.loads(bad.json()["result"]["content"][0]["text"])
            assert bad_report["valid"] is False

            created = await api.post(
                f"{API}/mcp",
                json=_rpc(
                    "tools/call",
                    {
                        "name": "create_diagram",
                        "arguments": {"title": "MCP процесс", "bpmn_xml": MINIMAL_XML},
                    },
                ),
                headers=admin_h,
            )
            created_result = json.loads(created.json()["result"]["content"][0]["text"])
            assert created.json()["result"]["isError"] is False
            diagram_id = created_result["id"]
            assert created_result["xml"] == MINIMAL_XML

            fetched = await api.post(
                f"{API}/mcp",
                json=_rpc(
                    "tools/call",
                    {"name": "get_diagram", "arguments": {"diagram_id": diagram_id}},
                ),
                headers=admin_h,
            )
            fetched_result = json.loads(fetched.json()["result"]["content"][0]["text"])
            assert fetched_result["title"] == "MCP процесс"
            assert fetched_result["xml"] == MINIMAL_XML

            listed = await api.post(
                f"{API}/mcp",
                json=_rpc("tools/call", {"name": "list_diagrams", "arguments": {}}),
                headers=admin_h,
            )
            items = json.loads(listed.json()["result"]["content"][0]["text"])["items"]
            assert [item["id"] for item in items] == [diagram_id]

            checked = await api.post(
                f"{API}/mcp",
                json=_rpc(
                    "tools/call",
                    {"name": "validate_diagram", "arguments": {"diagram_id": diagram_id}},
                ),
                headers=admin_h,
            )
            assert json.loads(checked.json()["result"]["content"][0]["text"])["valid"] is True

            saved = await api.post(
                f"{API}/mcp",
                json=_rpc(
                    "tools/call",
                    {
                        "name": "save_diagram_xml",
                        "arguments": {"diagram_id": diagram_id, "xml": MINIMAL_XML},
                    },
                ),
                headers=admin_h,
            )
            assert saved.json()["result"]["isError"] is False
            stale = await api.post(
                f"{API}/mcp",
                json=_rpc(
                    "tools/call",
                    {
                        "name": "save_diagram_xml",
                        "arguments": {
                            "diagram_id": diagram_id,
                            "xml": MINIMAL_XML,
                            "expected_etag": "неверный",
                        },
                    },
                ),
                headers=admin_h,
            )
            assert stale.json()["result"]["isError"] is True
            assert "ETag" in stale.json()["result"]["content"][0]["text"]

            # Читателю выдаём mcp.read: чтение доступно, запись — нет.
            grant = await api.post(
                f"{API}/admin/modules/mcp/permissions/mcp.read/grants",
                json={"subject_type": "user", "subject_id": reader["id"]},
                headers=admin_h,
            )
            assert grant.status_code == 200, grant.text
            reader_list = await api.post(
                f"{API}/mcp",
                json=_rpc("tools/call", {"name": "list_diagrams", "arguments": {}}),
                headers=reader_h,
            )
            assert reader_list.json()["result"]["isError"] is False
            assert json.loads(reader_list.json()["result"]["content"][0]["text"])["items"] == []
            reader_write = await api.post(
                f"{API}/mcp",
                json=_rpc(
                    "tools/call",
                    {"name": "create_diagram", "arguments": {"title": "Чужая"}},
                ),
                headers=reader_h,
            )
            assert reader_write.json()["result"]["isError"] is True
            assert "mcp.write" in reader_write.json()["result"]["content"][0]["text"]

            # Без токена — 401.
            anonymous = await api.post(f"{API}/mcp", json=_rpc("tools/list"))
            assert anonymous.status_code == 401
    finally:
        await engine.dispose()
