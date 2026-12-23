"""Администратор из установки: ФИО не совпадает с логином.

Revision ID: 0022
Revises: 0021
Create Date: 2026-12-23
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0022"
down_revision: str | None = "0021"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        sa.text(
            "UPDATE user_account SET display_name = 'Администратор' "
            "WHERE is_admin = true AND username IS NOT NULL "
            "AND lower(display_name) = lower(username)"
        )
    )


def downgrade() -> None:
    # Данные не восстанавливаем: прежнее значение (логин) было ошибкой.
    pass
