import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { logger } from '../lib/logger.js';
import {
  cleanEnv,
  getWorkerDatabaseUrl,
  getWorkerSigningSecret,
  inspectEncryptedCredsStatus,
  loadOrGenerateWorkerSecrets,
} from './neon-auth-state.js';
import { getGlobalFeatureFlags } from './feature-flags.js';
import { startAiSelfHealingLoop, stopAiSelfHealingLoop, syncEnvAiProviders } from './ai-router.js';
import { normalizeWhatsAppPhone, WhatsAppSessionManager } from './session-manager.js';
import { getJobPollerTelemetry, startJobPoller } from './worker-jobs.js';
import { getWorkerActivitySnapshot, recordWorkerActivity } from './worker-activity.js';
import { hasAdminSessionAsync, loadPersistedAdminSessions } from './admin-auth.js';
import { handleAdminApiRequest } from './admin-api.js';
import { adminPage, appIconSvg, loginPage, pwaManifest, securityHeaders, serviceWorkerScript } from './admin-page.js';
import { getPwaIcons } from './pwa-icons.js';
import { WORKER_CAPABILITIES, WORKER_VERSION } from './worker-meta.js';
import { buildWorkerManifestPayload } from './worker-manifest.js';
import { ensureBehaviorTables } from './behavior-store.js';
import { ensurePlatformTables } from './platform-schema.js';
import {
  importPhoneContacts,
  listUserContacts,
  resolveOutboundTarget,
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
  createScheduledMessage,
  getUserBotSettings,
  listScheduledMessages,
  updateUserBotSettings,
} from './user-settings.js';
import { listDeletedMessages, listViewOnceItems } from './vault-service.js';
import { getWsStats, handleWorkerWebSocketUpgrade, publishWorkerEvent, stopWsHub } from './ws-hub.js';
import {
  acquireOrRenewWorkerLease,
  getWorkerInstanceId,
  getWorkerLeaseOwner,
  releaseWorkerLease,
} from './worker-lease.js';
import {
  getMemoryPdfById,
  listMemoryPdfs,
  runIdleMemoryPdfConsolidation,
  startIdleMemoryPdfLoop,
  stopIdleMemoryPdfLoop,
} from './memory-pdf-service.js';
import { startDatabaseMaintenanceLoop } from './db-maintenance.js';
import { handleWebApiRequest } from './web-api.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SPA_SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https:; connect-src 'self' ws: wss:; manifest-src 'self'; worker-src 'self'; base-uri 'self'; form-action 'self'",
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Content-Type-Options': 'nosniff',
};

const STATIC_MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function resolveWebDistDir(): string | null {
  const candidates = [
    path.resolve(process.cwd(), 'dist/public'),
    path.resolve(__dirname, './public'),
    path.resolve(__dirname, '../public'),
    path.resolve(process.cwd(), 'artifacts/web/dist'),
  ];
  for (const dir of candidates) {
    try {
      if (fs.existsSync(path.join(dir, 'index.html'))) {
        return dir;
      }
    } catch {
      // Ignore unreadable candidate path
    }
  }
  return null;
}

const resolvedWebDistDir = resolveWebDistDir();

function tryServeSpaStaticFile(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string
): boolean {
  const distDir = resolvedWebDistDir ?? resolveWebDistDir();
  if (!distDir) return false;

  let decodedPathname: string;
  try {
    decodedPathname = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  if (!decodedPathname.startsWith('/') || decodedPathname.includes('\0') || decodedPathname.includes('..')) {
    return false;
  }

  const normalizedRel = path.posix.normalize(decodedPathname).replace(/^\/+/, '');
  if (!normalizedRel) return false;

  const distRoot = path.resolve(distDir);
  const candidate = path.resolve(distRoot, normalizedRel);
  if (candidate !== distRoot && !candidate.startsWith(distRoot + path.sep)) {
    return false;
  }

  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) return false;
    const ext = path.extname(candidate).toLowerCase();
    const contentType = STATIC_MIME_TYPES[ext] || 'application/octet-stream';
    const isImmutableAsset = normalizedRel.startsWith('assets/');
    res.writeHead(200, {
      ...SPA_SECURITY_HEADERS,
      'Content-Type': contentType,
      'Content-Length': String(stat.size),
      'Cache-Control': isImmutableAsset ? 'public, max-age=31536000, immutable' : 'public, max-age=3600',
    });
    if (req.method === 'HEAD') {
      res.end();
      return true;
    }
    const stream = fs.createReadStream(candidate);
    stream.on('error', () => {
      if (!res.writableEnded) res.end();
    });
    stream.pipe(res);
    return true;
  } catch {
    return false;
  }
}

function tryServeSpaIndex(req: http.IncomingMessage, res: http.ServerResponse): boolean {
  const distDir = resolvedWebDistDir ?? resolveWebDistDir();
  if (!distDir) return false;
  const indexPath = path.join(distDir, 'index.html');
  try {
    const html = fs.readFileSync(indexPath);
    res.writeHead(200, {
      ...SPA_SECURITY_HEADERS,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': String(html.length),
      'Cache-Control': 'no-cache',
    });
    res.end(req.method === 'HEAD' ? undefined : html);
    return true;
  } catch {
    return false;
  }
}

const { Pool } = pg;
const dbUrl = getWorkerDatabaseUrl();
let neonConnected = false;
let neonQuotaExceeded = false;
let neonQuotaLastCheckedAt = 0;
let neonQuotaWarnLogged = false;
let neonLastErrorCode: string | null = null;
const NEON_QUOTA_RETRY_MS = 10 * 60_000;
const NEON_QUOTA_HEALTH_COOLDOWN_MS = 60_000;

function isNeonQuotaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; message?: unknown };
  const code = typeof e.code === 'string' ? e.code : '';
  const msg = typeof e.message === 'string' ? e.message : '';
  return code === '53000' || /exceeded the quota|compute time quota|data transfer quota/i.test(msg);
}

function recordNeonConnectionError(err: unknown): boolean {
  const code = err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string'
    ? (err as { code: string }).code
    : null;
  neonLastErrorCode = code;
  if (isNeonQuotaError(err)) {
    neonQuotaExceeded = true;
    neonQuotaLastCheckedAt = Date.now();
    neonConnected = false;
    return true;
  }
  neonQuotaExceeded = false;
  return false;
}

const unconfiguredPool = {
  query: async () => ({ rows: [], rowCount: 0 }),
  connect: async () => ({
    query: async () => ({ rows: [], rowCount: 0 }),
    release: () => {},
  }),
  end: async () => {},
} as unknown as pg.Pool;

let pool: pg.Pool = unconfiguredPool;
if (dbUrl) {
  try {
    const dbHost = new URL(dbUrl).hostname;
    const isLocalDatabase = dbHost === 'localhost' || dbHost === '127.0.0.1';
    const realPool = new Pool({
      connectionString: dbUrl,
      max: Math.max(10, Number(cleanEnv('PG_POOL_MAX')) || 25),
      connectionTimeoutMillis: 15_000,
      idleTimeoutMillis: 30_000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
      ...(isLocalDatabase ? {} : { ssl: { rejectUnauthorized: false } }),
    });
    realPool.on('error', (err) => {
      if (recordNeonConnectionError(err)) {
        if (!neonQuotaWarnLogged) {
          neonQuotaWarnLogged = true;
          logger.warn(
            { code: '53000' },
            'Neon PostgreSQL quota exceeded; pausing aggressive DB retries until quota resets or DATABASE_URL is updated'
          );
        }
        return;
      }
      logger.error({ err }, 'Unexpected Neon PostgreSQL pool error');
    });
    pool = realPool;
  } catch (err) {
    logger.error({ err }, 'Invalid database URL — starting HTTP console in offline state');
  }
} else {
  logger.warn('DATABASE_URL / NEON_DATABASE_URL is not set — waiting for shared Neon database configuration');
}

const manager = new WhatsAppSessionManager(pool);
const MAX_INTERNAL_BODY_BYTES = 64 * 1024;
const MAX_MEDIA_INTERNAL_BODY_BYTES = 24 * 1024 * 1024;
const seenSignatures = new Map<string, number>();
const internalRateWindows = new Map<string, { count: number; resetAt: number }>();

