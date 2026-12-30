import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';

import { apiErrorMessage, changeMyPassword, updateMyAvatar, updateMyProfile } from '../lib/api';
import { getStoredUser, saveStoredUser, type AuthUser } from '../lib/auth';
import { fileToAvatarDataUrl } from '../lib/avatar';
import { t } from '../lib/i18n';

export function ProfilePage() {
  const [user, setUser] = useState<AuthUser | null>(() => getStoredUser());
  const [lastName, setLastName] = useState(user?.last_name ?? '');
  const [firstName, setFirstName] = useState(user?.first_name ?? '');
  const [middleName, setMiddleName] = useState(user?.middle_name ?? '');
  const [position, setPosition] = useState(user?.position ?? '');
  const [username, setUsername] = useState(user?.username ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [profileMessage, setProfileMessage] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileBusy, setProfileBusy] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordMessage, setPasswordMessage] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordBusy, setPasswordBusy] = useState(false);
  // 7: по умолчанию чужие сессии остаются, флажок их закрывает.
  const [logoutOtherSessions, setLogoutOtherSessions] = useState(false);

  useEffect(() => {
    const onUserChange = () => setUser(getStoredUser());
    window.addEventListener('bpmn-studio.user-change', onUserChange);
    return () => window.removeEventListener('bpmn-studio.user-change', onUserChange);
  }, []);

  useEffect(() => {
    if (!user) {
      return;
    }
    setLastName(user.last_name ?? '');
    setFirstName(user.first_name ?? '');
    setMiddleName(user.middle_name ?? '');
    setPosition(user.position ?? '');
    setUsername(user.username ?? '');
    setEmail(user.email ?? '');
  }, [user]);

  if (!user) {
    return null;
  }

  const applyUser = (next: AuthUser) => {
    saveStoredUser(next);
    setUser(next);
  };

  const saveProfile = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setProfileBusy(true);
    setProfileError(null);
    setProfileMessage(null);
    try {
      const updated = await updateMyProfile({
        last_name: lastName.trim() || null,
        first_name: firstName.trim() || null,
        middle_name: middleName.trim() || null,
        position: position.trim() || null,
        username: username.trim() || null,
        email: email.trim() || null,
      });
      applyUser(updated);
      setProfileMessage(t('Профиль сохранён.'));
    } catch (error) {
      setProfileError(apiErrorMessage(error, t('Не удалось сохранить профиль.')));
    } finally {
      setProfileBusy(false);
    }
  };

  const uploadAvatar = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) {
      return;
    }
    setProfileBusy(true);
    setProfileError(null);
    setProfileMessage(null);
    try {
      const dataUrl = await fileToAvatarDataUrl(file);
      const updated = await updateMyAvatar(dataUrl);
      applyUser(updated);
      setProfileMessage(t('Аватар обновлён.'));
    } catch (error) {
      setProfileError(apiErrorMessage(error, t('Не удалось загрузить аватар.')));
    } finally {
      setProfileBusy(false);
    }
  };

  const removeAvatar = async () => {
    setProfileBusy(true);
    setProfileError(null);
    setProfileMessage(null);
    try {
      const updated = await updateMyAvatar(null);
      applyUser(updated);
      setProfileMessage(t('Аватар удалён.'));
    } catch (error) {
      setProfileError(apiErrorMessage(error, t('Не удалось удалить аватар.')));
    } finally {
      setProfileBusy(false);
    }
  };

  const savePassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPasswordMessage(null);
    setPasswordError(null);
    if (newPassword.length < 8) {
      setPasswordError(t('Новый пароль должен быть не короче 8 символов.'));
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError(t('Пароли не совпадают.'));
      return;
    }
    setPasswordBusy(true);
    try {
      const updated = await changeMyPassword(currentPassword, newPassword, logoutOtherSessions);
      applyUser(updated);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordMessage(t('Пароль изменён.'));
    } catch (error) {
      setPasswordError(apiErrorMessage(error, t('Не удалось изменить пароль.')));
    } finally {
      setPasswordBusy(false);
    }
  };

  return (
    <section className="page page--list settings-page profile-page">
      <header className="page-head">
        <div className="page-head__text">
          <span className="page-head__eyebrow">{t('Учётная запись')}</span>
          <h1 className="page-head__title">{t('Профиль')}</h1>
          <p className="page-head__subtitle">
            {t(
              'ФИО, должность, аватар, логин и пароль. Эти поля может менять и администратор.',
            )}{' '}
          </p>
        </div>
      </header>

      <div className="settings-card">
        <h2 className="settings-card__title">{t('Аватар')}</h2>
        <div className="profile-avatar-row">
          {user.avatar ? (
            <img className="profile-avatar" src={user.avatar} alt="" />
          ) : (
            <span className="profile-avatar profile-avatar--letter">
              {user.display_name.slice(0, 1).toUpperCase()}
            </span>
          )}
          <div className="profile-avatar-actions">
            <label className="btn btn--secondary profile-upload">
              {t('Загрузить аватар')}{' '}
              <input
                type="file"
                accept="image/*"
                hidden
                onChange={(event) => void uploadAvatar(event)}
              />
            </label>
            {user.avatar ? (
              <button
                type="button"
                className="ghost-button ghost-button--danger"
                disabled={profileBusy}
                onClick={() => void removeAvatar()}
              >
                {t('Удалить аватар')}{' '}
              </button>
            ) : null}
            <p className="dialog__hint">
              {t('PNG, JPEG, WebP или GIF; картинка уменьшается до 256×256.')}
            </p>
          </div>
        </div>
      </div>

      <div className="settings-card">
        <h2 className="settings-card__title">{t('Данные профиля')}</h2>
        <form className="settings-section profile-form" onSubmit={saveProfile}>
          <div className="profile-name-fields">
            <label className="settings-field">
              <span>{t('Фамилия')}</span>
              <input
                maxLength={255}
                value={lastName}
                autoComplete="family-name"
                onChange={(event) => setLastName(event.target.value)}
              />
            </label>
            <label className="settings-field">
              <span>{t('Имя')}</span>
              <input
                maxLength={255}
                value={firstName}
                autoComplete="given-name"
                onChange={(event) => setFirstName(event.target.value)}
              />
            </label>
            <label className="settings-field">
              <span>{t('Отчество')}</span>
              <input
                maxLength={255}
                value={middleName}
                autoComplete="additional-name"
                onChange={(event) => setMiddleName(event.target.value)}
              />
            </label>
          </div>
          <label className="settings-field">
            <span>{t('Должность')}</span>
            <input
              maxLength={255}
              value={position}
              placeholder={t('Например, ведущий аналитик')}
              onChange={(event) => setPosition(event.target.value)}
            />
          </label>
          <label className="settings-field">
            <span>{t('Логин')}</span>
            <input
              maxLength={64}
              value={username}
              onChange={(event) => setUsername(event.target.value)}
            />
            <small className="dialog__hint">
              {t('Латиница, цифры, точка, дефис или подчёркивание; 3–64 символа.')}
            </small>
          </label>
          <label className="settings-field">
            <span>{t('Email')}</span>
            <input
              type="email"
              maxLength={320}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          {profileError ? <p className="dialog__error">{profileError}</p> : null}
          <div className="admin-actions">
            <button type="submit" className="btn btn--primary" disabled={profileBusy}>
              {profileBusy ? t('Сохраняю…') : t('Сохранить')}{' '}
            </button>
            <span className="settings-saved" role="status">
              {profileMessage ?? ''}
            </span>
          </div>
        </form>
      </div>

      <div className="settings-card">
        <h2 className="settings-card__title">{t('Смена пароля')}</h2>
        <form className="settings-section profile-form" onSubmit={savePassword}>
          <label className="settings-field">
            <span>{t('Текущий пароль')}</span>
            <input
              type="password"
              autoComplete="current-password"
              required
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
            />
          </label>
          <label className="settings-field">
            <span>{t('Новый пароль')}</span>
            <input
              type="password"
              autoComplete="new-password"
              minLength={8}
              required
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
            />
          </label>
          <label className="settings-field">
            <span>{t('Повторите новый пароль')}</span>
            <input
              type="password"
              autoComplete="new-password"
              minLength={8}
              required
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
            />
          </label>
          <label className="settings-field settings-field--inline">
            <input
              type="checkbox"
              checked={logoutOtherSessions}
              onChange={(event) => setLogoutOtherSessions(event.target.checked)}
            />
            <span>{t('Выйти на других устройствах')}</span>
          </label>
          {passwordError ? <p className="dialog__error">{passwordError}</p> : null}
          <div className="admin-actions">
            <button type="submit" className="btn btn--primary" disabled={passwordBusy}>
              {passwordBusy ? t('Сохраняю…') : t('Изменить пароль')}{' '}
            </button>
            <span className="settings-saved" role="status">
              {passwordMessage ?? ''}
            </span>
          </div>
        </form>
      </div>
    </section>
  );
}
