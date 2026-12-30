import { useEffect, useState, type ComponentType, type FormEvent } from 'react';
import { Link, Navigate, Outlet, useLocation } from 'react-router-dom';

import { useBackendHealth } from '../hooks/useBackendHealth';
import { fetchMe, logout, setInitialPassword, type ModuleInfo } from '../lib/api';
import {
  clearSession,
  getStoredUser,
  isAuthenticated,
  saveStoredUser,
  type AuthUser,
} from '../lib/auth';
import { useModules } from '../lib/module-platform';
import { loadTheme } from '../lib/theme';
import { NotificationsBell } from './NotificationsBell';
import { ThemeToggle } from './ThemeToggle';
import { UpdateNotice } from './UpdateNotice';
import { t } from '../lib/i18n';

function DiagramsIcon() {
  return (
    <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true">
      <rect x="3.5" y="4.5" width="17" height="6" />
      <rect x="3.5" y="13.5" width="10" height="6" />
      <path d="M17.5 14v6M14.5 17h6" />
    </svg>
  );
}

function SettingsIcon() {
  return (
    <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true">
      <circle cx="12" cy="12" r="3.2" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 1.56V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 8.9 19.3a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.54 15a1.7 1.7 0 0 0-1.56-1H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.7 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.54a1.7 1.7 0 0 0 1-1.56V3a2 2 0 1 1 4 0v.09A1.7 1.7 0 0 0 15.1 4.7a1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.46 9v.09A1.7 1.7 0 0 0 21 10h.09a2 2 0 1 1 0 4H21a1.7 1.7 0 0 0-1.6 1Z" />
    </svg>
  );
}

function ModuleIcon() {
  return (
    <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true">
      <rect x="3.5" y="3.5" width="7" height="7" />
      <rect x="13.5" y="3.5" width="7" height="7" />
      <rect x="3.5" y="13.5" width="7" height="7" />
      <rect x="13.5" y="13.5" width="7" height="7" />
    </svg>
  );
}

/** Иконка «книга»: база знаний. */
function BookIcon() {
  return (
    <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true">
      <path d="M4.5 5.5h6.2a1.8 1.8 0 0 1 1.8 1.8v12H6.3a1.8 1.8 0 0 0-1.8 1.8z" />
      <path d="M19.5 5.5h-6.2v13.8h6.2z" />
      <path d="M12.7 7.3h1.4" />
    </svg>
  );
}

/** Иконка «терминал»: MCP-сервер и токены доступа. */
function TerminalIcon() {
  return (
    <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true">
      <rect x="3.5" y="4.5" width="17" height="15" />
      <path d="m7 10 2.5 2.5L7 15" />
      <path d="M12.5 15.5h4" />
    </svg>
  );
}

const MODULE_ICONS: Record<string, ComponentType> = {
  book: BookIcon,
  terminal: TerminalIcon,
};

function DocsIcon() {
  return (
    <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true">
      <path d="M4.5 5.5A2.5 2.5 0 0 1 7 3h5v16H7a2.5 2.5 0 0 0-2.5 2.5z" />
      <path d="M19.5 5.5A2.5 2.5 0 0 0 17 3h-5v16h5a2.5 2.5 0 0 1 2.5 2.5z" />
    </svg>
  );
}

