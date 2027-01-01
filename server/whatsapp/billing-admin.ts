import type { Pool } from 'pg';

export interface AdminPlanInput {
  id?: string;
  name: string;
  description?: string;
  priceKes: number;
  durationDays: number;
  monthlyMessageLimit: number;
  sortOrder?: number;
  active?: boolean;
}

export interface AdminPlanRecord {
  id: string;
  name: string;
  description: string;
  priceKes: number;
  durationDays: number;
  monthlyMessageLimit: number;
  sortOrder: number;
  active: boolean;
}

export interface AdminSubscriptionRecord {
  userId: string;
  fullName: string;
  phone: string | null;
  email: string | null;
  role: string;
  waStatus: string | null;
  planId: string;
  planName: string;
  priceKes: number;
  status: string;
  effectiveStatus: 'active' | 'deactivated' | 'expired' | 'none';
  daysRemaining: number;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  updatedAt: string | null;
}

const VALID_PLAN_ID_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function slugifyPlanId(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export function validateAdminPlanInput(input: Record<string, unknown>): {
  ok: true;
  data: Required<AdminPlanInput>;
} | {
  ok: false;
  error: string;
} {
  const name = typeof input.name === 'string' ? input.name.trim().slice(0, 80) : '';
  if (name.length < 2) {
    return { ok: false, error: 'Plan name must be at least 2 characters.' };
  }

  const rawId = typeof input.id === 'string' && input.id.trim() ? slugifyPlanId(input.id) : slugifyPlanId(name);
  if (!VALID_PLAN_ID_RE.test(rawId)) {
    return { ok: false, error: 'Plan ID must use 2–48 lowercase letters, numbers, dashes, or underscores.' };
  }

  const description = typeof input.description === 'string' ? input.description.trim().slice(0, 220) : '';

  const priceKes = Number(input.priceKes);
  if (!Number.isFinite(priceKes) || priceKes < 0 || priceKes > 1_000_000) {
    return { ok: false, error: 'Price (KES) must be a number between 0 and 1,000,000.' };
  }

  const durationDays = Number(input.durationDays);
  if (!Number.isFinite(durationDays) || !Number.isInteger(durationDays) || durationDays < 1 || durationDays > 3650) {
    return { ok: false, error: 'Duration must be a whole number of days between 1 and 3,650.' };
  }

  const monthlyMessageLimit = Number(input.monthlyMessageLimit);
  if (
    !Number.isFinite(monthlyMessageLimit) ||
    !Number.isInteger(monthlyMessageLimit) ||
    monthlyMessageLimit < 1 ||
    monthlyMessageLimit > 10_000_000
  ) {
    return { ok: false, error: 'Monthly message limit must be a whole number between 1 and 10,000,000.' };
  }

  const rawSort = input.sortOrder === undefined || input.sortOrder === '' ? 10 : Number(input.sortOrder);
  const sortOrder = Number.isFinite(rawSort) ? Math.max(0, Math.min(999, Math.round(rawSort))) : 10;
  const active = input.active === undefined ? true : Boolean(input.active);

  return {
    ok: true,
    data: {
      id: rawId,
      name,
      description,
      priceKes: Math.round(priceKes),
      durationDays,
      monthlyMessageLimit,
      sortOrder,
      active,
    },
  };
}

export function computeSubscriptionSnapshot(params: {
  status: string | null | undefined;
  currentPeriodEnd: Date | string | null | undefined;
  nowMs?: number;
}): { effectiveStatus: 'active' | 'deactivated' | 'expired' | 'none'; daysRemaining: number } {
  if (!params.status) {
    return { effectiveStatus: 'none', daysRemaining: 0 };
  }
  const nowMs = params.nowMs ?? Date.now();
  const normalizedStatus = String(params.status).trim().toLowerCase();
  const endDate =
    params.currentPeriodEnd instanceof Date
      ? params.currentPeriodEnd
      : params.currentPeriodEnd
        ? new Date(params.currentPeriodEnd)
        : null;
  const endMs = endDate && Number.isFinite(endDate.getTime()) ? endDate.getTime() : null;
  const daysRemaining = endMs !== null ? Math.max(0, Math.ceil((endMs - nowMs) / 86_400_000)) : 0;

  if (normalizedStatus === 'inactive' || normalizedStatus === 'deactivated' || normalizedStatus === 'suspended' || normalizedStatus === 'cancelled') {
    return { effectiveStatus: 'deactivated', daysRemaining };
  }
  if (endMs !== null && endMs <= nowMs) {
    return { effectiveStatus: 'expired', daysRemaining: 0 };
  }
  if (normalizedStatus === 'active' || normalizedStatus === 'trialing' || normalizedStatus === 'pending_trial') {
    return { effectiveStatus: 'active', daysRemaining };
  }
  return { effectiveStatus: 'expired', daysRemaining: 0 };
}

/**
 * Pure date calculation for adding or removing subscription days.
 * - When adding days to an expired/missing period, extend forward from `now`.
 * - When adding days to an active future period, extend forward from `currentEnd`.
 * - When removing days, subtract from `currentEnd` (clamped to at least `now` so it expires cleanly).
 */
export function calculateAdjustedPeriodEnd(params: {
  currentPeriodEnd: Date | string | null | undefined;
  daysDelta: number;
  nowMs?: number;
}): Date {
  const nowMs = params.nowMs ?? Date.now();
  const deltaMs = Math.round(params.daysDelta) * 86_400_000;
  const parsed =
    params.currentPeriodEnd instanceof Date
      ? params.currentPeriodEnd
      : params.currentPeriodEnd
        ? new Date(params.currentPeriodEnd)
        : null;
  const currentEndMs = parsed && Number.isFinite(parsed.getTime()) ? parsed.getTime() : nowMs;

  if (deltaMs >= 0) {
    const baseMs = Math.max(nowMs, currentEndMs);
    return new Date(baseMs + deltaMs);
  }
  const reduced = currentEndMs + deltaMs;
  return new Date(Math.max(nowMs, reduced));
}

export async function listAllAdminPlans(pool: Pool): Promise<AdminPlanRecord[]> {
  const res = await pool.query<{
    id: string;
    name: string;
    description: string;
    price_kes: number;
    duration_days: number;
    monthly_message_limit: number;
    sort_order: number;
    active: boolean;
  }>(
    `SELECT id, name, description, price_kes, duration_days, monthly_message_limit, sort_order, active
     FROM plans
     ORDER BY sort_order ASC, price_kes ASC, name ASC`
  );
  return res.rows.map((p) => ({
    id: p.id,
    name: p.name,
    description: p.description || '',
    priceKes: Number(p.price_kes) || 0,
    durationDays: Number(p.duration_days) || 30,
    monthlyMessageLimit: Number(p.monthly_message_limit) || 300,
    sortOrder: Number(p.sort_order) || 0,
    active: Boolean(p.active),
  }));
}

export async function upsertAdminPlan(pool: Pool, input: Record<string, unknown>): Promise<
  { ok: true; plan: AdminPlanRecord } | { ok: false; error: string }
> {
  const validated = validateAdminPlanInput(input);
  if (!validated.ok) return validated;
  const d = validated.data;

  const res = await pool.query<{
    id: string;
    name: string;
    description: string;
    price_kes: number;
    duration_days: number;
    monthly_message_limit: number;
    sort_order: number;
    active: boolean;
  }>(
    `INSERT INTO plans (id, name, description, price_kes, duration_days, monthly_message_limit, sort_order, active)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (id) DO UPDATE SET
       name = EXCLUDED.name,
       description = EXCLUDED.description,
       price_kes = EXCLUDED.price_kes,
       duration_days = EXCLUDED.duration_days,
       monthly_message_limit = EXCLUDED.monthly_message_limit,
       sort_order = EXCLUDED.sort_order,
       active = EXCLUDED.active
     RETURNING id, name, description, price_kes, duration_days, monthly_message_limit, sort_order, active`,
    [d.id, d.name, d.description, d.priceKes, d.durationDays, d.monthlyMessageLimit, d.sortOrder, d.active]
  );

  const p = res.rows[0];
  return {
    ok: true,
    plan: {
      id: p.id,
      name: p.name,
      description: p.description || '',
      priceKes: Number(p.price_kes) || 0,
      durationDays: Number(p.duration_days) || 30,
      monthlyMessageLimit: Number(p.monthly_message_limit) || 300,
      sortOrder: Number(p.sort_order) || 0,
      active: Boolean(p.active),
    },
  };
}

export async function deleteAdminPlan(
  pool: Pool,
  planId: string
): Promise<{ ok: true; mode: 'deleted' | 'deactivated' } | { ok: false; error: string }> {
  const id = slugifyPlanId(planId);
  if (!id) return { ok: false, error: 'Invalid plan ID.' };
  if (id === 'free-starter') {
    return { ok: false, error: 'The default Free Starter plan cannot be deleted; edit its details or toggle active instead.' };
  }

  const inUse = await pool
    .query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM subscriptions WHERE plan_id = $1`, [id])
    .catch(() => ({ rows: [{ cnt: '0' }] }));
  if (Number(inUse.rows[0]?.cnt || 0) > 0) {
    await pool.query(`UPDATE plans SET active = false WHERE id = $1`, [id]);
    return { ok: true, mode: 'deactivated' };
  }
  const del = await pool.query(`DELETE FROM plans WHERE id = $1`, [id]);
  if ((del.rowCount ?? 0) === 0) {
    return { ok: false, error: 'Plan not found.' };
  }
  return { ok: true, mode: 'deleted' };
}

export async function listAdminSubscriptions(pool: Pool): Promise<AdminSubscriptionRecord[]> {
  const res = await pool.query<{
    user_id: string;
    full_name: string | null;
    name: string | null;
    phone: string | null;
    email: string | null;
    role: string;
    wa_status: string | null;
    plan_id: string | null;
    plan_name: string | null;
    price_kes: number | null;
    status: string | null;
    current_period_start: Date | null;
    current_period_end: Date | null;
    updated_at: Date | null;
  }>(
    `SELECT
       u.id::text AS user_id,
       u.full_name,
       u.name,
       u.phone,
       u.email,
       u.role,
       bc.status AS wa_status,
       s.plan_id,
       p.name AS plan_name,
       p.price_kes,
       s.status,
       s.current_period_start,
       s.current_period_end,
       s.updated_at
     FROM users u
     LEFT JOIN subscriptions s ON s.user_id = u.id
     LEFT JOIN plans p ON p.id = s.plan_id
     LEFT JOIN bot_connections bc ON bc.user_id = u.id
     ORDER BY
       CASE WHEN s.status IN ('deactivated', 'inactive', 'suspended') THEN 0 ELSE 1 END ASC,
       s.current_period_end ASC NULLS LAST,
       u.created_at DESC
     LIMIT 300`
  );

  const nowMs = Date.now();
  return res.rows.map((r) => {
    const snap = computeSubscriptionSnapshot({
      status: r.status,
      currentPeriodEnd: r.current_period_end,
      nowMs,
    });
    const planId = r.plan_id || 'free-starter';
    return {
      userId: r.user_id,
      fullName: r.full_name || r.name || r.phone || r.email || 'User',
      phone: r.phone,
      email: r.email,
      role: r.role,
      waStatus: r.wa_status,
      planId,
      planName: r.plan_name || planId,
      priceKes: Number(r.price_kes || 0),
      status: r.status || 'none',
      effectiveStatus: snap.effectiveStatus,
      daysRemaining: snap.daysRemaining,
      currentPeriodStart: r.current_period_start ? r.current_period_start.toISOString() : null,
      currentPeriodEnd: r.current_period_end ? r.current_period_end.toISOString() : null,
      updatedAt: r.updated_at ? r.updated_at.toISOString() : null,
    };
  });
}

export type SubscriptionAdminAction = 'add_days' | 'remove_days' | 'deactivate' | 'reactivate' | 'set_plan';

export async function adjustAdminSubscription(
  pool: Pool,
  body: Record<string, unknown>
): Promise<
  | {
      ok: true;
      userId: string;
      planId: string;
      status: string;
      currentPeriodEnd: string;
      daysRemaining: number;
    }
  | { ok: false; error: string; statusCode?: number }
> {
  const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
  if (!UUID_RE.test(userId)) {
    return { ok: false, error: 'Invalid userId.', statusCode: 400 };
  }

  const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
  const validActions = new Set(['add_days', 'remove_days', 'deactivate', 'reactivate', 'set_plan']);
  if (!validActions.has(action)) {
    return { ok: false, error: 'Invalid subscription action.', statusCode: 400 };
  }

  const userRes = await pool.query<{ id: string }>(`SELECT id::text AS id FROM users WHERE id = $1 LIMIT 1`, [userId]);
  if (!userRes.rows[0]) {
    return { ok: false, error: 'User not found.', statusCode: 404 };
  }

  const existingRes = await pool.query<{
    plan_id: string;
    status: string;
    current_period_end: Date | null;
  }>(
    `SELECT plan_id, status, current_period_end
     FROM subscriptions
     WHERE user_id = $1
     LIMIT 1`,
    [userId]
  );
  const existing = existingRes.rows[0];
  let nextPlanId = existing?.plan_id || 'free-starter';
  let nextStatus = existing?.status || 'active';
  let nextEnd = existing?.current_period_end ? new Date(existing.current_period_end) : new Date(Date.now() + 30 * 86_400_000);
  const nowMs = Date.now();

  if (action === 'add_days' || action === 'remove_days') {
    const rawDays = Number(body.days);
    if (!Number.isFinite(rawDays) || !Number.isInteger(rawDays) || rawDays < 1 || rawDays > 3650) {
      return { ok: false, error: 'Days must be a whole number between 1 and 3,650.', statusCode: 400 };
    }
    const delta = action === 'add_days' ? rawDays : -rawDays;
    nextEnd = calculateAdjustedPeriodEnd({
      currentPeriodEnd: existing?.current_period_end ?? null,
      daysDelta: delta,
      nowMs,
    });
    if (action === 'add_days' && nextStatus !== 'deactivated' && nextStatus !== 'inactive' && nextStatus !== 'suspended') {
      nextStatus = 'active';
    }
    if (action === 'remove_days' && nextEnd.getTime() <= nowMs && nextStatus === 'active') {
      nextStatus = 'expired';
    }
  } else if (action === 'deactivate') {
    nextStatus = 'deactivated';
    if (!existing) {
      nextEnd = new Date(nowMs);
    }
  } else if (action === 'reactivate') {
    nextStatus = 'active';
    const rawDays = body.days !== undefined && body.days !== '' && body.days !== null ? Number(body.days) : null;
    if (rawDays !== null) {
      if (!Number.isFinite(rawDays) || !Number.isInteger(rawDays) || rawDays < 1 || rawDays > 3650) {
        return { ok: false, error: 'Reactivation days must be a whole number between 1 and 3,650.', statusCode: 400 };
      }
      nextEnd = calculateAdjustedPeriodEnd({
        currentPeriodEnd: existing?.current_period_end ?? null,
        daysDelta: rawDays,
        nowMs,
      });
    } else if (!existing?.current_period_end || existing.current_period_end.getTime() <= nowMs) {
      // Expired or never existed: grant the assigned plan's default duration so reactivation takes effect immediately.
      const planRes = await pool
        .query<{ duration_days: number }>(`SELECT duration_days FROM plans WHERE id = $1 LIMIT 1`, [nextPlanId])
        .catch(() => ({ rows: [] as Array<{ duration_days: number }> }));
      const defaultDays = Math.max(1, Number(planRes.rows[0]?.duration_days || 30));
      nextEnd = new Date(nowMs + defaultDays * 86_400_000);
    }
  } else if (action === 'set_plan') {
    const requestedPlanId = typeof body.planId === 'string' ? slugifyPlanId(body.planId) : '';
    if (!requestedPlanId) {
      return { ok: false, error: 'Select a valid plan.', statusCode: 400 };
    }
    const planRes = await pool.query<{ id: string; duration_days: number }>(
      `SELECT id, duration_days FROM plans WHERE id = $1 LIMIT 1`,
      [requestedPlanId]
    );
    if (!planRes.rows[0]) {
      return { ok: false, error: 'Selected plan does not exist.', statusCode: 404 };
    }
    nextPlanId = planRes.rows[0].id;
    nextStatus = 'active';
    const usePlanDuration = body.resetDuration !== false;
    if (usePlanDuration) {
      const days = Math.max(1, Number(planRes.rows[0].duration_days || 30));
      nextEnd = new Date(nowMs + days * 86_400_000);
    }
  }

  await pool.query(
    `INSERT INTO subscriptions (user_id, plan_id, status, current_period_start, current_period_end, updated_at)
     VALUES ($1, $2, $3, NOW(), $4, NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       plan_id = EXCLUDED.plan_id,
       status = EXCLUDED.status,
       current_period_end = EXCLUDED.current_period_end,
       updated_at = NOW()`,
    [userId, nextPlanId, nextStatus, nextEnd.toISOString()]
  );

  const snap = computeSubscriptionSnapshot({
    status: nextStatus,
    currentPeriodEnd: nextEnd,
    nowMs,
  });

  return {
    ok: true,
    userId,
    planId: nextPlanId,
    status: nextStatus,
    currentPeriodEnd: nextEnd.toISOString(),
    daysRemaining: snap.daysRemaining,
  };
}
