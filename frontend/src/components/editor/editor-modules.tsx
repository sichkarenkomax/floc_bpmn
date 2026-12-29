import BpmnLayouter, {
  type BpmnLayoutConnectionHints,
} from 'bpmn-js/lib/features/modeling/BpmnLayouter';
import RuleProvider from 'diagram-js/lib/features/rules/RuleProvider';
import {
  DATA_OBJECT_REFERENCE_OUTLINE_PATH,
  DATA_OBJECT_REFERENCE_STANDARD_SIZE,
  DATA_STORE_REFERENCE_OUTLINE_PATH,
  DATA_STORE_REFERENCE_STANDARD_SIZE,
} from 'bpmn-js/lib/features/outline/OutlineUtil';
import { is } from 'bpmn-js/lib/util/ModelUtil';
import type Modeler from 'bpmn-js/lib/Modeler';

import { orthogonalAssociationWaypoints } from '../../lib/association-route';
import {
  DEFAULT_COMPACT_BOUNDARY_EVENTS,
  DEFAULT_RESIZE_OTHERS,
  DEFAULT_RESIZE_TASKS,
} from '../../lib/diagram-settings';
import { isAnnotationNote } from '../../lib/annotation-markdown';
import { isElementLocked } from '../../lib/lock';
import {
  isHorizontalLane,
  laneGeometry,
  planLaneMove,
  planLaneResize,
  planPoolFit,
  type LaneResizeMember,
  type LaneResizePlan,
} from '../../lib/lane-layout';
import { proportionalAnchor, type Bounds, type Point } from '../../lib/resize-anchors';
import type { StagePool, StageResizeResult } from '../../lib/stages';
import { readExtendedStyle } from '../../lib/style-extra';
import type { ReplaceEntry } from '../ReplaceMenu';
import type {
  CanvasLike,
  DiagramElement,
  ElementRegistryLike,
  ModelingLike,
  SelectionLike,
} from './editor-types';
import { t } from '../../lib/i18n';

export interface LockEventBus {
  on: (
    event: string,
    priority: number,
    handler: (event: { context?: { shapes?: DiagramElement[] } }) => boolean | undefined,
  ) => void;
}

/** Правило движения: закреплённый элемент не сдвигается мышью. */
export class LockRulesProvider {
  static $inject = ['eventBus'];

  constructor(eventBus: LockEventBus) {
    // bpmn-js спрашивает правила через commandStack, поэтому запрет нужен
    // именно на событии `canExecute`, а не на самом `elements.move`.
    eventBus.on('commandStack.elements.move.canExecute', 1500, (event) => {
      if ((event.context?.shapes ?? []).some((shape) => isElementLocked(shape.di))) {
        return false;
      }
      return undefined;
    });
  }
}

export interface DiProperties {
  get: (name: string) => unknown;
  set: (name: string, value: unknown) => void;
}

export interface BulkPropertiesItem {
  element: DiagramElement;
  moddleElement: DiProperties;
  properties: Record<string, unknown>;
}

export interface BulkPropertiesContext {
  items: BulkPropertiesItem[];
  previous?: Record<string, unknown>[];
}

/**
 * Одна команда на изменение свойств сразу нескольких DI-элементов
 * (сейчас — массовое закрепление). В снимок для undo попадают все ключи
 * из `properties`, а не только `locked`: команда останется корректной,
 * если набор свойств расширят.
 */
export class ModdlePropertiesHandler {
  execute(context: BulkPropertiesContext): DiagramElement[] {
    context.previous = context.items.map((item) => {
      const snapshot: Record<string, unknown> = {};
      for (const key of Object.keys(item.properties)) {
        snapshot[key] = item.moddleElement.get(key);
      }
      return snapshot;
    });
    for (const item of context.items) {
      for (const [key, value] of Object.entries(item.properties)) {
        item.moddleElement.set(key, value);
      }
    }
    return context.items.map((item) => item.element);
  }

  revert(context: BulkPropertiesContext): DiagramElement[] {
    context.items.forEach((item, index) => {
      for (const [key, value] of Object.entries(context.previous?.[index] ?? {})) {
        item.moddleElement.set(key, value);
      }
    });
    return context.items.map((item) => item.element);
  }
}

export class BulkPropertiesProvider {
  static $inject = ['commandStack'];

  constructor(commandStack: CommandStackLike) {
    commandStack.registerHandler('elements.updateModdleProperties', ModdlePropertiesHandler);
  }
}

export const lockModule = {
  __init__: ['lockRules', 'bulkProperties'],
  lockRules: ['type', LockRulesProvider],
  bulkProperties: ['type', BulkPropertiesProvider],
};

export function shapeBounds(element: DiagramElement | undefined): Bounds | undefined {
  if (!element?.x && !element?.y && !element?.width && !element?.height) {
    return undefined;
  }
  const x = element.x ?? 0;
  const y = element.y ?? 0;
  const width = element.width ?? 0;
  const height = element.height ?? 0;
  if (width <= 0 || height <= 0) {
    return undefined;
  }
  return { x, y, width, height };
}

export interface LayoutPoint {
  x: number;
  y: number;
}

/** Связи-ассоциации идут по сторонам фигур и ортогонально, как потоки. */
export class OrthogonalAssociationLayouter extends BpmnLayouter {
  override layoutConnection(
    connection: never,
    hints: BpmnLayoutConnectionHints = {},
  ): LayoutPoint[] {
    if (is(connection, 'bpmn:Association') || is(connection, 'bpmn:DataAssociation')) {
      const association = connection as unknown as DiagramElement;
      const source = (hints.source as unknown as DiagramElement | undefined) ?? association.source;
      const target = (hints.target as unknown as DiagramElement | undefined) ?? association.target;
      const sourceBounds = shapeBounds(source);
      const targetBounds = shapeBounds(target);
      if (sourceBounds && targetBounds) {
        return orthogonalAssociationWaypoints(sourceBounds, targetBounds);
      }
    }
    return super.layoutConnection(connection, hints as never);
  }
}

export const ALIGN_LINES = {
  left: [
    [2, 14],
    [2, 10],
    [2, 14],
    [2, 8],
  ],
  center: [
    [1, 15],
    [4, 12],
    [1, 15],
    [3, 13],
  ],
  right: [
    [2, 14],
    [6, 14],
    [2, 14],
    [8, 14],
  ],
} as const;

/** Стандартные значки выравнивания текста (три строки у края/по центру). */
export function AlignIcon({ align }: { align: 'left' | 'center' | 'right' }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      {ALIGN_LINES[align].map(([x1, x2], index) => (
        <line
          key={index}
          x1={x1}
          x2={x2}
          y1={2.5 + index * 3.5}
          y2={2.5 + index * 3.5}
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
      ))}
    </svg>
  );
}

