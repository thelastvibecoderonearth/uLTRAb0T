import crypto from 'node:crypto';
import {
  AuthenticationCreds,
  AuthenticationState,
  BufferJSON,
  initAuthCreds,
  proto,
  SignalDataTypeMap,
} from '@whiskeysockets/baileys';
import type { Pool } from 'pg';

export function cleanEnv(name: string): string {
  const raw = process.env[name];
  if (!raw) return '';
  return raw
    .trim()
    .replace(/^(['"])([\s\S]*)\1$/, '$2')
    .trim();
}

export function getWorkerDatabaseUrl(): string {
  return cleanEnv('DATABASE_URL') || cleanEnv('POSTGRES_URL') || cleanEnv('NEON_DATABASE_URL');
}

type AutoSecrets = {
  masterSecret: string;
  workerSigningSecret: string;
};

let loadedAutoSecrets: AutoSecrets | null = null;
let cachedPublicAppUrl: { url: string; expiresAt: number } | null = null;

function parseJsonSetting(raw: unknown): Record<string, unknown> | null {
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

function legacyMasterFallback(dbUrl: string): string {
  return crypto.createHash('sha256').update(`ultimate-bot-master-v1:${dbUrl}`).digest('hex');
}

export async function loadOrGenerateWorkerSecrets(pool: Pool): Promise<AutoSecrets> {
  const existingRes = await pool
    .query<{ value: unknown }>(`SELECT value FROM system_settings WHERE key = 'app_auto_secrets' LIMIT 1`)
    .catch(() => ({ rows: [] as Array<{ value: unknown }> }));
  const existingObj = parseJsonSetting(existingRes.rows[0]?.value);
  const existingMaster = typeof existingObj?.masterSecret === 'string' ? existingObj.masterSecret.trim() : '';
  const existingSigning =
    typeof existingObj?.workerSigningSecret === 'string' ? existingObj.workerSigningSecret.trim() : '';

  if (existingMaster && existingSigning) {
    loadedAutoSecrets = { masterSecret: existingMaster, workerSigningSecret: existingSigning };
    return loadedAutoSecrets;
  }

  let hasLegacy = false;
  try {
    const legacyRes = await pool.query<{ has_legacy: boolean }>(
      `SELECT (
         EXISTS (SELECT 1 FROM ai_providers WHERE COALESCE(encrypted_api_key, '') <> '')
         OR EXISTS (SELECT 1 FROM bot_connections WHERE encrypted_creds IS NOT NULL)
         OR EXISTS (SELECT 1 FROM system_settings WHERE key = 'lipwa_config')
       ) AS has_legacy`
    );
    hasLegacy = Boolean(legacyRes.rows[0]?.has_legacy);
  } catch {
    hasLegacy = false;
  }

  const dbUrl = getWorkerDatabaseUrl();
  const masterSecret =
    existingMaster || (hasLegacy && dbUrl ? legacyMasterFallback(dbUrl) : crypto.randomBytes(32).toString('hex'));
  const workerSigningSecret = existingSigning || crypto.randomBytes(32).toString('hex');

  await pool
    .query(
      `INSERT INTO system_settings (key, value, updated_at)
       VALUES ('app_auto_secrets', $1::jsonb, NOW())
       ON CONFLICT (key) DO NOTHING`,
      [JSON.stringify({ masterSecret, workerSigningSecret })]
    )
    .catch(() => {});

  const reloadedRes = await pool
    .query<{ value: unknown }>(`SELECT value FROM system_settings WHERE key = 'app_auto_secrets' LIMIT 1`)
    .catch(() => ({ rows: [] as Array<{ value: unknown }> }));
  const reloadedObj = parseJsonSetting(reloadedRes.rows[0]?.value);
  const finalMaster =
    (typeof reloadedObj?.masterSecret === 'string' && reloadedObj.masterSecret.trim()) || masterSecret;
  const finalSigning =
    (typeof reloadedObj?.workerSigningSecret === 'string' && reloadedObj.workerSigningSecret.trim()) ||
    workerSigningSecret;

  loadedAutoSecrets = { masterSecret: finalMaster, workerSigningSecret: finalSigning };
  return loadedAutoSecrets;
}

export function getWorkerMasterSecret(): string {
  const configured =
    cleanEnv('APP_SECRET') ||
    cleanEnv('SESSION_SECRET') ||
    cleanEnv('WHATSAPP_WORKER_SECRET') ||
    cleanEnv('WHATSAPP_SESSION_ENCRYPTION_KEY') ||
    loadedAutoSecrets?.masterSecret ||
    '';
  if (configured) return configured;

  const dbUrl = getWorkerDatabaseUrl();
  if (dbUrl) {
    return legacyMasterFallback(dbUrl);
  }

  throw new Error('APP_SECRET or shared PostgreSQL app_auto_secrets is required.');
}

export function getOptionalWorkerMasterSecret(): string | null {
  try {
    return getWorkerMasterSecret();
  } catch {
    return null;
  }
}

export function getWorkerSigningSecret(): string {
  const configured = cleanEnv('WHATSAPP_WORKER_SECRET') || loadedAutoSecrets?.workerSigningSecret || '';
  if (configured) return configured;
  return getWorkerMasterSecret();
}

export async function resolvePublicAppUrl(pool?: Pool): Promise<string> {
  const envUrl = cleanEnv('APP_URL') || cleanEnv('NEXT_PUBLIC_APP_URL');
  if (envUrl) {
    try {
      const parsed = new URL(envUrl.startsWith('http') ? envUrl : `https://${envUrl}`);
      return parsed.origin;
    } catch {
      // fall through
    }
  }

  const now = Date.now();
  if (cachedPublicAppUrl && cachedPublicAppUrl.expiresAt > now) {
    return cachedPublicAppUrl.url;
  }

  let resolved = 'https://ultimatebot.vercel.app';
  if (pool) {
    const res = await pool
      .query<{ value: unknown }>(`SELECT value FROM system_settings WHERE key = 'public_app_url' LIMIT 1`)
      .catch(() => ({ rows: [] as Array<{ value: unknown }> }));
    const rawVal = res.rows[0]?.value;
    const obj = parseJsonSetting(rawVal);
    const candidate =
      (obj && typeof obj.url === 'string' ? obj.url.trim() : '') ||
      (typeof rawVal === 'string' ? rawVal.trim().replace(/^(['"])([\s\S]*)\1$/, '$2') : '');
    if (candidate) {
      try {
        resolved = new URL(candidate.startsWith('http') ? candidate : `https://${candidate}`).origin;
      } catch {
        // keep default
      }
    }
  }

  cachedPublicAppUrl = { url: resolved, expiresAt: now + 60_000 };
  return resolved;
}

function getAesKey(): Buffer {
  return crypto.createHash('sha256').update(getWorkerMasterSecret()).digest();
}

export function decryptWorkerSecret(payload: string): string {
  const [ivB64, tagB64, dataB64] = payload.split('.');
  if (!ivB64 || !tagB64 || !dataB64) {
    throw new Error('Invalid encrypted secret payload');
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', getAesKey(), Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
}

export function encryptWorkerSecret(plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getAesKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return `${iv.toString('base64')}.${cipher.getAuthTag().toString('base64')}.${encrypted.toString('base64')}`;
}

function encryptJson(value: unknown): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getAesKey(), iv);
  const text = JSON.stringify(value, BufferJSON.replacer);
  const enc = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return `${iv.toString('base64')}.${cipher.getAuthTag().toString('base64')}.${enc.toString('base64')}`;
}

function decryptJson<T>(payload: string): T {
  const [ivB64, tagB64, dataB64] = payload.split('.');
  if (!ivB64 || !tagB64 || !dataB64) {
    throw new Error('Invalid encrypted JSON payload');
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', getAesKey(), Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const dec = Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
  return JSON.parse(dec, BufferJSON.reviver) as T;
}

export function inspectEncryptedCredsStatus(encryptedCreds: string | null | undefined): {
  exists: boolean;
  decryptable: boolean;
  registered: boolean;
  meId: string | null;
} {
  if (!encryptedCreds || !encryptedCreds.trim()) {
    return { exists: false, decryptable: false, registered: false, meId: null };
  }
  try {
    const creds = decryptJson<AuthenticationCreds>(encryptedCreds);
    const registered = Boolean(creds?.registered === true || creds?.account);
    const meId = typeof creds?.me?.id === 'string' && creds.me.id.trim() ? creds.me.id.trim() : null;
    return { exists: true, decryptable: true, registered, meId };
  } catch {
    return { exists: true, decryptable: false, registered: false, meId: null };
  }
}

export async function useNeonAuthState(pool: Pool, sessionId: string): Promise<{
  state: AuthenticationState;
  saveCreds: () => Promise<void>;
  flushSaves: () => Promise<void>;
  clearAll: () => Promise<void>;
}> {
  const row = await pool.query<{ encrypted_creds: string | null }>(
    `SELECT encrypted_creds FROM bot_connections WHERE session_id = $1 LIMIT 1`,
    [sessionId]
  );

  let creds: AuthenticationCreds;
  const rawCreds = row.rows[0]?.encrypted_creds;
  if (rawCreds) {
    try {
      creds = decryptJson<AuthenticationCreds>(rawCreds);
    } catch {
      throw new Error(
        'Unable to decrypt stored WhatsApp credentials. Verify APP_SECRET matches the Vercel application; no session data was changed.'
      );
    }
  } else {
    creds = initAuthCreds();
  }

  const withTransientRetry = async <T>(op: () => Promise<T>): Promise<T> => {
    try {
      return await op();
    } catch {
      await new Promise((r) => setTimeout(r, 1200));
      return op();
    }
  };

  let saveInFlight: Promise<void> | null = null;
  let saveQueued = false;
  let keyChain: Promise<void> = Promise.resolve();

  const runCredSave = async (): Promise<void> => {
    try {
      do {
        saveQueued = false;
        const encryptedPayload = encryptJson(creds);
        await withTransientRetry(() =>
          pool.query(
            `UPDATE bot_connections SET encrypted_creds = $1, updated_at = NOW() WHERE session_id = $2`,
            [encryptedPayload, sessionId]
          )
        );
      } while (saveQueued);
    } finally {
      saveInFlight = null;
    }
  };

  const saveCreds = async () => {
    if (saveInFlight) {
      saveQueued = true;
      return saveInFlight;
    }
    saveInFlight = runCredSave();
    return saveInFlight;
  };

  const flushSaves = async () => {
    await Promise.allSettled([saveInFlight ?? Promise.resolve(), keyChain]);
  };

  const clearAll = async () => {
    await flushSaves();
    await pool.query(`DELETE FROM whatsapp_auth_keys WHERE session_id = $1`, [sessionId]);
    await pool.query(
      `UPDATE bot_connections
       SET encrypted_creds = NULL,
           pairing_code = NULL,
           pairing_code_expires_at = NULL,
           qr_code = NULL,
           qr_expires_at = NULL,
           status = 'disconnected',
           updated_at = NOW()
       WHERE session_id = $1`,
      [sessionId]
    );
  };

  const state: AuthenticationState = {
    creds,
    keys: {
      get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
        if (ids.length === 0) return {};
        const res = await pool.query<{ key_id: string; encrypted_value: string }>(
          `SELECT key_id, encrypted_value
           FROM whatsapp_auth_keys
           WHERE session_id = $1 AND key_type = $2 AND key_id = ANY($3::text[])`,
          [sessionId, type, ids]
        );
        const out: { [id: string]: SignalDataTypeMap[T] } = {};
        for (const r of res.rows) {
          try {
            let parsed = decryptJson<unknown>(r.encrypted_value);
            if (type === 'app-state-sync-key' && parsed) {
              parsed = proto.Message.AppStateSyncKeyData.fromObject(parsed as Record<string, unknown>);
            }
            out[r.key_id] = parsed as SignalDataTypeMap[T];
          } catch {
            throw new Error(
              'Unable to decrypt stored WhatsApp keys. Verify APP_SECRET matches the Vercel application; no session data was changed.'
            );
          }
        }
        return out;
      },
      set: async (data) => {
        const upsertTypes: string[] = [];
        const upsertIds: string[] = [];
        const upsertValues: string[] = [];
        const deleteTypes: string[] = [];
        const deleteIds: string[] = [];

        for (const category of Object.keys(data) as (keyof SignalDataTypeMap)[]) {
          const entries = data[category];
          if (!entries) continue;
          for (const [id, value] of Object.entries(entries)) {
            if (value) {
              upsertTypes.push(category);
              upsertIds.push(id);
              upsertValues.push(encryptJson(value));
            } else {
              deleteTypes.push(category);
              deleteIds.push(id);
            }
          }
        }

        if (upsertIds.length === 0 && deleteIds.length === 0) return;

        const run = keyChain.then(async () => {
          if (upsertIds.length > 0) {
            await withTransientRetry(() =>
              pool.query(
                `INSERT INTO whatsapp_auth_keys (session_id, key_type, key_id, encrypted_value, updated_at)
                 SELECT $1, u.key_type, u.key_id, u.encrypted_value, NOW()
                 FROM UNNEST($2::text[], $3::text[], $4::text[]) AS u(key_type, key_id, encrypted_value)
                 ON CONFLICT (session_id, key_type, key_id)
                 DO UPDATE SET encrypted_value = EXCLUDED.encrypted_value, updated_at = NOW()`,
                [sessionId, upsertTypes, upsertIds, upsertValues]
              )
            );
          }
          if (deleteIds.length > 0) {
            await withTransientRetry(() =>
              pool.query(
                `DELETE FROM whatsapp_auth_keys w
                 USING UNNEST($2::text[], $3::text[]) AS d(key_type, key_id)
                 WHERE w.session_id = $1 AND w.key_type = d.key_type AND w.key_id = d.key_id`,
                [sessionId, deleteTypes, deleteIds]
              )
            );
          }
        });
        keyChain = run.catch(() => {});
        return run;
      },
    },
  };

  return { state, saveCreds, flushSaves, clearAll };
}
