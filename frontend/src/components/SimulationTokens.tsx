import { useEffect, useRef, useState } from 'react';

import type { SimulationStep } from '../lib/api';
import {
  completedTokenIds,
  latestTokenSteps,
  pointAlong,
  tokenRoute,
  type TokenPoint,
} from '../lib/simulation-token';

/** Длительность перехода токена к следующему шагу, мс (делится на скорость). */
const TRAVEL_MS = 520;

interface Travel {
  token: number;
  from: TokenPoint;
  to: TokenPoint;
  path: TokenPoint[] | null;
}

function interpolate(from: TokenPoint, to: TokenPoint, progress: number): TokenPoint {
  return {
    x: from.x + (to.x - from.x) * progress,
    y: from.y + (to.y - from.y) * progress,
  };
}

function easeInOut(progress: number): number {
  return progress < 0.5 ? 2 * progress * progress : 1 - (-2 * progress + 2) ** 2 / 2;
}

/**
 * Токены поверх холста: каждый токен — кружок с номером, который едет по
 * ломаной своего входящего потока к текущему шагу. Точки приходят уже в
 * пикселях относительно холста (сняты с графики фигур), поэтому токен не
 * зависит от viewBox, зума, панорамы и порядка отрисовки.
 */
export function SimulationTokens({
  steps,
  index,
  speed,
  nodes,
  flows,
  runId,
}: {
  steps: SimulationStep[];
  index: number;
  speed: number;
  nodes: Record<string, TokenPoint>;
  flows: Record<string, TokenPoint[]>;
  /** Меняется только у нового прогона: выбор ветки продолжает текущий. */
  runId: number;
}) {
  const [positions, setPositions] = useState<Record<number, TokenPoint>>({});
  const positionsRef = useRef<Record<number, TokenPoint>>({});
  const previousStepRef = useRef<{ steps: SimulationStep[]; index: number } | null>(null);

  // Новый прогон — токены появляются заново, без прыжка со старого места.
  // Пересчёт после выбора ветки приходит с тем же runId: токен остаётся на шаге.
  useEffect(() => {
    positionsRef.current = {};
    previousStepRef.current = null;
    setPositions({});
  }, [runId]);

  useEffect(() => {
    const targets = latestTokenSteps(steps, index);
    if (targets.length === 0) {
      return;
    }

    // При панораме/зуме меняются только координаты nodes/flows, а шаг остаётся
    // тем же. В этом случае нельзя анимировать от старой позиции: токен бы
    // «прилипал» к экрану и догонял схему. Смена шага — наоборот, анимируется.
    const previousStep = previousStepRef.current;
    const geometryOnly = previousStep?.steps === steps && previousStep.index === index;
    const hasPositions = Object.keys(positionsRef.current).length > 0;
    previousStepRef.current = { steps, index };

    const duration = TRAVEL_MS / Math.max(speed, 0.25);
    const resting: Record<number, TokenPoint> = {};
    const travels: Travel[] = [];

    for (const step of targets) {
      const to = nodes[step.node_id];
      if (!to) {
        continue;
      }
      const flowPath = step.flow_id ? (flows[step.flow_id] ?? null) : null;
      if (geometryOnly && hasPositions) {
        resting[step.token] = to;
        continue;
      }
      const previous = positionsRef.current[step.token];
      const from = previous ?? flowPath?.[0] ?? to;
      if (Math.hypot(from.x - to.x, from.y - to.y) < 0.5) {
        resting[step.token] = to;
        continue;
      }
      // Ломаная потока начинается и кончается на границах фигур, поэтому
      // добавляем центры: токен должен приехать в элемент, а не в стрелку.
      // Назад по потоку не едем: путь начинается у следующего элемента и увёл бы
      // токен через начало потока, мимо цели.
      const route = tokenRoute(from, to, flowPath);
      travels.push({ token: step.token, from, to, path: route });
    }

    if (travels.length === 0 || (geometryOnly && hasPositions)) {
      positionsRef.current = resting;
      setPositions(resting);
      return;
    }

    let frame = 0;
    let startedAt: number | null = null;
    const tick = (now: number) => {
      startedAt ??= now;
      const progress = Math.min(1, (now - startedAt) / duration);
      const eased = easeInOut(progress);
      const framePositions: Record<number, TokenPoint> = { ...resting };
      for (const travel of travels) {
        framePositions[travel.token] =
          travel.path && travel.path.length > 1
            ? (pointAlong(travel.path, eased) ?? travel.to)
            : interpolate(travel.from, travel.to, eased);
      }
      positionsRef.current = framePositions;
      setPositions(framePositions);
      if (progress < 1) {
        frame = window.requestAnimationFrame(tick);
      }
    };
    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, [steps, index, speed, nodes, flows]);

  const tokens = Object.entries(positions);
  if (tokens.length === 0) {
    return null;
  }
  const completed = completedTokenIds(steps, index);

  return (
    <div className="sim-tokens" aria-hidden="true" data-testid="sim-tokens">
      {tokens.map(([token, point]) => (
        <span
          key={token}
          className={`sim-token${completed.has(Number(token)) ? ' sim-token--completed' : ''}`}
          data-token={token}
          data-completed={completed.has(Number(token)) ? 'true' : undefined}
          style={{ transform: `translate3d(${point.x}px, ${point.y}px, 0)` }}
        >
          <span className="sim-token__dot">{token}</span>
        </span>
      ))}
    </div>
  );
}
