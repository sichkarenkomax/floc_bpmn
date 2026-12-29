# Внешние модули FLOC

Здесь хранятся каталог и исходники модулей: один модуль — одна папка
`modules/<id>/` с паспортом `module.json`.

## Структура модуля в GitHub

```
modules/<id>/
  module.json        # id, name, version, description, min_core_version,
                     # permissions, backend, frontend_entry, migrations
  backend/           # пакет Python: __init__.py с create_module() -> ModuleSpec
  frontend/          # готовый JS-модуль (frontend_entry), использует window.FLOC_UI
  tests/, README.md
```

Опубликованные модули:

- `kb/` — «База знаний» (`kb.read`, `kb.edit`): пространства, папки и страницы,
  Markdown, оглавление, версии со статусами и сравнением, связи страниц,
  комментарии, права страниц и папок, привязка к диаграммам и элементам.
  Описание — [`kb/README.md`](kb/README.md).

`modules/catalog.json` перечисляет опубликованные версии: `id`, `name`,
`version`, `description`, `min_core_version`, `permissions`, `frontend_entry`,
`download_url` (архив tar.gz в GitHub Releases) и `sha256` архива.

## На сервере

Установленные модули лежат в `<каталог установки>/modules/installed/<id>/<version>/`,
состояние включения — в `modules/installed.json` и таблице `module_installation`.
Обновление ядра эти файлы не перезаписывает. После установки, включения или
выключения модуля перезапустите backend (в production — кнопкой в админке).

Полный контракт платформы, API и порядок работы — в
[`docs/MODULES.md`](../docs/MODULES.md).
