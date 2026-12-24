import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { BulkAccessDialog } from '../components/BulkAccessDialog';
import { ContextMenu, type ContextMenuItem } from '../components/ContextMenu';
import { DiagramTypePicker } from '../components/DiagramTypePicker';
import { FolderDialog } from '../components/FolderDialog';
import { OwnerBadge } from '../components/OwnerBadge';
import { SelectMenu } from '../components/SelectMenu';
import { useDiagramList } from '../hooks/useDiagram';
import {
  ApiError,
  bulkDiagrams,
  createDiagram,
  createFolder,
  deleteFolder,
  diagramTypeLabel,
  fetchFolders,
  moveFolder,
  renameFolder,
  updateDiagram,
  type DiagramSummary,
  type FolderSummary,
} from '../lib/api';
import {
  LIBRARY_SORT_LABELS,
  filterFolders,
  folderPath,
  folderSubtreeIds,
  foldersAtLevel,
  loadLibraryPrefs,
  saveLibraryPrefs,
  visibleDiagrams,
  type LibrarySort,
  type LibraryView,
} from '../lib/library-view';
import { getStoredUser } from '../lib/auth';
import { syncPreferencesToAccount } from '../lib/preferences';
import { t } from '../lib/i18n';

const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
const TRASH_RETENTION_DAYS = 30;

const STATUS_LABELS: Record<string, string> = {
  draft: t('Черновик'),
  approved: t('Утверждена'),
  archived: t('В архиве'),
};

function statusClass(value: string): string {
  return value === 'approved' || value === 'archived' ? value : 'draft';
}

