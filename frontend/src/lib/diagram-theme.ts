import { t } from './i18n'; /** Цветовые темы оформления схем (1.3.3) с приоритетом ручного стиля (1.3.16). */

export type ThemeId = 'colored' | 'mono' | 'custom';

export type ThemeColors = {
  fill: string;
  stroke: string;
};

export type Category =
  | 'startEvent'
  | 'intermediateEvent'
  | 'endEvent'
  | 'task'
  | 'gateway'
  | 'subprocess'
  | 'data'
  | 'pool';

export type ThemeColorsMap = Record<Category, ThemeColors>;

export type DiagramTheme = {
  id: ThemeId;
  name: string;
  hint: string;
  colors: ThemeColorsMap;
};

/** Категории в порядке показа в редакторе своей темы. */
export const THEME_CATEGORIES: { id: Category; label: string }[] = [
  { id: 'startEvent', label: t('Стартовые события') },
  { id: 'intermediateEvent', label: t('Промежуточные события') },
  { id: 'endEvent', label: t('Завершающие события') },
  { id: 'task', label: t('Задачи') },
  { id: 'gateway', label: t('Шлюзы') },
  { id: 'subprocess', label: t('Подпроцессы') },
  { id: 'data', label: t('Данные') },
  { id: 'pool', label: t('Пулы и дорожки') },
];

export const THEME_IDS: ThemeId[] = ['colored', 'mono'];

/**
 * Новые схемы хранят `colored`/`mono`; старые значения читаем без миграции.
 * Тёплая и холодная темы больше не выбираются, но открываются как цветная.
 */
export function normalizeThemeId(value: unknown): ThemeId | null {
  if (value === 'colored' || value === 'classic' || value === 'warm' || value === 'cool') {
    return 'colored';
  }
  if (value === 'mono' || value === 'none') {
    return 'mono';
  }
  return value === 'custom' ? 'colored' : null;
}

export function isThemeId(value: unknown): value is ThemeId {
  return normalizeThemeId(value) !== null;
}

const BLACK = '#000000';

/** Две выбираемые темы: цветная и чёрно-белая. Все границы чёрные. */
export const THEMES: DiagramTheme[] = [
  {
    id: 'colored',
    name: t('Цветная'),
    hint: t('цветные заливки категорий, все границы чёрные'),
    colors: {
      // Старт и финиш заметнее остальных категорий (1.5.18): светло-зелёный
      // и светло-красный на два шага насыщеннее прежних почти белых заливок.
      startEvent: { fill: '#a7f3d0', stroke: BLACK },
      intermediateEvent: { fill: '#fefce8', stroke: BLACK },
      endEvent: { fill: '#fecaca', stroke: BLACK },
      task: { fill: '#eff6ff', stroke: BLACK },
      gateway: { fill: '#fef9c3', stroke: BLACK },
      subprocess: { fill: '#dbeafe', stroke: BLACK },
      data: { fill: '#f8fafc', stroke: BLACK },
      pool: { fill: '#ffffff', stroke: BLACK },
    },
  },
  {
    id: 'mono',
    name: t('Чёрно-белая'),
    hint: t('белые заливки и чёрные границы для печати и документов'),
    colors: {
      startEvent: { fill: '#ffffff', stroke: BLACK },
      intermediateEvent: { fill: '#ffffff', stroke: BLACK },
      endEvent: { fill: '#ffffff', stroke: BLACK },
      task: { fill: '#ffffff', stroke: BLACK },
      gateway: { fill: '#ffffff', stroke: BLACK },
      subprocess: { fill: '#ffffff', stroke: BLACK },
      data: { fill: '#ffffff', stroke: BLACK },
      pool: { fill: '#ffffff', stroke: BLACK },
    },
  },
];

const COLORED_COLORS = THEMES.find((theme) => theme.id === 'colored')!.colors;

/** Стартовый набор устаревшей «Своей темы»: цветная палитра как база. */
export const DEFAULT_CUSTOM_COLORS: ThemeColorsMap = Object.fromEntries(
  Object.entries(COLORED_COLORS).map(([category, colors]) => [category, { ...colors }]),
) as ThemeColorsMap;

