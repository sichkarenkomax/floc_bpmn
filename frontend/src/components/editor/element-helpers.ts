import type Modeler from 'bpmn-js/lib/Modeler';

import {
  CHOREO_INITIATOR_ATTR,
  choreographyKind,
  isChoreographyMode,
  readChoreographyMessages,
  readChoreographyParticipantRegistry,
  readChoreographyParticipants,
  serializeChoreography,
} from '../../lib/choreography';
import { loadCustomTypes, readCustomTypeId } from '../../lib/custom-types';
import type { DefinitionsLike } from '../../lib/diagram-settings';
import { manualFill, manualStroke } from '../../lib/diagram-theme';
import type { InspectorElement } from '../../lib/inspector';
import {
  hasDiagonalSegment,
  isAssociationDetached,
  orthogonalAssociationWaypoints,
} from '../../lib/association-route';
import {
  moveGroupsToFront,
  renderFrameBackgrounds,
  type FrameGraphics,
} from '../../lib/pool-layout';
import { laneBoundsOutsidePoolHeader } from '../../lib/pool-layout';
import { parseAttributeType } from '../../lib/attributes';
import { isAnnotationNote, readAnnotationMarkdown } from '../../lib/annotation-markdown';
import { readExtendedStyle } from '../../lib/style-extra';
import type { ReplaceEntry } from '../ReplaceMenu';
import type {
  BusinessObject,
  CanvasLike,
  DiagramElement,
  ElementRegistryLike,
  ModelingLike,
} from './editor-types';
import { shapeBounds } from './editor-modules';
import type { CommandStackLike, LayoutPoint } from './editor-modules';

export { shapeBounds };

export function toInspector(
  element: DiagramElement,
  definitions?: DefinitionsLike,
): InspectorElement {
  const bo = element.businessObject;
  const participants = readChoreographyParticipants(bo);
  const messages = readChoreographyMessages(bo);
  const initiating = messages.find((message) => message.kind === 'initiating');
  const response = messages.find((message) => message.kind === 'response');
  const loop = bo.loopCharacteristics;
  const loopType: InspectorElement['loopType'] =
    loop?.$type === 'bpmn:MultiInstanceLoopCharacteristics'
      ? loop.isSequential
        ? 'sequential'
        : 'parallel'
      : loop?.$type === 'bpmn:StandardLoopCharacteristics'
        ? 'loop'
        : 'none';
  const isDefaultFlow =
    bo.$type === 'bpmn:SequenceFlow' && element.source?.businessObject.default?.id === bo.id;

  return {
    id: element.id,
    type: bo.$type,
    name: bo.name ?? '',
    choreography: choreographyKind(bo) ?? '',
    choreographyParticipants: participants.map((participant) => participant.name).join(' → '),
    choreographyParticipantList:
      readChoreographyParticipantRegistry(definitions).length > 0
        ? readChoreographyParticipantRegistry(definitions)
        : participants,
    choreographyTaskParticipants: participants,
    choreographyInitiator: bo.$attrs?.[CHOREO_INITIATOR_ATTR] ?? participants[0]?.id ?? '',
    choreographyInitiatingMessage: initiating?.name ?? '',
    choreographyResponseMessage: response?.name ?? '',
    customType: readCustomTypeId(bo),
    link: bo.$attrs?.['bs:link'] ?? '',
    markdown: readAnnotationMarkdown(bo),
    isNote: isAnnotationNote(bo),
    documentation: bo.documentation?.[0]?.text ?? '',
    assignee: bo.assignee ?? '',
    candidateGroups: bo.candidateGroups ?? '',
    script: bo.script ?? '',
    scriptFormat: bo.scriptFormat ?? '',
    condition: bo.conditionExpression?.body ?? '',
    isDefaultFlow,
    isForCompensation: bo.isForCompensation ?? false,
    isMultiInstance:
      loop?.$type === 'bpmn:MultiInstanceLoopCharacteristics' ||
      loop?.$type === 'bpmn:StandardLoopCharacteristics',
    isSequential: loop?.isSequential ?? false,
    loopType,
    collection: loop?.collection ?? '',
    elementVariable: loop?.elementVariable ?? '',
    isExpanded: element.di?.isExpanded ?? true,
    fillColor: manualFill(element.di) ?? '',
    strokeColor: manualStroke(element.di) ?? '',
    ...readExtendedStyle(element.di),
    customProperties: (bo.extensionElements?.values ?? [])
      .filter((value) => value.$type === 'camunda:Properties')
      .flatMap((value) => value.values ?? [])
      .map((value) => ({
        name: value.name ?? '',
        value: value.value ?? '',
        type: parseAttributeType(value),
      })),
  };
}