function formatDate(value: string): string {
  return new Date(value).toLocaleDateString('ru-RU', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function trashDeadline(deletedAt: string): string {
  const deadline = new Date(deletedAt);
  deadline.setDate(deadline.getDate() + TRASH_RETENTION_DAYS);
  return formatDate(deadline.toISOString());
}

function importTitle(fileName: string): string {
  const base = fileName.replace(/\.(bpmn|xml)$/i, '').trim();
  return (base || t('Импортированный процесс')).slice(0, 255);
}

function importErrorMessage(reason: unknown): string {
  if (reason instanceof ApiError) {
    const payload = reason.detail as
      | {
          detail?: {
            code?: string;
            message?: string;
            line?: number | null;
            column?: number | null;
          };
        }
      | undefined;
    const detail = payload?.detail;
    if (detail?.message) {
      const position = detail.line
        ? t(' (строка {0}{1})', {
            0: detail.line,
            1: detail.column ? `, колонка ${detail.column}` : '',
          })
        : '';
      return `${detail.message}${position}`;
    }
    if (detail?.code) {
      return t('Импорт отклонён: {0}', { 0: detail.code });
    }
  }
  return reason instanceof Error ? reason.message : t('не удалось импортировать BPMN');
}

function errorMessage(reason: unknown): string {
  if (reason instanceof ApiError) {
    const payload = reason.detail as { detail?: string | { message?: string } } | undefined;
    const detail = payload?.detail;
    if (typeof detail === 'string') {
      return detail;
    }
    if (detail?.message) {
      return detail.message;
    }
  }
  return reason instanceof Error ? reason.message : t('не удалось выполнить действие');
}

export function DiagramListPage() {
  const navigate = useNavigate();
  const [trashed, setTrashed] = useState(false);
  const [mine, setMine] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const loadable = useDiagramList({ trashed, mine, reloadKey });
  const [importing, setImporting] = useState(false);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const [fileDragOver, setFileDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const importInput = useRef<HTMLInputElement>(null);
  const [prefs, setPrefs] = useState(loadLibraryPrefs);
  const [query, setQuery] = useState('');
  const [folderFilter, setFolderFilter] = useState('all');
  const [folders, setFolders] = useState<FolderSummary[]>([]);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [moveTarget, setMoveTarget] = useState('');
  const [folderDialog, setFolderDialog] = useState<
    { mode: 'create' } | { mode: 'rename'; folder: FolderSummary } | null
  >(null);
  const [folderBusy, setFolderBusy] = useState(false);
  const [folderError, setFolderError] = useState<string | null>(null);
  const [multiSelect, setMultiSelect] = useState(false);
  const [draggedDiagrams, setDraggedDiagrams] = useState<string[]>([]);
  const [draggedFolder, setDraggedFolder] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [accessIds, setAccessIds] = useState<string[] | null>(null);
  const [diagramMenu, setDiagramMenu] = useState<{
    x: number;
    y: number;
    items: ContextMenuItem[];
  } | null>(null);
  const [diagramDialog, setDiagramDialog] = useState<{
    kind: 'rename' | 'status' | 'move';
    diagram: DiagramSummary;
  } | null>(null);
  const [diagramDialogValue, setDiagramDialogValue] = useState('');
  const [diagramDialogBusy, setDiagramDialogBusy] = useState(false);
  const [diagramDialogError, setDiagramDialogError] = useState<string | null>(null);
  const storedUser = getStoredUser();
  const canManageAccess = storedUser === null || storedUser.is_admin;

  const allItems = loadable.state === 'ready' ? loadable.data.items : null;
  const items = useMemo(() => allItems ?? [], [allItems]);
  const folderNames = useMemo(
    () => new Map(folders.map((folder) => [folder.id, folder.name])),
    [folders],
  );
  const visible = useMemo(
    () => visibleDiagrams(items, query, prefs.sort, folderFilter, folderNames),
    [items, query, prefs.sort, folderFilter, folderNames],
  );
  const folderCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of items) {
      if (item.folder_id) {
        counts.set(item.folder_id, (counts.get(item.folder_id) ?? 0) + 1);
      }
    }
    return counts;
  }, [items]);
  const unfiledCount = items.filter((item) => !item.folder_id).length;
  const currentPath = useMemo(
    () =>
      folderFilter === 'all' || folderFilter === 'none' ? [] : folderPath(folders, folderFilter),
    [folders, folderFilter],
  );
  const levelFolders = useMemo(() => {
    if (trashed || folderFilter === 'none') {
      return [];
    }
    const level = folderFilter === 'all' ? null : folderFilter;
    return filterFolders(foldersAtLevel(folders, level), query);
  }, [folders, folderFilter, query, trashed]);

  const reload = () => setReloadKey((value) => value + 1);

  useEffect(() => {
    void fetchFolders()
      .then(setFolders)
      .catch(() => setFolders([]));
  }, [reloadKey]);

  useEffect(() => {
    setSelected(new Set());
  }, [trashed, folderFilter]);

  useEffect(() => {
    if (!multiSelect) {
      setSelected(new Set());
    }
  }, [multiSelect]);

  const updatePrefs = (patch: Partial<{ view: LibraryView; sort: LibrarySort }>) => {
    setPrefs((current) => saveLibraryPrefs({ ...current, ...patch }));
    // 4.18: вид и сортировка принадлежат человеку, а не браузеру.
    syncPreferencesToAccount();
  };

  const importFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setError(null);
    setImportNotice(null);

    // Один файл открываем сразу, как и раньше.
    if (files.length === 1) {
      const file = files[0];
      if (!file) return;
      if (file.size > MAX_IMPORT_BYTES) {
        setError(t('Файл больше 5 МиБ'));
        return;
      }
      setImporting(true);
      try {
        const xml = await file.text();
        const diagram = await createDiagram(importTitle(file.name), xml);
        navigate(`/d/${diagram.id}`);
      } catch (reason) {
        setError(importErrorMessage(reason));
      } finally {
        setImporting(false);
      }
      return;
    }

    setImporting(true);
    let imported = 0;
    const failures: string[] = [];
    for (const file of files) {
      if (file.size > MAX_IMPORT_BYTES) {
        failures.push(`${file.name}: ${t('Файл больше 5 МиБ')}`);
        continue;
      }
      try {
        const xml = await file.text();
        await createDiagram(importTitle(file.name), xml);
        imported += 1;
      } catch (reason) {
        failures.push(`${file.name}: ${importErrorMessage(reason)}`);
      }
    }
    setImporting(false);
    if (imported > 0) {
      setImportNotice(t('Импортировано схем: {0}', { 0: imported }));
      reload();
    }
    if (failures.length > 0) {
      const shown = failures.slice(0, 3).join('; ');
      setError(
        failures.length > 3
          ? t('Не удалось импортировать: {0} и ещё {1}', {
              0: shown,
              1: failures.length - 3,
            })
          : t('Не удалось импортировать: {0}', { 0: shown }),
      );
    }
  };

  const importBpmn = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    await importFiles(files);
  };

  const hasFileDrag = (event: DragEvent) => Array.from(event.dataTransfer.types).includes('Files');

  const onPageDragOver = (event: DragEvent) => {
    if (!hasFileDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setFileDragOver(true);
  };

  const onPageDragLeave = (event: DragEvent) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setFileDragOver(false);
  };

  const onPageDrop = (event: DragEvent) => {
    if (!hasFileDrag(event) && event.dataTransfer.files.length === 0) return;
    event.preventDefault();
    setFileDragOver(false);
    const files = Array.from(event.dataTransfer.files);
    if (files.length > 0) {
      void importFiles(files);
    }
  };

  const toggleSelected = (id: string, checked: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) {
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
  };

  const toggleAll = (checked: boolean) => {
    setSelected(checked ? new Set(visible.map((diagram) => diagram.id)) : new Set());
  };

  const runBulk = async (action: 'delete' | 'restore' | 'move', folderId?: string | null) => {
    if (selected.size === 0) {
      return;
    }
    if (
      action === 'delete' &&
      !window.confirm(
        t('Удалить выбранные схемы ({0})? Они попадут в корзину на {1} дней.', {
          0: selected.size,
          1: TRASH_RETENTION_DAYS,
        }),
      )
    ) {
      return;
    }
    setBulkBusy(true);
    setError(null);
    try {
      await bulkDiagrams(action, [...selected], folderId);
      setSelected(new Set());
      reload();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBulkBusy(false);
    }
  };

  const submitFolder = async (name: string) => {
    setFolderBusy(true);
    setFolderError(null);
    try {
      if (folderDialog?.mode === 'rename') {
        await renameFolder(folderDialog.folder.id, name);
      } else {
        const parentId = folderFilter === 'all' || folderFilter === 'none' ? null : folderFilter;
        await createFolder(name, parentId);
      }
      setFolderDialog(null);
      reload();
    } catch (reason) {
      setFolderError(errorMessage(reason));
    } finally {
      setFolderBusy(false);
    }
  };

  const removeFolder = async (folder: FolderSummary) => {
    if (
      !window.confirm(
        t('Удалить папку «{0}»? Схемы останутся в библиотеке, но без папки.', { 0: folder.name }),
      )
    ) {
      return;
    }
    setError(null);
    try {
      await deleteFolder(folder.id);
      if (folderFilter === folder.id) {
        setFolderFilter('all');
      }
      reload();
    } catch (reason) {
      setError(errorMessage(reason));
    }
  };

  const moveDiagrams = async (ids: string[], folderId: string | null) => {
    if (ids.length === 0) {
      return;
    }
    setError(null);
    try {
      await bulkDiagrams('move', ids, folderId);
      setSelected(new Set());
      reload();
    } catch (reason) {
      setError(errorMessage(reason));
    }
  };

  const openDiagramMenu = (event: ReactMouseEvent, diagram: DiagramSummary) => {
    event.preventDefault();
    event.stopPropagation();
    const ids = selected.has(diagram.id) && selected.size > 0 ? [...selected] : [diagram.id];
    const items: ContextMenuItem[] = trashed
      ? [
          {
            id: 'restore',
            label: t('Восстановить'),
            icon: '↩',
            onSelect: () =>
              void (async () => {
                setBulkBusy(true);
                try {
                  await bulkDiagrams('restore', ids);
                  setSelected(new Set());
                  reload();
                } catch (reason) {
                  setError(errorMessage(reason));
                } finally {
                  setBulkBusy(false);
                }
              })(),
          },
          { id: 'sep-trash', label: '', separator: true },
          {
            id: 'delete',
            label: t('Удалить'),
            icon: '×',
            danger: true,
            onSelect: () => void deleteDiagramIds(ids),
          },
        ]
      : [
          {
            id: 'rename',
            label: t('Переименовать'),
            icon: '✎',
            onSelect: () => {
              setDiagramDialog({ kind: 'rename', diagram });
              setDiagramDialogValue(diagram.title);
              setDiagramDialogError(null);
            },
          },
          {
            id: 'status',
            label: t('Изменить статус'),
            icon: '◉',
            onSelect: () => {
              setDiagramDialog({ kind: 'status', diagram });
              setDiagramDialogValue(statusClass(diagram.status));
              setDiagramDialogError(null);
            },
          },
          {
            id: 'move',
            label: t('Переместить'),
            icon: '↪',
            onSelect: () => {
              setDiagramDialog({ kind: 'move', diagram });
              setDiagramDialogValue(diagram.folder_id ?? '');
              setDiagramDialogError(null);
            },
          },
          ...(canManageAccess
            ? [
                {
                  id: 'access',
                  label: t('Дать доступ'),
                  icon: '👥',
                  onSelect: () => setAccessIds(ids),
                },
              ]
            : []),
          {
            id: 'export',
            label: t('Экспортировать'),
            icon: '⇩',
            onSelect: () => navigate(`/d/${diagram.id}?export=1`),
          },
          {
            id: 'multi',
            label: t('Выбрать несколько'),
            icon: '☑',
            onSelect: () => {
              setMultiSelect(true);
              setSelected((current) => new Set(current).add(diagram.id));
            },
          },
          { id: 'sep-actions', label: '', separator: true },
          {
            id: 'delete',
            label: t('Удалить'),
            icon: '×',
            danger: true,
            onSelect: () => void deleteDiagramIds(ids),
          },
        ];
    setDiagramMenu({ x: event.clientX, y: event.clientY, items });
  };

  const deleteDiagramIds = async (ids: string[]) => {
    if (ids.length === 0) {
      return;
    }
    if (
      !window.confirm(
        t('Удалить выбранные схемы ({0})? Они попадут в корзину на {1} дней.', {
          0: ids.length,
          1: TRASH_RETENTION_DAYS,
        }),
      )
    ) {
      return;
    }
    setBulkBusy(true);
    setError(null);
    try {
      await bulkDiagrams('delete', ids);
      setSelected(new Set());
      reload();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBulkBusy(false);
    }
  };

  const submitDiagramDialog = async () => {
    if (!diagramDialog) {
      return;
    }
    const value = diagramDialogValue.trim();
    if (diagramDialog.kind !== 'move' && !value) {
      return;
    }
    setDiagramDialogBusy(true);
    setDiagramDialogError(null);
    try {
      if (diagramDialog.kind === 'rename') {
        await updateDiagram(diagramDialog.diagram.id, { title: value });
      } else if (diagramDialog.kind === 'status') {
        await updateDiagram(diagramDialog.diagram.id, {
          status: value as 'draft' | 'approved' | 'archived',
        });
      } else {
        await bulkDiagrams('move', [diagramDialog.diagram.id], value || null);
      }
      setDiagramDialog(null);
      reload();
    } catch (reason) {
      setDiagramDialogError(errorMessage(reason));
    } finally {
      setDiagramDialogBusy(false);
    }
  };

  const moveFolderTo = async (id: string, parentId: string | null) => {
    if (id === parentId) {
      return;
    }
    if (parentId && folderSubtreeIds(folders, id).has(parentId)) {
      setError(t('Нельзя вложить папку в саму себя или в её подпапку.'));
      return;
    }
    setError(null);
    try {
      await moveFolder(id, parentId);
      reload();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setDraggedFolder(null);
      setDropTarget(null);
    }
  };

  const startDiagramDrag = (event: DragEvent, id: string) => {
    const ids = selected.has(id) && selected.size > 0 ? [...selected] : [id];
    setDraggedDiagrams(ids);
    setDraggedFolder(null);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', ids.join(','));
    // По умолчанию из <a> браузер тащит текстовую ссылку. Берём образом саму
    // карточку/строку, чтобы переносилась плитка, как у папок.
    const source = event.currentTarget;
    if (source instanceof HTMLElement) {
      const rect = source.getBoundingClientRect();
      event.dataTransfer.setDragImage(
        source,
        Math.max(0, Math.min(rect.width, event.clientX - rect.left)),
        Math.max(0, Math.min(rect.height, event.clientY - rect.top)),
      );
    }
  };

  const startFolderDrag = (event: DragEvent, id: string) => {
    setDraggedFolder(id);
    setDraggedDiagrams([]);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', `folder:${id}`);
  };

  const clearDrag = () => {
    setDraggedDiagrams([]);
    setDraggedFolder(null);
    setDropTarget(null);
  };

  const allowDrop = (event: DragEvent, target: string) => {
    if (draggedDiagrams.length === 0 && !draggedFolder) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    setDropTarget(target);
  };

  const dropOnFolder = (event: DragEvent, folder: FolderSummary) => {
    // Файлы из проводника не должны перехватываться папкой: их принимает страница.
    if (draggedDiagrams.length === 0 && !draggedFolder) return;
    event.preventDefault();
    event.stopPropagation();
    const ids = draggedDiagrams;
    const movingFolder = draggedFolder;
    clearDrag();
    if (ids.length > 0) {
      void moveDiagrams(ids, folder.id);
      return;
    }
    if (movingFolder) {
      void moveFolderTo(movingFolder, folder.id);
    }
  };

  const dropOnRoot = (event: DragEvent) => {
    if (draggedDiagrams.length === 0 && !draggedFolder) return;
    event.preventDefault();
    const ids = draggedDiagrams;
    const movingFolder = draggedFolder;
    clearDrag();
    if (movingFolder) {
      void moveFolderTo(movingFolder, null);
      return;
    }
    if (ids.length > 0) {
      void moveDiagrams(ids, null);
    }
  };

  const allSelected = visible.length > 0 && visible.every((diagram) => selected.has(diagram.id));

  return (
    <section
      className={`page page--list${fileDragOver ? ' is-file-drag-over' : ''}`}
      onDragOver={onPageDragOver}
      onDragLeave={onPageDragLeave}
      onDrop={onPageDrop}
    >
      {fileDragOver ? (
        <div className="library-dropzone" role="status">
          <div className="library-dropzone__panel">
            <strong>{t('Отпустите файлы BPMN, чтобы импортировать')}</strong>
            <span>{t('Можно сразу несколько файлов .bpmn или .xml')}</span>
          </div>
        </div>
      ) : null}
      <header className="page-head">
        <div className="page-head__text">
          <span className="page-head__eyebrow">{t('Библиотека схем')}</span>
          <h1 className="page-head__title">{trashed ? t('Корзина') : t('Диаграммы')}</h1>
          <p className="page-head__subtitle">
            {trashed
              ? t('Удалённые схемы хранятся {0} дней, затем удаляются окончательно', {
                  0: TRASH_RETENTION_DAYS,
                })
              : t('Модели, версии и прогоны в одном рабочем пространстве')}
          </p>
        </div>
        <div className="page-head__actions">
          {trashed ? null : <DiagramTypePicker compact />}
          {trashed ? null : (
            <button
              type="button"
              className="btn btn--ghost"
              onClick={() => {
                setFolderError(null);
                setFolderDialog({ mode: 'create' });
              }}
            >
              {t('+ Папка')}{' '}
            </button>
          )}
          <button
            type="button"
            className="btn btn--ghost"
            onClick={() => importInput.current?.click()}
            disabled={importing}
          >
            {importing ? t('Импортирую…') : t('Импорт BPMN')}
          </button>
          <input
            ref={importInput}
            type="file"
            accept=".bpmn,.xml,application/xml,text/xml"
            multiple
            aria-label={t('Импортировать BPMN-файл')}
            hidden
            onChange={importBpmn}
          />
        </div>
      </header>

      <div className="library-crumbs" role="navigation" aria-label={t('Папки библиотеки')}>
        {trashed ? (
          <button
            type="button"
            className="library-crumbs__link library-crumbs__link--active"
            onClick={() => setTrashed(false)}
          >
            {t('← К схемам')}{' '}
          </button>
        ) : (
          <>
            <button
              type="button"
              className={`${
                folderFilter === 'all'
                  ? 'library-crumbs__link library-crumbs__link--active'
                  : 'library-crumbs__link'
              }${dropTarget === 'root' ? ' is-drop-target' : ''}`}
              onClick={() => setFolderFilter('all')}
              onDragOver={(event) => allowDrop(event, 'root')}
              onDragLeave={() => setDropTarget(null)}
              onDrop={dropOnRoot}
            >
              {t('Все схемы')} <span className="library-crumbs__count">{items.length}</span>
            </button>
            {currentPath.map((folder) => (
              <span className="library-crumbs__part" key={folder.id}>
                <span className="library-crumbs__separator" aria-hidden="true">
                  /
                </span>
                <button
                  type="button"
                  className={`library-crumbs__link library-crumbs__link--active${
                    dropTarget === `folder:${folder.id}` ? ' is-drop-target' : ''
                  }`}
                  onClick={() => setFolderFilter(folder.id)}
                  onDragOver={(event) => allowDrop(event, `folder:${folder.id}`)}
                  onDragLeave={() => setDropTarget(null)}
                  onDrop={(event) => dropOnFolder(event, folder)}
                >
                  {folder.name}
                  <span className="library-crumbs__count">{folderCounts.get(folder.id) ?? 0}</span>
                </button>
              </span>
            ))}
            {folderFilter === 'none' ? (
              <span className="library-crumbs__part">
                <span className="library-crumbs__separator" aria-hidden="true">
                  /
                </span>
                <span className="library-crumbs__link library-crumbs__link--active">
                  {t('Без папки')} <span className="library-crumbs__count">{unfiledCount}</span>
                </span>
              </span>
            ) : null}
            <button
              type="button"
              className="library-crumbs__trash"
              onClick={() => setTrashed(true)}
            >
              {t('Корзина')}{' '}
            </button>
          </>
        )}
      </div>

      {error ? <p className="page-error">{error}</p> : null}
      {importNotice ? <p className="page-notice">{importNotice}</p> : null}
      {loadable.state === 'loading' ? (
        <div className="empty-state">
          <p className="empty-state__text">{t('Загружаю диаграммы…')}</p>
        </div>
      ) : null}
      {loadable.state === 'error' ? (
        <p className="page-error">
          {t('API недоступен:')} {loadable.message}
        </p>
      ) : null}

      {loadable.state === 'ready' && (items.length > 0 || folders.length > 0) ? (
        <div className="library-toolbar">
          <label className="library-toolbar__search">
            <span className="library-toolbar__search-icon" aria-hidden="true"></span>
            <input
              type="search"
              aria-label={t('Поиск по схемам')}
              placeholder={t('Поиск по названию, описанию или папке')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          {trashed ? null : (
            <div className="library-toolbar__view" role="group" aria-label={t('Чьи схемы')}>
              <button
                type="button"
                className={mine ? 'segmented' : 'segmented segmented--active'}
                aria-pressed={!mine}
                onClick={() => setMine(false)}
                title={t('Все схемы')}
              >
                {t('Все')}{' '}
              </button>
              <button
                type="button"
                className={mine ? 'segmented segmented--active' : 'segmented'}
                aria-pressed={mine}
                onClick={() => setMine(true)}
                title={t('Только мои схемы')}
              >
                {t('Мои')}{' '}
              </button>
            </div>
          )}
          <div className="library-toolbar__sort">
            <span>{t('Сортировка')}</span>
            <SelectMenu
              ariaLabel={t('Сортировка')}
              value={prefs.sort}
              options={(Object.keys(LIBRARY_SORT_LABELS) as LibrarySort[]).map((sort) => ({
                value: sort,
                label: LIBRARY_SORT_LABELS[sort],
              }))}
              onChange={(value) => updatePrefs({ sort: value as LibrarySort })}
            />
          </div>
          {trashed ? null : (
            <button
              type="button"
              className={multiSelect ? 'segmented segmented--active' : 'segmented'}
              aria-pressed={multiSelect}
              onClick={() => setMultiSelect((value) => !value)}
            >
              {multiSelect ? t('Готово') : t('Выбрать несколько')}
            </button>
          )}
          <div className="library-toolbar__view" role="group" aria-label={t('Вид списка')}>
            <button
              type="button"
              className={prefs.view === 'grid' ? 'segmented segmented--active' : 'segmented'}
              aria-pressed={prefs.view === 'grid'}
              onClick={() => updatePrefs({ view: 'grid' })}
            >
              {t('Плитка')}{' '}
            </button>
            <button
              type="button"
              className={prefs.view === 'table' ? 'segmented segmented--active' : 'segmented'}
              aria-pressed={prefs.view === 'table'}
              onClick={() => updatePrefs({ view: 'table' })}
            >
              {t('Таблица')}{' '}
            </button>
          </div>
        </div>
      ) : null}

      {selected.size > 0 ? (
        <div className="library-bulk" role="region" aria-label={t('Действия с выбранными схемами')}>
          <span className="library-bulk__count">
            {t('Выбрано:')} {selected.size}
          </span>
          {trashed ? (
            <button
              type="button"
              className="ghost-button ghost-button--primary"
              disabled={bulkBusy}
              onClick={() => void runBulk('restore')}
            >
              {t('Восстановить')}{' '}
            </button>
          ) : (
            <>
              <SelectMenu
                ariaLabel={t('Папка назначения')}
                value={moveTarget}
                options={[
                  { value: '', label: t('Без папки') },
                  ...folders.map((folder) => ({ value: folder.id, label: folder.name })),
                ]}
                onChange={setMoveTarget}
              />
              <button
                type="button"
                className="ghost-button"
                disabled={bulkBusy}
                onClick={() => void runBulk('move', moveTarget || null)}
              >
                {t('Перенести')}{' '}
              </button>
              {canManageAccess ? (
                <button
                  type="button"
                  className="ghost-button"
                  disabled={bulkBusy}
                  onClick={() => setAccessIds([...selected])}
                >
                  {t('Доступ')}{' '}
                </button>
              ) : null}
              <button
                type="button"
                className="ghost-button ghost-button--danger"
                disabled={bulkBusy}
                onClick={() => void runBulk('delete')}
              >
                {t('Удалить')}{' '}
              </button>
            </>
          )}
          <button
            type="button"
            className="ghost-button"
            onClick={() => setSelected(new Set())}
            disabled={bulkBusy}
          >
            {t('Снять выделение')}{' '}
          </button>
        </div>
      ) : null}

      {loadable.state === 'ready' &&
      visible.length === 0 &&
      levelFolders.length === 0 &&
      (items.length > 0 || folders.length > 0) ? (
        <div className="empty-state">
          <h2 className="empty-state__title">{t('Ничего не найдено')}</h2>
          <p className="empty-state__text">{t('Измените запрос, папку или очистите поиск.')}</p>
        </div>
      ) : null}

      {loadable.state === 'ready' && items.length === 0 && folders.length === 0 ? (
        <div className="empty-state">
          <h2 className="empty-state__title">{trashed ? t('Корзина пуста') : t('Пока пусто')}</h2>
          <p className="empty-state__text">
            {trashed
              ? t('Удалённые схемы будут появляться здесь и храниться 30 дней.')
              : t(
                  'Создайте процесс или хореографию либо импортируйте BPMN — диаграмма сохранится в API с историей версий.',
                )}
          </p>
        </div>
      ) : null}

      {loadable.state === 'ready' &&
      (visible.length > 0 || levelFolders.length > 0) &&
      prefs.view === 'table' ? (
        <div className="diagram-table-wrap">
          <table className="diagram-table">
            <thead>
              <tr>
                {multiSelect ? (
                  <th scope="col" className="diagram-table__check">
                    <input
                      type="checkbox"
                      aria-label={t('Выбрать все схемы')}
                      checked={allSelected}
                      onChange={(event) => toggleAll(event.target.checked)}
                    />
                  </th>
                ) : null}
                <th scope="col">{t('Название')}</th>
                <th scope="col">{t('Тип')}</th>
                <th scope="col">{t('Нотация')}</th>
                <th scope="col">{t('Папка')}</th>
                <th scope="col">{trashed ? t('Удалена') : t('Изменена')}</th>
                <th scope="col">{t('Владелец')}</th>
                <th scope="col">{t('Доступ')}</th>
              </tr>
            </thead>
            <tbody>
              {levelFolders.map((folder) => (
                <tr
                  key={`folder-${folder.id}`}
                  className={`diagram-table__folder-row${
                    dropTarget === `folder:${folder.id}` ? ' is-drop-target' : ''
                  }${draggedFolder === folder.id ? ' is-dragging' : ''}`}
                  draggable
                  onDragStart={(event) => startFolderDrag(event, folder.id)}
                  onDragEnd={clearDrag}
                  onDragOver={(event) => allowDrop(event, `folder:${folder.id}`)}
                  onDragLeave={() => setDropTarget(null)}
                  onDrop={(event) => dropOnFolder(event, folder)}
                >
                  <td colSpan={multiSelect ? 8 : 7}>
                    <div className="diagram-table__folder">
                      <button
                        type="button"
                        className="diagram-table__folder-open"
                        onClick={() => setFolderFilter(folder.id)}
                      >
                        <span className="folder-icon" aria-hidden="true" />
                        <span className="diagram-table__folder-name">{folder.name}</span>
                        <span className="folder-count">
                          {folderCounts.get(folder.id) ?? 0} {t('схем')}{' '}
                        </span>
                      </button>
                      <span className="folder-actions">
                        <button
                          type="button"
                          className="folder-action"
                          aria-label={t('Переименовать папку {0}', { 0: folder.name })}
                          title={t('Переименовать папку')}
                          onClick={() => {
                            setFolderError(null);
                            setFolderDialog({ mode: 'rename', folder });
                          }}
                        >
                          ✎
                        </button>
                        <button
                          type="button"
                          className="folder-action"
                          aria-label={t('Удалить папку {0}', { 0: folder.name })}
                          title={t('Удалить папку')}
                          onClick={() => void removeFolder(folder)}
                        >
                          ×
                        </button>
                      </span>
                    </div>
                  </td>
                </tr>
              ))}
              {visible.map((diagram) => (
                <tr
                  key={diagram.id}
                  className={`${selected.has(diagram.id) ? 'is-selected' : ''}${
                    draggedDiagrams.includes(diagram.id) ? ' is-dragging' : ''
                  }${multiSelect ? ' is-selectable' : ''}`}
                  draggable
                  onDragStart={(event) => startDiagramDrag(event, diagram.id)}
                  onDragEnd={clearDrag}
                  onContextMenu={(event) => openDiagramMenu(event, diagram)}
                  onClick={
                    multiSelect
                      ? () => toggleSelected(diagram.id, !selected.has(diagram.id))
                      : undefined
                  }
                >
                  {multiSelect ? (
                    <td className="diagram-table__check">
                      <input
                        type="checkbox"
                        aria-label={t('Выбрать {0}', { 0: diagram.title })}
                        checked={selected.has(diagram.id)}
                        onClick={(event) => event.stopPropagation()}
                        onChange={(event) => toggleSelected(diagram.id, event.target.checked)}
                      />
                    </td>
                  ) : null}
                  <td>
                    {trashed || multiSelect ? (
                      <span className="diagram-table__title">{diagram.title}</span>
                    ) : (
                      <Link
                        className="diagram-table__title"
                        to={`/d/${diagram.id}`}
                        draggable={false}
                      >
                        {diagram.title}
                      </Link>
                    )}
                  </td>
                  <td>{diagramTypeLabel(diagram.diagram_type)}</td>
                  <td>BPMN 2.0</td>
                  <td>
                    {diagram.folder_id
                      ? (folderNames.get(diagram.folder_id) ?? '—')
                      : t('Без папки')}
                  </td>
                  <td>
                    {trashed && diagram.deleted_at
                      ? t('до {0}', { 0: trashDeadline(diagram.deleted_at) })
                      : formatDate(diagram.updated_at)}
                  </td>
                  <td>
                    <OwnerBadge
                      name={diagram.owner_name}
                      avatar={diagram.owner_avatar}
                      deleted={diagram.owner_deleted}
                    />
                  </td>
                  <td>
                    {trashed || !canManageAccess ? (
                      '—'
                    ) : (
                      <button
                        type="button"
                        className="ghost-button ghost-button--tiny"
                        onClick={() => setAccessIds([diagram.id])}
                      >
                        {t('Доступ')}{' '}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {loadable.state === 'ready' &&
      (visible.length > 0 || levelFolders.length > 0) &&
      prefs.view === 'grid' ? (
        <ul className="diagram-grid">
          {levelFolders.map((folder) => (
            <li
              key={`folder-${folder.id}`}
              className={`folder-card${
                dropTarget === `folder:${folder.id}` ? ' is-drop-target' : ''
              }${draggedFolder === folder.id ? ' is-dragging' : ''}`}
              draggable
              onDragStart={(event) => startFolderDrag(event, folder.id)}
              onDragEnd={clearDrag}
              onDragOver={(event) => allowDrop(event, `folder:${folder.id}`)}
              onDragLeave={() => setDropTarget(null)}
              onDrop={(event) => dropOnFolder(event, folder)}
            >
              <button
                type="button"
                className="folder-card__open"
                onClick={() => setFolderFilter(folder.id)}
              >
                <span className="folder-icon folder-icon--large" aria-hidden="true" />
                <span className="folder-card__text">
                  <span className="folder-card__name" title={folder.name}>
                    {folder.name}
                  </span>
                  <span className="folder-card__meta">
                    {folderCounts.get(folder.id) ?? 0} {t('схем · перетащите сюда схему')}{' '}
                  </span>
                </span>
              </button>
              <span className="folder-actions">
                <button
                  type="button"
                  className="folder-action"
                  aria-label={t('Переименовать папку {0}', { 0: folder.name })}
                  title={t('Переименовать папку')}
                  onClick={() => {
                    setFolderError(null);
                    setFolderDialog({ mode: 'rename', folder });
                  }}
                >
                  ✎
                </button>
                <button
                  type="button"
                  className="folder-action"
                  aria-label={t('Удалить папку {0}', { 0: folder.name })}
                  title={t('Удалить папку')}
                  onClick={() => void removeFolder(folder)}
                >
                  ×
                </button>
              </span>
            </li>
          ))}
          {visible.map((diagram) => {
            const status = statusClass(diagram.status);
            const card = (
              <>
                <div className="diagram-card__top">
                  <div className="diagram-card__badges">
                    <span className={`diagram-card__status diagram-card__status--${status}`}>
                      {STATUS_LABELS[status]}
                    </span>
                    <span className="diagram-card__type">
                      {diagramTypeLabel(diagram.diagram_type)} · BPMN 2.0
                    </span>
                  </div>
                  <span className="diagram-card__arrow" aria-hidden="true">
                    →
                  </span>
                </div>
                <h2 className="diagram-card__title" title={diagram.title}>
                  {diagram.title}
                </h2>
                {diagram.description ? (
                  <p className="diagram-card__description">{diagram.description}</p>
                ) : null}
                <footer className="diagram-card__footer">
                  <span>
                    {trashed && diagram.deleted_at
                      ? t('в корзине до {0}', { 0: trashDeadline(diagram.deleted_at) })
                      : t('обновлено {0}', { 0: formatDate(diagram.updated_at) })}
                  </span>
                  <span className="diagram-card__id">
                    {diagram.folder_id
                      ? (folderNames.get(diagram.folder_id) ?? t('Без папки'))
                      : t('Без папки')}
                  </span>
                </footer>
                <footer className="diagram-card__owner">
                  <OwnerBadge
                    name={diagram.owner_name}
                    avatar={diagram.owner_avatar}
                    deleted={diagram.owner_deleted}
                  />
                </footer>
              </>
            );
            return (
              <li
                key={diagram.id}
                className={`diagram-card${selected.has(diagram.id) ? ' is-selected' : ''}${
                  multiSelect ? ' diagram-card--selecting' : ''
                }${draggedDiagrams.includes(diagram.id) ? ' is-dragging' : ''}`}
                draggable
                onDragStart={(event) => startDiagramDrag(event, diagram.id)}
                onDragEnd={clearDrag}
                onContextMenu={(event) => openDiagramMenu(event, diagram)}
              >
                {multiSelect ? (
                  <label
                    className="diagram-card__select"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <input
                      type="checkbox"
                      aria-label={t('Выбрать {0}', { 0: diagram.title })}
                      checked={selected.has(diagram.id)}
                      onChange={(event) => toggleSelected(diagram.id, event.target.checked)}
                    />
                  </label>
                ) : null}
                {trashed || multiSelect ? (
                  <div
                    className="diagram-card__link"
                    onClick={() => toggleSelected(diagram.id, !selected.has(diagram.id))}
                  >
                    {card}
                  </div>
                ) : (
                  <Link className="diagram-card__link" to={`/d/${diagram.id}`} draggable={false}>
                    {card}
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}

      <BulkAccessDialog
        open={accessIds !== null}
        diagramIds={accessIds ?? []}
        onClose={() => setAccessIds(null)}
        onApplied={reload}
      />

      <ContextMenu menu={diagramMenu} onClose={() => setDiagramMenu(null)} />

      {diagramDialog ? (
        <div
          className="dialog-backdrop"
          role="presentation"
          onMouseDown={() => !diagramDialogBusy && setDiagramDialog(null)}
        >
          <section
            className="dialog"
            role="dialog"
            aria-modal="true"
            aria-label={
              diagramDialog.kind === 'rename'
                ? t('Переименовать диаграмму')
                : diagramDialog.kind === 'status'
                  ? t('Изменить статус')
                  : t('Переместить диаграмму')
            }
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header className="dialog__header">
              <h2 className="dialog__title">
                {diagramDialog.kind === 'rename'
                  ? t('Переименовать диаграмму')
                  : diagramDialog.kind === 'status'
                    ? t('Изменить статус')
                    : t('Переместить диаграмму')}
              </h2>
              <button
                type="button"
                className="ghost-button"
                onClick={() => setDiagramDialog(null)}
                disabled={diagramDialogBusy}
              >
                {t('Закрыть')}{' '}
              </button>
            </header>
            <div className="dialog-form">
              {diagramDialog.kind === 'rename' ? (
                <label>
                  <span>{t('Название диаграммы')}</span>
                  <input
                    autoFocus
                    value={diagramDialogValue}
                    maxLength={255}
                    onChange={(event) => setDiagramDialogValue(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        void submitDiagramDialog();
                      }
                    }}
                  />
                </label>
              ) : diagramDialog.kind === 'status' ? (
                <label>
                  <span>{t('Статус')}</span>
                  <SelectMenu
                    ariaLabel={t('Статус')}
                    value={diagramDialogValue}
                    options={[
                      { value: 'draft', label: t('Черновик') },
                      { value: 'approved', label: t('Утверждена') },
                      { value: 'archived', label: t('В архиве') },
                    ]}
                    onChange={setDiagramDialogValue}
                  />
                </label>
              ) : (
                <label>
                  <span>{t('Папка назначения')}</span>
                  <SelectMenu
                    ariaLabel={t('Папка назначения')}
                    value={diagramDialogValue}
                    options={[
                      { value: '', label: t('Без папки') },
                      ...folders.map((folder) => ({ value: folder.id, label: folder.name })),
                    ]}
                    onChange={setDiagramDialogValue}
                  />
                </label>
              )}
              {diagramDialogError ? <p className="dialog__error">{diagramDialogError}</p> : null}
              <footer className="dialog__footer">
                <button
                  type="button"
                  className="ghost-button"
                  onClick={() => setDiagramDialog(null)}
                  disabled={diagramDialogBusy}
                >
                  {t('Отмена')}{' '}
                </button>
                <button
                  type="button"
                  className="ghost-button ghost-button--primary"
                  onClick={() => void submitDiagramDialog()}
                  disabled={diagramDialogBusy}
                >
                  {diagramDialogBusy ? t('Сохраняю…') : t('Сохранить')}
                </button>
              </footer>
            </div>
          </section>
        </div>
      ) : null}

      <FolderDialog
        open={folderDialog !== null}
        title={folderDialog?.mode === 'rename' ? t('Переименовать папку') : t('Новая папка')}
        initialName={folderDialog?.mode === 'rename' ? folderDialog.folder.name : ''}
        busy={folderBusy}
        error={folderError}
        onSubmit={(name) => void submitFolder(name)}
        onClose={() => {
          if (!folderBusy) {
            setFolderDialog(null);
          }
        }}
      />
    </section>
  );
}
