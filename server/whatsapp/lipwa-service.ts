import crypto from 'node:crypto';
import type { Pool } from 'pg';
import pino from 'pino';
import { resolveLogLevel } from '../lib/logger.js';
import { decryptWorkerSecret, encryptWorkerSecret } from './neon-auth-state.js';

const logger = pino({ level: resolveLogLevel() });

export const LIPWA_BASE_URL = 'https://pay.lipwa.app';
export const LIPWA_ORIGIN = 'https://account.lipwa.app';
export const LIPWA_VERIFY_WINDOW_MS = 80_000;
export const LIPWA_POLL_INTERVAL_MS = 3_000;

interface StoredLipwaConfig {
  enabled: boolean;
  email: string;
  channelId: string;
  passwordEncrypted: string;
  updatedAt?: string;
}

export interface LipwaPublicConfig {
  configured: boolean;
  enabled: boolean;
  email: string;
  channelId: string;
  hasPassword: boolean;
  baseUrl: string;
  originUrl: string;
  updatedAt: string | null;
}

export interface LipwaTransaction {
  payment_date?: string;
  phone?: string;
  amount?: number | string;
  transaction_type?: string;
  reference?: string;
  receipt_number?: string;
  [key: string]: unknown;
}

interface CachedToken {
  token: string;
  email: string;
  expiresAt: number;
}

let cachedLipwaToken: CachedToken | null = null;
const activeVerifiers = new Set<string>();

export function normalizeMpesaPhone(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('254') && digits.length === 12) return digits;
  if (digits.startsWith('0') && digits.length === 10) return `254${digits.slice(1)}`;
  if ((digits.startsWith('7') || digits.startsWith('1')) && digits.length === 9) {
    return `254${digits}`;
  }
  return digits;
}

export function matchLipwaTransaction(
  tx: LipwaTransaction,
  criteria: {
    phone: string;
    amount: number;
    pushId: string;
    startedAtMs: number;
  }
): boolean {
  const whenMs = Date.parse(String(tx.payment_date || ''));
  // Allow tiny 5s clock skew between server and Lipwa API while blocking stale/replayed rows
  if (!Number.isFinite(whenMs) || whenMs < criteria.startedAtMs - 5_000) return false;
  if (normalizeMpesaPhone(String(tx.phone || '')) !== normalizeMpesaPhone(criteria.phone)) return false;
  if (Number(tx.amount) !== Number(criteria.amount)) return false;
  if (String(tx.transaction_type || '').trim() !== 'Credit') return false;

  const idNeedle = String(criteria.pushId || '').replace(/^ws_CO_/, '').trim();
  const ref = String(tx.reference || '');
  if (idNeedle && !ref.includes(idNeedle)) return false;
  return true;
}

async function readRawLipwaConfig(pool: Pool): Promise<StoredLipwaConfig | null> {
  const res = await pool
    .query<{ value: unknown }>(`SELECT value FROM system_settings WHERE key = 'lipwa_config' LIMIT 1`)
    .catch(() => ({ rows: [] as Array<{ value: unknown }> }));
  const raw = res.rows[0]?.value;
  if (!raw) return null;
  let obj: Record<string, unknown> | null = null;
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  } else if (typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  }
  if (!obj) return null;

  return {
    enabled: Boolean(obj.enabled),
    email: typeof obj.email === 'string' ? obj.email.trim() : '',
    channelId: typeof obj.channelId === 'string' ? obj.channelId.trim() : '',
    passwordEncrypted: typeof obj.passwordEncrypted === 'string' ? obj.passwordEncrypted : '',
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : undefined,
  };
}

export async function getLipwaPublicConfig(pool: Pool): Promise<LipwaPublicConfig> {
  const cfg = await readRawLipwaConfig(pool);
  const email = cfg?.email || '';
  const channelId = cfg?.channelId || '';
  const hasPassword = Boolean(cfg?.passwordEncrypted);
  return {
    configured: Boolean(email && channelId && hasPassword),
    enabled: Boolean(cfg?.enabled && email && channelId && hasPassword),
    email,
    channelId,
    hasPassword,
    baseUrl: LIPWA_BASE_URL,
    originUrl: LIPWA_ORIGIN,
    updatedAt: cfg?.updatedAt || null,
  };
}

