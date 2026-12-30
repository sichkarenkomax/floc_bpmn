"""Общие лимиты содержимого страниц для REST и MCP."""

from __future__ import annotations

MAX_CONTENT_BYTES = 512 * 1024
MAX_CONTENT_MESSAGE = "content_md больше 512 КиБ"


def content_too_large(content: str) -> bool:
    """Проверяет размер Markdown в байтах UTF-8."""
    return len(content.encode("utf-8")) > MAX_CONTENT_BYTES
