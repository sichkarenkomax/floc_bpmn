# Внешние модули FLOC

Платформа внешних модулей (этап 1, 28.12.2026) позволяет устанавливать модули
без пересборки ядра. Этап 2 (28.12.2026) добавил общий слой прав и переход из
модуля к элементу диаграммы.

## Хранение

- **GitHub:** `modules/<id>/` — исходники модуля, `modules/catalog.json` —
  каталог опубликованных версий.
- **Сервер:** `./modules` в каталоге установки (в production монтируется в
  backend как `/app/modules`). Установленные модули лежат в
  `modules/installed/<id>/<version>/`, состояние включения — в
  `modules/installed.json` и дублируется в таблице `module_installation`.

## Паспорт `module.json`

```json
{
  "id": "kb",
  "name": "База знаний",
  "version": "0.2.0",
  "description": "Документация процессов",
  "icon": "book",
  "min_core_version": "0.7.3",
  "permissions": [
    {"key": "kb.read", "title": "Чтение"},
    {"key": "kb.edit", "title": "Изменение"}
  ],
  "backend": "backend",
  "frontend_entry": "frontend/module.js",
  "migrations": "backend/migrations/versions"
}
```

- `icon` — значок модуля в левой панели: `book`, `terminal` или иное имя из
  `MODULE_ICONS` (`frontend/src/components/Layout.tsx`). Ядро отдаёт его в
  `GET /api/v1/modules`.
- `backend` — папка Python-пакета или `.py`-файл; в пакете `__init__.py`
  объявляет `create_module() -> ModuleSpec`.
- `frontend_entry` — готовый ES-модуль с компонентом по умолчанию; использует
  `window.FLOC_UI` (`React`, `apiRequest`, `t`, `diagramUrl`), чтобы не грузить
  вторую копию React.
- `migrations` — папка миграций Alembic модуля; подключается при старте
  (`python -m app.migrate`).

## Каталог `modules/catalog.json`

```json
{
  "modules": [
    {
      "id": "kb",
      "name": "База знаний",
      "version": "0.2.0",
      "description": "Документация процессов",
      "min_core_version": "0.7.3",
      "permissions": [{"key": "kb.read", "title": "Чтение"}],
      "frontend_entry": "frontend/module.js",
      "download_url": "https://github.com/.../kb-0.2.0.tar.gz",
      "sha256": "64 hex-символа"
    }
  ]
}
```

Архив `tar.gz` содержит `module.json` в корне (или в одной вложенной папке).
Перед распаковкой ядро проверяет sha256; ссылки и пути с `..` в архиве
запрещены.

### Публикация архива

Архив собирает `python scripts/build_module_archives.py`: он кладёт
`modules/dist/<id>-<version>.tar.gz` с корнем `<id>-<version>/`. Сборка
повторяемая, поэтому sha256 в каталоге не меняется от сборки к сборке.

`python scripts/build_module_archives.py --check` сверяет sha256 с
`modules/catalog.json` и завершается с кодом 1, если суммы разные.

Workflow `.github/workflows/modules.yml` собирает архивы при публикации
релиза и загружает их в этот релиз. Без архива в релизе `download_url`
отдаёт 404, и установка из админки не работает.

### Обновление модуля

В каталоге одна действующая версия модуля. Если версия в каталоге новее
установленной, админка показывает «есть обновление» и кнопку «Обновить до
vX». Установка новой версии заменяет папку `installed/<id>/<ver>`, удаляет
старую версию, переключает состояние и сразу перезагружает код модуля;
миграции модуля применяются при установке (и при старте через
`python -m app.migrate`).

## Права модулей (этап 2)

Права перечисляются в `permissions` паспорта. Выданные права хранятся в
таблице `module_permission_grant` (`module_id`, `permission_key`,
`subject_type = user|group`, `subject_id`). Администратор имеет все права
включённых модулей без отдельной выдачи. Обычный пользователь получает право
лично или как участник группы доступа; вложенность групп права не наследует.