export async function saveLipwaConfig(
  pool: Pool,
  patch: {
    enabled?: boolean;
    email?: string;
    channelId?: string;
    password?: string;
  }
): Promise<LipwaPublicConfig> {
  const current = await readRawLipwaConfig(pool);
  const email = typeof patch.email === 'string' ? patch.email.trim().slice(0, 160) : current?.email || '';
  const channelId =
    typeof patch.channelId === 'string' ? patch.channelId.trim().slice(0, 80) : current?.channelId || '';

  let passwordEncrypted = current?.passwordEncrypted || '';
  if (typeof patch.password === 'string' && patch.password.trim().length > 0) {
    passwordEncrypted = encryptWorkerSecret(patch.password.trim());
  }

  const next: StoredLipwaConfig = {
    enabled: typeof patch.enabled === 'boolean' ? patch.enabled : Boolean(current?.enabled),
    email,
    channelId,
    passwordEncrypted,
    updatedAt: new Date().toISOString(),
  };

  await pool.query(
    `INSERT INTO system_settings (key, value, updated_at)
     VALUES ('lipwa_config', $1::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [JSON.stringify(next)]
  );
  cachedLipwaToken = null;
  return getLipwaPublicConfig(pool);
}

async function resolveLipwaCredentials(pool: Pool): Promise<{
  enabled: boolean;
  email: string;
  channelId: string;
  password: string;
}> {
  const cfg = await readRawLipwaConfig(pool);
  const email = cfg?.email || (process.env.LIPWA_EMAIL || '').trim();
  const channelId = cfg?.channelId || (process.env.LIPWA_CHANNEL || '').trim();
  let password = '';
  if (cfg?.passwordEncrypted) {
    try {
      password = decryptWorkerSecret(cfg.passwordEncrypted);
    } catch {
      password = '';
    }
  }
  if (!password) password = (process.env.LIPWA_PASSWORD || '').trim();
  return {
    enabled: Boolean(cfg ? cfg.enabled : email && channelId && password),
    email,
    channelId,
    password,
  };
}

async function loginLipwa(email: string, password: string, force = false): Promise<string> {
  if (!force && cachedLipwaToken && cachedLipwaToken.email === email && cachedLipwaToken.expiresAt > Date.now()) {
    return cachedLipwaToken.token;
  }

  const res = await fetch(`${LIPWA_BASE_URL}/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: LIPWA_ORIGIN,
      Referer: `${LIPWA_ORIGIN}/`,
    },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(12_000),
  });

  const body = (await res.json().catch(() => ({}))) as { token?: string; message?: string; error?: string };
  if (!res.ok || !body.token) {
    throw new Error(body.message || body.error || `Lipwa login failed (HTTP ${res.status})`);
  }

  // Lipwa tokens expire ~30 min; cache for 24 min safely
  cachedLipwaToken = {
    token: body.token,
    email,
    expiresAt: Date.now() + 24 * 60_000,
  };
  return body.token;
}

async function fetchLipwaTransactions(email: string, password: string): Promise<LipwaTransaction[]> {
  let token = await loginLipwa(email, password);
  let res = await fetch(`${LIPWA_BASE_URL}/transactions`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Origin: LIPWA_ORIGIN,
      Referer: `${LIPWA_ORIGIN}/`,
    },
    signal: AbortSignal.timeout(10_000),
  });

  if (res.status === 401) {
    token = await loginLipwa(email, password, true);
    res = await fetch(`${LIPWA_BASE_URL}/transactions`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: LIPWA_ORIGIN,
        Referer: `${LIPWA_ORIGIN}/`,
      },
      signal: AbortSignal.timeout(10_000),
    });
  }

  if (!res.ok) {
    throw new Error(`Lipwa transactions HTTP ${res.status}`);
  }
  const data = (await res.json().catch(() => ({}))) as { transactions?: LipwaTransaction[] };
  return Array.isArray(data.transactions) ? data.transactions : [];
}

