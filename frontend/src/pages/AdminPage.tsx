import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  addGroupMember,
  apiErrorMessage,
  createAccessGroup,
  createAdminUser,
  deleteAccessGroup,
  deleteAdminUser,
  fetchAccessGroups,
  fetchAdminFolders,
  fetchAdminUsers,
  fetchAuditEvents,
  fetchSecuritySettings,
  grantGroupFolder,
  removeGroupMember,
  revokeGroupFolder,
  saveSecuritySettings,
  updateAccessGroup,
  updateAdminUser,
  type AccessGroup,
  type AdminFolder,
  type AdminUser,
  type AuditEvent,
  type SecuritySettings,
} from '../lib/api';
import { getStoredUser } from '../lib/auth';
import { fileToAvatarDataUrl } from '../lib/avatar';
import { t } from '../lib/i18n';
import { BackupsTab, UpdateTab } from '../components/AdminMaintenance';
import { ModulesTab } from '../components/AdminModules';

type Tab = 'security' | 'users' | 'groups' | 'audit' | 'updates' | 'backups' | 'modules';
type Role = 'viewer' | 'commenter' | 'editor';

const ROLE_LABELS: Record<string, string> = {
  viewer: t('Чтение'),
  commenter: t('Комментарии'),
  editor: t('Изменение'),
  owner: t('Владелец'),
};

function formatBytes(value: number): string {
  if (value >= 1024 * 1024) {
    return t('{0} МиБ', { 0: (value / (1024 * 1024)).toFixed(1) });
  }
  return t('{0} КиБ', { 0: Math.round(value / 1024) });
}

const AUDIT_LABELS: Record<string, string> = {
  'diagram.owner_transfer': t('Передача владения'),
  'diagram.group_access_bulk': t('Массовые права группы'),
  'user.create': t('Создание пользователя'),
  'user.delete': t('Удаление пользователя'),
};

function auditDetails(event: AuditEvent): string {
  const details = event.details;
  if (event.action === 'diagram.owner_transfer') {
    return `${String(details['from_name'] ?? '—')} → ${String(details['to_name'] ?? '—')} (${String(
      details['to_email'] ?? '',
    )})`;
  }
  if (event.action === 'diagram.group_access_bulk') {
    const role = details['role'];
    const count = String(details['diagram_count'] ?? 0);
    return t('{0}; схем: {1}', {
      0: role === null ? 'отзыв' : `роль: ${ROLE_LABELS[String(role)] ?? role}`,
      1: count,
    });
  }
  return JSON.stringify(details);
}

