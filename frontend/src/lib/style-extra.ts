/** Дополнительные стили элемента: то, что не выражается нативным biocolor. */

export const BS_ATTR = {
  fontFamily: 'bs:font-family',
  fontSize: 'bs:font-size',
  fontColor: 'bs:font-color',
  fontBold: 'bs:font-bold',
  fontItalic: 'bs:font-italic',
  textAlign: 'bs:text-align',
  textVerticalAlign: 'bs:text-valign',
  textDirection: 'bs:text-direction',
  opacity: 'bs:opacity',
  strokeWidth: 'bs:stroke-width',
  strokeStyle: 'bs:stroke-style',
} as const;

/** Моддл-свойства, объявленные в bs-moddle.json (пишутся как bs:*-атрибуты DI). */
export type ExtendedStyleCarrier = {
  fontFamily?: string;
  fontSize?: string;
  fontColor?: string;
  fontBold?: boolean | string;
  fontItalic?: boolean | string;
  textAlign?: string;
  textVerticalAlign?: string;
  textDirection?: string;
  opacity?: string;
  strokeWidth?: string;
  strokeStyle?: string;
  $attrs?: Record<string, string>;
};

export type ExtendedStylePatch = Record<string, string | boolean | undefined>;

const FONT_FAMILIES = new Set([
  'Inter',
  'Arial',
  'Georgia',
  'Courier New',
  'Times New Roman',
  'system-ui',
]);

const STROKE_STYLES = new Set(['solid', 'dashed', 'dotted']);

function pick(carrier: ExtendedStyleCarrier, key: keyof typeof BS_ATTR): string {
  const attr = carrier.$attrs?.[BS_ATTR[key]];
  if (typeof attr === 'string' && attr !== '') {
    return attr;
  }
  const direct = carrier[key];
  if (typeof direct === 'boolean') {
    return direct ? 'true' : '';
  }
  return typeof direct === 'string' ? direct : '';
}

export function readExtendedStyle(carrier: ExtendedStyleCarrier | undefined): {
  fontFamily: string;
  fontSize: string;
  fontColor: string;
  isBold: boolean;
  isItalic: boolean;
  textAlign: string;
  textVerticalAlign: string;
  textDirection: string;
  opacity: string;
  strokeWidth: string;
  strokeStyle: string;
} {
  const source = carrier ?? {};
  return {
    fontFamily: pick(source, 'fontFamily'),
    fontSize: pick(source, 'fontSize'),
    fontColor: pick(source, 'fontColor'),
    isBold: pick(source, 'fontBold') === 'true',
    isItalic: pick(source, 'fontItalic') === 'true',
    textAlign: pick(source, 'textAlign'),
    textVerticalAlign:
      pick(source, 'textVerticalAlign') === 'top' || pick(source, 'textVerticalAlign') === 'bottom'
        ? pick(source, 'textVerticalAlign')
        : '',
    textDirection:
      pick(source, 'textDirection') === 'vertical' || pick(source, 'textDirection') === 'rotate'
        ? pick(source, 'textDirection')
        : '',
    opacity: pick(source, 'opacity'),
    strokeWidth: pick(source, 'strokeWidth'),
    strokeStyle: pick(source, 'strokeStyle'),
  };
}

