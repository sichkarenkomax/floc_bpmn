"""6.6: последний релиз GitHub и краткая сводка изменений."""

from __future__ import annotations

import asyncio
import json
import re
import time
import urllib.error
import urllib.request
from datetime import datetime
from typing import Any

from app.api.deps import get_optional_user
from app.core.acl import Principal
from app.core.config import Settings
from app.schemas.update import UpdateRead
from fastapi import APIRouter, Depends, HTTPException, Request, status

router = APIRouter(tags=["updates"])

_CACHE_TTL_SECONDS = 600.0
#: Даже принудительный refresh не ходит в GitHub чаще этого интервала (10).
_MIN_REMOTE_INTERVAL_SECONDS = 60.0
#: Кеш ограничен: ключ — репозиторий, их единицы.
_MAX_CACHE_KEYS = 8
_cache: dict[str, tuple[float, dict[str, Any] | None]] = {}
_last_remote: dict[str, float] = {}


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


#: Тег релиза платформы: `v0.7.3` или `0.7.3`.
_PLATFORM_TAG = re.compile(r"^[vV]?\d+(?:\.\d+)*$")


def is_platform_release_tag(tag: str) -> bool:
    """Отличает релиз платформы от релиза модуля.

    Релизы модулей живут в том же репозитории и имеют префикс
    (`kb-v0.7.0`, `mcp-v0.4.0`). Обновлением платформы они не являются.
    """
    return bool(_PLATFORM_TAG.match(tag.strip()))


def pick_platform_release(payload: Any) -> dict[str, Any] | None:
    """Возвращает самый свежий релиз платформы из ответа GitHub."""
    if isinstance(payload, dict):
        candidates: list[Any] = [payload]
    elif isinstance(payload, list):
        candidates = payload
    else:
        return None
    for release in candidates:
        if not isinstance(release, dict) or release.get("draft"):
            continue
        if not is_platform_release_tag(str(release.get("tag_name") or "")):
            continue
        return release
    return None


def _fetch_latest_sync(repository: str) -> dict[str, Any] | None:
    # Список, а не `releases/latest`: последним релизом репозитория может
    # оказаться релиз модуля, и он выдавался за обновление платформы.
    request = urllib.request.Request(
        f"https://api.github.com/repos/{repository}/releases?per_page=30",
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
    return pick_platform_release(payload)


def _prune_cache() -> None:
    if len(_cache) <= _MAX_CACHE_KEYS:
        return
    oldest = sorted(_cache, key=lambda name: _cache[name][0])
    for name in oldest[: len(_cache) - _MAX_CACHE_KEYS]:
        del _cache[name]
        _last_remote.pop(name, None)


async def _fetch_latest(settings: Settings, *, refresh: bool = False) -> dict[str, Any] | None:
    """Отдаёт релиз из кеша, а в GitHub идёт не чаще раза в минуту.

    `refresh` лишь разрешает обойти TTL кеша: внешний запрос всё равно
    ограничен интервалом, поэтому ни один запрос не может вызвать лавину
    обращений к GitHub.
    """
    now = time.monotonic()
    cached = _cache.get(settings.update_repository)
    if not refresh and cached is not None and now - cached[0] < _CACHE_TTL_SECONDS:
        return cached[1]
    last = _last_remote.get(settings.update_repository)
    if last is not None and now - last < _MIN_REMOTE_INTERVAL_SECONDS:
        return cached[1] if cached is not None else None
    payload = await asyncio.to_thread(_fetch_latest_sync, settings.update_repository)
    _last_remote[settings.update_repository] = now
    _cache[settings.update_repository] = (now, payload)
    _prune_cache()
    return payload


@router.get("/updates", response_model=UpdateRead, summary="Проверить обновление")
async def check_updates(
    request: Request,
    refresh: bool = False,
    principal: Principal | None = Depends(get_optional_user),
) -> UpdateRead:
    """Публичный GET отдаёт кеш; принудительное обновление — только админ (10)."""
    settings: Settings = request.app.state.settings
    current = settings.app_version
    if refresh and (principal is None or not principal.is_admin):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail={
                "code": "Forbidden",
                "message": "принудительная проверка обновлений доступна только администратору",
            },
        )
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
