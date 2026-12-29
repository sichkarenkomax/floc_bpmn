// Геометрия дорожек: перемещение между собой и подписи ролей на холсте.

import { t } from './i18n';

export interface LaneGeometry {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  isHorizontal: boolean;
}

export interface LaneRole extends LaneGeometry {
  name: string;
}

export interface LaneBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LaneMoveUpdate {
  id: string;
  bounds: LaneBounds;
  dx: number;
  dy: number;
}

export interface LaneMovePlan {
  axis: 'x' | 'y';
  /** Какая дорожка встаёт на место верхней/левой (второй элемент пары). */
  updates: LaneMoveUpdate[];
  /** Новый визуальный порядок id дорожек. */
  order: string[];
}

export interface LaneSource {
  id: string;
  type?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  di?: { isHorizontal?: boolean };
  businessObject?: { name?: string };
}

export function isHorizontalLane(lane: {
  di?: { isHorizontal?: boolean };
  isHorizontal?: boolean;
}): boolean {
  if (typeof lane.isHorizontal === 'boolean') {
    return lane.isHorizontal;
  }
  return lane.di?.isHorizontal !== false;
}

/** Ширина полосы у края дорожки, где нажатие начинает перенос. */
export const LANE_DRAG_GRIP = 12;

/**
 * Точка у самого края дорожки (или на её подписи) — место для переноса.
 * В остальной части дорожки работает рамка выделения, как на полотне.
 */
export function isLaneGripPoint(
  lane: { x: number; y: number; width: number; height: number },
  isHorizontal: boolean,
  point: { x: number; y: number },
  depth = LANE_DRAG_GRIP,
): boolean {
  const insideX = point.x >= lane.x && point.x <= lane.x + lane.width;
  const insideY = point.y >= lane.y && point.y <= lane.y + lane.height;
  if (!insideX || !insideY) {
    return false;
  }
  if (isHorizontal) {
    return point.y - lane.y <= depth || lane.y + lane.height - point.y <= depth;
  }
  return point.x - lane.x <= depth || lane.x + lane.width - point.x <= depth;
}

type AncestorLike = { id?: string; parent?: AncestorLike };

/**
 * Лежит ли элемент на текущей плоскости холста: цепочка parent доходит до
 * корня. Внутри подпроцесса реестр по-прежнему хранит дорожки и пулы
 * родительской плоскости, и без этой проверки они рисовались поверх.
 */
export function belongsToRoot(
  element: AncestorLike | undefined,
  rootId: string | undefined,
): boolean {
  if (!rootId) {
    return true;
  }
  let node: AncestorLike | undefined = element;
  while (node) {
    if (node.id === rootId) {
      return true;
    }
    node = node.parent;
  }
  return false;
}

export function laneGeometry(lane: {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  di?: { isHorizontal?: boolean };
}): LaneGeometry {
  return {
    id: lane.id,
    x: lane.x,
    y: lane.y,
    width: lane.width,
    height: lane.height,
    isHorizontal: isHorizontalLane(lane),
  };
}

/** Визуальный порядок дорожек: сверху вниз или слева направо. */
export function sortLanes<T extends { x: number; y: number; isHorizontal: boolean }>(
  lanes: T[],
): T[] {
  return [...lanes].sort((a, b) => {
    if (a.isHorizontal !== b.isHorizontal) {
      return a.isHorizontal ? -1 : 1;
    }
    return a.isHorizontal ? a.y - b.y || a.x - b.x : a.x - b.x || a.y - b.y;
  });
}

/**
 * Меняет местами выбранную дорожку с соседней по визуальному порядку.
 * Размеры дорожек сохраняются, суммарная высота/ширина пула не меняется.
 * step = -1 — выше/левее, +1 — ниже/правее.
 */