/** Превращает патч инспектора в набор bs-атрибутов DI (undefined удаляет). */
export function toStyleAttributes(patch: {
  fontFamily?: string;
  fontSize?: string;
  fontColor?: string;
  isBold?: boolean;
  isItalic?: boolean;
  textAlign?: string;
  textVerticalAlign?: string;
  textDirection?: string;
  opacity?: string;
  strokeWidth?: string;
  strokeStyle?: string;
}): ExtendedStylePatch {
  const attrs: ExtendedStylePatch = {};
  if (patch.fontFamily !== undefined) {
    attrs[BS_ATTR.fontFamily] = sanitizeFontFamily(patch.fontFamily);
  }
  if (patch.fontSize !== undefined) {
    attrs[BS_ATTR.fontSize] = sanitizeFontSize(patch.fontSize);
  }
  if (patch.fontColor !== undefined) {
    attrs[BS_ATTR.fontColor] = sanitizeColor(patch.fontColor);
  }
  if (patch.isBold !== undefined) {
    attrs[BS_ATTR.fontBold] = patch.isBold ? 'true' : undefined;
  }
  if (patch.isItalic !== undefined) {
    attrs[BS_ATTR.fontItalic] = patch.isItalic ? 'true' : undefined;
  }
  if (patch.textAlign !== undefined) {
    attrs[BS_ATTR.textAlign] = sanitizeTextAlign(patch.textAlign);
  }
  if (patch.textVerticalAlign !== undefined) {
    attrs[BS_ATTR.textVerticalAlign] = sanitizeTextVerticalAlign(patch.textVerticalAlign);
  }
  if (patch.textDirection !== undefined) {
    attrs[BS_ATTR.textDirection] = sanitizeTextDirection(patch.textDirection);
  }
  if (patch.opacity !== undefined) {
    attrs[BS_ATTR.opacity] = sanitizeOpacity(patch.opacity);
  }
  if (patch.strokeWidth !== undefined) {
    attrs[BS_ATTR.strokeWidth] = sanitizeStrokeWidth(patch.strokeWidth);
  }
  if (patch.strokeStyle !== undefined) {
    attrs[BS_ATTR.strokeStyle] = STROKE_STYLES.has(patch.strokeStyle)
      ? patch.strokeStyle === 'solid'
        ? ''
        : patch.strokeStyle
      : '';
  }
  return attrs;
}

function sanitizeFontFamily(value: string): string {
  return FONT_FAMILIES.has(value) ? value : '';
}

function sanitizeFontSize(value: string): string {
  const size = Number.parseFloat(value);
  if (!Number.isFinite(size)) {
    return '';
  }
  return String(Math.min(48, Math.max(8, Math.round(size))));
}

function sanitizeTextAlign(value: string): string {
  return value === 'left' || value === 'center' || value === 'right' ? value : '';
}

function sanitizeTextVerticalAlign(value: string): string {
  return value === 'top' || value === 'bottom' ? value : '';
}

function sanitizeTextDirection(value: string): string {
  return value === 'vertical' || value === 'rotate' ? value : '';
}

/**
 * Вертикальный текст или поворот подписи; горизонтальный — штатный вид без стилей.
 * Для вынесенных подписей поворот применяется ко всему фрейму (см.
 * applyExternalLabelLayout), а не к тексту отдельно.
 */
export function applyTextDirection(
  label: SVGTextElement,
  direction: string,
  rotateText = true,
): void {
  // Вертикаль — это поворот всего текстового блока на +90° (начало сверху),
  // а «поворот» — на −90°. Writing-mode на одном <text> с несколькими <tspan>
  // склеивал строки в один столбец, поэтому оба режима задаются трансформом:
  // так многострочный текст сохраняет строки.
  const angle = direction === 'vertical' ? 90 : direction === 'rotate' ? -90 : 0;
  const rotated = rotateText && angle !== 0;
  label.style.writingMode = '';
  label.style.textOrientation = '';
  label.style.transform = rotated ? `rotate(${angle}deg)` : '';
  label.style.transformBox = rotated ? 'fill-box' : '';
  label.style.transformOrigin = rotated ? 'center' : '';
}

function sanitizeColor(value: string): string {
  return /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : '';
}

function sanitizeOpacity(value: string): string {
  const opacity = Number.parseFloat(value);
  if (!Number.isFinite(opacity)) {
    return '';
  }
  const clamped = Math.min(1, Math.max(0.1, Math.round(opacity * 10) / 10));
  return clamped >= 1 ? '' : String(clamped);
}

function sanitizeStrokeWidth(value: string): string {
  const width = Number.parseFloat(value);
  if (!Number.isFinite(width)) {
    return '';
  }
  const clamped = Math.min(6, Math.max(1, Math.round(width)));
  return clamped === 1 ? '' : String(clamped);
}

/** Выравнивает подпись внутри фигуры, не меняя её вертикальное положение. */
function applyTextAlign(gfx: SVGGElement, align: string): void {
  if (align !== 'left' && align !== 'center' && align !== 'right') {
    return;
  }
  const labels = gfx.querySelectorAll<SVGTextElement>('.djs-label');
  if (labels.length === 0) {
    return;
  }
  // Подписи событий и шлюзов вынесены в отдельные фигуры без геометрии:
  // им оставляем штатное центрирование bpmn-js относительно самого элемента.
  const shape = gfx.querySelector<SVGGraphicsElement>(
    '.djs-visual > rect, .djs-visual > circle, .djs-visual > polygon, .djs-visual > ellipse',
  );
  if (!shape) {
    return;
  }
  const width = shape.getBBox().width;
  if (!Number.isFinite(width) || width <= 0) {
    return;
  }
  const padding = Math.min(7, width / 4);
  const x = align === 'left' ? padding : align === 'right' ? width - padding : width / 2;
  const anchor = align === 'left' ? 'start' : align === 'right' ? 'end' : 'middle';
  for (const label of labels) {
    label.setAttribute('text-anchor', anchor);
    for (const line of label.querySelectorAll<SVGTextElement>('tspan')) {
      line.setAttribute('x', String(x));
    }
  }
}

