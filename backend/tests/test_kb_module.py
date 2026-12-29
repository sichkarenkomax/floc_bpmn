"""Модуль «База знаний»: пространства, страницы, версии, поиск, привязки и права."""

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
MODULE_ID = "kb"
MODULE_VERSION = "0.1.0"
PASSWORD = "correct-horse-battery"
REPO_ROOT = Path(__file__).resolve().parents[2]
MODULE_ROOT = REPO_ROOT / "modules" / MODULE_ID


def _install_kb(tmp_path: Path) -> Settings:
    target = tmp_path / "modules"
    version_dir = target / "installed" / MODULE_ID / MODULE_VERSION
    version_dir.parent.mkdir(parents=True, exist_ok=True)
    shutil.copytree(MODULE_ROOT, version_dir)
    settings = Settings(
        environment="test",
        auth_allow_anonymous=False,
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


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _json_headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}


def test_kb_module_manifest_and_files() -> None:
    manifest = ModuleManifest.model_validate(
        json.loads((MODULE_ROOT / "module.json").read_text(encoding="utf-8"))
    )
    assert manifest.id == "kb"
    assert manifest.version == "0.2.0"
    assert [item.key for item in manifest.permissions] == ["kb.read", "kb.edit"]
    assert manifest.compatible_with("0.7.3")
    assert manifest.icon is not None
    assert manifest.backend == "backend"
    assert manifest.frontend_entry is not None
    assert (MODULE_ROOT / manifest.frontend_entry).is_file()
    assert manifest.migrations is not None
    assert list((MODULE_ROOT / manifest.migrations).glob("*.py"))


