import {
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';

import { ATTRIBUTE_TYPES, type AttributeType } from '../lib/attributes';
import {
  isScriptTaskType,
  isSequenceFlowType,
  isSubProcessType,
  isTaskType,
  isUserTaskType,
  validateElementId,
  type InspectorElement,
  type InspectorPatch,
} from '../lib/inspector';
import { elementTypeLabel } from '../lib/element-types';
import {
  DEFAULT_PROPERTIES_LAYOUT,
  MAX_PROPERTIES_WIDTH,
  MIN_PROPERTIES_WIDTH,
  PROPERTIES_FIELDS,
  PROPERTIES_SECTIONS,
  loadPropertiesLayout,
  moveItem,
  normalizePropertiesLayout,
  reorderItem,
  savePropertiesLayout,
  type PropertiesFieldId,
  type PropertiesLayout,
  type PropertiesSectionId,
} from '../lib/properties-layout';
import { fetchSharedPropertiesLayout, saveSharedPropertiesLayout } from '../lib/api';
import { getStoredUser } from '../lib/auth';
import { FILL_SWATCHES, STROKE_SWATCHES } from '../lib/style-palette';
import { customTypeById, loadCustomTypes } from '../lib/custom-types';
import { isSafeUrl } from '../lib/url';
import { DocumentationEditor } from './DocumentationEditor';
import { Select } from './Select';
import { attributeValuePlaceholder, validateAttributeValue } from '../lib/attributes';
import { t } from '../lib/i18n';

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="inspector__field">
      <span>{label}</span>
      {children}
      {hint ? <small className="inspector__hint">{hint}</small> : null}
    </label>
  );
}

function Checkbox({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="inspector__checkbox">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>{label}</span>
    </label>
  );
}

type ReorderHandlers = {
  onDropSection: (dragged: PropertiesSectionId, target: PropertiesSectionId) => void;
  onMoveSection: (id: PropertiesSectionId, delta: number) => void;
  onDropField: (dragged: PropertiesFieldId, target: PropertiesFieldId) => void;
  onMoveField: (id: PropertiesFieldId, delta: number) => void;
};

/** Ручка перетаскивания: мышь — HTML5 drag, клавиатура — Alt+↑/↓ (1.5.19). */
function DragGrip({
  label,
  scope,
  id,
  onMove,
}: {
  label: string;
  scope: 'section' | 'field';
  id: string;
  onMove: (delta: number) => void;
}) {
  return (
    <button
      type="button"
      className="inspector__grip"
      draggable
      title={t('Перетащить «{0}», Alt+↑/↓ — изменить порядок', { 0: label })}
      aria-label={t('Перетащить «{0}»', { 0: label })}
      onDragStart={(event) => {
        event.stopPropagation();
        event.dataTransfer.setData('text/plain', `${scope}:${id}`);
        event.dataTransfer.effectAllowed = 'move';
      }}
      onKeyDown={(event) => {
        if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) {
          return;
        }
        event.preventDefault();
        onMove(event.key === 'ArrowUp' ? -1 : 1);
      }}
    >
      ⠿
    </button>
  );
}

function dragScope(event: DragEvent): { scope: string; id: string } | null {
  const raw = event.dataTransfer.getData('text/plain');
  const [scope, id] = raw.split(':');
  return scope && id ? { scope, id } : null;
}

function InspectorBlock({
  id,
  label,
  handlers,
  reorder,
  children,
}: {
  id: PropertiesSectionId;
  label: string;
  handlers: ReorderHandlers;
  reorder: boolean;
  children: ReactNode;
}) {
  return (
    <fieldset
      className="inspector__section"
      data-inspector-section={id}
      onDragOver={reorder ? (event) => event.preventDefault() : undefined}
      onDrop={
        reorder
          ? (event) => {
              const dragged = dragScope(event);
              if (dragged?.scope !== 'section') {
                return;
              }
              event.preventDefault();
              handlers.onDropSection(dragged.id as PropertiesSectionId, id);
            }
          : undefined
      }
    >
      <legend>
        {reorder ? (
          <DragGrip
            label={label}
            scope="section"
            id={id}
            onMove={(delta) => handlers.onMoveSection(id, delta)}
          />
        ) : null}
        {label}
      </legend>
      {children}
    </fieldset>
  );
}

