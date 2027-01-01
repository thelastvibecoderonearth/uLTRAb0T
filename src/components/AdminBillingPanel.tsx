import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Edit3,
  Loader2,
  Minus,
  Plus,
  Power,
  RefreshCw,
  Search,
  Trash2,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../lib/api';

interface AdminPlanRow {
  id: string;
  name: string;
  description: string;
  priceKes: number;
  durationDays: number;
  monthlyMessageLimit: number;
  sortOrder: number;
  active: boolean;
}

interface AdminSubscriptionRow {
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

const EMPTY_PLAN_FORM = {
  id: '',
  name: '',
  description: '',
  priceKes: '999',
  durationDays: '30',
  monthlyMessageLimit: '2500',
  sortOrder: '10',
  active: true,
};

export default function AdminBillingPanel() {
  const [plans, setPlans] = useState<AdminPlanRow[]>([]);
  const [subs, setSubs] = useState<AdminSubscriptionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  // Plan editor state
  const [editingPlanId, setEditingPlanId] = useState<string | null>(null);
  const [planForm, setPlanForm] = useState(EMPTY_PLAN_FORM);
  const [savingPlan, setSavingPlan] = useState(false);
  const [busyPlanId, setBusyPlanId] = useState<string | null>(null);
  const [confirmDeletePlanId, setConfirmDeletePlanId] = useState<string | null>(null);

  // Subscription management state
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'deactivated' | 'expired'>('all');
  const [customDays, setCustomDays] = useState<Record<string, string>>({});
  const [planDrafts, setPlanDrafts] = useState<Record<string, string>>({});
  const [busySubUserId, setBusySubUserId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        plans: AdminPlanRow[];
        subscriptions: AdminSubscriptionRow[];
      }>('/api/admin/subscriptions');
      setPlans(res.plans || []);
      setSubs(res.subscriptions || []);
      setPlanDrafts((prev) => {
        const next = { ...prev };
        for (const s of res.subscriptions || []) {
          if (!next[s.userId]) next[s.userId] = s.planId;
        }
        return next;
      });
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load plans and subscriptions.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const counts = useMemo(() => {
    let active = 0;
    let deactivated = 0;
    let expired = 0;
    for (const s of subs) {
      if (s.effectiveStatus === 'active') active += 1;
      else if (s.effectiveStatus === 'deactivated') deactivated += 1;
      else if (s.effectiveStatus === 'expired') expired += 1;
    }
    return {
      active,
      deactivated,
      expired,
      activePlans: plans.filter((p) => p.active).length,
    };
  }, [plans, subs]);

  const filteredSubs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return subs.filter((s) => {
      if (statusFilter !== 'all' && s.effectiveStatus !== statusFilter) return false;
      if (!q) return true;
      return (
        s.fullName.toLowerCase().includes(q) ||
        (s.phone || '').toLowerCase().includes(q) ||
        (s.email || '').toLowerCase().includes(q) ||
        s.planName.toLowerCase().includes(q) ||
        s.planId.toLowerCase().includes(q)
      );
    });
  }, [subs, search, statusFilter]);

  function startEditPlan(plan: AdminPlanRow) {
    setEditingPlanId(plan.id);
    setPlanForm({
      id: plan.id,
      name: plan.name,
      description: plan.description,
      priceKes: String(plan.priceKes),
      durationDays: String(plan.durationDays),
      monthlyMessageLimit: String(plan.monthlyMessageLimit),
      sortOrder: String(plan.sortOrder),
      active: plan.active,
    });
    setNotice('');
    setError('');
  }

  function resetPlanForm() {
    setEditingPlanId(null);
    setPlanForm(EMPTY_PLAN_FORM);
  }

  async function handleSavePlan(e: React.FormEvent) {
    e.preventDefault();
    setSavingPlan(true);
    setNotice('');
    setError('');
    try {
      const res = await apiFetch<{ ok: boolean; plan: AdminPlanRow; plans: AdminPlanRow[] }>('/api/admin/plans', {
        method: 'POST',
        body: JSON.stringify({
          id: editingPlanId || planForm.id.trim() || undefined,
          name: planForm.name.trim(),
          description: planForm.description.trim(),
          priceKes: Number(planForm.priceKes),
          durationDays: Number(planForm.durationDays),
          monthlyMessageLimit: Number(planForm.monthlyMessageLimit),
          sortOrder: Number(planForm.sortOrder),
          active: planForm.active,
        }),
      });
      setPlans(res.plans || []);
      setNotice(
        `${editingPlanId ? 'Updated' : 'Created'} plan "${res.plan.name}" — KES ${res.plan.priceKes.toLocaleString()} / ${res.plan.durationDays} days.`
      );
      resetPlanForm();
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save plan.');
    } finally {
      setSavingPlan(false);
    }
  }

  async function handleTogglePlanActive(plan: AdminPlanRow) {
    setBusyPlanId(plan.id);
    setNotice('');
    setError('');
    try {
      const res = await apiFetch<{ ok: boolean; plans: AdminPlanRow[] }>('/api/admin/plans', {
        method: 'POST',
        body: JSON.stringify({
          ...plan,
          active: !plan.active,
        }),
      });
      setPlans(res.plans || []);
      setNotice(`Plan "${plan.name}" is now ${!plan.active ? 'active and visible to customers' : 'hidden from checkout'}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to toggle plan status.');
    } finally {
      setBusyPlanId(null);
    }
  }

  async function handleDeletePlan(plan: AdminPlanRow) {
    setBusyPlanId(plan.id);
    setConfirmDeletePlanId(null);
    setNotice('');
    setError('');
    try {
      const res = await apiFetch<{ ok: boolean; mode: 'deleted' | 'deactivated'; plans: AdminPlanRow[] }>(
        `/api/admin/plans/${encodeURIComponent(plan.id)}`,
        { method: 'DELETE' }
      );
      setPlans(res.plans || []);
      if (editingPlanId === plan.id) resetPlanForm();
      setNotice(
        res.mode === 'deactivated'
          ? `Plan "${plan.name}" has active/past subscribers, so it was hidden instead of deleted.`
          : `Deleted plan "${plan.name}".`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete plan.');
    } finally {
      setBusyPlanId(null);
    }
  }

  async function handleAdjustSubscription(params: {
    userId: string;
    fullName: string;
    action: 'add_days' | 'remove_days' | 'deactivate' | 'reactivate' | 'set_plan';
    days?: number;
    planId?: string;
  }) {
    setBusySubUserId(params.userId);
    setNotice('');
    setError('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        planId: string;
        status: string;
        currentPeriodEnd: string;
        daysRemaining: number;
      }>('/api/admin/subscriptions/adjust', {
        method: 'POST',
        body: JSON.stringify({
          userId: params.userId,
          action: params.action,
          ...(params.days !== undefined ? { days: params.days } : {}),
          ...(params.planId !== undefined ? { planId: params.planId, resetDuration: true } : {}),
        }),
      });
      if (params.action === 'add_days') {
        setNotice(`Added ${params.days} day(s) to ${params.fullName}. Now ${res.daysRemaining} day(s) left.`);
      } else if (params.action === 'remove_days') {
        setNotice(`Removed ${params.days} day(s) from ${params.fullName}. Now ${res.daysRemaining} day(s) left.`);
      } else if (params.action === 'deactivate') {
        setNotice(`Deactivated ${params.fullName}'s subscription.`);
      } else if (params.action === 'reactivate') {
        setNotice(`Reactivated ${params.fullName}'s subscription (${res.daysRemaining} day(s) left).`);
      } else if (params.action === 'set_plan') {
        setNotice(`Assigned ${params.fullName} to plan "${res.planId}" (${res.daysRemaining} day(s) left).`);
      }
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update subscription.');
    } finally {
      setBusySubUserId(null);
    }
  }

  return (
    <section className="space-y-5">
      {/* Header + Summary KPIs */}
      <div className="surface-card flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4 sm:p-5">
        <div>
          <h2 className="font-display text-base font-semibold text-white">Plans, Prices &amp; Subscriptions</h2>
          <p className="mt-0.5 text-xs text-zinc-400">
            Changes update public pricing and M-Pesa STK Push checkout immediately. Add/remove days or deactivate/reactivate any user subscription.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadData()}
          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-white/15 px-3 text-xs text-zinc-200 hover:bg-white/5"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
      </div>

      {notice && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
          <span>{notice}</span>
        </div>
      )}
      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-red-900/50 bg-red-950/35 px-3.5 py-2.5 text-xs text-red-200">
          <XCircle className="h-4 w-4 shrink-0 text-red-400" />
          <span>{error}</span>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="surface-card rounded-2xl p-4">
          <p className="text-[11px] uppercase tracking-wider text-zinc-400">Live Plans</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-white">
            {counts.activePlans}
            <span className="ml-1.5 text-xs font-normal text-zinc-500">/ {plans.length} total</span>
          </p>
        </div>
        <div className="surface-card rounded-2xl p-4">
          <p className="text-[11px] uppercase tracking-wider text-zinc-400">Active Subscriptions</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-emerald-400">{counts.active}</p>
        </div>
        <div className="surface-card rounded-2xl p-4">
          <p className="text-[11px] uppercase tracking-wider text-zinc-400">Deactivated</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-red-400">{counts.deactivated}</p>
        </div>
        <div className="surface-card rounded-2xl p-4">
          <p className="text-[11px] uppercase tracking-wider text-zinc-400">Expired</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-amber-300">{counts.expired}</p>
        </div>
      </div>

      {/* PLAN CREATOR / EDITOR */}
      <div className="surface-card space-y-4 rounded-2xl p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-display text-sm font-semibold text-white">
            {editingPlanId ? `Edit Plan: ${editingPlanId}` : 'Create or Update Plan'}
          </h3>
          {editingPlanId && (
            <button
              type="button"
              onClick={resetPlanForm}
              className="rounded-lg border border-white/15 px-2.5 py-1 text-[11px] text-zinc-300 hover:bg-white/5"
            >
              Cancel Edit
            </button>
          )}
        </div>

        <form onSubmit={handleSavePlan} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label className="mb-1 block text-[11px] text-zinc-400">Plan Name</label>
            <input
              type="text"
              required
              placeholder="Pro Automation"
              value={planForm.name}
              onChange={(e) => setPlanForm((prev) => ({ ...prev, name: e.target.value }))}
              className="glass-input min-h-[38px] w-full rounded-xl px-3 text-xs text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-zinc-400">Plan ID (auto if blank)</label>
            <input
              type="text"
              disabled={Boolean(editingPlanId)}
              placeholder="pro-monthly"
              value={planForm.id}
              onChange={(e) => setPlanForm((prev) => ({ ...prev, id: e.target.value }))}
              className="glass-input min-h-[38px] w-full rounded-xl px-3 font-mono text-xs text-white disabled:opacity-60"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-zinc-400">Price (KES)</label>
            <input
              type="number"
              required
              min={0}
              max={1000000}
              value={planForm.priceKes}
              onChange={(e) => setPlanForm((prev) => ({ ...prev, priceKes: e.target.value }))}
              className="glass-input min-h-[38px] w-full rounded-xl px-3 font-mono text-xs text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-zinc-400">Duration (Days)</label>
            <input
              type="number"
              required
              min={1}
              max={3650}
              value={planForm.durationDays}
              onChange={(e) => setPlanForm((prev) => ({ ...prev, durationDays: e.target.value }))}
              className="glass-input min-h-[38px] w-full rounded-xl px-3 font-mono text-xs text-white"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block text-[11px] text-zinc-400">Description</label>
            <input
              type="text"
              placeholder="Short summary shown to customers"
              value={planForm.description}
              onChange={(e) => setPlanForm((prev) => ({ ...prev, description: e.target.value }))}
              className="glass-input min-h-[38px] w-full rounded-xl px-3 text-xs text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-zinc-400">Monthly Msg Limit</label>
            <input
              type="number"
              required
              min={1}
              max={10000000}
              value={planForm.monthlyMessageLimit}
              onChange={(e) => setPlanForm((prev) => ({ ...prev, monthlyMessageLimit: e.target.value }))}
              className="glass-input min-h-[38px] w-full rounded-xl px-3 font-mono text-xs text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-zinc-400">Sort Order</label>
            <input
              type="number"
              min={0}
              max={999}
              value={planForm.sortOrder}
              onChange={(e) => setPlanForm((prev) => ({ ...prev, sortOrder: e.target.value }))}
              className="glass-input min-h-[38px] w-full rounded-xl px-3 font-mono text-xs text-white"
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 sm:col-span-2 lg:col-span-4">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-zinc-300">
              <input
                type="checkbox"
                checked={planForm.active}
                onChange={(e) => setPlanForm((prev) => ({ ...prev, active: e.target.checked }))}
                className="h-4 w-4 rounded accent-emerald-500"
              />
              Visible &amp; purchasable on landing page and customer checkout
            </label>
            <button
              type="submit"
              disabled={savingPlan}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-emerald-500 px-4 text-xs font-semibold text-[#04120B] hover:bg-emerald-400 disabled:opacity-50"
            >
              {savingPlan ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              {editingPlanId ? 'Save Plan Changes' : 'Save Plan'}
            </button>
          </div>
        </form>

        {/* Plans List Table */}
        <div className="overflow-x-auto border-t border-white/10 pt-3">
          {loading ? (
            <div className="flex items-center justify-center py-6 text-xs text-zinc-400">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading plans...
            </div>
          ) : plans.length === 0 ? (
            <p className="py-4 text-center text-xs text-zinc-500">No plans configured yet.</p>
          ) : (
            <table className="w-full min-w-[680px] text-left text-xs">
              <thead className="border-b border-white/10 text-[11px] uppercase text-zinc-500">
                <tr>
                  <th className="pb-2 pr-3 font-medium">Plan</th>
                  <th className="pb-2 px-2 font-medium text-right">Price</th>
                  <th className="pb-2 px-2 font-medium text-right">Duration</th>
                  <th className="pb-2 px-2 font-medium text-right">Msg Limit</th>
                  <th className="pb-2 px-2 font-medium">Status</th>
                  <th className="pb-2 pl-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {plans.map((p) => (
                  <tr key={p.id} className="text-zinc-200">
                    <td className="py-2.5 pr-3">
                      <p className="font-semibold text-white">{p.name}</p>
                      <p className="font-mono text-[10px] text-zinc-500">
                        {p.id}
                        {p.description ? ` · ${p.description}` : ''}
                      </p>
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono tabular-nums text-emerald-300">
                      KES {p.priceKes.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono tabular-nums">{p.durationDays}d</td>
                    <td className="py-2.5 px-2 text-right font-mono tabular-nums text-zinc-400">
                      {p.monthlyMessageLimit.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-2">
                      <span
                        className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                          p.active ? 'bg-emerald-500/15 text-emerald-300' : 'bg-zinc-700/50 text-zinc-400'
                        }`}
                      >
                        {p.active ? 'Active' : 'Hidden'}
                      </span>
                    </td>
                    <td className="py-2.5 pl-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => startEditPlan(p)}
                          className="inline-flex items-center gap-1 rounded-lg border border-white/15 px-2 py-1 text-[11px] text-zinc-200 hover:bg-white/5"
                        >
                          <Edit3 className="h-3 w-3" /> Edit
                        </button>
                        <button
                          type="button"
                          disabled={busyPlanId === p.id}
                          onClick={() => void handleTogglePlanActive(p)}
                          className={`rounded-lg border px-2 py-1 text-[11px] disabled:opacity-50 ${
                            p.active
                              ? 'border-amber-500/40 text-amber-300 hover:bg-amber-500/10'
                              : 'border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10'
                          }`}
                        >
                          {p.active ? 'Hide' : 'Show'}
                        </button>
                        {p.id !== 'free-starter' &&
                          (confirmDeletePlanId === p.id ? (
                            <button
                              type="button"
                              disabled={busyPlanId === p.id}
                              onClick={() => void handleDeletePlan(p)}
                              className="rounded-lg bg-red-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-red-500"
                            >
                              Confirm
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={busyPlanId === p.id}
                              onClick={() => setConfirmDeletePlanId(p.id)}
                              className="rounded-lg border border-red-900/60 p-1 text-red-400 hover:bg-red-950/40"
                              title="Delete plan"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          ))}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* USER SUBSCRIPTIONS MANAGER */}
      <div className="surface-card space-y-3 rounded-2xl p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-display text-sm font-semibold text-white">User Subscriptions</h3>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-zinc-500" />
              <input
                type="text"
                placeholder="Search name, phone, plan..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="glass-input min-h-[34px] w-56 rounded-xl pl-8 pr-3 text-xs text-white"
              />
            </div>
            {(['all', 'active', 'deactivated', 'expired'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setStatusFilter(f)}
                className={`rounded-lg border px-2.5 py-1 text-[11px] capitalize transition-colors ${
                  statusFilter === f
                    ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                    : 'border-white/10 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {f}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          {filteredSubs.length === 0 ? (
            <p className="py-6 text-center text-xs text-zinc-500">No matching subscriptions found.</p>
          ) : (
            <table className="w-full min-w-[900px] text-left text-xs">
              <thead className="border-b border-white/10 text-[11px] uppercase text-zinc-500">
                <tr>
                  <th className="pb-2 pr-3 font-medium">Account</th>
                  <th className="pb-2 px-2 font-medium">Status</th>
                  <th className="pb-2 px-2 font-medium">Plan</th>
                  <th className="pb-2 px-2 font-medium text-right">Time Left</th>
                  <th className="pb-2 px-3 font-medium">Add / Remove Days</th>
                  <th className="pb-2 pl-3 font-medium text-right">Toggle Access</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {filteredSubs.map((s) => {
                  const busy = busySubUserId === s.userId;
                  const draftDays = Number(customDays[s.userId] || '');
                  const validCustomDays = Number.isInteger(draftDays) && draftDays >= 1 && draftDays <= 3650;
                  const isDeactivated = s.effectiveStatus === 'deactivated';
                  return (
                    <tr key={s.userId} className="text-zinc-200">
                      <td className="py-2.5 pr-3">
                        <p className="font-semibold text-white">{s.fullName}</p>
                        <p className="font-mono text-[10px] text-zinc-500">
                          {s.phone || s.email || s.userId.slice(0, 8)}
                        </p>
                      </td>
                      <td className="py-2.5 px-2">
                        <span
                          className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium capitalize ${
                            s.effectiveStatus === 'active'
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : s.effectiveStatus === 'deactivated'
                                ? 'bg-red-500/15 text-red-300'
                                : s.effectiveStatus === 'expired'
                                  ? 'bg-amber-500/15 text-amber-300'
                                  : 'bg-zinc-700/40 text-zinc-400'
                          }`}
                        >
                          {s.effectiveStatus}
                        </span>
                      </td>
                      <td className="py-2.5 px-2">
                        <div className="inline-flex items-center gap-1.5">
                          <select
                            value={planDrafts[s.userId] || s.planId}
                            onChange={(e) => setPlanDrafts((prev) => ({ ...prev, [s.userId]: e.target.value }))}
                            className="rounded-lg border border-white/15 bg-[#0D121A] px-2 py-1 text-[11px] text-white focus:border-emerald-500/50 focus:outline-none"
                          >
                            {plans.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name} (KES {p.priceKes})
                              </option>
                            ))}
                          </select>
                          {(planDrafts[s.userId] || s.planId) !== s.planId && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                void handleAdjustSubscription({
                                  userId: s.userId,
                                  fullName: s.fullName,
                                  action: 'set_plan',
                                  planId: planDrafts[s.userId] || s.planId,
                                })
                              }
                              className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2 py-1 text-[10px] font-semibold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-50"
                            >
                              Apply
                            </button>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                        <p className={s.daysRemaining > 0 && s.effectiveStatus === 'active' ? 'text-white' : 'text-zinc-500'}>
                          {s.daysRemaining}d
                        </p>
                        {s.currentPeriodEnd && (
                          <p className="text-[10px] text-zinc-500">
                            {new Date(s.currentPeriodEnd).toLocaleDateString()}
                          </p>
                        )}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="flex flex-wrap items-center gap-1">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void handleAdjustSubscription({
                                userId: s.userId,
                                fullName: s.fullName,
                                action: 'add_days',
                                days: 7,
                              })
                            }
                            className="rounded-md border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-1 font-mono text-[10px] text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                          >
                            +7d
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void handleAdjustSubscription({
                                userId: s.userId,
                                fullName: s.fullName,
                                action: 'add_days',
                                days: 30,
                              })
                            }
                            className="rounded-md border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-1 font-mono text-[10px] text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                          >
                            +30d
                          </button>
                          <button
                            type="button"
                            disabled={busy || s.daysRemaining === 0}
                            onClick={() =>
                              void handleAdjustSubscription({
                                userId: s.userId,
                                fullName: s.fullName,
                                action: 'remove_days',
                                days: 7,
                              })
                            }
                            className="rounded-md border border-red-900/60 bg-red-950/30 px-1.5 py-1 font-mono text-[10px] text-red-300 hover:bg-red-950/50 disabled:opacity-40"
                          >
                            -7d
                          </button>
                          <input
                            type="number"
                            min={1}
                            max={3650}
                            placeholder="Days"
                            value={customDays[s.userId] ?? ''}
                            onChange={(e) => setCustomDays((prev) => ({ ...prev, [s.userId]: e.target.value }))}
                            className="w-14 rounded-md border border-white/15 bg-[#0D121A] px-1.5 py-1 text-right font-mono text-[10px] text-white focus:border-emerald-500/50 focus:outline-none"
                          />
                          <button
                            type="button"
                            disabled={busy || !validCustomDays}
                            title="Add custom days"
                            onClick={() =>
                              void handleAdjustSubscription({
                                userId: s.userId,
                                fullName: s.fullName,
                                action: 'add_days',
                                days: draftDays,
                              })
                            }
                            className="rounded-md border border-emerald-500/35 p-1 text-emerald-300 hover:bg-emerald-500/15 disabled:opacity-40"
                          >
                            <Plus className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            disabled={busy || !validCustomDays || s.daysRemaining === 0}
                            title="Remove custom days"
                            onClick={() =>
                              void handleAdjustSubscription({
                                userId: s.userId,
                                fullName: s.fullName,
                                action: 'remove_days',
                                days: draftDays,
                              })
                            }
                            className="rounded-md border border-red-900/60 p-1 text-red-300 hover:bg-red-950/40 disabled:opacity-40"
                          >
                            <Minus className="h-3 w-3" />
                          </button>
                        </div>
                      </td>
                      <td className="py-2.5 pl-3 text-right">
                        {isDeactivated || s.effectiveStatus === 'expired' ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void handleAdjustSubscription({
                                userId: s.userId,
                                fullName: s.fullName,
                                action: 'reactivate',
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-50"
                          >
                            <Power className="h-3 w-3" /> Reactivate
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void handleAdjustSubscription({
                                userId: s.userId,
                                fullName: s.fullName,
                                action: 'deactivate',
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-red-900/60 bg-red-950/35 px-2.5 py-1 text-[11px] font-semibold text-red-300 hover:bg-red-950/60 disabled:opacity-50"
                          >
                            <Power className="h-3 w-3" /> Deactivate
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </section>
  );
}
