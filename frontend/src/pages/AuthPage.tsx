import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { login, register, type AuthSession } from '../lib/api';
import { saveSession } from '../lib/auth';
import { hydratePreferencesFromAccount } from '../lib/preferences';
import { getLocale, setLocale, t } from '../lib/i18n';

type Mode = 'login' | 'register';

function errorMessage(error: unknown): string {
  if (error instanceof Error && 'detail' in error) {
    const detail = (error as { detail?: unknown }).detail;
    if (detail && typeof detail === 'object' && 'detail' in detail) {
      const nested = (detail as { detail?: { message?: string } }).detail;
      if (nested?.message) {
        return nested.message;
      }
    }
    if (detail && typeof detail === 'object' && 'message' in detail) {
      return String((detail as { message: unknown }).message);
    }
  }
  return error instanceof Error ? error.message : t('Не удалось выполнить вход');
}

export function AuthPage() {
  const navigate = useNavigate();
  const [mode, setMode] = useState<Mode>('login');
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const session: AuthSession =
        mode === 'login'
          ? await login(email.trim(), password)
          : await register(email.trim(), password, displayName.trim(), username.trim());
      saveSession(session.token, session.user);
      // 4.18: после входа подтягиваем личные настройки этой учётной записи.
      const localeBefore = getLocale();
      await hydratePreferencesFromAccount();
      if (getLocale() !== localeBefore) {
        window.location.assign('/');
        return;
      }
      navigate('/');
    } catch (exc) {
      setError(errorMessage(exc));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="page page--centered auth-page">
      <div className="auth-card">
        <button
          type="button"
          className="auth-locale"
          onClick={() => {
            setLocale(getLocale() === 'ru' ? 'en' : 'ru');
            window.location.reload();
          }}
        >
          {getLocale() === 'ru' ? 'English' : 'Русский'}
        </button>
        <header className="auth-card__head">
          <span className="page-head__eyebrow">FLOC — Flow Composer</span>
          <h1 className="page-head__title">{mode === 'login' ? t('Вход') : t('Регистрация')}</h1>
          <p className="page-head__subtitle">
            {mode === 'login'
              ? t('Войдите, чтобы открыть свои и расшаренные диаграммы.')
              : t('Первый зарегистрированный пользователь становится администратором.')}
          </p>
        </header>

        <form className="auth-form" onSubmit={submit}>
          <label className="auth-field">
            <span>{mode === 'login' ? t('Email или логин') : 'Email'}</span>
            <input
              type={mode === 'login' ? 'text' : 'email'}
              autoComplete={mode === 'login' ? 'username' : 'email'}
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>

          {mode === 'register' && (
            <label className="auth-field">
              <span>{t('Логин (необязательно)')}</span>
              <input
                type="text"
                autoComplete="username"
                maxLength={64}
                pattern="[A-Za-z0-9][A-Za-z0-9._-]{2,63}"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
              />
            </label>
          )}

          {mode === 'register' && (
            <label className="auth-field">
              <span>{t('Имя')}</span>
              <input
                type="text"
                autoComplete="name"
                maxLength={255}
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
              />
            </label>
          )}

          <label className="auth-field">
            <span>{t('Пароль')}</span>
            <input
              type="password"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              required={mode === 'register'}
              minLength={mode === 'register' ? 8 : 0}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
            {mode === 'login' ? (
              <small className="dialog__hint">
                {t(
                  'Если пароль ещё не задан (первый вход администратора), оставьте поле пустым.',
                )}{' '}
              </small>
            ) : null}
          </label>

          {error && (
            <p className="auth-error" role="alert">
              {error}
            </p>
          )}

          <button className="btn btn--primary auth-submit" type="submit" disabled={busy}>
            {busy ? t('Подождите…') : mode === 'login' ? t('Войти') : t('Зарегистрироваться')}
          </button>
        </form>

        <button
          type="button"
          className="auth-switch"
          onClick={() => {
            setMode(mode === 'login' ? 'register' : 'login');
            setError(null);
          }}
        >
          {mode === 'login'
            ? t('Нет учётной записи? Зарегистрироваться')
            : t('Уже есть вход? Войти')}
        </button>
        <Link className="auth-about" to="/about">
          {t('О программе и лицензиях')}{' '}
        </Link>
      </div>
    </section>
  );
}