/**
 * Выравнивает подпись по вертикали внутри фигуры. По умолчанию bpmn-js
 * центрирует текст, поэтому явный сдвиг нужен только для top/bottom.
 * Ранее применённый сдвиг снимается перед расчётом нового, чтобы переключение
 * «сверху → по центру» возвращало исходное положение.
 */
function applyTextVerticalAlign(gfx: SVGGElement, align: string): void {
  const shape = gfx.querySelector<SVGGraphicsElement>(
    '.djs-visual > rect, .djs-visual > circle, .djs-visual > polygon, .djs-visual > ellipse',
  );
  const labels = gfx.querySelectorAll<SVGTextElement>('.djs-visual > .djs-label');
  if (labels.length === 0) {
    return;
  }
  for (const label of labels) {
    const previous = Number.parseFloat(label.dataset['bsValignShift'] || '0');
    if (Number.isFinite(previous) && previous !== 0) {
      for (const line of label.querySelectorAll<SVGTextElement>('tspan')) {
        const y = Number.parseFloat(line.getAttribute('y') || '0');
        if (Number.isFinite(y)) {
          line.setAttribute('y', String(y - previous));
        }
      }
    }
    delete label.dataset['bsValignShift'];
  }
  if (!shape || (align !== 'top' && align !== 'bottom')) {
    return;
  }
  const shapeBox = shape.getBBox();
  if (!Number.isFinite(shapeBox.height) || shapeBox.height <= 0) {
    return;
  }
  const padding = Math.min(7, shapeBox.height / 4);
  for (const label of labels) {
    const box = label.getBBox();
    if (!Number.isFinite(box.height) || box.height <= 0) {
      continue;
    }
    const targetTop =
      align === 'top' ? shapeBox.y + padding : shapeBox.y + shapeBox.height - padding - box.height;
    const shift = targetTop - box.y;
    if (!Number.isFinite(shift) || Math.abs(shift) < 0.05) {
      continue;
    }
    for (const line of label.querySelectorAll<SVGTextElement>('tspan')) {
      const y = Number.parseFloat(line.getAttribute('y') || '0');
      if (Number.isFinite(y)) {
        line.setAttribute('y', String(y + shift));
      }
    }
    label.dataset['bsValignShift'] = String(shift);
  }
}

/** Минимальный зазор между вынесенной подписью и контуром фигуры, в px холста. */
const EXTERNAL_LABEL_GAP = 4;
/** Отступ текста от края фигуры — как у встроенных подписей bpmn-js. */
const EXTERNAL_LABEL_PADDING = 7;

type ExternalLabelElement = {
  type?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  di?: {
    label?: {
      bounds?: { x?: number; y?: number; width?: number; height?: number };
    };
    [key: string]: unknown;
  };
  labelTarget?: {
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    waypoints?: unknown;
  };
};

/**
 * Раскладывает подпись, вынесенную bpmn-js под фигуру.
 *
 * Штатно она начинается ровно на нижней границе фигуры, поэтому текст
 * касается контура; добавляем небольшой зазор. Выравнивание берётся
 * с фигуры-владельца, но применяется к тексту внутри фрейма подписи.
 */
