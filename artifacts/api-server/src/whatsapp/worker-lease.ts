import crypto from 'node:crypto';
import type { Pool } from 'pg';
import { cleanEnv } from './neon-auth-state.js';

const LEASE_KEY = 'worker_leader_lease';
const DEFAULT_LEASE_TTL_MS = 25_000;

const processInstanceId =
  cleanEnv('RAILWAY_REPLICA_ID') ||
  cleanEnv('RENDER_INSTANCE_ID') ||
  cleanEnv('FLY_ALLOC_ID') ||
  `${cleanEnv('HOSTNAME') || 'worker'}-${crypto.randomUUID().slice(0, 8)}`;

export function getWorkerInstanceId(): string {
  return processInstanceId;
}

export interface WorkerLeaseRecord {
  ownerId: string;
  fencingToken: number;
  acquiredAt: string;
  renewedAt: string;
  expiresAtMs: number;
  expiresAtIso?: string;
  dbNowMs?: number;
  released?: boolean;
}

export interface LeaseAcquireResult {
  acquired: boolean;
  currentOwner: string | null;
  fencingToken: number;
  expiresAtMs: number;
  expiresAtIso: string | null;
  dbNowMs: number;
}

function parseLease(raw: unknown): WorkerLeaseRecord | null {
  if (!raw) return null;
  let obj: Record<string, unknown> | null = null;
  if (typeof raw === 'string') {
    try {
      const p: unknown = JSON.parse(raw);
      if (p && typeof p === 'object' && !Array.isArray(p)) obj = p as Record<string, unknown>;
    } catch {
      return null;
    }
  } else if (typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  }
  if (!obj || typeof obj.ownerId !== 'string' || !obj.ownerId.trim()) return null;
  return {
    ownerId: obj.ownerId,
    fencingToken: Math.max(0, Math.floor(Number(obj.fencingToken) || 0)),
    acquiredAt: typeof obj.acquiredAt === 'string' ? obj.acquiredAt : new Date().toISOString(),
    renewedAt: typeof obj.renewedAt === 'string' ? obj.renewedAt : new Date().toISOString(),
    expiresAtMs: Number(obj.expiresAtMs) || 0,
    expiresAtIso: typeof obj.expiresAtIso === 'string' ? obj.expiresAtIso : undefined,
    released: Boolean(obj.released),
  };
}

export async function acquireOrRenewWorkerLease(
  pool: Pool,
  ownerId: string = processInstanceId,
  ttlMs: number = DEFAULT_LEASE_TTL_MS
): Promise<LeaseAcquireResult> {
  const safeTtlMs = Math.max(5_000, Math.min(120_000, Math.floor(ttlMs) || DEFAULT_LEASE_TTL_MS));
  const client = await pool.connect().catch(() => null);
  if (!client) {
    return {
      acquired: false,
      currentOwner: null,
      fencingToken: 0,
      expiresAtMs: 0,
      expiresAtIso: null,
      dbNowMs: Date.now(),
    };
  }

  try {
    await client.query('BEGIN');
    // Ensure the singleton lock row exists before SELECT ... FOR UPDATE so simultaneous startups serialize cleanly.
    await client.query(
      `INSERT INTO system_settings (key, value, updated_at)
       VALUES ($1, '{}'::jsonb, NOW())
       ON CONFLICT (key) DO NOTHING`,
      [LEASE_KEY]
    );

    const existingRes = await client.query<{ value: unknown; db_now_ms?: number }>(
      `SELECT value, (EXTRACT(EPOCH FROM NOW()) * 1000)::double precision AS db_now_ms
       FROM system_settings
       WHERE key = $1
       FOR UPDATE`,
      [LEASE_KEY]
    );

    const dbNowMs = Number(existingRes.rows[0]?.db_now_ms) || Date.now();
    const existing = parseLease(existingRes.rows[0]?.value);
    const sameOwnerActive = Boolean(
      existing &&
        existing.ownerId === ownerId &&
        existing.released !== true &&
        existing.expiresAtMs > dbNowMs
    );
    const expiredOrReleased = Boolean(
      !existing ||
        existing.released === true ||
        existing.expiresAtMs <= dbNowMs
    );
    const canClaim = sameOwnerActive || expiredOrReleased;

    if (!canClaim && existing) {
      await client.query('COMMIT');
      return {
        acquired: false,
        currentOwner: existing.ownerId,
        fencingToken: existing.fencingToken,
        expiresAtMs: existing.expiresAtMs,
        expiresAtIso: existing.expiresAtIso ?? (existing.expiresAtMs > 0 ? new Date(existing.expiresAtMs).toISOString() : null),
        dbNowMs,
      };
    }

    const nextFencingToken = sameOwnerActive && existing
      ? Math.max(1, existing.fencingToken)
      : Math.max(1, (existing?.fencingToken ?? 0) + 1);
    const expiresAtMs = Math.round(dbNowMs + safeTtlMs);
    const nowIso = new Date(dbNowMs).toISOString();
    const expiresAtIso = new Date(expiresAtMs).toISOString();

    const nextRecord: WorkerLeaseRecord = {
      ownerId,
      fencingToken: nextFencingToken,
      acquiredAt: sameOwnerActive && existing ? existing.acquiredAt : nowIso,
      renewedAt: nowIso,
      expiresAtMs,
      expiresAtIso,
      released: false,
    };

    await client.query(
      `UPDATE system_settings
       SET value = $2::jsonb, updated_at = NOW()
       WHERE key = $1`,
      [LEASE_KEY, JSON.stringify(nextRecord)]
    );
    await client.query('COMMIT');
    return {
      acquired: true,
      currentOwner: ownerId,
      fencingToken: nextFencingToken,
      expiresAtMs,
      expiresAtIso,
      dbNowMs,
    };
  } catch {
    await client.query('ROLLBACK').catch(() => {});
    return {
      acquired: false,
      currentOwner: null,
      fencingToken: 0,
      expiresAtMs: 0,
      expiresAtIso: null,
      dbNowMs: Date.now(),
    };
  } finally {
    client.release();
  }
}

