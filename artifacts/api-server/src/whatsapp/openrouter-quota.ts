import crypto from 'node:crypto';
import type { Pool } from 'pg';
import { cleanEnv, decryptWorkerSecret, encryptWorkerSecret } from './neon-auth-state.js';
import { sanitizeShortText } from './behavior-store.js';

export const ACTIVE_KEY_BATCH_SIZE = 10;
export const KEY_RECHECK_INTERVAL_HOURS_DEFAULT = 24;

export interface AiControlConfig {
  freeOnlyMode: boolean;
  autoSelectEnabled: boolean;
  useOpenRouterFreeRouter: boolean;
  catalogSyncIntervalMinutes: number;
  testFrequencyMinutes: number;
  maxTestsPerCycle: number;
  keyRecheckIntervalHours: number;
  lastKeyRecheckAt: string | null;
  preferredModelId: string | null;
  taskPreferredModels: Record<string, string>;
  fallbackOrder: string[];
  lastCatalogSyncAt: string | null;
  lastTestCycleAt: string | null;
}

export type OpenRouterPoolKeyStatus =
  | 'ACTIVE'
  | 'QUOTA_EXHAUSTED'
  | 'RATE_LIMITED'
  | 'INVALID'
  | 'DISABLED'
  | 'UNTESTED';

export type OpenRouterKeyPoolTier =
  | 'ACTIVE_10'
  | 'DB_RESERVE'
  | 'EXHAUSTED'
  | 'PAUSED'
  | 'INVALID';

export interface OpenRouterPoolKeyRecord {
  id: string;
  label: string;
  maskedKey: string;
  enabled: boolean;
  priority: number;
  status: OpenRouterPoolKeyStatus;
  poolTier: OpenRouterKeyPoolTier;
  isFreeTier: boolean;
  dailyUsed: number | null;
  dailyLimit: number | null;
  dailyRemaining: number | null;
  usageTotal: number | null;
  usageDaily: number | null;
  limitAmount: number | null;
  limitRemaining: number | null;
  lastHttpStatus: number | null;
  lastError: string | null;
  lastCheckedAt: string | null;
  lastUsedAt: string | null;
  cooldownUntil: string | null;
  createdAt: string;
}

export interface OpenRouterKeyPoolSummary {
  totalKeys: number;
  enabledKeys: number;
  activeKeys: number;
  activeBatchSize: number;
  activeBatchTarget: number;
  reserveKeys: number;
  exhaustedKeys: number;
  invalidKeys: number;
  untestedKeys: number;
  combinedDailyUsed: number;
  combinedDailyLimit: number;
  combinedDailyRemaining: number;
}

export interface OpenRouterQuotaSnapshot {
  checkedAt: string | null;
  keyLabel: string | null;
  hasKey: boolean;
  isFreeTier: boolean;
  dailyUsed: number | null;
  dailyLimit: number | null;
  dailyRemaining: number | null;
  usageTotal: number | null;
  usageDaily: number | null;
  limit: number | null;
  limitRemaining: number | null;
  isQuotaExhausted: boolean;
  rpmUsed: number;
  rpmLimit: number;
  localDailyUsed: number;
  lastError: string | null;
  pausedTestingReason: string | null;
  poolSummary?: OpenRouterKeyPoolSummary;
}

export const DEFAULT_AI_CONTROL_CONFIG: AiControlConfig = {
  freeOnlyMode: true,
  autoSelectEnabled: true,
  useOpenRouterFreeRouter: true,
  catalogSyncIntervalMinutes: 360,
  testFrequencyMinutes: 1440,
  maxTestsPerCycle: 1,
  keyRecheckIntervalHours: 24,
  lastKeyRecheckAt: null,
  preferredModelId: null,
  taskPreferredModels: {},
  fallbackOrder: [
    'nvidia/nemotron-3.5-super-vl:free',
    'google/gemma-4-26b-a4b-it:free',
    'nvidia/nemotron-3.5-lightning:free',
    'nvidia/nemotron-3-ultra-550b-a55b:free',
    'google/gemma-4-31b-it:free',
    'meta/muse-ember-1.1:free',
    'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
    'particle-ai/particle-1:free',
    'recursive/flint-v1.1:free',
    'liquid/lfm-3-1.7b:free',
    'openrouter/free',
  ],
  lastCatalogSyncAt: null,
  lastTestCycleAt: null,
};

let cachedConfig: { value: AiControlConfig; loadedAt: number } | null = null;
let cachedQuota: OpenRouterQuotaSnapshot = {
  checkedAt: null,
  keyLabel: null,
  hasKey: false,
  isFreeTier: true,
  dailyUsed: null,
  dailyLimit: null,
  dailyRemaining: null,
  usageTotal: null,
  usageDaily: null,
  limit: null,
  limitRemaining: null,
  isQuotaExhausted: false,
  rpmUsed: 0,
  rpmLimit: 20,
  localDailyUsed: 0,
  lastError: null,
  pausedTestingReason: null,
};

const rpmTimestamps: number[] = [];
let localDailyDate = new Date().toISOString().slice(0, 10);
let localDailyCalls = 0;
let runtimeDailyExhaustedUntil = 0;
const runtimeKeyExhaustedUntil = new Map<string, number>();
let lastLegacyKeySyncAt = 0;

