"""Заголовки Markdown для оглавления и краткое описание для списка страниц."""

from __future__ import annotations

import re
from dataclasses import dataclass

_FENCE_RE = re.compile(r"^\s*(`{3,}|~{3,})")
#: Кванторы ограничены: длинный текст не вызывает медленный разбор (ReDoS).
_CODE_RE = re.compile(r"`([^`\n]{1,400})`")
_BOLD_RE = re.compile(r"\*\*([^*\n]{1,400})\*\*")
_ITALIC_RE = re.compile(r"\*([^*\n]{1,400})\*")
_LINK_RE = re.compile(r"!?\[([^\[\]\n]{0,400})\]\([^()\s]{0,2048}\)")
_SPACES_RE = re.compile(r"\s+")


@dataclass(frozen=True)
class TocHeading:
    id: str
    level: int
    text: str


def _plain(text: str) -> str:
    """Текст без строчной разметки: код, жирный, курсив, ссылка."""
    text = _CODE_RE.sub(r"\1", text)
    text = _BOLD_RE.sub(r"\1", text)
    text = _ITALIC_RE.sub(r"\1", text)
    text = _LINK_RE.sub(r"\1", text)
    return text.strip()


def _heading(line: str) -> tuple[int, str] | None:
    """Уровень и текст заголовка `#`..`######`. Без регулярного выражения — нет ReDoS."""
    level = 0
    while level < len(line) and line[level] == "#":
        level += 1
    if not 1 <= level <= 6:
        return None
    rest = line[level:]
    if not rest or not rest[0].isspace():
        return None
    text = rest.strip().rstrip("#").strip()
    if not text:
        return None
    return level, text


def extract_toc(markdown: str) -> list[TocHeading]:
    """Заголовки `#`..`######` вне блоков кода; id совпадает с якорем в интерфейсе."""
    headings: list[TocHeading] = []
    fence: str | None = None
    for line in markdown.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        marker = _FENCE_RE.match(line)
        if marker:
            current = marker.group(1)
            if fence is None:
                fence = current[:3]
            elif current.startswith(fence):
                fence = None
            continue
        if fence is not None:
            continue
        parsed = _heading(line)
        if parsed is None:
            continue
        level, heading_text = parsed
        text = _plain(heading_text)
        if not text:
            continue
        headings.append(
            TocHeading(
                id=f"kb-heading-{len(headings)}",
                level=level,
                text=text,
            )
        )
    return headings


def snippet(markdown: str, limit: int = 160) -> str:
    """Первая строка текста без разметки для списка страниц."""
    for raw in markdown.splitlines():
        line = raw.strip()
        if not line:
            continue
        if _FENCE_RE.match(line):
            return ""
        line = re.sub(r"^#{1,6}\s+", "", line)
        line = re.sub(r"^[-*+]\s+(\[[ xX]]\s+)?", "", line)
        line = re.sub(r"^\d{1,3}[.)]\s+", "", line)
        line = re.sub(r"^>\s?", "", line)
        plain = _SPACES_RE.sub(" ", _plain(line))
        if plain:
            return plain if len(plain) <= limit else f"{plain[: limit - 1]}…"
    return ""
