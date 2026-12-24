import { useEffect, useMemo, useRef, useState } from 'react';

import { usePanelDrag } from '../hooks/usePanelDrag';
import {
  fetchValidationRules,
  type ValidationFinding,
  type ValidationReport,
  type ValidationRuleInfo,
} from '../lib/api';
import { t } from '../lib/i18n';
import { elementIdFromMessage } from '../lib/element-message';

const SEVERITIES = ['error', 'warning', 'info'] as const;
type Severity = (typeof SEVERITIES)[number];

const SEVERITY_LABEL: Record<Severity, string> = {
  error: t('Ошибки'),
  warning: t('Предупреждения'),
  info: t('Рекомендации'),
};

/** Панель результатов проверки схемы (2.3.2–2.3.3). */
export function ProblemsPanel({
  report,
  stale,
  busy,
  error,
  onSelect,
  onDownload,
  downloading,
  onCheck,
  onClose,
  highlighted,
  scope,
  autoLayout,
}: {
  report: ValidationReport | null;
  stale: boolean;
  busy: boolean;
  error: string | null;
  onSelect: (finding: ValidationFinding) => void;
  onDownload: () => void;
  downloading: boolean;
  onCheck: () => void;
  onClose: () => void;
  highlighted: ValidationFinding | null;
  scope: string;
  autoLayout: boolean;
}) {
  const [filters, setFilters] = useState<Record<Severity, boolean>>({
    error: true,
    warning: true,
    info: true,
  });
  const [collapsed, setCollapsed] = useState<Record<Severity, boolean>>({
    error: false,
    warning: false,
    info: false,
  });
  const [rules, setRules] = useState<Record<string, ValidationRuleInfo>>({});

  useEffect(() => {
    const controller = new AbortController();
    fetchValidationRules(controller.signal)
      .then((items) => setRules(Object.fromEntries(items.map((item) => [item.rule_id, item]))))
      .catch(() => {
        // Каталог описаний не критичен: панель работает и без него.
      });
    return () => controller.abort();
  }, []);

  const groups = useMemo(() => {
    const result: Record<Severity, ValidationFinding[]> = {
      error: [],
      warning: [],
      info: [],
    };
    for (const finding of report?.findings ?? []) {
      if (filters[finding.severity]) {
        result[finding.severity].push(finding);
      }
    }
    return result;
  }, [filters, report]);

  const counts = report?.summary ?? { errors: 0, warnings: 0, infos: 0 };
  const visibleCount = groups.error.length + groups.warning.length + groups.info.length;
  const drag = usePanelDrag('problems', scope, autoLayout);
  const highlightedRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    highlightedRef.current?.scrollIntoView({ block: 'nearest' });
  }, [highlighted]);

  const isHighlighted = (finding: ValidationFinding) =>
    highlighted !== null &&
    highlighted.rule_id === finding.rule_id &&
    highlighted.element_id === finding.element_id &&
    highlighted.message === finding.message;

  return (
    <section
      ref={drag.panelRef}
      className="comments-panel problems-panel"
      style={drag.panelStyle}
      aria-label={t('Проблемы')}
    >
      <header className="comments-panel__header" {...drag.handleProps}>
        <div>
          <h2 className="comments-panel__title">{t('Проблемы')}</h2>
          <p
            className="comments-panel__element"
            role="status"
            aria-live="polite"
            aria-atomic="true"
          >
            {report
              ? t('{0} находок · {1} мс', {
                  0: report.findings.length,
                  1: report.duration_ms.toFixed(1),
                })
              : t('проверка схемы')}
          </p>
        </div>
        <div className="problems-panel__actions">
          <button
            type="button"
            className="ghost-button ghost-button--small ghost-button--primary"
            disabled={busy}
            title={t('Проверить сохранённую версию схемы')}
            onClick={onCheck}
          >
            {busy ? t('Проверяем…') : t('Проверить')}
          </button>
          <button
            type="button"
            className="ghost-button ghost-button--small"
            disabled={!report || downloading}
            title={t('Скачать отчёт проверки в DOCX')}
            onClick={onDownload}
          >
            {downloading ? t('Отчёт…') : 'DOCX'}
          </button>
          <button
            type="button"
            className="ghost-button ghost-button--small"
            title={t('Закрыть')}
            aria-label={t('Закрыть')}
            onClick={onClose}
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>
      </header>

      {report?.config_errors?.length ? (
        <div className="problems-panel__config" role="status">
          <strong>{t('Конфиг правил')}</strong>
          <ul>
            {report.config_errors.map((message) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <p className="problems-panel__summary">
        {t('Ошибки:')} {counts.errors} {t('· Предупреждения:')} {counts.warnings}{' '}
        {t('· Рекомендации:')} {counts.infos}
      </p>

      <div className="problems-panel__filters" aria-label={t('Фильтр по важности')}>
        {SEVERITIES.map((severity) => {
          const count =
            severity === 'error'
              ? counts.errors
              : severity === 'warning'
                ? counts.warnings
                : counts.infos;
          return (
            <button
              key={severity}
              type="button"
              className={
                filters[severity]
                  ? `problems-panel__filter problems-panel__filter--${severity} problems-panel__filter--active`
                  : `problems-panel__filter problems-panel__filter--${severity}`
              }
              aria-pressed={filters[severity]}
              onClick={() =>
                setFilters((current) => ({ ...current, [severity]: !current[severity] }))
              }
            >
              <span className="problems-panel__dot" aria-hidden="true" />
              {SEVERITY_LABEL[severity]}
              <span className="problems-panel__count">{count}</span>
            </button>
          );
        })}
      </div>

      {stale ? (
        <p className="comments-panel__hint">
          {t('Есть несохранённые правки. Сохраните схему, чтобы проверить актуальную версию.')}{' '}
        </p>
      ) : null}
      {busy ? (
        <p className="comments-panel__hint" role="status" aria-live="polite">
          {t('Проверяется…')}{' '}
        </p>
      ) : null}
      {error ? <p className="comments-panel__error">{error}</p> : null}

      {report && report.findings.length === 0 ? (
        <p className="comments-panel__hint">{t('Проблем не найдено.')}</p>
      ) : null}
      {report && report.findings.length > 0 && visibleCount === 0 ? (
        <p className="comments-panel__hint">{t('Нет находок с выбранными фильтрами.')}</p>
      ) : null}

      {report && report.findings.length > 0 ? (
        <div className="problems-panel__groups">
          {SEVERITIES.map((severity) => {
            const items = groups[severity];
            if (items.length === 0) {
              return null;
            }
            return (
              <section
                key={severity}
                className={`problems-panel__group problems-panel__group--${severity}`}
              >
                <button
                  type="button"
                  className="problems-panel__group-title"
                  aria-expanded={!collapsed[severity]}
                  onClick={() =>
                    setCollapsed((current) => ({ ...current, [severity]: !current[severity] }))
                  }
                >
                  <span className="problems-panel__dot" aria-hidden="true" />
                  {SEVERITY_LABEL[severity]}
                  <span className="problems-panel__count">{items.length}</span>
                  <span className="problems-panel__chevron" aria-hidden="true">
                    {collapsed[severity] ? '▸' : '▾'}
                  </span>
                </button>
                {collapsed[severity] ? null : (
                  <ul className="problems-panel__list">
                    {items.map((finding, index) => {
                      const messageElementId = elementIdFromMessage(finding.message);
                      const linkedId = finding.element_id ?? messageElementId;
                      const element = linkedId ? finding.element_name || linkedId : null;
                      const ruleInfo = rules[finding.rule_id];
                      const current = isHighlighted(finding);
                      return (
                        <li key={`${finding.rule_id}:${finding.element_id ?? 'diagram'}:${index}`}>
                          <button
                            ref={current ? highlightedRef : undefined}
                            type="button"
                            className={current ? 'problem problem--highlighted' : 'problem'}
                            disabled={!linkedId}
                            title={
                              element
                                ? t('Перейти к {0}', { 0: element })
                                : t('Ошибка уровня схемы')
                            }
                            onClick={() => onSelect(finding)}
                          >
                            <span className="problem__message">{finding.message}</span>
                            <span className="problem__meta">
                              <code>{finding.rule_id}</code>
                              {ruleInfo ? <span>{t(ruleInfo.title)}</span> : null}
                              {element ? <span>{element}</span> : <span>{t('схема')}</span>}
                            </span>
                            {finding.hint ? (
                              <span className="problem__hint">{finding.hint}</span>
                            ) : null}
                          </button>
                          {ruleInfo ? (
                            <details className="problem__rule">
                              <summary>{t('Описание правила')}</summary>
                              <p>{t(ruleInfo.description)}</p>
                            </details>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      ) : null}

      {autoLayout ? null : (
        <span
          className="comments-panel__resize"
          aria-hidden="true"
          title={t('Изменить размер')}
          {...drag.resizeHandleProps}
        />
      )}
    </section>
  );
}
