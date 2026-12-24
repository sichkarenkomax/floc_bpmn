"""Просмотр документации проекта (`docs/*.md` и `README.md`) в интерфейсе.

Документы читаются только на чтение. Список строится по реально найденным
Markdown-файлам, а запрос ищет документ только среди них: путь из URL не
может выйти за пределы каталога документации.

В интерфейсе показаны два раздела: «Руководство» и «Релизы». Остальные файлы
каталога (ADR, идеи модулей, планы) в список не попадают. Язык документа
берётся из имени файла: `RELEASE.en.md` — английский, `RELEASE.ru.md` —
русский, файл без суффикса считается русским. Следующий шаг — документация
установленных модулей: для неё достаточно добавить свой раздел в `_GROUPS`.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

from app.api.deps import get_current_user
from app.core.acl import Principal
from app.core.config import Settings
from app.schemas.docs import DocRead, DocSummary
from fastapi import APIRouter, Depends, HTTPException, Request, status

router = APIRouter(tags=["docs"])

_GROUP_BY_DIR = {
    "releases": "releases",
}
_GUIDE_SLUGS = {"readme", "SIMULATION"}
_GROUPS = ("guide", "releases")
_LANGUAGES = {"ru", "en"}
_DEFAULT_LANGUAGE = "ru"
_TITLE_RE = re.compile(r"^#\s+(.+?)\s*$")


@dataclass(frozen=True)
class _Doc:
    slug: str
    title: str
    group: str
    language: str
    path: Path


def _resolve_docs_dir(settings: Settings) -> Path | None:
    """Находит каталог `docs` в контейнере, из настроек или в корне репозитория."""
    configured = Path(settings.docs_dir)
    candidates = [configured] if configured.is_absolute() else [Path.cwd() / configured, configured]
    candidates.append(Path(__file__).resolve().parents[4] / "docs")
    for candidate in candidates:
        if candidate.is_dir():
            return candidate
    return None


def _title_for(path: Path) -> str:
    try:
        with path.open(encoding="utf-8") as stream:
            for _ in range(20):
                line = stream.readline()
                if not line:
                    break
                match = _TITLE_RE.match(line.strip())
                if match:
                    return match.group(1)
    except OSError:
        pass
    return path.stem


def _split_language(slug: str) -> tuple[str, str]:
    """Делит slug на имя без суффикса языка и сам язык (`v0.6.3.2.en`)."""
    head, _, tail = slug.rpartition(".")
    if head and tail in _LANGUAGES:
        return head, tail
    return slug, _DEFAULT_LANGUAGE


def _group_for(base_slug: str, relative: Path) -> str | None:
    top = relative.parts[0] if len(relative.parts) > 1 else ""
    if top in _GROUP_BY_DIR:
        return _GROUP_BY_DIR[top]
    if base_slug in _GUIDE_SLUGS:
        return "guide"
    return None


def _language_rank(language: str) -> int:
    """Русский текст идёт первым, затем остальные языки."""
    return 0 if language == _DEFAULT_LANGUAGE else 1


def _sort_key(doc: _Doc) -> tuple[int, int, tuple[int, ...], int, str]:
    rank = _GROUPS.index(doc.group) if doc.group in _GROUPS else len(_GROUPS)
    language = _language_rank(doc.language)
    base_slug, _ = _split_language(doc.slug)
    if doc.group == "releases":
        name = base_slug.rsplit("/", 1)[-1].lstrip("v")
        parts = [int(part) for part in name.split(".") if part.isdigit()]
        # Версии сравниваются как числа с выравниванием по 4 частям: 0.6.3.2 выше 0.6.3.
        padded = (parts + [0, 0, 0, 0])[:4]
        return (rank, 0, tuple(-part for part in padded), language, "")
    order = 0 if base_slug == "readme" else 1 if base_slug == "SIMULATION" else 2
    return (rank, order, (), language, doc.title.lower())


def _discover(settings: Settings) -> list[_Doc]:
    docs_dir = _resolve_docs_dir(settings)
    if docs_dir is None:
        return []
    found: list[_Doc] = []
    seen: set[str] = set()
    readme = docs_dir.parent / "README.md"
    if readme.is_file():
        found.append(
            _Doc(
                slug="readme",
                title=_title_for(readme),
                group="guide",
                language=_DEFAULT_LANGUAGE,
                path=readme,
            )
        )
        seen.add("readme")
    for path in sorted(docs_dir.rglob("*.md")):
        relative = path.relative_to(docs_dir)
        if any(part.startswith(".") for part in relative.parts):
            continue
        slug = relative.with_suffix("").as_posix()
        if slug in seen:
            continue
        seen.add(slug)
        base_slug, language = _split_language(slug)
        group = _group_for(base_slug, relative)
        if group is None:
            continue
        found.append(
            _Doc(
                slug=slug,
                title=_title_for(path),
                group=group,
                language=language,
                path=path,
            )
        )
    found.sort(key=_sort_key)
    return found


@router.get("/docs", response_model=list[DocSummary], summary="Документация проекта")
async def list_docs(
    request: Request,
    _principal: Principal = Depends(get_current_user),
) -> list[DocSummary]:
    settings: Settings = request.app.state.settings
    return [
        DocSummary(slug=doc.slug, title=doc.title, group=doc.group, language=doc.language)
        for doc in _discover(settings)
    ]


@router.get("/docs/{slug:path}", response_model=DocRead, summary="Документ")
async def read_doc(
    slug: str,
    request: Request,
    _principal: Principal = Depends(get_current_user),
) -> DocRead:
    settings: Settings = request.app.state.settings
    doc = next((item for item in _discover(settings) if item.slug == slug), None)
    if doc is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "DocNotFound", "message": "документ не найден"},
        )
    try:
        content = doc.path.read_text(encoding="utf-8")
    except OSError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "DocNotFound", "message": "документ не найден"},
        ) from exc
    return DocRead(
        slug=doc.slug,
        title=doc.title,
        group=doc.group,
        language=doc.language,
        content=content,
    )


__all__ = ["router"]
