import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import type { Pool } from 'pg';
import { cleanEnv, getWorkerSigningSecret } from './neon-auth-state.js';
import {
  buildWorkerManifestPayload,
  VERCEL_ROUTE_CONTRACT,
  WORKER_ROUTE_MANIFEST,
  type WorkerRouteSpec,
} from './worker-manifest.js';
import { WORKER_VERSION } from './worker-meta.js';

export type WorkerUrlValidationResult =
  | { ok: true; url: string; hostname: string; resolvedIps: string[]; isSelfTarget: boolean }
  | { ok: false; error: string };

export type RouteCompatibilityStatus = 'compatible' | 'missing' | 'incompatible' | 'deprecated' | 'unexpected';

export type RouteCompatibilityItem = {
  id: string;
  path: string;
  method: 'GET' | 'POST' | 'WS';
  auth: string;
  category: string;
  safety: 'read_only_safe' | 'stateful_write';
  requiredByVercel: boolean;
  compatibility: RouteCompatibilityStatus;
  notes: string;
  safeTestPayload?: Record<string, unknown>;
};

export type RouteTestResult = {
  routeId: string;
  path: string;
  method: string;
  ok: boolean;
  skipped?: boolean;
  status: number | null;
  latencyMs: number;
  summary: string;
  responsePreview?: Record<string, unknown> | null;
  error?: string;
};

export type WorkerDiscoverySnapshot = {
  ok: boolean;
  targetUrl: string;
  isSelfTarget: boolean;
  reachable: boolean;
  authValid: boolean;
  workerVersion: string | null;
  overallStatus: 'healthy' | 'degraded' | 'offline' | 'auth_error';
  health: Record<string, unknown> | null;
  diagnostics: Record<string, unknown> | null;
  manifestVersion: string | null;
  capabilities: Record<string, unknown> | null;
  routeCompatibility: RouteCompatibilityItem[];
  compatibilitySummary: {
    totalChecked: number;
    compatible: number;
    missing: number;
    incompatible: number;
    deprecated: number;
    unexpected: number;
  };
  errors: string[];
  checkedAt: string;
};

function isPrivateOrDisallowedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return true;
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && parts[2] === 2) return true; // TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isPrivateOrDisallowedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase();
  if (!ip) return true;
  if (net.isIPv4(ip)) return isPrivateOrDisallowedIpv4(ip);
  if (!net.isIPv6(ip)) return true;

  if (ip === '::' || ip === '::1') return true;
  if (ip.startsWith('::ffff:')) {
    const mapped = ip.slice('::ffff:'.length);
    if (net.isIPv4(mapped)) return isPrivateOrDisallowedIpv4(mapped);
  }
  const firstHex = ip.split(':')[0] || '';
  const firstWord = Number.parseInt(firstHex || '0', 16);
  if (!Number.isNaN(firstWord)) {
    // fc00::/7 (Unique Local Address)
    if ((firstWord & 0xfe00) === 0xfc00) return true;
    // fe80::/10 (Link-Local)
    if ((firstWord & 0xffc0) === 0xfe80) return true;
    // ff00::/8 (Multicast)
    if ((firstWord & 0xff00) === 0xff00) return true;
  }
  return false;
}

