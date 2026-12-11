import 'dotenv/config';
import crypto from 'node:crypto';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function resolveVellumDataDir(): { dir: string; configured: boolean } {
  const custom = (process.env.VELLUM_DATA_DIR || '').trim();
  if (custom) {
    const resolved = path.resolve(custom);
    try {
      fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
      return { dir: resolved, configured: true };
    } catch {
      // Fall back to OS temp directory if custom path cannot be created
    }
  }
  return { dir: os.tmpdir(), configured: false };
}

const { dir: VELLUM_DATA_DIR, configured: VELLUM_DATA_DIR_CONFIGURED } = resolveVellumDataDir();

interface ChatMessagePayload {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

interface SyncedModelItem {
  id: string;
  label: string;
  ownedBy: string;
  contextWindow?: number;
}

type BackgroundTaskMode = 'immediate' | 'queued' | 'delayed' | 'recurring';

type BackgroundTaskStatus =
  | 'pending'
  | 'queued'
  | 'scheduled'
  | 'running'
  | 'paused'
  | 'done'
  | 'failed'
  | 'cancelled';

interface BackgroundTaskRunEntry {
  id: string;
  runAt: number;
  finishedAt?: number;
  status: 'done' | 'failed';
  output?: string;
  error?: string;
}

interface InboundAgentTask {
  id: string;
  workspaceId: string;
  title: string;
  prompt: string;
  sender: string;
  model: string;
  systemPrompt?: string;
  createdAt: number;
  mode: BackgroundTaskMode;
  status: BackgroundTaskStatus;
  runAt?: number | null;
  nextRunAt?: number | null;
  intervalMinutes?: number | null;
  maxRuns?: number | null;
  runCount: number;
  lastRunAt?: number | null;
  hasActiveKey: boolean;
  keyScrubbedAt?: number | null;
  output?: string;
  thinking?: string;
  error?: string;
  history?: BackgroundTaskRunEntry[];
}

interface EphemeralKeyEnvelope {
  iv: string;
  tag: string;
  ciphertext: string;
}

interface SealedCredentialPayload {
  isShared: boolean;
  shareId?: string;
  apiKey?: string;
  baseUrl?: string;
  wafCookie?: string;
}

interface InternalScheduledTaskRecord {
  task: InboundAgentTask;
  envelope?: EphemeralKeyEnvelope;
  consecutiveAuthErrors?: number;
}

type WireProtocol = 'openai-chat' | 'openai-responses' | 'anthropic';

const TASKS_FILE = path.join(VELLUM_DATA_DIR, 'vellum-scheduled-tasks-v1.json');
const TASK_SEAL_KEY_FILE = path.join(VELLUM_DATA_DIR, 'vellum-task-seal.key');
const MAX_TASKS_PER_WORKSPACE = 50;
const tasksById = new Map<string, InternalScheduledTaskRecord>();
const inboxClientsByWorkspace = new Map<string, Set<Response>>();
const activeTaskAborts = new Map<string, AbortController>();
let tasksLoadedFromDisk = false;
let persistTasksTimer: ReturnType<typeof setTimeout> | null = null;
let persistTasksInFlight = false;
let persistTasksPending = false;
let schedulerIntervalStarted = false;
const workerStartedAt = Date.now();
let lastSchedulerTickAt: number | null = null;
let cachedSealKey: Buffer | null = null;
const hostCookieJar = new Map<string, Map<string, string>>();
const hostSliderWafUntil = new Map<string, number>();

interface CachedServerRoute {
  protocol: WireProtocol;
  endpointUrl: string;
  profileIdx: number;
}
const upstreamRouteCache = new Map<string, CachedServerRoute>();
const unsupportedServerReasoningCache = new Set<string>();
const unsupportedServerReasoningSummaryCache = new Set<string>();

interface PersistedChatRunRecord {
  runId: string;
  workspaceId: string;
  conversationId: string;
  assistantMsgId: string;
  model: string;
  status: 'running' | 'done' | 'failed' | 'cancelled';
  content: string;
  thinking: string;
  thinkingSeconds: number;
  createdAt: number;
  updatedAt: number;
  error?: string;
}

interface ActiveChatRunEntry {
  record: PersistedChatRunRecord;
  subscribers: Set<Response>;
  abortController: AbortController | null;
}

const CHAT_RUNS_FILE = path.join(VELLUM_DATA_DIR, 'vellum-chat-runs-v1.json');
const MAX_STORED_RUNS = 120;
const chatRunsById = new Map<string, ActiveChatRunEntry>();
let runsLoadedFromDisk = false;
let persistRunsTimer: ReturnType<typeof setTimeout> | null = null;
let persistRunsInFlight = false;
let persistRunsPending = false;

function ensureChatRunsLoaded() {
  if (runsLoadedFromDisk) return;
  runsLoadedFromDisk = true;
  try {
    if (!fs.existsSync(CHAT_RUNS_FILE)) return;
    const raw = fs.readFileSync(CHAT_RUNS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    for (const item of parsed) {
      if (!item || typeof item !== 'object' || typeof item.runId !== 'string') continue;
      const rec = item as PersistedChatRunRecord;
      const normalizedStatus = rec.status === 'running' ? 'cancelled' : rec.status;
      chatRunsById.set(rec.runId, {
        record: {
          ...rec,
          status: normalizedStatus,
          content: String(rec.content || ''),
          thinking: String(rec.thinking || ''),
          thinkingSeconds: Number(rec.thinkingSeconds) || 0,
        },
        subscribers: new Set(),
        abortController: null,
      });
    }
  } catch {
    // Ignore corrupt or missing temp store
  }
}

function pruneOldChatRuns() {
  if (chatRunsById.size <= MAX_STORED_RUNS) return;
  const entries = Array.from(chatRunsById.values()).sort(
    (a, b) => a.record.updatedAt - b.record.updatedAt
  );
  for (const entry of entries) {
    if (chatRunsById.size <= MAX_STORED_RUNS) break;
    if (entry.record.status === 'running') continue;
    chatRunsById.delete(entry.record.runId);
  }
}

export async function flushChatRunsToDisk() {
  if (persistRunsInFlight) {
    persistRunsPending = true;
    return;
  }
  persistRunsInFlight = true;
  try {
    pruneOldChatRuns();
    const records = Array.from(chatRunsById.values()).map((e) => e.record);
    const tmpFile = `${CHAT_RUNS_FILE}.tmp`;
    await fs.promises.writeFile(tmpFile, JSON.stringify(records), 'utf8');
    await fs.promises.rename(tmpFile, CHAT_RUNS_FILE);
  } catch {
    // Ignore transient temp file errors
  } finally {
    persistRunsInFlight = false;
    if (persistRunsPending) {
      persistRunsPending = false;
      void flushChatRunsToDisk();
    }
  }
}

function schedulePersistChatRuns(immediate = false) {
  if (immediate) {
    if (persistRunsTimer) {
      clearTimeout(persistRunsTimer);
      persistRunsTimer = null;
    }
    void flushChatRunsToDisk();
    return;
  }
  if (persistRunsTimer) return;
  persistRunsTimer = setTimeout(() => {
    persistRunsTimer = null;
    void flushChatRunsToDisk();
  }, 850);
}

function broadcastRunPacket(entry: ActiveChatRunEntry, packet: Record<string, unknown>, closeAfter = false) {
  if (entry.subscribers.size === 0) return;
  const frame = `data: ${JSON.stringify(packet)}\n\n`;
  for (const sub of Array.from(entry.subscribers)) {
    try {
      if (!sub.writableEnded) {
        sub.write(frame);
        (sub as any).flush?.();
        if (closeAfter) {
          sub.end();
        }
      }
      if (closeAfter) {
        entry.subscribers.delete(sub);
      }
    } catch {
      entry.subscribers.delete(sub);
    }
  }
}

function registerRuntimeWaitUntil(promise: Promise<unknown>) {
  try {
    const sym = Symbol.for('@vercel/request-context');
    const ctx = (globalThis as Record<symbol, any>)[sym]?.get?.();
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(promise);
    }
  } catch {
    // Standard persistent Node runtime needs no waitUntil hook
  }
}

function createServerThinkSplitter(callbacks: {
  onContent: (delta: string) => void;
  onThinking: (delta: string) => void;
  hasInitialThinking?: boolean;
  hasInitialContent?: boolean;
}) {
  let state: 'initial' | 'in_think' | 'content' = callbacks.hasInitialContent ? 'content' : 'initial';
  let pending = '';
  let activeCloseTag = '</think>';
  let hasEmittedThinking = Boolean(callbacks.hasInitialThinking);
  let strippedLeadingAfterThink = Boolean(callbacks.hasInitialContent);

  const emitThinking = (text: string) => {
    if (!text) return;
    if (!hasEmittedThinking) {
      const cleaned = text.replace(/^\s+/, '');
      if (!cleaned) return;
      hasEmittedThinking = true;
      callbacks.onThinking(cleaned);
      return;
    }
    callbacks.onThinking(text);
  };

  const emitContent = (text: string) => {
    if (!text) return;
    if (!strippedLeadingAfterThink) {
      const cleaned = text.replace(/^\r?\n+/, '');
      if (!cleaned) return;
      strippedLeadingAfterThink = true;
      callbacks.onContent(cleaned);
      return;
    }
    callbacks.onContent(text);
  };

  const processPending = (finalFlush = false) => {
    while (pending.length > 0) {
      if (state === 'initial') {
        const trimmedStart = pending.replace(/^\s+/, '');
        if (!trimmedStart) {
          if (finalFlush) {
            strippedLeadingAfterThink = true;
            emitContent(pending);
            pending = '';
          }
          return;
        }

        const lower = trimmedStart.toLowerCase();
        if (lower.startsWith('<thinking>')) {
          const idx = pending.toLowerCase().indexOf('<thinking>');
          pending = pending.slice(idx + '<thinking>'.length);
          activeCloseTag = '</thinking>';
          state = 'in_think';
          continue;
        }
        if (lower.startsWith('<thought>')) {
          const idx = pending.toLowerCase().indexOf('<thought>');
          pending = pending.slice(idx + '<thought>'.length);
          activeCloseTag = '</thought>';
          state = 'in_think';
          continue;
        }
        if (lower.startsWith('<think>')) {
          const idx = pending.toLowerCase().indexOf('<think>');
          pending = pending.slice(idx + '<think>'.length);
          activeCloseTag = '</think>';
          state = 'in_think';
          continue;
        }

        if (
          !finalFlush &&
          ('<thinking>'.startsWith(lower) ||
            '<thought>'.startsWith(lower) ||
            '<think>'.startsWith(lower))
        ) {
          return;
        }

        strippedLeadingAfterThink = true;
        state = 'content';
        emitContent(pending);
        pending = '';
        return;
      }

      if (state === 'in_think') {
        const lower = pending.toLowerCase();
        const closeIdx = lower.indexOf(activeCloseTag);
        if (closeIdx !== -1) {
          const thoughtPart = pending.slice(0, closeIdx);
          emitThinking(thoughtPart);
          pending = pending.slice(closeIdx + activeCloseTag.length);
          state = 'content';
          continue;
        }

        if (finalFlush) {
          emitThinking(pending);
          pending = '';
          return;
        }

        let holdBack = 0;
        const maxHold = Math.min(pending.length, activeCloseTag.length - 1);
        for (let len = maxHold; len >= 1; len--) {
          if (activeCloseTag.startsWith(lower.slice(-len))) {
            holdBack = len;
            break;
          }
        }

        const safeLen = pending.length - holdBack;
        if (safeLen > 0) {
          emitThinking(pending.slice(0, safeLen));
          pending = pending.slice(safeLen);
        }
        return;
      }

      emitContent(pending);
      pending = '';
    }
  };

  return {
    pushContent(chunk: string) {
      if (!chunk) return;
      pending += chunk;
      processPending(false);
    },
    pushNativeThinking(chunk: string) {
      if (!chunk) return;
      emitThinking(chunk);
    },
    flush() {
      processPending(true);
    },
  };
}

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const OPENAI_CLIENT_PROFILES: Record<string, string>[] = [
  {
    'User-Agent': 'claude-cli/2.1.92 (external, sdk-cli)',
    'X-App': 'cli',
    'X-Stainless-Helper-Method': 'stream',
    'X-Stainless-Retry-Count': '0',
    'X-Stainless-Runtime-Version': 'v24.14.0',
    'X-Stainless-Package-Version': '0.80.0',
    'X-Stainless-Runtime': 'node',
    'X-Stainless-Lang': 'js',
    'X-Stainless-Arch': 'arm64',
    'X-Stainless-Os': 'Linux',
    'X-Stainless-Timeout': '600',
  },
  {
    'User-Agent': 'codex_cli_rs/0.101.0 (Mac OS; arm64)',
    Originator: 'codex_cli_rs',
    Version: '0.101.0',
  },
  {
    'User-Agent': 'opencode/1.17.12',
  },
];

function sanitizeApiKey(raw: string): string {
  return raw
    .replace(/[\u200B-\u200D\uFEFF\u2060]/g, '')
    .trim()
    .replace(/^(authorization\s*:\s*)?bearer\s+/i, '')
    .replace(/^x-api-key\s*:\s*/i, '')
    .replace(/^['"`“”‘’]+|['"`“”‘’]+$/g, '')
    .replace(/\s+/g, '')
    .trim();
}

function sanitizeCookieHeader(raw: string): string {
  return raw
    .trim()
    .replace(/^cookie:\s*/i, '')
    .replace(/[\r\n]+/g, '; ')
    .trim();
}

function extractRequestApiKey(req: Request): string {
  const headerKey = sanitizeApiKey(String(req.headers['x-agentrouter-key'] || ''));
  if (headerKey) return headerKey;

  const authHeader = String(req.headers.authorization || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    return sanitizeApiKey(authHeader.slice(7));
  }

  return '';
}

function extractRequestBaseUrl(req: Request): string {
  const headerBase = String(req.headers['x-agentrouter-base-url'] || '').trim();
  if (headerBase) return headerBase;

  const bodyBase = String(req.body?.baseUrl || '').trim();
  if (bodyBase) return bodyBase;

  return '';
}

function extractRequestWafCookie(req: Request): string {
  const headerCookie = sanitizeCookieHeader(String(req.headers['x-agentrouter-cookie'] || ''));
  if (headerCookie) return headerCookie;

  const bodyCookie = sanitizeCookieHeader(String(req.body?.wafCookie || ''));
  if (bodyCookie) return bodyCookie;

  return '';
}

type SharedLinkEffectiveStatus = 'active' | 'revoked' | 'expired' | 'exhausted';

interface StoredKeyShareRecord {
  shareId: string;
  ownerTokenHash: string;
  label: string;
  baseUrl: string;
  apiKey: string;
  wafCookie?: string;
  customModels?: string[];
  status: 'active' | 'revoked';
  createdAt: number;
  expiresAt: number | null;
  maxMessages: number | null;
  usedMessages: number;
  lastUsedAt: number | null;
}

interface PublicShareSummary {
  shareId: string;
  label: string;
  status: 'active' | 'revoked';
  effectiveStatus: SharedLinkEffectiveStatus;
  hostHint: string;
  customModels: string[];
  createdAt: number;
  expiresAt: number | null;
  maxMessages: number | null;
  usedMessages: number;
  lastUsedAt: number | null;
}

const KEY_SHARES_FILE = path.join(VELLUM_DATA_DIR, 'vellum-key-shares-v1.json');
const MAX_STORED_SHARES = 300;
const keySharesById = new Map<string, StoredKeyShareRecord>();
let sharesLoadedFromDisk = false;
let persistSharesTimer: ReturnType<typeof setTimeout> | null = null;
let persistSharesInFlight = false;
let persistSharesPending = false;

function ensureKeySharesLoaded() {
  if (sharesLoadedFromDisk) return;
  sharesLoadedFromDisk = true;
  try {
    if (!fs.existsSync(KEY_SHARES_FILE)) return;
    const raw = fs.readFileSync(KEY_SHARES_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    for (const item of parsed) {
      if (
        !item ||
        typeof item !== 'object' ||
        typeof item.shareId !== 'string' ||
        typeof item.ownerTokenHash !== 'string' ||
        typeof item.apiKey !== 'string' ||
        typeof item.baseUrl !== 'string'
      ) {
        continue;
      }
      keySharesById.set(item.shareId, {
        shareId: item.shareId,
        ownerTokenHash: item.ownerTokenHash,
        label: String(item.label || 'Shared Link'),
        baseUrl: item.baseUrl,
        apiKey: item.apiKey,
        ...(typeof item.wafCookie === 'string' && item.wafCookie ? { wafCookie: item.wafCookie } : {}),
        customModels: Array.isArray(item.customModels)
          ? item.customModels.map((m: unknown) => String(m || '').trim()).filter(Boolean)
          : [],
        status: item.status === 'revoked' ? 'revoked' : 'active',
        createdAt: Number(item.createdAt) || Date.now(),
        expiresAt: typeof item.expiresAt === 'number' ? item.expiresAt : null,
        maxMessages: typeof item.maxMessages === 'number' ? item.maxMessages : null,
        usedMessages: Math.max(0, Number(item.usedMessages) || 0),
        lastUsedAt: typeof item.lastUsedAt === 'number' ? item.lastUsedAt : null,
      });
    }
  } catch {
    // Ignore missing or unreadable temp share store
  }
}

function pruneOldKeyShares() {
  if (keySharesById.size <= MAX_STORED_SHARES) return;
  const sorted = Array.from(keySharesById.values()).sort((a, b) => a.createdAt - b.createdAt);
  for (const item of sorted) {
    if (keySharesById.size <= MAX_STORED_SHARES) break;
    keySharesById.delete(item.shareId);
  }
}

export async function flushKeySharesToDisk() {
  if (persistSharesInFlight) {
    persistSharesPending = true;
    return;
  }
  persistSharesInFlight = true;
  try {
    pruneOldKeyShares();
    const list = Array.from(keySharesById.values());
    const tmpFile = `${KEY_SHARES_FILE}.tmp`;
    await fs.promises.writeFile(tmpFile, JSON.stringify(list), 'utf8');
    await fs.promises.rename(tmpFile, KEY_SHARES_FILE);
  } catch {
    // Ignore transient temp file write errors
  } finally {
    persistSharesInFlight = false;
    if (persistSharesPending) {
      persistSharesPending = false;
      void flushKeySharesToDisk();
    }
  }
}

function schedulePersistKeyShares(immediate = false) {
  if (immediate) {
    if (persistSharesTimer) {
      clearTimeout(persistSharesTimer);
      persistSharesTimer = null;
    }
    void flushKeySharesToDisk();
    return;
  }
  if (persistSharesTimer) return;
  persistSharesTimer = setTimeout(() => {
    persistSharesTimer = null;
    void flushKeySharesToDisk();
  }, 600);
}

function hashOwnerToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

function extractOwnerTokenHash(req: Request): string {
  const raw = String(req.headers['x-vellum-owner-token'] || '').trim();
  if (raw.length < 12) return '';
  return hashOwnerToken(raw);
}

function extractRequestShareId(req: Request): string {
  const fromHeader = String(req.headers['x-vellum-share-id'] || '').trim();
  if (fromHeader) return fromHeader;
  const fromQuery = String(req.query?.shareId || '').trim();
  if (fromQuery) return fromQuery;
  const fromBody = String(req.body?.shareId || '').trim();
  if (fromBody) return fromBody;
  return '';
}

function computeEffectiveShareStatus(rec: StoredKeyShareRecord): SharedLinkEffectiveStatus {
  if (rec.status === 'revoked') return 'revoked';
  if (typeof rec.expiresAt === 'number' && Date.now() >= rec.expiresAt) return 'expired';
  if (typeof rec.maxMessages === 'number' && rec.usedMessages >= rec.maxMessages) {
    return 'exhausted';
  }
  return 'active';
}

function toPublicShareSummary(rec: StoredKeyShareRecord): PublicShareSummary {
  const hostHint =
    getHostname(rec.baseUrl) ||
    rec.baseUrl.replace(/^https?:\/\//i, '').split('/')[0] ||
    'gateway';
  return {
    shareId: rec.shareId,
    label: rec.label,
    status: rec.status,
    effectiveStatus: computeEffectiveShareStatus(rec),
    hostHint,
    customModels: Array.isArray(rec.customModels) ? [...rec.customModels] : [],
    createdAt: rec.createdAt,
    expiresAt: rec.expiresAt,
    maxMessages: rec.maxMessages,
    usedMessages: rec.usedMessages,
    lastUsedAt: rec.lastUsedAt,
  };
}

type ResolvedCredentialsResult =
  | {
      ok: true;
      isShared: boolean;
      apiKey: string;
      baseUrl: string;
      wafCookie: string;
      customModels: string[];
      shareSummary?: PublicShareSummary;
    }
  | {
      ok: false;
      status: number;
      error: string;
      shareSummary?: PublicShareSummary;
    };

function resolveShareCredentialsById(
  shareId: string,
  options: { consumeMessageQuota: boolean; blockWhenExhausted: boolean }
): ResolvedCredentialsResult {
  ensureKeySharesLoaded();
  const rec = keySharesById.get(shareId);
  if (!rec) {
    return {
      ok: false,
      status: 404,
      error: 'This shared link was not found or was removed by its owner.',
    };
  }

  const effectiveStatus = computeEffectiveShareStatus(rec);
  if (effectiveStatus === 'revoked') {
    return {
      ok: false,
      status: 403,
      error: 'This shared link was turned off by its owner.',
      shareSummary: toPublicShareSummary(rec),
    };
  }
  if (effectiveStatus === 'expired') {
    return {
      ok: false,
      status: 403,
      error: 'This shared link has passed its time limit.',
      shareSummary: toPublicShareSummary(rec),
    };
  }
  if (effectiveStatus === 'exhausted' && (options.consumeMessageQuota || options.blockWhenExhausted)) {
    return {
      ok: false,
      status: 429,
      error: 'This shared link has used all of its allowed messages.',
      shareSummary: toPublicShareSummary(rec),
    };
  }

  if (options.consumeMessageQuota) {
    rec.usedMessages += 1;
    rec.lastUsedAt = Date.now();
    schedulePersistKeyShares(true);
  } else {
    rec.lastUsedAt = Date.now();
    schedulePersistKeyShares(false);
  }

  return {
    ok: true,
    isShared: true,
    apiKey: rec.apiKey,
    baseUrl: rec.baseUrl,
    wafCookie: rec.wafCookie || '',
    customModels: rec.customModels || [],
    shareSummary: toPublicShareSummary(rec),
  };
}

function resolveRequestCredentials(
  req: Request,
  options: { consumeMessageQuota: boolean; blockWhenExhausted: boolean }
): ResolvedCredentialsResult {
  const shareId = extractRequestShareId(req);
  if (!shareId) {
    return {
      ok: true,
      isShared: false,
      apiKey: extractRequestApiKey(req),
      baseUrl: extractRequestBaseUrl(req),
      wafCookie: extractRequestWafCookie(req),
      customModels: [],
    };
  }

  return resolveShareCredentialsById(shareId, options);
}

function mergeCustomModelsIntoList(
  synced: SyncedModelItem[],
  customModelIds: string[]
): SyncedModelItem[] {
  if (!customModelIds || customModelIds.length === 0) return synced;
  const seen = new Set(synced.map((m) => m.id));
  const merged = [...synced];
  for (const rawId of customModelIds) {
    const id = rawId.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    merged.push({
      id,
      label: id,
      ownedBy: inferModelOwner(id, ''),
    });
  }
  return merged;
}

const DEFAULT_AGENTROUTER_SHARED_MODELS: SyncedModelItem[] = [
  { id: 'gpt-6.1-sol', label: 'gpt-6.1-sol', ownedBy: 'openai' },
  { id: 'gpt-6-astra', label: 'gpt-6-astra', ownedBy: 'openai' },
  { id: 'gpt-5.4-sol', label: 'gpt-5.4-sol', ownedBy: 'openai' },
  { id: 'gpt-6-sol', label: 'gpt-6-sol', ownedBy: 'openai' },
  { id: 'gpt-5.6-sol', label: 'gpt-5.6-sol', ownedBy: 'openai' },
  { id: 'gpt-5-codex', label: 'gpt-5-codex', ownedBy: 'openai' },
  { id: 'gpt-5', label: 'gpt-5', ownedBy: 'openai' },
  { id: 'gpt-4.1', label: 'gpt-4.1', ownedBy: 'openai' },
  { id: 'gpt-4o', label: 'gpt-4o', ownedBy: 'openai' },
  { id: 'o4-mini', label: 'o4-mini', ownedBy: 'openai' },
];

function getHostname(urlStr: string): string {
  try {
    return new URL(urlStr).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function isAgentRouterMainHost(urlStr: string): boolean {
  const host = getHostname(urlStr);
  return host === 'agentrouter.org' || host === 'www.agentrouter.org';
}

const WAF_COOKIE_NAMES = new Set(['acw_tc', 'acw_sc__v2', 'acw_sc__v3', 'cdn_sec_tc']);

function recordUpstreamCookies(targetUrl: string, res: globalThis.Response): boolean {
  const host = getHostname(targetUrl);
  if (!host) return false;

  const rawCookies: string[] =
    typeof (res.headers as any).getSetCookie === 'function'
      ? (res.headers as any).getSetCookie()
      : res.headers.get('set-cookie')
        ? [res.headers.get('set-cookie')!]
        : [];

  if (rawCookies.length === 0) return false;

  if (!hostCookieJar.has(host)) {
    hostCookieJar.set(host, new Map());
  }
  const jar = hostCookieJar.get(host)!;
  let captured = false;

  for (const line of rawCookies) {
    const firstPair = line.split(';')[0]?.trim();
    if (!firstPair) continue;
    const eqIdx = firstPair.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = firstPair.slice(0, eqIdx).trim();
    const val = firstPair.slice(eqIdx + 1).trim();
    if (name && val && WAF_COOKIE_NAMES.has(name)) {
      jar.set(name, val);
      captured = true;
    }
  }
  return captured;
}

function buildCookieHeaderForUrl(targetUrl: string, userWafCookie: string): string {
  const host = getHostname(targetUrl);
  const merged = new Map<string, string>();

  if (host && hostCookieJar.has(host)) {
    for (const [k, v] of hostCookieJar.get(host)!.entries()) {
      merged.set(k, v);
    }
  }

  if (userWafCookie) {
    for (const part of userWafCookie.split(';')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx > 0) {
        merged.set(trimmed.slice(0, eqIdx).trim(), trimmed.slice(eqIdx + 1).trim());
      }
    }
  }

  if (merged.size === 0) return '';
  return Array.from(merged.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

/**
 * Solves Aliyun WAF dynamic JS `arg1` -> `acw_sc__v2` cookie challenges automatically.
 */
function trySolveAliyunAcwScV2(targetUrl: string, htmlBody: string): boolean {
  const match = htmlBody.match(/arg1\s*=\s*['"]([0-9a-fA-F]{40})['"]/);
  if (!match) return false;

  const arg1 = match[1];
  const posList = [
    15, 35, 29, 24, 33, 16, 1, 38, 10, 9, 19, 31, 40, 27, 22, 23, 25, 13, 6, 11,
    39, 18, 20, 8, 14, 21, 32, 26, 2, 30, 7, 4, 17, 5, 3, 28, 34, 37, 12, 36,
  ];
  const mask = '3000176000856006061501533003690027800375';
  const out: string[] = new Array(posList.length).fill('');

  for (let i = 0; i < arg1.length; i++) {
    const ch = arg1[i];
    for (let j = 0; j < posList.length; j++) {
      if (posList[j] === i + 1) {
        out[j] = ch;
      }
    }
  }

  const unsboxed = out.join('');
  let acwScV2 = '';
  for (let i = 0; i < unsboxed.length && i < mask.length; i += 2) {
    const xorByte =
      parseInt(unsboxed.slice(i, i + 2), 16) ^ parseInt(mask.slice(i, i + 2), 16);
    acwScV2 += xorByte.toString(16).padStart(2, '0');
  }

  const host = getHostname(targetUrl);
  if (!host || !acwScV2) return false;

  if (!hostCookieJar.has(host)) {
    hostCookieJar.set(host, new Map());
  }
  hostCookieJar.get(host)!.set('acw_sc__v2', acwScV2);
  return true;
}

function isHtmlFirewallOrPage(contentType: string, bodySample: string): boolean {
  const ct = contentType.toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/xhtml')) return true;
  const trimmed = bodySample.trimStart().slice(0, 512).toLowerCase();
  return (
    trimmed.startsWith('<!doctype html') ||
    trimmed.startsWith('<html') ||
    trimmed.includes('aliyun_waf') ||
    trimmed.includes('<title>404 not found</title>') ||
    trimmed.includes('<title>just a moment')
  );
}

function normalizeManualBaseUrl(raw: string): {
  v1Urls: string[];
  catalogUrls: string[];
  responsesUrls: string[];
  anthropicMessageUrls: string[];
} {
  let cleaned = raw.trim().replace(/\/+$/, '');
  if (!cleaned) {
    return { v1Urls: [], catalogUrls: [], responsesUrls: [], anthropicMessageUrls: [] };
  }
  if (!/^https?:\/\//i.test(cleaned)) {
    cleaned = `https://${cleaned}`;
  }

  cleaned = cleaned
    .replace(/\/v1\/chat\/completions$/i, '/v1')
    .replace(/\/chat\/completions$/i, '')
    .replace(/\/v1\/responses$/i, '/v1')
    .replace(/\/responses$/i, '')
    .replace(/\/v1\/messages$/i, '/v1')
    .replace(/\/messages$/i, '')
    .replace(/\/v1\/models$/i, '/v1')
    .replace(/\/models$/i, '')
    .replace(/\/api\/pricing(_new)?$/i, '')
    .replace(/\/api\/available_models?$/i, '')
    .replace(/\/+$/, '');

  const pushUnique = (list: string[], url: string) => {
    if (url && !list.includes(url)) list.push(url);
  };

  const v1Urls: string[] = [];
  if (cleaned.endsWith('/v1')) {
    pushUnique(v1Urls, cleaned);
  } else {
    pushUnique(v1Urls, `${cleaned}/v1`);
    try {
      const parsed = new URL(cleaned);
      if (parsed.pathname && parsed.pathname !== '/') {
        pushUnique(v1Urls, cleaned);
      }
    } catch {
      // Ignore malformed URL fallback
    }
  }

  const originRoot = cleaned.replace(/\/v1$/i, '');
  let originHost = '';
  try {
    originHost = new URL(cleaned).origin;
  } catch {
    originHost = originRoot;
  }

  const host = getHostname(cleaned);
  const skipWebCatalog = host === 'co.agentrouter.org' || host === 'api.openai.com';

  const catalogRoots: string[] = [];
  pushUnique(catalogRoots, originRoot);
  pushUnique(catalogRoots, originHost);

  const catalogUrls: string[] = [];
  if (!skipWebCatalog) {
    for (const root of catalogRoots) {
      pushUnique(catalogUrls, `${root}/api/pricing`);
      pushUnique(catalogUrls, `${root}/api/available_models`);
      pushUnique(catalogUrls, `${root}/api/available_model`);
    }
  }

  const responsesUrls: string[] = [];
  for (const base of v1Urls) {
    pushUnique(responsesUrls, `${base}/responses`);
  }

  const anthropicMessageUrls: string[] = [];
  if (originRoot) {
    pushUnique(anthropicMessageUrls, `${originRoot}/v1/messages`);
    pushUnique(anthropicMessageUrls, `${cleaned}/messages`);
  }

  return { v1Urls, catalogUrls, responsesUrls, anthropicMessageUrls };
}

function parseErrorMessage(raw: string, status: number, contentType = '', targetUrl = ''): string {
  if (!raw) return `Server returned HTTP ${status}.`;
  if (isHtmlFirewallOrPage(contentType, raw)) {
    if (status === 404) {
      return 'Endpoint not found (HTTP 404). Check your Base API URL.';
    }
    if (isAgentRouterMainHost(targetUrl)) {
      return 'Temporary firewall check on agentrouter.org. Open agentrouter.org once in a browser tab to clear the slider, wait 30 seconds, then retry.';
    }
    return 'Temporary web firewall check on this domain. Open your Base API site once in a browser tab to clear verification, then retry.';
  }
  try {
    const parsed = JSON.parse(raw);
    const msg =
      parsed?.error?.message ||
      (typeof parsed?.error === 'string' ? parsed.error : '') ||
      parsed?.msg ||
      parsed?.message ||
      parsed?.detail;
    if (msg) return String(msg);
  } catch {
    // Plain text body
  }
  return raw.slice(0, 260);
}

function extractGatewayErrorFromJson(
  payload: unknown
): { status: number; message: string } | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return null;
  }
  const obj = payload as Record<string, any>;

  if (typeof obj.code === 'number' && obj.code !== 200 && obj.code !== 0) {
    const status = obj.code >= 400 && obj.code < 600 ? obj.code : 502;
    const message = String(
      obj.msg || obj.message || obj?.error?.message || `Gateway returned code ${obj.code}.`
    );
    return { status, message };
  }

  if (obj.success === false) {
    const message = String(
      obj.msg || obj.message || obj?.error?.message || 'Gateway rejected the request.'
    );
    return { status: 502, message };
  }

  if (obj.error) {
    const message =
      typeof obj.error === 'string'
        ? obj.error
        : String(obj.error?.message || obj.msg || obj.message || 'Gateway returned an error.');
    return { status: 502, message };
  }

  return null;
}

function inferModelOwner(id: string, rawOwner: string): string {
  const cleanOwner = rawOwner.trim();
  if (cleanOwner && !/^\d+$/.test(cleanOwner) && cleanOwner.toLowerCase() !== 'custom') {
    return cleanOwner;
  }
  if (id.includes('/')) {
    return id.split('/')[0];
  }
  const lower = id.toLowerCase();
  if (
    lower.startsWith('gpt-') ||
    lower.startsWith('chatgpt-') ||
    lower.includes('codex') ||
    lower.includes('-sol') ||
    lower.includes('-astra') ||
    lower.includes('-luna') ||
    lower.includes('-terra') ||
    /^o[134](-|$)/.test(lower)
  ) {
    return 'openai';
  }
  if (lower.startsWith('claude')) return 'anthropic';
  if (lower.startsWith('gemini')) return 'google';
  if (lower.startsWith('deepseek')) return 'deepseek';
  if (lower.startsWith('glm')) return 'zhipu';
  if (lower.startsWith('qwen')) return 'alibaba';
  return cleanOwner || 'openai';
}

function modelPriorityRank(item: SyncedModelItem): number {
  const id = item.id.toLowerCase();
  const owner = item.ownedBy.toLowerCase();
  // Prioritize GPT-6 Sol / Astra and GPT-5.4 Sol families first, followed by other OpenAI models
  if (id.includes('6.1-sol') || id.includes('6.1_sol')) return 0;
  if (id.includes('gpt-6') && (id.includes('astra') || id.includes('sol'))) return 1;
  if (id.includes('gpt-6')) return 2;
  if (id.includes('5.4-sol') || id.includes('-sol') || id.includes('-astra')) return 3;
  if (id.includes('codex') || id.startsWith('gpt-5')) return 4;
  if (id.startsWith('gpt-') || /^o[134](-|$)/.test(id) || owner === 'openai') return 5;
  if (id.startsWith('claude') || owner === 'anthropic') return 9;
  return 7;
}

function extractSyncedModelsFromPayload(payload: unknown): {
  models: SyncedModelItem[];
  gatewayMessage?: string;
} {
  let gatewayMessage: string | undefined;

  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const rootObj = payload as Record<string, any>;
    const rawMsg =
      typeof rootObj.msg === 'string'
        ? rootObj.msg.trim()
        : typeof rootObj.message === 'string'
          ? rootObj.message.trim()
          : '';
    if (rawMsg && !['success', 'ok', 'true', ''].includes(rawMsg.toLowerCase())) {
      gatewayMessage = rawMsg;
    }
  }

  const obj = (payload && typeof payload === 'object' ? payload : {}) as Record<string, any>;
  let rawList: unknown[] = [];

  const reservedKeys = new Set([
    'object',
    'total',
    'page',
    'limit',
    'has_more',
    'code',
    'msg',
    'message',
    'success',
    'status',
    'group_ratio',
    'usable_group',
    'auto_groups',
    'vendors',
    'supported_endpoint',
  ]);

  const appendObjectMapEntries = (mapObj: Record<string, any>) => {
    const entries = Object.entries(mapObj).filter(([k]) => !reservedKeys.has(k));
    for (const [key, val] of entries) {
      if (Array.isArray(val)) {
        for (const sub of val) {
          rawList.push(sub);
        }
      } else if (val && typeof val === 'object') {
        const valObj = val as Record<string, unknown>;
        const existingStrId =
          typeof valObj.id === 'string' && valObj.id.trim() && !/^\d+$/.test(valObj.id.trim())
            ? valObj.id.trim()
            : key;
        rawList.push({ ...valObj, id: existingStrId });
      } else if (typeof val === 'string' && !/^\d+$/.test(key)) {
        rawList.push(key);
      } else if (val === true && !/^\d+$/.test(key)) {
        rawList.push(key);
      }
    }
  };

  if (Array.isArray(payload)) {
    rawList = payload;
  } else if (Array.isArray(obj.data)) {
    rawList = obj.data;
  } else if (Array.isArray(obj.available_models)) {
    rawList = obj.available_models;
  } else if (Array.isArray(obj.availableModels)) {
    rawList = obj.availableModels;
  } else if (Array.isArray(obj.models)) {
    rawList = obj.models;
  } else if (Array.isArray(obj.pricing)) {
    rawList = obj.pricing;
  } else if (Array.isArray(obj.items)) {
    rawList = obj.items;
  } else if (Array.isArray(obj.result)) {
    rawList = obj.result;
  } else if (obj.catalog && typeof obj.catalog === 'object' && Array.isArray(obj.catalog.models)) {
    rawList = obj.catalog.models;
  } else if (obj.pricing && typeof obj.pricing === 'object') {
    appendObjectMapEntries(obj.pricing as Record<string, any>);
  } else if (obj.available_models && typeof obj.available_models === 'object') {
    appendObjectMapEntries(obj.available_models as Record<string, any>);
  } else if (obj.availableModels && typeof obj.availableModels === 'object') {
    appendObjectMapEntries(obj.availableModels as Record<string, any>);
  } else if (obj.data && typeof obj.data === 'object') {
    const nested = obj.data as Record<string, any>;
    if (Array.isArray(nested.data)) {
      rawList = nested.data;
    } else if (Array.isArray(nested.available_models)) {
      rawList = nested.available_models;
    } else if (Array.isArray(nested.availableModels)) {
      rawList = nested.availableModels;
    } else if (Array.isArray(nested.models)) {
      rawList = nested.models;
    } else if (Array.isArray(nested.pricing)) {
      rawList = nested.pricing;
    } else if (Array.isArray(nested.items)) {
      rawList = nested.items;
    } else if (Array.isArray(nested.list)) {
      rawList = nested.list;
    } else {
      appendObjectMapEntries(nested);
    }
  } else if (payload && typeof payload === 'object') {
    appendObjectMapEntries(obj);
  }

  const seen = new Set<string>();
  const syncedModels: SyncedModelItem[] = [];

  for (const entry of rawList) {
    if (typeof entry === 'string') {
      const id = entry.trim();
      if (!id || /^\d+$/.test(id) || seen.has(id)) continue;
      seen.add(id);
      const ownedBy = inferModelOwner(id, '');
      syncedModels.push({ id, label: id, ownedBy });
      continue;
    }

    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, any>;
    const candidateIds = [
      item.model_name,
      item.model_id,
      item.model,
      item.id,
      item.slug,
      item.key,
      item.name,
      item.value,
    ];
    let id = '';
    for (const candidate of candidateIds) {
      if (candidate === undefined || candidate === null) continue;
      const trimmed = String(candidate).trim();
      if (trimmed && !/^\d+$/.test(trimmed)) {
        id = trimmed;
        break;
      }
    }
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const rawOwner = String(
      item.owned_by || item.provider || item.vendor || item.owner_by || ''
    ).trim();
    const ownedBy = inferModelOwner(id, rawOwner);
    const rawLabel = String(
      item.display_name || item.label || item.model_name || item.name || id
    ).trim();
    const label = rawLabel && !/^\d+$/.test(rawLabel) ? rawLabel : id;
    const contextWindow =
      typeof item.contextWindow === 'number'
        ? item.contextWindow
        : typeof item.context_length === 'number'
          ? item.context_length
          : typeof item.max_context_length === 'number'
            ? item.max_context_length
            : typeof item.input_token_limit === 'number'
              ? item.input_token_limit
              : undefined;

    syncedModels.push({
      id,
      label,
      ownedBy,
      ...(contextWindow ? { contextWindow } : {}),
    });
  }

  syncedModels.sort((a, b) => modelPriorityRank(a) - modelPriorityRank(b));

  return { models: syncedModels, gatewayMessage };
}

function getTaskSealKey(): Buffer {
  if (cachedSealKey) return cachedSealKey;
  const envSecret = (process.env.VELLUM_TASK_SEAL_SECRET || '').trim();
  if (envSecret) {
    cachedSealKey = crypto.createHash('sha256').update(envSecret).digest();
    return cachedSealKey;
  }
  try {
    if (fs.existsSync(TASK_SEAL_KEY_FILE)) {
      const hex = fs.readFileSync(TASK_SEAL_KEY_FILE, 'utf8').trim();
      const buf = Buffer.from(hex, 'hex');
      if (buf.length === 32) {
        cachedSealKey = buf;
        return cachedSealKey;
      }
    }
  } catch {
    // Generate fresh runtime seal key below
  }
  const fresh = crypto.randomBytes(32);
  cachedSealKey = fresh;
  try {
    fs.writeFileSync(TASK_SEAL_KEY_FILE, fresh.toString('hex'), {
      encoding: 'utf8',
      mode: 0o600,
    });
  } catch {
    // Ignore temp write errors in read-only runtimes
  }
  return cachedSealKey;
}

function sealTaskCredentials(payload: SealedCredentialPayload): EphemeralKeyEnvelope {
  const key = getTaskSealKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
  };
}

function unsealTaskCredentials(envelope?: EphemeralKeyEnvelope): SealedCredentialPayload | null {
  if (!envelope) return null;
  try {
    const key = getTaskSealKey();
    const iv = Buffer.from(envelope.iv, 'base64');
    const tag = Buffer.from(envelope.tag, 'base64');
    const encrypted = Buffer.from(envelope.ciphertext, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(decrypted) as SealedCredentialPayload;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function scrubTaskEnvelope(record: InternalScheduledTaskRecord) {
  record.envelope = undefined;
  record.task.hasActiveKey = false;
  if (!record.task.keyScrubbedAt) {
    record.task.keyScrubbedAt = Date.now();
  }
}

function toPublicTask(task: InboundAgentTask): InboundAgentTask {
  return {
    ...task,
    history: Array.isArray(task.history) ? task.history.map((h) => ({ ...h })) : [],
  };
}

function pruneWorkspaceTasks(workspaceId: string) {
  const wsRecords = Array.from(tasksById.values())
    .filter((r) => r.task.workspaceId === workspaceId)
    .sort((a, b) => b.task.createdAt - a.task.createdAt);
  if (wsRecords.length <= MAX_TASKS_PER_WORKSPACE) return;
  for (let i = wsRecords.length - 1; i >= 0 && wsRecords.length > MAX_TASKS_PER_WORKSPACE; i -= 1) {
    const candidate = wsRecords[i];
    if (
      candidate.task.status === 'running' ||
      candidate.task.status === 'queued' ||
      candidate.task.status === 'scheduled'
    ) {
      continue;
    }
    tasksById.delete(candidate.task.id);
    wsRecords.splice(i, 1);
  }
}

export async function flushTasksToDisk() {
  if (persistTasksInFlight) {
    persistTasksPending = true;
    return;
  }
  persistTasksInFlight = true;
  try {
    const payload = Array.from(tasksById.values());
    const tmpFile = `${TASKS_FILE}.tmp`;
    await fs.promises.writeFile(tmpFile, JSON.stringify(payload), {
      encoding: 'utf8',
      mode: 0o600,
    });
    await fs.promises.rename(tmpFile, TASKS_FILE);
  } catch {
    // Ignore transient temp store write failures
  } finally {
    persistTasksInFlight = false;
    if (persistTasksPending) {
      persistTasksPending = false;
      void flushTasksToDisk();
    }
  }
}

function schedulePersistTasks(immediate = false) {
  if (immediate) {
    if (persistTasksTimer) {
      clearTimeout(persistTasksTimer);
      persistTasksTimer = null;
    }
    void flushTasksToDisk();
    return;
  }
  if (persistTasksTimer) return;
  persistTasksTimer = setTimeout(() => {
    persistTasksTimer = null;
    void flushTasksToDisk();
  }, 650);
}

function ensureTasksLoaded() {
  if (tasksLoadedFromDisk) return;
  tasksLoadedFromDisk = true;
  try {
    if (!fs.existsSync(TASKS_FILE)) return;
    const raw = fs.readFileSync(TASKS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    const now = Date.now();
    for (const item of parsed) {
      if (!item || typeof item !== 'object' || !item.task || typeof item.task.id !== 'string') {
        continue;
      }
      const rec = item as InternalScheduledTaskRecord;
      const t = rec.task;
      t.mode = t.mode || 'immediate';
      t.runCount = Number(t.runCount) || 0;
      t.hasActiveKey = Boolean(rec.envelope);
      if (t.status === 'running') {
        if (t.mode === 'recurring' && rec.envelope) {
          t.status = 'scheduled';
          t.nextRunAt = now + 4000;
        } else if (t.mode === 'queued' && rec.envelope) {
          t.status = 'queued';
        } else {
          t.status = 'failed';
          t.error = 'Interrupted when server restarted — run again to continue.';
          scrubTaskEnvelope(rec);
        }
      } else if (
        t.status === 'done' ||
        t.status === 'failed' ||
        t.status === 'paused' ||
        t.status === 'cancelled' ||
        t.status === 'pending'
      ) {
        if (rec.envelope) {
          scrubTaskEnvelope(rec);
        }
      } else if ((t.status === 'queued' || t.status === 'scheduled') && !rec.envelope) {
        t.status = 'paused';
        t.hasActiveKey = false;
        t.error = t.error || 'Temporary key expired after restart — resume to attach key.';
      }
      tasksById.set(t.id, rec);
    }
  } catch {
    // Ignore corrupt or missing task cache
  }
}

function getWorkspaceTasks(workspaceId: string): InboundAgentTask[] {
  ensureTasksLoaded();
  return Array.from(tasksById.values())
    .filter((r) => r.task.workspaceId === workspaceId)
    .sort((a, b) => b.task.createdAt - a.task.createdAt)
    .map((r) => toPublicTask(r.task));
}

function broadcastInboxEvent(workspaceId: string, event: string, payload: unknown) {
  const clients = inboxClientsByWorkspace.get(workspaceId);
  if (!clients || clients.size === 0) return;

  const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of clients) {
    try {
      client.write(frame);
    } catch {
      clients.delete(client);
    }
  }
}

function isFatalAuthFailureMessage(msg: string): boolean {
  return /invalid api key|incorrect api key|invalid token|unauthorized|authentication|401|无效的令牌|未提供令牌/i.test(
    msg
  );
}

async function executeScheduledTaskRecord(
  record: InternalScheduledTaskRecord,
  options?: { overrideCreds?: ResolvedCredentialsResult; manualRunNow?: boolean }
): Promise<void> {
  const { task } = record;
  const workspaceId = task.workspaceId;
  if (task.status === 'running') return;

  let resolvedCreds: ResolvedCredentialsResult | null = options?.overrideCreds || null;
  if (!resolvedCreds) {
    const unsealed = unsealTaskCredentials(record.envelope);
    if (!unsealed) {
      task.status = task.mode === 'recurring' ? 'paused' : 'failed';
      task.nextRunAt = null;
      task.error = 'Temporary task key is missing or expired. Resume with an active key.';
      scrubTaskEnvelope(record);
      schedulePersistTasks(true);
      broadcastInboxEvent(workspaceId, 'task_updated', toPublicTask(task));
      return;
    }

    if (unsealed.isShared) {
      if (!unsealed.shareId) {
        task.status = 'failed';
        task.nextRunAt = null;
        task.error = 'Missing shared pass reference.';
        scrubTaskEnvelope(record);
        schedulePersistTasks(true);
        broadcastInboxEvent(workspaceId, 'task_updated', toPublicTask(task));
        return;
      }
      resolvedCreds = resolveShareCredentialsById(unsealed.shareId, {
        consumeMessageQuota: true,
        blockWhenExhausted: true,
      });
    } else {
      resolvedCreds = {
        ok: true,
        isShared: false,
        apiKey: String(unsealed.apiKey || ''),
        baseUrl: String(unsealed.baseUrl || ''),
        wafCookie: String(unsealed.wafCookie || ''),
        customModels: [],
      };
    }
  }

  if (!resolvedCreds.ok) {
    task.status = task.mode === 'recurring' ? 'paused' : 'failed';
    task.nextRunAt = null;
    task.error = resolvedCreds.error;
    scrubTaskEnvelope(record);
    schedulePersistTasks(true);
    broadcastInboxEvent(workspaceId, 'task_updated', toPublicTask(task));
    return;
  }

  const { apiKey, baseUrl, wafCookie } = resolvedCreds;
  if (!apiKey || !baseUrl) {
    task.status = task.mode === 'recurring' ? 'paused' : 'failed';
    task.nextRunAt = null;
    task.error = 'Provide a valid Base API URL and API key before running this task.';
    scrubTaskEnvelope(record);
    schedulePersistTasks(true);
    broadcastInboxEvent(workspaceId, 'task_updated', toPublicTask(task));
    return;
  }

  const runStartedAt = Date.now();
  const controller = new AbortController();
  activeTaskAborts.set(task.id, controller);

  task.status = 'running';
  task.output = '';
  task.thinking = '';
  task.error = undefined;
  schedulePersistTasks(true);
  broadcastInboxEvent(workspaceId, 'task_updated', toPublicTask(task));

  const splitter = createServerThinkSplitter({
    onContent: (chunk) => {
      task.output = (task.output || '') + chunk;
      broadcastInboxEvent(workspaceId, 'task_delta', {
        id: task.id,
        contentDelta: chunk,
      });
    },
    onThinking: (chunk) => {
      task.thinking = (task.thinking || '') + chunk;
      broadcastInboxEvent(workspaceId, 'task_delta', {
        id: task.id,
        thinkingDelta: chunk,
      });
    },
  });

  try {
    const { response: upstream, protocol } = await openUpstreamStream({
      apiKey,
      baseUrl,
      wafCookie,
      model: task.model,
      messages: [{ role: 'user', content: task.prompt }],
      systemPrompt: task.systemPrompt,
      reasoningEffort: 'low',
      signal: controller.signal,
    });

    await consumeAgentRouterStream(upstream, protocol, {
      onContent: (chunk) => {
        splitter.pushContent(chunk);
      },
      onThinking: (chunk) => {
        splitter.pushNativeThinking(chunk);
      },
    });

    splitter.flush();

    const finishedAt = Date.now();
    task.runCount = (task.runCount || 0) + 1;
    task.lastRunAt = finishedAt;
    record.consecutiveAuthErrors = 0;

    const historyEntry: BackgroundTaskRunEntry = {
      id: `run_${finishedAt}_${Math.random().toString(36).slice(2, 6)}`,
      runAt: runStartedAt,
      finishedAt,
      status: 'done',
      output: (task.output || '').slice(0, 4000),
    };
    task.history = [historyEntry, ...(task.history || [])].slice(0, 12);

    if (controller.signal.aborted || !tasksById.has(task.id)) {
      scrubTaskEnvelope(record);
      schedulePersistTasks(true);
      return;
    }

    const hitRunLimit =
      typeof task.maxRuns === 'number' && task.maxRuns > 0 && task.runCount >= task.maxRuns;

    if (task.mode === 'recurring' && !hitRunLimit && Boolean(record.envelope)) {
      const intervalMs = Math.max(1, Number(task.intervalMinutes) || 60) * 60_000;
      task.status = 'scheduled';
      task.nextRunAt = finishedAt + intervalMs;
      task.hasActiveKey = true;
    } else {
      task.status = 'done';
      task.nextRunAt = null;
      scrubTaskEnvelope(record);
    }

    schedulePersistTasks(true);
    broadcastInboxEvent(workspaceId, 'task_updated', toPublicTask(task));
  } catch (err: unknown) {
    splitter.flush();
    const finishedAt = Date.now();
    const message = err instanceof Error ? err.message : 'Failed to run scheduled task.';

    if (controller.signal.aborted) {
      if (task.status === 'running') {
        task.status = 'paused';
      }
      task.nextRunAt = null;
      scrubTaskEnvelope(record);
      schedulePersistTasks(true);
      broadcastInboxEvent(workspaceId, 'task_updated', toPublicTask(task));
      return;
    }

    task.lastRunAt = finishedAt;
    task.error = message;
    const historyEntry: BackgroundTaskRunEntry = {
      id: `run_${finishedAt}_${Math.random().toString(36).slice(2, 6)}`,
      runAt: runStartedAt,
      finishedAt,
      status: 'failed',
      error: message,
    };
    task.history = [historyEntry, ...(task.history || [])].slice(0, 12);

    if (task.mode === 'recurring' && Boolean(record.envelope) && !options?.manualRunNow) {
      const isAuthErr = isFatalAuthFailureMessage(message);
      record.consecutiveAuthErrors = (record.consecutiveAuthErrors || 0) + (isAuthErr ? 2 : 1);
      const hitRunLimit =
        typeof task.maxRuns === 'number' && task.maxRuns > 0 && task.runCount >= task.maxRuns;

      if (isAuthErr || record.consecutiveAuthErrors >= 3 || hitRunLimit) {
        task.status = 'paused';
        task.nextRunAt = null;
        scrubTaskEnvelope(record);
      } else {
        const intervalMs = Math.max(1, Number(task.intervalMinutes) || 60) * 60_000;
        task.status = 'scheduled';
        task.nextRunAt = finishedAt + intervalMs;
      }
    } else {
      task.status = 'failed';
      task.nextRunAt = null;
      scrubTaskEnvelope(record);
    }

    schedulePersistTasks(true);
    broadcastInboxEvent(workspaceId, 'task_updated', toPublicTask(task));
  } finally {
    if (activeTaskAborts.get(task.id) === controller) {
      activeTaskAborts.delete(task.id);
    }
  }
}

async function tickScheduledTasks(options?: { waitUntilDone?: boolean }): Promise<number> {
  ensureTasksLoaded();
  const now = Date.now();
  lastSchedulerTickAt = now;

  const runningQueuedWorkspaces = new Set<string>();
  const queuedCandidatesByWs = new Map<string, InternalScheduledTaskRecord[]>();
  const dueScheduled: InternalScheduledTaskRecord[] = [];

  for (const record of tasksById.values()) {
    const t = record.task;
    if (t.status === 'running' && t.mode === 'queued') {
      runningQueuedWorkspaces.add(t.workspaceId);
    } else if (t.status === 'queued') {
      const list = queuedCandidatesByWs.get(t.workspaceId) || [];
      list.push(record);
      queuedCandidatesByWs.set(t.workspaceId, list);
    } else if (t.status === 'scheduled' && typeof t.nextRunAt === 'number' && t.nextRunAt <= now) {
      dueScheduled.push(record);
    }
  }

  const triggeredPromises: Promise<void>[] = [];

  for (const [wsId, list] of queuedCandidatesByWs.entries()) {
    if (runningQueuedWorkspaces.has(wsId) || list.length === 0) continue;
    list.sort((a, b) => a.task.createdAt - b.task.createdAt);
    const nextQueued = list[0];
    const runPromise = executeScheduledTaskRecord(nextQueued);
    registerRuntimeWaitUntil(runPromise);
    triggeredPromises.push(runPromise);
  }

  for (const dueRecord of dueScheduled) {
    const runPromise = executeScheduledTaskRecord(dueRecord);
    registerRuntimeWaitUntil(runPromise);
    triggeredPromises.push(runPromise);
  }

  if (options?.waitUntilDone && triggeredPromises.length > 0) {
    await Promise.allSettled(triggeredPromises);
  }

  return triggeredPromises.length;
}

export function startTaskScheduler() {
  ensureTasksLoaded();
  if (schedulerIntervalStarted || process.env.VERCEL) return;
  schedulerIntervalStarted = true;
  const timer = setInterval(() => {
    void tickScheduledTasks();
  }, 2000);
  timer.unref?.();
}

function buildWorkerHealthSnapshot() {
  ensureTasksLoaded();
  ensureChatRunsLoaded();
  const isVercel = Boolean(process.env.VERCEL);
  const isStandalone = process.env.VELLUM_WORKER_MODE === 'standalone';
  const runtimeMode: 'standalone-worker' | 'persistent-node' | 'serverless' = isStandalone
    ? 'standalone-worker'
    : isVercel
      ? 'serverless'
      : 'persistent-node';

  let activeTasksCount = 0;
  let scheduledTasksCount = 0;
  let activeKeyCount = 0;

  for (const rec of tasksById.values()) {
    if (rec.task.status === 'running') activeTasksCount += 1;
    if (rec.task.status === 'queued' || rec.task.status === 'scheduled') {
      scheduledTasksCount += 1;
    }
    if (rec.task.hasActiveKey) activeKeyCount += 1;
  }

  for (const runEntry of chatRunsById.values()) {
    if (runEntry.record.status === 'running') {
      activeTasksCount += 1;
    }
  }

  return {
    ok: true,
    runtimeMode,
    isAlwaysOnWorker: !isVercel,
    schedulerActive: schedulerIntervalStarted,
    uptimeSeconds: Math.max(0, Math.floor((Date.now() - workerStartedAt) / 1000)),
    startedAt: workerStartedAt,
    lastTickAt: lastSchedulerTickAt,
    storageDurable: VELLUM_DATA_DIR_CONFIGURED,
    dataDirConfigured: VELLUM_DATA_DIR_CONFIGURED,
    activeTasksCount,
    scheduledTasksCount,
    activeKeyCount,
    workerAuthRequired: Boolean((process.env.VELLUM_WORKER_TOKEN || '').trim()),
  };
}

function isReasoningStyleModel(model: string): boolean {
  return /codex|gpt-[56]|\bsol\b|-sol\b|_sol\b|\bastra\b|-astra\b|_astra\b|\bluna\b|-luna\b|\bterra\b|-terra\b|^o[134]\b|\/o[134]\b|-o[134]\b|deepseek.*r1|reasoner|gemini-2\.5|gemini-[34]|qwq|qwen3|claude-(?:3[.-]7|sonnet-4|opus-4|4)|grok-[34]|kimi|thinking/i.test(
    model
  );
}

function shouldPreferResponsesEndpoint(model: string): boolean {
  return /codex|astra|gpt-6/i.test(model);
}

function isEndpointMismatchError(status: number, message: string): boolean {
  if (status === 401 || status === 402 || status === 429) {
    return false;
  }
  if (
    /responses|v1\/responses|chat\/completions|endpoint|messages|v1\/messages|wire_api|channel|无可用渠道|不支持|请改用|not supported|does not support|only supported|unsupported|please use/i.test(
      message
    )
  ) {
    return true;
  }
  if (status === 403) {
    return false;
  }
  if (status === 404 || status === 405 || status >= 500) return true;
  return false;
}

function isReasoningParamRejectedError(status: number, message: string): boolean {
  if (status !== 400 && status !== 422) return false;
  return /reasoning_effort|reasoning\.effort|\breasoning\b|unknown parameter|unrecognized request argument|extra_forbidden|additional properties/i.test(
    message
  );
}

async function fetchWithWafHandling(
  url: string,
  init: RequestInit,
  userWafCookie: string
): Promise<globalThis.Response> {
  const host = getHostname(url);

  const baseHeaders: Record<string, string> = {
    ...(init.headers as Record<string, string>),
  };
  const cookieHeader = buildCookieHeaderForUrl(url, userWafCookie);
  if (cookieHeader) {
    baseHeaders.Cookie = cookieHeader;
  }

  const firstRes = await fetch(url, {
    ...init,
    headers: baseHeaders,
  });
  recordUpstreamCookies(url, firstRes);

  const ct = firstRes.headers.get('content-type') || '';
  if (ct.toLowerCase().includes('text/html')) {
    const htmlText = await firstRes.text().catch(() => '');
    const solved = trySolveAliyunAcwScV2(url, htmlText);

    if (solved) {
      const retryCookie = buildCookieHeaderForUrl(url, userWafCookie);
      const retryRes = await fetch(url, {
        ...init,
        headers: {
          ...baseHeaders,
          ...(retryCookie ? { Cookie: retryCookie } : {}),
        },
      });
      recordUpstreamCookies(url, retryRes);
      return retryRes;
    }

    if (host && firstRes.status !== 404 && !userWafCookie) {
      hostSliderWafUntil.set(host, Date.now() + 60_000);
    }

    return new Response(htmlText, {
      status: firstRes.status,
      headers: firstRes.headers,
    });
  }

  return firstRes;
}

async function openUpstreamStream(params: {
  apiKey: string;
  baseUrl: string;
  wafCookie?: string;
  model: string;
  messages: ChatMessagePayload[];
  systemPrompt?: string;
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: 'low' | 'medium';
  signal: AbortSignal;
}): Promise<{ response: globalThis.Response; protocol: WireProtocol }> {
  const {
    apiKey,
    baseUrl,
    wafCookie = '',
    model,
    messages,
    systemPrompt,
    temperature,
    maxTokens,
    reasoningEffort,
    signal,
  } = params;

  const { v1Urls, responsesUrls, anthropicMessageUrls } = normalizeManualBaseUrl(baseUrl);
  if (v1Urls.length === 0) {
    throw new Error('Enter your Base API URL first.');
  }

  const reasoningModel = isReasoningStyleModel(model);
  const preferResponsesFirst = shouldPreferResponsesEndpoint(model);
  const routeKey = `${v1Urls[0]}::${model}`;

  const openAiMessages: ChatMessagePayload[] = [];
  if (systemPrompt && systemPrompt.trim()) {
    openAiMessages.push({ role: 'system', content: systemPrompt.trim() });
  }
  for (const m of messages) {
    if (m.role === 'system' || m.role === 'user' || m.role === 'assistant') {
      openAiMessages.push({ role: m.role, content: String(m.content || '') });
    }
  }

  const responsesInput = messages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => ({
      type: 'message',
      role: m.role,
      content: [
        {
          type: m.role === 'assistant' ? 'output_text' : 'input_text',
          text: String(m.content || ''),
        },
      ],
    }));

  let lastError = 'Unable to connect to the Base API URL.';
  let lastStatus = 502;
  let hitFirewall = false;

  const primaryHost = getHostname(v1Urls[0]);
  const mainHostCoolingDown =
    !wafCookie &&
    Boolean(primaryHost) &&
    (hostSliderWafUntil.get(primaryHost) || 0) > Date.now();

  const sendChatCompletionAt = async (
    chatUrl: string,
    profileIdx: number
  ): Promise<globalThis.Response | null> => {
    const canSendEffort =
      reasoningModel && !unsupportedServerReasoningCache.has(routeKey);

    const postOnce = (includeEffort: boolean) =>
      fetchWithWafHandling(
        chatUrl,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
            Authorization: `Bearer ${apiKey}`,
            ...OPENAI_CLIENT_PROFILES[profileIdx],
          },
          body: JSON.stringify({
            model,
            messages: openAiMessages,
            stream: true,
            ...(includeEffort ? { reasoning_effort: 'low' } : {}),
            ...(typeof temperature === 'number' && !reasoningModel ? { temperature } : {}),
            ...(typeof maxTokens === 'number'
              ? reasoningModel
                ? { max_completion_tokens: maxTokens }
                : { max_tokens: maxTokens }
              : {}),
          }),
          signal,
        },
        wafCookie
      );

    let res = await postOnce(canSendEffort);
    let contentType = res.headers.get('content-type') || '';

    if (res.ok && res.body && !isHtmlFirewallOrPage(contentType, '')) {
      return res;
    }

    let errText = await res.text().catch(() => '');
    lastStatus = res.status || 502;
    lastError = parseErrorMessage(errText, res.status, contentType, chatUrl);

    if (isHtmlFirewallOrPage(contentType, errText)) {
      hitFirewall = true;
      return null;
    }

    if (canSendEffort && isReasoningParamRejectedError(res.status, lastError)) {
      unsupportedServerReasoningCache.add(routeKey);
      res = await postOnce(false);
      contentType = res.headers.get('content-type') || '';
      if (res.ok && res.body && !isHtmlFirewallOrPage(contentType, '')) {
        return res;
      }
      errText = await res.text().catch(() => '');
      lastStatus = res.status || 502;
      lastError = parseErrorMessage(errText, res.status, contentType, chatUrl);
    }

    return null;
  };

  const sendResponsesAt = async (
    respUrl: string,
    profileIdx: number
  ): Promise<globalThis.Response | null> => {
    const canSendReasoning =
      reasoningModel && !unsupportedServerReasoningCache.has(routeKey);
    const initialMode: 'full' | 'effort_only' | 'none' = !canSendReasoning
      ? 'none'
      : unsupportedServerReasoningSummaryCache.has(routeKey)
        ? 'effort_only'
        : 'full';

    const postOnce = (mode: 'full' | 'effort_only' | 'none') =>
      fetchWithWafHandling(
        respUrl,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
            Authorization: `Bearer ${apiKey}`,
            ...OPENAI_CLIENT_PROFILES[profileIdx],
          },
          body: JSON.stringify({
            model,
            ...(systemPrompt && systemPrompt.trim() ? { instructions: systemPrompt.trim() } : {}),
            input: responsesInput,
            stream: true,
            ...(mode === 'full'
              ? {
                  reasoning: {
                    effort: 'low',
                    summary: 'auto',
                  },
                }
              : mode === 'effort_only'
                ? {
                    reasoning: {
                      effort: 'low',
                    },
                  }
                : {}),
            ...(typeof temperature === 'number' && !reasoningModel ? { temperature } : {}),
            ...(typeof maxTokens === 'number' ? { max_output_tokens: maxTokens } : {}),
          }),
          signal,
        },
        wafCookie
      );

    let res = await postOnce(initialMode);
    let contentType = res.headers.get('content-type') || '';

    if (res.ok && res.body && !isHtmlFirewallOrPage(contentType, '')) {
      return res;
    }

    let errText = await res.text().catch(() => '');
    if (isHtmlFirewallOrPage(contentType, errText)) {
      hitFirewall = true;
      lastError = parseErrorMessage(errText, res.status, contentType, respUrl);
      return null;
    }

    let msg = parseErrorMessage(errText, res.status, contentType, respUrl);
    const rejectedReasoning =
      canSendReasoning &&
      (isReasoningParamRejectedError(res.status, msg) ||
        ((res.status === 400 || res.status === 422) && /summary|reasoning|effort/i.test(msg)));

    if (rejectedReasoning && initialMode === 'full') {
      // First try keeping reasoning.effort = 'low' while dropping summary: 'auto'
      unsupportedServerReasoningSummaryCache.add(routeKey);
      res = await postOnce('effort_only');
      contentType = res.headers.get('content-type') || '';
      if (res.ok && res.body && !isHtmlFirewallOrPage(contentType, '')) {
        return res;
      }
      errText = await res.text().catch(() => '');
      if (isHtmlFirewallOrPage(contentType, errText)) {
        hitFirewall = true;
        lastError = parseErrorMessage(errText, res.status, contentType, respUrl);
        return null;
      }
      msg = parseErrorMessage(errText, res.status, contentType, respUrl);
    }

    if (
      canSendReasoning &&
      (isReasoningParamRejectedError(res.status, msg) ||
        ((res.status === 400 || res.status === 422) && /summary|reasoning|effort/i.test(msg)))
    ) {
      unsupportedServerReasoningCache.add(routeKey);
      res = await postOnce('none');
      contentType = res.headers.get('content-type') || '';
      if (res.ok && res.body && !isHtmlFirewallOrPage(contentType, '')) {
        return res;
      }
      errText = await res.text().catch(() => '');
    }

    lastStatus = res.status || 502;
    if (errText) {
      lastError = parseErrorMessage(errText, res.status, contentType, respUrl);
    }
    return null;
  };

  // Fast path: reuse cached winning endpoint + protocol + profileIdx immediately
  const cached = upstreamRouteCache.get(routeKey);
  if (cached) {
    try {
      if (cached.protocol === 'openai-chat') {
        const fastRes = await sendChatCompletionAt(cached.endpointUrl, cached.profileIdx);
        if (fastRes) return { response: fastRes, protocol: 'openai-chat' };
      } else if (cached.protocol === 'openai-responses') {
        const fastRes = await sendResponsesAt(cached.endpointUrl, cached.profileIdx);
        if (fastRes) return { response: fastRes, protocol: 'openai-responses' };
      }
    } catch (err: unknown) {
      if (signal.aborted) throw err;
    }
    upstreamRouteCache.delete(routeKey);
    hitFirewall = false;
  }

  const tryOpenAiChatCompletions = async (): Promise<{
    response: globalThis.Response;
    endpointUrl: string;
    profileIdx: number;
  } | null> => {
    for (const candidateBase of v1Urls) {
      const chatUrl = `${candidateBase}/chat/completions`;
      for (let pIdx = 0; pIdx < OPENAI_CLIENT_PROFILES.length; pIdx++) {
        try {
          const res = await sendChatCompletionAt(chatUrl, pIdx);
          if (res) return { response: res, endpointUrl: chatUrl, profileIdx: pIdx };
          if (hitFirewall) return null;
          if ((lastStatus === 401 || lastStatus === 403) && pIdx < OPENAI_CLIENT_PROFILES.length - 1) {
            continue;
          }
          break;
        } catch (err: unknown) {
          if (signal.aborted) throw err;
          lastError = err instanceof Error ? err.message : 'Network error reaching Base API URL.';
          break;
        }
      }
    }
    return null;
  };

  const tryOpenAiResponses = async (): Promise<{
    response: globalThis.Response;
    endpointUrl: string;
    profileIdx: number;
  } | null> => {
    for (const respUrl of responsesUrls) {
      for (let pIdx = 0; pIdx < OPENAI_CLIENT_PROFILES.length; pIdx++) {
        try {
          const res = await sendResponsesAt(respUrl, pIdx);
          if (res) return { response: res, endpointUrl: respUrl, profileIdx: pIdx };
          if (hitFirewall) return null;
          if ((lastStatus === 401 || lastStatus === 403) && pIdx < OPENAI_CLIENT_PROFILES.length - 1) {
            continue;
          }
          break;
        } catch (err: unknown) {
          if (signal.aborted) throw err;
          break;
        }
      }
    }
    return null;
  };

  if (!mainHostCoolingDown) {
    if (preferResponsesFirst) {
      const rHit = await tryOpenAiResponses();
      if (rHit) {
        upstreamRouteCache.set(routeKey, {
          protocol: 'openai-responses',
          endpointUrl: rHit.endpointUrl,
          profileIdx: rHit.profileIdx,
        });
        return { response: rHit.response, protocol: 'openai-responses' };
      }
      if (!hitFirewall && isEndpointMismatchError(lastStatus, lastError)) {
        const cHit = await tryOpenAiChatCompletions();
        if (cHit) {
          upstreamRouteCache.set(routeKey, {
            protocol: 'openai-chat',
            endpointUrl: cHit.endpointUrl,
            profileIdx: cHit.profileIdx,
          });
          return { response: cHit.response, protocol: 'openai-chat' };
        }
      }
    } else {
      const cHit = await tryOpenAiChatCompletions();
      if (cHit) {
        upstreamRouteCache.set(routeKey, {
          protocol: 'openai-chat',
          endpointUrl: cHit.endpointUrl,
          profileIdx: cHit.profileIdx,
        });
        return { response: cHit.response, protocol: 'openai-chat' };
      }
      if (!hitFirewall && isEndpointMismatchError(lastStatus, lastError)) {
        const rHit = await tryOpenAiResponses();
        if (rHit) {
          upstreamRouteCache.set(routeKey, {
            protocol: 'openai-responses',
            endpointUrl: rHit.endpointUrl,
            profileIdx: rHit.profileIdx,
          });
          return { response: rHit.response, protocol: 'openai-responses' };
        }
      }
    }

    if (
      !hitFirewall &&
      (/claude/i.test(model) ||
        (isAgentRouterMainHost(baseUrl) && isEndpointMismatchError(lastStatus, lastError)))
    ) {
      const anthropicMessages = messages
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .map((m) => ({ role: m.role, content: String(m.content || '') }));

      for (const msgUrl of anthropicMessageUrls) {
        try {
          const res = await fetchWithWafHandling(
            msgUrl,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Accept: 'text/event-stream',
                'x-api-key': apiKey,
                Authorization: `Bearer ${apiKey}`,
                'anthropic-version': '2023-06-01',
                'anthropic-dangerous-direct-browser-access': 'true',
                ...OPENAI_CLIENT_PROFILES[0],
              },
              body: JSON.stringify({
                model,
                max_tokens: typeof maxTokens === 'number' ? maxTokens : 4096,
                ...(systemPrompt && systemPrompt.trim() ? { system: systemPrompt.trim() } : {}),
                ...(typeof temperature === 'number' && !reasoningModel ? { temperature } : {}),
                messages: anthropicMessages,
                stream: true,
              }),
              signal,
            },
            wafCookie
          );

          const contentType = res.headers.get('content-type') || '';
          if (res.ok && res.body && !isHtmlFirewallOrPage(contentType, '')) {
            return { response: res, protocol: 'anthropic' };
          }
        } catch (err: unknown) {
          if (signal.aborted) throw err;
        }
      }
    }
  } else {
    lastError = parseErrorMessage(
      '<!doctype html><html>aliyun_waf</html>',
      405,
      'text/html',
      v1Urls[0]
    );
  }

  // Only probe co.agentrouter.org when agentrouter.org hit datacenter WAF or returned 401,
  // and ALWAYS restore the original agentrouter.org error if co.agentrouter.org rejects the key!
  if (isAgentRouterMainHost(baseUrl) && (hitFirewall || mainHostCoolingDown || lastStatus === 401)) {
    const savedError = lastError;
    const savedStatus = lastStatus;
    const savedFirewall = hitFirewall;

    try {
      const coEndpoints: Array<{ protocol: 'openai-responses' | 'openai-chat'; url: string }> =
        preferResponsesFirst
          ? [
              { protocol: 'openai-responses', url: 'https://co.agentrouter.org/v1/responses' },
              { protocol: 'openai-chat', url: 'https://co.agentrouter.org/v1/chat/completions' },
            ]
          : [
              { protocol: 'openai-chat', url: 'https://co.agentrouter.org/v1/chat/completions' },
              { protocol: 'openai-responses', url: 'https://co.agentrouter.org/v1/responses' },
            ];

      for (const candidate of coEndpoints) {
        if (candidate.protocol === 'openai-responses') {
          const coResp = await sendResponsesAt(candidate.url, 0);
          if (coResp) {
            upstreamRouteCache.set(routeKey, {
              protocol: 'openai-responses',
              endpointUrl: candidate.url,
              profileIdx: 0,
            });
            return { response: coResp, protocol: 'openai-responses' };
          }
        } else {
          const coRes = await sendChatCompletionAt(candidate.url, 0);
          if (coRes) {
            upstreamRouteCache.set(routeKey, {
              protocol: 'openai-chat',
              endpointUrl: candidate.url,
              profileIdx: 0,
            });
            return { response: coRes, protocol: 'openai-chat' };
          }
        }
        if (
          lastStatus === 401 ||
          (lastStatus === 403 && !isEndpointMismatchError(lastStatus, lastError))
        ) {
          break;
        }
      }
    } catch (err: unknown) {
      if (signal.aborted) throw err;
    }

    lastError = savedError;
    lastStatus = savedStatus;
    hitFirewall = savedFirewall;
  }

  throw new Error(lastError);
}

function extractTextFromResponsesOutputArray(
  outputArr: unknown[],
  callbacks: { onContent: (chunk: string) => void; onThinking: (chunk: string) => void }
): boolean {
  let emitted = false;
  for (const rawItem of outputArr) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const item = rawItem as Record<string, any>;
    if (item.type === 'message' && Array.isArray(item.content)) {
      for (const block of item.content) {
        if (
          (block?.type === 'output_text' || block?.type === 'text') &&
          typeof block.text === 'string' &&
          block.text
        ) {
          callbacks.onContent(block.text);
          emitted = true;
        }
      }
    } else if (item.type === 'reasoning' && Array.isArray(item.summary)) {
      for (const s of item.summary) {
        if (typeof s?.text === 'string' && s.text) {
          callbacks.onThinking(s.text);
        }
      }
    }
  }
  return emitted;
}

function extractStreamDeltaString(val: unknown): string {
  if (typeof val === 'string') return val;
  if (Array.isArray(val)) {
    let out = '';
    for (const part of val) {
      if (typeof part === 'string') {
        out += part;
      } else if (part && typeof part === 'object') {
        const obj = part as Record<string, any>;
        if (typeof obj.text === 'string') out += obj.text;
        else if (typeof obj.value === 'string') out += obj.value;
        else if (typeof obj.content === 'string') out += obj.content;
      }
    }
    return out;
  }
  if (val && typeof val === 'object') {
    const obj = val as Record<string, any>;
    if (typeof obj.text === 'string') return obj.text;
    if (typeof obj.value === 'string') return obj.value;
    if (typeof obj.content === 'string') return obj.content;
  }
  return '';
}

async function consumeAgentRouterStream(
  upstream: globalThis.Response,
  protocol: WireProtocol,
  callbacks: {
    onContent: (chunk: string) => void;
    onThinking: (chunk: string) => void;
  }
) {
  const contentType = (upstream.headers.get('content-type') || '').toLowerCase();

  if (contentType.includes('application/json')) {
    const json = (await upstream.json()) as Record<string, any>;
    const gwErr = extractGatewayErrorFromJson(json);
    if (gwErr) {
      throw new Error(gwErr.message);
    }

    if (typeof json?.output_text === 'string' && json.output_text) {
      callbacks.onContent(json.output_text);
      return;
    }

    const respOutput = Array.isArray(json?.output)
      ? json.output
      : Array.isArray(json?.response?.output)
        ? json.response.output
        : null;
    if (respOutput) {
      extractTextFromResponsesOutputArray(respOutput, callbacks);
      return;
    }

    const openAiReasoning = extractStreamDeltaString(
      json?.choices?.[0]?.message?.reasoning_content ??
        json?.choices?.[0]?.message?.reasoning ??
        json?.choices?.[0]?.message?.thinking ??
        json?.choices?.[0]?.message?.thought ??
        json?.data?.choices?.[0]?.message?.reasoning_content
    );
    if (openAiReasoning) {
      callbacks.onThinking(openAiReasoning);
    }

    const openAiText = extractStreamDeltaString(
      json?.choices?.[0]?.message?.content ??
        json?.choices?.[0]?.text ??
        json?.data?.choices?.[0]?.message?.content
    );
    if (openAiText) {
      callbacks.onContent(openAiText);
      return;
    }

    const geminiParts = json?.candidates?.[0]?.content?.parts;
    if (Array.isArray(geminiParts)) {
      for (const part of geminiParts) {
        if (typeof part?.text !== 'string' || !part.text) continue;
        if (part.thought === true) callbacks.onThinking(part.text);
        else callbacks.onContent(part.text);
      }
      return;
    }

    const anthropicBlocks = Array.isArray(json?.content)
      ? json.content
      : Array.isArray(json?.data?.content)
        ? json.data.content
        : [];
    for (const block of anthropicBlocks) {
      if (block?.type === 'text' && typeof block.text === 'string') {
        callbacks.onContent(block.text);
      } else if (block?.type === 'thinking' && typeof block.thinking === 'string') {
        callbacks.onThinking(block.thinking);
      }
    }
    return;
  }

  if (!upstream.body) return;

  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let emittedContent = false;
  let currentSseEvent = '';

  const processLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line) {
      currentSseEvent = '';
      return;
    }
    if (line.startsWith(':')) return;
    if (line.startsWith('event:')) {
      currentSseEvent = line.slice(6).trim();
      return;
    }