function parseSettingJson(raw: unknown): Record<string, unknown> | null {
  if (!raw) return null;
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  return typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function normalizeControlConfig(raw: Record<string, unknown> | null): AiControlConfig {
  const obj = raw || {};
  const taskPref: Record<string, string> = {};
  if (obj.taskPreferredModels && typeof obj.taskPreferredModels === 'object' && !Array.isArray(obj.taskPreferredModels)) {
    for (const [k, v] of Object.entries(obj.taskPreferredModels)) {
      if (typeof v === 'string' && v.trim() && v.trim() !== 'auto') {
        const cleanK = sanitizeShortText(k, 50);
        const cleanV = sanitizeShortText(v, 140);
        if (cleanK && cleanV) taskPref[cleanK] = cleanV;
      }
    }
  }
  const fallbackOrder = Array.isArray(obj.fallbackOrder)
    ? obj.fallbackOrder
        .filter((x): x is string => typeof x === 'string' && x.trim().length > 1)
        .map((x) => x.trim())
        .slice(0, 40)
    : [...DEFAULT_AI_CONTROL_CONFIG.fallbackOrder];

  const prefModel =
    typeof obj.preferredModelId === 'string' && obj.preferredModelId.trim() && obj.preferredModelId.trim() !== 'auto'
      ? obj.preferredModelId.trim().slice(0, 140)
      : null;

  return {
    freeOnlyMode: obj.freeOnlyMode === undefined ? true : Boolean(obj.freeOnlyMode),
    autoSelectEnabled: obj.autoSelectEnabled === undefined ? true : Boolean(obj.autoSelectEnabled),
    useOpenRouterFreeRouter:
      obj.useOpenRouterFreeRouter === undefined ? true : Boolean(obj.useOpenRouterFreeRouter),
    catalogSyncIntervalMinutes: clampInt(obj.catalogSyncIntervalMinutes, 360, 15, 1440),
    testFrequencyMinutes: clampInt(obj.testFrequencyMinutes, 1440, 15, 1440),
    maxTestsPerCycle: clampInt(obj.maxTestsPerCycle, 1, 1, 15),
    keyRecheckIntervalHours: clampInt(obj.keyRecheckIntervalHours, 24, 1, 168),
    lastKeyRecheckAt: typeof obj.lastKeyRecheckAt === 'string' ? obj.lastKeyRecheckAt : null,
    preferredModelId: prefModel,
    taskPreferredModels: taskPref,
    fallbackOrder: fallbackOrder.length > 0 ? fallbackOrder : [...DEFAULT_AI_CONTROL_CONFIG.fallbackOrder],
    lastCatalogSyncAt: typeof obj.lastCatalogSyncAt === 'string' ? obj.lastCatalogSyncAt : null,
    lastTestCycleAt: typeof obj.lastTestCycleAt === 'string' ? obj.lastTestCycleAt : null,
  };
}

export async function getAiControlConfig(pool: Pool, forceRefresh = false): Promise<AiControlConfig> {
  if (!forceRefresh && cachedConfig && Date.now() - cachedConfig.loadedAt < 15_000) {
    return cachedConfig.value;
  }
  const res = await pool
    .query<{ value: unknown }>(`SELECT value FROM system_settings WHERE key = 'ai_control_config' LIMIT 1`)
    .catch(() => ({ rows: [] as Array<{ value: unknown }> }));
  const cfg = normalizeControlConfig(parseSettingJson(res.rows[0]?.value));
  cachedConfig = { value: cfg, loadedAt: Date.now() };
  return cfg;
}

export async function saveAiControlConfig(
  pool: Pool,
  patch: Partial<AiControlConfig>
): Promise<AiControlConfig> {
  const current = await getAiControlConfig(pool, true);
  const merged = normalizeControlConfig({
    ...current,
    ...patch,
    taskPreferredModels: patch.taskPreferredModels !== undefined ? patch.taskPreferredModels : current.taskPreferredModels,
    fallbackOrder: patch.fallbackOrder !== undefined ? patch.fallbackOrder : current.fallbackOrder,
  } as unknown as Record<string, unknown>);

  await pool
    .query(
      `INSERT INTO system_settings (key, value, updated_at)
       VALUES ('ai_control_config', $1::jsonb, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [JSON.stringify(merged)]
    )
    .catch(() => {});

  cachedConfig = { value: merged, loadedAt: Date.now() };
  return merged;
}

export function maskApiKey(apiKey: string): string {
  const clean = apiKey.trim();
  if (!clean) return '';
  if (clean.length <= 12) return `${clean.slice(0, 3)}***${clean.slice(-2)}`;
  return `${clean.slice(0, 8)}...${clean.slice(-4)}`;
}

export function hashApiKey(apiKey: string): string {
  return crypto.createHash('sha256').update(apiKey.trim()).digest('hex');
}

function mapPoolKeyRow(row: Record<string, unknown>, poolTier: OpenRouterKeyPoolTier = 'DB_RESERVE'): OpenRouterPoolKeyRecord {
  const toNumOrNull = (val: unknown): number | null => {
    if (val === null || val === undefined) return null;
    const n = Number(val);
    return Number.isFinite(n) ? n : null;
  };
  return {
    id: String(row.id),
    label: String(row.label || 'OpenRouter Key'),
    maskedKey: String(row.masked_key || ''),
    enabled: Boolean(row.enabled),
    priority: Number(row.priority ?? 10),
    status: (String(row.status || 'UNTESTED') as OpenRouterPoolKeyStatus),
    poolTier,
    isFreeTier: row.is_free_tier === undefined ? true : Boolean(row.is_free_tier),
    dailyUsed: toNumOrNull(row.daily_used),
    dailyLimit: toNumOrNull(row.daily_limit),
    dailyRemaining: toNumOrNull(row.daily_remaining),
    usageTotal: toNumOrNull(row.usage_total),
    usageDaily: toNumOrNull(row.usage_daily),
    limitAmount: toNumOrNull(row.limit_amount),
    limitRemaining: toNumOrNull(row.limit_remaining),
    lastHttpStatus: toNumOrNull(row.last_http_status),
    lastError: row.last_error ? String(row.last_error) : null,
    lastCheckedAt: row.last_checked_at ? new Date(String(row.last_checked_at)).toISOString() : null,
    lastUsedAt: row.last_used_at ? new Date(String(row.last_used_at)).toISOString() : null,
    cooldownUntil: row.cooldown_until ? new Date(String(row.cooldown_until)).toISOString() : null,
    createdAt: row.created_at ? new Date(String(row.created_at)).toISOString() : new Date().toISOString(),
  };
}

export async function syncLegacyKeysIntoPool(pool: Pool, force = false): Promise<void> {
  const now = Date.now();
  if (!force && now - lastLegacyKeySyncAt < 60_000) return;
  lastLegacyKeySyncAt = now;

  const seenHashes = new Set<string>();
  const legacyRes = await pool
    .query<{ name: string; encrypted_api_key: string; priority: number }>(
      `SELECT name, encrypted_api_key, priority
       FROM ai_providers
       WHERE provider_type = 'openrouter' AND COALESCE(encrypted_api_key, '') <> ''
       ORDER BY enabled DESC, priority ASC, updated_at DESC NULLS LAST
       LIMIT 30`
    )
    .catch(() => ({ rows: [] as Array<{ name: string; encrypted_api_key: string; priority: number }> }));

  let idx = 0;
  for (const row of legacyRes.rows) {
    try {
      const dec = decryptWorkerSecret(row.encrypted_api_key).trim();
      if (!dec) continue;
      const hash = hashApiKey(dec);
      if (seenHashes.has(hash)) continue;
      seenHashes.add(hash);
      idx += 1;
      const label = idx === 1 ? 'Primary OpenRouter Key' : `Imported Key #${idx}`;
      await pool
        .query(
          `INSERT INTO openrouter_api_keys (label, key_hash, masked_key, encrypted_api_key, enabled, priority, status)
           VALUES ($1, $2, $3, $4, true, $5, 'UNTESTED')
           ON CONFLICT (key_hash) DO NOTHING`,
          [label, hash, maskApiKey(dec), encryptWorkerSecret(dec), Math.max(1, Math.min(100, row.priority || idx))]
        )
        .catch(() => {});
    } catch {
      // skip invalid encrypted blob
    }
  }

  const envKey = cleanEnv('OPENROUTER_API_KEY').trim();
  if (envKey) {
    const hash = hashApiKey(envKey);
    if (!seenHashes.has(hash)) {
      await pool
        .query(
          `INSERT INTO openrouter_api_keys (label, key_hash, masked_key, encrypted_api_key, enabled, priority, status)
           VALUES ($1, $2, $3, $4, true, $5, 'UNTESTED')
           ON CONFLICT (key_hash) DO NOTHING`,
          ['Server Env Key', hash, maskApiKey(envKey), encryptWorkerSecret(envKey), 15]
        )
        .catch(() => {});
    }
  }
}

function isRowCoolingDown(row: { key_hash?: unknown; cooldown_until?: unknown }, nowMs: number): boolean {
  const kh = row.key_hash ? String(row.key_hash) : '';
  const rtExp = kh ? (runtimeKeyExhaustedUntil.get(kh) ?? 0) : 0;
  const dbExp = row.cooldown_until ? Date.parse(String(row.cooldown_until)) : 0;
  return (Number.isFinite(rtExp) && rtExp > nowMs) || (Number.isFinite(dbExp) && dbExp > nowMs);
}

function isRowExhausted(row: { status?: unknown; daily_remaining?: unknown }): boolean {
  const st = String(row.status || 'UNTESTED');
  if (st === 'QUOTA_EXHAUSTED') return true;
  if (row.daily_remaining !== null && row.daily_remaining !== undefined) {
    const rem = Number(row.daily_remaining);
    if (Number.isFinite(rem) && rem <= 0) return true;
  }
  return false;
}

export async function listOpenRouterPoolKeys(pool: Pool): Promise<OpenRouterPoolKeyRecord[]> {
  await syncLegacyKeysIntoPool(pool);
  const res = await pool
    .query<Record<string, unknown>>(
      `SELECT id::text AS id, key_hash, label, masked_key, enabled, priority, status, is_free_tier,
              daily_used, daily_limit, daily_remaining, usage_total, usage_daily,
              limit_amount, limit_remaining, last_http_status, last_error,
              last_checked_at, last_used_at, cooldown_until, created_at
       FROM openrouter_api_keys
       ORDER BY
         enabled DESC,
         CASE status
           WHEN 'ACTIVE' THEN 0
           WHEN 'UNTESTED' THEN 1
           WHEN 'RATE_LIMITED' THEN 2
           WHEN 'QUOTA_EXHAUSTED' THEN 3
           WHEN 'DISABLED' THEN 4
           ELSE 5
         END ASC,
         priority ASC,
         daily_remaining DESC NULLS LAST,
         created_at ASC`
    )
    .catch(() => ({ rows: [] as Array<Record<string, unknown>> }));

  const nowMs = Date.now();
  let active10Count = 0;

  return res.rows.map((row) => {
    const enabled = Boolean(row.enabled);
    const st = String(row.status || 'UNTESTED');
    let tier: OpenRouterKeyPoolTier = 'DB_RESERVE';
    if (!enabled || st === 'DISABLED') {
      tier = 'PAUSED';
    } else if (st === 'INVALID') {
      tier = 'INVALID';
    } else if (isRowExhausted(row) || isRowCoolingDown(row, nowMs)) {
      tier = 'EXHAUSTED';
    } else if (active10Count < ACTIVE_KEY_BATCH_SIZE) {
      tier = 'ACTIVE_10';
      active10Count += 1;
    } else {
      tier = 'DB_RESERVE';
    }
    return mapPoolKeyRow(row, tier);
  });
}