export const CUSTOM_THEME: DiagramTheme = {
  id: 'custom',
  name: t('Своя тема'),
  hint: t('свой набор цветов по категориям, сохраняется вместе со схемой'),
  colors: DEFAULT_CUSTOM_COLORS,
};

/** Готовая тема по id; для `custom` подставляются цвета из документа (1.3.11). */
export function themeById(id: ThemeId, customColors?: ThemeColorsMap | null): DiagramTheme {
  if (id === 'custom') {
    return customColors ? { ...CUSTOM_THEME, colors: customColors } : CUSTOM_THEME;
  }
  return THEMES.find((theme) => theme.id === id) ?? THEMES[0]!;
}

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

/**
 * Разбор `bs:custom-theme`. Возвращает `null`, если атрибут пуст или испорчен:
 * тогда схема открывается с цветами «Классики», а не падает.
 */
export function parseCustomTheme(raw: string | undefined): ThemeColorsMap | null {
  if (!raw) {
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
  const source = parsed as Record<string, unknown>;
  const colors = {} as ThemeColorsMap;
  for (const { id } of THEME_CATEGORIES) {
    const value = source[id];
    if (typeof value !== 'object' || value === null) {
      return null;
    }
    const { fill, stroke } = value as Record<string, unknown>;
    if (typeof fill !== 'string' || typeof stroke !== 'string') {
      return null;
    }
    if (!HEX_COLOR.test(fill) || !HEX_COLOR.test(stroke)) {
      return null;
    }
    colors[id] = { fill, stroke };
  }
  return colors;
}

export function serializeCustomTheme(colors: ThemeColorsMap): string {
  const plain: Record<string, ThemeColors> = {};
  for (const { id } of THEME_CATEGORIES) {
    plain[id] = { fill: colors[id].fill, stroke: colors[id].stroke };
  }
  return JSON.stringify(plain);
}

export function withCustomColor(
  colors: ThemeColorsMap,
  category: Category,
  key: keyof ThemeColors,
  value: string,
): ThemeColorsMap {
  return { ...colors, [category]: { ...colors[category], [key]: value } };
}

export function themeCategoryFor(type: string): Category {
  if (type.endsWith('StartEvent')) {
    return 'startEvent';
  }
  if (type.endsWith('EndEvent')) {
    return 'endEvent';
  }
  if (type.endsWith('Event')) {
    return 'intermediateEvent';
  }
  if (type.endsWith('Gateway')) {
    return 'gateway';
  }
  if (
    type === 'bpmn:SubProcess' ||
    type === 'bpmn:Transaction' ||
    type === 'bpmn:AdHocSubProcess'
  ) {
    return 'subprocess';
  }
  if (
    type === 'bpmn:DataObjectReference' ||
    type === 'bpmn:DataStoreReference' ||
    type === 'bpmn:DataInput' ||
    type === 'bpmn:DataOutput'
  ) {
    return 'data';
  }
  if (type === 'bpmn:Participant' || type === 'bpmn:Lane') {
    return 'pool';
  }
  return 'task';
}

type ColorCarrier = { get?: (name: string) => string | undefined } | undefined;

/**
 * bpmn-js пишет ручной цвет в устаревший `bioc:*`, новые инструменты — в
 * `color:*` из BPMN in Color. Поддерживаем оба, иначе тема перекрывает цвет.
 */
export function manualFill(di: ColorCarrier): string | undefined {
  return di?.get?.('color:background-color') ?? di?.get?.('bioc:fill');
}

export function manualStroke(di: ColorCarrier): string | undefined {
  return di?.get?.('color:border-color') ?? di?.get?.('bioc:stroke');
}

/** Есть ли у элемента ручной цвет: тогда тема его не трогает (1.3.16). */
export function hasManualColor(di: ColorCarrier): boolean {
  return Boolean(manualFill(di) || manualStroke(di));
}

export type LegendItem = { label: string; fill: string; stroke: string };

const LEGEND_LABELS: Record<Category, string> = {
  startEvent: t('Стартовые события'),
  intermediateEvent: t('Промежуточные события'),
  endEvent: t('Завершающие события'),
  task: t('Задачи'),
  gateway: t('Шлюзы'),
  subprocess: t('Подпроцессы'),
  data: t('Данные'),
  pool: t('Пулы и дорожки'),
};

/** Легенда строится по фактическим цветам схемы; ручной цвет важнее темы. */
export function buildLegendItems(
  elements: { type: string; di?: { get?: (name: string) => string | undefined } }[],
  theme: DiagramTheme,
): LegendItem[] {
  const seen = new Map<Category, LegendItem>();
  for (const element of elements) {
    if (element.type.endsWith('Label') || element.type === 'bpmn:Process') {
      continue;
    }
    const category = themeCategoryFor(element.type);
    if (seen.has(category)) {
      continue;
    }
    const fallback = theme.colors[category];
    seen.set(category, {
      label: LEGEND_LABELS[category],
      fill: manualFill(element.di) ?? fallback.fill,
      stroke: manualStroke(element.di) ?? fallback.stroke,
    });
  }
  return (Object.keys(LEGEND_LABELS) as Category[])
    .filter((category) => seen.has(category))
    .map((category) => seen.get(category)!);
}

function ownVisual(gfx: SVGGElement | undefined): SVGGElement | null {
  return gfx?.querySelector<SVGGElement>(':scope > .djs-visual') ?? null;
}

/**
 * Аннотация по нотации: скобка — это граница, а не прямоугольник.
 * Фон остаётся мягким серым, как в Bizagi, и никогда не получает обводку.
 */
export function applyAnnotationStyle(
  gfx: SVGGElement | undefined,
  colors?: { fill?: string; stroke?: string },
): void {
  const visual = ownVisual(gfx);
  if (!visual) {
    return;
  }
  const isNote = Boolean(gfx?.classList.contains('bs-note'));
  for (const child of visual.querySelectorAll<SVGElement>(':scope > *')) {
    if (child.tagName === 'rect') {
      child.style.fill = colors?.fill || '#f8fafc';
      // У заметки FLOC рамка вместо скобки; у BPMN-комментария прямоугольник
      // остаётся без обводки, а границу рисует раскрытая скобка.
      child.style.stroke = isNote ? colors?.stroke || '#64748b' : 'none';
      child.style.strokeWidth = isNote ? '1px' : '';
    } else if (child.tagName === 'path') {
      if (isNote) {
        child.style.display = 'none';
      } else {
        child.style.display = '';
        child.style.fill = 'none';
        child.style.stroke = colors?.stroke || '#000000';
      }
    }
  }
}

/**
 * Группа по нотации — прозрачная рамка пунктиром. bpmn-js задаёт пунктир
 * inline-стилем, который наш слой стилей раньше сбрасывал, а тема заливала
 * фон цветом задачи.
 */
function applyGroupStyle(gfx: SVGGElement, strokeWidth?: string): void {
  const visual = ownVisual(gfx);
  if (!visual) {
    return;
  }
  for (const child of visual.querySelectorAll<SVGElement>(':scope > *')) {
    if (child.tagName === 'text') {
      continue;
    }
    child.style.fill = 'none';
    child.style.stroke = '#000000';
    child.style.strokeDasharray = '10 6';
    if (strokeWidth) {
      child.style.strokeWidth = strokeWidth;
    }
  }
}

/** Красит отрисованный элемент цветами темы, не записывая их в модель. */
export function applyThemeToGfx(
  gfx: SVGGElement | undefined,
  type: string,
  theme: DiagramTheme,
  options?: { strokeWidth?: string },
): void {
  if (!gfx) {
    return;
  }

  // Аннотация по нотации — только раскрытая скобка: bpmn-js кладёт перед ней
  // прозрачный прямоугольник, который тема не должна закрашивать.
  if (type === 'bpmn:TextAnnotation') {
    const isNote = gfx.classList.contains('bs-note');
    applyAnnotationStyle(gfx, {
      fill: theme.id === 'mono' ? '#ffffff' : '#f8fafc',
      stroke: isNote ? '#64748b' : '#000000',
    });
    return;
  }

  if (type === 'bpmn:Group') {
    applyGroupStyle(gfx, options?.strokeWidth);
    return;
  }

  const visual = ownVisual(gfx);
  // У корня (Process/Collaboration) своего .djs-visual нет: без этой проверки
  // querySelectorAll зацепил бы визуалы всех фигур диаграммы и перекрасил их.
  if (!visual) {
    return;
  }

  // Потоки и ассоциации — линии: заливка им не нужна, а обводка по нотации
  // остаётся чёрной независимо от цветовой темы.
  if (type.endsWith('Flow') || type.endsWith('Association')) {
    const isAssociation = type.endsWith('Association');
    // Тонкие потоки и чуть плотнее пунктирные ассоциации; ручная толщина
    // из панели «Стиль» важнее.
    const strokeWidth = options?.strokeWidth?.trim() || (isAssociation ? '1' : '0.7');
    for (const child of visual.querySelectorAll<SVGElement>(':scope > *')) {
      if (child.tagName !== 'text') {
        child.style.stroke = '#000000';
        child.style.fill = 'none';
        child.style.strokeWidth = strokeWidth;
        if (isAssociation) {
          // По нотации связь комментария/данных — точками, а не тире.
          child.style.strokeDasharray = '0 6';
          child.style.strokeLinecap = 'round';
        }
      }
    }
    for (const marker of gfx.querySelectorAll<SVGElement>('.djs-visual defs marker path')) {
      marker.style.stroke = '#000000';
      marker.style.fill = '#000000';
    }
    // Наконечник задан в единицах холста, а не в толщинах линии
    // (по умолчанию markerUnits="strokeWidth"): иначе у тонкого потока
    // стрелка меньше, чем у пунктирной ассоциации толщиной 1.
    for (const marker of gfx.querySelectorAll<SVGElement>('.djs-visual defs marker')) {
      marker.setAttribute('markerUnits', 'userSpaceOnUse');
      marker.setAttribute('markerWidth', '12');
      marker.setAttribute('markerHeight', '12');
    }
    return;
  }

  const category = themeCategoryFor(type);
  const colors = theme.colors[category];
  // Пул и дорожки — это фон: заливка из темы делала бы их белыми плитами
  // поверх холста и прятала бы сетку и элементы соседних пулов.
  const fill = category === 'pool' ? 'none' : colors.fill;
  // У завершающего события по нотации толстая граница; ручная толщина
  // из панели «Стиль» важнее.
  const isEndEvent = type.endsWith('EndEvent');
  // Толстая граница по нотации — только у внешнего круга события.
  // Иконка внутри (terminate, error, message…) рисуется следом и должна
  // оставаться обычной толщины.
  // Красим только основную фигуру элемента. Значки событий, маркеры шлюзов,
  // конверт send task, loop/MI-маркеры и «головы» задач bpmn-js рисует
  // отдельными элементами: их заливка задаёт нотацию (throwing/catch,
  // terminate, multi-instance), поэтому трогать их нельзя.
  const primary = primaryVisualShape(visual);
  if (primary) {
    primary.style.fill = fill;
    primary.style.stroke = colors.stroke;
    if (isEndEvent && !options?.strokeWidth) {
      primary.style.strokeWidth = '4px';
    }
  }
}

/** Основная (фоновая) фигура элемента — первый прямой графический слой. */
export function primaryVisualShape(visual: SVGGElement): SVGElement | null {
  for (const child of visual.querySelectorAll<SVGElement>(':scope > *')) {
    if (
      child.hasAttribute('data-bs-choreo') ||
      child.tagName.toLowerCase() === 'text' ||
      child.classList.contains('djs-label') ||
      child.tagName.toLowerCase() === 'defs'
    ) {
      continue;
    }
    return child;
  }
  return null;
}
