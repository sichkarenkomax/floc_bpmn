// Модуль «База знаний»: готовый ES-модуль для страницы `/m/kb`.
// Использует общий runtime ядра `window.FLOC_UI` (React, apiRequest, t, diagramUrl),
// поэтому вторая копия React в архив не попадает. HTML не исполняется: Markdown
// разбирается в токены и рисуется React-элементами.

const runtime = window.FLOC_UI;
if (!runtime) {
  throw new Error('FLOC_UI runtime is not available');
}

const { React, apiRequest, t, diagramUrl } = runtime;
const { useCallback, useEffect, useMemo, useRef, useState } = React;
const h = React.createElement;

// --- Ссылки и картинки -----------------------------------------------------

function hasUnsafeCharacters(value) {
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code < 0x20 || code === 0x7f || char === '\\') {
      return true;
    }
  }
  return false;
}

function isSafeUrl(url) {
  const trimmed = String(url || '').trim();
  if (trimmed === '' || hasUnsafeCharacters(trimmed) || trimmed.startsWith('//')) {
    return false;
  }
  if (
    trimmed.startsWith('/') ||
    trimmed.startsWith('#') ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('../')
  ) {
    return true;
  }
  return /^(https?:|mailto:)/i.test(trimmed);
}

function isAllowedImageUrl(url) {
  const trimmed = String(url || '').trim();
  if (trimmed === '' || hasUnsafeCharacters(trimmed) || trimmed.startsWith('//')) {
    return false;
  }
  if (
    trimmed.startsWith('/') ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('../') ||
    trimmed.startsWith('#')
  ) {
    return true;
  }
  if (/^data:image\/(png|jpeg|webp|gif);base64,[a-z0-9+/=]+$/i.test(trimmed)) {
    return true;
  }
  try {
    const parsed = new URL(trimmed, window.location.origin);
    if (parsed.protocol === 'https:') {
      return true;
    }
    return parsed.protocol === 'http:' && parsed.hostname === window.location.hostname;
  } catch {
    return false;
  }
}

// --- Markdown: разбор и отрисовка -----------------------------------------

const HEADING_PATTERN = /^(#{1,6})\s+(.*)$/;
const UNORDERED_PATTERN = /^[-*+]\s+(.*)$/;
const ORDERED_PATTERN = /^\d{1,3}[.)]\s+(.*)$/;
const CHECKBOX_PATTERN = /^\[([ xX])]\s+(.*)$/;
const FENCE_PATTERN = /^\s*(`{3,}|~{3,})\s*([\w+-]*)\s*$/;
const HR_PATTERN = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE_PATTERN = /^\s*>\s?(.*)$/;
const TABLE_SEPARATOR_CELL = /^:?-{3,}:?$/;
const INLINE_PATTERN =
  /(!\[([^\]\n]*)]\(([^)\s]+)\))|(\[([^\]\n]*)]\(([^)\s]+)\))|(\*\*([^*\n]+)\*\*)|(\*([^*\n]+)\*)|(`([^`\n]+)`)/g;

function parseInline(line) {
  const tokens = [];
  let plain = '';
  let cursor = 0;
  const flushPlain = () => {
    if (plain !== '') {
      tokens.push({ kind: 'text', value: plain });
      plain = '';
    }
  };
  INLINE_PATTERN.lastIndex = 0;
  let match = INLINE_PATTERN.exec(line);
  while (match) {
    const start = match.index;
    if (start > cursor) {
      plain += line.slice(cursor, start);
    }
    cursor = match.index + match[0].length;
    if (match[2] !== undefined) {
      flushPlain();
      tokens.push({ kind: 'image', value: match[2], url: match[3] || '' });
    } else if (match[5] !== undefined) {
      const url = match[6] || '';
      flushPlain();
      tokens.push({ kind: 'link', value: match[5] === '' ? url : match[5], url });
    } else if (match[8] !== undefined) {
      flushPlain();
      tokens.push({ kind: 'strong', value: match[8] });
    } else if (match[10] !== undefined) {
      flushPlain();
      tokens.push({ kind: 'em', value: match[10] });
    } else if (match[12] !== undefined) {
      flushPlain();
      tokens.push({ kind: 'code', value: match[12] });
    }
    match = INLINE_PATTERN.exec(line);
  }
  if (cursor < line.length) {
    plain += line.slice(cursor);
  }
  flushPlain();
  return tokens;
}

function splitTableRow(line) {
  let value = line.trim();
  if (value.startsWith('|')) {
    value = value.slice(1);
  }
  if (value.endsWith('|')) {
    value = value.slice(0, -1);
  }
  return value.split('|').map((cell) => cell.trim());
}

function isTableStart(lines, index) {
  const header = lines[index] || '';
  const separator = lines[index + 1] || '';
  if (!header.includes('|') || !separator.includes('|')) {
    return false;
  }
  const headerCells = splitTableRow(header);
  const separatorCells = splitTableRow(separator);
  return (
    headerCells.length > 0 &&
    headerCells.length === separatorCells.length &&
    separatorCells.every((cell) => TABLE_SEPARATOR_CELL.test(cell.trim()))
  );
}

function parseTable(lines, index) {
  if (!isTableStart(lines, index)) {
    return null;
  }
  const headers = splitTableRow(lines[index] || '');
  const separator = splitTableRow(lines[index + 1] || '');
  const align = separator.map((cell) => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) {
      return 'center';
    }
    if (left) {
      return 'left';
    }
    if (right) {
      return 'right';
    }
    return null;
  });
  const rows = [];
  let next = index + 2;
  while (next < lines.length && (lines[next] || '').includes('|')) {
    const cells = splitTableRow(lines[next] || '');
    if (cells.every((cell) => cell.trim() === '')) {
      break;
    }
    rows.push(cells.map(parseInline));
    next += 1;
  }
  return {
    block: { kind: 'table', align, headers: headers.map(parseInline), rows },
    next,
  };
}

function startsBlock(lines, index) {
  const line = lines[index] || '';
  return (
    FENCE_PATTERN.test(line) ||
    HEADING_PATTERN.test(line) ||
    HR_PATTERN.test(line) ||
    QUOTE_PATTERN.test(line) ||
    UNORDERED_PATTERN.test(line) ||
    ORDERED_PATTERN.test(line) ||
    isTableStart(lines, index)
  );
}

function parseMarkdown(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] || '';
    if (line.trim() === '') {
      index += 1;
      continue;
    }
    const fence = FENCE_PATTERN.exec(line);
    if (fence) {
      const marker = fence[1] || '```';
      const language = fence[2] || '';
      const code = [];
      index += 1;
      while (index < lines.length && !(lines[index] || '').trim().startsWith(marker)) {
        code.push(lines[index] || '');
        index += 1;
      }
      if (index < lines.length) {
        index += 1;
      }
      blocks.push({ kind: 'code', language, code: code.join('\n') });
      continue;
    }
    const heading = HEADING_PATTERN.exec(line);
    if (heading) {
      blocks.push({
        kind: 'heading',
        level: (heading[1] || '').length,
        inlines: parseInline(heading[2] || ''),
      });
      index += 1;
      continue;
    }
    if (HR_PATTERN.test(line)) {
      blocks.push({ kind: 'hr' });
      index += 1;
      continue;
    }
    if (QUOTE_PATTERN.test(line)) {
      const quoteLines = [];
      while (index < lines.length) {
        const quote = QUOTE_PATTERN.exec(lines[index] || '');
        if (!quote) {
          break;
        }
        quoteLines.push(quote[1] || '');
        index += 1;
      }
      blocks.push({ kind: 'blockquote', blocks: parseMarkdown(quoteLines.join('\n')) });
      continue;
    }
    const table = parseTable(lines, index);
    if (table) {
      blocks.push(table.block);
      index = table.next;
      continue;
    }
    const unordered = UNORDERED_PATTERN.exec(line);
    const ordered = ORDERED_PATTERN.exec(line);
    if (unordered || ordered) {
      const orderedList = Boolean(ordered);
      const items = [];
      while (index < lines.length) {
        const current = lines[index] || '';
        const match = orderedList ? ORDERED_PATTERN.exec(current) : UNORDERED_PATTERN.exec(current);
        if (!match) {
          break;
        }
        const raw = match[1] || '';
        const checkbox = CHECKBOX_PATTERN.exec(raw);
        items.push({
          inlines: parseInline(checkbox ? checkbox[2] || '' : raw),
          checked: checkbox ? (checkbox[1] || '').toLowerCase() === 'x' : null,
        });
        index += 1;
      }
      blocks.push({ kind: 'list', ordered: orderedList, items });
      continue;
    }
    const paragraph = [line];
    index += 1;
    while (index < lines.length) {
      const next = lines[index] || '';
      if (next.trim() === '' || startsBlock(lines, index)) {
        break;
      }
      paragraph.push(next);
      index += 1;
    }
    blocks.push({ kind: 'paragraph', inlines: parseInline(paragraph.join('\n')) });
  }
  return blocks;
}

function renderInline(token, key) {
  switch (token.kind) {
    case 'strong':
      return h('strong', { key }, token.value);
    case 'em':
      return h('em', { key }, token.value);
    case 'code':
      return h('code', { key }, token.value);
    case 'link':
      if (!isSafeUrl(token.url)) {
        return h('span', { key }, token.value);
      }
      return h(
        'a',
        { key, href: token.url, target: '_blank', rel: 'noreferrer noopener' },
        token.value,
      );
    case 'image':
      if (!isAllowedImageUrl(token.url)) {
        return h('span', { key }, token.value);
      }
      return h('img', {
        key,
        className: 'md-image',
        src: token.url,
        alt: token.value,
        loading: 'lazy',
        referrerPolicy: 'no-referrer',
      });
    default:
      return h('span', { key, style: { whiteSpace: 'pre-line' } }, token.value);
  }
}

function alignStyle(align) {
  return align ? { textAlign: align } : undefined;
}