export async function summarizeOpenRouterKeyPool(pool: Pool): Promise<OpenRouterKeyPoolSummary> {
  const keys = await listOpenRouterPoolKeys(pool);
  let enabledKeys = 0;
  let activeKeys = 0;
  let activeBatchSize = 0;
  let reserveKeys = 0;
  let exhaustedKeys = 0;
  let invalidKeys = 0;
  let untestedKeys = 0;
  let combinedDailyUsed = 0;
  let combinedDailyLimit = 0;
  let combinedDailyRemaining = 0;

  for (const k of keys) {
    if (k.enabled) enabledKeys += 1;
    if (k.status === 'ACTIVE' && k.enabled) activeKeys += 1;
    else if (k.status === 'QUOTA_EXHAUSTED') exhaustedKeys += 1;
    else if (k.status === 'INVALID') invalidKeys += 1;
    else if (k.status === 'UNTESTED') untestedKeys += 1;

    if (k.poolTier === 'ACTIVE_10') activeBatchSize += 1;
    else if (k.poolTier === 'DB_RESERVE') reserveKeys += 1;

    if (k.enabled && k.status !== 'INVALID' && k.status !== 'DISABLED') {
      if (typeof k.dailyUsed === 'number') combinedDailyUsed += k.dailyUsed;
      if (typeof k.dailyLimit === 'number') combinedDailyLimit += k.dailyLimit;
      if (typeof k.dailyRemaining === 'number') combinedDailyRemaining += Math.max(0, k.dailyRemaining);
    }
  }

  return {
    totalKeys: keys.length,
    enabledKeys,
    activeKeys,
    activeBatchSize,
    activeBatchTarget: ACTIVE_KEY_BATCH_SIZE,
    reserveKeys,
    exhaustedKeys,
    invalidKeys,
    untestedKeys,
    combinedDailyUsed,
    combinedDailyLimit,
    combinedDailyRemaining,
  };
}

/**
 * Selects up to 10 best healthy/ready keys as the Active Working Batch ("Pick 10"),
 * rotating least-recently-used among those 10 to distribute RPM load. If any of the
 * 10 exceed quota/rate limits, remaining healthy keys from the database reserve (#11+)
 * automatically follow immediately so requests fail over smoothly into DB reserve.
 */
export async function resolveOpenRouterApiKeys(pool: Pool): Promise<string[]> {
  await syncLegacyKeysIntoPool(pool);

  const poolRes = await pool
    .query<{
      encrypted_api_key: string;
      key_hash: string;
      status: string;
      daily_remaining: number | null;
      cooldown_until: string | null;
      last_used_at: string | null;
      priority: number;
    }>(
      `SELECT encrypted_api_key, key_hash, status, daily_remaining, cooldown_until, last_used_at, priority
       FROM openrouter_api_keys
       WHERE enabled = true AND status <> 'INVALID' AND status <> 'DISABLED'
       ORDER BY
         CASE WHEN status = 'ACTIVE' AND (daily_remaining IS NULL OR daily_remaining > 0) THEN 0
              WHEN status = 'UNTESTED' THEN 1
              WHEN status = 'RATE_LIMITED' THEN 2
              WHEN status = 'QUOTA_EXHAUSTED' THEN 4
              ELSE 3 END ASC,
         CASE WHEN cooldown_until IS NULL OR cooldown_until <= NOW() THEN 0 ELSE 1 END ASC,
         priority ASC,
         daily_remaining DESC NULLS LAST,
         created_at ASC`
    )
    .catch(() => ({
      rows: [] as Array<{
        encrypted_api_key: string;
        key_hash: string;
        status: string;
        daily_remaining: number | null;
        cooldown_until: string | null;
        last_used_at: string | null;
        priority: number;
      }>,
    }));

  const now = Date.now();
  const readyRows: Array<{ key: string; lastUsedMs: number }> = [];
  const backupKeys: string[] = [];
  const seen = new Set<string>();

  for (const row of poolRes.rows) {
    try {
      const dec = decryptWorkerSecret(row.encrypted_api_key).trim();
      if (!dec || seen.has(dec)) continue;
      seen.add(dec);
      const isCooling = isRowCoolingDown(row, now);
      const isExhausted = isRowExhausted(row);
      if (!isCooling && !isExhausted) {
        const lu = row.last_used_at ? Date.parse(row.last_used_at) : 0;
        readyRows.push({ key: dec, lastUsedMs: Number.isFinite(lu) ? lu : 0 });
      } else {
        backupKeys.push(dec);
      }
    } catch {
      // ignore corrupted entry
    }
  }

  // Active working batch = first 10 healthy keys (balanced by least-recently-used),
  // followed by remaining DB reserve keys (#11+), then cooling backups as last resort.
  const activeBatch10 = readyRows
    .slice(0, ACTIVE_KEY_BATCH_SIZE)
    .sort((a, b) => a.lastUsedMs - b.lastUsedMs)
    .map((r) => r.key);
  const reserveKeys = readyRows.slice(ACTIVE_KEY_BATCH_SIZE).map((r) => r.key);

  const ordered = readyRows.length > 0 ? [...activeBatch10, ...reserveKeys, ...backupKeys] : backupKeys;
  if (ordered.length > 0) return ordered;

  // Fallback to ai_providers / env if pool table empty
  const res = await pool
    .query<{ encrypted_api_key: string }>(
      `SELECT encrypted_api_key
       FROM ai_providers
       WHERE provider_type = 'openrouter' AND encrypted_api_key <> ''
       ORDER BY enabled DESC, priority ASC, updated_at DESC NULLS LAST
       LIMIT 12`
    )
    .catch(() => ({ rows: [] as Array<{ encrypted_api_key: string }> }));

  for (const row of res.rows) {
    try {
      const dec = decryptWorkerSecret(row.encrypted_api_key).trim();
      if (dec && !seen.has(dec)) {
        seen.add(dec);
        ordered.push(dec);
      }
    } catch {
      // ignore
    }
  }
  const envKey = cleanEnv('OPENROUTER_API_KEY').trim();
  if (envKey && !seen.has(envKey)) {
    ordered.push(envKey);
  }
  return ordered;
}

export async function resolveOpenRouterApiKey(pool: Pool): Promise<string> {
  const keys = await resolveOpenRouterApiKeys(pool);
  return keys[0] || '';
}

export interface ZeroCreditKeyCheckResult {
  ok: boolean;
  status: OpenRouterPoolKeyStatus;
  httpStatus: number | null;
  isFreeTier: boolean;
  dailyUsed: number | null;
  dailyLimit: number | null;
  dailyRemaining: number | null;
  usageTotal: number | null;
  usageDaily: number | null;
  limitAmount: number | null;
  limitRemaining: number | null;
  openRouterLabel: string | null;
  message: string;
}

/**
 * Verifies an OpenRouter API key against GET https://openrouter.ai/api/v1/key.
 * Uses 0 credits and 0 daily free-model requests — never triggers "quota exceeded"
 * chat errors even when free daily chat quota is 0.
 */