export function applyExternalLabelLayout(
  gfx: SVGGElement | undefined,
  element: ExternalLabelElement,
  align: string,
  direction = '',
  valign = '',
): void {
  if (!gfx || element.type !== 'label') {
    return;
  }
  const host = element.labelTarget;
  if (!host) {
    return;
  }

  const rotatesFrame = !host.waypoints && (direction === 'rotate' || direction === 'vertical');
  const frameAngle = direction === 'vertical' ? 90 : -90;
  const label = gfx.querySelector<SVGTextElement>('.djs-label');
  if (!label) {
    return;
  }
  applyTextDirection(label, direction, !rotatesFrame);
  if (typeof element.y !== 'number' || typeof element.x !== 'number') {
    return;
  }

  const textBox = safeTextBox(label);
  const padding =
    host.waypoints || typeof host.width !== 'number'
      ? EXTERNAL_LABEL_PADDING
      : Math.min(EXTERNAL_LABEL_PADDING, host.width / 4);
  // Фрейм расширяем только в DOM: ширину самого элемента не меняем, иначе
  // bpmn-js при следующей отрисовке переразобьёт строки под новую ширину.
  if (textBox) {
    expandLabelFrame(gfx, element, textBox, padding);
  }

  if (host.waypoints) {
    // Подпись связи живёт в собственном фрейме на линии потока: не двигаем её
    // к фигуре, но центрируем строки внутри фрейма.
    layoutLabelText(gfx, element, label, align, textBox, valign);
    return;
  }

  if (textBox) {
    label.style.transform = '';
  }

  let shift = 0;
  if (typeof host.y === 'number' && typeof host.height === 'number') {
    const bottom = host.y + host.height;
    shift = bottom + EXTERNAL_LABEL_GAP - element.y;
    if (shift < 0 || element.y < bottom - 2) {
      shift = 0;
    }
  }

  if (rotatesFrame) {
    const visual = gfx.querySelector<SVGGElement>('.djs-visual');
    if (visual) {
      visual.style.transformBox = 'fill-box';
      visual.style.transformOrigin = 'center';
      visual.style.transform = `translateY(${shift}px) rotate(${frameAngle}deg)`;
    }
    const outline = gfx.querySelector<SVGGElement>('.djs-outline');
    if (outline) {
      outline.style.transformBox = 'fill-box';
      outline.style.transformOrigin = 'center';
      outline.style.transform = `rotate(${frameAngle}deg)`;
    }
  } else {
    const visual = gfx.querySelector<SVGGElement>('.djs-visual');
    if (visual) {
      visual.style.transform = shift > 0 ? `translateY(${shift}px)` : '';
    }
  }

  layoutLabelText(gfx, element, label, align, textBox, valign);
}

/** Раскладывает строки подписи внутри её фрейма. */
function layoutLabelText(
  _gfx: SVGGElement,
  element: ExternalLabelElement,
  label: SVGTextElement,
  align: string,
  textBox?: { x: number; y: number; width: number; height: number } | null,
  valign = '',
): void {
  // Текст выравниваем по рамке самого элемента, а не по увеличенному фрейму:
  // фрейм расширен симметрично, поэтому его центр совпадает с центром
  // элемента. Иначе подпись съезжала вправо от фигуры (у событий — от круга),
  // а ручки ресайза оставались на прежнем месте.
  const frameWidth = element.width;
  const frameHeight = element.height;
  if (typeof frameWidth !== 'number' || frameWidth <= 0) {
    return;
  }
  // Сам элемент не двигаем: пользователь может перетащить фрейм в любое
  // место холста. Пустое значение — штатное центрирование подписи.
  const effectiveAlign = align === 'left' || align === 'right' ? align : 'center';
  const padding = Math.min(EXTERNAL_LABEL_PADDING, frameWidth / 4);
  const target =
    effectiveAlign === 'left'
      ? padding
      : effectiveAlign === 'right'
        ? frameWidth - padding
        : frameWidth / 2;
  const anchor =
    effectiveAlign === 'left' ? 'start' : effectiveAlign === 'right' ? 'end' : 'middle';
  label.setAttribute('text-anchor', anchor);
  // Снимаем прошлый вертикальный сдвиг: иначе при каждом обновлении стиля
  // текст уезжал бы всё дальше, а переключение «сверху → снизу» считалось бы
  // от уже сдвинутой позиции.
  const previous = Number.parseFloat(label.dataset['bsValignShift'] || '0');
  delete label.dataset['bsValignShift'];
  const lines = [...label.querySelectorAll<SVGTextElement>('tspan')];
  if (Number.isFinite(previous) && previous !== 0) {
    for (const line of lines) {
      const y = Number.parseFloat(line.getAttribute('y') || '0');
      if (Number.isFinite(y)) {
        line.setAttribute('y', String(y - previous));
      }
    }
  }
  const baseBox = textBox
    ? {
        ...textBox,
        y: textBox.y - (Number.isFinite(previous) ? previous : 0),
      }
    : null;
  let verticalShift =
    baseBox && typeof frameHeight === 'number'
      ? frameHeight / 2 - (baseBox.y + baseBox.height / 2)
      : 0;
  if (baseBox && typeof frameHeight === 'number' && (valign === 'top' || valign === 'bottom')) {
    const verticalPadding = Math.min(EXTERNAL_LABEL_PADDING, frameHeight / 4);
    const targetTop =
      valign === 'top'
        ? verticalPadding
        : frameHeight - verticalPadding - Math.min(baseBox.height, frameHeight);
    verticalShift = targetTop - baseBox.y;
  }
  for (const line of lines) {
    line.setAttribute('x', String(target));
    if (Math.abs(verticalShift) > 0.1) {
      const y = Number.parseFloat(line.getAttribute('y') ?? '0');
      if (Number.isFinite(y)) {
        line.setAttribute('y', String(y + verticalShift));
      }
    }
  }
  if (Number.isFinite(verticalShift) && Math.abs(verticalShift) > 0.1) {
    label.dataset['bsValignShift'] = String(verticalShift);
  }
}

