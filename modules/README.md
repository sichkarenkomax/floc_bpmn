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

## Релизы модулей

- Модуль выпускается отдельным тегом GitHub: `kb-v<версия>` или
  `mcp-v<версия>`, например `kb-v0.6.0` и `mcp-v0.3.1`. Тег продукта `v0.7.x`
  ставится только при изменении ядра или требования нового API ядра.
- Пуш такого тега запускает workflow «модули»: он собирает архивы, сверяет
  `sha256` с каталогом, создаёт GitHub Release с заметками из
  `docs/releases/<тег>.md` и загружает архив только этого модуля.
- `download_url` в каталоге указывает на тег модуля; после выпуска обновите
  `version`, `download_url` и `sha256` в `modules/catalog.json` в `main`.
- Старые теги и архивы не удаляются: ссылки в каталоге должны оставаться
  неизменными.

## На сервере

Установленные модули лежат в `<каталог установки>/modules/installed/<id>/<version>/`,
состояние включения — в `modules/installed.json` и таблице `module_installation`.
Обновление ядра эти файлы не перезаписывает. После установки, включения или
выключения модуля перезапустите backend (в production — кнопкой в админке).

Полный контракт платформы, API и порядок работы — в
[`docs/MODULES.md`](../docs/MODULES.md).