export async function normalizeAndValidateWorkerUrl(rawUrl: string): Promise<WorkerUrlValidationResult> {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Worker URL is required.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`);
  } catch {
    return { ok: false, error: 'Worker URL is not a valid URL.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'External Worker URL must use HTTPS.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Worker URL must not embed credentials.' };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, error: 'Worker URL must be a base origin/path without query parameters or hash fragments.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    return { ok: false, error: 'Disallowed internal or local hostname.' };
  }

  if (net.isIP(host)) {
    if (isPrivateOrDisallowedIp(host)) {
      return { ok: false, error: 'Disallowed private, loopback, or metadata IP address.' };
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return {
      ok: true,
      url: `${parsed.origin}${cleanPath === '/' ? '' : cleanPath}`,
      hostname: host,
      resolvedIps: [host],
      isSelfTarget: false,
    };
  }

  let resolvedIps: string[] = [];
  try {
    const records = await dns.lookup(host, { all: true });
    resolvedIps = records.map((r) => r.address).filter(Boolean);
  } catch {
    return { ok: false, error: `Could not resolve hostname "${host}".` };
  }

  if (resolvedIps.length === 0) {
    return { ok: false, error: `Hostname "${host}" resolved to no IP addresses.` };
  }

  for (const ip of resolvedIps) {
    if (isPrivateOrDisallowedIp(ip)) {
      return {
        ok: false,
        error: `Hostname "${host}" resolved to a private or non-routable IP address and was blocked for security.`,
      };
    }
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return {
    ok: true,
    url: `${parsed.origin}${cleanPath === '/' ? '' : cleanPath}`,
    hostname: host,
    resolvedIps,
    isSelfTarget: false,
  };
}

export function signWorkerHttpRequest(bodyStr = ''): {
  timestamp: string;
  signature: string;
  requestId: string;
  headers: Record<string, string>;
} {
  const secret = getWorkerSigningSecret();
  const timestamp = String(Date.now());
  const requestId = crypto.randomUUID();
  const signature = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${bodyStr}`)
    .digest('hex');

  return {
    timestamp,
    signature,
    requestId,
    headers: {
      'X-Worker-Timestamp': timestamp,
      'X-Worker-Signature': signature,
      'X-Request-Id': requestId,
    },
  };
}

