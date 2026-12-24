import { useEffect, useState } from 'react';
import type { InspectorElement, InspectorPatch } from '../../lib/inspector';
import { isSequenceFlowType } from '../../lib/inspector';
import { participantInitials, type PresenceParticipant } from '../../lib/presence';
import { formatCombo, type ShortcutAction, type ShortcutMap } from '../../lib/shortcuts';
import { Select } from '../Select';
import { AlignIcon, DirectionIcon, FillColorIcon, StrokeColorIcon } from './editor-modules';
import { t } from '../../lib/i18n';

function VerticalAlignIcon({ value }: { value: '' | 'top' | 'bottom' }) {
  const ys = value === 'top' ? [2.5, 5, 7.5] : value === 'bottom' ? [6.5, 9, 11.5] : [4.5, 7, 9.5];
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <line x1="1.5" x2="1.5" y1="2" y2="14" stroke="currentColor" strokeWidth="1.2" />
      {ys.map((y, index) => (
        <line
          key={index}
          x1="4"
          x2={index === 1 ? 13 : 11}
          y1={y}
          y2={y}
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
      ))}
    </svg>
  );
}

/** Показывает аватар только после декодирования проверенного data URL в blob. */
function ParticipantAvatar({ src, name }: { src?: string | null; name: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!src) {
      setUrl(null);
      return;
    }
    const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(src.trim());
    const mime = match?.[1];
    const encoded = match?.[2];
    if (!mime || !encoded || typeof URL.createObjectURL !== 'function') {
      setUrl(null);
      return;
    }
    try {
      const binary = atob(encoded);
      const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
      const objectUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
      setUrl(objectUrl);
      return () => URL.revokeObjectURL(objectUrl);
    } catch {
      setUrl(null);
    }
  }, [src]);
  return url ? <img src={url} alt="" /> : <>{participantInitials(name)}</>;
}

export interface EditorToolbarProps {
  canUndo: boolean;
  canRedo: boolean;
  shortcuts: ShortcutMap;
  executeAction: (action: ShortcutAction) => void;
  onOpenHistory: () => void;
  onOpenAttachments: () => void;
  onAddTextAnnotation: () => void;
  choreographyDiagram: boolean;
  onOpenParticipants: () => void;
  onOpenCustomTypes: () => void;
  minimapOpen: boolean;
  onOpenTheme: () => void;
  presenceOthers: PresenceParticipant[];
  validationState: string;
  validationStatusLabel: string;
  validationSummaryTitle: string | undefined;
  validationCount: number;
  simulationOpen: boolean;
  onToggleSimulation: () => void;
  warningsOpen: boolean;
  onToggleWarnings: () => void;
  problemsOpen: boolean;
  onToggleProblems: () => void;
  autoLayout: boolean;
  onAutoLayoutChange: (next: boolean) => void;
  commentsOpen: boolean;
  onToggleComments: () => void;
  openComments: number;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
}