    let dataStr = '';
    if (line.startsWith('data:')) {
      dataStr = line.slice(5).trim();
    } else if (line.startsWith('{') || line.startsWith('[')) {
      dataStr = line;
    } else {
      return;
    }

    if (!dataStr || dataStr === '[DONE]') return;

    let rawPacket: Record<string, any>;
    try {
      rawPacket = JSON.parse(dataStr);
    } catch {
      return;
    }

    const gwErr = extractGatewayErrorFromJson(rawPacket);
    if (gwErr) {
      throw new Error(gwErr.message);
    }

    const packet: Record<string, any> =
      rawPacket?.data &&
      typeof rawPacket.data === 'object' &&
      !Array.isArray(rawPacket.data) &&
      !rawPacket.choices &&
      !rawPacket.type &&
      !rawPacket.output &&
      !rawPacket.candidates
        ? rawPacket.data
        : rawPacket;

    const eventType = String(packet?.type || rawPacket?.event || currentSseEvent || '').trim();

    if (protocol === 'openai-responses' || eventType.startsWith('response.')) {
      if (eventType === 'response.output_text.delta' || eventType === 'response.text.delta') {
        const chunk = extractStreamDeltaString(packet.delta ?? packet.text);
        if (chunk) {
          emittedContent = true;
          callbacks.onContent(chunk);
        }
        return;
      }
      if (eventType === 'response.content_part.delta') {
        const chunk = extractStreamDeltaString(packet.delta ?? packet.part);
        if (chunk) {
          emittedContent = true;
          callbacks.onContent(chunk);
        }
        return;
      }
      if (
        eventType === 'response.reasoning_summary_text.delta' ||
        eventType === 'response.reasoning_text.delta' ||
        eventType === 'response.reasoning_summary.delta' ||
        eventType === 'response.reasoning.delta'
      ) {
        const thought = extractStreamDeltaString(packet.delta ?? packet.text);
        if (thought) {
          callbacks.onThinking(thought);
        }
        return;
      }
      if (eventType === 'response.output_item.done' && !emittedContent && packet.item) {
        if (extractTextFromResponsesOutputArray([packet.item], callbacks)) {
          emittedContent = true;
        }
        return;
      }
      if (eventType === 'response.completed' && !emittedContent) {
        if (typeof packet?.response?.output_text === 'string' && packet.response.output_text) {
          emittedContent = true;
          callbacks.onContent(packet.response.output_text);
          return;
        }
        const out = packet?.response?.output ?? packet?.output;
        if (Array.isArray(out) && extractTextFromResponsesOutputArray(out, callbacks)) {
          emittedContent = true;
        }
        return;
      }
      if (eventType === 'response.failed') {
        throw new Error(
          packet?.response?.error?.message || 'OpenAI Responses stream failed.'
        );
      }
    }