function AdminIcon() {
  return (
    <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true">
      <path d="M12 3.5 5 6v5.5c0 4.2 2.8 7.4 7 9 4.2-1.6 7-4.8 7-9V6l-7-2.5Z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

function BackendBadge() {
  const state = useBackendHealth();

  if (state.status === 'checking') {
    return (
      <span className="app-status app-status--muted">
        <span className="app-status__dot" aria-hidden="true" />
        {t('Проверяю API')}{' '}
      </span>
    );
  }
  if (state.status === 'online') {
    return (
      <span className="app-status app-status--ok" title={`API ${state.version}`}>
        <span className="app-status__dot" aria-hidden="true" />
        API {state.version}
      </span>
    );
  }
  return (
    <span className="app-status app-status--error" title={state.reason}>
      <span className="app-status__dot" aria-hidden="true" />
      {t('API недоступен')}{' '}
    </span>
  );
}

function UserAvatar({ user, size = 36 }: { user: AuthUser; size?: number }) {
  if (user.avatar) {
    return (
      <img
        className="user-avatar"
        src={user.avatar}
        alt=""
        width={size}
        height={size}
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <span className="user-avatar user-avatar--letter" style={{ width: size, height: size }}>
      {user.display_name.slice(0, 1).toUpperCase()}
    </span>
  );
}

function AccountBadge({ user }: { user: AuthUser }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) {
      return;
    }
    const close = () => setOpen(false);
    window.addEventListener('click', close);
    window.addEventListener('keydown', close);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', close);
    };
  }, [open]);
  const signOut = async () => {
    try {
      await logout();
    } finally {
      clearSession();
      window.location.assign('/auth');
    }
  };
  return (
    <div className="app-topbar__account" title={user.email ?? user.display_name}>
      <button
        type="button"
        className="app-topbar__account-button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((value) => !value);
        }}
      >
        <UserAvatar user={user} size={34} />
        <span className="app-topbar__account-name" title={user.display_name}>
          {user.display_name}
        </span>
      </button>
      {open ? (
        <div className="account-menu" role="menu" onClick={(event) => event.stopPropagation()}>
          <div className="account-menu__head">
            <strong>{user.display_name}</strong>
            {user.position ? <small>{user.position}</small> : null}
            <small>{[user.username, user.email].filter(Boolean).join(' · ')}</small>
          </div>
          <Link
            className="account-menu__item"
            role="menuitem"
            to="/profile"
            onClick={() => setOpen(false)}
          >
            {t('Профиль')}{' '}
          </Link>
          <Link
            className="account-menu__item"
            role="menuitem"
            to="/settings"
            onClick={() => setOpen(false)}
          >
            {t('Настройки')}{' '}
          </Link>
          {user.is_admin ? (
            <Link
              className="account-menu__item"
              role="menuitem"
              to="/admin"
              onClick={() => setOpen(false)}
            >
              {t('Администрирование')}{' '}
            </Link>
          ) : null}
          <button type="button" className="account-menu__item" role="menuitem" onClick={signOut}>
            {t('Выйти')}{' '}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function PasswordSetupScreen({ onDone }: { onDone: (user: AuthUser) => void }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (password.length < 8) {
      setError(t('Пароль должен быть не короче 8 символов.'));
      return;
    }
    if (password !== confirm) {
      setError(t('Пароли не совпадают.'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const updated = await setInitialPassword(password);
      saveStoredUser(updated);
      onDone(updated);
    } catch {
      setError(t('Не удалось задать пароль. Попробуйте ещё раз.'));
    } finally {
      setBusy(false);
    }
  };
  const signOut = async () => {
    try {
      await logout();
    } finally {
      clearSession();
      window.location.assign('/auth');
    }
  };
  return (
    <section className="page page--centered auth-page">
      <div className="auth-card">
        <header className="auth-card__head">
          <span className="page-head__eyebrow">FLOC — Flow Composer</span>
          <h1 className="page-head__title">{t('Задайте пароль')}</h1>
          <p className="page-head__subtitle">
            {t('Первый вход администратора: задайте пароль для входа.')}{' '}
          </p>
        </header>
        <form className="auth-form" onSubmit={submit}>
          <label className="auth-field">
            <span>{t('Новый пароль')}</span>
            <input
              type="password"
              autoComplete="new-password"
              minLength={8}
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
          <label className="auth-field">
            <span>{t('Повторите пароль')}</span>
            <input
              type="password"
              autoComplete="new-password"
              minLength={8}
              required
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
            />
          </label>
          {error ? (
            <p className="auth-error" role="alert">
              {error}
            </p>
          ) : null}
          <button className="btn btn--primary auth-submit" type="submit" disabled={busy}>
            {busy ? t('Сохраняю…') : t('Сохранить пароль')}{' '}
          </button>
        </form>
        <button type="button" className="auth-switch" onClick={signOut}>
          {t('Выйти')}{' '}
        </button>
      </div>
    </section>
  );
}

function sectionName(pathname: string, modules: ModuleInfo[]): string {
  if (pathname === '/d/new') {
    return t('Новая диаграмма');
  }
  if (pathname.startsWith('/d/')) {
    return t('Редактор диаграммы');
  }
  if (pathname === '/') {
    return t('Диаграммы');
  }
  if (pathname === '/settings') {
    return t('Настройки');
  }
  if (pathname === '/profile') {
    return t('Профиль');
  }
  if (pathname === '/admin') {
    return t('Администрирование');
  }
  if (pathname === '/docs') {
    return t('Документация');
  }
  if (pathname.startsWith('/m/')) {
    const name = pathname.split('/')[2] ?? '';
    return modules.find((module) => module.name === name)?.title ?? t('Модуль');
  }
  return t('Страница');
}

export function Layout() {
  const { pathname } = useLocation();
  const { modules } = useModules();
  const [user, setUser] = useState<AuthUser | null>(() => getStoredUser());
  useEffect(() => {
    const onUserChange = () => setUser(getStoredUser());
    window.addEventListener('bpmn-studio.user-change', onUserChange);
    return () => window.removeEventListener('bpmn-studio.user-change', onUserChange);
  }, []);
  useEffect(() => {
    if (!isAuthenticated()) {
      return;
    }
    const controller = new AbortController();
    void fetchMe(controller.signal)
      .then((fresh) => {
        saveStoredUser(fresh);
        setUser(fresh);
      })
      .catch(() => {
        // Профиль обновится при следующем заходе; 401 обработан в api-клиенте.
      });
    return () => controller.abort();
  }, []);
  const authenticated = isAuthenticated() && user !== null;
  if (!authenticated) {
    return <Navigate to="/auth" replace state={{ from: pathname }} />;
  }
  if (user.must_set_password) {
    return <PasswordSetupScreen onDone={setUser} />;
  }
  const diagramsActive = pathname === '/' || (pathname.startsWith('/d/') && pathname !== '/d/new');
  const newDiagramActive = pathname === '/d/new';
  const settingsActive = pathname === '/settings';
  const profileActive = pathname === '/profile';
  const adminActive = pathname === '/admin';
  const docsActive = pathname === '/docs';
  // В локальном режиме без входа бэкенд считает пользователя администратором
  // (анонимный principal), поэтому раздел не скрываем при отсутствии профиля.
  const storedUser = user;
  const isAdmin = storedUser?.is_admin === true;
  // В редакторе рельс скрыт: холсту нужна вся доступная ширина.
  const editorFocus = pathname.startsWith('/d/') && pathname !== '/d/new';

  return (
    <div className={`app-shell${editorFocus ? ' app-shell--editor' : ''}`}>
      <aside className="app-rail" aria-label={t('Основная навигация')}>
        <Link className="app-rail__brand" to="/" aria-label={t('FLOC — Flow Composer, на главную')}>
          <span className="app-rail__mark" aria-hidden="true">
            <img
              src="/brand/floc-logo-pack/svg/floc-icon-white.svg"
              alt=""
              width="34"
              height="34"
            />
          </span>
        </Link>

        <nav className="app-rail__nav">
          <Link
            className={`app-rail__link${newDiagramActive ? ' is-active' : ''}`}
            to="/d/new"
            aria-current={newDiagramActive ? 'page' : undefined}
          >
            <span className="app-rail__icon">
              <PlusIcon />
            </span>
            <span className="app-rail__label">{t('Новая')}</span>
          </Link>
          <Link
            className={`app-rail__link${diagramsActive ? ' is-active' : ''}`}
            to="/"
            aria-current={diagramsActive ? 'page' : undefined}
          >
            <span className="app-rail__icon">
              <DiagramsIcon />
            </span>
            <span className="app-rail__label">{t('Диаграммы')}</span>
          </Link>
          {modules
            .filter((module) => module.has_frontend)
            .map((module) => {
              const path = `/m/${module.name}`;
              const active = pathname === path;
              const Icon = (module.icon && MODULE_ICONS[module.icon]) || ModuleIcon;
              return (
                <Link
                  key={module.name}
                  className={`app-rail__link${active ? ' is-active' : ''}`}
                  to={path}
                  aria-current={active ? 'page' : undefined}
                >
                  <span className="app-rail__icon" aria-hidden="true">
                    <Icon />
                  </span>
                  <span className="app-rail__label">{module.title}</span>
                </Link>
              );
            })}
          <Link
            className={`app-rail__link${docsActive ? ' is-active' : ''}`}
            to="/docs"
            aria-current={docsActive ? 'page' : undefined}
          >
            <span className="app-rail__icon" aria-hidden="true">
              <DocsIcon />
            </span>
            <span className="app-rail__label">{t('Документация')}</span>
          </Link>
          {isAdmin ? (
            <Link
              className={`app-rail__link${adminActive ? ' is-active' : ''}`}
              to="/admin"
              aria-current={adminActive ? 'page' : undefined}
            >
              <span className="app-rail__icon" aria-hidden="true">
                <AdminIcon />
              </span>
              <span className="app-rail__label">{t('Админка')}</span>
            </Link>
          ) : null}
          <Link
            className={`app-rail__link${settingsActive ? ' is-active' : ''}`}
            to="/settings"
            aria-current={settingsActive ? 'page' : undefined}
          >
            <span className="app-rail__icon">
              <SettingsIcon />
            </span>
            <span className="app-rail__label">{t('Настройки')}</span>
          </Link>
          <Link
            className={`app-rail__link${profileActive ? ' is-active' : ''}`}
            to="/profile"
            aria-current={profileActive ? 'page' : undefined}
          >
            <span className="app-rail__icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="19" height="19">
                <circle cx="12" cy="8" r="3.5" />
                <path d="M5 20c.8-3.6 3.5-5.5 7-5.5s6.2 1.9 7 5.5" />
              </svg>
            </span>
            <span className="app-rail__label">{t('Профиль')}</span>
          </Link>
        </nav>

        <div className="app-rail__footer">
          <Link className="app-rail__version" to="/about" title={t('О программе')}>
            v0.7.4
          </Link>
        </div>
      </aside>

      <div className="app-frame">
        <UpdateNotice />
        <header className="app-topbar">
          <nav className="app-topbar__crumbs" aria-label={t('Хлебные крошки')}>
            <Link className="app-topbar__root" to="/" title="FLOC — Flow Composer">
              FLOC
            </Link>
            <span className="app-topbar__separator" aria-hidden="true">
              /
            </span>
            <span className="app-topbar__current" aria-current="page">
              {sectionName(pathname, modules)}
            </span>
          </nav>
          {/* Сюда страница диаграммы переносит название, метаданные и действия. */}
          <div className="app-topbar__diagram" id="app-topbar-diagram" />
          <div className="app-topbar__actions">
            <NotificationsBell />
            <BackendBadge />
            <ThemeToggle initial={loadTheme()} />
            <AccountBadge user={storedUser} />
          </div>
        </header>

        <main className="app-main">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