export function planLaneMove(
  lanes: LaneGeometry[],
  laneId: string,
  step: -1 | 1,
): LaneMovePlan | null {
  const selected = lanes.find((lane) => lane.id === laneId);
  if (!selected) {
    return null;
  }
  const sameOrientation = lanes.filter((lane) => lane.isHorizontal === selected.isHorizontal);
  const ordered = sortLanes(sameOrientation);
  const index = ordered.findIndex((lane) => lane.id === laneId);
  const targetIndex = index + step;
  if (index === -1 || targetIndex < 0 || targetIndex >= ordered.length) {
    return null;
  }
  const first = ordered[Math.min(index, targetIndex)]!;
  const second = ordered[Math.max(index, targetIndex)]!;
  const horizontal = selected.isHorizontal;
  const firstNew: LaneBounds = {
    x: first.x,
    y: first.y,
    width: first.width,
    height: first.height,
  };
  const secondNew: LaneBounds = {
    x: second.x,
    y: second.y,
    width: second.width,
    height: second.height,
  };

  if (horizontal) {
    const gap = Math.max(0, second.y - (first.y + first.height));
    secondNew.y = first.y;
    firstNew.y = first.y + second.height + gap;
  } else {
    const gap = Math.max(0, second.x - (first.x + first.width));
    secondNew.x = first.x;
    firstNew.x = first.x + second.width + gap;
  }

  const updates: LaneMoveUpdate[] = [
    {
      id: second.id,
      bounds: secondNew,
      dx: secondNew.x - second.x,
      dy: secondNew.y - second.y,
    },
    {
      id: first.id,
      bounds: firstNew,
      dx: firstNew.x - first.x,
      dy: firstNew.y - first.y,
    },
  ];

  const nextByLane = new Map(
    lanes.map((lane) => [
      lane.id,
      lane.id === first.id
        ? { ...lane, ...firstNew }
        : lane.id === second.id
          ? { ...lane, ...secondNew }
          : lane,
    ]),
  );
  const order = sortLanes(
    lanes
      .map((lane) => nextByLane.get(lane.id)!)
      .filter((lane) => lane.isHorizontal === horizontal),
  ).map((lane) => lane.id);

  return {
    axis: horizontal ? 'y' : 'x',
    updates,
    order,
  };
}

/** Безопасный зазор между элементом и границей дорожки. */
export const LANE_SAFE_GAP = 10;

