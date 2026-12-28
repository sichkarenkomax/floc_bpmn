import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useParams, useSearchParams } from 'react-router-dom';

import { DiagramEditor } from '../components/DiagramEditor';
import { DiagramTypePicker } from '../components/DiagramTypePicker';
import { OwnerBadge } from '../components/OwnerBadge';
import { ShareDialog } from '../components/ShareDialog';
import { useDiagram } from '../hooks/useDiagram';
import { diagramTypeLabel, updateDiagram, type DiagramSummary } from '../lib/api';
import { getStoredUser } from '../lib/auth';
import { elementIdFromSearch } from '../lib/diagram-links';
import { t } from '../lib/i18n';

type DiagramStatus = 'draft' | 'approved' | 'archived';

type MetaDraft = {
  title: string;
  description: string;
  status: DiagramStatus;
  versionRetentionDays: string;
  versionLimit: string;
};

const STATUS_LABELS: Record<string, string> = {
  draft: t('черновик'),
  approved: t('утверждена'),
  archived: t('в архиве'),
};

function normalizeStatus(value: string): DiagramStatus {
  return value === 'approved' || value === 'archived' ? value : 'draft';
}

function draftFromMeta(meta: DiagramSummary): MetaDraft {
  return {
    title: meta.title,
    description: meta.description ?? '',
    status: normalizeStatus(meta.status),
    versionRetentionDays:
      meta.version_retention_days === null || meta.version_retention_days === undefined
        ? ''
        : String(meta.version_retention_days),
    versionLimit:
      meta.version_limit === null || meta.version_limit === undefined
        ? ''
        : String(meta.version_limit),
  };
}

function DiagramHeader({
  meta,
  draft,
  title,
  onOpenSettings,
  onShare,
  onRename,
  canShare,
  actionsRef,
}: {
  meta: DiagramSummary;
  draft: MetaDraft;
  title: string;
  onOpenSettings: () => void;
  onShare: () => void;
  onRename: (title: string) => void | Promise<void>;
  canShare: boolean;
  actionsRef: (node: HTMLDivElement | null) => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const [value, setValue] = useState(title);
  const cancelled = useRef(false);

  useEffect(() => {
    if (!renaming) {
      setValue(title);
    }
  }, [title, renaming]);

  const finish = () => {
    if (cancelled.current) {
      cancelled.current = false;
      setRenaming(false);
      setValue(title);
      return;
    }
    setRenaming(false);
    const next = value.trim();
    if (next && next !== title) {
      void onRename(next);
    } else {
      setValue(title);
    }
  };

  return (
    <div className="app-topbar__diagram-inner">
      <div className="app-topbar__diagram-head">
        {renaming ? (
          <h1 className="app-topbar__diagram-title app-topbar__diagram-title--editing">
            <input
              className="app-topbar__diagram-title-input"
              aria-label={t('Название диаграммы')}
              maxLength={255}
              value={value}
              autoFocus
              onChange={(event) => setValue(event.target.value)}
              onFocus={(event) => event.currentTarget.select()}
              onBlur={finish}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  event.currentTarget.blur();
                } else if (event.key === 'Escape') {
                  cancelled.current = true;
                  event.currentTarget.blur();
                }
              }}
            />
          </h1>
        ) : (
          <h1 className="app-topbar__diagram-title" title={t('Нажмите, чтобы переименовать')}>
            <button
              type="button"
              className="app-topbar__diagram-title-button"
              onClick={() => {
                setValue(title);
                setRenaming(true);
              }}
            >
              {title}
            </button>
          </h1>
        )}
        <span className={`diagram-card__status diagram-card__status--${draft.status}`}>
          {STATUS_LABELS[draft.status] ?? draft.status}
        </span>
        <span className="app-topbar__diagram-meta">
          <OwnerBadge
            name={meta.owner_name}
            avatar={meta.owner_avatar}
            deleted={meta.owner_deleted}
            className="owner-badge--header"
          />
          <span>{diagramTypeLabel(meta.diagram_type)} · BPMN 2.0</span>
          <span>
            etag: <code>{meta.etag?.slice(0, 12)}</code>
          </span>
        </span>
      </div>
      <div className="app-topbar__diagram-actions">
        {/* Сюда редактор переносит сохранение и экспорт. */}
        <div className="page-head__editor-actions" ref={actionsRef} />
        {canShare ? (
          <button
            type="button"
            className="btn btn--ghost app-topbar__icon-button"
            title={t('Публичные ссылки')}
            aria-label={t('Публичные ссылки')}
            onClick={onShare}
          >
            <span aria-hidden="true">↗</span>
          </button>
        ) : null}
        <button
          type="button"
          className="btn btn--ghost app-topbar__icon-button"
          title={t('Настройки схемы')}
          aria-label={t('Настройки схемы')}
          onClick={onOpenSettings}
        >
          <span aria-hidden="true">⚙</span>
        </button>
        <Link
          className="btn btn--ghost app-topbar__icon-button"
          to="/"
          title={t('К списку')}
          aria-label={t('К списку')}
        >
          <span aria-hidden="true">←</span>
        </Link>
      </div>
    </div>
  );
}

