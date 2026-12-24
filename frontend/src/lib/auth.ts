/** Учётные записи и сессии (4.1): токен и профиль в localStorage. */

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

const TOKEN_KEY = 'bpmn-studio.token';
const USER_KEY = 'bpmn-studio.user';

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function getToken(): string | null {
  return storage()?.getItem(TOKEN_KEY) ?? null;
}

export function getStoredUser(): AuthUser | null {
  const raw = storage()?.getItem(USER_KEY);
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as AuthUser;
  } catch {
    return null;
  }
}

export function saveSession(token: string, user: AuthUser): void {
  const store = storage();
  store?.setItem(TOKEN_KEY, token);
  store?.setItem(USER_KEY, JSON.stringify(user));
}

/** Обновляет профиль в localStorage после правок в настройках/админке. */
export function saveStoredUser(user: AuthUser): void {
  storage()?.setItem(USER_KEY, JSON.stringify(user));
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('bpmn-studio.user-change'));
  }
}

export function clearSession(): void {
  const store = storage();
  store?.removeItem(TOKEN_KEY);
  store?.removeItem(USER_KEY);
}

export function isAuthenticated(): boolean {
  return getToken() !== null;
}