/** Стандартные габариты элемента — для сброса размера из ПКМ. */
export function defaultShapeSize(
  element: DiagramElement | null | undefined,
): { width: number; height: number } | null {
  const type = element?.type ?? '';
  if (
    !element ||
    type === 'label' ||
    type === 'bpmn:Participant' ||
    type === 'bpmn:Lane' ||
    type === 'bpmn:Group'
  ) {
    return null;
  }
  if (type === 'bpmn:DataObjectReference') {
    return {
      width: DATA_OBJECT_REFERENCE_STANDARD_SIZE.width,
      height: DATA_OBJECT_REFERENCE_STANDARD_SIZE.height,
    };
  }
  if (type === 'bpmn:DataStoreReference') {
    return {
      width: DATA_STORE_REFERENCE_STANDARD_SIZE.width,
      height: DATA_STORE_REFERENCE_STANDARD_SIZE.height,
    };
  }
  if (type.endsWith('Gateway')) {
    return { width: 50, height: 50 };
  }
  if (type.endsWith('Event')) {
    const size = type === 'bpmn:BoundaryEvent' && boundaryEventSettings.compact ? 18 : 36;
    return { width: size, height: size };
  }
  if (type === 'bpmn:TextAnnotation') {
    return { width: 100, height: 30 };
  }
  return { width: 100, height: 80 };
}

/** Центр события на правой границе активности. */
export function boundaryEventPosition(host: DiagramElement): { x: number; y: number } {
  return {
    x: (host.x ?? 0) + (host.width ?? 100),
    y: (host.y ?? 0) + (host.height ?? 80) / 2,
  };
}

/** Любое событие BPMN: стартовое, промежуточное, граничное, финиш. */
export function isEventElement(element: DiagramElement | null | undefined): boolean {
  return (element?.type ?? '').endsWith('Event');
}

/** События и шлюзы рисуются кругом/ромбом: держим их рамку квадратной. */
export function keepsSquareFrame(element: DiagramElement | null | undefined): boolean {
  const type = element?.type ?? '';
  return type.endsWith('Event') || type.endsWith('Gateway');
}

/** Квадратная рамка с якорем на стороне, противоположной перетаскиваемой. */
export function squareResizeBounds(
  old: { x: number; y: number; width: number; height: number },
  next: { x: number; y: number; width: number; height: number },
  direction: string,
): { x: number; y: number; width: number; height: number } {
  const size =
    direction.includes('e') || direction.includes('w')
      ? next.width
      : direction.includes('n') || direction.includes('s')
        ? next.height
        : Math.max(next.width, next.height);
  const centerX = old.x + old.width / 2;
  const centerY = old.y + old.height / 2;
  const x = direction.includes('w')
    ? old.x + old.width - size
    : direction.includes('e')
      ? old.x
      : centerX - size / 2;
  const y = direction.includes('n')
    ? old.y + old.height - size
    : direction.includes('s')
      ? old.y
      : centerY - size / 2;
  return { x, y, width: size, height: size };
}

/** Сырые рамки последнего превью: CommandStack копирует только свои поля. */
export const resizeRawBounds = new Map<
  string,
  { x: number; y: number; width: number; height: number }
>();

/**
 * Сдвигает рамку так, чтобы при повороте вокруг нового центра её
 * неподвижная сторона осталась на месте в осях холста.
 */
export function compensateRotatedBounds(
  shape: DiagramElement,
  bounds: { x: number; y: number; width: number; height: number },
  angle: number,
): void {
  if (
    typeof shape.x !== 'number' ||
    typeof shape.y !== 'number' ||
    typeof shape.width !== 'number' ||
    typeof shape.height !== 'number'
  ) {
    return;
  }
  const radians = (angle * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const shiftX = bounds.x + bounds.width / 2 - (shape.x + shape.width / 2);
  const shiftY = bounds.y + bounds.height / 2 - (shape.y + shape.height / 2);
  bounds.x += shiftX * cos - shiftY * sin - shiftX;
  bounds.y += shiftX * sin + shiftY * cos - shiftY;
}

/** Поворот контура подписи/аннотации; при angle=0 возвращает штатный вид. */
export function syncRotatedOutline(
  element: DiagramElement | null | undefined,
  gfx: SVGGElement | undefined,
): void {
  if (!element) {
    return;
  }
  const rotatesFrame =
    element.type === 'label' || element.businessObject?.$type === 'bpmn:TextAnnotation';
  if (!rotatesFrame) {
    return;
  }
  const outline = gfx?.querySelector<SVGGElement>('.djs-outline');
  if (!outline) {
    return;
  }
  const angle = rotatedFrameAngle(element);
  outline.style.transformBox = angle ? 'fill-box' : '';
  outline.style.transformOrigin = angle ? 'center' : '';
  outline.style.transform = angle ? `rotate(${angle}deg)` : '';
}

/** Угол поворота фрейма подписи/аннотации; 0 — фрейм не повёрнут. */
export function rotatedFrameAngle(element: DiagramElement | null | undefined): number {
  if (!element) {
    return 0;
  }
  const rotatesFrame =
    element.businessObject.$type === 'bpmn:TextAnnotation' || element.type === 'label';
  if (!rotatesFrame) {
    return 0;
  }
  const carrier = element.type === 'label' ? element.labelTarget?.di : element.di;
  const direction = readExtendedStyle(carrier).textDirection;
  return direction === 'vertical' ? 90 : direction === 'rotate' ? -90 : 0;
}

/**
 * Ручки bpmn-js расставляет по неразвёрнутой рамке элемента, а повёрнутый
 * фрейм живёт только в SVG. Разворачиваем группы ручек вокруг центра, чтобы
 * они стояли на углах видимой рамки, а сами квадратики держим прямыми.
 */
export function syncRotatedResizers(
  element: DiagramElement | null | undefined,
  layer: SVGGElement | null | undefined,
): void {
  if (!layer) {
    return;
  }
  const angle = rotatedFrameAngle(element);
  const centerX =
    typeof element?.x === 'number' && typeof element.width === 'number'
      ? element.x + element.width / 2
      : null;
  const centerY =
    typeof element?.y === 'number' && typeof element.height === 'number'
      ? element.y + element.height / 2
      : null;
  for (const group of layer.querySelectorAll<SVGGElement>('.djs-resizer')) {
    const stored = group.dataset['baseTransform'];
    const base = stored ?? group.getAttribute('transform') ?? '';
    if (stored === undefined) {
      group.dataset['baseTransform'] = base;
    }
    const children = group.querySelectorAll<SVGGraphicsElement>(
      '.djs-resizer-visual, .djs-resizer-hit',
    );
    if (angle === 0 || centerX === null || centerY === null) {
      group.setAttribute('transform', base);
      for (const child of children) {
        child.removeAttribute('transform');
      }
      continue;
    }
    group.setAttribute('transform', `rotate(${angle} ${centerX} ${centerY}) ${base}`);
    for (const child of children) {
      try {
        const box = child.getBBox();
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        child.setAttribute('transform', `rotate(${-angle} ${x} ${y})`);
      } catch {
        child.removeAttribute('transform');
      }
    }
  }
}

/** Стандартный значок заливки — ведро с каплей. */
export function FillColorIcon() {
  return (
    <svg
      className="editor-toolbar__icon"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path
        fill="currentColor"
        d="M16.56 8.94 7.62 0 6.21 1.41l2.38 2.38-5.15 5.15a1.49 1.49 0 0 0 0 2.12l5.5 5.5c.29.29.68.44 1.06.44s.77-.15 1.06-.44l5.5-5.5a1.49 1.49 0 0 0 0-2.12ZM5.21 10 10 5.21 14.79 10H5.21ZM19 11.5s-2 2.17-2 3.5c0 1.1.9 2 2 2s2-.9 2-2c0-1.33-2-3.5-2-3.5Z"
      />
    </svg>
  );
}

/** Стандартный значок обводки — квадрат с толстым контуром. */
export function StrokeColorIcon() {
  return (
    <svg
      className="editor-toolbar__icon"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <rect
        x="3.5"
        y="3.5"
        width="17"
        height="17"
        rx="2.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
      />
    </svg>
  );
}

/** Значки направления текста: «А» со стрелкой, повёрнутой вместе с текстом. */
export function DirectionIcon({ value }: { value: '' | 'vertical' | 'rotate' }) {
  // vertical — начало сверху (+90°), rotate — начало снизу (−90°).
  const angle = value === 'vertical' ? 90 : value === 'rotate' ? -90 : 0;
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <g transform={angle ? `rotate(${angle} 8 8)` : undefined}>
        <text x="1" y="11.2" fontSize="9.5" fontWeight="700" fill="currentColor">
          {t('А')}{' '}
        </text>
        <path
          d="M9.5 8h5M12 5.5 14.5 8 12 10.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>
    </svg>
  );
}

