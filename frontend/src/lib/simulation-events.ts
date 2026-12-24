import { t } from './i18n';
import type { SimulationEvents } from './api';

export interface ParsedEvents {
  events: SimulationEvents;
  error: string | null;
}

const ID_RE = /^[A-Za-z_][\w.-]*$/;
const WAIT_RE = /^\d+$/;

/**
 * События симуляции задаются по строке на запись:
 * `id = да`, `id = нет` или `id = <миллисекунды ожидания>`.
 */
export function parseSimulationEvents(text: string): ParsedEvents {
  const events: SimulationEvents = {};
  const lines = text.split(/\r?\n/);
  for (const [offset, line] of lines.entries()) {
    const entry = line.trim();
    if (entry === '' || entry.startsWith('#')) {
      continue;
    }
    const separator = entry.indexOf('=');
    if (separator === -1) {
      return {
        events,
        error: t('Строка {0}: ожидается «id события = да | нет | задержка в мс»', {
          0: offset + 1,
        }),
      };
    }
    const id = entry.slice(0, separator).trim();
    if (!ID_RE.test(id)) {
      return {
        events,
        error: t('Строка {0}: id события «{1}» задан неверно', { 0: offset + 1, 1: id }),
      };
    }
    const value = entry
      .slice(separator + 1)
      .trim()
      .toLowerCase();
    if (value === '') {
      return {
        events,
        error: t('Строка {0}: у события «{1}» нет значения', { 0: offset + 1, 1: id }),
      };
    }
    if (value === 'да' || value === 'yes' || value === 'true') {
      events[id] = { occurred: true, wait_ms: null };
    } else if (value === 'нет' || value === 'no' || value === 'false') {
      events[id] = { occurred: false, wait_ms: null };
    } else if (WAIT_RE.test(value)) {
      events[id] = { occurred: true, wait_ms: Number(value) };
    } else {
      return {
        events,
        error: t('Строка {0}: укажите «да», «нет» или задержку в миллисекундах', {
          0: offset + 1,
        }),
      };
    }
  }
  return { events, error: null };
}