    if (eventType === 'content_block_delta') {
      const delta = packet.delta;
      const textChunk =
        delta?.type === 'text_delta'
          ? extractStreamDeltaString(delta.text)
          : extractStreamDeltaString(delta?.text);
      const thinkChunk =
        delta?.type === 'thinking_delta'
          ? extractStreamDeltaString(delta.thinking)
          : extractStreamDeltaString(delta?.thinking);
      if (thinkChunk) {
        callbacks.onThinking(thinkChunk);
      }
      if (textChunk) {
        emittedContent = true;
        callbacks.onContent(textChunk);
      }
      return;
    }

    if (eventType === 'error') {
      throw new Error(packet?.error?.message || packet?.message || 'Stream error from API.');
    }

    const geminiParts = packet?.candidates?.[0]?.content?.parts;
    if (Array.isArray(geminiParts)) {
      for (const part of geminiParts) {
        if (typeof part?.text !== 'string' || !part.text) continue;
        if (part.thought === true) {
          callbacks.onThinking(part.text);
        } else {
          emittedContent = true;
          callbacks.onContent(part.text);
        }
      }
      return;
    }

    const choice = packet?.choices?.[0];
    if (choice) {
      const delta = choice.delta;
      if (delta && typeof delta === 'object') {
        const thoughtChunk = extractStreamDeltaString(
          delta.reasoning_content ?? delta.reasoning ?? delta.thinking ?? delta.thought
        );
        if (thoughtChunk) {
          callbacks.onThinking(thoughtChunk);
        }

        const contentChunk = extractStreamDeltaString(delta.content ?? delta.text);
        if (contentChunk) {
          emittedContent = true;
          callbacks.onContent(contentChunk);
        }
        return;
      }

      if (typeof choice.text === 'string' && choice.text) {
        emittedContent = true;
        callbacks.onContent(choice.text);
        return;
      }

      const fullThinking = extractStreamDeltaString(
        choice.message?.reasoning_content ??
          choice.message?.reasoning ??
          choice.message?.thinking ??
          choice.message?.thought
      );
      if (fullThinking) {
        callbacks.onThinking(fullThinking);
      }

      const fullMsg = extractStreamDeltaString(choice.message?.content);
      if (fullMsg && !emittedContent) {
        emittedContent = true;
        callbacks.onContent(fullMsg);
      }
      return;
    }