/**
 * Расширяет видимый фрейм подписи под текст, не меняя геометрию элемента.
 *
 * Ширина элемента остаётся исходной, поэтому bpmn-js при следующей
 * отрисовке переносит строки так же, как раньше. Если записать новую ширину
 * в DI, при перемещении текст переразобьётся на меньшее число строк.
 */
function expandLabelFrame(
  gfx: SVGGElement,
  element: ExternalLabelElement,
  textBox: { x: number; y: number; width: number; height: number },
  padding: number,
): { width: number; height: number } | null {
  if (
    textBox.width <= 0 ||
    textBox.height <= 0 ||
    typeof element.width !== 'number' ||
    typeof element.height !== 'number'
  ) {
    return null;
  }
  const width = Math.max(element.width, Math.ceil(textBox.width + padding * 2));
  const height = Math.max(element.height, Math.ceil(textBox.height + 4));
  // Фрейм растёт симметрично от центра элемента: текст остаётся по центру
  // фигуры, а контур выделения совпадает с рамкой, вокруг которой bpmn-js
  // ставит ручки ресайза. Ширина самого элемента не меняется, поэтому
  // bpmn-js переносит строки как раньше.
  const offsetX = (width - element.width) / 2;
  const offsetY = (height - element.height) / 2;

  // Расширяем hit-область вокруг центра, не меняя transform элемента: так
  // экспорт SVG/PDF остаётся пиксельно совместимым с холстом.
  const hit = gfx.querySelector<SVGRectElement>('.djs-hit');
  if (hit) {
    hit.setAttribute('x', String(-offsetX));
    hit.setAttribute('y', String(-offsetY));
    hit.setAttribute('width', String(width));
    hit.setAttribute('height', String(height));
  }
  // Рамка выделения тоже должна вмещать текст с боковыми отступами, иначе
  // при выравнивании влево/вправо текст визуально вылезает за её границу.
  const outline = gfx.querySelector<SVGRectElement>('.djs-outline');
  if (outline) {
    outline.setAttribute('x', String(-offsetX));
    outline.setAttribute('y', String(-offsetY));
    outline.setAttribute('width', String(width));
    outline.setAttribute('height', String(height));
  }
  return { width, height };
}

function safeTextBox(
  element: SVGTextElement,
): { x: number; y: number; width: number; height: number } | null {
  try {
    const box = element.getBBox();
    return Number.isFinite(box.width) && Number.isFinite(box.height) ? box : null;
  } catch {
    return null;
  }
}

const DASH: Record<string, string | undefined> = {
  solid: undefined,
  dashed: '6 4',
  dotted: '1 3',
};

/** Пунктир группы по умолчанию: как у bpmn-js, но без пустой доли. */
const GROUP_DASH = '10 6';

