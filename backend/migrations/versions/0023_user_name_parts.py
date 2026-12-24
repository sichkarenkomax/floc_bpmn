"""Профиль: отдельные поля фамилии, имени и отчества.

Revision ID: 0023
Revises: 0022
Create Date: 2026-12-23
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0023"
down_revision: str | None = "0022"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("user_account", sa.Column("last_name", sa.String(length=255), nullable=True))
    op.add_column("user_account", sa.Column("first_name", sa.String(length=255), nullable=True))
    op.add_column("user_account", sa.Column("middle_name", sa.String(length=255), nullable=True))
    # Старое единое ФИО раскладываем по частям, чтобы профиль открывался заполненным.
    op.execute(
        sa.text(
            "UPDATE user_account SET "
            "last_name = NULLIF(split_part(trim(display_name), ' ', 1), ''), "
            "first_name = NULLIF(split_part(trim(display_name), ' ', 2), ''), "
            "middle_name = NULLIF("
            "trim(substring(trim(display_name) FROM '^[^ ]+ +[^ ]+ +(.*)$')), ''"
            ") WHERE display_name IS NOT NULL AND trim(display_name) <> ''"
        )
    )


def downgrade() -> None:
    op.drop_column("user_account", "middle_name")
    op.drop_column("user_account", "first_name")
    op.drop_column("user_account", "last_name")