export interface ReplaceMenuProviderLike {
  getPopupMenuEntries: (target: DiagramElement) => Record<string, ReplaceEntry>;
}

export interface BpmnReplaceLike {
  replaceElement: (
    element: DiagramElement,
    target: { type: string; host?: DiagramElement },
    hints?: { layoutConnection?: boolean },
  ) => DiagramElement;
}

export interface ResizeRuleContext {
  shape?: {
    type?: string;
    $type?: string;
    di?: unknown;
  };
  direction?: string;
  newBounds?: { width: number; height: number };
}

/** Разрешает ресайз всем фигурам BPMN, не только задачам/пулам (1.3.27). */
/** Текущие разрешения на ресайз: их читают ручки и правило изменения размера. */
export const resizePermissions = {
  tasks: DEFAULT_RESIZE_TASKS,
  others: DEFAULT_RESIZE_OTHERS,
};

/**
 * Компактные граничные события: 18×18 вместо стандартных 36×36. Пункт 1.5.12
 * отложен: переключатель и портальный дефолт скрыты, но поддержка атрибута
 * схемы сохранена для продолжения разработки.
 */
export const boundaryEventSettings = {
  compact: DEFAULT_COMPACT_BOUNDARY_EVENTS,
};

export function isTaskShape(type: string): boolean {
  return (
    type.endsWith('Task') ||
    type === 'bpmn:SubProcess' ||
    type === 'bpmn:CallActivity' ||
    type === 'bpmn:Transaction'
  );
}

export function isOtherResizableShape(type: string): boolean {
  return (
    type.endsWith('Event') ||
    type.endsWith('Gateway') ||
    type === 'bpmn:DataObjectReference' ||
    type === 'bpmn:DataStoreReference'
  );
}

/** Дорожки и пулы — структура схемы, их размеры не прячем за настройкой. */
export function mayResizeShape(type: string | undefined): boolean {
  if (!type || !type.startsWith('bpmn:')) {
    return true;
  }
  // Комментарии (аннотации) меняют размер вместе с задачами: общая настройка.
  if (isTaskShape(type) || type === 'bpmn:TextAnnotation') {
    return resizePermissions.tasks;
  }
  if (isOtherResizableShape(type)) {
    return resizePermissions.others;
  }
  return true;
}

export class ResizeAllShapesRules extends RuleProvider {
  static override $inject = ['eventBus'];

  override init(): void {
    // Выше BpmnRules: иначе его запрет для событий/задач сработает раньше.
    this.addRule('shape.resize', 1500, (context: ResizeRuleContext) => {
      const shape = context.shape;
      // BpmnReplace проверяет правило с businessObject нового типа (`$type`),
      // а ручки ресайза — с полноценным shape (`type`). Без поддержки `$type`
      // правило не срабатывало и смена типа сбрасывала размер к стандартному.
      const type = shape?.type ?? shape?.$type;
      if (!shape || !type || type === 'label') {
        return undefined;
      }
      if (!context.direction) {
        // Запрос без направления — проверка из BpmnReplace: сохраняем размер
        // независимо от настройки ручного ресайза.
        return type.startsWith('bpmn:') ? true : undefined;
      }
      if (!mayResizeShape(type)) {
        return false;
      }
      if (context.newBounds && (context.newBounds.width < 12 || context.newBounds.height < 12)) {
        return false;
      }
      return type.startsWith('bpmn:') ? true : undefined;
    });
  }
}

/**
 * Дорожка растёт без сжатия соседних: остальные дорожки вместе с элементами
 * сдвигаются вниз или вверх (в зависимости от стороны, которую тянут).
 * Слушатель стоит после ResizeLaneBehavior (1501) и до ResizeBehavior (1500):
 * первый выставляет balanced по модификатору, второй считает ограничения.
 */
export class LaneResizeSpaceProvider {
  static $inject = ['eventBus', 'commandStack'];

  constructor(
    eventBus: {
      on: (
        event: string,
        priority: number,
        handler: (event: {
          context?: {
            shape?: DiagramElement;
            balanced?: boolean;
            canExecute?: boolean;
            newBounds?: Bounds;
          };
        }) => boolean | undefined,
      ) => void;
    },
    commandStack: CommandStackLike,
  ) {
    // Своё изменение размера: элементы меняют положение, а не размер.
    eventBus.on('resize.end', 1600, (event) => {
      const context = event.context;
      const shape = context?.shape;
      if (shape?.type !== 'bpmn:Lane') {
        return undefined;
      }
      const bounds = context?.newBounds;
      if (context?.canExecute && bounds) {
        commandStack.execute('lane.pushResize', {
          shape,
          newBounds: {
            x: Math.round(bounds.x),
            y: Math.round(bounds.y),
            width: Math.round(bounds.width),
            height: Math.round(bounds.height),
          },
        });
      }
      // Дальше штатный ResizeLaneBehavior не нужен: он растягивает элементы.
      return false;
    });
  }
}

/** Пересоздаёт ручки выбранного элемента после смены настроек ресайза. */
export function refreshResizeHandles(modeler: Modeler): void {
  const selection = modeler.get<SelectionLike>('selection');
  const current = selection.get();
  selection.select([]);
  if (current.length > 0) {
    selection.select(current);
  }
}

interface LaneResizeLike {
  canResize: (context: { shape: DiagramElement; direction: string }) => boolean;
  activate: (event: MouseEvent | TouchEvent, shape: DiagramElement, direction: string) => void;
}

const LANE_RESIZE_DIRECTIONS = new Set(['n', 's', 'e', 'se']);

/**
 * Дорожка — широкая фигура, и штатные ручки bpmn-js стоят только в 8 точках.
 * Добавляем прозрачные полосы по всей длине каждой границы выбранной дорожки
 * (и уголки), чтобы тянуть её можно было за любую точку контура.
 */