export async function verifyOpenRouterKeyZeroCredit(apiKey: string): Promise<ZeroCreditKeyCheckResult> {
  const cleanKey = apiKey.trim();
  if (!cleanKey) {
    return {
      ok: false,
      status: 'INVALID',
      httpStatus: null,
      isFreeTier: true,
      dailyUsed: null,
      dailyLimit: null,
      dailyRemaining: null,
      usageTotal: null,
      usageDaily: null,
      limitAmount: null,
      limitRemaining: null,
      openRouterLabel: null,
      message: 'API key is empty.',
    };
  }

  try {
    const res = await fetch('https://openrouter.ai/api/v1/key', {
      headers: {
        Authorization: `Bearer ${cleanKey}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      const status: OpenRouterPoolKeyStatus =
        res.status === 401 || res.status === 403
          ? 'INVALID'
          : res.status === 429
            ? 'RATE_LIMITED'
            : 'UNTESTED';
      return {
        ok: false,
        status,
        httpStatus: res.status,
        isFreeTier: true,
        dailyUsed: null,
        dailyLimit: null,
        dailyRemaining: null,
        usageTotal: null,
        usageDaily: null,
        limitAmount: null,
        limitRemaining: null,
        openRouterLabel: null,
        message:
          status === 'INVALID'
            ? `Rejected by OpenRouter (HTTP ${res.status})`
            : `HTTP ${res.status}: ${txt.slice(0, 120) || res.statusText}`,
      };
    }

    const payload = (await res.json()) as {
      data?: {
        label?: string;
        is_free_tier?: boolean;
        usage?: number;
        usage_daily?: number;
        limit?: number | null;
        limit_remaining?: number | null;
        free_model_daily_requests?: {
          used?: number;
          limit?: number;
          remaining?: number;
        };
      };
    };

    const d = payload.data || {};
    const fdr = d.free_model_daily_requests;
    const dailyUsed = typeof fdr?.used === 'number' ? fdr.used : null;
    const dailyLimit = typeof fdr?.limit === 'number' ? fdr.limit : null;
    const dailyRemaining = typeof fdr?.remaining === 'number' ? fdr.remaining : null;
    const isFreeTier = d.is_free_tier !== undefined ? Boolean(d.is_free_tier) : true;
    const limitAmount = typeof d.limit === 'number' ? d.limit : null;
    const limitRemaining = typeof d.limit_remaining === 'number' ? d.limit_remaining : null;
    const usageTotal = typeof d.usage === 'number' ? d.usage : null;
    const usageDaily = typeof d.usage_daily === 'number' ? d.usage_daily : null;

    const exhausted =
      (dailyRemaining !== null && dailyRemaining <= 0) ||
      (isFreeTier && limitAmount !== null && limitRemaining !== null && limitRemaining <= 0);

    const status: OpenRouterPoolKeyStatus = exhausted ? 'QUOTA_EXHAUSTED' : 'ACTIVE';
    const message = exhausted
      ? `Valid key, daily free limit reached (${dailyUsed ?? 0}/${dailyLimit ?? 50} used, 0 left today)`
      : dailyRemaining !== null
        ? `Verified active (0 credits spent) · ${dailyRemaining}/${dailyLimit ?? dailyRemaining} free requests left today`
        : limitRemaining !== null
          ? `Verified active (0 credits spent) · $${limitRemaining.toFixed(4)} credit limit remaining`
          : 'Verified active with OpenRouter (0 credits spent)';

    return {
      ok: true,
      status,
      httpStatus: res.status,
      isFreeTier,
      dailyUsed,
      dailyLimit,
      dailyRemaining,
      usageTotal,
      usageDaily,
      limitAmount,
      limitRemaining,
      openRouterLabel: typeof d.label === 'string' && d.label.trim() ? d.label.trim() : null,
      message,
    };
  } catch (err) {
    return {
      ok: false,
      status: 'UNTESTED',
      httpStatus: null,
      isFreeTier: true,
      dailyUsed: null,
      dailyLimit: null,
      dailyRemaining: null,
      usageTotal: null,
      usageDaily: null,
      limitAmount: null,
      limitRemaining: null,
      openRouterLabel: null,
      message: err instanceof Error ? err.message.slice(0, 120) : 'Network timeout contacting OpenRouter',
    };
  }
}

async function applyZeroCreditCheckToRow(pool: Pool, id: string, keyHash: string, check: ZeroCreditKeyCheckResult): Promise<void> {
  if (check.status === 'ACTIVE') {
    runtimeKeyExhaustedUntil.delete(keyHash);
  } else if (check.status === 'QUOTA_EXHAUSTED') {
    runtimeKeyExhaustedUntil.set(keyHash, Date.now() + 20 * 60_000);
  }

  await pool
    .query(
      `UPDATE openrouter_api_keys
       SET status = $1,
           is_free_tier = $2,
           daily_used = $3,
           daily_limit = $4,
           daily_remaining = $5,
           usage_total = $6,
           usage_daily = $7,
           limit_amount = $8,
           limit_remaining = $9,
           last_http_status = $10,
           last_error = $11,
           last_checked_at = NOW(),
           cooldown_until = CASE WHEN $1 = 'ACTIVE' THEN NULL ELSE cooldown_until END,
           updated_at = NOW()
       WHERE id = $12::uuid`,
      [
        check.status,
        check.isFreeTier,
        check.dailyUsed,
        check.dailyLimit,
        check.dailyRemaining,
        check.usageTotal,
        check.usageDaily,
        check.limitAmount,
        check.limitRemaining,
        check.httpStatus,
        check.status === 'ACTIVE' ? null : check.message.slice(0, 220),
        id,
      ]
    )
    .catch(() => {});
}

export interface ParsedKeyCandidate {
  label: string;
  key: string;
  keyHash: string;
  maskedKey: string;
}

export function parseOpenRouterKeysInput(params: {
  rawText?: string;
  keys?: Array<{ label?: string; key?: string }>;
  maxKeys?: number;
}): {
  validKeys: ParsedKeyCandidate[];
  duplicateCount: number;
  invalidLines: string[];
  truncatedCount: number;
} {
  const maxKeys = params.maxKeys ?? 25;
  const candidates: Array<{ label?: string; rawKey: string }> = [];

  if (Array.isArray(params.keys)) {
    for (const item of params.keys) {
      if (!item || typeof item !== 'object') continue;
      const rawKey = typeof item.key === 'string' ? item.key : '';
      const label = typeof item.label === 'string' ? item.label : undefined;
      if (rawKey.trim()) candidates.push({ label, rawKey });
    }
  }

  if (typeof params.rawText === 'string' && params.rawText.trim()) {
    const lines = params.rawText.replace(/\r/g, '\n').split('\n');
    for (const lineRaw of lines) {
      const line = lineRaw.trim();
      if (!line || line.startsWith('#') || line.startsWith('//')) continue;

      // Support: "Label | sk-or-v1-..." or "Label: sk-or-v1-..." or "ENV_VAR=sk-or-v1-..."
      const pipeIdx = line.indexOf('|');
      if (pipeIdx > 0) {
        const left = line.slice(0, pipeIdx).trim();
        const right = line.slice(pipeIdx + 1).trim();
        if (right) {
          candidates.push({ label: left, rawKey: right });
          continue;
        }
      }

      const eqMatch = line.match(/^([A-Za-z0-9 _.-]{1,60})\s*=\s*(.+)$/);
      if (eqMatch) {
        candidates.push({ label: eqMatch[1].trim(), rawKey: eqMatch[2].trim() });
        continue;
      }

      const colonMatch = line.match(/^([A-Za-z0-9 _.-]{1,40}):\s+(sk-[A-Za-z0-9_-]+.*)$/i);
      if (colonMatch) {
        candidates.push({ label: colonMatch[1].trim(), rawKey: colonMatch[2].trim() });
        continue;
      }

      // Support comma or space separated tokens on one line
      const parts = line.split(/[,\s]+/).map((p) => p.trim()).filter(Boolean);
      for (const p of parts) {
        candidates.push({ rawKey: p });
      }
    }
  }

  const validKeys: ParsedKeyCandidate[] = [];
  const seenHashes = new Set<string>();
  const invalidLines: string[] = [];
  let duplicateCount = 0;
  let truncatedCount = 0;

  for (let i = 0; i < candidates.length; i += 1) {
    const cleaned = candidates[i].rawKey
      .replace(/^Bearer\s+/i, '')
      .replace(/^["'`]+|["'`,;]+$/g, '')
      .trim();

    if (!cleaned || cleaned.length < 16 || cleaned.length > 400 || /\s/.test(cleaned)) {
      if (cleaned) invalidLines.push(maskApiKey(cleaned) || '(invalid entry)');
      continue;
    }
    // Accept standard OpenRouter keys (sk-or-...) or valid bearer tokens >= 20 chars
    if (!cleaned.startsWith('sk-or-') && cleaned.length < 24) {
      invalidLines.push(maskApiKey(cleaned));
      continue;
    }

    const keyHash = hashApiKey(cleaned);
    if (seenHashes.has(keyHash)) {
      duplicateCount += 1;
      continue;
    }
    seenHashes.add(keyHash);

    if (validKeys.length >= maxKeys) {
      truncatedCount += 1;
      continue;
    }

    const labelClean = sanitizeShortText(candidates[i].label || '', 60) || `OpenRouter Key ${validKeys.length + 1}`;
    validKeys.push({
      label: labelClean,
      key: cleaned,
      keyHash,
      maskedKey: maskApiKey(cleaned),
    });
  }

  return { validKeys, duplicateCount, invalidLines, truncatedCount };
}

export interface ImportedKeyOutcome {
  id: string;
  label: string;
  maskedKey: string;
  action: 'added' | 'updated';
  check: ZeroCreditKeyCheckResult;
}

export async function importAndTestOpenRouterKeys(
  pool: Pool,
  params: {
    rawText?: string;
    keys?: Array<{ label?: string; key?: string }>;
    autoTest?: boolean;
  }
): Promise<{
  ok: boolean;
  totalValidParsed: number;
  savedCount: number;
  updatedCount: number;
  duplicateInBatchCount: number;
  invalidCount: number;
  truncatedCount: number;
  results: ImportedKeyOutcome[];
  keys: OpenRouterPoolKeyRecord[];
  poolSummary: OpenRouterKeyPoolSummary;
  quota: OpenRouterQuotaSnapshot;
  error?: string;
}> {
  const parsed = parseOpenRouterKeysInput({
    rawText: params.rawText,
    keys: params.keys,
    maxKeys: 25,
  });

  if (parsed.validKeys.length === 0) {
    const [keys, poolSummary] = await Promise.all([
      listOpenRouterPoolKeys(pool),
      summarizeOpenRouterKeyPool(pool),
    ]);
    return {
      ok: false,
      totalValidParsed: 0,
      savedCount: 0,
      updatedCount: 0,
      duplicateInBatchCount: parsed.duplicateCount,
      invalidCount: parsed.invalidLines.length,
      truncatedCount: parsed.truncatedCount,
      results: [],
      keys,
      poolSummary,
      quota: getCachedQuotaSnapshot(),
      error: 'No valid OpenRouter API keys were found in your upload. Expected keys like sk-or-v1-... (one per line).',
    };
  }

  const existingHashesRes = await pool
    .query<{ id: string; key_hash: string }>(
      `SELECT id::text AS id, key_hash FROM openrouter_api_keys WHERE key_hash = ANY($1::text[])`,
      [parsed.validKeys.map((k) => k.keyHash)]
    )
    .catch(() => ({ rows: [] as Array<{ id: string; key_hash: string }> }));
  const existingMap = new Map(existingHashesRes.rows.map((r) => [r.key_hash, r.id]));

  let savedCount = 0;
  let updatedCount = 0;
  const persisted: Array<{ id: string; candidate: ParsedKeyCandidate; action: 'added' | 'updated' }> = [];

  const maxPrioRes = await pool
    .query<{ max_p: number | null }>(`SELECT MAX(priority) AS max_p FROM openrouter_api_keys`)
    .catch(() => ({ rows: [{ max_p: 0 }] }));
  let nextPriority = Math.max(1, Number(maxPrioRes.rows[0]?.max_p || 0) + 1);

  for (const cand of parsed.validKeys) {
    const alreadyExists = existingMap.has(cand.keyHash);
    const enc = encryptWorkerSecret(cand.key);
    const upRes = await pool.query<{ id: string }>(
      `INSERT INTO openrouter_api_keys (
         label, key_hash, masked_key, encrypted_api_key, enabled, priority, status
       )
       VALUES ($1, $2, $3, $4, true, $5, 'UNTESTED')
       ON CONFLICT (key_hash) DO UPDATE SET
         encrypted_api_key = EXCLUDED.encrypted_api_key,
         masked_key = EXCLUDED.masked_key,
         enabled = true,
         updated_at = NOW()
       RETURNING id::text AS id`,
      [cand.label, cand.keyHash, cand.maskedKey, enc, nextPriority]
    );
    const rowId = upRes.rows[0]?.id;
    if (rowId) {
      if (alreadyExists) updatedCount += 1;
      else {
        savedCount += 1;
        nextPriority += 1;
      }
      persisted.push({
        id: rowId,
        candidate: cand,
        action: alreadyExists ? 'updated' : 'added',
      });
    }
  }

  // Fill any OpenRouter provider rows in ai_providers that currently have an empty key
  if (persisted[0]) {
    const firstEnc = encryptWorkerSecret(persisted[0].candidate.key);
    await pool
      .query(
        `UPDATE ai_providers
         SET encrypted_api_key = $1,
             last_status = CASE WHEN last_status = 'needs_key' THEN 'configured' ELSE last_status END,
             updated_at = NOW()
         WHERE provider_type = 'openrouter' AND COALESCE(encrypted_api_key, '') = ''`,
        [firstEnc]
      )
      .catch(() => {});
  }

  const results: ImportedKeyOutcome[] = new Array(persisted.length);
  const autoTest = params.autoTest !== false;

  if (autoTest && persisted.length > 0) {
    const concurrency = 4;
    let cursor = 0;
    const worker = async () => {
      while (cursor < persisted.length) {
        const idx = cursor++;
        const item = persisted[idx];
        const check = await verifyOpenRouterKeyZeroCredit(item.candidate.key);
        await applyZeroCreditCheckToRow(pool, item.id, item.candidate.keyHash, check);
        results[idx] = {
          id: item.id,
          label: item.candidate.label,
          maskedKey: item.candidate.maskedKey,
          action: item.action,
          check,
        };
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, persisted.length) }, () => worker()));
  } else {
    for (let i = 0; i < persisted.length; i += 1) {
      const item = persisted[i];
      results[i] = {
        id: item.id,
        label: item.candidate.label,
        maskedKey: item.candidate.maskedKey,
        action: item.action,
        check: {
          ok: true,
          status: 'UNTESTED',
          httpStatus: null,
          isFreeTier: true,
          dailyUsed: null,
          dailyLimit: null,
          dailyRemaining: null,
          usageTotal: null,
          usageDaily: null,
          limitAmount: null,
          limitRemaining: null,
          openRouterLabel: null,
          message: 'Saved securely (not yet verified).',
        },
      };
    }
  }

  const quota = await fetchOpenRouterKeyQuota(pool, true);
  const [keys, poolSummary] = await Promise.all([
    listOpenRouterPoolKeys(pool),
    summarizeOpenRouterKeyPool(pool),
  ]);

  return {
    ok: true,
    totalValidParsed: parsed.validKeys.length,
    savedCount,
    updatedCount,
    duplicateInBatchCount: parsed.duplicateCount,
    invalidCount: parsed.invalidLines.length,
    truncatedCount: parsed.truncatedCount,
    results,
    keys,
    poolSummary,
    quota,
  };
}

export async function testSingleOpenRouterPoolKey(
  pool: Pool,
  id: string
): Promise<{
  ok: boolean;
  key?: OpenRouterPoolKeyRecord;
  check?: ZeroCreditKeyCheckResult;
  poolSummary?: OpenRouterKeyPoolSummary;
  quota?: OpenRouterQuotaSnapshot;
  error?: string;
}> {
  const rowRes = await pool
    .query<{ id: string; key_hash: string; encrypted_api_key: string }>(
      `SELECT id::text AS id, key_hash, encrypted_api_key FROM openrouter_api_keys WHERE id = $1::uuid LIMIT 1`,
      [id]
    )
    .catch(() => ({ rows: [] as Array<{ id: string; key_hash: string; encrypted_api_key: string }> }));

  if (!rowRes.rows.length) {
    return { ok: false, error: 'OpenRouter API key record not found.' };
  }

  let plainKey = '';
  try {
    plainKey = decryptWorkerSecret(rowRes.rows[0].encrypted_api_key).trim();
  } catch {
    return { ok: false, error: 'Could not decrypt saved API key.' };
  }

  const check = await verifyOpenRouterKeyZeroCredit(plainKey);
  await applyZeroCreditCheckToRow(pool, rowRes.rows[0].id, rowRes.rows[0].key_hash, check);

  const [updatedRes, poolSummary, quota] = await Promise.all([
    pool.query<Record<string, unknown>>(
      `SELECT id::text AS id, label, masked_key, enabled, priority, status, is_free_tier,
              daily_used, daily_limit, daily_remaining, usage_total, usage_daily,
              limit_amount, limit_remaining, last_http_status, last_error,
              last_checked_at, last_used_at, cooldown_until, created_at
       FROM openrouter_api_keys WHERE id = $1::uuid LIMIT 1`,
      [id]
    ),
    summarizeOpenRouterKeyPool(pool),
    fetchOpenRouterKeyQuota(pool, true),
  ]);

  return {
    ok: check.ok,
    key: updatedRes.rows[0] ? mapPoolKeyRow(updatedRes.rows[0]) : undefined,
    check,
    poolSummary,
    quota,
  };
}

export async function testAllOpenRouterPoolKeys(pool: Pool): Promise<{
  ok: boolean;
  testedCount: number;
  activeCount: number;
  exhaustedCount: number;
  invalidCount: number;
  keys: OpenRouterPoolKeyRecord[];
  poolSummary: OpenRouterKeyPoolSummary;
  quota: OpenRouterQuotaSnapshot;
}> {
  await syncLegacyKeysIntoPool(pool, true);
  const rowsRes = await pool
    .query<{ id: string; key_hash: string; encrypted_api_key: string; enabled: boolean }>(
      `SELECT id::text AS id, key_hash, encrypted_api_key, enabled
       FROM openrouter_api_keys
       WHERE enabled = true
       ORDER BY priority ASC, created_at ASC`
    )
    .catch(() => ({ rows: [] as Array<{ id: string; key_hash: string; encrypted_api_key: string; enabled: boolean }> }));

  const rows = rowsRes.rows;
  let activeCount = 0;
  let exhaustedCount = 0;
  let invalidCount = 0;

  let cursor = 0;
  const concurrency = 4;
  const worker = async () => {
    while (cursor < rows.length) {
      const item = rows[cursor++];
      let plainKey = '';
      try {
        plainKey = decryptWorkerSecret(item.encrypted_api_key).trim();
      } catch {
        invalidCount += 1;
        continue;
      }
      const check = await verifyOpenRouterKeyZeroCredit(plainKey);
      await applyZeroCreditCheckToRow(pool, item.id, item.key_hash, check);
      if (check.status === 'ACTIVE') activeCount += 1;
      else if (check.status === 'QUOTA_EXHAUSTED') exhaustedCount += 1;
      else if (check.status === 'INVALID') invalidCount += 1;
    }
  };
  if (rows.length > 0) {
    await Promise.all(Array.from({ length: Math.min(concurrency, rows.length) }, () => worker()));
  }

  const nowIso = new Date().toISOString();
  await saveAiControlConfig(pool, { lastKeyRecheckAt: nowIso }).catch(() => {});

  const quota = await fetchOpenRouterKeyQuota(pool, true);
  const [keys, poolSummary] = await Promise.all([
    listOpenRouterPoolKeys(pool),
    summarizeOpenRouterKeyPool(pool),
  ]);

  return {
    ok: true,
    testedCount: rows.length,
    activeCount,
    exhaustedCount,
    invalidCount,
    keys,
    poolSummary,
    quota,
  };
}

let keyRecheck24hInFlight: Promise<{
  ran: boolean;
  checkedCount: number;
  recoveredCount: number;
  activeCount: number;
  exhaustedCount: number;
}> | null = null;

/**
 * Automatically re-checks every saved enabled OpenRouter key every 24 hours
 * (or any newly added untested key) using OpenRouter's 0-credit GET /api/v1/key
 * endpoint so daily free quotas automatically reset back to ACTIVE after 24h
 * without spending credits or chat quota.
 */
export async function recheckAllKeysDue24h(
  pool: Pool,
  opts?: { force?: boolean }
): Promise<{
  ran: boolean;
  checkedCount: number;
  recoveredCount: number;
  activeCount: number;
  exhaustedCount: number;
}> {
  if (keyRecheck24hInFlight) return keyRecheck24hInFlight;

  keyRecheck24hInFlight = (async () => {
    await syncLegacyKeysIntoPool(pool, Boolean(opts?.force));
    const cfg = await getAiControlConfig(pool);
    const intervalMs = Math.max(1, cfg.keyRecheckIntervalHours || 24) * 3_600_000;
    const lastRecheckMs = cfg.lastKeyRecheckAt ? Date.parse(cfg.lastKeyRecheckAt) : 0;
    const fullCycleDue = Boolean(opts?.force) || !Number.isFinite(lastRecheckMs) || Date.now() - lastRecheckMs >= intervalMs;

    const rowsRes = await pool
      .query<{ id: string; key_hash: string; encrypted_api_key: string; status: string }>(
        fullCycleDue
          ? `SELECT id::text AS id, key_hash, encrypted_api_key, status
             FROM openrouter_api_keys
             WHERE enabled = true AND status <> 'DISABLED'
             ORDER BY priority ASC, created_at ASC`
          : `SELECT id::text AS id, key_hash, encrypted_api_key, status
             FROM openrouter_api_keys
             WHERE enabled = true AND status <> 'DISABLED'
               AND (last_checked_at IS NULL OR last_checked_at < NOW() - ($1::text || ' hours')::interval)
             ORDER BY last_checked_at ASC NULLS FIRST, priority ASC`,
        fullCycleDue ? [] : [String(Math.max(1, cfg.keyRecheckIntervalHours || 24))]
      )
      .catch(() => ({
        rows: [] as Array<{ id: string; key_hash: string; encrypted_api_key: string; status: string }>,
      }));

    if (rowsRes.rows.length === 0) {
      if (fullCycleDue) {
        await saveAiControlConfig(pool, { lastKeyRecheckAt: new Date().toISOString() }).catch(() => {});
      }
      return { ran: false, checkedCount: 0, recoveredCount: 0, activeCount: 0, exhaustedCount: 0 };
    }

    let checkedCount = 0;
    let recoveredCount = 0;
    let activeCount = 0;
    let exhaustedCount = 0;
    let cursor = 0;
    const concurrency = 4;

    const worker = async () => {
      while (cursor < rowsRes.rows.length) {
        const item = rowsRes.rows[cursor++];
        let plainKey = '';
        try {
          plainKey = decryptWorkerSecret(item.encrypted_api_key).trim();
        } catch {
          continue;
        }
        if (!plainKey) continue;
        const check = await verifyOpenRouterKeyZeroCredit(plainKey);
        await applyZeroCreditCheckToRow(pool, item.id, item.key_hash, check);
        checkedCount += 1;
        if (check.status === 'ACTIVE') {
          activeCount += 1;
          if (item.status === 'QUOTA_EXHAUSTED' || item.status === 'RATE_LIMITED') {
            recoveredCount += 1;
          }
        } else if (check.status === 'QUOTA_EXHAUSTED') {
          exhaustedCount += 1;
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, rowsRes.rows.length) }, () => worker()));

    if (fullCycleDue) {
      await saveAiControlConfig(pool, { lastKeyRecheckAt: new Date().toISOString() }).catch(() => {});
    }
    await fetchOpenRouterKeyQuota(pool, true).catch(() => null);

    return { ran: true, checkedCount, recoveredCount, activeCount, exhaustedCount };
  })();

  try {
    return await keyRecheck24hInFlight;
  } finally {
    keyRecheck24hInFlight = null;
  }
}

