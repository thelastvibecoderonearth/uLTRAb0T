import crypto from 'node:crypto';
import type { Pool } from 'pg';
import { cleanEnv, decryptWorkerSecret, encryptWorkerSecret } from './neon-auth-state.js';
import { maskApiKey } from './openrouter-quota.js';

export type DirectProviderKey = 'gemini' | 'grok';

export interface DirectProviderPreset {
  key: DirectProviderKey;
  name: string;
  label: string;
  baseUrl: string;
  defaultModel: string;
  recommendedModels: string[];
  envVar: string;
}

export const DIRECT_PROVIDER_PRESETS: Record<DirectProviderKey, DirectProviderPreset> = {
  gemini: {
    key: 'gemini',
    name: 'gemini-direct',
    label: 'Google Gemini API',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.5-flash',
    recommendedModels: ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-2.5-flash-lite'],
    envVar: 'GEMINI_API_KEY',
  },
  grok: {
    key: 'grok',
    name: 'grok-direct',
    label: 'xAI Grok API',
    baseUrl: 'https://api.x.ai/v1',
    defaultModel: 'grok-3-mini',
    recommendedModels: ['grok-3-mini', 'grok-3-mini-fast', 'grok-2-latest'],
    envVar: 'GROK_API_KEY',
  },
};

export interface DirectProviderPublicInfo {
  provider: DirectProviderKey;
  label: string;
  configured: boolean;
  enabled: boolean;
  maskedKey: string | null;
  source: 'database' | 'env' | 'none';
  defaultModel: string;
  recommendedModels: string[];
  priority: number;
  lastStatus: string;
  lastError: string | null;
  lastCheckedAt: string | null;
}

export function isDirectProviderKey(raw: string): raw is DirectProviderKey {
  return raw === 'gemini' || raw === 'grok';
}

export async function listDirectProviders(pool: Pool): Promise<DirectProviderPublicInfo[]> {
  const rowsRes = await pool
    .query<{
      name: string;
      provider_type: string;
      encrypted_api_key: string | null;
      default_model: string | null;
      priority: number;
      enabled: boolean;
      last_status: string | null;
      last_error: string | null;
      last_checked_at: Date | null;
    }>(
      `SELECT name, provider_type, encrypted_api_key, default_model, priority, enabled,
              last_status, last_error, last_checked_at
       FROM ai_providers
       WHERE provider_type IN ('gemini', 'grok')
       ORDER BY priority ASC`
    )
    .catch(() => ({ rows: [] as Array<{
      name: string;
      provider_type: string;
      encrypted_api_key: string | null;
      default_model: string | null;
      priority: number;
      enabled: boolean;
      last_status: string | null;
      last_error: string | null;
      last_checked_at: Date | null;
    }> }));

  const out: DirectProviderPublicInfo[] = [];
  for (const key of ['gemini', 'grok'] as const) {
    const preset = DIRECT_PROVIDER_PRESETS[key];
    const row = rowsRes.rows.find((r) => r.provider_type === key);
    let decrypted = '';
    if (row?.encrypted_api_key) {
      try {
        decrypted = decryptWorkerSecret(row.encrypted_api_key);
      } catch {
        decrypted = '';
      }
    }
    const envKey = cleanEnv(preset.envVar) || (key === 'grok' ? cleanEnv('XAI_API_KEY') : '');
    const effectiveKey = decrypted || envKey;
    const source: 'database' | 'env' | 'none' = decrypted ? 'database' : envKey ? 'env' : 'none';

    out.push({
      provider: key,
      label: preset.label,
      configured: Boolean(effectiveKey),
      enabled: row ? Boolean(row.enabled) : Boolean(envKey),
      maskedKey: effectiveKey ? maskApiKey(effectiveKey) : null,
      source,
      defaultModel: (row?.default_model || '').trim() || preset.defaultModel,
      recommendedModels: preset.recommendedModels,
      priority: row ? Number(row.priority || 10) : key === 'gemini' ? 5 : 6,
      lastStatus: row?.last_status || (effectiveKey ? 'configured' : 'not_configured'),
      lastError: row?.last_error || null,
      lastCheckedAt: row?.last_checked_at ? row.last_checked_at.toISOString() : null,
    });
  }
  return out;
}

