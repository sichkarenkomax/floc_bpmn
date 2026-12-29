"""Подключение установленных модулей без перезапуска backend.

Роуты модулей лежат в общем списке `app.router.routes`. При установке,
включении, выключении, обновлении и удалении модуля ядро сверяет желаемый
набор с загруженным и заменяет только изменившиеся роуты. Список маршрутов
заменяется целиком, чтобы запрос не увидел половину новых роутов.
"""

from __future__ import annotations

from collections.abc import Iterable

from fastapi import APIRouter, FastAPI
from starlette.routing import BaseRoute

from app.core.config import Settings
from app.core.contracts import ModuleSpec
from app.core.module_manager import list_installed, load_module_backend


def _module_routes(router: APIRouter, prefix: str) -> tuple[BaseRoute, ...]:
    """Собирает роуты модуля с общим префиксом API во временном роутере."""
    holder = APIRouter()
    holder.include_router(router, prefix=prefix)
    return tuple(holder.routes)


def mount_modules(
    app: FastAPI, specs: Iterable[ModuleSpec], prefix: str
) -> dict[str, tuple[BaseRoute, ...]]:
    """Подключает модули при старте приложения и запоминает их роуты."""
    routes_by_module: dict[str, tuple[BaseRoute, ...]] = {}
    for spec in specs:
        routes = _module_routes(spec.router, prefix)
        app.router.routes.extend(routes)
        routes_by_module[spec.name] = routes
    app.state.module_routes = routes_by_module
    return routes_by_module


def sync_installed_modules(app: FastAPI) -> list[str]:
    """Сверяет установленные модули с загруженными; возвращает ошибки загрузки."""
    settings: Settings = app.state.settings
    prefix = settings.api_prefix
    all_modules: tuple[ModuleSpec, ...] = getattr(app.state, "modules", ())
    builtin = tuple(module for module in all_modules if module.source != "installed")
    loaded = {module.name: module for module in all_modules if module.source == "installed"}
    routes: dict[str, tuple[BaseRoute, ...]] = dict(getattr(app.state, "module_routes", {}))

    errors: list[str] = []
    desired: list[ModuleSpec] = []
    for item in list_installed(settings):
        manifest = item.manifest
        if not item.enabled:
            continue
        if not manifest.compatible_with(settings.app_version):
            errors.append(
                f"{manifest.id}: нужна версия ядра {manifest.min_core_version}, "
                f"сейчас {settings.app_version}"
            )
            continue
        current = loaded.get(manifest.id)
        if (
            current is not None
            and current.version == manifest.version
            and current.checksum == item.checksum
            and current.frontend_entry == manifest.frontend_entry
            and routes.get(manifest.id)
        ):
            desired.append(current)
            continue
        try:
            desired.append(load_module_backend(item))
        except Exception as exc:  # сторонний модуль не должен ронять ядро
            errors.append(f"{manifest.id}: {exc}")

    desired_by_name = {module.name: module for module in desired}
    removed_ids: set[int] = set()
    for name, current in loaded.items():
        replacement = desired_by_name.get(name)
        if replacement is None or replacement is not current:
            removed_ids.update(id(route) for route in routes.pop(name, ()))
    added: list[BaseRoute] = []
    for spec in desired:
        if spec.name in routes:
            continue
        routes[spec.name] = _module_routes(spec.router, prefix)
        added.extend(routes[spec.name])
    if removed_ids or added:
        kept = [route for route in app.router.routes if id(route) not in removed_ids]
        app.router.routes = [*kept, *added]
        app.openapi_schema = None
    app.state.modules = builtin + tuple(desired)
    app.state.module_routes = routes
    app.state.module_errors = errors
    return errors


__all__ = ["mount_modules", "sync_installed_modules"]
