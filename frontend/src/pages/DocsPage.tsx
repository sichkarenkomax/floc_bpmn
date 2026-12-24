import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

import { MarkdownView } from '../components/MarkdownView';
import { fetchDoc, fetchDocs, type DocRead, type DocSummary } from '../lib/api';
import { t } from '../lib/i18n';

const GROUP_LABELS: Record<string, string> = {
  guide: 'Руководство',
  project: 'Проект',
  releases: 'Релизы',
  adr: 'Архитектура',
  ideas: 'Идеи модулей',
};

function groupLabel(group: string): string {
  return t(GROUP_LABELS[group] ?? group);
}

/** Просмотр проектной документации: только чтение, Markdown без редактора. */
export function DocsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [docs, setDocs] = useState<DocSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [doc, setDoc] = useState<DocRead | null>(null);
  const [docError, setDocError] = useState<string | null>(null);
  const [docLoading, setDocLoading] = useState(false);
  const contentRef = useRef<HTMLElement | null>(null);

  const selected = searchParams.get('doc') ?? docs?.[0]?.slug ?? null;

  useEffect(() => {
    document.title = t('Документация — FLOC');
    return () => {
      document.title = 'FLOC — Flow Composer';
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    void fetchDocs(controller.signal)
      .then((items) => setDocs(items))
      .catch(() => {
        if (!controller.signal.aborted) {
          setError(t('Не удалось загрузить документацию'));
        }
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!selected) {
      return undefined;
    }
    const controller = new AbortController();
    setDocLoading(true);
    setDocError(null);
    void fetchDoc(selected, controller.signal)
      .then((value) => setDoc(value))
      .catch(() => {
        if (!controller.signal.aborted) {
          setDoc(null);
          setDocError(t('Не удалось загрузить документ'));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setDocLoading(false);
        }
      });
    return () => controller.abort();
  }, [selected]);

  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
  }, [doc?.slug]);

  const groups = useMemo(() => {
    const map = new Map<string, DocSummary[]>();
    for (const item of docs ?? []) {
      const bucket = map.get(item.group) ?? [];
      bucket.push(item);
      map.set(item.group, bucket);
    }
    return [...map.entries()];
  }, [docs]);

  return (
    <section className="page page--list docs-page">
      <header className="page-head">
        <div className="page-head__text">
          <span className="page-head__eyebrow">{t('Справка')}</span>
          <h1 className="page-head__title">{t('Документация')}</h1>
          <p className="page-head__subtitle">
            {t('Документация проекта в режиме просмотра Markdown, без редактирования.')}{' '}
          </p>
        </div>
      </header>

      {error ? <p className="dialog__error">{error}</p> : null}

      {docs === null ? (
        error ? null : (
          <p className="empty-state__text">{t('Загружаю документацию…')}</p>
        )
      ) : docs.length === 0 ? (
        <p className="empty-state__text">{t('Документация пока недоступна.')}</p>
      ) : (
        <div className="docs-browser">
          <nav className="docs-browser__nav" aria-label={t('Документация')}>
            {groups.map(([group, items]) => (
              <div key={group} className="docs-browser__group">
                <span className="docs-browser__group-title">{groupLabel(group)}</span>
                {items.map((item) => {
                  const active = item.slug === selected;
                  return (
                    <button
                      key={item.slug}
                      type="button"
                      className={`docs-browser__item${active ? ' is-active' : ''}`}
                      aria-current={active ? 'page' : undefined}
                      onClick={() => setSearchParams({ doc: item.slug })}
                    >
                      {item.title}
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>
          <article ref={contentRef} className="docs-browser__content">
            {docLoading ? (
              <p className="empty-state__text">{t('Загружаю документ…')}</p>
            ) : docError ? (
              <p className="dialog__error">{docError}</p>
            ) : doc ? (
              <MarkdownView text={doc.content} />
            ) : (
              <p className="empty-state__text">{t('Выберите документ.')}</p>
            )}
          </article>
        </div>
      )}
    </section>
  );
}
