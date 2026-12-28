import { useEffect, useState, type ComponentType } from 'react';
import { useParams } from 'react-router-dom';

import { loadRemoteModule, useModules, type FlocModuleProps } from '../lib/module-platform';
import { t } from '../lib/i18n';

/** Страница установленного модуля: его JS-интерфейс грузится по API. */
export function RemoteModulePage() {
  const { moduleId = '' } = useParams<{ moduleId: string }>();
  const { modules, loaded } = useModules();
  const [Component, setComponent] = useState<ComponentType<FlocModuleProps> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const module = modules.find((item) => item.name === moduleId);

  useEffect(() => {
    let active = true;
    setComponent(null);
    setError(null);
    if (!loaded) {
      return undefined;
    }
    if (!module) {
      setError(t('Модуль не найден или выключен.'));
      return undefined;
    }
    if (!module.has_frontend || !module.frontend_entry) {
      setError(t('У модуля нет страницы интерфейса.'));
      return undefined;
    }
    void loadRemoteModule(module)
      .then((component) => {
        if (active) {
          setComponent(() => component);
        }
      })
      .catch(() => {
        if (active) {
          setError(t('Не удалось загрузить интерфейс модуля.'));
        }
      });
    return () => {
      active = false;
    };
  }, [loaded, module]);

  if (!loaded) {
    return (
      <section className="page page--centered">
        <p className="empty-state__text">{t('Загружаю модуль…')}</p>
      </section>
    );
  }

  if (error) {
    return (
      <section className="page page--centered">
        <p className="dialog__error">{error}</p>
      </section>
    );
  }

  if (!Component || !module) {
    return (
      <section className="page page--centered">
        <p className="empty-state__text">{t('Загружаю модуль…')}</p>
      </section>
    );
  }

  return (
    <section className="page page--list module-page">
      <Component module={module} />
    </section>
  );
}
