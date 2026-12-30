import { clearSession, getToken } from './auth';
import { t } from './i18n';

export interface HealthResponse {
  status: 'ok';
  service: string;
  version: string;
  environment: string;
}

export type DiagramType = 'process' | 'choreography';

/** Старые ответы API типа не содержали: считаем их процессом (1.8.1). */
export function diagramTypeLabel(value: DiagramType | string | undefined): string {
  return value === 'choreography' ? t('Хореография') : t('Процесс');
}

export interface DiagramSummary {
  id: string;
  title: string;
  description: string | null;
  status: string;
  diagram_type?: DiagramType;
  folder_id?: string | null;
  deleted_at?: string | null;
  owner_id: string | null;
  /** 4.16: имя владельца (снимок сохраняется при удалении учётной записи). */
  owner_name?: string | null;
  owner_avatar?: string | null;
  owner_deleted?: boolean;
  etag: string | null;
  current_version_id: string | null;
  version_retention_days?: number | null;
  version_limit?: number | null;
  created_at: string;
  updated_at: string;
}

export interface FolderSummary {
  id: string;
  name: string;
  owner_id: string;
  parent_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface DiagramList {
  items: DiagramSummary[];
  total: number;
}

export interface VersionSummary {
  id: string;
  diagram_id: string;
  message: string | null;
  reason: 'initial' | 'manual' | 'participant_left' | 'restore' | 'autosave' | string;
  pinned: boolean;
  author_id: string | null;
  author_name: string | null;
  size: number;
  is_current: boolean;
  created_at: string;
}

export interface VersionFieldChange {
  field: string;
  before: string | null;
  after: string | null;
}

export interface VersionElementChange {
  id: string;
  type: string;
  name: string | null;
  fields: VersionFieldChange[];
}

export interface AttachmentSummary {
  id: string;
  diagram_id: string;
  element_id: string | null;
  filename: string;
  content_type: string | null;
  size: number;
  previewable: boolean;
  created_at: string;
}

export interface VersionDiff {
  base_id: string;
  target_id: string;
  added: VersionElementChange[];
  removed: VersionElementChange[];
  changed: VersionElementChange[];
  truncated: boolean;
}

export interface ValidationFinding {
  rule_id: string;
  severity: 'error' | 'warning' | 'info';
  message: string;
  element_id: string | null;
  element_name: string | null;
  line: number | null;
  column: number | null;
  hint: string | null;
}

export interface ValidationReport {
  valid: boolean;
  summary: { errors: number; warnings: number; infos: number };
  findings: ValidationFinding[];
  duration_ms: number;
  schema_version: string;
  config_errors?: string[];
}

export interface ValidationRuleInfo {
  rule_id: string;
  category: string;
  default_severity: ValidationFinding['severity'];
  title: string;
  description: string;
  group: string | null;
}

export interface ValidationOptions {
  /** Разово включить или выключить набор рекомендаций. */
  style?: 'on' | 'off';
  /** Разово перевести рекомендации в предупреждения. */
  strict?: boolean;
  /** Разово отключить отдельные рекомендации BPMN-STYLE-*. */
  styleDisabled?: string[];
  /** Чем проверять ветку BPMN-GATEWAY-001: условием или названием. */
  branchCondition?: 'expression' | 'name';
}

export interface AuthUser {
  id: string;
  email: string | null;
  username?: string | null;
  display_name: string;
  last_name?: string | null;
  first_name?: string | null;
  middle_name?: string | null;
  position?: string | null;
  avatar?: string | null;
  is_admin: boolean;
  is_anonymous: boolean;
  must_set_password?: boolean;
}

export interface AuthSession {
  token: string;
  expires_at: string;
  user: AuthUser;
}

export const API_BASE: string =
  (import.meta.env['VITE_API_BASE'] as string | undefined) ?? '/api/v1';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly detail?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * Текст ошибки из тела ответа FastAPI (`HTTPException(detail={...})`).
 * Сервер присылает `{ detail: { code, message, line, column } }`; показываем
 * причину, а не только код ответа.
 */
export function describeApiErrorDetail(detail: unknown): string {
  const body = (detail as { detail?: unknown } | null | undefined)?.detail ?? detail;
  if (typeof body === 'string') {
    return body.trim();
  }
  if (!body || typeof body !== 'object') {
    return '';
  }
  const record = body as { message?: unknown; line?: unknown; column?: unknown };
  const message = typeof record.message === 'string' ? record.message.trim() : '';
  const line = typeof record.line === 'number' ? record.line : undefined;
  if (!message) {
    return '';
  }
  return line === undefined ? message : t('{0} (строка {1})', { 0: message, 1: line });
}

function withAuth(init?: RequestInit): RequestInit {
  const token = getToken();
  if (!token) {
    return init ?? {};
  }
  const headers = new Headers(init?.headers);
  headers.set('Authorization', `Bearer ${token}`);
  return { ...init, headers };
}

/** 401 на закрытом API: локальную сессию пора переоформить. */
function handleUnauthorized(path: string, status: number): void {
  if (status !== 401 || path.startsWith('/auth/')) {
    return;
  }
  clearSession();
  if (window.location.pathname !== '/auth') {
    window.location.assign('/auth');
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, withAuth(init));
  if (!response.ok) {
    handleUnauthorized(path, response.status);
    let detail: unknown;
    try {
      detail = await response.json();
    } catch {
      detail = await response.text();
    }
    throw new ApiError(
      response.status,
      t('Запрос {0} вернул {1}', { 0: path, 1: response.status }),
      detail,
    );
  }
  return (await response.json()) as T;
}

/** Общий API-клиент для модулей: модуль не тянет внутренности редактора. */
export async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  return request<T>(path, init);
}

export async function apiRequestNoContent(path: string, init?: RequestInit): Promise<void> {
  return requestNoContent(path, init);
}

async function requestNoContent(path: string, init?: RequestInit): Promise<void> {
  const response = await fetch(`${API_BASE}${path}`, withAuth(init));
  if (!response.ok) {
    handleUnauthorized(path, response.status);
    let detail: unknown;
    try {
      detail = await response.json();
    } catch {
      detail = await response.text();
    }
    throw new ApiError(
      response.status,
      t('Запрос {0} вернул {1}', { 0: path, 1: response.status }),
      detail,
    );
  }
}

