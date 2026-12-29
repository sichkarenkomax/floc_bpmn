import { describe, expect, it } from 'vitest';

import {
  belongsToRoot,
  isHorizontalLane,
  isLaneGripPoint,
  planLaneMove,
  planLaneResize,
  planPoolFit,
  type LaneGeometry,
} from './lane-layout';

const lane = (
  id: string,
  y: number,
  height = 120,
  extra: Partial<LaneGeometry> = {},
): LaneGeometry => ({
  id,
  x: 190,
  y,
  width: 670,
  height,
  isHorizontal: true,
  ...extra,
});

describe('перемещение дорожек', () => {
  it('меняет верхнюю и нижнюю дорожки местами с учётом разной высоты', () => {
    const plan = planLaneMove([lane('A', 60, 120), lane('B', 180, 200)], 'A', 1);

    expect(plan).not.toBeNull();
    expect(plan!.updates).toEqual([
      { id: 'B', bounds: { x: 190, y: 60, width: 670, height: 200 }, dx: 0, dy: -120 },
      { id: 'A', bounds: { x: 190, y: 260, width: 670, height: 120 }, dx: 0, dy: 200 },
    ]);
    expect(plan!.order).toEqual(['B', 'A']);
  });

  it('не двигает первую дорожку вверх и последнюю вниз', () => {
    const lanes = [lane('A', 60), lane('B', 180)];
    expect(planLaneMove(lanes, 'A', -1)).toBeNull();
    expect(planLaneMove(lanes, 'B', 1)).toBeNull();
  });

  it('переставляет вертикальные дорожки слева направо', () => {
    const left = lane('L', 60, 120, { x: 100, width: 100, isHorizontal: false });
    const right = lane('R', 60, 120, { x: 200, width: 160, isHorizontal: false });
    const plan = planLaneMove([left, right], 'R', -1);

    expect(plan).not.toBeNull();
    expect(plan!.axis).toBe('x');
    expect(plan!.updates[0]!.bounds.x).toBe(100);
    expect(plan!.updates[1]!.bounds.x).toBe(260);
    expect(plan!.order).toEqual(['R', 'L']);
  });

  it('по умолчанию считает дорожку горизонтальной', () => {
    expect(isHorizontalLane({})).toBe(true);
    expect(isHorizontalLane({ di: { isHorizontal: false } })).toBe(false);
  });
});

