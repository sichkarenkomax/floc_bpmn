/** Присутствие и курсоры на диаграмме (4.3). */

import { API_BASE } from './api';

export interface PresenceParticipant {
  connection_id: string;
  user_id: string;
  name: string;
  color: string;
  avatar?: string | null;
}

export interface PresenceCursor {
  connection_id: string;
  user_id: string;
  name: string;
  color: string;
  x: number;
  y: number;
}

export type PresenceMessage =
  | { type: 'presence'; participants: PresenceParticipant[]; self?: string }
  | { type: 'join'; participant: PresenceParticipant }
  | { type: 'leave'; connection_id: string }
  | ({ type: 'cursor' } & PresenceCursor);

/** Инициалы для аватара: не больше двух букв. */
export function participantInitials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() ?? '')
    .join('');
}

function isParticipant(value: unknown): value is PresenceParticipant {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const item = value as Record<string, unknown>;
  return (
    typeof item['connection_id'] === 'string' &&
    typeof item['user_id'] === 'string' &&
    typeof item['name'] === 'string' &&
    typeof item['color'] === 'string'
  );
}

/**
 * Разбирает сообщение сокета. Неизвестное или битое сообщение — `null`:
 * сервер может добавить новый тип раньше, чем его поймёт старый клиент.
 */
export function parsePresenceMessage(raw: unknown): PresenceMessage | null {
  if (typeof raw !== 'string') {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return null;
  }
  const message = parsed as Record<string, unknown>;
  switch (message['type']) {
    case 'presence': {
      const participants = Array.isArray(message['participants'])
        ? message['participants'].filter(isParticipant)
        : [];
      const self = typeof message['self'] === 'string' ? message['self'] : undefined;
      return { type: 'presence', participants, self };
    }
    case 'join':
      return isParticipant(message['participant'])
        ? { type: 'join', participant: message['participant'] }
        : null;
    case 'leave':
      return typeof message['connection_id'] === 'string'
        ? { type: 'leave', connection_id: message['connection_id'] }
        : null;
    case 'cursor': {
      const x = message['x'];
      const y = message['y'];
      if (
        !isParticipant(message) ||
        typeof x !== 'number' ||
        typeof y !== 'number' ||
        !Number.isFinite(x) ||
        !Number.isFinite(y)
      ) {
        return null;
      }
      return {
        type: 'cursor',
        connection_id: message['connection_id'],
        user_id: message['user_id'],
        name: message['name'],
        color: message['color'],
        x,
        y,
      };
    }
    default:
      return null;
  }
}

/** Адрес сокета присутствия; токен — в query, заголовок WebSocket не умеет. */
export function presenceSocketUrl(
  diagramId: string,
  token: string | null,
  base: string = API_BASE,
  location: { protocol: string; host: string } = window.location,
): string {
  const origin = base.startsWith('http') ? new URL(base) : null;
  const secure = origin ? origin.protocol === 'https:' : location.protocol === 'https:';
  const protocol = secure ? 'wss:' : 'ws:';
  const prefix = origin ? origin.pathname.replace(/\/$/, '') : base.replace(/\/$/, '');
  const host = origin ? origin.host : location.host;
  const query = token ? `?token=${encodeURIComponent(token)}` : '';
  return `${protocol}//${host}${prefix}/diagrams/${diagramId}/presence${query}`;
}

export interface Viewbox {
  x: number;
  y: number;
  scale: number;
}

export interface Point {
  x: number;
  y: number;
}

/** Координаты холста (диаграммы) из координат окна. */
export function diagramPointFromClient(
  point: Point,
  rect: { left: number; top: number },
  viewbox: Viewbox,
): Point {
  const scale = viewbox.scale || 1;
  return {
    x: viewbox.x + (point.x - rect.left) / scale,
    y: viewbox.y + (point.y - rect.top) / scale,
  };
}

/** Экранная позиция курсора внутри `.canvas` для наложения. */
export function overlayPointFromDiagram(point: Point, viewbox: Viewbox): Point {
  const scale = viewbox.scale || 1;
  return {
    x: (point.x - viewbox.x) * scale,
    y: (point.y - viewbox.y) * scale,
  };
}

/** Сколько миллисекунд курсор считается «живым» без новых движений. */
export const CURSOR_TTL_MS = 5_000;