function AuditTab() {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void fetchAuditEvents({ limit: 200 }, controller.signal)
      .then((value) => {
        setEvents(value);
        setError(null);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setError(t('не удалось загрузить журнал аудита'));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, []);

  if (error) {
    return <p className="dialog__error">{error}</p>;
  }
  if (loading) {
    return <p className="empty-state__text">{t('Загружаю журнал…')}</p>;
  }

  return (
    <div className="admin-grid">
      <section className="admin-card">
        <h2 className="settings-card__title">{t('Журнал аудита')}</h2>
        <p className="dialog__hint">
          {t(
            'Передача владения схемой и массовая выдача прав группам. Имена сохраняются снимком: удаление учётной записи не стирает историю.',
          )}{' '}
        </p>
        <ul className="admin-list audit-list">
          {events.map((event) => (
            <li key={event.id}>
              <span>
                <strong>{AUDIT_LABELS[event.action] ?? event.action}</strong>{' '}
                <small>
                  {event.subject_name ?? event.subject_id.slice(0, 8)} · {auditDetails(event)}
                </small>
                <small>
                  {event.actor_name ?? t('неизвестный')} ·{' '}
                  {new Date(event.created_at).toLocaleString('ru-RU')}
                </small>
              </span>
            </li>
          ))}
          {events.length === 0 ? <li className="dialog__hint">{t('Событий пока нет.')}</li> : null}
        </ul>
      </section>
    </div>
  );
}

function SecurityTab() {
  const [settings, setSettings] = useState<SecuritySettings | null>(null);
  const [draft, setDraft] = useState<SecuritySettings | null>(null);
  const [hosts, setHosts] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void fetchSecuritySettings(controller.signal)
      .then((value) => {
        setSettings(value);
        setDraft(value);
        setHosts(value.markdown_image_hosts.join(', '));
        setError(null);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setError(t('не удалось загрузить настройки безопасности'));
        }
      });
    return () => controller.abort();
  }, []);

  if (error) {
    return <p className="dialog__error">{error}</p>;
  }
  if (!draft) {
    return <p className="empty-state__text">{t('Загружаю политику…')}</p>;
  }

  const patch = (next: Partial<SecuritySettings>) => {
    setDraft((current) => (current ? { ...current, ...next } : current));
    setSaved(false);
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const updated = await saveSecuritySettings({
        rate_limit_enabled: draft.rate_limit_enabled,
        rate_limit_per_minute: draft.rate_limit_per_minute,
        rate_limit_write_per_minute: draft.rate_limit_write_per_minute,
        request_timeout_seconds: draft.request_timeout_seconds,
        max_request_body_bytes: draft.max_request_body_bytes,
        hsts_enabled: draft.hsts_enabled,
        content_security_policy: draft.content_security_policy,
        markdown_image_hosts: hosts
          .split(',')
          .map((host) => host.trim())
          .filter(Boolean),
      });
      setDraft(updated);
      setSettings(updated);
      setHosts(updated.markdown_image_hosts.join(', '));
      setSaved(true);
    } catch {
      setError(t('не удалось сохранить: проверьте числа и хосты картинок'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="admin-grid">
      <section className="admin-card">
        <h2 className="settings-card__title">{t('Лимиты запросов')}</h2>
        <label className="settings-field settings-field--checkbox">
          <input
            type="checkbox"
            checked={draft.rate_limit_enabled}
            onChange={(event) => patch({ rate_limit_enabled: event.target.checked })}
          />
          <span>{t('Ограничение включено')}</span>
        </label>
        <label className="settings-field">
          <span>{t('Чтение, запросов в минуту')}</span>
          <input
            type="number"
            min={1}
            max={100000}
            value={draft.rate_limit_per_minute}
            onChange={(event) => patch({ rate_limit_per_minute: Number(event.target.value) })}
          />
        </label>
        <label className="settings-field">
          <span>{t('Запись, запросов в минуту')}</span>
          <input
            type="number"
            min={1}
            max={100000}
            value={draft.rate_limit_write_per_minute}
            onChange={(event) => patch({ rate_limit_write_per_minute: Number(event.target.value) })}
          />
        </label>
        <label className="settings-field">
          <span>{t('Таймаут запроса, секунд')}</span>
          <input
            type="number"
            min={1}
            max={300}
            step={0.5}
            value={draft.request_timeout_seconds}
            onChange={(event) => patch({ request_timeout_seconds: Number(event.target.value) })}
          />
        </label>
        <label className="settings-field">
          <span>{t('Лимит тела, байт')}</span>
          <input
            type="number"
            min={1024}
            max={512 * 1024 * 1024}
            value={draft.max_request_body_bytes}
            onChange={(event) => patch({ max_request_body_bytes: Number(event.target.value) })}
          />
          <small className="dialog__hint">
            {t('Сейчас:')} {formatBytes(draft.max_request_body_bytes)}
          </small>
        </label>
      </section>

      <section className="admin-card">
        <h2 className="settings-card__title">{t('Заголовки и картинки')}</h2>
        <label className="settings-field settings-field--checkbox">
          <input
            type="checkbox"
            checked={draft.hsts_enabled}
            onChange={(event) => patch({ hsts_enabled: event.target.checked })}
          />
          <span>{t('HSTS (только для HTTPS)')}</span>
        </label>
        <label className="settings-field">
          <span>Content-Security-Policy</span>
          <textarea
            rows={3}
            value={draft.content_security_policy}
            onChange={(event) => patch({ content_security_policy: event.target.value })}
          />
        </label>
        <label className="settings-field">
          <span>{t('Хосты картинок Markdown через запятую')}</span>
          <input
            value={hosts}
            placeholder="images.example.com"
            onChange={(event) => {
              setHosts(event.target.value);
              setSaved(false);
            }}
          />
        </label>
        <p className="dialog__hint">
          {t(
            'Свой origin и data:image разрешены всегда. Список применяется в предпросмотре Markdown после сохранения.',
          )}{' '}
        </p>
        <div className="admin-actions">
          <button
            type="button"
            className="btn btn--primary"
            disabled={busy}
            onClick={() => void save()}
          >
            {busy ? t('Сохраняю…') : t('Сохранить')}
          </button>
          <span className="settings-saved" role="status">
            {saved ? t('Сохранено') : ''}
          </span>
        </div>
      </section>

      <section className="admin-card admin-card--wide">
        <h2 className="settings-card__title">{t('Эффективные security headers')}</h2>
        <dl className="admin-headers">
          {Object.entries(draft.headers).map(([name, value]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>
                <code>{value}</code>
              </dd>
            </div>
          ))}
        </dl>
        <p className="dialog__hint">
          {settings?.updated_at
            ? t('Изменено {0}', { 0: new Date(settings.updated_at).toLocaleString('ru-RU') })
            : t('Действуют значения окружения по умолчанию.')}
        </p>
      </section>
    </div>
  );
}

interface UserEditDraft {
  user: AdminUser;
  display_name: string;
  last_name: string;
  first_name: string;
  middle_name: string;
  position: string;
  username: string;
  email: string;
  password: string;
  avatar: string | null;
}

function UserEditDialog({
  draft,
  onChange,
  onClose,
  onSaved,
}: {
  draft: UserEditDraft;
  onChange: (next: UserEditDraft) => void;
  onClose: () => void;
  onSaved: (user: AdminUser) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const pickAvatar = async (file: File | undefined) => {
    if (!file) {
      return;
    }
    setError(null);
    try {
      onChange({ ...draft, avatar: await fileToAvatarDataUrl(file) });
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : t('Не удалось загрузить аватар.'));
    }
  };

  const save = async () => {
    const fullName = [draft.last_name, draft.first_name, draft.middle_name]
      .map((part) => part.trim())
      .filter(Boolean)
      .join(' ');
    if (!fullName) {
      setError(t('ФИО не должно быть пустым.'));
      return;
    }
    if (draft.password && draft.password.length < 8) {
      setError(t('Пароль должен быть не короче 8 символов.'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const updated = await updateAdminUser(draft.user.id, {
        last_name: draft.last_name.trim() || null,
        first_name: draft.first_name.trim() || null,
        middle_name: draft.middle_name.trim() || null,
        position: draft.position.trim() || null,
        username: draft.username.trim() || null,
        email: draft.email.trim() || null,
        avatar: draft.avatar,
        ...(draft.password ? { password: draft.password } : {}),
      });
      onSaved({ ...updated, groups: draft.user.groups });
    } catch (exc) {
      setError(apiErrorMessage(exc, t('Не удалось сохранить пользователя.')));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="dialog-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="dialog admin-user-edit"
        role="dialog"
        aria-modal="true"
        aria-label={t('Редактирование пользователя')}
      >
        <div className="dialog__header">
          <h2 className="dialog__title">
            {t('Пользователь')} {draft.user.display_name}
          </h2>
          <button type="button" className="ghost-button" onClick={onClose}>
            {t('Закрыть')}{' '}
          </button>
        </div>
        <div className="profile-avatar-row">
          {draft.avatar ? (
            <img className="profile-avatar" src={draft.avatar} alt="" />
          ) : (
            <span className="profile-avatar profile-avatar--letter">
              {(draft.last_name || draft.display_name).slice(0, 1).toUpperCase() || '?'}
            </span>
          )}
          <div className="profile-avatar-actions">
            <label className="btn btn--secondary profile-upload">
              {t('Загрузить аватар')}{' '}
              <input
                type="file"
                accept="image/*"
                hidden
                onChange={(event) => void pickAvatar(event.target.files?.[0])}
              />
            </label>
            {draft.avatar ? (
              <button
                type="button"
                className="ghost-button ghost-button--danger"
                onClick={() => onChange({ ...draft, avatar: null })}
              >
                {t('Удалить аватар')}{' '}
              </button>
            ) : null}
          </div>
        </div>
        <div className="dialog-form">
          <label>
            <span>{t('Фамилия')}</span>
            <input
              maxLength={255}
              value={draft.last_name}
              autoComplete="off"
              onChange={(event) => onChange({ ...draft, last_name: event.target.value })}
            />
          </label>
          <label>
            <span>{t('Имя')}</span>
            <input
              maxLength={255}
              value={draft.first_name}
              autoComplete="off"
              onChange={(event) => onChange({ ...draft, first_name: event.target.value })}
            />
          </label>
          <label>
            <span>{t('Отчество')}</span>
            <input
              maxLength={255}
              value={draft.middle_name}
              autoComplete="off"
              onChange={(event) => onChange({ ...draft, middle_name: event.target.value })}
            />
          </label>
          <label>
            <span>{t('Должность')}</span>
            <input
              maxLength={255}
              value={draft.position}
              onChange={(event) => onChange({ ...draft, position: event.target.value })}
            />
          </label>
          <label>
            <span>{t('Логин')}</span>
            <input
              maxLength={64}
              value={draft.username}
              onChange={(event) => onChange({ ...draft, username: event.target.value })}
            />
          </label>
          <label>
            <span>Email</span>
            <input
              type="email"
              maxLength={320}
              value={draft.email}
              onChange={(event) => onChange({ ...draft, email: event.target.value })}
            />
          </label>
          <label>
            <span>{t('Новый пароль (необязательно)')}</span>
            <input
              type="password"
              autoComplete="new-password"
              minLength={8}
              placeholder={t('Оставьте пустым, чтобы не менять')}
              value={draft.password}
              onChange={(event) => onChange({ ...draft, password: event.target.value })}
            />
          </label>
          {draft.user.must_set_password ? (
            <p className="dialog__hint">
              {t('Пользователь ещё не задал пароль при первом входе.')}{' '}
            </p>
          ) : null}
        </div>
        {error ? <p className="dialog__error">{error}</p> : null}
        <div className="admin-actions">
          <button
            type="button"
            className="btn btn--primary"
            disabled={busy}
            onClick={() => void save()}
          >
            {busy ? t('Сохраняю…') : t('Сохранить')}{' '}
          </button>
          <button type="button" className="ghost-button" disabled={busy} onClick={onClose}>
            {t('Отмена')}{' '}
          </button>
        </div>
      </div>
    </div>
  );
}

interface CreateUserDraft {
  last_name: string;
  first_name: string;
  middle_name: string;
  position: string;
  username: string;
  email: string;
  password: string;
  is_admin: boolean;
}

const EMPTY_CREATE_DRAFT: CreateUserDraft = {
  last_name: '',
  first_name: '',
  middle_name: '',
  position: '',
  username: '',
  email: '',
  password: '',
  is_admin: false,
};

/** Диалог создания учётной записи: работает и при закрытой регистрации. */
function CreateUserDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (user: AdminUser) => void;
}) {
  const [draft, setDraft] = useState<CreateUserDraft>(EMPTY_CREATE_DRAFT);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const fullName = [draft.last_name, draft.first_name, draft.middle_name]
      .map((part) => part.trim())
      .filter(Boolean)
      .join(' ');
    if (!fullName) {
      setError(t('ФИО не должно быть пустым.'));
      return;
    }
    if (!draft.username.trim() && !draft.email.trim()) {
      setError(t('Укажите логин или email — без них войти нельзя.'));
      return;
    }
    if (draft.password.length < 8) {
      setError(t('Пароль должен быть не короче 8 символов.'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await createAdminUser({
        last_name: draft.last_name.trim() || null,
        first_name: draft.first_name.trim() || null,
        middle_name: draft.middle_name.trim() || null,
        position: draft.position.trim() || null,
        username: draft.username.trim() || null,
        email: draft.email.trim() || null,
        password: draft.password,
        is_admin: draft.is_admin,
      });
      onCreated(created);
    } catch (exc) {
      setError(apiErrorMessage(exc, t('Не удалось создать пользователя.')));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="dialog-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="dialog admin-user-edit"
        role="dialog"
        aria-modal="true"
        aria-label={t('Новый пользователь')}
      >
        <div className="dialog__header">
          <h2 className="dialog__title">{t('Новый пользователь')}</h2>
          <button type="button" className="ghost-button" onClick={onClose}>
            {t('Закрыть')}{' '}
          </button>
        </div>
        <div className="dialog-form">
          <label>
            <span>{t('Фамилия')}</span>
            <input
              maxLength={255}
              value={draft.last_name}
              autoComplete="off"
              onChange={(event) => setDraft({ ...draft, last_name: event.target.value })}
            />
          </label>
          <label>
            <span>{t('Имя')}</span>
            <input
              maxLength={255}
              value={draft.first_name}
              autoComplete="off"
              onChange={(event) => setDraft({ ...draft, first_name: event.target.value })}
            />
          </label>
          <label>
            <span>{t('Отчество')}</span>
            <input
              maxLength={255}
              value={draft.middle_name}
              autoComplete="off"
              onChange={(event) => setDraft({ ...draft, middle_name: event.target.value })}
            />
          </label>
          <label>
            <span>{t('Должность')}</span>
            <input
              maxLength={255}
              value={draft.position}
              onChange={(event) => setDraft({ ...draft, position: event.target.value })}
            />
          </label>
          <label>
            <span>{t('Логин')}</span>
            <input
              maxLength={64}
              value={draft.username}
              autoComplete="off"
              onChange={(event) => setDraft({ ...draft, username: event.target.value })}
            />
          </label>
          <label>
            <span>Email</span>
            <input
              type="email"
              maxLength={320}
              value={draft.email}
              onChange={(event) => setDraft({ ...draft, email: event.target.value })}
            />
          </label>
          <label>
            <span>{t('Пароль')}</span>
            <input
              type="password"
              autoComplete="new-password"
              minLength={8}
              value={draft.password}
              onChange={(event) => setDraft({ ...draft, password: event.target.value })}
            />
          </label>
          <label className="settings-field settings-field--checkbox">
            <input
              type="checkbox"
              checked={draft.is_admin}
              onChange={(event) => setDraft({ ...draft, is_admin: event.target.checked })}
            />
            <span>{t('Сделать администратором')}</span>
          </label>
          <p className="dialog__hint">
            {t('Передайте логин и пароль пользователю. Сменить пароль он сможет в профиле.')}{' '}
          </p>
        </div>
        {error ? <p className="dialog__error">{error}</p> : null}
        <div className="admin-actions">
          <button
            type="button"
            className="btn btn--primary"
            disabled={busy}
            onClick={() => void save()}
          >
            {busy ? t('Создаю…') : t('Создать')}{' '}
          </button>
          <button type="button" className="ghost-button" disabled={busy} onClick={onClose}>
            {t('Отмена')}{' '}
          </button>
        </div>
      </div>
    </div>
  );
}

function UsersTab() {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [query, setQuery] = useState('');
  const [role, setRole] = useState('all');
  const [sort, setSort] = useState('name');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [menuId, setMenuId] = useState<string | null>(null);
  const [editing, setEditing] = useState<UserEditDraft | null>(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        setUsers(await fetchAdminUsers({ query, role, sort }, signal));
        setError(null);
      } catch {
        if (!signal?.aborted) {
          setError(t('не удалось загрузить пользователей'));
        }
      }
    },
    [query, role, sort],
  );

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => void load(controller.signal), 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [load]);

  useEffect(() => {
    if (!menuId) {
      return;
    }
    const close = () => setMenuId(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [menuId]);

  const patch = async (user: AdminUser, next: { is_admin?: boolean; is_active?: boolean }) => {
    setBusy(true);
    setMenuId(null);
    try {
      const updated = await updateAdminUser(user.id, next);
      setUsers((current) =>
        current.map((item) =>
          item.id === updated.id ? { ...item, ...updated, groups: item.groups } : item,
        ),
      );
      setError(null);
    } catch (exc) {
      setError(apiErrorMessage(exc, t('не удалось изменить пользователя')));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (user: AdminUser) => {
    if (
      !window.confirm(
        t('Удалить пользователя {0}? Это действие нельзя отменить.', { 0: user.display_name }),
      )
    ) {
      return;
    }
    setBusy(true);
    setMenuId(null);
    try {
      await deleteAdminUser(user.id);
      setUsers((current) => current.filter((item) => item.id !== user.id));
      setError(null);
    } catch (exc) {
      setError(apiErrorMessage(exc, t('не удалось удалить пользователя')));
    } finally {
      setBusy(false);
    }
  };

  const openEdit = (user: AdminUser) => {
    setMenuId(null);
    setEditing({
      user,
      display_name: user.display_name,
      last_name: user.last_name ?? '',
      first_name: user.first_name ?? '',
      middle_name: user.middle_name ?? '',
      position: user.position ?? '',
      username: user.username ?? '',
      email: user.email ?? '',
      password: '',
      avatar: user.avatar ?? null,
    });
  };

  return (
    <section className="admin-card admin-card--wide">
      <div className="admin-toolbar">
        <input
          className="admin-search"
          value={query}
          placeholder={t('Поиск по ФИО, логину, должности или email')}
          onChange={(event) => setQuery(event.target.value)}
        />
        <select
          value={role}
          onChange={(event) => setRole(event.target.value)}
          aria-label={t('Роль')}
        >
          <option value="all">{t('Все роли')}</option>
          <option value="admin">{t('Администраторы')}</option>
          <option value="member">{t('Пользователи')}</option>
          <option value="inactive">{t('Отключённые')}</option>
        </select>
        <select
          value={sort}
          onChange={(event) => setSort(event.target.value)}
          aria-label={t('Сортировка')}
        >
          <option value="name">{t('По имени')}</option>
          <option value="email">{t('По email')}</option>
          <option value="created">{t('Сначала новые')}</option>
        </select>
        <button
          type="button"
          className="btn btn--primary admin-toolbar__action"
          disabled={busy}
          onClick={() => setCreating(true)}
        >
          {t('Добавить пользователя')}
        </button>
      </div>
      {error ? <p className="dialog__error">{error}</p> : null}
      <div className="admin-users">
        {users.map((user) => {
          const isSelf = getStoredUser()?.id === user.id;
          return (
            <article key={user.id} className="admin-user">
              {user.avatar ? (
                <img
                  className="admin-user__avatar admin-user__avatar--image"
                  src={user.avatar}
                  alt=""
                />
              ) : (
                <div className="admin-user__avatar" aria-hidden="true">
                  {user.display_name.slice(0, 1).toUpperCase()}
                </div>
              )}
              <div className="admin-user__body">
                <strong>{user.display_name}</strong>
                {user.position ? <span>{user.position}</span> : null}
                <span>{[user.username, user.email].filter(Boolean).join(' · ')}</span>
                <span className="admin-user__groups">
                  {user.groups.length > 0 ? user.groups.join(' · ') : t('Без групп')}
                </span>
              </div>
              <div className="admin-user__roles">
                <span
                  className={`diagram-card__status${user.is_admin ? ' diagram-card__status--approved' : ''}`}
                >
                  {user.is_admin ? t('Админ') : t('Пользователь')}
                </span>
                {!user.is_active ? (
                  <span className="admin-user__inactive">{t('отключён')}</span>
                ) : null}
                {user.must_set_password ? (
                  <span className="admin-user__inactive">{t('не задал пароль')}</span>
                ) : null}
              </div>
              <div className="admin-user__menu-wrap">
                <button
                  type="button"
                  className="ghost-button admin-user__menu-toggle"
                  aria-label={t('Действия с пользователем')}
                  aria-haspopup="menu"
                  aria-expanded={menuId === user.id}
                  disabled={busy}
                  onClick={(event) => {
                    event.stopPropagation();
                    setMenuId((current) => (current === user.id ? null : user.id));
                  }}
                >
                  ⋮
                </button>
                {menuId === user.id ? (
                  <div
                    className="admin-user__menu"
                    role="menu"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <button type="button" role="menuitem" onClick={() => openEdit(user)}>
                      {t('Редактировать профиль')}{' '}
                    </button>
                    {!isSelf ? (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => void patch(user, { is_admin: !user.is_admin })}
                      >
                        {user.is_admin ? t('Снять админа') : t('Сделать админом')}{' '}
                      </button>
                    ) : null}
                    {!isSelf ? (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => void patch(user, { is_active: !user.is_active })}
                      >
                        {user.is_active ? t('Отключить') : t('Включить')}{' '}
                      </button>
                    ) : null}
                    {!isSelf ? (
                      <button
                        type="button"
                        role="menuitem"
                        className="is-danger"
                        onClick={() => void remove(user)}
                      >
                        {t('Удалить пользователя')}{' '}
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </article>
          );
        })}
        {users.length === 0 && !error ? (
          <p className="empty-state__text">{t('Никого не нашли.')}</p>
        ) : null}
      </div>
      {creating ? (
        <CreateUserDialog
          onClose={() => setCreating(false)}
          onCreated={(created) => {
            setUsers((current) => [created, ...current]);
            setCreating(false);
          }}
        />
      ) : null}
      {editing ? (
        <UserEditDialog
          draft={editing}
          onChange={setEditing}
          onClose={() => setEditing(null)}
          onSaved={(updated) => {
            setUsers((current) =>
              current.map((item) => (item.id === updated.id ? { ...item, ...updated } : item)),
            );
            setEditing(null);
          }}
        />
      ) : null}
    </section>
  );
}

function GroupTree({
  groups,
  selected,
  onSelect,
  depth = 0,
}: {
  groups: AccessGroup[];
  selected: string | null;
  onSelect: (id: string) => void;
  depth?: number;
}) {
  return (
    <ul className="admin-group-tree" style={{ paddingLeft: depth === 0 ? 0 : 14 }}>
      {groups.map((group) => (
        <li key={group.id}>
          <button
            type="button"
            className={`admin-group-tree__item${selected === group.id ? ' is-active' : ''}`}
            onClick={() => onSelect(group.id)}
          >
            <span aria-hidden="true">📁</span>
            <span>{group.name}</span>
            <small>{group.members.length}</small>
          </button>
          {groups.some((item) => item.parent_id === group.id) ? (
            <GroupTree
              groups={groups.filter((item) => item.parent_id === group.id)}
              selected={selected}
              onSelect={onSelect}
              depth={depth + 1}
            />
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function GroupsTab() {
  const [groups, setGroups] = useState<AccessGroup[]>([]);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [folders, setFolders] = useState<AdminFolder[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [newParent, setNewParent] = useState('');
  const [memberId, setMemberId] = useState('');
  const [folderId, setFolderId] = useState('');
  const [folderRole, setFolderRole] = useState<Role>('viewer');
  const [rename, setRename] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [nextGroups, nextUsers, nextFolders] = await Promise.all([
        fetchAccessGroups(),
        fetchAdminUsers({}),
        fetchAdminFolders(),
      ]);
      setGroups(nextGroups);
      setUsers(nextUsers);
      setFolders(nextFolders);
      setSelected((current) =>
        current && nextGroups.some((group) => group.id === current)
          ? current
          : (nextGroups[0]?.id ?? null),
      );
      setError(null);
    } catch {
      setError(t('не удалось загрузить группы'));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const current = groups.find((group) => group.id === selected) ?? null;
  useEffect(() => {
    setRename(current?.name ?? '');
    setMemberId('');
    setFolderId('');
  }, [current?.id, current?.name]);

  const roots = useMemo(() => groups.filter((group) => group.parent_id === null), [groups]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await load();
    } catch {
      setError(t('действие не выполнено: проверьте выбранные элементы'));
    } finally {
      setBusy(false);
    }
  };

  const availableUsers = users.filter(
    (user) => !current?.members.some((member) => member.id === user.id),
  );
  const availableFolders = folders.filter(
    (folder) => !current?.folders.some((grant) => grant.folder_id === folder.id),
  );

  return (
    <div className="admin-groups">
      <aside className="admin-card admin-groups__tree">
        <h2 className="settings-card__title">{t('Группы-папки')}</h2>
        {roots.length > 0 ? (
          <GroupTree groups={roots} selected={selected} onSelect={setSelected} />
        ) : (
          <p className="dialog__hint">{t('Групп пока нет.')}</p>
        )}
        <div className="admin-create">
          <input
            value={newName}
            placeholder={t('Новая группа')}
            onChange={(event) => setNewName(event.target.value)}
          />
          <select value={newParent} onChange={(event) => setNewParent(event.target.value)}>
            <option value="">{t('Верхний уровень')}</option>
            {groups.map((group) => (
              <option key={group.id} value={group.id}>
                {group.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn--primary"
            disabled={busy || !newName.trim()}
            onClick={() =>
              void run(async () => {
                await createAccessGroup(newName.trim(), newParent || null);
                setNewName('');
                setNewParent('');
              })
            }
          >
            {t('Создать')}{' '}
          </button>
        </div>
      </aside>

      <section className="admin-card admin-groups__detail">
        {error ? <p className="dialog__error">{error}</p> : null}
        {current ? (
          <>
            <div className="admin-group-head">
              <input
                className="admin-group-name"
                value={rename}
                onChange={(event) => setRename(event.target.value)}
                aria-label={t('Название группы')}
              />
              <button
                type="button"
                className="ghost-button"
                disabled={busy || !rename.trim() || rename.trim() === current.name}
                onClick={() =>
                  void run(async () => {
                    await updateAccessGroup(current.id, { name: rename.trim() });
                  })
                }
              >
                {t('Переименовать')}{' '}
              </button>
              <button
                type="button"
                className="ghost-button ghost-button--danger"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await deleteAccessGroup(current.id);
                    setSelected(null);
                  })
                }
              >
                {t('Удалить группу')}{' '}
              </button>
            </div>
            <p className="dialog__hint">
              {t(
                'Удаление группы не удаляет людей и схемы. Доступ к папкам просто снимается.',
              )}{' '}
            </p>

            <h3 className="settings-section__title">{t('Пользователи')}</h3>
            <ul className="admin-list">
              {current.members.map((member) => (
                <li key={member.id}>
                  <span>
                    <strong>{member.display_name}</strong> <small>{member.email}</small>
                  </span>
                  <button
                    type="button"
                    className="ghost-button"
                    disabled={busy}
                    onClick={() =>
                      void run(() => removeGroupMember(current.id, member.id).then(() => {}))
                    }
                  >
                    {t('Убрать')}{' '}
                  </button>
                </li>
              ))}
              {current.members.length === 0 ? (
                <li className="dialog__hint">{t('Пока никого.')}</li>
              ) : null}
            </ul>
            <div className="admin-add-row">
              <select value={memberId} onChange={(event) => setMemberId(event.target.value)}>
                <option value="">{t('Выберите пользователя')}</option>
                {availableUsers.map((user) => (
                  <option key={user.id} value={user.id}>
                    {user.display_name} · {user.email}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="ghost-button"
                disabled={busy || !memberId}
                onClick={() =>
                  void run(async () => {
                    await addGroupMember(current.id, memberId);
                    setMemberId('');
                  })
                }
              >
                {t('Добавить в группу')}{' '}
              </button>
            </div>

            <h3 className="settings-section__title">{t('Доступ к папкам')}</h3>
            <ul className="admin-list">
              {current.folders.map((grant) => (
                <li key={grant.folder_id}>
                  <span>
                    <strong>{grant.folder_path}</strong> <small>{ROLE_LABELS[grant.role]}</small>
                  </span>
                  <button
                    type="button"
                    className="ghost-button"
                    disabled={busy}
                    onClick={() =>
                      void run(() => revokeGroupFolder(current.id, grant.folder_id).then(() => {}))
                    }
                  >
                    {t('Отозвать')}{' '}
                  </button>
                </li>
              ))}
              {current.folders.length === 0 ? (
                <li className="dialog__hint">{t('Доступ к папкам не выдан.')}</li>
              ) : null}
            </ul>
            <div className="admin-add-row">
              <select value={folderId} onChange={(event) => setFolderId(event.target.value)}>
                <option value="">{t('Выберите папку')}</option>
                {availableFolders.map((folder) => (
                  <option key={folder.id} value={folder.id}>
                    {folder.path}
                  </option>
                ))}
              </select>
              <select
                value={folderRole}
                onChange={(event) => setFolderRole(event.target.value as Role)}
              >
                <option value="viewer">{t('Чтение')}</option>
                <option value="commenter">{t('Комментарии')}</option>
                <option value="editor">{t('Изменение')}</option>
              </select>
              <button
                type="button"
                className="ghost-button"
                disabled={busy || !folderId}
                onClick={() =>
                  void run(async () => {
                    await grantGroupFolder(current.id, folderId, folderRole);
                    setFolderId('');
                  })
                }
              >
                {t('Выдать доступ')}{' '}
              </button>
            </div>
            <p className="dialog__hint">
              {t(
                'Доступ на папку наследуется вложенными папками и всеми схемами в них. Прямая выдача пользователю на схему по-прежнему доступна владельцу.',
              )}{' '}
            </p>
          </>
        ) : (
          <p className="empty-state__text">{t('Выберите группу слева.')}</p>
        )}
      </section>
    </div>
  );
}

export function AdminPage() {
  const user = getStoredUser();
  const [tab, setTab] = useState<Tab>('security');

  // Без профиля — локальный анонимный администратор; в production API
  // всё равно ответит 403/401 на админские запросы.
  if (user !== null && !user.is_admin) {
    return (
      <section className="page page--centered">
        <div className="empty-state">
          <h1 className="page-head__title">{t('Нужны права администратора')}</h1>
          <p className="empty-state__text">{t('Раздел доступен владельцу установки.')}</p>
        </div>
      </section>
    );
  }

  return (
    <section className="page page--list admin-page">
      <header className="page-head">
        <div className="page-head__text">
          <span className="page-head__eyebrow">{t('Платформа')}</span>
          <h1 className="page-head__title">{t('Администрирование')}</h1>
          <p className="page-head__subtitle">
            {t('Безопасность установки, пользователи и группы доступа к папкам схем.')}{' '}
          </p>
        </div>
      </header>
      <nav className="admin-tabs" aria-label={t('Разделы админки')}>
        {(
          [
            ['security', t('Безопасность')],
            ['users', t('Пользователи')],
            ['groups', t('Группы доступа')],
            ['audit', t('Аудит')],
            ['updates', t('Обновления')],
            ['backups', t('Бэкапы')],
            ['modules', t('Модули')],
          ] as [Tab, string][]
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            className={`admin-tabs__item${tab === value ? ' is-active' : ''}`}
            onClick={() => setTab(value)}
          >
            {label}
          </button>
        ))}
      </nav>
      {tab === 'security' ? <SecurityTab /> : null}
      {tab === 'users' ? <UsersTab /> : null}
      {tab === 'groups' ? <GroupsTab /> : null}
      {tab === 'audit' ? <AuditTab /> : null}
      {tab === 'updates' ? <UpdateTab /> : null}
      {tab === 'backups' ? <BackupsTab /> : null}
      {tab === 'modules' ? <ModulesTab /> : null}
    </section>
  );
}
