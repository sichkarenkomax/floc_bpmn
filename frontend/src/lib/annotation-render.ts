// Рисует Markdown-заметку прямо в SVG bpmn-js: строки и инлайн-стили становятся
// `<tspan>`, поэтому форматирование попадает и в экспорт SVG/PNG/PDF.
// HTML-оверлеи не используются: foreignObject ломает PDF и PNG.

import { layoutAnnotationMarkdown, type AnnotationLine } from './annotation-markdown';

const SVG_NS = 'http://www.w3.org/2000/svg';
const MARKDOWN_TEXT_ATTR = 'data-bs-markdown';

export interface AnnotationRenderStyle {
  fontFamily?: string;
  fontSize?: number;
  color?: string;
  bold?: boolean;
  italic?: boolean;
}

/**
 * Прячет штатную подпись и рисует форматированный Markdown поверх заметки.
 * Скобку и прозрачный прямоугольник bpmn-js не трогаем: по нотации заметка и
 * есть квадратная скобка слева, поэтому текст ложится правее неё.
 */
export function renderAnnotationMarkdown(
  gfx: SVGGElement | undefined,
  markdown: string,
  bounds: { x: number; y: number; width: number; height: number } | undefined,
  style: AnnotationRenderStyle = {},
): void {
  const visual = gfx?.querySelector<SVGGElement>('.djs-visual');
  if (!visual) {
    return;
  }

  visual.querySelectorAll<SVGElement>(`[${MARKDOWN_TEXT_ATTR}]`).forEach((node) => node.remove());
  // Штатная подпись bpmn-js — прямой потомок `.djs-visual`: её место занимает
  // Markdown, а прямоугольник фона и скобку оставляем видимыми.
  const labels = [...visual.querySelectorAll<SVGElement>(':scope > text')];

  if (!bounds) {
    for (const label of labels) {
      label.style.display = '';
    }
    return;
  }

  for (const label of labels) {
    label.style.display = 'none';
  }

  const fontSize = style.fontSize && style.fontSize > 0 ? style.fontSize : 11;
  const lineHeight = Math.round(fontSize * 1.35 * 100) / 100;
  const innerWidth = Math.max(24, bounds.width - 16);
  const lines = markdown.trim() ? layoutAnnotationMarkdown(markdown, innerWidth, fontSize) : [];
  if (lines.length === 0) {
    return;
  }
  const text = document.createElementNS(SVG_NS, 'text');
  text.setAttribute(MARKDOWN_TEXT_ATTR, 'true');
  // `.djs-visual` уже сдвинут в координаты элемента, поэтому текст задаётся
  // в локальных координатах. Абсолютные bounds.x/y дали бы двойной сдвиг.
  text.setAttribute('x', '8');
  text.setAttribute('y', String(8 + fontSize));
  text.setAttribute('font-size', String(fontSize));
  text.setAttribute('font-family', style.fontFamily || 'Arial, sans-serif');
  text.setAttribute('xml:space', 'preserve');
  text.style.pointerEvents = 'none';
  if (style.color) {
    text.setAttribute('fill', style.color);
  }
  if (style.bold) {
    text.setAttribute('font-weight', 'bold');
  }
  if (style.italic) {
    text.setAttribute('font-style', 'italic');
  }

  lines.forEach((line, index) => {
    const tspan = document.createElementNS(SVG_NS, 'tspan');
    tspan.setAttribute('x', '8');
    tspan.setAttribute('dy', index === 0 ? '0' : String(lineHeight));
    tspan.setAttribute('xml:space', 'preserve');
    appendRuns(tspan, line);
    // Пустая строка должна занять место: без текста SVG пропускает сдвиг dy,
    // и пустая строка заметки исчезает на холсте.
    if (tspan.childNodes.length === 0) {
      tspan.textContent = '\u00a0';
    }
    text.appendChild(tspan);
  });

  visual.appendChild(text);
}

function appendRuns(tspan: SVGTSpanElement, line: AnnotationLine): void {
  for (const run of line.runs) {
    if (run.text === '') {
      continue;
    }
    const node = document.createElementNS(SVG_NS, 'tspan');
    node.textContent = run.text;
    if (line.heading || run.bold) {
      // Именно `bold`, а не 700: svglib иначе не находит DejaVu Sans-Bold
      // и рисует кириллицу квадратами.
      node.setAttribute('font-weight', 'bold');
    }
    if (run.italic) {
      node.setAttribute('font-style', 'italic');
    }
    if (run.code) {
      node.setAttribute('font-family', "'Courier New', monospace");
    }
    if (run.link) {
      node.setAttribute('text-decoration', 'underline');
      node.setAttribute('fill', '#1d4ed8');
    }
    tspan.appendChild(node);
  }
}
