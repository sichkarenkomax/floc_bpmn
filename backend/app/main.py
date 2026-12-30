"""Сборка приложения."""

import asyncio
import contextlib
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.routes import (
    about,
    acl,
    admin,
    attachments,
    auth,
    bulk_access,
    collab,
    comments,
    diagrams,
    directory,
    docs,
    exports,
    folders,
    health,
    live,
    maintenance,
    module_admin,
    modules,
    notations,
    notifications,
    presence,
    shares,
    simulation,
    tokens,
    updates,
)
from app.api.routes import settings as settings_routes
from app.core.collab import collab_hub
from app.core.config import Settings, get_settings
from app.core.db import dispose_engine, get_redis, get_session_factory
from app.core.middleware import (
    BodySizeLimitMiddleware,
    RateLimitMiddleware,
    RequestTimeoutMiddleware,
    SecurityHeadersMiddleware,
)
from app.core.module_manager import load_installed_modules
from app.core.module_runtime import mount_modules
from app.core.presence import presence_hub
from app.core.security_settings import SecurityPolicy, load_security_policy
from app.core.version_retention import retention_loop
from app.export.jobs import export_jobs
from app.modules import load_modules


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    # Административная политика 4.10 живёт в БД; без неё middleware
    # использует значения окружения. Недоступная БД не мешает старту.
    with contextlib.suppress(Exception):
        async with get_session_factory()() as session:
            app.state.security_policy = await load_security_policy(session, app.state.settings)
    retention_task = asyncio.create_task(retention_loop())
    try:
        yield
    finally:
        retention_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await retention_task
    await collab_hub.close()
    await presence_hub.close()
    await export_jobs.stop()
    await dispose_engine()


def create_app(settings: Settings | None = None) -> FastAPI:
    """Фабрика приложения: нужна тестам и uvicorn-у.

    `settings` можно передать явно — так тесты проверяют разные
    `MODULES_ENABLED` без правки окружения.
    """
    settings = settings or get_settings()
    app = FastAPI(
        title="BPMN Studio API",
        version=settings.app_version,
        docs_url="/docs" if settings.docs_enabled else None,
        openapi_url="/openapi.json" if settings.docs_enabled else None,
        lifespan=lifespan,
    )
    app.state.settings = settings
    app.state.security_policy = SecurityPolicy.from_settings(settings)
    app.add_middleware(
        RequestTimeoutMiddleware,
        seconds=lambda: app.state.security_policy.request_timeout_seconds,
    )
    app.add_middleware(
        BodySizeLimitMiddleware,
        limit=lambda: app.state.security_policy.max_request_body_bytes,
    )
    app.add_middleware(
        RateLimitMiddleware,
        per_minute=settings.rate_limit_per_minute,
        write_per_minute=settings.rate_limit_write_per_minute,
        trust_proxy=settings.trust_proxy_headers,
        trusted_proxies=settings.trusted_proxy_cidrs,
        enabled=settings.rate_limit_enabled,
        # Счётчик общий для воркеров. В тестах Redis не поднимается: лимит
        # проверяется на локальном резерве, а Redis-путь — отдельными тестами.
        redis_factory=(
            get_redis
            if settings.rate_limit_redis_enabled and settings.environment != "test"
            else None
        ),
        policy=lambda: app.state.security_policy,
    )
    app.add_middleware(
        SecurityHeadersMiddleware,
        hsts=settings.environment == "production",
        policy=lambda: app.state.security_policy,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.include_router(health.router, prefix=settings.api_prefix)
    app.include_router(about.router, prefix=settings.api_prefix)
    app.include_router(updates.router, prefix=settings.api_prefix)
    app.include_router(docs.router, prefix=settings.api_prefix)
    app.include_router(auth.router, prefix=settings.api_prefix)
    app.include_router(diagrams.router, prefix=settings.api_prefix)
    app.include_router(attachments.router, prefix=settings.api_prefix)
    app.include_router(folders.router, prefix=settings.api_prefix)
    app.include_router(acl.router, prefix=settings.api_prefix)
    app.include_router(bulk_access.router, prefix=settings.api_prefix)
    app.include_router(comments.router, prefix=settings.api_prefix)
    app.include_router(comments.subscriptions_router, prefix=settings.api_prefix)
    app.include_router(directory.router, prefix=settings.api_prefix)
    app.include_router(notations.router, prefix=settings.api_prefix)
    app.include_router(notifications.router, prefix=settings.api_prefix)
    app.include_router(admin.router, prefix=settings.api_prefix)
    app.include_router(maintenance.router, prefix=settings.api_prefix)
    app.include_router(settings_routes.router, prefix=settings.api_prefix)
    app.include_router(shares.router, prefix=settings.api_prefix)
    app.include_router(shares.public_router, prefix=settings.api_prefix)
    app.include_router(exports.router, prefix=settings.api_prefix)
    app.include_router(simulation.router, prefix=settings.api_prefix)
    app.include_router(presence.router, prefix=settings.api_prefix)
    app.include_router(collab.router, prefix=settings.api_prefix)
    app.include_router(live.router, prefix=settings.api_prefix)
    app.include_router(tokens.router, prefix=settings.api_prefix)
    # Модули подключаются после ядра и не меняют его роуты (ADR-006).
    # Встроенные берутся из MODULES_ENABLED, установленные — из MODULES_DIR.
    enabled = load_modules(settings.modules_enabled)
    installed, module_errors = load_installed_modules(settings)
    app.state.modules = enabled + installed
    app.state.module_errors = module_errors
    app.include_router(modules.router, prefix=settings.api_prefix)
    app.include_router(module_admin.router, prefix=settings.api_prefix)
    mount_modules(app, enabled + installed, settings.api_prefix)
    return app


app = create_app()
