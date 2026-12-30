import crypto from 'node:crypto';
import http from 'node:http';
import QRCode from 'qrcode';
import type { Pool } from 'pg';
import { decryptWorkerSecret, encryptWorkerSecret, inspectEncryptedCredsStatus } from './neon-auth-state.js';
import { getGlobalFeatureFlags, saveGlobalFeatureFlags } from './feature-flags.js';
import {
  ensureCapableOpenRouterPool,
  getDynamicFreeModelsForModality,
  getEffectiveOpenRouterPresets,
  invalidateAiProvidersCache,
  refreshLiveOpenRouterCatalog,
  resolveSharedEncryptedKeyForType,
  runBotDryRunTest,
  runSelfHealingAiCycle,
  testSingleAiProvider,
  upsertAiModelSync,
} from './ai-router.js';
import {
  acknowledgeBudgetAlerts,
  deleteOpenRouterPoolKey,
  fetchOpenRouterKeyQuota,
  getAiControlConfig,
  getAiSpendAndUsageAnalytics,
  importAndTestOpenRouterKeys,
  listOpenRouterPoolKeys,
  maskApiKey,
  saveAiControlConfig,
  summarizeOpenRouterKeyPool,
  testAllOpenRouterPoolKeys,
  testSingleOpenRouterPoolKey,
  updateOpenRouterPoolKey,
} from './openrouter-quota.js';
import {
  INITIAL_OPENROUTER_CANDIDATES,
  listRegistryModels,
  syncOpenRouterCatalog,
  updateRegistryModelAdminConfig,
  type AiTaskType,
} from './openrouter-catalog.js';
import { runDueHealthChecks, runSingleModelTest } from './openrouter-tester.js';
import { AI_TASK_LABELS, describeUserTaskSummary, selectRankedCandidatesForTask } from './ai-selector.js';
import {
  ADMIN_SESSION_DAYS,
  adminPinConfigured,
  claimInitialAdminPinAsync,
  clearAdminSession,
  hasAdminSessionAsync,
  isAdminMutationRequest,
  issueAdminSession,
  needsInitialPinSetup,
  verifyAdminPin,
} from './admin-auth.js';
import { securityHeaders } from './admin-page.js';
import type { WhatsAppSessionManager } from './session-manager.js';
import { clearWorkerActivity, getWorkerActivitySnapshot, recordWorkerActivity } from './worker-activity.js';
import { WORKER_CAPABILITIES, WORKER_VERSION } from './worker-meta.js';
import {
  deleteContactProfileById,
  getBehaviorConfig,
  listContactProfiles,
  listUpcomingReminders,
  saveBehaviorConfig,
  updateContactAdminOverrides,
  validateBehaviorPatch,
  type FlirtLevel,
} from './behavior-store.js';
import {
  getMemoryPdfById,
  listMemoryPdfs,
  runIdleMemoryPdfConsolidation,
} from './memory-pdf-service.js';
import { ensurePlatformTables } from './platform-schema.js';
import {
  importPhoneContacts,
  listUserContacts,
  updateContactPreferences,
  type IdentityResolutionStatus,
  type PhoneContactImportInput,
  type StatusWatchMode,
} from './identity-resolver.js';
import {
  getStatusPreferences,
  listStatuses,
  listStatusReactions,
  saveStatusPreferences,
  type StatusMediaType,
} from './status-service.js';
import {
  cancelScheduledMessage,
  getUserBotSettings,
  listScheduledMessages,
  updateUserBotSettings,
} from './user-settings.js';
import { listDeletedMessages, listViewOnceItems } from './vault-service.js';
import { getWsStats, publishWorkerEvent } from './ws-hub.js';
import { getWorkerInstanceId, getWorkerLeaseOwner } from './worker-lease.js';
import { WORKER_ROUTE_MANIFEST } from './worker-manifest.js';
import {
  discoverWorkerEndpoint,
  getStoredWorkerConfig,
  listWorkerIntegrationHistory,
  runAllSafeRouteTests,
  runSafeRouteTest,
  saveStoredWorkerUrl,
} from './worker-intelligence.js';
import {
  applyApprovedAiPatch,
  dismissAiReport,
  generateAiPatchProposal,
  listWorkerAiReports,
  runAiWorkerEngineeringAnalysis,
  runDeterministicWorkerAudit,
} from './worker-ai-engineer.js';

const MAX_BODY_BYTES = 64 * 1024;
const overviewRecoveryThrottle = new Map<string, number>();

async function readClusterSocketSnapshot(pool: Pool): Promise<{
  remoteLeaderAlive: boolean;
  remoteOpenIds: Set<string>;
  remoteConnectingIds: Set<string>;
}> {
  try {
    const [hbRes, leaseOwner] = await Promise.all([
      pool
        .query<{ value: unknown }>(`SELECT value FROM system_settings WHERE key = 'worker_heartbeat' LIMIT 1`)
        .catch(() => ({ rows: [] as Array<{ value: unknown }> })),
      getWorkerLeaseOwner(pool).catch(() => null),
    ]);
    const raw = hbRes.rows[0]?.value;
    let hb: Record<string, unknown> | null = null;
    if (typeof raw === 'string') {
      try {
        const p: unknown = JSON.parse(raw);
        if (p && typeof p === 'object' && !Array.isArray(p)) hb = p as Record<string, unknown>;
      } catch {
        hb = null;
      }
    } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      hb = raw as Record<string, unknown>;
    }
    const selfId = getWorkerInstanceId();
    const hbOwner = typeof hb?.instanceId === 'string' ? hb.instanceId : '';
    const hbSeenMs = typeof hb?.lastSeenAt === 'string' ? Date.parse(hb.lastSeenAt) : 0;
    const hbFresh = Number.isFinite(hbSeenMs) && Date.now() - hbSeenMs < 40_000;
    const leaseOwnedByOther = Boolean(
      leaseOwner &&
        leaseOwner.ownerId !== selfId &&
        !leaseOwner.released &&
        leaseOwner.expiresAtMs > Date.now()
    );
    const remoteLeaderAlive = Boolean(
      hbFresh &&
        hbOwner &&
        hbOwner !== selfId &&
        (Boolean(hb?.leaderLeaseActive) || (leaseOwnedByOther && leaseOwner?.ownerId === hbOwner))
    );
    const remoteOpenIds = new Set<string>(
      remoteLeaderAlive && Array.isArray(hb?.openSessionIds)
        ? hb.openSessionIds.filter((v): v is string => typeof v === 'string')
        : []
    );
    const remoteConnectingIds = new Set<string>(
      remoteLeaderAlive && Array.isArray(hb?.connectingSessionIds)
        ? hb.connectingSessionIds.filter((v): v is string => typeof v === 'string')
        : []
    );
    return { remoteLeaderAlive, remoteOpenIds, remoteConnectingIds };
  } catch {
    return {
      remoteLeaderAlive: false,
      remoteOpenIds: new Set<string>(),
      remoteConnectingIds: new Set<string>(),
    };
  }
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const providerTypes = new Set(['openrouter', 'openai', 'groq', 'deepseek', 'gemini', 'together', 'custom']);
const providerFields =
  'id::text AS id, name, provider_type, base_url, default_model, priority, enabled, last_status, encrypted_api_key, (encrypted_api_key <> \'\') AS has_api_key';

type JsonObject = Record<string, unknown>;
type AdminConnection = {
  user_id: string;
  session_id: string;
  status: string;
  connection_method: string | null;
  phone_number: string | null;
  pairing_code: string | null;
  pairing_code_expires_at: Date | null;
  qr_code: string | null;
  qr_expires_at: Date | null;
  encrypted_creds: string | null;
  last_error: string | null;
  last_connected_at: Date | null;
  last_activity_at: Date | null;
};

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    ...securityHeaders,
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
  });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: http.IncomingMessage): Promise<JsonObject | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let exceededLimit = false;

    req.on('data', (chunk: Buffer | string) => {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += data.length;
      if (size > MAX_BODY_BYTES) {
        exceededLimit = true;
        chunks.length = 0;
        req.resume();
        reject(new RangeError('Request body is too large.'));
        return;
      }
      if (!exceededLimit) chunks.push(data);
    });
    req.on('end', () => {
      if (exceededLimit) return;
      try {
        const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : null);
      } catch {
        resolve(null);
      }
    });
    req.on('error', reject);
  });
}

async function getBody(req: http.IncomingMessage, res: http.ServerResponse): Promise<JsonObject | null> {
  if (!(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) {
    sendJson(res, 415, { error: 'Send this request as JSON.' });
    return null;
  }
  try {
    const body = await readJsonBody(req);
    if (!body) sendJson(res, 400, { error: 'The request body must be a JSON object.' });
    return body;
  } catch {
    sendJson(res, 413, { error: 'The request body is too large.' });
    return null;
  }
}

function phoneDetails(raw: unknown): { digits: string; candidates: string[] } | null {
  if (typeof raw !== 'string') return null;
  let digits = raw.replace(/\D/g, '');
  if (digits.startsWith('00') && digits.length > 10) {
    digits = digits.slice(2);
  }
  if (digits.length < 9 || digits.length > 15) return null;

  const international =
    digits.startsWith('2540') && digits.length === 13 && (digits[4] === '7' || digits[4] === '1')
      ? `254${digits.slice(4)}`
      : digits.startsWith('0')
        ? `254${digits.slice(1)}`
        : digits;
  const candidates = new Set([digits, international]);
  if (international.startsWith('254') && international.length === 12) {
    candidates.add(`0${international.slice(3)}`);
  }
  return { digits: international, candidates: [...candidates] };
}

async function findAdminUserId(pool: Pool, phoneCandidates: string[]): Promise<string | null | 'ambiguous'> {
  const result = await pool.query<{ id: string }>(
    `SELECT id::text AS id
     FROM users
     WHERE role = 'admin'
       AND status = 'active'
       AND regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g') = ANY($1::text[])
     ORDER BY created_at ASC
     LIMIT 2`,
    [phoneCandidates]
  );
  if (result.rows.length !== 1) return result.rows.length > 1 ? 'ambiguous' : null;
  return result.rows[0].id;
}

async function getConnection(pool: Pool, userId: string): Promise<AdminConnection | null> {
  const result = await pool.query<AdminConnection>(
    `SELECT user_id::text AS user_id, session_id, status, connection_method, phone_number,
            pairing_code, pairing_code_expires_at, qr_code, qr_expires_at, encrypted_creds,
            last_error, last_connected_at, last_activity_at
     FROM bot_connections
     WHERE user_id = $1
     LIMIT 1`,
    [userId]
  );
  return result.rows[0] ?? null;
}

async function getOrCreateConnection(
  pool: Pool,
  userId: string,
  phoneNumber: string
): Promise<AdminConnection> {
  const existing = await getConnection(pool, userId);
  if (existing) return existing;

  const sessionId = `wa_${crypto.randomBytes(6).toString('hex')}_${Date.now().toString(36)}`;
  const inserted = await pool.query<{ session_id: string }>(
    `INSERT INTO bot_connections (user_id, session_id, phone_number, connection_method, status)
     VALUES ($1, $2, $3, 'pairing_code', 'disconnected')
     ON CONFLICT (user_id) DO NOTHING
     RETURNING session_id`,
    [userId, sessionId, phoneNumber]
  );
  const connection = await getConnection(pool, userId);
  if (!connection || (!inserted.rows[0] && !connection.session_id)) {
    throw new Error('Unable to load the WhatsApp connection.');
  }
  return connection;
}

type ProviderRow = {
  id: string;
  name: string;
  provider_type: string;
  base_url: string;
  default_model: string;
  priority: number;
  enabled: boolean;
  last_status: string | null;
  encrypted_api_key: string | null;
  has_api_key: boolean;
};

function safeProvider(row: ProviderRow) {
  let apiKey = '';
  if (row.encrypted_api_key) {
    try {
      apiKey = decryptWorkerSecret(row.encrypted_api_key);
    } catch {
      apiKey = '';
    }
  }
  return {
    id: row.id,
    name: row.name,
    providerType: row.provider_type,
    baseUrl: row.base_url,
    defaultModel: row.default_model,
    priority: row.priority,
    enabled: row.enabled,
    lastStatus: row.last_status ?? (row.has_api_key ? 'configured' : 'needs_key'),
    hasApiKey: row.has_api_key,
    maskedKey: apiKey ? maskApiKey(apiKey) : '',
  };
}

function validateHttpsBaseUrl(baseUrl: string): boolean {
  try {
    const parsedUrl = new URL(baseUrl);
    return (
      parsedUrl.protocol === 'https:' &&
      !parsedUrl.username &&
      !parsedUrl.password &&
      !parsedUrl.search &&
      !parsedUrl.hash
    );
  } catch {
    return false;
  }
}

async function listProviders(pool: Pool, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const u = new URL(req.url || '/', 'http://localhost');
  const targetUserId = u.searchParams.get('userId')?.trim() || '';

  const [result, sharedOr, personalityRes] = await Promise.all([
    pool.query<ProviderRow>(`SELECT ${providerFields} FROM ai_providers ORDER BY priority ASC, name ASC`),
    resolveSharedEncryptedKeyForType(pool, 'openrouter').catch(() => null),
    (targetUserId
      ? pool.query<{ user_id: string; model_id: string | null }>(
          `SELECT user_id::text AS user_id, model_id FROM bot_personalities WHERE user_id = $1 LIMIT 1`,
          [targetUserId]
        )
      : pool.query<{ user_id: string; model_id: string | null }>(
          `SELECT bp.user_id::text AS user_id, bp.model_id
           FROM bot_personalities bp
           LEFT JOIN users u ON u.id = bp.user_id
           ORDER BY CASE WHEN u.role = 'admin' THEN 0 ELSE 1 END, bp.updated_at DESC NULLS LAST
           LIMIT 1`
        )
    ).catch(() => ({ rows: [] as Array<{ user_id: string; model_id: string | null }> })),
  ]);

  let activeUserId = targetUserId || personalityRes.rows[0]?.user_id || '';
  if (!activeUserId) {
    const adminUser = await pool
      .query<{ id: string }>(`SELECT id::text AS id FROM users WHERE status = 'active' ORDER BY CASE WHEN role = 'admin' THEN 0 ELSE 1 END, created_at ASC LIMIT 1`)
      .catch(() => ({ rows: [] as Array<{ id: string }> }));
    activeUserId = adminUser.rows[0]?.id || '';
  }
  const activeSettings = activeUserId ? await getUserBotSettings(pool, activeUserId).catch(() => null) : null;
  const activePersonalityModel = personalityRes.rows[0]?.model_id || null;

  await refreshLiveOpenRouterCatalog().catch(() => null);
  const presets = getEffectiveOpenRouterPresets();

  sendJson(res, 200, {
    providers: result.rows.map(safeProvider),
    fastOpenRouterModels: presets,
    openRouterHasKey: Boolean(sharedOr?.encryptedApiKey),
    activeUserId: activeUserId || null,
    activeBotModel: activeSettings?.aiModel || activePersonalityModel || 'auto',
    activeModalityModels: {
      text: activeSettings?.aiModel || activePersonalityModel || 'auto',
      image: activeSettings?.aiImageModel || 'auto',
      audio: activeSettings?.aiAudioModel || 'auto',
      video: activeSettings?.aiVideoModel || 'auto',
    },
    modalityPresets: {
      text: presets.filter((m) => m.modalities.includes('text')),
      image: presets.filter((m) => m.modalities.includes('image')),
      audio: presets.filter((m) => m.modalities.includes('audio')),
      video: presets.filter((m) => m.modalities.includes('video')),
    },
    freeModalityPools: {
      text: getDynamicFreeModelsForModality('text'),
      image: getDynamicFreeModelsForModality('image'),
      audio: getDynamicFreeModelsForModality('audio'),
      video: getDynamicFreeModelsForModality('video'),
    },
  });
}

async function syncCapableOpenRouterProviders(pool: Pool, body: JsonObject, res: http.ServerResponse): Promise<void> {
  const apiKey = typeof body.apiKey === 'string' ? body.apiKey.replace(/^Bearer\s+/i, '').trim() : '';
  if (apiKey && (apiKey.length < 8 || apiKey.length > 400)) {
    sendJson(res, 400, { error: 'OpenRouter API key must be between 8 and 400 characters.' });
    return;
  }
  const preferFreeFirst = body.preferFreeFirst !== false;
  await refreshLiveOpenRouterCatalog(true).catch(() => null);
  const syncResult = await ensureCapableOpenRouterPool(pool, {
    apiKey: apiKey || undefined,
    forceInsertNeedsKey: false,
    preferFreeFirst,
  });
  invalidateAiProvidersCache();
  const healResult = await runSelfHealingAiCycle(pool, { force: true, reason: 'manual_sync' }).catch(() => ({
    fixedCount: 0,
    verifiedText: [],
    verifiedVision: [],
  }));
  sendJson(res, 200, {
    ok: true,
    ...syncResult,
    selfHeal: healResult,
  });
}

function normalizeModelChoice(raw: unknown): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'auto' || trimmed.toLowerCase() === 'default') return null;
  if (trimmed.length < 2 || trimmed.length > 120 || /\s/.test(trimmed)) return undefined;
  return trimmed;
}

