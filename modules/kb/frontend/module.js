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
.kb-search-scope input { padding: 0; }
.kb input, .kb select, .kb textarea, .kb button { font: inherit; color: var(--text); }
.kb input, .kb select, .kb textarea { padding: 7px 9px; border: 1px solid var(--border-strong); border-radius: 0; background: var(--surface); }
.kb input:focus-visible, .kb select:focus-visible, .kb textarea:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
.kb textarea { resize: vertical; width: 100%; }
.kb__layout { display: grid; grid-template-columns: 250px minmax(0, 1fr) 200px; gap: 16px; align-items: start; min-height: 0; }
.kb__sidebar, .kb-page, .kb-editor, .kb-toc { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.kb__sidebar, .kb-page, .kb-editor, .kb-toc { padding: 14px; border: 1px solid var(--border); border-radius: 0; background: var(--surface); }
.kb-section-title { margin: 0; font-size: 12px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--text-muted); }
.kb-spaces { display: flex; flex-direction: column; gap: 4px; }
.kb-space { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.kb-space__btn { flex: 1; padding: 6px 8px; border: 1px solid transparent; border-radius: 0; background: transparent; text-align: left; cursor: pointer; }
.kb-space__btn:hover { background: var(--surface-muted); }
.kb-space__btn--active { border-color: var(--accent); background: var(--accent-soft); color: var(--accent); font-weight: 600; }
.kb-space__count { color: var(--text-subtle); font-size: 11px; }
.kb-space__desc { display: block; overflow: hidden; color: var(--text-subtle); font-size: 11px; font-weight: 400; text-overflow: ellipsis; white-space: nowrap; }
.kb-space__actions { display: flex; flex-wrap: wrap; gap: 6px; }
.kb-space-edit { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; padding: 8px; border: 1px solid var(--border); border-radius: 0; background: var(--surface-muted); }
.kb-space-edit input, .kb-space-edit textarea { width: 100%; }
.kb-form-row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.kb-form-row input { flex: 1; min-width: 110px; }
.kb-pages { display: flex; flex-direction: column; gap: 4px; overflow: auto; max-height: 60vh; }
.kb-page-item { display: flex; flex-direction: column; gap: 2px; padding: 8px; border: 1px solid transparent; border-radius: 0; background: transparent; text-align: left; cursor: pointer; }
.kb-page-item:hover { background: var(--surface-muted); }
.kb-page-item--active { border-color: var(--accent); background: var(--accent-soft); }
.kb-page-item__title { font-weight: 600; }
.kb-page-item__snippet { color: var(--text-muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.kb-page-item__meta { color: var(--text-subtle); font-size: 11px; }
.kb-muted { margin: 0; color: var(--text-muted); font-size: 12.5px; }
.kb-error { margin: 0; padding: 8px 10px; border: 1px solid var(--error-border, var(--border)); border-radius: 0; background: var(--error-soft, var(--surface-muted)); color: var(--error); font-size: 13px; }
.kb-page__head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 10px; }
.kb-page__title { margin: 0; font-size: 19px; line-height: 1.25; }
.kb-page__meta { margin-top: 4px; color: var(--text-muted); font-size: 12px; }
.kb-page__actions { display: flex; flex-wrap: wrap; gap: 6px; }
.kb .btn { padding: 6px 10px; border: 1px solid var(--border-strong); border-radius: 0; background: var(--surface); font-size: 12.5px; cursor: pointer; }
.kb .btn:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
.kb .btn:disabled { opacity: 0.55; cursor: default; }
.kb .btn--primary { border-color: var(--accent); background: var(--accent); color: var(--accent-contrast); }
.kb .btn--primary:hover:not(:disabled) { background: var(--accent-hover); color: var(--accent-contrast); }
.kb .btn--ghost { background: transparent; }
.kb-links { display: flex; flex-direction: column; gap: 8px; padding: 10px; border: 1px solid var(--border); border-radius: 0; background: var(--surface-muted); }
.kb-links__list { display: flex; flex-wrap: wrap; gap: 6px; }
.kb-link-chip { display: inline-flex; align-items: center; gap: 4px; padding: 3px 6px 3px 8px; border: 1px solid var(--border); border-radius: 0; background: var(--surface); font-size: 12px; }
.kb-link-chip a { color: var(--accent); text-decoration: none; }
.kb-link-chip a:hover { text-decoration: underline; }
.kb-link-chip__remove { padding: 0 4px; border: 0; background: transparent; color: var(--text-muted); cursor: pointer; font-size: 14px; line-height: 1; }
.kb-link-chip__remove:hover { color: var(--error); }
.kb-links__form { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.kb-links__form input, .kb-links__form select { flex: 1; min-width: 120px; }
.kb-page__content { padding-top: 4px; }
.kb-versions { margin-top: 6px; border-top: 1px solid var(--border); padding-top: 10px; }
.kb-versions__head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 8px; }
.kb-versions__list { display: flex; flex-direction: column; gap: 4px; margin-top: 8px; }
.kb-versions__item { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 5px 8px; border-radius: 0; background: var(--surface-muted); font-size: 12px; }
.kb-versions__item--current { border-left: 3px solid var(--accent); background: var(--accent-soft); }
.kb-versions__badge { padding: 1px 6px; border: 1px solid var(--accent); color: var(--accent); font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.04em; }
.kb-version-panel { display: flex; flex-direction: column; gap: 8px; padding: 10px; border: 1px solid var(--accent); border-radius: 0; background: var(--accent-soft); }
.kb-version-panel__head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
.kb-version-panel__body { max-height: 320px; overflow: auto; padding: 8px; border-radius: 0; background: var(--surface); }
.kb-editor__field { display: flex; flex-direction: column; gap: 4px; font-size: 12.5px; color: var(--text-muted); }
.kb-editor__field input { color: var(--text); font-size: 15px; }
.kb-toolbar { display: flex; flex-wrap: wrap; gap: 4px; }
.kb-toolbar__btn { min-width: 30px; padding: 4px 7px; border: 1px solid var(--border); border-radius: 0; background: var(--surface-muted); cursor: pointer; font-size: 12px; }
.kb-toolbar__btn:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
.kb-toolbar__btn:disabled { opacity: 0.45; cursor: default; }
.kb-toolbar__toggle { margin-left: auto; }
.kb-editor__textarea { min-height: 320px; font-family: var(--font-mono); font-size: 13px; line-height: 1.5; }
.kb-editor__preview { min-height: 320px; max-height: 60vh; overflow: auto; padding: 10px; border: 1px solid var(--border); border-radius: 0; background: var(--surface-muted); }
.kb-editor__split { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 10px; }
@media (max-width: 1100px) { .kb-editor__split { grid-template-columns: minmax(0, 1fr); } }
.kb-editor__pane { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.kb-editor__pane-title { color: var(--text-muted); font-size: 11.5px; text-transform: uppercase; letter-spacing: 0.04em; }
.kb-editor__actions { display: flex; gap: 8px; }
.kb-toc { position: sticky; top: 12px; }
.kb-toc__list { display: flex; flex-direction: column; gap: 3px; }
.kb-toc__link { color: var(--text-muted); text-decoration: none; font-size: 12.5px; line-height: 1.35; }
.kb-toc__link:hover { color: var(--accent); text-decoration: underline; }
.kb-toc__link--l1 { font-weight: 600; }
.kb-toc__link--l2 { padding-left: 8px; }
.kb-toc__link--l3 { padding-left: 16px; }
.kb-toc__link--l4, .kb-toc__link--l5, .kb-toc__link--l6 { padding-left: 24px; font-size: 12px; }
.kb-toc__empty { margin: 0; color: var(--text-subtle); font-size: 12px; }
.kb-empty { padding: 18px; border: 1px dashed var(--border-strong); border-radius: 0; color: var(--text-muted); text-align: center; }
@media (max-width: 1000px) {
  .kb__layout { grid-template-columns: 1fr; }
  .kb-toc { position: static; order: 3; }
  .kb-pages { max-height: 320px; }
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

export default function KbModule({ module }) {
  const permissions = (module && module.granted_permissions) || [];
  const canRead = permissions.includes('kb.read');
  const canEdit = permissions.includes('kb.edit');

  const [spaces, setSpaces] = useState([]);
  const [activeSpaceId, setActiveSpaceId] = useState('');
  const [pages, setPages] = useState([]);
  const [query, setQuery] = useState('');
  const [searchAll, setSearchAll] = useState(false);
  const [diagrams, setDiagrams] = useState([]);
  const [refreshKey, setRefreshKey] = useState(0);
  const [page, setPage] = useState(null);
  const [mode, setMode] = useState('view');
  const [draftTitle, setDraftTitle] = useState('');
  const [draftContent, setDraftContent] = useState('');
  const [draftSpaceId, setDraftSpaceId] = useState('');
  const [splitView, setSplitView] = useState(true);
  const [selectedVersion, setSelectedVersion] = useState(null);
  const [linkDiagram, setLinkDiagram] = useState('');
  const [linkElement, setLinkElement] = useState('');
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
      setActiveSpaceId(detail.space_id);
      setSelectedVersion(null);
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
    } catch (err) {
      setError(errorText(err));
    }
  }, [page]);

  function closePage() {
    setPage(null);
    setMode('view');
    setSelectedVersion(null);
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
    setPreviewMode(false);
    setSelectedVersion(null);
    setError('');
    setMode('edit');
  }

  function startCreate() {
    if (!activeSpaceId) {
      return;
    }
    setDraftTitle('');
    setDraftContent('');
    setDraftSpaceId(activeSpaceId);
    setPreviewMode(false);
    setSelectedVersion(null);
    setError('');
    setPage(null);
    setPageParam(null);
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
          }),
        });
      }
      if (detail) {
        setPage(detail);
        setDraftTitle(detail.title);
        setDraftContent(detail.content_md);
        setDraftSpaceId(detail.space_id);
        setMode('view');
        setActiveSpaceId(detail.space_id);
        setPageParam(detail.id);
        await loadSpaces(detail.space_id);
        setRefreshKey((value) => value + 1);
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
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function restoreVersion(versionNumber) {
    if (!page) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      const detail = await apiRequest(
        `/kb/pages/${encodeURIComponent(page.id)}/versions/${versionNumber}/restore`,
        { method: 'POST' },
      );
      setPage(detail);
      setDraftTitle(detail.title);
      setDraftContent(detail.content_md);
      setDraftSpaceId(detail.space_id);
      setSelectedVersion(null);
      setRefreshKey((value) => value + 1);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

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

  const sidebar = h(
    'aside',
    { className: 'kb__sidebar' },
    h(
      'div',
      null,
      h(
        'div',
        { className: 'kb__sidebar-head', style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' } },
        h('h2', { className: 'kb-section-title' }, t('Пространства')),
        canEdit
          ? h(
              'button',
              {
                type: 'button',
                className: 'btn btn--ghost',
                onClick: () => setShowSpaceForm((value) => !value),
                title: t('Новое пространство'),
              },
              showSpaceForm ? '×' : '+',
            )
          : null,
      ),
      showSpaceForm && canEdit
        ? h(
            'form',
            { className: 'kb-form-row', onSubmit: createSpace, style: { marginTop: '8px' } },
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
        { className: 'kb-spaces', style: { marginTop: '8px' } },
        spaces.length === 0
          ? h('p', { className: 'kb-muted' }, t('Пространств пока нет.'))
          : spaces.map((space) =>
              h(
                'div',
                { key: space.id, className: 'kb-space' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: `kb-space__btn${space.id === activeSpaceId ? ' kb-space__btn--active' : ''}`,
                    title: space.description || undefined,
                    onClick: () => {
                      setActiveSpaceId(space.id);
                      setQuery('');
                      setEditingSpace(false);
                    },
                  },
                  space.name,
                  ' ',
                  h('span', { className: 'kb-space__count' }, String(space.page_count)),
                ),
              ),
            ),
      ),
      activeSpace && activeSpace.description
        ? h('p', { className: 'kb-muted' }, activeSpace.description)
        : null,
      canEdit && activeSpace
        ? editingSpace
          ? h(
              'form',
              { className: 'kb-space-edit', onSubmit: saveSpace },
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
                { className: 'kb-form-row' },
                h('button', { type: 'submit', className: 'btn btn--primary', disabled: busy }, t('Сохранить')),
                h(
                  'button',
                  { type: 'button', className: 'btn btn--ghost', onClick: () => setEditingSpace(false) },
                  t('Отмена'),
                ),
              ),
            )
          : h(
              'div',
              { className: 'kb-space__actions' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn--ghost',
                  onClick: startEditSpace,
                  disabled: busy,
                  style: { fontSize: '11.5px' },
                },
                t('Изменить пространство'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn--ghost',
                  onClick: deleteSpace,
                  disabled: busy,
                  style: { fontSize: '11.5px' },
                },
                t('Удалить пространство'),
              ),
            )
        : null,
    ),
    h(
      'div',
      null,
      h(
        'div',
        { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' } },
        h('h2', { className: 'kb-section-title' }, t('Страницы')),
        canEdit && activeSpaceId
          ? h(
              'button',
              { type: 'button', className: 'btn btn--primary', onClick: startCreate },
              t('Новая страница'),
            )
          : null,
      ),
      h(
        'div',
        { className: 'kb-pages', style: { marginTop: '8px' } },
        !activeSpaceId
          ? h('p', { className: 'kb-muted' }, t('Создайте пространство, чтобы добавить страницы.'))
          : pages.length === 0
            ? h('p', { className: 'kb-muted' }, query.trim() ? t('Ничего не найдено.') : t('Страниц пока нет.'))
            : pages.map((item) =>
                h(
                  'button',
                  {
                    key: item.id,
                    type: 'button',
                    className: `kb-page-item${page && page.id === item.id ? ' kb-page-item--active' : ''}`,
                    onClick: () => void openPage(item.id),
                  },
                  h('span', { className: 'kb-page-item__title' }, item.title),
                  item.snippet
                    ? h('span', { className: 'kb-page-item__snippet' }, item.snippet)
                    : null,
                  h(
                    'span',
                    { className: 'kb-page-item__meta' },
                    `${t('Версия {0}', { 0: item.version })} · ${formatDate(item.updated_at)}`,
                  ),
                ),
              ),
      ),
    ),
  );

  let mainContent;
  if (mode === 'create' || mode === 'edit') {
    mainContent = h(
      'form',
      { className: 'kb-editor', onSubmit: savePage },
      h(
        'label',
        { className: 'kb-editor__field' },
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
            onChange: (event) => setDraftSpaceId(event.target.value),
            disabled: spaces.length < 2,
          },
          spaces.map((space) => h('option', { key: space.id, value: space.id }, space.name)),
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
              h(
                'div',
                { className: 'kb-editor__preview' },
                h(MarkdownView, { text: draftContent }),
              ),
            )
          : null,
      ),
      h(
        'div',
        { className: 'kb-editor__actions' },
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
              }
            },
          },
          t('Отмена'),
        ),
      ),
    );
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
            `${page.space_name} · ${t('Версия {0}', { 0: page.version })} · ${formatDate(page.updated_at)}`,
          ),
        ),
        canEdit
          ? h(
              'div',
              { className: 'kb-page__actions' },
              h('button', { type: 'button', className: 'btn', onClick: startEdit, disabled: busy }, t('Изменить')),
              h('button', { type: 'button', className: 'btn btn--ghost', onClick: deletePage, disabled: busy }, t('Удалить')),
            )
          : null,
      ),
      h(
        'section',
        { className: 'kb-links' },
        h('h3', { className: 'kb-section-title' }, t('Привязка к процессам')),
        page.links.length === 0
          ? h('p', { className: 'kb-muted' }, t('Страница пока не привязана к диаграмме.'))
          : h(
              'div',
              { className: 'kb-links__list' },
              page.links.map((link) => {
                const url = diagramUrl(link.diagram_id, link.element_id || undefined);
                const diagram = diagrams.find((item) => item.id === link.diagram_id);
                const diagramName = diagram && diagram.title ? `«${diagram.title}»` : link.diagram_id;
                const label = link.element_id
                  ? t('Диаграмма {0}, элемент {1}', { 0: diagramName, 1: link.element_id })
                  : t('Диаграмма {0}', { 0: diagramName });
                return h(
                  'span',
                  { key: link.id, className: 'kb-link-chip' },
                  h('a', { href: url }, label),
                  canEdit
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'kb-link-chip__remove',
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
        canEdit
          ? h(
              'form',
              { className: 'kb-links__form', onSubmit: saveLink },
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
      ),
      selectedVersion
        ? h(
            'section',
            { className: 'kb-version-panel' },
            h(
              'div',
              { className: 'kb-version-panel__head' },
              h(
                'span',
                null,
                `${t('Версия {0}', { 0: selectedVersion.version })} · ${selectedVersion.title} · ${formatDate(selectedVersion.created_at)}`,
              ),
              h(
                'div',
                { className: 'kb-page__actions' },
                canEdit
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'btn btn--primary',
                        disabled: busy,
                        onClick: () => void restoreVersion(selectedVersion.version),
                      },
                      t('Восстановить'),
                    )
                  : null,
                h(
                  'button',
                  { type: 'button', className: 'btn btn--ghost', onClick: () => setSelectedVersion(null) },
                  t('Закрыть'),
                ),
              ),
            ),
            h(
              'div',
              { className: 'kb-version-panel__body' },
              h(MarkdownView, { text: selectedVersion.content_md, withHeadingIds: false }),
            ),
          )
        : null,
      h('div', { className: 'kb-page__content' }, h(MarkdownView, { text: page.content_md })),
      h(
        'section',
        { className: 'kb-versions' },
        h(
          'div',
          { className: 'kb-versions__head' },
          h('h2', { className: 'kb-section-title' }, `${t('История версий')} (${page.versions.length})`),
          h(
            'span',
            { className: 'kb-muted' },
            `${t('Сейчас')}: ${t('Версия {0}', { 0: page.version })} · ${formatDate(page.updated_at)}`,
          ),
        ),
        h(
          'div',
          { className: 'kb-versions__list' },
          page.versions.map((version) =>
            h(
              'div',
              {
                key: version.version,
                className:
                  version.version === page.version
                    ? 'kb-versions__item kb-versions__item--current'
                    : 'kb-versions__item',
              },
              h(
                'span',
                null,
                `${t('Версия {0}', { 0: version.version })} · ${version.title} · ${formatDate(version.created_at)}`,
              ),
              h(
                'div',
                { className: 'kb-page__actions' },
                version.version === page.version
                  ? h('span', { className: 'kb-versions__badge' }, t('Текущая'))
                  : null,
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn--ghost',
                    onClick: () => void openVersion(version.version),
                  },
                  t('Открыть'),
                ),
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
              ),
            ),
          ),
        ),
      ),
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

  const toc = page && mode === 'view' ? page.toc : [];
  const tocPanel = h(
    'aside',
    { className: 'kb-toc' },
    h('h2', { className: 'kb-section-title' }, t('Оглавление')),
    toc.length === 0
      ? h('p', { className: 'kb-toc__empty' }, t('Нет заголовков'))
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
        h('p', { className: 'kb__subtitle' }, t('Документация процессов, регламенты и привязка к схемам')),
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
      sidebar,
      h('main', { style: { minWidth: 0 } }, mainContent),
      tocPanel,
    ),
  );
}
