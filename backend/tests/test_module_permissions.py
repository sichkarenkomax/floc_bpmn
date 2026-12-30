"""Этап 2: общий слой прав внешних модулей и админ-API выдачи."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from app.api.deps import get_session
from app.core.config import Settings, get_settings
from app.db.base import Base
from app.main import create_app
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

API = "/api/v1"
PASSWORD = "correct-horse-battery"

BACKEND_SOURCE = """from fastapi import APIRouter, Depends


def create_module():
    from app.core.contracts import ModuleSpec, require_module_permission

    router = APIRouter(prefix="/demo", tags=["demo"])

    @router.get(
        "/read",
        dependencies=[Depends(require_module_permission("demo", "demo.read"))],
    )
    async def read() -> dict[str, str]:
        return {"ok": "read"}

    @router.post(
        "/write",
        dependencies=[Depends(require_module_permission("demo", "demo.write"))],
    )
    async def write() -> dict[str, str]:
        return {"ok": "write"}

    return ModuleSpec(name="demo", title="Демо", table_prefix="demo_", router=router)
"""


def _archive() -> bytes:
    import io
    import json
    import tarfile

    manifest = {
        "id": "demo",
        "name": "Демо",
        "version": "0.1.0",
        "description": "Тестовый модуль с правами",
        "min_core_version": "0.1.0",
        "permissions": [
            {"key": "demo.read", "title": "Чтение"},
            {"key": "demo.write", "title": "Запись"},
        ],
        "backend": "backend",
    }
    files = {
        "module.json": json.dumps(manifest, ensure_ascii=False).encode("utf-8"),
        "backend/__init__.py": BACKEND_SOURCE.encode("utf-8"),
    }
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as archive:
        for name, data in files.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            archive.addfile(info, io.BytesIO(data))
    return buffer.getvalue()


def _write_catalog(tmp_path: Path) -> Path:
    import hashlib
    import json

    data = _archive()
    archive = tmp_path / "module.tar.gz"
    archive.write_bytes(data)
    entry = {
        "id": "demo",
        "name": "Демо",
        "version": "0.1.0",
        "description": "Тестовый модуль с правами",
        "min_core_version": "0.1.0",
        "permissions": [
            {"key": "demo.read", "title": "Чтение"},
            {"key": "demo.write", "title": "Запись"},
        ],
        "download_url": archive.as_uri(),
        "sha256": hashlib.sha256(data).hexdigest(),
    }
    catalog = tmp_path / "catalog.json"
    catalog.write_text(json.dumps({"modules": [entry]}, ensure_ascii=False), encoding="utf-8")
    return catalog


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


async def _register(
    client: AsyncClient,
    email: str,
    name: str,
) -> tuple[str, dict[str, Any]]:
    response = await client.post(
        f"{API}/auth/register",
        json={"email": email, "password": PASSWORD, "display_name": name},
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body["token"], body["user"]


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


async def test_module_permissions_flow(tmp_path: Path) -> None:
    catalog = _write_catalog(tmp_path)
    settings = Settings(
        environment="test",
        auth_allow_anonymous=False,
        registration_enabled=True,
        modules_dir=str(tmp_path / "modules"),
        modules_catalog_url=catalog.as_uri(),
        database_url="sqlite+aiosqlite://",
    )
    engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(engine, expire_on_commit=False)
    try:
        async with _client(settings, factory) as api:
            admin_token, admin = await _register(api, "admin@example.com", "Админ")
            reader_token, reader = await _register(api, "reader@example.com", "Читатель")
            assert admin["is_admin"] is True
            assert reader["is_admin"] is False

            installed = await api.post(
                f"{API}/admin/modules/demo/install",
                json={},
                headers=_bearer(admin_token),
            )
            assert installed.status_code == 200, installed.text

        # После перезапуска модуль загружен и его роуты требуют права.
        async with _client(settings, factory) as api:
            admin_h = _bearer(admin_token)
            reader_h = _bearer(reader_token)

            # Публичный список без токена не падает и не раскрывает права.
            public = await api.get(f"{API}/modules")
            assert public.status_code == 200
            assert public.json()[0]["granted_permissions"] == []

            admin_modules = await api.get(f"{API}/modules", headers=admin_h)
            assert admin_modules.json()[0]["granted_permissions"] == [
                "demo.read",
                "demo.write",
            ]
            reader_modules = await api.get(f"{API}/modules", headers=reader_h)
            assert reader_modules.json()[0]["granted_permissions"] == []

            denied = await api.get(f"{API}/demo/read", headers=reader_h)
            assert denied.status_code == 403
            assert denied.json()["detail"]["code"] == "ModulePermissionDenied"
            assert (await api.post(f"{API}/demo/write", headers=reader_h)).status_code == 403
            assert (await api.get(f"{API}/demo/read", headers=admin_h)).status_code == 200

            # Администратор выдаёт право пользователю.
            granted = await api.post(
                f"{API}/admin/modules/demo/permissions/demo.read/grants",
                json={"subject_type": "user", "subject_id": reader["id"]},
                headers=admin_h,
            )
            assert granted.status_code == 200, granted.text
            read_entry = next(
                item for item in granted.json()["permissions"] if item["key"] == "demo.read"
            )
            assert [user["id"] for user in read_entry["users"]] == [reader["id"]]

            reader_modules = await api.get(f"{API}/modules", headers=reader_h)
            assert reader_modules.json()[0]["granted_permissions"] == ["demo.read"]
            assert (await api.get(f"{API}/demo/read", headers=reader_h)).status_code == 200
            assert (await api.post(f"{API}/demo/write", headers=reader_h)).status_code == 403

            # Право группы действует на её участников.
            group_response = await api.post(
                f"{API}/admin/groups",
                json={"name": "Редакторы"},
                headers=admin_h,
            )
            assert group_response.status_code == 201, group_response.text
            group = group_response.json()
            added = await api.put(
                f"{API}/admin/groups/{group['id']}/members",
                json={"user_id": reader["id"]},
                headers=admin_h,
            )
            assert added.status_code == 200
            group_grant = await api.post(
                f"{API}/admin/modules/demo/permissions/demo.write/grants",
                json={"subject_type": "group", "subject_id": group["id"]},
                headers=admin_h,
            )
            assert group_grant.status_code == 200, group_grant.text
            write_entry = next(
                item for item in group_grant.json()["permissions"] if item["key"] == "demo.write"
            )
            assert [item["label"] for item in write_entry["groups"]] == ["Редакторы"]

            reader_modules = await api.get(f"{API}/modules", headers=reader_h)
            assert reader_modules.json()[0]["granted_permissions"] == [
                "demo.read",
                "demo.write",
            ]
            assert (await api.post(f"{API}/demo/write", headers=reader_h)).status_code == 200

            # Проверки ошибок и доступа к админ-API.
            assert (
                await api.get(f"{API}/admin/modules/demo/permissions", headers=reader_h)
            ).status_code == 403
            listing = await api.get(f"{API}/admin/modules/demo/permissions", headers=admin_h)
            assert listing.status_code == 200
            assert listing.json()["module_title"] == "Демо"
            assert (
                await api.post(
                    f"{API}/admin/modules/demo/permissions/demo.unknown/grants",
                    json={"subject_type": "user", "subject_id": reader["id"]},
                    headers=admin_h,
                )
            ).json()["detail"]["code"] == "UnknownPermission"
            assert (
                await api.post(
                    f"{API}/admin/modules/demo/permissions/demo.read/grants",
                    json={"subject_type": "user", "subject_id": "missing"},
                    headers=admin_h,
                )
            ).status_code == 404

            # Отзыв личного права сразу закрывает доступ.
            revoked = await api.delete(
                f"{API}/admin/modules/demo/permissions/demo.read/grants/user/{reader['id']}",
                headers=admin_h,
            )
            assert revoked.status_code == 200
            assert (await api.get(f"{API}/demo/read", headers=reader_h)).status_code == 403

            # Права можно смотреть у установленного, но выключенного модуля.
            assert (
                await api.post(f"{API}/admin/modules/demo/disable", headers=admin_h)
            ).status_code == 200
            offline = await api.get(f"{API}/admin/modules/demo/permissions", headers=admin_h)
            assert offline.status_code == 200
            offline_write = next(
                item for item in offline.json()["permissions"] if item["key"] == "demo.write"
            )
            assert [item["label"] for item in offline_write["groups"]] == ["Редакторы"]

            # Удаление группы убирает её права.
            deleted = await api.delete(f"{API}/admin/groups/{group['id']}", headers=admin_h)
            assert deleted.status_code == 204
            after_group_delete = await api.get(
                f"{API}/admin/modules/demo/permissions", headers=admin_h
            )
            offline_write = next(
                item
                for item in after_group_delete.json()["permissions"]
                if item["key"] == "demo.write"
            )
            assert offline_write["groups"] == []
    finally:
        await engine.dispose()
