// Текст заметки: Markdown хранится в `bs:markdown` на `bpmn:TextAnnotation`.
// В `text` остаётся plain-text fallback — его читают bpmn-js, Camunda Modeler и
// другие редакторы. Для холста и SVG-экспорта Markdown раскладывается в строки
// с сохранием инлайн-стилей; HTML и `innerHTML` не используются.

import { parseMarkdown, type MdBlock, type MdInline } from './markdown';
import { t } from './i18n';

export const ANNOTATION_MARKDOWN_ATTR = 'bs:markdown';

export interface AnnotationCarrier {
  markdown?: unknown;
  /** Plain-text fallback: его пишет прямое редактирование на холсте. */
  text?: unknown;
  $attrs?: Record<string, string>;
}

export interface AnnotationRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  link?: boolean;
}

export interface AnnotationLine {
  runs: AnnotationRun[];
  heading?: boolean;
}

/**
 * Заметка FLOC отличается от BPMN-комментария маркером `bs:markdown` в
 * `$attrs` (он появляется при создании заметки и хранится даже при пустом
 * тексте). Обычный `bpmn:TextAnnotation` остаётся комментарием со скобкой.
 */
export function isAnnotationNote(carrier: AnnotationCarrier | undefined): boolean {
  if (!carrier) {
    return false;
  }
  if (
    carrier.$attrs &&
    Object.prototype.hasOwnProperty.call(carrier.$attrs, ANNOTATION_MARKDOWN_ATTR)
  ) {
    return true;
  }
  return typeof carrier.markdown === 'string';
}

/** Достаёт Markdown из businessObject, включая атрибут, прочитанный как `$attrs`. */
export function readAnnotationMarkdown(carrier: AnnotationCarrier | undefined): string {
  if (!carrier) {
    return '';
  }
  if (typeof carrier.markdown === 'string' && carrier.markdown.trim() !== '') {
    return carrier.markdown;
  }
  const raw = carrier.$attrs?.[ANNOTATION_MARKDOWN_ATTR] ?? carrier.$attrs?.['markdown'];
  if (typeof raw === 'string' && raw.trim() !== '') {
    return raw;
  }
  // Текст, набранный двойным кликом прямо на холсте, живёт только в `text`:
  // заметка всё равно должна остаться Markdown-заметкой и показать рамку.
  return typeof carrier.text === 'string' ? carrier.text : '';
}

/** Плоский текст без Markdown-разметки — fallback для `bpmn:text`. */
export function markdownToPlainText(markdown: string): string {
  return buildLines(markdown, false)
    .map((line) => line.runs.map((run) => run.text).join(''))
    .join('\n')
    .trim();
}

/** Раскладывает Markdown в строки, обрезая их по ширине заметки. */
export function layoutAnnotationMarkdown(
  markdown: string,
  width: number,
  fontSize: number,
): AnnotationLine[] {
  const maxChars = Math.max(8, Math.floor(Math.max(1, width) / Math.max(1, fontSize * 0.55)));
  const result: AnnotationLine[] = [];
  for (const line of buildLines(markdown, true)) {
    const wrapped = wrapLine(line, maxChars);
    if (wrapped.length === 0) {
      result.push({ runs: [{ text: '' }], heading: line.heading });
    } else {
      result.push(...wrapped.map((runs) => ({ runs, heading: line.heading })));
    }
  }
  return result;
}

function buildLines(markdown: string, preserveLineBreaks: boolean): AnnotationLine[] {
  const lines: AnnotationLine[] = [];
  for (const block of parseMarkdown(markdown, { preserveLineBreaks })) {
    lines.push(...blockLines(block));
  }
  return lines;
}

function blockLines(block: MdBlock): AnnotationLine[] {
  switch (block.kind) {
    case 'heading':
      return [{ runs: inlineRuns(block.inlines), heading: true }];
    case 'paragraph':
      return [{ runs: inlineRuns(block.inlines) }];
    case 'list':
      return block.items.map((item, index) => {
        const prefix = block.ordered ? `${index + 1}. ` : '• ';
        const check = item.checked === null ? '' : item.checked ? '[x] ' : '[ ] ';
        return { runs: [{ text: prefix + check }, ...inlineRuns(item.inlines)] };
      });
    case 'blockquote':
      return block.blocks.flatMap((child) =>
        blockLines(child).map((line) => ({
          runs: [{ text: '│ ' }, ...line.runs],
          heading: line.heading,
        })),
      );
    case 'code':
      return block.code.split('\n').map((code) => ({
        runs: [{ text: code, code: true }],
      }));
    case 'hr':
      return [{ runs: [{ text: '────────' }] }];
    case 'table': {
      const rows = [
        block.headers.map((cell) => inlineRuns(cell)),
        ...block.rows.map((row) => row.map((cell) => inlineRuns(cell))),
      ];
      return rows.map((cells) => ({
        runs: cells.flatMap((runs, index) => [...(index > 0 ? [{ text: ' │ ' }] : []), ...runs]),
      }));
    }
  }
}

function inlineRuns(inlines: MdInline[]): AnnotationRun[] {
  return inlines.map((token) => {
    switch (token.kind) {
      case 'strong':
        return { text: token.value, bold: true };
      case 'em':
        return { text: token.value, italic: true };
      case 'code':
        return { text: token.value, code: true };
      case 'link':
        return { text: token.value, link: true };
      case 'image':
        return { text: token.value || t('изображение'), italic: true };
      case 'text':
        return { text: token.value };
    }
  });
}

/** Переносит строку по словам, сохраняя стиль каждого фрагмента. */
function wrapLine(line: AnnotationLine, maxChars: number): AnnotationRun[][] {
  const tokens: AnnotationRun[] = [];
  for (const run of line.runs) {
    for (const part of run.text.match(/\s+|\S+/g) ?? []) {
      tokens.push({ ...run, text: part });
    }
  }

  const lines: AnnotationRun[][] = [];
  let current: AnnotationRun[] = [];
  let length = 0;

  const flush = () => {
    while (current.length > 0 && current[current.length - 1]?.text.trim() === '') {
      current.pop();
    }
    if (current.length > 0) {
      lines.push(current);
    }
    current = [];
    length = 0;
  };

  for (const token of tokens) {
    if (length + token.text.length > maxChars && current.length > 0 && token.text.trim()) {
      flush();
    }
    if (current.length === 0 && token.text.trim() === '') {
      continue;
    }
    current.push(token);
    length += token.text.length;
  }
  flush();
  return lines;
}