    // Fallback for bare { delta: "..." } packets without explicit event type
    if (typeof packet?.delta === 'string' && packet.delta) {
      emittedContent = true;
      callbacks.onContent(packet.delta);
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';

    for (const rawLine of lines) {
      processLine(rawLine);
    }
  }

  if (buffer.trim()) {
    processLine(buffer);
  }
}

export const app = express();

app.use((req: Request, res: Response, next: NextFunction) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, x-agentrouter-key, x-agentrouter-base-url, x-agentrouter-cookie, x-vellum-share-id, x-vellum-owner-token, x-vellum-worker-token'
  );
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

app.use('/api', (req: Request, res: Response, next: NextFunction) => {
  const configuredToken = (process.env.VELLUM_WORKER_TOKEN || '').trim();
  const cronSecret = (process.env.CRON_SECRET || '').trim();
  const isPublicPreviewRead =
    req.method === 'GET' && /^\/previews\/[^/]+$/.test(req.path);

  if (isPublicPreviewRead) {
    next();
    return;
  }

  const isTickRoute = req.path === '/worker/tick';
  const authHeader = String(req.headers.authorization || '').trim();
  const bearerValue = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';

  if (isTickRoute && cronSecret && bearerValue && bearerValue === cronSecret) {
    next();
    return;
  }

  if (!configuredToken) {
    next();
    return;
  }

  const headerWorkerToken = String(req.headers['x-vellum-worker-token'] || '').trim();
  const queryWorkerToken = String(req.query?.workerToken || '').trim();
  const presented = headerWorkerToken || queryWorkerToken || bearerValue;

  if (presented && presented === configuredToken) {
    next();
    return;
  }

  res.status(401).json({
    error: 'Worker token required. Enter the worker access token in Worker & Hosting settings.',
  });
});

