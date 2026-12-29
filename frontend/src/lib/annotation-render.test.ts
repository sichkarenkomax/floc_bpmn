import { describe, expect, it } from 'vitest';

import { renderAnnotationMarkdown } from './annotation-render';

const SVG_NS = 'http://www.w3.org/2000/svg';

function makeAnnotation(): {
  gfx: SVGGElement;
  bracket: SVGPathElement;
  label: SVGTextElement;
} {
  const gfx = document.createElementNS(SVG_NS, 'g') as SVGGElement;
  const visual = document.createElementNS(SVG_NS, 'g');
  visual.setAttribute('class', 'djs-visual');
  const label = document.createElementNS(SVG_NS, 'text') as SVGTextElement;
  label.setAttribute('class', 'djs-label');
  visual.append(
    document.createElementNS(SVG_NS, 'rect'),
    document.createElementNS(SVG_NS, 'path'),
    label,
  );
  gfx.append(visual);
  return {
    gfx,
    bracket: visual.querySelector('path') as SVGPathElement,
    label,
  };
}

const BOUNDS = { x: 10, y: 20, width: 200, height: 100 };

describe('renderAnnotationMarkdown', () => {
  it('оставляет квадратную скобку нотации и рисует текст правее неё', () => {
    const { gfx, bracket, label } = makeAnnotation();

    renderAnnotationMarkdown(gfx, '**Важно**', BOUNDS);

    expect(bracket.style.display).toBe('');
    expect(label.style.display).toBe('none');
    expect(gfx.querySelector('rect')).not.toBeNull();
    const text = gfx.querySelector<SVGTextElement>('text[data-bs-markdown]');
    expect(text).not.toBeNull();
    expect(text?.getAttribute('x')).toBe('8');
    expect(text?.textContent).toBe('Важно');
    // Сплошной рамки заметки больше нет — только скобка bpmn-js.
    expect(gfx.querySelectorAll('.djs-visual > rect')).toHaveLength(1);
  });

  it('сохраняет пустую строку заметки на холсте', () => {
    const { gfx } = makeAnnotation();

    renderAnnotationMarkdown(gfx, 'Первая\n\nВторая', BOUNDS);

    const lines = [...gfx.querySelectorAll('text[data-bs-markdown] > tspan')];
    expect(lines).toHaveLength(3);
    expect(lines[1]?.textContent).toBe('\u00a0');
    expect(lines.map((line) => line.getAttribute('dy'))).toEqual(['0', '14.85', '14.85']);
  });

  it('перерисовывает Markdown без накопления узлов', () => {
    const { gfx } = makeAnnotation();

    renderAnnotationMarkdown(gfx, 'Текст', BOUNDS);
    renderAnnotationMarkdown(gfx, '', BOUNDS);

    expect(gfx.querySelector('text[data-bs-markdown]')).toBeNull();
    expect(gfx.querySelectorAll('.djs-visual > rect')).toHaveLength(1);
  });

  it('без bounds возвращает штатную подпись', () => {
    const { gfx, bracket, label } = makeAnnotation();
    renderAnnotationMarkdown(gfx, 'Текст', BOUNDS);

    renderAnnotationMarkdown(gfx, 'Текст', undefined);

    expect(gfx.querySelector('text[data-bs-markdown]')).toBeNull();
    expect(bracket.style.display).toBe('');
    expect(label.style.display).toBe('');
  });
});
