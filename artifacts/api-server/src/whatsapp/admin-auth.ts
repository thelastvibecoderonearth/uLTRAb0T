import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Pool } from 'pg';
import { cleanEnv, getOptionalWorkerMasterSecret } from './neon-auth-state.js';

const COOKIE_NAME = 'ultimate_bot_admin';
const DEVICE_COOKIE_NAME = 'ultimate_bot_device';
export const ADMIN_SESSION_DAYS = 25;
export const SESSION_SECONDS = ADMIN_SESSION_DAYS * 24 * 60 * 60;
const PIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_PIN_FAILURES = 8;

type CachedSessionRecord = {
  expiresAt: number;
  deviceHash: string;
};

const activeSessions = new Map<string, CachedSessionRecord>();
const pinAttempts = new Map<string, { failures: number; windowStartedAt: number; blockedUntil: number }>();

function firstHeader(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw?.split(',')[0]?.trim() ?? '';
}

function clientKey(req: IncomingMessage): string {
  const rawForwardedFor = Array.isArray(req.headers['x-forwarded-for'])
    ? req.headers['x-forwarded-for'][0]
    : req.headers['x-forwarded-for'];
  const forwardedClient = rawForwardedFor?.split(',').at(-1)?.trim();
  return forwardedClient || req.socket.remoteAddress || 'unknown';
}

const sessionFallbackSecret = crypto.randomBytes(32).toString('hex');
let claimedPinRecord: { salt: string; hash: Buffer } | null = null;
let sessionTableEnsured = false;

function sessionSigningSecret(): string {
  return cleanEnv('APP_SECRET') || getOptionalWorkerMasterSecret() || sessionFallbackSecret;
}

function signSession(issuedAt: string, nonce: string, deviceHash: string): string {
  return crypto
    .createHmac('sha256', sessionSigningSecret())
    .update(`ultimate-bot-admin-v2:${issuedAt}.${nonce}.${deviceHash}`)
    .digest('hex');
}

function signDeviceToken(deviceId: string): string {
  return crypto
    .createHmac('sha256', sessionSigningSecret())
    .update(`ultimate-bot-device-v1:${deviceId}`)
    .digest('hex');
}

function readCookie(req: IncomingMessage, targetName: string): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const [name, ...value] = part.trim().split('=');
    if (name === targetName) return value.join('=') || null;
  }
  return null;
}

function extractDeviceFamily(req: IncomingMessage): string {
  const ua = String(req.headers['user-agent'] || '').toLowerCase();
  const os = /iphone|ipad|ipod/.test(ua)
    ? 'ios'
    : /android/.test(ua)
      ? 'android'
      : /windows/.test(ua)
        ? 'windows'
        : /mac os x|macintosh/.test(ua)
          ? 'macos'
          : /linux/.test(ua)
            ? 'linux'
            : 'other';
  const browser = /edg\//.test(ua)
    ? 'edge'
    : /firefox\//.test(ua)
      ? 'firefox'
      : /chrome\/|crios\//.test(ua)
        ? 'chrome'
        : /safari\//.test(ua)
          ? 'safari'
          : 'client';
  return `${os}:${browser}`;
}

function verifyDeviceTokenValue(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const [deviceId, sig, ...extra] = raw.split('.');
  if (extra.length || !/^[A-Za-z0-9_-]{20,48}$/.test(deviceId ?? '') || !/^[a-f0-9]{64}$/.test(sig ?? '')) {
    return null;
  }
  const expected = Buffer.from(signDeviceToken(deviceId), 'hex');
  const actual = Buffer.from(sig, 'hex');
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    return null;
  }
  return deviceId;
}

function readVerifiedDeviceId(req: IncomingMessage): string | null {
  return (
    verifyDeviceTokenValue(readCookie(req, DEVICE_COOKIE_NAME)) ||
    verifyDeviceTokenValue(firstHeader(req.headers['x-admin-device']))
  );
}

export function computeRequestDeviceHash(req: IncomingMessage, deviceIdOverride?: string): string | null {
  const deviceId = deviceIdOverride ?? readVerifiedDeviceId(req);
  if (!deviceId) return null;
  return crypto.createHash('sha256').update(`${deviceId}|${extractDeviceFamily(req)}`).digest('hex');
}