export async function updateOpenRouterPoolKey(
  pool: Pool,
  id: string,
  patch: { enabled?: boolean; label?: string; priority?: number }
): Promise<OpenRouterPoolKeyRecord | null> {
  const existing = await pool
    .query<Record<string, unknown>>(`SELECT * FROM openrouter_api_keys WHERE id = $1::uuid LIMIT 1`, [id])
    .catch(() => ({ rows: [] as Array<Record<string, unknown>> }));
  if (!existing.rows.length) return null;

  const row = existing.rows[0];
  const enabled = patch.enabled !== undefined ? Boolean(patch.enabled) : Boolean(row.enabled);
  const label = patch.label !== undefined ? sanitizeShortText(patch.label, 60) || String(row.label) : String(row.label);
  const priority =
    patch.priority !== undefined && Number.isFinite(Number(patch.priority))
      ? Math.max(1, Math.min(999, Math.round(Number(patch.priority))))
      : Number(row.priority ?? 10);

  const curStatus = String(row.status || 'UNTESTED');
  const nextStatus = !enabled ? 'DISABLED' : curStatus === 'DISABLED' ? 'UNTESTED' : curStatus;

  const updated = await pool.query<Record<string, unknown>>(
    `UPDATE openrouter_api_keys
     SET enabled = $1,
         label = $2,
         priority = $3,
         status = $4,
         updated_at = NOW()
     WHERE id = $5::uuid
     RETURNING id::text AS id, label, masked_key, enabled, priority, status, is_free_tier,
               daily_used, daily_limit, daily_remaining, usage_total, usage_daily,
               limit_amount, limit_remaining, last_http_status, last_error,
               last_checked_at, last_used_at, cooldown_until, created_at`,
    [enabled, label, priority, nextStatus, id]
  );
  return updated.rows[0] ? mapPoolKeyRow(updated.rows[0]) : null;
}