export function syncLaneResizeBands(
  modeler: Modeler,
  element: DiagramElement | null | undefined,
  layer: SVGGElement | null | undefined,
): void {
  if (!layer) {
    return;
  }
  for (const band of layer.querySelectorAll<SVGElement>('.lane-resize-band')) {
    band.remove();
  }
  if (!element || element.type !== 'bpmn:Lane') {
    return;
  }
  const x = element.x;
  const y = element.y;
  const width = element.width;
  const height = element.height;
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    width <= 0 ||
    height <= 0
  ) {
    return;
  }
  const resize = modeler.get<LaneResizeLike>('resize');
  if (!resize) {
    return;
  }
  // Верхний край тянет соседнюю дорожку сверху, поэтому рамка и содержимое
  // расходятся. Скрываем левые ручки: левый край — это шапка пула.
  for (const handle of layer.querySelectorAll<SVGElement>(
    '.djs-resizer-w, .djs-resizer-nw, .djs-resizer-ne, .djs-resizer-sw',
  )) {
    handle.style.display = 'none';
  }
  const zoom = modeler.get<CanvasLike>('canvas').viewbox().scale || 1;
  // Полоса остаётся удобной на любом масштабе: ~10 px на экране.
  const thickness = 10 / zoom;
  const corner = 18 / zoom;
  const half = thickness / 2;
  const halfCorner = corner / 2;
  const innerWidth = width - corner;
  const innerHeight = height - corner;
  const bands: { direction: string; x: number; y: number; width: number; height: number }[] = [];
  if (innerWidth > 0) {
    bands.push(
      { direction: 'n', x: x + halfCorner, y: y - half, width: innerWidth, height: thickness },
      {
        direction: 's',
        x: x + halfCorner,
        y: y + height - half,
        width: innerWidth,
        height: thickness,
      },
    );
  }
  if (innerHeight > 0) {
    bands.push(
      { direction: 'w', x: x - half, y: y + halfCorner, width: thickness, height: innerHeight },
      {
        direction: 'e',
        x: x + width - half,
        y: y + halfCorner,
        width: thickness,
        height: innerHeight,
      },
    );
  }
  bands.push(
    {
      direction: 'nw',
      x: x - halfCorner,
      y: y - halfCorner,
      width: corner,
      height: corner,
    },
    {
      direction: 'ne',
      x: x + width - halfCorner,
      y: y - halfCorner,
      width: corner,
      height: corner,
    },
    {
      direction: 'se',
      x: x + width - halfCorner,
      y: y + height - halfCorner,
      width: corner,
      height: corner,
    },
    {
      direction: 'sw',
      x: x - halfCorner,
      y: y + height - halfCorner,
      width: corner,
      height: corner,
    },
  );

  for (const spec of bands) {
    // Дорожку тянем за низ, право и верх (верх меняет размер соседа сверху).
    // Левая граница — это шапка пула, её не трогаем.
    if (!LANE_RESIZE_DIRECTIONS.has(spec.direction)) {
      continue;
    }
    if (!resize.canResize({ shape: element, direction: spec.direction })) {
      continue;
    }
    const band = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    band.setAttribute('class', `lane-resize-band lane-resize-band--${spec.direction}`);
    band.setAttribute('x', String(spec.x));
    band.setAttribute('y', String(spec.y));
    band.setAttribute('width', String(spec.width));
    band.setAttribute('height', String(spec.height));
    band.setAttribute('fill', 'transparent');
    const start = (event: Event) => {
      if (event.type === 'mousedown' && (event as MouseEvent).button !== 0) {
        return;
      }
      resize.activate(event as MouseEvent | TouchEvent, element, spec.direction);
    };
    band.addEventListener('mousedown', start);
    band.addEventListener('touchstart', start, { passive: true });
    layer.appendChild(band);
  }
}

export const associationRoutingModule = {
  bpmnLayouter: ['type', OrthogonalAssociationLayouter],
};

export interface CommandEventLike {
  context?: {
    connection?: DiagramElement;
    shape?: DiagramElement;
    shapes?: DiagramElement[];
    movingShapes?: DiagramElement[];
    resizingShapes?: DiagramElement[];
  };
}

export interface GraphicsFactoryLike {
  update: (type: string, element: DiagramElement, gfx: unknown) => void;
}

export interface BpmnUpdaterLike {
  updateConnectionWaypoints: (connection: DiagramElement) => void;
}

/**
 * Держит ассоциации ортогональными после создания, переноса и ресайза:
 * правит waypoints на месте, без лишних шагов undo.
 */
export class AssociationRoutingProvider {
  static $inject = ['eventBus', 'elementRegistry', 'graphicsFactory', 'bpmnUpdater'];

  constructor(
    eventBus: {
      on: (
        events: string | string[],
        priority: number,
        handler: (event: CommandEventLike) => void,
      ) => void;
    },
    registry: ElementRegistryLike,
    graphicsFactory: GraphicsFactoryLike,
    bpmnUpdater: BpmnUpdaterLike,
  ) {
    const apply = (connection: DiagramElement) => {
      const sourceBounds = shapeBounds(connection.source);
      const targetBounds = shapeBounds(connection.target);
      if (!sourceBounds || !targetBounds) {
        return;
      }
      const next = orthogonalAssociationWaypoints(sourceBounds, targetBounds);
      const current = (connection.waypoints ?? []) as LayoutPoint[];
      if (
        current.length === next.length &&
        current.every(
          (point, index) =>
            Math.abs(point.x - next[index]!.x) < 0.5 && Math.abs(point.y - next[index]!.y) < 0.5,
        )
      ) {
        return;
      }
      connection.waypoints = next;
      bpmnUpdater.updateConnectionWaypoints(connection);
      const gfx = registry.getGraphics(connection);
      if (gfx) {
        graphicsFactory.update('connection', connection, gfx);
      }
    };

    // Внутри spaceTool (добавление дорожки, изменение размера дорожки, инструмент
    // пространства) и elements.move (перемещение нескольких фигур) bpmn-js сам
    // сдвигает waypoints связей после переноса фигур. Если пересчитать связь во
    // время вложенных shape.move/shape.resize, последующий сдвиг waypoints
    // сместит её ещё раз — линия уедет от фигур. Поэтому внутри этих команд
    // пересчёт не делаем, а пересчитываем один раз после их завершения.
    let inSpaceTool = false;
    let inElementsMove = false;

    const rerouteAffected = (shapes: DiagramElement[], connection?: DiagramElement) => {
      const changedIds = new Set(shapes.map((shape) => shape.id));
      for (const element of registry.getAll()) {
        if (!element.type.endsWith('Association')) {
          continue;
        }
        const affected =
          element === connection ||
          (element.source ? changedIds.has(element.source.id) : false) ||
          (element.target ? changedIds.has(element.target.id) : false);
        if (affected) {
          apply(element);
        }
      }
    };

    const reroute = (event: CommandEventLike) => {
      if (inSpaceTool || inElementsMove) {
        return;
      }
      const context = event.context ?? {};
      const shapes = [context.shape, ...(context.shapes ?? [])].filter(
        (shape): shape is DiagramElement => Boolean(shape),
      );
      rerouteAffected(shapes, context.connection);
    };

    eventBus.on('commandStack.spaceTool.preExecute', 1500, () => {
      inSpaceTool = true;
    });
    eventBus.on('commandStack.spaceTool.postExecuted', 1500, (event) => {
      inSpaceTool = false;
      const context = event.context ?? {};
      rerouteAffected([...(context.movingShapes ?? []), ...(context.resizingShapes ?? [])]);
    });
    eventBus.on('commandStack.spaceTool.reverted', 1500, () => {
      inSpaceTool = false;
    });
    eventBus.on('commandStack.elements.move.preExecute', 1500, () => {
      inElementsMove = true;
    });
    eventBus.on('commandStack.elements.move.postExecuted', 1500, (event) => {
      inElementsMove = false;
      rerouteAffected((event.context?.shapes ?? []).filter(Boolean));
    });
    eventBus.on('commandStack.elements.move.reverted', 1500, () => {
      inElementsMove = false;
    });

    eventBus.on(
      [
        'commandStack.connection.create.postExecuted',
        'commandStack.connection.reconnect.postExecuted',
        'commandStack.shape.move.postExecuted',
        'commandStack.shape.resize.postExecuted',
      ],
      1500,
      reroute,
    );
  }
}

