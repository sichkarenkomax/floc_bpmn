/**
 * Контракт ссылки на диаграмму с переходом к элементу:
 * `/d/{diagramId}?element={elementId}`. Им пользуются модули (через
 * `window.FLOC_UI.diagramUrl`) и уведомления ядра.
 */
export function diagramElementUrl(diagramId: string, elementId?: string | null): string {
  const base = `/d/${encodeURIComponent(diagramId)}`;
  const trimmed = elementId?.trim();
  return trimmed ? `${base}?element=${encodeURIComponent(trimmed)}` : base;
}

export function elementIdFromSearch(search: string): string | null {
  return new URLSearchParams(search).get('element')?.trim() || null;
}
