// Модуль «MCP-сервер»: страница `/m/mcp`.
// Готовый ES-модуль без сборки. Использует общий runtime ядра
// `window.FLOC_UI` (React, apiRequest, t), поэтому вторая копия React
// в архив не попадает. Страница показывает адрес, инструменты и выдаёт
// ключи доступа с выбором инструментов (областей).

const runtime = window.FLOC_UI;
if (!runtime) {
  throw new Error('FLOC_UI runtime is not available');
}

const { React, apiRequest, t } = runtime;
const { useCallback, useEffect, useState } = React;
const h = React.createElement;

// Стили держим в модуле: общий CSS ядра не меняется. Скруглений нет.
const styles = {
  head: { display: 'flex', flexDirection: 'column', gap: '6px' },
  title: { margin: 0, fontSize: '20px' },
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
    padding: '16px',
    border: '1px solid var(--border)',
    background: 'var(--surface)',
  },
  cardTitle: { margin: 0, fontSize: '15px' },
  endpoint: {
    margin: 0,
    padding: '8px 10px',
    background: 'var(--surface-muted)',
    overflowX: 'auto',
    fontSize: '13px',
  },
  actions: { display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: '13px' },
  cell: {
    padding: '8px 10px',
    borderBottom: '1px solid var(--border)',
    textAlign: 'left',
    verticalAlign: 'top',
  },
  field: { display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12.5px' },
  secret: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    padding: '10px',
    border: '1px solid var(--accent)',
    background: 'var(--accent-soft)',
    fontSize: '13px',
  },
  code: { fontFamily: 'var(--font-mono)', wordBreak: 'break-all' },
  scopes: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))',
    gap: '6px',
    maxHeight: '240px',
    overflow: 'auto',
    padding: '8px',
    border: '1px solid var(--border)',
    background: 'var(--surface-muted)',
  },
  check: { display: 'flex', gap: '6px', alignItems: 'flex-start', fontSize: '12.5px' },
  hint: { margin: 0, color: 'var(--text-muted)', fontSize: '12px' },
};

/** Адрес JSON-RPC точки входа: тот же хост, что у интерфейса. */
function endpointUrl() {
  return `${window.location.origin}/api/v1/mcp`;
}

/** Пример настройки клиента MCP: адрес и заголовок авторизации. */
function clientConfig(url, token) {
  return JSON.stringify(
    {
      mcpServers: {
        floc: {
          url,
          headers: { Authorization: `Bearer ${token || '<ключ доступа>'}` },
        },
      },
    },
    null,
    2,
  );
}

async function fetchTools() {
  const payload = await apiRequest('/mcp/tools');
  const items = payload && Array.isArray(payload.items) ? payload.items : [];
  return items;
}

function formatDate(value) {
  if (!value) {
    return '—';
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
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
        h('th', { scope: 'col', style: styles.cell }, t('Модуль')),
        h('th', { scope: 'col', style: styles.cell }, t('Описание')),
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
          h(
            'td',
            { style: styles.cell },
            `${tool.module}${tool.kind === 'write' ? ' · ' + t('изменение') : ''}`,
          ),
          h('td', { style: styles.cell }, tool.description || ''),
        ),
      ),
    ),
  );
}

