"""База знаний: пространства, страницы, версии и привязки к диаграммам.

Revision ID: kb0001
Revises: 0025
Create Date: 2026-12-28
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "kb0001"
down_revision: str | None = "0025"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "kb_space",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column("name", sa.String(length=255), nullable=False, unique=True),
        sa.Column("description", sa.Text(), nullable=False, server_default=""),
        sa.Column("created_by", sa.String(length=36), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_table(
        "kb_page",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column(
            "space_id",
            sa.String(length=36),
            sa.ForeignKey("kb_space.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("title", sa.String(length=255), nullable=False),
        sa.Column("content_md", sa.Text(), nullable=False, server_default=""),
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("created_by", sa.String(length=36), nullable=True),
        sa.Column("updated_by", sa.String(length=36), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_kb_page_space_id", "kb_page", ["space_id"])
    op.create_table(
        "kb_page_version",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column(
            "page_id",
            sa.String(length=36),
            sa.ForeignKey("kb_page.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("title", sa.String(length=255), nullable=False),
        sa.Column("content_md", sa.Text(), nullable=False, server_default=""),
        sa.Column("author_id", sa.String(length=36), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("page_id", "version", name="uq_kb_page_version"),
    )
    op.create_index("ix_kb_page_version_page_id", "kb_page_version", ["page_id"])
    op.create_table(
        "kb_page_link",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column(
            "page_id",
            sa.String(length=36),
            sa.ForeignKey("kb_page.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("diagram_id", sa.String(length=64), nullable=False),
        sa.Column("element_id", sa.String(length=128), nullable=True),
        sa.Column("created_by", sa.String(length=36), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_kb_page_link_page_id", "kb_page_link", ["page_id"])
    op.create_index("ix_kb_page_link_diagram_id", "kb_page_link", ["diagram_id"])


def downgrade() -> None:
    op.drop_index("ix_kb_page_link_diagram_id", table_name="kb_page_link")
    op.drop_index("ix_kb_page_link_page_id", table_name="kb_page_link")
    op.drop_table("kb_page_link")
    op.drop_index("ix_kb_page_version_page_id", table_name="kb_page_version")
    op.drop_table("kb_page_version")
    op.drop_index("ix_kb_page_space_id", table_name="kb_page")
    op.drop_table("kb_page")
    op.drop_table("kb_space")
