"""Номер редакции у версии: счётчик считает только действующие версии.

Revision ID: kb0003
Revises: kb0002
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "kb0003"
down_revision = "kb0002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("kb_page_version") as batch:
        batch.add_column(
            sa.Column("revision", sa.Integer(), nullable=False, server_default="0")
        )
        batch.drop_constraint("uq_kb_page_version", type_="unique")
        batch.create_unique_constraint(
            "uq_kb_page_version", ["page_id", "version", "revision"]
        )

    # Номер действующей версии — единственный счётчик страницы.
    op.execute("UPDATE kb_page SET version = active_version")


def downgrade() -> None:
    # Промежуточные редакции не влезают в старый ключ (page_id, version).
    op.execute("DELETE FROM kb_page_version WHERE revision > 0")
    with op.batch_alter_table("kb_page_version") as batch:
        batch.drop_constraint("uq_kb_page_version", type_="unique")
        batch.create_unique_constraint("uq_kb_page_version", ["page_id", "version"])
        batch.drop_column("revision")
