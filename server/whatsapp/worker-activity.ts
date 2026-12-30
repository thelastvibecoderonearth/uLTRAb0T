import { logger } from '../lib/logger.js';

export type ActivityCategory = 'vercel' | 'job' | 'whatsapp' | 'system';

export type WorkerActivityEntry = {
  id: number;
  at: string;
  category: ActivityCategory;
  summary: string;
  detail?: string;
  status?: number;
  ok: boolean;
  durationMs?: number;
};

const MAX_ACTIVITY_ENTRIES = 100;
const entries: WorkerActivityEntry[] = [];
let nextId = 1;
let vercelFetchCount = 0;
let lastVercelFetchAt: string | null = null;
let lastVercelEndpoint: string | null = null;

export function recordWorkerActivity(input: {
  category: ActivityCategory;
  summary: string;
  detail?: string;
  status?: number;
  ok: boolean;
  durationMs?: number;
}): void {
  const nowIso = new Date().toISOString();
  const entry: WorkerActivityEntry = {
    id: nextId++,
    at: nowIso,
    category: input.category,
    summary: input.summary.slice(0, 140),
    ...(input.detail ? { detail: input.detail.slice(0, 180) } : {}),
    ...(typeof input.status === 'number' ? { status: input.status } : {}),
    ok: input.ok,
    ...(typeof input.durationMs === 'number' ? { durationMs: Math.round(input.durationMs) } : {}),
  };

  entries.unshift(entry);
  if (entries.length > MAX_ACTIVITY_ENTRIES) {
    entries.length = MAX_ACTIVITY_ENTRIES;
  }

  if (input.category === 'vercel') {
    vercelFetchCount += 1;
    lastVercelFetchAt = nowIso;
    lastVercelEndpoint = entry.summary;
  }

  const logPayload = {
    category: entry.category,
    summary: entry.summary,
    ...(entry.detail ? { detail: entry.detail } : {}),
    ...(typeof entry.status === 'number' ? { status: entry.status } : {}),
    ...(typeof entry.durationMs === 'number' ? { durationMs: entry.durationMs } : {}),
  };
  if (entry.ok) {
    logger.info(logPayload, `[Activity] ${entry.summary}`);
  } else {
    logger.warn(logPayload, `[Activity] ${entry.summary}`);
  }
}

export function clearWorkerActivity(): void {
  entries.length = 0;
}

export function getWorkerActivitySnapshot(): {
  vercelFetchCount: number;
  lastVercelFetchAt: string | null;
  lastVercelEndpoint: string | null;
  entries: WorkerActivityEntry[];
} {
  return {
    vercelFetchCount,
    lastVercelFetchAt,
    lastVercelEndpoint,
    entries: entries.slice(0, 60),
  };
}
