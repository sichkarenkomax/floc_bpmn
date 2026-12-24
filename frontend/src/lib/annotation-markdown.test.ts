import { describe, expect, it } from 'vitest';

import {
  layoutAnnotationMarkdown,
  markdownToPlainText,
  readAnnotationMarkdown,
} from './annotation-markdown';

describe('readAnnotationMarkdown', () => {
  it('читает прямое моддл-свойство и атрибут из $attrs', () => {
    expect(readAnnotationMarkdown({ markdown: '**важно**' })).toBe('**важно**');
    expect(readAnnotationMarkdown({ $attrs: { 'bs:markdown': '# План' } })).toBe('# План');
    expect(readAnnotationMarkdown(undefined)).toBe('');
  });

  it('берёт plain-text заметки, набранный прямо на холсте', () => {
    expect(readAnnotationMarkdown({ text: 'Текст с холста' })).toBe('Текст с холста');
    expect(readAnnotationMarkdown({ text: 'Текст', $attrs: { 'bs:markdown': '**Текст**' } })).toBe(
      '**Текст**',
    );
  });
});

describe('markdownToPlainText', () => {
  it('снимает разметку и сохраняет структуру строк', () => {
    const plain = markdownToPlainText(
      '# Порядок\n\n**Согласовать** с *юристом* и `SLA`\n\n- первый\n- второй',
    );
    expect(plain).toBe('Порядок\nСогласовать с юристом и SLA\n• первый\n• второй');
  });

  it('оставляет понятный текст для ссылок, кода и таблиц', () => {
    const plain = markdownToPlainText('[документ](https://example.com)\n\n```\nconst x = 1;\n```');
    expect(plain).toContain('документ');
    expect(plain).toContain('const x = 1;');
    expect(plain).not.toContain('https://example.com');
  });
});

describe('layoutAnnotationMarkdown', () => {
  it('переносит длинную строку по словам и сохраняет жирный/курсив', () => {
    const lines = layoutAnnotationMarkdown('**Очень длинная строка** для переноса', 70, 11);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines[0]?.runs.some((run) => run.bold)).toBe(true);
  });

  it('помечает заголовки и списки', () => {
    const lines = layoutAnnotationMarkdown('# Итог\n\n- пункт', 400, 11);
    expect(lines[0]).toMatchObject({ heading: true });
    expect(lines[1]?.runs.map((run) => run.text).join('')).toBe('');
    expect(lines[2]?.runs.map((run) => run.text).join('')).toBe('• пункт');
  });

  it('сохраняет переносы строк и пустую строку в заметке', () => {
    const lines = layoutAnnotationMarkdown('Текст текст\nТест\n\nСлово', 400, 11);
    expect(lines.map((line) => line.runs.map((run) => run.text).join(''))).toEqual([
      'Текст текст',
      'Тест',
      '',
      'Слово',
    ]);
  });

  it('не теряет инлайн-код и ссылки', () => {
    const lines = layoutAnnotationMarkdown('`x=1` и [docs](https://example.com)', 400, 11);
    expect(lines[0]?.runs.some((run) => run.code)).toBe(true);
    expect(lines[0]?.runs.some((run) => run.link)).toBe(true);
  });
});