function renderBlock(block, key, headingCounter) {
  switch (block.kind) {
    case 'heading': {
      let id;
      if (headingCounter) {
        id = `kb-heading-${headingCounter.current}`;
        headingCounter.current += 1;
      }
      return h(
        `h${block.level}`,
        { key, id },
        block.inlines.map(renderInline),
      );
    }
    case 'list': {
      const hasCheckbox = block.items.some((item) => item.checked !== null);
      return h(
        block.ordered ? 'ol' : 'ul',
        { key, className: hasCheckbox ? 'md-checklist' : undefined },
        block.items.map((item, index) =>
          h(
            'li',
            { key: index, className: item.checked === null ? undefined : 'md-checklist__item' },
            item.checked === null
              ? item.inlines.map(renderInline)
              : [
                  h('input', {
                    key: 'check',
                    type: 'checkbox',
                    checked: item.checked,
                    readOnly: true,
                    disabled: true,
                    'aria-label': item.checked ? t('выполнено') : t('не выполнено'),
                  }),
                  h('span', { key: 'text' }, item.inlines.map(renderInline)),
                ],
          ),
        ),
      );
    }
    case 'paragraph':
      return h('p', { key }, block.inlines.map(renderInline));
    case 'blockquote':
      return h(
        'blockquote',
        { key },
        block.blocks.map((child, index) => renderBlock(child, index, null)),
      );
    case 'code':
      return h(
        'pre',
        { key, className: 'md-code' },
        h('code', null, block.code),
      );
    case 'hr':
      return h('hr', { key });
    case 'table':
      return h(
        'div',
        { key, className: 'md-table-wrap' },
        h(
          'table',
          null,
          h(
            'thead',
            null,
            h(
              'tr',
              null,
              block.headers.map((cell, index) =>
                h('th', { key: index, style: alignStyle(block.align[index]) }, cell.map(renderInline)),
              ),
            ),
          ),
          h(
            'tbody',
            null,
            block.rows.map((row, rowIndex) =>
              h(
                'tr',
                { key: rowIndex },
                row.map((cell, cellIndex) =>
                  h(
                    'td',
                    { key: cellIndex, style: alignStyle(block.align[cellIndex]) },
                    cell.map(renderInline),
                  ),
                ),
              ),
            ),
          ),
        ),
      );
    default:
      return null;
  }
}

function MarkdownView({ text, withHeadingIds = true }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  if (blocks.length === 0) {
    return h('p', { className: 'md-doc md-doc--empty' }, t('Пока пусто.'));
  }
  const counter = withHeadingIds ? { current: 0 } : null;
  return h(
    'div',
    { className: 'md-doc' },
    blocks.map((block, index) => renderBlock(block, index, counter)),
  );
}

// --- Панель форматирования Markdown ---------------------------------------

function wrapInline(value, start, end, token, placeholder) {
  const before = value.slice(0, start);
  const after = value.slice(end);
  if (
    start >= token.length &&
    value.slice(start - token.length, start) === token &&
    value.slice(end, end + token.length) === token
  ) {
    return {
      value: `${value.slice(0, start - token.length)}${value.slice(start, end)}${value.slice(end + token.length)}`,
      start: start - token.length,
      end: end - token.length,
    };
  }
  const selected = value.slice(start, end);
  if (selected.startsWith(token) && selected.endsWith(token) && selected.length >= token.length * 2) {
    const inner = selected.slice(token.length, -token.length);
    return { value: `${before}${inner}${after}`, start, end: start + inner.length };
  }
  const inner = selected === '' ? placeholder : selected;
  return {
    value: `${before}${token}${inner}${token}${after}`,
    start: start + token.length,
    end: start + token.length + inner.length,
  };
}

function prefixLines(value, start, end, pattern, build) {
  const lineStart = value.lastIndexOf('\n', start - 1) + 1;
  const newlineAfter = value.slice(end).indexOf('\n');
  const spanEnd = newlineAfter === -1 ? value.length : end + newlineAfter;
  const block = value.slice(lineStart, spanEnd);
  const lines = block.split('\n');
  const allPrefixed = lines.every((line) => line.trim() === '' || pattern.test(line));
  let number = 0;
  const next = lines
    .map((line) => {
      if (line.trim() === '') {
        return line;
      }
      if (allPrefixed) {
        return line.replace(pattern, '');
      }
      if (pattern.test(line)) {
        return line;
      }
      return `${build(number++)}${line}`;
    })
    .join('\n');
  return {
    value: `${value.slice(0, lineStart)}${next}${value.slice(spanEnd)}`,
    start: lineStart,
    end: lineStart + next.length,
  };
}

function applyFormat(kind, value, start, end) {
  switch (kind) {
    case 'bold':
      return wrapInline(value, start, end, '**', t('текст'));
    case 'italic':
      return wrapInline(value, start, end, '*', t('текст'));
    case 'code':
      return wrapInline(value, start, end, '`', t('код'));
    case 'heading':
      return prefixLines(value, start, end, /^##+\s+/, () => '## ');
    case 'bulletList':
      return prefixLines(value, start, end, /^[-*+]\s+/, () => '- ');
    case 'orderedList':
      return prefixLines(value, start, end, /^\d{1,3}[.)]\s+/, (index) => `${index + 1}. `);
    case 'quote':
      return prefixLines(value, start, end, /^>\s?/, () => '> ');
    case 'codeBlock': {
      const selected = value.slice(start, end) || t('код');
      const before = `${value.slice(0, start)}\`\`\`\n`;
      const after = `\n\`\`\`${value.slice(end)}`;
      return {
        value: `${before}${selected}${after}`,
        start: start + 4,
        end: start + 4 + selected.length,
      };
    }
    case 'table': {
      const inserted = '\n| Колонка 1 | Колонка 2 |\n| --- | --- |\n|  |  |\n';
      return {
        value: `${value.slice(0, start)}${inserted}${value.slice(end)}`,
        start: start + 3,
        end: start + 12,
      };
    }
    case 'link': {
      const selected = value.slice(start, end);
      if (selected === '') {
        const inserted = '[текст](url)';
        return {
          value: `${value.slice(0, start)}${inserted}${value.slice(end)}`,
          start: start + 1,
          end: start + 6,
        };
      }
      const inserted = `[${selected}](url)`;
      const urlStart = start + selected.length + 3;
      return {
        value: `${value.slice(0, start)}${inserted}${value.slice(end)}`,
        start: urlStart,
        end: urlStart + 3,
      };
    }
    default:
      return { value, start, end };
  }
}

// --- Стили модуля ----------------------------------------------------------