export async function testLipwaConnection(pool: Pool): Promise<{ ok: boolean; message: string }> {
  const creds = await resolveLipwaCredentials(pool);
  if (!creds.email || !creds.channelId || !creds.password) {
    return { ok: false, message: 'Enter Lipwa email, channel ID, and password first.' };
  }
  try {
    await loginLipwa(creds.email, creds.password, true);
    return { ok: true, message: `Lipwa login succeeded for ${creds.email} (channel ${creds.channelId}).` };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'Lipwa login failed.' };
  }
}

async function finalizeMatchedLipwaPayment(
  pool: Pool,
  paymentRow: { id: string; user_id: string | null; plan_id: string | null },
  tx: LipwaTransaction,
  pushId: string
): Promise<boolean> {
  const receipt = String(tx.receipt_number || tx.reference || '').trim().slice(0, 80) || null;
  const upd = await pool.query<{ id: string }>(
    `UPDATE payments
     SET status = 'PAID',
         receipt_number = $2,
         raw_response = COALESCE(raw_response, '{}'::jsonb) || $3::jsonb,
         confirmed_at = NOW(),
         updated_at = NOW()
     WHERE id = $1 AND status = 'PENDING'
     RETURNING id::text AS id`,
    [
      paymentRow.id,
      receipt,
      JSON.stringify({
        pushId,
        matchedAt: new Date().toISOString(),
        paymentDate: tx.payment_date || null,
        reference: tx.reference || null,
        receiptNumber: receipt,
      }),
    ]
  );

  if (upd.rowCount === 0) return false;

  if (paymentRow.user_id && paymentRow.plan_id) {
    const planRes = await pool
      .query<{ duration_days: number }>(`SELECT duration_days FROM plans WHERE id = $1 LIMIT 1`, [
        paymentRow.plan_id,
      ])
      .catch(() => ({ rows: [] as Array<{ duration_days: number }> }));
    const durationDays = Math.max(1, Number(planRes.rows[0]?.duration_days || 30));

    await pool
      .query(
        `INSERT INTO subscriptions (user_id, plan_id, status, current_period_start, current_period_end, updated_at)
         VALUES ($1, $2, 'active', NOW(), NOW() + make_interval(days => $3), NOW())
         ON CONFLICT (user_id) DO UPDATE SET
           plan_id = EXCLUDED.plan_id,
           status = 'active',
           current_period_start = NOW(),
           current_period_end = GREATEST(COALESCE(subscriptions.current_period_end, NOW()), NOW()) + make_interval(days => $3),
           updated_at = NOW()`,
        [paymentRow.user_id, paymentRow.plan_id, durationDays]
      )
      .catch((err) => {
        logger.error({ err, paymentId: paymentRow.id }, 'Failed activating subscription after Lipwa payment');
      });
  }

  return true;
}

export async function verifyLipwaPaymentOnce(
  pool: Pool,
  paymentId: string
): Promise<'PAID' | 'PENDING' | 'FAILED' | 'EXPIRED'> {
  const res = await pool.query<{
    id: string;
    user_id: string | null;
    plan_id: string | null;
    amount_kes: number;
    phone_number: string | null;
    checkout_request_id: string | null;
    status: string;
    raw_response: Record<string, unknown> | null;
    created_at: Date;
  }>(
    `SELECT id::text AS id, user_id::text AS user_id, plan_id, amount_kes, phone_number,
            checkout_request_id, status, raw_response, created_at
     FROM payments
     WHERE id::text = $1
     LIMIT 1`,
    [paymentId]
  );
  const row = res.rows[0];
  if (!row) return 'FAILED';
  if (row.status === 'PAID') return 'PAID';
  if (row.status === 'FAILED' || row.status === 'EXPIRED') return row.status;

  const startedAtMs =
    typeof row.raw_response?.startedAt === 'number'
      ? row.raw_response.startedAt
      : row.created_at.getTime();
  const pushId = row.checkout_request_id || '';
  const phone = row.phone_number || '';
  const amount = Number(row.amount_kes || 0);

  if (!pushId || !phone || amount <= 0) return 'FAILED';

  if (Date.now() > startedAtMs + LIPWA_VERIFY_WINDOW_MS + 15_000) {
    await pool
      .query(`UPDATE payments SET status = 'EXPIRED', updated_at = NOW() WHERE id = $1 AND status = 'PENDING'`, [
        row.id,
      ])
      .catch(() => {});
    return 'EXPIRED';
  }

  const creds = await resolveLipwaCredentials(pool);
  if (!creds.email || !creds.password) return 'PENDING';

  const txs = await fetchLipwaTransactions(creds.email, creds.password);
  for (const tx of txs) {
    if (matchLipwaTransaction(tx, { phone, amount, pushId, startedAtMs })) {
      await finalizeMatchedLipwaPayment(pool, row, tx, pushId);
      return 'PAID';
    }
  }
  return 'PENDING';
}