/** Достаёт человекочитаемое сообщение из ошибки API (detail.message). */
export function apiErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && 'detail' in error) {
    const detail = (error as { detail?: unknown }).detail;
    if (detail && typeof detail === 'object') {
      const nested = detail as { message?: unknown; detail?: { message?: unknown } };
      if (typeof nested.message === 'string') {
        return nested.message;
      }
      if (typeof nested.detail?.message === 'string') {
        return nested.detail.message;
      }
    }
  }
  return fallback;
}

export function login(login: string, password: string): Promise<AuthSession> {
  return request<AuthSession>('/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: login, password }),
  });
}

export function register(
  email: string,
  password: string,
  displayName: string,
  username = '',
): Promise<AuthSession> {
  return request<AuthSession>('/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email,
      password,
      display_name: displayName || null,
      username: username || null,
    }),
  });
}

export function fetchMe(signal?: AbortSignal): Promise<AuthUser> {
  return request<AuthUser>('/auth/me', { signal });
}

export function updateMyProfile(patch: {
  display_name?: string;
  last_name?: string | null;
  first_name?: string | null;
  middle_name?: string | null;
  position?: string | null;
  username?: string | null;
  email?: string | null;
}): Promise<AuthUser> {
  return request<AuthUser>('/auth/me', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
}

export function updateMyAvatar(avatar: string | null): Promise<AuthUser> {
  return request<AuthUser>('/auth/avatar', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ avatar }),
  });
}

export function changeMyPassword(
  currentPassword: string,
  newPassword: string,
  logoutOtherSessions = false,
): Promise<AuthUser> {
  return request<AuthUser>('/auth/password', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      current_password: currentPassword,
      new_password: newPassword,
      logout_other_sessions: logoutOtherSessions,
    }),
  });
}

export function setInitialPassword(newPassword: string): Promise<AuthUser> {
  return request<AuthUser>('/auth/set-password', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ new_password: newPassword }),
  });
}

export function logout(): Promise<void> {
  return requestNoContent('/auth/logout', { method: 'POST' });
}

export function fetchHealth(signal?: AbortSignal): Promise<HealthResponse> {
  return request<HealthResponse>('/health', { signal });
}

export function fetchDiagrams(
  signal?: AbortSignal,
  options: { trashed?: boolean; mine?: boolean } = {},
): Promise<DiagramList> {
  const suffix = `${options.trashed ? '&trashed=true' : ''}${options.mine ? '&mine=true' : ''}`;
  return request<DiagramList>(`/diagrams?limit=100${suffix}`, { signal });
}

export function fetchFolders(signal?: AbortSignal): Promise<FolderSummary[]> {
  return request<FolderSummary[]>('/folders', { signal });
}

export function createFolder(name: string, parentId?: string | null): Promise<FolderSummary> {
  return request<FolderSummary>('/folders', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, parent_id: parentId ?? null }),
  });
}

export function renameFolder(id: string, name: string): Promise<FolderSummary> {
  return request<FolderSummary>(`/folders/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name }),
  });
}

export function moveFolder(id: string, parentId: string | null): Promise<FolderSummary> {
  return request<FolderSummary>(`/folders/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ parent_id: parentId }),
  });
}

export function deleteFolder(id: string): Promise<void> {
  return requestNoContent(`/folders/${id}`, { method: 'DELETE' });
}

export type DiagramBulkAction = 'delete' | 'restore' | 'move';

export function bulkDiagrams(
  action: DiagramBulkAction,
  ids: string[],
  folderId?: string | null,
): Promise<{ updated: number }> {
  const payload: { action: DiagramBulkAction; ids: string[]; folder_id?: string | null } = {
    action,
    ids,
  };
  if (action === 'move') {
    payload.folder_id = folderId ?? null;
  }
  return request<{ updated: number }>('/diagrams/bulk', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function fetchDiagram(id: string, signal?: AbortSignal): Promise<DiagramSummary> {
  return request<DiagramSummary>(`/diagrams/${id}`, { signal });
}

export function transferDiagram(id: string, userId: string): Promise<DiagramSummary> {
  return request<DiagramSummary>(`/diagrams/${id}/transfer`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user_id: userId }),
  });
}

export async function fetchDiagramXml(id: string, signal?: AbortSignal): Promise<string> {
  const response = await fetch(`${API_BASE}/diagrams/${id}/bpmn`, withAuth({ signal }));
  if (!response.ok) {
    handleUnauthorized(`/diagrams/${id}/bpmn`, response.status);
    throw new ApiError(response.status, t('Не удалось загрузить XML: {0}', { 0: response.status }));
  }
  return response.text();
}

export async function fetchVersionXml(
  id: string,
  versionId: string,
  signal?: AbortSignal,
): Promise<string> {
  const init = withAuth({ signal });
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/xml');
  const response = await fetch(`${API_BASE}/diagrams/${id}/versions/${versionId}/xml`, {
    ...init,
    headers,
  });
  if (!response.ok) {
    handleUnauthorized(`/diagrams/${id}/versions/${versionId}/xml`, response.status);
    throw new ApiError(
      response.status,
      t('Не удалось загрузить версию: {0}', { 0: response.status }),
    );
  }
  return response.text();
}

export function fetchVersions(id: string, signal?: AbortSignal): Promise<VersionSummary[]> {
  return request<VersionSummary[]>(`/diagrams/${id}/versions?limit=50`, { signal });
}

export function fetchVersionDiff(
  id: string,
  base: string,
  target: string,
  signal?: AbortSignal,
): Promise<VersionDiff> {
  const query = new URLSearchParams({ base, target });
  return request<VersionDiff>(`/diagrams/${id}/versions/diff?${query.toString()}`, { signal });
}

