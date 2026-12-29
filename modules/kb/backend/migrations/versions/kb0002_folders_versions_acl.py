"""Папки, статусы версий, связи страниц, комментарии и права.

Revision ID: kb0002
Revises: kb0001
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "kb0002"
down_revision = "kb0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "kb_folder",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column(
            "space_id",
            sa.String(length=36),
            sa.ForeignKey("kb_space.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "parent_id",
            sa.String(length=36),
            sa.ForeignKey("kb_folder.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("name", sa.String(length=255), nullable=False),
        sa.Column("created_by", sa.String(length=36), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_kb_folder_space_id", "kb_folder", ["space_id"])
    op.create_index("ix_kb_folder_parent_id", "kb_folder", ["parent_id"])

    with op.batch_alter_table("kb_page") as batch:
        batch.add_column(sa.Column("folder_id", sa.String(length=36), nullable=True))
        batch.add_column(
            sa.Column("active_version", sa.Integer(), nullable=False, server_default="1")
        )
        batch.create_foreign_key(
            "fk_kb_page_folder", "kb_folder", ["folder_id"], ["id"], ondelete="SET NULL"
        )
        batch.create_index("ix_kb_page_folder_id", ["folder_id"])

    with op.batch_alter_table("kb_page_version") as batch:
        batch.add_column(sa.Column("author_name", sa.String(length=255), nullable=True))
        batch.add_column(
            sa.Column("status", sa.String(length=16), nullable=False, server_default="draft")
        )

    # Действующей считаем последнюю версию каждой страницы.
    op.execute(
        """
        UPDATE kb_page SET active_version = COALESCE((
            SELECT MAX(v.version) FROM kb_page_version v WHERE v.page_id = kb_page.id
        ), 1)
        """
    )
    op.execute(
        """
        UPDATE kb_page_version SET status = 'active' WHERE version IN (
            SELECT p.active_version FROM kb_page p WHERE p.id = kb_page_version.page_id
        )
        """
    )

    op.create_table(
        "kb_page_ref",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column(
            "page_id",
            sa.String(length=36),
            sa.ForeignKey("kb_page.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "target_page_id",
            sa.String(length=36),
            sa.ForeignKey("kb_page.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("created_by", sa.String(length=36), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("page_id", "target_page_id", name="uq_kb_page_ref_pair"),
    )
    op.create_index("ix_kb_page_ref_page_id", "kb_page_ref", ["page_id"])
    op.create_index("ix_kb_page_ref_target_page_id", "kb_page_ref", ["target_page_id"])

    op.create_table(
        "kb_comment",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column(
            "page_id",
            sa.String(length=36),
            sa.ForeignKey("kb_page.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("author_id", sa.String(length=36), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_kb_comment_page_id", "kb_comment", ["page_id"])

    op.create_table(
        "kb_acl",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column("target_type", sa.String(length=16), nullable=False),
        sa.Column("target_id", sa.String(length=36), nullable=False),
        sa.Column("subject_type", sa.String(length=16), nullable=False),
        sa.Column("subject_id", sa.String(length=36), nullable=False),
        sa.Column("role", sa.String(length=16), nullable=False, server_default="viewer"),
        sa.Column("created_by", sa.String(length=36), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint(
            "target_type", "target_id", "subject_type", "subject_id", name="uq_kb_acl_entry"
        ),
    )
    op.create_index("ix_kb_acl_target_type", "kb_acl", ["target_type"])
    op.create_index("ix_kb_acl_target_id", "kb_acl", ["target_id"])


def downgrade() -> None:
    op.drop_index("ix_kb_acl_target_id", table_name="kb_acl")
    op.drop_index("ix_kb_acl_target_type", table_name="kb_acl")
    op.drop_table("kb_acl")
    op.drop_index("ix_kb_comment_page_id", table_name="kb_comment")
    op.drop_table("kb_comment")
    op.drop_index("ix_kb_page_ref_target_page_id", table_name="kb_page_ref")
    op.drop_index("ix_kb_page_ref_page_id", table_name="kb_page_ref")
    op.drop_table("kb_page_ref")
    with op.batch_alter_table("kb_page_version") as batch:
        batch.drop_column("status")
        batch.drop_column("author_name")
    with op.batch_alter_table("kb_page") as batch:
        batch.drop_index("ix_kb_page_folder_id")
        batch.drop_constraint("fk_kb_page_folder", type_="foreignkey")
        batch.drop_column("active_version")
        batch.drop_column("folder_id")
    op.drop_index("ix_kb_folder_parent_id", table_name="kb_folder")
    op.drop_index("ix_kb_folder_space_id", table_name="kb_folder")
    op.drop_table("kb_folder")