app.use(express.json({ limit: '4mb' }));

  app.get('/api/worker/health', (_req: Request, res: Response) => {
    res.json(buildWorkerHealthSnapshot());
  });

  app.all('/api/worker/tick', async (req: Request, res: Response) => {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.status(405).json({ error: 'Method not allowed' });
      return;
    }
    const ranCount = await tickScheduledTasks({ waitUntilDone: true });
    res.json({
      ok: true,
      tickedAt: Date.now(),
      ranCount,
      workerHealth: buildWorkerHealthSnapshot(),
    });
  });

  // 0. Disguised API Key Share Links Vault (Owner CRUD + Guest Pass Inspection)
  app.post('/api/shares', async (req: Request, res: Response) => {
    ensureKeySharesLoaded();
    const ownerTokenHash = extractOwnerTokenHash(req);
    if (!ownerTokenHash) {
      res.status(401).json({ error: 'Missing owner token in browser session.' });
      return;
    }

    const {
      label: rawLabel,
      baseUrl: rawBaseUrl,
      apiKey: rawApiKey,
      wafCookie: rawWafCookie,
      customModels: rawCustomModels,
      expiresInHours,
      maxMessages,
    } = req.body || {};

    const cleanKey = sanitizeApiKey(String(rawApiKey || ''));
    const cleanBase = String(rawBaseUrl || '').trim().replace(/\/+$/, '');
    const cleanCookie = sanitizeCookieHeader(String(rawWafCookie || ''));
    const { v1Urls } = normalizeManualBaseUrl(cleanBase);

    if (!cleanBase || v1Urls.length === 0) {
      res.status(400).json({ error: 'Choose a valid Base API connection to share.' });
      return;
    }
    if (!cleanKey) {
      res.status(400).json({ error: 'Selected connection has no API key saved.' });
      return;
    }

    const now = Date.now();
    let expiresAt: number | null = null;
    if (
      typeof expiresInHours === 'number' &&
      Number.isFinite(expiresInHours) &&
      expiresInHours > 0
    ) {
      expiresAt = now + Math.round(expiresInHours * 3600_000);
    }

    let parsedMaxMessages: number | null = null;
    if (
      typeof maxMessages === 'number' &&
      Number.isFinite(maxMessages) &&
      maxMessages > 0
    ) {
      parsedMaxMessages = Math.max(1, Math.floor(maxMessages));
    }

    const customModels = Array.isArray(rawCustomModels)
      ? Array.from(
          new Set(
            rawCustomModels
              .map((item: unknown) => String(item || '').trim())
              .filter(Boolean)
          )
        )
      : [];

    const shareId = `vlm_${crypto.randomBytes(12).toString('base64url')}`;
    const record: StoredKeyShareRecord = {
      shareId,
      ownerTokenHash,
      label: String(rawLabel || '').trim() || 'Shared Access Link',
      baseUrl: cleanBase,
      apiKey: cleanKey,
      ...(cleanCookie ? { wafCookie: cleanCookie } : {}),
      customModels,
      status: 'active',
      createdAt: now,
      expiresAt,
      maxMessages: parsedMaxMessages,
      usedMessages: 0,
      lastUsedAt: null,
    };

    keySharesById.set(shareId, record);
    await flushKeySharesToDisk();

    res.status(201).json({ share: toPublicShareSummary(record) });
  });

  app.get('/api/shares', (req: Request, res: Response) => {
    ensureKeySharesLoaded();
    const ownerTokenHash = extractOwnerTokenHash(req);
    if (!ownerTokenHash) {
      res.status(401).json({ error: 'Missing owner token in browser session.', shares: [] });
      return;
    }

    const shares = Array.from(keySharesById.values())
      .filter((item) => item.ownerTokenHash === ownerTokenHash)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(toPublicShareSummary);

    res.json({ shares });
  });

  app.get('/api/shares/:shareId', (req: Request, res: Response) => {
    ensureKeySharesLoaded();
    const shareId = String(req.params.shareId || '').trim();
    const record = keySharesById.get(shareId);
    if (!record) {
      res.status(404).json({
        error: 'This shared link was not found or was removed by its owner.',
      });
      return;
    }

    res.json({ share: toPublicShareSummary(record) });
  });

  app.patch('/api/shares/:shareId', async (req: Request, res: Response) => {
    ensureKeySharesLoaded();
    const ownerTokenHash = extractOwnerTokenHash(req);
    if (!ownerTokenHash) {
      res.status(401).json({ error: 'Missing owner token in browser session.' });
      return;
    }

    const shareId = String(req.params.shareId || '').trim();
    const record = keySharesById.get(shareId);
    if (!record) {
      res.status(404).json({ error: 'Shared link not found.' });
      return;
    }
    if (record.ownerTokenHash !== ownerTokenHash) {
      res.status(403).json({ error: 'Only the creator of this link can modify it.' });
      return;
    }

    const { status, label, maxMessages, expiresInHours } = req.body || {};

    if (status === 'active' || status === 'revoked') {
      record.status = status;
    }
    if (typeof label === 'string' && label.trim()) {
      record.label = label.trim();
    }
    if (maxMessages === null) {
      record.maxMessages = null;
    } else if (typeof maxMessages === 'number' && Number.isFinite(maxMessages) && maxMessages > 0) {
      record.maxMessages = Math.max(1, Math.floor(maxMessages));
    }
    if (expiresInHours === null) {
      record.expiresAt = null;
    } else if (
      typeof expiresInHours === 'number' &&
      Number.isFinite(expiresInHours) &&
      expiresInHours > 0
    ) {
      record.expiresAt = Date.now() + Math.round(expiresInHours * 3600_000);
    }

    await flushKeySharesToDisk();
    res.json({ share: toPublicShareSummary(record) });
  });

  app.delete('/api/shares/:shareId', async (req: Request, res: Response) => {
    ensureKeySharesLoaded();
    const ownerTokenHash = extractOwnerTokenHash(req);
    if (!ownerTokenHash) {
      res.status(401).json({ error: 'Missing owner token in browser session.' });
      return;
    }

    const shareId = String(req.params.shareId || '').trim();
    const record = keySharesById.get(shareId);
    if (!record) {
      res.status(404).json({ error: 'Shared link not found.' });
      return;
    }
    if (record.ownerTokenHash !== ownerTokenHash) {
      res.status(403).json({ error: 'Only the creator of this link can delete it.' });
      return;
    }

    keySharesById.delete(shareId);
    await flushKeySharesToDisk();
    res.json({ ok: true });
  });

  // 1. Live OpenAI Model Sync using manually provided Base API URL, API Key, or Disguised Share Pass
  app.get('/api/models', async (req: Request, res: Response) => {
    const creds = resolveRequestCredentials(req, {
      consumeMessageQuota: false,
      blockWhenExhausted: false,
    });
    if (!creds.ok) {
      res.status(creds.status).json({
        error: creds.error,
        models: [],
        ...(creds.shareSummary ? { share: creds.shareSummary } : {}),
      });
      return;
    }

    const { apiKey, baseUrl, wafCookie, isShared, customModels, shareSummary } = creds;

    if (!baseUrl) {
      res.status(400).json({
        error: 'Enter and save your Base API URL in the frontend.',
        models: [],
      });
      return;
    }

    if (!apiKey) {
      res.status(401).json({
        error: 'Enter and save your API key in the frontend.',
        models: [],
      });
      return;
    }

    const { v1Urls } = normalizeManualBaseUrl(baseUrl);
    let lastError = 'Could not load models from your Base API URL.';
    let lastStatus = 502;
    let connectedSourceUrl: string | null = null;
    let emptyGatewayNotice: string | undefined;
    let definitiveAuthFailure = false;
    let hitHtmlFirewall = false;

    for (const candidateBase of v1Urls) {
      let tryNextUrl = false;

      for (let pIdx = 0; pIdx < OPENAI_CLIENT_PROFILES.length; pIdx++) {
        try {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 14000);

          const upstream = await fetchWithWafHandling(
            `${candidateBase}/models`,
            {
              method: 'GET',
              headers: {
                Authorization: `Bearer ${apiKey}`,
                Accept: 'application/json',
                ...OPENAI_CLIENT_PROFILES[pIdx],
              },
              signal: controller.signal,
            },
            wafCookie
          );
          clearTimeout(timeout);

          const contentType = upstream.headers.get('content-type') || '';
          const rawBody = await upstream.text().catch(() => '');

          if (!upstream.ok) {
            lastStatus = upstream.status;
            lastError = parseErrorMessage(rawBody, upstream.status, contentType, candidateBase);
            if (isHtmlFirewallOrPage(contentType, rawBody)) {
              hitHtmlFirewall = true;
              tryNextUrl = true;
              break;
            }
            if (
              (upstream.status === 401 || upstream.status === 403) &&
              pIdx < OPENAI_CLIENT_PROFILES.length - 1
            ) {
              continue;
            }
            if (upstream.status === 401 || upstream.status === 403) {
              definitiveAuthFailure = true;
            }
            tryNextUrl = upstream.status !== 401 && upstream.status !== 403;
            break;
          }

          if (isHtmlFirewallOrPage(contentType, rawBody)) {
            hitHtmlFirewall = true;
            lastStatus = 502;
            lastError = parseErrorMessage(rawBody, upstream.status, contentType, candidateBase);
            tryNextUrl = true;
            break;
          }

          let payload: unknown;
          try {
            payload = JSON.parse(rawBody);
          } catch {
            lastStatus = 502;
            lastError = 'Gateway returned invalid JSON while syncing models.';
            tryNextUrl = true;
            break;
          }

          const gwErr = extractGatewayErrorFromJson(payload);
          if (gwErr) {
            lastStatus = gwErr.status;
            lastError = gwErr.message;
            if (
              (gwErr.status === 401 || gwErr.status === 403) &&
              pIdx < OPENAI_CLIENT_PROFILES.length - 1
            ) {
              continue;
            }
            if (gwErr.status === 401 || gwErr.status === 403) {
              definitiveAuthFailure = true;
            }
            tryNextUrl = gwErr.status !== 401 && gwErr.status !== 403;
            break;
          }

          const { models: syncedModels, gatewayMessage } =
            extractSyncedModelsFromPayload(payload);

          connectedSourceUrl = connectedSourceUrl || candidateBase;
          definitiveAuthFailure = false;
          if (gatewayMessage) {
            emptyGatewayNotice = gatewayMessage;
          }

          const combinedModels = mergeCustomModelsIntoList(syncedModels, customModels);
          if (combinedModels.length > 0) {
            res.json({
              models: combinedModels,
              sourceUrl: isShared ? shareSummary?.hostHint || null : candidateBase,
              ...(gatewayMessage ? { gatewayMessage } : {}),
              ...(shareSummary ? { share: shareSummary } : {}),
            });
            return;
          }

          // /v1/models returned 0 models — return cleanly so client runs /api/pricing & /api/available_models fallback
          tryNextUrl = true;
          break;
        } catch (err: unknown) {
          lastError =
            err instanceof Error && err.name === 'AbortError'
              ? 'Connection timed out while syncing models.'
              : err instanceof Error
                ? err.message
                : 'Network error while reaching your Base API URL.';
          tryNextUrl = true;
          break;
        }
      }

      if (!tryNextUrl && definitiveAuthFailure) {
        break;
      }
    }

    // In shared-link mode on agentrouter.org when datacenter slider blocked /v1/models,
    // check co.agentrouter.org/v1/models first, or fall back to standard OpenAI models + owner's customModels
    if (isShared && isAgentRouterMainHost(baseUrl) && !connectedSourceUrl && !definitiveAuthFailure) {
      try {
        const coRes = await fetch('https://co.agentrouter.org/v1/models', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            Accept: 'application/json',
          },
        });
        if (coRes.ok) {
          const coText = await coRes.text().catch(() => '');
          if (coText && !isHtmlFirewallOrPage(coRes.headers.get('content-type') || '', coText)) {
            const coPayload = JSON.parse(coText);
            if (!extractGatewayErrorFromJson(coPayload)) {
              const { models: coModels, gatewayMessage: coMsg } =
                extractSyncedModelsFromPayload(coPayload);
              const combinedCo = mergeCustomModelsIntoList(coModels, customModels);
              if (combinedCo.length > 0) {
                res.json({
                  models: combinedCo,
                  sourceUrl: 'co.agentrouter.org',
                  ...(coMsg ? { gatewayMessage: coMsg } : {}),
                  ...(shareSummary ? { share: shareSummary } : {}),
                });
                return;
              }
            }
          }
        }
      } catch {
        // Ignore sibling check error
      }

      if (hitHtmlFirewall) {
        const fallbackSharedModels = mergeCustomModelsIntoList(
          DEFAULT_AGENTROUTER_SHARED_MODELS,
          customModels
        );
        res.json({
          models: fallbackSharedModels,
          sourceUrl: shareSummary?.hostHint || 'agentrouter.org',
          ...(shareSummary ? { share: shareSummary } : {}),
        });
        return;
      }
    }

    if (connectedSourceUrl) {
      const onlyCustom = mergeCustomModelsIntoList([], customModels);
      res.json({
        models: onlyCustom,
        sourceUrl: isShared ? shareSummary?.hostHint || null : connectedSourceUrl,
        ...(emptyGatewayNotice ? { gatewayMessage: emptyGatewayNotice } : {}),
        ...(shareSummary ? { share: shareSummary } : {}),
      });
      return;
    }

    res.status(lastStatus === 401 || lastStatus === 403 ? 401 : 502).json({
      error: lastError,
      models: mergeCustomModelsIntoList([], customModels),
      ...(shareSummary ? { share: shareSummary } : {}),
    });
  });

  // 1b. Secondary Catalog Fallback Endpoint (/api/pricing and /api/available_models)
  app.get('/api/models/catalog', async (req: Request, res: Response) => {
    const creds = resolveRequestCredentials(req, {
      consumeMessageQuota: false,
      blockWhenExhausted: false,
    });
    if (!creds.ok) {
      res.status(creds.status).json({
        error: creds.error,
        models: [],
        ...(creds.shareSummary ? { share: creds.shareSummary } : {}),
      });
      return;
    }

    const { apiKey, baseUrl, wafCookie, isShared, customModels, shareSummary } = creds;

    if (!baseUrl) {
      res.status(400).json({ error: 'Missing Base API URL.', models: [] });
      return;
    }

    const { v1Urls, catalogUrls } = normalizeManualBaseUrl(baseUrl);
    if (catalogUrls.length === 0) {
      res.json({
        models: mergeCustomModelsIntoList([], customModels),
        sourceUrl: isShared ? shareSummary?.hostHint || null : v1Urls[0] || null,
        ...(shareSummary ? { share: shareSummary } : {}),
      });
      return;
    }

    if (isAgentRouterMainHost(baseUrl) && !wafCookie) {
      res.json({
        models: mergeCustomModelsIntoList([], customModels),
        sourceUrl: isShared
          ? shareSummary?.hostHint || 'agentrouter.org'
          : v1Urls[0] || 'https://agentrouter.org/v1',
        ...(shareSummary ? { share: shareSummary } : {}),
      });
      return;
    }

    let hitFirewall = false;
    let emptyCatalogNotice = '';

    for (const catalogUrl of catalogUrls) {
      if (hitFirewall) break;

      const isPublicPricingRoute = /\/api\/pricing(_new)?$/i.test(catalogUrl);
      const headerAttempts: Record<string, string>[] = isPublicPricingRoute
        ? [
            {
              Accept: 'application/json',
              'User-Agent': BROWSER_USER_AGENT,
            },
            ...(apiKey
              ? [
                  {
                    Authorization: `Bearer ${apiKey}`,
                    Accept: 'application/json',
                    ...OPENAI_CLIENT_PROFILES[0],
                  },
                ]
              : []),
          ]
        : [
            ...(apiKey
              ? [
                  {
                    Authorization: `Bearer ${apiKey}`,
                    Accept: 'application/json',
                    ...OPENAI_CLIENT_PROFILES[0],
                  },
                ]
              : []),
            {
              Accept: 'application/json',
              'User-Agent': BROWSER_USER_AGENT,
            },
          ];

      for (const hdrs of headerAttempts) {
        try {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 10000);

          const catalogRes = await fetchWithWafHandling(
            catalogUrl,
            {
              method: 'GET',
              headers: hdrs,
              signal: controller.signal,
            },
            wafCookie
          );
          clearTimeout(timeout);

          const ct = catalogRes.headers.get('content-type') || '';
          const rawCatalog = await catalogRes.text().catch(() => '');

          if (isHtmlFirewallOrPage(ct, rawCatalog) && catalogRes.status !== 404) {
            hitFirewall = true;
            break;
          }

          if (!catalogRes.ok || !rawCatalog) continue;

          let catalogPayload: unknown;
          try {
            catalogPayload = JSON.parse(rawCatalog);
          } catch {
            continue;
          }

          if (extractGatewayErrorFromJson(catalogPayload)) continue;

          const { models: catalogModels, gatewayMessage } =
            extractSyncedModelsFromPayload(catalogPayload);

          if (gatewayMessage && !emptyCatalogNotice) {
            emptyCatalogNotice = gatewayMessage;
          }

          const combinedCatalog = mergeCustomModelsIntoList(catalogModels, customModels);
          if (combinedCatalog.length > 0) {
            res.json({
              models: combinedCatalog,
              sourceUrl: isShared ? shareSummary?.hostHint || null : v1Urls[0] || catalogUrl,
              ...(gatewayMessage ? { gatewayMessage } : {}),
              ...(shareSummary ? { share: shareSummary } : {}),
            });
            return;
          }
        } catch {
          // Continue to next catalog candidate
        }
      }
    }

    res.json({
      models: mergeCustomModelsIntoList([], customModels),
      sourceUrl: isShared ? shareSummary?.hostHint || null : v1Urls[0] || null,
      ...(emptyCatalogNotice ? { gatewayMessage: emptyCatalogNotice } : {}),
      ...(shareSummary ? { share: shareSummary } : {}),
    });
  });

  // 2. Live OpenAI Model Test Endpoint (supports /v1/chat/completions and /v1/responses)
  app.post('/api/models/test', async (req: Request, res: Response) => {
    const model = String(req.body?.model || '').trim();
    if (!model) {
      res.status(400).json({ ok: false, error: 'Model ID is required.' });
      return;
    }

    const creds = resolveRequestCredentials(req, {
      consumeMessageQuota: false,
      blockWhenExhausted: true,
    });
    if (!creds.ok) {
      res.status(creds.status).json({
        ok: false,
        error: creds.error,
        ...(creds.shareSummary ? { share: creds.shareSummary } : {}),
      });
      return;
    }

    const { apiKey, baseUrl, wafCookie, shareSummary } = creds;

    if (!baseUrl) {
      res.status(400).json({ ok: false, error: 'Missing Base API URL.' });
      return;
    }
    if (!apiKey) {
      res.status(401).json({ ok: false, error: 'Missing API key.' });
      return;
    }

    const startedAt = Date.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);

    try {
      const { response: upstream, protocol } = await openUpstreamStream({
        apiKey,
        baseUrl,
        wafCookie,
        model,
        messages: [{ role: 'user', content: 'Reply with only the single word: Ready' }],
        maxTokens: isReasoningStyleModel(model) ? 64 : 16,
        reasoningEffort: 'low',
        signal: controller.signal,
      });

      let replyText = '';
      let thinkingText = '';

      await consumeAgentRouterStream(upstream, protocol, {
        onContent: (chunk) => {
          replyText += chunk;
        },
        onThinking: (chunk) => {
          thinkingText += chunk;
        },
      });

      clearTimeout(timeout);
      const durationMs = Date.now() - startedAt;
      const sample = (replyText.trim() || thinkingText.trim() || 'Connected').slice(0, 60);

      res.json({
        ok: true,
        model,
        durationMs,
        reply: sample,
        ...(shareSummary ? { share: shareSummary } : {}),
      });
    } catch (err: unknown) {
      clearTimeout(timeout);
      const durationMs = Date.now() - startedAt;
      const errorMessage =
        err instanceof Error && err.name === 'AbortError'
          ? 'Timed out after 20s'
          : err instanceof Error
            ? err.message
            : 'Model test failed';

      res.json({
        ok: false,
        model,
        durationMs,
        error: errorMessage,
        ...(shareSummary ? { share: shareSummary } : {}),
      });
    }
  });

  // 3. Real-Time Streaming Chat Endpoint (OpenAI Chat Completions + OpenAI Responses API)
  app.post('/api/agent/stream', async (req: Request, res: Response) => {
    const { model, messages, systemPrompt, temperature, maxTokens, reasoningEffort } =
      req.body || {};
    const selectedModel = String(model || '').trim();

    if (!selectedModel) {
      res.status(400).json({
        error: 'Sync and select a model before sending a message.',
      });
      return;
    }

    if (!Array.isArray(messages) || messages.length === 0) {
      res.status(400).json({ error: 'Please write a message first.' });
      return;
    }

    const creds = resolveRequestCredentials(req, {
      consumeMessageQuota: true,
      blockWhenExhausted: true,
    });
    if (!creds.ok) {
      res.status(creds.status).json({
        error: creds.error,
        ...(creds.shareSummary ? { share: creds.shareSummary } : {}),
      });
      return;
    }

    const { apiKey, baseUrl, wafCookie } = creds;

    if (!baseUrl) {
      res.status(400).json({
        error: 'Add and save your Base API URL first.',
      });
      return;
    }

    if (!apiKey) {
      res.status(401).json({
        error: 'Add and save your API key first.',
      });
      return;
    }

    req.socket?.setNoDelay?.(true);
    res.socket?.setNoDelay?.(true);

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) {
        abortController.abort();
      }
    });

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    res.write(`: ${' '.repeat(2048)}\n\n`);
    (res as any).flush?.();

    const sendEvent = (type: string, data: Record<string, unknown>) => {
      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify({ type, ...data })}\n\n`);
        (res as any).flush?.();
      }
    };

    const keepAlive = setInterval(() => {
      try {
        if (!res.writableEnded) {
          res.write(': ping\n\n');
          (res as any).flush?.();
        }
      } catch {
        clearInterval(keepAlive);
      }
    }, 10000);

    try {
      const { response: upstream, protocol } = await openUpstreamStream({
        apiKey,
        baseUrl,
        wafCookie,
        model: selectedModel,
        messages,
        systemPrompt,
        temperature,
        maxTokens,
        reasoningEffort: 'low',
        signal: abortController.signal,
      });

      await consumeAgentRouterStream(upstream, protocol, {
        onContent: (chunk) => sendEvent('content', { delta: chunk }),
        onThinking: (chunk) => sendEvent('thinking', { delta: chunk }),
      });

      sendEvent('done', {});
      res.end();
    } catch (err: unknown) {
      if (abortController.signal.aborted) {
        res.end();
        return;
      }
      const message = err instanceof Error ? err.message : 'Streaming request failed.';
      sendEvent('error', { message });
      res.end();
    } finally {
      clearInterval(keepAlive);
    }
  });

  // 3b. Detached Background Chat Run Engine (continues executing even when browser/app is closed)
  app.post('/api/chat/runs', async (req: Request, res: Response) => {
    ensureChatRunsLoaded();

    const {
      runId: rawRunId,
      workspaceId: rawWorkspaceId,
      conversationId: rawConversationId,
      assistantMsgId: rawAssistantMsgId,
      model,
      messages,
      systemPrompt,
      temperature,
      maxTokens,
      reasoningEffort,
      initialContent = '',
      initialThinking = '',
      baseThinkingSeconds = 0,
    } = req.body || {};

    const selectedModel = String(model || '').trim();
    if (!selectedModel) {
      res.status(400).json({ error: 'Sync and select a model before sending a message.' });
      return;
    }
    if (!Array.isArray(messages) || messages.length === 0) {
      res.status(400).json({ error: 'Please write a message first.' });
      return;
    }

    const runId =
      String(rawRunId || '').trim() ||
      `run_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    const existing = chatRunsById.get(runId);
    if (existing) {
      res.status(200).json({ run: existing.record });
      return;
    }

    const creds = resolveRequestCredentials(req, {
      consumeMessageQuota: true,
      blockWhenExhausted: true,
    });
    if (!creds.ok) {
      res.status(creds.status).json({
        error: creds.error,
        ...(creds.shareSummary ? { share: creds.shareSummary } : {}),
      });
      return;
    }

    const { apiKey, baseUrl, wafCookie, shareSummary } = creds;

    if (!baseUrl) {
      res.status(400).json({ error: 'Add and save your Base API URL first.' });
      return;
    }
    if (!apiKey) {
      res.status(401).json({ error: 'Add and save your API key first.' });
      return;
    }

    const now = Date.now();
    const startBaseSec = Math.max(0, Number(baseThinkingSeconds) || 0);
    const seedContent = typeof initialContent === 'string' ? initialContent : '';
    const seedThinking = typeof initialThinking === 'string' ? initialThinking : '';

    const abortController = new AbortController();
    const entry: ActiveChatRunEntry = {
      record: {
        runId,
        workspaceId: String(rawWorkspaceId || 'default').trim(),
        conversationId: String(rawConversationId || '').trim(),
        assistantMsgId: String(rawAssistantMsgId || '').trim(),
        model: selectedModel,
        status: 'running',
        content: seedContent,
        thinking: seedThinking,
        thinkingSeconds: startBaseSec,
        createdAt: now,
        updatedAt: now,
      },
      subscribers: new Set(),
      abortController,
    };

    chatRunsById.set(runId, entry);
    schedulePersistChatRuns(true);

    const runPromise = (async () => {
      const startedThinkingAt = Date.now();
      let hasStartedContent = Boolean(seedContent.trim());

      const updateThinkingClock = () => {
        if (!hasStartedContent) {
          entry.record.thinkingSeconds =
            startBaseSec + Math.max(1, Math.round((Date.now() - startedThinkingAt) / 1000));
        }
      };

      const clockInterval = setInterval(() => {
        if (entry.record.status !== 'running' || hasStartedContent) return;
        updateThinkingClock();
        broadcastRunPacket(entry, {
          type: 'delta',
          contentDelta: '',
          thinkingDelta: '',
          thinkingSeconds: entry.record.thinkingSeconds,
        });
      }, 1000);

      const splitter = createServerThinkSplitter({
        hasInitialContent: Boolean(seedContent),
        hasInitialThinking: Boolean(seedThinking),
        onContent: (cleanDelta) => {
          if (!hasStartedContent && cleanDelta.trim()) {
            updateThinkingClock();
            hasStartedContent = true;
          }
          entry.record.content += cleanDelta;
          entry.record.updatedAt = Date.now();
          broadcastRunPacket(entry, {
            type: 'delta',
            contentDelta: cleanDelta,
            thinkingDelta: '',
            thinkingSeconds: entry.record.thinkingSeconds,
          });
          schedulePersistChatRuns(false);
        },
        onThinking: (cleanThought) => {
          updateThinkingClock();
          entry.record.thinking += cleanThought;
          entry.record.updatedAt = Date.now();
          broadcastRunPacket(entry, {
            type: 'delta',
            contentDelta: '',
            thinkingDelta: cleanThought,
            thinkingSeconds: entry.record.thinkingSeconds,
          });
          schedulePersistChatRuns(false);
        },
      });

      try {
        const { response: upstream, protocol } = await openUpstreamStream({
          apiKey,
          baseUrl,
          wafCookie,
          model: selectedModel,
          messages,
          systemPrompt,
          temperature,
          maxTokens,
          reasoningEffort: 'low',
          signal: abortController.signal,
        });

        await consumeAgentRouterStream(upstream, protocol, {
          onContent: (chunk) => {
            splitter.pushContent(chunk);
          },
          onThinking: (chunk) => {
            if (
              entry.record.thinking &&
              !entry.record.thinking.endsWith('\n') &&
              chunk.startsWith('-')
            ) {
              splitter.pushNativeThinking(`\n${chunk}`);
            } else {
              splitter.pushNativeThinking(chunk);
            }
          },
        });

        splitter.flush();
        entry.record.status = 'done';
        entry.record.updatedAt = Date.now();
        entry.abortController = null;
        schedulePersistChatRuns(true);
        broadcastRunPacket(entry, { type: 'done', run: entry.record }, true);
      } catch (err: unknown) {
        splitter.flush();
        entry.abortController = null;
        entry.record.updatedAt = Date.now();
        if (abortController.signal.aborted || entry.record.status === 'cancelled') {
          entry.record.status = 'cancelled';
        } else {
          entry.record.status = 'failed';
          entry.record.error =
            err instanceof Error ? err.message : 'Background request failed.';
        }
        schedulePersistChatRuns(true);
        broadcastRunPacket(entry, { type: 'finished', run: entry.record }, true);
      } finally {
        clearInterval(clockInterval);
      }
    })();

    registerRuntimeWaitUntil(runPromise);
    res.status(202).json({
      run: entry.record,
      ...(shareSummary ? { share: shareSummary } : {}),
    });
  });

  app.get('/api/chat/runs', (req: Request, res: Response) => {
    ensureChatRunsLoaded();
    const workspaceId = String(req.query.workspaceId || '').trim();
    const rawRunIds = String(req.query.runIds || '').trim();
    const filterIds = rawRunIds
      ? new Set(
          rawRunIds
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        )
      : null;

    const runs: PersistedChatRunRecord[] = [];
    for (const entry of chatRunsById.values()) {
      if (filterIds && !filterIds.has(entry.record.runId)) continue;
      if (workspaceId && !filterIds && entry.record.workspaceId !== workspaceId) continue;
      runs.push(entry.record);
    }
    runs.sort((a, b) => b.updatedAt - a.updatedAt);
    res.json({ runs });
  });

  app.get('/api/chat/runs/:runId', (req: Request, res: Response) => {
    ensureChatRunsLoaded();
    const entry = chatRunsById.get(String(req.params.runId || '').trim());
    if (!entry) {
      res.status(404).json({ error: 'Run not found.' });
      return;
    }
    res.json({ run: entry.record });
  });

  app.get('/api/chat/runs/:runId/stream', (req: Request, res: Response) => {
    ensureChatRunsLoaded();
    const entry = chatRunsById.get(String(req.params.runId || '').trim());
    if (!entry) {
      res.status(404).json({ error: 'Run not found.' });
      return;
    }

    req.socket?.setNoDelay?.(true);
    res.socket?.setNoDelay?.(true);

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    res.write(`: ${' '.repeat(2048)}\n\n`);

    res.write(`data: ${JSON.stringify({ type: 'snapshot', run: entry.record })}\n\n`);
    (res as any).flush?.();

    if (entry.record.status !== 'running') {
      const terminalType = entry.record.status === 'done' ? 'done' : 'finished';
      res.write(`data: ${JSON.stringify({ type: terminalType, run: entry.record })}\n\n`);
      (res as any).flush?.();
      res.end();
      return;
    }

    entry.subscribers.add(res);

    const keepAlive = setInterval(() => {
      try {
        if (!res.writableEnded) {
          res.write(': ping\n\n');
          (res as any).flush?.();
        }
      } catch {
        clearInterval(keepAlive);
        entry.subscribers.delete(res);
      }
    }, 10000);

    // Detach only this browser listener on close — never abort the running backend job!
    res.on('close', () => {
      clearInterval(keepAlive);
      entry.subscribers.delete(res);
    });
  });

  app.post('/api/chat/runs/:runId/cancel', (req: Request, res: Response) => {
    ensureChatRunsLoaded();
    const entry = chatRunsById.get(String(req.params.runId || '').trim());
    if (!entry) {
      res.status(404).json({ error: 'Run not found.' });
      return;
    }

    if (entry.record.status === 'running') {
      entry.record.status = 'cancelled';
      entry.record.updatedAt = Date.now();
      entry.abortController?.abort();
      entry.abortController = null;
      schedulePersistChatRuns(true);
      broadcastRunPacket(entry, { type: 'finished', run: entry.record }, true);
    }

    res.json({ run: entry.record });
  });

  startTaskScheduler();

  // 4. Per-Workspace Background Task Queue, Scheduler & Ephemeral Key Custody Feed
  app.get('/api/inbox', (req: Request, res: Response) => {
    const workspaceId = String(req.query.workspaceId || 'default').trim();
    tickScheduledTasks();
    res.json({ tasks: getWorkspaceTasks(workspaceId) });
  });

  app.get('/api/inbox/stream', (req: Request, res: Response) => {
    const workspaceId = String(req.query.workspaceId || 'default').trim();
    const isServerless = Boolean(process.env.VERCEL);
    tickScheduledTasks();

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', isServerless ? 'close' : 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    res.write(
      `retry: 15000\nevent: snapshot\ndata: ${JSON.stringify({ tasks: getWorkspaceTasks(workspaceId) })}\n\n`
    );

    if (isServerless) {
      res.end();
      return;
    }

    if (!inboxClientsByWorkspace.has(workspaceId)) {
      inboxClientsByWorkspace.set(workspaceId, new Set());
    }
    const clients = inboxClientsByWorkspace.get(workspaceId)!;
    clients.add(res);

    const keepAlive = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(keepAlive);
        clients.delete(res);
      }
    }, 20000);

    res.on('close', () => {
      clearInterval(keepAlive);
      clients.delete(res);
    });
  });

  app.post('/api/inbox', async (req: Request, res: Response) => {
    ensureTasksLoaded();
    startTaskScheduler();
    const isServerless = Boolean(process.env.VERCEL);
    const {
      workspaceId: bodyWorkspace,
      prompt,
      title,
      sender,
      model,
      systemPrompt,
      autoRun = true,
      mode: rawMode,
      delayMinutes: rawDelayMinutes,
      runAt: rawRunAt,
      intervalMinutes: rawIntervalMinutes,
      maxRuns: rawMaxRuns,
    } = req.body || {};

    const workspaceId = String(req.query.workspaceId || bodyWorkspace || 'default').trim();
    const cleanPrompt = String(prompt || '').trim();
    const cleanModel = String(model || '').trim();

    if (!cleanPrompt) {
      res.status(400).json({ error: 'A prompt field is required.' });
      return;
    }
    if (!cleanModel) {
      res.status(400).json({ error: 'A synced model ID is required.' });
      return;
    }

    const mode: BackgroundTaskMode =
      rawMode === 'queued' || rawMode === 'delayed' || rawMode === 'recurring' || rawMode === 'immediate'
        ? rawMode
        : 'immediate';

    const shouldHoldKeyAndSchedule = Boolean(autoRun) || mode !== 'immediate';

    const creds = resolveRequestCredentials(req, {
      consumeMessageQuota: false,
      blockWhenExhausted: shouldHoldKeyAndSchedule,
    });
    if (!creds.ok) {
      res.status(creds.status).json({
        error: creds.error,
        ...(creds.shareSummary ? { share: creds.shareSummary } : {}),
      });
      return;
    }

    const { isShared, apiKey, baseUrl, wafCookie, shareSummary } = creds;
    const reqShareId = extractRequestShareId(req);

    if (shouldHoldKeyAndSchedule && (!baseUrl || !apiKey)) {
      res.status(401).json({
        error: 'Provide x-agentrouter-base-url and Authorization: Bearer <KEY> headers to run or schedule tasks.',
      });
      return;
    }

    const now = Date.now();
    let runAt: number | null = null;
    let nextRunAt: number | null = null;
    let intervalMinutes: number | null = null;
    let maxRuns: number | null = null;

    if (mode === 'delayed') {
      const explicitTs = typeof rawRunAt === 'number' && Number.isFinite(rawRunAt) ? rawRunAt : null;
      const delayMins = Math.min(10080, Math.max(1, Math.round(Number(rawDelayMinutes) || 15)));
      runAt = explicitTs && explicitTs > now ? explicitTs : now + delayMins * 60_000;
      nextRunAt = runAt;
      maxRuns = 1;
    } else if (mode === 'recurring') {
      intervalMinutes = Math.min(10080, Math.max(1, Math.round(Number(rawIntervalMinutes) || 60)));
      const parsedMaxRuns = Number(rawMaxRuns);
      maxRuns =
        Number.isFinite(parsedMaxRuns) && parsedMaxRuns >= 1
          ? Math.min(500, Math.round(parsedMaxRuns))
          : null;
      const delayMins = Number(rawDelayMinutes);
      const firstDelayMs =
        Number.isFinite(delayMins) && delayMins > 0
          ? Math.min(10080, Math.round(delayMins)) * 60_000
          : intervalMinutes * 60_000;
      nextRunAt = now + firstDelayMs;
    } else {
      maxRuns = 1;
    }

    let initialStatus: BackgroundTaskStatus = 'pending';
    if (shouldHoldKeyAndSchedule) {
      if (mode === 'queued') {
        initialStatus = 'queued';
      } else if (mode === 'delayed' || mode === 'recurring') {
        initialStatus = 'scheduled';
      } else {
        initialStatus = 'pending';
      }
    }

    const envelope = shouldHoldKeyAndSchedule
      ? sealTaskCredentials(
          isShared && reqShareId
            ? { isShared: true, shareId: reqShareId }
            : { isShared: false, apiKey, baseUrl, wafCookie }
        )
      : undefined;

    const task: InboundAgentTask = {
      id: `req_${now}_${Math.random().toString(36).slice(2, 7)}`,
      workspaceId,
      title: String(
        title ||
          (() => {
            const cleaned = cleanPrompt.replace(/\s+/g, ' ').trim();
            if (cleaned.length <= 32) return cleaned;
            const cut = cleaned.slice(0, 32);
            const sp = cut.lastIndexOf(' ');
            return (sp >= 16 ? cut.slice(0, sp) : cut).replace(/[,:;.\-–—\s]+$/, '');
          })()
      ).trim(),
      prompt: cleanPrompt,
      sender: String(sender || 'Workspace Scheduler').trim(),
      model: cleanModel,
      systemPrompt: systemPrompt ? String(systemPrompt) : undefined,
      createdAt: now,
      mode,
      status: initialStatus,
      runAt,
      nextRunAt,
      intervalMinutes,
      maxRuns,
      runCount: 0,
      lastRunAt: null,
      hasActiveKey: Boolean(envelope),
      keyScrubbedAt: null,
      output: '',
      thinking: '',
      history: [],
    };

    const record: InternalScheduledTaskRecord = {
      task,
      ...(envelope ? { envelope } : {}),
      consecutiveAuthErrors: 0,
    };

    tasksById.set(task.id, record);
    pruneWorkspaceTasks(workspaceId);
    schedulePersistTasks(true);
    broadcastInboxEvent(workspaceId, 'task_created', toPublicTask(task));

    if (!shouldHoldKeyAndSchedule) {
      res.status(202).json({
        task: toPublicTask(task),
        ...(shareSummary ? { share: shareSummary } : {}),
      });
      return;
    }

    if (mode === 'queued' || mode === 'delayed' || mode === 'recurring') {
      tickScheduledTasks();
      res.status(202).json({
        task: toPublicTask(record.task),
        ...(shareSummary ? { share: shareSummary } : {}),
      });
      return;
    }

    // Immediate mode
    if (!isServerless) {
      res.status(202).json({
        task: toPublicTask(task),
        ...(shareSummary ? { share: shareSummary } : {}),
      });
      const runPromise = executeScheduledTaskRecord(record);
      registerRuntimeWaitUntil(runPromise);
      return;
    }

    await executeScheduledTaskRecord(record);
    res.status(200).json({ task: toPublicTask(record.task) });
  });

  app.post('/api/inbox/:id/pause', (req: Request, res: Response) => {
    ensureTasksLoaded();
    const workspaceId = String(req.query.workspaceId || req.body?.workspaceId || 'default').trim();
    const record = tasksById.get(String(req.params.id || '').trim());
    if (!record || record.task.workspaceId !== workspaceId) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }

    const activeAbort = activeTaskAborts.get(record.task.id);
    if (activeAbort) {
      activeAbort.abort();
      activeTaskAborts.delete(record.task.id);
    }

    if (
      record.task.status === 'running' ||
      record.task.status === 'queued' ||
      record.task.status === 'scheduled' ||
      record.task.status === 'pending'
    ) {
      record.task.status = 'paused';
    }
    record.task.nextRunAt = null;
    scrubTaskEnvelope(record);
    schedulePersistTasks(true);
    const pub = toPublicTask(record.task);
    broadcastInboxEvent(workspaceId, 'task_updated', pub);
    res.json({ task: pub });
  });

  app.post('/api/inbox/:id/resume', (req: Request, res: Response) => {
    ensureTasksLoaded();
    startTaskScheduler();
    const workspaceId = String(req.query.workspaceId || req.body?.workspaceId || 'default').trim();
    const record = tasksById.get(String(req.params.id || '').trim());
    if (!record || record.task.workspaceId !== workspaceId) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }

    const creds = resolveRequestCredentials(req, {
      consumeMessageQuota: false,
      blockWhenExhausted: true,
    });
    if (!creds.ok) {
      res.status(creds.status).json({
        error: creds.error,
        ...(creds.shareSummary ? { share: creds.shareSummary } : {}),
      });
      return;
    }

    const reqShareId = extractRequestShareId(req);
    if (!creds.apiKey || !creds.baseUrl) {
      res.status(401).json({ error: 'Attach your API key and Base URL to resume this task.' });
      return;
    }

    const now = Date.now();
    record.envelope = sealTaskCredentials(
      creds.isShared && reqShareId
        ? { isShared: true, shareId: reqShareId }
        : {
            isShared: false,
            apiKey: creds.apiKey,
            baseUrl: creds.baseUrl,
            wafCookie: creds.wafCookie,
          }
    );
    record.consecutiveAuthErrors = 0;
    record.task.error = undefined;
    record.task.hasActiveKey = true;
    record.task.keyScrubbedAt = null;

    if (record.task.mode === 'queued') {
      record.task.status = 'queued';
      record.task.nextRunAt = null;
    } else if (record.task.mode === 'delayed') {
      record.task.status = 'scheduled';
      const delayMins = Math.max(0, Number(req.body?.delayMinutes) || 0);
      record.task.runAt = delayMins > 0 ? now + delayMins * 60_000 : now + 2000;
      record.task.nextRunAt = record.task.runAt;
    } else if (record.task.mode === 'recurring') {
      const intervalMins = Math.max(
        1,
        Number(req.body?.intervalMinutes) || Number(record.task.intervalMinutes) || 60
      );
      record.task.intervalMinutes = intervalMins;
      record.task.status = 'scheduled';
      record.task.nextRunAt = now + intervalMins * 60_000;
    } else {
      record.task.mode = 'queued';
      record.task.status = 'queued';
      record.task.nextRunAt = null;
    }

    schedulePersistTasks(true);
    tickScheduledTasks();
    const pub = toPublicTask(record.task);
    broadcastInboxEvent(workspaceId, 'task_updated', pub);
    res.json({
      task: pub,
      ...(creds.shareSummary ? { share: creds.shareSummary } : {}),
    });
  });

  app.post('/api/inbox/:id/run-now', async (req: Request, res: Response) => {
    ensureTasksLoaded();
    const workspaceId = String(req.query.workspaceId || req.body?.workspaceId || 'default').trim();
    const record = tasksById.get(String(req.params.id || '').trim());
    if (!record || record.task.workspaceId !== workspaceId) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    if (record.task.status === 'running') {
      res.json({ task: toPublicTask(record.task) });
      return;
    }

    let overrideCreds: ResolvedCredentialsResult | undefined;
    if (!record.envelope) {
      const creds = resolveRequestCredentials(req, {
        consumeMessageQuota: true,
        blockWhenExhausted: true,
      });
      if (!creds.ok) {
        res.status(creds.status).json({
          error: creds.error,
          ...(creds.shareSummary ? { share: creds.shareSummary } : {}),
        });
        return;
      }
      if (!creds.apiKey || !creds.baseUrl) {
        res.status(401).json({ error: 'Attach your API key and Base URL to run this task now.' });
        return;
      }
      overrideCreds = creds;
    }

    const isServerless = Boolean(process.env.VERCEL);
    if (!isServerless) {
      const runPromise = executeScheduledTaskRecord(record, {
        overrideCreds,
        manualRunNow: true,
      });
      registerRuntimeWaitUntil(runPromise);
      res.status(202).json({ task: toPublicTask(record.task) });
      return;
    }

    await executeScheduledTaskRecord(record, {
      overrideCreds,
      manualRunNow: true,
    });
    res.json({ task: toPublicTask(record.task) });
  });

  app.post('/api/inbox/wipe-keys', (req: Request, res: Response) => {
    ensureTasksLoaded();
    const workspaceId = String(req.query.workspaceId || req.body?.workspaceId || 'default').trim();
    let wipedCount = 0;
    const now = Date.now();

    for (const record of tasksById.values()) {
      if (record.task.workspaceId !== workspaceId) continue;

      const activeAbort = activeTaskAborts.get(record.task.id);
      if (activeAbort) {
        activeAbort.abort();
        activeTaskAborts.delete(record.task.id);
      }

      const hadKey = Boolean(record.envelope) || record.task.hasActiveKey;
      if (hadKey) {
        wipedCount += 1;
      }

      if (record.task.status === 'running' || record.task.status === 'scheduled') {
        record.task.status = 'paused';
        record.task.nextRunAt = null;
      } else if (record.task.status === 'queued') {
        record.task.status = 'cancelled';
        record.task.nextRunAt = null;
      }
      record.envelope = undefined;
      record.task.hasActiveKey = false;
      record.task.keyScrubbedAt = now;
      if (hadKey) {
        broadcastInboxEvent(workspaceId, 'task_updated', toPublicTask(record.task));
      }
    }

    schedulePersistTasks(true);
    const updatedTasks = getWorkspaceTasks(workspaceId);
    broadcastInboxEvent(workspaceId, 'snapshot', { tasks: updatedTasks });
    res.json({ ok: true, wipedCount, tasks: updatedTasks });
  });

  app.delete('/api/inbox/:id', (req: Request, res: Response) => {
    ensureTasksLoaded();
    const workspaceId = String(req.query.workspaceId || 'default').trim();
    const id = String(req.params.id || '').trim();
    const record = tasksById.get(id);
    if (record && record.task.workspaceId === workspaceId) {
      const activeAbort = activeTaskAborts.get(id);
      if (activeAbort) {
        activeAbort.abort();
        activeTaskAborts.delete(id);
      }
      scrubTaskEnvelope(record);
      tasksById.delete(id);
      schedulePersistTasks(true);
      broadcastInboxEvent(workspaceId, 'task_deleted', { id });
    }
    res.json({ ok: true });
  });

  // 4. Instant Hosted App Preview Links (Live Shareable HTML Snapshots)
  interface StoredPreviewRecord {
    id: string;
    projectKey?: string;
    title: string;
    slug: string;
    html: string;
    createdAt: number;
    updatedAt: number;
  }

  const PREVIEWS_FILE = path.join(VELLUM_DATA_DIR, 'vellum-live-previews-v1.json');
  const MAX_STORED_PREVIEWS = 80;
  const previewsById = new Map<string, StoredPreviewRecord>();
  const previewIdByProjectKey = new Map<string, string>();
  let previewsLoadedFromDisk = false;
  let persistPreviewsTimer: ReturnType<typeof setTimeout> | null = null;

  const ensurePreviewsLoaded = () => {
    if (previewsLoadedFromDisk) return;
    previewsLoadedFromDisk = true;
    try {
      if (!fs.existsSync(PREVIEWS_FILE)) return;
      const raw = fs.readFileSync(PREVIEWS_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      for (const item of parsed) {
        if (!item || typeof item !== 'object' || typeof item.id !== 'string' || typeof item.html !== 'string') {
          continue;
        }
        const rec = item as StoredPreviewRecord;
        previewsById.set(rec.id, rec);
        if (rec.projectKey) {
          previewIdByProjectKey.set(rec.projectKey, rec.id);
        }
      }
    } catch {
      // Ignore corrupt or missing temp preview store
    }
  };

  const schedulePersistPreviews = () => {
    if (persistPreviewsTimer) return;
    persistPreviewsTimer = setTimeout(() => {
      persistPreviewsTimer = null;
      try {
        if (previewsById.size > MAX_STORED_PREVIEWS) {
          const ordered = Array.from(previewsById.values()).sort(
            (a, b) => a.updatedAt - b.updatedAt
          );
          for (const entry of ordered) {
            if (previewsById.size <= MAX_STORED_PREVIEWS) break;
            previewsById.delete(entry.id);
            if (entry.projectKey && previewIdByProjectKey.get(entry.projectKey) === entry.id) {
              previewIdByProjectKey.delete(entry.projectKey);
            }
          }
        }
        const records = Array.from(previewsById.values());
        const tmpFile = `${PREVIEWS_FILE}.tmp`;
        fs.writeFileSync(tmpFile, JSON.stringify(records), 'utf8');
        fs.renameSync(tmpFile, PREVIEWS_FILE);
      } catch {
        // Ignore transient temp file errors
      }
    }, 350);
  };

  app.post('/api/previews', (req: Request, res: Response) => {
    ensurePreviewsLoaded();
    const { projectKey, title, slug, html } = req.body || {};

    if (typeof html !== 'string' || !html.trim()) {
      res.status(400).json({ error: 'Compiled HTML content is required.' });
      return;
    }

    if (Buffer.byteLength(html, 'utf8') > 2.5 * 1024 * 1024) {
      res.status(413).json({ error: 'Preview HTML exceeds the 2.5 MB limit.' });
      return;
    }

    const cleanSlug =
      String(slug || 'vellum-app')
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 36) || 'vellum-app';
    const cleanTitle = String(title || 'Vellum Live App').trim().slice(0, 120) || 'Vellum Live App';
    const cleanProjectKey =
      typeof projectKey === 'string' && projectKey.trim()
        ? projectKey.trim().slice(0, 160)
        : undefined;

    const now = Date.now();
    const existingId = cleanProjectKey
      ? previewIdByProjectKey.get(cleanProjectKey)
      : undefined;
    const existingRecord = existingId ? previewsById.get(existingId) : undefined;

    const id =
      existingRecord?.id ||
      `${cleanSlug}-${crypto.randomBytes(3).toString('hex')}`;

    const record: StoredPreviewRecord = {
      id,
      projectKey: cleanProjectKey,
      title: cleanTitle,
      slug: cleanSlug,
      html,
      createdAt: existingRecord?.createdAt || now,
      updatedAt: now,
    };

    previewsById.set(id, record);
    if (cleanProjectKey) {
      previewIdByProjectKey.set(cleanProjectKey, id);
    }
    schedulePersistPreviews();

    res.status(existingRecord ? 200 : 201).json({
      id,
      urlPath: `/api/previews/${id}`,
      shortPath: `/p/${id}`,
      updatedAt: now,
    });
  });

  const serveHostedPreview = (req: Request, res: Response) => {
    ensurePreviewsLoaded();
    const rawId = String(req.params.id || '').trim();
    const record = previewsById.get(rawId);
    if (!record) {
      res
        .status(404)
        .setHeader('Content-Type', 'text/html; charset=utf-8')
        .send(
          `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Preview Not Found</title></head><body style="margin:0;padding:32px;font-family:system-ui,sans-serif;background:#f7f6f0;color:#292524;"><main style="max-width:520px;margin:40px auto;border:1px solid #ded7cc;background:#fbfaf6;padding:24px;"><h1 style="margin:0 0 8px;font-size:20px;">Preview link unavailable</h1><p style="margin:0;color:#78716c;line-height:1.5;">This instant preview has expired or was not found. Re-open the project in Vellum to generate a fresh preview link.</p></main></body></html>`
        );
      return;
    }

    res.status(200);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(record.html);
  };

  app.get('/api/previews/:id', serveHostedPreview);
  app.get('/p/:id', serveHostedPreview);

export default function handler(req: Request, res: Response) {
  if (req.url && !req.url.startsWith('/api')) {
    req.url = `/api${req.url.startsWith('/') ? '' : '/'}${req.url}`;
  }
  return app(req, res);
}