const STYLE_ID = 'kb-module-style';
const STYLES = `
.kb { display: flex; flex-direction: column; gap: 14px; width: 100%; min-height: 0; }
.kb__head { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 12px; }
.kb__title { margin: 0; font-size: 22px; line-height: 1.2; }
.kb__subtitle { margin: 4px 0 0; color: var(--text-muted); font-size: 13px; }
.kb__search { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.kb__search input[type='search'] { min-width: 240px; }
.kb-search-scope { display: inline-flex; align-items: center; gap: 5px; color: var(--text-muted); font-size: 12px; cursor: pointer; }
.kb input, .kb select, .kb textarea, .kb button { font: inherit; color: var(--text); border-radius: 0; }
.kb input, .kb select, .kb textarea { padding: 6px 8px; border: 1px solid var(--border-strong); background: var(--surface); }
.kb input:focus-visible, .kb select:focus-visible, .kb textarea:focus-visible, .kb button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
.kb textarea { resize: vertical; width: 100%; }
.kb__layout { display: grid; grid-template-columns: 260px minmax(0, 1fr) 200px; gap: 14px; align-items: start; }
.kb__sidebar, .kb-page, .kb-editor, .kb-toc { display: flex; flex-direction: column; gap: 10px; min-width: 0; padding: 12px; border: 1px solid var(--border); background: var(--surface); }
.kb-section-title { margin: 0; font-size: 11.5px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--text-muted); }
.kb-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.kb-spaces { display: flex; flex-direction: column; gap: 3px; }
.kb-space__btn { flex: 1; padding: 6px 8px; border: 1px solid transparent; background: transparent; text-align: left; cursor: pointer; }
.kb-space__btn:hover { background: var(--surface-muted); }
.kb-space__btn--active { border-color: var(--accent); background: var(--accent-soft); color: var(--accent); font-weight: 600; }
.kb-space__count { color: var(--text-subtle); font-size: 11px; }
.kb-form { display: flex; flex-direction: column; gap: 6px; padding: 8px; border: 1px solid var(--border); background: var(--surface-muted); }
.kb-muted { margin: 0; color: var(--text-muted); font-size: 12.5px; }
.kb-error { margin: 0; padding: 8px 10px; border: 1px solid var(--error-border, var(--border)); background: var(--error-soft, var(--surface-muted)); color: var(--error); font-size: 13px; }
.kb .btn { padding: 5px 9px; border: 1px solid var(--border-strong); background: var(--surface); font-size: 12.5px; cursor: pointer; }
.kb .btn:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
.kb .btn:disabled { opacity: 0.55; cursor: default; }
.kb .btn--primary { border-color: var(--accent); background: var(--accent); color: var(--accent-contrast); }
.kb .btn--primary:hover:not(:disabled) { background: var(--accent-hover); color: var(--accent-contrast); }
.kb .btn--ghost { background: transparent; }
.kb .btn--danger:hover:not(:disabled) { border-color: var(--error); color: var(--error); }
.kb-tree { display: flex; flex-direction: column; gap: 2px; max-height: 62vh; overflow: auto; }
.kb-tree__row { display: flex; align-items: center; gap: 4px; }
.kb-tree__toggle { width: 18px; padding: 0; border: 0; background: transparent; color: var(--text-subtle); cursor: pointer; font-size: 11px; }
.kb-tree__btn { flex: 1; min-width: 0; padding: 5px 6px; border: 1px solid transparent; background: transparent; text-align: left; cursor: pointer; font-size: 12.5px; }
.kb-tree__btn:hover { background: var(--surface-muted); }
.kb-tree__btn--active { border-color: var(--accent); background: var(--accent-soft); color: var(--accent); font-weight: 600; }
.kb-tree__name { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kb-tree__meta { color: var(--text-subtle); font-size: 11px; }
.kb-tree__icon { padding: 0 3px; border: 0; background: transparent; color: var(--text-subtle); cursor: pointer; font-size: 12px; }
.kb-tree__icon:hover { color: var(--accent); }
.kb-page__head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 10px; }
.kb-page__title { margin: 0; font-size: 19px; line-height: 1.25; }
.kb-page__meta { margin-top: 4px; color: var(--text-muted); font-size: 12px; }
.kb-page__actions { display: flex; flex-wrap: wrap; gap: 6px; }
.kb-tabs { display: flex; flex-wrap: wrap; gap: 0; border-bottom: 1px solid var(--border); }
.kb-tab { padding: 6px 12px; border: 1px solid transparent; border-bottom: 0; background: transparent; color: var(--text-muted); cursor: pointer; font-size: 12.5px; }
.kb-tab:hover { color: var(--accent); }
.kb-tab--active { border-color: var(--border); background: var(--surface); color: var(--text); font-weight: 600; margin-bottom: -1px; }
.kb-panel { display: flex; flex-direction: column; gap: 10px; }
.kb-status { display: inline-block; padding: 1px 6px; border: 1px solid var(--border-strong); font-size: 10.5px; letter-spacing: 0.03em; text-transform: uppercase; }
.kb-status--active { border-color: var(--success); color: var(--success); }
.kb-status--review { border-color: var(--warning); color: var(--warning); }
.kb-status--draft { border-color: var(--info); color: var(--info); }
.kb-list { display: flex; flex-direction: column; gap: 4px; }
.kb-item { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 8px; border: 1px solid var(--border); background: var(--surface-muted); font-size: 12.5px; }
.kb-item--current { border-left: 3px solid var(--accent); background: var(--accent-soft); }
.kb-item__main { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; }
.kb-item__note { color: var(--text-muted); font-size: 11.5px; }
.kb-diff { max-height: 420px; overflow: auto; border: 1px solid var(--border); background: var(--surface); font-family: var(--font-mono); font-size: 12px; line-height: 1.45; }
.kb-diff__line { display: flex; gap: 8px; padding: 0 8px; white-space: pre-wrap; }
.kb-diff__num { width: 34px; flex: none; color: var(--text-subtle); text-align: right; }
.kb-diff__line--add { background: var(--success-soft, var(--surface-muted)); }
.kb-diff__line--remove { background: var(--error-soft, var(--surface-muted)); }
.kb-comment { display: flex; flex-direction: column; gap: 3px; padding: 7px 9px; border: 1px solid var(--border); background: var(--surface-muted); }
.kb-comment__head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px; color: var(--text-subtle); font-size: 11.5px; }
.kb-comment__body { margin: 0; font-size: 13px; white-space: pre-wrap; }
.kb-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.kb-chip { display: inline-flex; align-items: center; gap: 4px; padding: 3px 6px 3px 8px; border: 1px solid var(--border); background: var(--surface); font-size: 12px; }
.kb-chip a { color: var(--accent); text-decoration: none; }
.kb-chip a:hover { text-decoration: underline; }
.kb-chip__remove { padding: 0 3px; border: 0; background: transparent; color: var(--text-muted); cursor: pointer; font-size: 14px; line-height: 1; }
.kb-chip__remove:hover { color: var(--error); }
.kb-editor__field { display: flex; flex-direction: column; gap: 4px; color: var(--text-muted); font-size: 12.5px; }
.kb-editor__field input { color: var(--text); font-size: 15px; }
.kb-toolbar { display: flex; flex-wrap: wrap; gap: 4px; }
.kb-toolbar__btn { min-width: 30px; padding: 4px 7px; border: 1px solid var(--border); background: var(--surface-muted); cursor: pointer; font-size: 12px; }
.kb-toolbar__btn:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
.kb-toolbar__toggle { margin-left: auto; }
.kb-editor__textarea { min-height: 320px; font-family: var(--font-mono); font-size: 13px; line-height: 1.5; }
.kb-editor__preview { min-height: 320px; max-height: 60vh; overflow: auto; padding: 10px; border: 1px solid var(--border); background: var(--surface-muted); }
.kb-page__content { padding: 10px 0; line-height: 1.55; }
.kb-page__content h1, .kb-page__content h2, .kb-page__content h3 { margin: 14px 0 6px; line-height: 1.25; }
.kb-page__content p { margin: 0 0 8px; }
.kb-page__content ul, .kb-page__content ol { margin: 0 0 8px; padding-left: 22px; }
.kb-page__content pre { margin: 0 0 8px; padding: 8px; overflow: auto; border: 1px solid var(--border); background: var(--surface-muted); font-family: var(--font-mono); font-size: 12.5px; }
.kb-page__content code { padding: 1px 3px; border: 1px solid var(--border); background: var(--surface-muted); font-family: var(--font-mono); font-size: 12.5px; }
.kb-page__content blockquote { margin: 0 0 8px; padding: 4px 10px; border-left: 3px solid var(--border-strong); color: var(--text-muted); }
.kb-page__content table { border-collapse: collapse; margin: 0 0 8px; }
.kb-page__content th, .kb-page__content td { padding: 4px 8px; border: 1px solid var(--border); text-align: left; }
.kb-editor__split { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 10px; }
.kb-editor__pane { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.kb-editor__pane-title { color: var(--text-muted); font-size: 11.5px; text-transform: uppercase; letter-spacing: 0.04em; }
.kb-toc { position: sticky; top: 12px; }
.kb-toc__list { display: flex; flex-direction: column; gap: 3px; }
.kb-toc__link { color: var(--text-muted); text-decoration: none; font-size: 12.5px; line-height: 1.35; }
.kb-toc__link:hover { color: var(--accent); text-decoration: underline; }
.kb-toc__link--l1 { font-weight: 600; }
.kb-toc__link--l2 { padding-left: 8px; }
.kb-toc__link--l3 { padding-left: 16px; }
.kb-toc__link--l4, .kb-toc__link--l5, .kb-toc__link--l6 { padding-left: 24px; font-size: 12px; }
.kb-empty { padding: 18px; border: 1px dashed var(--border-strong); color: var(--text-muted); text-align: center; }
@media (max-width: 1100px) { .kb-editor__split { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 1000px) {
  .kb__layout { grid-template-columns: 1fr; }
  .kb-toc { position: static; order: 3; }
  .kb-tree { max-height: 340px; }
}
`;

function ensureStyles() {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) {
    return;
  }
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = STYLES;
  document.head.appendChild(style);
}
// --- Вспомогательные функции ----------------------------------------------

const STATUS_LABELS = { active: 'Действующая', review: 'На согласовании', draft: 'В разработке' };
const STATUS_TITLES = ['Действующая', 'На согласовании', 'В разработке'];
const ROLE_LABELS = { viewer: 'Чтение', editor: 'Правка' };

function errorText(error) {
  if (error && typeof error === 'object') {
    const detail = error.detail;
    if (detail && typeof detail === 'object' && typeof detail.message === 'string') {
      return detail.message;
    }
    if (typeof error.message === 'string') {
      return error.message;
    }
  }
  return t('Не удалось выполнить запрос.');
}