export const associationRoutingBehaviorModule = {
  __init__: ['associationRoutingBehavior'],
  associationRoutingBehavior: ['type', AssociationRoutingProvider],
};

export interface ShapeLike extends Bounds {
  id: string;
  type?: string;
}

export interface LayoutHintsLike {
  connectionStart?: Point;
  connectionEnd?: Point;
}

export interface LayoutContextLike {
  shape?: ShapeLike;
  element?: {
    type?: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    businessObject?: {
      $type?: string;
      text?: unknown;
      markdown?: unknown;
      $attrs?: Record<string, string>;
    };
  };
  newLabel?: string | null;
  newBounds?: Bounds | false;
  connection?: DiagramElement & {
    waypoints?: Point[];
    source?: DiagramElement;
    target?: DiagramElement;
  };
  hints?: LayoutHintsLike;
}

export interface TextRendererLike {
  getTextAnnotationBounds: (bounds: Bounds, text: string) => Bounds;
}

/**
 * При ресайзе bpmn-js оставляет старую точку примыкания, если она попала
 * внутрь новой рамки (при сжатии снизу стрелка «съезжает» вниз).
 * Пересчитываем конец связи пропорционально старой рамке.
 */
export class ResizeAnchorProvider {
  static $inject = ['eventBus', 'textRenderer'];

  constructor(
    eventBus: {
      on: (
        events: string,
        priority: number,
        handler: (event: { context?: LayoutContextLike }) => void,
      ) => void;
    },
    textRenderer: TextRendererLike,
  ) {
    const oldBounds = new Map<string, Bounds>();
    const annotationBounds = new Map<string, Bounds>();

    // Заметка тянется свободно по высоте: bpmn-js подгоняет её под текст
    // (TextAnnotationBehavior), поэтому вниз её не растянуть. Запоминаем
    // рамку до подгонки и возвращаем её после всех behavior'ов.
    eventBus.on('commandStack.shape.resize.preExecute', 1500, (event) => {
      const shape = event.context?.shape;
      const newBounds = event.context?.newBounds;
      if (shape?.type === 'bpmn:TextAnnotation' && newBounds) {
        annotationBounds.set(shape.id, { ...newBounds });
      }
    });

    eventBus.on('commandStack.shape.resize.preExecute', 999, (event) => {
      const shape = event.context?.shape;
      const newBounds = event.context?.newBounds;
      const requested = shape ? annotationBounds.get(shape.id) : undefined;
      if (!shape || shape.type !== 'bpmn:TextAnnotation' || !newBounds || !requested) {
        return;
      }
      Object.assign(newBounds, requested);
      annotationBounds.delete(shape.id);
    });

    eventBus.on('commandStack.shape.resize.preExecute', 1500, (event) => {
      const shape = event.context?.shape;
      if (shape) {
        oldBounds.set(shape.id, {
          x: shape.x,
          y: shape.y,
          width: shape.width,
          height: shape.height,
        });
      }
    });
    eventBus.on('commandStack.shape.resize.postExecuted', 100, () => annotationBounds.clear());
    eventBus.on('commandStack.shape.resize.reverted', 100, () => annotationBounds.clear());

    // Правка текста заметки FLOC не должна менять её высоту: у заметки
    // фиксированная рамка, текст сам переносится. `newBounds = false`
    // отключает шаг подгонки у UpdateLabelHandler.
    // У стандартного BPMN-комментария высота, наоборот, подгоняется под
    // текст: `getTextAnnotationBounds` сохраняет ширину и позицию.
    eventBus.on('commandStack.element.updateLabel.preExecute', 1500, (event) => {
      const context = event.context;
      const element = context?.element;
      const type = element?.businessObject?.$type ?? element?.type;
      if (!context || type !== 'bpmn:TextAnnotation') {
        return;
      }
      if (isAnnotationNote(element?.businessObject)) {
        context.newBounds = false;
        return;
      }
      const bounds: Bounds = {
        x: element?.x ?? 0,
        y: element?.y ?? 0,
        width: element?.width ?? 0,
        height: element?.height ?? 0,
      };
      const label =
        context.newLabel ??
        (typeof element?.businessObject?.text === 'string' ? element.businessObject.text : '');
      const fitted = textRenderer.getTextAnnotationBounds(bounds, label ?? '');
      // Растём под текст, но не сжимаем комментарий, который пользователь
      // намеренно растянул вручную.
      context.newBounds = { ...fitted, height: Math.max(bounds.height, fitted.height) };
    });

    eventBus.on('commandStack.connection.layout.preExecute', 1500, (event) => {
      const context = event.context;
      const connection = context?.connection;
      const hints = context?.hints;
      if (!connection || !hints) {
        return;
      }
      const waypoints = connection.waypoints ?? [];
      const sourceNew = shapeBounds(connection.source);
      const sourceOld = connection.source ? oldBounds.get(connection.source.id) : undefined;
      if (hints.connectionStart && sourceOld && sourceNew && waypoints[0]) {
        hints.connectionStart = proportionalAnchor(waypoints[0], sourceOld, sourceNew);
      }
      const targetNew = shapeBounds(connection.target);
      const targetOld = connection.target ? oldBounds.get(connection.target.id) : undefined;
      const last = waypoints[waypoints.length - 1];
      if (hints.connectionEnd && targetOld && targetNew && last) {
        hints.connectionEnd = proportionalAnchor(last, targetOld, targetNew);
      }
    });

    // Чистим после завершения команды: вложенные connection.layout уже отработали.
    eventBus.on('commandStack.shape.resize.postExecuted', 100, () => oldBounds.clear());
    eventBus.on('commandStack.shape.resize.reverted', 100, () => oldBounds.clear());
  }
}

export const resizeAnchorModule = {
  __init__: ['resizeAnchorBehavior'],
  resizeAnchorBehavior: ['type', ResizeAnchorProvider],
};

export interface OutlineStylesLike {
  cls: (className: string, classes: string[]) => Record<string, string>;
}

export interface OutlineLike {
  registerProvider: (priority: number, provider: ResizableOutlineProvider) => void;
}

/** Дорисовывает контур выделения под изменённые события, шлюзы и данные. */
export class ResizableOutlineProvider {
  static $inject = ['outline', 'styles'];

  private readonly styles: Record<string, string>;

  constructor(outline: OutlineLike, styles: OutlineStylesLike) {
    this.styles = styles.cls('djs-outline', ['no-fill']);
    outline.registerProvider(1500, this);
  }