export async function saveDirectProviderConfig(
  pool: Pool,
  params: {
    provider: DirectProviderKey;
    apiKey?: string;
    defaultModel?: string;
    enabled?: boolean;
    priority?: number;
  }
): Promise<DirectProviderPublicInfo> {
  const preset = DIRECT_PROVIDER_PRESETS[params.provider];
  const existing = await pool
    .query<{ id: string; encrypted_api_key: string | null; default_model: string | null; enabled: boolean; priority: number }>(
      `SELECT id::text AS id, encrypted_api_key, default_model, enabled, priority
       FROM ai_providers
       WHERE name = $1 OR provider_type = $2
       LIMIT 1`,
      [preset.name, params.provider]
    )
    .catch(() => ({ rows: [] as Array<{ id: string; encrypted_api_key: string | null; default_model: string | null; enabled: boolean; priority: number }> }));

  const row = existing.rows[0];
  let encryptedApiKey = row?.encrypted_api_key || null;
  if (typeof params.apiKey === 'string' && params.apiKey.trim().length > 0) {
    encryptedApiKey = encryptWorkerSecret(params.apiKey.trim());
  }

  const defaultModel =
    typeof params.defaultModel === 'string' && params.defaultModel.trim()
      ? params.defaultModel.trim().slice(0, 120)
      : row?.default_model || preset.defaultModel;
  const enabled = typeof params.enabled === 'boolean' ? params.enabled : row ? row.enabled : true;
  const priority =
    typeof params.priority === 'number' && Number.isFinite(params.priority)
      ? Math.max(1, Math.min(100, Math.round(params.priority)))
      : row?.priority ?? (params.provider === 'gemini' ? 5 : 6);

  if (row) {
    await pool.query(
      `UPDATE ai_providers
       SET base_url = $2,
           encrypted_api_key = $3,
           default_model = $4,
           enabled = $5,
           priority = $6,
           last_status = CASE WHEN $3 IS NOT NULL THEN 'configured' ELSE 'not_configured' END,
           last_error = NULL,
           updated_at = NOW()
       WHERE id = $1`,
      [row.id, preset.baseUrl, encryptedApiKey, defaultModel, enabled, priority]
    );
  } else {
    await pool.query(
      `INSERT INTO ai_providers (
         id, name, provider_type, base_url, encrypted_api_key, default_model, priority, enabled, last_status
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        crypto.randomUUID(),
        preset.name,
        params.provider,
        preset.baseUrl,
        encryptedApiKey,
        defaultModel,
        priority,
        enabled,
        encryptedApiKey ? 'configured' : 'not_configured',
      ]
    );
  }

  const list = await listDirectProviders(pool);
  return list.find((p) => p.provider === params.provider)!;
}

export async function deleteDirectProviderKey(pool: Pool, provider: DirectProviderKey): Promise<void> {
  const preset = DIRECT_PROVIDER_PRESETS[provider];
  await pool.query(
    `DELETE FROM ai_providers WHERE name = $1 OR provider_type = $2`,
    [preset.name, provider]
  );
}

export async function testDirectProvider(
  pool: Pool,
  provider: DirectProviderKey
): Promise<{ ok: boolean; latencyMs: number; model: string; sampleOutput?: string; error?: string }> {
  const preset = DIRECT_PROVIDER_PRESETS[provider];
  const rowRes = await pool
    .query<{ id: string; base_url: string; encrypted_api_key: string | null; default_model: string | null }>(
      `SELECT id::text AS id, base_url, encrypted_api_key, default_model
       FROM ai_providers
       WHERE provider_type = $1
       LIMIT 1`,
      [provider]
    )
    .catch(() => ({ rows: [] as Array<{ id: string; base_url: string; encrypted_api_key: string | null; default_model: string | null }> }));

  const row = rowRes.rows[0];
  let apiKey = '';
  if (row?.encrypted_api_key) {
    try {
      apiKey = decryptWorkerSecret(row.encrypted_api_key);
    } catch {
      apiKey = '';
    }
  }
  if (!apiKey) {
    apiKey = cleanEnv(preset.envVar) || (provider === 'grok' ? cleanEnv('XAI_API_KEY') : '');
  }
  const model = (row?.default_model || '').trim() || preset.defaultModel;
  const baseUrl = (row?.base_url || preset.baseUrl).trim().replace(/\/+$/, '');

  if (!apiKey) {
    return { ok: false, latencyMs: 0, model, error: `No ${preset.label} key saved yet.` };
  }

  const startedAt = Date.now();
  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: 'Reply with OK only.' }],
        max_tokens: 16,
      }),
      signal: AbortSignal.timeout(12_000),
    });
    const latencyMs = Date.now() - startedAt;
    const rawText = await res.text();
    let json: {
      choices?: Array<{ message?: { content?: string } }>;
      error?: { message?: string } | string;
    } = {};
    try {
      json = JSON.parse(rawText) as typeof json;
    } catch {
      json = {};
    }

    if (!res.ok) {
      const errMsg =
        (typeof json.error === 'string' ? json.error : json.error?.message) ||
        `HTTP ${res.status}`;
      if (row) {
        await pool
          .query(
            `UPDATE ai_providers SET last_status = 'error', last_error = $2, last_checked_at = NOW(), updated_at = NOW() WHERE id = $1`,
            [row.id, errMsg.slice(0, 240)]
          )
          .catch(() => {});
      }
      return { ok: false, latencyMs, model, error: errMsg.slice(0, 200) };
    }

    const reply = String(json.choices?.[0]?.message?.content || 'OK').trim().slice(0, 100);
    if (row) {
      await pool
        .query(
          `UPDATE ai_providers SET last_status = 'healthy', last_error = NULL, last_checked_at = NOW(), updated_at = NOW() WHERE id = $1`,
          [row.id]
        )
        .catch(() => {});
    }
    return { ok: true, latencyMs, model, sampleOutput: reply };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const msg = err instanceof Error ? err.message : 'Request failed';
    if (row) {
      await pool
        .query(
          `UPDATE ai_providers SET last_status = 'error', last_error = $2, last_checked_at = NOW(), updated_at = NOW() WHERE id = $1`,
          [row.id, msg.slice(0, 240)]
        )
        .catch(() => {});
    }
    return { ok: false, latencyMs, model, error: msg.slice(0, 200) };
  }
}