function DiagramWorkspace({
  meta,
  xml,
  focusElementId,
}: {
  meta: DiagramSummary;
  xml: string;
  focusElementId: string | null;
}) {
  const [draft, setDraft] = useState<MetaDraft>(() => draftFromMeta(meta));
  const [title, setTitle] = useState(meta.title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [validateSignal, setValidateSignal] = useState(0);
  const [headerActions, setHeaderActions] = useState<HTMLDivElement | null>(null);
  const headerActionsRef = useCallback((node: HTMLDivElement | null) => {
    setHeaderActions(node);
  }, []);
  const [topbarSlot, setTopbarSlot] = useState<HTMLElement | null>(null);

  useEffect(() => {
    setTopbarSlot(document.getElementById('app-topbar-diagram'));
  }, []);

  useEffect(() => {
    setDraft(draftFromMeta(meta));
    setTitle(meta.title);
  }, [meta]);

  // Название схемы видно во вкладке браузера, а не только в шапке.
  useEffect(() => {
    document.title = title ? `${title} — FLOC` : 'FLOC — Flow Composer';
    return () => {
      document.title = 'FLOC — Flow Composer';
    };
  }, [title]);

  const renameDiagram = async (nextTitle: string) => {
    const trimmed = nextTitle.trim();
    if (!trimmed || trimmed === title) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const updated = await updateDiagram(meta.id, { title: trimmed });
      setTitle(updated.title);
      setDraft((current) => ({ ...current, title: updated.title }));
    } catch {
      setError(t('не удалось переименовать диаграмму'));
    } finally {
      setSaving(false);
    }
  };

  const save = async () => {
    const nextTitle = draft.title.trim();
    if (!nextTitle) {
      setError(t('название не может быть пустым'));
      return;
    }
    const parseLimit = (
      raw: string,
      min: number,
      max: number,
      label: string,
    ): number | null | undefined => {
      const value = raw.trim();
      if (!value) {
        return null;
      }
      const number = Number(value);
      if (!Number.isInteger(number) || number < min || number > max) {
        setError(t('{0}: целое число от {1} до {2}', { 0: label, 1: min, 2: max }));
        return undefined;
      }
      return number;
    };
    const retentionDays = parseLimit(draft.versionRetentionDays, 1, 3650, t('срок хранения'));
    if (retentionDays === undefined) {
      return;
    }
    const versionLimit = parseLimit(draft.versionLimit, 1, 10_000, t('лимит версий'));
    if (versionLimit === undefined) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const updated = await updateDiagram(meta.id, {
        title: nextTitle,
        description: draft.description.trim(),
        status: draft.status,
        version_retention_days: retentionDays,
        version_limit: versionLimit,
      });
      setDraft(draftFromMeta(updated));
      setTitle(updated.title);
      setSettingsOpen(false);
    } catch {
      setError(t('не удалось сохранить настройки'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      {topbarSlot
        ? createPortal(
            <DiagramHeader
              meta={meta}
              draft={draft}
              title={title}
              onOpenSettings={() => setSettingsOpen(true)}
              onShare={() => setShareOpen(true)}
              onRename={renameDiagram}
              canShare={
                getStoredUser() === null ||
                getStoredUser()?.is_admin === true ||
                getStoredUser()?.id === meta.owner_id
              }
              actionsRef={headerActionsRef}
            />,
            topbarSlot,
          )
        : null}
      <DiagramEditor
        diagramId={meta.id}
        ownerId={meta.owner_id}
        initialXml={xml}
        initialEtag={meta.etag}
        focusElementId={focusElementId}
        settingsOpen={settingsOpen}
        onSettingsOpen={() => setSettingsOpen(true)}
        onSettingsClose={() => setSettingsOpen(false)}
        validateSignal={validateSignal}
        onCheck={() => setValidateSignal((value) => value + 1)}
        metaDraft={draft}
        metaSaving={saving}
        metaError={error}
        onMetaChange={(patch) => {
          setDraft((current) => ({ ...current, ...patch }));
          setError(null);
        }}
        onMetaSave={() => void save()}
        headerActions={headerActions}
      />
      <ShareDialog
        open={shareOpen}
        diagramId={meta.id}
        ownerName={meta.owner_name}
        ownerDeleted={meta.owner_deleted}
        canTransfer={
          getStoredUser() === null ||
          getStoredUser()?.is_admin === true ||
          getStoredUser()?.id === meta.owner_id
        }
        currentUserId={getStoredUser()?.id}
        onTransferred={() => window.location.reload()}
        onClose={() => setShareOpen(false)}
      />
    </>
  );
}

export function DiagramPage() {
  const { diagramId = '' } = useParams<{ diagramId: string }>();
  const [searchParams] = useSearchParams();
  const focusElementId = elementIdFromSearch(searchParams.toString());
  const isNew = diagramId === 'new';
  const loadable = useDiagram(isNew ? null : diagramId);

  if (isNew) {
    return (
      <section className="page page--centered">
        <div className="empty-state">
          <span className="page-head__eyebrow">{t('Новая диаграмма')}</span>
          <h1 className="page-head__title">{t('Что моделируем?')}</h1>
          <p className="empty-state__text">
            {t(
              'Процесс описывает последовательность работ, хореография — обмен сообщениями между участниками.',
            )}{' '}
          </p>
          <DiagramTypePicker />
          <Link className="btn btn--ghost" to="/">
            {t('К списку')}{' '}
          </Link>
        </div>
      </section>
    );
  }

  if (loadable.state === 'loading') {
    return (
      <section className="page page--centered">
        <p className="empty-state__text">{t('Загружаю диаграмму…')}</p>
      </section>
    );
  }

  if (loadable.state === 'missing' || loadable.state === 'error') {
    return (
      <section className="page page--centered">
        <div className="empty-state">
          <span className="page-head__eyebrow">{t('Диаграмма')}</span>
          <h1 className="page-head__title">
            {loadable.state === 'missing' ? t('Диаграмма не найдена') : t('Не удалось загрузить')}
          </h1>
          {loadable.state === 'error' ? (
            <p className="empty-state__text">{loadable.message}</p>
          ) : null}
          <Link className="btn btn--primary" to="/">
            {t('К списку')}{' '}
          </Link>
        </div>
      </section>
    );
  }

  const { meta, xml } = loadable.data;

  return (
    <section className="page page--diagram">
      <DiagramWorkspace meta={meta} xml={xml} focusElementId={focusElementId} />
    </section>
  );
}