Backend модуля проверяет право через контракт ядра:

```python
from fastapi import Depends
from app.core.contracts import require_module_permission

@router.get(
    "/pages",
    dependencies=[Depends(require_module_permission("kb", "kb.read"))],
)
async def list_pages(): ...
```

Для проверки внутри обработчика доступны `has_module_permission(session,
principal, module_id, permission_key)` и `granted_permission_keys(...)`.
Без права API отвечает `403` с кодом `ModulePermissionDenied`, для
выключенного модуля — `404 ModuleNotEnabled`.

`GET /api/v1/modules` отдаёт для каждого включённого модуля объявленные
`permissions` и доступные текущему пользователю `granted_permissions`
(у администратора — все). Без токена список остаётся публичным, но
`granted_permissions` пуст.

Управление правами — только для администратора:

- `GET /api/v1/admin/modules/{id}/permissions` — объявленные права и выданные
  пользователи/группы;
- `POST /api/v1/admin/modules/{id}/permissions/{key}/grants` — выдать право:
  `{"subject_type": "user"|"group", "subject_id": "..."}`;
- `DELETE /api/v1/admin/modules/{id}/permissions/{key}/grants/{user|group}/{subject_id}`
  — отозвать право.

Права доступны и для установленного, но выключенного модуля. В админке это
кнопка «Права доступа» у установленного модуля.

## Переход к элементу диаграммы (этап 2)

Ссылка на диаграмму с выбранным элементом:

```
/d/{diagramId}?element={elementId}
```

После загрузки схемы редактор выбирает элемент, прокручивает холст к нему и
открывает инспектор. Если элемента нет, показывается уведомление. Модуль
строит такую ссылку через `window.FLOC_UI.diagramUrl(diagramId, elementId)`
(или `diagramElementUrl` в `src/lib/diagram-links.ts`); backend модуля может
положить этот путь в `url` уведомления `notify(...)`. Доступ к диаграмме
по-прежнему проверяет ядро (ACL диаграммы и папок).

## API

- `GET /api/v1/modules` — включённые модули для меню, страниц и диагностики.
- `GET /api/v1/modules/{id}/assets/{path}` — файлы интерфейса модуля.
- `GET /api/v1/admin/modules?refresh=true` — каталог и установленные модули.
- `POST /api/v1/admin/modules/{id}/install` — установить или обновить.
- `POST /api/v1/admin/modules/{id}/enable|disable` — включить/выключить.
- `POST /api/v1/admin/modules/{id}/uninstall` — удалить код. Тело
  `{"drop_data": false}` (по умолчанию) сохраняет таблицы и данные модуля:
  `alembic_version` возвращается к ревизии ядра. Тело `{"drop_data": true}`
  откатывает миграции модуля: таблицы и данные удаляются.
  Если модуль ставил свои таблицы, после сохранения данных повторная
  установка вернёт только код, а данные останутся на месте.
- `POST /api/v1/admin/modules/restart` — перезапустить backend через updater
  (production). Для модулей перезапуск не нужен.

Все действия требуют прав администратора. Установка, включение, выключение,
обновление и удаление сразу применяются в работающем backend: роуты модуля
подключаются или снимаются без перезапуска, а миграции модуля применяются при
установке или включении.

## Модуль «База знаний» (этап 3)

Исходники — `modules/kb/`, контракт и API — `modules/kb/README.md`. Модуль
объявляет права `kb.read` и `kb.edit`, таблицы `kb_space`, `kb_folder`,
`kb_page`, `kb_page_version`, `kb_page_link`, `kb_page_ref`, `kb_page_comment`
и `kb_acl`, миграции `kb0001` и `kb0002` (ветка от `0025`;
`python -m app.migrate` применяет все ветки — `alembic upgrade heads`).

- Пространства, папки и страницы; поиск по заголовку и тексту, фильтр по
  диаграмме и элементу (`/api/v1/kb/pages?diagram_id=...&element_id=...`).