export function EditorToolbar({
  canUndo,
  canRedo,
  shortcuts,
  executeAction,
  onOpenHistory,
  onOpenAttachments,
  onAddTextAnnotation,
  choreographyDiagram,
  onOpenParticipants,
  onOpenCustomTypes,
  minimapOpen,
  onOpenTheme,
  presenceOthers,
  validationState,
  validationStatusLabel,
  validationSummaryTitle,
  validationCount,
  simulationOpen,
  onToggleSimulation,
  warningsOpen,
  onToggleWarnings,
  problemsOpen,
  onToggleProblems,
  autoLayout,
  onAutoLayoutChange,
  commentsOpen,
  onToggleComments,
  openComments,
  inspectorOpen,
  onToggleInspector,
}: EditorToolbarProps) {
  return (
    <div
      className="editor-toolbar editor-toolbar--actions"
      role="toolbar"
      aria-label={t('Действия редактора')}
    >
      <div className="editor-toolbar__section" role="group" aria-label={t('Правка')}>
        <span className="editor-toolbar__label">{t('Правка')}</span>
        <button
          type="button"
          className="ghost-button ghost-button--small"
          title={t('Отменить ({0})', { 0: formatCombo(shortcuts.undo) })}
          aria-label={t('Отменить')}
          disabled={!canUndo}
          onClick={() => executeAction('undo')}
        >
          <span aria-hidden="true">↶</span>
        </button>
        <button
          type="button"
          className="ghost-button ghost-button--small"
          title={t('Повторить ({0})', { 0: formatCombo(shortcuts.redo) })}
          aria-label={t('Повторить')}
          disabled={!canRedo}
          onClick={() => executeAction('redo')}
        >
          <span aria-hidden="true">↷</span>
        </button>
        <button
          type="button"
          className="ghost-button ghost-button--small"
          title={t('История версий: сравнить и восстановить')}
          aria-label={t('История версий')}
          onClick={() => onOpenHistory()}
        >
          <span aria-hidden="true">🕘</span>
          <span className="ghost-button__label">{t('История')}</span>
        </button>
        <button
          type="button"
          className="ghost-button ghost-button--small"
          title={t('Вложения схемы или выбранного элемента')}
          aria-label={t('Вложения')}
          onClick={() => onOpenAttachments()}
        >
          <span aria-hidden="true">📎</span>
          <span className="ghost-button__label">{t('Вложения')}</span>
        </button>
      </div>

      <div className="editor-toolbar__section" role="group" aria-label={t('Вставка')}>
        <span className="editor-toolbar__label">{t('Вставка')}</span>
        <button
          type="button"
          className="ghost-button ghost-button--small"
          title={t('Добавить заметку (Markdown); текст правится в «Свойствах»')}
          aria-label={t('Заметка')}
          onClick={onAddTextAnnotation}
        >
          <span aria-hidden="true">🗒</span>
          <span className="ghost-button__label">{t('Заметка')}</span>
        </button>
        {choreographyDiagram ? (
          <button
            type="button"
            className="ghost-button ghost-button--small"
            title={t('Участники хореографии: добавить, переименовать, удалить')}
            aria-label={t('Участники')}
            onClick={() => onOpenParticipants()}
          >
            <span aria-hidden="true">👥</span>
            <span className="ghost-button__label">{t('Участники')}</span>
          </button>
        ) : (
          <button
            type="button"
            className="ghost-button ghost-button--small"
            title={t('Свои элементы: добавить типы и открыть их в палитре')}
            aria-label={t('Свои элементы')}
            onClick={() => onOpenCustomTypes()}
          >
            <span aria-hidden="true">✚</span>
            <span className="ghost-button__label">{t('Свои элементы')}</span>
          </button>
        )}
      </div>

      <div className="editor-toolbar__section" role="group" aria-label={t('Вид')}>
        <span className="editor-toolbar__label">{t('Вид')}</span>
        <button
          type="button"
          className="ghost-button ghost-button--small"
          title={t('Вписать ({0})', { 0: formatCombo(shortcuts.fit) })}
          aria-label={t('Вписать')}
          onClick={() => executeAction('fit')}
        >
          <span aria-hidden="true">⤢</span>
        </button>
        <button
          type="button"
          className={
            minimapOpen
              ? 'ghost-button ghost-button--small ghost-button--active'
              : 'ghost-button ghost-button--small'
          }
          title={t('Мини-карта ({0})', { 0: formatCombo(shortcuts.toggleMinimap) })}
          aria-label={t('Мини-карта')}
          aria-pressed={minimapOpen}
          onClick={() => executeAction('toggleMinimap')}
        >
          <span aria-hidden="true">▦</span>
        </button>
        <button
          type="button"
          className="ghost-button ghost-button--small"
          title={t('Тема')}
          aria-label={t('Тема')}
          onClick={() => onOpenTheme()}
        >
          <span aria-hidden="true">🎨</span>
        </button>
      </div>

      {presenceOthers.length > 0 ? (
        <div className="editor-toolbar__section" role="group" aria-label={t('На схеме')}>
          <span className="editor-toolbar__label">{t('На схеме')}</span>
          <div className="presence-list" aria-live="polite" aria-atomic="true">
            {presenceOthers.map((participant) => (
              <span
                key={participant.connection_id}
                className="presence-avatar"
                role="img"
                title={participant.name}
                aria-label={participant.name}
                style={{ background: participant.color }}
              >
                <ParticipantAvatar src={participant.avatar} name={participant.name} />
              </span>
            ))}
          </div>
        </div>
      ) : null}

      <div className="editor-toolbar__section" role="group" aria-label={t('Проверка')}>
        <span className="editor-toolbar__label">{t('Проверка')}</span>
        <span
          className={`validation-status validation-status--${validationState}`}
          role="status"
          aria-live="polite"
          aria-atomic="true"
          title={validationSummaryTitle}
        >
          {validationStatusLabel}
        </span>
        {choreographyDiagram ? null : (
          <button
            type="button"
            className={
              simulationOpen
                ? 'ghost-button ghost-button--small ghost-button--active'
                : 'ghost-button ghost-button--small'
            }
            title={t('Симуляция процесса: прогон токена по схеме')}
            aria-label={t('Симуляция процесса')}
            aria-pressed={simulationOpen}
            data-simulation-toggle="true"
            onClick={onToggleSimulation}
          >
            <span aria-hidden="true">▶</span>
            <span className="ghost-button__label">{t('Симуляция')}</span>
          </button>
        )}
      </div>

      <div className="editor-toolbar__section" role="group" aria-label={t('Панели')}>
        <span className="editor-toolbar__label">{t('Панели')}</span>
        <button
          type="button"
          className={
            warningsOpen
              ? 'ghost-button ghost-button--small ghost-button--active'
              : 'ghost-button ghost-button--small'
          }
          title={t('Предупреждения и ошибки на холсте (по сохранённой версии)')}
          aria-label={
            validationCount > 0
              ? t('Предупреждения и ошибки: {0}', { 0: validationCount })
              : t('Предупреждения и ошибки')
          }
          aria-pressed={warningsOpen}
          onClick={onToggleWarnings}
        >
          <span aria-hidden="true">⚠</span>
          {validationCount > 0 ? (
            <span
              className="editor-toolbar__count editor-toolbar__count--warning"
              aria-live="polite"
              aria-atomic="true"
            >
              {validationCount}
            </span>
          ) : null}
        </button>
        <button
          type="button"
          className={
            problemsOpen
              ? 'ghost-button ghost-button--small ghost-button--active'
              : 'ghost-button ghost-button--small'
          }
          title={t('Проблемы схемы')}
          aria-label={
            validationCount > 0 ? t('Проблемы: {0}', { 0: validationCount }) : t('Проблемы')
          }
          aria-pressed={problemsOpen}
          onClick={onToggleProblems}
        >
          <span aria-hidden="true">⚑</span>
          {validationCount > 0 ? (
            <span
              className="editor-toolbar__count editor-toolbar__count--warning"
              aria-live="polite"
              aria-atomic="true"
            >
              {validationCount}
            </span>
          ) : null}
        </button>
        <label
          className="editor-toolbar__auto"
          title={t('Вернуть панели на холст и расположить их автоматически')}
        >
          <input
            type="checkbox"
            checked={autoLayout}
            aria-label={t('Автоположение окон')}
            onChange={(event) => onAutoLayoutChange(event.currentTarget.checked)}
          />
          <span>{t('Автоположение')}</span>
        </label>
        <button
          type="button"
          className={
            commentsOpen
              ? 'ghost-button ghost-button--small ghost-button--active'
              : 'ghost-button ghost-button--small'
          }
          title={t('Комментарии')}
          aria-label={t('Комментарии')}
          aria-pressed={commentsOpen}
          onClick={onToggleComments}
        >
          <span aria-hidden="true">💬</span>
          {openComments > 0 ? <span className="editor-toolbar__count">{openComments}</span> : null}
        </button>
        <button
          type="button"
          className={
            inspectorOpen
              ? 'ghost-button ghost-button--small ghost-button--active'
              : 'ghost-button ghost-button--small'
          }
          title={t('Свойства')}
          aria-label={t('Свойства')}
          aria-pressed={inspectorOpen}
          onClick={onToggleInspector}
        >
          <span aria-hidden="true">☰</span>
        </button>
      </div>
    </div>
  );
}