async function selectActiveBotModel(pool: Pool, body: JsonObject, res: http.ServerResponse): Promise<void> {
  await ensurePlatformTables(pool).catch(() => {});
  const textRaw = body.textModel !== undefined ? body.textModel : body.model;
  const textModel = normalizeModelChoice(textRaw);
  const imageModel = normalizeModelChoice(body.imageModel);
  const audioModel = normalizeModelChoice(body.audioModel);
  const videoModel = normalizeModelChoice(body.videoModel);

  if (textRaw !== undefined && textRaw !== null && textModel === undefined) {
    sendJson(res, 400, { error: 'Invalid text model identifier.' });
    return;
  }
  if (body.imageModel !== undefined && body.imageModel !== null && imageModel === undefined) {
    sendJson(res, 400, { error: 'Invalid photo/image model identifier.' });
    return;
  }
  if (body.audioModel !== undefined && body.audioModel !== null && audioModel === undefined) {
    sendJson(res, 400, { error: 'Invalid voice/audio model identifier.' });
    return;
  }
  if (body.videoModel !== undefined && body.videoModel !== null && videoModel === undefined) {
    sendJson(res, 400, { error: 'Invalid video model identifier.' });
    return;
  }

  const targetUserId = typeof body.userId === 'string' && UUID_RE.test(body.userId.trim()) ? body.userId.trim() : null;
  const applyAll = body.applyAll !== false && !targetUserId;

  let userIds: string[] = [];
  if (targetUserId) {
    userIds = [targetUserId];
  } else if (applyAll) {
    const usersRes = await pool
      .query<{ id: string }>(`SELECT id::text AS id FROM users WHERE status = 'active' ORDER BY created_at ASC LIMIT 250`)
      .catch(() => ({ rows: [] as Array<{ id: string }> }));
    userIds = usersRes.rows.map((r) => r.id);
  }
  if (userIds.length === 0) {
    const adminRes = await pool
      .query<{ id: string }>(`SELECT id::text AS id FROM users WHERE status = 'active' ORDER BY CASE WHEN role = 'admin' THEN 0 ELSE 1 END, created_at ASC LIMIT 1`)
      .catch(() => ({ rows: [] as Array<{ id: string }> }));
    userIds = adminRes.rows.map((r) => r.id);
  }

  const settingsPatch: Record<string, string | null> = {};
  if (textRaw !== undefined) settingsPatch.aiModel = textModel ?? null;
  if (body.imageModel !== undefined) settingsPatch.aiImageModel = imageModel ?? null;
  if (body.audioModel !== undefined) settingsPatch.aiAudioModel = audioModel ?? null;
  if (body.videoModel !== undefined) settingsPatch.aiVideoModel = videoModel ?? null;

  for (const uid of userIds) {
    if (Object.keys(settingsPatch).length > 0) {
      await updateUserBotSettings(pool, uid, settingsPatch).catch(() => {});
    }
    if (textRaw !== undefined) {
      await pool
        .query(`UPDATE bot_personalities SET model_id = $1, updated_at = NOW() WHERE user_id = $2`, [
          textModel ?? null,
          uid,
        ])
        .catch(() => {});
    }
  }

  // Also promote matching worker or provided providerId to Priority #1 if a specific text model or providerId was selected
  const explicitProviderId =
    typeof body.providerId === 'string' && UUID_RE.test(body.providerId.trim()) ? body.providerId.trim() : null;
  if (explicitProviderId || (typeof textModel === 'string' && textModel.length > 1)) {
    const matchRes = explicitProviderId
      ? await pool
          .query<{ id: string }>(`SELECT id::text AS id FROM ai_providers WHERE id = $1 LIMIT 1`, [explicitProviderId])
          .catch(() => ({ rows: [] as Array<{ id: string }> }))
      : await pool
          .query<{ id: string }>(
            `SELECT id::text AS id FROM ai_providers WHERE default_model = $1 ORDER BY (encrypted_api_key <> '') DESC, priority ASC LIMIT 1`,
            [textModel]
          )
          .catch(() => ({ rows: [] as Array<{ id: string }> }));
    const promoteId = matchRes.rows[0]?.id;
    if (promoteId) {
      await pool
        .query(`UPDATE ai_providers SET priority = GREATEST(2, priority + 1) WHERE id <> $1 AND priority = 1`, [promoteId])
        .catch(() => {});
      await pool
        .query(`UPDATE ai_providers SET priority = 1, enabled = true, updated_at = NOW() WHERE id = $1`, [promoteId])
        .catch(() => {});
    }
  }
  invalidateAiProvidersCache();
  if (textRaw !== undefined) {
    const ctrlPatch: Record<string, unknown> = { preferredModelId: textModel ?? null };
    if (typeof body.singleModelLock === 'boolean') {
      ctrlPatch.singleModelLock = body.singleModelLock;
    }
    await saveAiControlConfig(pool, ctrlPatch).catch(() => {});
  }

  const primarySettings = userIds[0] ? await getUserBotSettings(pool, userIds[0]).catch(() => null) : null;
  sendJson(res, 200, {
    ok: true,
    updatedUsers: userIds.length,
    activeModalityModels: {
      text: primarySettings?.aiModel || (textModel ?? 'auto'),
      image: primarySettings?.aiImageModel || (imageModel ?? 'auto'),
      audio: primarySettings?.aiAudioModel || (audioModel ?? 'auto'),
      video: primarySettings?.aiVideoModel || (videoModel ?? 'auto'),
    },
  });
}

async function saveProvider(pool: Pool, body: JsonObject, res: http.ServerResponse): Promise<void> {
  const idValue = body.id;
  const id = typeof idValue === 'string' && idValue.trim() ? idValue.trim() : null;
  if (id && !UUID_RE.test(id)) {
    sendJson(res, 400, { error: 'Select a valid existing provider.' });
    return;
  }

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const providerType = typeof body.providerType === 'string' ? body.providerType.trim() : '';
  const baseUrl = typeof body.baseUrl === 'string' ? body.baseUrl.trim() : '';
  const defaultModel = typeof body.defaultModel === 'string' ? body.defaultModel.trim() : '';
  const priority = Number(body.priority);
  const enabled = typeof body.enabled === 'boolean' ? body.enabled : true;
  const clearApiKey = body.clearApiKey === true;
  const apiKeyRaw = body.apiKey;

  if (name.length < 2 || name.length > 60) {
    sendJson(res, 400, { error: 'Provider name must be between 2 and 60 characters.' });
    return;
  }
  if (!providerTypes.has(providerType)) {
    sendJson(res, 400, { error: 'Choose a supported provider type.' });
    return;
  }
  if (defaultModel.length < 2 || defaultModel.length > 120 || /\s/.test(defaultModel)) {
    sendJson(res, 400, { error: 'Enter a model ID without spaces.' });
    return;
  }
  if (!Number.isInteger(priority) || priority < 1 || priority > 100) {
    sendJson(res, 400, { error: 'Priority must be a whole number from 1 to 100.' });
    return;
  }
  if (!validateHttpsBaseUrl(baseUrl)) {
    sendJson(res, 400, { error: 'Provider URLs must use HTTPS and cannot contain credentials or query strings.' });
    return;
  }

  if (apiKeyRaw !== undefined && typeof apiKeyRaw !== 'string') {
    sendJson(res, 400, { error: 'Provider key must be text.' });
    return;
  }
  const apiKey = typeof apiKeyRaw === 'string' ? apiKeyRaw.replace(/^Bearer\s+/i, '').trim() : '';
  if (apiKey && (apiKey.length < 8 || apiKey.length > 400)) {
    sendJson(res, 400, { error: 'Provider key must be between 8 and 400 characters.' });
    return;
  }

  let existingHasKey = false;
  if (id) {
    const existing = await pool.query<{ id: string; has_key: boolean }>(
      'SELECT id::text AS id, (encrypted_api_key <> \'\') AS has_key FROM ai_providers WHERE id = $1 LIMIT 1',
      [id]
    );
    if (!existing.rows.length) {
      sendJson(res, 404, { error: 'That provider no longer exists. Refresh the page and try again.' });
      return;
    }
    existingHasKey = existing.rows[0].has_key;
  }

  const duplicate = await pool.query<{ id: string }>(
    `SELECT id::text AS id
     FROM ai_providers
     WHERE LOWER(name) = LOWER($1)
       AND id IS DISTINCT FROM $2::uuid
     LIMIT 1`,
    [name, id]
  );
  if (duplicate.rows.length) {
    sendJson(res, 409, {
      error: 'An AI worker with that name is already saved. Use a distinct name (for example "OpenRouter 2") or select the existing entry to edit it.',
    });
    return;
  }

  const reuseExistingKey = body.reuseExistingKey !== false;
  let inheritedEncryptedKey: string | null = null;
  if (!clearApiKey && !apiKey && (!id || body.reuseExistingKey === true || !existingHasKey) && reuseExistingKey) {
    const shared = await resolveSharedEncryptedKeyForType(pool, providerType);
    if (shared?.encryptedApiKey) inheritedEncryptedKey = shared.encryptedApiKey;
  }

  const encryptedApiKeyForUpdate = clearApiKey
    ? ''
    : apiKey
      ? encryptWorkerSecret(apiKey)
      : inheritedEncryptedKey;
  const encryptedApiKeyForInsert = apiKey
    ? encryptWorkerSecret(apiKey)
    : inheritedEncryptedKey || '';
  const nextStatus = clearApiKey
    ? 'needs_key'
    : apiKey || existingHasKey || Boolean(inheritedEncryptedKey)
      ? 'configured'
      : 'needs_key';

  let result;
  try {
    result = id
      ? await pool.query<ProviderRow>(
          `UPDATE ai_providers
           SET name = $1,
               provider_type = $2,
               base_url = $3,
               encrypted_api_key = COALESCE($4, encrypted_api_key),
               default_model = $5,
               priority = $6,
               enabled = $7,
               last_status = $8,
               updated_at = NOW()
           WHERE id = $9
           RETURNING ${providerFields}`,
          [name, providerType, baseUrl, encryptedApiKeyForUpdate, defaultModel, priority, enabled, nextStatus, id]
        )
      : await pool.query<ProviderRow>(
          `INSERT INTO ai_providers (name, provider_type, base_url, encrypted_api_key, default_model, priority, enabled, last_status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING ${providerFields}`,
          [name, providerType, baseUrl, encryptedApiKeyForInsert, defaultModel, priority, enabled, nextStatus]
        );
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === '23505') {
      sendJson(res, 409, {
        error: 'This AI worker could not be added because the shared database enforces uniqueness on one of its fields. Try a distinct name or update the existing entry.',
      });
      return;
    }
    throw err;
  }

  const provider = result.rows[0];
  if (!provider) {
    sendJson(res, 500, { error: 'Provider settings could not be saved.' });
    return;
  }
  await upsertAiModelSync(pool, {
    modelId: provider.default_model,
    providerId: provider.id,
    name: `${provider.name} (${provider.default_model})`,
    enabled: provider.enabled,
    isDefault: provider.priority === 1,
  });
  invalidateAiProvidersCache();
  sendJson(res, 200, { ok: true, provider: safeProvider(provider) });
}

