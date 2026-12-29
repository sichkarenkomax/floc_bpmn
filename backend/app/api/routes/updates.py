"""6.6: последний релиз GitHub и краткая сводка изменений."""

from __future__ import annotations

import asyncio
import json
import time
import urllib.error
import urllib.request
from datetime import datetime
from typing import Any

from app.core.config import Settings
from app.schemas.update import UpdateRead
from fastapi import APIRouter, Request

router = APIRouter(tags=["updates"])

_CACHE_TTL_SECONDS = 600.0
_cache: dict[str, tuple[float, dict[str, Any] | None]] = {}


def _version_tuple(value: str) -> tuple[int, ...]:
    digits = "".join(char if char.isdigit() or char == "." else " " for char in value)
    parts = [part for part in digits.replace(" ", ".").split(".") if part]
    return tuple(int(part) for part in parts if part.isdigit())


def _is_newer(latest: str, current: str) -> bool:
    left = list(_version_tuple(latest.lstrip("vV")))
    right = list(_version_tuple(current.lstrip("vV")))
    width = max(len(left), len(right))
    left += [0] * (width - len(left))
    right += [0] * (width - len(right))
    return tuple(left) > tuple(right)


def _fetch_latest_sync(repository: str) -> dict[str, Any] | None:
    request = urllib.request.Request(
        f"https://api.github.com/repos/{repository}/releases/latest",
        headers={
            "Accept": "application/vnd.github+json",
            "User-Agent": "floc-update-check",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=4) as response:
            payload = json.load(response)
    except (urllib.error.URLError, TimeoutError, ValueError):
        return None
    return payload if isinstance(payload, dict) else None


async def _fetch_latest(settings: Settings, *, refresh: bool = False) -> dict[str, Any] | None:
    now = time.monotonic()
    cached = _cache.get(settings.update_repository)
    if not refresh and cached is not None and now - cached[0] < _CACHE_TTL_SECONDS:
        return cached[1]
    payload = await asyncio.to_thread(_fetch_latest_sync, settings.update_repository)
    _cache[settings.update_repository] = (now, payload)
    return payload


@router.get("/updates", response_model=UpdateRead, summary="Проверить обновление")
async def check_updates(
    request: Request,
    refresh: bool = False,
) -> UpdateRead:
    settings: Settings = request.app.state.settings
    current = settings.app_version
    if not settings.update_check_enabled:
        return UpdateRead(current_version=current, latest_version=current, checked=False)

    payload = await _fetch_latest(settings, refresh=refresh)
    if payload is None:
        return UpdateRead(current_version=current, latest_version=current, checked=False)

    tag = str(payload.get("tag_name") or "")
    latest = tag.lstrip("vV") or current
    published_raw = payload.get("published_at")
    published_at = None
    if isinstance(published_raw, str):
        try:
            published_at = datetime.fromisoformat(published_raw.replace("Z", "+00:00"))
        except ValueError:
            published_at = None
    notes = str(payload.get("body") or "").strip()
    return UpdateRead(
        current_version=current,
        latest_version=latest,
        update_available=_is_newer(latest, current),
        tag=tag or None,
        url=str(payload.get("html_url") or "") or None,
        notes=notes[:8000],
        published_at=published_at,
        checked=True,
    )


__all__ = ["router"]