export interface LaneResizeMember {
  id: string;
  /** Ближайшая дорожка, в которой стоит элемент. */
  laneId: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LaneResizeMove {
  id: string;
  dx: number;
  dy: number;
}

/** Минимальная высота дорожки: меньше не даём соседу сжаться. */
export const LANE_MIN_SIZE = 60;

export interface LaneResizePlan {
  /** Новая рамка изменяемой дорожки (верх и левый край, если их не тянут). */
  lane: LaneBounds;
  /** Соседние дорожки, которые сдвигаются целиком. */
  laneMoves: { id: string; dx: number; dy: number }[];
  /** Соседняя дорожка сверху (её низ — верх изменяемой): меняет размер. */
  laneResizes: { id: string; bounds: LaneBounds }[];
  /** Элементы, которые едут вместе со своей дорожкой. */
  moves: LaneResizeMove[];
  /** Правая граница дорожек — она же правая граница пула. */
  poolRight: number;
}

/**
 * Границы пула по оставшимся дорожкам: подпись пула (левый край) стоит на
 * месте, а полоса пула совпадает с краями дорожек. Нужно после удаления
 * дорожки: bpmn-js растягивает соседей, но сам пул не трогает, и тогда между
 * краем пула и краем дорожки остаётся пустая полоса.
 */
export function planPoolFit(
  pool: LaneBounds,
  lanes: LaneGeometry[],
  isHorizontal: boolean,
): LaneBounds | null {
  if (lanes.length === 0) {
    return null;
  }
  const right = Math.max(...lanes.map((lane) => lane.x + lane.width));
  const bottom = Math.max(...lanes.map((lane) => lane.y + lane.height));
  // Верх (лево) пула: у горизонтального пула это верх первой дорожки, у
  // вертикального — исходный верх: дорожки сдвинуты вправо на подпись.
  const top = isHorizontal ? Math.min(...lanes.map((lane) => lane.y)) : pool.y;
  const next: LaneBounds = {
    x: Math.round(pool.x),
    y: Math.round(top),
    width: Math.round(right - pool.x),
    height: Math.round(bottom - top),
  };
  if (
    Math.abs(next.x - pool.x) < 0.5 &&
    Math.abs(next.y - pool.y) < 0.5 &&
    Math.abs(next.width - pool.width) < 0.5 &&
    Math.abs(next.height - pool.height) < 0.5
  ) {
    return null;
  }
  return next;
}

/**
 * План изменения размера дорожки без изменения размеров элементов: граница
 * останавливается у элемента (с зазором) и дальше не идёт, а соседние дорожки
 * вместе со своим содержимым уезжают вслед за границей. Тянуть можно за низ,
 * право и за верх: тогда низ стоит на месте, а размер меняет сосед сверху.
 */
export function planLaneResize(input: {
  lane: LaneGeometry;
  newBounds: LaneBounds;
  siblings: LaneGeometry[];
  members: LaneResizeMember[];
  gap?: number;
  minSize?: number;
}): LaneResizePlan {
  const gap = input.gap ?? LANE_SAFE_GAP;
  const minSize = input.minSize ?? LANE_MIN_SIZE;
  const lane = input.lane;
  const topMove = lane.isHorizontal && Math.abs(input.newBounds.y - lane.y) > 0.5;
  const currentRight = lane.x + lane.width;
  const currentBottom = lane.y + lane.height;
  const own = input.members.filter((member) => member.laneId === lane.id);
  // Правый край горизонтальной дорожки всегда совпадает с краем пула: тянуть
  // его — значит менять ширину пула и всех дорожек сразу.
  const stretchPool =
    lane.isHorizontal &&
    !topMove &&
    Math.abs(input.newBounds.x + input.newBounds.width - currentRight) > 0.5;

  // Дальняя граница, за которую нельзя зайти: там стоит элемент.
  const limitDown = (members: LaneResizeMember[], edge: number): number => {
    let limit = Infinity;
    for (const member of members) {
      if (member.y > edge + 0.5) {
        limit = Math.min(limit, member.y - gap);
      }
    }
    return limit;
  };
  const limitUp = (members: LaneResizeMember[], edge: number): number => {
    let limit = -Infinity;
    for (const member of members) {
      if (member.y + member.height < edge - 0.5) {
        limit = Math.max(limit, member.y + member.height + gap);
      }
    }
    return limit;
  };
  const limitRight = (members: LaneResizeMember[], edge: number): number => {
    let limit = Infinity;
    for (const member of members) {
      if (member.x > edge + 0.5) {
        limit = Math.min(limit, member.x - gap);
      }
    }
    return limit;
  };
  const limitLeft = (members: LaneResizeMember[], edge: number): number => {
    let limit = -Infinity;
    for (const member of members) {
      if (member.x + member.width < edge - 0.5) {
        limit = Math.max(limit, member.x + member.width + gap);
      }
    }
    return limit;
  };

  const laneResizes: { id: string; bounds: LaneBounds }[] = [];
  let laneBounds: LaneBounds;

  if (topMove) {
    const fixedBottom = currentBottom;
    const above = input.siblings
      .filter(
        (sibling) => sibling.id !== lane.id && Math.abs(sibling.y + sibling.height - lane.y) <= 2,
      )
      .sort((a, b) => a.y - b.y)[0];
    const aboveMembers = above ? input.members.filter((member) => member.laneId === above.id) : [];
    let top = input.newBounds.y;
    // Верх не заходит в элементы соседа сверху и не режет зазор своим.
    if (aboveMembers.length > 0) {
      const lowest = Math.max(...aboveMembers.map((member) => member.y + member.height));
      top = Math.max(top, lowest + gap);
    }
    if (own.length > 0) {
      const highest = Math.min(...own.map((member) => member.y));
      top = Math.min(top, highest - gap);
    }
    top = Math.min(top, fixedBottom - minSize);
    if (above) {
      top = Math.max(top, above.y + minSize);
      laneResizes.push({
        id: above.id,
        bounds: {
          x: above.x,
          y: above.y,
          width: above.width,
          height: top - above.y,
        },
      });
    }
    laneBounds = { x: lane.x, y: top, width: lane.width, height: fixedBottom - top };
  } else {
    const proposedRight = Math.max(lane.x + 1, input.newBounds.x + input.newBounds.width);
    const proposedBottom = Math.max(lane.y + 1, input.newBounds.y + input.newBounds.height);
    const edgeMembers = stretchPool ? input.members : own;
    const right =
      proposedRight > currentRight
        ? Math.max(currentRight, Math.min(proposedRight, limitRight(edgeMembers, currentRight)))
        : Math.min(currentRight, Math.max(proposedRight, limitLeft(edgeMembers, currentRight)));
    const bottom =
      proposedBottom > currentBottom
        ? Math.max(currentBottom, Math.min(proposedBottom, limitDown(own, currentBottom)))
        : Math.min(currentBottom, Math.max(proposedBottom, limitUp(own, currentBottom)));
    laneBounds = { x: lane.x, y: lane.y, width: right - lane.x, height: bottom - lane.y };
    if (stretchPool) {
      // Остальные дорожки тянем до той же правой границы.
      for (const sibling of input.siblings) {
        if (sibling.id === lane.id || sibling.isHorizontal !== lane.isHorizontal) {
          continue;
        }
        const width = Math.max(1, right - sibling.x);
        if (width !== sibling.width) {
          laneResizes.push({
            id: sibling.id,
            bounds: { x: sibling.x, y: sibling.y, width, height: sibling.height },
          });
        }
      }
    }
  }

  const dRight = laneBounds.x + laneBounds.width - currentRight;
  const dBottom = laneBounds.y + laneBounds.height - currentBottom;

  const laneMoves: { id: string; dx: number; dy: number }[] = [];
  for (const sibling of input.siblings) {
    if (sibling.id === lane.id) {
      continue;
    }
    const after = lane.isHorizontal
      ? sibling.y >= lane.y + lane.height - 1
      : sibling.x >= lane.x + lane.width - 1;
    if (after && (dRight !== 0 || dBottom !== 0)) {
      laneMoves.push({
        id: sibling.id,
        dx: lane.isHorizontal ? 0 : dRight,
        dy: lane.isHorizontal ? dBottom : 0,
      });
    }
  }

  // Элементы едут только вместе со своей дорожкой: граница их не толкает.
  const moves: LaneResizeMove[] = [];
  for (const member of input.members) {
    const laneMove = laneMoves.find((move) => move.id === member.laneId);
    if (laneMove && (laneMove.dx !== 0 || laneMove.dy !== 0)) {
      moves.push({ id: member.id, dx: laneMove.dx, dy: laneMove.dy });
    }
  }

  return {
    lane: laneBounds,
    laneMoves,
    laneResizes,
    moves,
    poolRight: laneBounds.x + laneBounds.width,
  };
}

/** Подписи ролей (дорожек) для липкой полосы у левого края холста. */
export function collectLaneRoles(elements: LaneSource[]): LaneRole[] {
  return sortLanes(
    elements
      .filter(
        (element) =>
          element.type === 'bpmn:Lane' &&
          typeof element.x === 'number' &&
          typeof element.y === 'number' &&
          typeof element.width === 'number' &&
          typeof element.height === 'number',
      )
      .map((element) => ({
        ...laneGeometry({
          id: element.id,
          x: element.x!,
          y: element.y!,
          width: element.width!,
          height: element.height!,
          di: element.di,
        }),
        name: element.businessObject?.name?.trim() || t('Без названия'),
      })),
  );
}
