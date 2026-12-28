import { useCallback, useEffect, useState } from 'react';

import {
  apiErrorMessage,
  disableModule,
  enableModule,
  fetchAccessGroups,
  fetchAdminModules,
  fetchAdminUsers,
  fetchHealth,
  fetchModulePermissions,
  grantModulePermission,
  installModule,
  restartBackend,
  revokeModulePermission,
  uninstallModule,
  type AccessGroup,
  type AdminModuleItem,
  type AdminUser,
  type ModulePermissionAccess,
  type ModulePermissionsList,
  type ModulePermissionSubjectType,
} from '../lib/api';
import { t } from '../lib/i18n';
import { invalidateModules } from '../lib/module-platform';

function userOptionLabel(user: AdminUser): string {
  const detail = user.email ?? user.username;
  return detail ? `${user.display_name} — ${detail}` : user.display_name;
}

function ModulePermissionRow({
  moduleId,
  permission,
  users,
  groups,
  onUpdated,
}: {
  moduleId: string;
  permission: ModulePermissionAccess;
  users: AdminUser[];
  groups: AccessGroup[];
  onUpdated: (next: ModulePermissionsList) => void;
}) {
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const grantedUsers = new Set(permission.users.map((item) => item.id));
  const grantedGroups = new Set(permission.groups.map((item) => item.id));
  const availableUsers = users.filter((user) => user.is_active && !grantedUsers.has(user.id));
  const availableGroups = groups.filter((group) => !grantedGroups.has(group.id));

  const grant = async () => {
    if (!selected) {
      return;
    }
    const separator = selected.indexOf(':');
    const subjectType = selected.slice(0, separator) as ModulePermissionSubjectType;
    const subjectId = selected.slice(separator + 1);
    setBusy(true);
    setError(null);
    try {
      onUpdated(await grantModulePermission(moduleId, permission.key, subjectType, subjectId));
      setSelected('');
    } catch (exc) {
      setError(apiErrorMessage(exc, t('Не удалось выдать право')));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (subjectType: ModulePermissionSubjectType, subjectId: string) => {
    setBusy(true);
    setError(null);
    try {
      onUpdated(await revokeModulePermission(moduleId, permission.key, subjectType, subjectId));
    } catch (exc) {
      setError(apiErrorMessage(exc, t('Не удалось отозвать право')));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="admin-module__grant">
      <div className="admin-module__grant-head">
        <strong>{permission.title}</strong> <code>{permission.key}</code>
      </div>
      {permission.users.length === 0 && permission.groups.length === 0 ? (
        <p className="dialog__hint">{t('Нет выданных прав.')}</p>
      ) : (
        <ul className="admin-module__grant-list">
          {permission.users.map((subject) => (
            <li key={`user:${subject.id}`}>
              <span>
                {t('Пользователь')}: {subject.label}
                {subject.detail ? ` — ${subject.detail}` : ''}
              </span>
              <button
                type="button"
                className="ghost-button ghost-button--small"
                disabled={busy}
                onClick={() => void revoke('user', subject.id)}
              >
                {t('Убрать')}
              </button>
            </li>
          ))}
          {permission.groups.map((subject) => (
            <li key={`group:${subject.id}`}>
              <span>
                {t('Группа')}: {subject.label}
              </span>
              <button
                type="button"
                className="ghost-button ghost-button--small"
                disabled={busy}
                onClick={() => void revoke('group', subject.id)}
              >
                {t('Убрать')}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="admin-actions">
        <select
          aria-label={t('Пользователи и группы')}
          value={selected}
          disabled={busy}
          onChange={(event) => setSelected(event.target.value)}
        >
          <option value="">{t('Выберите пользователя или группу')}</option>
          {availableUsers.length > 0 ? (
            <optgroup label={t('Пользователи')}>
              {availableUsers.map((user) => (
                <option key={`user:${user.id}`} value={`user:${user.id}`}>
                  {userOptionLabel(user)}
                </option>
              ))}
            </optgroup>
          ) : null}
          {availableGroups.length > 0 ? (
            <optgroup label={t('Группы')}>
              {availableGroups.map((group) => (
                <option key={`group:${group.id}`} value={`group:${group.id}`}>
                  {group.name}
                </option>
              ))}
            </optgroup>
          ) : null}
        </select>
        <button
          type="button"
          className="ghost-button ghost-button--small"
          disabled={!selected || busy}
          onClick={() => void grant()}
        >
          {t('Выдать')}
        </button>
      </div>
      {error ? <p className="dialog__error">{error}</p> : null}
    </div>
  );
}

function ModulePermissionsPanel({
  moduleId,
  moduleName,
}: {
  moduleId: string;
  moduleName: string;
}) {
  const [list, setList] = useState<ModulePermissionsList | null>(null);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [groups, setGroups] = useState<AccessGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void Promise.all([
      fetchModulePermissions(moduleId, controller.signal),
      fetchAdminUsers({}, controller.signal),
      fetchAccessGroups(controller.signal),
    ])
      .then(([permissionList, adminUsers, accessGroups]) => {
        if (controller.signal.aborted) {
          return;
        }
        setList(permissionList);
        setUsers(adminUsers);
        setGroups(accessGroups);
      })
      .catch((exc: unknown) => {
        if (!controller.signal.aborted) {
          setError(apiErrorMessage(exc, t('Не удалось загрузить права модуля')));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [moduleId]);

  return (
    <section className="admin-module__permissions-panel">
      <div>
        <h3 className="settings-card__title">{t('Права модуля «{0}»', { 0: moduleName })}</h3>
        <p className="dialog__hint">{t('Администратор имеет все права без выдачи.')}</p>
      </div>
      {error ? <p className="dialog__error">{error}</p> : null}
      {loading || !list ? (
        <p className="empty-state__text">{t('Загружаю права…')}</p>
      ) : list.permissions.length === 0 ? (
        <p className="dialog__hint">{t('У модуля нет объявленных прав.')}</p>
      ) : (
        list.permissions.map((permission) => (
          <ModulePermissionRow
            key={permission.key}
            moduleId={moduleId}
            permission={permission}
            users={users}
            groups={groups}
            onUpdated={(next) => setList(next)}
          />
        ))
      )}
    </section>
  );
}

/** Админка модулей: каталог GitHub, установка, включение и удаление. */
export function ModulesTab() {
  const [items, setItems] = useState<AdminModuleItem[]>([]);
  const [catalogChecked, setCatalogChecked] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [restarting, setRestarting] = useState(false);
  const [permissionsId, setPermissionsId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async (refresh: boolean) => {
    setError(null);
    try {
      const data = await fetchAdminModules(refresh);
      setItems(data.items);
      setCatalogChecked(data.catalog_checked);
      setCatalogError(data.catalog_error);
    } catch (exc) {
      setError(apiErrorMessage(exc, t('Не удалось загрузить список модулей')));
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load(false);
  }, [load]);

  const run = async (moduleId: string, action: () => Promise<unknown>, done: string) => {
    setBusyId(moduleId);
    setError(null);
    setNotice(null);
    try {
      await action();
      invalidateModules();
      setNotice(done);
      await load(false);
    } catch (exc) {
      setError(apiErrorMessage(exc, t('Не удалось выполнить действие с модулем')));
    } finally {
      setBusyId(null);
    }
  };

  const install = (item: AdminModuleItem) =>
    void run(
      item.id,
      () => installModule(item.id, item.version ?? undefined),
      t('Модуль «{0}» установлен. Перезапустите backend, чтобы он включился.', {
        0: item.name,
      }),
    );

  const toggle = (item: AdminModuleItem) =>
    void run(
      item.id,
      () => (item.installed_enabled ? disableModule(item.id) : enableModule(item.id)),
      item.installed_enabled
        ? t('Модуль «{0}» выключен. Перезапустите backend.', { 0: item.name })
        : t('Модуль «{0}» включён. Перезапустите backend.', { 0: item.name }),
    );

  const remove = (item: AdminModuleItem) => {
    setRemovingId(null);
    void run(
      item.id,
      () => uninstallModule(item.id),
      t('Модуль «{0}» удалён с сервера. Данные в БД сохранены.', { 0: item.name }),
    );
  };

  const restart = async () => {
    setRestarting(true);
    setError(null);
    try {
      await restartBackend();
      setNotice(t('Backend перезапускается. Страница обновится, когда он ответит.'));
      const poll = (attempt: number) => {
        if (attempt > 20) {
          setRestarting(false);
          setError(t('Backend долго не отвечает. Обновите страницу вручную.'));
          return;
        }
        window.setTimeout(() => {
          void fetchHealth()
            .then(() => {
              window.location.reload();
            })
            .catch(() => poll(attempt + 1));
        }, 1500);
      };
      poll(0);
    } catch (exc) {
      setRestarting(false);
      setError(apiErrorMessage(exc, t('Не удалось перезапустить backend')));
    }
  };

  return (
    <section className="admin-card admin-card--wide">
      <div className="admin-module-head">
        <div>
          <h2 className="settings-card__title">{t('Модули')}</h2>
          <p className="dialog__hint">
            {t(
              'Каталог модулей хранится в GitHub, установленные модули — в папке modules каталога установки.',
            )}{' '}
          </p>
        </div>
        <button
          type="button"
          className="ghost-button"
          disabled={busyId !== null}
          onClick={() => void load(true)}
        >
          {t('Проверить каталог')}
        </button>
      </div>

      {error ? <p className="dialog__error">{error}</p> : null}
      {notice ? (
        <div className="admin-module-notice">
          <p className="settings-saved">{notice}</p>
          <button
            type="button"
            className="btn btn--primary"
            disabled={restarting}
            onClick={() => void restart()}
          >
            {restarting ? t('Перезапускаю…') : t('Перезапустить backend')}
          </button>
        </div>
      ) : null}
      {catalogError && items.length === 0 ? (
        <p className="dialog__hint">{t('Каталог модулей недоступен: {0}', { 0: catalogError })}</p>
      ) : null}

      {!loaded ? (
        <p className="empty-state__text">{t('Загружаю модули…')}</p>
      ) : items.length === 0 ? (
        <p className="dialog__hint">
          {catalogChecked
            ? t('В каталоге пока нет доступных модулей.')
            : t('Каталог модулей недоступен.')}
        </p>
      ) : (
        <ul className="admin-module-list">
          {items.map((item) => {
            const busy = busyId === item.id;
            const actionVersion = item.version ?? item.installed_version ?? '';
            return (
              <li key={item.id} className="admin-module">
                <div className="admin-module__head">
                  <div>
                    <strong>{item.name}</strong>{' '}
                    <span className="admin-module__meta">
                      <code>{item.id}</code>
                      {actionVersion ? ` · v${actionVersion}` : ''}
                    </span>
                    {item.installed ? (
                      <span className="admin-module__status">
                        {item.installed_enabled ? t('включён') : t('выключен')}
                      </span>
                    ) : null}
                    {item.update_available ? (
                      <span className="admin-module__status admin-module__status--new">
                        {t('есть обновление')}
                      </span>
                    ) : null}
                  </div>
                  {item.source ? (
                    <span className="admin-module__meta">
                      {item.source === 'catalog' ? 'GitHub' : item.source}
                    </span>
                  ) : null}
                </div>
                {item.description ? <p className="admin-module__text">{item.description}</p> : null}
                {item.permissions.length > 0 ? (
                  <p className="admin-module__permissions">
                    {t('Права:')}{' '}
                    {item.permissions.map((permission) => (
                      <span key={permission.key} title={permission.key}>
                        {permission.title}{' '}
                      </span>
                    ))}
                  </p>
                ) : null}
                {!item.compatible ? (
                  <p className="dialog__hint">
                    {t('Нужна версия ядра {0} или новее.', { 0: item.min_core_version })}
                  </p>
                ) : null}
                <div className="admin-actions">
                  {!item.installed && item.compatible ? (
                    <button
                      type="button"
                      className="btn btn--primary"
                      disabled={busy || busyId !== null}
                      onClick={() => install(item)}
                    >
                      {busy ? t('Устанавливаю…') : t('Установить')}
                    </button>
                  ) : null}
                  {item.installed && item.update_available && item.compatible ? (
                    <button
                      type="button"
                      className="btn btn--primary"
                      disabled={busy || busyId !== null}
                      onClick={() => install(item)}
                    >
                      {busy ? t('Обновляю…') : t('Обновить до v{0}', { 0: item.version ?? '' })}
                    </button>
                  ) : null}
                  {item.installed ? (
                    <>
                      <button
                        type="button"
                        className="ghost-button"
                        disabled={busy || busyId !== null}
                        onClick={() => toggle(item)}
                      >
                        {item.installed_enabled ? t('Выключить') : t('Включить')}
                      </button>
                      {item.permissions.length > 0 ? (
                        <button
                          type="button"
                          className="ghost-button"
                          disabled={busy || busyId !== null}
                          onClick={() =>
                            setPermissionsId(permissionsId === item.id ? null : item.id)
                          }
                        >
                          {permissionsId === item.id ? t('Скрыть') : t('Права доступа')}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="ghost-button"
                        disabled={busy || busyId !== null}
                        onClick={() => setRemovingId(item.id)}
                      >
                        {t('Удалить')}
                      </button>
                    </>
                  ) : null}
                </div>
                {removingId === item.id ? (
                  <p className="admin-module__confirm">
                    {t('Удалить модуль «{0}»? Данные в БД останутся.', { 0: item.name })}{' '}
                    <button
                      type="button"
                      className="ghost-button ghost-button--small"
                      disabled={busy || busyId !== null}
                      onClick={() => remove(item)}
                    >
                      {t('Да, удалить')}
                    </button>{' '}
                    <button
                      type="button"
                      className="ghost-button ghost-button--small"
                      onClick={() => setRemovingId(null)}
                    >
                      {t('Отмена')}
                    </button>
                  </p>
                ) : null}
                {permissionsId === item.id ? (
                  <ModulePermissionsPanel moduleId={item.id} moduleName={item.name} />
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