export function createVersion(id: string, message?: string): Promise<VersionSummary> {
  return request<VersionSummary>(`/diagrams/${id}/versions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: message || null }),
  });
}

export function restoreVersion(
  id: string,
  versionId: string,
): Promise<{ etag: string; version_id: string }> {
  return request<{ etag: string; version_id: string }>(
    `/diagrams/${id}/versions/${versionId}/restore`,
    { method: 'POST' },
  );
}

export function fetchAttachments(
  id: string,
  elementId?: string | null,
  signal?: AbortSignal,
): Promise<AttachmentSummary[]> {
  const query = elementId ? `?${new URLSearchParams({ element_id: elementId }).toString()}` : '';
  return request<AttachmentSummary[]>(`/diagrams/${id}/attachments${query}`, { signal });
}

export function uploadAttachment(
  id: string,
  file: File,
  elementId?: string | null,
): Promise<AttachmentSummary> {
  const body = new FormData();
  body.append('file', file);
  if (elementId) {
    body.append('element_id', elementId);
  }
  return request<AttachmentSummary>(`/diagrams/${id}/attachments`, { method: 'POST', body });
}

export function updateVersionPin(
  id: string,
  versionId: string,
  pinned: boolean,
): Promise<VersionSummary> {
  return request<VersionSummary>(`/diagrams/${id}/versions/${versionId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pinned }),
  });
}

export function deleteAttachment(id: string, attachmentId: string): Promise<void> {
  return requestNoContent(`/diagrams/${id}/attachments/${attachmentId}`, { method: 'DELETE' });
}

export async function fetchAttachmentBlob(id: string, attachmentId: string): Promise<Blob> {
  const path = `/diagrams/${id}/attachments/${attachmentId}/content`;
  const response = await fetch(`${API_BASE}${path}`, withAuth());
  if (!response.ok) {
    handleUnauthorized(path, response.status);
    throw new ApiError(
      response.status,
      t('Не удалось открыть вложение: {0}', { 0: response.status }),
    );
  }
  return response.blob();
}

export function fetchValidation(
  id: string,
  signal?: AbortSignal,
  options: ValidationOptions = {},
): Promise<ValidationReport> {
  const query = new URLSearchParams();
  if (options.style) {
    query.set('style', options.style);
  }
  if (options.strict !== undefined) {
    query.set('strict', String(options.strict));
  }
  if (options.styleDisabled && options.styleDisabled.length > 0) {
    query.set('style_disabled', options.styleDisabled.join(','));
  }
  if (options.branchCondition) {
    query.set('branch_condition', options.branchCondition);
  }
  const suffix = query.size > 0 ? `?${query.toString()}` : '';
  return request<ValidationReport>(`/diagrams/${id}/validate${suffix}`, {
    method: 'POST',
    signal,
  });
}

export function fetchValidationRules(signal?: AbortSignal): Promise<ValidationRuleInfo[]> {
  return request<ValidationRuleInfo[]>('/diagrams/validation/rules', { signal });
}

export type SimulationVariable = boolean | number | string;

export interface SimulationStep {
  index: number;
  token: number;
  node_id: string;
  node_name: string | null;
  node_type: string;
  action: 'completed' | 'waiting' | 'merged';
  flow_id: string | null;
  message: string | null;
  wait_ms: number | null;
  /** Значения переменных после шага. */
  variables: Record<string, SimulationVariable>;
  /** Переменные, которые изменил этот шаг. */
  changed: string[];
}

export interface SimulationBranch {
  flow_id: string;
  flow_name: string | null;
  target_id: string;
  target_name: string | null;
  condition: string | null;
}

export interface SimulationDecision {
  node_id: string;
  node_name: string | null;
  node_type: string;
  reason: 'manual' | 'no_conditions' | 'variables_missing' | 'no_match';
  /** Инклюзивный шлюз допускает выбор нескольких исходящих потоков. */
  multiple: boolean;
  branches: SimulationBranch[];
}

/** id шлюза → выбранный поток или несколько потоков. */
export type SimulationChoices = Record<string, string | string[]>;

export interface SimulationEventOutcome {
  occurred: boolean;
  wait_ms: number | null;
}

/** id события → наступило ли оно и сколько ждать, мс. */
export type SimulationEvents = Record<string, SimulationEventOutcome>;

export interface SimulationCycle {
  node_ids: string[];
  labels: string[];
  start_index: number;
  occurrences: number;
}

export interface SimulationReport {
  schema_version: string;
  completed: boolean;
  steps: SimulationStep[];
  counts: Record<string, number>;
  tokens_started: number;
  tokens_completed: number;
  max_steps: number;
  decision: SimulationDecision | null;
  truncated: boolean;
  cycle: SimulationCycle | null;
}

export function simulateDiagram(
  id: string,
  variables: Record<string, SimulationVariable> = {},
  choices: SimulationChoices = {},
  signal?: AbortSignal,
  manualBranches = false,
  manualCycles = 1,
  events: SimulationEvents = {},
): Promise<SimulationReport> {
  return request<SimulationReport>(`/diagrams/${id}/simulate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      variables,
      choices,
      events,
      manual_branches: manualBranches,
      manual_cycles: manualCycles,
    }),
    signal,
  });
}

export interface SimulationRun {
  id: string;
  diagram_id: string;
  version_id: string | null;
  variables: Record<string, SimulationVariable>;
  choices: SimulationChoices;
  report: SimulationReport;
  created_at: string;
}

export interface SimulationTestCase {
  id: string;
  diagram_id: string;
  name: string;
  version_id: string | null;
  variables: Record<string, SimulationVariable>;
  choices: SimulationChoices;
  expected_steps: string[];
  expected_variables: Record<string, SimulationVariable>;
  created_at: string;
  updated_at: string;
}

export interface SimulationStepDiff {
  index: number;
  expected: string | null;
  actual: string | null;
}

export interface SimulationVariableDiff {
  name: string;
  expected: SimulationVariable | null;
  actual: SimulationVariable | null;
}

export interface SimulationTestCaseResult {
  passed: boolean;
  report: SimulationReport;
  step_diffs: SimulationStepDiff[];
  variable_diffs: SimulationVariableDiff[];
}

export function saveSimulationRun(
  id: string,
  variables: Record<string, SimulationVariable> = {},
  choices: SimulationChoices = {},
  manualBranches = false,
  manualCycles = 1,
  events: SimulationEvents = {},
): Promise<SimulationRun> {
  return request<SimulationRun>(`/diagrams/${id}/simulation-runs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      variables,
      choices,
      events,
      manual_branches: manualBranches,
      manual_cycles: manualCycles,
    }),
  });
}

