// Модуль «MCP-сервер»: страница `/m/mcp`.
// Готовый ES-модуль без сборки. Использует общий runtime ядра
// `window.FLOC_UI` (React, apiRequest, t), поэтому вторая копия React
// в архив не попадает. Страница только описывает точку входа и инструменты:
// сами вызовы делает агент или внешний инструмент.

const runtime = window.FLOC_UI;
if (!runtime) {
  throw new Error('FLOC_UI runtime is not available');
}

const { React, apiRequest, t } = runtime;
const { useCallback, useEffect, useState } = React;
const h = React.createElement;

// Стили держим в модуле: общий CSS ядра не меняется.
const styles = {
  head: { display: 'flex', flexDirection: 'column', gap: '6px' },
  title: { margin: 0, fontSize: '20px' },
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
    padding: '16px',
    border: '1px solid var(--border)',
    borderRadius: 'var(--radius-sm)',
    background: 'var(--surface)',
  },
  cardTitle: { margin: 0, fontSize: '15px' },
  endpoint: {
    margin: 0,
    padding: '8px 10px',
    borderRadius: 'var(--radius-sm)',
    background: 'var(--surface-muted)',
    overflowX: 'auto',
    fontSize: '13px',
  },
  actions: { display: 'flex', flexWrap: 'wrap', gap: '8px' },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: '13px' },
  cell: {
    padding: '8px 10px',
    borderBottom: '1px solid var(--border)',
    textAlign: 'left',
    verticalAlign: 'top',
  },
};

/** Адрес JSON-RPC точки входа: тот же хост, что у интерфейса. */
function endpointUrl() {
  return `${window.location.origin}/api/v1/mcp`;
}

/** Пример настройки клиента MCP: адрес и заголовок авторизации. */
function clientConfig(url) {
  return JSON.stringify(
    {
      mcpServers: {
        floc: {
          url,
          headers: { Authorization: 'Bearer <личный токен FLOC>' },
        },
      },
    },
    null,
    2,
  );
}

/** Список инструментов через JSON-RPC `tools/list`. */
async function fetchTools() {
  const payload = await apiRequest('/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });
  if (payload && payload.error) {
    throw new Error(payload.error.message || t('Ошибка протокола MCP.'));
  }
  const tools = payload && payload.result && payload.result.tools;
  return Array.isArray(tools) ? tools : [];
}

function requiredParams(tool) {
  const schema = tool && tool.inputSchema;
  const required = schema && Array.isArray(schema.required) ? schema.required : [];
  return required.join(', ');
}

function ToolsTable({ tools }) {
  return h(
    'table',
    { style: styles.table },
    h(
      'thead',
      null,
      h(
        'tr',
        null,
        h('th', { scope: 'col', style: styles.cell }, t('Инструмент')),
        h('th', { scope: 'col', style: styles.cell }, t('Описание')),
        h('th', { scope: 'col', style: styles.cell }, t('Обязательные параметры')),
      ),
    ),
    h(
      'tbody',
      null,
      tools.map((tool) =>
        h(
          'tr',
          { key: tool.name },
          h('td', { style: styles.cell }, h('code', null, tool.name)),
          h('td', { style: styles.cell }, tool.description || ''),
          h('td', { style: styles.cell }, requiredParams(tool) || '—'),
        ),
      ),
    ),
  );
}

export default function McpModule() {
  const url = endpointUrl();
  const [tools, setTools] = useState([]);
  const [error, setError] = useState(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    setError(null);
    fetchTools()
      .then((items) => {
        if (active) {
          setTools(items);
        }
      })
      .catch((reason) => {
        if (!active) {
          return;
        }
        const status = reason && typeof reason.status === 'number' ? reason.status : 0;
        if (status === 403) {
          setError(t('Нет права mcp.read. Выдайте право в админке, раздел «Модули».'));
        } else {
          setError(t('Не удалось получить список инструментов.'));
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const copyConfig = useCallback(() => {
    const write =
      navigator.clipboard && navigator.clipboard.writeText
        ? navigator.clipboard.writeText(clientConfig(url))
        : Promise.reject(new Error('clipboard'));
    void write.then(
      () => setCopied(true),
      () => setCopied(false),
    );
  }, [url]);

  return h(
    'div',
    { style: { display: 'flex', flexDirection: 'column', gap: '16px' } },
    h(
      'header',
      { style: styles.head },
      h('h1', { style: styles.title }, t('MCP-сервер')),
      h(
        'p',
        { className: 'page__subtitle' },
        t(
          'Точка входа для агентов и внешних инструментов: чтение и создание диаграмм, сохранение XML, проверки BPMN.',
        ),
      ),
    ),
    h(
      'section',
      { style: styles.card },
      h('h2', { style: styles.cardTitle }, t('Адрес')),
      h('p', { style: styles.endpoint }, h('code', null, url)),
      h(
        'p',
        { className: 'page__subtitle' },
        t('Протокол JSON-RPC 2.0. Авторизация: заголовок Authorization с личным токеном.'),
      ),
      h(
        'div',
        { style: styles.actions },
        h(
          'button',
          { type: 'button', className: 'btn btn--ghost', onClick: copyConfig },
          copied ? t('Скопировано') : t('Скопировать настройку клиента'),
        ),
      ),
    ),
    h(
      'section',
      { style: styles.card },
      h('h2', { style: styles.cardTitle }, t('Инструменты')),
      error ? h('p', { className: 'page-error', role: 'alert' }, error) : null,
      !error && tools.length === 0
        ? h('p', { className: 'empty-state__text' }, t('Загружаю список инструментов…'))
        : null,
      tools.length > 0 ? h(ToolsTable, { tools }) : null,
    ),
    h(
      'section',
      { style: styles.card },
      h('h2', { style: styles.cardTitle }, t('Права')),
      h(
        'p',
        { className: 'page__subtitle' },
        t(
          'Чтение требует права mcp.read, изменение диаграмм — mcp.write. Права выдаются в админке, раздел «Модули».',
        ),
      ),
    ),
  );
}
