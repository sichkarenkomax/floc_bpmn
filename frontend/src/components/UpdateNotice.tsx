import { useEffect, useState } from 'react';

import { fetchUpdates, type UpdateInfo } from '../lib/api';
import { MarkdownView } from './MarkdownView';
import { t } from '../lib/i18n';

const DISMISS_KEY = 'floc.update-dismissed';

/** 6.6: индикатор доступного обновления со сводкой изменений релиза. */
export function UpdateNotice() {
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(() =>
    localStorage.getItem(DISMISS_KEY),
  );

  useEffect(() => {
    const controller = new AbortController();
    const check = (refresh: boolean) => {
      void fetchUpdates(controller.signal, refresh)
        .then((value) => {
          if (value.update_available) {
            setUpdate(value);
          }
        })
        .catch(() => {
          // Проверка обновлений не должна мешать работе приложения.
        });
    };
    check(false);
    // Автоматическая проверка каждые 10 минут и при возврате на вкладку.
    const timer = window.setInterval(() => check(true), 10 * 60 * 1000);
    const onFocus = () => check(false);
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      controller.abort();
    };
  }, []);

  if (!update || dismissed === update.latest_version) {
    return null;
  }

  const dismiss = () => {
    localStorage.setItem(DISMISS_KEY, update.latest_version);
    setDismissed(update.latest_version);
  };

  return (
    <>
      <div className="update-notice" role="status">
        <span>
          {t('Доступна версия')} <strong>{update.latest_version}</strong> {t('(сейчас')}{' '}
          {update.current_version})
        </span>
        <div className="update-notice__actions">
          <button
            type="button"
            className="ghost-button ghost-button--small"
            onClick={() => setOpen(true)}
          >
            {t('Что нового')}{' '}
          </button>
          <button
            type="button"
            className="ghost-button ghost-button--small"
            aria-label={t('Скрыть уведомление об обновлении')}
            title={t('Скрыть')}
            onClick={dismiss}
          >
            ×
          </button>
        </div>
      </div>

      {open ? (
        <div className="dialog-backdrop" role="presentation" onMouseDown={() => setOpen(false)}>
          <section
            className="dialog dialog--wide dialog--update"
            role="dialog"
            aria-modal="true"
            aria-label={t('Обновление {0}', { 0: update.latest_version })}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header className="dialog__header">
              <h2 className="dialog__title">
                {t('Обновление')} {update.latest_version}
              </h2>
              <button type="button" className="ghost-button" onClick={() => setOpen(false)}>
                {t('Закрыть')}{' '}
              </button>
            </header>
            <div className="dialog__body">
              <p className="dialog__hint">
                {t('Текущая версия')} {update.current_version}
                {update.published_at
                  ? t(' · релиз {0}', {
                      0: new Date(update.published_at).toLocaleDateString('ru-RU'),
                    })
                  : ''}
              </p>
              <div className="update-notes update-notes--markdown">
                <MarkdownView text={update.notes || t('Список изменений не опубликован.')} />
              </div>
              <p className="dialog__hint">
                {t('Обновление:')}{' '}
                <code>./scripts/update.sh {update.tag ?? update.latest_version}</code>
                {t('. Порядок отката описан в README.')}{' '}
              </p>
            </div>
            <footer className="dialog__footer">
              {update.url ? (
                <a className="btn btn--primary" href={update.url} target="_blank" rel="noreferrer">
                  {t('Открыть релиз')}{' '}
                </a>
              ) : null}
              <button type="button" className="ghost-button" onClick={() => setOpen(false)}>
                {t('Готово')}{' '}
              </button>
            </footer>
          </section>
        </div>
      ) : null}
    </>
  );
}