  private create(tag: 'circle' | 'rect' | 'path'): SVGElement {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [name, value] of Object.entries(this.styles)) {
      node.setAttribute(name, value);
    }
    return node;
  }

  getOutline(element: DiagramElement): SVGElement | undefined {
    if (isEventElement(element)) {
      const outline = this.create('circle');
      this.updateEventOutline(outline, element);
      return outline;
    }
    if (element.type === 'bpmn:Gateway') {
      const outline = this.create('rect');
      this.updateGatewayOutline(outline, element);
      return outline;
    }
    if (element.type === 'bpmn:DataObjectReference' || element.type === 'bpmn:DataStoreReference') {
      const outline = this.create('path');
      const standard =
        element.type === 'bpmn:DataObjectReference'
          ? DATA_OBJECT_REFERENCE_STANDARD_SIZE
          : DATA_STORE_REFERENCE_STANDARD_SIZE;
      outline.setAttribute(
        'd',
        element.type === 'bpmn:DataObjectReference'
          ? DATA_OBJECT_REFERENCE_OUTLINE_PATH
          : DATA_STORE_REFERENCE_OUTLINE_PATH,
      );
      outline.setAttribute('stroke-width', '2');
      this.updateDataOutline(outline, element, standard);
      return outline;
    }
    return undefined;
  }

  updateOutline(element: DiagramElement, outline: SVGElement): boolean {
    if (isEventElement(element)) {
      this.updateEventOutline(outline, element);
      return true;
    }
    if (element.type === 'bpmn:Gateway') {
      this.updateGatewayOutline(outline, element);
      return true;
    }
    if (element.type === 'bpmn:DataObjectReference' || element.type === 'bpmn:DataStoreReference') {
      this.updateDataOutline(
        outline,
        element,
        element.type === 'bpmn:DataObjectReference'
          ? DATA_OBJECT_REFERENCE_STANDARD_SIZE
          : DATA_STORE_REFERENCE_STANDARD_SIZE,
      );
      return true;
    }
    return false;
  }

  private updateEventOutline(outline: SVGElement, element: DiagramElement): void {
    const width = element.width ?? 0;
    const height = element.height ?? 0;
    outline.setAttribute('cx', String(width / 2));
    outline.setAttribute('cy', String(height / 2));
    // bpmn-js рисует событие кругом с r = (width + height) / 4: при ресайзе
    // одной стороны контур должен повторять именно эту окружность.
    outline.setAttribute(
      'r',
      String((width + height) / 4 + 6 + (element.type === 'bpmn:EndEvent' ? 1 : 0)),
    );
  }

  private updateGatewayOutline(outline: SVGElement, element: DiagramElement): void {
    outline.setAttribute('x', '2');
    outline.setAttribute('y', '2');
    outline.setAttribute('rx', '4');
    outline.setAttribute('width', String(Math.max(0, (element.width ?? 0) - 4)));
    outline.setAttribute('height', String(Math.max(0, (element.height ?? 0) - 4)));
    outline.style.transformBox = 'fill-box';
    outline.style.transform = 'rotate(45deg)';
    outline.style.transformOrigin = 'center';
  }

  private updateDataOutline(
    outline: SVGElement,
    element: DiagramElement,
    standard: { width: number; height: number },
  ): void {
    const scaleX = (element.width ?? standard.width) / standard.width;
    const scaleY = (element.height ?? standard.height) / standard.height;
    outline.setAttribute(
      'transform',
      `translate(${-6 * scaleX} ${-6 * scaleY}) scale(${scaleX} ${scaleY})`,
    );
  }
}

export const resizableOutlineModule = {
  __init__: ['resizableOutlineProvider'],
  resizableOutlineProvider: ['type', ResizableOutlineProvider],
};

export const resizeModule = {
  __init__: ['resizeAllRules', 'laneResizeSpace'],
  resizeAllRules: ['type', ResizeAllShapesRules],
  laneResizeSpace: ['type', LaneResizeSpaceProvider],
};

interface LaneModdle {
  id?: string;
  flowNodeRef?: { id?: string }[];
  $parent?: {
    id?: string;
    lanes?: unknown[];
    get?: (name: string) => unknown;
  };
}

interface LaneModelingLike extends ModelingLike {
  updateModdleProperties: (
    element: DiagramElement,
    moddleElement: unknown,
    properties: Record<string, unknown>,
  ) => void;
}

function laneOwnerIds(lane: DiagramElement): Set<string> {
  const bo = lane.businessObject as unknown as LaneModdle;
  return new Set(
    (bo.flowNodeRef ?? []).map((ref) => ref?.id).filter((id): id is string => Boolean(id)),
  );
}

/** Фигуры, которые лежат в дорожке: по ссылкам flowNodeRef и по центру в её рамках. */
function shapesInLane(
  all: DiagramElement[],
  lane: DiagramElement,
  ownerIds: Set<string>,
): DiagramElement[] {
  const x = lane.x;
  const y = lane.y;
  const width = lane.width;
  const height = lane.height;
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof width !== 'number' ||
    typeof height !== 'number'
  ) {
    return [];
  }
  const candidates = all.filter((element) => {
    if (
      element.type === 'label' ||
      element.type === 'bpmn:Lane' ||
      element.type === 'bpmn:Participant' ||
      element.waypoints ||
      (element.source && element.target)
    ) {
      return false;
    }
    if (
      typeof element.x !== 'number' ||
      typeof element.y !== 'number' ||
      typeof element.width !== 'number' ||
      typeof element.height !== 'number'
    ) {
      return false;
    }
    if (element.id === lane.id) {
      return false;
    }
    const centerX = element.x + element.width / 2;
    const centerY = element.y + element.height / 2;
    const inside = centerX >= x && centerX <= x + width && centerY >= y && centerY <= y + height;
    return inside || (element.businessObject?.id ? ownerIds.has(element.businessObject.id) : false);
  });
  const candidateIds = new Set(candidates.map((element) => element.id));
  return candidates.filter((element) => {
    let parent = element.parent;
    while (parent) {
      if (candidateIds.has(parent.id)) {
        return false;
      }
      parent = parent.parent;
    }
    return true;
  });
}

/** Меняет выбранную дорожку местами с соседней вместе с её элементами. */
export class LaneReorderHandler {
  static $inject = ['modeling', 'elementRegistry'];

  private readonly modeling: LaneModelingLike;
  private readonly registry: ElementRegistryLike;

  constructor(modeling: LaneModelingLike, elementRegistry: ElementRegistryLike) {
    this.modeling = modeling;
    this.registry = elementRegistry;
  }

  preExecute(context: { shape?: DiagramElement; step?: -1 | 1 }): void {
    const lane = context.shape;
    const step = context.step;
    if (!lane || lane.type !== 'bpmn:Lane' || (step !== -1 && step !== 1)) {
      return;
    }
    const all = this.registry.getAll();
    const siblings = all.filter(
      (element) =>
        element.type === 'bpmn:Lane' &&
        element.businessObject?.$parent === lane.businessObject?.$parent &&
        typeof element.x === 'number' &&
        typeof element.y === 'number' &&
        typeof element.width === 'number' &&
        typeof element.height === 'number',
    );
    const plan = planLaneMove(
      siblings.map((element) =>
        laneGeometry({
          id: element.id,
          x: element.x!,
          y: element.y!,
          width: element.width!,
          height: element.height!,
          di: element.di,
        }),
      ),
      lane.id,
      step,
    );
    if (!plan) {
      return;
    }
    const byId = new Map(siblings.map((element) => [element.id, element]));
    const moved = new Set<string>();
    for (const update of plan.updates) {
      const target = byId.get(update.id);
      if (!target) {
        continue;
      }
      const elements = shapesInLane(all, target, laneOwnerIds(target)).filter(
        (element) => !moved.has(element.id),
      );
      if (elements.length > 0 && (update.dx !== 0 || update.dy !== 0)) {
        for (const element of elements) {
          moved.add(element.id);
        }
        this.modeling.moveElements(elements, { x: update.dx, y: update.dy });
      }
    }
    for (const update of plan.updates) {
      const target = byId.get(update.id);
      if (target) {
        this.modeling.resizeShape(target, update.bounds);
      }
    }
    const laneSet = (lane.businessObject as unknown as LaneModdle).$parent;
    const current = typeof laneSet?.get === 'function' ? laneSet.get('lanes') : laneSet?.lanes;
    if (laneSet && Array.isArray(current)) {
      const boById = new Map(siblings.map((element) => [element.id, element.businessObject]));
      const ordered = plan.order
        .map((id) => boById.get(id))
        .filter((bo): bo is DiagramElement['businessObject'] => Boolean(bo));
      if (ordered.length === current.length) {
        this.modeling.updateModdleProperties(lane, laneSet, { lanes: ordered });
      }
    }
  }

