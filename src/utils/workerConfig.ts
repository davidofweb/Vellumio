import type { WorkerConnectionConfig, WorkerHealthStatus } from '../types';

export const STORAGE_WORKER_CONFIG_KEY = 'vellum_worker_config_v1';

const DEFAULT_WORKER_CONFIG: WorkerConnectionConfig = {
  mode: 'same-origin',
  workerUrl: '',
  workerToken: '',
};

export function sanitizeWorkerUrlInput(raw: string): string {
  let cleaned = (raw || '').trim().replace(/\/+$/, '');
  if (!cleaned) return '';
  if (!/^https?:\/\//i.test(cleaned)) {
    cleaned = `https://${cleaned}`;
  }
  try {
    const parsed = new URL(cleaned);
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return cleaned.replace(/\/+$/, '');
  }
}

export function getWorkerConnectionConfig(): WorkerConnectionConfig {
  try {
    const raw = localStorage.getItem(STORAGE_WORKER_CONFIG_KEY);
    if (!raw) return { ...DEFAULT_WORKER_CONFIG };
    const parsed = JSON.parse(raw) as Partial<WorkerConnectionConfig>;
    const mode = parsed?.mode === 'remote' ? 'remote' : 'same-origin';
    const workerUrl = sanitizeWorkerUrlInput(parsed?.workerUrl || '');
    const workerToken = typeof parsed?.workerToken === 'string' ? parsed.workerToken.trim() : '';
    return {
      mode: mode === 'remote' && workerUrl ? 'remote' : 'same-origin',
      workerUrl,
      workerToken,
    };
  } catch {
    return { ...DEFAULT_WORKER_CONFIG };
  }
}

export function saveWorkerConnectionConfig(
  next: WorkerConnectionConfig
): WorkerConnectionConfig {
  const cleanedUrl = sanitizeWorkerUrlInput(next.workerUrl || '');
  const normalized: WorkerConnectionConfig = {
    mode: next.mode === 'remote' && cleanedUrl ? 'remote' : 'same-origin',
    workerUrl: cleanedUrl,
    workerToken: (next.workerToken || '').trim(),
  };
  try {
    localStorage.setItem(STORAGE_WORKER_CONFIG_KEY, JSON.stringify(normalized));
  } catch {
    // Ignore storage quota issues
  }
  return normalized;
}

export function getActiveWorkerOrigin(overrideConfig?: WorkerConnectionConfig): string {
  const cfg = overrideConfig || getWorkerConnectionConfig();
  if (cfg.mode === 'remote' && cfg.workerUrl) {
    return cfg.workerUrl.replace(/\/+$/, '');
  }
  return '';
}

export function resolveWorkerApiUrl(
  apiPath: string,
  overrideConfig?: WorkerConnectionConfig
): string {
  const normalizedPath = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
  const origin = getActiveWorkerOrigin(overrideConfig);
  return origin ? `${origin}${normalizedPath}` : normalizedPath;
}

export function resolveWorkerEventSourceUrl(
  apiPath: string,
  overrideConfig?: WorkerConnectionConfig
): string {
  const cfg = overrideConfig || getWorkerConnectionConfig();
  const baseUrl = resolveWorkerApiUrl(apiPath, cfg);
  if (!cfg.workerToken) return baseUrl;
  const separator = baseUrl.includes('?') ? '&' : '?';
  return `${baseUrl}${separator}workerToken=${encodeURIComponent(cfg.workerToken)}`;
}

export function buildWorkerAuthHeaders(
  overrideConfig?: WorkerConnectionConfig
): Record<string, string> {
  const cfg = overrideConfig || getWorkerConnectionConfig();
  if (!cfg.workerToken) return {};
  return {
    'x-vellum-worker-token': cfg.workerToken,
  };
}

export function workerFetch(
  apiPath: string,
  init: RequestInit = {},
  overrideConfig?: WorkerConnectionConfig
): Promise<Response> {
  const url = resolveWorkerApiUrl(apiPath, overrideConfig);
  const authHeaders = buildWorkerAuthHeaders(overrideConfig);
  const mergedHeaders = new Headers(init.headers);
  for (const [key, value] of Object.entries(authHeaders)) {
    if (!mergedHeaders.has(key)) {
      mergedHeaders.set(key, value);
    }
  }
  return fetch(url, {
    ...init,
    headers: mergedHeaders,
  });
}

export async function fetchWorkerHealth(
  overrideConfig?: WorkerConnectionConfig
): Promise<WorkerHealthStatus> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await workerFetch(
      '/api/worker/health',
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: controller.signal,
      },
      overrideConfig
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.ok) {
      throw new Error(String(data?.error || `Worker check failed (${res.status})`));
    }
    return data as WorkerHealthStatus;
  } finally {
    clearTimeout(timer);
  }
}

export async function triggerWorkerTick(
  overrideConfig?: WorkerConnectionConfig
): Promise<{ ranCount: number; workerHealth?: WorkerHealthStatus }> {
  const res = await workerFetch(
    '/api/worker/tick',
    {
      method: 'POST',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    },
    overrideConfig
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok) {
    throw new Error(String(data?.error || `Worker tick failed (${res.status})`));
  }
  return {
    ranCount: Number(data.ranCount) || 0,
    workerHealth: data.workerHealth as WorkerHealthStatus | undefined,
  };
}
