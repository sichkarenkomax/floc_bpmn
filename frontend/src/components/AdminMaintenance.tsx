import { useCallback, useEffect, useState } from 'react';
import { MarkdownView } from './MarkdownView';

import {
  apiErrorMessage,
  createBackup,
  deleteBackup,
  downloadBackupBlob,
  fetchBackups,
  fetchUpdates,
  fetchUpdateStatus,
  runUpdate,
  type BackupInfo,
  type UpdateInfo,
  type UpdateStatus,
} from '../lib/api';
import { t } from '../lib/i18n';

function formatBytes(value: number): string {
  if (value < 1024) {
    return `${value} Б`;
  }
  if (value < 1024 * 1024) {
    return `${Math.round(value / 1024)} КБ`;
  }
  return `${(value / (1024 * 1024)).toFixed(1)} МБ`;
}

function errorText(error: unknown, fallback: string): string {
  return apiErrorMessage(error, '') || (error instanceof Error ? error.message : fallback);
}

/** Обновление из интерфейса: проверка релиза, запуск и статус. */
export function UpdateTab() {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const loadStatus = useCallback(async () => {
    try {
      setStatus(await fetchUpdateStatus());
    } catch {
      // Статус обновления не должен мешать остальным разделам.
    }
  }, []);

  const check = useCallback(async (refresh: boolean) => {
    setBusy(true);
    setError(null);
    try {
      setInfo(await fetchUpdates(undefined, refresh));
    } catch (exc) {
      setError(errorText(exc, t('Не удалось проверить обновления')));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void check(false);
    void loadStatus();
  }, [check, loadStatus]);

  const running =
    status?.running === true || status?.state === 'running' || status?.state === 'starting';

  useEffect(() => {
    if (!running) {
      return undefined;
    }
    const timer = window.setInterval(() => {
      void loadStatus();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [running, loadStatus]);

  const startUpdate = async () => {
    setConfirmOpen(false);
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const next = await runUpdate(info?.tag ?? info?.latest_version ?? undefined);
      setStatus(next);
    } catch (exc) {
      setError(errorText(exc, t('Не удалось запустить обновление')));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="admin-grid">
      <section className="admin-card admin-card--wide">
        <h2 className="settings-card__title">{t('Обновление версии')}</h2>
        {error ? <p className="dialog__error">{error}</p> : null}
        {info ? (
          <>
            <p className="dialog__hint">
              {t('Текущая версия')} <strong>{info.current_version}</strong>
              {info.checked ? (
                <>
                  {' · '}
                  {t('последняя доступная')} <strong>{info.latest_version}</strong>
                </>
              ) : (
                <> · {t('проверка недоступна')}</>
              )}
            </p>
            {info.update_available ? (
              <p className="dialog__hint">
                {t('Доступно обновление до {0}.', { 0: info.latest_version })}
              </p>
            ) : (
              <p className="dialog__hint">{t('Установлена последняя версия.')}</p>
            )}
            {info.notes ? (
              <div className="update-notes update-notes--markdown">
                <MarkdownView text={info.notes} />
              </div>
            ) : null}
          </>
        ) : (
          <p className="empty-state__text">{t('Проверяю обновления…')}</p>
        )}

        <div className="admin-actions">
          <button
            type="button"
            className="ghost-button"
            disabled={busy}
            onClick={() => void check(true)}
          >
            {t('Проверить обновление')}
          </button>
          {status?.available && info?.update_available && !running ? (
            <button
              type="button"
              className="btn btn--primary"
              disabled={busy}
              onClick={() => setConfirmOpen(true)}
            >
              {t('Обновить до {0}', { 0: info.latest_version })}
            </button>
          ) : null}
        </div>

        <p className="dialog__hint">
          {status?.available
            ? t(
                'Обновление скачает релиз, пересоберёт контейнеры и перезапустит сервис. После завершения обновите страницу.',
              )
            : t(
                'Кнопка обновления доступна в production-профиле (сервис updater). Вручную: ./scripts/update.sh latest',
              )}
        </p>

        {status && status.state !== 'idle' && status.state !== 'unavailable' ? (
          <div className="admin-update-status">
            <div className="admin-update-progress">
              <div className="admin-update-progress__row">
                <span>{t('Ход обновления')}</span>
                <span className="admin-update-progress__actions">
                  <strong>
                    {status.state === 'done'
                      ? t('Готово')
                      : status.state === 'failed'
                        ? t('Ошибка')
                        : status.state === 'starting'
                          ? t('Запуск…')
                          : t('Выполняется…')}
                  </strong>
                  {!running ? (
                    <button
                      type="button"
                      className="ghost-button ghost-button--small"
                      onClick={() => setStatus(null)}
                    >
                      {t('Скрыть')}
                    </button>
                  ) : null}
                </span>
              </div>
              <progress
                max={100}
                value={
                  status.state === 'done'
                    ? 100
                    : status.state === 'starting'
                      ? Math.max(3, status.progress ?? 0)
                      : status.state === 'running'
                        ? status.progress && status.progress > 0
                          ? status.progress
                          : undefined
                        : status.state === 'failed' && status.progress && status.progress > 0
                          ? status.progress
                          : undefined
                }
                aria-label={t('Ход обновления')}
              />
            </div>
            <p className="dialog__hint">
              {t('Статус обновления:')} <strong>{status.state}</strong>
              {status.version ? ` · ${status.version}` : ''}
              {status.message ? ` · ${status.message}` : ''}
            </p>
            {status.log ? <pre className="update-notes">{status.log}</pre> : null}
          </div>
        ) : null}
      </section>

      {confirmOpen && info ? (
        <div
          className="dialog-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !busy) {
              setConfirmOpen(false);
            }
          }}
        >
          <section
            className="dialog dialog--update-confirm"
            role="alertdialog"
            aria-modal="true"
            aria-label={t('Подтвердите обновление')}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header className="dialog__header">
              <h2 className="dialog__title">{t('Подтвердите обновление')}</h2>
            </header>
            <div className="dialog__body">
              <p className="dialog__hint">
                {t(
                  'Обновить FLOC с версии {0} до {1}? Сервис будет пересобран и перезапущен, страница станет недоступна на время обновления. Данные в томах Docker сохранятся.',
                  { 0: info.current_version, 1: info.latest_version },
                )}
              </p>
            </div>
            <footer className="dialog__footer">
              <button
                type="button"
                className="ghost-button"
                disabled={busy}
                onClick={() => setConfirmOpen(false)}
              >
                {t('Отмена')}
              </button>
              <button
                type="button"
                className="btn btn--primary"
                disabled={busy}
                onClick={() => void startUpdate()}
              >
                {busy ? t('Запускаю…') : t('Да, обновить')}
              </button>
            </footer>
          </section>
        </div>
      ) : null}
    </div>
  );
}

/** Резервные копии БД: создание, скачивание и удаление. */
export function BackupsTab() {
  const [backups, setBackups] = useState<BackupInfo[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      setBackups(await fetchBackups());
    } catch (exc) {
      setError(errorText(exc, t('Не удалось загрузить список бэкапов')));
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const create = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const created = await createBackup();
      setNotice(t('Бэкап {0} создан.', { 0: created.name }));
      await load();
    } catch (exc) {
      setError(errorText(exc, t('Не удалось создать бэкап')));
    } finally {
      setBusy(false);
    }
  };

  const download = async (name: string) => {
    setError(null);
    try {
      const blob = await downloadBackupBlob(name);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (exc) {
      setError(errorText(exc, t('Не удалось скачать бэкап')));
    }
  };

  const remove = async (name: string) => {
    setError(null);
    setNotice(null);
    try {
      await deleteBackup(name);
      await load();
    } catch (exc) {
      setError(errorText(exc, t('Не удалось удалить бэкап')));
    }
  };

  return (
    <div className="admin-grid">
      <section className="admin-card admin-card--wide">
        <h2 className="settings-card__title">{t('Резервные копии БД')}</h2>
        <p className="dialog__hint">
          {t(
            'Бэкап — сжатый SQL-дамп PostgreSQL. Файлы хранятся в томе Docker backupdata; скачайте копию на другой сервер.',
          )}
        </p>
        <div className="admin-actions">
          <button
            type="button"
            className="btn btn--primary"
            disabled={busy}
            onClick={() => void create()}
          >
            {busy ? t('Создаю бэкап…') : t('Создать бэкап')}
          </button>
        </div>
        {notice ? <p className="settings-saved">{notice}</p> : null}
        {error ? <p className="dialog__error">{error}</p> : null}
        {!loaded ? (
          <p className="empty-state__text">{t('Загружаю список бэкапов…')}</p>
        ) : backups.length === 0 ? (
          <p className="dialog__hint">{t('Бэкапов пока нет.')}</p>
        ) : (
          <ul className="admin-list">
            {backups.map((backup) => (
              <li key={backup.name} className="admin-list__item">
                <span>
                  <strong>{backup.name}</strong> · {formatBytes(backup.size_bytes)} ·{' '}
                  {new Date(backup.created_at).toLocaleString('ru-RU')}
                </span>
                <span className="admin-actions">
                  <button
                    type="button"
                    className="ghost-button ghost-button--small"
                    onClick={() => void download(backup.name)}
                  >
                    {t('Скачать')}
                  </button>
                  <button
                    type="button"
                    className="ghost-button ghost-button--small"
                    onClick={() => void remove(backup.name)}
                  >
                    {t('Удалить')}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
