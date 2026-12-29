"""Обслуживание установки: резервные копии БД и обновление из интерфейса.

Доступно только администратору. Бэкап делает `pg_dump` из backend-контейнера
(PostgreSQL), файлы лежат в `BACKUP_DIR` (в production — том `backupdata`).
Обновление выполняет отдельный сервис `updater` в production-профиле.
"""

from __future__ import annotations

import asyncio
import contextlib
import gzip
import json
import os
import re
import shutil
import subprocess
import urllib.error
import urllib.request
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import unquote, urlsplit

from app.api.deps import get_session
from app.api.routes.admin import require_admin
from app.api.routes.updates import _fetch_latest
from app.core.acl import Principal
from app.core.audit import record_audit
from app.core.config import Settings, get_settings
from app.schemas.maintenance import BackupRead, UpdateRunRequest, UpdateStatusRead
from fastapi import APIRouter, Depends, HTTPException, Response, status
from fastapi.responses import FileResponse
from sqlalchemy.ext.asyncio import AsyncSession

router = APIRouter(prefix="/admin", tags=["maintenance"], dependencies=[Depends(require_admin)])

_BACKUP_NAME_RE = re.compile(r"^floc-db-\d{8}-\d{6}\.sql\.gz$")
_TAG_RE = re.compile(r"^v?\d+(?:\.\d+)*(?:[-+][0-9A-Za-z.-]+)?$")
_UPDATER_TIMEOUT_SECONDS = 10.0


def _backup_dir(settings: Settings) -> Path:
    return Path(settings.backup_dir)


def _pg_env(settings: Settings) -> dict[str, str] | None:
    """Переменные окружения libpq из DATABASE_URL; None, если БД не PostgreSQL."""
    url = urlsplit(settings.database_url)
    if url.scheme not in {"postgresql+asyncpg", "postgresql"}:
        return None
    env = os.environ.copy()
    if url.username:
        env["PGUSER"] = unquote(url.username)
    if url.password:
        env["PGPASSWORD"] = unquote(url.password)
    if url.hostname:
        env["PGHOST"] = url.hostname
    if url.port:
        env["PGPORT"] = str(url.port)
    env["PGDATABASE"] = url.path.lstrip("/")
    return env


def _list_backups(directory: Path) -> list[BackupRead]:
    rows: list[BackupRead] = []
    try:
        entries = list(directory.iterdir())
    except OSError:
        return []
    for entry in entries:
        if not entry.is_file() or not _BACKUP_NAME_RE.match(entry.name):
            continue
        stat = entry.stat()
        rows.append(
            BackupRead(
                name=entry.name,
                size_bytes=stat.st_size,
                created_at=datetime.fromtimestamp(stat.st_mtime, UTC),
            )
        )
    rows.sort(key=lambda item: item.name, reverse=True)
    return rows


def _find_backup(settings: Settings, name: str) -> Path | None:
    """Ищет файл бэкапа в каталоге по точному имени (без сборки пути из ввода)."""
    if not _BACKUP_NAME_RE.match(name):
        return None
    directory = _backup_dir(settings)
    try:
        for entry in directory.iterdir():
            if entry.name == name and entry.is_file() and _BACKUP_NAME_RE.match(entry.name):
                return entry
    except OSError:
        return None
    return None


def _dump_sync(settings: Settings, target: Path) -> None:
    env = _pg_env(settings)
    if env is None:
        msg = "бэкапы доступны только для PostgreSQL"
        raise RuntimeError(msg)
    binary = shutil.which("pg_dump")
    if binary is None:
        msg = "в контейнере нет pg_dump; обновите образ backend"
        raise RuntimeError(msg)
    with target.open("wb") as raw, gzip.GzipFile(fileobj=raw, mode="wb") as gz:
        process = subprocess.Popen(  # noqa: S603
            [binary, "--no-owner", "--no-privileges", "--format=plain"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=env,
        )
        assert process.stdout is not None  # noqa: S101
        while True:
            chunk = process.stdout.read(1024 * 64)
            if not chunk:
                break
            gz.write(chunk)
        stderr = process.stderr.read().decode("utf-8", "replace") if process.stderr else ""
        code = process.wait(timeout=60)
        if code != 0:
            msg = f"pg_dump завершился с кодом {code}: {stderr.strip()[:500]}"
            raise RuntimeError(msg)


@router.get("/backups", response_model=list[BackupRead])
async def list_backups(
    settings: Settings = Depends(get_settings),
) -> list[BackupRead]:
    return _list_backups(_backup_dir(settings))


@router.post("/backups", response_model=BackupRead, status_code=status.HTTP_201_CREATED)
async def create_backup(
    admin: Principal = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
    settings: Settings = Depends(get_settings),
) -> BackupRead:
    directory = _backup_dir(settings)
    if _pg_env(settings) is None or shutil.which("pg_dump") is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "code": "BackupUnavailable",
                "message": "бэкап доступен только в production с PostgreSQL и pg_dump",
            },
        )
    directory.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(UTC).strftime("%Y%m%d-%H%M%S")
    name = f"floc-db-{stamp}.sql.gz"
    target = directory / name
    if target.exists():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": "BackupExists", "message": "бэкап уже создаётся, повторите позже"},
        )
    try:
        await asyncio.to_thread(_dump_sync, settings, target)
    except (RuntimeError, subprocess.SubprocessError, OSError) as exc:
        target.unlink(missing_ok=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail={"code": "BackupFailed", "message": str(exc)[:500]},
        ) from exc
    stat = target.stat()
    await record_audit(
        session,
        admin,
        action="backup.create",
        subject_type="backup",
        subject_id=name,
        details={"size_bytes": stat.st_size},
    )
    await session.commit()
    return BackupRead(
        name=name,
        size_bytes=stat.st_size,
        created_at=datetime.fromtimestamp(stat.st_mtime, UTC),
    )


