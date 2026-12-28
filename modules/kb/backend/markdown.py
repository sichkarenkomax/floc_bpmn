"""Заголовки Markdown для оглавления и краткое описание для списка страниц."""

from __future__ import annotations

import re
from dataclasses import dataclass

_HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*#*\s*$")
_FENCE_RE = re.compile(r"^\s*(`{3,}|~{3,})")
_INLINE_RE = re.compile(r"`([^`\n]+)`|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|!?\[([^\]\n]*)\]\([^)\s]+\)")
_SPACES_RE = re.compile(r"\s+")


@dataclass(frozen=True)
class TocHeading:
    id: str
    level: int
    text: str


def _plain(text: str) -> str:
    def replace(match: re.Match[str]) -> str:
        return next((group for group in match.groups() if group is not None), "")

    return _INLINE_RE.sub(replace, text).strip()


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
        match = _HEADING_RE.match(line)
        if not match:
            continue
        text = _plain(match.group(2))
        if not text:
            continue
        headings.append(
            TocHeading(
                id=f"kb-heading-{len(headings)}",
                level=len(match.group(1)),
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
