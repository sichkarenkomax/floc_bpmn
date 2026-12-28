"""Схемы API модуля «База знаний»."""

from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, Field, field_validator


def _clean_title(value: str) -> str:
    cleaned = value.strip()
    if not cleaned:
        raise ValueError("название не может быть пустым")
    return cleaned


class SpaceCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    description: str = Field(default="", max_length=2000)

    @field_validator("name")
    @classmethod
    def _validate_name(cls, value: str) -> str:
        return _clean_title(value)

    @field_validator("description")
    @classmethod
    def _validate_description(cls, value: str) -> str:
        return value.strip()


class SpaceUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=255)
    description: str | None = Field(default=None, max_length=2000)

    @field_validator("name")
    @classmethod
    def _validate_name(cls, value: str | None) -> str | None:
        return None if value is None else _clean_title(value)

    @field_validator("description")
    @classmethod
    def _validate_description(cls, value: str | None) -> str | None:
        return None if value is None else value.strip()


class SpaceInfo(BaseModel):
    id: str
    name: str
    description: str
    page_count: int
    created_at: datetime
    updated_at: datetime


class LinkCreate(BaseModel):
    diagram_id: str = Field(min_length=1, max_length=64)
    element_id: str | None = Field(default=None, max_length=128)

    @field_validator("diagram_id")
    @classmethod
    def _validate_diagram(cls, value: str) -> str:
        return _clean_title(value)

    @field_validator("element_id")
    @classmethod
    def _validate_element(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


class LinkInfo(BaseModel):
    id: str
    diagram_id: str
    element_id: str | None
    created_at: datetime


class PageCreate(BaseModel):
    space_id: str = Field(min_length=1, max_length=36)
    title: str = Field(min_length=1, max_length=255)
    content_md: str = Field(default="", max_length=200_000)
    links: list[LinkCreate] = Field(default_factory=list)

    @field_validator("title")
    @classmethod
    def _validate_title(cls, value: str) -> str:
        return _clean_title(value)


class PageUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=255)
    content_md: str | None = Field(default=None, max_length=200_000)
    space_id: str | None = Field(default=None, min_length=1, max_length=36)

    @field_validator("title")
    @classmethod
    def _validate_title(cls, value: str | None) -> str | None:
        return None if value is None else _clean_title(value)


class PageSummary(BaseModel):
    id: str
    space_id: str
    space_name: str
    title: str
    snippet: str
    version: int
    updated_at: datetime
    updated_by: str | None


class TocItem(BaseModel):
    id: str
    level: int
    text: str


class VersionSummary(BaseModel):
    version: int
    title: str
    author_id: str | None
    created_at: datetime


class VersionInfo(BaseModel):
    version: int
    title: str
    content_md: str
    author_id: str | None
    created_at: datetime


class PageDetail(BaseModel):
    id: str
    space_id: str
    space_name: str
    title: str
    content_md: str
    version: int
    created_at: datetime
    updated_at: datetime
    created_by: str | None
    updated_by: str | None
    toc: list[TocItem]
    links: list[LinkInfo]
    versions: list[VersionSummary]
