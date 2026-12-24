"""Просмотр документации проекта в интерфейсе (v0.6.3.2)."""

from __future__ import annotations

from pydantic import BaseModel


class DocSummary(BaseModel):
    slug: str
    title: str
    group: str


class DocRead(DocSummary):
    content: str


__all__ = ["DocRead", "DocSummary"]
