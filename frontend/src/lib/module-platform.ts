import * as React from 'react';
import { useEffect, useState, type ComponentType } from 'react';

import { apiRequest, fetchModules, moduleAssetUrl, type ModuleInfo } from './api';
import { diagramElementUrl } from './diagram-links';
import { t } from './i18n';

export interface FlocModuleProps {
  module: ModuleInfo;
}

export interface FlocUiRuntime {
  React: typeof React;
  apiRequest: typeof apiRequest;
  t: typeof t;
  /** Ссылка на диаграмму с переходом к элементу: /d/{id}?element={elementId}. */
  diagramUrl: (diagramId: string, elementId?: string | null) => string;
}

declare global {
  interface Window {
    FLOC_UI?: FlocUiRuntime;
  }
}

/** Общий runtime ядра для готовых JS-модулей (без второй копии React). */
export function exposeRuntime(): void {
  if (typeof window === 'undefined') {
    return;
  }
  window.FLOC_UI = { React, apiRequest, t, diagramUrl: diagramElementUrl };
}

const loaded = new Map<string, ComponentType<FlocModuleProps>>();

/** Загружает готовый ES-модуль страницы из установленного модуля. */
export async function loadRemoteModule(
  module: ModuleInfo,
): Promise<ComponentType<FlocModuleProps>> {
  if (!module.frontend_entry) {
    throw new Error(t('У модуля нет страницы интерфейса.'));
  }
  const key = `${module.name}@${module.version}`;
  const existing = loaded.get(key);
  if (existing) {
    return existing;
  }
  const url = moduleAssetUrl(module.name, module.frontend_entry);
  const mod = (await import(/* @vite-ignore */ url)) as {
    default?: ComponentType<FlocModuleProps>;
  };
  if (typeof mod.default !== 'function') {
    throw new Error(t('Модуль не экспортирует компонент по умолчанию.'));
  }
  loaded.set(key, mod.default);
  return mod.default;
}

let cache: ModuleInfo[] | null = null;
let inflight: Promise<ModuleInfo[]> | null = null;
const listeners = new Set<(items: ModuleInfo[]) => void>();

/** Список включённых модулей: общий кеш для рельса, страницы и админки. */
export async function loadModules(force = false): Promise<ModuleInfo[]> {
  if (!force && cache !== null) {
    return cache;
  }
  if (inflight !== null) {
    return inflight;
  }
  inflight = fetchModules()
    .then((items) => {
      cache = items;
      inflight = null;
      for (const listener of listeners) {
        listener(items);
      }
      return items;
    })
    .catch((error: unknown) => {
      inflight = null;
      throw error;
    });
  return inflight;
}

export function invalidateModules(): void {
  cache = null;
}

export function useModules(): { modules: ModuleInfo[]; loaded: boolean } {
  const [modules, setModules] = useState<ModuleInfo[]>(() => cache ?? []);
  const [loaded, setLoaded] = useState(() => cache !== null);

  useEffect(() => {
    let active = true;
    const listener = (next: ModuleInfo[]) => {
      if (active) {
        setModules(next);
        setLoaded(true);
      }
    };
    listeners.add(listener);
    void loadModules()
      .then((items) => {
        if (active) {
          setModules(items);
          setLoaded(true);
        }
      })
      .catch(() => {
        if (active) {
          setLoaded(true);
        }
      });
    return () => {
      active = false;
      listeners.delete(listener);
    };
  }, []);

  return { modules, loaded };
}