function parseAdminCookieParts(req: IncomingMessage): {
  issuedAt: string;
  nonce: string;
  signature: string;
  expiresAt: number;
} | null {
  const value = readCookie(req, COOKIE_NAME) || firstHeader(req.headers['x-admin-token']) || null;
  if (!value) return null;
  const [issuedAt, nonce, signature, ...extra] = value.split('.');
  if (
    extra.length ||
    !/^\d{13}$/.test(issuedAt ?? '') ||
    !/^[A-Za-z0-9_-]{20,32}$/.test(nonce ?? '') ||
    !/^[a-f0-9]{64}$/.test(signature ?? '')
  ) {
    return null;
  }

  const expiresAt = Number(issuedAt) + SESSION_SECONDS * 1000;
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    activeSessions.delete(nonce);
    return null;
  }
  return { issuedAt, nonce, signature, expiresAt };
}

function verifySignatureAndDevice(
  req: IncomingMessage,
  parts: { issuedAt: string; nonce: string; signature: string },
  expectedDeviceHash: string
): boolean {
  const requestDeviceHash = computeRequestDeviceHash(req);
  if (!requestDeviceHash) return false;
  const a = Buffer.from(requestDeviceHash, 'hex');
  const b = Buffer.from(expectedDeviceHash, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;

  const expectedSig = Buffer.from(signSession(parts.issuedAt, parts.nonce, expectedDeviceHash), 'hex');
  const actualSig = Buffer.from(parts.signature, 'hex');
  return expectedSig.length === actualSig.length && crypto.timingSafeEqual(expectedSig, actualSig);
}

function sessionNonce(req: IncomingMessage): string | null {
  const parts = parseAdminCookieParts(req);
  if (!parts) return null;

  const cached = activeSessions.get(parts.nonce);
  if (!cached || cached.expiresAt !== parts.expiresAt) return null;

  if (!verifySignatureAndDevice(req, parts, cached.deviceHash)) return null;
  return parts.nonce;
}

export async function ensureAdminSessionTable(pool: Pool): Promise<void> {
  if (sessionTableEnsured) return;
  await pool
    .query(`
      CREATE TABLE IF NOT EXISTS admin_device_sessions (
        nonce TEXT PRIMARY KEY,
        device_hash TEXT NOT NULL,
        issued_at TIMESTAMPTZ NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        revoked BOOLEAN NOT NULL DEFAULT false
      )
    `)
    .catch(() => {});
  await pool
    .query(`
      CREATE INDEX IF NOT EXISTS idx_admin_device_sessions_expires
      ON admin_device_sessions (expires_at DESC)
    `)
    .catch(() => {});
  sessionTableEnsured = true;
}

function getConfiguredAdminPin(): string {
  return cleanEnv('ADMIN_PIN') || cleanEnv('WORKER_ADMIN_PIN');
}

export async function loadPersistedAdminSessions(pool: Pool): Promise<number> {
  try {
    await ensureAdminSessionTable(pool);
    // Load persisted first-run setup PIN if no ADMIN_PIN / WORKER_ADMIN_PIN env is set
    if (!claimedPinRecord && getConfiguredAdminPin().length < 4) {
      const pinRes = await pool
        .query<{ value: unknown }>(`SELECT value FROM system_settings WHERE key = 'worker_claimed_admin_pin' LIMIT 1`)
        .catch(() => ({ rows: [] as Array<{ value: unknown }> }));
      const rawPin = pinRes.rows[0]?.value;
      const obj =
        rawPin && typeof rawPin === 'object' && !Array.isArray(rawPin)
          ? (rawPin as Record<string, unknown>)
          : typeof rawPin === 'string'
            ? (JSON.parse(rawPin) as Record<string, unknown>)
            : null;
      if (obj && typeof obj.salt === 'string' && typeof obj.hashHex === 'string' && obj.hashHex.length === 128) {
        claimedPinRecord = {
          salt: obj.salt,
          hash: Buffer.from(obj.hashHex, 'hex'),
        };
      }
    }

    await pool
      .query(`DELETE FROM admin_device_sessions WHERE revoked = true OR expires_at <= NOW()`)
      .catch(() => {});
    const res = await pool.query<{
      nonce: string;
      device_hash: string;
      issued_at: Date;
      expires_at: Date;
    }>(
      `SELECT nonce, device_hash, issued_at, expires_at
       FROM admin_device_sessions
       WHERE revoked = false AND expires_at > NOW()
       ORDER BY expires_at DESC
       LIMIT 300`
    );
    let loaded = 0;
    for (const row of res.rows) {
      const issuedMs = new Date(row.issued_at).getTime();
      const expectedExpiresAt = issuedMs + SESSION_SECONDS * 1000;
      const dbExpiresAt = new Date(row.expires_at).getTime();
      const expiresAt = Number.isFinite(expectedExpiresAt) ? expectedExpiresAt : dbExpiresAt;
      if (expiresAt > Date.now()) {
        activeSessions.set(row.nonce, {
          expiresAt,
          deviceHash: row.device_hash,
        });
        loaded += 1;
      }
    }
    return loaded;
  } catch {
    return 0;
  }
}

export function adminPinConfigured(): boolean {
  return getConfiguredAdminPin().length >= 4 || claimedPinRecord !== null;
}

export function needsInitialPinSetup(): boolean {
  return getConfiguredAdminPin().length < 4 && claimedPinRecord === null;
}

export function claimInitialAdminPin(pin: unknown): 'ok' | 'already_configured' | 'invalid_format' {
  if (!needsInitialPinSetup()) return 'already_configured';
  if (typeof pin !== 'string') return 'invalid_format';
  const trimmed = pin.trim();
  if (trimmed.length < 8 || trimmed.length > 256) return 'invalid_format';
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(trimmed, salt, 64);
  claimedPinRecord = { salt, hash };
  return 'ok';
}

export async function claimInitialAdminPinAsync(
  pool: Pool,
  pin: unknown
): Promise<'ok' | 'already_configured' | 'invalid_format'> {
  const status = claimInitialAdminPin(pin);
  if (status === 'ok' && claimedPinRecord) {
    await pool
      .query(
        `INSERT INTO system_settings (key, value, updated_at)
         VALUES ('worker_claimed_admin_pin', $1::jsonb, NOW())
         ON CONFLICT (key) DO NOTHING`,
        [JSON.stringify({ salt: claimedPinRecord.salt, hashHex: claimedPinRecord.hash.toString('hex') })]
      )
      .catch(() => {});
  }
  return status;
}

export function verifyAdminPin(pin: unknown, req: IncomingMessage): 'ok' | 'invalid' | 'locked' | 'unconfigured' {
  const expectedPin = getConfiguredAdminPin();
  if (expectedPin.length < 4 && !claimedPinRecord) return 'unconfigured';

  const key = clientKey(req);
  const now = Date.now();
  const attempt = pinAttempts.get(key);
  if (attempt?.blockedUntil && attempt.blockedUntil > now) return 'locked';

  if (!attempt || now - attempt.windowStartedAt >= PIN_WINDOW_MS || attempt.blockedUntil <= now) {
    pinAttempts.set(key, { failures: 0, windowStartedAt: now, blockedUntil: 0 });
  }

  const candidate = typeof pin === 'string' ? pin.slice(0, 512) : '';
  const trimmedCandidate = candidate.trim();
  let matched = false;
  if (expectedPin.length >= 4) {
    const expectedHash = crypto.createHash('sha256').update(expectedPin).digest();
    const rawHash = crypto.createHash('sha256').update(candidate).digest();
    const trimHash = crypto.createHash('sha256').update(trimmedCandidate).digest();
    matched =
      crypto.timingSafeEqual(rawHash, expectedHash) || crypto.timingSafeEqual(trimHash, expectedHash);
  } else if (claimedPinRecord) {
    const candidateDerived = crypto.scryptSync(trimmedCandidate, claimedPinRecord.salt, 64);
    matched =
      candidateDerived.length === claimedPinRecord.hash.length &&
      crypto.timingSafeEqual(candidateDerived, claimedPinRecord.hash);
  }

  if (matched) {
    pinAttempts.delete(key);
    return 'ok';
  }

  const current = pinAttempts.get(key) ?? { failures: 0, windowStartedAt: now, blockedUntil: 0 };
  current.failures += 1;
  if (current.failures >= MAX_PIN_FAILURES) {
    current.blockedUntil = now + PIN_WINDOW_MS;
  }
  pinAttempts.set(key, current);

  if (pinAttempts.size > 5000) {
    for (const [attemptKey, value] of pinAttempts) {
      if (now - value.windowStartedAt >= PIN_WINDOW_MS && value.blockedUntil <= now) {
        pinAttempts.delete(attemptKey);
      }
    }
  }
  return current.blockedUntil > now ? 'locked' : 'invalid';
}

function isHttpsRequest(req: IncomingMessage): boolean {
  const forwardedProto = firstHeader(req.headers['x-forwarded-proto']).toLowerCase();
  if (forwardedProto) return forwardedProto === 'https';
  const origin = firstHeader(req.headers.origin).toLowerCase();
  if (origin.startsWith('https://')) return true;
  if (origin.startsWith('http://')) return false;
  const host = firstHeader(req.headers.host).toLowerCase();
  if (host.startsWith('localhost') || host.startsWith('127.0.0.1')) return false;
  return process.env.NODE_ENV === 'production';
}

function sessionCookieFlags(req: IncomingMessage): string {
  return isHttpsRequest(req) ? 'HttpOnly; SameSite=None; Secure; Partitioned' : 'HttpOnly; SameSite=Lax';
}

export async function issueAdminSession(
  req: IncomingMessage,
  res: ServerResponse,
  pool?: Pool
): Promise<{ token: string; deviceToken: string }> {
  const issuedAtMs = Date.now();
  const issuedAt = String(issuedAtMs);
  const nonce = crypto.randomBytes(18).toString('base64url');
  const existingDeviceId = readVerifiedDeviceId(req);
  const deviceId = existingDeviceId || crypto.randomBytes(20).toString('base64url');
  const deviceHash = computeRequestDeviceHash(req, deviceId)!;
  const signature = signSession(issuedAt, nonce, deviceHash);
  const expiresAt = issuedAtMs + SESSION_SECONDS * 1000;

  activeSessions.set(nonce, { expiresAt, deviceHash });

  for (const [key, value] of activeSessions) {
    if (value.expiresAt <= Date.now()) activeSessions.delete(key);
  }
  if (activeSessions.size > 500) {
    const oldest = activeSessions.keys().next().value;
    if (oldest) activeSessions.delete(oldest);
  }

  const flags = sessionCookieFlags(req);
  const sessionToken = `${issuedAt}.${nonce}.${signature}`;
  const deviceCookieVal = `${deviceId}.${signDeviceToken(deviceId)}`;
  res.setHeader('Set-Cookie', [
    `${COOKIE_NAME}=${sessionToken}; Path=/; Max-Age=${SESSION_SECONDS}; ${flags}`,
    `${DEVICE_COOKIE_NAME}=${deviceCookieVal}; Path=/; Max-Age=${SESSION_SECONDS}; ${flags}`,
  ]);

  if (pool) {
    try {
      await ensureAdminSessionTable(pool);
      await pool.query(
        `INSERT INTO admin_device_sessions (nonce, device_hash, issued_at, expires_at, last_seen_at, revoked)
         VALUES ($1, $2, to_timestamp($3::double precision / 1000.0), to_timestamp($4::double precision / 1000.0), NOW(), false)
         ON CONFLICT (nonce) DO UPDATE SET
           device_hash = EXCLUDED.device_hash,
           expires_at = EXCLUDED.expires_at,
           last_seen_at = NOW(),
           revoked = false`,
        [nonce, deviceHash, issuedAtMs, expiresAt]
      );
    } catch {
      // In-memory session already active; ignore if Neon is momentarily offline
    }
  }
  return { token: sessionToken, deviceToken: deviceCookieVal };
}

export function hasAdminSession(req: IncomingMessage): boolean {
  return sessionNonce(req) !== null;
}

export async function hasAdminSessionAsync(req: IncomingMessage, pool?: Pool): Promise<boolean> {
  if (sessionNonce(req) !== null) return true;
  if (!pool) return false;

  const parts = parseAdminCookieParts(req);
  if (!parts) return false;

  try {
    await ensureAdminSessionTable(pool);
    const res = await pool.query<{
      device_hash: string;
      issued_at: Date;
      expires_at: Date;
      revoked: boolean;
    }>(
      `SELECT device_hash, issued_at, expires_at, revoked
       FROM admin_device_sessions
       WHERE nonce = $1
       LIMIT 1`,
      [parts.nonce]
    );
    const row = res.rows[0];
    if (!row || row.revoked) return false;
    const dbExpiresAt = new Date(row.expires_at).getTime();
    if (!Number.isFinite(dbExpiresAt) || dbExpiresAt <= Date.now()) return false;
    const dbIssuedAt = new Date(row.issued_at).getTime();
    if (!Number.isFinite(dbIssuedAt) || Math.abs(dbIssuedAt - Number(parts.issuedAt)) > 2000) return false;
    if (!verifySignatureAndDevice(req, parts, row.device_hash)) return false;

    activeSessions.set(parts.nonce, {
      expiresAt: parts.expiresAt,
      deviceHash: row.device_hash,
    });
    void pool
      .query(`UPDATE admin_device_sessions SET last_seen_at = NOW() WHERE nonce = $1`, [parts.nonce])
      .catch(() => {});
    return true;
  } catch {
    return false;
  }
}

export async function clearAdminSession(
  req: IncomingMessage,
  res: ServerResponse,
  pool?: Pool
): Promise<void> {
  const parts = parseAdminCookieParts(req);
  const nonce = sessionNonce(req) || parts?.nonce || null;
  if (nonce) {
    activeSessions.delete(nonce);
    if (pool) {
      await pool
        .query(`UPDATE admin_device_sessions SET revoked = true WHERE nonce = $1`, [nonce])
        .catch(() => {});
    }
  }
  const flags = sessionCookieFlags(req);
  res.setHeader('Set-Cookie', [
    `${COOKIE_NAME}=; Path=/; Max-Age=0; ${flags}`,
    `${DEVICE_COOKIE_NAME}=; Path=/; Max-Age=0; ${flags}`,
  ]);
}

export function isAdminMutationRequest(req: IncomingMessage): boolean {
  const contentType = (req.headers['content-type'] ?? '').toLowerCase();
  if (req.headers['x-admin-request'] !== '1' || !contentType.startsWith('application/json')) {
    return false;
  }

  const secFetchSite = firstHeader(req.headers['sec-fetch-site']).toLowerCase();
  if (secFetchSite === 'cross-site') return false;
  if (secFetchSite === 'same-origin') return true;

  const origin = firstHeader(req.headers.origin);
  const referer = firstHeader(req.headers.referer);
  const forwardedHost = firstHeader(req.headers['x-forwarded-host']);
  const directHost = firstHeader(req.headers.host);
  const requestHost = forwardedHost || directHost;
  if (!requestHost) return false;

  const isSameHostUrl = (candidate: string): boolean => {
    try {
      const parsed = new URL(candidate);
      const hostLower = parsed.host.toLowerCase();
      const hostCandidates = [forwardedHost, directHost].filter(Boolean).map((h) => h.toLowerCase());
      if (hostCandidates.some((h) => h === hostLower || h.split(':')[0] === parsed.hostname.toLowerCase())) {
        return true;
      }
      const directHostName = directHost.toLowerCase().split(':')[0];
      if (
        (directHostName === '127.0.0.1' || directHostName === 'localhost' || directHostName === '::1') &&
        (parsed.protocol === 'https:' || parsed.protocol === 'http:')
      ) {
        return true;
      }
      return false;
    } catch {
      return false;
    }
  };

  if (origin && origin.toLowerCase() !== 'null') {
    return isSameHostUrl(origin);
  }
  if (referer) {
    return isSameHostUrl(referer);
  }
  return secFetchSite === 'none';
}