@router.get("/backups/{name}/download")
async def download_backup(
    name: str,
    settings: Settings = Depends(get_settings),
) -> FileResponse:
    path = _find_backup(settings, name)
    if path is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="бэкап не найден")
    return FileResponse(path, media_type="application/gzip", filename=path.name)


@router.delete("/backups/{name}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_backup(
    name: str,
    admin: Principal = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
    settings: Settings = Depends(get_settings),
) -> Response:
    path = _find_backup(settings, name)
    if path is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="бэкап не найден")
    try:
        path.unlink()
    except OSError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="бэкап не найден"
        ) from exc
    await record_audit(
        session,
        admin,
        action="backup.delete",
        subject_type="backup",
        subject_id=path.name,
    )
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def _updater_request(
    settings: Settings, method: str, path: str, payload: dict[str, object] | None = None
) -> dict[str, object]:
    url = f"{(settings.update_updater_url or '').rstrip('/')}{path}"
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    request = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={
            "Content-Type": "application/json",
            "X-Update-Token": settings.update_updater_token,
        },
    )
    with urllib.request.urlopen(request, timeout=_UPDATER_TIMEOUT_SECONDS) as response:
        body = response.read().decode("utf-8")
    parsed = json.loads(body) if body else {}
    return parsed if isinstance(parsed, dict) else {}


def _parse_dt(value: object) -> datetime | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def _updater_configured(settings: Settings) -> bool:
    return bool(settings.update_updater_url and settings.update_updater_token)


def _parse_progress(value: object) -> int:
    try:
        progress = int(value) if isinstance(value, (int, float, str)) else 0
    except (TypeError, ValueError):
        return 0
    return max(0, min(100, progress))


def _status_from_payload(payload: dict[str, object]) -> UpdateStatusRead:
    state = str(payload.get("state") or "idle")
    return UpdateStatusRead(
        available=bool(payload.get("available", True)),
        running=state == "running",
        state=state,
        version=str(payload.get("version") or "") or None,
        message=str(payload.get("message") or "") or None,
        progress=_parse_progress(payload.get("progress")),
        started_at=_parse_dt(payload.get("started_at")),
        finished_at=_parse_dt(payload.get("finished_at")),
        log=str(payload.get("log") or "")[:8000],
    )


def _unavailable() -> UpdateStatusRead:
    return UpdateStatusRead(
        available=False,
        state="unavailable",
        message="обновление из интерфейса доступно только в production-профиле с сервисом updater",
    )


@router.get("/update/status", response_model=UpdateStatusRead)
async def update_status(
    settings: Settings = Depends(get_settings),
) -> UpdateStatusRead:
    if not _updater_configured(settings):
        return _unavailable()
    try:
        payload = await asyncio.to_thread(_updater_request, settings, "GET", "/status")
    except (urllib.error.URLError, TimeoutError, OSError, ValueError):
        return _unavailable()
    status = _status_from_payload(payload)
    if status.state in {"done", "failed"}:
        # Терминальный итог отдаём один раз и просим updater вернуть idle,
        # иначе старый сбой висит в разделе обновления после перезагрузки.
        with contextlib.suppress(urllib.error.URLError, TimeoutError, OSError, ValueError):
            await asyncio.to_thread(_updater_request, settings, "POST", "/clear", {})
    return status


@router.post("/update", response_model=UpdateStatusRead)
async def run_update(
    payload: UpdateRunRequest,
    admin: Principal = Depends(require_admin),
    session: AsyncSession = Depends(get_session),
    settings: Settings = Depends(get_settings),
) -> UpdateStatusRead:
    if not _updater_configured(settings):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "code": "UpdateUnavailable",
                "message": "обновление из интерфейса доступно только в production-профиле",
            },
        )
    version = (payload.version or "").strip()
    if not version:
        release = await _fetch_latest(settings)
        version = str((release or {}).get("tag_name") or "")
        if not version:
            # Версию не передали, а GitHub не ответил: это не ошибка клиента и не
            # BadVersion — сообщение должно говорить о связи с GitHub.
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail={
                    "code": "VersionUnknown",
                    "message": "не удалось узнать последнюю версию: нет ответа от GitHub",
                },
            )
    if not _TAG_RE.match(version):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={
                "code": "BadVersion",
                "message": f"некорректная версия обновления: {version[:64]}",
            },
        )
    if not version.startswith("v"):
        version = f"v{version}"
    try:
        result = await asyncio.to_thread(
            _updater_request, settings, "POST", "/run", {"version": version}
        )
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", "replace")
        detail = raw[:300]
        try:
            body = json.loads(raw)
        except ValueError:
            body = None
        if isinstance(body, dict) and isinstance(body.get("error"), str):
            detail = body["error"][:300]
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT
            if exc.code == 409
            else status.HTTP_502_BAD_GATEWAY,
            detail={"code": "UpdaterError", "message": detail or "сервис обновления недоступен"},
        ) from exc
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail={"code": "UpdaterError", "message": "сервис обновления недоступен"},
        ) from exc
    await record_audit(
        session,
        admin,
        action="update.start",
        subject_type="update",
        subject_id=version,
    )
    await session.commit()
    return _status_from_payload(result)


__all__ = ["router"]
