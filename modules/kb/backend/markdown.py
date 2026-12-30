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
_TABLE_SEPARATOR_RE = re.compile(r"^:?-{3,}:?$")


@dataclass(frozen=True)
class TocHeading:
    id: str
    level: int
    text: str


@dataclass(frozen=True)
class LintIssue:
    """Предупреждение проверки Markdown: номер строки и правило."""

    line: int
    rule_id: str
    severity: str
    message: str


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


def content_matches(markdown: str, needle: str, limit: int = 3) -> list[tuple[int, str]]:
    """Строки содержимого с совпадением: номер строки и фрагмент вокруг него."""
    text = needle.strip().casefold()
    if not text or limit <= 0:
        return []
    found: list[tuple[int, str]] = []
    for index, raw in enumerate(markdown.splitlines(), start=1):
        line = _SPACES_RE.sub(" ", _plain(raw.strip()))
        if not line:
            continue
        position = line.casefold().find(text)
        if position < 0:
            continue
        start = max(0, position - 40)
        end = min(len(line), position + len(text) + 60)
        piece = line[start:end]
        if start > 0:
            piece = f"…{piece}"
        if end < len(line):
            piece = f"{piece}…"
        found.append((index, piece))
        if len(found) >= limit:
            break
    return found


def _is_escaped(value: str, index: int) -> bool:
    """Символ на позиции экранирован нечётным числом обратных слэшей."""
    backslashes = 0
    position = index - 1
    while position >= 0 and value[position] == "\\":
        backslashes += 1
        position -= 1
    return backslashes % 2 == 1


def split_table_row(line: str) -> list[str]:
    """Ячейки строки таблицы: экранированный разделитель внутри ячейки не делит колонки."""
    value = line.strip()
    if value.startswith("|"):
        value = value[1:]
    if value.endswith("|") and not _is_escaped(value, len(value) - 1):
        value = value[:-1]
    cells: list[str] = []
    buffer: list[str] = []
    index = 0
    while index < len(value):
        char = value[index]
        if char == "\\" and index + 1 < len(value) and value[index + 1] in "|\\":
            buffer.append(value[index + 1])
            index += 2
            continue
        if char == "|":
            cells.append("".join(buffer).strip())
            buffer = []
            index += 1
            continue
        buffer.append(char)
        index += 1
    cells.append("".join(buffer).strip())
    return cells


def _is_table_separator(cells: list[str]) -> bool:
    return bool(cells) and all(_TABLE_SEPARATOR_RE.match(cell.strip()) for cell in cells)


def lint_markdown(markdown: str) -> list[LintIssue]:
    """Проверяет Markdown: колонки таблиц и закрытие блоков кода."""
    issues: list[LintIssue] = []
    lines = markdown.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    fence: str | None = None
    fence_line = 0
    index = 0
    while index < len(lines):
        line = lines[index]
        marker = _FENCE_RE.match(line)
        if marker:
            current = marker.group(1)
            if fence is None:
                fence = current[:3]
                fence_line = index + 1
            elif current.startswith(fence):
                fence = None
                fence_line = 0
            index += 1
            continue
        if fence is not None:
            index += 1
            continue
        if index + 1 < len(lines) and "|" in line and "|" in lines[index + 1]:
            header = split_table_row(line)
            separator = split_table_row(lines[index + 1])
            if len(header) > 0 and len(header) == len(separator) and _is_table_separator(separator):
                row_index = index + 2
                while row_index < len(lines):
                    row_line = lines[row_index]
                    if row_line.strip() == "" or "|" not in row_line:
                        break
                    cells = split_table_row(row_line)
                    if not any(cell.strip() for cell in cells):
                        break
                    if len(cells) != len(header):
                        issues.append(
                            LintIssue(
                                line=row_index + 1,
                                rule_id="MD-TABLE-001",
                                severity="warning",
                                message=(
                                    f"в строке таблицы {len(cells)} колонок вместо {len(header)}; "
                                    "экранируйте | внутри ячейки как \\|"
                                ),
                            )
                        )
                    row_index += 1
                index = row_index
                continue
        index += 1
    if fence is not None:
        issues.append(
            LintIssue(
                line=fence_line,
                rule_id="MD-FENCE-001",
                severity="warning",
                message="блок кода не закрыт",
            )
        )
    issues.sort(key=lambda item: (item.line, item.rule_id))
    return issues