export interface EditorFormatToolbarProps {
  selectedInspector: InspectorElement | null;
  applyPatch: (patch: InspectorPatch) => void;
}

export function EditorFormatToolbar({ selectedInspector, applyPatch }: EditorFormatToolbarProps) {
  return (
    <div
      className="editor-toolbar editor-toolbar--format"
      role="toolbar"
      aria-label={t('Форматирование')}
    >
      <div className="editor-toolbar__section" role="group" aria-label={t('Текст')}>
        <span className="editor-toolbar__label">{t('Текст')}</span>
        {(
          [
            ['left', t('По левому краю')],
            ['center', t('По центру')],
            ['right', t('По правому краю')],
          ] as const
        ).map(([value, title]) => (
          <button
            key={value}
            type="button"
            className={
              (selectedInspector?.textAlign || 'center') === value
                ? 'ghost-button ghost-button--small ghost-button--active'
                : 'ghost-button ghost-button--small'
            }
            disabled={!selectedInspector}
            title={title}
            aria-label={title}
            aria-pressed={(selectedInspector?.textAlign || 'center') === value}
            onClick={() => applyPatch({ textAlign: value })}
          >
            <AlignIcon align={value} />
          </button>
        ))}
        {(
          [
            ['', t('По вертикали: по центру')],
            ['top', t('По вертикали: сверху')],
            ['bottom', t('По вертикали: снизу')],
          ] as const
        ).map(([value, title]) => (
          <button
            key={value || 'middle'}
            type="button"
            className={
              (selectedInspector?.textVerticalAlign || '') === value
                ? 'ghost-button ghost-button--small ghost-button--active'
                : 'ghost-button ghost-button--small'
            }
            disabled={!selectedInspector}
            title={title}
            aria-label={title}
            aria-pressed={(selectedInspector?.textVerticalAlign || '') === value}
            onClick={() => applyPatch({ textVerticalAlign: value })}
          >
            <VerticalAlignIcon value={value} />
          </button>
        ))}
        <span className="editor-toolbar__divider" aria-hidden="true" />
        <button
          type="button"
          className={
            selectedInspector?.isBold
              ? 'ghost-button ghost-button--small ghost-button--active'
              : 'ghost-button ghost-button--small'
          }
          disabled={!selectedInspector}
          aria-pressed={selectedInspector?.isBold ?? false}
          title={t('Жирный текст')}
          onClick={() => applyPatch({ isBold: !selectedInspector?.isBold })}
        >
          <strong>{t('Ж')}</strong>
        </button>
        <button
          type="button"
          className={
            selectedInspector?.isItalic
              ? 'ghost-button ghost-button--small ghost-button--active'
              : 'ghost-button ghost-button--small'
          }
          disabled={!selectedInspector}
          aria-pressed={selectedInspector?.isItalic ?? false}
          title={t('Курсив')}
          onClick={() => applyPatch({ isItalic: !selectedInspector?.isItalic })}
        >
          <em>{t('К')}</em>
        </button>
        <Select
          className="editor-toolbar__size"
          aria-label={t('Размер шрифта')}
          disabled={!selectedInspector}
          value={selectedInspector?.fontSize ?? ''}
          onChange={(event) => applyPatch({ fontSize: event.target.value })}
        >
          <option value="">11</option>
          {[8, 9, 10, 12, 14, 16, 18, 24, 32, 48].map((size) => (
            <option key={size} value={size}>
              {size}
            </option>
          ))}
        </Select>
        <label className="editor-toolbar__color" title={t('Цвет текста')}>
          <span aria-hidden="true">{t('А')}</span>
          <input
            type="color"
            aria-label={t('Цвет текста')}
            disabled={!selectedInspector}
            value={selectedInspector?.fontColor || '#22242a'}
            onChange={(event) => applyPatch({ fontColor: event.target.value })}
          />
        </label>
        <span className="editor-toolbar__divider" aria-hidden="true" />
        {(
          [
            ['', t('Направление текста: горизонтально')],
            ['vertical', t('Направление текста: вертикально')],
            ['rotate', t('Направление текста: поворот')],
          ] as const
        ).map(([value, title]) => (
          <button
            key={value}
            type="button"
            className={
              (selectedInspector?.textDirection || '') === value
                ? 'ghost-button ghost-button--small ghost-button--active'
                : 'ghost-button ghost-button--small'
            }
            disabled={!selectedInspector}
            title={title}
            aria-label={title}
            aria-pressed={(selectedInspector?.textDirection || '') === value}
            onClick={() => applyPatch({ textDirection: value })}
          >
            <DirectionIcon value={value} />
          </button>
        ))}
      </div>
      <div className="editor-toolbar__section" role="group" aria-label={t('Стиль элементов')}>
        <span className="editor-toolbar__label">{t('Стиль')}</span>
        <label className="editor-toolbar__color" title={t('Заливка')}>
          <FillColorIcon />
          <input
            type="color"
            aria-label={t('Заливка')}
            disabled={!selectedInspector || isSequenceFlowType(selectedInspector.type)}
            value={selectedInspector?.fillColor || '#ffffff'}
            onChange={(event) => applyPatch({ fillColor: event.target.value })}
          />
        </label>
        <label className="editor-toolbar__color" title={t('Обводка')}>
          <StrokeColorIcon />
          <input
            type="color"
            aria-label={t('Обводка')}
            disabled={!selectedInspector}
            value={selectedInspector?.strokeColor || '#22242a'}
            onChange={(event) => applyPatch({ strokeColor: event.target.value })}
          />
        </label>
        <span className="editor-toolbar__divider" aria-hidden="true" />
        <Select
          className="editor-toolbar__size editor-toolbar__size--wide"
          aria-label={t('Шрифт')}
          disabled={!selectedInspector}
          value={selectedInspector?.fontFamily ?? ''}
          onChange={(event) => applyPatch({ fontFamily: event.target.value })}
        >
          <option value="">{t('Шрифт')}</option>
          <option value="Inter">Inter</option>
          <option value="Arial">Arial</option>
          <option value="Georgia">Georgia</option>
          <option value="Times New Roman">Times New Roman</option>
          <option value="Courier New">Courier New</option>
          <option value="system-ui">{t('Системный')}</option>
        </Select>
        <label className="editor-toolbar__cell" title={t('Толщина линии')}>
          <span>{t('Толщина')}</span>
          <input
            type="number"
            aria-label={t('Толщина линии')}
            min={1}
            max={6}
            disabled={!selectedInspector}
            value={selectedInspector?.strokeWidth ?? ''}
            placeholder="1"
            onChange={(event) => applyPatch({ strokeWidth: event.target.value })}
          />
        </label>
        <Select
          className="editor-toolbar__size"
          aria-label={t('Линия')}
          disabled={!selectedInspector}
          value={selectedInspector?.strokeStyle ?? ''}
          onChange={(event) => applyPatch({ strokeStyle: event.target.value })}
        >
          <option value="">{t('сплошная')}</option>
          <option value="dashed">{t('пунктир')}</option>
          <option value="dotted">{t('точки')}</option>
        </Select>
        <Select
          className="editor-toolbar__size"
          aria-label={t('Прозрачность')}
          disabled={!selectedInspector}
          value={selectedInspector?.opacity || '1'}
          onChange={(event) => applyPatch({ opacity: event.target.value })}
        >
          {['1', '0.9', '0.8', '0.7', '0.6', '0.5', '0.4', '0.3', '0.2', '0.1'].map((value) => (
            <option key={value} value={value}>
              {Math.round(Number(value) * 100)}%
            </option>
          ))}
        </Select>
        <span className="editor-toolbar__divider" aria-hidden="true" />
        <button
          type="button"
          className="ghost-button ghost-button--small"
          disabled={
            !selectedInspector || (!selectedInspector.fillColor && !selectedInspector.strokeColor)
          }
          onClick={() => applyPatch({ fillColor: '', strokeColor: '' })}
        >
          {t('Сбросить стиль')}{' '}
        </button>
      </div>
    </div>
  );
}