export async function deleteOpenRouterPoolKey(pool: Pool, id: string): Promise<boolean> {
  const del = await pool
    .query(`DELETE FROM openrouter_api_keys WHERE id = $1::uuid`, [id])
    .catch(() => ({ rowCount: 0 }));
  return (del.rowCount ?? 0) > 0;
}

function pruneRpmWindow(now = Date.now()): number {
  const cutoff = now - 60_000;
  while (rpmTimestamps.length > 0 && rpmTimestamps[0] < cutoff) {
    rpmTimestamps.shift();
  }
  const today = new Date(now).toISOString().slice(0, 10);
  if (today !== localDailyDate) {
    localDailyDate = today;
    localDailyCalls = 0;
  }
  return rpmTimestamps.length;
}

export function recordOpenRouterCall(
  statusCode?: number,
  detailText?: string,
  apiKey?: string,
  pool?: Pool
): void {
  const now = Date.now();
  pruneRpmWindow(now);
  rpmTimestamps.push(now);
  localDailyCalls += 1;
  cachedQuota.rpmUsed = rpmTimestamps.length;
  cachedQuota.localDailyUsed = localDailyCalls;

  const keyHash = apiKey ? hashApiKey(apiKey) : null;
  const isDailyExhaustedErr =
    statusCode === 429 &&
    Boolean(detailText && /per[- ]?day|daily|free[- ]models[- ]per[- ]day|requests per day/i.test(detailText));

  if (keyHash) {
    if (isDailyExhaustedErr) {
      runtimeKeyExhaustedUntil.set(keyHash, now + 20 * 60_000);
      if (pool) {
        void pool
          .query(
            `UPDATE openrouter_api_keys
             SET status = 'QUOTA_EXHAUSTED',
                 daily_remaining = 0,
                 cooldown_until = NOW() + INTERVAL '20 minutes',
                 last_http_status = 429,
                 last_error = $1,
                 last_used_at = NOW(),
                 updated_at = NOW()
             WHERE key_hash = $2`,
            [(detailText || 'Daily free quota reached').slice(0, 200), keyHash]
          )
          .catch(() => {});
      }
    } else if (statusCode === 401 || statusCode === 403) {
      runtimeKeyExhaustedUntil.set(keyHash, now + 60 * 60_000);
      if (pool) {
        void pool
          .query(
            `UPDATE openrouter_api_keys
             SET status = 'INVALID',
                 last_http_status = $1,
                 last_error = $2,
                 last_used_at = NOW(),
                 updated_at = NOW()
             WHERE key_hash = $3`,
            [statusCode, (detailText || 'Rejected by OpenRouter').slice(0, 200), keyHash]
          )
          .catch(() => {});
      }
    } else if (statusCode === 429) {
      runtimeKeyExhaustedUntil.set(keyHash, now + 90_000);
      if (pool) {
        void pool
          .query(
            `UPDATE openrouter_api_keys
             SET status = CASE WHEN status = 'ACTIVE' THEN 'RATE_LIMITED' ELSE status END,
                 cooldown_until = NOW() + INTERVAL '90 seconds',
                 last_http_status = 429,
                 last_used_at = NOW(),
                 updated_at = NOW()
             WHERE key_hash = $1`,
            [keyHash]
          )
          .catch(() => {});
      }
    } else if (statusCode && statusCode >= 200 && statusCode < 300) {
      runtimeKeyExhaustedUntil.delete(keyHash);
      if (pool) {
        void pool
          .query(
            `UPDATE openrouter_api_keys
             SET status = 'ACTIVE',
                 daily_remaining = CASE WHEN daily_remaining IS NOT NULL AND daily_remaining > 0 THEN daily_remaining - 1 ELSE daily_remaining END,
                 daily_used = CASE WHEN daily_used IS NOT NULL THEN daily_used + 1 ELSE daily_used END,
                 cooldown_until = NULL,
                 last_used_at = NOW(),
                 updated_at = NOW()
             WHERE key_hash = $1`,
            [keyHash]
          )
          .catch(() => {});
      }
    }
  }

  if (isDailyExhaustedErr && (!cachedQuota.poolSummary || cachedQuota.poolSummary.activeKeys <= 1)) {
    runtimeDailyExhaustedUntil = now + 20 * 60_000;
    cachedQuota.isQuotaExhausted = true;
    cachedQuota.dailyRemaining = 0;
    cachedQuota.pausedTestingReason = 'OpenRouter daily free-model request quota is exhausted.';
  } else if (statusCode === 402 && !keyHash) {
    runtimeDailyExhaustedUntil = Math.max(runtimeDailyExhaustedUntil, now + 5 * 60_000);
    cachedQuota.pausedTestingReason = 'OpenRouter account reported payment/credit requirement (free-only shield active).';
  }
}

