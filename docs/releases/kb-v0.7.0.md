# База знаний 0.7.0 (тег `kb-v0.7.0`)

**Дата выпуска:** 30.12.2026 · **Версия модуля:** 0.7.0 · **Минимальная версия ядра:** 0.7.3.

Изменения по обратной связи агентов, работавших с базой знаний через MCP.

## Защита от тихой потери текста

- `update_kb_page` и `create_kb_page` возвращают `content_length`,
  `content_sha256`, `changed`, `has_draft`, `status`, `draft_version_id`,
  `active_version_id` и `lint`. Клиент может сверить сохранённый текст.
- `get_kb_page` отдаёт `content_length`, `content_sha256`,
  `active_content_length`, `active_content_sha256`, `status` (`active`/`draft`),
  `draft_version_id`, `active_version_id` и `include_draft` (по умолчанию
  `true`).
- Новые инструменты `patch_kb_page` (`edits` или `old_text`/`new_text`) и
  `append_kb_page` позволяют писать длинные страницы кусками.
- `expected_sha256` в `update_kb_page`, `patch_kb_page` и `append_kb_page`
  возвращает ошибку конфликта, если страницу уже изменили после чтения.
- Лимит `content_md` один для REST и MCP: 512 КиБ UTF-8; он указан в описании
  инструментов.

## Таблицы и проверка Markdown

- Парсеры (`frontend/src/lib/markdown.ts` и `modules/kb/frontend/module.js`)
  понимают экранированный вертикальный разделитель в ячейке таблицы:
  `a\|b` остаётся одной ячейкой и показывается как `a|b`. Обратный слэш тоже
  экранируется.
- Визуальный редактор выгружает таблицу по числу колонок заголовка и не
  добивает лишние пустые колонки.
- Добавлены проверка `lint_markdown`, `POST /api/v1/kb/lint`, поле `lint` в
  ответах страницы/создания/изменения и MCP-инструмент `lint_md`. Правила:
  `MD-TABLE-001` — число колонок в строке не совпадает с заголовком,
  `MD-FENCE-001` — блок кода не закрыт. Предупреждения не блокируют
  сохранение и показываются в редакторе с номером строки.

## Поиск

- `search_kb` принимает `space`, `offset`, `snippet_length` и возвращает
  `total`, `offset`, `has_more` и `items`.

Архив: `kb-0.7.0.tar.gz` в этом релизе.
