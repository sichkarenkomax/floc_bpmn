"""Применение и откат миграций ядра и установленных внешних модулей.

Запускается перед backend (контейнер и dev-compose): собирает `version_locations`
из `migrations/versions` и папок миграций установленных модулей. При удалении
модуля его ветка либо откатывается (`downgrade`), либо отвязывается от
`alembic_version` — иначе `upgrade heads` падает на старте backend.
"""

from __future__ import annotations

from pathlib import Path

from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory

from app.core.config import Settings, get_settings
from app.core.module_manager import find_installed, installed_migration_locations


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


def module_migration_state(
    settings: Settings, module_id: str
) -> tuple[tuple[str, ...], str | None]:
    """Ревизии миграций модуля и ревизия-родитель вне ветки модуля.

    Нужна при удалении: файлы модуля ещё на месте, поэтому ревизии видны
    Alembic. Пустой список значит, что миграций у модуля нет.
    """
    item = find_installed(settings, module_id)
    if item is None or item.manifest.migrations is None:
        return (), None
    folder = (item.root / item.manifest.migrations).resolve()
    if not folder.is_dir():
        return (), None
    script = ScriptDirectory.from_config(build_config(settings))
    revisions: dict[str, str | None] = {}
    for rev in script.walk_revisions():
        try:
            path = Path(rev.path).resolve()
        except (AttributeError, OSError):  # ревизия не из файла — не наша
            continue
        if not path.is_relative_to(folder):
            continue
        parent = rev.down_revision
        if isinstance(parent, (tuple, list)):
            parent = parent[0] if parent else None
        revisions[rev.revision] = parent if isinstance(parent, str) else None
    if not revisions:
        return (), None
    outside = {
        parent for parent in revisions.values() if parent is not None and parent not in revisions
    }
    parent_revision = outside.pop() if len(outside) == 1 else None
    return tuple(sorted(revisions)), parent_revision


def downgrade_module_migrations(settings: Settings, module_id: str) -> tuple[str, ...]:
    """Откатывает миграции модуля: таблицы модуля удаляются вместе с данными."""
    revisions, parent = module_migration_state(settings, module_id)
    if not revisions:
        return ()
    if parent is None:
        raise RuntimeError("ревизии модуля не связаны с ревизией ядра")
    command.downgrade(build_config(settings), parent)
    return revisions


def stamp_module_migrations(settings: Settings, module_id: str) -> bool:
    """Помечает миграции модуля применёнными без `upgrade`.

    Нужно после повторной установки модуля, данные которого сохранены: таблицы
    уже есть, и `upgrade` падает на `CREATE TABLE`.
    """
    revisions, _parent = module_migration_state(settings, module_id)
    if not revisions:
        return False
    script = ScriptDirectory.from_config(build_config(settings))
    heads = [head for head in script.get_heads() if head in revisions]
    if len(heads) != 1:
        return False
    command.stamp(build_config(settings), heads[0])
    return True


def stamp_core_migrations(settings: Settings | None = None) -> bool:
    """Помечает головную ревизию ядра применённой без `upgrade`.

    Нужно, когда `upgrade` упал на таблице модуля, а таблица ядра уже создалась:
    повторный `upgrade` падает на `CREATE TABLE` ревизии ядра.
    """
    settings = settings or get_settings()
    backend_dir = Path(__file__).resolve().parents[1]
    core_folder = (backend_dir / "migrations" / "versions").resolve()
    config = build_config(settings)
    script = ScriptDirectory.from_config(config)
    heads: list[str] = []
    for head in script.get_heads():
        try:
            path = Path(script.get_revision(head).path).resolve()
        except (AttributeError, OSError):  # ревизия не из файла — не наша
            continue
        if path.is_relative_to(core_folder):
            heads.append(head)
    if len(heads) != 1:
        return False
    command.stamp(config, heads[0])
    return True


def main() -> None:
    apply_migrations()


if __name__ == "__main__":
    main()