async function bulkSaveProviders(pool: Pool, body: JsonObject, res: http.ServerResponse): Promise<void> {
  const providerType = typeof body.providerType === 'string' ? body.providerType.trim() : 'openrouter';
  const baseUrl = typeof body.baseUrl === 'string' ? body.baseUrl.trim() : 'https://openrouter.ai/api/v1';
  const enabled = typeof body.enabled === 'boolean' ? body.enabled : true;
  const sharedApiKeyRaw = typeof body.apiKey === 'string' ? body.apiKey.replace(/^Bearer\s+/i, '').trim() : '';
  const reuseExistingKey = body.reuseExistingKey !== false;
  const skipExisting = body.skipExisting !== false;
  const startPriorityRaw = Number(body.startPriority);
  const startPriority = Number.isInteger(startPriorityRaw) && startPriorityRaw >= 1 && startPriorityRaw <= 100
    ? startPriorityRaw
    : 1;

  if (!providerTypes.has(providerType)) {
    sendJson(res, 400, { error: 'Choose a supported provider type.' });
    return;
  }
  if (!validateHttpsBaseUrl(baseUrl)) {
    sendJson(res, 400, { error: 'Provider URLs must use HTTPS and cannot contain credentials or query strings.' });
    return;
  }
  if (sharedApiKeyRaw && (sharedApiKeyRaw.length < 8 || sharedApiKeyRaw.length > 400)) {
    sendJson(res, 400, { error: 'Shared API key must be between 8 and 400 characters.' });
    return;
  }

  const itemsRaw = Array.isArray(body.items) ? body.items : [];
  if (itemsRaw.length < 1 || itemsRaw.length > 45) {
    sendJson(res, 400, { error: 'Provide between 1 and 45 models to add at once.' });
    return;
  }

  const existingNamesRes = await pool.query<{
    name: string;
    priority: number;
    provider_type: string;
    default_model: string;
  }>(`SELECT name, priority, provider_type, default_model FROM ai_providers`);
  const usedNames = new Set(existingNamesRes.rows.map((r) => r.name.trim().toLowerCase()));
  const existingTypeModels = new Set(
    existingNamesRes.rows.map((r) => `${r.provider_type.trim().toLowerCase()}::${r.default_model.trim().toLowerCase()}`)
  );
  const maxExistingPriority = existingNamesRes.rows.reduce((m, r) => Math.max(m, Number(r.priority) || 1), 0);
  let nextPrio = Math.max(startPriority, maxExistingPriority + (existingNamesRes.rows.length ? 1 : 0));
  if (nextPrio < 1) nextPrio = 1;

  const inheritedShared =
    !sharedApiKeyRaw && reuseExistingKey
      ? await resolveSharedEncryptedKeyForType(pool, providerType)
      : null;

  const makeUniqueName = (rawBase: string): string => {
    const clean = rawBase.trim().slice(0, 54) || 'AI Worker';
    if (!usedNames.has(clean.toLowerCase())) {
      usedNames.add(clean.toLowerCase());
      return clean;
    }
    let idx = 2;
    while (usedNames.has(`${clean} ${idx}`.toLowerCase())) {
      idx += 1;
    }
    const candidate = `${clean} ${idx}`.slice(0, 60);
    usedNames.add(candidate.toLowerCase());
    return candidate;
  };

  const prepared: Array<{
    name: string;
    defaultModel: string;
    priority: number;
    encryptedApiKey: string;
    lastStatus: string;
  }> = [];
  let skippedCount = 0;

  for (let i = 0; i < itemsRaw.length; i += 1) {
    const rawItem = itemsRaw[i];
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
      sendJson(res, 400, { error: `Invalid item at position ${i + 1}.` });
      return;
    }
    const obj = rawItem as JsonObject;
    const defaultModel = typeof obj.defaultModel === 'string' ? obj.defaultModel.trim() : '';
    if (defaultModel.length < 2 || defaultModel.length > 120 || /\s/.test(defaultModel)) {
      sendJson(res, 400, { error: `Model #${i + 1} must be a valid model ID without spaces.` });
      return;
    }
    const modelKey = `${providerType.toLowerCase()}::${defaultModel.toLowerCase()}`;
    if (skipExisting && existingTypeModels.has(modelKey)) {
      skippedCount += 1;
      continue;
    }
    existingTypeModels.add(modelKey);

    const itemKey = typeof obj.apiKey === 'string'
      ? obj.apiKey.replace(/^Bearer\s+/i, '').trim()
      : sharedApiKeyRaw;
    if (itemKey && (itemKey.length < 8 || itemKey.length > 400)) {
      sendJson(res, 400, { error: `API key for ${defaultModel} must be between 8 and 400 characters.` });
      return;
    }
    const rawName = typeof obj.name === 'string' && obj.name.trim()
      ? obj.name.trim()
      : defaultModel.split('/').pop() || `Worker ${i + 1}`;
    const uniqueName = makeUniqueName(rawName);
    const prioRaw = Number(obj.priority);
    const priority = Number.isInteger(prioRaw) && prioRaw >= 1 && prioRaw <= 100
      ? prioRaw
      : Math.min(100, nextPrio);
    nextPrio = Math.min(100, priority + 1);

    const encKey = itemKey
      ? encryptWorkerSecret(itemKey)
      : inheritedShared?.encryptedApiKey || '';

    prepared.push({
      name: uniqueName,
      defaultModel,
      priority,
      encryptedApiKey: encKey,
      lastStatus: encKey ? 'configured' : 'needs_key',
    });
  }

  const client = await pool.connect();
  const created: ProviderRow[] = [];
  try {
    await client.query('BEGIN');
    for (const item of prepared) {
      const inserted = await client.query<ProviderRow>(
        `INSERT INTO ai_providers (name, provider_type, base_url, encrypted_api_key, default_model, priority, enabled, last_status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING ${providerFields}`,
        [item.name, providerType, baseUrl, item.encryptedApiKey, item.defaultModel, item.priority, enabled, item.lastStatus]
      );
      if (inserted.rows[0]) created.push(inserted.rows[0]);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err && typeof err === 'object' && 'code' in err && err.code === '23505') {
      sendJson(res, 409, { error: 'One of the batch entries conflicted with an existing unique field in Neon.' });
      return;
    }
    throw err;
  } finally {
    client.release();
  }

  for (const row of created) {
    await upsertAiModelSync(pool, {
      modelId: row.default_model,
      providerId: row.id,
      name: `${row.name} (${row.default_model})`,
      enabled: row.enabled,
      isDefault: row.priority === 1,
    });
  }
  invalidateAiProvidersCache();

  sendJson(res, 200, {
    ok: true,
    createdCount: created.length,
    skippedCount,
    reusedExistingKeyFrom: inheritedShared?.sourceName || null,
    providers: created.map(safeProvider),
  });
}