function checkInternalRateLimit(req: http.IncomingMessage): boolean {
  const fwd = typeof req.headers['x-forwarded-for'] === 'string' ? req.headers['x-forwarded-for'].split(',')[0].trim() : '';
  const ip = fwd || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  if (internalRateWindows.size > 2000) {
    for (const [k, v] of internalRateWindows) {
      if (v.resetAt <= now) internalRateWindows.delete(k);
    }
  }
  const existing = internalRateWindows.get(ip);
  if (!existing || existing.resetAt <= now) {
    internalRateWindows.set(ip, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (existing.count >= 360) return false;
  existing.count += 1;
  return true;
}

let heartbeatTimer: NodeJS.Timeout | null = null;
let standbyLeaseTimer: NodeJS.Timeout | null = null;
let selfPingTimer: NodeJS.Timeout | null = null;
let jobPoller: { stop: () => void } | null = null;
let dbMaintenanceLoop: { stop: () => void } | null = null;
let lastExternalKeepAliveTriggerAt = 0;
let workerLeaseHeld = false;
let workerFencingToken = 0;
let workerLeaseExpiresAtIso: string | null = null;
const diagnosticsIdempotencyCache = new Map<string, { expiresAt: number; payload: Record<string, unknown> }>();

function resolvePublicWorkerUrl(): string | null {
  const explicit = cleanEnv('WORKER_PUBLIC_URL');
  const railwayDomain = cleanEnv('RAILWAY_PUBLIC_DOMAIN');
  const railwayStatic = cleanEnv('RAILWAY_STATIC_URL');
  const renderUrl = cleanEnv('RENDER_EXTERNAL_URL');
  const flyApp = cleanEnv('FLY_APP_NAME');
  const koyebDomain = cleanEnv('KOYEB_PUBLIC_DOMAIN');

  const candidate =
    explicit ||
    (railwayDomain ? `https://${railwayDomain.replace(/^https?:\/\//i, '')}` : '') ||
    (railwayStatic ? (railwayStatic.startsWith('http') ? railwayStatic : `https://${railwayStatic}`) : '') ||
    renderUrl ||
    (flyApp ? `https://${flyApp}.fly.dev` : '') ||
    (koyebDomain ? `https://${koyebDomain.replace(/^https?:\/\//i, '')}` : '');

  if (!candidate) return null;
  try {
    const parsed = new URL(candidate.startsWith('http') ? candidate : `https://${candidate}`);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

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
  return typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
}

async function buildDetailedHealthPayload(dbOk: boolean) {
  const telemetry = manager.getReliabilityTelemetry();
  const poller = getJobPollerTelemetry();
  const mem = process.memoryUsage();
  const leaseOwner = dbOk ? await getWorkerLeaseOwner(pool).catch(() => null) : null;

  let sessionSummary = {
    totalRegistered: 0,
    dbConnected: 0,
    dbReconnecting: 0,
    dbDisconnected: 0,
    dbError: 0,
    activeSockets: telemetry.initializedSockets,
    authenticatedSockets: telemetry.authenticatedSockets,
    connectedSockets: telemetry.connectedSockets,
    reconnectingSockets: telemetry.reconnectingCount,
  };
  let queuesSummary = {
    pendingJobs: 0,
    processingJobs: 0,
    failedJobs: 0,
    pendingRetries: 0,
    deadLetterRetries: 0,
    pendingScheduled: 0,
  };

  if (dbOk && pool !== unconfiguredPool) {
    const [sessRes, jobsRes, retriesRes, schedRes] = await Promise.all([
      pool
        .query<{
          reg: string;
          conn: string;
          reconn: string;
          disc: string;
          err: string;
        }>(
          `SELECT
             COUNT(*) FILTER (WHERE encrypted_creds IS NOT NULL AND encrypted_creds <> '')::text AS reg,
             COUNT(*) FILTER (WHERE status = 'connected')::text AS conn,
             COUNT(*) FILTER (WHERE status IN ('reconnecting', 'initializing', 'waiting_qr', 'waiting_pairing_code'))::text AS reconn,
             COUNT(*) FILTER (WHERE status = 'disconnected')::text AS disc,
             COUNT(*) FILTER (WHERE status = 'error' OR (last_error IS NOT NULL AND last_error <> ''))::text AS err
           FROM bot_connections`
        )
        .catch(() => ({ rows: [] as Array<{ reg: string; conn: string; reconn: string; disc: string; err: string }> })),
      pool
        .query<{ pending: string; processing: string; failed: string }>(
          `SELECT
             COUNT(*) FILTER (WHERE status = 'pending')::text AS pending,
             COUNT(*) FILTER (WHERE status = 'processing')::text AS processing,
             COUNT(*) FILTER (WHERE status = 'failed')::text AS failed
           FROM worker_jobs`
        )
        .catch(() => ({ rows: [] as Array<{ pending: string; processing: string; failed: string }> })),
      pool
        .query<{ pending: string; failed: string }>(
          `SELECT
             COUNT(*) FILTER (WHERE status IN ('pending', 'processing', 'pending_retry'))::text AS pending,
             COUNT(*) FILTER (WHERE status IN ('failed', 'failed_permanent'))::text AS failed
           FROM bot_failed_messages`
        )
        .catch(() => ({ rows: [] as Array<{ pending: string; failed: string }> })),
      pool
        .query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM bot_scheduled_messages WHERE status = 'pending'`)
        .catch(() => ({ rows: [] as Array<{ cnt: string }> })),
    ]);

    const sRow = sessRes.rows[0];
    if (sRow) {
      sessionSummary = {
        ...sessionSummary,
        totalRegistered: Number(sRow.reg) || 0,
        dbConnected: Number(sRow.conn) || 0,
        dbReconnecting: Number(sRow.reconn) || 0,
        dbDisconnected: Number(sRow.disc) || 0,
        dbError: Number(sRow.err) || 0,
      };
    }
    const jRow = jobsRes.rows[0];
    const rRow = retriesRes.rows[0];
    queuesSummary = {
      pendingJobs: Number(jRow?.pending) || 0,
      processingJobs: Number(jRow?.processing) || 0,
      failedJobs: Number(jRow?.failed) || 0,
      pendingRetries: Number(rRow?.pending) || 0,
      deadLetterRetries: Number(rRow?.failed) || 0,
      pendingScheduled: Number(schedRes.rows[0]?.cnt) || 0,
    };
  }

  const stateStages = {
    workerProcessOnline: !shuttingDown,
    databaseConnected: dbOk,
    workerLeaseAcquired: workerLeaseHeld,
    whatsappSessionInitialized: telemetry.initializedSockets > 0 || telemetry.desiredSessions > 0,
    whatsappAuthenticated: telemetry.authenticatedSockets > 0,
    whatsappConnected: telemetry.connectedSockets > 0,
    messageProcessingOperational:
      !shuttingDown &&
      dbOk &&
      workerLeaseHeld &&
      poller.running &&
      telemetry.watchdogActive &&
      (sessionSummary.totalRegistered === 0 || telemetry.connectedSockets > 0 || telemetry.reconnectingCount > 0),
  };

  return {
    ok: dbOk,
    service: 'ultimate-bot-worker',
    version: WORKER_VERSION,
    instanceId: getWorkerInstanceId(),
    role: workerLeaseHeld ? 'leader' : 'standby',
    leaderLeaseActive: workerLeaseHeld,
    alwaysOnline: true,
    database:
      pool === unconfiguredPool
        ? 'unconfigured'
        : dbOk
          ? 'connected'
          : neonQuotaExceeded
            ? 'quota_exceeded'
            : 'offline',
    ...(neonQuotaExceeded
      ? {
          databaseError: 'Neon account or project exceeded its quota (code 53000). Upgrade your Neon plan, wait for reset, or point DATABASE_URL to an active PostgreSQL database.',
        }
      : neonLastErrorCode && !dbOk
        ? { databaseError: `Database unreachable (${neonLastErrorCode})` }
        : neonLastErrorCode && !neonConnected
          ? { databaseError: `Database bootstrap pending (${neonLastErrorCode})` }
          : {}),
    uptimeSec: Math.floor(process.uptime()),
    activeSessions: telemetry.initializedSockets,
    connectedSessions: telemetry.connectedSockets,
    stateStages,
    lease: {
      held: workerLeaseHeld,
      ownerId: leaseOwner?.ownerId ?? (workerLeaseHeld ? getWorkerInstanceId() : null),
      fencingToken: workerFencingToken || leaseOwner?.fencingToken || 0,
      expiresAtIso: workerLeaseHeld
        ? (workerLeaseExpiresAtIso ?? leaseOwner?.expiresAtIso ?? null)
        : (leaseOwner?.expiresAtIso ?? null),
      released: Boolean(leaseOwner?.released),
    },
    sessions: sessionSummary,
    queues: queuesSummary,
    messageProcessing: {
      operational: stateStages.messageProcessingOperational,
      pollerRunning: poller.running,
      lastPollAt: poller.lastPollAt,
      lastJobAt: poller.lastJobAt,
      jobsExecuted: poller.jobsExecuted,
      jobsFailed: poller.jobsFailed,
      messagesInboundTotal: telemetry.messagesInboundTotal,
      messagesOutboundTotal: telemetry.messagesOutboundTotal,
      lastInboundAt: telemetry.lastInboundAt,
      lastOutboundAt: telemetry.lastOutboundAt,
    },
    watchdog: {
      active: telemetry.watchdogActive,
      running: telemetry.watchdogRunning,
      lastWatchdogAt: telemetry.lastWatchdogAt,
      pendingTimers: telemetry.pendingTimers,
      inFlightStarts: telemetry.inFlightStarts,
      lastErrorAt: telemetry.lastErrorAt,
      lastErrorMessage: telemetry.lastErrorMessage,
    },
    memory: {
      rssMb: Math.round(mem.rss / (1024 * 1024)),
      heapUsedMb: Math.round(mem.heapUsed / (1024 * 1024)),
      heapTotalMb: Math.round(mem.heapTotal / (1024 * 1024)),
    },
    keepAlive: telemetry.keepAlive,
    wsStats: getWsStats(),
    capabilities: WORKER_CAPABILITIES,
  };
}

async function writeHeartbeat(publicUrl: string | null): Promise<void> {
  const instanceId = getWorkerInstanceId();
  if (!shuttingDown && pool !== unconfiguredPool) {
    const leaseRes = await acquireOrRenewWorkerLease(pool, instanceId, 25_000).catch(() => ({
      acquired: workerLeaseHeld,
      currentOwner: null,
      fencingToken: workerFencingToken,
      expiresAtMs: 0,
      expiresAtIso: workerLeaseExpiresAtIso,
      dbNowMs: Date.now(),
    }));
    if (leaseRes.fencingToken > 0 && leaseRes.acquired) {
      workerFencingToken = leaseRes.fencingToken;
      workerLeaseExpiresAtIso = leaseRes.expiresAtIso;
    }
    if (workerLeaseHeld && !leaseRes.acquired && leaseRes.currentOwner && leaseRes.currentOwner !== instanceId) {
      workerLeaseHeld = false;
      logger.warn(
        { instanceId, currentOwner: leaseRes.currentOwner, fencingToken: leaseRes.fencingToken },
        'Another worker instance holds leader lease; pausing local WhatsApp sockets reversibly'
      );
      void manager.pauseForLeaseYield();
      return;
    }
    const reacquiredLease = !workerLeaseHeld && leaseRes.acquired;
    workerLeaseHeld = leaseRes.acquired;
    manager.setLeadershipState(workerLeaseHeld, workerFencingToken);
    if (reacquiredLease) {
      void manager.resumeAfterLeaseAcquired(workerFencingToken);
    }
  }

  const keepAlive = manager.getKeepAliveStatus();
  await pool
    .query(
      `INSERT INTO system_settings (key, value, updated_at)
       VALUES ('worker_heartbeat', $1::jsonb, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [
        JSON.stringify({
          instanceId,
          leaderLeaseActive: workerLeaseHeld,
          fencingToken: workerFencingToken,
          alwaysOnline: true,
          lastSeenAt: new Date().toISOString(),
          activeSessions: manager.activeSocketCount(),
          connectedSessions: manager.openSocketCount(),
          openSessionIds: manager.openSessionIds(),
          connectingSessionIds: manager.connectingSessionIds(),
          keepAliveIntervalMs: keepAlive.intervalMs,
          lastKeepAliveAt: keepAlive.lastSweep?.checkedAt ?? null,
          lastKeepAliveAlive: keepAlive.lastSweep?.alive ?? null,
          publicUrl: publicUrl || null,
        }),
      ]
    )
    .catch((err) => {
      logger.warn({ err: err instanceof Error ? err.message : String(err) }, 'Failed to update worker_heartbeat');
    });
}

async function syncWorkerRegistrationAndHeartbeat(): Promise<void> {
  const publicUrl = resolvePublicWorkerUrl();
  let registeredUrl = publicUrl;

  if (publicUrl) {
    const cfgRes = await pool
      .query<{ value: unknown }>(`SELECT value FROM system_settings WHERE key = 'worker_config' LIMIT 1`)
      .catch(() => ({ rows: [] as Array<{ value: unknown }> }));
    const existing = parseSettingObj(cfgRes.rows[0]?.value);
    const existingUrl = typeof existing?.url === 'string' ? existing.url.trim() : '';

    if (!existingUrl || existing?.autoRegistered === true) {
      await pool
        .query(
          `INSERT INTO system_settings (key, value, updated_at)
           VALUES ('worker_config', $1::jsonb, NOW())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
          [JSON.stringify({ url: publicUrl, autoRegistered: true })]
        )
        .catch(() => {});
    } else {
      registeredUrl = existingUrl;
    }
  }

  await writeHeartbeat(publicUrl);

  if (!heartbeatTimer) {
    heartbeatTimer = setInterval(() => {
      void writeHeartbeat(publicUrl);
    }, 10_000);
    heartbeatTimer.unref();
  }

  if (!standbyLeaseTimer) {
    standbyLeaseTimer = setInterval(() => {
      if (!workerLeaseHeld && !shuttingDown && neonConnected && !neonQuotaExceeded) {
        void writeHeartbeat(publicUrl);
      }
    }, 10_000);
    standbyLeaseTimer.unref();
  }

  if (registeredUrl && !selfPingTimer) {
    const pingUrl = `${registeredUrl.replace(/\/+$/, '')}/health?keepalive=1`;
    selfPingTimer = setInterval(() => {
      void fetch(pingUrl, {
        headers: { 'X-Worker-Self-Ping': '1' },
        signal: AbortSignal.timeout(10_000),
      }).catch(() => {});
    }, 180_000);
    selfPingTimer.unref();
  }
}

function sendJson(res: http.ServerResponse, status: number, value: unknown) {
  res.writeHead(status, {
    ...securityHeaders,
    'Content-Type': 'application/json; charset=utf-8',
  });
  res.end(JSON.stringify(value));
}

async function readRawBody(req: http.IncomingMessage, maxBytes = MAX_INTERNAL_BODY_BYTES): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let exceededLimit = false;

    req.on('data', (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.length;
      if (size > maxBytes) {
        exceededLimit = true;
        chunks.length = 0;
        req.resume();
        reject(new RangeError('Request body is too large.'));
        return;
      }
      if (!exceededLimit) chunks.push(buffer);
    });
    req.on('end', () => {
      if (!exceededLimit) resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

function verifyHmac(rawBody: string, timestamp: string | undefined, signature: string | undefined): boolean {
  if (!timestamp || !signature || !/^\d{13}$/.test(timestamp) || !/^[a-f0-9]{64}$/i.test(signature)) {
    return false;
  }

  const now = Date.now();
  const ageMs = Math.abs(now - Number(timestamp));
  if (!Number.isFinite(ageMs) || ageMs > 60_000) return false;

  for (const [key, expiresAt] of seenSignatures) {
    if (expiresAt <= now) seenSignatures.delete(key);
  }

  const replayKey = `${timestamp}:${signature}`;
  if (seenSignatures.has(replayKey)) return false;
  let secret: string;
  try {
    secret = getWorkerSigningSecret();
  } catch {
    return false;
  }
  const expected = crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(signature, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  seenSignatures.set(replayKey, now + 60_000);
  return true;
}

const server = http.createServer(async (req, res) => {
  try {
  let parsedReqUrl: URL;
  try {
    parsedReqUrl = new URL(req.url || '/', 'http://localhost');
  } catch {
    sendJson(res, 400, { error: 'Invalid request URL' });
    return;
  }
  const pathname = parsedReqUrl.pathname;

  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/manifest.webmanifest') {
    res.writeHead(200, {
      ...securityHeaders,
      'Cache-Control': 'public, max-age=3600',
      'Content-Type': 'application/manifest+json; charset=utf-8',
    });
    res.end(req.method === 'HEAD' ? undefined : pwaManifest);
    return;
  }

  if ((req.method === 'GET' || req.method === 'HEAD') && (pathname === '/icon.svg' || pathname === '/favicon.ico')) {
    res.writeHead(200, {
      ...securityHeaders,
      'Cache-Control': 'public, max-age=86400',
      'Content-Type': 'image/svg+xml; charset=utf-8',
    });
    res.end(req.method === 'HEAD' ? undefined : appIconSvg);
    return;
  }

  if (
    (req.method === 'GET' || req.method === 'HEAD') &&
    (pathname === '/pwa-192x192.png' ||
      pathname === '/pwa-512x512.png' ||
      pathname === '/pwa-maskable-512x512.png' ||
      pathname === '/apple-touch-icon.png')
  ) {
    const icons = getPwaIcons();
    const iconBuffer =
      pathname === '/pwa-192x192.png'
        ? icons.icon192
        : pathname === '/pwa-512x512.png'
          ? icons.icon512
          : pathname === '/pwa-maskable-512x512.png'
            ? icons.maskable512
            : icons.apple180;
    res.writeHead(200, {
      ...securityHeaders,
      'Cache-Control': 'public, max-age=86400',
      'Content-Type': 'image/png',
      'Content-Length': String(iconBuffer.length),
    });
    res.end(req.method === 'HEAD' ? undefined : iconBuffer);
    return;
  }

  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/service-worker.js') {
    res.writeHead(200, {
      ...securityHeaders,
      'Cache-Control': 'no-cache',
      'Content-Type': 'application/javascript; charset=utf-8',
      'Service-Worker-Allowed': '/',
    });
    res.end(req.method === 'HEAD' ? undefined : serviceWorkerScript);
    return;
  }

  // Legacy PIN-protected worker ops console preserved at /worker-login & /worker-admin
  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/worker-login') {
    const activePool = neonConnected ? pool : undefined;
    if (req.method === 'GET' && (await hasAdminSessionAsync(req, activePool))) {
      res.writeHead(302, {
        ...securityHeaders,
        Location: '/worker-admin',
      });
      res.end();
      return;
    }
    res.writeHead(200, {
      ...securityHeaders,
      'Content-Type': 'text/html; charset=utf-8',
    });
    res.end(req.method === 'HEAD' ? undefined : loginPage);
    return;
  }

  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/worker-admin') {
    const activePool = neonConnected ? pool : undefined;
    if (req.method === 'GET' && !(await hasAdminSessionAsync(req, activePool))) {
      res.writeHead(302, {
        ...securityHeaders,
        Location: '/worker-login',
      });
      res.end();
      return;
    }
    res.writeHead(200, {
      ...securityHeaders,
      'Content-Type': 'text/html; charset=utf-8',
    });
    res.end(req.method === 'HEAD' ? undefined : adminPage);
    return;
  }

  // Unified in-process Web API (/api/*) for the merged React SPA
  if (pathname === '/api' || pathname.startsWith('/api/')) {
    const handled = await handleWebApiRequest(req, res, parsedReqUrl, {
      pool,
      manager,
      isDbConnected: () => neonConnected,
      isDbQuotaExceeded: () => neonQuotaExceeded,
      getLeaseInfo: () => ({
        held: workerLeaseHeld,
        fencingToken: workerFencingToken,
        expiresAtIso: workerLeaseExpiresAtIso,
      }),
      getHealthPayload: buildDetailedHealthPayload,
    });
    if (handled) return;
  }

  if ((req.method === 'GET' || req.method === 'HEAD') && (pathname === '/healthz' || pathname === '/readyz')) {
    if (req.method === 'HEAD') {
      res.writeHead(200, { ...securityHeaders, 'Content-Type': 'application/json; charset=utf-8' });
      res.end();
      return;
    }
    sendJson(res, 200, {
      ok: true,
      service: 'ultimate-bot-worker',
      alwaysOnline: true,
      database: neonConnected ? 'connected' : 'connecting',
      uptimeSec: Math.floor(process.uptime()),
    });
    return;
  }

  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/health') {
    const startedAt = Date.now();
    const isInternalPoll =
      req.headers['x-admin-console'] === '1' || req.headers['x-worker-self-ping'] === '1';
    const wantsKeepAlive =
      parsedReqUrl.searchParams.get('keepalive') === '1' ||
      parsedReqUrl.searchParams.get('pingBots') === '1';
    let keepAliveTriggered = false;
    if (wantsKeepAlive && Date.now() - lastExternalKeepAliveTriggerAt >= 60_000) {
      lastExternalKeepAliveTriggerAt = Date.now();
      keepAliveTriggered = true;
      void manager.pingAllConnectedBots('vercel');
    }
    const isUnconfigured = pool === unconfiguredPool;
    let dbOk = !isUnconfigured;
    if (!isUnconfigured) {
      if (neonQuotaExceeded && Date.now() - neonQuotaLastCheckedAt < NEON_QUOTA_HEALTH_COOLDOWN_MS) {
        dbOk = false;
      } else {
        try {
          await pool.query('SELECT 1');
          neonQuotaExceeded = false;
          neonQuotaWarnLogged = false;
          neonLastErrorCode = null;
        } catch (err) {
          recordNeonConnectionError(err);
          dbOk = false;
        }
      }
    }

    if (dbOk || isUnconfigured) {
      if (!isInternalPoll) {
        recordWorkerActivity({
          category: 'vercel',
          summary: `${req.method} /health${wantsKeepAlive ? '?keepalive=1' : ''} (200)`,
          detail: `${manager.openSocketCount()} connected / ${manager.activeSocketCount()} socket(s)${isUnconfigured ? ' (no DB)' : ''}`,
          status: 200,
          ok: true,
          durationMs: Date.now() - startedAt,
        });
      }
      if (req.method === 'HEAD') {
        res.writeHead(200, { ...securityHeaders, 'Content-Type': 'application/json; charset=utf-8' });
        res.end();
        return;
      }
      const [detailed, featureFlags] = await Promise.all([
        buildDetailedHealthPayload(dbOk),
        dbOk ? getGlobalFeatureFlags(pool).catch(() => null) : Promise.resolve(null),
      ]);
      sendJson(res, 200, {
        ...detailed,
        keepAliveTriggered,
        ...(featureFlags ? { featureFlags } : {}),
      });
    } else {
      if (!isInternalPoll) {
        recordWorkerActivity({
          category: 'vercel',
          summary: `${req.method} /health (503)`,
          detail: 'Database unavailable',
          status: 503,
          ok: false,
          durationMs: Date.now() - startedAt,
        });
      }
      if (req.method === 'HEAD') {
        res.writeHead(503, { ...securityHeaders, 'Content-Type': 'application/json; charset=utf-8' });
        res.end();
        return;
      }
      const offlineDetailed = await buildDetailedHealthPayload(false);
      sendJson(res, 503, offlineDetailed);
    }
    return;
  }

  if (req.method === 'GET' && (pathname === '/internal/worker/manifest' || pathname === '/internal/worker/health')) {
    if (!checkInternalRateLimit(req)) {
      sendJson(res, 429, { error: 'Rate limit exceeded. Slow down requests.' });
      return;
    }
    if (
      !verifyHmac(
        '',
        req.headers['x-worker-timestamp'] as string | undefined,
        req.headers['x-worker-signature'] as string | undefined
      )
    ) {
      sendJson(res, 401, { error: 'Invalid worker signature' });
      return;
    }
    const reqId = typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'].trim().slice(0, 80) : '';
    if (reqId) res.setHeader('X-Request-Id', reqId);

    if (pathname === '/internal/worker/manifest') {
      sendJson(res, 200, {
        ...buildWorkerManifestPayload(),
        ...(reqId ? { requestId: reqId } : {}),
      });
      return;
    }
    const isUnconfigured = pool === unconfiguredPool;
    let dbOk = !isUnconfigured;
    if (!isUnconfigured) {
      try {
        await pool.query('SELECT 1');
      } catch {
        dbOk = false;
      }
    }
    const detailed = await buildDetailedHealthPayload(dbOk);
    sendJson(res, dbOk || isUnconfigured ? 200 : 503, {
      ...detailed,
      ...(reqId ? { requestId: reqId } : {}),
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/internal/worker/diagnostics') {
    if (!checkInternalRateLimit(req)) {
      sendJson(res, 429, { error: 'Rate limit exceeded. Slow down requests.' });
      return;
    }
    if (!(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
      sendJson(res, 415, { error: 'Content-Type must be application/json' });
      return;
    }
    let rawBody: string;
    try {
      rawBody = await readRawBody(req, MAX_INTERNAL_BODY_BYTES);
    } catch {
      sendJson(res, 413, { error: 'Request body is too large' });
      return;
    }
    if (
      !verifyHmac(
        rawBody,
        req.headers['x-worker-timestamp'] as string | undefined,
        req.headers['x-worker-signature'] as string | undefined
      )
    ) {
      sendJson(res, 401, { error: 'Invalid worker signature' });
      return;
    }

    const reqId = typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'].trim().slice(0, 80) : '';
    const idemKey = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'].trim().slice(0, 120) : '';
    if (reqId) res.setHeader('X-Request-Id', reqId);

    const nowMs = Date.now();
    for (const [k, v] of diagnosticsIdempotencyCache) {
      if (v.expiresAt <= nowMs) diagnosticsIdempotencyCache.delete(k);
    }
    if (idemKey && diagnosticsIdempotencyCache.has(idemKey)) {
      const cached = diagnosticsIdempotencyCache.get(idemKey)!;
      sendJson(res, 200, { ...cached.payload, idempotentReplay: true, ...(reqId ? { requestId: reqId } : {}) });
      return;
    }

    let parsedDiagBody: Record<string, unknown> = {};
    try {
      const parsed: unknown = rawBody.trim() ? JSON.parse(rawBody) : {};
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        parsedDiagBody = parsed as Record<string, unknown>;
      }
    } catch {
      sendJson(res, 400, { error: 'Request body must be valid JSON' });
      return;
    }

    let dbOk = pool !== unconfiguredPool;
    if (dbOk) {
      try {
        await pool.query('SELECT 1');
      } catch {
        dbOk = false;
      }
    }
    const detailed = await buildDetailedHealthPayload(dbOk);
    const activity = parsedDiagBody.includeActivity === false ? null : getWorkerActivitySnapshot();
    const recentErrors = (activity?.entries ?? []).filter((e) => !e.ok).slice(0, 20);

    let sessionMetadata: Array<Record<string, unknown>> = [];
    if (parsedDiagBody.includeSessions !== false && dbOk && pool !== unconfiguredPool) {
      const sessList = await pool
        .query<{
          session_id: string;
          status: string;
          connection_method: string | null;
          last_error: string | null;
          last_connected_at: Date | null;
          last_activity_at: Date | null;
        }>(
          `SELECT session_id, status, connection_method, last_error, last_connected_at, last_activity_at
           FROM bot_connections
           ORDER BY updated_at DESC NULLS LAST
           LIMIT 50`
        )
        .catch(() => ({
          rows: [] as Array<{
            session_id: string;
            status: string;
            connection_method: string | null;
            last_error: string | null;
            last_connected_at: Date | null;
            last_activity_at: Date | null;
          }>,
        }));
      sessionMetadata = sessList.rows.map((r) => ({
        sessionId: r.session_id,
        dbStatus: r.status,
        method: r.connection_method,
        liveSocketConnected: manager.isSocketOpen(r.session_id),
        connecting: manager.isSessionConnecting(r.session_id),
        lastError: r.last_error ? r.last_error.slice(0, 160) : null,
        lastConnectedAt: r.last_connected_at,
        lastActivityAt: r.last_activity_at,
      }));
    }

    const checks = [
      {
        name: 'worker_process',
        status: detailed.stateStages.workerProcessOnline ? 'healthy' : 'failing',
        detail: `Instance ${detailed.instanceId} uptime ${detailed.uptimeSec}s`,
      },
      {
        name: 'neon_database',
        status: dbOk ? 'healthy' : 'failing',
        detail: dbOk ? 'PostgreSQL connection verified' : 'PostgreSQL query failed',
      },
      {
        name: 'leader_lease',
        status: detailed.lease.held ? 'healthy' : 'degraded',
        detail: detailed.lease.held
          ? `Held by self (fencing #${detailed.lease.fencingToken})`
          : `Standby mode (current leader: ${detailed.lease.ownerId || 'unclaimed'})`,
      },
      {
        name: 'whatsapp_sessions',
        status:
          detailed.sessions.totalRegistered === 0 || detailed.sessions.connectedSockets > 0
            ? 'healthy'
            : detailed.sessions.reconnectingSockets > 0
              ? 'degraded'
              : 'failing',
        detail: `${detailed.sessions.connectedSockets}/${detailed.sessions.totalRegistered} registered session(s) live`,
      },
      {
        name: 'message_processing',
        status: detailed.stateStages.messageProcessingOperational ? 'healthy' : 'degraded',
        detail: `Poller ${detailed.messageProcessing.pollerRunning ? 'running' : 'stopped'} · ${detailed.queues.pendingJobs} pending jobs, ${detailed.queues.deadLetterRetries} dead-letter`,
      },
    ];
    const overallStatus = checks.some((c) => c.status === 'failing')
      ? 'critical'
      : checks.some((c) => c.status === 'degraded')
        ? 'degraded'
        : 'healthy';

    const diagPayload: Record<string, unknown> = {
      ...detailed,
      ok: dbOk,
      overallStatus,
      generatedAt: new Date().toISOString(),
      checks,
      recentErrors,
      ...(sessionMetadata.length > 0 ? { sessionList: sessionMetadata } : {}),
      ...(activity ? { activitySummary: { vercelFetchCount: activity.vercelFetchCount, lastVercelFetchAt: activity.lastVercelFetchAt, entriesCount: activity.entries.length } } : {}),
      ...(reqId ? { requestId: reqId } : {}),
    };
    if (idemKey) {
      diagnosticsIdempotencyCache.set(idemKey, { expiresAt: nowMs + 60_000, payload: diagPayload });
    }
    sendJson(res, 200, diagPayload);
    return;
  }

  if (await handleAdminApiRequest(req, res, pool, manager)) return;

  const isConnect = pathname === '/internal/whatsapp/connect';
  const isReconnect = pathname === '/internal/whatsapp/reconnect';
  const isSend = pathname === '/internal/whatsapp/send';
  const isDisconnect = pathname === '/internal/whatsapp/disconnect';
  const isPause = pathname === '/internal/whatsapp/pause';
  const isPing = pathname === '/internal/whatsapp/ping';
  const isAction = pathname === '/internal/whatsapp/action';
  const isReact = pathname === '/internal/whatsapp/react';
  const isEdit = pathname === '/internal/whatsapp/edit';
  const isDelete = pathname === '/internal/whatsapp/delete';
  const isPin = pathname === '/internal/whatsapp/pin';
  const isEphemeral = pathname === '/internal/whatsapp/ephemeral';
  const isRead = pathname === '/internal/whatsapp/read';
  const isPresence = pathname === '/internal/whatsapp/presence';
  const isPoll = pathname === '/internal/whatsapp/poll';
  const isSendMedia = pathname === '/internal/whatsapp/send-media';
  const isSendLocation = pathname === '/internal/whatsapp/send-location';
  const isSendContact = pathname === '/internal/whatsapp/send-contact';
  const isStatus = pathname === '/internal/whatsapp/status';
  const isGroupMeta = pathname === '/internal/whatsapp/group/metadata';
  const isContactsList = pathname === '/internal/whatsapp/contacts/list';
  const isContactsSync = pathname === '/internal/whatsapp/contacts/sync';
  const isContactsUpdate = pathname === '/internal/whatsapp/contacts/update';
  const isContactsImport = pathname === '/internal/whatsapp/contacts/import';
  const isStatusesList = pathname === '/internal/whatsapp/statuses/list';
  const isStatusesDownload = pathname === '/internal/whatsapp/statuses/download';
  const isStatusesPrefs = pathname === '/internal/whatsapp/statuses/preferences';
  const isStatusesReact = pathname === '/internal/whatsapp/statuses/react';
  const isStatusesReactions = pathname === '/internal/whatsapp/statuses/reactions';
  const isViewOnceList = pathname === '/internal/whatsapp/view-once/list';
  const isViewOnceSave = pathname === '/internal/whatsapp/view-once/save';
  const isAntiDeleteList = pathname === '/internal/whatsapp/anti-delete/list';
  const isUserSettings = pathname === '/internal/whatsapp/settings';
  const isSchedules = pathname === '/internal/whatsapp/schedules';
  const isRetries = pathname === '/internal/whatsapp/retries';
  const isDiagnostics = pathname === '/internal/whatsapp/diagnostics';
  const isChannelEnsure = pathname === '/internal/whatsapp/channel/ensure';
  const isMemoryList = pathname === '/internal/whatsapp/memory/list';
  const isMemoryConsolidate = pathname === '/internal/whatsapp/memory/consolidate';
  const isMemoryPdf = pathname === '/internal/whatsapp/memory/pdf';

  const isKnownInternal =
    isConnect ||
    isReconnect ||
    isSend ||
    isDisconnect ||
    isPause ||
    isPing ||
    isAction ||
    isReact ||
    isEdit ||
    isDelete ||
    isPin ||
    isEphemeral ||
    isRead ||
    isPresence ||
    isPoll ||
    isSendMedia ||
    isSendLocation ||
    isSendContact ||
    isStatus ||
    isGroupMeta ||
    isContactsList ||
    isContactsSync ||
    isContactsUpdate ||
    isContactsImport ||
    isStatusesList ||
    isStatusesDownload ||
    isStatusesPrefs ||
    isStatusesReact ||
    isStatusesReactions ||
    isViewOnceList ||
    isViewOnceSave ||
    isAntiDeleteList ||
    isUserSettings ||
    isSchedules ||
    isRetries ||
    isDiagnostics ||
    isChannelEnsure ||
    isMemoryList ||
    isMemoryConsolidate ||
    isMemoryPdf;

  if (req.method !== 'POST' || !isKnownInternal) {
    if (
      (req.method === 'GET' || req.method === 'HEAD') &&
      !pathname.startsWith('/internal/') &&
      !pathname.startsWith('/admin/api/') &&
      !pathname.startsWith('/api/')
    ) {
      if (tryServeSpaStaticFile(req, res, pathname)) {
        return;
      }
      if (!path.extname(pathname) && tryServeSpaIndex(req, res)) {
        return;
      }
      if (pathname === '/') {
        res.writeHead(200, {
          ...securityHeaders,
          'Content-Type': 'text/html; charset=utf-8',
        });
        res.end(req.method === 'HEAD' ? undefined : loginPage);
        return;
      }
    }
    sendJson(res, 404, { error: 'Not found' });
    return;
  }

  if (!checkInternalRateLimit(req)) {
    res.writeHead(429, {
      ...securityHeaders,
      'Retry-After': '60',
      'Content-Type': 'application/json; charset=utf-8',
    });
    res.end(JSON.stringify({ error: 'Rate limit exceeded. Slow down requests.' }));
    return;
  }

  if (!(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
    sendJson(res, 415, { error: 'Content-Type must be application/json' });
    return;
  }

  const bodyLimit =
    isSendMedia || isStatus || isAction ? MAX_MEDIA_INTERNAL_BODY_BYTES : MAX_INTERNAL_BODY_BYTES;
  let rawBody: string;
  try {
    rawBody = await readRawBody(req, bodyLimit);
  } catch {
    sendJson(res, 413, { error: 'Request body is too large' });
    return;
  }

  const reqStartedAt = Date.now();

  if (
    !verifyHmac(
      rawBody,
      req.headers['x-worker-timestamp'] as string | undefined,
      req.headers['x-worker-signature'] as string | undefined
    )
  ) {
    recordWorkerActivity({
      category: 'vercel',
      summary: `POST ${pathname} (401)`,
      detail: 'Invalid or expired HMAC signature',
      status: 401,
      ok: false,
      durationMs: Date.now() - reqStartedAt,
    });
    sendJson(res, 401, { error: 'Invalid worker signature' });
    return;
  }

  try {
    const body = JSON.parse(rawBody) as Record<string, unknown> & {
      userId?: string;
      sessionId?: string;
      method?: 'pairing_code' | 'qr';
      phoneNumber?: string;
      freshAuth?: boolean;
      to?: string;
      text?: string;
      waMessageId?: string;
      quotedMessageId?: string;
      mentions?: string[];
      forwardFromJid?: string;
      forwardMessageId?: string;
      reason?: string;
    };

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendJson(res, 400, { error: 'Request body must be a JSON object' });
      return;
    }

    const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';

    if (isPing) {
      if (sessionId) {
        if (!userId) {
          sendJson(res, 400, { error: 'userId is required when sessionId is provided' });
          return;
        }
        const owns = await manager.verifyOwnership(userId, sessionId);
        if (!owns) {
          sendJson(res, 403, { error: 'Session ownership mismatch' });
          return;
        }
        const active = await manager.isUserActive(userId);
        if (!active) {
          sendJson(res, 403, { error: 'User account is suspended or inactive' });
          return;
        }
        const outcome = await manager.pingSession(sessionId, 'vercel');
        sendJson(res, 200, outcome);
        return;
      }

      const sweep = await manager.pingAllConnectedBots('vercel');
      sendJson(res, 200, { ok: true, ...sweep });
      return;
    }

    if (isDisconnect || isPause) {
      if (!sessionId) {
        sendJson(res, 400, { error: 'sessionId is required' });
        return;
      }
      if (userId) {
        const owns = await manager.verifyOwnership(userId, sessionId);
        if (!owns) {
          sendJson(res, 403, { error: 'Session ownership mismatch' });
          return;
        }
      }
      if (isPause) {
        const reason = typeof body.reason === 'string' ? body.reason.trim() : undefined;
        await manager.pauseSession(sessionId, userId || undefined, reason);
      } else {
        await manager.disconnectSession(sessionId, userId || undefined);
      }
      sendJson(res, 200, { ok: true });
      recordWorkerActivity({
        category: 'vercel',
        summary: `POST ${pathname} (200)`,
        detail: `Session ${sessionId.slice(0, 14)}`,
        status: 200,
        ok: true,
        durationMs: Date.now() - reqStartedAt,
      });
      return;
    }

    const requiresSessionId =
      !(
        isContactsList ||
        isContactsUpdate ||
        isContactsImport ||
        isStatusesList ||
        isStatusesPrefs ||
        isStatusesReactions ||
        isViewOnceList ||
        isAntiDeleteList ||
        isUserSettings ||
        isSchedules ||
        isRetries ||
        isChannelEnsure ||
        isMemoryList ||
        isMemoryConsolidate ||
        isMemoryPdf
      );

    if (!userId || (requiresSessionId && !sessionId)) {
      sendJson(res, 400, { error: requiresSessionId ? 'userId and sessionId are required' : 'userId is required' });
      return;
    }

    if (sessionId) {
      const owns = await manager.verifyOwnership(userId, sessionId);
      if (!owns) {
        recordWorkerActivity({
          category: 'vercel',
          summary: `POST ${pathname} (403)`,
          detail: 'Session ownership mismatch',
          status: 403,
          ok: false,
          durationMs: Date.now() - reqStartedAt,
        });
        sendJson(res, 403, { error: 'Session ownership mismatch' });
        return;
      }
    }

    const active = await manager.isUserActive(userId);
    if (!active) {
      recordWorkerActivity({
        category: 'vercel',
        summary: `POST ${pathname} (403)`,
        detail: 'User suspended/inactive',
        status: 403,
        ok: false,
        durationMs: Date.now() - reqStartedAt,
      });
      sendJson(res, 403, { error: 'User account is suspended or inactive' });
      return;
    }

    if (isContactsList) {
      const watchRaw = typeof body.statusWatchMode === 'string' ? body.statusWatchMode.trim() : '';
      const resRaw = typeof body.resolutionStatus === 'string' ? body.resolutionStatus.trim() : '';
      const out = await listUserContacts(pool, {
        userId,
        search: typeof body.search === 'string' ? body.search : undefined,
        statusWatchMode:
          watchRaw === 'default' || watchRaw === 'watch' || watchRaw === 'exclude'
            ? (watchRaw as StatusWatchMode)
            : undefined,
        resolutionStatus:
          resRaw === 'resolved' || resRaw === 'unresolved_lid' || resRaw === 'group'
            ? (resRaw as IdentityResolutionStatus)
            : undefined,
        includeGroups: Boolean(body.includeGroups),
        limit: typeof body.limit === 'number' ? body.limit : undefined,
        offset: typeof body.offset === 'number' ? body.offset : undefined,
      });
      sendJson(res, 200, { ok: true, ...out });
      return;
    }

    if (isContactsSync) {
      const out = await manager.syncContactsForSession({ userId, sessionId });
      sendJson(res, 200, out);
      return;
    }

    if (isContactsUpdate) {
      const idOrJid = typeof body.idOrJid === 'string' ? body.idOrJid.trim() : '';
      if (!idOrJid) {
        sendJson(res, 400, { error: 'idOrJid is required' });
        return;
      }
      const watchModeRaw =
        body.statusWatchMode !== undefined ? String(body.statusWatchMode).trim() : undefined;
      if (watchModeRaw && !['default', 'watch', 'exclude'].includes(watchModeRaw)) {
        sendJson(res, 400, { error: 'statusWatchMode must be default, watch, or exclude' });
        return;
      }
      const updated = await updateContactPreferences(pool, {
        userId,
        idOrJid,
        statusWatchMode: watchModeRaw as StatusWatchMode | undefined,
        customNotes: body.customNotes !== undefined ? (body.customNotes ? String(body.customNotes) : null) : undefined,
        displayName: body.displayName !== undefined ? (body.displayName ? String(body.displayName) : null) : undefined,
      });
      if (!updated) {
        sendJson(res, 404, { error: 'Contact not found for this user' });
        return;
      }
      if (watchModeRaw) {
        const prefs = await getStatusPreferences(pool, userId);
        const key = updated.primaryJid;
        const nextWatched = prefs.watchedJids.filter((j) => j !== key && j !== updated.lidJid && j !== updated.phoneJid);
        const nextExcluded = prefs.excludedJids.filter((j) => j !== key && j !== updated.lidJid && j !== updated.phoneJid);
        if (watchModeRaw === 'watch') nextWatched.push(key);
        if (watchModeRaw === 'exclude') nextExcluded.push(key);
        await saveStatusPreferences(pool, userId, {
          watchedJids: nextWatched,
          excludedJids: nextExcluded,
        });
      }
      publishWorkerEvent({
        type: 'contact.updated',
        userId,
        sessionId: sessionId || undefined,
        payload: { contactId: updated.id, primaryJid: updated.primaryJid, statusWatchMode: updated.statusWatchMode },
      });
      sendJson(res, 200, { ok: true, contact: updated });
      return;
    }

    if (isContactsImport) {
      const rawContacts = Array.isArray(body.contacts) ? body.contacts : null;
      if (!rawContacts || rawContacts.length === 0) {
        sendJson(res, 400, { error: 'contacts array is required (max 500 per request)' });
        return;
      }
      const normalizedInputs: PhoneContactImportInput[] = rawContacts
        .slice(0, 500)
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item)))
        .map((item) => ({
          name: typeof item.name === 'string' ? item.name : typeof item.displayName === 'string' ? item.displayName : undefined,
          phone: typeof item.phone === 'string' ? item.phone : typeof item.phoneNumber === 'string' ? item.phoneNumber : '',
          customNotes: typeof item.customNotes === 'string' ? item.customNotes : undefined,
          statusWatchMode:
            item.statusWatchMode === 'watch' || item.statusWatchMode === 'exclude' || item.statusWatchMode === 'default'
              ? (item.statusWatchMode as StatusWatchMode)
              : undefined,
        }));
      const imported = await importPhoneContacts(pool, {
        userId,
        sessionId: sessionId || undefined,
        defaultCountryCode: typeof body.defaultCountryCode === 'string' ? body.defaultCountryCode : undefined,
        contacts: normalizedInputs,
      });
      publishWorkerEvent({
        type: 'contact.updated',
        userId,
        sessionId: sessionId || undefined,
        payload: { source: 'phone_import', imported: imported.imported, updated: imported.updated },
      });
      recordWorkerActivity({
        category: 'vercel',
        summary: `POST /internal/whatsapp/contacts/import (200)`,
        detail: `${imported.imported} added, ${imported.updated} updated`,
        status: 200,
        ok: true,
        durationMs: Date.now() - reqStartedAt,
      });
      sendJson(res, 200, imported);
      return;
    }

    if (isMemoryList) {
      const pdfs = await listMemoryPdfs(pool, {
        userId,
        limit: typeof body.limit === 'number' ? body.limit : undefined,
      });
      sendJson(res, 200, { ok: true, pdfs, workerBusy: manager.isWorkerBusy() });
      return;
    }

    if (isMemoryConsolidate) {
      const result = await runIdleMemoryPdfConsolidation(pool, {
        userId,
        force: Boolean(body.force),
        isWorkerBusy: () => manager.isWorkerBusy(),
        maxPerCycle: typeof body.limit === 'number' ? body.limit : 20,
      });
      sendJson(res, 200, result);
      return;
    }

    if (isMemoryPdf) {
      const id = typeof body.id === 'string' ? body.id.trim() : '';
      if (!id) {
        sendJson(res, 400, { error: 'id is required' });
        return;
      }
      const item = await getMemoryPdfById(pool, id, userId);
      if (!item) {
        sendJson(res, 404, { error: 'Memory PDF not found' });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        id: item.id,
        title: item.title,
        contactName: item.contactName,
        remoteJid: item.remoteJid,
        factsCount: item.factsCount,
        byteSize: item.byteSize,
        lastConsolidatedAt: item.lastConsolidatedAt,
        pdfBase64: item.pdfBuffer.toString('base64'),
      });
      return;
    }

    if (isStatusesList) {
      const mediaRaw = typeof body.mediaType === 'string' ? body.mediaType.trim() : '';
      const out = await listStatuses(pool, {
        userId,
        mediaType:
          mediaRaw === 'text' || mediaRaw === 'image' || mediaRaw === 'video' || mediaRaw === 'audio'
            ? (mediaRaw as StatusMediaType)
            : undefined,
        contactQuery: typeof body.contactQuery === 'string' ? body.contactQuery : undefined,
        includeExpired: Boolean(body.includeExpired),
        limit: typeof body.limit === 'number' ? body.limit : undefined,
        offset: typeof body.offset === 'number' ? body.offset : undefined,
      });
      sendJson(res, 200, { ok: true, ...out });
      return;
    }

    if (isStatusesDownload) {
      const statusId = typeof body.statusId === 'string' ? body.statusId.trim() : '';
      if (!statusId) {
        sendJson(res, 400, { error: 'statusId is required' });
        return;
      }
      const out = await manager.downloadStatusForUser({ userId, sessionId, statusId });
      if (!out.ok) {
        sendJson(res, 400, { error: out.error || 'Could not download status' });
        return;
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    if (isStatusesPrefs) {
      const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : 'get';
      if (action === 'update') {
        const resSave = await saveStatusPreferences(pool, userId, body);
        if (!resSave.ok) {
          sendJson(res, 400, { error: resSave.error });
          return;
        }
        sendJson(res, 200, { ok: true, preferences: resSave.preferences });
        return;
      }
      const preferences = await getStatusPreferences(pool, userId);
      sendJson(res, 200, { ok: true, preferences });
      return;
    }

    if (isStatusesReact) {
      const statusId = typeof body.statusId === 'string' ? body.statusId.trim() : '';
      const emoji = typeof body.emoji === 'string' ? body.emoji.trim() : '';
      if (!statusId || !emoji) {
        sendJson(res, 400, { error: 'statusId and emoji are required' });
        return;
      }
      const out = await manager.reactToStatusForUser({ userId, sessionId, statusId, emoji });
      if (!out.ok) {
        sendJson(res, 400, { error: out.error || 'Could not send status reaction' });
        return;
      }
      sendJson(res, 200, { ok: true, reaction: out.reaction });
      return;
    }

    if (isStatusesReactions) {
      const out = await listStatusReactions(pool, {
        userId,
        limit: typeof body.limit === 'number' ? body.limit : undefined,
        offset: typeof body.offset === 'number' ? body.offset : undefined,
      });
      sendJson(res, 200, { ok: true, ...out });
      return;
    }

    if (isViewOnceList) {
      const flags = await getGlobalFeatureFlags(pool).catch(() => null);
      if (flags && !flags.viewOnceSaverEnabled) {
        sendJson(res, 403, { error: 'View-Once Saver is currently disabled by administrator' });
        return;
      }
      const out = await listViewOnceItems(pool, {
        userId,
        limit: typeof body.limit === 'number' ? body.limit : undefined,
        offset: typeof body.offset === 'number' ? body.offset : undefined,
        includeMedia: body.includeMedia !== false,
      });
      sendJson(res, 200, { ok: true, ...out });
      return;
    }

    if (isViewOnceSave) {
      const flags = await getGlobalFeatureFlags(pool).catch(() => null);
      if (flags && !flags.viewOnceSaverEnabled) {
        sendJson(res, 403, { error: 'View-Once Saver is currently disabled by administrator' });
        return;
      }
      const itemId = typeof body.itemId === 'string' ? body.itemId.trim() : '';
      if (!itemId) {
        sendJson(res, 400, { error: 'itemId is required' });
        return;
      }
      const out = await manager.saveViewOnceForUser({ userId, sessionId, itemId });
      if (!out.ok) {
        sendJson(res, 400, { error: out.error || 'Could not save view-once media' });
        return;
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    if (isAntiDeleteList) {
      const out = await listDeletedMessages(pool, {
        userId,
        limit: typeof body.limit === 'number' ? body.limit : undefined,
        offset: typeof body.offset === 'number' ? body.offset : undefined,
        includeMedia: body.includeMedia !== false,
      });
      sendJson(res, 200, { ok: true, ...out });
      return;
    }

    if (isUserSettings) {
      if (body.scope === 'global') {
        const featureFlags = await getGlobalFeatureFlags(pool);
        sendJson(res, 200, { ok: true, featureFlags });
        return;
      }
      const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : 'get';
      if (action === 'update') {
        const resSave = await updateUserBotSettings(pool, userId, body);
        if (!resSave.ok) {
          sendJson(res, 400, { error: resSave.error });
          return;
        }
        sendJson(res, 200, { ok: true, settings: resSave.settings });
        return;
      }
      const [settings, featureFlags] = await Promise.all([
        getUserBotSettings(pool, userId),
        getGlobalFeatureFlags(pool),
      ]);
      sendJson(res, 200, { ok: true, settings, featureFlags });
      return;
    }

    if (isSchedules) {
      const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : 'list';
      if (action === 'create') {
        if (!sessionId) {
          sendJson(res, 400, { error: 'sessionId is required to create a scheduled message' });
          return;
        }
        const to = typeof body.to === 'string' ? body.to.trim() : '';
        const content = typeof body.content === 'string' ? body.content.trim() : '';
        const sendAt = typeof body.sendAt === 'string' ? new Date(body.sendAt) : new Date(NaN);
        const recurrence =
          body.recurrence === 'daily' || body.recurrence === 'weekly' ? body.recurrence : 'none';
        if (!to || !content || Number.isNaN(sendAt.getTime())) {
          sendJson(res, 400, { error: 'to, content, and valid ISO sendAt are required' });
          return;
        }
        const resolved = await resolveOutboundTarget(pool, userId, to);
        const schedule = await createScheduledMessage(pool, {
          userId,
          sessionId,
          remoteJid: resolved.targetJid,
          content,
          sendAt,
          recurrence,
        });
        sendJson(res, 200, { ok: true, schedule });
        return;
      }
      if (action === 'cancel') {
        const id = typeof body.id === 'string' ? body.id.trim() : '';
        if (!id) {
          sendJson(res, 400, { error: 'id is required to cancel a scheduled message' });
          return;
        }
        const cancelled = await cancelScheduledMessage(pool, userId, id);
        sendJson(res, 200, { ok: true, cancelled });
        return;
      }
      const schedules = await listScheduledMessages(pool, {
        userId,
        status: typeof body.status === 'string' ? body.status : undefined,
        limit: typeof body.limit === 'number' ? body.limit : undefined,
      });
      sendJson(res, 200, { ok: true, schedules });
      return;
    }

    if (isRetries) {
      const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : 'list';
      if (action === 'retry') {
        const id = typeof body.id === 'string' ? body.id.trim() : '';
        if (!id) {
          sendJson(res, 400, { error: 'id is required' });
          return;
        }
        const upd = await pool.query(
          `UPDATE bot_failed_messages
           SET status = 'pending', next_retry_at = NOW(), locked_at = NULL, updated_at = NOW()
           WHERE id = $1 AND user_id = $2`,
          [id, userId]
        );
        publishWorkerEvent({
          type: 'queue.updated',
          userId,
          payload: { kind: 'retry_requeued', id },
        });
        sendJson(res, 200, { ok: true, updated: (upd.rowCount ?? 0) > 0 });
        return;
      }
      if (action === 'cancel') {
        const id = typeof body.id === 'string' ? body.id.trim() : '';
        if (!id) {
          sendJson(res, 400, { error: 'id is required' });
          return;
        }
        const upd = await pool.query(
          `UPDATE bot_failed_messages
           SET status = 'cancelled', locked_at = NULL, updated_at = NOW()
           WHERE id = $1 AND user_id = $2`,
          [id, userId]
        );
        sendJson(res, 200, { ok: true, cancelled: (upd.rowCount ?? 0) > 0 });
        return;
      }
      const listRes = await pool
        .query<{
          id: string;
          session_id: string;
          remote_jid: string;
          attempts: number;
          status: string;
          last_error: string | null;
          next_retry_at: Date;
          created_at: Date;
        }>(
          `SELECT id::text AS id, session_id, remote_jid, attempts, status, COALESCE(last_error, error_message) AS last_error, next_retry_at, created_at
           FROM bot_failed_messages
           WHERE user_id = $1
           ORDER BY created_at DESC
           LIMIT 50`,
          [userId]
        )
        .catch(() => ({
          rows: [] as Array<{
            id: string;
            session_id: string;
            remote_jid: string;
            attempts: number;
            status: string;
            last_error: string | null;
            next_retry_at: Date;
            created_at: Date;
          }>,
        }));
      sendJson(res, 200, { ok: true, retries: listRes.rows });
      return;
    }

    if (isDiagnostics) {
      const [connRes, jobsRes, retriesRes, schedRes, lidRes, statusRes] = await Promise.all([
        pool
          .query<{
            status: string;
            connection_method: string | null;
            phone_number: string | null;
            last_error: string | null;
            last_connected_at: Date | null;
            last_activity_at: Date | null;
          }>(
            `SELECT status, connection_method, phone_number, last_error, last_connected_at, last_activity_at
             FROM bot_connections WHERE session_id = $1 AND user_id = $2 LIMIT 1`,
            [sessionId, userId]
          )
          .catch(() => ({
            rows: [] as Array<{
              status: string;
              connection_method: string | null;
              phone_number: string | null;
              last_error: string | null;
              last_connected_at: Date | null;
              last_activity_at: Date | null;
            }>,
          })),
        pool
          .query<{ pending: string; failed: string }>(
            `SELECT
               COUNT(*) FILTER (WHERE status IN ('pending', 'processing'))::text AS pending,
               COUNT(*) FILTER (WHERE status = 'failed')::text AS failed
             FROM worker_jobs
             WHERE payload->>'userId' = $1`,
            [userId]
          )
          .catch(() => ({ rows: [{ pending: '0', failed: '0' }] })),
        pool
          .query<{ pending: string; failed: string }>(
            `SELECT
               COUNT(*) FILTER (WHERE status IN ('pending', 'processing', 'pending_retry'))::text AS pending,
               COUNT(*) FILTER (WHERE status IN ('failed', 'failed_permanent'))::text AS failed
             FROM bot_failed_messages WHERE user_id = $1`,
            [userId]
          )
          .catch(() => ({ rows: [{ pending: '0', failed: '0' }] })),
        pool
          .query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM bot_scheduled_messages WHERE user_id = $1 AND status = 'pending'`,
            [userId]
          )
          .catch(() => ({ rows: [{ cnt: '0' }] })),
        pool
          .query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM whatsapp_contacts WHERE user_id = $1 AND resolution_status = 'unresolved_lid'`,
            [userId]
          )
          .catch(() => ({ rows: [{ cnt: '0' }] })),
        pool
          .query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM whatsapp_status_items WHERE user_id = $1 AND expires_at > NOW()`,
            [userId]
          )
          .catch(() => ({ rows: [{ cnt: '0' }] })),
      ]);
      const conn = connRes.rows[0] ?? null;
      const featureFlags = await getGlobalFeatureFlags(pool).catch(() => null);
      sendJson(res, 200, {
        ok: true,
        workerVersion: WORKER_VERSION,
        uptimeSec: Math.floor(process.uptime()),
        session: {
          sessionId,
          dbStatus: conn?.status ?? 'unknown',
          connectionMethod: conn?.connection_method ?? null,
          phoneNumber: conn?.phone_number ?? null,
          lastError: conn?.last_error ?? null,
          lastConnectedAt: conn?.last_connected_at ?? null,
          lastActivityAt: conn?.last_activity_at ?? null,
          liveSocketConnected: manager.isSocketOpen(sessionId),
        },
        queues: {
          pendingJobs: Number(jobsRes.rows[0]?.pending || 0),
          failedJobs: Number(jobsRes.rows[0]?.failed || 0),
          pendingRetries: Number(retriesRes.rows[0]?.pending || 0),
          deadLetterRetries: Number(retriesRes.rows[0]?.failed || 0),
          pendingScheduled: Number(schedRes.rows[0]?.cnt || 0),
        },
        identity: {
          unresolvedLidCount: Number(lidRes.rows[0]?.cnt || 0),
        },
        statuses: {
          activeLast24h: Number(statusRes.rows[0]?.cnt || 0),
        },
        keepAlive: manager.getKeepAliveStatus(),
        wsStats: getWsStats(),
        instanceId: getWorkerInstanceId(),
        leaderLeaseActive: workerLeaseHeld,
        ...(featureFlags ? { featureFlags } : {}),
      });
      return;
    }

    if (isChannelEnsure) {
      const waitMs = typeof body.waitMs === 'number' ? Math.max(0, Math.min(8_000, body.waitMs)) : 4_500;
      const outcome = await manager.ensureSessionOnline(userId, sessionId || undefined, waitMs);
      recordWorkerActivity({
        category: 'vercel',
        summary: `Channel ensure (${outcome.status})`,
        detail: `${outcome.sessionId ? outcome.sessionId.slice(0, 14) : userId.slice(0, 12)} · recovered=${outcome.recovered}`,
        status: outcome.ok ? 200 : 400,
        ok: outcome.ok,
        durationMs: Date.now() - reqStartedAt,
      });
      sendJson(res, 200, {
        ...outcome,
        workerVersion: WORKER_VERSION,
        uptimeSec: Math.floor(process.uptime()),
        wsStats: getWsStats(),
      });
      return;
    }

    if (isSend) {
      const to = typeof body.to === 'string' ? body.to.trim() : '';
      const text = typeof body.text === 'string' ? body.text : '';
      const waMessageId =
        typeof body.waMessageId === 'string' && body.waMessageId.trim() ? body.waMessageId.trim() : undefined;
      const quotedMessageId =
        typeof body.quotedMessageId === 'string' && body.quotedMessageId.trim()
          ? body.quotedMessageId.trim()
          : undefined;
      const forwardFromJid =
        typeof body.forwardFromJid === 'string' && body.forwardFromJid.trim()
          ? body.forwardFromJid.trim()
          : undefined;
      const forwardMessageId =
        typeof body.forwardMessageId === 'string' && body.forwardMessageId.trim()
          ? body.forwardMessageId.trim()
          : undefined;
      const mentions = Array.isArray(body.mentions) ? body.mentions.map(String) : undefined;
      if (!to || (!text && !forwardMessageId)) {
        sendJson(res, 400, { error: 'to and text (or forwardMessageId) are required' });
        return;
      }
      const sentResult = await manager.sendTextMessage({
        userId,
        sessionId,
        to,
        text,
        waMessageId,
        quotedMessageId,
        mentions,
        forwardFromJid,
        forwardMessageId,
      });
      sendJson(res, 200, { ok: true, ...sentResult });
      recordWorkerActivity({
        category: 'vercel',
        summary: `POST /internal/whatsapp/send (200)`,
        detail: `Session ${sessionId.slice(0, 14)}`,
        status: 200,
        ok: true,
        durationMs: Date.now() - reqStartedAt,
      });
      return;
    }

    if (isAction) {
      const remoteJid = typeof body.remoteJid === 'string' ? body.remoteJid.trim() : '';
      const action = typeof body.action === 'string' ? body.action.trim() : '';
      const payload =
        body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
          ? (body.payload as Record<string, unknown>)
          : {};
      if (!remoteJid || !action) {
        sendJson(res, 400, { error: 'remoteJid and action are required' });
        return;
      }
      const out = await manager.dispatchAction({ userId, sessionId, remoteJid, action, payload });
      sendJson(res, 200, typeof out === 'object' && out ? { ok: true, ...(out as Record<string, unknown>) } : { ok: true });
      recordWorkerActivity({
        category: 'vercel',
        summary: `POST /internal/whatsapp/action (${action})`,
        detail: `Session ${sessionId.slice(0, 14)}`,
        status: 200,
        ok: true,
        durationMs: Date.now() - reqStartedAt,
      });
      return;
    }

    if (isReact) {
      const remoteJid = typeof body.remoteJid === 'string' ? body.remoteJid.trim() : '';
      const targetMessageId = typeof body.targetMessageId === 'string' ? body.targetMessageId.trim() : '';
      const emoji = typeof body.emoji === 'string' ? body.emoji : '';
      if (!remoteJid || !targetMessageId) {
        sendJson(res, 400, { error: 'remoteJid and targetMessageId are required' });
        return;
      }
      const out = await manager.sendReaction({
        userId,
        sessionId,
        remoteJid,
        targetMessageId,
        emoji,
        fromMe: Boolean(body.fromMe),
      });
      sendJson(res, 200, out);
      return;
    }

    if (isEdit) {
      const remoteJid = typeof body.remoteJid === 'string' ? body.remoteJid.trim() : '';
      const targetMessageId = typeof body.targetMessageId === 'string' ? body.targetMessageId.trim() : '';
      const newText = typeof body.newText === 'string' ? body.newText : '';
      if (!remoteJid || !targetMessageId || !newText) {
        sendJson(res, 400, { error: 'remoteJid, targetMessageId, and newText are required' });
        return;
      }
      const out = await manager.editMessage({ userId, sessionId, remoteJid, targetMessageId, newText });
      sendJson(res, 200, out);
      return;
    }

    if (isDelete) {
      const remoteJid = typeof body.remoteJid === 'string' ? body.remoteJid.trim() : '';
      const targetMessageId = typeof body.targetMessageId === 'string' ? body.targetMessageId.trim() : '';
      if (!remoteJid || !targetMessageId) {
        sendJson(res, 400, { error: 'remoteJid and targetMessageId are required' });
        return;
      }
      const out = await manager.deleteMessage({
        userId,
        sessionId,
        remoteJid,
        targetMessageId,
        fromMe: body.fromMe === undefined ? true : Boolean(body.fromMe),
      });
      sendJson(res, 200, out);
      return;
    }

    if (isPin) {
      const remoteJid = typeof body.remoteJid === 'string' ? body.remoteJid.trim() : '';
      const targetMessageId = typeof body.targetMessageId === 'string' ? body.targetMessageId.trim() : '';
      if (!remoteJid || !targetMessageId) {
        sendJson(res, 400, { error: 'remoteJid and targetMessageId are required' });
        return;
      }
      const out = await manager.pinMessage({
        userId,
        sessionId,
        remoteJid,
        targetMessageId,
        pin: body.pin === undefined ? true : Boolean(body.pin),
        durationSec: typeof body.durationSec === 'number' ? body.durationSec : undefined,
        fromMe: Boolean(body.fromMe),
      });
      sendJson(res, 200, out);
      return;
    }

    if (isEphemeral) {
      const remoteJid = typeof body.remoteJid === 'string' ? body.remoteJid.trim() : '';
      const expirationSec = Number(body.expirationSec ?? 0);
      if (!remoteJid || !Number.isFinite(expirationSec)) {
        sendJson(res, 400, { error: 'remoteJid and expirationSec are required' });
        return;
      }
      const out = await manager.setEphemeral({ userId, sessionId, remoteJid, expirationSec });
      sendJson(res, 200, out);
      return;
    }

    if (isRead) {
      const remoteJid = typeof body.remoteJid === 'string' ? body.remoteJid.trim() : '';
      const messageIds = Array.isArray(body.messageIds) ? body.messageIds.map(String) : [];
      if (!remoteJid || messageIds.length === 0) {
        sendJson(res, 400, { error: 'remoteJid and messageIds are required' });
        return;
      }
      const out = await manager.markMessagesRead({ userId, sessionId, remoteJid, messageIds });
      sendJson(res, 200, out);
      return;
    }

    if (isPresence) {
      const remoteJid = typeof body.remoteJid === 'string' ? body.remoteJid.trim() : '';
      const state = typeof body.state === 'string' ? body.state.trim() : '';
      if (!remoteJid || !['composing', 'recording', 'paused', 'available'].includes(state)) {
        sendJson(res, 400, { error: 'remoteJid and valid presence state are required' });
        return;
      }
      const out = await manager.sendPresence({
        userId,
        sessionId,
        remoteJid,
        state: state as 'composing' | 'recording' | 'paused' | 'available',
      });
      sendJson(res, 200, out);
      return;
    }

    if (isPoll) {
      const remoteJid = typeof body.remoteJid === 'string' ? body.remoteJid.trim() : '';
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      const values = Array.isArray(body.values) ? body.values.map(String) : [];
      if (!remoteJid || !name || values.length < 2) {
        sendJson(res, 400, { error: 'remoteJid, name, and at least 2 poll values are required' });
        return;
      }
      const out = await manager.sendPoll({
        userId,
        sessionId,
        remoteJid,
        name,
        values,
        selectableCount: typeof body.selectableCount === 'number' ? body.selectableCount : undefined,
      });
      sendJson(res, 200, out);
      return;
    }

    if (isSendMedia) {
      const remoteJid = typeof body.remoteJid === 'string' ? body.remoteJid.trim() : '';
      const mediaType = typeof body.mediaType === 'string' ? body.mediaType.trim() : '';
      const urlOrBase64 = typeof body.urlOrBase64 === 'string' ? body.urlOrBase64.trim() : '';
      if (
        !remoteJid ||
        !urlOrBase64 ||
        !['image', 'video', 'audio', 'document', 'sticker'].includes(mediaType)
      ) {
        sendJson(res, 400, { error: 'remoteJid, valid mediaType, and urlOrBase64 are required' });
        return;
      }
      const out = await manager.sendMedia({
        userId,
        sessionId,
        remoteJid,
        mediaType: mediaType as 'image' | 'video' | 'audio' | 'document' | 'sticker',
        urlOrBase64,
        mimeType: typeof body.mimeType === 'string' ? body.mimeType : undefined,
        fileName: typeof body.fileName === 'string' ? body.fileName : undefined,
        caption: typeof body.caption === 'string' ? body.caption : undefined,
        ptt: Boolean(body.ptt),
      });
      sendJson(res, 200, out);
      return;
    }

    if (isSendLocation) {
      const remoteJid = typeof body.remoteJid === 'string' ? body.remoteJid.trim() : '';
      const latitude = Number(body.latitude);
      const longitude = Number(body.longitude);
      if (!remoteJid || !Number.isFinite(latitude) || !Number.isFinite(longitude)) {
        sendJson(res, 400, { error: 'remoteJid, latitude, and longitude are required' });
        return;
      }
      const out = await manager.sendLocation({
        userId,
        sessionId,
        remoteJid,
        latitude,
        longitude,
        name: typeof body.name === 'string' ? body.name : undefined,
        address: typeof body.address === 'string' ? body.address : undefined,
      });
      sendJson(res, 200, out);
      return;
    }

    if (isSendContact) {
      const remoteJid = typeof body.remoteJid === 'string' ? body.remoteJid.trim() : '';
      const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : '';
      const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
      if (!remoteJid || !displayName || !phone) {
        sendJson(res, 400, { error: 'remoteJid, displayName, and phone are required' });
        return;
      }
      const out = await manager.sendContact({ userId, sessionId, remoteJid, displayName, phone });
      sendJson(res, 200, out);
      return;
    }

    if (isStatus) {
      const out = await manager.publishStatus({
        userId,
        sessionId,
        text: typeof body.text === 'string' ? body.text : undefined,
        imageBase64OrUrl: typeof body.imageBase64OrUrl === 'string' ? body.imageBase64OrUrl : undefined,
        caption: typeof body.caption === 'string' ? body.caption : undefined,
        backgroundColor: typeof body.backgroundColor === 'string' ? body.backgroundColor : undefined,
      });
      sendJson(res, 200, out);
      return;
    }

    if (isGroupMeta) {
      const groupJid = typeof body.groupJid === 'string' ? body.groupJid.trim() : '';
      if (!groupJid) {
        sendJson(res, 400, { error: 'groupJid is required' });
        return;
      }
      const out = await manager.getGroupMetadata({ userId, sessionId, groupJid });
      sendJson(res, 200, out);
      return;
    }

    let method = body.method;
    let resolvedPhone = normalizeWhatsAppPhone(typeof body.phoneNumber === 'string' ? body.phoneNumber : null);

    if (isReconnect) {
      const savedRes = await pool.query<{
        connection_method: string | null;
        phone_number: string | null;
        encrypted_creds: string | null;
      }>(
        `SELECT connection_method, phone_number, encrypted_creds
         FROM bot_connections WHERE session_id = $1 LIMIT 1`,
        [sessionId]
      );
      const saved = savedRes.rows[0];
      if (!inspectEncryptedCredsStatus(saved?.encrypted_creds).registered) {
        sendJson(res, 400, { error: 'No registered WhatsApp session found yet. Complete QR code or pairing code linking first.' });
        return;
      }
      if (!method) {
        method = saved.connection_method === 'pairing_code' ? 'pairing_code' : 'qr';
      }
      if (!resolvedPhone) {
        resolvedPhone = normalizeWhatsAppPhone(saved.phone_number);
      }
    }

    if (!method) method = 'qr';
    if (method !== 'qr' && method !== 'pairing_code') {
      sendJson(res, 400, { error: 'Invalid WhatsApp connection method' });
      return;
    }

    if (isConnect) {
      const featureFlags = await getGlobalFeatureFlags(pool);
      if (method === 'pairing_code' && !featureFlags.pairingCodeEnabled) {
        sendJson(res, 403, { error: 'Pairing-code linking is currently switched OFF by administrator.' });
        return;
      }
      if (method === 'qr' && !featureFlags.qrPairingEnabled) {
        sendJson(res, 403, { error: 'QR pairing is currently switched OFF by administrator.' });
        return;
      }
    }

    if (isConnect && method === 'pairing_code' && (!resolvedPhone || !/^\d{6,15}$/.test(resolvedPhone))) {
      sendJson(res, 400, { error: 'A valid phone number is required for pairing code setup' });
      return;
    }

    const result = await manager.startSession({
      userId,
      sessionId,
      method,
      phoneNumber: resolvedPhone ?? undefined,
      freshAuth: isConnect ? Boolean(body.freshAuth ?? true) : false,
      waitForCodeMs: isConnect ? 15_000 : 0,
    });
    sendJson(res, 200, { ok: true, ...result });
    recordWorkerActivity({
      category: 'vercel',
      summary: `POST ${pathname} (200)`,
      detail: `Session ${sessionId.slice(0, 14)} · ${method}`,
      status: 200,
      ok: true,
      durationMs: Date.now() - reqStartedAt,
    });
  } catch (err) {
    const shortMsg = err instanceof Error ? err.message.slice(0, 180) : 'Worker request failed';
    recordWorkerActivity({
      category: 'vercel',
      summary: `POST ${pathname} (500)`,
      detail: shortMsg.slice(0, 120),
      status: 500,
      ok: false,
      durationMs: Date.now() - reqStartedAt,
    });
    if (!res.headersSent) {
      sendJson(res, 500, { error: shortMsg });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
  } catch (err) {
    logger.error({ err }, 'Unhandled HTTP request error');
    if (!res.headersSent) {
      sendJson(res, 500, { error: 'Internal server error' });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
});

server.on('clientError', (err, socket) => {
  if ((err as NodeJS.ErrnoException).code === 'ECONNRESET' || !socket.writable) return;
  socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
});

server.on('upgrade', (req, socket, head) => {
  handleWorkerWebSocketUpgrade(req, socket as import('node:net').Socket, head);
});

function resolveListenPort(): number {
  const raw = cleanEnv('PORT') || cleanEnv('WORKER_PORT');
  const parsed = Number(raw);
  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
    return parsed;
  }
  return 3000;
}

const port = resolveListenPort();
let neonRestoreAttempts = 0;
let neonRestoreTimer: NodeJS.Timeout | null = null;
let neonRestoreInFlight: Promise<void> | null = null;

async function verifyNeonAndRestore(): Promise<void> {
  if (!dbUrl || pool === unconfiguredPool || neonConnected) return;
  if (neonRestoreInFlight) return neonRestoreInFlight;

  neonRestoreInFlight = (async () => {
    try {
      await pool.query('SELECT 1');
      await ensurePlatformTables(pool);
      await ensureBehaviorTables(pool);
      await pool.query('SELECT id FROM users LIMIT 0');
      await pool.query('SELECT session_id FROM bot_connections LIMIT 0');
      await pool.query('SELECT key_id FROM whatsapp_auth_keys LIMIT 0');
      await pool.query('SELECT id FROM ai_providers LIMIT 0');
      neonConnected = true;
      neonQuotaExceeded = false;
      neonQuotaWarnLogged = false;
      neonLastErrorCode = null;
      neonRestoreAttempts = 0;
      if (neonRestoreTimer) {
        clearTimeout(neonRestoreTimer);
        neonRestoreTimer = null;
      }
      logger.info('Connected to shared Neon database');

      await loadOrGenerateWorkerSecrets(pool);
      await loadPersistedAdminSessions(pool);
      // Atomic DB-time worker leader lease acquisition; standby replicas never steal an active unexpired leader lease.
      let leaseRes = await acquireOrRenewWorkerLease(pool, getWorkerInstanceId(), 25_000);
      if (!leaseRes.acquired && !shuttingDown) {
        const leaseDeadline = Date.now() + 4_000;
        while (!leaseRes.acquired && !shuttingDown && Date.now() < leaseDeadline) {
          logger.info(
            { currentOwner: leaseRes.currentOwner },
            'Waiting briefly for previous worker replica to yield leader lease'
          );
          await new Promise((r) => setTimeout(r, 400));
          leaseRes = await acquireOrRenewWorkerLease(pool, getWorkerInstanceId(), 25_000);
        }
      }
      workerLeaseHeld = leaseRes.acquired;
      workerFencingToken = leaseRes.fencingToken;
      workerLeaseExpiresAtIso = leaseRes.acquired ? leaseRes.expiresAtIso : null;
      manager.setLeadershipState(workerLeaseHeld, workerFencingToken);

      void syncEnvAiProviders(pool)
        .catch((err) => logger.warn({ err }, 'Background AI provider sync skipped'))
        .finally(() => {
          startAiSelfHealingLoop(pool);
        });

      await syncWorkerRegistrationAndHeartbeat();
      manager.startWatchdog();
      startIdleMemoryPdfLoop(pool, {
        isLeader: () => workerLeaseHeld && !shuttingDown,
        isWorkerBusy: () => manager.isWorkerBusy(),
        intervalMs: 90_000,
      });
      if (!jobPoller) {
        jobPoller = startJobPoller(pool, manager, { isLeader: () => workerLeaseHeld && !shuttingDown });
      }
      if (!dbMaintenanceLoop) {
        dbMaintenanceLoop = startDatabaseMaintenanceLoop(pool, {
          isLeader: () => workerLeaseHeld && !shuttingDown,
        });
      }
      recordWorkerActivity({
        category: 'system',
        summary: 'Worker connected to Neon DB & ready',
        detail: `Instance ${getWorkerInstanceId()} (lease=${workerLeaseHeld}, token=${workerFencingToken})`,
        ok: true,
      });
      if (workerLeaseHeld && !shuttingDown) {
        void manager.restoreActiveSessions().catch((err) => {
          logger.error({ err }, 'Initial restoreActiveSessions failed; watchdog will retry automatically');
        });
      }
    } catch (err) {
      neonRestoreAttempts += 1;
      const quotaHit = recordNeonConnectionError(err);
      const retryDelayMs = quotaHit
        ? NEON_QUOTA_RETRY_MS
        : Math.min(60_000, 5000 * 2 ** Math.min(neonRestoreAttempts - 1, 3));
      if (quotaHit) {
        if (!neonQuotaWarnLogged) {
          neonQuotaWarnLogged = true;
          logger.warn(
            { code: '53000', retryDelayMs },
            'Shared Neon database quota exceeded; pausing retries for 10m to stop log spam. Upgrade your Neon plan or update DATABASE_URL.'
          );
        }
      } else {
        logger.error(
          { err, retryDelayMs },
          'Shared Neon database is currently unreachable; retrying restore automatically'
        );
      }
      if (!neonRestoreTimer) {
        neonRestoreTimer = setTimeout(() => {
          neonRestoreTimer = null;
          void verifyNeonAndRestore();
        }, retryDelayMs);
        neonRestoreTimer.unref();
      }
    } finally {
      neonRestoreInFlight = null;
    }
  })();

  return neonRestoreInFlight;
}

async function boot() {
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  let triedIpv4Fallback = false;
  server.on('error', (err: NodeJS.ErrnoException) => {
    if (!triedIpv4Fallback && (err.code === 'EAFNOSUPPORT' || err.code === 'EADDRNOTAVAIL')) {
      triedIpv4Fallback = true;
      logger.warn({ port, code: err.code }, 'Dual-stack IPv6 listen unavailable, falling back to 0.0.0.0');
      server.listen(port, '0.0.0.0');
      return;
    }
    logger.error({ err, port }, 'HTTP server failed to bind port');
    process.exit(1);
  });

  server.listen(port, '0.0.0.0', () => {
    const addr = server.address();
    logger.info(
      {
        port,
        address: typeof addr === 'object' && addr ? addr.address : undefined,
        family: typeof addr === 'object' && addr ? addr.family : undefined,
      },
      'Ultimate Bot WhatsApp worker is listening'
    );
    void verifyNeonAndRestore();
  });
}

let shuttingDown = false;

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  const forceExitTimer = setTimeout(() => process.exit(0), 5_000);
  forceExitTimer.unref();

  if (neonRestoreTimer) {
    clearTimeout(neonRestoreTimer);
    neonRestoreTimer = null;
  }
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (standbyLeaseTimer) {
    clearInterval(standbyLeaseTimer);
    standbyLeaseTimer = null;
  }
  if (selfPingTimer) {
    clearInterval(selfPingTimer);
    selfPingTimer = null;
  }
  if (jobPoller) {
    jobPoller.stop();
    jobPoller = null;
  }
  if (dbMaintenanceLoop) {
    dbMaintenanceLoop.stop();
    dbMaintenanceLoop = null;
  }
  stopAiSelfHealingLoop();
  stopIdleMemoryPdfLoop();
  stopWsHub();
  const serverClosed = new Promise<void>((resolve) => server.close(() => resolve()));
  if (typeof server.closeIdleConnections === 'function') {
    server.closeIdleConnections();
  }
  await manager.shutdownAll();
  await releaseWorkerLease(pool, getWorkerInstanceId()).catch(() => {});
  workerLeaseHeld = false;
  await serverClosed;
  await pool.end().catch(() => {});
  process.exit(0);
}

process.on('unhandledRejection', (reason) => {
  logger.error({ err: reason instanceof Error ? reason : String(reason) }, 'Unhandled rejection prevented worker crash');
});

process.on('uncaughtException', (err) => {
  logger.error({ err }, 'Uncaught exception caught on always-on worker');
});

process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());

boot().catch((err) => {
  logger.error({ err }, 'Ultimate Bot WhatsApp worker failed to start');
  process.exit(1);
});