/** Возвращает id своих типов из XML, которых нет в локальном реестре. */
export function unknownCustomTypeIds(modeler: Modeler): string[] {
  const known = new Set(loadCustomTypes().map((type) => type.id));
  const unknown = new Set<string>();
  for (const element of modeler.get<ElementRegistryLike>('elementRegistry').getAll()) {
    const id = readCustomTypeId(element.businessObject);
    if (id && !known.has(id)) {
      unknown.add(id);
    }
  }
  return [...unknown];
}

export function findDefinitions(modeler: Modeler): DefinitionsLike | undefined {
  let businessObject: BusinessObject | undefined = modeler
    .get<CanvasLike>('canvas')
    .getRootElement().businessObject;
  while (businessObject) {
    if (businessObject.$type === 'bpmn:Definitions') {
      return businessObject as unknown as DefinitionsLike;
    }
    businessObject = businessObject.$parent;
  }
  return undefined;
}

/**
 * Сериализует диаграмму для хранения: хореография хранится настоящим
 * `bpmn:choreography`, а в памяти bpmn-js она остаётся процессом с маркерами.
 */
export async function saveXmlForStorage(
  modeler: Modeler,
  format: boolean,
): Promise<{ xml?: string }> {
  const result = (await modeler.saveXML({ format })) as { xml?: string };
  if (!result.xml) {
    return result;
  }
  return { ...result, xml: serializeChoreography(result.xml) };
}

/** В хореографии заменять события/шлюзы на задачи процесса нельзя. */
export const PROCESS_ONLY_REPLACE =
  /(?:^|-)(?:task|subprocess|participant|transaction)(?:-|$)|call-activity|ad-hoc/;

/** Цели, допустимые для исходящих потоков событийного шлюза. */
export const EVENT_BASED_TARGETS = new Set([
  'bpmn:ReceiveTask',
  'bpmn:IntermediateCatchEvent',
  'bpmn:BoundaryEvent',
]);

/**
 * Событийный шлюз по правилам BPMN может вести только к событиям и receive
 * task. bpmn-js при такой замене молча удаляет остальные потоки, поэтому
 * вариант скрываем, пока пользователь не исправит цели: иначе связи
 * приходится выстраивать заново.
 */
export function eventBasedReplaceAllowed(element?: DiagramElement): boolean {
  const outgoing = element?.businessObject.outgoing ?? [];
  return outgoing.every((flow) => EVENT_BASED_TARGETS.has(flow.targetRef?.$type ?? ''));
}

export function replaceEntryList(
  entries: Record<string, ReplaceEntry>,
  element?: DiagramElement,
): ReplaceEntry[] {
  return Object.entries(entries)
    .filter(([key]) => !isChoreographyMode() || !PROCESS_ONLY_REPLACE.test(key))
    .filter(
      ([key]) => key !== 'replace-with-event-based-gateway' || eventBasedReplaceAllowed(element),
    )
    .map(([, entry]) => entry);
}

/**
 * Пишет `bs:*` атрибуты одной undo-командой. Штатный modeling.updateProperties
 * не умеет менять содержимое `$attrs`, поэтому используем тот же приём, что и
 * для Markdown заметок.
 */
export function writeChoreographyAttrs(
  modeler: Modeler,
  element: DiagramElement,
  patch: Record<string, string | undefined>,
): void {
  const attrs = (element.businessObject.$attrs ??= {});
  const target = {
    get: (name: string) => attrs[name],
    set: (name: string, value: unknown) => {
      if (value === undefined || value === '') {
        delete attrs[name];
      } else {
        attrs[name] = String(value);
      }
    },
  };
  modeler.get<CommandStackLike>('commandStack').execute('element.updateModdleProperties', {
    element,
    moddleElement: target,
    properties: patch,
  });
}

export function rebuildPalette(modeler: Modeler): void {
  modeler.get<{ _rebuild?: () => void }>('palette')._rebuild?.();
}

