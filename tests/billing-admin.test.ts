import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import {
  adjustAdminSubscription,
  calculateAdjustedPeriodEnd,
  computeSubscriptionSnapshot,
  deleteAdminPlan,
  slugifyPlanId,
  upsertAdminPlan,
  validateAdminPlanInput,
} from '../server/whatsapp/billing-admin.ts';

function createMockBillingPool() {
  const plans = new Map<
    string,
    {
      id: string;
      name: string;
      description: string;
      price_kes: number;
      duration_days: number;
      monthly_message_limit: number;
      sort_order: number;
      active: boolean;
    }
  >([
    [
      'free-starter',
      {
        id: 'free-starter',
        name: 'Free Starter',
        description: 'Default plan',
        price_kes: 0,
        duration_days: 365,
        monthly_message_limit: 300,
        sort_order: 1,
        active: true,
      },
    ],
    [
      'pro',
      {
        id: 'pro',
        name: 'Pro',
        description: 'Active teams',
        price_kes: 2499,
        duration_days: 30,
        monthly_message_limit: 15000,
        sort_order: 2,
        active: true,
      },
    ],
  ]);

  const users = new Set<string>(['11111111-1111-4111-8111-111111111111']);
  const subscriptions = new Map<
    string,
    { user_id: string; plan_id: string; status: string; current_period_end: Date }
  >();

  const pool = {
    async query(sql: string, params: unknown[] = []) {
      if (/INSERT INTO plans/i.test(sql)) {
        const [id, name, description, price_kes, duration_days, monthly_message_limit, sort_order, active] = params as [
          string, string, string, number, number, number, number, boolean
        ];
        const row = { id, name, description, price_kes, duration_days, monthly_message_limit, sort_order, active };
        plans.set(id, row);
        return { rows: [row], rowCount: 1 };
      }
      if (/SELECT COUNT\(\*\)::text AS cnt FROM subscriptions WHERE plan_id = \$1/i.test(sql)) {
        const pid = String(params[0]);
        let cnt = 0;
        for (const s of subscriptions.values()) if (s.plan_id === pid) cnt += 1;
        return { rows: [{ cnt: String(cnt) }], rowCount: 1 };
      }
      if (/UPDATE plans SET active = false WHERE id = \$1/i.test(sql)) {
        const p = plans.get(String(params[0]));
        if (p) p.active = false;
        return { rows: [], rowCount: p ? 1 : 0 };
      }
      if (/DELETE FROM plans WHERE id = \$1/i.test(sql)) {
        const existed = plans.delete(String(params[0]));
        return { rows: [], rowCount: existed ? 1 : 0 };
      }
      if (/SELECT id::text AS id FROM users WHERE id = \$1/i.test(sql)) {
        const uid = String(params[0]);
        return { rows: users.has(uid) ? [{ id: uid }] : [], rowCount: users.has(uid) ? 1 : 0 };
      }
      if (/SELECT plan_id, status, current_period_end[\s\S]*FROM subscriptions/i.test(sql)) {
        const s = subscriptions.get(String(params[0]));
        return { rows: s ? [s] : [], rowCount: s ? 1 : 0 };
      }
      if (/SELECT (id, )?duration_days FROM plans WHERE id = \$1/i.test(sql)) {
        const p = plans.get(String(params[0]));
        return { rows: p ? [{ id: p.id, duration_days: p.duration_days }] : [], rowCount: p ? 1 : 0 };
      }
      if (/INSERT INTO subscriptions/i.test(sql)) {
        const [user_id, plan_id, status, endIso] = params as [string, string, string, string];
        subscriptions.set(user_id, { user_id, plan_id, status, current_period_end: new Date(endIso) });
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
  } as unknown as Pool;

  return { pool, plans, subscriptions };
}

test('validateAdminPlanInput validates prices, durations, limits, and auto-slugifies IDs', () => {
  assert.equal(slugifyPlanId('VIP Gold Plan!'), 'vip-gold-plan');

  const ok = validateAdminPlanInput({
    name: 'Business Growth',
    description: 'For growing stores',
    priceKes: 1500,
    durationDays: 30,
    monthlyMessageLimit: 10000,
  });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.data.id, 'business-growth');
    assert.equal(ok.data.priceKes, 1500);
    assert.equal(ok.data.active, true);
  }

  assert.equal(
    validateAdminPlanInput({ name: 'Bad Price', priceKes: -10, durationDays: 30, monthlyMessageLimit: 100 }).ok,
    false
  );
  assert.equal(
    validateAdminPlanInput({ name: 'Bad Days', priceKes: 100, durationDays: 0, monthlyMessageLimit: 100 }).ok,
    false
  );
});