function parseJsonObj(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

export function getSelfLoopbackWorkerUrl(): string {
  const rawPort = Number(cleanEnv('PORT')) || 3000;
  const port = Number.isFinite(rawPort) && rawPort > 0 && rawPort <= 65535 ? Math.floor(rawPort) : 3000;
  return `http://127.0.0.1:${port}`;
}

export async function getStoredWorkerConfig(pool: Pool): Promise<{
  workerUrl: string | null;
  autoRegistered: boolean;
  label: string | null;
  updatedAt: string | null;
  lastVerifiedAt: string | null;
  lastOverallStatus: string | null;
}> {
  const res = await pool
    .query<{ value: unknown; updated_at: Date }>(`SELECT value, updated_at FROM system_settings WHERE key = 'worker_config' LIMIT 1`)
    .catch(() => ({ rows: [] as Array<{ value: unknown; updated_at: Date }> }));
  const row = res.rows[0];
  const obj = parseJsonObj(row?.value);
  return {
    workerUrl: typeof obj.url === 'string' && obj.url.trim() ? obj.url.trim() : null,
    autoRegistered: Boolean(obj.autoRegistered),
    label: typeof obj.label === 'string' ? obj.label : null,
    updatedAt: row?.updated_at ? new Date(row.updated_at).toISOString() : null,
    lastVerifiedAt: typeof obj.lastVerifiedAt === 'string' ? obj.lastVerifiedAt : null,
    lastOverallStatus: typeof obj.lastOverallStatus === 'string' ? obj.lastOverallStatus : null,
  };
}

export async function saveStoredWorkerUrl(
  pool: Pool,
  params: { workerUrl: string; label?: string }
): Promise<{ ok: true; workerUrl: string } | { ok: false; error: string }> {
  const checked = await normalizeAndValidateWorkerUrl(params.workerUrl);
  if (!checked.ok) return { ok: false, error: checked.error };

  const existing = await getStoredWorkerConfig(pool);
  const payload = {
    url: checked.url,
    autoRegistered: false,
    label: (params.label || existing.label || 'Railway Worker').slice(0, 80),
    updatedAt: new Date().toISOString(),
    lastVerifiedAt: existing.lastVerifiedAt,
    lastOverallStatus: existing.lastOverallStatus,
  };

  await pool.query(
    `INSERT INTO system_settings (key, value, updated_at)
     VALUES ('worker_config', $1::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [JSON.stringify(payload)]
  );

  await recordWorkerIntegrationHistory(pool, {
    eventType: 'url_updated',
    workerUrl: checked.url,
    overallStatus: 'unknown',
    summary: `Saved worker base URL (${checked.hostname})`,
    details: { hostname: checked.hostname, label: payload.label },
  });

  return { ok: true, workerUrl: checked.url };
}

export async function recordWorkerIntegrationHistory(
  pool: Pool,
  entry: {
    eventType: string;
    workerUrl?: string | null;
    overallStatus?: string;
    summary: string;
    healthSnapshot?: Record<string, unknown> | null;
    routeSummary?: Record<string, unknown> | null;
    details?: Record<string, unknown> | null;
    workerVersion?: string | null;
  }
): Promise<void> {
  const safeSummary = entry.summary.slice(0, 240);
  const safeUrl = entry.workerUrl ? entry.workerUrl.slice(0, 300) : null;
  const safeStatus = (entry.overallStatus || 'unknown').slice(0, 40);
  await pool
    .query(
      `INSERT INTO worker_integration_history (
         event_type, worker_url, target_url, overall_status, status, summary, health_snapshot, route_summary, details, worker_version
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10)`,
      [
        entry.eventType.slice(0, 60),
        safeUrl,
        safeUrl,
        safeStatus,
        safeStatus,
        safeSummary,
        JSON.stringify(entry.healthSnapshot ?? {}),
        JSON.stringify(entry.routeSummary ?? {}),
        JSON.stringify(entry.details ?? {}),
        entry.workerVersion ? entry.workerVersion.slice(0, 40) : null,
      ]
    )
    .catch(() => {});
}

export async function listWorkerIntegrationHistory(
  pool: Pool,
  limit = 40
): Promise<
  Array<{
    id: string;
    eventType: string;
    workerUrl: string | null;
    overallStatus: string;
    summary: string;
    healthSnapshot: Record<string, unknown>;
    routeSummary: Record<string, unknown>;
    details: Record<string, unknown>;
    workerVersion: string | null;
    createdAt: string;
  }>
> {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit) || 40));
  const res = await pool
    .query<{
      id: string;
      event_type: string;
      worker_url: string | null;
      overall_status: string;
      summary: string;
      health_snapshot: unknown;
      route_summary: unknown;
      details: unknown;
      worker_version: string | null;
      created_at: Date;
    }>(
      `SELECT id,
              event_type,
              COALESCE(worker_url, target_url) AS worker_url,
              COALESCE(overall_status, status, 'unknown') AS overall_status,
              summary,
              health_snapshot,
              route_summary,
              details,
              worker_version,
              created_at
       FROM worker_integration_history
       ORDER BY created_at DESC
       LIMIT $1`,
      [safeLimit]
    )
    .catch(() => ({ rows: [] }));

  return res.rows.map((r) => ({
    id: r.id,
    eventType: r.event_type,
    workerUrl: r.worker_url,
    overallStatus: r.overall_status,
    summary: r.summary,
    healthSnapshot: parseJsonObj(r.health_snapshot),
    routeSummary: parseJsonObj(r.route_summary),
    details: parseJsonObj(r.details),
    workerVersion: r.worker_version,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

async function resolveTargetBaseUrl(
  pool: Pool,
  requestedUrl?: string
): Promise<{ ok: true; baseUrl: string; isSelfTarget: boolean } | { ok: false; error: string }> {
  const explicit = (requestedUrl || '').trim();
  if (explicit && explicit !== '__self__') {
    const validated = await normalizeAndValidateWorkerUrl(explicit);
    if (!validated.ok) return { ok: false, error: validated.error };
    return { ok: true, baseUrl: validated.url, isSelfTarget: false };
  }

  const stored = await getStoredWorkerConfig(pool);
  if (stored.workerUrl && explicit !== '__self__') {
    const validated = await normalizeAndValidateWorkerUrl(stored.workerUrl);
    if (validated.ok) {
      return { ok: true, baseUrl: validated.url, isSelfTarget: false };
    }
  }

  return { ok: true, baseUrl: getSelfLoopbackWorkerUrl(), isSelfTarget: true };
}

async function safeJsonFetch(
  url: string,
  options: {
    method: 'GET' | 'POST';
    signed?: boolean;
    body?: unknown;
    timeoutMs?: number;
  }
): Promise<{ ok: boolean; status: number | null; latencyMs: number; json: Record<string, unknown> | null; error?: string }> {
  const startedAt = Date.now();
  const bodyStr = options.method === 'POST' ? JSON.stringify(options.body ?? {}) : '';
  const headers: Record<string, string> = {};
  if (options.method === 'POST') {
    headers['Content-Type'] = 'application/json';
  }
  if (options.signed) {
    Object.assign(headers, signWorkerHttpRequest(bodyStr).headers);
  }

  try {
    const res = await fetch(url, {
      method: options.method,
      headers,
      body: options.method === 'POST' ? bodyStr : undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(options.timeoutMs ?? 8_000),
    });
    const latencyMs = Date.now() - startedAt;
    const rawText = await res.text().catch(() => '');
    let parsed: Record<string, unknown> | null = null;
    if (rawText) {
      try {
        const j: unknown = JSON.parse(rawText);
        if (j && typeof j === 'object' && !Array.isArray(j)) {
          parsed = j as Record<string, unknown>;
        }
      } catch {
        parsed = null;
      }
    }
    return {
      ok: res.ok,
      status: res.status,
      latencyMs,
      json: parsed,
      ...(res.ok ? {} : { error: typeof parsed?.error === 'string' ? parsed.error : `HTTP ${res.status}` }),
    };
  } catch (err) {
    return {
      ok: false,
      status: null,
      latencyMs: Date.now() - startedAt,
      json: null,
      error: err instanceof Error ? err.message : 'Network request failed',
    };
  }
}

export function compareManifestWithContract(
  remoteRoutes: Array<Partial<WorkerRouteSpec>> | null
): {
  items: RouteCompatibilityItem[];
  summary: WorkerDiscoverySnapshot['compatibilitySummary'];
} {
  const routesToCompare = remoteRoutes && remoteRoutes.length > 0 ? remoteRoutes : WORKER_ROUTE_MANIFEST;
  const remoteByKey = new Map<string, Partial<WorkerRouteSpec>>();
  for (const r of routesToCompare) {
    if (typeof r.path === 'string' && typeof r.method === 'string') {
      remoteByKey.set(`${r.method.toUpperCase()} ${r.path}`, r);
    }
  }

  const contractKeys = new Set(VERCEL_ROUTE_CONTRACT.map((c) => `${c.method} ${c.path}`));
  const items: RouteCompatibilityItem[] = [];

  for (const expected of VERCEL_ROUTE_CONTRACT) {
    const key = `${expected.method} ${expected.path}`;
    const found = remoteByKey.get(key);
    const localSpec = WORKER_ROUTE_MANIFEST.find((m) => m.method === expected.method && m.path === expected.path);

    if (!found) {
      items.push({
        id: expected.id,
        path: expected.path,
        method: expected.method,
        auth: expected.auth,
        category: localSpec?.category || 'worker_intel',
        safety: localSpec?.safety || 'stateful_write',
        requiredByVercel: expected.requiredByVercel,
        compatibility: expected.requiredByVercel ? 'missing' : 'deprecated',
        notes: expected.requiredByVercel
          ? 'Required by Vercel integration contract but absent on target worker'
          : 'Optional contract route not exposed on target worker',
        ...(localSpec?.safeTestPayload ? { safeTestPayload: localSpec.safeTestPayload } : {}),
      });
      continue;
    }

    const authMatches = !found.auth || found.auth === expected.auth;
    items.push({
      id: found.id || expected.id,
      path: expected.path,
      method: expected.method,
      auth: found.auth || expected.auth,
      category: found.category || localSpec?.category || 'worker_intel',
      safety: found.safety || localSpec?.safety || 'stateful_write',
      requiredByVercel: expected.requiredByVercel,
      compatibility: authMatches ? 'compatible' : 'incompatible',
      notes: authMatches
        ? localSpec?.summary || found.summary || 'Matches Vercel integration contract'
        : `Auth mismatch: expected ${expected.auth}, worker advertised ${found.auth}`,
      ...((found.safeTestPayload || localSpec?.safeTestPayload)
        ? { safeTestPayload: found.safeTestPayload || localSpec?.safeTestPayload }
        : {}),
    });
  }

  for (const found of routesToCompare) {
    if (!found.path || !found.method) continue;
    const key = `${found.method.toUpperCase()} ${found.path}`;
    if (contractKeys.has(key)) continue;
    items.push({
      id: found.id || key.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
      path: found.path,
      method: found.method,
      auth: found.auth || 'hmac',
      category: found.category || 'other',
      safety: found.safety || 'stateful_write',
      requiredByVercel: false,
      compatibility: 'unexpected',
      notes: found.summary || 'Extra worker route not yet listed in VERCEL_ROUTE_CONTRACT',
      ...(found.safeTestPayload ? { safeTestPayload: found.safeTestPayload } : {}),
    });
  }

  const summary = {
    totalChecked: items.length,
    compatible: items.filter((i) => i.compatibility === 'compatible').length,
    missing: items.filter((i) => i.compatibility === 'missing').length,
    incompatible: items.filter((i) => i.compatibility === 'incompatible').length,
    deprecated: items.filter((i) => i.compatibility === 'deprecated').length,
    unexpected: items.filter((i) => i.compatibility === 'unexpected').length,
  };

  return { items, summary };
}

export async function discoverWorkerEndpoint(
  pool: Pool,
  options?: { workerUrl?: string; saveSnapshot?: boolean }
): Promise<WorkerDiscoverySnapshot> {
  const target = await resolveTargetBaseUrl(pool, options?.workerUrl);
  const checkedAt = new Date().toISOString();

  if (!target.ok) {
    return {
      ok: false,
      targetUrl: options?.workerUrl || '',
      isSelfTarget: false,
      reachable: false,
      authValid: false,
      workerVersion: null,
      overallStatus: 'offline',
      health: null,
      diagnostics: null,
      manifestVersion: null,
      capabilities: null,
      routeCompatibility: [],
      compatibilitySummary: {
        totalChecked: 0,
        compatible: 0,
        missing: 0,
        incompatible: 0,
        deprecated: 0,
        unexpected: 0,
      },
      errors: [target.error],
      checkedAt,
    };
  }

  const baseUrl = target.baseUrl;
  const errors: string[] = [];

  const [publicHealthRes, manifestRes, workerHealthRes, diagnosticsRes] = await Promise.all([
    safeJsonFetch(`${baseUrl}/health`, { method: 'GET', signed: false, timeoutMs: 7_000 }),
    safeJsonFetch(`${baseUrl}/internal/worker/manifest`, { method: 'GET', signed: true, timeoutMs: 7_000 }),
    safeJsonFetch(`${baseUrl}/internal/worker/health`, { method: 'GET', signed: true, timeoutMs: 7_000 }),
    safeJsonFetch(`${baseUrl}/internal/worker/diagnostics`, {
      method: 'POST',
      signed: true,
      body: { includeActivity: true, includeSessions: true },
      timeoutMs: 9_000,
    }),
  ]);

  const reachable = publicHealthRes.status !== null || manifestRes.status !== null || workerHealthRes.status !== null;
  if (!reachable) {
    errors.push(publicHealthRes.error || 'Worker did not respond to health probe.');
  }
  const authRejected = manifestRes.status === 401 || workerHealthRes.status === 401 || diagnosticsRes.status === 401;
  if (authRejected) {
    errors.push('HMAC signature verification rejected (401). Ensure APP_SECRET / WHATSAPP_WORKER_SECRET matches on worker and caller.');
  }

  let remoteRoutes: Array<Partial<WorkerRouteSpec>> | null = null;
  let manifestVersion: string | null = null;
  let capabilities: Record<string, unknown> | null = null;

  if (manifestRes.ok && manifestRes.json && Array.isArray(manifestRes.json.routes)) {
    remoteRoutes = manifestRes.json.routes as Array<Partial<WorkerRouteSpec>>;
    manifestVersion = typeof manifestRes.json.version === 'string' ? manifestRes.json.version : null;
    capabilities =
      manifestRes.json.capabilities && typeof manifestRes.json.capabilities === 'object'
        ? (manifestRes.json.capabilities as Record<string, unknown>)
        : null;
  } else if (manifestRes.status === 404) {
    errors.push('Target worker does not expose /internal/worker/manifest; falling back to local contract diff.');
    const localManifest = buildWorkerManifestPayload();
    manifestVersion = localManifest.version;
    capabilities = localManifest.capabilities as Record<string, unknown>;
  } else if (!manifestRes.ok && manifestRes.error) {
    errors.push(`Manifest fetch failed: ${manifestRes.error}`);
  }

  const compat = compareManifestWithContract(remoteRoutes);
  const healthPayload = workerHealthRes.json || publicHealthRes.json;
  const workerVersion =
    (typeof healthPayload?.version === 'string' ? healthPayload.version : null) ||
    manifestVersion ||
    (target.isSelfTarget ? WORKER_VERSION : null);

  const stateStages =
    healthPayload?.stateStages && typeof healthPayload.stateStages === 'object'
      ? (healthPayload.stateStages as Record<string, unknown>)
      : null;

  const dbConnected = Boolean(stateStages?.databaseConnected ?? (healthPayload?.database as { connected?: boolean })?.connected);
  const leaseHeld = Boolean(stateStages?.workerLeaseAcquired ?? healthPayload?.leaderLeaseActive);
  const overallStatus: WorkerDiscoverySnapshot['overallStatus'] = !reachable
    ? 'offline'
    : authRejected
      ? 'auth_error'
      : dbConnected && leaseHeld && compat.summary.missing === 0
        ? 'healthy'
        : 'degraded';

  const snapshot: WorkerDiscoverySnapshot = {
    ok: reachable && !authRejected,
    targetUrl: target.isSelfTarget ? 'self://127.0.0.1' : baseUrl,
    isSelfTarget: target.isSelfTarget,
    reachable,
    authValid: reachable && !authRejected && (workerHealthRes.ok || manifestRes.ok || diagnosticsRes.ok),
    workerVersion,
    overallStatus,
    health: healthPayload,
    diagnostics: diagnosticsRes.json,
    manifestVersion,
    capabilities,
    routeCompatibility: compat.items,
    compatibilitySummary: compat.summary,
    errors,
    checkedAt,
  };

  if (!target.isSelfTarget) {
    const existingCfg = await getStoredWorkerConfig(pool);
    if (existingCfg.workerUrl) {
      await pool
        .query(
          `INSERT INTO system_settings (key, value, updated_at)
           VALUES ('worker_config', $1::jsonb, NOW())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
          [
            JSON.stringify({
              url: existingCfg.workerUrl,
              autoRegistered: existingCfg.autoRegistered,
              label: existingCfg.label,
              updatedAt: existingCfg.updatedAt,
              lastVerifiedAt: checkedAt,
              lastOverallStatus: overallStatus,
            }),
          ]
        )
        .catch(() => {});
    }
  }

  if (options?.saveSnapshot !== false) {
    await recordWorkerIntegrationHistory(pool, {
      eventType: 'discovery',
      workerUrl: snapshot.targetUrl,
      overallStatus,
      summary: `Discovery ${overallStatus}: ${compat.summary.compatible}/${compat.summary.totalChecked} contract routes compatible`,
      healthSnapshot: {
        reachable,
        authValid: snapshot.authValid,
        stateStages: stateStages ?? {},
        leaseHeld,
        dbConnected,
      },
      routeSummary: compat.summary as unknown as Record<string, unknown>,
      details: { errors },
      workerVersion,
    });
  }

  return snapshot;
}