export function getCachedQuotaSnapshot(): OpenRouterQuotaSnapshot {
  const rpmUsed = pruneRpmWindow();
  const runtimeExhausted = Date.now() < runtimeDailyExhaustedUntil;
  const remainingExhausted =
    cachedQuota.dailyRemaining !== null && cachedQuota.dailyRemaining <= 0;
  const limitExhausted =
    cachedQuota.isFreeTier &&
    cachedQuota.limit !== null &&
    cachedQuota.limitRemaining !== null &&
    cachedQuota.limitRemaining <= 0 &&
    (!cachedQuota.poolSummary || cachedQuota.poolSummary.activeKeys === 0);

  return {
    ...cachedQuota,
    rpmUsed,
    localDailyUsed: localDailyCalls,
    isQuotaExhausted: runtimeExhausted || remainingExhausted || limitExhausted || cachedQuota.isQuotaExhausted,
  };
}

export function isRpmHeadroomTight(): boolean {
  const rpm = pruneRpmWindow();
  const keyCount = Math.max(1, cachedQuota.poolSummary?.activeKeys || 1);
  return rpm >= Math.max(14, cachedQuota.rpmLimit * Math.min(keyCount, 4) - 4);
}

export async function fetchOpenRouterKeyQuota(
  pool: Pool,
  forceRefresh = false
): Promise<OpenRouterQuotaSnapshot> {
  const now = Date.now();
  const checkedMs = cachedQuota.checkedAt ? Date.parse(cachedQuota.checkedAt) : 0;
  if (!forceRefresh && Number.isFinite(checkedMs) && now - checkedMs < 60_000) {
    return getCachedQuotaSnapshot();
  }

  if (!cachedQuota.checkedAt) {
    const savedRes = await pool
      .query<{ value: unknown }>(`SELECT value FROM system_settings WHERE key = 'openrouter_quota_snapshot' LIMIT 1`)
      .catch(() => ({ rows: [] as Array<{ value: unknown }> }));
    const saved = parseSettingJson(savedRes.rows[0]?.value);
    if (saved && typeof saved.checkedAt === 'string') {
      cachedQuota = {
        ...cachedQuota,
        checkedAt: saved.checkedAt,
        keyLabel: typeof saved.keyLabel === 'string' ? saved.keyLabel : null,
        hasKey: Boolean(saved.hasKey),
        isFreeTier: saved.isFreeTier !== undefined ? Boolean(saved.isFreeTier) : true,
        dailyUsed: typeof saved.dailyUsed === 'number' ? saved.dailyUsed : null,
        dailyLimit: typeof saved.dailyLimit === 'number' ? saved.dailyLimit : null,
        dailyRemaining: typeof saved.dailyRemaining === 'number' ? saved.dailyRemaining : null,
        usageTotal: typeof saved.usageTotal === 'number' ? saved.usageTotal : null,
        usageDaily: typeof saved.usageDaily === 'number' ? saved.usageDaily : null,
        limit: typeof saved.limit === 'number' ? saved.limit : null,
        limitRemaining: typeof saved.limitRemaining === 'number' ? saved.limitRemaining : null,
        isQuotaExhausted: Boolean(saved.isQuotaExhausted),
        lastError: typeof saved.lastError === 'string' ? saved.lastError : null,
        pausedTestingReason: typeof saved.pausedTestingReason === 'string' ? saved.pausedTestingReason : null,
      };
      const savedMs = Date.parse(saved.checkedAt);
      if (!forceRefresh && Number.isFinite(savedMs) && now - savedMs < 90_000) {
        return getCachedQuotaSnapshot();
      }
    }
  }

  await syncLegacyKeysIntoPool(pool, forceRefresh);
  const candidateKeys = await resolveOpenRouterApiKeys(pool);
  const apiKey = candidateKeys[0] || '';

  if (!apiKey) {
    const poolSummary = await summarizeOpenRouterKeyPool(pool);
    cachedQuota = {
      ...cachedQuota,
      checkedAt: new Date().toISOString(),
      hasKey: false,
      keyLabel: null,
      isQuotaExhausted: false,
      poolSummary,
      lastError: 'No OpenRouter API key configured on server.',
      pausedTestingReason: 'Upload or configure at least one OpenRouter API key to enable discovery & probes.',
    };
    return getCachedQuotaSnapshot();
  }

  // Zero-credit check on stale keys (>24h old or never checked) up to 3 per snapshot refresh
  const uncheckedRes = await pool
    .query<{ id: string; key_hash: string; encrypted_api_key: string }>(
      `SELECT id::text AS id, key_hash, encrypted_api_key
       FROM openrouter_api_keys
       WHERE enabled = true AND (last_checked_at IS NULL OR last_checked_at < NOW() - INTERVAL '24 hours')
       ORDER BY last_checked_at ASC NULLS FIRST, priority ASC
       LIMIT 3`
    )
    .catch(() => ({ rows: [] as Array<{ id: string; key_hash: string; encrypted_api_key: string }> }));

  let primaryCheck: ZeroCreditKeyCheckResult | null = null;
  const checkedHashes = new Set<string>();

  for (const row of uncheckedRes.rows) {
    try {
      const dec = decryptWorkerSecret(row.encrypted_api_key).trim();
      if (!dec) continue;
      checkedHashes.add(row.key_hash);
      const chk = await verifyOpenRouterKeyZeroCredit(dec);
      await applyZeroCreditCheckToRow(pool, row.id, row.key_hash, chk);
      if (row.key_hash === hashApiKey(apiKey)) primaryCheck = chk;
    } catch {
      // ignore
    }
  }

  const primaryHash = hashApiKey(apiKey);
  if (!primaryCheck && !checkedHashes.has(primaryHash)) {
    primaryCheck = await verifyOpenRouterKeyZeroCredit(apiKey);
    const matchRow = await pool
      .query<{ id: string }>(`SELECT id::text AS id FROM openrouter_api_keys WHERE key_hash = $1 LIMIT 1`, [primaryHash])
      .catch(() => ({ rows: [] as Array<{ id: string }> }));
    if (matchRow.rows[0]?.id) {
      await applyZeroCreditCheckToRow(pool, matchRow.rows[0].id, primaryHash, primaryCheck);
    }
  }

  const poolSummary = await summarizeOpenRouterKeyPool(pool);
  const allPoolExhausted =
    poolSummary.enabledKeys > 0 &&
    poolSummary.activeKeys === 0 &&
    poolSummary.untestedKeys === 0 &&
    (poolSummary.exhaustedKeys > 0 || (primaryCheck?.status === 'QUOTA_EXHAUSTED'));

  const dailyUsed = poolSummary.totalKeys > 1 ? poolSummary.combinedDailyUsed : (primaryCheck?.dailyUsed ?? poolSummary.combinedDailyUsed);
  const dailyLimit = poolSummary.totalKeys > 1 ? poolSummary.combinedDailyLimit : (primaryCheck?.dailyLimit ?? poolSummary.combinedDailyLimit);
  const dailyRemaining = poolSummary.totalKeys > 1
    ? poolSummary.combinedDailyRemaining
    : (primaryCheck?.dailyRemaining ?? poolSummary.combinedDailyRemaining);

  const exhausted =
    poolSummary.totalKeys > 1
      ? allPoolExhausted || (poolSummary.combinedDailyLimit > 0 && poolSummary.combinedDailyRemaining <= 0 && poolSummary.activeKeys === 0)
      : Boolean(
          primaryCheck &&
            ((primaryCheck.dailyRemaining !== null && primaryCheck.dailyRemaining <= 0) ||
              (primaryCheck.isFreeTier && primaryCheck.limitAmount !== null && primaryCheck.limitRemaining !== null && primaryCheck.limitRemaining <= 0))
        );

  if (!exhausted) {
    runtimeDailyExhaustedUntil = 0;
  }

  const isFreeTier = primaryCheck?.isFreeTier ?? true;

  cachedQuota = {
    checkedAt: new Date().toISOString(),
    keyLabel:
      poolSummary.totalKeys > 1
        ? `${maskApiKey(apiKey)} (+${poolSummary.totalKeys - 1} in pool)`
        : maskApiKey(apiKey),
    hasKey: true,
    isFreeTier,
    dailyUsed: dailyLimit > 0 ? dailyUsed : (primaryCheck?.dailyUsed ?? null),
    dailyLimit: dailyLimit > 0 ? dailyLimit : (primaryCheck?.dailyLimit ?? null),
    dailyRemaining: dailyLimit > 0 ? dailyRemaining : (primaryCheck?.dailyRemaining ?? null),
    usageTotal: primaryCheck?.usageTotal ?? null,
    usageDaily: primaryCheck?.usageDaily ?? null,
    limit: primaryCheck?.limitAmount ?? null,
    limitRemaining: primaryCheck?.limitRemaining ?? null,
    isQuotaExhausted: exhausted,
    rpmUsed: pruneRpmWindow(),
    rpmLimit: isFreeTier ? 20 : 60,
    localDailyUsed: localDailyCalls,
    lastError: primaryCheck && !primaryCheck.ok && primaryCheck.status === 'INVALID' ? primaryCheck.message : null,
    pausedTestingReason: exhausted
      ? `All configured OpenRouter keys reached their daily free limit (${dailyUsed}/${dailyLimit || 50} used, 0 remaining). Upload fresh keys or wait for reset.`
      : null,
    poolSummary,
  };

  await pool
    .query(
      `INSERT INTO system_settings (key, value, updated_at)
       VALUES ('openrouter_quota_snapshot', $1::jsonb, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [JSON.stringify(cachedQuota)]
    )
    .catch(() => {});

  return getCachedQuotaSnapshot();
}

export function isFreeVariantSlug(modelId: string): boolean {
  const m = modelId.trim().toLowerCase();
  return m === 'openrouter/free' || m.endsWith(':free');
}

export function isProviderAllowedUnderFreeMode(
  providerType: string,
  modelId: string,
  freeOnlyMode: boolean,
  registryVerification?: { freeVerified: boolean; status: string } | null
): boolean {
  if (!freeOnlyMode) return true;
  if (providerType.trim().toLowerCase() !== 'openrouter') return false;
  const m = modelId.trim().toLowerCase();
  if (!m) return false;
  if (registryVerification) {
    if (registryVerification.status === 'NO_LONGER_FREE' || registryVerification.status === 'EXPIRED_REMOVED') {
      return false;
    }
    return registryVerification.freeVerified && isFreeVariantSlug(m);
  }
  return isFreeVariantSlug(m);
}