/** Применяет стили к отрисованному SVG-элементу (gfx из bpmn-js). */
export function applyStyleToGfx(
  gfx: SVGGElement | undefined,
  carrier: ExtendedStyleCarrier | undefined,
  type = '',
  options: { boundaryInterrupting?: boolean; eventSubProcess?: boolean } = {},
): void {
  if (!gfx) {
    return;
  }
  const style = readExtendedStyle(carrier);
  // У аннотации поворот применяется ко всему фрейму: иначе текст
  // переворачивается внутри неподвижного прямоугольника.
  const rotatesFrame =
    (style.textDirection === 'rotate' || style.textDirection === 'vertical') &&
    type === 'bpmn:TextAnnotation';
  const frameAngle = style.textDirection === 'vertical' ? 90 : -90;
  const size = Number.parseFloat(style.fontSize);
  const width = Number.parseFloat(style.strokeWidth);

  gfx.style.opacity = style.opacity
    ? String(Math.min(1, Math.max(0.1, Number(style.opacity))))
    : '';

  for (const label of gfx.querySelectorAll<SVGTextElement>('.djs-label')) {
    label.style.fontFamily = style.fontFamily || '';
    label.style.fontSize = Number.isFinite(size) ? `${size}px` : '';
    label.style.fontWeight = style.isBold ? '700' : '';
    label.style.fontStyle = style.isItalic ? 'italic' : '';
    if (style.fontColor) {
      label.style.fill = style.fontColor;
    } else {
      label.style.removeProperty('fill');
    }
    applyTextDirection(label, style.textDirection, !rotatesFrame);
  }

  const visual = gfx.querySelector<SVGGElement>('.djs-visual');
  const outline = gfx.querySelector<SVGGElement>('.djs-outline');
  if (rotatesFrame) {
    for (const frame of [visual, outline]) {
      if (frame) {
        frame.style.transformBox = 'fill-box';
        frame.style.transformOrigin = 'center';
        frame.style.transform = `rotate(${frameAngle}deg)`;
      }
    }
  } else {
    for (const frame of [visual, outline]) {
      if (frame) {
        frame.style.transform = '';
      }
    }
  }

  applyTextAlign(gfx, style.textAlign);
  applyTextVerticalAlign(gfx, style.textVerticalAlign);

  const dash = style.strokeStyle === 'solid' ? 'none' : DASH[style.strokeStyle];
  // У событийного подпроцесса пунктир — часть нотации bpmn-js на основной
  // рамке. Рамку ищем отдельно: у значка стартового события свой пунктир.
  const eventSubProcessShape =
    type === 'bpmn:SubProcess' && options.eventSubProcess
      ? (visual?.querySelector<SVGElement>(':scope > rect') ?? null)
      : null;
  for (const child of gfx.querySelectorAll<SVGElement>('.djs-visual > *')) {
    if (child instanceof SVGElement) {
      child.style.strokeWidth = Number.isFinite(width) ? String(width) : '';
      if (child === eventSubProcessShape) {
        if (style.strokeStyle === 'solid') {
          child.style.strokeDasharray = 'none';
        } else if (dash !== undefined) {
          child.style.strokeDasharray = dash;
        } else {
          child.style.strokeDasharray = '0, 5.5';
        }
        if (!Number.isFinite(width)) {
          child.style.strokeWidth = '2.5';
        }
      } else if (type === 'bpmn:SubProcess' && options.eventSubProcess) {
        // Значок события внутри подпроцесса сохраняет собственный пунктир.
      } else if (type === 'bpmn:BoundaryEvent') {
        // Пунктир — только у окружности события, не у значка внутри: иконка
        // таймера/ошибки/сообщения должна оставаться целой.
        if (child.tagName !== 'circle') {
          continue;
        }
        // Пунктир непрерывающего граничного события — часть нотации, а не
        // ручной стиль. Возвращаем его даже если слой стилей или тема уже
        // успели сбросить stroke-dasharray. Явные dashed/dotted важнее.
        if (dash !== undefined && style.strokeStyle !== 'solid') {
          child.style.strokeDasharray = dash;
        } else if (options.boundaryInterrupting === false) {
          child.style.strokeDasharray = '6';
        } else if (options.boundaryInterrupting === true) {
          child.style.strokeDasharray = '';
        } else if (style.strokeStyle === 'solid') {
          child.style.strokeDasharray = 'none';
        }
      } else if (dash !== undefined) {
        child.style.strokeDasharray = dash;
      } else if (type === 'bpmn:Group') {
        // Пунктир — часть нотации группы, а не ручной стиль. Возвращаем его,
        // если предыдущий слой стилей или перерисовка после ручного цвета
        // успели сбросить dasharray: иначе рамка станет сплошной.
        if (!child.style.strokeDasharray) {
          child.style.strokeDasharray = GROUP_DASH;
        }
      } else {
        child.style.strokeDasharray = '';
      }
    }
  }
}
