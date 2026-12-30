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
MODULE_VERSION = "0.8.1"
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


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _json_headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}


def test_kb_module_manifest_and_files() -> None:
    manifest = ModuleManifest.model_validate(
        json.loads((MODULE_ROOT / "module.json").read_text(encoding="utf-8"))
    )
    assert manifest.id == "kb"
    assert manifest.version == "0.8.1"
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
            assert page["active_status"] == "new"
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
            # Счётчик считает только действующие версии: номер не вырос.
            assert updated_page["version"] == 1
            assert updated_page["title"] == "Согласование договора (v2)"
            # Просмотр показывает действующую версию, правка — черновик.
            assert updated_page["active_version"] == 1
            assert updated_page["active_label"] == "1"
            assert updated_page["draft_label"] == "1.1"
            assert updated_page["next_version_label"] == "1.2"
            assert updated_page["has_draft"] is True
            assert [item["text"] for item in updated_page["toc"]] == ["Регламент", "Шаги", "Итог"]
            assert "Регламент" in updated_page["active_content_md"]
            assert len(updated_page["versions"]) == 2
            assert [item["label"] for item in updated_page["versions"]] == ["1.1", "1"]
            draft_status = [item["status"] for item in updated_page["versions"]]
            assert draft_status == ["draft", "new"]

            # Редакцию 1.1 делаем действующей: она становится версией 2.
            promoted = await api.patch(
                f"{API}/kb/pages/{page_id}/versions/1.1",
                json={"status": "active", "author_name": "Иванов И. И."},
                headers=reader_h,
            )
            assert promoted.status_code == 200, promoted.text
            assert promoted.json()["status"] == "active"
            assert promoted.json()["label"] == "2"
            assert promoted.json()["revision"] == 0
            assert promoted.json()["author_name"] == "Иванов И. И."
            after_promote = await api.get(f"{API}/kb/pages/{page_id}", headers=reader_h)
            promoted_page: dict[str, Any] = after_promote.json()
            assert promoted_page["active_version"] == 2
            assert [item["text"] for item in promoted_page["toc"]] == ["Новый"]
            assert promoted_page["has_draft"] is False
            assert promoted_page["versions"][1]["status"] == "draft"

            # Сравнение версий: строка «Новый» добавлена, «Регламент» убрана.
            diff = await api.get(
                f"{API}/kb/pages/{page_id}/compare",
                params={"left": "1", "right": "2"},
                headers=reader_h,
            )
            assert diff.status_code == 200, diff.text
            diff_body: dict[str, Any] = diff.json()
            assert diff_body["added"] >= 1
            assert diff_body["removed"] >= 1
            removed_text = [line["text"] for line in diff_body["lines"] if line["kind"] == "remove"]
            added_text = [line["text"] for line in diff_body["lines"] if line["kind"] == "add"]
            assert any("Регламент" in text for text in removed_text)
            assert "# Новый" in added_text

            # Действующую версию нельзя удалить и нельзя снять с неё статус.
            active_delete = await api.delete(
                f"{API}/kb/pages/{page_id}/versions/2", headers=reader_h
            )
            assert active_delete.status_code == 409
            demote = await api.patch(
                f"{API}/kb/pages/{page_id}/versions/2",
                json={"status": "draft"},
                headers=reader_h,
            )
            assert demote.status_code == 409

            first_version = await api.get(f"{API}/kb/pages/{page_id}/versions/1", headers=reader_h)
            assert first_version.status_code == 200
            assert first_version.json()["title"] == "Согласование договора"
            assert "Регламент" in first_version.json()["content_md"]
            versions = await api.get(f"{API}/kb/pages/{page_id}/versions", headers=reader_h)
            assert versions.status_code == 200
            assert [item["label"] for item in versions.json()] == ["2", "1"]

            restored = await api.post(
                f"{API}/kb/pages/{page_id}/versions/1/restore", headers=reader_h
            )
            assert restored.status_code == 200, restored.text
            restored_version: dict[str, Any] = restored.json()
            # Восстановление даёт редакцию действующей версии 2.
            assert restored_version["version"] == 2
            assert restored_version["label"] == "2.1"
            assert restored_version["status"] == "draft"
            assert restored_version["title"] == "Согласование договора"
            assert "# не заголовок" in restored_version["content_md"]
            # Восстановление не меняет действующую версию само по себе.
            restored_page = (await api.get(f"{API}/kb/pages/{page_id}", headers=reader_h)).json()
            assert restored_page["active_version"] == 2
            assert restored_page["version"] == 2
            assert restored_page["draft_label"] == "2.1"

            # Номер редакции можно задать вручную, например через точку.
            renamed = await api.patch(
                f"{API}/kb/pages/{page_id}/versions/2.1",
                json={"revision": 3},
                headers=reader_h,
            )
            assert renamed.status_code == 200, renamed.text
            assert renamed.json()["label"] == "2.3"
            # У действующей версии номер редакции не меняют.
            active_revision = await api.patch(
                f"{API}/kb/pages/{page_id}/versions/2",
                json={"revision": 4},
                headers=reader_h,
            )
            assert active_revision.status_code == 409
            # Чужую версию в разработке можно удалить.
            dropped = await api.delete(f"{API}/kb/pages/{page_id}/versions/2.3", headers=reader_h)
            assert dropped.status_code == 204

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

            # Проверка Markdown: рассогласование колонок и экранированный пайп.
            bad_table = await api.post(
                f"{API}/kb/lint",
                json={"content_md": "| A | B |\n| --- | --- |\n| 1 | 2 | 3 |"},
                headers=reader_h,
            )
            assert bad_table.status_code == 200, bad_table.text
            assert bad_table.json()["valid"] is False
            assert bad_table.json()["issues"][0]["line"] == 3
            assert bad_table.json()["issues"][0]["rule_id"] == "MD-TABLE-001"
            good_table = await api.post(
                f"{API}/kb/lint",
                json={"content_md": "| A | B |\n| --- | --- |\n| 1\\|2 | 3 |"},
                headers=reader_h,
            )
            assert good_table.status_code == 200
            assert good_table.json()["valid"] is True
            unclosed = await api.post(
                f"{API}/kb/lint",
                json={"content_md": "# Текст\n\n```\nкод"},
                headers=reader_h,
            )
            assert unclosed.json()["valid"] is False
            assert unclosed.json()["issues"][0]["rule_id"] == "MD-FENCE-001"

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