export function fetchSimulationRuns(id: string): Promise<SimulationRun[]> {
  return request<SimulationRun[]>(`/diagrams/${id}/simulation-runs`);
}

export function deleteSimulationRun(id: string, runId: string): Promise<void> {
  return requestNoContent(`/diagrams/${id}/simulation-runs/${runId}`, { method: 'DELETE' });
}

export function fetchSimulationTestCases(id: string): Promise<SimulationTestCase[]> {
  return request<SimulationTestCase[]>(`/diagrams/${id}/test-cases`);
}

export function createSimulationTestCase(
  id: string,
  payload: {
    name: string;
    variables: Record<string, SimulationVariable>;
    choices: SimulationChoices;
    expected_steps: string[];
    expected_variables: Record<string, SimulationVariable>;
  },
): Promise<SimulationTestCase> {
  return request<SimulationTestCase>(`/diagrams/${id}/test-cases`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function updateSimulationTestCase(
  id: string,
  caseId: string,
  payload: {
    name?: string;
    variables?: Record<string, SimulationVariable>;
    choices?: SimulationChoices;
    expected_steps?: string[];
    expected_variables?: Record<string, SimulationVariable>;
    version_id?: string | null;
  },
): Promise<SimulationTestCase> {
  return request<SimulationTestCase>(`/diagrams/${id}/test-cases/${caseId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function deleteSimulationTestCase(id: string, caseId: string): Promise<void> {
  return requestNoContent(`/diagrams/${id}/test-cases/${caseId}`, { method: 'DELETE' });
}

export function runSimulationTestCase(
  id: string,
  caseId: string,
): Promise<SimulationTestCaseResult> {
  return request<SimulationTestCaseResult>(`/diagrams/${id}/test-cases/${caseId}/run`, {
    method: 'POST',
  });
}

export async function downloadValidationReport(id: string): Promise<Blob> {
  const response = await fetch(`${API_BASE}/diagrams/${id}/validation/report.docx`, withAuth());
  if (!response.ok) {
    throw new ApiError(response.status, t('Отчёт вернул {0}', { 0: response.status }));
  }
  return response.blob();
}

export async function saveDiagramXml(
  id: string,
  xml: string,
  etag: string | null,
  signal?: AbortSignal,
): Promise<{ etag: string; version_id: string }> {
  const response = await fetch(
    `${API_BASE}/diagrams/${id}/bpmn`,
    withAuth({
      method: 'PUT',
      headers: {
        'content-type': 'application/xml',
        ...(etag ? { 'If-Match': `"${etag}"` } : {}),
      },
      body: xml,
      signal,
    }),
  );

  if (!response.ok) {
    let detail: unknown;
    try {
      detail = await response.json();
    } catch {
      detail = await response.text();
    }
    throw new ApiError(
      response.status,
      t('Сохранение вернуло {0}', { 0: response.status }),
      detail,
    );
  }
  return (await response.json()) as { etag: string; version_id: string };
}

export type ServerExportFormat = 'json' | 'csv' | 'xlsx' | 'docx' | 'pdf';

export interface ExportJobSummary {
  id: string;
  diagram_id: string;
  format: ServerExportFormat;
  status: 'queued' | 'running' | 'done' | 'failed';
  progress: number;
  error: string | null;
  size: number;
  created_at: string;
  finished_at: string | null;
}

export function createExportJob(
  id: string,
  format: ServerExportFormat,
  xml: string,
  options: {
    pngBase64?: string;
    svg?: string;
    page?: 'A4' | 'A3';
    orientation?: 'portrait' | 'landscape';
  } = {},
): Promise<ExportJobSummary> {
  return request<ExportJobSummary>(`/diagrams/${id}/exports/${format}/jobs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      xml,
      png_base64: options.pngBase64 ?? null,
      svg: options.svg ?? null,
      page: options.page ?? 'A4',
      orientation: options.orientation ?? 'portrait',
    }),
  });
}

export function fetchExportJobs(id: string): Promise<ExportJobSummary[]> {
  return request<ExportJobSummary[]>(`/diagrams/${id}/exports/jobs`);
}

export function fetchExportJob(id: string, jobId: string): Promise<ExportJobSummary> {
  return request<ExportJobSummary>(`/diagrams/${id}/exports/jobs/${jobId}`);
}

export async function downloadExportJob(id: string, jobId: string): Promise<Blob> {
  const response = await fetch(
    `${API_BASE}/diagrams/${id}/exports/jobs/${jobId}/download`,
    withAuth(),
  );
  if (!response.ok) {
    throw new ApiError(response.status, t('Скачивание вернуло {0}', { 0: response.status }));
  }
  return response.blob();
}

export async function exportServerDocument(
  id: string,
  format: ServerExportFormat,
  xml: string,
  options: {
    pngBase64?: string;
    svg?: string;
    page?: 'A4' | 'A3';
    orientation?: 'portrait' | 'landscape';
  } = {},
): Promise<Blob> {
  const response = await fetch(
    `${API_BASE}/diagrams/${id}/exports/${format}`,
    withAuth({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        xml,
        png_base64: options.pngBase64 ?? null,
        svg: options.svg ?? null,
        page: options.page ?? 'A4',
        orientation: options.orientation ?? 'portrait',
      }),
    }),
  );
  if (!response.ok) {
    let detail: unknown;
    try {
      detail = await response.json();
    } catch {
      detail = await response.text();
    }
    throw new ApiError(response.status, t('Экспорт вернул {0}', { 0: response.status }), detail);
  }
  return response.blob();
}

export interface DiagramComment {
  id: string;
  diagram_id: string;
  element_id: string | null;
  body: string;
  author_id: string | null;
  resolved_at: string | null;
  created_at: string;
}