  execute(): void {}

  revert(): void {}
}

/**
 * План изменения размера дорожки по её новым рамкам. Общий для команды и для
 * превью: оба должны видеть один и тот же сдвиг элементов.
 */
export function computeLaneResizePlan(
  registry: ElementRegistryLike,
  lane: DiagramElement,
  newBounds: Bounds,
): LaneResizePlan | null {
  if (
    lane.type !== 'bpmn:Lane' ||
    typeof lane.x !== 'number' ||
    typeof lane.y !== 'number' ||
    typeof lane.width !== 'number' ||
    typeof lane.height !== 'number'
  ) {
    return null;
  }
  const all = registry.getAll();
  const laneSet = (lane.businessObject as unknown as LaneModdle).$parent;
  const siblings = all.filter(
    (element) =>
      element.type === 'bpmn:Lane' &&
      element.businessObject?.$parent === laneSet &&
      typeof element.x === 'number' &&
      typeof element.y === 'number' &&
      typeof element.width === 'number' &&
      typeof element.height === 'number',
  );
  const members: LaneResizeMember[] = [];
  for (const sibling of siblings) {
    for (const element of shapesInLane(all, sibling, laneOwnerIds(sibling))) {
      members.push({
        id: element.id,
        laneId: sibling.id,
        x: element.x!,
        y: element.y!,
        width: element.width!,
        height: element.height!,
      });
    }
  }
  return planLaneResize({
    lane: laneGeometry({
      id: lane.id,
      x: lane.x,
      y: lane.y,
      width: lane.width,
      height: lane.height,
      di: lane.di,
    }),
    newBounds,
    siblings: siblings.map((element) =>
      laneGeometry({
        id: element.id,
        x: element.x!,
        y: element.y!,
        width: element.width!,
        height: element.height!,
        di: element.di,
      }),
    ),
    members,
  });
}

/**
 * Изменение размера дорожки без изменения размеров элементов: граница толкает
 * элементы (они меняют положение), соседние дорожки сдвигаются целиком вместе
 * с содержимым, и всё это одной командой отмены.
 */
export class LaneResizeHandler {
  static $inject = ['modeling', 'elementRegistry'];

  private readonly modeling: ModelingLike;
  private readonly registry: ElementRegistryLike;

  constructor(modeling: ModelingLike, elementRegistry: ElementRegistryLike) {
    this.modeling = modeling;
    this.registry = elementRegistry;
  }

  preExecute(context: { shape?: DiagramElement; newBounds?: Bounds }): void {
    const lane = context.shape;
    const newBounds = context.newBounds;
    if (!lane || !newBounds) {
      return;
    }
    const plan = computeLaneResizePlan(this.registry, lane, newBounds);
    if (!plan) {
      return;
    }
    const all = this.registry.getAll();
    const byId = new Map(all.map((element) => [element.id, element]));
    const groups = new Map<string, DiagramElement[]>();
    for (const move of plan.moves) {
      const element = byId.get(move.id);
      if (!element) {
        continue;
      }
      const key = `${move.dx}:${move.dy}`;
      const group = groups.get(key);
      if (group) {
        group.push(element);
      } else {
        groups.set(key, [element]);
      }
    }
    // Пул только растёт. Верх пула двигаем, только если у первой дорожки нет
    // соседа сверху и тянут именно её верх.
    const pool = lane.parent;
    if (pool?.type === 'bpmn:Participant') {
      const current = this.registry.get(pool.id) ?? pool;
      const lanesNow = [
        { x: plan.lane.x, y: plan.lane.y, width: plan.lane.width, height: plan.lane.height },
        ...plan.laneResizes.map((item) => item.bounds),
        ...plan.laneMoves.map((move) => {
          const sibling = byId.get(move.id);
          return {
            x: (sibling?.x ?? 0) + move.dx,
            y: (sibling?.y ?? 0) + move.dy,
            width: sibling?.width ?? 0,
            height: sibling?.height ?? 0,
          };
        }),
      ];
      const needRight = Math.max(...lanesNow.map((item) => item.x + item.width));
      const needBottom = Math.max(...lanesNow.map((item) => item.y + item.height));
      const poolTopMoves = plan.lane.y !== lane.y && plan.laneResizes.length === 0;
      const top = poolTopMoves ? plan.lane.y : (current.y ?? 0);
      const bottomEdge = Math.max((current.y ?? 0) + (current.height ?? 0), needBottom);
      // Ширина пула равна ширине дорожек: тянуть правый край дорожки — значит
      // менять ширину пула, а не отрывать дорожку от его границы.
      const width = Math.max(1, Math.max(needRight, plan.poolRight) - (current.x ?? 0));
      const height = bottomEdge - top;
      if (width !== current.width || height !== current.height || top !== current.y) {
        this.modeling.resizeShape(pool, { x: current.x ?? 0, y: top, width, height });
      }
    }
    this.modeling.resizeShape(lane, plan.lane);
    for (const resize of plan.laneResizes) {
      const sibling = byId.get(resize.id);
      if (sibling) {
        this.modeling.resizeShape(sibling, resize.bounds);
      }
    }
    for (const move of plan.laneMoves) {
      const sibling = byId.get(move.id);
      if (sibling) {
        this.modeling.resizeShape(sibling, {
          x: sibling.x! + move.dx,
          y: sibling.y! + move.dy,
          width: sibling.width!,
          height: sibling.height!,
        });
      }
    }
    // Элементы двигаем последними: если пул уже вмещает дорожки, авто-подгонка
    // bpmn-js не трогает их размеры.
    for (const [key, elements] of groups) {
      const [dx, dy] = key.split(':').map(Number);
      if (elements.length === 0 || (dx === 0 && dy === 0)) {
        continue;
      }
      this.modeling.moveElements(elements, { x: dx!, y: dy! });
    }
  }

  execute(): void {}

  revert(): void {}
}

interface LanePreviewEntry {
  gfx: SVGGElement;
  previous: string | null;
}

const lanePreviewState = new WeakMap<Modeler, Map<string, LanePreviewEntry>>();

/** Возвращает сдвинутые элементы на место. */
export function clearLaneResizePreview(modeler: Modeler): void {
  const entries = lanePreviewState.get(modeler);
  if (!entries) {
    return;
  }
  for (const entry of entries.values()) {
    if (entry.previous === null) {
      entry.gfx.removeAttribute('transform');
    } else {
      entry.gfx.setAttribute('transform', entry.previous);
    }
  }
  entries.clear();
}

/**
 * Живое превью ресайза дорожки: diagram-js двигает только рамку, поэтому
 * соседние дорожки и их содержимое сдвигаем на экране сами, до команды.
 * Возвращает рамку после ограничений у элементов — её же показываем вместо
 * рамки под курсором.
 */