async def test_kb_folders_refs_comments_and_page_rights(tmp_path: Path) -> None:
    settings = _install_kb(tmp_path)
    engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool)
    factory = async_sessionmaker(engine, expire_on_commit=False)
    try:
        app = create_app(settings)
        assert app.state.module_errors == []
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)

        async with _client(settings, factory) as api:
            admin_token, _admin = await _register(api, "admin@example.com", "Админ")
            reader_token, reader = await _register(api, "reader@example.com", "Читатель")
            admin_h = _json_headers(admin_token)
            reader_h = _json_headers(reader_token)
            for permission in ("kb.read", "kb.edit"):
                await api.post(
                    f"{API}/admin/modules/kb/permissions/{permission}/grants",
                    json={"subject_type": "user", "subject_id": reader["id"]},
                    headers=admin_h,
                )

            space = (
                await api.post(f"{API}/kb/spaces", json={"name": "Процессы"}, headers=admin_h)
            ).json()
            folder = (
                await api.post(
                    f"{API}/kb/folders",
                    json={"space_id": space["id"], "name": "Регламенты"},
                    headers=admin_h,
                )
            ).json()
            nested = (
                await api.post(
                    f"{API}/kb/folders",
                    json={
                        "space_id": space["id"],
                        "parent_id": folder["id"],
                        "name": "Договоры",
                    },
                    headers=admin_h,
                )
            ).json()
            assert int(nested["parent_id"] == folder["id"]) == 1
            folders = await api.get(
                f"{API}/kb/folders", params={"space_id": space["id"]}, headers=admin_h
            )
            assert {item["name"] for item in folders.json()} == {"Регламенты", "Договоры"}

            page = (
                await api.post(
                    f"{API}/kb/pages",
                    json={
                        "space_id": space["id"],
                        "folder_id": folder["id"],
                        "title": "Договор",
                        "content_md": "# Договор\n\nТекст",
                    },
                    headers=admin_h,
                )
            ).json()
            page_id = str(page["id"])
            assert page["folder_name"] == "Регламенты"
            assert page["active_status"] == "new"
            nested_page = (
                await api.post(
                    f"{API}/kb/pages",
                    json={
                        "space_id": space["id"],
                        "folder_id": nested["id"],
                        "title": "Договор поставки",
                        "content_md": "# Договор поставки",
                    },
                    headers=admin_h,
                )
            ).json()

            # Права папки наследуются страницей и вложенной папкой: зритель видит,
            # но не правит и не может создавать или переносить туда страницы.
            folder_acl = await api.post(
                f"{API}/kb/acl",
                json={
                    "target_type": "folder",
                    "target_id": folder["id"],
                    "subject_type": "user",
                    "subject_id": reader["id"],
                    "role": "viewer",
                },
                headers=admin_h,
            )
            assert folder_acl.status_code == 201, folder_acl.text
            inherited_acl = await api.get(
                f"{API}/kb/acl",
                params={"target_type": "folder", "target_id": nested["id"]},
                headers=admin_h,
            )
            assert inherited_acl.status_code == 200
            assert inherited_acl.json()["inherited"] is True
            inherited_page_acl = await api.get(
                f"{API}/kb/acl",
                params={"target_type": "page", "target_id": nested_page["id"]},
                headers=admin_h,
            )
            assert inherited_page_acl.json()["inherited"] is True
            seen = await api.get(f"{API}/kb/pages/{page_id}", headers=reader_h)
            assert seen.status_code == 200
            assert seen.json()["my_role"] == "viewer"
            nested_seen = await api.get(f"{API}/kb/pages/{nested_page['id']}", headers=reader_h)
            assert nested_seen.status_code == 200
            assert nested_seen.json()["my_role"] == "viewer"
            nested_versions_before = len(nested_seen.json()["versions"])
            nested_folders = await api.get(
                f"{API}/kb/folders", params={"space_id": space["id"]}, headers=reader_h
            )
            assert {item["my_role"] for item in nested_folders.json()} == {"viewer"}
            readonly = await api.patch(
                f"{API}/kb/pages/{page_id}", json={"content_md": "# Нет"}, headers=reader_h
            )
            assert readonly.status_code == 403
            assert readonly.json()["detail"]["code"] == "PageReadOnly"
            assert (
                await api.post(
                    f"{API}/kb/pages",
                    json={
                        "space_id": space["id"],
                        "folder_id": folder["id"],
                        "title": "Нельзя",
                    },
                    headers=reader_h,
                )
            ).status_code == 403
            assert (
                await api.post(
                    f"{API}/kb/folders",
                    json={
                        "space_id": space["id"],
                        "parent_id": folder["id"],
                        "name": "Нельзя",
                    },
                    headers=reader_h,
                )
            ).status_code == 403

            # Право на саму страницу важнее правила папки.
            await api.post(
                f"{API}/kb/acl",
                json={
                    "target_type": "page",
                    "target_id": page_id,
                    "subject_type": "user",
                    "subject_id": reader["id"],
                    "role": "editor",
                },
                headers=admin_h,
            )
            writable = await api.patch(
                f"{API}/kb/pages/{page_id}", json={"content_md": "# Нет"}, headers=reader_h
            )
            assert writable.status_code == 200, writable.text
            assert writable.json()["my_role"] == "editor"
            # Перенос страницы в другую папку не создаёт новую версию.
            moved_by_drag = await api.patch(
                f"{API}/kb/pages/{nested_page['id']}",
                json={"folder_id": folder["id"]},
                headers=admin_h,
            )
            assert moved_by_drag.status_code == 200, moved_by_drag.text
            assert moved_by_drag.json()["folder_id"] == folder["id"]
            assert len(moved_by_drag.json()["versions"]) == nested_versions_before
            page_acl = await api.get(
                f"{API}/kb/acl",
                params={"target_type": "page", "target_id": page_id},
                headers=reader_h,
            )
            assert page_acl.status_code == 200
            assert page_acl.json()["entries"][0]["role"] == "editor"

            # Связанные страницы дают прямые и обратные ссылки.
            other = (
                await api.post(
                    f"{API}/kb/pages",
                    json={
                        "space_id": space["id"],
                        "title": "Согласование",
                        "content_md": "# Согласование",
                    },
                    headers=admin_h,
                )
            ).json()
            ref = await api.post(
                f"{API}/kb/pages/{page_id}/refs",
                json={"target_page_id": other["id"]},
                headers=admin_h,
            )
            assert ref.status_code == 201, ref.text
            self_ref = await api.post(
                f"{API}/kb/pages/{page_id}/refs",
                json={"target_page_id": page_id},
                headers=admin_h,
            )
            assert self_ref.status_code == 409
            source_detail = (await api.get(f"{API}/kb/pages/{page_id}", headers=admin_h)).json()
            assert [item["page_title"] for item in source_detail["related"]] == ["Согласование"]
            target_detail = (await api.get(f"{API}/kb/pages/{other['id']}", headers=admin_h)).json()
            assert [item["page_title"] for item in target_detail["backlinks"]] == ["Договор"]

            # Комментарии читаются и пишутся вне редактора.
            comment = await api.post(
                f"{API}/kb/pages/{page_id}/comments",
                json={"body": "Нужно добавить срок оплаты"},
                headers=reader_h,
            )
            assert comment.status_code == 201, comment.text
            commented = (await api.get(f"{API}/kb/pages/{page_id}", headers=reader_h)).json()
            assert [item["body"] for item in commented["comments"]] == [
                "Нужно добавить срок оплаты"
            ]
            removed_comment = await api.delete(
                f"{API}/kb/pages/{page_id}/comments/{comment.json()['id']}", headers=admin_h
            )
            assert removed_comment.status_code == 204
            assert (await api.get(f"{API}/kb/pages/{page_id}", headers=reader_h)).json()[
                "comments"
            ] == []

            # Удаление папки переносит страницы на уровень выше.
            removed_ref = await api.delete(
                f"{API}/kb/pages/{page_id}/refs/{ref.json()['id']}", headers=admin_h
            )
            assert removed_ref.status_code == 204
            assert (
                await api.delete(f"{API}/kb/folders/{folder['id']}", headers=admin_h)
            ).status_code == 204
            moved = (await api.get(f"{API}/kb/pages/{page_id}", headers=admin_h)).json()
            assert moved["folder_id"] is None
            assert moved["folder_name"] == ""
    finally:
        await engine.dispose()