function InspectorFieldBlock({
  id,
  label,
  handlers,
  reorder,
  children,
}: {
  id: PropertiesFieldId;
  label: string;
  handlers: ReorderHandlers;
  reorder: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={
        reorder
          ? 'inspector__field-block inspector__field-block--reorder'
          : 'inspector__field-block'
      }
      data-inspector-field={id}
      onDragOver={reorder ? (event) => event.preventDefault() : undefined}
      onDrop={
        reorder
          ? (event) => {
              const dragged = dragScope(event);
              if (dragged?.scope !== 'field') {
                return;
              }
              event.stopPropagation();
              event.preventDefault();
              handlers.onDropField(dragged.id as PropertiesFieldId, id);
            }
          : undefined
      }
    >
      {reorder ? (
        <DragGrip
          label={label}
          scope="field"
          id={id}
          onMove={(delta) => handlers.onMoveField(id, delta)}
        />
      ) : null}
      {children}
    </div>
  );
}

const SECTION_LABELS = new Map(PROPERTIES_SECTIONS.map((item) => [item.id, item.label]));
const FIELD_LABELS = new Map(PROPERTIES_FIELDS.map((item) => [item.id, item.label]));

export function PropertiesPanel({
  element,
  onChange,
  onEnterSubProcess,
  hasDefaultStyle,
  onSaveDefaultStyle,
  onClearDefaultStyle,
  onClose,
  inspectorOpen,
  markdownToolbar,
  stageCount,
  onToggleStages,
}: {
  element: InspectorElement | null;
  onChange: (patch: InspectorPatch) => void;
  onEnterSubProcess: () => void;
  hasDefaultStyle: boolean;
  onSaveDefaultStyle: () => void;
  onClearDefaultStyle: () => void;
  onClose: () => void;
  inspectorOpen: boolean;
  markdownToolbar: boolean;
  stageCount: number;
  onToggleStages: (enabled: boolean) => void;
}) {
  const [idDraft, setIdDraft] = useState(element?.id ?? '');
  const [idError, setIdError] = useState<string | null>(null);
  const [linkDraft, setLinkDraft] = useState(element?.link ?? '');
  const [linkError, setLinkError] = useState<string | null>(null);
  // Пустые строки атрибутов живут только в панели: в модель попадают лишь заполненные.
  const [attrDraft, setAttrDraft] = useState(element?.customProperties ?? []);
  const [layout, setLayout] = useState<PropertiesLayout>(() => loadPropertiesLayout());
  const sharedSaveTimer = useRef<number | null>(null);
  const latestWidth = useRef<PropertiesLayout | null>(null);
  // Перестановка блоков и полей — отдельный режим, чтобы ручки не мешали
  // обычному редактированию. Выбор запоминается между выделениями и сессиями.
  const [reorderMode, setReorderMode] = useState(() => {
    try {
      return window.localStorage.getItem('bpmn-studio.properties-reorder') === 'true';
    } catch {
      return false;
    }
  });
  const toggleReorderMode = () => {
    setReorderMode((current) => {
      const next = !current;
      try {
        window.localStorage.setItem('bpmn-studio.properties-reorder', String(next));
      } catch {
        // Приватный режим: режим просто не запомнится.
      }
      return next;
    });
  };
  const [wide, setWide] = useState(
    () => typeof window === 'undefined' || window.matchMedia('(min-width: 1200px)').matches,
  );

  // 4.11: раскладка принадлежит команде, локальная копия остаётся кэшем
  // на случай недоступного API и приватного режима браузера.
  useEffect(() => {
    const controller = new AbortController();
    void fetchSharedPropertiesLayout(controller.signal)
      .then((response) => {
        // Пока команда не сохранила общую раскладку, не затираем личную.
        if (!response.configured) {
          return;
        }
        const shared = normalizePropertiesLayout(response.layout);
        const saved = savePropertiesLayout(shared);
        setLayout(saved);
      })
      .catch(() => {
        // Сервер недоступен — работаем с локальной раскладкой.
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    setIdDraft(element?.id ?? '');
    setIdError(null);
  }, [element?.id]);

  useEffect(() => {
    setLinkDraft(element?.link ?? '');
    setLinkError(null);
  }, [element?.link]);

  useEffect(() => {
    const query = window.matchMedia('(min-width: 1200px)');
    const listener = () => setWide(query.matches);
    query.addEventListener('change', listener);
    return () => query.removeEventListener('change', listener);
  }, []);

  // Список атрибутов меняется не только из панели (undo, смена выделения),
  // поэтому синхронизируем его с моделью, сохраняя ещё не заполненные строки.
  const attributeKey = JSON.stringify(element?.customProperties ?? []);
  useEffect(() => {
    setAttrDraft((current) => {
      const filled = current.filter((property) => property.name.trim() !== '');
      if (JSON.stringify(filled) === attributeKey) {
        return current;
      }
      return attributeKey
        ? (JSON.parse(attributeKey) as { name: string; value: string; type: AttributeType }[])
        : [];
    });
  }, [attributeKey]);

  const shareLayout = (next: PropertiesLayout) => {
    // 11: общая раскладка принадлежит команде, менять её может только админ.
    if (getStoredUser()?.is_admin !== true) {
      return;
    }
    if (sharedSaveTimer.current !== null) {
      window.clearTimeout(sharedSaveTimer.current);
    }
    sharedSaveTimer.current = window.setTimeout(() => {
      void saveSharedPropertiesLayout(next).catch(() => {
        // Локальная копия уже сохранена; общую можно повторить позже.
      });
    }, 350);
  };

  const persistLayout = (next: PropertiesLayout) => {
    const normalized = savePropertiesLayout(next);
    setLayout(normalized);
    shareLayout(normalized);
  };

  const handlers: ReorderHandlers = {
    onDropSection: (dragged, target) =>
      persistLayout({ ...layout, sections: reorderItem(layout.sections, dragged, target) }),
    onMoveSection: (id, delta) => {
      const from = layout.sections.indexOf(id);
      persistLayout({ ...layout, sections: moveItem(layout.sections, from, delta) });
    },
    onDropField: (dragged, target) =>
      persistLayout({ ...layout, fields: reorderItem(layout.fields, dragged, target) }),
    onMoveField: (id, delta) => {
      const from = layout.fields.indexOf(id);
      persistLayout({ ...layout, fields: moveItem(layout.fields, from, delta) });
    },
  };

  const startResize = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!wide) {
      return;
    }
    event.preventDefault();
    const panel = event.currentTarget.closest('.inspector');
    if (!(panel instanceof HTMLElement)) {
      return;
    }
    const rect = panel.getBoundingClientRect();
    const startX = event.clientX;
    const startWidth = rect.width;

    const onMove = (move: PointerEvent) => {
      const width = Math.round(
        Math.min(
          MAX_PROPERTIES_WIDTH,
          Math.max(MIN_PROPERTIES_WIDTH, startWidth - (move.clientX - startX)),
        ),
      );
      const next = normalizePropertiesLayout({ ...layout, width });
      setLayout(next);
      savePropertiesLayout(next);
      latestWidth.current = next;
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (latestWidth.current !== null) {
        shareLayout(latestWidth.current);
        latestWidth.current = null;
      }
    };
    latestWidth.current = null;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Высота панели всегда занимает всю доступную высоту окна; меняется только ширина.
  const panelStyle = wide ? { width: layout.width } : undefined;
  const resizeHandles = wide ? (
    <button
      type="button"
      className="inspector__resize inspector__resize--left"
      aria-label={t('Изменить ширину панели свойств')}
      title={t('Потяните левую границу, чтобы изменить ширину')}
      onPointerDown={startResize}
    />
  ) : null;

  const commitAttributes = (next: { name: string; value: string; type: AttributeType }[]) => {
    setAttrDraft(next);
    onChange({ customProperties: next });
  };

  if (!element) {
    return (
      <aside
        className={inspectorOpen ? 'inspector inspector--open' : 'inspector'}
        aria-label={t('Свойства элемента')}
        style={panelStyle}
      >
        <div className="inspector__header">
          <h2 className="inspector__title">{t('Свойства')}</h2>
          <button
            type="button"
            className="inspector__close"
            aria-label={t('Закрыть свойства')}
            title={t('Закрыть свойства')}
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <div className="inspector__body">
          <p className="inspector__hint">
            {t(
              'Выберите элемент на холсте. Перетаскивайте фигуры из палитры, соединяйте их через context pad или правую кнопку мыши.',
            )}{' '}
          </p>
          <p className="inspector__hint">
            {t(
              'Правый клик по холсту и по элементу открывает меню действий; комбинации клавиш настраиваются кнопкой «Настройки» на панели.',
            )}{' '}
          </p>
        </div>
        {resizeHandles}
      </aside>
    );
  }

  const commitLink = () => {
    const value = linkDraft.trim();
    if (value && !isSafeUrl(value)) {
      setLinkError(t('http(s)://, mailto: или относительный путь'));
      return;
    }
    setLinkError(null);
    onChange({ link: value });
  };

  const commitId = () => {
    const trimmed = idDraft.trim();
    if (trimmed === element.id) {
      setIdError(null);
      return;
    }
    const error = validateElementId(trimmed);
    if (error) {
      setIdError(error);
      return;
    }
    setIdError(null);
    onChange({ id: trimmed });
  };

  const fieldNodes: Record<PropertiesFieldId, ReactNode> = {
    name: (
      <Field label={t('Название')}>
        <input value={element.name} onChange={(event) => onChange({ name: event.target.value })} />
      </Field>
    ),
    id: (
      <Field label="ID" hint={idError ?? undefined}>
        <input
          value={idDraft}
          onChange={(event) => setIdDraft(event.target.value)}
          onBlur={commitId}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              commitId();
            }
          }}
        />
      </Field>
    ),
    type: (
      <Field label={t('Тип')} hint={element.choreography ? undefined : element.type}>
        <output className="inspector__readonly">
          {element.choreography === 'choreographyTask'
            ? t('Задача хореографии')
            : element.choreography === 'subChoreography'
              ? t('Подхореография')
              : elementTypeLabel(element.type)}
        </output>
      </Field>
    ),
    documentation: (
      <Field
        label={markdownToolbar ? t('Документация (Markdown)') : t('Документация')}
        hint={
          markdownToolbar
            ? t(
                'Поддерживается Markdown: заголовки, списки, **жирный**, ссылки. Справка — «?» на панели.',
              )
            : undefined
        }
      >
        {markdownToolbar ? (
          <DocumentationEditor
            value={element.documentation}
            title={element.name || element.id}
            onChange={(next) => onChange({ documentation: next })}
          />
        ) : (
          <textarea
            rows={3}
            value={element.documentation}
            onChange={(event) => onChange({ documentation: event.target.value })}
          />
        )}
      </Field>
    ),
  };

  // В документе может быть больше двух участников; задача берёт свою пару.
  const choreographyParticipantsAvailable =
    element.choreographyParticipantList.length > 0
      ? element.choreographyParticipantList
      : element.choreographyTaskParticipants;
  const changeChoreographyTaskParticipant = (index: 0 | 1, id: string) => {
    const firstId = element.choreographyTaskParticipants[0]?.id ?? '';
    const secondId = element.choreographyTaskParticipants[1]?.id ?? '';
    const nextIds =
      index === 0
        ? [id, id === secondId ? firstId : secondId]
        : [id === firstId ? secondId : firstId, id];
    const next = nextIds.map(
      (participantId) =>
        choreographyParticipantsAvailable.find(
          (participant) => participant.id === participantId,
        ) ?? { id: participantId, name: participantId },
    );
    onChange({ choreographyTaskParticipants: next });
  };

  const blocks: Partial<Record<PropertiesSectionId, ReactNode>> = {};

  blocks.element = (
    <InspectorBlock
      id="element"
      label={SECTION_LABELS.get('element') ?? t('Элемент')}
      handlers={handlers}
      reorder={reorderMode}
    >
      {layout.fields.map((fieldId) => (
        <InspectorFieldBlock
          key={fieldId}
          id={fieldId}
          label={FIELD_LABELS.get(fieldId) ?? fieldId}
          handlers={handlers}
          reorder={reorderMode}
        >
          {fieldNodes[fieldId]}
        </InspectorFieldBlock>
      ))}
      <Field
        label={t('Ссылка')}
        hint={linkError ?? t('Иконка ↗ на элементе откроет адрес в новой вкладке.')}
      >
        <input
          aria-label={t('Ссылка')}
          value={linkDraft}
          placeholder="https://…"
          onChange={(event) => setLinkDraft(event.target.value)}
          onBlur={commitLink}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              commitLink();
            }
          }}
        />
      </Field>
      {element.choreography === 'choreographyTask' ? (
        <>
          <Field
            label={t('Участник 1')}
            hint={t(
              'Верхняя дорожка задачи. Список общий для документа — пополнить его можно в «Участниках».',
            )}
          >
            <Select
              aria-label={t('Участник 1')}
              value={element.choreographyTaskParticipants[0]?.id ?? ''}
              onChange={(event) => changeChoreographyTaskParticipant(0, event.target.value)}
            >
              {choreographyParticipantsAvailable.map((participant) => (
                <option key={participant.id} value={participant.id}>
                  {participant.name || participant.id}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label={t('Участник 2')}
            hint={t('Нижняя дорожка задачи. Выбор того же участника меняет дорожки местами.')}
          >
            <Select
              aria-label={t('Участник 2')}
              value={element.choreographyTaskParticipants[1]?.id ?? ''}
              onChange={(event) => changeChoreographyTaskParticipant(1, event.target.value)}
            >
              {choreographyParticipantsAvailable.map((participant) => (
                <option key={participant.id} value={participant.id}>
                  {participant.name || participant.id}
                </option>
              ))}
            </Select>
          </Field>
        </>
      ) : element.choreography ? (
        <Field
          label={t('Участники')}
          hint={t('Участники показаны дорожками; править общий список — в «Участниках» на панели.')}
        >
          <output className="inspector__readonly">
            {element.choreographyParticipants || t('участники не заданы')}
          </output>
        </Field>
      ) : null}
      {element.choreography === 'choreographyTask' ? (
        <>
          <Field
            label={t('Инициатор')}
            hint={t('Участник, который отправляет инициирующее сообщение.')}
          >
            <Select
              aria-label={t('Инициатор')}
              value={element.choreographyInitiator}
              onChange={(event) => onChange({ choreographyInitiator: event.target.value })}
            >
              {element.choreographyTaskParticipants.map((participant) => (
                <option key={participant.id} value={participant.id}>
                  {participant.name || participant.id}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label={t('Инициирующее сообщение')}
            hint={t(
              'Название сообщения запроса. Хранится в bpmn:message и не теряется при сохранении.',
            )}
          >
            <input
              aria-label={t('Инициирующее сообщение')}
              value={element.choreographyInitiatingMessage}
              placeholder={t('например, Заказ')}
              onChange={(event) => onChange({ choreographyInitiatingMessage: event.target.value })}
            />
          </Field>
          <Field
            label={t('Сообщение-ответ')}
            hint={t(
              'Необязательный ответ второго участника. Очистите поле, чтобы оставить только запрос.',
            )}
          >
            <input
              aria-label={t('Сообщение-ответ')}
              value={element.choreographyResponseMessage}
              placeholder={t('пусто — без ответа')}
              onChange={(event) => onChange({ choreographyResponseMessage: event.target.value })}
            />
          </Field>
        </>
      ) : null}
      {element.customType ? (
        <Field
          label={t('Свой тип')}
          hint={
            customTypeById(loadCustomTypes(), element.customType)
              ? t('Элемент остаётся стандартным BPMN-узлом: тип хранится в bs:custom-type.')
              : t('Тип не найден в реестре. Элемент сохранён как стандартный BPMN-узел.')
          }
        >
          <output className="inspector__readonly">
            {customTypeById(loadCustomTypes(), element.customType)?.name ??
              t('{0} (не найден)', { 0: element.customType })}
          </output>
        </Field>
      ) : null}
      {element.type === 'bpmn:TextAnnotation' ? (
        element.isNote ? (
          <Field
            label={t('Текст заметки (Markdown)')}
            hint={t(
              'Жирный, курсив, списки, ссылки и код видны на холсте и в экспорте; в других редакторах остаётся обычный текст.',
            )}
          >
            {markdownToolbar ? (
              <DocumentationEditor
                value={element.markdown}
                title={element.name || element.id}
                onChange={(next) => onChange({ markdown: next })}
                preserveLineBreaks
              />
            ) : (
              <textarea
                rows={6}
                value={element.markdown}
                onChange={(event) => onChange({ markdown: event.target.value })}
              />
            )}
          </Field>
        ) : (
          <Field
            label={t('Текст комментария')}
            hint={t('Высота комментария подстраивается под текст после редактирования.')}
          >
            <textarea
              rows={6}
              value={element.markdown}
              onChange={(event) => onChange({ markdown: event.target.value })}
            />
          </Field>
        )
      ) : null}
      {isSubProcessType(element.type) ? (
        <>
          <Checkbox
            label={t('Развёрнут на холсте')}
            checked={element.isExpanded}
            onChange={(checked) => onChange({ isExpanded: checked })}
          />
          <button type="button" className="ghost-button" onClick={onEnterSubProcess}>
            {t('Войти внутрь подпроцесса')}{' '}
          </button>
        </>
      ) : null}
    </InspectorBlock>
  );

  if (element.type === 'bpmn:Participant') {
    blocks.stages = (
      <InspectorBlock id="stages" label={t('Этапы')} handlers={handlers} reorder={reorderMode}>
        <Checkbox
          label={stageCount > 0 ? t('Этапы ({0})', { 0: stageCount }) : t('Этапы')}
          checked={stageCount > 0}
          onChange={onToggleStages}
        />
        <p className="inspector__hint">
          {stageCount > 0
            ? t(
                'Первый этап занимает основную часть пула. Следующий добавляется кнопкой «+» у правой границы последнего этапа или через ПКМ по пулу.',
              )
            : t('Включите, чтобы превратить основную часть пула в первый этап.')}
        </p>
      </InspectorBlock>
    );
  }

  blocks.style = (
    <InspectorBlock id="style" label={t('Стиль')} handlers={handlers} reorder={reorderMode}>
      <div className="inspector__colors">
        {!isSequenceFlowType(element.type) ? (
          <label className="inspector__color">
            <span>{t('Заливка')}</span>
            <input
              type="color"
              value={element.fillColor || '#ffffff'}
              onChange={(event) => onChange({ fillColor: event.target.value })}
            />
          </label>
        ) : null}
        <label className="inspector__color">
          <span>{t('Обводка')}</span>
          <input
            type="color"
            value={element.strokeColor || '#22242a'}
            onChange={(event) => onChange({ strokeColor: event.target.value })}
          />
        </label>
      </div>
      {!isSequenceFlowType(element.type) ? (
        <div className="inspector__swatches" role="group" aria-label={t('Готовые цвета заливки')}>
          {FILL_SWATCHES.map((swatch) => (
            <button
              key={swatch.value}
              type="button"
              className="inspector__swatch"
              style={{ background: swatch.value }}
              title={t('Заливка: {0}', { 0: swatch.name })}
              aria-label={t('Заливка: {0}', { 0: swatch.name })}
              onClick={() => onChange({ fillColor: swatch.value })}
            />
          ))}
        </div>
      ) : null}

      <div className="inspector__swatches" role="group" aria-label={t('Готовые цвета обводки')}>
        {STROKE_SWATCHES.map((swatch) => (
          <button
            key={swatch.value}
            type="button"
            className="inspector__swatch inspector__swatch--stroke"
            style={{ borderColor: swatch.value }}
            title={t('Обводка: {0}', { 0: swatch.name })}
            aria-label={t('Обводка: {0}', { 0: swatch.name })}
            onClick={() => onChange({ strokeColor: swatch.value })}
          />
        ))}
      </div>

      <div className="inspector__style-grid">
        <label className="inspector__mini">
          <span>{t('Шрифт')}</span>
          <Select
            value={element.fontFamily}
            onChange={(event) => onChange({ fontFamily: event.target.value })}
          >
            <option value="">{t('по умолчанию')}</option>
            <option value="Inter">Inter</option>
            <option value="Arial">Arial</option>
            <option value="Georgia">Georgia</option>
            <option value="Times New Roman">Times New Roman</option>
            <option value="Courier New">Courier New</option>
            <option value="system-ui">{t('Системный')}</option>
          </Select>
        </label>
        <label className="inspector__mini">
          <span>{t('Размер')}</span>
          <input
            type="number"
            min={8}
            max={48}
            value={element.fontSize}
            placeholder={t('по умолч.')}
            onChange={(event) => onChange({ fontSize: event.target.value })}
          />
        </label>
        <label className="inspector__mini">
          <span>{t('Цвет текста')}</span>
          <input
            type="color"
            value={element.fontColor || '#22242a'}
            onChange={(event) => onChange({ fontColor: event.target.value })}
          />
        </label>
        <label className="inspector__mini">
          <span>{t('Выравнивание текста')}</span>
          <Select
            value={element.textAlign || 'center'}
            onChange={(event) => onChange({ textAlign: event.target.value })}
          >
            <option value="left">{t('слева')}</option>
            <option value="center">{t('по центру')}</option>
            <option value="right">{t('справа')}</option>
          </Select>
        </label>
        <label className="inspector__mini">
          <span>{t('Выравнивание по вертикали')}</span>
          <Select
            value={element.textVerticalAlign || 'middle'}
            onChange={(event) => onChange({ textVerticalAlign: event.target.value })}
          >
            <option value="middle">{t('по центру')}</option>
            <option value="top">{t('сверху')}</option>
            <option value="bottom">{t('снизу')}</option>
          </Select>
        </label>
        <label className="inspector__mini">
          <span>{t('Направление текста')}</span>
          <Select
            aria-label={t('Направление текста')}
            value={element.textDirection || ''}
            onChange={(event) => onChange({ textDirection: event.target.value })}
          >
            <option value="">{t('горизонтально')}</option>
            <option value="vertical">{t('вертикально')}</option>
            <option value="rotate">{t('поворот')}</option>
          </Select>
        </label>
        <label className="inspector__mini">
          <span>{t('Толщина линии')}</span>
          <input
            type="number"
            min={1}
            max={6}
            value={element.strokeWidth}
            placeholder="1"
            onChange={(event) => onChange({ strokeWidth: event.target.value })}
          />
        </label>
        <label className="inspector__mini">
          <span>{t('Линия')}</span>
          <Select
            value={element.strokeStyle}
            onChange={(event) => onChange({ strokeStyle: event.target.value })}
          >
            <option value="">{t('сплошная')}</option>
            <option value="dashed">{t('пунктир')}</option>
            <option value="dotted">{t('точки')}</option>
          </Select>
        </label>
        <label className="inspector__mini">
          <span>{t('Прозрачность')}</span>
          <Select
            value={element.opacity || '1'}
            onChange={(event) => onChange({ opacity: event.target.value })}
          >
            {['1', '0.9', '0.8', '0.7', '0.6', '0.5', '0.4', '0.3', '0.2', '0.1'].map((value) => (
              <option key={value} value={value}>
                {Math.round(Number(value) * 100)}%
              </option>
            ))}
          </Select>
        </label>
      </div>

      <div className="inspector__checkbox-row">
        <Checkbox
          label={t('Жирный')}
          checked={element.isBold}
          onChange={(checked) => onChange({ isBold: checked })}
        />
        <Checkbox
          label={t('Курсив')}
          checked={element.isItalic}
          onChange={(checked) => onChange({ isItalic: checked })}
        />
      </div>

      <div className="inspector__style-actions">
        <button
          type="button"
          className="ghost-button ghost-button--small"
          disabled={!element.fillColor && !element.strokeColor}
          onClick={() => onChange({ fillColor: '', strokeColor: '' })}
        >
          {t('Сбросить стиль')}{' '}
        </button>
        <button
          type="button"
          className="ghost-button ghost-button--small"
          disabled={!element.fillColor && !element.strokeColor}
          title={t('Новые элементы типа {0} получат этот стиль', { 0: element.type })}
          onClick={onSaveDefaultStyle}
        >
          {t('По умолчанию для типа')}{' '}
        </button>
        {hasDefaultStyle ? (
          <button
            type="button"
            className="ghost-button ghost-button--small"
            onClick={onClearDefaultStyle}
          >
            {t('Убрать умолчание')}{' '}
          </button>
        ) : null}
      </div>
    </InspectorBlock>
  );

  if (!element.choreography) {
    blocks.attributes = (
      <InspectorBlock
        id="attributes"
        label={t('Атрибуты')}
        handlers={handlers}
        reorder={reorderMode}
      >
        {element.customProperties.length === 0 ? (
          <p className="inspector__hint">
            {t(
              'Свои пары «ключ — значение» сохраняются в расширении camunda:properties. Тип значения (строка, число, дата, ссылка) пишется в атрибут bs:type и переживает сохранение.',
            )}{' '}
          </p>
        ) : null}
        <div className="attr-list">
          {attrDraft.map((property, index) => {
            const error = validateAttributeValue(property.type, property.value);
            return (
              <div className="attr-row" key={index}>
                <input
                  aria-label={t('Имя атрибута')}
                  value={property.name}
                  placeholder={t('ключ')}
                  onChange={(event) => {
                    commitAttributes(
                      attrDraft.map((item, itemIndex) =>
                        itemIndex === index ? { ...item, name: event.target.value } : item,
                      ),
                    );
                  }}
                />
                <Select
                  aria-label={t('Тип атрибута')}
                  value={property.type}
                  title={t('Тип значения')}
                  onChange={(event) => {
                    commitAttributes(
                      attrDraft.map((item, itemIndex) =>
                        itemIndex === index
                          ? { ...item, type: event.target.value as AttributeType }
                          : item,
                      ),
                    );
                  }}
                >
                  {ATTRIBUTE_TYPES.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </Select>
                <input
                  aria-label={t('Значение атрибута')}
                  value={property.value}
                  className={error ? 'attr-row__value--invalid' : undefined}
                  placeholder={attributeValuePlaceholder(property.type)}
                  onChange={(event) => {
                    commitAttributes(
                      attrDraft.map((item, itemIndex) =>
                        itemIndex === index ? { ...item, value: event.target.value } : item,
                      ),
                    );
                  }}
                />
                <button
                  type="button"
                  className="ghost-button ghost-button--small"
                  title={t('Удалить атрибут')}
                  aria-label={t('Удалить атрибут')}
                  onClick={() =>
                    commitAttributes(attrDraft.filter((_item, itemIndex) => itemIndex !== index))
                  }
                >
                  ×
                </button>
                {error ? (
                  <p className="attr-row__error" role="alert">
                    {error}
                  </p>
                ) : null}
              </div>
            );
          })}
        </div>
        <button
          type="button"
          className="ghost-button ghost-button--small"
          onClick={() => setAttrDraft([...attrDraft, { name: '', value: '', type: 'string' }])}
        >
          {t('Добавить атрибут')}{' '}
        </button>
      </InspectorBlock>
    );
  }

  if (isUserTaskType(element.type)) {
    blocks.assignee = (
      <InspectorBlock
        id="assignee"
        label={t('Исполнитель')}
        handlers={handlers}
        reorder={reorderMode}
      >
        <Field label="Assignee">
          <input
            value={element.assignee}
            placeholder="user@example.com"
            onChange={(event) => onChange({ assignee: event.target.value })}
          />
        </Field>
        <Field label="Candidate groups">
          <input
            value={element.candidateGroups}
            placeholder="sales, managers"
            onChange={(event) => onChange({ candidateGroups: event.target.value })}
          />
        </Field>
      </InspectorBlock>
    );
  }

  if (isScriptTaskType(element.type)) {
    blocks.script = (
      <InspectorBlock id="script" label={t('Скрипт')} handlers={handlers} reorder={reorderMode}>
        <Field label={t('Формат')}>
          <input
            value={element.scriptFormat}
            placeholder="javascript"
            onChange={(event) => onChange({ scriptFormat: event.target.value })}
          />
        </Field>
        <Field label={t('Тело скрипта')}>
          <textarea
            rows={5}
            value={element.script}
            onChange={(event) => onChange({ script: event.target.value })}
          />
        </Field>
      </InspectorBlock>
    );
  }

  if (isSequenceFlowType(element.type)) {
    blocks.flow = (
      <InspectorBlock id="flow" label={t('Поток')} handlers={handlers} reorder={reorderMode}>
        <Field label={t('Условие (expression)')}>
          <textarea
            rows={3}
            value={element.condition}
            placeholder="approved == true"
            onChange={(event) => onChange({ condition: event.target.value })}
          />
        </Field>
        <Checkbox
          label={t('Поток по умолчанию')}
          checked={element.isDefaultFlow}
          onChange={(checked) => onChange({ isDefaultFlow: checked })}
        />
      </InspectorBlock>
    );
  }

  if (isTaskType(element.type) && !element.choreography) {
    blocks.behavior = (
      <InspectorBlock
        id="behavior"
        label={t('Поведение')}
        handlers={handlers}
        reorder={reorderMode}
      >
        <Field label={t('Мульти-экземпляр / цикл')}>
          <Select
            value={element.loopType}
            onChange={(event) =>
              onChange({
                loopType: event.target.value as 'none' | 'parallel' | 'sequential' | 'loop',
              })
            }
          >
            <option value="none">{t('нет')}</option>
            <option value="parallel">{t('параллельный')}</option>
            <option value="sequential">{t('последовательный')}</option>
            <option value="loop">{t('цикл')}</option>
          </Select>
        </Field>
        {element.loopType === 'parallel' || element.loopType === 'sequential' ? (
          <>
            <Field label={t('Коллекция')}>
              <input
                value={element.collection}
                placeholder="orderItems"
                onChange={(event) => onChange({ collection: event.target.value })}
              />
            </Field>
            <Field label={t('Переменная элемента')}>
              <input
                value={element.elementVariable}
                placeholder="item"
                onChange={(event) => onChange({ elementVariable: event.target.value })}
              />
            </Field>
          </>
        ) : null}
        <Checkbox
          label={t('Компенсация (isForCompensation)')}
          checked={element.isForCompensation}
          onChange={(checked) => onChange({ isForCompensation: checked })}
        />
      </InspectorBlock>
    );
  }

  return (
    <aside
      className={inspectorOpen ? 'inspector inspector--open' : 'inspector'}
      aria-label={t('Свойства элемента')}
      style={panelStyle}
    >
      <div className="inspector__header">
        <h2 className="inspector__title">{t('Свойства')}</h2>
        <div className="inspector__header-actions">
          <button
            type="button"
            className={reorderMode ? 'inspector__mode inspector__mode--active' : 'inspector__mode'}
            aria-pressed={reorderMode}
            aria-label={t('Режим перестановки')}
            title={
              reorderMode
                ? t('Выключить перестановку блоков и полей')
                : t('Включить перестановку блоков и полей')
            }
            onClick={toggleReorderMode}
          >
            ⠿
          </button>
          <button
            type="button"
            className="inspector__close"
            aria-label={t('Закрыть свойства')}
            title={t('Закрыть свойства')}
            onClick={onClose}
          >
            ×
          </button>
        </div>
      </div>
      <div className="inspector__body">
        <p className="inspector__hint">
          <code>{element.id}</code>
        </p>

        {layout.sections.map((sectionId) => {
          const block = blocks[sectionId];
          return block ? <div key={sectionId}>{block}</div> : null;
        })}
      </div>

      {resizeHandles}
    </aside>
  );
}

/** Сброс пользовательской раскладки (используется настройками и тестами). */
export function resetPropertiesLayout(): PropertiesLayout {
  const next = normalizePropertiesLayout(DEFAULT_PROPERTIES_LAYOUT);
  return savePropertiesLayout(next);
}
