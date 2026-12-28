"""Права внешних модулей: выдача пользователям и группам (этап 2).

Revision ID: 0025
Revises: 0024
Create Date: 2026-12-28
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0025"
down_revision: str | None = "0024"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "module_permission_grant",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column("module_id", sa.String(length=64), nullable=False),
        sa.Column("permission_key", sa.String(length=64), nullable=False),
        sa.Column("subject_type", sa.String(length=16), nullable=False),
        sa.Column("subject_id", sa.String(length=64), nullable=False),
        sa.Column("granted_by", sa.String(length=64), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint(
            "module_id",
            "permission_key",
            "subject_type",
            "subject_id",
            name="uq_module_permission_grant",
        ),
    )
    op.create_index(
        "ix_module_permission_grant_module",
        "module_permission_grant",
        ["module_id"],
    )
    op.create_index(
        "ix_module_permission_grant_subject",
        "module_permission_grant",
        ["subject_type", "subject_id"],
    )


def downgrade() -> None:
    op.drop_index("ix_module_permission_grant_subject", table_name="module_permission_grant")
    op.drop_index("ix_module_permission_grant_module", table_name="module_permission_grant")
    op.drop_table("module_permission_grant")
