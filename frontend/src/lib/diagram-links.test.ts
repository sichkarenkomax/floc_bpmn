import { describe, expect, it } from 'vitest';

import { diagramElementUrl, elementIdFromSearch } from './diagram-links';

describe('diagram-links', () => {
  it('строит ссылку на диаграмму с элементом и без него', () => {
    expect(diagramElementUrl('d-1', 'Task_1')).toBe('/d/d-1?element=Task_1');
    expect(diagramElementUrl('d 1', 'Задача 1')).toBe(
      '/d/d%201?element=%D0%97%D0%B0%D0%B4%D0%B0%D1%87%D0%B0%201',
    );
    expect(diagramElementUrl('d-1')).toBe('/d/d-1');
    expect(diagramElementUrl('d-1', '   ')).toBe('/d/d-1');
  });

  it('читает элемент из query и игнорирует пустое значение', () => {
    expect(elementIdFromSearch('?element=Task_1')).toBe('Task_1');
    expect(elementIdFromSearch('?export=1')).toBeNull();
    expect(elementIdFromSearch('?element=%20')).toBeNull();
  });
});