- Дерево папок слева; страницу можно перенести в другую папку. Удаление папки
  переносит вложенные папки и страницы выше.
- Редактор с двумя панелями: Markdown и живой предпросмотр. Переключатель
  «Только текст» оставляет одну панель. Оглавление строится по заголовкам
  (`toc` в ответе страницы) и прокручивает к разделу.
- История версий: каждая смена текста или заголовка создаёт версию. Статусы
  `draft` (в разработке), `review` (на согласовании), `active` (действующая);
  просмотр открывает действующую версию. У версии задают автора, удаляют её
  (не действующую и не последнюю), сравнивают с другой версией (серверный diff)
  и восстанавливают как новую.
- Вкладки страницы: содержание, версии, комментарии, связи, права.
- Страницы связываются друг с другом; комментарии пишут вне режима редактора.
- Права страниц и папок: правило — объект (`page`/`folder`), субъект
  (`user`/`group`) и роль `viewer`/`editor`. Правила папки наследуются, старшая
  роль побеждает; без правил действуют права модуля.
- Привязка страницы к диаграмме или элементу; ссылка строится через
  `window.FLOC_UI.diagramUrl`.
- Интерфейс — `/m/kb` (`frontend/module.js`, готовый ES-модуль без сборки).
- Инструменты MCP (`modules/kb/backend/mcp.py`): `list_kb_spaces`, `search_kb`,
  `get_kb_page`, `create_kb_page`, `update_kb_page`. Права — `kb.read` и
  `kb.edit`; области ключа проверяет ядро.

## Модуль «MCP-сервер»

Исходники — `modules/mcp/`, контракт и подключение — `modules/mcp/README.md`.
Модуль объявляет права `mcp.read` и `mcp.write`, таблиц в БД нет. Точка входа —
`POST /api/v1/mcp` (JSON-RPC 2.0, Streamable HTTP с ответом JSON); без
Bearer-ключа — 401, без права модуля или без области ключа инструмент
возвращает `isError`.

Инструменты берутся из реестра ядра `app/core/mcp_tools.py`:

- `list_diagrams`, `get_diagram`, `validate_xml`, `validate_diagram` —
  чтение и проверки, `mcp.read`.
- `create_diagram`, `save_diagram_xml` — изменение, `mcp.write`.
- `list_diagram_versions`, `get_diagram_version` — версии диаграмм, `mcp.read`.
- Инструменты базы знаний — из модуля `kb` (см. выше).

Модули не импортируют друг друга: каждый регистрирует инструменты в реестре
через `register_tools`, ядро чистит реестр при удалении модуля
(`prune_modules`).

Интерфейс — `/m/mcp` (`frontend/module.js`): адрес точки входа, инструменты из
`GET /api/v1/mcp/tools`, права и готовая настройка клиента.

### Ключи доступа

Ключи выдаёт ядро (`/api/v1/tokens`), модуль их не хранит:

- `GET /api/v1/tokens` — список ключей без секрета;
- `POST /api/v1/tokens` — создать: `{"name": "Агент", "expires_in_days": 90,
  "scopes": ["search_kb", "get_kb_page"]}`. Секрет `floc_…` возвращается один
  раз;
- `DELETE /api/v1/tokens/{id}` — отозвать, ответ `200 {"id": "..."}`.

Пустой список `scopes` значит «все инструменты». Вызов вне области возвращает
`isError` с текстом об области. На странице `/m/mcp` есть карточка «Ключи
доступа»: название, срок, флажки по инструментам, «Выбрать все», показ и
копирование ключа, таблица ключей с отзывом.

## Что дальше

- Развитие модуля «База знаний»: вложения, совместное редактирование, импорт
  из Confluence/Notion, ссылки на страницы из заметок диаграмм.
- Развитие MCP-модуля: отдельный stdio-транспорт, инструменты комментариев,
  поиска по комментариям и симуляции.
- Следующие внешние модули — по идеям из `docs/module-ideas/`.
