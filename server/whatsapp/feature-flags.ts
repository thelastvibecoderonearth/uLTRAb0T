import type { Pool } from 'pg';
import { publishWorkerEvent } from './ws-hub.js';

export interface GlobalFeatureFlags {
  aiRepliesEnabled: boolean;
  autoReplyEnabled: boolean;
  interactiveMenuEnabled: boolean;
  statusViewerEnabled: boolean;
  mediaToolsEnabled: boolean;
  groupManagementEnabled: boolean;
  schedulingEnabled: boolean;
  utilitiesEnabled: boolean;
  memoryAndEmotionEnabled: boolean;
  flirtFeatureEnabled: boolean;
  antiDeleteEnabled: boolean;
  viewOnceSaverEnabled: boolean;
  pairingCodeEnabled: boolean;
  qrPairingEnabled: boolean;
  maintenanceMode: boolean;
  updatedAt: string;
}

export const GLOBAL_FEATURE_FLAG_KEYS = [
  'aiRepliesEnabled',
  'autoReplyEnabled',
  'interactiveMenuEnabled',
  'statusViewerEnabled',
  'mediaToolsEnabled',
  'groupManagementEnabled',
  'schedulingEnabled',
  'utilitiesEnabled',
  'memoryAndEmotionEnabled',
  'flirtFeatureEnabled',
  'antiDeleteEnabled',
  'viewOnceSaverEnabled',
  'pairingCodeEnabled',
  'qrPairingEnabled',
  'maintenanceMode',
] as const;

export type GlobalFeatureFlagKey = (typeof GLOBAL_FEATURE_FLAG_KEYS)[number];

export const DEFAULT_GLOBAL_FEATURE_FLAGS: GlobalFeatureFlags = {
  aiRepliesEnabled: true,
  autoReplyEnabled: true,
  interactiveMenuEnabled: true,
  statusViewerEnabled: true,
  mediaToolsEnabled: true,
  groupManagementEnabled: true,
  schedulingEnabled: true,
  utilitiesEnabled: true,
  memoryAndEmotionEnabled: true,
  flirtFeatureEnabled: true,
  antiDeleteEnabled: true,
  viewOnceSaverEnabled: true,
  pairingCodeEnabled: true,
  qrPairingEnabled: true,
  maintenanceMode: false,
  updatedAt: new Date(0).toISOString(),
};

let cachedFlags: { value: GlobalFeatureFlags; expiresAt: number } | null = null;
const FLAGS_CACHE_TTL_MS = 10_000;

function parseSettingObj(raw: unknown): Record<string, unknown> | null {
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
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return null;
}

export function normalizeGlobalFeatureFlags(raw: unknown, base?: GlobalFeatureFlags): GlobalFeatureFlags {
  const obj = parseSettingObj(raw) ?? {};
  const seed = base ?? DEFAULT_GLOBAL_FEATURE_FLAGS;
  const pickBool = (key: GlobalFeatureFlagKey): boolean => {
    const val = obj[key];
    return typeof val === 'boolean' ? val : seed[key];
  };
  return {
    aiRepliesEnabled: pickBool('aiRepliesEnabled'),
    autoReplyEnabled: pickBool('autoReplyEnabled'),
    interactiveMenuEnabled: pickBool('interactiveMenuEnabled'),
    statusViewerEnabled: pickBool('statusViewerEnabled'),
    mediaToolsEnabled: pickBool('mediaToolsEnabled'),
    groupManagementEnabled: pickBool('groupManagementEnabled'),
    schedulingEnabled: pickBool('schedulingEnabled'),
    utilitiesEnabled: pickBool('utilitiesEnabled'),
    memoryAndEmotionEnabled: pickBool('memoryAndEmotionEnabled'),
    flirtFeatureEnabled: pickBool('flirtFeatureEnabled'),
    antiDeleteEnabled: pickBool('antiDeleteEnabled'),
    viewOnceSaverEnabled: pickBool('viewOnceSaverEnabled'),
    pairingCodeEnabled: pickBool('pairingCodeEnabled'),
    qrPairingEnabled: pickBool('qrPairingEnabled'),
    maintenanceMode: pickBool('maintenanceMode'),
    updatedAt: typeof obj.updatedAt === 'string' && obj.updatedAt.trim() ? obj.updatedAt : seed.updatedAt,
  };
}

export function invalidateGlobalFeatureFlagsCache(): void {
  cachedFlags = null;
}

export async function getGlobalFeatureFlags(pool: Pool, forceRefresh = false): Promise<GlobalFeatureFlags> {
  const now = Date.now();
  if (!forceRefresh && cachedFlags && cachedFlags.expiresAt > now) {
    return cachedFlags.value;
  }
  const res = await pool
    .query<{ value: unknown; updated_at: Date | null }>(
      `SELECT value, updated_at FROM system_settings WHERE key = 'global_feature_flags' LIMIT 1`
    )
    .catch(() => ({ rows: [] as Array<{ value: unknown; updated_at: Date | null }> }));

  const row = res.rows[0];
  const flags = normalizeGlobalFeatureFlags(row?.value);
  if (row?.updated_at && flags.updatedAt === DEFAULT_GLOBAL_FEATURE_FLAGS.updatedAt) {
    flags.updatedAt = row.updated_at.toISOString();
  }
  cachedFlags = { value: flags, expiresAt: now + FLAGS_CACHE_TTL_MS };
  return flags;
}

export async function saveGlobalFeatureFlags(
  pool: Pool,
  patch: Record<string, unknown>
): Promise<{ ok: true; flags: GlobalFeatureFlags } | { ok: false; error: string }> {
  const current = await getGlobalFeatureFlags(pool, true);
  let hasKnownField = false;
  for (const key of GLOBAL_FEATURE_FLAG_KEYS) {
    if (key in patch) {
      if (typeof patch[key] !== 'boolean') {
        return { ok: false, error: `Feature flag "${key}" must be a boolean.` };
      }
      hasKnownField = true;
    }
  }
  if (!hasKnownField) {
    return { ok: false, error: 'Provide at least one valid global feature flag to update.' };
  }

  const next = normalizeGlobalFeatureFlags(
    {
      ...patch,
      updatedAt: new Date().toISOString(),
    },
    current
  );

  await pool.query(
    `INSERT INTO system_settings (key, value, updated_at)
     VALUES ('global_feature_flags', $1::jsonb, NOW())
     ON CONFLICT (key)
     DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [JSON.stringify(next)]
  );

  cachedFlags = { value: next, expiresAt: Date.now() + FLAGS_CACHE_TTL_MS };
  publishWorkerEvent({
    type: 'settings.updated',
    payload: { scope: 'global_features', featureFlags: next },
  });
  return { ok: true, flags: next };
}