/**
 * Bizagi иногда отдаёт дорожку, начинающуюся под заголовком пула. Исправляем
 * геометрию при открытии, иначе подпись дорожки наезжает на имя участника.
 */
export function normalizeImportedLaneBounds(modeler: Modeler): boolean {
  const registry = modeler.get<ElementRegistryLike>('elementRegistry');
  const modeling = modeler.get<ModelingLike>('modeling');
  let changed = false;
  for (const pool of registry.getAll()) {
    if (pool.type !== 'bpmn:Participant') {
      continue;
    }
    const poolBounds = shapeBounds(pool);
    if (!poolBounds) {
      continue;
    }
    for (const lane of pool.children ?? []) {
      if (lane.type !== 'bpmn:Lane') {
        continue;
      }
      const laneBounds = shapeBounds(lane);
      if (!laneBounds) {
        continue;
      }
      const next = laneBoundsOutsidePoolHeader(
        { ...poolBounds, isHorizontal: pool.di?.isHorizontal },
        laneBounds,
      );
      if (next) {
        modeling.resizeShape(lane, next);
        changed = true;
      }
    }
  }
  return changed;
}

/**
 * Пул и его дорожки — фон: держим их группы ниже всех остальных фигур.
 *
 * Перестановки групп мало, когда пулы накладываются друг на друга: фон
 * верхнего пула всё равно рисуется после задач нижнего. Поэтому непрозрачные
 * части рам выносим в отдельный нижний слой, а в исходной группе оставляем
 * только подписи.
 */
export function syncFrameBackgrounds(modeler: Modeler): void {
  const registry = modeler.get<ElementRegistryLike>('elementRegistry');
  const items: FrameGraphics[] = [];
  for (const element of registry.getAll()) {
    const gfx = registry.getGraphics(element);
    if (gfx) {
      items.push({ type: element.type, gfx });
    }
  }
  renderFrameBackgrounds(items);
}

/** Пул и его дорожки — фон: держим их группы ниже всех остальных фигур. */
export function sendPoolsBehindElements(modeler: Modeler): void {
  const registry = modeler.get<ElementRegistryLike>('elementRegistry');
  const groupsByLayer = new Map<Element, Set<Element>>();
  for (const element of registry.getAll()) {
    if (element.type !== 'bpmn:Participant') {
      continue;
    }
    const group = registry.getGraphics(element)?.parentNode;
    const layer = group?.parentNode;
    if (group instanceof Element && layer instanceof Element) {
      const groups = groupsByLayer.get(layer) ?? new Set<Element>();
      groups.add(group);
      groupsByLayer.set(layer, groups);
    }
  }

  for (const [layer, groups] of groupsByLayer) {
    moveGroupsToFront(layer, groups);
  }
}

/**
 * Типы подпроцесса, внутрь которых bpmn-js кладёт фигуры.
 */
const SUBPROCESS_CONTAINER_TYPES = ['bpmn:SubProcess', 'bpmn:Transaction', 'bpmn:AdHocSubProcess'];

function isSubProcessContainer(element: DiagramElement): boolean {
  return SUBPROCESS_CONTAINER_TYPES.includes(element.type);
}

/** Точка внутри рамки фигуры. */
function containsPoint(element: DiagramElement, point: { x: number; y: number }): boolean {
  const { x, y, width, height } = element;
  if (x === undefined || y === undefined || width === undefined || height === undefined) {
    return false;
  }
  return point.x >= x && point.x <= x + width && point.y >= y && point.y <= y + height;
}

/** `child` лежит внутри `parent` по модели. */
function isInside(child: DiagramElement, parent: DiagramElement): boolean {
  let node: DiagramElement | undefined = child.parent;
  while (node) {
    if (node === parent) {
      return true;
    }
    node = node.parent;
  }
  return false;
}

/**
 * Возвращает вставленные фигуры в подпроцесс, если они туда положены.
 * bpmn-js иногда оставляет их в плоскости: тогда фигура рисуется под рамкой
 * подпроцесса («уходит на задний план») и меняет место после перезагрузки.
 */
