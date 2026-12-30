"""Ответственный за страницу: назначается из числа пользователей.

Revision ID: kb0004
Revises: kb0003
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "kb0004"
down_revision = "kb0003"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("kb_page") as batch:
        batch.add_column(sa.Column("owner_id", sa.String(length=36), nullable=True))
    # По умолчанию ответственный — тот, кто создал страницу.
    op.execute("UPDATE kb_page SET owner_id = created_by WHERE owner_id IS NULL")


def downgrade() -> None:
    with op.batch_alter_table("kb_page") as batch:
        batch.drop_column("owner_id")
