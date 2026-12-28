import './styles/tokens.css';
import './styles/global.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';

import { App } from './App';
import { ToastProvider } from './components/ToastProvider';
import { hydratePreferencesFromAccount } from './lib/preferences';
import { exposeRuntime } from './lib/module-platform';
import { applyTheme, loadTheme } from './lib/theme';
import { applyLocale, getLocale, t } from './lib/i18n';

applyTheme(loadTheme(), document.documentElement);
applyLocale(getLocale(), document.documentElement);
exposeRuntime();

const container = document.getElementById('root');
if (!container) {
  throw new Error(t('Не найден контейнер #root'));
}

// 4.18: до первого рендера подтягиваем настройки учётной записи, чтобы тема,
// вид списка и горячие клавиши сразу были из аккаунта, а не только из браузера.
async function bootstrap(): Promise<void> {
  const initialLocale = getLocale();
  // Медленный API не должен задерживать первый экран дольше пары секунд.
  await Promise.race([
    hydratePreferencesFromAccount().catch(() => false),
    new Promise((resolve) => window.setTimeout(resolve, 2000)),
  ]);
  // Язык из учётной записи применяется перезагрузкой: строки модулей уже
  // вычислены на импорте, поэтому пересобираем приложение с новым языком.
  if (getLocale() !== initialLocale) {
    window.location.reload();
    return;
  }
  applyTheme(loadTheme(), document.documentElement);
  createRoot(container! as HTMLElement).render(
    <StrictMode>
      <BrowserRouter>
        <ToastProvider>
          <App />
        </ToastProvider>
      </BrowserRouter>
    </StrictMode>,
  );
}

void bootstrap();