export type CommentStatus = 'all' | 'open' | 'resolved';

export interface CommentPage {
  items: DiagramComment[];
  total: number;
  limit: number;
  offset: number;
}

export interface CommentQuery {
  elementId?: string | null;
  status?: CommentStatus;
  authorId?: string | null;
  limit?: number;
  offset?: number;
}

export function fetchComments(
  diagramId: string,
  query: CommentQuery = {},
  signal?: AbortSignal,
): Promise<CommentPage> {
  const params = new URLSearchParams();
  if (query.elementId !== undefined && query.elementId !== null) {
    params.set('element_id', query.elementId);
  }
  if (query.status && query.status !== 'all') {
    params.set('status', query.status);
  }
  if (query.authorId) {
    params.set('author_id', query.authorId);
  }
  params.set('limit', String(query.limit ?? 50));
  params.set('offset', String(query.offset ?? 0));
  return request<CommentPage>(`/diagrams/${diagramId}/comments?${params.toString()}`, { signal });
}

export interface CommentSubscription {
  element_id: string | null;
  subscribed: boolean;
}

export function fetchCommentSubscription(
  diagramId: string,
  elementId: string | null,
  signal?: AbortSignal,
): Promise<CommentSubscription> {
  const params = new URLSearchParams();
  if (elementId !== null) {
    params.set('element_id', elementId);
  }
  return request<CommentSubscription>(
    `/diagrams/${diagramId}/comment-subscription?${params.toString()}`,
    { signal },
  );
}

export function setCommentSubscription(
  diagramId: string,
  elementId: string | null,
  subscribed: boolean,
): Promise<CommentSubscription> {
  return request<CommentSubscription>(`/diagrams/${diagramId}/comment-subscription`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ element_id: elementId, subscribed }),
  });
}

export interface NotificationItem {
  id: string;
  kind: 'mention' | 'comment' | 'module';
  diagram_id: string | null;
  diagram_title: string | null;
  comment_id: string | null;
  element_id: string | null;
  author_id: string | null;
  author_name: string | null;
  module: string | null;
  object_type: string | null;
  object_id: string | null;
  title: string | null;
  url: string | null;
  body: string;
  created_at: string;
  read_at: string | null;
}

export interface NotificationPage {
  items: NotificationItem[];
  total: number;
  unread: number;
  limit: number;
  offset: number;
}

export function fetchNotifications(
  options: { unreadOnly?: boolean; limit?: number; offset?: number } = {},
  signal?: AbortSignal,
): Promise<NotificationPage> {
  const params = new URLSearchParams();
  params.set('limit', String(options.limit ?? 20));
  params.set('offset', String(options.offset ?? 0));
  if (options.unreadOnly) {
    params.set('unread_only', 'true');
  }
  return request<NotificationPage>(`/notifications?${params.toString()}`, { signal });
}

export function markNotificationRead(id: string, read = true): Promise<void> {
  return requestNoContent(`/notifications/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ read }),
  });
}

export function markAllNotificationsRead(): Promise<{ updated: number }> {
  return request<{ updated: number }>('/notifications/read-all', { method: 'POST' });
}

export function createComment(
  diagramId: string,
  elementId: string | null,
  body: string,
  signal?: AbortSignal,
): Promise<DiagramComment> {
  return request<DiagramComment>(`/diagrams/${diagramId}/comments`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ element_id: elementId, body }),
    signal,
  });
}

export function updateComment(
  diagramId: string,
  commentId: string,
  patch: { body?: string; resolved?: boolean },
  signal?: AbortSignal,
): Promise<DiagramComment> {
  return request<DiagramComment>(`/diagrams/${diagramId}/comments/${commentId}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
    signal,
  });
}

export async function deleteComment(
  diagramId: string,
  commentId: string,
  signal?: AbortSignal,
): Promise<void> {
  return requestNoContent(`/diagrams/${diagramId}/comments/${commentId}`, {
    method: 'DELETE',
    signal,
  });
}