export async function runUnsignedRouteCheck(
  pool: Pool,
  params?: { workerUrl?: string }
): Promise<RouteTestResult> {
  const target = await resolveTargetBaseUrl(pool, params?.workerUrl);
  if (!target.ok) {
    return {
      routeId: 'auth_unsigned_rejection',
      path: '/internal/worker/health',
      method: 'GET (unsigned)',
      ok: false,
      status: null,
      latencyMs: 0,
      summary: target.error,
      error: target.error,
    };
  }
  const unsignedCheck = await safeJsonFetch(`${target.baseUrl}/internal/worker/health`, {
    method: 'GET',
    signed: false,
    timeoutMs: 6_000,
  });
  const passed = unsignedCheck.status === 401;
  return {
    routeId: 'auth_unsigned_rejection',
    path: '/internal/worker/health',
    method: 'GET (unsigned)',
    ok: passed,
    status: unsignedCheck.status,
    latencyMs: unsignedCheck.latencyMs,
    summary: passed
      ? `Unsigned GET /internal/worker/health strictly rejected with HTTP 401 in ${unsignedCheck.latencyMs}ms`
      : `Security warning: expected HTTP 401 for unsigned request, got ${unsignedCheck.status ?? 'network error'}`,
    responsePreview: unsignedCheck.json ?? null,
    ...(passed ? {} : { error: 'Unsigned internal endpoint did not return 401' }),
  };
}

