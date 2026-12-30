# Модуль «MCP-сервер» (`mcp`)

**Версия:** 0.3.1 · **Минимальная версия ядра:** 0.7.3 · **Права:** `mcp.read`,
`mcp.write`.

MCP-сервер (Model Context Protocol) для агентов и внешних инструментов. Он
работает внутри backend FLOC и отдаёт JSON-RPC 2.0 по адресу
`POST /api/v1/mcp` (Streamable HTTP, ответ в JSON). Таблиц в БД у модуля нет.

## Установка

1. В админке откройте «Модули» и установите «MCP-сервер» из каталога.
2. Перезапустите backend (в production — кнопкой «Перезапустить»).
3. Выдайте права `mcp.read` и `mcp.write` пользователю или группе в кнопке
   «Права доступа». Администратор получает все права автоматически.

Архив для каталога: `mcp-0.3.1.tar.gz` в GitHub Releases модуля (тег
`mcp-v0.3.1`), ссылка и sha256 — в [`modules/catalog.json`](../catalog.json).

## Подключение

Нужен ключ доступа ядра (`floc_…`). Создайте его на странице `/m/mcp`, карточка
«Ключи доступа»: название, срок и области — список разрешённых инструментов.
Пустой список областей значит «все инструменты». Ключ виден только один раз.
Сессионный токен (`POST /api/v1/auth/login`) для внешних клиентов не
рекомендуется: у него нет областей.

```json
{
  "mcpServers": {
    "floc": {
      "type": "http",
      "url": "https://<хост>/api/v1/mcp",
      "headers": {"Authorization": "Bearer <токен>"}
    }
  }
}
```

Транспорт — `POST /api/v1/mcp` с JSON-RPC 2.0. Поддерживаются методы
`initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`,
`resources/list`, `prompts/list`. Ответы — обычный JSON; SSE не
используется.

## Инструменты

| Инструмент | Право | Назначение |
| --- | --- | --- |
| `list_diagrams` | `mcp.read` | Доступные диаграммы (`query`, `limit`) |
| `get_diagram` | `mcp.read` | Метаданные и BPMN XML диаграммы |
| `validate_xml` | `mcp.read` | Проверка BPMN XML по XSD и правилам FLOC |
| `validate_diagram` | `mcp.read` | Проверка сохранённой диаграммы |
| `create_diagram` | `mcp.write` | Создать диаграмму (`title`, `description`, `bpmn_xml`) |
| `save_diagram_xml` | `mcp.write` | Сохранить XML (`diagram_id`, `xml`, `expected_etag`) |
| `list_diagram_versions` | `mcp.read` | Версии диаграммы (`diagram_id`) |
| `get_diagram_version` | `mcp.read` | Текст выбранной версии (`diagram_id`, `version_id`) |

Модуль «База знаний» добавляет свои инструменты: `list_kb_spaces`, `search_kb`,
`get_kb_page`, `create_kb_page`, `update_kb_page`. Инструменты живут в реестре
ядра `app/core/mcp_tools.py`, поэтому модули не импортируют друг друга.

Вызов инструмента вне области ключа возвращает `isError` с текстом об области.
Список инструментов для страницы ключей — `GET /api/v1/mcp/tools`.

Доступ к диаграммам проверяет ACL ядра: пользователь видит только свои и
расшаренные схемы, изменять может только схемы с ролью редактора или выше.
Без права модуля инструмент возвращает `isError: true` с текстом причины.
Без токена или с истёкшей сессией — HTTP 401.

Пример запроса:

```bash
curl -s https://<хост>/api/v1/mcp \
  -H "Authorization: Bearer $FLOC_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## Ограничения

- `save_diagram_xml` отказывает, если диаграмма открыта для совместного
  редактирования (`CollabActive`).
- XML больше 5 МиБ не принимается.
- Отдельный stdio-транспорт не входит в модуль: сервер работает по HTTP.