test('calculateAdjustedPeriodEnd and computeSubscriptionSnapshot handle active, expired, and deactivated states', () => {
  const nowMs = Date.parse('2027-01-01T00:00:00.000Z');
  const futureEnd = new Date(nowMs + 10 * 86_400_000);
  const pastEnd = new Date(nowMs - 5 * 86_400_000);

  // Adding 7 days to active 10d subscription => 17d
  const addedActive = calculateAdjustedPeriodEnd({ currentPeriodEnd: futureEnd, daysDelta: 7, nowMs });
  assert.equal(Math.round((addedActive.getTime() - nowMs) / 86_400_000), 17);

  // Adding 7 days to expired subscription => starts from now (7d)
  const addedExpired = calculateAdjustedPeriodEnd({ currentPeriodEnd: pastEnd, daysDelta: 7, nowMs });
  assert.equal(Math.round((addedExpired.getTime() - nowMs) / 86_400_000), 7);

  // Removing 20 days from 10d subscription => clamps to now (0d left)
  const removedClamp = calculateAdjustedPeriodEnd({ currentPeriodEnd: futureEnd, daysDelta: -20, nowMs });
  assert.equal(removedClamp.getTime(), nowMs);

  assert.equal(computeSubscriptionSnapshot({ status: 'active', currentPeriodEnd: futureEnd, nowMs }).effectiveStatus, 'active');
  assert.equal(computeSubscriptionSnapshot({ status: 'deactivated', currentPeriodEnd: futureEnd, nowMs }).effectiveStatus, 'deactivated');
  assert.equal(computeSubscriptionSnapshot({ status: 'active', currentPeriodEnd: pastEnd, nowMs }).effectiveStatus, 'expired');
  assert.equal(computeSubscriptionSnapshot({ status: null, currentPeriodEnd: null, nowMs }).effectiveStatus, 'none');
});

test('Admin plan CRUD and subscription adjust enforce rules, add/remove days, deactivate, and reactivate', async () => {
  const { pool, plans, subscriptions } = createMockBillingPool();
  const userId = '11111111-1111-4111-8111-111111111111';

  // Cannot delete free-starter
  const blockFree = await deleteAdminPlan(pool, 'free-starter');
  assert.equal(blockFree.ok, false);

  // Create and update custom plan price
  const created = await upsertAdminPlan(pool, {
    id: 'vip',
    name: 'VIP Desk',
    priceKes: 4500,
    durationDays: 30,
    monthlyMessageLimit: 50000,
  });
  assert.equal(created.ok, true);
  assert.equal(plans.get('vip')?.price_kes, 4500);

  // Assign user to VIP plan
  const assigned = await adjustAdminSubscription(pool, { userId, action: 'set_plan', planId: 'vip' });
  assert.equal(assigned.ok, true);
  if (assigned.ok) {
    assert.equal(assigned.planId, 'vip');
    assert.equal(assigned.status, 'active');
    assert.ok(assigned.daysRemaining >= 29 && assigned.daysRemaining <= 31);
  }

  // Deleting a plan in use hides it instead of deleting
  const delInUse = await deleteAdminPlan(pool, 'vip');
  assert.equal(delInUse.ok, true);
  if (delInUse.ok) assert.equal(delInUse.mode, 'deactivated');
  assert.equal(plans.get('vip')?.active, false);

  // Add 15 days
  const added = await adjustAdminSubscription(pool, { userId, action: 'add_days', days: 15 });
  assert.equal(added.ok, true);
  if (added.ok) assert.ok(added.daysRemaining >= 44 && added.daysRemaining <= 46);

  // Remove 10 days
  const removed = await adjustAdminSubscription(pool, { userId, action: 'remove_days', days: 10 });
  assert.equal(removed.ok, true);
  if (removed.ok) assert.ok(removed.daysRemaining >= 34 && removed.daysRemaining <= 36);

  // Deactivate subscription
  const deact = await adjustAdminSubscription(pool, { userId, action: 'deactivate' });
  assert.equal(deact.ok, true);
  if (deact.ok) assert.equal(deact.status, 'deactivated');
  assert.equal(subscriptions.get(userId)?.status, 'deactivated');

  // Reactivate subscription
  const react = await adjustAdminSubscription(pool, { userId, action: 'reactivate' });
  assert.equal(react.ok, true);
  if (react.ok) {
    assert.equal(react.status, 'active');
    assert.ok(react.daysRemaining >= 34);
  }

  // Reject invalid UUID
  const badUuid = await adjustAdminSubscription(pool, { userId: 'not-a-uuid', action: 'deactivate' });
  assert.equal(badUuid.ok, false);
});