describe('изменение размера дорожки', () => {
  const member = (id: string, laneId: string, x: number, y: number, height = 80) => ({
    id,
    laneId,
    x,
    y,
    width: 100,
    height,
  });

  it('не двигает элементы: низ останавливается у элемента', () => {
    const plan = planLaneResize({
      lane: lane('A', 60, 120),
      newBounds: { x: 190, y: 60, width: 670, height: 90 },
      siblings: [lane('A', 60, 120), lane('B', 180, 120)],
      members: [member('t1', 'A', 220, 100, 40)],
    });

    // Элемент кончается на 140, зазор 10: ниже 150 граница не идёт.
    expect(plan.lane).toEqual({ x: 190, y: 60, width: 670, height: 90 });
    expect(plan.moves).toEqual([]);
  });

  it('при сильном сжатии граница встаёт у элемента', () => {
    const plan = planLaneResize({
      lane: lane('A', 60, 120),
      newBounds: { x: 190, y: 60, width: 670, height: 60 },
      siblings: [lane('A', 60, 120), lane('B', 180, 120)],
      members: [member('t1', 'A', 220, 100, 40)],
    });

    expect(plan.lane.height).toBe(90);
    expect(plan.moves).toEqual([]);
  });

  it('переносит соседнюю дорожку и её элементы вместе с границей', () => {
    const plan = planLaneResize({
      lane: lane('A', 60, 120),
      newBounds: { x: 190, y: 60, width: 670, height: 170 },
      siblings: [lane('A', 60, 120), lane('B', 180, 120)],
      members: [member('t1', 'B', 220, 200)],
    });

    expect(plan.laneMoves).toEqual([{ id: 'B', dx: 0, dy: 50 }]);
    expect(plan.moves).toEqual([{ id: 't1', dx: 0, dy: 50 }]);
  });

  it('не даёт дорожке стать уже зазора', () => {
    const plan = planLaneResize({
      lane: lane('A', 60, 120),
      newBounds: { x: 190, y: 60, width: 670, height: -40 },
      siblings: [lane('A', 60, 120)],
      members: [],
    });

    expect(plan.lane.height).toBe(1);
  });

  it('тянет верхнюю границу вверх: дорожка растёт, сосед сверху сжимается', () => {
    const plan = planLaneResize({
      lane: lane('B', 180, 120),
      newBounds: { x: 190, y: 150, width: 670, height: 150 },
      siblings: [lane('A', 60, 120), lane('B', 180, 120)],
      members: [member('t1', 'B', 220, 200, 40)],
    });

    expect(plan.lane).toEqual({ x: 190, y: 150, width: 670, height: 150 });
    expect(plan.laneResizes).toEqual([
      { id: 'A', bounds: { x: 190, y: 60, width: 670, height: 90 } },
    ]);
    // Низ стоит на месте, свои элементы не двигаются.
    expect(plan.moves).toEqual([]);
  });

  it('тянет верхнюю границу вниз: верх останавливается у своего элемента', () => {
    const plan = planLaneResize({
      lane: lane('B', 180, 120),
      newBounds: { x: 190, y: 230, width: 670, height: 70 },
      siblings: [lane('A', 60, 120), lane('B', 180, 120)],
      members: [member('t1', 'B', 220, 190, 40)],
    });

    // Верх элемента 190, зазор 10: ниже 180 верх не идёт.
    expect(plan.lane.y).toBe(180);
    expect(plan.lane.height).toBe(120);
    expect(plan.moves).toEqual([]);
  });

  it('не сжимает соседа сверху меньше минимальной высоты', () => {
    const plan = planLaneResize({
      lane: lane('B', 180, 120),
      newBounds: { x: 190, y: 100, width: 670, height: 200 },
      siblings: [lane('A', 60, 120), lane('B', 180, 120)],
      members: [],
      minSize: 60,
    });

    // Верх выше, чем позволяет минимальная высота соседа: 60 + 60 = 120.
    expect(plan.lane.y).toBe(120);
    expect(plan.laneResizes[0]!.bounds.height).toBe(60);
  });

  it('верхняя граница не заходит в элементы соседа сверху', () => {
    const plan = planLaneResize({
      lane: lane('B', 180, 120),
      newBounds: { x: 190, y: 190, width: 670, height: 120 },
      siblings: [lane('A', 60, 120), lane('B', 180, 120)],
      members: [member('a1', 'A', 220, 150, 40)],
    });

    // Низ элемента соседа 190, зазор 10: ниже 200 верх не идёт.
    expect(plan.lane.y).toBe(200);
    expect(plan.moves).toEqual([]);
  });

  it('правый край дорожки тянет все дорожки и пул', () => {
    const plan = planLaneResize({
      lane: lane('A', 60, 120),
      newBounds: { x: 190, y: 60, width: 720, height: 120 },
      siblings: [lane('A', 60, 120), lane('B', 180, 120)],
      members: [],
    });

    expect(plan.lane).toEqual({ x: 190, y: 60, width: 720, height: 120 });
    expect(plan.laneResizes).toEqual([
      { id: 'B', bounds: { x: 190, y: 180, width: 720, height: 120 } },
    ]);
    expect(plan.poolRight).toBe(910);
    expect(plan.moves).toEqual([]);
  });

  it('при сжатии пула граница встаёт у элементов любой дорожки', () => {
    const plan = planLaneResize({
      lane: lane('A', 60, 120),
      newBounds: { x: 190, y: 60, width: 600, height: 120 },
      siblings: [lane('A', 60, 120), lane('B', 180, 120)],
      members: [member('t1', 'B', 700, 200)],
    });

    // Элемент кончается на 800, зазор 10: правый край не левее 810.
    expect(plan.poolRight).toBe(810);
    expect(plan.lane.width).toBe(620);
    expect(plan.moves).toEqual([]);
  });
});