export function updateDiagram(
  id: string,
  patch: {
    title?: string;
    description?: string;
    status?: 'draft' | 'approved' | 'archived';
    version_retention_days?: number | null;
    version_limit?: number | null;
  },
): Promise<DiagramSummary> {
  return request<DiagramSummary>(`/diagrams/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
}

export function createDiagram(
  title: string,
  bpmnXml?: string,
  signal?: AbortSignal,
  notation?: string,
): Promise<DiagramSummary> {
  return request<DiagramSummary>('/diagrams', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title, bpmn_xml: bpmnXml ?? null, notation: notation ?? null }),
    signal,
  });
}

export interface NotationInfo {
  name: string;
  title: string;
  diagram_type: string;
  description: string;
  icon: string;
  builtin: boolean;
}

export function fetchNotations(signal?: AbortSignal): Promise<NotationInfo[]> {
  return request<NotationInfo[]>('/notations', { signal });
}

export interface DirectoryUser {
  id: string;
  email: string | null;
  username?: string | null;
  display_name: string;
}

export function fetchDirectoryUsers(query = '', signal?: AbortSignal): Promise<DirectoryUser[]> {
  const params = new URLSearchParams();
  if (query.trim()) {
    params.set('query', query.trim());
  }
  const suffix = params.toString() ? `?${params.toString()}` : '';
  return request<DirectoryUser[]>(`/directory/users${suffix}`, { signal });
}

/* --- 6.5: о программе ------------------------------------------------------ */

export interface AboutComponent {
  name: string;
  version: string;
  license: string;
  url: string;
}

export interface AboutGroup {
  title: string;
  items: AboutComponent[];
}

export interface AboutInfo {
  name: string;
  version: string;
  tagline: string;
  repository: string;
  groups: AboutGroup[];
  compatibility: string[];
  built_with: string[];
  notes: string;
}

export function fetchAbout(signal?: AbortSignal): Promise<AboutInfo> {
  return request<AboutInfo>('/about', { signal });
}

export interface DocSummary {
  slug: string;
  title: string;
  /** Раздел: `guide` — руководство, `releases` — релизы. */
  group: string;
  /** Язык документа: `ru` или `en`. */
  language: string;
}

export interface DocRead extends DocSummary {
  content: string;
}

export function fetchDocs(signal?: AbortSignal): Promise<DocSummary[]> {
  return request<DocSummary[]>('/docs', { signal });
}

export function fetchDoc(slug: string, signal?: AbortSignal): Promise<DocRead> {
  const path = slug
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/');
  return request<DocRead>(`/docs/${path}`, { signal });
}

export interface ModulePermissionInfo {
  key: string;
  title: string;
}

export interface ModuleInfo {
  name: string;
  title: string;
  version: string;
  description: string;
  source: string;
  permissions: ModulePermissionInfo[];
  granted_permissions: string[];
  has_frontend: boolean;
  frontend_entry: string | null;
  icon: string | null;
}

export function fetchModules(signal?: AbortSignal): Promise<ModuleInfo[]> {
  return request<ModuleInfo[]>('/modules', { signal });
}

export function moduleAssetUrl(moduleId: string, entry: string): string {
  const path = entry
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/');
  return `${API_BASE}/modules/${encodeURIComponent(moduleId)}/assets/${path}`;
}

export interface AdminModuleItem {
  id: string;
  name: string;
  version: string | null;
  description: string;
  permissions: ModulePermissionInfo[];
  min_core_version: string;
  installed: boolean;
  installed_version: string | null;
  installed_enabled: boolean;
  update_available: boolean;
  compatible: boolean;
  has_frontend: boolean;
  source: string | null;
  checksum: string | null;
  installed_at: string | null;
}

export interface AdminModulesList {
  items: AdminModuleItem[];
  catalog_checked: boolean;
  catalog_error: string | null;
}

export interface ModuleActionResult {
  module_id: string;
  version: string | null;
  installed: boolean;
  enabled: boolean;
  restart_required: boolean;
}

export function fetchAdminModules(
  refresh = false,
  signal?: AbortSignal,
): Promise<AdminModulesList> {
  return request<AdminModulesList>(refresh ? '/admin/modules?refresh=true' : '/admin/modules', {
    signal,
  });
}

export function installModule(moduleId: string, version?: string): Promise<ModuleActionResult> {
  return request<ModuleActionResult>(`/admin/modules/${encodeURIComponent(moduleId)}/install`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(version ? { version } : {}),
  });
}

export function enableModule(moduleId: string): Promise<ModuleActionResult> {
  return request<ModuleActionResult>(`/admin/modules/${encodeURIComponent(moduleId)}/enable`, {
    method: 'POST',
  });
}

export function disableModule(moduleId: string): Promise<ModuleActionResult> {
  return request<ModuleActionResult>(`/admin/modules/${encodeURIComponent(moduleId)}/disable`, {
    method: 'POST',
  });
}

export function uninstallModule(moduleId: string, dropData = false): Promise<ModuleActionResult> {
  return request<ModuleActionResult>(`/admin/modules/${encodeURIComponent(moduleId)}/uninstall`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drop_data: dropData }),
  });
}

export function restartBackend(): Promise<{ restarting: boolean }> {
  return request<{ restarting: boolean }>('/admin/modules/restart', { method: 'POST' });
}

export type ModulePermissionSubjectType = 'user' | 'group';

export interface ModulePermissionSubjectInfo {
  id: string;
  label: string;
  detail: string;
}

export interface ModulePermissionAccess {
  key: string;
  title: string;
  users: ModulePermissionSubjectInfo[];
  groups: ModulePermissionSubjectInfo[];
}

export interface ModulePermissionsList {
  module_id: string;
  module_title: string;
  permissions: ModulePermissionAccess[];
}

export function fetchModulePermissions(
  moduleId: string,
  signal?: AbortSignal,
): Promise<ModulePermissionsList> {
  return request<ModulePermissionsList>(
    `/admin/modules/${encodeURIComponent(moduleId)}/permissions`,
    { signal },
  );
}

export function grantModulePermission(
  moduleId: string,
  permissionKey: string,
  subjectType: ModulePermissionSubjectType,
  subjectId: string,
): Promise<ModulePermissionsList> {
  return request<ModulePermissionsList>(
    `/admin/modules/${encodeURIComponent(moduleId)}/permissions/${encodeURIComponent(permissionKey)}/grants`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subject_type: subjectType, subject_id: subjectId }),
    },
  );
}

export function revokeModulePermission(
  moduleId: string,
  permissionKey: string,
  subjectType: ModulePermissionSubjectType,
  subjectId: string,
): Promise<ModulePermissionsList> {
  return request<ModulePermissionsList>(
    `/admin/modules/${encodeURIComponent(moduleId)}/permissions/${encodeURIComponent(permissionKey)}/grants/${subjectType}/${encodeURIComponent(subjectId)}`,
    { method: 'DELETE' },
  );
}

export interface UpdateInfo {
  current_version: string;
  latest_version: string;
  update_available: boolean;
  tag: string | null;
  url: string | null;
  notes: string;
  published_at: string | null;
  checked: boolean;
}

export function fetchUpdates(signal?: AbortSignal, refresh = false): Promise<UpdateInfo> {
  return request<UpdateInfo>(refresh ? '/updates?refresh=true' : '/updates', { signal });
}

export interface BackupInfo {
  name: string;
  size_bytes: number;
  created_at: string;
}

export function fetchBackups(signal?: AbortSignal): Promise<BackupInfo[]> {
  return request<BackupInfo[]>('/admin/backups', { signal });
}

export function createBackup(): Promise<BackupInfo> {
  return request<BackupInfo>('/admin/backups', { method: 'POST' });
}

export function deleteBackup(name: string): Promise<void> {
  return requestNoContent(`/admin/backups/${encodeURIComponent(name)}`, { method: 'DELETE' });
}

export async function downloadBackupBlob(name: string): Promise<Blob> {
  const path = `/admin/backups/${encodeURIComponent(name)}/download`;
  const response = await fetch(`${API_BASE}${path}`, withAuth());
  if (!response.ok) {
    handleUnauthorized(path, response.status);
    throw new ApiError(response.status, t('Не удалось скачать бэкап: {0}', { 0: response.status }));
  }
  return response.blob();
}

export interface UpdateStatus {
  available: boolean;
  running: boolean;
  state: string;
  version: string | null;
  message: string | null;
  progress?: number;
  started_at: string | null;
  finished_at: string | null;
  log: string;
}

export function fetchUpdateStatus(signal?: AbortSignal): Promise<UpdateStatus> {
  return request<UpdateStatus>('/admin/update/status', { signal });
}

export function runUpdate(version?: string): Promise<UpdateStatus> {
  return request<UpdateStatus>('/admin/update', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ version: version ?? null }),
  });
}

/* --- 4.9: публичные ссылки ------------------------------------------------ */

export interface PublicShare {
  id: string;
  label: string;
  token: string | null;
  path: string | null;
  has_password: boolean;
  expires_at: string | null;
  created_by: string | null;
  created_at: string;
}

export interface PublicShareCreated extends PublicShare {
  token: string;
  path: string;
}

export interface PublicDiagram {
  id: string;
  title: string;
  description: string | null;
  diagram_type: string;
  etag: string | null;
  updated_at: string;
  xml: string;
}

export interface PublicConfig {
  markdown_image_hosts: string[];
  configured: boolean;
}

export function fetchPublicShares(diagramId: string): Promise<PublicShare[]> {
  return request<PublicShare[]>(`/diagrams/${diagramId}/shares`);
}

export function createPublicShare(
  diagramId: string,
  label: string,
  options: { password?: string; expiresAt?: string; expiresInMinutes?: number } = {},
): Promise<PublicShareCreated> {
  return request<PublicShareCreated>(`/diagrams/${diagramId}/shares`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      label,
      password: options.password || null,
      expires_at: options.expiresAt ?? null,
      expires_in_minutes: options.expiresInMinutes ?? null,
    }),
  });
}

export function reissuePublicShare(
  diagramId: string,
  shareId: string,
): Promise<PublicShareCreated> {
  return request<PublicShareCreated>(`/diagrams/${diagramId}/shares/${shareId}/token`, {
    method: 'POST',
  });
}

export function revokePublicShare(diagramId: string, shareId: string): Promise<void> {
  return requestNoContent(`/diagrams/${diagramId}/shares/${shareId}`, { method: 'DELETE' });
}

async function publicRequest<T>(
  path: string,
  signal?: AbortSignal,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, { signal, ...init });
  if (!response.ok) {
    let detail: unknown;
    try {
      detail = await response.json();
    } catch {
      detail = null;
    }
    throw new ApiError(
      response.status,
      t('Запрос {0} вернул {1}', { 0: path, 1: response.status }),
      detail,
    );
  }
  return (await response.json()) as T;
}

export function fetchPublicDiagram(token: string, signal?: AbortSignal): Promise<PublicDiagram> {
  return publicRequest<PublicDiagram>(`/public/diagrams/${encodeURIComponent(token)}`, signal);
}

export function unlockPublicDiagram(
  token: string,
  password: string,
  signal?: AbortSignal,
): Promise<PublicDiagram> {
  return publicRequest<PublicDiagram>(
    `/public/diagrams/${encodeURIComponent(token)}/unlock`,
    signal,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password }),
    },
  );
}

export function fetchPublicConfig(signal?: AbortSignal): Promise<PublicConfig> {
  return publicRequest<PublicConfig>('/public/config', signal);
}

/* --- 4.10: безопасность --------------------------------------------------- */

export interface SecuritySettings {
  rate_limit_enabled: boolean;
  rate_limit_per_minute: number;
  rate_limit_write_per_minute: number;
  request_timeout_seconds: number;
  max_request_body_bytes: number;
  hsts_enabled: boolean;
  content_security_policy: string;
  markdown_image_hosts: string[];
  headers: Record<string, string>;
  updated_at: string | null;
  updated_by: string | null;
}

export type SecurityUpdate = Omit<SecuritySettings, 'headers' | 'updated_at' | 'updated_by'>;

export function fetchSecuritySettings(signal?: AbortSignal): Promise<SecuritySettings> {
  return request<SecuritySettings>('/admin/security', { signal });
}

export function saveSecuritySettings(payload: SecurityUpdate): Promise<SecuritySettings> {
  return request<SecuritySettings>('/admin/security', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

/* --- 4.11: общая раскладка свойств ---------------------------------------- */

export interface SharedPropertiesLayout {
  sections: string[];
  fields: string[];
  width?: number;
}

export interface SharedPropertiesLayoutResponse {
  layout: SharedPropertiesLayout;
  configured: boolean;
  updated_at: string | null;
  updated_by: string | null;
}

export function fetchSharedPropertiesLayout(
  signal?: AbortSignal,
): Promise<SharedPropertiesLayoutResponse> {
  return request<SharedPropertiesLayoutResponse>('/settings/properties-layout', { signal });
}

export function saveSharedPropertiesLayout(
  layout: SharedPropertiesLayout,
): Promise<SharedPropertiesLayoutResponse> {
  return request<SharedPropertiesLayoutResponse>('/settings/properties-layout', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(layout),
  });
}

/* --- 4.12: пользователи и группы ------------------------------------------ */

export interface AdminUser {
  id: string;
  email: string | null;
  username?: string | null;
  display_name: string;
  last_name?: string | null;
  first_name?: string | null;
  middle_name?: string | null;
  position?: string | null;
  avatar?: string | null;
  is_admin: boolean;
  is_active: boolean;
  must_set_password?: boolean;
  created_at: string;
  groups: string[];
}

export interface AdminFolder {
  id: string;
  name: string;
  path: string;
  owner_id: string;
}

export interface GroupMember {
  id: string;
  email: string | null;
  username?: string | null;
  display_name: string;
}

export interface FolderGrant {
  folder_id: string;
  folder_name: string;
  folder_path: string;
  role: 'viewer' | 'commenter' | 'editor';
}

export interface AccessGroup {
  id: string;
  name: string;
  parent_id: string | null;
  created_at: string;
  members: GroupMember[];
  folders: FolderGrant[];
}

export function fetchAdminUsers(
  options: { query?: string; role?: string; sort?: string } = {},
  signal?: AbortSignal,
): Promise<AdminUser[]> {
  const params = new URLSearchParams();
  params.set('query', options.query ?? '');
  params.set('role', options.role ?? 'all');
  params.set('sort', options.sort ?? 'name');
  return request<AdminUser[]>(`/admin/users?${params.toString()}`, { signal });
}

export function updateAdminUser(
  id: string,
  patch: {
    username?: string | null;
    email?: string | null;
    display_name?: string;
    last_name?: string | null;
    first_name?: string | null;
    middle_name?: string | null;
    position?: string | null;
    avatar?: string | null;
    password?: string;
    is_admin?: boolean;
    is_active?: boolean;
  },
): Promise<AdminUser> {
  return request<AdminUser>(`/admin/users/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
}

export interface AdminUserCreateInput {
  email?: string | null;
  username?: string | null;
  display_name?: string | null;
  last_name?: string | null;
  first_name?: string | null;
  middle_name?: string | null;
  position?: string | null;
  password: string;
  is_admin?: boolean;
}

export function createAdminUser(input: AdminUserCreateInput): Promise<AdminUser> {
  return request<AdminUser>('/admin/users', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
}

export function deleteAdminUser(id: string): Promise<void> {
  return requestNoContent(`/admin/users/${id}`, { method: 'DELETE' });
}

export function fetchAdminFolders(signal?: AbortSignal): Promise<AdminFolder[]> {
  return request<AdminFolder[]>('/admin/folders', { signal });
}

export function fetchAccessGroups(signal?: AbortSignal): Promise<AccessGroup[]> {
  return request<AccessGroup[]>('/admin/groups', { signal });
}

export function createAccessGroup(name: string, parentId: string | null): Promise<AccessGroup> {
  return request<AccessGroup>('/admin/groups', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, parent_id: parentId }),
  });
}