async def test_kb_pages_versions_links_permissions(tmp_path: Path) -> None:
    settings = _install_kb(tmp_path)
    engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool)
    factory = async_sessionmaker(engine, expire_on_commit=False)
    try:
        app = create_app(settings)
        # Модуль загружается при сборке приложения и регистрирует таблицы kb_*.
        assert app.state.module_errors == []
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)

        async with _client(settings, factory) as api:
            admin_token, admin = await _register(api, "admin@example.com", "Админ")
            reader_token, reader = await _register(api, "reader@example.com", "Читатель")
            admin_h = _json_headers(admin_token)
            reader_h = _json_headers(reader_token)
            assert admin["is_admin"] is True
            assert reader["is_admin"] is False

            # Без прав модуль закрыт.
            space_response = await api.post(
                f"{API}/kb/spaces",
                json={"name": "Регламенты", "description": "Документы процессов"},
                headers=reader_h,
            )
            assert space_response.status_code == 403
            assert space_response.json()["detail"]["code"] == "ModulePermissionDenied"

            created_space = await api.post(
                f"{API}/kb/spaces",
                json={"name": "Регламенты", "description": "Документы процессов"},
                headers=admin_h,
            )
            assert created_space.status_code == 201, created_space.text
            space: dict[str, Any] = created_space.json()
            assert space["page_count"] == 0
            duplicate_space = await api.post(
                f"{API}/kb/spaces", json={"name": "Регламенты"}, headers=admin_h
            )
            assert duplicate_space.status_code == 409
            assert duplicate_space.json()["detail"]["code"] == "SpaceExists"

            content = (
                "# Регламент\n\n"
                "Введение в процесс.\n\n"
                "## Шаги\n\n"
                "- [ ] Проверить\n"
                "- [x] Согласовать\n\n"
                "```\n# не заголовок\n```\n\n"
                "### Итог\n\n"
                "Готово.\n"
            )
            created_page = await api.post(
                f"{API}/kb/pages",
                json={
                    "space_id": space["id"],
                    "title": "Согласование договора",
                    "content_md": content,
                    "links": [{"diagram_id": "diag-1", "element_id": "Task_1"}],
                },
                headers=admin_h,
            )
            assert created_page.status_code == 201, created_page.text
            page: dict[str, Any] = created_page.json()
            page_id = str(page["id"])
            assert page["version"] == 1
            assert [item["text"] for item in page["toc"]] == ["Регламент", "Шаги", "Итог"]
            assert [item["id"] for item in page["toc"]] == [
                "kb-heading-0",
                "kb-heading-1",
                "kb-heading-2",
            ]
            assert [item["level"] for item in page["toc"]] == [1, 2, 3]
            assert len(page["links"]) == 1
            assert page["links"][0]["element_id"] == "Task_1"
            assert len(page["versions"]) == 1

            spaces = await api.get(f"{API}/kb/spaces", headers=admin_h)
            assert spaces.status_code == 200
            assert spaces.json()[0]["page_count"] == 1

            # Чтение без права запрещено; после выдачи kb.read — разрешено.
            assert (await api.get(f"{API}/kb/pages/{page_id}", headers=reader_h)).status_code == 403
            assert (await api.get(f"{API}/kb/spaces", headers=reader_h)).status_code == 403
            grant_read = await api.post(
                f"{API}/admin/modules/kb/permissions/kb.read/grants",
                json={"subject_type": "user", "subject_id": reader["id"]},
                headers=admin_h,
            )
            assert grant_read.status_code == 200, grant_read.text
            detail = await api.get(f"{API}/kb/pages/{page_id}", headers=reader_h)
            assert detail.status_code == 200
            assert (await api.get(f"{API}/kb/spaces", headers=reader_h)).status_code == 200

            # Изменение без kb.edit запрещено.
            denied_edit = await api.patch(
                f"{API}/kb/pages/{page_id}",
                json={"content_md": "# Новый\n\nТекст"},
                headers=reader_h,
            )
            assert denied_edit.status_code == 403

            # Группа даёт право kb.edit.
            group_response = await api.post(
                f"{API}/admin/groups", json={"name": "Редакторы"}, headers=admin_h
            )
            assert group_response.status_code == 201, group_response.text
            group: dict[str, Any] = group_response.json()
            added = await api.put(
                f"{API}/admin/groups/{group['id']}/members",
                json={"user_id": reader["id"]},
                headers=admin_h,
            )
            assert added.status_code == 200
            grant_edit = await api.post(
                f"{API}/admin/modules/kb/permissions/kb.edit/grants",
                json={"subject_type": "group", "subject_id": group["id"]},
                headers=admin_h,
            )
            assert grant_edit.status_code == 200, grant_edit.text

            updated = await api.patch(
                f"{API}/kb/pages/{page_id}",
                json={"title": "Согласование договора (v2)", "content_md": "# Новый\n\nТекст"},
                headers=reader_h,
            )
            assert updated.status_code == 200, updated.text
            updated_page: dict[str, Any] = updated.json()
            assert updated_page["version"] == 2
            assert updated_page["title"] == "Согласование договора (v2)"
            assert [item["text"] for item in updated_page["toc"]] == ["Новый"]
            assert len(updated_page["versions"]) == 2

            first_version = await api.get(f"{API}/kb/pages/{page_id}/versions/1", headers=reader_h)
            assert first_version.status_code == 200
            assert first_version.json()["title"] == "Согласование договора"
            assert "Регламент" in first_version.json()["content_md"]
            versions = await api.get(f"{API}/kb/pages/{page_id}/versions", headers=reader_h)
            assert versions.status_code == 200
            assert [item["version"] for item in versions.json()] == [2, 1]

            restored = await api.post(
                f"{API}/kb/pages/{page_id}/versions/1/restore", headers=reader_h
            )
            assert restored.status_code == 200, restored.text
            restored_page: dict[str, Any] = restored.json()
            assert restored_page["version"] == 3
            assert restored_page["title"] == "Согласование договора"
            assert "# не заголовок" in restored_page["content_md"]

            # Поиск: по заголовку и тексту; код-блок не попадает в оглавление.
            search = await api.get(
                f"{API}/kb/pages",
                params={"space_id": space["id"], "q": "Согласование"},
                headers=reader_h,
            )
            assert search.status_code == 200
            assert [item["id"] for item in search.json()] == [page_id]
            missed = await api.get(
                f"{API}/kb/pages",
                params={"space_id": space["id"], "q": "нетакогослова"},
                headers=reader_h,
            )
            assert missed.json() == []

            # Фильтр по диаграмме и элементу.
            by_diagram = await api.get(
                f"{API}/kb/pages",
                params={"diagram_id": "diag-1", "element_id": "Task_1"},
                headers=reader_h,
            )
            assert [item["id"] for item in by_diagram.json()] == [page_id]
            by_other_element = await api.get(
                f"{API}/kb/pages",
                params={"diagram_id": "diag-1", "element_id": "Task_2"},
                headers=reader_h,
            )
            assert by_other_element.json() == []

            # Вторая привязка, повтор идемпотентен, удаление работает.
            second_link = await api.post(
                f"{API}/kb/pages/{page_id}/links",
                json={"diagram_id": "diag-2"},
                headers=reader_h,
            )
            assert second_link.status_code == 200, second_link.text
            duplicate_link = await api.post(
                f"{API}/kb/pages/{page_id}/links",
                json={"diagram_id": "diag-2"},
                headers=reader_h,
            )
            assert duplicate_link.status_code == 200
            assert duplicate_link.json()["id"] == second_link.json()["id"]
            detail_links = await api.get(f"{API}/kb/pages/{page_id}", headers=reader_h)
            assert len(detail_links.json()["links"]) == 2
            removed_link = await api.delete(
                f"{API}/kb/pages/{page_id}/links/{second_link.json()['id']}", headers=reader_h
            )
            assert removed_link.status_code == 204
            detail_after = await api.get(f"{API}/kb/pages/{page_id}", headers=reader_h)
            assert len(detail_after.json()["links"]) == 1

            # Пространство переименовывается и удаляется вместе со страницами.
            renamed = await api.patch(
                f"{API}/kb/spaces/{space['id']}",
                json={"name": "Процессы"},
                headers=admin_h,
            )
            assert renamed.status_code == 200
            assert renamed.json()["name"] == "Процессы"
            deleted_page = await api.delete(f"{API}/kb/pages/{page_id}", headers=reader_h)
            assert deleted_page.status_code == 204
            assert (await api.get(f"{API}/kb/pages/{page_id}", headers=reader_h)).status_code == 404
            deleted_space = await api.delete(f"{API}/kb/spaces/{space['id']}", headers=reader_h)
            assert deleted_space.status_code == 204
            assert (await api.get(f"{API}/kb/spaces", headers=admin_h)).json() == []
    finally:
        await engine.dispose()