function startBackgroundLipwaVerifier(pool: Pool, paymentId: string, startedAtMs: number): void {
  if (activeVerifiers.has(paymentId)) return;
  activeVerifiers.add(paymentId);

  const deadline = startedAtMs + LIPWA_VERIFY_WINDOW_MS;
  const run = async () => {
    try {
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, LIPWA_POLL_INTERVAL_MS));
        const status = await verifyLipwaPaymentOnce(pool, paymentId).catch(() => 'PENDING' as const);
        if (status === 'PAID' || status === 'FAILED' || status === 'EXPIRED') return;
      }
      await pool
        .query(`UPDATE payments SET status = 'EXPIRED', updated_at = NOW() WHERE id = $1 AND status = 'PENDING'`, [
          paymentId,
        ])
        .catch(() => {});
    } finally {
      activeVerifiers.delete(paymentId);
    }
  };
  void run();
}

export async function initiateLipwaStkPush(
  pool: Pool,
  params: { userId: string; planId: string; phone: string }
): Promise<{
  ok: boolean;
  paymentId?: string;
  pushId?: string;
  phone?: string;
  amountKes?: number;
  startedAt?: number;
  expiresAt?: number;
  verifyWindowMs?: number;
  error?: string;
}> {
  const creds = await resolveLipwaCredentials(pool);
  if (!creds.enabled || !creds.email || !creds.channelId || !creds.password) {
    return { ok: false, error: 'M-Pesa checkout is not configured by the administrator yet.' };
  }

  const normalizedPhone = normalizeMpesaPhone(params.phone);
  if (!/^254[17]\d{8}$/.test(normalizedPhone)) {
    return { ok: false, error: 'Enter a valid Kenyan M-Pesa number (e.g. 0712345678).' };
  }

  const planRes = await pool.query<{ id: string; name: string; price_kes: number; active: boolean }>(
    `SELECT id, name, price_kes, active FROM plans WHERE id = $1 LIMIT 1`,
    [params.planId]
  );
  const plan = planRes.rows[0];
  if (!plan || !plan.active) {
    return { ok: false, error: 'Selected plan is unavailable.' };
  }
  const amount = Math.round(Number(plan.price_kes || 0));
  if (amount <= 0) {
    return { ok: false, error: 'Selected plan is free and does not require M-Pesa payment.' };
  }

  try {
    let token = await loginLipwa(creds.email, creds.password);
    const localPhone = normalizedPhone.startsWith('254') ? `0${normalizedPhone.slice(3)}` : normalizedPhone;
    const payload = { channel_id: creds.channelId, phone: localPhone, amount };

    let res = await fetch(`${LIPWA_BASE_URL}/stkpush/customer`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        Origin: LIPWA_ORIGIN,
        Referer: `${LIPWA_ORIGIN}/`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });

    if (res.status === 401) {
      token = await loginLipwa(creds.email, creds.password, true);
      res = await fetch(`${LIPWA_BASE_URL}/stkpush/customer`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          Origin: LIPWA_ORIGIN,
          Referer: `${LIPWA_ORIGIN}/`,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15_000),
      });
    }

    const body = (await res.json().catch(() => ({}))) as { id?: string; message?: string; error?: string };
    if (!res.ok || !body.id) {
      return {
        ok: false,
        error: body.message || body.error || `STK push rejected (HTTP ${res.status}).`,
      };
    }

    const pushId = String(body.id).trim();
    const startedAt = Date.now();
    const paymentId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO payments (
         id, user_id, plan_id, amount_kes, phone_number, checkout_request_id, status, raw_response
       )
       VALUES ($1, $2, $3, $4, $5, $6, 'PENDING', $7::jsonb)`,
      [
        paymentId,
        params.userId,
        plan.id,
        amount,
        normalizedPhone,
        pushId,
        JSON.stringify({ provider: 'lipwa', channelId: creds.channelId, startedAt, pushId }),
      ]
    );

    startBackgroundLipwaVerifier(pool, paymentId, startedAt);

    return {
      ok: true,
      paymentId,
      pushId,
      phone: normalizedPhone,
      amountKes: amount,
      startedAt,
      expiresAt: startedAt + LIPWA_VERIFY_WINDOW_MS,
      verifyWindowMs: LIPWA_VERIFY_WINDOW_MS,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Unable to send M-Pesa STK prompt.' };
  }
}

export async function getLipwaPaymentStatusForUser(
  pool: Pool,
  params: { paymentId: string; userId: string }
): Promise<{
  ok: boolean;
  status?: 'PENDING' | 'PAID' | 'FAILED' | 'EXPIRED';
  paymentId?: string;
  pushId?: string | null;
  receiptNumber?: string | null;
  amountKes?: number;
  phone?: string | null;
  remainingSec?: number;
  confirmedAt?: string | null;
  error?: string;
}> {
  const res = await pool.query<{
    id: string;
    status: string;
    checkout_request_id: string | null;
    receipt_number: string | null;
    amount_kes: number;
    phone_number: string | null;
    raw_response: Record<string, unknown> | null;
    confirmed_at: Date | null;
    created_at: Date;
  }>(
    `SELECT id::text AS id, status, checkout_request_id, receipt_number, amount_kes,
            phone_number, raw_response, confirmed_at, created_at
     FROM payments
     WHERE id::text = $1 AND user_id::text = $2
     LIMIT 1`,
    [params.paymentId, params.userId]
  );

  const row = res.rows[0];
  if (!row) return { ok: false, error: 'Payment not found.' };

  let status = (row.status || 'PENDING') as 'PENDING' | 'PAID' | 'FAILED' | 'EXPIRED';
  let receiptNumber = row.receipt_number;
  let confirmedAt = row.confirmed_at ? row.confirmed_at.toISOString() : null;

  if (status === 'PENDING') {
    status = await verifyLipwaPaymentOnce(pool, row.id).catch(() => 'PENDING' as const);
    if (status === 'PAID') {
      const refetch = await pool
        .query<{ receipt_number: string | null; confirmed_at: Date | null }>(
          `SELECT receipt_number, confirmed_at FROM payments WHERE id = $1 LIMIT 1`,
          [row.id]
        )
        .catch(() => ({ rows: [] as Array<{ receipt_number: string | null; confirmed_at: Date | null }> }));
      receiptNumber = refetch.rows[0]?.receipt_number || receiptNumber;
      confirmedAt = refetch.rows[0]?.confirmed_at?.toISOString() || new Date().toISOString();
    }
  }

  const startedAtMs =
    typeof row.raw_response?.startedAt === 'number'
      ? row.raw_response.startedAt
      : row.created_at.getTime();
  const remainingSec =
    status === 'PENDING'
      ? Math.max(0, Math.ceil((startedAtMs + LIPWA_VERIFY_WINDOW_MS - Date.now()) / 1000))
      : 0;

  return {
    ok: true,
    paymentId: row.id,
    status,
    pushId: row.checkout_request_id,
    receiptNumber,
    amountKes: Number(row.amount_kes || 0),
    phone: row.phone_number,
    remainingSec,
    confirmedAt,
  };
}