describe('подгонка пула под дорожки', () => {
  it('сжимает пул до суммы оставшихся дорожек', () => {
    const fit = planPoolFit(
      { x: 160, y: 60, width: 600, height: 340 },
      [lane('A', 80, 150, { width: 570 }), lane('B', 230, 150, { width: 570 })],
      true,
    );

    expect(fit).toEqual({ x: 160, y: 80, width: 600, height: 300 });
  });

  it('ничего не меняет, когда пул уже совпадает с дорожками', () => {
    const fit = planPoolFit(
      { x: 160, y: 80, width: 600, height: 300 },
      [lane('A', 80, 150, { width: 570 }), lane('B', 230, 150, { width: 570 })],
      true,
    );

    expect(fit).toBeNull();
  });

  it('сдвигает верх пула к первой дорожке', () => {
    const fit = planPoolFit(
      { x: 160, y: 40, width: 600, height: 340 },
      [lane('A', 80, 150, { width: 570 }), lane('B', 230, 150, { width: 570 })],
      true,
    );

    expect(fit).toEqual({ x: 160, y: 80, width: 600, height: 300 });
  });

  it('для вертикального пула сжимает ширину по последней дорожке', () => {
    const fit = planPoolFit(
      { x: 160, y: 80, width: 400, height: 600 },
      [
        lane('A', 110, 570, { x: 160, width: 180, isHorizontal: false }),
        lane('B', 110, 570, { x: 340, width: 180, isHorizontal: false }),
      ],
      false,
    );

    expect(fit).toEqual({ x: 160, y: 80, width: 360, height: 600 });
  });
});

describe('край дорожки для переноса', () => {
  const horizontal = { x: 190, y: 100, width: 670, height: 120 };
  const vertical = { x: 100, y: 190, width: 120, height: 670 };

  it('горизонтальная дорожка тянется за верхний и нижний край', () => {
    expect(isLaneGripPoint(horizontal, true, { x: 400, y: 104 })).toBe(true);
    expect(isLaneGripPoint(horizontal, true, { x: 400, y: 216 })).toBe(true);
  });

  it('середина горизонтальной дорожки оставлена для рамки выделения', () => {
    expect(isLaneGripPoint(horizontal, true, { x: 400, y: 160 })).toBe(false);
    expect(isLaneGripPoint(horizontal, true, { x: 400, y: 100 + 120 / 2 - 20 })).toBe(false);
  });

  it('вертикальная дорожка тянется за левый и правый край', () => {
    expect(isLaneGripPoint(vertical, false, { x: 104, y: 400 })).toBe(true);
    expect(isLaneGripPoint(vertical, false, { x: 216, y: 400 })).toBe(true);
    expect(isLaneGripPoint(vertical, false, { x: 160, y: 400 })).toBe(false);
  });

  it('точка вне дорожки не считается краем', () => {
    expect(isLaneGripPoint(horizontal, true, { x: 400, y: 98 })).toBe(false);
    expect(isLaneGripPoint(horizontal, true, { x: 100, y: 104 })).toBe(false);
  });
});

describe('элементы текущей плоскости', () => {
  const root = { id: 'SP_plane' };
  const lane = { id: 'Lane_1', parent: root };
  const task = { id: 'Task_1', parent: lane };
  const parentLane = { id: 'Lane_parent', parent: { id: 'Plane_main' } };

  it('элемент и его дети принадлежат корню', () => {
    expect(belongsToRoot(root, root.id)).toBe(true);
    expect(belongsToRoot(lane, root.id)).toBe(true);
    expect(belongsToRoot(task, root.id)).toBe(true);
  });

  it('элементы соседней плоскости не принадлежат корню', () => {
    expect(belongsToRoot(parentLane, root.id)).toBe(false);
    expect(
      belongsToRoot(
        { id: 'Lane_main', parent: { id: 'P_1', parent: { id: 'Plane_main' } } },
        root.id,
      ),
    ).toBe(false);
  });

  it('без корня пропускает всё', () => {
    expect(belongsToRoot(parentLane, undefined)).toBe(true);
    expect(belongsToRoot(undefined, 'SP_plane')).toBe(false);
  });
});