export async function runSafeRouteTest(
  pool: Pool,
  params: { routeId?: string; path?: string; method?: string; workerUrl?: string }
): Promise<RouteTestResult> {
  const target = await resolveTargetBaseUrl(pool, params.workerUrl);
  if (!target.ok) {
    return {
      routeId: params.routeId || 'invalid',
      path: params.path || '/',
      method: params.method || 'GET',
      ok: false,
      status: null,
      latencyMs: 0,
      summary: target.error,
      error: target.error,
    };
  }

  const spec =
    WORKER_ROUTE_MANIFEST.find((r) => params.routeId && r.id === params.routeId) ||
    WORKER_ROUTE_MANIFEST.find(
      (r) =>
        params.path &&
        r.path === params.path &&
        (!params.method || r.method === params.method.toUpperCase())
    );

  if (!spec) {
    return {
      routeId: params.routeId || 'unknown',
      path: params.path || '',
      method: params.method || 'GET',
      ok: false,
      status: null,
      latencyMs: 0,
      summary: 'Route not found in worker manifest.',
      error: 'Unknown route.',
    };
  }

  if (spec.method === 'WS') {
    return {
      routeId: spec.id,
      path: spec.path,
      method: spec.method,
      ok: true,
      skipped: true,
      status: null,
      latencyMs: 0,
      summary: 'WebSocket endpoint validated via manifest & WS HMAC auth contract (upgrade test skipped in HTTP probe).',
    };
  }

  if (spec.safety !== 'read_only_safe') {
    return {
      routeId: spec.id,
      path: spec.path,
      method: spec.method,
      ok: true,
      skipped: true,
      status: null,
      latencyMs: 0,
      summary: `Protected write route (${spec.path}) skipped during automated probe to avoid mutating live WhatsApp chats/sessions.`,
    };
  }

  const res = await safeJsonFetch(`${target.baseUrl}${spec.path}`, {
    method: spec.method,
    signed: spec.auth === 'hmac',
    body: spec.method === 'POST' ? spec.safeTestPayload ?? {} : undefined,
    timeoutMs: 8_000,
  });

  return {
    routeId: spec.id,
    path: spec.path,
    method: spec.method,
    ok: res.ok,
    status: res.status,
    latencyMs: res.latencyMs,
    summary: res.ok
      ? `${spec.method} ${spec.path} responded HTTP ${res.status} in ${res.latencyMs}ms`
      : `${spec.method} ${spec.path} failed (${res.error || `HTTP ${res.status}`})`,
    responsePreview: res.json
      ? Object.fromEntries(
          Object.entries(res.json)
            .slice(0, 8)
            .map(([k, v]) => [k, typeof v === 'string' ? v.slice(0, 120) : v])
        )
      : null,
    ...(res.error ? { error: res.error } : {}),
  };
}