function formatDate(value) {
  if (!value) {
    return '';
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const locale = (document.documentElement.lang || 'ru') === 'en' ? 'en-GB' : 'ru-RU';
  return date.toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' });
}

function setPageParam(pageId) {
  if (typeof window === 'undefined' || !window.history) {
    return;
  }
  const url = new URL(window.location.href);
  if (pageId) {
    url.searchParams.set('page', pageId);
  } else {
    url.searchParams.delete('page');
  }
  window.history.replaceState(null, '', `${url.pathname}${url.search}`);
}

function scrollToHeading(id) {
  const node = document.getElementById(id);
  if (node && typeof node.scrollIntoView === 'function') {
    node.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function statusBadge(status) {
  return h(
    'span',
    { className: `kb-status kb-status--${status || 'draft'}` },
    t(STATUS_LABELS[status] || STATUS_LABELS.draft),
  );
}

function authorLabel(version) {
  return version.author_name || version.author_id || t('Автор не указан');
}

const FORMAT_BUTTONS = [
  { kind: 'heading', symbol: 'H2', title: 'Заголовок' },
  { kind: 'bold', symbol: 'Ж', title: 'Жирный' },
  { kind: 'italic', symbol: 'К', title: 'Курсив' },
  { kind: 'code', symbol: '`', title: 'Код' },
  { kind: 'bulletList', symbol: '•', title: 'Маркированный список' },
  { kind: 'orderedList', symbol: '1.', title: 'Нумерованный список' },
  { kind: 'quote', symbol: '❝', title: 'Цитата' },
  { kind: 'link', symbol: '🔗', title: 'Ссылка' },
  { kind: 'codeBlock', symbol: '{}', title: 'Блок кода' },
  { kind: 'table', symbol: '▦', title: 'Таблица' },
];
// --- Компонент модуля ------------------------------------------------------

const TABS = [
  { id: 'content', title: 'Содержание' },
  { id: 'versions', title: 'Версии' },
  { id: 'comments', title: 'Комментарии' },
  { id: 'refs', title: 'Связи' },
  { id: 'rights', title: 'Права' },
];

function buildTree(folders, pages) {
  const nodes = new Map();
  folders.forEach((folder) => {
    nodes.set(folder.id, { folder, children: [], pages: [], open: true });
  });
  const roots = [];
  nodes.forEach((node) => {
    const parent = node.folder.parent_id ? nodes.get(node.folder.parent_id) : null;
    if (parent) {
      parent.children.push(node);
    } else {
      roots.push(node);
    }
  });
  const loose = [];
  pages.forEach((page) => {
    const node = page.folder_id ? nodes.get(page.folder_id) : null;
    if (node) {
      node.pages.push(page);
    } else {
      loose.push(page);
    }
  });
  const sortNodes = (list) => {
    list.sort((a, b) => a.folder.name.localeCompare(b.folder.name));
    list.forEach((node) => {
      node.pages.sort((a, b) => a.title.localeCompare(b.title));
      sortNodes(node.children);
    });
  };
  sortNodes(roots);
  return { roots, loose };
}

export default function KbModule({ module }) {
  const permissions = (module && module.granted_permissions) || [];
  const canRead = permissions.includes('kb.read');
  const canEdit = permissions.includes('kb.edit');

  const [spaces, setSpaces] = useState([]);
  const [activeSpaceId, setActiveSpaceId] = useState('');
  const [folders, setFolders] = useState([]);
  const [pages, setPages] = useState([]);
  const [query, setQuery] = useState('');
  const [searchAll, setSearchAll] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [foldersKey, setFoldersKey] = useState(0);
  const [selectedFolderId, setSelectedFolderId] = useState('');
  const [collapsed, setCollapsed] = useState({});
  const [folderForm, setFolderForm] = useState(null);
  const [renamingFolder, setRenamingFolder] = useState(null);
  const [page, setPage] = useState(null);
  const [mode, setMode] = useState('view');
  const [tab, setTab] = useState('content');
  const [draftTitle, setDraftTitle] = useState('');
  const [draftContent, setDraftContent] = useState('');
  const [draftSpaceId, setDraftSpaceId] = useState('');
  const [draftFolderId, setDraftFolderId] = useState('');
  const [splitView, setSplitView] = useState(true);
  const [selectedVersion, setSelectedVersion] = useState(null);
  const [compareLeft, setCompareLeft] = useState('');
  const [compareRight, setCompareRight] = useState('');
  const [diff, setDiff] = useState(null);
  const [authorDraft, setAuthorDraft] = useState({ version: 0, name: '' });
  const [commentText, setCommentText] = useState('');
  const [refTarget, setRefTarget] = useState('');
  const [acl, setAcl] = useState(null);
  const [aclTarget, setAclTarget] = useState('page');
  const [subjectType, setSubjectType] = useState('user');
  const [subjectId, setSubjectId] = useState('');
  const [aclRole, setAclRole] = useState('viewer');
  const [subjects, setSubjects] = useState({ users: [], groups: [] });
  const [linkDiagram, setLinkDiagram] = useState('');
  const [linkElement, setLinkElement] = useState('');
  const [diagrams, setDiagrams] = useState([]);
  const [newSpaceName, setNewSpaceName] = useState('');
  const [showSpaceForm, setShowSpaceForm] = useState(false);
  const [editingSpace, setEditingSpace] = useState(false);
  const [spaceName, setSpaceName] = useState('');
  const [spaceDescription, setSpaceDescription] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const textareaRef = useRef(null);

  useEffect(() => {
    ensureStyles();
  }, []);

  const loadSpaces = useCallback(async (preferredId) => {
    const items = await apiRequest('/kb/spaces');
    setSpaces(items);
    setActiveSpaceId((current) => {
      const wanted = preferredId || current;
      if (wanted && items.some((item) => item.id === wanted)) {
        return wanted;
      }
      return items.length ? items[0].id : '';
    });
    return items;
  }, []);

  const openPage = useCallback(async (pageId) => {
    setError('');
    try {
      const detail = await apiRequest(`/kb/pages/${encodeURIComponent(pageId)}`);
      setPage(detail);
      setDraftTitle(detail.title);
      setDraftContent(detail.content_md);
      setDraftSpaceId(detail.space_id);
      setDraftFolderId(detail.folder_id || '');
      setActiveSpaceId(detail.space_id);
      setSelectedVersion(null);
      setDiff(null);
      setAcl(null);
      setCompareLeft(String(detail.active_version));
      setCompareRight(String(detail.version));
      setTab('content');
      setMode('view');
      setPageParam(detail.id);
    } catch (err) {
      setPage(null);
      setPageParam(null);
      setError(errorText(err));
    }
  }, []);

  useEffect(() => {
    if (!canRead) {
      return undefined;
    }
    let active = true;
    apiRequest('/kb/spaces')
      .then((items) => {
        if (!active) {
          return;
        }
        setSpaces(items);
        setActiveSpaceId((current) =>
          current && items.some((item) => item.id === current)
            ? current
            : items.length
              ? items[0].id
              : '',
        );
      })
      .catch((err) => {
        if (active) {
          setError(errorText(err));
        }
      });
    apiRequest('/diagrams?limit=200')
      .then((data) => {
        if (active) {
          setDiagrams(Array.isArray(data && data.items) ? data.items : []);
        }
      })
      .catch(() => {});
    const pageId = new URLSearchParams(window.location.search).get('page');
    if (pageId) {
      void openPage(pageId);
    }
    return () => {
      active = false;
    };
  }, [canRead, openPage]);
  useEffect(() => {
    if (!canRead || (!activeSpaceId && !searchAll)) {
      setPages([]);
      return undefined;
    }
    let active = true;
    const params = new URLSearchParams();
    if (!searchAll && activeSpaceId) {
      params.set('space_id', activeSpaceId);
    }
    const text = query.trim();
    if (text) {
      params.set('q', text);
    }
    const suffix = params.toString();
    apiRequest(`/kb/pages${suffix ? `?${suffix}` : ''}`)
      .then((items) => {
        if (active) {
          setPages(items);
        }
      })
      .catch((err) => {
        if (active) {
          setError(errorText(err));
        }
      });
    return () => {
      active = false;
    };
  }, [canRead, activeSpaceId, query, searchAll, refreshKey]);

  useEffect(() => {
    if (!canRead || !activeSpaceId) {
      setFolders([]);
      return undefined;
    }
    let active = true;
    apiRequest(`/kb/folders?space_id=${encodeURIComponent(activeSpaceId)}`)
      .then((items) => {
        if (active) {
          setFolders(items);
        }
      })
      .catch((err) => {
        if (active) {
          setError(errorText(err));
        }
      });
    return () => {
      active = false;
    };
  }, [canRead, activeSpaceId, foldersKey]);

  const reloadPage = useCallback(async () => {
    if (!page) {
      return;
    }
    try {
      const detail = await apiRequest(`/kb/pages/${encodeURIComponent(page.id)}`);
      setPage(detail);
      setDraftTitle(detail.title);
      setDraftContent(detail.content_md);
      setDraftSpaceId(detail.space_id);
      setDraftFolderId(detail.folder_id || '');
    } catch (err) {
      setError(errorText(err));
    }
  }, [page]);

  const loadAcl = useCallback(
    async (targetType, targetId) => {
      if (!targetId) {
        setAcl(null);
        return;
      }
      try {
        const info = await apiRequest(
          `/kb/acl?target_type=${targetType}&target_id=${encodeURIComponent(targetId)}`,
        );
        setAcl(info);
      } catch (err) {
        setAcl(null);
        setError(errorText(err));
      }
    },
    [],
  );
  function closePage() {
    setPage(null);
    setMode('view');
    setSelectedVersion(null);
    setDiff(null);
    setAcl(null);
    setPageParam(null);
    setError('');
  }

  function startEdit() {
    if (!page) {
      return;
    }
    setDraftTitle(page.title);
    setDraftContent(page.content_md);
    setDraftSpaceId(page.space_id);
    setDraftFolderId(page.folder_id || '');
    setSplitView(true);
    setSelectedVersion(null);
    setDiff(null);
    setError('');
    setTab('content');
    setMode('edit');
  }

  function startCreate() {
    if (!activeSpaceId) {
      return;
    }
    setDraftTitle('');
    setDraftContent('');
    setDraftSpaceId(activeSpaceId);
    setDraftFolderId(selectedFolderId || '');
    setSplitView(true);
    setSelectedVersion(null);
    setDiff(null);
    setError('');
    setPage(null);
    setPageParam(null);
    setTab('content');
    setMode('create');
  }

  function format(kind) {
    const textarea = textareaRef.current;
    if (!textarea) {
      return;
    }
    const result = applyFormat(kind, draftContent, textarea.selectionStart, textarea.selectionEnd);
    setDraftContent(result.value);
    window.requestAnimationFrame(() => {
      const node = textareaRef.current;
      if (node) {
        node.focus();
        node.setSelectionRange(result.start, result.end);
      }
    });
  }

  async function savePage(event) {
    event.preventDefault();
    const title = draftTitle.trim();
    if (!title) {
      setError(t('Укажите заголовок страницы.'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      let detail;
      if (mode === 'create') {
        detail = await apiRequest('/kb/pages', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            space_id: draftSpaceId || activeSpaceId,
            folder_id: draftFolderId || null,
            title,
            content_md: draftContent,
          }),
        });
      } else if (page) {
        detail = await apiRequest(`/kb/pages/${encodeURIComponent(page.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title,
            content_md: draftContent,
            space_id: draftSpaceId || page.space_id,
            folder_id: draftFolderId || null,
          }),
        });
      }
      if (detail) {
        setPage(detail);
        setDraftTitle(detail.title);
        setDraftContent(detail.content_md);
        setDraftSpaceId(detail.space_id);
        setDraftFolderId(detail.folder_id || '');
        setCompareLeft(String(detail.active_version));
        setCompareRight(String(detail.version));
        setMode('view');
        setActiveSpaceId(detail.space_id);
        setPageParam(detail.id);
        await loadSpaces(detail.space_id);
        setRefreshKey((value) => value + 1);
        setFoldersKey((value) => value + 1);
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  async function deletePage() {
    if (!page || !window.confirm(t('Удалить страницу? Версии и привязки тоже удалятся.'))) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRequest(`/kb/pages/${encodeURIComponent(page.id)}`, { method: 'DELETE' });
      closePage();
      await loadSpaces();
      setRefreshKey((value) => value + 1);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function createSpace(event) {
    event.preventDefault();
    const name = newSpaceName.trim();
    if (!name) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      const created = await apiRequest('/kb/spaces', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      setNewSpaceName('');
      setShowSpaceForm(false);
      await loadSpaces(created.id);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  function startEditSpace() {
    const space = spaces.find((item) => item.id === activeSpaceId);
    if (!space) {
      return;
    }
    setSpaceName(space.name);
    setSpaceDescription(space.description || '');
    setShowSpaceForm(false);
    setEditingSpace(true);
  }

  async function saveSpace(event) {
    event.preventDefault();
    const name = spaceName.trim();
    if (!name) {
      setError(t('Укажите название пространства.'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRequest(`/kb/spaces/${encodeURIComponent(activeSpaceId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, description: spaceDescription }),
      });
      setEditingSpace(false);
      await loadSpaces(activeSpaceId);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function deleteSpace() {
    const space = spaces.find((item) => item.id === activeSpaceId);
    if (!space) {
      return;
    }
    const question = t('Удалить пространство «{0}» со всеми страницами?', { 0: space.name });
    if (!window.confirm(question)) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRequest(`/kb/spaces/${encodeURIComponent(space.id)}`, { method: 'DELETE' });
      if (page && page.space_id === space.id) {
        closePage();
      }
      setEditingSpace(false);
      const items = await loadSpaces();
      if (!items.some((item) => item.id === space.id)) {
        setActiveSpaceId(items.length ? items[0].id : '');
      }
      setRefreshKey((value) => value + 1);
      setFoldersKey((value) => value + 1);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  async function submitFolderForm(event) {
    event.preventDefault();
    const form = folderForm;
    if (!form || !form.name.trim()) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRequest('/kb/folders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          space_id: activeSpaceId,
          parent_id: form.parentId || null,
          name: form.name.trim(),
        }),
      });
      setFolderForm(null);
      setFoldersKey((value) => value + 1);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function saveFolderRename(event) {
    event.preventDefault();
    if (!renamingFolder || !renamingFolder.name.trim()) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRequest(`/kb/folders/${encodeURIComponent(renamingFolder.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: renamingFolder.name.trim() }),
      });
      setRenamingFolder(null);
      setFoldersKey((value) => value + 1);
      setRefreshKey((value) => value + 1);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function deleteFolder(id, name) {
    const question = t('Удалить папку «{0}»? Страницы и вложенные папки перейдут выше.', { 0: name });
    if (!window.confirm(question)) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRequest(`/kb/folders/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (selectedFolderId === id) {
        setSelectedFolderId('');
      }
      setFoldersKey((value) => value + 1);
      setRefreshKey((value) => value + 1);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function movePage(pageId, folderId) {
    setBusy(true);
    setError('');
    try {
      const detail = await apiRequest(`/kb/pages/${encodeURIComponent(pageId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folder_id: folderId || null }),
      });
      if (page && page.id === detail.id) {
        setPage(detail);
        setDraftFolderId(detail.folder_id || '');
      }
      setRefreshKey((value) => value + 1);
      setFoldersKey((value) => value + 1);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  async function openVersion(versionNumber) {
    if (!page) {
      return;
    }
    setError('');
    try {
      const info = await apiRequest(
        `/kb/pages/${encodeURIComponent(page.id)}/versions/${versionNumber}`,
      );
      setSelectedVersion(info);
      setAuthorDraft({ version: info.version, name: info.author_name || '' });
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function patchVersion(versionNumber, payload) {
    if (!page) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRequest(`/kb/pages/${encodeURIComponent(page.id)}/versions/${versionNumber}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      await reloadPage();
      if (selectedVersion && selectedVersion.version === versionNumber) {
        await openVersion(versionNumber);
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function deleteVersion(versionNumber) {
    if (!page) {
      return;
    }
    const question = t('Удалить версию {0}?', { 0: versionNumber });
    if (!window.confirm(question)) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRequest(`/kb/pages/${encodeURIComponent(page.id)}/versions/${versionNumber}`, {
        method: 'DELETE',
      });
      if (selectedVersion && selectedVersion.version === versionNumber) {
        setSelectedVersion(null);
      }
      await reloadPage();
      setRefreshKey((value) => value + 1);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function restoreVersion(versionNumber) {
    if (!page) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRequest(
        `/kb/pages/${encodeURIComponent(page.id)}/versions/${versionNumber}/restore`,
        { method: 'POST' },
      );
      setSelectedVersion(null);
      await reloadPage();
      setRefreshKey((value) => value + 1);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function runCompare() {
    if (!page || !compareLeft || !compareRight) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await apiRequest(
        `/kb/pages/${encodeURIComponent(page.id)}/compare?left=${compareLeft}&right=${compareRight}`,
      );
      setDiff(result);
    } catch (err) {
      setDiff(null);
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  async function addComment(event) {
    event.preventDefault();
    if (!page || !commentText.trim()) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRequest(`/kb/pages/${encodeURIComponent(page.id)}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: commentText.trim() }),
      });
      setCommentText('');
      await reloadPage();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function removeComment(commentId) {
    if (!page) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRequest(
        `/kb/pages/${encodeURIComponent(page.id)}/comments/${encodeURIComponent(commentId)}`,
        { method: 'DELETE' },
      );
      await reloadPage();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function addRef(event) {
    event.preventDefault();
    if (!page || !refTarget) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRequest(`/kb/pages/${encodeURIComponent(page.id)}/refs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target_page_id: refTarget }),
      });
      setRefTarget('');
      await reloadPage();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function removeRef(refId) {
    if (!page) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRequest(`/kb/pages/${encodeURIComponent(page.id)}/refs/${encodeURIComponent(refId)}`, {
        method: 'DELETE',
      });
      await reloadPage();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function saveLink(event) {
    event.preventDefault();
    if (!page || !linkDiagram.trim()) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRequest(`/kb/pages/${encodeURIComponent(page.id)}/links`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          diagram_id: linkDiagram.trim(),
          element_id: linkElement.trim() || null,
        }),
      });
      setLinkDiagram('');
      setLinkElement('');
      await reloadPage();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function removeLink(linkId) {
    if (!page) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRequest(
        `/kb/pages/${encodeURIComponent(page.id)}/links/${encodeURIComponent(linkId)}`,
        { method: 'DELETE' },
      );
      await reloadPage();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  async function addAcl(event) {
    event.preventDefault();
    if (!page || !acl || !subjectId) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRequest('/kb/acl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target_type: aclTarget,
          target_id: aclTarget === 'page' ? page.id : page.folder_id,
          subject_type: subjectType,
          subject_id: subjectId,
          role: aclRole,
        }),
      });
      setSubjectId('');
      await loadAcl(aclTarget, aclTarget === 'page' ? page.id : page.folder_id);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function removeAcl(aclId) {
    if (!page) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRequest(`/kb/acl/${encodeURIComponent(aclId)}`, { method: 'DELETE' });
      await loadAcl(aclTarget, aclTarget === 'page' ? page.id : page.folder_id);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (tab !== 'rights' || !page) {
      return;
    }
    const targetId = aclTarget === 'page' ? page.id : page.folder_id;
    if (!targetId) {
      setAcl(null);
      return;
    }
    void loadAcl(aclTarget, targetId);
  }, [tab, aclTarget, page, loadAcl]);

  useEffect(() => {
    if (tab !== 'rights' || subjects.users.length || subjects.groups.length) {
      return;
    }
    let active = true;
    apiRequest('/admin/users?limit=200&sort=name')
      .then((items) => {
        if (active) {
          setSubjects((current) => ({ ...current, users: Array.isArray(items) ? items : [] }));
        }
      })
      .catch(() => {});
    apiRequest('/admin/groups')
      .then((items) => {
        if (active) {
          setSubjects((current) => ({ ...current, groups: Array.isArray(items) ? items : [] }));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [tab, subjects]);

  if (!canRead) {
    return h(
      'div',
      { className: 'kb' },
      h(
        'p',
        { className: 'kb-error', role: 'alert' },
        t('Нужно право kb.read для просмотра базы знаний.'),
      ),
    );
  }

  const activeSpace = spaces.find((item) => item.id === activeSpaceId) || null;
  const tree = buildTree(folders, pages);
  const folderName = (id) => {
    const folder = folders.find((item) => item.id === id);
    return folder ? folder.name : '';
  };
  const searchActive = query.trim() !== '';
  const canManagePage = Boolean(page && (page.my_role === 'editor' || page.my_role === 'admin'));

  function pageRow(item, depth) {
    const isActive = Boolean(
      (mode === 'view' || mode === 'edit') && page && page.id === item.id,
    );
    return h(
      'div',
      { key: item.id, className: 'kb-tree__row', style: { paddingLeft: `${depth * 12}px` } },
      h('span', { className: 'kb-tree__toggle', 'aria-hidden': 'true' }, ''),
      h(
        'button',
        {
          type: 'button',
          className: `kb-tree__btn${isActive ? ' kb-tree__btn--active' : ''}`,
          title: item.title,
          onClick: () => void openPage(item.id),
        },
        h('span', { className: 'kb-tree__name' }, item.title),
        h(
          'span',
          { className: 'kb-tree__meta' },
          searchActive && item.space_name ? `${item.space_name} · ` : '',
          `v${item.active_version}${item.has_draft ? ' +' : ''}`,
        ),
      ),
    );
  }

  function folderRow(node, depth) {
    const { folder } = node;
    const isOpen = !collapsed[folder.id];
    const isActive = selectedFolderId === folder.id;
    const childCount = node.children.length + node.pages.length;
    if (renamingFolder && renamingFolder.id === folder.id) {
      return h(
        'form',
        {
          key: folder.id,
          className: 'kb-row',
          style: { paddingLeft: `${depth * 12}px` },
          onSubmit: saveFolderRename,
        },
        h('input', {
          value: renamingFolder.name,
          onChange: (event) =>
            setRenamingFolder({ id: folder.id, name: event.target.value }),
          maxLength: 255,
          'aria-label': t('Название папки'),
          autoFocus: true,
        }),
        h('button', { type: 'submit', className: 'btn btn--primary', disabled: busy }, 'OK'),
        h(
          'button',
          { type: 'button', className: 'btn btn--ghost', onClick: () => setRenamingFolder(null) },
          '×',
        ),
      );
    }
    const rows = [
      h(
        'div',
        { key: folder.id, className: 'kb-tree__row', style: { paddingLeft: `${depth * 12}px` } },
        h(
          'button',
          {
            type: 'button',
            className: 'kb-tree__toggle',
            'aria-label': isOpen ? t('Свернуть') : t('Развернуть'),
            onClick: () =>
              setCollapsed((current) => ({ ...current, [folder.id]: isOpen })),
          },
          childCount > 0 ? (isOpen ? '▾' : '▸') : '',
        ),
        h(
          'button',
          {
            type: 'button',
            className: `kb-tree__btn${isActive ? ' kb-tree__btn--active' : ''}`,
            title: folder.name,
            onClick: () => setSelectedFolderId(isActive ? '' : folder.id),
          },
          h('span', { className: 'kb-tree__name' }, `📁 ${folder.name}`),
          h('span', { className: 'kb-tree__meta' }, `${folder.page_count}`),
        ),
        canEdit
          ? h(
              'button',
              {
                type: 'button',
                className: 'kb-tree__icon',
                title: t('Переименовать папку'),
                'aria-label': t('Переименовать папку'),
                onClick: () => setRenamingFolder({ id: folder.id, name: folder.name }),
              },
              '✎',
            )
          : null,
        canEdit
          ? h(
              'button',
              {
                type: 'button',
                className: 'kb-tree__icon',
                title: t('Удалить папку'),
                'aria-label': t('Удалить папку'),
                onClick: () => void deleteFolder(folder.id, folder.name),
              },
              '×',
            )
          : null,
      ),
    ];
    if (isOpen) {
      node.children.forEach((child) => {
        rows.push(...folderRow(child, depth + 1));
      });
      node.pages.forEach((item) => {
        rows.push(pageRow(item, depth + 1));
      });
    }
    return rows;
  }

  const spacesPanel = h(
    'div',
    null,
    h(
      'div',
      { className: 'kb-row', style: { justifyContent: 'space-between' } },
      h('h2', { className: 'kb-section-title' }, t('Пространства')),
      canEdit
        ? h(
            'button',
            {
              type: 'button',
              className: 'btn btn--ghost',
              title: t('Новое пространство'),
              'aria-label': t('Новое пространство'),
              onClick: () => setShowSpaceForm((value) => !value),
            },
            showSpaceForm ? '×' : '+',
          )
        : null,
    ),
    showSpaceForm && canEdit
      ? h(
          'form',
          { className: 'kb-form', onSubmit: createSpace, style: { marginTop: '6px' } },
          h('input', {
            value: newSpaceName,
            onChange: (event) => setNewSpaceName(event.target.value),
            placeholder: t('Название пространства'),
            'aria-label': t('Название пространства'),
            maxLength: 255,
            required: true,
          }),
          h('button', { type: 'submit', className: 'btn btn--primary', disabled: busy }, t('Создать')),
        )
      : null,
    h(
      'div',
      { className: 'kb-spaces', style: { marginTop: '6px' } },
      spaces.length === 0
        ? h('p', { className: 'kb-muted' }, t('Пространств пока нет.'))
        : spaces.map((space) =>
            h(
              'button',
              {
                key: space.id,
                type: 'button',
                className: `kb-space__btn${space.id === activeSpaceId ? ' kb-space__btn--active' : ''}`,
                title: space.description || undefined,
                onClick: () => {
                  setActiveSpaceId(space.id);
                  setQuery('');
                  setSelectedFolderId('');
                  setEditingSpace(false);
                },
              },
              space.name,
              ' ',
              h('span', { className: 'kb-space__count' }, String(space.page_count)),
            ),
          ),
    ),
    canEdit && activeSpace
      ? editingSpace
        ? h(
            'form',
            { className: 'kb-form', onSubmit: saveSpace },
            h('input', {
              value: spaceName,
              onChange: (event) => setSpaceName(event.target.value),
              placeholder: t('Название пространства'),
              'aria-label': t('Название пространства'),
              maxLength: 255,
              required: true,
            }),
            h('textarea', {
              value: spaceDescription,
              onChange: (event) => setSpaceDescription(event.target.value),
              placeholder: t('Описание пространства'),
              'aria-label': t('Описание пространства'),
              rows: 2,
              maxLength: 2000,
            }),
            h(
              'div',
              { className: 'kb-row' },
              h('button', { type: 'submit', className: 'btn btn--primary', disabled: busy }, t('Сохранить')),
              h(
                'button',
                { type: 'button', className: 'btn btn--ghost', onClick: () => setEditingSpace(false) },
                t('Отмена'),
              ),
              h('button', { type: 'button', className: 'btn btn--danger', onClick: deleteSpace }, t('Удалить')),
            ),
          )
        : h(
            'div',
            { className: 'kb-row', style: { marginTop: '4px' } },
            h(
              'button',
              { type: 'button', className: 'btn btn--ghost', onClick: startEditSpace },
              t('Изменить пространство'),
            ),
          )
      : null,
  );

  const treeRows = [];
  if (searchActive) {
    pages.forEach((item) => treeRows.push(pageRow(item, 0)));
  } else {
    tree.roots.forEach((node) => treeRows.push(...folderRow(node, 0)));
    tree.loose.forEach((item) => treeRows.push(pageRow(item, 0)));
  }

  const treePanel = h(
    'div',
    null,
    h(
      'div',
      { className: 'kb-row', style: { justifyContent: 'space-between' } },
      h('h2', { className: 'kb-section-title' }, t('Страницы и папки')),
      canEdit && activeSpaceId
        ? h(
            'button',
            {
              type: 'button',
              className: 'btn btn--ghost',
              title: t('Новая папка'),
              'aria-label': t('Новая папка'),
              onClick: () => {
                setFolderForm({ parentId: selectedFolderId || '', name: '' });
                setRenamingFolder(null);
              },
            },
            '+',
          )
        : null,
    ),
    folderForm
      ? h(
          'form',
          { className: 'kb-form', onSubmit: submitFolderForm, style: { marginTop: '6px' } },
          h('input', {
            value: folderForm.name,
            onChange: (event) => setFolderForm({ ...folderForm, name: event.target.value }),
            placeholder: selectedFolderId ? t('Папка внутри выбранной') : t('Название папки'),
            'aria-label': t('Название папки'),
            maxLength: 255,
            required: true,
            autoFocus: true,
          }),
          h(
            'div',
            { className: 'kb-row' },
            h('button', { type: 'submit', className: 'btn btn--primary', disabled: busy }, t('Создать')),
            h(
              'button',
              { type: 'button', className: 'btn btn--ghost', onClick: () => setFolderForm(null) },
              t('Отмена'),
            ),
          ),
        )
      : null,
    h(
      'div',
      { className: 'kb-tree', style: { marginTop: '6px' } },
      !activeSpaceId
        ? h('p', { className: 'kb-muted' }, t('Создайте пространство, чтобы добавить страницы.'))
        : treeRows.length === 0
          ? h('p', { className: 'kb-muted' }, searchActive ? t('Ничего не найдено.') : t('Страниц пока нет.'))
          : treeRows,
    ),
    canEdit && activeSpaceId
      ? h(
          'button',
          {
            type: 'button',
            className: 'btn btn--primary',
            onClick: startCreate,
            style: { marginTop: '6px' },
          },
          t('Новая страница'),
        )
      : null,
  );

  const editor = h(
    'form',
    { className: 'kb-editor', onSubmit: savePage },
    h(
      'div',
      { className: 'kb-row', style: { alignItems: 'flex-end', gap: '8px' } },
      h(
        'label',
        { className: 'kb-editor__field', style: { flex: '1 1 260px' } },
        t('Заголовок'),
        h('input', {
          value: draftTitle,
          onChange: (event) => setDraftTitle(event.target.value),
          maxLength: 255,
          required: true,
          placeholder: t('Название страницы'),
        }),
      ),
      h(
        'label',
        { className: 'kb-editor__field' },
        t('Пространство'),
        h(
          'select',
          {
            value: draftSpaceId,
            onChange: (event) => {
              setDraftSpaceId(event.target.value);
              setDraftFolderId('');
            },
            disabled: spaces.length < 2,
          },
          spaces.map((space) => h('option', { key: space.id, value: space.id }, space.name)),
        ),
      ),
      h(
        'label',
        { className: 'kb-editor__field' },
        t('Папка'),
        h(
          'select',
          {
            value: draftFolderId,
            onChange: (event) => setDraftFolderId(event.target.value),
          },
          h('option', { key: '', value: '' }, t('Без папки')),
          folders
            .filter((folder) => folder.space_id === draftSpaceId)
            .map((folder) =>
              h('option', { key: folder.id, value: folder.id }, folder.name),
            ),
        ),
      ),
    ),
    h(
      'div',
      { className: 'kb-toolbar', role: 'toolbar', 'aria-label': t('Форматирование') },
      FORMAT_BUTTONS.map((item) =>
        h(
          'button',
          {
            key: item.kind,
            type: 'button',
            className: 'kb-toolbar__btn',
            title: t(item.title),
            'aria-label': t(item.title),
            onClick: () => format(item.kind),
          },
          item.symbol,
        ),
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'kb-toolbar__btn kb-toolbar__toggle',
          'aria-pressed': splitView,
          title: t('Форматированный текст рядом с исходником'),
          onClick: () => setSplitView((value) => !value),
        },
        splitView ? `▣ ${t('Только текст')}` : `▤ ${t('Текст и просмотр')}`,
      ),
    ),
    h(
      'div',
      { className: splitView ? 'kb-editor__split' : null },
      h(
        'div',
        { className: 'kb-editor__pane' },
        splitView ? h('span', { className: 'kb-editor__pane-title' }, t('Markdown')) : null,
        h('textarea', {
          ref: textareaRef,
          className: 'kb-editor__textarea',
          rows: 16,
          value: draftContent,
          onChange: (event) => setDraftContent(event.target.value),
          placeholder: t('Markdown: # заголовок, **жирный**, [ссылка](https://example.com)'),
        }),
      ),
      splitView
        ? h(
            'div',
            { className: 'kb-editor__pane' },
            h('span', { className: 'kb-editor__pane-title' }, t('Форматированный текст')),
            h('div', { className: 'kb-editor__preview' }, h(MarkdownView, { text: draftContent })),
          )
        : null,
    ),
    h(
      'div',
      { className: 'kb-row' },
      h(
        'button',
        { type: 'submit', className: 'btn btn--primary', disabled: busy },
        busy ? t('Сохранение…') : t('Сохранить'),
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn--ghost',
          onClick: () => {
            setError('');
            if (mode === 'create') {
              setMode('view');
            } else {
              setMode('view');
              void reloadPage();
            }
          },
        },
        t('Отмена'),
      ),
      h('span', { className: 'kb-muted' }, t('Сохранение создаёт новую версию в разработке.')),
    ),
  );

  const versionOptions = page
    ? page.versions.map((version) =>
        h(
          'option',
          { key: version.version, value: String(version.version) },
          `${t('Версия {0}', { 0: version.version })} · ${version.title}`,
        ),
      )
    : [];

  const versionRow = (version) => {
    const isActive = version.version === page.active_version;
    const hasAuthor = authorDraft.version === version.version;
    return h(
      'div',
      {
        key: version.version,
        className: `kb-item${isActive ? ' kb-item--current' : ''}`,
        style: { flexDirection: 'column', alignItems: 'stretch' },
      },
      h(
        'div',
        { className: 'kb-row', style: { justifyContent: 'space-between' } },
        h(
          'span',
          { className: 'kb-item__main' },
          h('strong', null, t('Версия {0}', { 0: version.version })),
          statusBadge(version.status),
          h('span', { className: 'kb-item__note' }, authorLabel(version)),
          h('span', { className: 'kb-item__note' }, formatDate(version.created_at)),
          version.version === page.version ? h('span', { className: 'kb-item__note' }, t('последняя')) : null,
        ),
        h(
          'span',
          { className: 'kb-page__actions' },
          h(
            'button',
            { type: 'button', className: 'btn btn--ghost', onClick: () => void openVersion(version.version) },
            t('Открыть'),
          ),
          canEdit && !isActive
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'btn',
                  disabled: busy,
                  onClick: () => void patchVersion(version.version, { status: 'active' }),
                },
                t('Сделать действующей'),
              )
            : null,
          canEdit && !isActive
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn--ghost',
                  disabled: busy,
                  onClick: () =>
                    void patchVersion(version.version, {
                      status: version.status === 'review' ? 'draft' : 'review',
                    }),
                },
                version.status === 'review' ? t('Вернуть в разработку') : t('На согласование'),
              )
            : null,
          h(
            'button',
            {
              type: 'button',
              className: 'btn btn--ghost',
              onClick: () => {
                setCompareRight(String(version.version));
                setCompareLeft(String(page.active_version));
              },
            },
            t('Сравнить с действующей'),
          ),
          canEdit
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn--ghost',
                  onClick: () =>
                    setAuthorDraft(
                      authorDraft.version === version.version
                        ? { version: 0, name: '' }
                        : { version: version.version, name: version.author_name || '' },
                    ),
                },
                t('Автор версии'),
              )
            : null,
          canEdit && version.version !== page.version
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn--ghost',
                  disabled: busy,
                  onClick: () => void restoreVersion(version.version),
                },
                t('Восстановить'),
              )
            : null,
          canEdit && !isActive && page.versions.length > 1
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn--ghost btn--danger',
                  disabled: busy,
                  onClick: () => void deleteVersion(version.version),
                },
                t('Удалить'),
              )
            : null,
        ),
      ),
      hasAuthor
        ? h(
            'form',
            {
              className: 'kb-row',
              onSubmit: (event) => {
                event.preventDefault();
                void patchVersion(version.version, { author_name: authorDraft.name || null }).then(
                  () => setAuthorDraft({ version: 0, name: '' }),
                );
              },
            },
            h('input', {
              value: authorDraft.name,
              onChange: (event) => setAuthorDraft({ version: version.version, name: event.target.value }),
              placeholder: t('Автор версии'),
              'aria-label': t('Автор версии'),
              maxLength: 255,
            }),
            h('button', { type: 'submit', className: 'btn btn--primary', disabled: busy }, t('Сохранить автора')),
          )
        : null,
    );
  };

  const diffView =
    diff && diff.lines
      ? h(
          'div',
          { className: 'kb-panel' },
          h(
            'p',
            { className: 'kb-muted' },
            `${t('Добавлено строк: {0}', { 0: diff.added })} · ${t('Удалено строк: {0}', { 0: diff.removed })}`,
          ),
          h(
            'div',
            { className: 'kb-diff' },
            diff.lines.map((line, index) =>
              h(
                'div',
                { key: index, className: `kb-diff__line kb-diff__line--${line.kind}` },
                h('span', { className: 'kb-diff__num' }, line.left ? String(line.left) : ''),
                h('span', { className: 'kb-diff__num' }, line.right ? String(line.right) : ''),
                h('span', null, `${line.kind === 'add' ? '+ ' : line.kind === 'remove' ? '- ' : '  '}${line.text}`),
              ),
            ),
          ),
        )
      : null;

  const versionsPanel = page
    ? h(
        'div',
        { className: 'kb-panel' },
        h(
          'p',
          { className: 'kb-muted' },
          `${t('Действующая версия')}: ${page.active_version} (${t(STATUS_LABELS[page.active_status] || STATUS_LABELS.active)})`,
          page.has_draft ? ` · ${t('есть версия в разработке')}` : '',
        ),
        h(
          'div',
          { className: 'kb-list' },
          page.versions.map((version) => versionRow(version)),
        ),
        selectedVersion
          ? h(
              'div',
              { className: 'kb-panel' },
              h(
                'div',
                { className: 'kb-row', style: { justifyContent: 'space-between' } },
                h(
                  'strong',
                  null,
                  `${t('Версия {0}', { 0: selectedVersion.version })} · ${selectedVersion.title}`,
                ),
                h(
                  'span',
                  { className: 'kb-row' },
                  statusBadge(selectedVersion.status),
                  h('span', { className: 'kb-item__note' }, authorLabel(selectedVersion)),
                  h(
                    'button',
                    { type: 'button', className: 'btn btn--ghost', onClick: () => setSelectedVersion(null) },
                    t('Закрыть'),
                  ),
                ),
              ),
              h(
                'div',
                { className: 'kb-editor__preview' },
                h(MarkdownView, { text: selectedVersion.content_md, withHeadingIds: false }),
              ),
            )
          : null,
        h('h3', { className: 'kb-section-title' }, t('Сравнение версий')),
        h(
          'form',
          {
            className: 'kb-row',
            onSubmit: (event) => {
              event.preventDefault();
              void runCompare();
            },
          },
          h('span', { className: 'kb-muted' }, t('Было')),
          h('select', {
            value: compareLeft,
            onChange: (event) => setCompareLeft(event.target.value),
            'aria-label': t('Первая версия'),
          }, versionOptions),
          h('span', { className: 'kb-muted' }, t('Стало')),
          h('select', {
            value: compareRight,
            onChange: (event) => setCompareRight(event.target.value),
            'aria-label': t('Вторая версия'),
          }, versionOptions),
          h('button', { type: 'submit', className: 'btn btn--primary', disabled: busy }, t('Сравнить')),
          diff
            ? h(
                'button',
                { type: 'button', className: 'btn btn--ghost', onClick: () => setDiff(null) },
                t('Скрыть'),
              )
            : null,
        ),
        diffView,
      )
    : null;

  const commentsPanel = page
    ? h(
        'div',
        { className: 'kb-panel' },
        page.comments.length === 0
          ? h('p', { className: 'kb-muted' }, t('Комментариев пока нет.'))
          : h(
              'div',
              { className: 'kb-list' },
              page.comments.map((comment) =>
                h(
                  'div',
                  { key: comment.id, className: 'kb-comment' },
                  h(
                    'div',
                    { className: 'kb-comment__head' },
                    h('span', null, `${comment.author_id || t('Аноним')} · ${formatDate(comment.created_at)}`),
                    comment.can_delete
                      ? h(
                          'button',
                          {
                            type: 'button',
                            className: 'btn btn--ghost btn--danger',
                            onClick: () => void removeComment(comment.id),
                            disabled: busy,
                          },
                          t('Удалить'),
                        )
                      : null,
                  ),
                  h('p', { className: 'kb-comment__body' }, comment.body),
                ),
              ),
            ),
        h(
          'form',
          { className: 'kb-panel', onSubmit: addComment },
          h('textarea', {
            value: commentText,
            onChange: (event) => setCommentText(event.target.value),
            placeholder: t('Комментарий к странице'),
            'aria-label': t('Комментарий к странице'),
            rows: 3,
            maxLength: 5000,
          }),
          h(
            'div',
            { className: 'kb-row' },
            h(
              'button',
              { type: 'submit', className: 'btn btn--primary', disabled: busy || !commentText.trim() },
              t('Отправить'),
            ),
          ),
        ),
      )
    : null;

  const refsPanel = page
    ? h(
        'div',
        { className: 'kb-panel' },
        h('h3', { className: 'kb-section-title' }, t('Связанные страницы')),
        page.related.length === 0
          ? h('p', { className: 'kb-muted' }, t('Связей пока нет.'))
          : h(
              'div',
              { className: 'kb-chips' },
              page.related.map((ref) =>
                h(
                  'span',
                  { key: ref.id, className: 'kb-chip' },
                  h(
                    'a',
                    {
                      href: '#',
                      onClick: (event) => {
                        event.preventDefault();
                        void openPage(ref.page_id);
                      },
                    },
                    ref.page_title,
                  ),
                  canManagePage
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'kb-chip__remove',
                          title: t('Убрать связь'),
                          'aria-label': t('Убрать связь'),
                          onClick: () => void removeRef(ref.id),
                        },
                        '×',
                      )
                    : null,
                ),
              ),
            ),
        canManagePage
          ? h(
              'form',
              { className: 'kb-row', onSubmit: addRef },
              h(
                'select',
                {
                  value: refTarget,
                  onChange: (event) => setRefTarget(event.target.value),
                  'aria-label': t('Страница для связи'),
                },
                [
                  h('option', { key: '', value: '' }, t('Выберите страницу')),
                  ...pages
                    .filter((item) => item.id !== page.id)
                    .map((item) => h('option', { key: item.id, value: item.id }, item.title)),
                ],
              ),
              h('button', { type: 'submit', className: 'btn btn--ghost', disabled: busy || !refTarget }, t('Связать')),
            )
          : null,
        h('h3', { className: 'kb-section-title' }, t('Ссылаются на эту страницу')),
        page.backlinks.length === 0
          ? h('p', { className: 'kb-muted' }, t('Нет ссылок.'))
          : h(
              'div',
              { className: 'kb-chips' },
              page.backlinks.map((ref) =>
                h(
                  'span',
                  { key: ref.id, className: 'kb-chip' },
                  h(
                    'a',
                    {
                      href: '#',
                      onClick: (event) => {
                        event.preventDefault();
                        void openPage(ref.page_id);
                      },
                    },
                    ref.page_title,
                  ),
                ),
              ),
            ),
      )
    : null;

  const subjectPool = subjectType === 'user' ? subjects.users : subjects.groups;
  const subjectName = (type, id) => {
    if (type === 'user') {
      const user = subjects.users.find((item) => item.id === id);
      return user ? user.email || user.name || user.id : id;
    }
    const group = subjects.groups.find((item) => item.id === id);
    return group ? group.name || group.id : id;
  };

  const rightsPanel = page
    ? h(
        'div',
        { className: 'kb-panel' },
        h(
          'div',
          { className: 'kb-row' },
          h(
            'button',
            {
              type: 'button',
              className: `btn${aclTarget === 'page' ? ' btn--primary' : ' btn--ghost'}`,
              onClick: () => setAclTarget('page'),
            },
            t('Права страницы'),
          ),
          page.folder_id
            ? h(
                'button',
                {
                  type: 'button',
                  className: `btn${aclTarget === 'folder' ? ' btn--primary' : ' btn--ghost'}`,
                  onClick: () => setAclTarget('folder'),
                },
                t('Права папки «{0}»', { 0: page.folder_name || folderName(page.folder_id) }),
              )
            : null,
        ),
        h(
          'p',
          { className: 'kb-muted' },
          aclTarget === 'folder'
            ? t('Правила папки действуют на вложенные папки и страницы.')
            : t('Без правил действуют права модуля. Права страницы не расширяют права модуля.'),
        ),
        !acl || !acl.entries
          ? h('p', { className: 'kb-muted' }, t('Загрузка…'))
          : acl.entries.length === 0
            ? h('p', { className: 'kb-muted' }, t('Правил пока нет.'))
            : h(
                'div',
                { className: 'kb-list' },
                acl.entries.map((entry) =>
                  h(
                    'div',
                    { key: entry.id, className: 'kb-item' },
                    h(
                      'span',
                      { className: 'kb-item__main' },
                      h('strong', null, subjectName(entry.subject_type, entry.subject_id)),
                      h(
                        'span',
                        { className: 'kb-item__note' },
                        entry.subject_type === 'user' ? t('Пользователь') : t('Группа'),
                      ),
                      h('span', { className: 'kb-item__note' }, t(ROLE_LABELS[entry.role] || entry.role)),
                    ),
                    canEdit && page.my_role !== 'viewer'
                      ? h(
                          'button',
                          {
                            type: 'button',
                            className: 'btn btn--ghost btn--danger',
                            disabled: busy,
                            onClick: () => void removeAcl(entry.id),
                          },
                          t('Убрать'),
                        )
                      : null,
                  ),
                ),
              ),
        canEdit
          ? h(
              'form',
              { className: 'kb-row', onSubmit: addAcl },
              h(
                'select',
                {
                  value: subjectType,
                  onChange: (event) => {
                    setSubjectType(event.target.value);
                    setSubjectId('');
                  },
                  'aria-label': t('Кому'),
                },
                h('option', { key: 'user', value: 'user' }, t('Пользователь')),
                h('option', { key: 'group', value: 'group' }, t('Группа')),
              ),
              subjectPool.length > 0
                ? h(
                    'select',
                    {
                      value: subjectId,
                      onChange: (event) => setSubjectId(event.target.value),
                      'aria-label': t('Кто получает право'),
                    },
                    [
                      h('option', { key: '', value: '' }, t('Выберите')),
                      ...subjectPool.map((item) =>
                        h(
                          'option',
                          { key: item.id, value: item.id },
                          item.email || item.name || item.id,
                        ),
                      ),
                    ],
                  )
                : h('input', {
                    value: subjectId,
                    onChange: (event) => setSubjectId(event.target.value),
                    placeholder: subjectType === 'user' ? t('ID пользователя') : t('ID группы'),
                    'aria-label': t('ID пользователя или группы'),
                    maxLength: 36,
                  }),
              h(
                'select',
                {
                  value: aclRole,
                  onChange: (event) => setAclRole(event.target.value),
                  'aria-label': t('Роль'),
                },
                h('option', { key: 'viewer', value: 'viewer' }, t('Чтение')),
                h('option', { key: 'editor', value: 'editor' }, t('Правка')),
              ),
              h(
                'button',
                { type: 'submit', className: 'btn btn--primary', disabled: busy || !subjectId },
                t('Дать право'),
              ),
            )
          : null,
      )
    : null;

  const linksPanel = page
    ? h(
        'div',
        { className: 'kb-panel' },
        h('h3', { className: 'kb-section-title' }, t('Привязка к процессам')),
        page.links.length === 0
          ? h('p', { className: 'kb-muted' }, t('Страница пока не привязана к диаграмме.'))
          : h(
              'div',
              { className: 'kb-chips' },
              page.links.map((link) => {
                const url = diagramUrl(link.diagram_id, link.element_id || undefined);
                const diagram = diagrams.find((item) => item.id === link.diagram_id);
                const diagramName = diagram && diagram.title ? `«${diagram.title}»` : link.diagram_id;
                const label = link.element_id
                  ? `${diagramName}, ${link.element_id}`
                  : diagramName;
                return h(
                  'span',
                  { key: link.id, className: 'kb-chip' },
                  h('a', { href: url }, label),
                  canManagePage
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'kb-chip__remove',
                          title: t('Убрать привязку'),
                          'aria-label': t('Убрать привязку'),
                          onClick: () => void removeLink(link.id),
                        },
                        '×',
                      )
                    : null,
                );
              }),
            ),
        canManagePage
          ? h(
              'form',
              { className: 'kb-row', onSubmit: saveLink },
              diagrams.length > 0
                ? h(
                    'select',
                    {
                      value: linkDiagram,
                      onChange: (event) => setLinkDiagram(event.target.value),
                      'aria-label': t('Диаграмма'),
                      required: true,
                    },
                    [
                      h('option', { key: '', value: '' }, t('Выберите диаграмму')),
                      ...diagrams.map((diagram) =>
                        h('option', { key: diagram.id, value: diagram.id }, diagram.title || diagram.id),
                      ),
                    ],
                  )
                : h('input', {
                    value: linkDiagram,
                    onChange: (event) => setLinkDiagram(event.target.value),
                    placeholder: t('ID диаграммы'),
                    'aria-label': t('ID диаграммы'),
                    maxLength: 64,
                    required: true,
                  }),
              h('input', {
                value: linkElement,
                onChange: (event) => setLinkElement(event.target.value),
                placeholder: t('ID элемента (необязательно)'),
                'aria-label': t('ID элемента (необязательно)'),
                maxLength: 128,
              }),
              h('button', { type: 'submit', className: 'btn btn--ghost', disabled: busy }, t('Привязать')),
            )
          : null,
      )
    : null;

  const tabBodies = page
    ? {
        content: h(
          'div',
          { className: 'kb-panel' },
          h(
            'div',
            { className: 'kb-row' },
            statusBadge(page.active_status),
            h('span', { className: 'kb-muted' }, t('Действующая версия {0}', { 0: page.active_version })),
            page.has_draft
              ? h('span', { className: 'kb-muted' }, t('Есть версия в разработке: {0}', { 0: page.version }))
              : null,
          ),
          h('div', { className: 'kb-page__content' }, h(MarkdownView, { text: page.active_content_md })),
        ),
        versions: versionsPanel,
        comments: commentsPanel,
        refs: h('div', { className: 'kb-panel' }, refsPanel, linksPanel),
        rights: rightsPanel,
      }
    : {};

  let mainContent;
  if (mode === 'create' || mode === 'edit') {
    mainContent = editor;
  } else if (page) {
    mainContent = h(
      'article',
      { className: 'kb-page' },
      h(
        'div',
        { className: 'kb-page__head' },
        h(
          'div',
          null,
          h('h2', { className: 'kb-page__title' }, page.title),
          h(
            'div',
            { className: 'kb-page__meta' },
            `${page.space_name}`,
            page.folder_name ? ` · ${page.folder_name}` : '',
            ` · ${t('Версия {0}', { 0: page.version })}`,
            ` · ${formatDate(page.updated_at)}`,
            ` · ${t('Мои права')}: ${t(ROLE_LABELS[page.my_role] || page.my_role)}`,
          ),
        ),
        h(
          'div',
          { className: 'kb-page__actions' },
          h('button', { type: 'button', className: 'btn btn--ghost', onClick: closePage }, t('Закрыть')),
          canEdit && canManagePage
            ? h('button', { type: 'button', className: 'btn', onClick: startEdit, disabled: busy }, t('Изменить'))
            : null,
          canEdit && canManagePage
            ? h(
                'button',
                { type: 'button', className: 'btn btn--ghost btn--danger', onClick: deletePage, disabled: busy },
                t('Удалить'),
              )
            : null,
        ),
      ),
      h(
        'div',
        { className: 'kb-tabs', role: 'tablist' },
        TABS.map((item) =>
          h(
            'button',
            {
              key: item.id,
              type: 'button',
              role: 'tab',
              'aria-selected': tab === item.id,
              className: `kb-tab${tab === item.id ? ' kb-tab--active' : ''}`,
              onClick: () => setTab(item.id),
            },
            t(item.title),
          ),
        ),
      ),
      tabBodies[tab] || null,
    );
  } else {
    mainContent = h(
      'div',
      { className: 'kb-empty' },
      spaces.length === 0 && canEdit
        ? t('Создайте первое пространство слева, затем добавьте страницу.')
        : t('Выберите страницу слева или создайте новую.'),
    );
  }

  const toc = page && mode === 'view' && tab === 'content' ? page.toc : [];
  const tocPanel = h(
    'aside',
    { className: 'kb-toc' },
    h('h2', { className: 'kb-section-title' }, t('Оглавление')),
    toc.length === 0
      ? h('p', { className: 'kb-muted' }, t('Нет заголовков'))
      : h(
          'nav',
          { className: 'kb-toc__list', 'aria-label': t('Оглавление') },
          toc.map((item) =>
            h(
              'a',
              {
                key: item.id,
                href: `#${item.id}`,
                className: `kb-toc__link kb-toc__link--l${item.level}`,
                onClick: (event) => {
                  event.preventDefault();
                  scrollToHeading(item.id);
                },
              },
              item.text,
            ),
          ),
        ),
  );

  return h(
    'div',
    { className: 'kb' },
    h(
      'header',
      { className: 'kb__head' },
      h(
        'div',
        null,
        h('h1', { className: 'kb__title' }, t('База знаний')),
        h(
          'p',
          { className: 'kb__subtitle' },
          activeSpace ? `${activeSpace.name} · ${t('документы, версии и права доступа')}` : t('Документы, версии и права доступа'),
        ),
      ),
      h(
        'div',
        { className: 'kb__search' },
        h('input', {
          type: 'search',
          value: query,
          onChange: (event) => setQuery(event.target.value),
          placeholder: t('Поиск по страницам'),
          'aria-label': t('Поиск по страницам'),
        }),
        h(
          'label',
          { className: 'kb-search-scope' },
          h('input', {
            type: 'checkbox',
            checked: searchAll,
            onChange: (event) => setSearchAll(event.target.checked),
          }),
          t('Во всех пространствах'),
        ),
      ),
    ),
    error ? h('p', { className: 'kb-error', role: 'alert' }, error) : null,
    h(
      'div',
      { className: 'kb__layout' },
      h('aside', { className: 'kb__sidebar' }, spacesPanel, treePanel),
      h('main', { style: { minWidth: 0 } }, mainContent),
      tocPanel,
    ),
  );
}
