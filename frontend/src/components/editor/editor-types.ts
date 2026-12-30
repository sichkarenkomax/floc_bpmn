import type Modeler from 'bpmn-js/lib/Modeler';

import { boxOf, intersects } from '../../lib/render-culling';

export interface ModdleDocumentation {
  text?: string;
}

export interface ModdleLoopCharacteristics {
  $type?: string;
  isSequential?: boolean;
  collection?: string;
  elementVariable?: string;
}

export interface ModdleProperty {
  $type?: string;
  name?: string;
  value?: string;
  type?: unknown;
  $attrs?: Record<string, string>;
  values?: ModdleProperty[];
}

export interface BusinessObject {
  $type: string;
  id: string;
  $parent?: BusinessObject;
  name?: string;
  text?: string;
  markdown?: string;
  $attrs?: Record<string, string>;
  extensionElements?: ModdleProperty;
  documentation?: ModdleDocumentation[];
  assignee?: string;
  candidateGroups?: string;
  script?: string;
  scriptFormat?: string;
  conditionExpression?: { body?: string };
  default?: { id?: string };
  outgoing?: { targetRef?: { $type?: string } }[];
  isForCompensation?: boolean;
  loopCharacteristics?: ModdleLoopCharacteristics;
}

export interface DiagramElement {
  id: string;
  type: string;
  businessObject: BusinessObject;
  di?: {
    isExpanded?: boolean;
    isHorizontal?: boolean;
    fontFamily?: string;
    fontSize?: string;
    fontColor?: string;
    fontBold?: boolean | string;
    fontItalic?: boolean | string;
    opacity?: string;
    strokeWidth?: string;
    strokeStyle?: string;
    $attrs?: Record<string, string>;
    get?: (name: string) => string | undefined;
  };
  parent?: DiagramElement;
  host?: DiagramElement;
  children?: DiagramElement[];
  source?: DiagramElement;
  target?: DiagramElement;
  labelTarget?: DiagramElement;
  waypoints?: unknown[];
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

export interface CanvasLike {
  zoom: (value?: number | 'fit-viewport') => number;
  getLayer: (name: string) => SVGGElement | undefined;
  getRootElement: () => DiagramElement;
  setRootElement: (element: DiagramElement) => void;
  findRoot: (id: string) => DiagramElement | undefined;
  scrollToElement: (element: DiagramElement, padding?: number) => void;
  viewbox: (box?: { x: number; y: number; width: number; height: number }) => {
    x: number;
    y: number;
    width: number;
    height: number;
    scale: number;
  };
  addMarker?: (element: DiagramElement, className: string) => void;
  removeMarker?: (element: DiagramElement, className: string) => void;
}

export interface ElementFactoryLike {
  createShape: (attrs: { type: string; width?: number; height?: number }) => DiagramElement;
}

export interface AutoPlaceLike {
  append: (source: DiagramElement, shape: DiagramElement) => DiagramElement;
}

export interface ModelingLike {
  updateProperties: (element: DiagramElement, properties: Record<string, unknown>) => void;
  updateWaypoints: (connection: DiagramElement, waypoints: { x: number; y: number }[]) => void;
  removeElements: (elements: DiagramElement[]) => void;
  toggleCollapse: (element: DiagramElement) => void;
  addLane: (element: DiagramElement, location: 'top' | 'bottom') => DiagramElement;
  reconnect: (connection: DiagramElement, source: DiagramElement, target: DiagramElement) => void;
  connect: (
    source: DiagramElement,
    target: DiagramElement,
    attrs?: { type?: string },
    hints?: Record<string, unknown>,
  ) => DiagramElement;
  setColor: (elements: DiagramElement[], colors: { fill?: string; stroke?: string }) => void;
  resizeShape: (
    shape: DiagramElement,
    bounds: { x: number; y: number; width: number; height: number },
    minBounds?: { width: number; height: number },
    hints?: { autoResize?: boolean },
  ) => void;
  moveElements: (
    elements: DiagramElement[],
    delta: { x: number; y: number },
    target?: DiagramElement,
  ) => void;
  updateAttachment: (shape: DiagramElement, newHost?: DiagramElement) => void;
  createShape: (
    shape: { type: string; host?: DiagramElement; width?: number; height?: number },
    position: { x: number; y: number },
    target: DiagramElement,
    hints?: { attach?: boolean },
  ) => DiagramElement;
}

export interface LayouterLike {
  layoutConnection: (
    connection: DiagramElement,
    hints: {
      connectionStart?: { x: number; y: number };
      connectionEnd?: { x: number; y: number };
    },
  ) => { x: number; y: number }[];
}

export interface ElementRegistryLike {
  get: (id: string) => DiagramElement | undefined;
  getAll: () => DiagramElement[];
  filter: (predicate: (element: DiagramElement) => boolean) => DiagramElement[];
  getGraphics: (element: DiagramElement) => SVGGElement | undefined;
}

export interface SelectionLike {
  get: () => DiagramElement[];
  select: (elements: DiagramElement[]) => void;
}

export interface ContextPadLike {
  close: () => void;
}

export interface EditorEvent {
  newSelection?: DiagramElement[];
  element?: DiagramElement;
  gfx?: SVGGElement;
  context?: {
    shape?: DiagramElement;
    connection?: DiagramElement;
    element?: DiagramElement;
    newLabel?: string | null;
    direction?: string;
    newBounds?: { x: number; y: number; width: number; height: number };
    frame?: SVGRectElement;
    __bsOldMarkdown?: string;
  };
  active?: { element?: DiagramElement };
  viewbox?: { x: number; y: number; width: number; height: number; scale: number };
  dx?: number;
  dy?: number;
}

export interface EventBusLike {
  on(event: string, handler: (event: EditorEvent) => void): void;
  on(event: string, priority: number, handler: (event: EditorEvent) => void): void;
  off?: (event: string, handler: (event: EditorEvent) => void) => void;
}

/** 6.2: скрывает графику элементов за пределами увеличенного viewport. */
export function installViewportCulling(modeler: Modeler): () => void {
  const registry = modeler.get<ElementRegistryLike>('elementRegistry');
  const canvas = modeler.get<CanvasLike>('canvas');
  const selection = modeler.get<SelectionLike>('selection');
  const eventBus = modeler.get<EventBusLike>('eventBus');
  let frame: number | null = null;

  const apply = () => {
    frame = null;
    const elements = registry.getAll();
    if (elements.length <= 600) {
      for (const element of elements) {
        const gfx = registry.getGraphics(element);
        if (gfx) {
          gfx.style.display = '';
        }
      }
      return;
    }
    const view = canvas.viewbox();
    const padding = Math.max(view.width, view.height) * 0.25;
    const selected = new Set(selection.get().map((element) => element.id));
    for (const element of elements) {
      if (selected.has(element.id)) {
        continue;
      }
      const gfx = registry.getGraphics(element);
      const box = boxOf(element);
      if (gfx && box) {
        gfx.style.display = intersects(box, view, padding) ? '' : 'none';
      }
    }
  };

  const schedule = () => {
    if (frame === null) {
      frame = window.requestAnimationFrame(apply);
    }
  };

  const events = ['canvas.viewbox.changed', 'elements.changed', 'selection.changed'];
  for (const event of events) {
    eventBus.on(event, schedule);
  }
  schedule();

  return () => {
    for (const event of events) {
      eventBus.off?.(event, schedule);
    }
    if (frame !== null) {
      window.cancelAnimationFrame(frame);
      frame = null;
    }
    for (const element of registry.getAll()) {
      const gfx = registry.getGraphics(element);
      if (gfx) {
        gfx.style.display = '';
      }
    }
  };
}
