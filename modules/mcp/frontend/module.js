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

const STYLE_ID = 'mcp-module-style';
const STYLES = `
.mcp { min-width: 0; }
.mcp input, .mcp select, .mcp textarea { width: 100%; padding: 7px 9px; border: 1px solid var(--border); border-radius: 0; background: var(--surface); color: var(--text); font: inherit; font-size: 13px; }
.mcp input:focus-visible, .mcp select:focus-visible, .mcp textarea:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; border-color: var(--accent); }
.mcp-form { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; align-items: end; padding: 16px; border: 1px solid var(--border); background: var(--surface); }
.mcp-field { display: flex; flex-direction: column; gap: 4px; color: var(--text-muted); font-size: 12px; }
.mcp-field > span { color: var(--text-muted); }
.mcp-field--wide, .mcp-form__actions, .mcp-form__hint { grid-column: 1 / -1; }
.mcp-form__actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.mcp-form__hint { margin: 0; color: var(--text-muted); font-size: 12px; }
.mcp-scopes { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 6px; max-height: 240px; overflow: auto; padding: 8px; border: 1px solid var(--border); background: var(--surface-muted); }
.mcp-check { display: flex; gap: 6px; align-items: flex-start; font-size: 12.5px; }
.mcp-check input[type='checkbox'] { width: auto; flex: none; margin-top: 2px; }
`;

function ensureStyles() {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) {
    return;
  }
  const node = document.createElement('style');
  node.id = STYLE_ID;
  node.textContent = STYLES;
  document.head.appendChild(node);
}

if (typeof document !== 'undefined') {
  ensureStyles();
}

/** Копирование работает и на http, где Clipboard API недоступен. */
async function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* пробуем запасной способ */
  }
  let area = null;
  try {
    area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.left = '-9999px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    area.setSelectionRange(0, area.value.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    if (area && area.parentNode) {
      area.parentNode.removeChild(area);
    }
  }
}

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
          type: 'http',
          url,
          headers: {
            Authorization: token ? `Bearer ${token}` : 'Bearer ${FLOC_API_KEY}',
          },
        },
      },
    },
    null,
    2,
  );
}

/** Вариант настройки, где ключ подставляет клиент из переменной окружения. */
function clientConfigEnv(url) {
  return clientConfig(url, '');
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
  const [copyError, setCopyError] = useState('');
  const [copiedKey, setCopiedKey] = useState('');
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

  async function copy(text, key) {
    setCopyError('');
    const ok = await copyText(text);
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((current) => (current === key ? '' : current));
      }, 2000);
    } else {
      setCopiedKey('');
      setCopyError(t('Не удалось скопировать. Выделите текст и скопируйте вручную.'));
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
              { type: 'button', className: 'btn btn--ghost', onClick: () => void copy(secret, 'token') },
              copiedKey === 'token' ? t('Скопировано') : t('Копировать ключ'),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'btn btn--ghost',
                onClick: () => void copy(clientConfig(endpointUrl(), secret), 'config'),
              },
              copiedKey === 'config' ? t('Скопировано') : t('Копировать настройку клиента'),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'btn btn--ghost',
                onClick: () => void copy(clientConfigEnv(endpointUrl()), 'config-env'),
                title: t('Ключ не попадёт в файл: клиент возьмёт его из переменной FLOC_API_KEY'),
              },
              copiedKey === 'config-env' ? t('Скопировано') : t('Копировать с FLOC_API_KEY'),
            ),
            h(
              'button',
              { type: 'button', className: 'btn btn--ghost', onClick: () => setSecret('') },
              t('Скрыть'),
            ),
          ),
          copyError ? h('p', { className: 'page-error', role: 'alert' }, copyError) : null,
        )
      : null,
    h(
      'form',
      { className: 'mcp-form', onSubmit: create },
      h(
        'label',
        { className: 'mcp-field' },
        h('span', null, t('Название')),
        h('input', {
          value: name,
          onChange: (event) => setName(event.target.value),
          placeholder: t('Например, Claude Desktop'),
          maxLength: 120,
        }),
      ),
      h(
        'label',
        { className: 'mcp-field' },
        h('span', null, t('Срок действия')),
        h(
          'select',
          { value: ttl, onChange: (event) => setTtl(event.target.value) },
          h('option', { value: '30' }, t('30 дней')),
          h('option', { value: '90' }, t('90 дней')),
          h('option', { value: '365' }, t('1 год')),
          h('option', { value: '0' }, t('Без срока')),
        ),
      ),
      h('span', { className: 'mcp-form__hint' }, t('Инструменты (области ключа)')),
      h(
        'div',
        { className: 'mcp-form__hint' },
        tools.length === 0
          ? h('p', { style: styles.hint }, t('Нет доступных инструментов.'))
          : h(
              'div',
              { className: 'mcp-scopes' },
              tools.map((tool) =>
                h(
                  'label',
                  { key: tool.name, className: 'mcp-check' },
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
      ),
      h(
        'div',
        { className: 'mcp-form__actions' },
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn--ghost',
            onClick: () => setScopes(scopes.length === tools.length ? [] : tools.map((tool) => tool.name)),
          },
          scopes.length === tools.length && tools.length > 0 ? t('Снять все') : t('Выбрать все'),
        ),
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
  const [copyError, setCopyError] = useState('');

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
    setCopyError('');
    void copyText(clientConfig(url)).then((ok) => {
      setCopied(ok);
      if (!ok) {
        setCopyError(t('Не удалось скопировать. Выделите текст и скопируйте вручную.'));
      }
    });
  }, [url]);

  return h(
    'div',
    { className: 'mcp', style: { display: 'flex', flexDirection: 'column', gap: '16px' } },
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
        'p',
        { style: styles.hint },
        t(
          'Ключ можно хранить в .env как FLOC_API_KEY: в настройке клиента он пишется как ${FLOC_API_KEY}. Клиент должен подставлять переменные окружения в заголовки. Передавайте ключ только по HTTPS (TLS на прокси).',
        ),
      ),
      h(
        'p',
        { style: styles.hint },
        t(
          'Точные имена инструментов — в таблице ниже и в tools/list. Клиент может добавить свой префикс, например mcp__floc__get_kb_page. Если после установки или обновления модуля инструменты не появились, перезапустите сессию клиента.',
        ),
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
      copyError ? h('p', { className: 'page-error', role: 'alert' }, copyError) : null,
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
