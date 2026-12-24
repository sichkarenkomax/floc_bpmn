import { useCallback, useEffect, useState } from 'react';

import { usePanelDrag } from '../hooks/usePanelDrag';
import { Select } from './Select';
import {
  createSimulationTestCase,
  deleteSimulationRun,
  deleteSimulationTestCase,
  fetchSimulationRuns,
  fetchSimulationTestCases,
  runSimulationTestCase,
  saveSimulationRun,
  updateSimulationTestCase,
  type SimulationBranch,
  type SimulationChoices,
  type SimulationEvents,
  type SimulationReport,
  type SimulationRun,
  type SimulationStep,
  type SimulationTestCase,
  type SimulationTestCaseResult,
  type SimulationVariable,
} from '../lib/api';
import { formatSimulationVariable, parseSimulationVariables } from '../lib/simulation-variables';
import { elementIdFromMessage } from '../lib/element-message';
import { t } from '../lib/i18n';

const SPEEDS = [0.5, 1, 1.5, 2] as const;

/** Панель симуляции токена: запуск, шаги, автопроигрывание и журнал (этап 3). */
export function SimulationPanel({
  report,
  index,
  playing,
  speed,
  busy,
  error,
  onOpenError,
  variablesText,
  variablesError,
  onVariablesChange,
  eventsText,
  eventsError,
  onEventsChange,
  heatmap,
  onHeatmapChange,
  manual,
  onManualChange,
  manualCycles,
  onManualCyclesChange,
  onRun,
  onChooseBranch,
  onStep,
  onTogglePlay,
  onSpeedChange,
  onClose,
  scope,
  autoLayout,
  variables,
  choices,
  events,
  branchIndex,
}: {
  report: SimulationReport | null;
  index: number;
  playing: boolean;
  speed: number;
  busy: boolean;
  error: string | null;
  onOpenError?: (message: string) => void;
  variablesText: string;
  variablesError: string | null;
  onVariablesChange: (text: string) => void;
  eventsText: string;
  eventsError: string | null;
  onEventsChange: (text: string) => void;
  events: SimulationEvents;
  heatmap: boolean;
  onHeatmapChange: (value: boolean) => void;
  manual: boolean;
  onManualChange: (value: boolean) => void;
  manualCycles: number;
  onManualCyclesChange: (value: number) => void;
  onRun: () => void;
  onChooseBranch: (flowIds: string[]) => void;
  onStep: (index: number) => void;
  onTogglePlay: () => void;
  onSpeedChange: (speed: number) => void;
  onClose: () => void;
  scope: string;
  autoLayout: boolean;
  variables: Record<string, SimulationVariable>;
  choices: SimulationChoices;
  branchIndex: number;
}) {
  const steps = report?.steps ?? [];
  const total = steps.length;
  const current = total === 0 ? 0 : Math.min(index, total - 1);
  const currentStep: SimulationStep | undefined = steps[current];
  const atEnd = total > 0 && current >= total - 1;
  const stepVariables = Object.entries(currentStep?.variables ?? {});
  const changedNames = new Set(currentStep?.changed ?? []);

  const counts = report ? Object.entries(report.counts) : [];
  const drag = usePanelDrag('simulation', scope, autoLayout);

  return (
    <aside
      ref={drag.panelRef}
      className="comments-panel simulation-panel"
      style={drag.panelStyle}
      aria-label={t('Симуляция процесса')}
    >
      <header className="simulation-panel__header" {...drag.handleProps}>
        <h2 className="simulation-panel__title">{t('Симуляция')}</h2>
        <button
          type="button"
          className="ghost-button ghost-button--small"
          title={t('Закрыть')}
          aria-label={t('Закрыть')}
          onClick={onClose}
        >
          <span aria-hidden="true">×</span>
        </button>
      </header>

      <div className="simulation-panel__controls">
        <button
          type="button"
          className="ghost-button ghost-button--small ghost-button--primary"
          disabled={busy || Boolean(variablesError) || Boolean(eventsError)}
          onClick={onRun}
        >
          {report ? t('Перезапустить') : t('Запустить')}
        </button>
        <button
          type="button"
          className="ghost-button ghost-button--small"
          title={t('Предыдущий шаг')}
          aria-label={t('Предыдущий шаг')}
          disabled={current === 0 || !report}
          onClick={() => onStep(current - 1)}
        >
          ‹
        </button>
        <button
          type="button"
          className="ghost-button ghost-button--small"
          title={playing ? t('Пауза') : t('Играть')}
          aria-label={playing ? t('Пауза') : t('Играть')}
          disabled={!report || atEnd}
          onClick={onTogglePlay}
        >
          {playing ? '⏸' : '▶'}
        </button>
        <button
          type="button"
          className="ghost-button ghost-button--small"
          title={t('Следующий шаг')}
          aria-label={t('Следующий шаг')}
          disabled={!report || atEnd}
          onClick={() => onStep(current + 1)}
        >
          ›
        </button>
        <label className="simulation-panel__heatmap">
          <input
            type="checkbox"
            checked={heatmap}
            onChange={(event) => onHeatmapChange(event.currentTarget.checked)}
          />
          <span>{t('Тепловая карта')}</span>
        </label>
        <label
          className="simulation-panel__heatmap"
          title={t('На каждом шлюзе с несколькими выходами прогон ждёт ваш выбор')}
        >
          <input
            type="checkbox"
            checked={manual}
            onChange={(event) => onManualChange(event.currentTarget.checked)}
          />
          <span>{t('Выбирать ветку вручную')}</span>
        </label>
        <label
          className="simulation-panel__cycles"
          title={t(
            'Сколько раз подряд провести токен по выбранной ветке, прежде чем снова спросить',
          )}
        >
          <span>{t('Циклов')}</span>
          <input
            type="number"
            min={1}
            max={100}
            value={manualCycles}
            disabled={!manual}
            aria-label={t('Циклов до нового выбора ветки')}
            onChange={(event) =>
              onManualCyclesChange(
                Math.min(100, Math.max(1, Math.trunc(Number(event.currentTarget.value) || 1))),
              )
            }
          />
        </label>
        <label className="simulation-panel__speed">
          <span>{t('Скорость')}</span>
          <Select value={speed} onChange={(event) => onSpeedChange(Number(event.target.value))}>
            {SPEEDS.map((value) => (
              <option key={value} value={value}>
                {value}×
              </option>
            ))}
          </Select>
        </label>
      </div>

      <details className="simulation-panel__variables">
        <summary>{t('Переменные')}</summary>
        <textarea
          value={variablesText}
          rows={3}
          spellCheck={false}
          aria-label={t('Переменные симуляции')}
          placeholder={'approved = true\namount = 1200'}
          onChange={(event) => onVariablesChange(event.currentTarget.value)}
        />
        {variablesError ? (
          <p className="simulation-panel__error" role="alert">
            {variablesError}
          </p>
        ) : (
          <p className="simulation-panel__hint">
            {t('По строке на переменную:')} <code>{t('имя = значение')}</code>
            {t('. Числа,')} <code>true</code>/<code>false</code>{' '}
            {t('и строки; условия веток считаются по ним при запуске.')}{' '}
          </p>
        )}
      </details>

      <details className="simulation-panel__variables">
        <summary>{t('События')}</summary>
        <textarea
          value={eventsText}
          rows={3}
          spellCheck={false}
          aria-label={t('События симуляции')}
          placeholder={'Wait = да\nTimeout = нет\nTask = 500'}
          onChange={(event) => onEventsChange(event.currentTarget.value)}
        />
        {eventsError ? (
          <p className="simulation-panel__error" role="alert">
            {eventsError}
          </p>
        ) : (
          <p className="simulation-panel__hint">
            {t('По строке на событие:')} <code>{t('id = да | нет | мс')}</code>
            {t('. «Нет» останавливает токен на событии, число задаёт ожидание в миллисекундах.')}
          </p>
        )}
      </details>

      {busy ? <p className="simulation-panel__hint">{t('Считаем прогон…')}</p> : null}
      {error ? (
        <div className="simulation-panel__error" role="alert">
          <p>{error}</p>
          {elementIdFromMessage(error) && onOpenError ? (
            <button
              type="button"
              className="ghost-button ghost-button--small"
              onClick={() => onOpenError(error)}
            >
              {t('Перейти к элементу')}
            </button>
          ) : null}
        </div>
      ) : null}

      {report?.decision ? (
        <div
          className="simulation-panel__decision"
          role="group"
          aria-label={t('Выбор ветки симуляции')}
        >
          <p className="simulation-panel__hint">
            {report.decision.reason === 'manual'
              ? t('Включён ручной выбор ветки.')
              : report.decision.reason === 'variables_missing'
                ? t('Условие ссылается на переменные, которых нет в прогоне.')
                : report.decision.reason === 'no_match'
                  ? t('Ни одно условие не выполнилось.')
                  : t('У ветвей не заданы условия.')}{' '}
            {report.decision.multiple
              ? t('Можно выбрать несколько веток у')
              : t('Выберите ветку у')}{' '}
            «{report.decision.node_name || report.decision.node_id}»:
          </p>
          {report.decision.multiple ? (
            <MultiBranchChoice
              branches={report.decision.branches}
              busy={busy}
              onChoose={onChooseBranch}
            />
          ) : (
            <>
              <div className="simulation-panel__branches">
                {report.decision.branches.map((branch, branchPosition) => (
                  <button
                    key={branch.flow_id}
                    type="button"
                    className={
                      branchPosition === branchIndex
                        ? 'ghost-button ghost-button--small ghost-button--active'
                        : 'ghost-button ghost-button--small'
                    }
                    aria-current={branchPosition === branchIndex ? 'true' : undefined}
                    onClick={() => onChooseBranch([branch.flow_id])}
                  >
                    <span>{branch.flow_name || branch.target_name || branch.flow_id}</span>
                    {branch.target_name && branch.flow_name ? (
                      <small> → {branch.target_name}</small>
                    ) : null}
                    <small>
                      {branch.condition ? ` · ${branch.condition}` : t(' · без условия')}
                    </small>
                  </button>
                ))}
              </div>
              <p className="simulation-panel__hint">
                {t(
                  '↑/↓ — выбрать ветку, Enter — подтвердить. Пробел — пуск/пауза, ←/→ — шаг по журналу.',
                )}{' '}
              </p>
            </>
          )}
        </div>
      ) : null}

      {report?.cycle ? (
        <div className="simulation-panel__cycle" role="status" aria-live="polite">
          <p>
            <strong>{t('Похоже на цикл.')}</strong> {t('Прогон остановлен на лимите')}{' '}
            {report.max_steps} {t('шагов, но журнал сохранён. Повторяется участок (')}
            {report.cycle.occurrences} {t('раза):')}{' '}
          </p>
          <div className="simulation-panel__cycle-path">
            {report.cycle.labels.map((label, cycleIndex) => {
              const stepIndex = report.cycle!.start_index - 1 + cycleIndex;
              return (
                <button
                  key={`${label}-${cycleIndex}`}
                  type="button"
                  className="ghost-button ghost-button--small"
                  title={t('Перейти к шагу {0}', { 0: stepIndex + 1 })}
                  onClick={() => onStep(Math.min(stepIndex, total - 1))}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <p className="simulation-panel__hint">
            {t(
              'Цикл может быть задуман. Проверьте условия и поток по умолчанию на шлюзе перед повторяющимся участком; если цикл ожидаем — увеличьте лимит шагов в запросе.',
            )}{' '}
          </p>
        </div>
      ) : report?.truncated ? (
        <p className="simulation-panel__error" role="status">
          {t('Прогон остановлен на лимите')} {report.max_steps}{' '}
          {t(
            'шагов. Повторяющийся участок не найден — возможно, ветвление создало слишком много параллельных токенов.',
          )}{' '}
        </p>
      ) : null}

      {report ? (
        <>
          <p className="simulation-panel__summary" role="status" aria-live="polite">
            {report.truncated
              ? t('Остановлено на лимите: {0} шагов, токенов {1}/{2}', {
                  0: total,
                  1: report.tokens_completed,
                  2: report.tokens_started,
                })
              : report.completed
                ? t('Завершено: {0} шагов, токенов {1}/{2}', {
                    0: total,
                    1: report.tokens_completed,
                    2: report.tokens_started,
                  })
                : t('Не завершено: {0} шагов, токенов {1}/{2}', {
                    0: total,
                    1: report.tokens_completed,
                    2: report.tokens_started,
                  })}
          </p>

          {currentStep ? (
            <p className="simulation-panel__current">
              {t('Шаг')} {currentStep.index}/{total}:{' '}
              <strong>{currentStep.node_name || currentStep.node_id}</strong>
              {currentStep.action === 'waiting'
                ? ` · ${currentStep.message ?? t('ожидание веток')}`
                : ''}
            </p>
          ) : null}

          <div className="simulation-panel__state">
            <h3 className="simulation-panel__subtitle">{t('Переменные на шаге')}</h3>
            {stepVariables.length === 0 ? (
              <p className="simulation-panel__hint">{t('На этом шаге переменных нет.')}</p>
            ) : (
              <ul aria-label={t('Переменные на шаге')}>
                {stepVariables.map(([name, value]) => (
                  <li
                    key={name}
                    className={
                      changedNames.has(name)
                        ? 'simulation-panel__state-item simulation-panel__state-item--changed'
                        : 'simulation-panel__state-item'
                    }
                    title={changedNames.has(name) ? t('Изменено на этом шаге') : undefined}
                  >
                    <span className="simulation-panel__state-name">{name}</span>
                    <span className="simulation-panel__state-value">
                      {formatSimulationVariable(value)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <ol className="simulation-panel__log" aria-label={t('Журнал симуляции')}>
            {steps.map((step, stepIndex) => (
              <li key={`${step.index}-${step.token}-${step.node_id}`}>
                <button
                  type="button"
                  className={
                    stepIndex === current
                      ? 'simulation-panel__step simulation-panel__step--active'
                      : stepIndex < current
                        ? 'simulation-panel__step simulation-panel__step--past'
                        : 'simulation-panel__step'
                  }
                  aria-current={stepIndex === current ? 'step' : undefined}
                  onClick={() => onStep(stepIndex)}
                >
                  <span className="simulation-panel__step-index">{step.index}</span>
                  <span className="simulation-panel__step-name">
                    {step.node_name || step.node_id}
                  </span>
                  <span className="simulation-panel__step-meta">
                    {step.node_type.replace(/^bpmn:/, '')} {t('· токен')} {step.token}
                  </span>
                </button>
              </li>
            ))}
          </ol>

          <div className="simulation-panel__counts">
            <h3 className="simulation-panel__subtitle">{t('Прохождения')}</h3>
            {counts.length === 0 ? (
              <p className="simulation-panel__hint">{t('Пока нет пройденных элементов.')}</p>
            ) : (
              <ul>
                {counts.map(([nodeId, count]) => {
                  const node = steps.find((step) => step.node_id === nodeId);
                  const name = node?.node_name || nodeId;
                  const busiest = Math.max(...counts.map(([, value]) => value));
                  return (
                    <li key={nodeId}>
                      <span className="simulation-panel__count-name">{name}</span>
                      <span
                        className="simulation-panel__count-bar"
                        style={{ width: `${Math.round((count / busiest) * 100)}%` }}
                        aria-hidden="true"
                      />
                      <span className="simulation-panel__count-value">{count}</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </>
      ) : (
        <p className="simulation-panel__hint">
          {t(
            'Запустите прогон: токен пройдёт по сохранённой версии схемы. Подсветка покажет путь и текущий элемент, журнал — шаги и ожидания шлюзов.',
          )}{' '}
        </p>
      )}

      <SimulationLibrary
        diagramId={scope}
        report={report}
        variables={variables}
        choices={choices}
        events={events}
        manual={manual}
        manualCycles={manualCycles}
      />

      {autoLayout ? null : (
        <span
          className="comments-panel__resize"
          aria-hidden="true"
          title={t('Изменить размер')}
          {...drag.resizeHandleProps}
        />
      )}
    </aside>
  );
}

function formatRunTime(value: string): string {
  return new Date(value).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
}

/** Сохранённые прогоны и тест-кейсы диаграммы (этап 3.4). */
/** Выбор нескольких потоков инклюзивного шлюза: отметить и продолжить. */
function MultiBranchChoice({
  branches,
  busy,
  onChoose,
}: {
  branches: SimulationBranch[];
  busy: boolean;
  onChoose: (flowIds: string[]) => void;
}) {
  const [selected, setSelected] = useState<string[]>([]);

  useEffect(() => {
    setSelected([]);
  }, [branches]);

  const toggle = (flowId: string) => {
    setSelected((current) =>
      current.includes(flowId) ? current.filter((item) => item !== flowId) : [...current, flowId],
    );
  };

  return (
    <>
      <div className="simulation-panel__branches">
        {branches.map((branch) => {
          const active = selected.includes(branch.flow_id);
          return (
            <button
              key={branch.flow_id}
              type="button"
              className={
                active
                  ? 'ghost-button ghost-button--small ghost-button--active'
                  : 'ghost-button ghost-button--small'
              }
              aria-pressed={active}
              onClick={() => toggle(branch.flow_id)}
            >
              <span>{branch.flow_name || branch.target_name || branch.flow_id}</span>
              {branch.target_name && branch.flow_name ? (
                <small> → {branch.target_name}</small>
              ) : null}
              <small>{branch.condition ? ` · ${branch.condition}` : t(' · без условия')}</small>
            </button>
          );
        })}
      </div>
      <button
        type="button"
        className="ghost-button ghost-button--small ghost-button--primary"
        disabled={selected.length === 0 || busy}
        onClick={() => onChoose(selected)}
      >
        {t('Продолжить')}
        {selected.length > 1 ? ` (${selected.length})` : ''}
      </button>
      <p className="simulation-panel__hint">
        {t(
          'Отметьте нужные ветки и нажмите «Продолжить». Пробел — пуск/пауза, ←/→ — шаг по журналу.',
        )}{' '}
      </p>
    </>
  );
}

function SimulationLibrary({
  diagramId,
  report,
  variables,
  choices,
  events,
  manual,
  manualCycles,
}: {
  diagramId: string;
  report: SimulationReport | null;
  variables: Record<string, SimulationVariable>;
  choices: SimulationChoices;
  events: SimulationEvents;
  manual: boolean;
  manualCycles: number;
}) {
  const [runs, setRuns] = useState<SimulationRun[]>([]);
  const [cases, setCases] = useState<SimulationTestCase[]>([]);
  const [caseName, setCaseName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    caseId: string;
    value: SimulationTestCaseResult;
  } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [draftSteps, setDraftSteps] = useState('');
  const [draftExpected, setDraftExpected] = useState('');
  const [repin, setRepin] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [nextRuns, nextCases] = await Promise.all([
        fetchSimulationRuns(diagramId),
        fetchSimulationTestCases(diagramId),
      ]);
      setRuns(nextRuns);
      setCases(nextCases);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : t('не удалось загрузить прогоны'));
    }
  }, [diagramId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const perform = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : t('операция не удалась'));
    } finally {
      setBusy(false);
    }
  };

  const saveRun = () =>
    perform(async () => {
      if (!report) {
        return;
      }
      await saveSimulationRun(diagramId, variables, choices, manual, manualCycles, events);
      await refresh();
    });

  const saveCase = () =>
    perform(async () => {
      if (!report) {
        return;
      }
      const lastStep = report.steps[report.steps.length - 1];
      const finalVariables = lastStep?.variables ?? {};
      await createSimulationTestCase(diagramId, {
        name: caseName.trim() || t('Тест-кейс'),
        variables,
        choices,
        expected_steps: report.steps.map((step) => step.node_id),
        expected_variables: finalVariables,
      });
      setCaseName('');
      await refresh();
    });

  const runCase = (caseId: string) =>
    perform(async () => {
      const value = await runSimulationTestCase(diagramId, caseId);
      setResult({ caseId, value });
    });

  const startEdit = (item: SimulationTestCase) => {
    setEditing(item.id);
    setDraftName(item.name);
    setDraftSteps(item.expected_steps.join(', '));
    setDraftExpected(
      Object.entries(item.expected_variables)
        .map(([name, value]) => `${name} = ${formatSimulationVariable(value)}`)
        .join('\n'),
    );
    setRepin(false);
    setError(null);
  };

  const fillFromRun = () => {
    if (!report) {
      return;
    }
    setDraftSteps(report.steps.map((step) => step.node_id).join(', '));
    const lastStep = report.steps[report.steps.length - 1];
    setDraftExpected(
      Object.entries(lastStep?.variables ?? {})
        .map(([name, value]) => `${name} = ${formatSimulationVariable(value)}`)
        .join('\n'),
    );
  };

  const saveEdit = (item: SimulationTestCase) =>
    perform(async () => {
      const parsed = parseSimulationVariables(draftExpected);
      if (parsed.error) {
        throw new Error(parsed.error);
      }
      const steps = draftSteps
        .split(',')
        .map((step) => step.trim())
        .filter((step) => step !== '');
      await updateSimulationTestCase(diagramId, item.id, {
        name: draftName.trim() || item.name,
        expected_steps: steps,
        expected_variables: parsed.variables,
        ...(repin ? { version_id: null } : {}),
      });
      setEditing(null);
      await refresh();
    });

  const removeCase = (caseId: string) =>
    perform(async () => {
      await deleteSimulationTestCase(diagramId, caseId);
      setResult((current) => (current?.caseId === caseId ? null : current));
      await refresh();
    });

  return (
    <section
      className="simulation-panel__library"
      aria-label={t('Сохранённые прогоны и тест-кейсы')}
    >
      <div className="simulation-panel__library-actions">
        <button
          type="button"
          className="ghost-button ghost-button--small"
          disabled={busy || !report}
          onClick={() => void saveRun()}
        >
          {t('Сохранить прогон')}{' '}
        </button>
        <input
          className="simulation-panel__case-name"
          aria-label={t('Название тест-кейса')}
          placeholder={t('Название тест-кейса')}
          value={caseName}
          maxLength={255}
          onChange={(event) => setCaseName(event.currentTarget.value)}
        />
        <button
          type="button"
          className="ghost-button ghost-button--small"
          disabled={busy || !report}
          onClick={() => void saveCase()}
        >
          {t('Сохранить как тест-кейс')}{' '}
        </button>
      </div>

      {error ? (
        <p className="simulation-panel__error" role="alert">
          {error}
        </p>
      ) : null}

      <h3 className="simulation-panel__subtitle">{t('Сохранённые прогоны')}</h3>
      {runs.length === 0 ? (
        <p className="simulation-panel__hint">{t('Прогонов пока нет.')}</p>
      ) : (
        <ul className="simulation-panel__library-list">
          {runs.map((run) => (
            <li key={run.id} data-testid="sim-run">
              <span>{formatRunTime(run.created_at)}</span>
              <span className="simulation-panel__hint">
                {' '}
                · {run.report.steps.length} {t('шагов')}{' '}
                {run.report.completed ? '' : t(' · не завершён')}
              </span>
              <button
                type="button"
                className="ghost-button ghost-button--small"
                aria-label={t('Удалить прогон')}
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    await deleteSimulationRun(diagramId, run.id);
                    await refresh();
                  })
                }
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}

      <h3 className="simulation-panel__subtitle">{t('Тест-кейсы')}</h3>
      {cases.length === 0 ? (
        <p className="simulation-panel__hint">{t('Тест-кейсов пока нет.')}</p>
      ) : (
        <ul className="simulation-panel__library-list">
          {cases.map((item) => (
            <li key={item.id} data-testid="sim-case">
              {editing === item.id ? (
                <div className="simulation-panel__case-edit">
                  <input
                    className="simulation-panel__case-name"
                    aria-label={t('Имя тест-кейса')}
                    value={draftName}
                    maxLength={255}
                    onChange={(event) => setDraftName(event.currentTarget.value)}
                  />
                  <input
                    className="simulation-panel__case-name"
                    aria-label={t('Ожидаемые шаги')}
                    placeholder={t('id шагов через запятую')}
                    value={draftSteps}
                    onChange={(event) => setDraftSteps(event.currentTarget.value)}
                  />
                  <textarea
                    className="simulation-panel__case-name"
                    aria-label={t('Ожидаемые переменные')}
                    rows={2}
                    spellCheck={false}
                    value={draftExpected}
                    onChange={(event) => setDraftExpected(event.currentTarget.value)}
                  />
                  <label className="simulation-panel__case-repin">
                    <input
                      type="checkbox"
                      checked={repin}
                      onChange={(event) => setRepin(event.currentTarget.checked)}
                    />
                    <span>{t('Привязать к текущей версии')}</span>
                  </label>
                  <div className="simulation-panel__library-actions">
                    <button
                      type="button"
                      className="ghost-button ghost-button--small"
                      disabled={busy || !report}
                      onClick={fillFromRun}
                    >
                      {t('Из прогона')}{' '}
                    </button>
                    <button
                      type="button"
                      className="ghost-button ghost-button--small ghost-button--primary"
                      disabled={busy}
                      onClick={() => void saveEdit(item)}
                    >
                      {t('Сохранить')}{' '}
                    </button>
                    <button
                      type="button"
                      className="ghost-button ghost-button--small"
                      onClick={() => setEditing(null)}
                    >
                      {t('Отмена')}{' '}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <span>{item.name}</span>
                  <button
                    type="button"
                    className="ghost-button ghost-button--small"
                    aria-label={t('Запустить тест-кейс {0}', { 0: item.name })}
                    disabled={busy}
                    onClick={() => void runCase(item.id)}
                  >
                    {t('Запустить')}{' '}
                  </button>
                  <button
                    type="button"
                    className="ghost-button ghost-button--small"
                    aria-label={t('Изменить тест-кейс {0}', { 0: item.name })}
                    disabled={busy}
                    onClick={() => startEdit(item)}
                  >
                    {t('Изменить')}{' '}
                  </button>
                  <button
                    type="button"
                    className="ghost-button ghost-button--small"
                    aria-label={t('Удалить тест-кейс {0}', { 0: item.name })}
                    disabled={busy}
                    onClick={() => void removeCase(item.id)}
                  >
                    ×
                  </button>
                </>
              )}
              {result?.caseId === item.id ? (
                <div
                  className="simulation-panel__case-result"
                  role="status"
                  data-testid="sim-case-result"
                >
                  <strong>{result.value.passed ? t('Пройден') : t('Не пройден')}</strong>
                  {result.value.step_diffs.map((diff) => (
                    <span key={`step-${diff.index}`}>
                      {t('шаг')} {diff.index + 1}
                      {t(': ожидалось')} {diff.expected ?? '—'}
                      {t(', получено')} {diff.actual ?? '—'}
                    </span>
                  ))}
                  {result.value.variable_diffs.map((diff) => (
                    <span key={`variable-${diff.name}`}>
                      {diff.name}
                      {t(': ожидалось')}{' '}
                      {diff.expected === null ? '—' : formatSimulationVariable(diff.expected)}
                      {t(', получено')}{' '}
                      {diff.actual === null ? '—' : formatSimulationVariable(diff.actual)}
                    </span>
                  ))}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
