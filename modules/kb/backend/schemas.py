"""Схемы API модуля «База знаний»."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator

from .limits import MAX_CONTENT_MESSAGE, content_too_large

VersionStatus = Literal["new", "draft", "review", "active"]
AclRole = Literal["viewer", "editor"]
AclSubject = Literal["user", "group"]
AclTarget = Literal["page", "folder"]


def _clean_title(value: str) -> str:
    cleaned = value.strip()
    if not cleaned:
        raise ValueError("название не может быть пустым")
    return cleaned


def _check_content(value: str) -> str:
    if content_too_large(value):
        raise ValueError(MAX_CONTENT_MESSAGE)
    return value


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


class FolderCreate(BaseModel):
    space_id: str = Field(min_length=1, max_length=36)
    parent_id: str | None = Field(default=None, max_length=36)
    name: str = Field(min_length=1, max_length=255)

    @field_validator("name")
    @classmethod
    def _validate_name(cls, value: str) -> str:
        return _clean_title(value)


class FolderUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=255)
    parent_id: str | None = Field(default=None, max_length=36)

    @field_validator("name")
    @classmethod
    def _validate_name(cls, value: str | None) -> str | None:
        return None if value is None else _clean_title(value)


class FolderInfo(BaseModel):
    id: str
    space_id: str
    parent_id: str | None
    name: str
    page_count: int
    my_role: str = "editor"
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


class PageRefCreate(BaseModel):
    target_page_id: str = Field(min_length=1, max_length=36)


class PageRefInfo(BaseModel):
    id: str
    page_id: str
    page_title: str
    created_at: datetime


class PageCreate(BaseModel):
    space_id: str = Field(min_length=1, max_length=36)
    title: str = Field(min_length=1, max_length=255)
    content_md: str = Field(default="")
    folder_id: str | None = Field(default=None, max_length=36)
    links: list[LinkCreate] = Field(default_factory=list)

    @field_validator("title")
    @classmethod
    def _validate_title(cls, value: str) -> str:
        return _clean_title(value)

    @field_validator("content_md")
    @classmethod
    def _validate_content(cls, value: str) -> str:
        return _check_content(value)


class PageUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=255)
    content_md: str | None = Field(default=None)
    space_id: str | None = Field(default=None, min_length=1, max_length=36)
    folder_id: str | None = Field(default=None, max_length=36)
    #: Ответственный за страницу; `null` снимает назначение.
    owner_id: str | None = Field(default=None, max_length=36)

    @field_validator("title")
    @classmethod
    def _validate_title(cls, value: str | None) -> str | None:
        return None if value is None else _clean_title(value)

    @field_validator("content_md")
    @classmethod
    def _validate_content(cls, value: str | None) -> str | None:
        return None if value is None else _check_content(value)


class PageMatch(BaseModel):
    #: Номер строки содержимого и фрагмент с совпадением.
    line: int
    text: str


class PageSummary(BaseModel):
    id: str
    space_id: str
    space_name: str
    folder_id: str | None
    title: str
    snippet: str
    version: int
    active_version: int
    active_label: str
    draft_label: str | None
    active_status: str
    has_draft: bool
    my_role: str = "editor"
    created_at: datetime | None = None
    updated_at: datetime
    created_by: str | None = None
    created_by_name: str | None = None
    updated_by: str | None = None
    updated_by_name: str | None = None
    owner_id: str | None = None
    owner_name: str | None = None
    #: Когда действующая версия получила статус «действующая».
    active_at: datetime | None = None
    #: Совпадения внутри документа: строка и фрагмент текста.
    matches: list[PageMatch] = Field(default_factory=list)


class TocItem(BaseModel):
    id: str
    level: int
    text: str


class VersionSummary(BaseModel):
    version: int
    revision: int = 0
    label: str
    title: str
    author_id: str | None
    author_name: str | None
    status: str
    created_at: datetime


class VersionInfo(BaseModel):
    version: int
    revision: int = 0
    label: str
    title: str
    content_md: str
    author_id: str | None
    author_name: str | None
    status: str
    created_at: datetime


class VersionUpdate(BaseModel):
    status: VersionStatus | None = None
    author_name: str | None = Field(default=None, max_length=255)
    #: Номер редакции для промежуточной версии: 1, 2, …
    revision: int | None = Field(default=None, ge=1, le=999)

    @field_validator("author_name")
    @classmethod
    def _validate_author(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


class DiffLine(BaseModel):
    kind: Literal["same", "add", "remove"]
    text: str
    left: int | None
    right: int | None


class VersionDiff(BaseModel):
    left: VersionInfo
    right: VersionInfo
    lines: list[DiffLine]
    added: int
    removed: int


class CommentCreate(BaseModel):
    body: str = Field(min_length=1, max_length=5000)

    @field_validator("body")
    @classmethod
    def _validate_body(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("комментарий не может быть пустым")
        return cleaned


class CommentInfo(BaseModel):
    id: str
    body: str
    author_id: str | None
    author_name: str | None = None
    created_at: datetime
    can_delete: bool


class AclCreate(BaseModel):
    target_type: AclTarget
    target_id: str = Field(min_length=1, max_length=36)
    subject_type: AclSubject
    subject_id: str = Field(min_length=1, max_length=36)
    role: AclRole


class AclInfo(BaseModel):
    id: str
    target_type: str
    target_id: str
    subject_type: str
    subject_id: str
    subject_name: str | None = None
    role: str
    created_at: datetime


class SubjectInfo(BaseModel):
    id: str
    name: str


class SubjectList(BaseModel):
    users: list[SubjectInfo]
    groups: list[SubjectInfo]


class AclTargetInfo(BaseModel):
    target_type: str
    target_id: str
    title: str
    inherited: bool
    entries: list[AclInfo]


class LintRequest(BaseModel):
    content_md: str = Field(default="")

    @field_validator("content_md")
    @classmethod
    def _validate_content(cls, value: str) -> str:
        return _check_content(value)


class LintIssueInfo(BaseModel):
    line: int
    rule_id: str
    severity: str
    message: str


class LintReport(BaseModel):
    valid: bool
    issues: list[LintIssueInfo]


class PageDetail(BaseModel):
    id: str
    space_id: str
    space_name: str
    folder_id: str | None
    folder_name: str
    title: str
    content_md: str
    version: int
    active_version: int
    active_label: str
    draft_label: str | None
    next_version_label: str
    active_title: str
    active_content_md: str
    active_status: str
    has_draft: bool
    created_at: datetime
    updated_at: datetime
    created_by: str | None
    updated_by: str | None
    created_by_name: str | None = None
    updated_by_name: str | None = None
    owner_id: str | None = None
    owner_name: str | None = None
    my_role: str
    toc: list[TocItem]
    links: list[LinkInfo]
    versions: list[VersionSummary]
    related: list[PageRefInfo]
    backlinks: list[PageRefInfo]
    comments: list[CommentInfo]
    lint: list[LintIssueInfo] = Field(default_factory=list)