function TokensCard({ tools }) {
  const [tokens, setTokens] = useState([]);
  const [name, setName] = useState('');
  const [ttl, setTtl] = useState('90');
  const [scopes, setScopes] = useState([]);
  const [secret, setSecret] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    const items = await apiRequest('/tokens');
    setTokens(Array.isArray(items) ? items : []);
  }, []);

  useEffect(() => {
    reload().catch(() => setError(t('Не удалось загрузить ключи доступа.')));
  }, [reload]);

  function toggleScope(toolName) {
    setScopes((current) =>
      current.includes(toolName)
        ? current.filter((item) => item !== toolName)
        : [...current, toolName],
    );
  }

  async function create(event) {
    event.preventDefault();
    if (!name.trim()) {
      setError(t('Укажите название ключа.'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const created = await apiRequest('/tokens', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          scopes,
          ttl_days: Number(ttl) || 0,
        }),
      });
      setSecret(created.token);
      setName('');
      setScopes([]);
      await reload();
    } catch (reason) {
      setError(t('Не удалось создать ключ. Проверьте права на выбранные инструменты.'));
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id) {
    setBusy(true);
    setError('');
    try {
      await apiRequest(`/tokens/${encodeURIComponent(id)}`, { method: 'DELETE' });
      await reload();
    } catch (reason) {
      setError(t('Не удалось отозвать ключ.'));
    } finally {
      setBusy(false);
    }
  }

  function copy(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      void navigator.clipboard.writeText(text);
    }
  }

  return h(
    'section',
    { style: styles.card },
    h('h2', { style: styles.cardTitle }, t('Ключи доступа')),
    h(
      'p',
      { style: styles.hint },
      t(
        'Ключ заменяет пароль в заголовке Authorization. Выберите инструменты, которые ключ сможет вызывать; без выбора ключ работает со всеми доступными инструментами.',
      ),
    ),
    secret
      ? h(
          'div',
          { style: styles.secret, role: 'status' },
          h('strong', null, t('Ключ создан. Он показывается один раз — скопируйте его сейчас.')),
          h(
            'div',
            { style: styles.actions },
            h('code', { style: styles.code }, secret),
            h(
              'button',
              { type: 'button', className: 'btn btn--ghost', onClick: () => copy(secret) },
              t('Копировать ключ'),
            ),
            h(
              'button',
              { type: 'button', className: 'btn btn--ghost', onClick: () => copy(clientConfig(endpointUrl(), secret)) },
              t('Копировать настройку клиента'),
            ),
            h(
              'button',
              { type: 'button', className: 'btn btn--ghost', onClick: () => setSecret('') },
              t('Скрыть'),
            ),
          ),
        )
      : null,
    h(
      'form',
      { style: styles.card, onSubmit: create },
      h(
        'label',
        { style: styles.field },
        t('Название'),
        h('input', {
          value: name,
          onChange: (event) => setName(event.target.value),
          placeholder: t('Например, Claude Desktop'),
          maxLength: 120,
        }),
      ),
      h(
        'label',
        { style: styles.field },
        t('Срок действия'),
        h(
          'select',
          { value: ttl, onChange: (event) => setTtl(event.target.value) },
          h('option', { value: '30' }, t('30 дней')),
          h('option', { value: '90' }, t('90 дней')),
          h('option', { value: '365' }, t('1 год')),
          h('option', { value: '0' }, t('Без срока')),
        ),
      ),
      h('span', { style: styles.hint }, t('Инструменты (области ключа)')),
      tools.length === 0
        ? h('p', { style: styles.hint }, t('Нет доступных инструментов.'))
        : h(
            'div',
            { style: styles.scopes },
            tools.map((tool) =>
              h(
                'label',
                { key: tool.name, style: styles.check },
                h('input', {
                  type: 'checkbox',
                  checked: scopes.includes(tool.name),
                  onChange: () => toggleScope(tool.name),
                }),
                h(
                  'span',
                  null,
                  h('code', null, tool.name),
                  h('br'),
                  tool.description || '',
                ),
              ),
            ),
          ),
      h(
        'div',
        { style: styles.actions },
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn--ghost',
            onClick: () => setScopes(scopes.length === tools.length ? [] : tools.map((tool) => tool.name)),
          },
          scopes.length === tools.length && tools.length > 0 ? t('Снять все') : t('Выбрать все'),
        ),
      ),
      h(
        'div',
        { style: styles.actions },
        h(
          'button',
          { type: 'submit', className: 'btn btn--primary', disabled: busy },
          busy ? t('Создание…') : t('Создать ключ'),
        ),
      ),
    ),
    error ? h('p', { className: 'page-error', role: 'alert' }, error) : null,
    tokens.length === 0
      ? h('p', { style: styles.hint }, t('Ключей пока нет.'))
      : h(
          'table',
          { style: styles.table },
          h(
            'thead',
            null,
            h(
              'tr',
              null,
              h('th', { scope: 'col', style: styles.cell }, t('Название')),
              h('th', { scope: 'col', style: styles.cell }, t('Префикс')),
              h('th', { scope: 'col', style: styles.cell }, t('Инструменты')),
              h('th', { scope: 'col', style: styles.cell }, t('Создан')),
              h('th', { scope: 'col', style: styles.cell }, t('Использован')),
              h('th', { scope: 'col', style: styles.cell }, ''),
            ),
          ),
          h(
            'tbody',
            null,
            tokens.map((item) =>
              h(
                'tr',
                { key: item.id },
                h('td', { style: styles.cell }, item.name),
                h('td', { style: styles.cell }, h('code', null, `${item.prefix}…`)),
                h(
                  'td',
                  { style: styles.cell },
                  item.scopes.length === 0 ? t('Все доступные') : item.scopes.join(', '),
                ),
                h('td', { style: styles.cell }, formatDate(item.created_at)),
                h('td', { style: styles.cell }, formatDate(item.last_used_at)),
                h(
                  'td',
                  { style: styles.cell },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn--ghost',
                      disabled: busy,
                      onClick: () => void revoke(item.id),
                    },
                    t('Отозвать'),
                  ),
                ),
              ),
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
          'Точка входа для агентов и внешних инструментов: диаграммы и версии, проверки BPMN, страницы базы знаний.',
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
        t('Протокол JSON-RPC 2.0. Авторизация: заголовок Authorization с ключом доступа ниже.'),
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
    error ? h('p', { className: 'page-error', role: 'alert' }, error) : null,
    h(TokensCard, { tools }),
    h(
      'section',
      { style: styles.card },
      h('h2', { style: styles.cardTitle }, t('Инструменты')),
      !error && tools.length === 0
        ? h('p', { style: styles.hint }, t('Загружаю список инструментов…'))
        : null,
      tools.length > 0 ? h(ToolsTable, { tools }) : null,
    ),
    h(
      'section',
      { style: styles.card },
      h('h2', { style: styles.cardTitle }, t('Права')),
      h(
        'p',
        { style: styles.hint },
        t(
          'Вызов инструмента требует права mcp.read и права самого модуля (mcp.write для изменения диаграмм, kb.read и kb.edit для базы знаний). Права выдаются в админке, раздел «Модули».',
        ),
      ),
    ),
  );
}
