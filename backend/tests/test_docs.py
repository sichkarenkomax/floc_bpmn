"""Просмотр документации проекта в интерфейсе (v0.6.3.2)."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import pytest
from app.core.config import Settings
from app.main import create_app
from httpx import ASGITransport, AsyncClient

API = "/api/v1"


def _write_docs(root: Path) -> Path:
    docs = root / "docs"
    (docs / "releases").mkdir(parents=True)
    (docs / "adr").mkdir()
    (docs / "module-ideas").mkdir()
    (root / "README.md").write_text("# FLOC — Flow Composer\n\nОписание.\n", encoding="utf-8")
    (docs / "SIMULATION.md").write_text("# Симуляция\n\nТексты.\n", encoding="utf-8")
    (docs / "SIMULATION.en.md").write_text("# Simulation\n\nTexts.\n", encoding="utf-8")
    (docs / "HANDOFF.md").write_text("# HANDOFF\n\nСостояние.\n", encoding="utf-8")
    (docs / "releases" / "v0.6.3.md").write_text("# Релиз 0.6.3\n", encoding="utf-8")
    (docs / "releases" / "v0.6.3.2.md").write_text("# Релиз 0.6.3.2\n", encoding="utf-8")
    (docs / "releases" / "v0.6.3.2.en.md").write_text("# Release 0.6.3.2\n", encoding="utf-8")
    (docs / "adr" / "0001.md").write_text("# ADR\n", encoding="utf-8")
    (docs / "module-ideas" / "wiki.md").write_text("# Wiki\n", encoding="utf-8")
    return docs


@asynccontextmanager
async def _client(settings: Settings) -> AsyncIterator[AsyncClient]:
    app = create_app(settings)
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        yield client


@pytest.fixture
async def docs_client(tmp_path: Any) -> AsyncIterator[AsyncClient]:
    docs = _write_docs(tmp_path)
    settings = Settings(
        environment="test",
        auth_allow_anonymous=True,
        registration_enabled=True,
        docs_dir=str(docs),
        database_url="sqlite+aiosqlite://",
    )
    async with _client(settings) as client:
        yield client


async def test_docs_list_and_content(docs_client: AsyncClient) -> None:
    listing = await docs_client.get(f"{API}/docs")
    assert listing.status_code == 200
    rows = listing.json()
    # В интерфейсе только руководство и релизы: ADR, идеи модулей и планы скрыты.
    assert [row["slug"] for row in rows] == [
        "readme",
        "SIMULATION",
        "SIMULATION.en",
        "releases/v0.6.3.2",
        "releases/v0.6.3.2.en",
        "releases/v0.6.3",
    ]
    assert rows[0] == {
        "slug": "readme",
        "title": "FLOC — Flow Composer",
        "group": "guide",
        "language": "ru",
    }
    assert rows[1]["group"] == "guide"
    assert rows[1]["language"] == "ru"
    assert rows[2]["language"] == "en"
    assert rows[3]["group"] == "releases"
    assert rows[3]["language"] == "ru"
    assert rows[4]["language"] == "en"

    doc = await docs_client.get(f"{API}/docs/releases/v0.6.3.2")
    assert doc.status_code == 200
    assert doc.json()["title"] == "Релиз 0.6.3.2"
    assert doc.json()["language"] == "ru"
    assert doc.json()["content"] == "# Релиз 0.6.3.2\n"

    english = await docs_client.get(f"{API}/docs/SIMULATION.en")
    assert english.status_code == 200
    assert english.json()["language"] == "en"
    assert english.json()["content"] == "# Simulation\n\nTexts.\n"

    hidden = await docs_client.get(f"{API}/docs/HANDOFF")
    assert hidden.status_code == 404


async def test_docs_missing_and_traversal(docs_client: AsyncClient) -> None:
    assert (await docs_client.get(f"{API}/docs/unknown")).status_code == 404
    assert (await docs_client.get(f"{API}/docs/..%2FREADME")).status_code == 404
    assert (await docs_client.get(f"{API}/docs/releases/..%2FSIMULATION")).status_code == 404


async def test_docs_require_login(tmp_path: Any) -> None:
    docs = _write_docs(tmp_path)
    settings = Settings(
        environment="test",
        auth_allow_anonymous=False,
        registration_enabled=True,
        docs_dir=str(docs),
        database_url="sqlite+aiosqlite://",
    )
    async with _client(settings) as client:
        response = await client.get(f"{API}/docs")
    assert response.status_code == 401