async function deleteProvider(pool: Pool, body: JsonObject, res: http.ServerResponse): Promise<void> {
  const id = typeof body.id === 'string' ? body.id.trim() : '';
  if (!UUID_RE.test(id)) {
    sendJson(res, 400, { error: 'Select a valid AI worker to delete.' });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SAVEPOINT sp_models');
    try {
      await client.query('UPDATE ai_models SET provider_id = NULL WHERE provider_id = $1', [id]);
    } catch {
      await client.query('ROLLBACK TO SAVEPOINT sp_models');
      await client.query('SAVEPOINT sp_models_del');
      try {
        await client.query('DELETE FROM ai_models WHERE provider_id = $1', [id]);
      } catch {
        await client.query('ROLLBACK TO SAVEPOINT sp_models_del');
      }
    }

    await client.query('SAVEPOINT sp_usage');
    try {
      await client.query('UPDATE ai_usage SET provider_id = NULL WHERE provider_id = $1', [id]);
    } catch {
      await client.query('ROLLBACK TO SAVEPOINT sp_usage');
      await client.query('SAVEPOINT sp_usage_del');
      try {
        await client.query('DELETE FROM ai_usage WHERE provider_id = $1', [id]);
      } catch {
        await client.query('ROLLBACK TO SAVEPOINT sp_usage_del');
      }
    }

    const deleted = await client.query<{ id: string; name: string }>(
      'DELETE FROM ai_providers WHERE id = $1 RETURNING id::text AS id, name',
      [id]
    );
    await client.query('COMMIT');

    if (!deleted.rows.length) {
      sendJson(res, 404, { error: 'That AI worker was already removed.' });
      return;
    }
    invalidateAiProvidersCache();
    sendJson(res, 200, { ok: true, deletedId: deleted.rows[0].id, deletedName: deleted.rows[0].name });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function testProvider(pool: Pool, body: JsonObject, res: http.ServerResponse): Promise<void> {
  const idValue = body.id;
  const id = typeof idValue === 'string' && idValue.trim() ? idValue.trim() : null;
  if (id && !UUID_RE.test(id)) {
    sendJson(res, 400, { error: 'Invalid AI worker ID.' });
    return;
  }

  let dbRow: ProviderRow | null = null;
  if (id) {
    const found = await pool.query<ProviderRow>(
      `SELECT ${providerFields} FROM ai_providers WHERE id = $1 LIMIT 1`,
      [id]
    );
    dbRow = found.rows[0] ?? null;
    if (!dbRow) {
      sendJson(res, 404, { error: 'AI worker not found.' });
      return;
    }
  }

  const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : dbRow?.name || 'AI Worker';
  const providerType =
    typeof body.providerType === 'string' && providerTypes.has(body.providerType.trim())
      ? body.providerType.trim()
      : dbRow?.provider_type || 'openrouter';
  const baseUrl = typeof body.baseUrl === 'string' && body.baseUrl.trim() ? body.baseUrl.trim() : dbRow?.base_url || '';
  const defaultModel =
    typeof body.defaultModel === 'string' && body.defaultModel.trim()
      ? body.defaultModel.trim()
      : dbRow?.default_model || '';
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim().slice(0, 800) : '';

  if (!validateHttpsBaseUrl(baseUrl)) {
    sendJson(res, 400, { error: 'Provider URL must use https:// with no credentials or query strings.' });
    return;
  }
  if (!defaultModel || /\s/.test(defaultModel)) {
    sendJson(res, 400, { error: 'Enter a valid Default Model ID before testing.' });
    return;
  }

  let apiKey = typeof body.apiKey === 'string' ? body.apiKey.replace(/^Bearer\s+/i, '').trim() : '';
  if (!apiKey && dbRow?.encrypted_api_key) {
    try {
      apiKey = decryptWorkerSecret(dbRow.encrypted_api_key);
    } catch {
      sendJson(res, 400, { error: 'Stored API key cannot be decrypted. Paste a fresh key and save.' });
      return;
    }
  }
  if (!apiKey && body.reuseExistingKey !== false) {
    const shared = await resolveSharedEncryptedKeyForType(pool, providerType);
    if (shared?.plainApiKey) apiKey = shared.plainApiKey;
  }
  if (!apiKey) {
    sendJson(res, 400, { error: 'This AI worker has no API key yet. Paste an API key first, then tap Test Key.' });
    return;
  }

  const outcome = await testSingleAiProvider({
    name,
    providerType,
    baseUrl,
    defaultModel,
    apiKey,
    prompt,
    pool,
  });

  if (id) {
    await pool
      .query('UPDATE ai_providers SET last_status = $1, updated_at = NOW() WHERE id = $2', [
        outcome.ok ? 'healthy' : 'error',
        id,
      ])
      .catch(() => {});
  }

  sendJson(res, 200, outcome);
}

async function testBot(pool: Pool, body: JsonObject, res: http.ServerResponse): Promise<void> {
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (message.length < 1 || message.length > 2000) {
    sendJson(res, 400, { error: 'Enter a test message (1–2000 characters).' });
    return;
  }
  const phone = phoneDetails(body.phoneNumber);
  const result = await runBotDryRunTest(pool, {
    phoneCandidates: phone?.candidates,
    message,
  });
  sendJson(res, 200, result);
}

async function getWhatsAppStatus(
  pool: Pool,
  manager: WhatsAppSessionManager,
  body: JsonObject,
  res: http.ServerResponse
): Promise<void> {
  const phone = phoneDetails(body.phoneNumber);
  if (!phone) {
    sendJson(res, 400, { error: 'Enter the admin WhatsApp number registered in the main app.' });
    return;
  }

  const userId = await findAdminUserId(pool, phone.candidates);
  if (userId === 'ambiguous') {
    sendJson(res, 409, { error: 'More than one admin account matches that number. Resolve it in the main app first.' });
    return;
  }
  if (!userId) {
    sendJson(res, 404, { error: 'No active admin account in the main app matches that number.' });
    return;
  }

  const connection = await getConnection(pool, userId);
  if (!connection) {
    sendJson(res, 200, {
      exists: false,
      status: 'disconnected',
      activeSessions: manager.activeSocketCount(),
    });
    return;
  }

  const [credsInfo, cluster] = [
    inspectEncryptedCredsStatus(connection.encrypted_creds),
    await readClusterSocketSnapshot(pool),
  ];
  const liveSocket = manager.isSocketOpen(connection.session_id) || cluster.remoteOpenIds.has(connection.session_id);
  let connecting =
    !liveSocket &&
    (manager.isSessionConnecting(connection.session_id) || cluster.remoteConnectingIds.has(connection.session_id));
  if (
    !liveSocket &&
    !connecting &&
    !cluster.remoteLeaderAlive &&
    credsInfo.registered &&
    (connection.status === 'connected' || connection.status === 'reconnecting')
  ) {
    const lastKick = overviewRecoveryThrottle.get(connection.session_id) ?? 0;
    if (Date.now() - lastKick > 15_000) {
      overviewRecoveryThrottle.set(connection.session_id, Date.now());
      void manager.ensureSessionOnline(userId, connection.session_id, 0).catch(() => {});
    }
    connecting = true;
  }

  const now = Date.now();
  const qrIsLive = Boolean(connection.qr_code && connection.qr_expires_at && connection.qr_expires_at.getTime() > now);
  const pairingCodeIsLive = Boolean(
    connection.pairing_code &&
      connection.pairing_code_expires_at &&
      connection.pairing_code_expires_at.getTime() > now
  );
  const qrDataUrl = qrIsLive && connection.qr_code
    ? await QRCode.toDataURL(connection.qr_code, { width: 280, margin: 2 })
    : null;

  sendJson(res, 200, {
    exists: true,
    status: liveSocket ? 'connected' : connection.status,
    liveSocket,
    connecting,
    method: connection.connection_method,
    phoneNumber: connection.phone_number,
    pairingCode: pairingCodeIsLive ? connection.pairing_code : null,
    pairingCodeExpiresAt: pairingCodeIsLive ? connection.pairing_code_expires_at : null,
    qrDataUrl,
    qrExpiresAt: qrIsLive ? connection.qr_expires_at : null,
    hasSavedSession: credsInfo.registered,
    needsAttention: Boolean(connection.last_error),
    lastError: connection.last_error,
    lastConnectedAt: connection.last_connected_at,
    lastActivityAt: connection.last_activity_at,
    activeSessions: manager.activeSocketCount(),
  });
}

async function connectWhatsApp(
  pool: Pool,
  manager: WhatsAppSessionManager,
  body: JsonObject,
  res: http.ServerResponse
): Promise<void> {
  const phone = phoneDetails(body.phoneNumber);
  if (!phone) {
    sendJson(res, 400, { error: 'Enter a valid WhatsApp number.' });
    return;
  }
  const method = body.method === 'qr' ? 'qr' : body.method === 'pairing_code' ? 'pairing_code' : null;
  if (!method) {
    sendJson(res, 400, { error: 'Choose QR or pairing-code linking.' });
    return;
  }

  const flags = await getGlobalFeatureFlags(pool);
  if (method === 'pairing_code' && !flags.pairingCodeEnabled) {
    sendJson(res, 403, { error: 'Pairing-code linking is currently switched OFF by administrator.' });
    return;
  }
  if (method === 'qr' && !flags.qrPairingEnabled) {
    sendJson(res, 403, { error: 'QR pairing is currently switched OFF by administrator.' });
    return;
  }

  const userId = await findAdminUserId(pool, phone.candidates);
  if (userId === 'ambiguous') {
    sendJson(res, 409, { error: 'More than one admin account matches that number. Resolve it in the main app first.' });
    return;
  }
  if (!userId) {
    sendJson(res, 404, { error: 'No active admin account in the main app matches that number.' });
    return;
  }

  const existing = await getConnection(pool, userId);
  if (inspectEncryptedCredsStatus(existing?.encrypted_creds).registered) {
    sendJson(res, 409, { error: 'A saved WhatsApp session exists. Use reconnect, or disconnect it before linking a new device.' });
    return;
  }
  const connection = await getOrCreateConnection(pool, userId, phone.digits);

  try {
    const result = await manager.startSession({
      userId,
      sessionId: connection.session_id,
      method,
      phoneNumber: phone.digits,
      freshAuth: true,
      waitForCodeMs: 20_000,
    });
    const qrDataUrl = result.qr ? await QRCode.toDataURL(result.qr, { width: 280, margin: 2 }) : null;
    sendJson(res, 200, {
      ok: true,
      status: method === 'qr' ? 'waiting_qr' : 'waiting_pairing_code',
      method,
      pairingCode: result.pairingCode ?? null,
      qrDataUrl,
    });
  } catch (err) {
    const msg = err instanceof Error && err.message ? err.message.slice(0, 180) : 'WhatsApp linking could not start. Check worker health and try again.';
    sendJson(res, 502, { error: msg });
  }
}

async function reconnectWhatsApp(
  pool: Pool,
  manager: WhatsAppSessionManager,
  body: JsonObject,
  res: http.ServerResponse
): Promise<void> {
  const phone = phoneDetails(body.phoneNumber);
  if (!phone) {
    sendJson(res, 400, { error: 'Enter the admin WhatsApp number registered in the main app.' });
    return;
  }
  const userId = await findAdminUserId(pool, phone.candidates);
  if (userId === 'ambiguous') {
    sendJson(res, 409, { error: 'More than one admin account matches that number. Resolve it in the main app first.' });
    return;
  }
  if (!userId) {
    sendJson(res, 404, { error: 'No active admin account in the main app matches that number.' });
    return;
  }
  const connection = await getConnection(pool, userId);
  if (!connection) {
    sendJson(res, 404, { error: 'No saved WhatsApp session exists yet. Start a new pairing first.' });
    return;
  }
  if (!inspectEncryptedCredsStatus(connection.encrypted_creds).registered) {
    sendJson(res, 409, { error: 'No registered WhatsApp session exists yet. Start a new pairing instead.' });
    return;
  }

  try {
    await manager.startSession({
      userId,
      sessionId: connection.session_id,
      method: connection.connection_method === 'qr' ? 'qr' : 'pairing_code',
      phoneNumber: connection.phone_number ?? phone.digits,
      freshAuth: false,
      waitForCodeMs: 0,
    });
    sendJson(res, 200, { ok: true, status: 'reconnecting' });
  } catch (err) {
    const msg = err instanceof Error && err.message ? err.message.slice(0, 180) : 'WhatsApp reconnect could not start. Check worker health and try again.';
    sendJson(res, 502, { error: msg });
  }
}

async function disconnectWhatsApp(
  pool: Pool,
  manager: WhatsAppSessionManager,
  body: JsonObject,
  res: http.ServerResponse
): Promise<void> {
  const phone = phoneDetails(body.phoneNumber);
  if (!phone) {
    sendJson(res, 400, { error: 'Enter the admin WhatsApp number registered in the main app.' });
    return;
  }
  const userId = await findAdminUserId(pool, phone.candidates);
  if (userId === 'ambiguous') {
    sendJson(res, 409, { error: 'More than one admin account matches that number. Resolve it in the main app first.' });
    return;
  }
  if (!userId) {
    sendJson(res, 404, { error: 'No active admin account in the main app matches that number.' });
    return;
  }
  const connection = await getConnection(pool, userId);
  if (!connection) {
    sendJson(res, 404, { error: 'No WhatsApp session exists for that admin account.' });
    return;
  }

  try {
    await manager.disconnectSession(connection.session_id, userId);
    sendJson(res, 200, { ok: true, status: 'disconnected' });
  } catch {
    sendJson(res, 502, { error: 'WhatsApp could not be disconnected. Check the worker health and try again.' });
  }
}

async function getAdminOverview(
  pool: Pool,
  manager: WhatsAppSessionManager,
  res: http.ServerResponse
): Promise<void> {
  await ensurePlatformTables(pool).catch(() => {});
  const [fleetRes, trafficRes, jobsRes, retriesRes, providersRes, usersRes, platformRes, featureFlags, cluster] = await Promise.all([
    pool
      .query<{
        session_id: string;
        user_id: string;
        status: string;
        connection_method: string | null;
        phone_number: string | null;
        encrypted_creds: string | null;
        last_error: string | null;
        last_connected_at: Date | null;
        last_activity_at: Date | null;
        metadata: unknown;
        user_role: string | null;
        user_status: string | null;
      }>(
        `SELECT bc.session_id,
                bc.user_id::text AS user_id,
                bc.status,
                bc.connection_method,
                bc.phone_number,
                bc.encrypted_creds,
                bc.last_error,
                bc.last_connected_at,
                bc.last_activity_at,
                bc.metadata,
                u.role AS user_role,
                u.status AS user_status
         FROM bot_connections bc
         LEFT JOIN users u ON u.id = bc.user_id
         ORDER BY bc.last_activity_at DESC NULLS LAST, bc.updated_at DESC NULLS LAST
         LIMIT 250`
      )
      .catch(() => ({
        rows: [] as Array<{
          session_id: string;
          user_id: string;
          status: string;
          connection_method: string | null;
          phone_number: string | null;
          encrypted_creds: string | null;
          last_error: string | null;
          last_connected_at: Date | null;
          last_activity_at: Date | null;
          metadata: unknown;
          user_role: string | null;
          user_status: string | null;
        }>,
      })),
    pool
      .query<{ inbound_24h: string; outbound_24h: string }>(
        `SELECT COUNT(*) FILTER (WHERE direction = 'inbound')::text AS inbound_24h,
                COUNT(*) FILTER (WHERE direction = 'outbound')::text AS outbound_24h
         FROM bot_messages
         WHERE created_at >= NOW() - INTERVAL '24 hours'`
      )
      .catch(() => ({ rows: [{ inbound_24h: '0', outbound_24h: '0' }] })),
    pool
      .query<{ pending: string }>(
        `SELECT COUNT(*)::text AS pending FROM worker_jobs WHERE status IN ('pending', 'processing')`
      )
      .catch(() => ({ rows: [{ pending: '0' }] })),
    pool
      .query<{ pending: string; dead_letter: string }>(
        `SELECT COUNT(*) FILTER (WHERE status IN ('pending', 'processing', 'pending_retry'))::text AS pending,
                COUNT(*) FILTER (WHERE status IN ('failed', 'failed_permanent'))::text AS dead_letter
         FROM bot_failed_messages`
      )
      .catch(() => ({ rows: [{ pending: '0', dead_letter: '0' }] })),
    pool
      .query<{
        total: string;
        enabled: string;
        with_key: string;
        healthy: string;
      }>(
        `SELECT COUNT(*)::text AS total,
                COUNT(*) FILTER (WHERE enabled)::text AS enabled,
                COUNT(*) FILTER (WHERE encrypted_api_key <> '')::text AS with_key,
                COUNT(*) FILTER (WHERE last_status = 'healthy')::text AS healthy
         FROM ai_providers`
      )
      .catch(() => ({ rows: [{ total: '0', enabled: '0', with_key: '0', healthy: '0' }] })),
    pool
      .query<{
        total: string;
        active: string;
        suspended: string;
        sub_active: string;
        sub_trial: string;
      }>(
        `SELECT COUNT(DISTINCT u.id)::text AS total,
                COUNT(DISTINCT u.id) FILTER (WHERE u.status = 'active')::text AS active,
                COUNT(DISTINCT u.id) FILTER (WHERE u.status <> 'active')::text AS suspended,
                COUNT(DISTINCT s.user_id) FILTER (WHERE s.status = 'active')::text AS sub_active,
                COUNT(DISTINCT s.user_id) FILTER (WHERE s.status IN ('trialing', 'pending_trial'))::text AS sub_trial
         FROM users u
         LEFT JOIN subscriptions s ON s.user_id = u.id`
      )
      .catch(() => ({ rows: [{ total: '0', active: '0', suspended: '0', sub_active: '0', sub_trial: '0' }] })),
    pool
      .query<{
        contacts_total: string;
        unresolved_lids: string;
        statuses_24h: string;
        pending_scheduled: string;
      }>(
        `SELECT
           (SELECT COUNT(*)::text FROM whatsapp_contacts WHERE is_group = false) AS contacts_total,
           (SELECT COUNT(*)::text FROM whatsapp_contacts WHERE resolution_status = 'unresolved_lid') AS unresolved_lids,
           (SELECT COUNT(*)::text FROM whatsapp_status_items WHERE expires_at > NOW()) AS statuses_24h,
           (SELECT COUNT(*)::text FROM bot_scheduled_messages WHERE status = 'pending') AS pending_scheduled`
      )
      .catch(() => ({ rows: [{ contacts_total: '0', unresolved_lids: '0', statuses_24h: '0', pending_scheduled: '0' }] })),
    getGlobalFeatureFlags(pool),
    readClusterSocketSnapshot(pool),
  ]);

  let connected = 0;
  let reconnecting = 0;
  let attention = 0;
  let disconnected = 0;
  const stalePhantomIds: string[] = [];

  const connections = fleetRes.rows.map((row) => {
    const localOpen = manager.isSocketOpen(row.session_id);
    const liveSocket = localOpen || cluster.remoteOpenIds.has(row.session_id);
    const hasSavedSession = inspectEncryptedCredsStatus(row.encrypted_creds).registered;
    let effectiveStatus = liveSocket ? 'connected' : row.status;
    let connecting =
      !liveSocket &&
      (manager.isSessionConnecting(row.session_id) || cluster.remoteConnectingIds.has(row.session_id));

    if (!liveSocket && !connecting && !cluster.remoteLeaderAlive && (row.status === 'connected' || row.status === 'reconnecting')) {
      if (!hasSavedSession || row.user_status !== 'active') {
        effectiveStatus = 'disconnected';
        stalePhantomIds.push(row.session_id);
      } else {
        const nowMs = Date.now();
        const lastKick = overviewRecoveryThrottle.get(row.session_id) ?? 0;
        if (nowMs - lastKick > 15_000) {
          overviewRecoveryThrottle.set(row.session_id, nowMs);
          if (overviewRecoveryThrottle.size > 500) overviewRecoveryThrottle.clear();
          void manager
            .ensureSessionOnline(row.user_id, row.session_id, 0)
            .then((resEnsure) => {
              if (
                resEnsure.reason === 'plan_inactive' ||
                resEnsure.reason === 'user_inactive' ||
                resEnsure.reason === 'not_paired' ||
                resEnsure.reason === 'logged_out'
              ) {
                void pool
                  .query(
                    `UPDATE bot_connections SET status = 'disconnected', updated_at = NOW() WHERE session_id = $1 AND status = 'connected'`,
                    [row.session_id]
                  )
                  .catch(() => {});
              }
            })
            .catch(() => {});
        }
        connecting = true;
      }
    }

    if (row.last_error || effectiveStatus === 'error') attention += 1;
    else if (liveSocket || effectiveStatus === 'connected') connected += 1;
    else if (
      connecting ||
      effectiveStatus === 'reconnecting' ||
      effectiveStatus === 'initializing' ||
      effectiveStatus.startsWith('waiting_')
    ) {
      reconnecting += 1;
    } else {
      disconnected += 1;
    }

    let accountName: string | null = null;
    if (row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)) {
      const rawName = (row.metadata as Record<string, unknown>).accountName;
      if (typeof rawName === 'string' && rawName.trim()) accountName = rawName.trim().slice(0, 60);
    }

    return {
      sessionId: row.session_id,
      userId: row.user_id,
      phoneNumber: row.phone_number,
      accountName,
      status: effectiveStatus,
      method: row.connection_method,
      liveSocket,
      connecting,
      hasSavedSession,
      needsAttention: Boolean(row.last_error || effectiveStatus === 'error'),
      lastError: row.last_error ? row.last_error.slice(0, 140) : null,
      lastConnectedAt: row.last_connected_at,
      lastActivityAt: row.last_activity_at,
      userRole: row.user_role,
      userStatus: row.user_status,
    };
  });

  if (stalePhantomIds.length > 0) {
    void pool
      .query(
        `UPDATE bot_connections
         SET status = 'disconnected', updated_at = NOW()
         WHERE session_id = ANY($1::text[])
           AND status IN ('connected', 'reconnecting')`,
        [stalePhantomIds]
      )
      .catch(() => {});
  }

  const trafficRow = trafficRes.rows[0] ?? { inbound_24h: '0', outbound_24h: '0' };
  const provRow = providersRes.rows[0] ?? { total: '0', enabled: '0', with_key: '0', healthy: '0' };
  const usersRow = usersRes.rows[0] ?? { total: '0', active: '0', suspended: '0', sub_active: '0', sub_trial: '0' };
  const platRow = platformRes.rows[0] ?? { contacts_total: '0', unresolved_lids: '0', statuses_24h: '0', pending_scheduled: '0' };
  const totalOpenSockets = cluster.remoteLeaderAlive
    ? Math.max(manager.openSocketCount(), cluster.remoteOpenIds.size)
    : manager.openSocketCount();

  sendJson(res, 200, {
    worker: {
      version: WORKER_VERSION,
      uptimeSec: Math.floor(process.uptime()),
      memoryMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
      activeSockets: Math.max(manager.activeSocketCount(), totalOpenSockets),
      openSockets: totalOpenSockets,
      keepAlive: manager.getKeepAliveStatus(),
      capabilities: WORKER_CAPABILITIES,
    },
    featureFlags,
    fleet: {
      total: connections.length,
      connected,
      reconnecting,
      attention,
      disconnected,
      connections,
    },
    traffic: {
      inbound24h: Number(trafficRow.inbound_24h) || 0,
      outbound24h: Number(trafficRow.outbound_24h) || 0,
      pendingJobs: Number(jobsRes.rows[0]?.pending) || 0,
      pendingRetries: Number(retriesRes.rows[0]?.pending) || 0,
      deadLetterRetries: Number(retriesRes.rows[0]?.dead_letter) || 0,
    },
    providersSummary: {
      total: Number(provRow.total) || 0,
      enabled: Number(provRow.enabled) || 0,
      withKey: Number(provRow.with_key) || 0,
      healthy: Number(provRow.healthy) || 0,
    },
    usersSummary: {
      total: Number(usersRow.total) || 0,
      active: Number(usersRow.active) || 0,
      suspended: Number(usersRow.suspended) || 0,
      subscribedActive: Number(usersRow.sub_active) || 0,
      trialing: Number(usersRow.sub_trial) || 0,
    },
    platformStats: {
      contactsTotal: Number(platRow.contacts_total) || 0,
      unresolvedLids: Number(platRow.unresolved_lids) || 0,
      activeStatuses24h: Number(platRow.statuses_24h) || 0,
      pendingScheduled: Number(platRow.pending_scheduled) || 0,
      wsClients: getWsStats(),
    },
  });
}

async function handleFleetSessionAction(
  pool: Pool,
  manager: WhatsAppSessionManager,
  action: 'ping' | 'reconnect' | 'pause',
  body: JsonObject,
  res: http.ServerResponse
): Promise<void> {
  const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
  if (!sessionId || sessionId.length > 128) {
    sendJson(res, 400, { error: 'Valid sessionId is required.' });
    return;
  }

  const rowRes = await pool.query<{
    user_id: string;
    session_id: string;
    connection_method: string | null;
    phone_number: string | null;
    encrypted_creds: string | null;
  }>(
    `SELECT user_id::text AS user_id,
            session_id,
            connection_method,
            phone_number,
            encrypted_creds
     FROM bot_connections
     WHERE session_id = $1
     LIMIT 1`,
    [sessionId]
  );
  const row = rowRes.rows[0];
  if (!row) {
    sendJson(res, 404, { error: 'WhatsApp session was not found in Neon.' });
    return;
  }

  if (action === 'ping') {
    const result = await manager.pingSession(sessionId, 'admin');
    sendJson(res, 200, { ok: true, result });
    return;
  }

  if (action === 'pause') {
    await manager.pauseSession(sessionId, row.user_id, 'Paused from Admin Console');
    sendJson(res, 200, { ok: true, status: 'disconnected' });
    return;
  }

  if (!inspectEncryptedCredsStatus(row.encrypted_creds).registered) {
    sendJson(res, 409, { error: 'Session has not finished device pairing in Neon yet. Complete pairing first.' });
    return;
  }

  await manager.startSession({
    userId: row.user_id,
    sessionId: row.session_id,
    method: row.connection_method === 'qr' ? 'qr' : 'pairing_code',
    phoneNumber: row.phone_number ?? undefined,
    freshAuth: false,
    waitForCodeMs: 0,
  });
  sendJson(res, 200, { ok: true, status: 'reconnecting' });
}

export async function handleAdminApiRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pool: Pool,
  manager: WhatsAppSessionManager
): Promise<boolean> {
  const pathname = new URL(req.url || '/', 'http://localhost').pathname;
  if (!pathname.startsWith('/admin/api/')) return false;

  if (req.method === 'GET' && pathname === '/admin/api/session') {
    const authenticated = await hasAdminSessionAsync(req, pool);
    sendJson(res, 200, {
      authenticated,
      pinConfigured: adminPinConfigured(),
      needsSetup: needsInitialPinSetup(),
      autoLoginDays: ADMIN_SESSION_DAYS,
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/admin/api/setup-pin') {
    if (!isAdminMutationRequest(req)) {
      sendJson(res, 403, { error: 'This request was blocked. Reload the page and try again.' });
      return true;
    }
    const body = await getBody(req, res);
    if (!body) return true;
    const claimed = await claimInitialAdminPinAsync(pool, body.pin);
    if (claimed === 'already_configured') {
      sendJson(res, 409, { error: 'An admin PIN is already configured. Sign in using the PIN form.' });
      return true;
    }
    if (claimed === 'invalid_format') {
      sendJson(res, 400, { error: 'Enter an admin PIN between 8 and 256 characters.' });
      return true;
    }
    const issued = await issueAdminSession(req, res, pool);
    sendJson(res, 200, { ok: true, authenticated: true, token: issued.token, deviceToken: issued.deviceToken });
    return true;
  }

  if (req.method === 'POST' && pathname === '/admin/api/login') {
    if (!isAdminMutationRequest(req)) {
      recordWorkerActivity({
        category: 'system',
        summary: 'Admin login request blocked by origin check',
        detail: `origin=${String(req.headers.origin || 'none')} host=${String(req.headers.host || 'none')} fwd=${String(req.headers['x-forwarded-host'] || 'none')}`,
        ok: false,
      });
      sendJson(res, 403, { error: 'This request was blocked. Reload the page and try again.' });
      return true;
    }
    const body = await getBody(req, res);
    if (!body) return true;
    const result = verifyAdminPin(body.pin, req);
    if (result === 'unconfigured') {
      sendJson(res, 503, { error: 'Set ADMIN_PIN in your environment variables or create an initial PIN first.' });
      return true;
    }
    if (result === 'locked') {
      sendJson(res, 429, { error: 'Too many incorrect attempts. Wait 15 minutes before trying again.' });
      return true;
    }
    if (result !== 'ok') {
      sendJson(res, 401, { error: 'The admin PIN is incorrect.' });
      return true;
    }
    const issued = await issueAdminSession(req, res, pool);
    sendJson(res, 200, { ok: true, authenticated: true, token: issued.token, deviceToken: issued.deviceToken });
    return true;
  }

  if (req.method === 'POST' && pathname === '/admin/api/logout') {
    if (!isAdminMutationRequest(req)) {
      sendJson(res, 403, { error: 'This request was blocked. Reload the page and try again.' });
      return true;
    }
    await clearAdminSession(req, res, pool);
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (!(await hasAdminSessionAsync(req, pool))) {
    sendJson(res, 401, { error: 'Admin access is required.' });
    return true;
  }

  try {
    if (req.method === 'GET' && pathname === '/admin/api/overview') {
      await getAdminOverview(pool, manager, res);
      return true;
    }

    if (req.method === 'GET' && pathname === '/admin/api/providers') {
      await listProviders(pool, req, res);
      return true;
    }

    if (req.method === 'GET' && pathname === '/admin/api/logs') {
      sendJson(res, 200, {
        ...getWorkerActivitySnapshot(),
        activeSessions: manager.activeSocketCount(),
        connectedSessions: manager.openSocketCount(),
        keepAlive: manager.getKeepAliveStatus(),
      });
      return true;
    }

    if (req.method === 'GET' && pathname === '/admin/api/behavior') {
      const [config, contacts, reminders, memoryPdfs] = await Promise.all([
        getBehaviorConfig(pool),
        listContactProfiles(pool, 100),
        listUpcomingReminders(pool, 30),
        listMemoryPdfs(pool, { limit: 60 }),
      ]);
      sendJson(res, 200, { config, contacts, reminders, memoryPdfs, workerBusy: manager.isWorkerBusy() });
      return true;
    }

    if (req.method === 'GET' && pathname === '/admin/api/memory/pdfs') {
      const reqUrl = new URL(req.url || '/', 'http://localhost');
      const userIdFilter = (reqUrl.searchParams.get('userId') || '').trim() || undefined;
      const pdfs = await listMemoryPdfs(pool, { userId: userIdFilter, limit: 80 });
      sendJson(res, 200, { ok: true, pdfs, workerBusy: manager.isWorkerBusy() });
      return true;
    }

    if (req.method === 'GET' && pathname === '/admin/api/memory/pdf') {
      const reqUrl = new URL(req.url || '/', 'http://localhost');
      const id = (reqUrl.searchParams.get('id') || '').trim();
      if (!id) {
        sendJson(res, 400, { error: 'id is required' });
        return true;
      }
      const item = await getMemoryPdfById(pool, id);
      if (!item) {
        sendJson(res, 404, { error: 'Memory PDF not found.' });
        return true;
      }
      const safeName = (item.contactName || item.remoteJid || 'contact-memory')
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60) || 'contact-memory';
      res.writeHead(200, {
        ...securityHeaders,
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${safeName}-memory.pdf"`,
        'Content-Length': String(item.pdfBuffer.length),
      });
      res.end(item.pdfBuffer);
      return true;
    }

    if (req.method === 'GET' && pathname === '/admin/api/features') {
      const featureFlags = await getGlobalFeatureFlags(pool);
      sendJson(res, 200, { featureFlags });
      return true;
    }

    if (req.method === 'GET' && pathname === '/admin/api/users') {
      const usersRes = await pool
        .query<{
          id: string;
          name: string | null;
          email: string | null;
          phone: string | null;
          role: string;
          status: string;
          sub_status: string | null;
          trial_ends_at: Date | null;
          current_period_end: Date | null;
          session_id: string | null;
          wa_status: string | null;
        }>(
          `SELECT u.id::text AS id,
                  u.name,
                  u.email,
                  u.phone,
                  u.role,
                  u.status,
                  s.status AS sub_status,
                  s.trial_ends_at,
                  s.current_period_end,
                  bc.session_id,
                  bc.status AS wa_status
           FROM users u
           LEFT JOIN subscriptions s ON s.user_id = u.id
           LEFT JOIN bot_connections bc ON bc.user_id = u.id
           ORDER BY u.created_at DESC NULLS LAST
           LIMIT 200`
        )
        .catch(() => ({
          rows: [] as Array<{
            id: string;
            name: string | null;
            email: string | null;
            phone: string | null;
            role: string;
            status: string;
            sub_status: string | null;
            trial_ends_at: Date | null;
            current_period_end: Date | null;
            session_id: string | null;
            wa_status: string | null;
          }>,
        }));
      const cluster = await readClusterSocketSnapshot(pool);
      sendJson(res, 200, {
        users: usersRes.rows.map((u) => {
          const live = u.session_id
            ? manager.isSocketOpen(u.session_id) || cluster.remoteOpenIds.has(u.session_id)
            : false;
          const connecting = u.session_id
            ? !live &&
              (manager.isSessionConnecting(u.session_id) || cluster.remoteConnectingIds.has(u.session_id))
            : false;
          return {
            id: u.id,
            name: u.name,
            email: u.email,
            phone: u.phone,
            role: u.role,
            status: u.status,
            subscriptionStatus: u.sub_status || 'none',
            trialEndsAt: u.trial_ends_at,
            currentPeriodEnd: u.current_period_end,
            sessionId: u.session_id,
            waStatus: live ? 'connected' : u.wa_status || 'none',
            liveSocket: live,
            connecting,
          };
        }),
      });
      return true;
    }

    if (req.method === 'GET' && pathname === '/admin/api/contacts') {
      await ensurePlatformTables(pool).catch(() => {});
      const u = new URL(req.url || '/', 'http://localhost');
      const userId = u.searchParams.get('userId')?.trim() || undefined;
      const search = u.searchParams.get('search')?.trim() || undefined;
      const resStatus = u.searchParams.get('resolutionStatus')?.trim() || '';
      const watchMode = u.searchParams.get('statusWatchMode')?.trim() || '';
      const out = await listUserContacts(pool, {
        userId,
        search,
        resolutionStatus:
          resStatus === 'resolved' || resStatus === 'unresolved_lid' || resStatus === 'group'
            ? (resStatus as IdentityResolutionStatus)
            : undefined,
        statusWatchMode:
          watchMode === 'default' || watchMode === 'watch' || watchMode === 'exclude'
            ? (watchMode as StatusWatchMode)
            : undefined,
        limit: 120,
      });
      sendJson(res, 200, out);
      return true;
    }

    if (req.method === 'GET' && pathname === '/admin/api/statuses') {
      await ensurePlatformTables(pool).catch(() => {});
      const u = new URL(req.url || '/', 'http://localhost');
      const userId = u.searchParams.get('userId')?.trim() || undefined;
      const mediaRaw = u.searchParams.get('mediaType')?.trim() || '';
      const contactQuery = u.searchParams.get('contactQuery')?.trim() || undefined;
      const [out, preferences] = await Promise.all([
        listStatuses(pool, {
          userId,
          mediaType:
            mediaRaw === 'text' || mediaRaw === 'image' || mediaRaw === 'video' || mediaRaw === 'audio'
              ? (mediaRaw as StatusMediaType)
              : undefined,
          contactQuery,
          limit: 60,
        }),
        userId ? getStatusPreferences(pool, userId) : Promise.resolve(null),
      ]);
      sendJson(res, 200, { ...out, preferences });
      return true;
    }

    if (req.method === 'GET' && pathname === '/admin/api/statuses/reactions') {
      await ensurePlatformTables(pool).catch(() => {});
      const u = new URL(req.url || '/', 'http://localhost');
      const userId = u.searchParams.get('userId')?.trim() || undefined;
      const out = await listStatusReactions(pool, { userId, limit: 50 });
      sendJson(res, 200, out);
      return true;
    }

    if (req.method === 'GET' && pathname === '/admin/api/view-once') {
      await ensurePlatformTables(pool).catch(() => {});
      const u = new URL(req.url || '/', 'http://localhost');
      const userId = u.searchParams.get('userId')?.trim() || undefined;
      const out = await listViewOnceItems(pool, { userId, limit: 40, includeMedia: true });
      sendJson(res, 200, out);
      return true;
    }

    if (req.method === 'GET' && pathname === '/admin/api/anti-delete') {
      await ensurePlatformTables(pool).catch(() => {});
      const u = new URL(req.url || '/', 'http://localhost');
      const userId = u.searchParams.get('userId')?.trim() || undefined;
      const out = await listDeletedMessages(pool, { userId, limit: 40, includeMedia: true });
      sendJson(res, 200, out);
      return true;
    }

    if (req.method === 'GET' && pathname === '/admin/api/queues') {
      await ensurePlatformTables(pool).catch(() => {});
      const [jobsRes, failedRes, scheduled] = await Promise.all([
        pool
          .query<{
            id: string;
            type: string;
            status: string;
            attempts: number;
            max_attempts: number;
            last_error: string | null;
            run_after: Date;
            created_at: Date;
          }>(
            `SELECT id::text AS id, type, status, attempts, max_attempts, last_error, run_after, created_at
             FROM worker_jobs
             ORDER BY created_at DESC
             LIMIT 40`
          )
          .catch(() => ({
            rows: [] as Array<{
              id: string;
              type: string;
              status: string;
              attempts: number;
              max_attempts: number;
              last_error: string | null;
              run_after: Date;
              created_at: Date;
            }>,
          })),
        pool
          .query<{
            id: string;
            user_id: string;
            session_id: string;
            remote_jid: string;
            attempts: number;
            status: string;
            last_error: string | null;
            next_retry_at: Date;
            created_at: Date;
          }>(
            `SELECT id::text AS id, user_id::text AS user_id, session_id, remote_jid, attempts, status, COALESCE(last_error, error_message) AS last_error, next_retry_at, created_at
             FROM bot_failed_messages
             ORDER BY created_at DESC
             LIMIT 40`
          )
          .catch(() => ({
            rows: [] as Array<{
              id: string;
              user_id: string;
              session_id: string;
              remote_jid: string;
              attempts: number;
              status: string;
              last_error: string | null;
              next_retry_at: Date;
              created_at: Date;
            }>,
          })),
        listScheduledMessages(pool, { limit: 40 }),
      ]);
      sendJson(res, 200, {
        workerJobs: jobsRes.rows,
        failedMessages: failedRes.rows,
        scheduledMessages: scheduled,
      });
      return true;
    }

    if (req.method === 'GET' && pathname === '/admin/api/ai-control/state') {
      await ensurePlatformTables(pool).catch(() => {});
      const u = new URL(req.url || '/', 'http://localhost');
      const statusFilter = u.searchParams.get('status')?.trim() || undefined;
      const contractFilter = u.searchParams.get('contract')?.trim() || undefined;
      const taskFilter = u.searchParams.get('task')?.trim() || undefined;
      const searchFilter = u.searchParams.get('search')?.trim() || undefined;

      const [config, quota, allModels, filteredModels, historyRes, auditRes, keyPool, keySummary, analytics] = await Promise.all([
        getAiControlConfig(pool),
        fetchOpenRouterKeyQuota(pool, false),
        listRegistryModels(pool),
        statusFilter || contractFilter || taskFilter || searchFilter
          ? listRegistryModels(pool, {
              status: statusFilter,
              contract: contractFilter,
              task: taskFilter,
              search: searchFilter,
            })
          : Promise.resolve(null),
        pool
          .query<Record<string, unknown>>(
            `SELECT id::text AS id, model_id, test_category, endpoint_used, status AS result_status, http_status, latency_ms, response_preview, error_reason, triggered_by, created_at
             FROM ai_model_test_history
             ORDER BY created_at DESC
             LIMIT 40`
          )
          .catch(() => ({ rows: [] as Array<Record<string, unknown>> })),
        pool
          .query<Record<string, unknown>>(
            `SELECT id::text AS id, event_type, model_id, summary, details, created_at
             FROM ai_catalog_audit_log
             ORDER BY created_at DESC
             LIMIT 40`
          )
          .catch(() => ({ rows: [] as Array<Record<string, unknown>> })),
        listOpenRouterPoolKeys(pool),
        summarizeOpenRouterKeyPool(pool),
        getAiSpendAndUsageAnalytics(pool).catch(() => null),
      ]);

      const modelsList = filteredModels ?? allModels;
      const summaryCounts = {
        total: allModels.length,
        freeVerified: allModels.filter((m) => m.freeVerified).length,
        healthy: allModels.filter((m) => m.status === 'HEALTHY').length,
        available: allModels.filter((m) => m.status === 'AVAILABLE').length,
        degraded: allModels.filter(
          (m) => m.status === 'DEGRADED' || m.status === 'RATE_LIMITED' || m.status === 'TEMPORARILY_UNAVAILABLE'
        ).length,
        unavailable: allModels.filter(
          (m) =>
            m.status === 'EXPIRED_REMOVED' ||
            m.status === 'NO_LONGER_FREE' ||
            m.status === 'UNSUPPORTED' ||
            m.status === 'DISABLED_BY_ADMIN'
        ).length,
        initialCandidatesPresent: allModels.filter((m) => m.isInitialCandidate && m.status !== 'EXPIRED_REMOVED').length,
        initialCandidatesTotal: INITIAL_OPENROUTER_CANDIDATES.length,
      };

      const taskKeys = Object.keys(AI_TASK_LABELS) as AiTaskType[];
      const taskDecisions = await Promise.all(
        taskKeys.map(async (task) => {
          const dec = await selectRankedCandidatesForTask(pool, { task }).catch(() => null);
          const meta = AI_TASK_LABELS[task];
          return {
            task,
            title: meta.title,
            subtitle: meta.subtitle,
            topModelId: dec?.rankedCandidates[0]?.modelId || null,
            topModelStatus: dec?.rankedCandidates[0]?.status || null,
            candidateCount: dec?.rankedCandidates.length || 0,
            candidateIds: (dec?.candidateIds || []).slice(0, 6),
          };
        })
      );

      sendJson(res, 200, {
        config,
        quota,
        analytics,
        summaryCounts,
        keyPool,
        keySummary,
        models: modelsList,
        taskCandidates: taskDecisions,
        testHistory: historyRes.rows.map((r) => ({
          id: String(r.id),
          modelId: String(r.model_id),
          testCategory: String(r.test_category),
          endpointUsed: String(r.endpoint_used),
          resultStatus: String(r.result_status),
          httpStatus: r.http_status === null || r.http_status === undefined ? null : Number(r.http_status),
          latencyMs: Number(r.latency_ms || 0),
          responsePreview: r.response_preview ? String(r.response_preview) : null,
          errorReason: r.error_reason ? String(r.error_reason) : null,
          triggeredBy: String(r.triggered_by || 'scheduler'),
          createdAt: r.created_at ? new Date(String(r.created_at)).toISOString() : new Date().toISOString(),
        })),
        auditLog: auditRes.rows.map((r) => ({
          id: String(r.id),
          eventType: String(r.event_type),
          modelId: r.model_id ? String(r.model_id) : null,
          summary: String(r.summary),
          details: r.details || {},
          createdAt: r.created_at ? new Date(String(r.created_at)).toISOString() : new Date().toISOString(),
        })),
      });
      return true;
    }

    if (req.method === 'GET' && pathname === '/admin/api/ai-control/analytics') {
      await ensurePlatformTables(pool).catch(() => {});
      const analytics = await getAiSpendAndUsageAnalytics(pool);
      sendJson(res, 200, { ok: true, analytics });
      return true;
    }

    if (req.method === 'GET' && pathname === '/admin/api/ai-control/keys') {
      await ensurePlatformTables(pool).catch(() => {});
      const [keys, poolSummary, quota] = await Promise.all([
        listOpenRouterPoolKeys(pool),
        summarizeOpenRouterKeyPool(pool),
        fetchOpenRouterKeyQuota(pool, false),
      ]);
      sendJson(res, 200, { ok: true, keys, poolSummary, quota });
      return true;
    }

    if (req.method === 'GET' && pathname === '/admin/api/settings') {
      await ensurePlatformTables(pool).catch(() => {});
      const u = new URL(req.url || '/', 'http://localhost');
      const userId = u.searchParams.get('userId')?.trim() || '';
      if (!userId) {
        sendJson(res, 400, { error: 'userId query parameter is required.' });
        return true;
      }
      const [settings, ctrlCfg] = await Promise.all([
        getUserBotSettings(pool, userId),
        getAiControlConfig(pool),
      ]);
      sendJson(res, 200, { settings, aiSummary: describeUserTaskSummary(settings, ctrlCfg) });
      return true;
    }

    if (req.method === 'GET' && pathname === '/admin/api/worker-intel/state') {
      await ensurePlatformTables(pool).catch(() => {});
      const [storedConfig, history, reports, leaseOwner, discovery] = await Promise.all([
        getStoredWorkerConfig(pool),
        listWorkerIntegrationHistory(pool, 40),
        listWorkerAiReports(pool, 30),
        getWorkerLeaseOwner(pool).catch(() => null),
        discoverWorkerEndpoint(pool, { saveSnapshot: false }).catch(() => null),
      ]);
      const localTelemetry = manager.getReliabilityTelemetry();
      const mem = process.memoryUsage();
      sendJson(res, 200, {
        ok: true,
        config: storedConfig,
        instanceId: getWorkerInstanceId(),
        workerVersion: WORKER_VERSION,
        leaseOwner,
        localTelemetry,
        memory: {
          rssMb: Math.round(mem.rss / 1024 / 1024),
          heapUsedMb: Math.round(mem.heapUsed / 1024 / 1024),
          heapTotalMb: Math.round(mem.heapTotal / 1024 / 1024),
        },
        discovery,
        manifestRoutes: WORKER_ROUTE_MANIFEST,
        history,
        reports,
      });
      return true;
    }

    const postRoutes = new Set([
      '/admin/api/ai-control/refresh-catalog',
      '/admin/api/ai-control/refresh-quota',
      '/admin/api/ai-control/test-model',
      '/admin/api/ai-control/test-due',
      '/admin/api/ai-control/model-config',
      '/admin/api/ai-control/settings',
      '/admin/api/ai-control/alerts/ack',
      '/admin/api/ai-control/keys/upload',
      '/admin/api/ai-control/keys/test',
      '/admin/api/ai-control/keys/test-all',
      '/admin/api/ai-control/keys/update',
      '/admin/api/ai-control/keys/delete',
      '/admin/api/providers/save',
      '/admin/api/providers/bulk-save',
      '/admin/api/providers/sync-capable',
      '/admin/api/providers/select-model',
      '/admin/api/providers/delete',
      '/admin/api/providers/test',
      '/admin/api/bot/test',
      '/admin/api/behavior/save',
      '/admin/api/contacts/update',
      '/admin/api/contacts/delete',
      '/admin/api/contacts/sync',
      '/admin/api/contacts/import',
      '/admin/api/contacts/watch',
      '/admin/api/worker-intel/save-url',
      '/admin/api/worker-intel/discover',
      '/admin/api/worker-intel/run-diagnostics',
      '/admin/api/worker-intel/reconnect-diagnostics',
      '/admin/api/worker-intel/test-route',
      '/admin/api/worker-intel/ai-analyze',
      '/admin/api/worker-intel/ai-generate-patch',
      '/admin/api/worker-intel/ai-apply-patch',
      '/admin/api/worker-intel/ai-dismiss',
      '/admin/api/statuses/download',
      '/admin/api/statuses/preferences',
      '/admin/api/statuses/react',
      '/admin/api/view-once/save',
      '/admin/api/queues/retry',
      '/admin/api/queues/cancel',
      '/admin/api/settings/save',
      '/admin/api/features/save',
      '/admin/api/whatsapp/status',
      '/admin/api/whatsapp/connect',
      '/admin/api/whatsapp/reconnect',
      '/admin/api/whatsapp/disconnect',
      '/admin/api/whatsapp/session-ping',
      '/admin/api/whatsapp/session-reconnect',
      '/admin/api/whatsapp/session-pause',
      '/admin/api/whatsapp/ping-all',
      '/admin/api/logs/clear',
    ]);
    if (req.method === 'POST' && postRoutes.has(pathname)) {
      if (!isAdminMutationRequest(req)) {
        sendJson(res, 403, { error: 'This request was blocked. Reload the page and try again.' });
        return true;
      }
      if (pathname === '/admin/api/logs/clear') {
        clearWorkerActivity();
        sendJson(res, 200, { ok: true });
        return true;
      }
      if (pathname === '/admin/api/whatsapp/ping-all') {
        const sweep = await manager.pingAllConnectedBots('admin');
        sendJson(res, 200, { ok: true, ...sweep });
        return true;
      }
      const body = await getBody(req, res);
      if (!body) return true;

      if (pathname === '/admin/api/ai-control/refresh-catalog') {
        const [sync, quota] = await Promise.all([
          syncOpenRouterCatalog(pool, 'manual_admin'),
          fetchOpenRouterKeyQuota(pool, true),
        ]);
        sendJson(res, 200, { ok: sync.ok, sync, quota });
        return true;
      } else if (pathname === '/admin/api/ai-control/refresh-quota') {
        const quota = await fetchOpenRouterKeyQuota(pool, true);
        sendJson(res, 200, { ok: true, quota });
        return true;
      } else if (pathname === '/admin/api/ai-control/test-model') {
        const modelId = typeof body.modelId === 'string' ? body.modelId.trim() : '';
        if (!modelId || /\s/.test(modelId) || modelId.length > 140) {
          sendJson(res, 400, { error: 'Enter a valid modelId to test.' });
          return true;
        }
        const probe = await runSingleModelTest(pool, modelId, 'manual_admin', {
          forceBypassQuota: body.force === true,
        });
        const quota = await fetchOpenRouterKeyQuota(pool, false);
        sendJson(res, 200, { ok: probe.ok, probe, quota });
        return true;
      } else if (pathname === '/admin/api/ai-control/test-due') {
        const maxTests =
          typeof body.maxTests === 'number' && Number.isFinite(body.maxTests)
            ? Math.max(1, Math.min(10, Math.round(body.maxTests)))
            : undefined;
        const summary = await runDueHealthChecks(pool, 'manual_admin', maxTests);
        const quota = await fetchOpenRouterKeyQuota(pool, false);
        sendJson(res, 200, { ...summary, quota });
        return true;
      } else if (pathname === '/admin/api/ai-control/model-config') {
        const modelId = typeof body.modelId === 'string' ? body.modelId.trim() : '';
        if (!modelId || /\s/.test(modelId) || modelId.length > 140) {
          sendJson(res, 400, { error: 'Enter a valid modelId.' });
          return true;
        }
        const updated = await updateRegistryModelAdminConfig(pool, modelId, {
          adminEnabled: typeof body.adminEnabled === 'boolean' ? body.adminEnabled : undefined,
          preferredRank:
            body.preferredRank === null
              ? null
              : typeof body.preferredRank === 'number' && Number.isFinite(body.preferredRank)
                ? body.preferredRank
                : undefined,
          fallbackPriority:
            typeof body.fallbackPriority === 'number' && Number.isFinite(body.fallbackPriority)
              ? body.fallbackPriority
              : undefined,
        });
        if (!updated) {
          sendJson(res, 404, { error: 'Model not found in live OpenRouter registry.' });
          return true;
        }
        sendJson(res, 200, { ok: true, model: updated });
        return true;
      } else if (pathname === '/admin/api/ai-control/settings') {
        const patch: Record<string, unknown> = {};
        if (typeof body.freeOnlyMode === 'boolean') patch.freeOnlyMode = body.freeOnlyMode;
        if (typeof body.allowPaidFallback === 'boolean') patch.allowPaidFallback = body.allowPaidFallback;
        if (typeof body.textOnlyMode === 'boolean') patch.textOnlyMode = body.textOnlyMode;
        if (typeof body.singleModelLock === 'boolean') patch.singleModelLock = body.singleModelLock;
        if (typeof body.autoSelectEnabled === 'boolean') patch.autoSelectEnabled = body.autoSelectEnabled;
        if (typeof body.useOpenRouterFreeRouter === 'boolean') {
          patch.useOpenRouterFreeRouter = body.useOpenRouterFreeRouter;
        }
        if (typeof body.responseCacheEnabled === 'boolean') {
          patch.responseCacheEnabled = body.responseCacheEnabled;
        }
        if (typeof body.autoSummarizeEnabled === 'boolean') {
          patch.autoSummarizeEnabled = body.autoSummarizeEnabled;
        }
        if (typeof body.summarizeEveryMessages === 'number' && Number.isFinite(body.summarizeEveryMessages)) {
          patch.summarizeEveryMessages = body.summarizeEveryMessages;
        }
        if (typeof body.maxInputTokensPerRequest === 'number' && Number.isFinite(body.maxInputTokensPerRequest)) {
          patch.maxInputTokensPerRequest = body.maxInputTokensPerRequest;
        }
        if (typeof body.maxOutputTokensDefault === 'number' && Number.isFinite(body.maxOutputTokensDefault)) {
          patch.maxOutputTokensDefault = body.maxOutputTokensDefault;
        }
        if (typeof body.globalDailyBudgetUsd === 'number' && Number.isFinite(body.globalDailyBudgetUsd)) {
          patch.globalDailyBudgetUsd = body.globalDailyBudgetUsd;
        }
        if (typeof body.globalMonthlyBudgetUsd === 'number' && Number.isFinite(body.globalMonthlyBudgetUsd)) {
          patch.globalMonthlyBudgetUsd = body.globalMonthlyBudgetUsd;
        }
        if (typeof body.globalDailyRequestCap === 'number' && Number.isFinite(body.globalDailyRequestCap)) {
          patch.globalDailyRequestCap = body.globalDailyRequestCap;
        }
        if (typeof body.perUserDailyRequestCap === 'number' && Number.isFinite(body.perUserDailyRequestCap)) {
          patch.perUserDailyRequestCap = body.perUserDailyRequestCap;
        }
        if (typeof body.perUserDailyBudgetUsd === 'number' && Number.isFinite(body.perUserDailyBudgetUsd)) {
          patch.perUserDailyBudgetUsd = body.perUserDailyBudgetUsd;
        }
        if (typeof body.budgetAlertThresholdPct === 'number' && Number.isFinite(body.budgetAlertThresholdPct)) {
          patch.budgetAlertThresholdPct = body.budgetAlertThresholdPct;
        }
        if (
          body.featureDailyRequestCaps &&
          typeof body.featureDailyRequestCaps === 'object' &&
          !Array.isArray(body.featureDailyRequestCaps)
        ) {
          patch.featureDailyRequestCaps = body.featureDailyRequestCaps;
        }
        if (typeof body.catalogSyncIntervalMinutes === 'number' && Number.isFinite(body.catalogSyncIntervalMinutes)) {
          patch.catalogSyncIntervalMinutes = body.catalogSyncIntervalMinutes;
        }
        if (typeof body.testFrequencyMinutes === 'number' && Number.isFinite(body.testFrequencyMinutes)) {
          patch.testFrequencyMinutes = body.testFrequencyMinutes;
        }
        if (typeof body.maxTestsPerCycle === 'number' && Number.isFinite(body.maxTestsPerCycle)) {
          patch.maxTestsPerCycle = body.maxTestsPerCycle;
        }
        if (typeof body.keyRecheckIntervalHours === 'number' && Number.isFinite(body.keyRecheckIntervalHours)) {
          patch.keyRecheckIntervalHours = body.keyRecheckIntervalHours;
        }
        if (body.preferredModelId === null || typeof body.preferredModelId === 'string') {
          patch.preferredModelId = body.preferredModelId;
        }
        if (body.taskPreferredModels && typeof body.taskPreferredModels === 'object' && !Array.isArray(body.taskPreferredModels)) {
          patch.taskPreferredModels = body.taskPreferredModels;
        }
        if (Array.isArray(body.fallbackOrder)) {
          patch.fallbackOrder = body.fallbackOrder;
        }
        const config = await saveAiControlConfig(pool, patch);
        const analytics = await getAiSpendAndUsageAnalytics(pool).catch(() => null);
        recordWorkerActivity({
          category: 'system',
          summary: `Updated AI Control Center settings (Free-Only: ${config.freeOnlyMode ? 'ON' : 'OFF'} · Paid Fallback: ${config.allowPaidFallback ? 'ON' : 'OFF'} · Cache: ${config.responseCacheEnabled ? 'ON' : 'OFF'})`,
          detail: `Daily Cap: $${config.globalDailyBudgetUsd.toFixed(2)} / ${config.globalDailyRequestCap} reqs · Max In/Out: ${config.maxInputTokensPerRequest}/${config.maxOutputTokensDefault}`,
          ok: true,
        });
        sendJson(res, 200, { ok: true, config, analytics });
        return true;
      } else if (pathname === '/admin/api/ai-control/alerts/ack') {
        const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        const ids = Array.isArray(body.ids)
          ? body.ids.filter((x): x is string => typeof x === 'string' && uuidPattern.test(x.trim())).map((x) => x.trim())
          : undefined;
        const acknowledgedCount = await acknowledgeBudgetAlerts(pool, ids);
        const analytics = await getAiSpendAndUsageAnalytics(pool).catch(() => null);
        sendJson(res, 200, { ok: true, acknowledgedCount, analytics });
        return true;
      } else if (pathname === '/admin/api/ai-control/keys/upload') {
        await ensurePlatformTables(pool).catch(() => {});
        const rawText = typeof body.rawText === 'string' ? body.rawText.slice(0, 120_000) : undefined;
        const keysArr = Array.isArray(body.keys)
          ? body.keys
              .filter((k): k is { label?: string; key?: string } => Boolean(k && typeof k === 'object'))
              .slice(0, 200)
          : undefined;
        const autoTest = body.autoTest !== false;
        const out = await importAndTestOpenRouterKeys(pool, {
          rawText,
          keys: keysArr,
          autoTest,
        });
        if (!out.ok) {
          sendJson(res, 400, out);
          return true;
        }
        recordWorkerActivity({
          category: 'system',
          summary: `Imported & checked ${out.totalValidParsed} OpenRouter API key(s) (${out.savedCount} added, ${out.updatedCount} updated)`,
          detail: `0-credit check: ${out.poolSummary.activeKeys} active · ${out.poolSummary.combinedDailyRemaining} daily free requests left`,
          ok: true,
        });
        sendJson(res, 200, out);
        return true;
      } else if (pathname === '/admin/api/ai-control/keys/test') {
        const id = typeof body.id === 'string' ? body.id.trim() : '';
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
          sendJson(res, 400, { error: 'Valid key id is required.' });
          return true;
        }
        const out = await testSingleOpenRouterPoolKey(pool, id, {
          mode: body.mode === 'live_chat' ? 'live_chat' : 'zero_credit',
          modelId: typeof body.modelId === 'string' ? body.modelId.trim() : undefined,
        });
        sendJson(res, out.key ? 200 : 404, out);
        return true;
      } else if (pathname === '/admin/api/ai-control/keys/test-all') {
        await ensurePlatformTables(pool).catch(() => {});
        const out = await testAllOpenRouterPoolKeys(pool);
        recordWorkerActivity({
          category: 'system',
          summary: `Tested ${out.testedCount} OpenRouter key(s) using 0 credits (${out.activeCount} active)`,
          detail: `Combined daily remaining: ${out.poolSummary.combinedDailyRemaining}`,
          ok: out.activeCount > 0,
        });
        sendJson(res, 200, out);
        return true;
      } else if (pathname === '/admin/api/ai-control/keys/update') {
        const id = typeof body.id === 'string' ? body.id.trim() : '';
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
          sendJson(res, 400, { error: 'Valid key id is required.' });
          return true;
        }
        const updated = await updateOpenRouterPoolKey(pool, id, {
          enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
          label: typeof body.label === 'string' ? body.label : undefined,
          priority: typeof body.priority === 'number' ? body.priority : undefined,
        });
        if (!updated) {
          sendJson(res, 404, { error: 'OpenRouter API key not found.' });
          return true;
        }
        const [keys, poolSummary, quota] = await Promise.all([
          listOpenRouterPoolKeys(pool),
          summarizeOpenRouterKeyPool(pool),
          fetchOpenRouterKeyQuota(pool, false),
        ]);
        sendJson(res, 200, { ok: true, key: updated, keys, poolSummary, quota });
        return true;
      } else if (pathname === '/admin/api/ai-control/keys/delete') {
        const id = typeof body.id === 'string' ? body.id.trim() : '';
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
          sendJson(res, 400, { error: 'Valid key id is required.' });
          return true;
        }
        const deleted = await deleteOpenRouterPoolKey(pool, id);
        const [keys, poolSummary, quota] = await Promise.all([
          listOpenRouterPoolKeys(pool),
          summarizeOpenRouterKeyPool(pool),
          fetchOpenRouterKeyQuota(pool, false),
        ]);
        sendJson(res, deleted ? 200 : 404, { ok: deleted, keys, poolSummary, quota });
        return true;
      } else if (pathname === '/admin/api/providers/save') {
        await saveProvider(pool, body, res);
      } else if (pathname === '/admin/api/providers/bulk-save') {
        await bulkSaveProviders(pool, body, res);
      } else if (pathname === '/admin/api/providers/sync-capable') {
        await syncCapableOpenRouterProviders(pool, body, res);
      } else if (pathname === '/admin/api/providers/select-model') {
        await selectActiveBotModel(pool, body, res);
      } else if (pathname === '/admin/api/providers/delete') {
        await deleteProvider(pool, body, res);
      } else if (pathname === '/admin/api/providers/test') {
        await testProvider(pool, body, res);
      } else if (pathname === '/admin/api/bot/test') {
        await testBot(pool, body, res);
      } else if (pathname === '/admin/api/behavior/save') {
        const currentCfg = await getBehaviorConfig(pool, true);
        const checked = validateBehaviorPatch(body, currentCfg);
        if (!checked.ok) {
          sendJson(res, 400, { error: checked.error });
          return true;
        }
        const saved = await saveBehaviorConfig(pool, checked.next);
        recordWorkerActivity({
          category: 'system',
          summary: 'Updated bot personality & typing settings',
          detail: `Always Reply: ON · Typing sim: ${saved.humanTypingSimulation ? 'ON' : 'OFF'} · Live word stream: ${saved.liveTypingStream ? 'ON' : 'OFF'} · Flirt: ${saved.flirtEnabled ? saved.flirtLevel : 'off'}`,
          ok: true,
        });
        sendJson(res, 200, { ok: true, config: saved });
      } else if (pathname === '/admin/api/contacts/update') {
        const id = typeof body.id === 'string' ? body.id.trim() : '';
        if (!id || id.length > 100) {
          sendJson(res, 400, { error: 'Valid contact profile ID is required.' });
          return true;
        }
        const validFlirt = new Set(['off', 'subtle', 'playful', 'romantic']);
        const rawFlirt = body.flirtOverride;
        const flirtOverride: FlirtLevel | null | undefined =
          rawFlirt === null || rawFlirt === ''
            ? null
            : typeof rawFlirt === 'string' && validFlirt.has(rawFlirt)
              ? (rawFlirt as FlirtLevel)
              : undefined;
        await updateContactAdminOverrides(pool, {
          id,
          displayName: typeof body.displayName === 'string' ? body.displayName : undefined,
          adminNotes: typeof body.adminNotes === 'string' ? body.adminNotes : undefined,
          flirtOverride,
          likes: Array.isArray(body.likes) ? body.likes.map(String) : undefined,
          dislikes: Array.isArray(body.dislikes) ? body.dislikes.map(String) : undefined,
          facts: Array.isArray(body.facts) ? body.facts.map(String) : undefined,
        });
        sendJson(res, 200, { ok: true });
      } else if (pathname === '/admin/api/contacts/delete') {
        const id = typeof body.id === 'string' ? body.id.trim() : '';
        if (!id || id.length > 100) {
          sendJson(res, 400, { error: 'Valid contact profile ID is required.' });
          return true;
        }
        await deleteContactProfileById(pool, id);
        sendJson(res, 200, { ok: true });
      } else if (pathname === '/admin/api/contacts/sync') {
        const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
        if (!userId || !sessionId) {
          sendJson(res, 400, { error: 'userId and sessionId are required.' });
          return true;
        }
        const synced = await manager.syncContactsForSession({ userId, sessionId });
        sendJson(res, 200, synced);
      } else if (pathname === '/admin/api/contacts/import') {
        const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
        const contactsRaw = Array.isArray(body.contacts) ? body.contacts : [];
        if (!userId || contactsRaw.length === 0) {
          sendJson(res, 400, { error: 'userId and a non-empty contacts array are required.' });
          return true;
        }
        const contacts: PhoneContactImportInput[] = contactsRaw
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
          .map((item) => ({
            name: typeof item.name === 'string' ? item.name : undefined,
            phone: typeof item.phone === 'string' ? item.phone : '',
            customNotes: typeof item.customNotes === 'string' ? item.customNotes : undefined,
            statusWatchMode:
              item.statusWatchMode === 'watch' || item.statusWatchMode === 'exclude' || item.statusWatchMode === 'default'
                ? item.statusWatchMode
                : undefined,
          }));
        const out = await importPhoneContacts(pool, {
          userId,
          sessionId: sessionId || undefined,
          defaultCountryCode: typeof body.defaultCountryCode === 'string' ? body.defaultCountryCode : undefined,
          contacts,
        });
        publishWorkerEvent({
          type: 'contact.updated',
          userId,
          payload: { source: 'phone_import', imported: out.imported, updated: out.updated },
        });
        sendJson(res, 200, out);
      } else if (pathname === '/admin/api/worker-intel/save-url') {
        await ensurePlatformTables(pool).catch(() => {});
        const workerUrl = typeof body.workerUrl === 'string' ? body.workerUrl.trim() : '';
        const label = typeof body.label === 'string' ? body.label.trim() : undefined;
        const saved = await saveStoredWorkerUrl(pool, { workerUrl, label });
        if (!saved.ok) {
          sendJson(res, 400, { error: saved.error });
          return true;
        }
        const [discovery, safeTests] = await Promise.all([
          discoverWorkerEndpoint(pool, { workerUrl: saved.workerUrl, saveSnapshot: true }),
          runAllSafeRouteTests(pool, { workerUrl: saved.workerUrl, saveHistory: true }),
        ]);
        sendJson(res, 200, { ok: true, workerUrl: saved.workerUrl, discovery, safeTests });
      } else if (pathname === '/admin/api/worker-intel/discover') {
        await ensurePlatformTables(pool).catch(() => {});
        const workerUrl = typeof body.workerUrl === 'string' ? body.workerUrl.trim() : undefined;
        const discovery = await discoverWorkerEndpoint(pool, { workerUrl, saveSnapshot: true });
        sendJson(res, 200, { ok: discovery.ok, discovery });
      } else if (pathname === '/admin/api/worker-intel/run-diagnostics') {
        await ensurePlatformTables(pool).catch(() => {});
        const workerUrl = typeof body.workerUrl === 'string' ? body.workerUrl.trim() : undefined;
        const [audit, safeTests] = await Promise.all([
          runDeterministicWorkerAudit(pool, { workerUrl }),
          runAllSafeRouteTests(pool, { workerUrl, saveHistory: true }),
        ]);
        sendJson(res, 200, { ok: true, audit, safeTests });
      } else if (pathname === '/admin/api/worker-intel/reconnect-diagnostics') {
        await ensurePlatformTables(pool).catch(() => {});
        const pingSweep = await manager.pingAllConnectedBots('admin');
        const discovery = await discoverWorkerEndpoint(pool, {
          workerUrl: typeof body.workerUrl === 'string' ? body.workerUrl.trim() : undefined,
          saveSnapshot: true,
        });
        sendJson(res, 200, { ok: true, pingSweep, discovery });
      } else if (pathname === '/admin/api/worker-intel/test-route') {
        const result = await runSafeRouteTest(pool, {
          routeId: typeof body.routeId === 'string' ? body.routeId.trim() : undefined,
          path: typeof body.path === 'string' ? body.path.trim() : undefined,
          method: typeof body.method === 'string' ? body.method.trim() : undefined,
          workerUrl: typeof body.workerUrl === 'string' ? body.workerUrl.trim() : undefined,
        });
        sendJson(res, 200, { ok: result.ok, result });
      } else if (pathname === '/admin/api/worker-intel/ai-analyze') {
        await ensurePlatformTables(pool).catch(() => {});
        const out = await runAiWorkerEngineeringAnalysis(pool, {
          workerUrl: typeof body.workerUrl === 'string' ? body.workerUrl.trim() : undefined,
          useOpenRouter: body.useOpenRouter !== false,
          issueHint: typeof body.issueHint === 'string' ? body.issueHint.trim() : undefined,
        });
        sendJson(res, 200, out);
      } else if (pathname === '/admin/api/worker-intel/ai-generate-patch') {
        await ensurePlatformTables(pool).catch(() => {});
        const out = await generateAiPatchProposal(pool, {
          reportId: typeof body.reportId === 'string' ? body.reportId.trim() : undefined,
          issueKey: typeof body.issueKey === 'string' ? body.issueKey.trim() : undefined,
          targetFile: typeof body.targetFile === 'string' ? body.targetFile.trim() : undefined,
          instructions: typeof body.instructions === 'string' ? body.instructions.trim() : undefined,
        });
        sendJson(res, out.ok ? 200 : 400, out);
      } else if (pathname === '/admin/api/worker-intel/ai-apply-patch') {
        await ensurePlatformTables(pool).catch(() => {});
        const reportId = typeof body.reportId === 'string' ? body.reportId.trim() : '';
        if (!reportId) {
          sendJson(res, 400, { error: 'reportId is required.' });
          return true;
        }
        const out = await applyApprovedAiPatch(pool, {
          reportId,
          confirmed: body.confirmed === true,
          approvedBy: 'admin',
        });
        sendJson(res, out.ok ? 200 : 400, out);
      } else if (pathname === '/admin/api/worker-intel/ai-dismiss') {
        await ensurePlatformTables(pool).catch(() => {});
        const reportId = typeof body.reportId === 'string' ? body.reportId.trim() : '';
        if (!reportId) {
          sendJson(res, 400, { error: 'reportId is required.' });
          return true;
        }
        const dismissed = await dismissAiReport(pool, reportId);
        sendJson(res, dismissed ? 200 : 404, { ok: dismissed });
      } else if (pathname === '/admin/api/contacts/watch') {
        const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
        const idOrJid = typeof body.idOrJid === 'string' ? body.idOrJid.trim() : '';
        const mode = typeof body.statusWatchMode === 'string' ? body.statusWatchMode.trim() : '';
        if (!userId || !idOrJid || !['default', 'watch', 'exclude'].includes(mode)) {
          sendJson(res, 400, { error: 'userId, idOrJid, and valid statusWatchMode are required.' });
          return true;
        }
        const updated = await updateContactPreferences(pool, {
          userId,
          idOrJid,
          statusWatchMode: mode as StatusWatchMode,
        });
        if (!updated) {
          sendJson(res, 404, { error: 'Contact not found.' });
          return true;
        }
        const prefs = await getStatusPreferences(pool, userId);
        const nextWatched = prefs.watchedJids.filter((j) => j !== updated.primaryJid && j !== updated.lidJid && j !== updated.phoneJid);
        const nextExcluded = prefs.excludedJids.filter((j) => j !== updated.primaryJid && j !== updated.lidJid && j !== updated.phoneJid);
        if (mode === 'watch') nextWatched.push(updated.primaryJid);
        if (mode === 'exclude') nextExcluded.push(updated.primaryJid);
        await saveStatusPreferences(pool, userId, { watchedJids: nextWatched, excludedJids: nextExcluded });
        publishWorkerEvent({
          type: 'contact.updated',
          userId,
          payload: { contactId: updated.id, statusWatchMode: updated.statusWatchMode },
        });
        sendJson(res, 200, { ok: true, contact: updated });
      } else if (pathname === '/admin/api/statuses/download') {
        const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
        const statusId = typeof body.statusId === 'string' ? body.statusId.trim() : '';
        if (!userId || !sessionId || !statusId) {
          sendJson(res, 400, { error: 'userId, sessionId, and statusId are required.' });
          return true;
        }
        const out = await manager.downloadStatusForUser({ userId, sessionId, statusId });
        if (!out.ok) {
          sendJson(res, 400, { error: out.error || 'Could not download status.' });
          return true;
        }
        sendJson(res, 200, { ok: true });
      } else if (pathname === '/admin/api/statuses/preferences') {
        const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
        if (!userId) {
          sendJson(res, 400, { error: 'userId is required.' });
          return true;
        }
        const saved = await saveStatusPreferences(pool, userId, body);
        if (!saved.ok) {
          sendJson(res, 400, { error: saved.error });
          return true;
        }
        sendJson(res, 200, { ok: true, preferences: saved.preferences });
      } else if (pathname === '/admin/api/statuses/react') {
        const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
        const statusId = typeof body.statusId === 'string' ? body.statusId.trim() : '';
        const emoji = typeof body.emoji === 'string' ? body.emoji.trim() : '';
        if (!userId || !sessionId || !statusId || !emoji) {
          sendJson(res, 400, { error: 'userId, sessionId, statusId, and emoji are required.' });
          return true;
        }
        const out = await manager.reactToStatusForUser({ userId, sessionId, statusId, emoji });
        if (!out.ok) {
          sendJson(res, 400, { error: out.error || 'Could not send status reaction.' });
          return true;
        }
        sendJson(res, 200, { ok: true, reaction: out.reaction });
      } else if (pathname === '/admin/api/view-once/save') {
        const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
        const itemId = typeof body.itemId === 'string' ? body.itemId.trim() : '';
        if (!userId || !sessionId || !itemId) {
          sendJson(res, 400, { error: 'userId, sessionId, and itemId are required.' });
          return true;
        }
        const out = await manager.saveViewOnceForUser({ userId, sessionId, itemId });
        if (!out.ok) {
          sendJson(res, 400, { error: out.error || 'Could not send view-once media.' });
          return true;
        }
        sendJson(res, 200, { ok: true });
      } else if (pathname === '/admin/api/queues/retry') {
        const kind = typeof body.kind === 'string' ? body.kind.trim() : '';
        const id = typeof body.id === 'string' ? body.id.trim() : '';
        if (!id || (kind !== 'job' && kind !== 'failed_message')) {
          sendJson(res, 400, { error: 'Valid kind and id are required.' });
          return true;
        }
        if (kind === 'job') {
          await pool.query(
            `UPDATE worker_jobs SET status = 'pending', run_after = NOW(), locked_at = NULL, attempts = 0 WHERE id = $1`,
            [id]
          );
        } else {
          await pool.query(
            `UPDATE bot_failed_messages SET status = 'pending', next_retry_at = NOW(), locked_at = NULL, updated_at = NOW() WHERE id = $1`,
            [id]
          );
        }
        sendJson(res, 200, { ok: true });
      } else if (pathname === '/admin/api/queues/cancel') {
        const kind = typeof body.kind === 'string' ? body.kind.trim() : '';
        const id = typeof body.id === 'string' ? body.id.trim() : '';
        if (!id || (kind !== 'failed_message' && kind !== 'scheduled')) {
          sendJson(res, 400, { error: 'Valid kind and id are required.' });
          return true;
        }
        if (kind === 'scheduled') {
          await cancelScheduledMessage(pool, undefined, id);
        } else {
          await pool.query(
            `UPDATE bot_failed_messages SET status = 'cancelled', locked_at = NULL, updated_at = NOW() WHERE id = $1`,
            [id]
          );
        }
        sendJson(res, 200, { ok: true });
      } else if (pathname === '/admin/api/settings/save') {
        const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
        if (!userId) {
          sendJson(res, 400, { error: 'userId is required.' });
          return true;
        }
        const saved = await updateUserBotSettings(pool, userId, body);
        if (!saved.ok) {
          sendJson(res, 400, { error: saved.error });
          return true;
        }
        sendJson(res, 200, { ok: true, settings: saved.settings });
      } else if (pathname === '/admin/api/features/save') {
        const savedFlags = await saveGlobalFeatureFlags(pool, body);
        if (!savedFlags.ok) {
          sendJson(res, 400, { error: savedFlags.error });
          return true;
        }
        const featureFlags = savedFlags.flags;
        recordWorkerActivity({
          category: 'system',
          summary: 'Updated global admin function switches',
          detail: `AI:${featureFlags.aiRepliesEnabled ? 'on' : 'off'} Menu:${featureFlags.interactiveMenuEnabled ? 'on' : 'off'} Status:${featureFlags.statusViewerEnabled ? 'on' : 'off'} Maint:${featureFlags.maintenanceMode ? 'ON' : 'off'}`,
          ok: true,
        });
        sendJson(res, 200, { ok: true, featureFlags });
      } else if (pathname === '/admin/api/memory/consolidate') {
        const userIdFilter = typeof body.userId === 'string' && body.userId.trim() ? body.userId.trim() : undefined;
        const result = await runIdleMemoryPdfConsolidation(pool, {
          userId: userIdFilter,
          force: body.force !== false,
          isWorkerBusy: () => manager.isWorkerBusy(),
          maxPerCycle: 25,
        });
        const pdfs = await listMemoryPdfs(pool, { userId: userIdFilter, limit: 80 });
        sendJson(res, 200, { ...result, pdfs, workerBusy: manager.isWorkerBusy() });
      } else if (pathname === '/admin/api/whatsapp/status') {
        await getWhatsAppStatus(pool, manager, body, res);
      } else if (pathname === '/admin/api/whatsapp/connect') {
        await connectWhatsApp(pool, manager, body, res);
      } else if (pathname === '/admin/api/whatsapp/reconnect') {
        await reconnectWhatsApp(pool, manager, body, res);
      } else if (pathname === '/admin/api/whatsapp/session-ping') {
        await handleFleetSessionAction(pool, manager, 'ping', body, res);
      } else if (pathname === '/admin/api/whatsapp/session-reconnect') {
        await handleFleetSessionAction(pool, manager, 'reconnect', body, res);
      } else if (pathname === '/admin/api/whatsapp/session-pause') {
        await handleFleetSessionAction(pool, manager, 'pause', body, res);
      } else {
        await disconnectWhatsApp(pool, manager, body, res);
      }
      return true;
    }

    sendJson(res, 404, { error: 'Admin endpoint not found.' });
    return true;
  } catch (err) {
    // Database/provider errors can contain submitted values; keep them out of logs and responses.
    void err;
    sendJson(res, 500, { error: 'The admin request could not be completed.' });
    return true;
  }
}
