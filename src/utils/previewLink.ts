import { getActiveWorkerOrigin, workerFetch } from './workerConfig';

export interface PublishedPreviewLink {
  id: string;
  urlPath: string;
  shortPath: string;
  fullUrl: string;
  updatedAt: number;
}

export function fastContentHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

interface CachedPublishEntry {
  contentHash: string;
  result: PublishedPreviewLink;
}

const publishedCache = new Map<string, CachedPublishEntry>();
const inflightPublishes = new Map<string, Promise<PublishedPreviewLink>>();

export function getCachedPreviewLink(projectKey: string, html: string): PublishedPreviewLink | null {
  const cached = publishedCache.get(projectKey);
  if (!cached) return null;
  if (cached.contentHash !== fastContentHash(html)) return null;
  return cached.result;
}

export async function publishWebsitePreviewLink(params: {
  projectKey: string;
  title: string;
  slug: string;
  html: string;
}): Promise<PublishedPreviewLink> {
  const { projectKey, title, slug, html } = params;
  const contentHash = fastContentHash(html);
  const existing = publishedCache.get(projectKey);
  if (existing && existing.contentHash === contentHash) {
    return existing.result;
  }

  const inflightKey = `${projectKey}:${contentHash}`;
  const existingInflight = inflightPublishes.get(inflightKey);
  if (existingInflight) {
    return existingInflight;
  }

  const task = (async () => {
    const res = await workerFetch('/api/previews', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectKey, title, slug, html }),
    });

    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.urlPath) {
      throw new Error(data?.error || 'Could not generate preview link.');
    }

    const origin =
      getActiveWorkerOrigin() ||
      (typeof window !== 'undefined' ? window.location.origin : '');
    const result: PublishedPreviewLink = {
      id: String(data.id),
      urlPath: String(data.urlPath),
      shortPath: String(data.shortPath || data.urlPath),
      fullUrl: `${origin}${data.urlPath}`,
      updatedAt: Number(data.updatedAt) || Date.now(),
    };

    publishedCache.set(projectKey, { contentHash, result });
    return result;
  })();

  inflightPublishes.set(inflightKey, task);
  try {
    return await task;
  } finally {
    inflightPublishes.delete(inflightKey);
  }
}
