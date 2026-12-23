"""Профиль пользователя: должность, аватар и обязательная установка пароля.

Revision ID: 0021
Revises: 0020
Create Date: 2026-12-23
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0021"
down_revision: str | None = "0020"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("user_account", sa.Column("position", sa.String(length=255), nullable=True))
    op.add_column("user_account", sa.Column("avatar", sa.Text(), nullable=True))
    op.add_column(
        "user_account",
        sa.Column(
            "must_set_password",
            sa.Boolean(),
            nullable=False,
            server_default=sa.false(),
        ),
    )


def downgrade() -> None:
    op.drop_column("user_account", "must_set_password")
    op.drop_column("user_account", "avatar")
    op.drop_column("user_account", "position")