export async function runAllSafeRouteTests(
  pool: Pool,
  options?: { workerUrl?: string; saveHistory?: boolean }
): Promise<{
  ok: boolean;
  targetUrl: string;
  testedCount: number;
  passedCount: number;
  failedCount: number;
  unsignedRejectionPassed: boolean;
  results: RouteTestResult[];
  ranAt: string;
}> {
  const target = await resolveTargetBaseUrl(pool, options?.workerUrl);
  const ranAt = new Date().toISOString();
  if (!target.ok) {
    return {
      ok: false,
      targetUrl: options?.workerUrl || '',
      testedCount: 0,
      passedCount: 0,
      failedCount: 1,
      unsignedRejectionPassed: false,
      results: [
        {
          routeId: 'target_url',
          path: '/',
          method: 'GET',
          ok: false,
          status: null,
          latencyMs: 0,
          summary: target.error,
          error: target.error,
        },
      ],
      ranAt,
    };
  }

  const safeRoutes = WORKER_ROUTE_MANIFEST.filter((r) => r.safety === 'read_only_safe' && r.method !== 'WS');
  const results = await Promise.all(
    safeRoutes.map((spec) => runSafeRouteTest(pool, { routeId: spec.id, workerUrl: options?.workerUrl }))
  );

  // Verify unsigned requests to /internal/worker/health are strictly rejected with 401
  const unsignedCheck = await safeJsonFetch(`${target.baseUrl}/internal/worker/health`, {
    method: 'GET',
    signed: false,
    timeoutMs: 6_000,
  });
  const unsignedRejectionPassed = unsignedCheck.status === 401;
  results.push({
    routeId: 'auth_unsigned_rejection',
    path: '/internal/worker/health',
    method: 'GET (unsigned)',
    ok: unsignedRejectionPassed,
    status: unsignedCheck.status,
    latencyMs: unsignedCheck.latencyMs,
    summary: unsignedRejectionPassed
      ? 'Unsigned internal request strictly rejected with HTTP 401'
      : `Security warning: expected HTTP 401 for unsigned request, got ${unsignedCheck.status ?? 'network error'}`,
    ...(unsignedRejectionPassed ? {} : { error: 'Unsigned internal endpoint did not return 401' }),
  });

  const passedCount = results.filter((r) => r.ok && !r.skipped).length;
  const failedCount = results.filter((r) => !r.ok).length;

  if (options?.saveHistory !== false) {
    await recordWorkerIntegrationHistory(pool, {
      eventType: 'safe_route_suite',
      workerUrl: target.isSelfTarget ? 'self://127.0.0.1' : target.baseUrl,
      overallStatus: failedCount === 0 ? 'healthy' : 'degraded',
      summary: `Safe compatibility suite: ${passedCount} passed, ${failedCount} failed (unsigned 401 check=${unsignedRejectionPassed ? 'pass' : 'fail'})`,
      routeSummary: { testedCount: results.length, passedCount, failedCount, unsignedRejectionPassed },
      details: {
        results: results.map((r) => ({ routeId: r.routeId, ok: r.ok, status: r.status, latencyMs: r.latencyMs })),
      },
    });
  }

  return {
    ok: failedCount === 0,
    targetUrl: target.isSelfTarget ? 'self://127.0.0.1' : target.baseUrl,
    testedCount: results.length,
    passedCount,
    failedCount,
    unsignedRejectionPassed,
    results,
    ranAt,
  };
}