export async function releaseWorkerLease(pool: Pool, ownerId: string = processInstanceId): Promise<boolean> {
  const client = await pool.connect().catch(() => null);
  if (!client) return false;

  try {
    await client.query('BEGIN');
    const existingRes = await client.query<{ value: unknown; db_now_ms?: number }>(
      `SELECT value, (EXTRACT(EPOCH FROM NOW()) * 1000)::double precision AS db_now_ms
       FROM system_settings
       WHERE key = $1
       FOR UPDATE`,
      [LEASE_KEY]
    );
    const dbNowMs = Number(existingRes.rows[0]?.db_now_ms) || Date.now();
    const existing = parseLease(existingRes.rows[0]?.value);
    if (!existing || existing.ownerId !== ownerId) {
      // Never release another worker's lease
      await client.query('COMMIT');
      return false;
    }

    const releasedRecord: WorkerLeaseRecord = {
      ownerId,
      fencingToken: existing.fencingToken,
      acquiredAt: existing.acquiredAt,
      renewedAt: new Date(dbNowMs).toISOString(),
      expiresAtMs: Math.round(dbNowMs - 1000),
      expiresAtIso: new Date(dbNowMs - 1000).toISOString(),
      released: true,
    };
    await client.query(
      `UPDATE system_settings SET value = $2::jsonb, updated_at = NOW() WHERE key = $1`,
      [LEASE_KEY, JSON.stringify(releasedRecord)]
    );
    await client.query('COMMIT');
    return true;
  } catch {
    await client.query('ROLLBACK').catch(() => {});
    return false;
  } finally {
    client.release();
  }
}

/**
 * Safe wrapper kept only for backward compatibility with existing imports.
 * Never steals an unexpired lease from a live leader; delegates to atomic acquireOrRenewWorkerLease.
 */
export async function forceClaimWorkerLease(
  pool: Pool,
  ownerId: string = processInstanceId,
  ttlMs: number = DEFAULT_LEASE_TTL_MS
): Promise<boolean> {
  const res = await acquireOrRenewWorkerLease(pool, ownerId, ttlMs);
  return res.acquired;
}

export async function verifyWorkerLeaseOwnership(
  pool: Pool,
  ownerId: string = processInstanceId,
  expectedFencingToken?: number
): Promise<{ valid: boolean; record: WorkerLeaseRecord | null; dbNowMs: number }> {
  const res = await pool
    .query<{ value: unknown; db_now_ms?: number }>(
      `SELECT value, (EXTRACT(EPOCH FROM NOW()) * 1000)::double precision AS db_now_ms
       FROM system_settings
       WHERE key = $1
       LIMIT 1`,
      [LEASE_KEY]
    )
    .catch(() => ({ rows: [] as Array<{ value: unknown; db_now_ms?: number }> }));
  const dbNowMs = Number(res.rows[0]?.db_now_ms) || Date.now();
  const record = parseLease(res.rows[0]?.value);
  if (!record || record.released === true || record.expiresAtMs <= dbNowMs) {
    return { valid: false, record: record ? { ...record, dbNowMs } : null, dbNowMs };
  }
  const ownerMatch = record.ownerId === ownerId;
  const tokenMatch = expectedFencingToken === undefined || record.fencingToken === expectedFencingToken;
  return {
    valid: ownerMatch && tokenMatch,
    record: { ...record, dbNowMs },
    dbNowMs,
  };
}

export async function getWorkerLeaseOwner(pool: Pool): Promise<WorkerLeaseRecord | null> {
  const res = await pool
    .query<{ value: unknown; db_now_ms?: number }>(
      `SELECT value, (EXTRACT(EPOCH FROM NOW()) * 1000)::double precision AS db_now_ms
       FROM system_settings
       WHERE key = $1
       LIMIT 1`,
      [LEASE_KEY]
    )
    .catch(() => ({ rows: [] as Array<{ value: unknown; db_now_ms?: number }> }));
  const parsed = parseLease(res.rows[0]?.value);
  if (!parsed) return null;
  return {
    ...parsed,
    dbNowMs: Number(res.rows[0]?.db_now_ms) || Date.now(),
  };
}