export function reparentPastedShapes(
  modeler: Modeler,
  canvas: CanvasLike,
  elements: Iterable<DiagramElement> | undefined,
): boolean {
  const root = canvas.getRootElement();
  const registry = modeler.get<ElementRegistryLike>('elementRegistry');
  const modeling = modeler.get<ModelingLike>('modeling');
  const containers = registry
    .getAll()
    .filter(
      (element) =>
        element !== root &&
        isSubProcessContainer(element) &&
        element.di?.isExpanded !== false &&
        isInRoot(element, root),
    )
    .sort((a, b) => (a.width ?? 0) * (a.height ?? 0) - (b.width ?? 0) * (b.height ?? 0));

  let changed = false;
  for (const element of elements ?? []) {
    if (!element || element.waypoints || element.labelTarget) {
      continue;
    }
    if (element.x === undefined || element.y === undefined) {
      continue;
    }
    const width = element.width ?? 0;
    const height = element.height ?? 0;
    const center = { x: element.x + width / 2, y: element.y + height / 2 };
    const target = containers.find(
      (container) =>
        container !== element &&
        !isInside(container, element) &&
        !isInside(element, container) &&
        containsPoint(container, center),
    );
    if (!target) {
      continue;
    }
    modeling.moveElements([element], { x: 0, y: 0 }, target);
    changed = true;
  }
  return changed;
}

/**
 * Контейнер для вставки под курсором. Корень коллаборации для этого не
 * подходит: его ребёнок-задача не попадает в процесс и теряется при сохранении.
 * Подпроцесс берём при любом корне: иначе в схеме без пулов вставка уходит в
 * процесс и оказывается за подпроцессом, а не внутри него.
 */
export function pasteTargetAt(
  modeler: Modeler,
  canvas: CanvasLike,
  point: { x: number; y: number } | undefined,
): DiagramElement {
  const root = canvas.getRootElement();
  const registry = modeler.get<ElementRegistryLike>('elementRegistry');
  const containers = registry
    .getAll()
    .filter(
      (element) =>
        element !== root &&
        ['bpmn:Participant', 'bpmn:Lane', ...SUBPROCESS_CONTAINER_TYPES].includes(element.type) &&
        !(isSubProcessContainer(element) && element.di?.isExpanded === false) &&
        isInRoot(element, root),
    );
  const inside = point
    ? containers
        .filter((element) => containsPoint(element, point))
        .sort((a, b) => (a.width ?? 0) * (a.height ?? 0) - (b.width ?? 0) * (b.height ?? 0))[0]
    : undefined;
  if (inside) {
    return inside;
  }
  // Вне пулов вставляем в первый пул: так элемент остаётся частью процесса.
  return containers.find((element) => element.type === 'bpmn:Participant') ?? root;
}

/** Элемент принадлежит текущей плоскости: другой корень (вложенный подпроцесс) не подойдёт. */
function isInRoot(element: DiagramElement, root: DiagramElement): boolean {
  let node: DiagramElement | undefined = element.parent;
  while (node) {
    if (node === root) {
      return true;
    }
    node = node.parent;
  }
  return false;
}

/**
 * Чинит старые ассоциации при открытии схемы: диагональные сегменты и линии,
 * чьи концы оторвались от фигур (например, после сдвига дорожки на 120 px).
 */
export function normalizeImportedAssociations(modeler: Modeler): boolean {
  const registry = modeler.get<ElementRegistryLike>('elementRegistry');
  const modeling = modeler.get<ModelingLike>('modeling');
  let changed = false;
  for (const element of registry.getAll()) {
    if (!element.type.endsWith('Association')) {
      continue;
    }
    const sourceBounds = shapeBounds(element.source);
    const targetBounds = shapeBounds(element.target);
    if (!sourceBounds || !targetBounds) {
      continue;
    }
    const current = (element.waypoints ?? []) as LayoutPoint[];
    const expected = orthogonalAssociationWaypoints(sourceBounds, targetBounds);
    if (!hasDiagonalSegment(current) && !isAssociationDetached(current, expected)) {
      continue;
    }
    modeling.updateWaypoints(element, expected);
    changed = true;
  }
  return changed;
}

export function findElementAt(
  target: EventTarget | null,
  registry: ElementRegistryLike,
): DiagramElement | null {
  if (!(target instanceof Element)) {
    return null;
  }
  const host = target.closest('[data-element-id]');
  const id = host?.getAttribute('data-element-id');
  return id ? (registry.get(id) ?? null) : null;
}
