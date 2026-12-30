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

function isEscaped(value, index) {
  let backslashes = 0;
  let position = index - 1;
  while (position >= 0 && value[position] === '\\') {
    backslashes += 1;
    position -= 1;
  }
  return backslashes % 2 === 1;
}

function splitTableRow(line) {
  let value = line.trim();
  if (value.startsWith('|')) {
    value = value.slice(1);
  }
  if (value.endsWith('|') && !isEscaped(value, value.length - 1)) {
    value = value.slice(0, -1);
  }
  const cells = [];
  let cell = '';
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (
      char === '\\' &&
      index + 1 < value.length &&
      (value[index + 1] === '|' || value[index + 1] === '\\')
    ) {
      cell += value[index + 1];
      index += 1;
      continue;
    }
    if (char === '|') {
      cells.push(cell.trim());
      cell = '';
      continue;
    }
    cell += char;
  }
  cells.push(cell.trim());
  return cells;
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
    return h('p', { className: 'kb-doc kb-doc--empty' }, t('Пока пусто.'));
  }
  const counter = withHeadingIds ? { current: 0 } : null;
  return h(
    'div',
    { className: 'kb-doc' },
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
// --- Визуальный редактор: Markdown <-> HTML --------------------------------

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function inlineToHtml(tokens) {
  return tokens
    .map((token) => {
      const text = escapeHtml(token.value);
      switch (token.kind) {
        case 'strong':
          return `<strong>${text}</strong>`;
        case 'em':
          return `<em>${text}</em>`;
        case 'code':
          return `<code>${text}</code>`;
        case 'link':
          return isSafeUrl(token.url) ? `<a href="${escapeHtml(token.url)}">${text}</a>` : text;
        case 'image':
          return isAllowedImageUrl(token.url)
            ? `<img src="${escapeHtml(token.url)}" alt="${text}">`
            : text;
        default:
          return text.replace(/\n/g, '<br>');
      }
    })
    .join('');
}

function blockToHtml(block) {
  switch (block.kind) {
    case 'heading':
      return `<h${block.level}>${inlineToHtml(block.inlines)}</h${block.level}>`;
    case 'paragraph':
      return `<p>${inlineToHtml(block.inlines)}</p>`;
    case 'list': {
      const tag = block.ordered ? 'ol' : 'ul';
      const items = block.items
        .map((item) => {
          const checked =
            item.checked === null ? '' : `<input type="checkbox"${item.checked ? ' checked' : ''}> `;
          return `<li>${checked}${inlineToHtml(item.inlines)}</li>`;
        })
        .join('');
      return `<${tag}>${items}</${tag}>`;
    }
    case 'blockquote':
      return `<blockquote>${block.blocks.map(blockToHtml).join('')}</blockquote>`;
    case 'code':
      return `<pre>${escapeHtml(block.code)}</pre>`;
    case 'hr':
      return '<hr>';
    case 'table': {
      const head = block.headers.map((cell) => `<th>${inlineToHtml(cell)}</th>`).join('');
      const body = block.rows
        .map((row) => `<tr>${row.map((cell) => `<td>${inlineToHtml(cell)}</td>`).join('')}</tr>`)
        .join('');
      return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
    }
    default:
      return '';
  }
}

const EMPTY_PARAGRAPH = '<p><br></p>';

function markdownToHtml(markdown) {
  const html = parseMarkdown(markdown).map(blockToHtml).join('');
  return html === '' ? EMPTY_PARAGRAPH : html;
}

function textToMarkdown(node, marks) {
  const raw = String(node.nodeValue || '').replace(/\s+/g, ' ');
  if (raw === '' || raw === ' ') {
    return raw;
  }
  const parts = /^(\s*)([\s\S]*?)(\s*)$/.exec(raw);
  const lead = parts ? parts[1] : '';
  const core = parts ? parts[2] : raw;
  const trail = parts ? parts[3] : '';
  if (core === '') {
    return raw;
  }
  let value = core;
  if (marks.code) {
    value = `\`${value}\``;
  } else {
    if (marks.strong) {
      value = `**${value}**`;
    }
    if (marks.em) {
      value = `*${value}*`;
    }
  }
  return `${lead}${value}${trail}`;
}

function inlineFromNode(node, marks) {
  if (node.nodeType === 3) {
    return textToMarkdown(node, marks);
  }
  if (node.nodeType !== 1) {
    return '';
  }
  const tag = node.tagName.toLowerCase();
  if (tag === 'br') {
    return '\n';
  }
  if (tag === 'img') {
    return `![${node.getAttribute('alt') || ''}](${node.getAttribute('src') || ''})`;
  }
  const next = { strong: marks.strong, em: marks.em, code: marks.code };
  if (tag === 'strong' || tag === 'b') {
    next.strong = true;
  }
  if (tag === 'em' || tag === 'i') {
    next.em = true;
  }
  if (tag === 'code' || tag === 'kbd' || tag === 'samp') {
    next.code = true;
  }
  const children = Array.from(node.childNodes)
    .map((child) => inlineFromNode(child, next))
    .join('');
  if (tag === 'a') {
    const href = node.getAttribute('href') || '';
    const label = children.trim() || href;
    return isSafeUrl(href) ? `[${label}](${href})` : label;
  }
  return children;
}

function rowsOf(node) {
  return Array.from(node.querySelectorAll('tr')).map((row) =>
    Array.from(row.children).map((cell) =>
      inlineFromNode(cell, { strong: false, em: false, code: false })
        .trim()
        .replace(/\\/g, '\\\\')
        .replace(/\|/g, '\\|'),
    ),
  );
}

function tableToMarkdown(node) {
  const rows = rowsOf(node).filter((row) => row.length > 0);
  if (rows.length === 0) {
    return '';
  }
  // Число колонок задаёт заголовок: лишние пустые колонки не добираем.
  const width = rows[0].length;
  const normalize = (row) => {
    const cells = row.slice(0, width);
    while (cells.length < width) {
      cells.push('');
    }
    return cells;
  };
  const head = normalize(rows[0]);
  const lines = [
    `| ${head.join(' | ')} |`,
    `| ${head.map(() => '---').join(' | ')} |`,
  ];
  rows.slice(1).forEach((row) => {
    lines.push(`| ${normalize(row).join(' | ')} |`);
  });
  return lines.join('\n');
}

function listToMarkdown(node, depth) {
  const ordered = node.tagName.toLowerCase() === 'ol';
  const items = Array.from(node.children).filter((child) => child.tagName.toLowerCase() === 'li');
  return items
    .map((item, index) => {
      const indent = '  '.repeat(depth);
      const checkbox = Array.from(item.children).find(
        (child) => child.tagName.toLowerCase() === 'input',
      );
      const mark =
        checkbox === undefined ? '' : checkbox.checked === true ? '[x] ' : '[ ] ';
      const nested = [];
      let text = '';
      Array.from(item.childNodes).forEach((child) => {
        if (child === checkbox) {
          return;
        }
        if (child.nodeType === 1 && ['ul', 'ol'].includes(child.tagName.toLowerCase())) {
          nested.push(listToMarkdown(child, depth + 1));
          return;
        }
        text += inlineFromNode(child, { strong: false, em: false, code: false });
      });
      const marker = ordered ? `${index + 1}. ` : '- ';
      const head = `${indent}${marker}${mark}${text.trim()}`;
      return nested.length === 0 ? head : [head, ...nested].join('\n');
    })
    .join('\n');
}

function nodeToMarkdown(node) {
  if (node.nodeType === 3) {
    return textToMarkdown(node, { strong: false, em: false, code: false });
  }
  if (node.nodeType !== 1) {
    return '';
  }
  const tag = node.tagName.toLowerCase();
  if (/^h[1-6]$/.test(tag)) {
    const text = inlineFromNode(node, { strong: false, em: false, code: false }).trim();
    return text === '' ? '' : `${'#'.repeat(Number(tag.charAt(1)))} ${text}`;
  }
  if (tag === 'p' || tag === 'div' || tag === 'section' || tag === 'article') {
    const inner = Array.from(node.children);
    if (tag === 'p' || inner.length === 0) {
      return inlineFromNode(node, { strong: false, em: false, code: false }).trim();
    }
    return inner.map((child) => nodeToMarkdown(child)).filter((part) => part !== '').join('\n\n');
  }
  if (tag === 'ul' || tag === 'ol') {
    return listToMarkdown(node, 0);
  }
  if (tag === 'blockquote') {
    const body = Array.from(node.childNodes)
      .map((child) => nodeToMarkdown(child))
      .filter((part) => part !== '')
      .join('\n\n');
    return body
      .split('\n')
      .map((line) => (line.trim() === '' ? '>' : `> ${line}`))
      .join('\n');
  }
  if (tag === 'pre') {
    const code = (node.textContent || '').replace(/\n+$/, '');
    return `\`\`\`\n${code}\n\`\`\``;
  }
  if (tag === 'hr') {
    return '---';
  }
  if (tag === 'table') {
    return tableToMarkdown(node);
  }
  if (tag === 'br') {
    return '';
  }
  return inlineFromNode(node, { strong: false, em: false, code: false }).trim();
}

function htmlToMarkdown(root) {
  if (!root) {
    return '';
  }
  const parts = Array.from(root.childNodes)
    .map((node) => nodeToMarkdown(node))
    .filter((part) => part !== '')
    .map((part) => part.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim());
  return parts.join('\n\n').trim();
}

// --- Визуальный редактор: поле ввода -------------------------------------

const TABLE_HTML =
  '<table><thead><tr><th>Колонка 1</th><th>Колонка 2</th></tr></thead>' +
  '<tbody><tr><td></td><td></td></tr></tbody></table><p><br></p>';

const VISUAL_BUTTONS = [
  { command: 'bold', symbol: 'Ж', title: 'Полужирный' },
  { command: 'italic', symbol: 'К', title: 'Курсив' },
  { command: 'formatBlock:h2', symbol: 'H2', title: 'Заголовок 1' },
  { command: 'formatBlock:h3', symbol: 'H3', title: 'Заголовок 2' },
  { command: 'formatBlock:p', symbol: 'Абзац', title: 'Обычный текст' },
  { command: 'insertUnorderedList', symbol: '•', title: 'Маркированный список' },
  { command: 'insertOrderedList', symbol: '1.', title: 'Нумерованный список' },
  { command: 'formatBlock:blockquote', symbol: '❝', title: 'Цитата' },
  { command: 'code', symbol: '`', title: 'Код в строке' },
  { command: 'formatBlock:pre', symbol: '{}', title: 'Блок кода' },
  { command: 'link', symbol: '🔗', title: 'Ссылка' },
  { command: 'table', symbol: '▦', title: 'Таблица' },
  { command: 'insertHorizontalRule', symbol: '—', title: 'Разделитель' },
];

function RichEditor({ markdown, onChange, placeholder }) {
  const ref = useRef(null);
  const emitted = useRef(markdown);
  const mounted = useRef(false);

  useEffect(() => {
    const node = ref.current;
    if (!node) {
      return;
    }
    if (!mounted.current) {
      mounted.current = true;
      node.innerHTML = markdownToHtml(markdown);
      emitted.current = markdown;
      return;
    }
    if (markdown === emitted.current) {
      return;
    }
    node.innerHTML = markdownToHtml(markdown);
    emitted.current = markdown;
  }, [markdown]);

  function sync() {
    const node = ref.current;
    if (!node) {
      return;
    }
    const next = htmlToMarkdown(node);
    emitted.current = next;
    onChange(next);
  }

  function runCommand(button) {
    const node = ref.current;
    if (!node) {
      return;
    }
    node.focus();
    const [command, argument] = button.split(':');
    try {
      if (command === 'code') {
        const selected = String(window.getSelection() || '').trim();
        document.execCommand('insertHTML', false, `<code>${escapeHtml(selected || t('код'))}</code>`);
      } else if (command === 'link') {
        const url = window.prompt(t('Адрес ссылки'), 'https://');
        if (url && isSafeUrl(url)) {
          const selected = String(window.getSelection() || '').trim();
          document.execCommand(
            'insertHTML',
            false,
            `<a href="${escapeHtml(url)}">${escapeHtml(selected || url)}</a>`,
          );
        }
      } else if (command === 'table') {
        document.execCommand('insertHTML', false, TABLE_HTML);
      } else if (command === 'formatBlock') {
        document.execCommand('formatBlock', false, argument);
      } else {
        document.execCommand(command, false);
      }
    } catch {
      /* браузер без поддержки команды */
    }
    sync();
  }

  function handlePaste(event) {
    const text = event.clipboardData ? event.clipboardData.getData('text/plain') : '';
    if (!text) {
      return;
    }
    event.preventDefault();
    try {
      document.execCommand('insertText', false, text);
    } catch {
      /* вставка обычным способом */
    }
    sync();
  }

  return h(
    'div',
    { className: 'kb-rich' },
    h(
      'div',
      { className: 'kb-rich__toolbar', role: 'toolbar', 'aria-label': t('Форматирование') },
      VISUAL_BUTTONS.map((button) =>
        h(
          'button',
          {
            key: button.command,
            type: 'button',
            className: 'kb-rich__btn',
            title: t(button.title),
            'aria-label': t(button.title),
            onMouseDown: (event) => event.preventDefault(),
            onClick: () => runCommand(button.command),
          },
          button.symbol,
        ),
      ),
    ),
    h('div', {
      ref,
      className: 'kb-rich__field kb-doc',
      contentEditable: true,
      suppressContentEditableWarning: true,
      role: 'textbox',
      'aria-multiline': 'true',
      'data-placeholder': placeholder || t('Текст страницы'),
      spellCheck: true,
      onInput: sync,
      onBlur: sync,
      onPaste: handlePaste,
    }),
  );
}
// --- Стили модуля ----------------------------------------------------------

const STYLE_ID = 'kb-module-style';
const STYLES = `
.kb { display: flex; flex-direction: column; gap: 0; width: 100%; min-width: 0; }
.kb.page--list { max-width: 1560px; }
.kb *, .kb *::before, .kb *::after { border-radius: 0 !important; }
.kb input, .kb select, .kb textarea, .kb button { font: inherit; color: var(--text); border-radius: 0; }
.kb input, .kb select, .kb textarea { padding: 6px 8px; border: 1px solid var(--border-strong); background: var(--surface); }
.kb textarea { width: 100%; resize: vertical; }
.kb input:focus-visible, .kb select:focus-visible, .kb textarea:focus-visible, .kb button:focus-visible, .kb [contenteditable]:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
.kb .btn { padding: 5px 9px; border: 1px solid var(--border-strong); background: var(--surface); font-size: 12.5px; cursor: pointer; }
.kb .btn:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
.kb .btn:disabled { opacity: 0.55; cursor: default; }
.kb .btn--primary { border-color: var(--accent); background: var(--accent); color: var(--accent-contrast); }
.kb .btn--primary:hover:not(:disabled) { background: var(--accent-hover); color: var(--accent-contrast); }
.kb .btn--ghost { background: transparent; }
.kb .btn--danger:hover:not(:disabled) { border-color: var(--error); color: var(--error); }
.kb-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.kb-toolbar input[type='search'] { min-width: 220px; }
.kb-muted { margin: 0; color: var(--text-muted); font-size: 12.5px; }
.kb-error { margin: 0; padding: 8px 10px; border: 1px solid var(--error-border, var(--border)); background: var(--error-soft, var(--surface-muted)); color: var(--error); font-size: 13px; }
.kb-lint { margin: 0 0 12px; padding: 8px 10px; border: 1px solid var(--warning, var(--border-strong)); background: var(--surface-muted); color: var(--text); font-size: 12.5px; }
.kb-lint ul { margin: 6px 0 0; padding-left: 18px; }
.kb-lint li { margin: 2px 0; }
.kb-form { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 8px; padding: 10px; border: 1px solid var(--border); background: var(--surface-muted); }
.kb-form label { display: flex; flex-direction: column; gap: 3px; color: var(--text-muted); font-size: 12px; }
.kb-form input[type='text'], .kb-form input:not([type]), .kb-form textarea { min-width: 220px; }
.kb-table-actions { display: flex; flex-wrap: wrap; gap: 4px; justify-content: flex-end; }
.kb-status { display: inline-block; padding: 1px 6px; border: 1px solid var(--border-strong); font-size: 10.5px; letter-spacing: 0.03em; text-transform: uppercase; }
.kb-status--active { border-color: var(--success); color: var(--success); }
.kb-status--review { border-color: var(--warning); color: var(--warning); }
.kb-status--draft { border-color: var(--info); color: var(--info); }
.kb-status--new { border-color: var(--accent); color: var(--accent); }
.kb-tabs { display: flex; flex-wrap: wrap; gap: 0; border-bottom: 1px solid var(--border); }
.kb-tab { padding: 7px 14px; border: 1px solid transparent; border-bottom: 0; background: transparent; color: var(--text-muted); cursor: pointer; font-size: 13px; }
.kb-tab:hover { color: var(--accent); }
.kb-tab--active { margin-bottom: -1px; border-color: var(--border); background: var(--surface); color: var(--text); font-weight: 600; }
.kb-panel { display: flex; flex-direction: column; gap: 12px; padding: 22px 0 14px; min-width: 0; }
.kb-list { display: flex; flex-direction: column; gap: 6px; }
.kb-item { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 10px; border: 1px solid var(--border); background: var(--surface-muted); font-size: 12.5px; }
.kb-item--current { border-left: 3px solid var(--accent); background: var(--accent-soft); }
.kb-item__main { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; }
.kb-item__note { color: var(--text-muted); font-size: 11.5px; }
.kb-diff { max-height: 440px; overflow: auto; border: 1px solid var(--border); background: var(--surface); font-family: var(--font-mono); font-size: 12px; line-height: 1.5; }
.kb-diff__line { display: flex; gap: 8px; padding: 0 8px; white-space: pre-wrap; }
.kb-diff__num { width: 34px; flex: none; color: var(--text-subtle); text-align: right; }
.kb-diff__line--add { background: var(--success-soft, var(--surface-muted)); }
.kb-diff__line--remove { background: var(--error-soft, var(--surface-muted)); }
.kb-comment { display: flex; flex-direction: column; gap: 4px; padding: 8px 10px; border: 1px solid var(--border); background: var(--surface-muted); }
.kb-comment__head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px; color: var(--text-subtle); font-size: 11.5px; }
.kb-comment__body { margin: 0; font-size: 13px; white-space: pre-wrap; }
.kb-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.kb-chip { display: inline-flex; align-items: center; gap: 5px; padding: 3px 6px 3px 8px; border: 1px solid var(--border); background: var(--surface); font-size: 12px; }
.kb-chip a { color: var(--accent); text-decoration: none; }
.kb-chip a:hover { text-decoration: underline; }
.kb-chip__remove { padding: 0 3px; border: 0; background: transparent; color: var(--text-muted); cursor: pointer; font-size: 14px; line-height: 1; }
.kb-chip__remove:hover { color: var(--error); }
.kb-empty { padding: 24px 18px; border: 1px dashed var(--border-strong); color: var(--text-muted); text-align: center; }
.kb-doc-layout { margin-top: 22px; display: grid; grid-template-columns: minmax(0, 1fr) minmax(220px, 280px); gap: 32px; align-items: start; min-width: 0; }
.kb-toc { position: sticky; top: 16px; display: flex; flex-direction: column; gap: 1px; max-height: calc(100vh - 140px); overflow: auto; padding: 12px 10px 12px 12px; border: 1px solid var(--border); border-top: 2px solid var(--accent); background: var(--surface); }
.kb-toc__title { margin: 0 0 8px; padding: 0 8px; font-size: 10.5px; font-weight: 600; letter-spacing: 0.09em; text-transform: uppercase; color: var(--text-muted); }
.kb-toc__link { display: block; width: 100%; padding: 5px 8px; border: 0; border-left: 2px solid transparent; background: transparent; color: var(--text-muted); font: inherit; font-size: 12.5px; line-height: 1.35; text-align: left; cursor: pointer; overflow-wrap: anywhere; }
.kb-toc__link:hover { border-left-color: var(--accent); background: var(--accent-soft); color: var(--text); }
.kb-toc__link:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.kb-toc__link--l1 { color: var(--text); font-weight: 600; }
.kb-toc__link--l2 { padding-left: 18px; }
.kb-toc__link--l3 { padding-left: 30px; }
.kb-toc__link--l4, .kb-toc__link--l5, .kb-toc__link--l6 { padding-left: 40px; font-size: 12px; color: var(--text-subtle); }
.kb-doc { max-width: none; font-size: 15px; line-height: 1.7; color: var(--text); overflow-wrap: anywhere; }
.kb-doc > *:first-child { margin-top: 0; }
.kb-doc p { margin: 0 0 0.9em; }
.kb-doc h1, .kb-doc h2, .kb-doc h3, .kb-doc h4, .kb-doc h5, .kb-doc h6 { margin: 1.6em 0 0.55em; line-height: 1.28; font-weight: 600; }
.kb-doc h1 { font-size: 1.6em; }
.kb-doc h2 { font-size: 1.32em; }
.kb-doc h3 { font-size: 1.14em; }
.kb-doc h4, .kb-doc h5, .kb-doc h6 { font-size: 1em; }
.kb-doc ul, .kb-doc ol { margin: 0 0 0.9em; padding-left: 1.5em; }
.kb-doc li { margin: 0 0 0.35em; }
.kb-doc li > ul, .kb-doc li > ol { margin: 0.35em 0 0; }
.kb-doc blockquote { margin: 0 0 1em; padding: 0.2em 0 0.2em 1em; border-left: 3px solid var(--border-strong); color: var(--text-muted); }
.kb-doc blockquote p:last-child { margin-bottom: 0; }
.kb-doc pre { margin: 0 0 1em; padding: 10px 12px; overflow: auto; border: 1px solid var(--border); background: var(--surface-muted); font-family: var(--font-mono); font-size: 12.5px; line-height: 1.55; white-space: pre-wrap; }
.kb-doc code { padding: 1px 4px; border: 1px solid var(--border); background: var(--surface-muted); font-family: var(--font-mono); font-size: 0.92em; }
.kb-doc pre code { padding: 0; border: 0; background: transparent; }
.kb-doc table { width: 100%; margin: 0 0 1em; border-collapse: collapse; font-size: 13.5px; }
.kb-doc th, .kb-doc td { padding: 6px 10px; border: 1px solid var(--border); text-align: left; vertical-align: top; }
.kb-doc th { background: var(--surface-muted); font-weight: 600; }
.kb-doc hr { margin: 1.4em 0; border: 0; border-top: 1px solid var(--border); }
.kb-doc a { color: var(--accent); text-decoration: underline; text-underline-offset: 2px; }
.kb-doc img { max-width: 100%; height: auto; }
.kb-doc input[type='checkbox'] { margin-right: 6px; }
.kb-doc:empty::before, .kb-rich__field:empty::before { content: attr(data-placeholder); color: var(--text-subtle); }
.kb-rich { display: flex; flex-direction: column; border: 1px solid var(--border-strong); background: var(--surface); }
.kb-rich__toolbar { display: flex; flex-wrap: wrap; gap: 4px; padding: 6px; border-bottom: 1px solid var(--border); background: var(--surface-muted); }
.kb-rich__btn { min-width: 32px; padding: 4px 8px; border: 1px solid transparent; background: transparent; color: var(--text-muted); cursor: pointer; font-size: 12.5px; }
.kb-rich__btn:hover { border-color: var(--border-strong); background: var(--surface); color: var(--accent); }
.kb-rich__field { min-height: 360px; max-height: 70vh; overflow: auto; padding: 18px 20px; outline: none; max-width: none; }
.kb-rich__field:focus { outline: none; }
.kb-version-banner { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 12px; border: 1px solid var(--border); border-left: 3px solid var(--accent); background: var(--accent-soft); font-size: 12.5px; }
.kb-editor__split { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 12px; }
.kb-editor__pane { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.kb-editor__pane-title { color: var(--text-muted); font-size: 11.5px; letter-spacing: 0.04em; text-transform: uppercase; }
.kb-editor__textarea { min-height: 360px; font-family: var(--font-mono); font-size: 13px; line-height: 1.55; }
.kb-editor__preview { min-height: 360px; max-height: 70vh; overflow: auto; padding: 18px 20px; border: 1px solid var(--border-strong); background: var(--surface-muted); }
.kb-editor__meta { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 10px; }
.kb-editor__meta label { display: flex; flex-direction: column; gap: 3px; color: var(--text-muted); font-size: 12px; }
.kb-editor__meta input { font-size: 15px; }
.kb-toolbar__btn { padding: 3px 8px; border: 1px solid var(--border-strong); background: var(--surface); font-size: 12.5px; cursor: pointer; }
.kb-toolbar__btn:hover { border-color: var(--accent); color: var(--accent); }
.kb-editor { gap: 12px; }
.kb-editor__bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
.kb-editor__field { display: flex; flex-direction: column; gap: 3px; color: var(--text-muted); font-size: 12px; }
.kb-editor__field--title { flex: 1 1 320px; min-width: 240px; }
.kb-form--stack { flex-direction: column; align-items: stretch; }
.kb-form--stack textarea { min-width: 0; }
.kb-compare { margin: 12px 0; }
.kb-title-btn { padding: 0; border: 0; background: transparent; color: var(--accent); font: inherit; text-align: left; cursor: pointer; }
.kb-title-btn:hover { text-decoration: underline; }
.kb-check { display: inline-flex; align-items: center; gap: 6px; color: var(--text-muted); font-size: 12.5px; cursor: pointer; }
.kb-form__label { color: var(--text-muted); font-size: 12.5px; }
.kb-segmented { display: inline-flex; gap: 0; }
.kb-segmented .kb-tab:first-child { margin-left: 0; }
.kb-table-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.kb-note { margin: 0 0 10px; color: var(--text-muted); font-size: 12.5px; }
.kb-note--quiet { margin-top: -4px; font-size: 12px; }
.kb-panel__title { margin: 0 0 8px; font-size: 13.5px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--text-muted); }
.kb-panel__subtitle { margin: 12px 0 6px; font-size: 12.5px; font-weight: 600; }
.kb-panel--split { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 20px; }
.kb-ref { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 0; border-bottom: 1px solid var(--border); }
.kb-ref a { color: var(--accent); text-decoration: none; }
.kb-ref a:hover { text-decoration: underline; }
.kb-refs { margin-top: 6px; }
.kb-version-preview { margin-top: 14px; padding: 12px; border: 1px solid var(--border-strong); background: var(--surface-muted); }
.kb-version-preview__head { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-bottom: 8px; }
.kb-version-preview__title { margin: 0 0 8px; font-size: 15px; }
.kb-version-row--current td { background: var(--surface-muted); font-weight: 600; }
.kb-md { display: grid; gap: 0; }
.kb-md--split { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
.kb-md__col { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.kb-md__preview { padding: 12px 16px; border: 1px solid var(--border-strong); border-left: 0; background: var(--surface-muted); overflow: auto; max-height: 70vh; }
.kb-editor__textarea { min-height: 420px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; line-height: 1.6; }
.kb-editor__hint { margin-top: 8px; }
.kb tr.kb-row[draggable='true'] { cursor: grab; }
.kb tr.kb-row.is-dragging { opacity: 0.45; }
.kb .diagram-table tr.is-drop-target { outline: 2px dashed var(--accent); outline-offset: -2px; background: var(--accent-soft); }
.kb-section--drop { outline: 2px dashed var(--accent); outline-offset: 8px; }
.kb .library-crumbs__link.is-drop-target { outline: 2px dashed var(--accent); outline-offset: 2px; background: var(--accent-soft); }
.kb-menu { position: relative; display: inline-block; }
.kb-menu > summary { list-style: none; cursor: pointer; }
.kb-menu > summary::-webkit-details-marker { display: none; }
.kb-menu__list { position: fixed; z-index: 30; top: 0; left: 0; display: flex; flex-direction: column; min-width: 190px; max-height: min(60vh, 320px); overflow-y: auto; visibility: hidden; border: 1px solid var(--border-strong); background: var(--surface); box-shadow: var(--shadow-md, 0 8px 20px rgb(15 23 42 / 18%)); }
.kb-menu__list.is-placed { visibility: visible; }
.kb-menu__list .btn { border: 0; text-align: left; justify-content: flex-start; }
.kb-columns { position: relative; margin-left: auto; }
.kb-columns > summary { list-style: none; }
.kb-columns > summary::-webkit-details-marker { display: none; }
.kb-columns__list { position: absolute; right: 0; top: calc(100% + 4px); z-index: 25; display: flex; flex-direction: column; gap: 4px; min-width: 210px; padding: 8px 10px; border: 1px solid var(--border-strong); background: var(--surface); box-shadow: var(--shadow-md, 0 8px 20px rgb(15 23 42 / 18%)); }
.kb-sort { border: 0; background: none; padding: 0; font: inherit; color: inherit; cursor: pointer; text-align: left; }
.kb-sort:hover { color: var(--accent); }
.kb-owner-select { max-width: 190px; }
.kb-match { margin: 4px 0 0; padding-left: 14px; font-size: 12px; color: var(--text-muted); }
.kb-match mark { background: var(--accent-soft); color: inherit; padding: 0 1px; }
.kb-folder-rights { padding: 14px; border: 1px solid var(--border); background: var(--surface-muted); }
@media (max-width: 1100px) {
  .kb-panel--split, .kb-md--split { grid-template-columns: minmax(0, 1fr); }
  .kb-doc-layout { grid-template-columns: minmax(0, 1fr); }
  .kb-toc { position: static; order: 3; }
  .kb.page--list { max-width: 100%; }
  .kb-editor__split { grid-template-columns: minmax(0, 1fr); }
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

const STATUS_LABELS = { active: 'Действующая', review: 'На согласовании', draft: 'В разработке', new: 'Новая' };
const ROLE_LABELS = { viewer: 'Чтение', editor: 'Правка' };
// Столбцы списка статей: набор настраивается и хранится в localStorage.
const PAGE_COLUMNS = [
  { id: 'folder', title: 'Папка' },
  { id: 'version', title: 'Версия' },
  { id: 'status', title: 'Статус' },
  { id: 'owner', title: 'Ответственный' },
  { id: 'created', title: 'Создана' },
  { id: 'active_at', title: 'Действует с' },
  { id: 'author', title: 'Автор изменений' },
  { id: 'updated', title: 'Изменена' },
];
const PAGE_COLUMNS_KEY = 'kb.page-columns';
const DEFAULT_PAGE_COLUMNS = ['folder', 'version', 'status', 'owner', 'updated'];

function loadPageColumns() {
  try {
    const raw = window.localStorage.getItem(PAGE_COLUMNS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const known = PAGE_COLUMNS.map((column) => column.id).filter((id) =>
          parsed.includes(id),
        );
        return known.length ? known : DEFAULT_PAGE_COLUMNS.slice();
      }
    }
  } catch (error) {
    // Приватный режим или испорченное значение: остаются столбцы по умолчанию.
  }
  return DEFAULT_PAGE_COLUMNS.slice();
}

function savePageColumns(ids) {
  try {
    window.localStorage.setItem(PAGE_COLUMNS_KEY, JSON.stringify(ids));
  } catch (error) {
    // Хранилище недоступно — настройка доживёт до перезагрузки страницы.
  }
}

function sortPages(items, key, direction) {
  const factor = direction === 'asc' ? 1 : -1;
  const stamp = (value) => (value ? new Date(value).getTime() : 0);
  const text = (value) => String(value || '').toLocaleLowerCase();
  const comparators = {
    title: (a, b) => text(a.title).localeCompare(text(b.title), 'ru'),
    folder: (a, b) => text(a.folder_id).localeCompare(text(b.folder_id)),
    version: (a, b) => (a.active_version || 0) - (b.active_version || 0),
    status: (a, b) => text(a.active_status).localeCompare(text(b.active_status)),
    owner: (a, b) => text(a.owner_name).localeCompare(text(b.owner_name), 'ru'),
    created: (a, b) => stamp(a.created_at || a.updated_at) - stamp(b.created_at || b.updated_at),
    active_at: (a, b) => stamp(a.active_at || a.updated_at) - stamp(b.active_at || b.updated_at),
    author: (a, b) => text(a.updated_by_name).localeCompare(text(b.updated_by_name), 'ru'),
    updated: (a, b) => stamp(a.updated_at) - stamp(b.updated_at),
  };
  const compare = comparators[key];
  if (!compare) {
    return items.slice();
  }
  return items.slice().sort((a, b) => compare(a, b) * factor);
}

// Подсветка совпадения внутри документа.
function highlightMatch(text, needle) {
  const value = String(needle || '').trim();
  const source = String(text || '');
  if (!value) {
    return source;
  }
  const lower = source.toLocaleLowerCase();
  const lowerNeedle = value.toLocaleLowerCase();
  const parts = [];
  let index = 0;
  let found = lower.indexOf(lowerNeedle);
  while (found >= 0 && parts.length < 12) {
    if (found > index) {
      parts.push(source.slice(index, found));
    }
    parts.push(h('mark', { key: `m${parts.length}` }, source.slice(found, found + lowerNeedle.length)));
    index = found + lowerNeedle.length;
    found = lower.indexOf(lowerNeedle, index);
  }
  if (index < source.length) {
    parts.push(source.slice(index));
  }
  return parts.length ? parts : source;
}
const TABS = [
  { id: 'content', title: 'Содержание' },
  { id: 'versions', title: 'Версии' },
  { id: 'comments', title: 'Комментарии' },
  { id: 'refs', title: 'Связи' },
  { id: 'rights', title: 'Права' },
];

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

function isSyntaxError(error) {
  return Boolean(error) && (error instanceof SyntaxError || error.name === 'SyntaxError');
}

async function requestNoContent(path, options) {
  try {
    return await apiRequest(path, options);
  } catch (error) {
    if (isSyntaxError(error)) {
      return null;
    }
    throw error;
  }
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

function setQueryParam(name, value) {
  if (typeof window === 'undefined' || !window.history) {
    return;
  }
  const url = new URL(window.location.href);
  if (value) {
    url.searchParams.set(name, value);
  } else {
    url.searchParams.delete(name);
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
  const key = STATUS_LABELS[status] ? status : 'draft';
  return h('span', { className: `kb-status kb-status--${key}` }, t(STATUS_LABELS[key]));
}

function authorLabel(version) {
  return version.author_name || t('Автор не указан');
}

function lintPanel(issues) {
  if (!Array.isArray(issues) || issues.length === 0) {
    return null;
  }
  return h(
    'div',
    { className: 'kb-lint', role: 'status' },
    h('strong', null, `${t('Проверка Markdown')}: ${issues.length}`),
    h(
      'ul',
      null,
      issues.map((issue, index) =>
        h('li', { key: index }, `${t('Строка')} ${issue.line}: ${issue.message}`),
      ),
    ),
  );
}

// --- Компонент модуля ------------------------------------------------------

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
  const [activeFolderId, setActiveFolderId] = useState('');
  const [folderRightsOpen, setFolderRightsOpen] = useState(false);
  const [draggedItem, setDraggedItem] = useState(null);
  const [dropTarget, setDropTarget] = useState(null);
  const [page, setPage] = useState(null);
  const [mode, setMode] = useState('view');
  const [tab, setTab] = useState('content');
  const [draftTitle, setDraftTitle] = useState('');
  const [draftContent, setDraftContent] = useState('');
  const [draftSpaceId, setDraftSpaceId] = useState('');
  const [draftFolderId, setDraftFolderId] = useState('');
  const [visual, setVisual] = useState(true);
  const [splitView, setSplitView] = useState(false);
  const [selectedVersion, setSelectedVersion] = useState(null);
  const [compareLeft, setCompareLeft] = useState('');
  const [compareRight, setCompareRight] = useState('');
  const [diff, setDiff] = useState(null);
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
  const [spaceForm, setSpaceForm] = useState(null);
  const [folderForm, setFolderForm] = useState(null);
  const [renamingFolder, setRenamingFolder] = useState(null);
  const [renamingPage, setRenamingPage] = useState(null);
  const [movingPage, setMovingPage] = useState(null);
  const [sortKey, setSortKey] = useState('updated');
  const [sortDir, setSortDir] = useState('desc');
  const [visibleColumns, setVisibleColumns] = useState(loadPageColumns);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [lintIssues, setLintIssues] = useState([]);
  const textareaRef = useRef(null);

  useEffect(() => {
    ensureStyles();
  }, []);

  useEffect(() => {
    if (mode !== 'create' && mode !== 'edit') {
      setLintIssues([]);
      return undefined;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      apiRequest('/kb/lint', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content_md: draftContent }),
      })
        .then((report) => {
          if (active) {
            setLintIssues(report && Array.isArray(report.issues) ? report.issues : []);
          }
        })
        .catch(() => {
          if (active) {
            setLintIssues([]);
          }
        });
    }, 500);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [mode, draftContent]);

  const openSpace = useCallback((spaceId) => {
    setActiveSpaceId(spaceId);
    setActiveFolderId('');
    setFolderRightsOpen(false);
    setQuery('');
    setPage(null);
    setMode('view');
    setSpaceForm(null);
    setQueryParam('page', null);
    setQueryParam('folder', null);
    setQueryParam('space', spaceId);
  }, []);

  const openFolder = useCallback((folderId) => {
    setActiveFolderId(folderId || '');
    setFolderRightsOpen(false);
    setQuery('');
    setPage(null);
    setMode('view');
    setSelectedVersion(null);
    setDiff(null);
    setAcl(null);
    setAclTarget('page');
    setSubjectId('');
    setError('');
    setQueryParam('page', null);
    setQueryParam('folder', folderId || null);
  }, []);

  const closeSpace = useCallback(() => {
    setActiveSpaceId('');
    setActiveFolderId('');
    setFolderRightsOpen(false);
    setPage(null);
    setMode('view');
    setQuery('');
    setQueryParam('space', null);
    setQueryParam('folder', null);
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
      setActiveFolderId(detail.folder_id || '');
      setFolderRightsOpen(false);
      setRefTarget('');
      setLinkDiagram('');
      setLinkElement('');
      setSelectedVersion(null);
      setDiff(null);
      setAcl(null);
      setAclTarget('page');
      setSubjectId('');
      setCompareLeft(detail.active_label || String(detail.active_version));
      setCompareRight(detail.draft_label || detail.active_label || String(detail.active_version));
      setTab('content');
      setMode('view');
      setQueryParam('page', detail.id);
      setQueryParam('space', detail.space_id);
      setQueryParam('folder', detail.folder_id || null);
    } catch (err) {
      setPage(null);
      setQueryParam('page', null);
      setError(errorText(err));
    }
  }, []);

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
      setActiveFolderId(detail.folder_id || '');
    } catch (err) {
      setError(errorText(err));
    }
  }, [page]);

  const loadAcl = useCallback(async (targetType, targetId) => {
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
        const params = new URLSearchParams(window.location.search);
        const wantedSpace = params.get('space');
        if (wantedSpace && items.some((item) => item.id === wantedSpace)) {
          setActiveSpaceId(wantedSpace);
          const wantedFolder = params.get('folder');
          if (wantedFolder) {
            setActiveFolderId(wantedFolder);
          }
        }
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

  useEffect(() => {
    if (!canEdit) {
      return undefined;
    }
    let active = true;
    apiRequest('/kb/subjects')
      .then((data) => {
        if (active && data) {
          setSubjects({
            users: Array.isArray(data.users) ? data.users : [],
            groups: Array.isArray(data.groups) ? data.groups : [],
          });
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [canEdit]);

  useEffect(() => {
    if (page) {
      if (tab !== 'rights') {
        return;
      }
      const targetId = aclTarget === 'page' ? page.id : page.folder_id;
      if (!targetId) {
        setAcl(null);
        return;
      }
      void loadAcl(aclTarget, targetId);
      return;
    }
    if (activeFolderId && folderRightsOpen) {
      void loadAcl('folder', activeFolderId);
    }
  }, [tab, aclTarget, page, activeFolderId, folderRightsOpen, loadAcl]);
  function closePage() {
    setPage(null);
    setMode('view');
    setSelectedVersion(null);
    setDiff(null);
    setAcl(null);
    setAclTarget('page');
    setSubjectId('');
    setRefTarget('');
    setLinkDiagram('');
    setLinkElement('');
    setQueryParam('page', null);
    if (activeFolderId) {
      setQueryParam('folder', activeFolderId);
    }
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
    setSelectedVersion(null);
    setDiff(null);
    setError('');
    setTab('content');
    setVisual(true);
    setMode('edit');
  }

  function startEditVersion(versionLabel) {
    if (!page) {
      return;
    }
    if (versionLabel === page.active_label) {
      startEdit();
      return;
    }
    void apiRequest(`/kb/pages/${encodeURIComponent(page.id)}/versions/${versionLabel}`)
      .then((info) => {
        setPage({ ...page, title: info.title, content_md: info.content_md });
        setDraftTitle(info.title);
        setDraftContent(info.content_md);
        setDraftSpaceId(page.space_id);
        setDraftFolderId(page.folder_id || '');
        setError('');
        setTab('content');
        setVisual(true);
        setMode('edit');
      })
      .catch((err) => setError(errorText(err)));
  }

  function startCreate() {
    setDraftTitle('');
    setDraftContent('');
    setDraftSpaceId(activeSpaceId);
    setDraftFolderId(activeFolderId || '');
    setSelectedVersion(null);
    setDiff(null);
    setError('');
    setPage(null);
    setQueryParam('page', null);
    setTab('content');
    setVisual(true);
    setMode('create');
  }

  function cancelEdit() {
    setError('');
    setMode('view');
    if (page) {
      void reloadPage();
    }
  }

  function formatMarkdown(kind) {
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
        setCompareLeft(detail.active_label || String(detail.active_version));
        setCompareRight(detail.draft_label || detail.active_label || String(detail.active_version));
        setMode('view');
        setActiveSpaceId(detail.space_id);
        setActiveFolderId(detail.folder_id || '');
        setQueryParam('page', detail.id);
        setQueryParam('space', detail.space_id);
        setQueryParam('folder', detail.folder_id || null);
        setRefreshKey((value) => value + 1);
        setFoldersKey((value) => value + 1);
        apiRequest('/kb/spaces')
          .then((items) => setSpaces(items))
          .catch(() => {});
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
      await requestNoContent(`/kb/pages/${encodeURIComponent(page.id)}`, { method: 'DELETE' });
      closePage();
      setRefreshKey((value) => value + 1);
      apiRequest('/kb/spaces')
        .then((items) => setSpaces(items))
        .catch(() => {});
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  function startSpaceForm(space) {
    setSpaceForm(
      space
        ? { id: space.id, name: space.name, description: space.description || '' }
        : { id: '', name: '', description: '' },
    );
  }

  async function saveSpace(event) {
    event.preventDefault();
    const form = spaceForm;
    if (!form || !form.name.trim()) {
      setError(t('Укажите название пространства.'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const payload = { name: form.name.trim(), description: form.description.trim() };
      if (form.id) {
        await apiRequest(`/kb/spaces/${encodeURIComponent(form.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      } else {
        await apiRequest('/kb/spaces', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      }
      const items = await apiRequest('/kb/spaces');
      setSpaces(items);
      setSpaceForm(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function deleteSpace(space) {
    const question = t('Удалить пространство «{0}» со всеми страницами?', { 0: space.name });
    if (!window.confirm(question)) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await requestNoContent(`/kb/spaces/${encodeURIComponent(space.id)}`, { method: 'DELETE' });
      if (page && page.space_id === space.id) {
        closePage();
      }
      if (activeSpaceId === space.id) {
        closeSpace();
      }
      const items = await apiRequest('/kb/spaces');
      setSpaces(items);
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

  async function deleteFolder(folder) {
    const question = t('Удалить папку «{0}»? Страницы и вложенные папки перейдут выше.', {
      0: folder.name,
    });
    if (!window.confirm(question)) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await requestNoContent(`/kb/folders/${encodeURIComponent(folder.id)}`, { method: 'DELETE' });
      setFoldersKey((value) => value + 1);
      setRefreshKey((value) => value + 1);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function openVersion(versionLabel) {
    if (!page) {
      return;
    }
    setError('');
    try {
      const info = await apiRequest(
        `/kb/pages/${encodeURIComponent(page.id)}/versions/${versionLabel}`,
      );
      setSelectedVersion(info);
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function patchVersion(versionLabel, payload) {
    if (!page) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRequest(`/kb/pages/${encodeURIComponent(page.id)}/versions/${versionLabel}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      await reloadPage();
      if (selectedVersion && selectedVersion.label === versionLabel && !payload.revision) {
        await openVersion(versionLabel);
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function deleteVersion(versionLabel) {
    if (!page) {
      return;
    }
    const question = t('Удалить версию v{0}?', { 0: versionLabel });
    if (!window.confirm(question)) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await requestNoContent(
        `/kb/pages/${encodeURIComponent(page.id)}/versions/${versionLabel}`,
        { method: 'DELETE' },
      );
      if (selectedVersion && selectedVersion.label === versionLabel) {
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

  async function restoreVersion(versionLabel) {
    if (!page) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRequest(
        `/kb/pages/${encodeURIComponent(page.id)}/versions/${versionLabel}/restore`,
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

  function askRevision(item) {
    const answer = window.prompt(
      t('Номер редакции версии v{0} (1…999). Метка станет как {1}.', {
        0: item.label,
        1: `${item.version}.N`,
      }),
      String(item.revision > 0 ? item.revision : 1),
    );
    if (answer === null) {
      return;
    }
    const value = Number.parseInt(answer.trim(), 10);
    if (!Number.isInteger(value) || value < 1 || value > 999) {
      setError(t('Номер редакции — целое число от 1 до 999.'));
      return;
    }
    void patchVersion(item.label, { revision: value });
  }

  async function runCompare(leftArg, rightArg) {
    const left = typeof leftArg === 'string' ? leftArg : compareLeft;
    const right = typeof rightArg === 'string' ? rightArg : compareRight;
    if (!page || !left || !right) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await apiRequest(
        `/kb/pages/${encodeURIComponent(page.id)}/compare?left=${encodeURIComponent(left)}&right=${encodeURIComponent(right)}`,
      );
      setDiff(result);
    } catch (err) {
      setDiff(null);
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  function compareWithActive(label) {
    if (!page) {
      return;
    }
    const active = page.active_label || String(page.active_version);
    void runCompare(active, label);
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
      await requestNoContent(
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
    if (refTarget === page.id) {
      setRefTarget('');
      setError(t('Страница не может ссылаться на саму себя.'));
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
      await requestNoContent(
        `/kb/pages/${encodeURIComponent(page.id)}/refs/${encodeURIComponent(refId)}`,
        { method: 'DELETE' },
      );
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
      await requestNoContent(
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

  function currentAclTarget() {
    if (page) {
      return {
        type: aclTarget,
        id: aclTarget === 'page' ? page.id : page.folder_id,
      };
    }
    return { type: 'folder', id: activeFolderId || null };
  }

  async function addAcl(event) {
    event.preventDefault();
    const target = currentAclTarget();
    if (!target.id || !subjectId) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRequest('/kb/acl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target_type: target.type,
          target_id: target.id,
          subject_type: subjectType,
          subject_id: subjectId,
          role: aclRole,
        }),
      });
      setSubjectId('');
      await loadAcl(target.type, target.id);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function removeAcl(aclId) {
    const target = currentAclTarget();
    if (!target.id) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await requestNoContent(`/kb/acl/${encodeURIComponent(aclId)}`, { method: 'DELETE' });
      await loadAcl(target.type, target.id);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  function folderSubtreeIds(folderId) {
    const result = new Set([folderId]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const folder of folders) {
        if (folder.parent_id && result.has(folder.parent_id) && !result.has(folder.id)) {
          result.add(folder.id);
          changed = true;
        }
      }
    }
    return result;
  }

  function startDrag(event, kind, id) {
    if (!canEdit) {
      return;
    }
    setDraggedItem({ kind, id });
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', `kb-${kind}:${id}`);
    }
  }

  function clearDrag() {
    setDraggedItem(null);
    setDropTarget(null);
  }

  function allowDrop(event, target) {
    if (!draggedItem) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move';
    }
    setDropTarget(target);
  }

  async function moveDragged(item, folderId) {
    if (!item) {
      return;
    }
    if (item.kind === 'folder') {
      if (folderId === item.id) {
        return;
      }
      if (folderId && folderSubtreeIds(item.id).has(folderId)) {
        setError(t('Нельзя вложить папку в саму себя или в её подпапку.'));
        return;
      }
      setBusy(true);
      setError('');
      try {
        await apiRequest(`/kb/folders/${encodeURIComponent(item.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ parent_id: folderId || null }),
        });
        setFoldersKey((value) => value + 1);
        setRefreshKey((value) => value + 1);
      } catch (err) {
        setError(errorText(err));
      } finally {
        setBusy(false);
      }
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRequest(`/kb/pages/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folder_id: folderId || null }),
      });
      setFoldersKey((value) => value + 1);
      setRefreshKey((value) => value + 1);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  function dropOnFolder(event, folderId) {
    if (!draggedItem) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const item = draggedItem;
    clearDrag();
    void moveDragged(item, folderId || null);
  }

  function dropOnCurrent(event) {
    if (!draggedItem) {
      return;
    }
    event.preventDefault();
    const item = draggedItem;
    clearDrag();
    void moveDragged(item, activeFolderId || null);
  }
  if (!canRead) {
    return h(
      'div',
      { className: 'kb' },
      h('p', { className: 'kb-error', role: 'alert' }, t('Нужно право kb.read для просмотра базы знаний.')),
    );
  }

  const activeSpace = spaces.find((item) => item.id === activeSpaceId) || null;
  const folderById = (id) => folders.find((item) => item.id === id) || null;
  const folderName = (id) => {
    const folder = folderById(id);
    return folder ? folder.name : '';
  };
  const folderPath = (folderId) => {
    const path = [];
    const seen = new Set();
    let current = folderId;
    while (current && !seen.has(current)) {
      seen.add(current);
      const folder = folderById(current);
      if (!folder) {
        break;
      }
      path.unshift(folder);
      current = folder.parent_id;
    }
    return path;
  };
  const currentFolder = activeFolderId ? folderById(activeFolderId) : null;
  const currentPath = folderPath(activeFolderId);
  const searchActive = query.trim() !== '';
  const canManagePage = Boolean(page && (page.my_role === 'editor' || page.my_role === 'admin'));
  const canManageFolder = Boolean(
    canEdit && (!currentFolder || currentFolder.my_role === 'editor' || currentFolder.my_role === 'admin'),
  );
  const visiblePages = searchAll
    ? pages
    : pages.filter((item) => {
        if (item.space_id !== activeSpaceId) {
          return false;
        }
        if (searchActive) {
          return true;
        }
        return (item.folder_id || '') === (activeFolderId || '');
      });
  const visibleFolders = searchActive
    ? []
    : folders.filter((item) => (item.parent_id || '') === (activeFolderId || ''));
  const pageOptions = pages
    .filter((item) => !page || item.id !== page.id)
    .map((item) => h('option', { key: item.id, value: item.id }, item.title));

  function crumb(label, onClick, current, folderDropId) {
    const hasDrop = typeof folderDropId === 'string' && canEdit;
    const targetKey = folderDropId ? `folder:${folderDropId}` : 'root';
    const className = `library-crumbs__link${current ? ' library-crumbs__link--active' : ''}${
      hasDrop && dropTarget === targetKey ? ' is-drop-target' : ''
    }`;
    const dropProps = hasDrop
      ? {
          onDragOver: (event) => allowDrop(event, targetKey),
          onDragLeave: () => setDropTarget(null),
          onDrop: (event) => dropOnFolder(event, folderDropId || null),
        }
      : {};
    return h(
      'span',
      { className: 'library-crumbs__part' },
      current
        ? h('span', { className }, label)
        : h('button', { type: 'button', className, onClick, ...dropProps }, label),
    );
  }

  function separator(key) {
    return h('span', { key, className: 'library-crumbs__separator', 'aria-hidden': 'true' }, '/');
  }

  const errorLine = error ? h('p', { className: 'kb-error', role: 'alert' }, error) : null;

  const spaceFormView = spaceForm
    ? h(
        'form',
        { className: 'kb-form', onSubmit: saveSpace },
        h(
          'label',
          null,
          t('Название'),
          h('input', {
            value: spaceForm.name,
            onChange: (event) => setSpaceForm({ ...spaceForm, name: event.target.value }),
            maxLength: 255,
            required: true,
            autoFocus: true,
          }),
        ),
        h(
          'label',
          { style: { flex: '1 1 320px' } },
          t('Описание'),
          h('input', {
            value: spaceForm.description,
            onChange: (event) => setSpaceForm({ ...spaceForm, description: event.target.value }),
            maxLength: 2000,
          }),
        ),
        h('button', { type: 'submit', className: 'btn btn--primary', disabled: busy }, t('Сохранить')),
        h(
          'button',
          { type: 'button', className: 'btn btn--ghost', onClick: () => setSpaceForm(null) },
          t('Отмена'),
        ),
        spaceForm.id
          ? h(
              'button',
              {
                type: 'button',
                className: 'btn btn--ghost btn--danger',
                disabled: busy,
                onClick: () => {
                  const space = spaces.find((item) => item.id === spaceForm.id);
                  if (space) {
                    void deleteSpace(space);
                  }
                },
              },
              t('Удалить пространство'),
            )
          : null,
      )
    : null;

  const spacesTable =
    spaces.length === 0
      ? h(
          'p',
          { className: 'kb-empty' },
          canEdit
            ? t('Создайте первое пространство: нажмите «Новое пространство».')
            : t('Пространств пока нет.'),
        )
      : h(
          'div',
          { className: 'diagram-table-wrap' },
          h(
            'table',
            { className: 'diagram-table' },
            h(
              'thead',
              null,
              h(
                'tr',
                null,
                h('th', { scope: 'col' }, t('Пространство')),
                h('th', { scope: 'col' }, t('Описание')),
                h('th', { scope: 'col' }, t('Страниц')),
                h('th', { scope: 'col' }, t('Изменено')),
                h('th', { scope: 'col' }, ''),
              ),
            ),
            h(
              'tbody',
              null,
              spaces.map((space) =>
                h(
                  'tr',
                  { key: space.id },
                  h(
                    'td',
                    null,
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'kb-title-btn diagram-table__title',
                        onClick: () => openSpace(space.id),
                      },
                      space.name,
                    ),
                  ),
                  h('td', null, space.description || '—'),
                  h('td', null, String(space.page_count)),
                  h('td', null, formatDate(space.updated_at)),
                  h(
                    'td',
                    null,
                    h(
                      'div',
                      { className: 'kb-table-actions' },
                      h(
                        'button',
                        { type: 'button', className: 'btn btn--ghost', onClick: () => openSpace(space.id) },
                        t('Открыть'),
                      ),
                      canEdit
                        ? h(
                            'button',
                            { type: 'button', className: 'btn btn--ghost', onClick: () => startSpaceForm(space) },
                            t('Изменить'),
                          )
                        : null,
                    ),
                  ),
                ),
              ),
            ),
          ),
        );

  const spacesView = h(
    'section',
    { className: 'page page--list kb' },
    h(
      'header',
      { className: 'page-head' },
      h(
        'div',
        { className: 'page-head__text' },
        h('span', { className: 'page-head__eyebrow' }, t('База знаний')),
        h('h1', { className: 'page-head__title' }, t('Пространства')),
        h(
          'p',
          { className: 'page-head__subtitle' },
          t('Документы процессов: страницы, версии и права доступа'),
        ),
      ),
      h(
        'div',
        { className: 'page-head__actions' },
        canEdit
          ? h(
              'button',
              { type: 'button', className: 'btn btn--primary', onClick: () => startSpaceForm(null) },
              t('Новое пространство'),
            )
          : null,
      ),
    ),
    errorLine,
    spaceFormView,
    spacesTable,
  );

  const folderFormView = folderForm
    ? h(
        'form',
        { className: 'kb-form', onSubmit: submitFolderForm },
        h(
          'label',
          null,
          t('Название папки'),
          h('input', {
            value: folderForm.name,
            onChange: (event) => setFolderForm({ ...folderForm, name: event.target.value }),
            maxLength: 255,
            required: true,
            autoFocus: true,
          }),
        ),
        h('button', { type: 'submit', className: 'btn btn--primary', disabled: busy }, t('Создать')),
        h(
          'button',
          { type: 'button', className: 'btn btn--ghost', onClick: () => setFolderForm(null) },
          t('Отмена'),
        ),
      )
    : null;

  function folderRow(folder) {
    if (renamingFolder && renamingFolder.id === folder.id) {
      return h(
        'tr',
        { key: folder.id },
        h(
          'td',
          { colSpan: shownColumns.length + 2 },
          h(
            'form',
            { className: 'kb-form', onSubmit: saveFolderRename },
            h('input', {
              value: renamingFolder.name,
              onChange: (event) => setRenamingFolder({ id: folder.id, name: event.target.value }),
              maxLength: 255,
              'aria-label': t('Название папки'),
              autoFocus: true,
            }),
            h('button', { type: 'submit', className: 'btn btn--primary', disabled: busy }, 'OK'),
            h(
              'button',
              { type: 'button', className: 'btn btn--ghost', onClick: () => setRenamingFolder(null) },
              t('Отмена'),
            ),
          ),
        ),
      );
    }
    const manageable = canEdit && (folder.my_role === 'editor' || folder.my_role === 'admin');
    const dropKey = `folder:${folder.id}`;
    const dragging = Boolean(
      draggedItem && draggedItem.kind === 'folder' && draggedItem.id === folder.id,
    );
    return h(
      'tr',
      {
        key: folder.id,
        className: `kb-row kb-folder-row${dropTarget === dropKey ? ' is-drop-target' : ''}${
          dragging ? ' is-dragging' : ''
        }`,
        draggable: manageable,
        onDragStart: (event) => startDrag(event, 'folder', folder.id),
        onDragEnd: clearDrag,
        onDragOver: (event) => allowDrop(event, dropKey),
        onDragLeave: () => setDropTarget(null),
        onDrop: (event) => dropOnFolder(event, folder.id),
      },
      h(
        'td',
        null,
        h(
          'button',
          {
            type: 'button',
            className: 'kb-title-btn diagram-table__title',
            onClick: () => openFolder(folder.id),
          },
          `📁 ${folder.name}`,
        ),
      ),
      ...shownColumns.map((id) => h('td', { key: id }, folderCell(folder, id))),
      h(
        'td',
        null,
        h(
          'div',
          { className: 'kb-table-actions' },
          h(
            'button',
            { type: 'button', className: 'btn btn--ghost', onClick: () => openFolder(folder.id) },
            t('Открыть'),
          ),
          manageable
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn--ghost',
                  onClick: () => setRenamingFolder({ id: folder.id, name: folder.name }),
                },
                t('Переименовать'),
              )
            : null,
          manageable
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn--ghost',
                  onClick: () => {
                    openFolder(folder.id);
                    setFolderRightsOpen(true);
                  },
                },
                t('Права'),
              )
            : null,
          manageable
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn--ghost btn--danger',
                  onClick: () => void deleteFolder(folder),
                },
                t('Удалить'),
              )
            : null,
        ),
      ),
    );
  }

  const shownColumns = PAGE_COLUMNS.filter((column) => visibleColumns.includes(column.id)).map(
    (column) => column.id,
  );

  function canManagePage(item) {
    return canEdit && item.my_role !== 'viewer';
  }

  function folderCell(folder, id) {
    if (id === 'created') {
      return folder.created_at ? formatDate(folder.created_at) : '—';
    }
    if (id === 'updated') {
      return formatDate(folder.updated_at);
    }
    return '—';
  }

  function pageOwnerCell(item) {
    if (!canManagePage(item)) {
      return item.owner_name || '—';
    }
    const current = item.owner_id || '';
    const users = Array.isArray(subjects.users) ? subjects.users : [];
    const options = users.map((user) => h('option', { key: user.id, value: user.id }, user.name));
    if (current && !users.some((user) => user.id === current)) {
      options.unshift(
        h('option', { key: 'current', value: current }, item.owner_name || t('Текущий ответственный')),
      );
    }
    return h(
      'select',
      {
        className: 'kb-owner-select',
        value: current,
        'aria-label': t('Ответственный за статью'),
        onClick: (event) => event.stopPropagation(),
        onChange: (event) => void changeOwner(item, event.target.value),
      },
      h('option', { value: '' }, t('Не назначен')),
      ...options,
    );
  }

  function toggleSort(id) {
    if (sortKey === id) {
      setSortDir(sortDir === 'asc' ? 'desc' : 'asc');
      return;
    }
    setSortKey(id);
    setSortDir(id === 'title' ? 'asc' : 'desc');
  }

  function toggleColumn(id) {
    setVisibleColumns((current) => {
      const next = current.includes(id)
        ? current.filter((item) => item !== id)
        : PAGE_COLUMNS.map((column) => column.id).filter(
            (columnId) => columnId === id || current.includes(columnId),
          );
      savePageColumns(next);
      return next;
    });
  }

  async function changeOwner(item, ownerId) {
    setBusy(true);
    setError('');
    try {
      await apiRequest(`/kb/pages/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ owner_id: ownerId || null }),
      });
      setRefreshKey((value) => value + 1);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function savePageRename(event) {
    event.preventDefault();
    if (!renamingPage) {
      return;
    }
    const title = String(renamingPage.title || '').trim();
    if (!title) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRequest(`/kb/pages/${encodeURIComponent(renamingPage.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title }),
      });
      setRenamingPage(null);
      setRefreshKey((value) => value + 1);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function savePageMove(event) {
    event.preventDefault();
    if (!movingPage) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRequest(`/kb/pages/${encodeURIComponent(movingPage.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folder_id: movingPage.folderId || null }),
      });
      setMovingPage(null);
      setRefreshKey((value) => value + 1);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function deletePageItem(item) {
    if (
      !window.confirm(
        t('Удалить статью «{0}»? Версии, комментарии и связи тоже удалятся.', {
          0: item.title,
        }),
      )
    ) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRequest(`/kb/pages/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
      if (page && page.id === item.id) {
        setMode('list');
      }
      setRefreshKey((value) => value + 1);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  function openPageRights(item) {
    setAclTarget('page');
    Promise.resolve(openPage(item.id)).then(() => setTab('rights'));
  }

  function pageRow(item) {
    const folderLabel = item.folder_id ? folderName(item.folder_id) || '—' : t('Без папки');
    const location = searchAll
      ? [item.space_name, item.folder_id ? folderLabel : ''].filter(Boolean).join(' / ')
      : folderLabel;
    const dragging = Boolean(
      draggedItem && draggedItem.kind === 'page' && draggedItem.id === item.id,
    );
    const manageable = canManagePage(item);
    const closeMenu = (event) => {
      const details = event.currentTarget.closest('details');
      if (details) {
        details.removeAttribute('open');
      }
    };
    if (renamingPage && renamingPage.id === item.id) {
      return h(
        'tr',
        { key: item.id, className: 'kb-row' },
        h(
          'td',
          { colSpan: shownColumns.length + 2 },
          h(
            'form',
            { className: 'kb-form', onSubmit: savePageRename },
            h('input', {
              value: renamingPage.title,
              onChange: (event) => setRenamingPage({ id: item.id, title: event.target.value }),
              maxLength: 255,
              'aria-label': t('Название статьи'),
              autoFocus: true,
            }),
            h('button', { type: 'submit', className: 'btn btn--primary', disabled: busy }, 'OK'),
            h(
              'button',
              { type: 'button', className: 'btn btn--ghost', onClick: () => setRenamingPage(null) },
              t('Отмена'),
            ),
          ),
        ),
      );
    }
    const cells = {
      folder: () => location,
      version: () =>
        `v${item.active_label || item.active_version}${
          item.has_draft && item.draft_label && item.draft_label !== item.active_label
            ? ` + v${item.draft_label}`
            : ''
        }`,
      status: () => statusBadge(item.active_status),
      owner: () => pageOwnerCell(item),
      created: () => (item.created_at ? formatDate(item.created_at) : '—'),
      active_at: () => (item.active_at ? formatDate(item.active_at) : '—'),
      author: () => item.updated_by_name || '—',
      updated: () => formatDate(item.updated_at),
    };
    return h(
      'tr',
      {
        key: item.id,
        className: `kb-row kb-page-row${dragging ? ' is-dragging' : ''}`,
        draggable: manageable,
        onDragStart: (event) => startDrag(event, 'page', item.id),
        onDragEnd: clearDrag,
      },
      h(
        'td',
        null,
        h(
          'button',
          {
            type: 'button',
            className: 'kb-title-btn diagram-table__title',
            onClick: () => void openPage(item.id),
          },
          item.title,
        ),
        Array.isArray(item.matches) && item.matches.length
          ? h(
              'ul',
              { className: 'kb-match' },
              item.matches.map((match, index) =>
                h('li', { key: index }, highlightMatch(match.text, query)),
              ),
            )
          : null,
      ),
      ...shownColumns.map((id) =>
        h('td', { key: id }, cells[id] ? cells[id]() : '—'),
      ),
      h(
        'td',
        null,
        h(
          'div',
          { className: 'kb-table-actions' },
          h(
            'button',
            { type: 'button', className: 'btn btn--ghost', onClick: () => void openPage(item.id) },
            t('Открыть'),
          ),
          manageable
            ? h(
                'details',
                { className: 'kb-menu' },
                h(
                  'summary',
                  {
                    className: 'btn btn--ghost',
                    title: t('Действия статьи'),
                    'aria-label': t('Действия статьи'),
                    onClick: toggleFloatingMenu,
                  },
                  '⋯',
                ),
                h(
                  'div',
                  { className: 'kb-menu__list' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn--ghost',
                      onClick: (event) => {
                        closeMenu(event);
                        setMovingPage(null);
                        setRenamingPage({ id: item.id, title: item.title });
                      },
                    },
                    t('Переименовать'),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn--ghost',
                      onClick: (event) => {
                        closeMenu(event);
                        setRenamingPage(null);
                        setMovingPage({
                          id: item.id,
                          title: item.title,
                          folderId: item.folder_id || '',
                        });
                      },
                    },
                    t('Переместить'),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn--ghost',
                      onClick: (event) => {
                        closeMenu(event);
                        openPageRights(item);
                      },
                    },
                    t('Права'),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn--ghost btn--danger',
                      onClick: (event) => {
                        closeMenu(event);
                        void deletePageItem(item);
                      },
                    },
                    t('Удалить'),
                  ),
                ),
              )
            : null,
        ),
      ),
    );
  }

  const aclRows = acl && Array.isArray(acl.entries) ? acl.entries : [];
  const aclTable = () =>
    aclRows.length
      ? h(
          'div',
          { className: 'diagram-table-wrap' },
          h(
            'table',
            { className: 'diagram-table' },
            h(
              'thead',
              null,
              h(
                'tr',
                null,
                h('th', { scope: 'col' }, t('Пользователь или группа')),
                h('th', { scope: 'col' }, t('Тип')),
                h('th', { scope: 'col' }, t('Право')),
                h('th', { scope: 'col' }, ''),
              ),
            ),
            h(
              'tbody',
              null,
              aclRows.map((rule) =>
                h(
                  'tr',
                  { key: rule.id },
                  h('td', null, rule.subject_name || rule.subject_id),
                  h('td', null, rule.subject_type === 'group' ? t('Группа') : t('Пользователь')),
                  h('td', null, t(ROLE_LABELS[rule.role] || rule.role)),
                  h(
                    'td',
                    null,
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'btn btn--ghost btn--danger',
                        onClick: () => void removeAcl(rule.id),
                      },
                      t('Убрать'),
                    ),
                  ),
                ),
              ),
            ),
          ),
        )
      : h(
          'p',
          { className: 'kb-muted' },
          acl && acl.inherited
            ? t('Особых прав нет. Действуют правила родительской папки.')
            : t('Особых прав нет. Действуют права пространства.'),
        );

  const aclForm = () =>
    canEdit
      ? h(
          'form',
          { className: 'kb-form', onSubmit: addAcl },
          h(
            'select',
            {
              value: subjectType,
              onChange: (event) => {
                setSubjectType(event.target.value);
                setSubjectId('');
              },
              'aria-label': t('Тип получателя'),
            },
            h('option', { value: 'user' }, t('Пользователь')),
            h('option', { value: 'group' }, t('Группа')),
          ),
          h(
            'select',
            {
              value: subjectId,
              onChange: (event) => setSubjectId(event.target.value),
              'aria-label': t('Пользователь или группа'),
            },
            h('option', { value: '' }, t('Выберите из списка')),
            ...(subjectType === 'group' ? subjects.groups : subjects.users).map((item) =>
              h('option', { key: item.id, value: item.id }, item.name),
            ),
          ),
          h(
            'select',
            {
              value: aclRole,
              onChange: (event) => setAclRole(event.target.value),
              'aria-label': t('Право'),
            },
            h('option', { value: 'viewer' }, t('Чтение')),
            h('option', { value: 'editor' }, t('Правка')),
          ),
          h(
            'button',
            { type: 'submit', className: 'btn btn--primary', disabled: busy || !subjectId },
            t('Добавить'),
          ),
        )
      : null;

  const spaceView = activeSpace
    ? h(
        'section',
        {
          className: `page page--list kb${dropTarget === 'current' ? ' kb-section--drop' : ''}`,
          onDragOver: (event) => allowDrop(event, 'current'),
          onDragLeave: (event) => {
            if (event.currentTarget === event.target) {
              setDropTarget(null);
            }
          },
          onDrop: dropOnCurrent,
        },
        h(
          'div',
          { className: 'library-crumbs', role: 'navigation', 'aria-label': t('Путь') },
          crumb(t('Все пространства'), closeSpace, false),
          separator('s1'),
          crumb(
            activeSpace.name,
            () => openFolder(''),
            currentPath.length === 0,
            currentPath.length > 0 ? '' : undefined,
          ),
          ...currentPath.flatMap((folder, index) => [
            separator(`f-${folder.id}`),
            crumb(
              folder.name,
              () => openFolder(folder.id),
              index === currentPath.length - 1,
              index < currentPath.length - 1 ? folder.id : undefined,
            ),
          ]),
        ),
        h(
          'header',
          { className: 'page-head' },
          h(
            'div',
            { className: 'page-head__text' },
            h(
              'span',
              { className: 'page-head__eyebrow' },
              currentFolder ? t('База знаний · Папка') : t('База знаний'),
            ),
            h('h1', { className: 'page-head__title' }, currentFolder ? currentFolder.name : activeSpace.name),
            h(
              'p',
              { className: 'page-head__subtitle' },
              currentFolder
                ? t('Папка · страниц: {0}', { 0: currentFolder.page_count })
                : activeSpace.description || t('Страниц: {0}', { 0: activeSpace.page_count }),
            ),
          ),
          h(
            'div',
            { className: 'page-head__actions' },
            canEdit && canManageFolder
              ? h(
                  'button',
                  { type: 'button', className: 'btn btn--primary', onClick: startCreate },
                  t('Новая страница'),
                )
              : null,
            canEdit && canManageFolder
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn--ghost',
                    onClick: () => setFolderForm({ parentId: activeFolderId || '', name: '' }),
                  },
                  t('Новая папка'),
                )
              : null,
            currentFolder && canManageFolder
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn--ghost',
                    onClick: () => setFolderRightsOpen((value) => !value),
                  },
                  folderRightsOpen ? t('Скрыть права папки') : t('Права папки'),
                )
              : null,
            canEdit && !currentFolder
              ? h(
                  'button',
                  { type: 'button', className: 'btn btn--ghost', onClick: () => startSpaceForm(activeSpace) },
                  t('Изменить пространство'),
                )
              : null,
          ),
        ),
        errorLine,
        spaceForm && spaceForm.id === activeSpace.id ? spaceFormView : null,
        folderFormView,
        currentFolder && folderRightsOpen && canManageFolder
          ? h(
              'section',
              { className: 'kb-folder-rights kb-panel' },
              h(
                'div',
                { className: 'kb-editor__bar' },
                h('h3', { className: 'kb-panel__title' }, t('Права папки «{0}»', { 0: currentFolder.name })),
                h(
                  'button',
                  { type: 'button', className: 'btn btn--ghost', onClick: () => setFolderRightsOpen(false) },
                  t('Закрыть'),
                ),
              ),
              h(
                'p',
                { className: 'kb-muted' },
                t('Правила папки действуют на вложенные папки и все страницы внутри. Правило страницы может уточнить доступ.'),
              ),
              aclTable(),
              aclForm(),
            )
          : null,
        h(
          'div',
          { className: 'library-toolbar' },
          h('input', {
            type: 'search',
            value: query,
            onChange: (event) => setQuery(event.target.value),
            placeholder: t('Поиск по страницам'),
            'aria-label': t('Поиск по страницам'),
          }),
          h(
            'label',
            { className: 'kb-check' },
            h('input', {
              type: 'checkbox',
              checked: searchAll,
              onChange: (event) => setSearchAll(event.target.checked),
            }),
            t('Искать во всех пространствах'),
          ),
          h(
            'details',
            { className: 'kb-columns' },
            h('summary', { className: 'btn btn--ghost' }, t('Столбцы')),
            h(
              'div',
              { className: 'kb-columns__list' },
              PAGE_COLUMNS.map((column) =>
                h(
                  'label',
                  { key: column.id, className: 'kb-check' },
                  h('input', {
                    type: 'checkbox',
                    checked: visibleColumns.includes(column.id),
                    onChange: () => toggleColumn(column.id),
                  }),
                  t(column.title),
                ),
              ),
            ),
          ),
        ),
        movingPage
          ? h(
              'form',
              { className: 'kb-form kb-panel', onSubmit: savePageMove },
              h(
                'span',
                { className: 'kb-form__label' },
                t('Переместить «{0}»', { 0: movingPage.title }),
              ),
              h(
                'select',
                {
                  value: movingPage.folderId,
                  onChange: (event) =>
                    setMovingPage({ ...movingPage, folderId: event.target.value }),
                  'aria-label': t('Папка'),
                },
                h('option', { value: '' }, t('Без папки')),
                folders.map((folder) =>
                  h('option', { key: folder.id, value: folder.id }, folder.name),
                ),
              ),
              h(
                'button',
                { type: 'submit', className: 'btn btn--primary', disabled: busy },
                t('Переместить'),
              ),
              h(
                'button',
                { type: 'button', className: 'btn btn--ghost', onClick: () => setMovingPage(null) },
                t('Отмена'),
              ),
            )
          : null,
        visibleFolders.length === 0 && visiblePages.length === 0
          ? h(
              'p',
              { className: 'kb-empty' },
              searchActive
                ? t('Ничего не найдено.')
                : currentFolder
                  ? t('В папке пока нет страниц и подпапок.')
                  : t('Добавьте первую страницу.'),
            )
          : h(
              'div',
              { className: 'diagram-table-wrap' },
              h(
                'table',
                { className: 'diagram-table' },
                h(
                  'thead',
                  null,
                  h(
                    'tr',
                    null,
                    h(
                      'th',
                      { scope: 'col', 'aria-sort': sortKey === 'title' ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none' },
                      h(
                        'button',
                        { type: 'button', className: 'kb-sort', onClick: () => toggleSort('title') },
                        `${t('Название')}${sortKey === 'title' ? (sortDir === 'asc' ? ' ↑' : ' ↓') : ''}`,
                      ),
                    ),
                    ...shownColumns.map((id) => {
                      const column = PAGE_COLUMNS.find((entry) => entry.id === id);
                      const label = column ? t(column.title) : id;
                      const arrow =
                        sortKey === id ? (sortDir === 'asc' ? ' ↑' : ' ↓') : '';
                      return h(
                        'th',
                        {
                          key: id,
                          scope: 'col',
                          'aria-sort':
                            sortKey === id
                              ? sortDir === 'asc'
                                ? 'ascending'
                                : 'descending'
                              : 'none',
                        },
                        h(
                          'button',
                          { type: 'button', className: 'kb-sort', onClick: () => toggleSort(id) },
                          `${label}${arrow}`,
                        ),
                      );
                    }),
                    h('th', { scope: 'col' }, ''),
                  ),
                ),
                h(
                  'tbody',
                  null,
                  visibleFolders.map(folderRow),
                  sortPages(visiblePages, sortKey, sortDir).map(pageRow),
                ),
              ),
            ),
      )
    : null;
const MARKDOWN_BUTTONS = [
  ['bold', 'Ж', 'Жирный'],
  ['italic', 'К', 'Курсив'],
  ['strike', 'S', 'Зачёркнутый'],
  ['h1', 'H1', 'Заголовок 1'],
  ['h2', 'H2', 'Заголовок 2'],
  ['h3', 'H3', 'Заголовок 3'],
  ['ul', '• ', 'Список'],
  ['ol', '1. ', 'Нумерованный список'],
  ['quote', '>', 'Цитата'],
  ['code', '</>', 'Код'],
  ['link', '🔗', 'Ссылка'],
  ['table', '▦', 'Таблица'],
];

function versionAuthor(versions, label) {
  const found = (versions || []).find((item) => item.label === label);
  return found ? authorLabel(found) : '';
}

function tocPanel(toc) {
  if (!toc || toc.length === 0) {
    return null;
  }
  return h(
    'nav',
    { className: 'kb-toc', 'aria-label': t('Содержание страницы') },
    h('span', { className: 'kb-toc__title' }, t('Содержание')),
    ...toc.map((item) =>
      h(
        'button',
        {
          key: item.id,
          type: 'button',
          className: `kb-toc__link kb-toc__link--l${item.level}`,
          onClick: () => scrollToHeading(item.id),
        },
        item.text,
      ),
    ),
  );
}

function closeFloatingMenus(event) {
  const fromList = event && event.target && typeof event.target.closest === 'function'
    ? event.target.closest('.kb-menu__list')
    : null;
  if (fromList) {
    return;
  }
  document.querySelectorAll('.kb-menu[open]').forEach((node) => {
    node.removeAttribute('open');
  });
}

// Меню позиционируется от окна: таблица прокручивается по горизонтали
// (`overflow-x: auto`) и обрезала бы список, если бы он был `absolute`.
function positionFloatingMenu(details) {
  const summary = details.querySelector('summary');
  const list = details.querySelector('.kb-menu__list');
  if (!summary || !list) {
    return;
  }
  list.style.left = '0px';
  list.style.top = '0px';
  list.classList.remove('is-placed');
  const anchor = summary.getBoundingClientRect();
  const box = list.getBoundingClientRect();
  const gap = 2;
  const margin = 8;
  const maxLeft = window.innerWidth - box.width - margin;
  const left = Math.max(margin, Math.min(anchor.right - box.width, maxLeft));
  let top = anchor.bottom + gap;
  if (top + box.height > window.innerHeight - margin) {
    const above = anchor.top - box.height - gap;
    top = above >= margin ? above : Math.max(margin, window.innerHeight - box.height - margin);
  }
  list.style.left = `${left}px`;
  list.style.top = `${top}px`;
  list.classList.add('is-placed');
  window.addEventListener('scroll', closeFloatingMenus, { capture: true, once: true });
  window.addEventListener('resize', closeFloatingMenus, { once: true });
}

function toggleFloatingMenu(event) {
  const details = event.currentTarget.closest('details');
  const list = details ? details.querySelector('.kb-menu__list') : null;
  if (list) {
    list.classList.remove('is-placed');
  }
  requestAnimationFrame(() => {
    if (details && details.open) {
      positionFloatingMenu(details);
    }
  });
}

function versionRow(item, state) {
  const {
    current,
    busy: isBusy,
    onOpen,
    onCompare,
    onEdit,
    onRestore,
    onDelete,
    onPublish,
    onRevision,
    canEdit,
  } = state;
  const menuActions = [];
  if (canEdit) {
    menuActions.push({ label: 'Изменить', run: () => onEdit(item.label) });
    if (item.status !== 'active') {
      menuActions.push({ label: 'Опубликовать', run: () => onPublish(item.label) });
      menuActions.push({ label: 'Редакция', run: () => onRevision(item) });
    }
    menuActions.push({ label: 'Вернуть как новую', run: () => onRestore(item.label) });
    menuActions.push({
      label: 'Удалить',
      run: () => onDelete(item.label),
      danger: true,
      disabled: isBusy,
    });
  }
  const closeMenu = (event) => {
    const details = event.currentTarget.closest('details');
    if (details) {
      details.removeAttribute('open');
    }
  };
  return h(
    'tr',
    { key: item.label, className: current ? 'kb-version-row--current' : undefined },
    h('td', null, `v${item.label}`),
    h('td', null, item.title),
    h('td', null, statusBadge(item.status)),
    h('td', null, authorLabel(item)),
    h('td', null, formatDate(item.created_at)),
    h(
      'td',
      null,
      h(
        'div',
        { className: 'kb-table-actions' },
        h(
          'button',
          { type: 'button', className: 'btn btn--ghost', onClick: () => onOpen(item.label) },
          t('Смотреть'),
        ),
        !current && onCompare
          ? h(
              'button',
              { type: 'button', className: 'btn btn--ghost', onClick: () => onCompare(item.label) },
              t('Сравнить с действующей'),
            )
          : null,
        menuActions.length
          ? h(
              'details',
              { className: 'kb-menu' },
              h(
                'summary',
                {
                  className: 'btn btn--ghost',
                  title: t('Действия версии'),
                  'aria-label': t('Действия версии'),
                  onClick: toggleFloatingMenu,
                },
                '⋯',
              ),
              h(
                'div',
                { className: 'kb-menu__list' },
                menuActions.map((action, index) =>
                  h(
                    'button',
                    {
                      key: index,
                      type: 'button',
                      className: `btn btn--ghost${action.danger ? ' btn--danger' : ''}`,
                      disabled: action.disabled,
                      onClick: (event) => {
                        closeMenu(event);
                        action.run();
                      },
                    },
                    t(action.label),
                  ),
                ),
              ),
            )
          : null,
      ),
    ),
  );
}
  function pageCrumbs() {
    const parts = [
      crumb(t('Все пространства'), closeSpace, false),
      separator('s1'),
      crumb(
        activeSpace ? activeSpace.name : page.space_name || '',
        () => openSpace(page.space_id),
        false,
        '',
      ),
      ...folderPath(page.folder_id).flatMap((folder) => [
        separator(`pf-${folder.id}`),
        crumb(folder.name, () => openFolder(folder.id), false, folder.id),
      ]),
    ];
    parts.push(separator('s3'));
    parts.push(crumb(page.title, null, true));
    return h('div', { className: 'library-crumbs', role: 'navigation', 'aria-label': t('Путь') }, ...parts);
  }

  const tabButtons = h(
    'div',
    { className: 'kb-tabs', role: 'tablist' },
    TABS.filter((item) => item.id !== 'rights' || canManagePage).map((item) =>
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
  );

  const contentPanel = () => h(
    'div',
    { className: 'kb-doc-layout' },
    h(
      'div',
      null,
      lintPanel(page.lint),
      page.content_md.trim()
        ? h(MarkdownView, { text: page.content_md })
        : h('p', { className: 'kb-empty' }, t('Страница пока пустая.')),
    ),
    tocPanel(page.toc),
  );

  const versionsPanel = () => h(
    'div',
    { className: 'kb-panel' },
    h(
      'p',
      { className: 'kb-note' },
      page.active_status === 'new'
        ? t('Новая страница: v{0}. Опубликуйте версию, чтобы она стала действующей.', {
            0: page.active_label,
          })
        : page.has_draft && page.draft_label !== page.active_label
          ? t('Действующая версия: v{0}. В работе: v{1}. Новая публикация получит номер v{2}.', {
              0: page.active_label,
              1: page.draft_label,
              2: page.next_version_label,
            })
          : t('Действующая версия: v{0}. Новая публикация получит номер v{1}.', {
              0: page.active_label,
              1: page.next_version_label,
            }),
    ),
    h(
      'p',
      { className: 'kb-note kb-note--quiet' },
      t('Счетчик считает только действующие версии. Номер редакции пишется через точку: 1, 1.1, 1.2.'),
    ),
    page.versions && page.versions.length
      ? h(
          'div',
          { className: 'diagram-table-wrap' },
          h(
            'table',
            { className: 'diagram-table' },
            h(
              'thead',
              null,
              h(
                'tr',
                null,
                h('th', { scope: 'col' }, t('Версия')),
                h('th', { scope: 'col' }, t('Заголовок')),
                h('th', { scope: 'col' }, t('Статус')),
                h('th', { scope: 'col' }, t('Автор')),
                h('th', { scope: 'col' }, t('Создана')),
                h('th', { scope: 'col' }, ''),
              ),
            ),
            h(
              'tbody',
              null,
              page.versions.map((item) =>
                versionRow(item, {
                  current: item.label === page.active_label,
                  busy,
                  canEdit: canManagePage,
                  onOpen: (label) => void openVersion(label),
                  onCompare: compareWithActive,
                  onEdit: startEditVersion,
                  onRestore: (label) => void restoreVersion(label),
                  onDelete: (label) => void deleteVersion(label),
                  onPublish: (label) => void patchVersion(label, { status: 'active' }),
                  onRevision: askRevision,
                }),
              ),
            ),
          ),
        )
      : h('p', { className: 'kb-empty' }, t('Версий пока нет.')),
    h(
      'form',
      { className: 'kb-form kb-compare', onSubmit: (event) => { event.preventDefault(); void runCompare(); } },
      h('span', { className: 'kb-form__label' }, t('Сравнить версии')),
      h(
        'select',
        { value: compareLeft, onChange: (event) => setCompareLeft(event.target.value) },
        page.versions.map((item) => h('option', { key: item.label, value: item.label }, `v${item.label}`)),
      ),
      h(
        'select',
        { value: compareRight, onChange: (event) => setCompareRight(event.target.value) },
        page.versions.map((item) => h('option', { key: item.label, value: item.label }, `v${item.label}`)),
      ),
      h('button', { type: 'submit', className: 'btn btn--ghost', disabled: busy }, t('Сравнить')),
    ),
    diff
      ? h(
          'pre',
          { className: 'kb-diff' },
          Array.isArray(diff.lines)
            ? diff.lines.map((line, index) =>
                h(
                  'div',
                  { key: index, className: `kb-diff__hunk kb-diff__hunk--${line.kind}` },
                  `${line.kind === 'add' ? '+ ' : line.kind === 'remove' ? '- ' : '  '}${line.text || ''}`,
                ),
              )
            : h('div', null, t('Нет данных для сравнения.')),
        )
      : null,
    selectedVersion
      ? h(
          'div',
          { className: 'kb-version-preview' },
          h(
            'div',
            { className: 'kb-version-preview__head' },
            h(
              'strong',
              null,
              t('Версия v{0} · {1}', { 0: selectedVersion.label, 1: t(STATUS_LABELS[selectedVersion.status] || 'Черновик') }),
            ),
            h('span', { className: 'kb-muted' }, authorLabel(selectedVersion)),
            h(
              'button',
              { type: 'button', className: 'btn btn--ghost', onClick: () => setSelectedVersion(null) },
              t('Закрыть'),
            ),
          ),
          h('h3', { className: 'kb-version-preview__title' }, selectedVersion.title),
          h(MarkdownView, { text: selectedVersion.content_md }),
        )
      : null,
  );

  const commentsPanel = () => h(
    'div',
    { className: 'kb-panel' },
    page.comments && page.comments.length
      ? page.comments.map((item) =>
          h(
            'article',
            { key: item.id, className: 'kb-comment' },
            h(
              'div',
              { className: 'kb-comment__head' },
              h('strong', null, item.author_name || t('Автор не указан')),
              h('span', { className: 'kb-muted' }, formatDate(item.created_at)),
              item.can_delete
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn--ghost btn--danger',
                      onClick: () => void removeComment(item.id),
                    },
                    t('Удалить'),
                  )
                : null,
            ),
            h('p', { className: 'kb-comment__body' }, item.body),
          ),
        )
      : h('p', { className: 'kb-empty' }, t('Комментариев пока нет.')),
    canEdit
      ? h(
          'form',
          { className: 'kb-form kb-form--stack', onSubmit: addComment },
          h('textarea', {
            value: commentText,
            onChange: (event) => setCommentText(event.target.value),
            rows: 3,
            placeholder: t('Новый комментарий'),
            'aria-label': t('Новый комментарий'),
          }),
          h(
            'button',
            { type: 'submit', className: 'btn btn--primary', disabled: busy || !commentText.trim() },
            t('Добавить комментарий'),
          ),
        )
      : null,
  );

  const refsPanel = () => h(
    'div',
    { className: 'kb-panel kb-panel--split' },
    h(
      'section',
      null,
      h('h3', { className: 'kb-panel__title' }, t('Связанные страницы')),
      page.related && page.related.length
        ? page.related.map((item) =>
            h(
              'div',
              { key: item.id, className: 'kb-ref' },
              h(
                'button',
                { type: 'button', className: 'kb-title-btn', onClick: () => void openPage(item.page_id) },
                item.page_title,
              ),
              canEdit
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn--ghost btn--danger',
                      onClick: () => void removeRef(item.id),
                    },
                    t('Убрать'),
                  )
                : null,
            ),
          )
        : h('p', { className: 'kb-muted' }, t('Связей нет.')),
      page.backlinks && page.backlinks.length
        ? h(
            'div',
            { className: 'kb-refs' },
            h('h4', { className: 'kb-panel__subtitle' }, t('Ссылаются сюда')),
            ...page.backlinks.map((item) =>
              h(
                'button',
                { key: item.id, type: 'button', className: 'kb-title-btn', onClick: () => void openPage(item.page_id) },
                item.page_title,
              ),
            ),
          )
        : null,
      canEdit
        ? h(
            'form',
            { className: 'kb-form', onSubmit: addRef },
            h(
              'select',
              { value: refTarget, onChange: (event) => setRefTarget(event.target.value), 'aria-label': t('Страница') },
              h('option', { value: '' }, t('Выберите страницу')),
              ...pageOptions,
            ),
            h('button', { type: 'submit', className: 'btn btn--ghost', disabled: busy || !refTarget }, t('Добавить')),
          )
        : null,
    ),
    h(
      'section',
      null,
      h('h3', { className: 'kb-panel__title' }, t('Элементы схем')),
      page.links && page.links.length
        ? page.links.map((item) =>
            h(
              'div',
              { key: item.id, className: 'kb-ref' },
              h(
                'a',
                {
                  href: diagramUrl(item.diagram_id, item.element_id),
                  target: '_blank',
                  rel: 'noreferrer',
                },
                `${
                  (() => {
                    const found = diagrams.find((entry) => entry.id === item.diagram_id);
                    return (found && (found.title || found.name)) || item.diagram_id;
                  })()
                }${item.element_id ? ` · ${item.element_id}` : ''}`,
              ),
              canEdit
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn--ghost btn--danger',
                      onClick: () => void removeLink(item.id),
                    },
                    t('Убрать'),
                  )
                : null,
            ),
          )
        : h('p', { className: 'kb-muted' }, t('Привязок нет.')),
      canEdit
        ? h(
            'form',
            { className: 'kb-form', onSubmit: saveLink },
            h(
              'select',
              {
                value: linkDiagram,
                onChange: (event) => setLinkDiagram(event.target.value),
                'aria-label': t('Схема'),
              },
              h('option', { value: '' }, t('Выберите схему')),
              ...diagrams.map((item) =>
                h('option', { key: item.id, value: item.id }, item.title || item.name || item.id),
              ),
            ),
            h('input', {
              value: linkElement,
              onChange: (event) => setLinkElement(event.target.value),
              placeholder: t('ID элемента (не обязательно)'),
              'aria-label': t('ID элемента'),
            }),
            h('button', { type: 'submit', className: 'btn btn--ghost', disabled: busy || !linkDiagram }, t('Добавить')),
          )
        : null,
    ),
  );

  const rightsPanel = () => h(
    'div',
    { className: 'kb-panel' },
    h(
      'div',
      { className: 'kb-segmented' },
      h(
        'button',
        {
          type: 'button',
          className: `kb-tab${aclTarget === 'page' ? ' kb-tab--active' : ''}`,
          onClick: () => setAclTarget('page'),
        },
        t('Права страницы'),
      ),
      page.folder_id
        ? h(
            'button',
            {
              type: 'button',
              className: `kb-tab${aclTarget === 'folder' ? ' kb-tab--active' : ''}`,
              onClick: () => setAclTarget('folder'),
            },
            t('Права папки'),
          )
        : null,
    ),
    h(
      'p',
      { className: 'kb-muted' },
      t('Правила папки действуют на вложенные папки и все страницы внутри. Правило страницы может уточнить доступ.'),
    ),
    aclTable(),
    aclForm(),
  );

  const pageView = () => h(
    'section',
    { className: 'page page--list kb' },
    pageCrumbs(),
    h(
      'header',
      { className: 'page-head' },
      h(
        'div',
        { className: 'page-head__text' },
        h(
          'span',
          { className: 'page-head__eyebrow' },
          `v${page.active_label || page.active_version} · ${t(STATUS_LABELS[page.active_status] || 'Черновик')}`,
        ),
        h('h1', { className: 'page-head__title' }, page.title),
        h(
          'p',
          { className: 'page-head__subtitle' },
          [page.updated_by_name || versionAuthor(page.versions, page.active_label), formatDate(page.updated_at)]
            .filter(Boolean)
            .join(' · '),
        ),
      ),
      h(
        'div',
        { className: 'page-head__actions' },
        canManagePage
          ? h('button', { type: 'button', className: 'btn btn--primary', onClick: startEdit }, t('Изменить'))
          : null,
        canManagePage
          ? h(
              'button',
              { type: 'button', className: 'btn btn--ghost btn--danger', disabled: busy, onClick: () => void deletePage() },
              t('Удалить'),
            )
          : null,
      ),
    ),
    errorLine,
    tabButtons,
    tab === 'content' && page ? contentPanel() : null,
    tab === 'versions' && page ? versionsPanel() : null,
    tab === 'comments' && page ? commentsPanel() : null,
    tab === 'refs' && page ? refsPanel() : null,
    tab === 'rights' && page && canManagePage ? rightsPanel() : null,
  );

  const editing = mode === 'create' || mode === 'edit';
  const currentLabel = page ? page.active_label || String(page.version) : '';
  const versionBanner = editing
    ? h(
        'div',
        { className: 'kb-version-banner', role: 'status' },
        h(
          'strong',
          null,
          mode === 'create'
            ? t('Новая страница')
            : t('Изменяется версия v{0}', { 0: currentLabel }),
        ),
        h(
          'span',
          null,
          mode === 'create'
            ? t('При сохранении появится версия v1 со статусом «Новая».')
            : t('При сохранении появится черновик v{0}. Действующая остаётся v{1}.', {
                0: page.next_version_label,
                1: currentLabel,
              }),
        ),
        mode === 'edit'
          ? h('span', { className: 'kb-muted' }, t('Автор версии: {0}', {
              0: versionAuthor(page.versions, currentLabel) || t('вы'),
            }))
          : null,
      )
    : null;

  const editorFolders = (
    !draftSpaceId || draftSpaceId === activeSpaceId ? folders : []
  ).filter((item) => item.my_role !== 'viewer');

  const editorForm = h(
    'form',
    { className: 'page page--list kb kb-editor', onSubmit: savePage },
    editing && page
      ? h(
          'div',
          { className: 'library-crumbs', role: 'navigation', 'aria-label': t('Путь') },
          crumb(t('Все пространства'), closeSpace, false),
          separator('s1'),
          crumb(activeSpace ? activeSpace.name : page.space_name || '', () => openSpace(page.space_id), false),
          ...folderPath(draftFolderId).flatMap((folder) => [
            separator(`ef-${folder.id}`),
            crumb(folder.name, () => openFolder(folder.id), false),
          ]),
          separator('s2'),
          crumb(page.title, null, true),
        )
      : h(
          'div',
          { className: 'library-crumbs', role: 'navigation', 'aria-label': t('Путь') },
          crumb(t('Все пространства'), closeSpace, false),
          separator('s1'),
          crumb(activeSpace ? activeSpace.name : '', () => openSpace(activeSpaceId), false),
          ...folderPath(draftFolderId).flatMap((folder) => [
            separator(`ef-${folder.id}`),
            crumb(folder.name, () => openFolder(folder.id), false),
          ]),
          separator('s2'),
          crumb(t('Новая страница'), null, true),
        ),
    h(
      'header',
      { className: 'page-head' },
      h(
        'div',
        { className: 'page-head__text' },
        h('span', { className: 'page-head__eyebrow' }, t('База знаний')),
        h(
          'h1',
          { className: 'page-head__title' },
          mode === 'create' ? t('Новая страница') : t('Правка страницы'),
        ),
      ),
      h(
        'div',
        { className: 'page-head__actions' },
        h('button', { type: 'submit', className: 'btn btn--primary', disabled: busy }, t('Сохранить')),
        h('button', { type: 'button', className: 'btn btn--ghost', onClick: cancelEdit }, t('Отмена')),
      ),
    ),
    errorLine,
    versionBanner,
    lintPanel(lintIssues),
    h(
      'div',
      { className: 'kb-editor__meta' },
      h(
        'label',
        { className: 'kb-editor__field kb-editor__field--title' },
        h('span', null, t('Заголовок')),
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
        h('span', null, t('Пространство')),
        h(
          'select',
          {
            value: draftSpaceId || activeSpaceId,
            onChange: (event) => {
              setDraftSpaceId(event.target.value);
              setDraftFolderId('');
            },
          },
          spaces.map((item) => h('option', { key: item.id, value: item.id }, item.name)),
        ),
      ),
      h(
        'label',
        { className: 'kb-editor__field' },
        h('span', null, t('Папка')),
        h(
          'select',
          { value: draftFolderId, onChange: (event) => setDraftFolderId(event.target.value) },
          h('option', { value: '' }, t('Без папки')),
          ...editorFolders.map((item) =>
            h(
              'option',
              { key: item.id, value: item.id },
              folderPath(item.id)
                .map((entry) => entry.name)
                .join(' / ') || item.name,
            ),
          ),
        ),
      ),
    ),
    h(
      'div',
      { className: 'kb-editor__bar' },
      h(
        'div',
        { className: 'kb-segmented' },
        h(
          'button',
          {
            type: 'button',
            className: `kb-tab${visual ? ' kb-tab--active' : ''}`,
            onClick: () => setVisual(true),
          },
          t('Визуальный'),
        ),
        h(
          'button',
          {
            type: 'button',
            className: `kb-tab${visual ? '' : ' kb-tab--active'}`,
            onClick: () => setVisual(false),
          },
          t('Markdown'),
        ),
      ),
      visual
        ? null
        : h(
            'button',
            {
              type: 'button',
              className: 'btn btn--ghost',
              onClick: () => setSplitView((value) => !value),
            },
            splitView ? t('Скрыть разметку') : t('Показать разметку'),
          ),
    ),
    visual
      ? h(RichEditor, { markdown: draftContent, onChange: setDraftContent, placeholder: t("Текст страницы") })
      : h(
          'div',
          { className: `kb-md${splitView ? ' kb-md--split' : ''}` },
          h(
            'div',
            { className: 'kb-md__col' },
            h(
              'div',
              { className: 'kb-toolbar', role: 'toolbar' },
              ...MARKDOWN_BUTTONS.map(([kind, label, title]) =>
                h(
                  'button',
                  {
                    key: kind,
                    type: 'button',
                    className: 'kb-toolbar__btn',
                    title: t(title),
                    'aria-label': t(title),
                    onClick: () => formatMarkdown(kind),
                  },
                  label,
                ),
              ),
            ),
            h('textarea', {
              ref: textareaRef,
              className: 'kb-editor__textarea',
              value: draftContent,
              onChange: (event) => setDraftContent(event.target.value),
              placeholder: t('Текст страницы'),
              'aria-label': t('Текст страницы'),
            }),
          ),
          splitView
            ? h('div', { className: 'kb-md__col kb-md__preview' }, h(MarkdownView, { text: draftContent }))
            : null,
        ),
    h(
      'p',
      { className: 'kb-muted kb-editor__hint' },
      visual
        ? t('Визуальный режим: заголовки, списки, ссылки и таблицы ставятся кнопками. Разметку знать не нужно.')
        : t('Режим Markdown: правьте текст разметкой. Кнопки добавляют разметку в выделение.'),
    ),
  );

  if (editing) {
    return editorForm;
  }

  if (page) {
    return pageView();
  }

  if (activeSpaceId && activeSpace) {
    return spaceView;
  }

  return spacesView;
}
