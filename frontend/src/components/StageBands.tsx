import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

import { stageBounds, stageForPool, type DiagramStage, type StagePool } from '../lib/stages';
import { ContextMenu, type ContextMenuState } from './ContextMenu';
import { t } from '../lib/i18n';

/** Этапы внутри пулов: границы, названия, изменение ширины и сворачивание. */
export function StageBands({
  stages,
  pools,
  viewbox,
  onToggle,
  onAdd,
  onRename,
  onDelete,
  onDocumentation,
  onResizePreview,
  onResizeCommit,
  onResizeCancel,
}: {
  stages: DiagramStage[];
  pools: StagePool[];
  viewbox: { x: number; y: number; width: number; height: number; scale: number };
  onToggle: (stage: DiagramStage) => void;
  onAdd: (stage: DiagramStage) => void;
  onRename: (stage: DiagramStage, name: string) => void;
  onDelete: (stage: DiagramStage) => void;
  onDocumentation: (stage: DiagramStage) => void;
  onResizePreview: (stage: DiagramStage, delta: number) => number;
  onResizeCommit: (stage: DiagramStage, delta: number) => void;
  onResizeCancel: () => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [drag, setDrag] = useState<{ stageId: string; delta: number } | null>(null);
  const [stageMenu, setStageMenu] = useState<ContextMenuState | null>(null);
  const dragRef = useRef<{ stageId: string; startX: number; delta: number } | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Клик в другое место (в том числе по холсту, где mousedown отменяется)
  // завершает редактирование названия этапа.
  useEffect(() => {
    if (!editingId) {
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      const input = inputRef.current;
      if (input && event.target instanceof Node && input.contains(event.target)) {
        return;
      }
      input?.blur();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [editingId]);

  if (stages.length === 0) {
    return null;
  }

  const commitName = (stage: DiagramStage) => {
    const name = draftName.trim();
    if (name && name !== stage.name) {
      onRename(stage, name);
    }
    setEditingId(null);
  };

  const startResize = (event: ReactPointerEvent<HTMLDivElement>, stage: DiagramStage) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { stageId: stage.id, startX: event.clientX, delta: 0 };
    setDrag({ stageId: stage.id, delta: 0 });
  };

  const moveResize = (event: ReactPointerEvent<HTMLDivElement>, stage: DiagramStage) => {
    const current = dragRef.current;
    if (!current || current.stageId !== stage.id) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const scale = Math.max(0.01, viewbox.scale);
    const delta = onResizePreview(stage, (event.clientX - current.startX) / scale);
    current.delta = delta;
    setDrag({ stageId: stage.id, delta });
  };

  const finishResize = (event: ReactPointerEvent<HTMLDivElement>, stage: DiagramStage) => {
    const current = dragRef.current;
    if (!current || current.stageId !== stage.id) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    onResizeCommit(stage, current.delta);
    setDrag(null);
  };

  const cancelResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    onResizeCancel();
    dragRef.current = null;
    setDrag(null);
  };

  const nameEditor = (stage: DiagramStage) => (
    <input
      ref={inputRef}
      className="stage-band__name-input"
      value={draftName}
      aria-label={t('Название этапа «{0}»', { 0: stage.name })}
      autoFocus
      onFocus={(event) => event.target.select()}
      onChange={(event) => setDraftName(event.target.value)}
      onBlur={() => commitName(stage)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commitName(stage);
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          setEditingId(null);
        }
      }}
    />
  );

  // Липкие названия у верхнего края холста: показываем, когда заголовок
  // этапа ушёл за верхнюю границу при панораме или зуме.
  const viewWidth = viewbox.width * viewbox.scale;
  const sticky = stages.flatMap((stage) => {
    const bounds = stageBounds(stage, pools, stages);
    if (!bounds || bounds.width <= 0 || viewbox.scale <= 0) {
      return [];
    }
    const rawLeft = (bounds.x - viewbox.x) * viewbox.scale;
    const top = (bounds.y - viewbox.y) * viewbox.scale;
    const bottom = (bounds.y + bounds.height - viewbox.y) * viewbox.scale;
    const rawRight = rawLeft + bounds.width * viewbox.scale;
    // Ярлык не выходит за свой этап: видимая часть этапа и есть его ширина.
    const left = Math.max(0, rawLeft);
    const width = Math.min(viewWidth, rawRight) - left;
    if (top > -4 || bottom < 24 || width < 32) {
      return [];
    }
    return [{ stage, left, width }];
  });
  const stickyIds = new Set(sticky.map((item) => item.stage.id));

  return (
    <div className="stage-bands" aria-label={t('Этапы схемы')}>
      {stages.map((stage) => {
        const bounds = stageBounds(stage, pools, stages);
        if (!bounds || bounds.width <= 0) {
          return null;
        }
        const samePool = stageForPool(stages, stage.poolId);
        const index = samePool.findIndex((item) => item.id === stage.id);
        const dragIndex =
          drag && samePool.some((item) => item.id === drag.stageId)
            ? samePool.findIndex((item) => item.id === drag.stageId)
            : -1;
        const previewDelta = drag && dragIndex !== -1 && index > dragIndex ? drag.delta : 0;
        const widthDelta = drag?.stageId === stage.id ? drag.delta : 0;
        const left = (bounds.x + previewDelta - viewbox.x) * viewbox.scale;
        const top = (bounds.y - viewbox.y) * viewbox.scale;
        const width = Math.max(1, (bounds.width + widthDelta) * viewbox.scale);
        const height = Math.max(1, bounds.height * viewbox.scale);
        const lastInPool = samePool.at(-1)?.id === stage.id;
        return (
          <section
            key={stage.id}
            className={[
              'stage-band',
              lastInPool ? 'stage-band--last' : '',
              stage.collapsed ? 'stage-band--collapsed' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            style={{ left, top, width, height }}
            data-stage-id={stage.id}
            data-pool-id={stage.poolId}
            data-collapsed={stage.collapsed ? 'true' : 'false'}
            aria-label={t('Этап «{0}»', { 0: stage.name })}
          >
            <svg
              className={['stage-band__line', lastInPool ? 'stage-band__line--pool' : '']
                .filter(Boolean)
                .join(' ')}
              width="16"
              height={height}
              viewBox={`0 0 16 ${height}`}
              aria-hidden="true"
            >
              <path d={`M 8 0 L 8 4 L 15 10 L 8 16 L 8 ${height}`} />
            </svg>
            <div
              className="stage-band__resizer"
              role="separator"
              aria-orientation="vertical"
              aria-label={t('Изменить ширину этапа «{0}»', { 0: stage.name })}
              title={t('Перетащите, чтобы изменить ширину этапа')}
              onPointerDown={(event) => startResize(event, stage)}
              onPointerMove={(event) => moveResize(event, stage)}
              onPointerUp={(event) => finishResize(event, stage)}
              onPointerCancel={cancelResize}
              onLostPointerCapture={cancelResize}
              onClick={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
            />
            <header className="stage-band__header">
              {editingId === stage.id && !stickyIds.has(stage.id) ? (
                nameEditor(stage)
              ) : (
                <button
                  type="button"
                  className="stage-band__name"
                  title={t('{0} — двойной щелчок, чтобы переименовать', { 0: stage.name })}
                  onDoubleClick={() => {
                    setDraftName(stage.name);
                    setEditingId(stage.id);
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    setStageMenu({
                      x: event.clientX,
                      y: event.clientY,
                      items: [
                        {
                          id: 'stage-docs',
                          label: t('Документация этапа…'),
                          icon: 'ⓘ',
                          onSelect: () => onDocumentation(stage),
                        },
                        {
                          id: 'stage-rename',
                          label: t('Переименовать'),
                          icon: '✎',
                          onSelect: () => {
                            setDraftName(stage.name);
                            setEditingId(stage.id);
                          },
                        },
                        { id: 'stage-sep', label: '', separator: true },
                        {
                          id: 'stage-toggle',
                          label: stage.collapsed ? t('Развернуть этап') : t('Свернуть этап'),
                          icon: stage.collapsed ? '▸' : '▾',
                          onSelect: () => onToggle(stage),
                        },
                        { id: 'stage-sep-2', label: '', separator: true },
                        {
                          id: 'stage-delete',
                          label: t('Удалить этап'),
                          icon: '✕',
                          danger: true,
                          onSelect: () => onDelete(stage),
                        },
                      ],
                    });
                  }}
                >
                  {stage.name || t('Без названия')}
                </button>
              )}
              <button
                type="button"
                className="stage-band__docs"
                aria-label={t('Документация этапа «{0}»', { 0: stage.name })}
                aria-haspopup="dialog"
                title={
                  stage.description
                    ? `${stage.description.slice(0, 400)}${stage.description.length > 400 ? '…' : ''}`
                    : t('Документация этапа')
                }
                onClick={() => onDocumentation(stage)}
              >
                ⓘ
              </button>
              {stage.collapsed ? (
                <button
                  type="button"
                  className="stage-band__collapsed-note"
                  title={t('Развернуть этап')}
                  onClick={(event) => {
                    event.stopPropagation();
                    onToggle(stage);
                  }}
                >
                  {t('· свёрнут')}
                </button>
              ) : null}
              <button
                type="button"
                className="stage-band__toggle"
                aria-label={
                  stage.collapsed
                    ? t('Развернуть этап «{0}»', { 0: stage.name })
                    : t('Свернуть этап «{0}»', { 0: stage.name })
                }
                title={stage.collapsed ? t('Развернуть этап') : t('Свернуть этап')}
                onClick={() => onToggle(stage)}
              >
                {stage.collapsed ? '▸' : '▾'}
              </button>
            </header>
            {lastInPool ? (
              <button
                type="button"
                className="stage-band__add"
                aria-label={t('Добавить этап после «{0}»', { 0: stage.name })}
                title={t('Добавить этап')}
                onClick={() => onAdd(stage)}
              >
                +
              </button>
            ) : null}
          </section>
        );
      })}
      {sticky.length > 0 ? (
        <div className="stage-sticky" aria-label={t('Названия этапов')}>
          {sticky.map(({ stage, left, width }) =>
            editingId === stage.id ? (
              <div key={stage.id} className="stage-sticky__editor" style={{ left, width }}>
                {nameEditor(stage)}
              </div>
            ) : (
              <button
                key={stage.id}
                type="button"
                className="stage-sticky__label"
                style={{ left, width }}
                title={t('{0} — двойной щелчок, чтобы переименовать', { 0: stage.name })}
                aria-label={t('Этап «{0}»', { 0: stage.name })}
                data-stage-sticky={stage.id}
                onDoubleClick={() => {
                  setDraftName(stage.name);
                  setEditingId(stage.id);
                }}
              >
                {stage.name || t('Без названия')}
              </button>
            ),
          )}
        </div>
      ) : null}
      <ContextMenu menu={stageMenu} onClose={() => setStageMenu(null)} />
    </div>
  );
}