export function updateAccessGroup(
  id: string,
  patch: { name?: string; parent_id?: string | null },
): Promise<AccessGroup> {
  return request<AccessGroup>(`/admin/groups/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
}

export function deleteAccessGroup(id: string): Promise<void> {
  return requestNoContent(`/admin/groups/${id}`, { method: 'DELETE' });
}

export function addGroupMember(groupId: string, userId: string): Promise<AccessGroup> {
  return request<AccessGroup>(`/admin/groups/${groupId}/members`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user_id: userId }),
  });
}

export function removeGroupMember(groupId: string, userId: string): Promise<AccessGroup> {
  return request<AccessGroup>(`/admin/groups/${groupId}/members/${userId}`, {
    method: 'DELETE',
  });
}

export function grantGroupFolder(
  groupId: string,
  folderId: string,
  role: 'viewer' | 'commenter' | 'editor',
): Promise<AccessGroup> {
  return request<AccessGroup>(`/admin/groups/${groupId}/folders`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ folder_id: folderId, role }),
  });
}

export function revokeGroupFolder(groupId: string, folderId: string): Promise<AccessGroup> {
  return request<AccessGroup>(`/admin/groups/${groupId}/folders/${folderId}`, {
    method: 'DELETE',
  });
}

/* --- 4.16: доступ к схеме и аудит ----------------------------------------- */

export interface AclEntry {
  user_id: string;
  email: string | null;
  display_name: string | null;
  role: 'viewer' | 'commenter' | 'editor';
}

export function fetchDiagramAcl(diagramId: string, signal?: AbortSignal): Promise<AclEntry[]> {
  return request<AclEntry[]>(`/diagrams/${diagramId}/acl`, { signal });
}

export function grantDiagramAccess(
  diagramId: string,
  userId: string,
  role: 'viewer' | 'commenter' | 'editor',
): Promise<AclEntry[]> {
  return request<AclEntry[]>(`/diagrams/${diagramId}/acl`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user_id: userId, role }),
  });
}

export function revokeDiagramAccess(diagramId: string, userId: string): Promise<void> {
  return requestNoContent(`/diagrams/${diagramId}/acl/${userId}`, { method: 'DELETE' });
}

export interface AuditEvent {
  id: string;
  actor_id: string | null;
  actor_name: string | null;
  action: string;
  subject_type: string;
  subject_id: string;
  subject_name: string | null;
  details: Record<string, unknown>;
  created_at: string;
}

export function fetchAuditEvents(
  options: { action?: string; limit?: number } = {},
  signal?: AbortSignal,
): Promise<AuditEvent[]> {
  const params = new URLSearchParams();
  params.set('limit', String(options.limit ?? 100));
  if (options.action) {
    params.set('action', options.action);
  }
  return request<AuditEvent[]>(`/admin/audit?${params.toString()}`, { signal });
}

/* --- 4.17: массовые права на папки ---------------------------------------- */

export type AccessRole = 'viewer' | 'commenter' | 'editor';

export interface BulkAccessItem {
  diagram_id: string;
  title: string;
  folder_id: string | null;
  folder_name: string | null;
  ok: boolean;
  message: string | null;
}

export interface BulkAccessResult {
  applied: boolean;
  group_id: string | null;
  user_id: string | null;
  role: AccessRole | null;
  items: BulkAccessItem[];
}

export function bulkDiagramAccess(payload: {
  diagram_ids: string[];
  group_id?: string;
  user_id?: string;
  role: AccessRole | null;
}): Promise<BulkAccessResult> {
  return request<BulkAccessResult>('/access/bulk', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

/* --- 4.18: личные настройки пользователя ---------------------------------- */

export interface UserPreferences {
  values: Record<string, unknown>;
  updated_at: string | null;
}

export function fetchUserPreferences(signal?: AbortSignal): Promise<UserPreferences> {
  return request<UserPreferences>('/settings/preferences', { signal });
}

export function saveUserPreferences(values: Record<string, unknown>): Promise<UserPreferences> {
  return request<UserPreferences>('/settings/preferences', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ values }),
  });
}
