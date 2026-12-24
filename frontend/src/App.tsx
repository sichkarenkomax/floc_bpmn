import { lazy, Suspense, useEffect, useMemo } from 'react';
import { Route, Routes } from 'react-router-dom';

import { DialogFocusGuard } from './components/DialogFocusGuard';
import { Layout } from './components/Layout';
import { FRONTEND_MODULES, type FrontendModule } from './modules/registry';
import { fetchPublicConfig } from './lib/api';
import { setMarkdownImageHosts } from './lib/url';
import { AuthPage } from './pages/AuthPage';
import { DiagramListPage } from './pages/DiagramListPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { ProfilePage } from './pages/ProfilePage';
import { SettingsPage } from './pages/SettingsPage';
import { t } from './lib/i18n';

// bpmn-js и редактор не должны попадать в начальный чанк списка диаграмм.
const DiagramPage = lazy(() =>
  import('./pages/DiagramPage').then((module) => ({ default: module.DiagramPage })),
);
const PublicDiagramPage = lazy(() =>
  import('./pages/PublicDiagramPage').then((module) => ({
    default: module.PublicDiagramPage,
  })),
);
const AdminPage = lazy(() =>
  import('./pages/AdminPage').then((module) => ({ default: module.AdminPage })),
);
const AboutPage = lazy(() =>
  import('./pages/AboutPage').then((module) => ({ default: module.AboutPage })),
);
const DocsPage = lazy(() =>
  import('./pages/DocsPage').then((module) => ({ default: module.DocsPage })),
);

function ModuleRoute({ module }: { module: FrontendModule }) {
  const Page = useMemo(() => lazy(module.load), [module]);
  return (
    <Suspense
      fallback={
        <section className="page page--centered">
          <p className="empty-state__text">{t('Загружаю модуль…')}</p>
        </section>
      }
    >
      <Page />
    </Suspense>
  );
}

export function App() {
  useEffect(() => {
    const controller = new AbortController();
    void fetchPublicConfig(controller.signal)
      .then((config) => {
        if (config.configured) {
          setMarkdownImageHosts(config.markdown_image_hosts);
        }
      })
      .catch(() => {
        // Публичная конфигурация — надстройка: сбой не мешает работе.
      });
    return () => controller.abort();
  }, []);

  return (
    <>
      <DialogFocusGuard />
      <Routes>
        <Route path="/auth" element={<AuthPage />} />
        <Route
          path="/about"
          element={
            <Suspense
              fallback={
                <section className="page page--centered">
                  <p className="empty-state__text">{t('Загружаю сведения…')}</p>
                </section>
              }
            >
              <AboutPage />
            </Suspense>
          }
        />
        <Route
          path="/p/:token"
          element={
            <Suspense
              fallback={
                <section className="page page--centered">
                  <p className="empty-state__text">{t('Загружаю схему…')}</p>
                </section>
              }
            >
              <PublicDiagramPage />
            </Suspense>
          }
        />
        <Route element={<Layout />}>
          <Route path="/" element={<DiagramListPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route
            path="/docs"
            element={
              <Suspense
                fallback={
                  <section className="page page--centered">
                    <p className="empty-state__text">{t('Загружаю документацию…')}</p>
                  </section>
                }
              >
                <DocsPage />
              </Suspense>
            }
          />
          <Route path="/profile" element={<ProfilePage />} />
          <Route
            path="/admin"
            element={
              <Suspense
                fallback={
                  <section className="page page--centered">
                    <p className="empty-state__text">{t('Загружаю админку…')}</p>
                  </section>
                }
              >
                <AdminPage />
              </Suspense>
            }
          />
          {FRONTEND_MODULES.map((module) => (
            <Route key={module.name} path={module.path} element={<ModuleRoute module={module} />} />
          ))}
          <Route
            path="/d/:diagramId"
            element={
              <Suspense
                fallback={
                  <section className="page page--centered">
                    <p className="empty-state__text">{t('Загружаю редактор…')}</p>
                  </section>
                }
              >
                <DiagramPage />
              </Suspense>
            }
          />
          <Route path="*" element={<NotFoundPage />} />
        </Route>{' '}
      </Routes>
    </>
  );
}
