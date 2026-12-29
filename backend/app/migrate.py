"""Применение миграций ядра и установленных внешних модулей.

Запускается перед backend (контейнер и dev-compose): собирает `version_locations`
из `migrations/versions` и папок миграций установленных модулей.
"""

from __future__ import annotations

from pathlib import Path

from alembic import command
from alembic.config import Config

from app.core.config import Settings, get_settings
from app.core.module_manager import installed_migration_locations


def build_config(settings: Settings | None = None) -> Config:
    """Конфиг Alembic с миграциями ядра и установленных модулей."""
    settings = settings or get_settings()
    backend_dir = Path(__file__).resolve().parents[1]
    config = Config(str(backend_dir / "alembic.ini"))
    locations = [backend_dir / "migrations" / "versions", *installed_migration_locations(settings)]
    config.set_main_option("script_location", str(backend_dir / "migrations"))
    config.set_main_option("version_locations", " ".join(str(path) for path in locations))
    config.attributes["db_url"] = settings.database_url
    return config


def apply_migrations(settings: Settings | None = None) -> None:
    """Применяет все ветки миграций; вызывается при старте и установке модуля."""
    # Внешние модули заводят свои ветки миграций; `heads` применяет все ветки.
    command.upgrade(build_config(settings), "heads")


def main() -> None:
    apply_migrations()


if __name__ == "__main__":
    main()