export function showLaneResizePreview(
  modeler: Modeler,
  lane: DiagramElement,
  newBounds: Bounds,
): Bounds | null {
  clearLaneResizePreview(modeler);
  const registry = modeler.get<ElementRegistryLike>('elementRegistry');
  const plan = computeLaneResizePlan(registry, lane, newBounds);
  if (!plan) {
    return null;
  }
  let entries = lanePreviewState.get(modeler);
  if (!entries) {
    entries = new Map();
    lanePreviewState.set(modeler, entries);
  }
  const offsets = new Map<string, { dx: number; dy: number }>();
  for (const resize of plan.laneResizes) {
    const sibling = registry.get(resize.id);
    if (sibling) {
      offsets.set(resize.id, {
        dx: resize.bounds.x - (sibling.x ?? 0),
        dy: resize.bounds.y - (sibling.y ?? 0),
      });
    }
  }
  for (const move of plan.laneMoves) {
    offsets.set(move.id, { dx: move.dx, dy: move.dy });
  }
  for (const move of plan.moves) {
    offsets.set(move.id, { dx: move.dx, dy: move.dy });
  }
  const apply = (id: string, dx: number, dy: number) => {
    const element = registry.get(id);
    const gfx = element ? registry.getGraphics(element) : undefined;
    if (!gfx || (dx === 0 && dy === 0)) {
      return;
    }
    if (!entries!.has(id)) {
      entries!.set(id, { gfx, previous: gfx.getAttribute('transform') });
    }
    const previous = entries!.get(id)!.previous;
    gfx.setAttribute('transform', `${previous ? `${previous} ` : ''}translate(${dx},${dy})`);
  };
  for (const [id, offset] of offsets) {
    if (id !== lane.id) {
      apply(id, offset.dx, offset.dy);
    }
  }
  // Потоки, у которых оба конца едут одинаково, сдвигаем вместе с концами.
  for (const element of registry.getAll()) {
    const source = element.source?.id;
    const target = element.target?.id;
    if (!source || !target) {
      continue;
    }
    const from = offsets.get(source);
    const to = offsets.get(target);
    if (from && to && from.dx === to.dx && from.dy === to.dy) {
      apply(element.id, from.dx, from.dy);
    }
  }
  return plan.lane;
}

export class LaneCommandsProvider {
  static $inject = ['commandStack'];

  constructor(commandStack: CommandStackLike) {
    commandStack.registerHandler('lane.reorder', LaneReorderHandler as never);
    commandStack.registerHandler('lane.pushResize', LaneResizeHandler as never);
  }
}

/**
 * После удаления дорожки пул совпадает с краями оставшихся дорожек: верх и низ
 * (у вертикального пула — право) обрезаются по дорожкам. Слушатель стоит после
 * DeleteLaneBehavior (500): тот растягивает соседей, но пул не трогает, и без
 * подгонки пул сохраняет прежнюю высоту с пустой полосой.
 */
export class LaneDeleteFitProvider {
  static $inject = ['eventBus', 'elementRegistry', 'modeling'];

  constructor(
    eventBus: {
      on: (
        event: string,
        priority: number,
        handler: (event: {
          context?: {
            shape?: DiagramElement;
            hints?: { nested?: boolean };
          };
        }) => void,
      ) => void;
    },
    elementRegistry: ElementRegistryLike,
    modeling: ModelingLike,
  ) {
    eventBus.on('commandStack.shape.delete.postExecuted', 400, (event) => {
      const lane = event.context?.shape;
      if (lane?.type !== 'bpmn:Lane' || event.context?.hints?.nested) {
        return;
      }
      const ctxEl = event.context as unknown as { oldParent?: DiagramElement };
      const pool = ctxEl.oldParent;
      if (
        !pool ||
        pool.type !== 'bpmn:Participant' ||
        typeof pool.x !== 'number' ||
        typeof pool.y !== 'number' ||
        typeof pool.width !== 'number' ||
        typeof pool.height !== 'number'
      ) {
        return;
      }
      const lanes = elementRegistry
        .getAll()
        .filter(
          (element) =>
            element.type === 'bpmn:Lane' &&
            element.parent === pool &&
            typeof element.x === 'number' &&
            typeof element.y === 'number' &&
            typeof element.width === 'number' &&
            typeof element.height === 'number',
        );
      if (lanes.length === 0) {
        return;
      }
      const isHorizontal = isHorizontalLane({ di: pool.di });
      const bounds = planPoolFit(
        { x: pool.x, y: pool.y, width: pool.width, height: pool.height },
        lanes.map((element) =>
          laneGeometry({
            id: element.id,
            x: element.x!,
            y: element.y!,
            width: element.width!,
            height: element.height!,
            di: element.di,
          }),
        ),
        isHorizontal,
      );
      if (bounds) {
        modeling.resizeShape(pool, bounds);
      }
    });
  }
}

export const laneCommandsModule = {
  __init__: ['laneCommands', 'laneDeleteFit'],
  laneCommands: ['type', LaneCommandsProvider],
  laneDeleteFit: ['type', LaneDeleteFitProvider],
};

export interface ModdleLike {
  create: (type: string, attrs: Record<string, unknown>) => unknown;
}

export interface StageDragState {
  stageId: string;
  pool: StagePool;
  minWidth: number;
  movingElements: DiagramElement[];
  previewElements: { gfx: SVGGElement; transform: string | null }[];
  poolRects: { rect: SVGRectElement; width: number }[];
  preview: StageResizeResult;
}

export interface CommandStackLike {
  undo: () => void;
  redo: () => void;
  canUndo: () => boolean;
  canRedo: () => boolean;
  execute: (event: string, context: Record<string, unknown>) => void;
  registerHandler: (
    event: string,
    handler: new () => {
      execute: (context: BulkPropertiesContext) => DiagramElement[];
      revert: (context: BulkPropertiesContext) => DiagramElement[];
    },
  ) => void;
}

export interface EditorActionsLike {
  trigger: (action: string, options?: Record<string, unknown>) => void;
}

export interface CopyPasteLike {
  paste: (context?: {
    element?: DiagramElement;
    point?: { x: number; y: number };
  }) => DiagramElement[] | undefined;
  duplicate: (
    elements: DiagramElement[],
    context?: { element?: DiagramElement; point?: { x: number; y: number } },
  ) => DiagramElement[] | undefined;
}

export interface ClipboardLike {
  isEmpty: () => boolean;
  get?: () => Record<string, { type?: string; businessObject?: { $type?: string } }[]> | undefined;
}

export interface DirectEditingLike {
  activate: (element: DiagramElement) => void;
  isActive: () => boolean;
  cancel: () => void;
}

export interface MinimapLike {
  toggle: (open?: boolean) => void;
  isOpen: () => boolean;
}

export interface OverlaysLike {
  add: (
    element: string | DiagramElement,
    type: string,
    options: {
      position?: { top?: number; right?: number; bottom?: number; left?: number };
      html: HTMLElement | string;
    },
  ) => string;
  remove: (options?: { type?: string }) => void;
}

export type SaveState =
  { kind: 'saved' } | { kind: 'dirty' } | { kind: 'saving' } | { kind: 'error'; message: string };

export const AUTOSAVE_DEBOUNCE_MS = 1500;
export const LOCAL_DRAFT_DEBOUNCE_MS = 400;
export const LINK_OVERLAY_TYPE = 'bs-link';
