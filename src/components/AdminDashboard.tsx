import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  Code2,
  Cpu,
  Download,
  FileText,
  KeyRound,
  LayoutDashboard,
  Loader2,
  LogOut,
  Plus,
  RefreshCw,
  ScrollText,
  Search,
  Server,
  ShieldCheck,
  Smartphone,
  ToggleRight,
  Trash2,
  Users,
} from 'lucide-react';
import { apiFetch, getAuthToken } from '../lib/api';
import { AdminWorkspaceSkeleton } from './LoadingSkeletons';
import TextSizeControl from './TextSizeControl';
import WorkerIntelligenceCenter from './WorkerIntelligenceCenter';
import EmbedHtmlCard from './EmbedHtmlCard';

type AdminTab = 'overview' | 'users' | 'fleet' | 'ai_pool' | 'features' | 'memory' | 'worker_intel' | 'embed' | 'logs';

interface AdminOverviewData {
  ok: boolean;
  database: string;
  databaseError?: string | null;
  uptimeSec: number;
  version: string;
  role: string;
  stats: {
    totalUsers: number;
    activeSessions: number;
    connectedSessions: number;
    totalKeys: number;
    activeKeys: number;
    aiRequests24h: number;
    cacheHits24h: number;
    estimatedCost24hUsd: number;
  };
  stateStages: Record<string, boolean>;
  lease: {
    held: boolean;
    ownerId: string | null;
    fencingToken: number;
    expiresAtIso: string | null;
  };
}

interface AdminUserRow {
  id: string;
  fullName: string;
  phone: string | null;
  email: string | null;
  role: string;
  status: string;
  waStatus: string | null;
  createdAt: string;
}

interface FleetSessionRow {
  sessionId: string;
  userId: string;
  userName: string;
  phoneNumber: string | null;
  dbStatus: string;
  liveConnected: boolean;
  connecting: boolean;
  lastError: string | null;
  lastConnectedAt: string | null;
}

interface OpenRouterKeyRow {
  id: string;
  label: string;
  maskedKey: string;
  enabled: boolean;
  status: string;
  poolTier: string;
  dailyUsed: number | null;
  dailyLimit: number | null;
  dailyRemaining: number | null;
  lastError: string | null;
}

interface ModelRow {
  modelId: string;
  displayName: string;
  isFreeVariant: boolean;
  freeVerified: boolean;
  adminEnabled: boolean;
  status: string;
  lastLatencyMs: number | null;
  successCount: number;
  failCount: number;
}

interface AiControlConfig {
  freeOnlyMode: boolean;
  allowPaidFallback: boolean;
  textOnlyMode: boolean;
  singleModelLock: boolean;
  autoSelectEnabled: boolean;
  responseCacheEnabled: boolean;
  globalDailyRequestCap: number;
  maxOutputTokensDefault: number;
  preferredModelId: string | null;
  fallbackOrder: string[];
}

interface MemoryPdfRow {
  id: string;
  title: string;
  contactName: string | null;
  remoteJid: string;
  factsCount: number;
  byteSize: number;
  lastConsolidatedAt: string;
}

interface ActivityEntry {
  at: string;
  category: string;
  summary: string;
  detail?: string;
  ok: boolean;
  status?: number;
  durationMs?: number;
}

const ADMIN_NAV: Array<{ key: AdminTab; label: string; icon: React.ReactNode }> = [
  { key: 'overview', label: 'Overview', icon: <LayoutDashboard className="h-4 w-4" /> },
  { key: 'users', label: 'Users', icon: <Users className="h-4 w-4" /> },
  { key: 'fleet', label: 'WhatsApp Fleet', icon: <Smartphone className="h-4 w-4" /> },
  { key: 'ai_pool', label: 'AI Pool & Credits', icon: <KeyRound className="h-4 w-4" /> },
  { key: 'features', label: 'Feature Flags', icon: <ToggleRight className="h-4 w-4" /> },
  { key: 'memory', label: 'Memory PDFs', icon: <FileText className="h-4 w-4" /> },
  { key: 'worker_intel', label: 'Worker Intel', icon: <Server className="h-4 w-4" /> },
  { key: 'embed', label: 'Embed HTML', icon: <Code2 className="h-4 w-4" /> },
  { key: 'logs', label: 'Activity Logs', icon: <ScrollText className="h-4 w-4" /> },
];

const STAGE_ITEMS = [
  ['workerProcessOnline', 'Process Online'],
  ['databaseConnected', 'PostgreSQL DB'],
  ['workerLeaseAcquired', 'Leader Lease'],
  ['whatsappSessionInitialized', 'Session Init'],
  ['whatsappAuthenticated', 'Authenticated'],
  ['whatsappConnected', 'Socket Live'],
  ['messageProcessingOperational', 'Pipeline Ready'],
] as const;

export default function AdminDashboard({
  onBackToClient,
  onLogout,
}: {
  onBackToClient: () => void;
  onLogout: () => Promise<void>;
}) {
  const [tab, setTab] = useState<AdminTab>('overview');
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const [overview, setOverview] = useState<AdminOverviewData | null>(null);
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [userSearch, setUserSearch] = useState('');
  const [fleet, setFleet] = useState<FleetSessionRow[]>([]);
  const [keys, setKeys] = useState<OpenRouterKeyRow[]>([]);
  const [models, setModels] = useState<ModelRow[]>([]);
  const [aiControl, setAiControl] = useState<AiControlConfig>({
    freeOnlyMode: true,
    allowPaidFallback: false,
    textOnlyMode: true,
    singleModelLock: false,
    autoSelectEnabled: true,
    responseCacheEnabled: true,
    globalDailyRequestCap: 1500,
    maxOutputTokensDefault: 360,
    preferredModelId: null,
    fallbackOrder: [],
  });
  const [importKeysText, setImportKeysText] = useState('');
  const [busyAi, setBusyAi] = useState(false);
  const [modelSearch, setModelSearch] = useState('');
  const [modelFreeOnly, setModelFreeOnly] = useState(true);
  const [busyModelId, setBusyModelId] = useState<string | null>(null);
  const [modelTestResults, setModelTestResults] = useState<
    Record<string, { ok: boolean; latencyMs?: number | null; detail: string }>
  >({});
  const [flags, setFlags] = useState<Record<string, boolean>>({});
  const [memoryPdfs, setMemoryPdfs] = useState<MemoryPdfRow[]>([]);
  const [logs, setLogs] = useState<ActivityEntry[]>([]);
  const [pingingFleet, setPingingFleet] = useState(false);
  const [confirmDeleteKeyId, setConfirmDeleteKeyId] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    try {
      const data = await apiFetch<AdminOverviewData>('/api/admin/overview');
      setOverview(data);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load admin overview.');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadTabData = useCallback(async (activeTab: AdminTab) => {
    try {
      if (activeTab === 'overview') await loadOverview();
      if (activeTab === 'users') {
        const res = await apiFetch<{ users: AdminUserRow[] }>('/api/admin/users');
        setUsers(res.users || []);
      }
      if (activeTab === 'fleet') {
        const res = await apiFetch<{ sessions: FleetSessionRow[] }>('/api/admin/fleet');
        setFleet(res.sessions || []);
      }
      if (activeTab === 'ai_pool') {
        const res = await apiFetch<{
          keys: OpenRouterKeyRow[];
          models: ModelRow[];
          control: AiControlConfig;
        }>('/api/admin/ai-pool');
        setKeys(res.keys || []);
        setModels(res.models || []);
        if (res.control) {
          setAiControl((prev) => ({
            ...prev,
            ...res.control,
            fallbackOrder: Array.isArray(res.control.fallbackOrder)
              ? res.control.fallbackOrder
              : prev.fallbackOrder,
          }));
        }
      }
      if (activeTab === 'features') {
        const res = await apiFetch<{ flags: Record<string, boolean> }>('/api/admin/features');
        setFlags(res.flags || {});
      }
      if (activeTab === 'memory') {
        const res = await apiFetch<{ pdfs: MemoryPdfRow[] }>('/api/admin/memory-pdfs');
        setMemoryPdfs(res.pdfs || []);
      }
      if (activeTab === 'logs') {
        const res = await apiFetch<{ entries: ActivityEntry[] }>('/api/admin/logs');
        setLogs(res.entries || []);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load admin section.');
    }
  }, [loadOverview]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (tab !== 'worker_intel') {
      void loadTabData(tab);
    }
  }, [tab, loadTabData]);

  async function handlePingFleet() {
    setPingingFleet(true);
    setNotice('');
    try {
      const res = await apiFetch<{ alive?: number; total?: number; message?: string }>('/api/admin/fleet/ping', {
        method: 'POST',
      });
      setNotice(res.message || `Pinged fleet (${res.alive ?? 0}/${res.total ?? 0} sockets responsive).`);
      if (tab === 'fleet') await loadTabData('fleet');
      else await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ping fleet failed.');
    } finally {
      setPingingFleet(false);
    }
  }

  async function handleToggleUserStatus(row: AdminUserRow) {
    const nextStatus = row.status === 'active' ? 'suspended' : 'active';
    await apiFetch(`/api/admin/users/${encodeURIComponent(row.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: nextStatus }),
    });
    setUsers((prev) => prev.map((u) => (u.id === row.id ? { ...u, status: nextStatus } : u)));
    setNotice(`Updated ${row.fullName} to ${nextStatus}.`);
  }

  async function handleSessionAction(sessionId: string, action: 'reconnect' | 'disconnect') {
    setNotice('');
    await apiFetch('/api/admin/fleet/action', {
      method: 'POST',
      body: JSON.stringify({ sessionId, action }),
    });
    setNotice(`Session ${action} triggered.`);
    await loadTabData('fleet');
  }

  async function handleSaveAiControl() {
    setBusyAi(true);
    setNotice('');
    try {
      await apiFetch('/api/admin/ai-pool/control', {
        method: 'POST',
        body: JSON.stringify(aiControl),
      });
      setNotice('AI credit protection & text-only routing saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save AI settings.');
    } finally {
      setBusyAi(false);
    }
  }

  async function handleImportKeys(e: React.FormEvent) {
    e.preventDefault();
    if (!importKeysText.trim()) return;
    setBusyAi(true);
    setNotice('');
    try {
      const res = await apiFetch<{ imported?: number; tested?: number; message?: string }>(
        '/api/admin/ai-pool/import',
        {
          method: 'POST',
          body: JSON.stringify({ rawKeys: importKeysText }),
        }
      );
      setImportKeysText('');
      setNotice(res.message || `Imported ${res.imported ?? 0} OpenRouter key(s).`);
      await loadTabData('ai_pool');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Key import failed.');
    } finally {
      setBusyAi(false);
    }
  }

  async function handleTestAllKeys() {
    setBusyAi(true);
    setNotice('');
    setError('');
    try {
      const res = await apiFetch<{
        tested?: number;
        active?: number;
        testedCount?: number;
        activeCount?: number;
        exhaustedCount?: number;
        invalidCount?: number;
      }>('/api/admin/ai-pool/test-all', {
        method: 'POST',
      });
      const tested = res.testedCount ?? res.tested ?? 0;
      const active = res.activeCount ?? res.active ?? 0;
      setNotice(`Tested ${tested} key(s) — ${active} active.`);
      await loadTabData('ai_pool');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Key quota check failed.');
    } finally {
      setBusyAi(false);
    }
  }

  async function handleTestLiveReply() {
    setBusyAi(true);
    setNotice('');
    setError('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        reply?: string | null;
        modelId?: string | null;
        latencyMs?: number;
        error?: string | null;
        attempts?: Array<{ model: string; ok: boolean; latencyMs: number; error?: string }>;
      }>('/api/admin/ai-pool/test-reply', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      if (res.ok && res.reply) {
        setNotice(`Live AI OK (${res.modelId || 'free'} · ${res.latencyMs ?? 0}ms): "${res.reply.slice(0, 120)}"`);
      } else {
        const detail = (res.attempts || [])
          .slice(0, 3)
          .map((a) => `${a.model}: ${a.error || 'failed'}`)
          .join(' | ');
        setError(detail || res.error || 'Live AI test returned no reply.');
      }
      await loadTabData('ai_pool');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Live AI test failed.');
    } finally {
      setBusyAi(false);
    }
  }

  async function handleDeleteKey(id: string) {
    await apiFetch(`/api/admin/ai-pool/keys/${encodeURIComponent(id)}`, { method: 'DELETE' });
    setConfirmDeleteKeyId(null);
    setKeys((prev) => prev.filter((k) => k.id !== id));
    setNotice('API key removed from pool.');
  }

  async function handleToggleModelEnabled(model: ModelRow) {
    setBusyModelId(model.modelId);
    setError('');
    setNotice('');
    try {
      const nextEnabled = !model.adminEnabled;
      const res = await apiFetch<{ ok: boolean; model?: ModelRow }>('/api/admin/ai-pool/model-config', {
        method: 'POST',
        body: JSON.stringify({ modelId: model.modelId, adminEnabled: nextEnabled }),
      });
      setModels((prev) =>
        prev.map((m) =>
          m.modelId === model.modelId
            ? res.model || { ...m, adminEnabled: nextEnabled, status: nextEnabled ? 'AVAILABLE' : 'DISABLED_BY_ADMIN' }
            : m
        )
      );
      setNotice(`${model.modelId} ${nextEnabled ? 'enabled' : 'disabled'} for platform routing.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update model.');
    } finally {
      setBusyModelId(null);
    }
  }

  async function handleTestSingleModel(model: ModelRow) {
    setBusyModelId(model.modelId);
    setError('');
    setNotice('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        probe?: {
          ok?: boolean;
          status?: string;
          latencyMs?: number | null;
          errorMessage?: string | null;
          sampleOutput?: string | null;
        };
      }>('/api/admin/ai-pool/test-model', {
        method: 'POST',
        body: JSON.stringify({ modelId: model.modelId }),
      });
      const probe = res.probe;
      const ok = Boolean(res.ok && probe?.ok !== false);
      const detail = ok
        ? (probe?.sampleOutput || 'Healthy reply verified').slice(0, 90)
        : (probe?.errorMessage || probe?.status || 'Probe failed').slice(0, 120);
      setModelTestResults((prev) => ({
        ...prev,
        [model.modelId]: { ok, latencyMs: probe?.latencyMs ?? null, detail },
      }));
      if (ok) {
        setNotice(`Model OK: ${model.modelId}${probe?.latencyMs ? ` (${probe.latencyMs}ms)` : ''} — ${detail}`);
      } else {
        setError(`Model failed: ${model.modelId} — ${detail}`);
      }
      await loadTabData('ai_pool');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Model test failed.';
      setModelTestResults((prev) => ({
        ...prev,
        [model.modelId]: { ok: false, detail: msg },
      }));
      setError(msg);
    } finally {
      setBusyModelId(null);
    }
  }

  async function handleToggleTopModel(modelId: string) {
    const currentTop = (aiControl.fallbackOrder || []).slice(0, 4);
    const exists = currentTop.some((id) => id.toLowerCase() === modelId.toLowerCase());
    let nextTop: string[];
    if (exists) {
      nextTop = currentTop.filter((id) => id.toLowerCase() !== modelId.toLowerCase());
    } else {
      if (currentTop.length >= 4) {
        setError('You can select up to 4 active models in the rotation lineup. Remove one first.');
        return;
      }
      nextTop = [...currentTop, modelId];
    }
    const nextFallback = [
      ...nextTop,
      ...(aiControl.fallbackOrder || []).filter(
        (id) => !nextTop.some((t) => t.toLowerCase() === id.toLowerCase())
      ),
    ];
    const nextControl = {
      ...aiControl,
      fallbackOrder: nextFallback,
      preferredModelId: nextTop[0] || aiControl.preferredModelId,
    };
    setAiControl(nextControl);
    setBusyAi(true);
    setError('');
    setNotice('');
    try {
      await apiFetch('/api/admin/ai-pool/control', {
        method: 'POST',
        body: JSON.stringify(nextControl),
      });
      setNotice(`Active user AI lineup updated (${nextTop.length}/4 models). Traffic rotates across them automatically.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save active model lineup.');
    } finally {
      setBusyAi(false);
    }
  }

  async function handleToggleFlag(key: string) {
    const next = { ...flags, [key]: !flags[key] };
    setFlags(next);
    await apiFetch('/api/admin/features', {
      method: 'POST',
      body: JSON.stringify({ flags: { [key]: next[key] } }),
    }).catch(() => {});
  }

  async function handleDownloadPdf(pdf: MemoryPdfRow) {
    const token = getAuthToken();
    const res = await fetch(`/api/whatsapp/memory/${encodeURIComponent(pdf.id)}/pdf`, {
      credentials: 'include',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(pdf.title || 'memory').replace(/[^a-z0-9_-]+/gi, '_')}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  if (loading) return <AdminWorkspaceSkeleton />;

  const filteredUsers = users.filter((u) => {
    const q = userSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      u.fullName.toLowerCase().includes(q) ||
      (u.phone || '').toLowerCase().includes(q) ||
      (u.email || '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="min-h-screen bg-[#080B10] text-[#F1F5F9]">
      <header className="sticky-chrome pt-safe sticky top-0 z-30 border-x-0 border-t-0">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-3 px-3.5 sm:h-16 sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <img src="/icon.svg" alt="Ultimate Bot" className="h-8 w-8 rounded-lg" />
            <div className="min-w-0">
              <p className="truncate font-display text-sm font-semibold text-white sm:text-base">
                Ultimate Bot Admin
              </p>
              <p className="hidden font-mono text-[10px] text-[#34D399] sm:block">
                Railway Worker · Text-Only Free AI
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <TextSizeControl compact />
            <button
              type="button"
              onClick={onBackToClient}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-white/15 bg-[#0D121A] px-3 text-xs font-medium text-zinc-200 hover:border-[#10B981]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Customer View</span>
            </button>
            <button
              type="button"
              onClick={() => void onLogout()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-red-900/50 bg-red-950/30 px-3 text-xs font-medium text-red-300"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Sign Out</span>
            </button>
          </div>
        </div>

        <div className="no-scrollbar mx-auto flex max-w-7xl gap-1.5 overflow-x-auto border-t border-white/5 px-3.5 py-2 sm:px-6">
          {ADMIN_NAV.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => {
                setTab(item.key);
                setError('');
                setNotice('');
              }}
              className={`inline-flex min-h-[38px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-xs font-medium transition-colors ${
                tab === item.key
                  ? 'bg-[#10B981] font-semibold text-[#04120B]'
                  : 'border border-white/10 bg-[#0D121A] text-zinc-300 hover:text-white'
              }`}
            >
              {item.icon}
              {item.label}
            </button>
          ))}
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-5 p-3.5 sm:p-6">
        {overview?.database === 'quota_exceeded' && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-950/30 px-4 py-3 text-xs text-amber-200">
            <strong>Neon PostgreSQL Quota Exceeded (code 53000):</strong> The Railway server is staying online safely without retry spam. Upgrade your Neon plan, wait for quota reset, or update <code>DATABASE_URL</code> in Railway environment variables.
          </div>
        )}

        {notice && (
          <p className="rounded-xl border border-[#10B981]/35 bg-[#10B981]/10 px-4 py-2.5 text-xs text-[#34D399]">
            {notice}
          </p>
        )}
        {error && (
          <p className="rounded-xl border border-red-900/60 bg-red-950/35 px-4 py-2.5 text-xs text-red-300">
            {error}
          </p>
        )}

        {/* OVERVIEW */}
        {tab === 'overview' && overview && (
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <div className="surface-card rounded-2xl p-4">
                <span className="text-[11px] text-zinc-400">Registered Users</span>
                <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-white">
                  {overview.stats.totalUsers}
                </p>
              </div>
              <div className="surface-card rounded-2xl p-4">
                <span className="text-[11px] text-zinc-400">WhatsApp Live</span>
                <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#34D399]">
                  {overview.stats.connectedSessions}
                  <span className="text-sm text-zinc-500"> / {overview.stats.activeSessions}</span>
                </p>
              </div>
              <div className="surface-card rounded-2xl p-4">
                <span className="text-[11px] text-zinc-400">OpenRouter Keys</span>
                <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#38BDF8]">
                  {overview.stats.activeKeys}
                  <span className="text-sm text-zinc-500"> / {overview.stats.totalKeys}</span>
                </p>
              </div>
              <div className="surface-card rounded-2xl p-4">
                <span className="text-[11px] text-zinc-400">AI Calls (24h)</span>
                <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-white">
                  {overview.stats.aiRequests24h}
                </p>
                <p className="font-mono text-[10px] text-[#34D399]">
                  {overview.stats.cacheHits24h} cache hits · ${overview.stats.estimatedCost24hUsd.toFixed(4)}
                </p>
              </div>
            </div>

            {overview.stats.activeKeys === 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/35 bg-amber-500/10 p-4">
                <div className="flex items-start gap-3">
                  <KeyRound className="mt-0.5 h-5 w-5 shrink-0 text-amber-300" />
                  <div>
                    <p className="text-sm font-semibold text-amber-100">
                      AI replies paused — no active OpenRouter API key
                    </p>
                    <p className="mt-0.5 text-xs text-amber-200/80">
                      Add one or more free OpenRouter API keys in AI Pool to turn on live text-only WhatsApp and Playground responses.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setTab('ai_pool')}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-amber-400 px-3.5 text-xs font-semibold text-[#161004] transition-colors hover:bg-amber-300"
                >
                  Open AI Pool
                </button>
              </div>
            )}

            <section className="surface-card rounded-2xl p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3">
                <div>
                  <h2 className="flex items-center gap-2 font-display text-sm font-semibold text-white">
                    <ShieldCheck className="h-4 w-4 text-[#34D399]" /> 7-Stage Worker Readiness
                  </h2>
                  <p className="font-mono text-[11px] text-zinc-400">
                    v{overview.version} · Role: {overview.role} · Uptime {overview.uptimeSec}s
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setTab('embed')}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[#10B981]/35 bg-[#10B981]/10 px-3 text-xs font-medium text-[#34D399] hover:bg-[#10B981]/20"
                  >
                    <Code2 className="h-3.5 w-3.5" /> Embed HTML
                  </button>
                  <button
                    type="button"
                    disabled={pingingFleet}
                    onClick={() => void handlePingFleet()}
                    className="neon-glow-btn inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#10B981] px-3.5 text-xs font-semibold text-[#04120B] disabled:opacity-50"
                  >
                    <Activity className="h-3.5 w-3.5" /> {pingingFleet ? 'Pinging...' : 'Ping Fleet'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void loadOverview()}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-white/15 px-3 text-xs text-zinc-200"
                  >
                    <RefreshCw className="h-3.5 w-3.5" /> Refresh
                  </button>
                </div>
              </div>

              <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-7">
                {STAGE_ITEMS.map(([key, label]) => {
                  const ok = Boolean(overview.stateStages?.[key]);
                  return (
                    <div
                      key={key}
                      className={`rounded-xl border p-3 text-xs ${
                        ok ? 'border-[#10B981]/35 bg-[#10B981]/10' : 'border-white/10 bg-[#0D121A]'
                      }`}
                    >
                      <span className={`block font-mono text-[10px] font-semibold uppercase ${ok ? 'text-[#34D399]' : 'text-zinc-500'}`}>
                        {ok ? 'OK' : 'Pending'}
                      </span>
                      <p className="mt-1 font-medium text-white">{label}</p>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="surface-card rounded-2xl p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
                <div>
                  <h2 className="font-display text-sm font-semibold text-white">Single-Service Hosting</h2>
                  <p className="text-xs text-zinc-400">
                    One repository, one <code className="font-mono text-zinc-300">package.json</code>, one Railway deployment.
                  </p>
                </div>
                <a
                  href="/worker-admin"
                  className="inline-flex min-h-[34px] items-center rounded-xl border border-white/15 px-3 text-[11px] font-medium text-zinc-200 transition-colors hover:border-[#10B981]/60 hover:text-white"
                >
                  Open PIN Console
                </a>
              </div>
              <div className="mt-3.5 grid gap-2.5 sm:grid-cols-3">
                <div className="surface-inset rounded-xl p-3">
                  <p className="font-mono text-[10px] uppercase text-zinc-500">Required Env Vars</p>
                  <p className="mt-1 font-mono text-xs font-medium text-[#34D399]">DATABASE_URL, ADMIN_PIN</p>
                  <p className="mt-0.5 text-[11px] text-zinc-400">All other secrets auto-generate in PostgreSQL.</p>
                </div>
                <div className="surface-inset rounded-xl p-3">
                  <p className="font-mono text-[10px] uppercase text-zinc-500">Health &amp; Start</p>
                  <p className="mt-1 font-mono text-xs font-medium text-white">GET /healthz · PORT 3000</p>
                  <p className="mt-0.5 text-[11px] text-zinc-400">Serves SPA, API, WebSockets &amp; Baileys together.</p>
                </div>
                <div className="surface-inset rounded-xl p-3">
                  <p className="font-mono text-[10px] uppercase text-zinc-500">Build Pipeline</p>
                  <p className="mt-1 font-mono text-xs font-medium text-white">Dockerfile (Node 22)</p>
                  <p className="mt-0.5 text-[11px] text-zinc-400">Free text-only OpenRouter guard enabled.</p>
                </div>
              </div>
            </section>
          </div>
        )}

        {/* USERS */}
        {tab === 'users' && (
          <section className="surface-card space-y-4 rounded-2xl p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-display text-base font-semibold text-white">Users ({filteredUsers.length})</h2>
              <div className="relative w-full sm:w-64">
                <Search className="absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                <input
                  placeholder="Search users..."
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  className="glass-input min-h-[40px] w-full rounded-xl pr-3 pl-9 text-xs text-white"
                />
              </div>
            </div>
            <div className="overflow-x-auto rounded-xl border border-white/10 bg-[#0D121A]">
              {filteredUsers.length === 0 ? (
                <p className="py-10 text-center text-xs text-zinc-500">No users found.</p>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-white/10 text-[11px] text-zinc-400">
                    <tr>
                      <th className="px-3 py-2.5">User</th>
                      <th className="px-3 py-2.5">Phone / Email</th>
                      <th className="px-3 py-2.5">Role</th>
                      <th className="px-3 py-2.5">WhatsApp</th>
                      <th className="px-3 py-2.5">Status</th>
                      <th className="px-3 py-2.5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.06]">
                    {filteredUsers.map((u) => (
                      <tr key={u.id}>
                        <td className="px-3 py-2.5 font-medium text-white">{u.fullName}</td>
                        <td className="px-3 py-2.5 font-mono text-zinc-300">{u.phone || u.email || '—'}</td>
                        <td className="px-3 py-2.5 uppercase text-[#38BDF8]">{u.role}</td>
                        <td className="px-3 py-2.5 text-zinc-400">{u.waStatus || 'unlinked'}</td>
                        <td className={`px-3 py-2.5 font-mono uppercase ${u.status === 'active' ? 'text-[#34D399]' : 'text-amber-300'}`}>
                          {u.status}
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => void handleToggleUserStatus(u)}
                            className="rounded-lg border border-white/15 px-2.5 py-1 text-[11px] text-zinc-200 hover:border-[#10B981]"
                          >
                            {u.status === 'active' ? 'Suspend' : 'Activate'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </section>
        )}

        {/* FLEET */}
        {tab === 'fleet' && (
          <section className="surface-card space-y-4 rounded-2xl p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-base font-semibold text-white">Active WhatsApp Fleet ({fleet.length})</h2>
              <button
                type="button"
                onClick={() => void handlePingFleet()}
                className="neon-glow-btn min-h-[38px] rounded-xl bg-[#10B981] px-3.5 text-xs font-semibold text-[#04120B]"
              >
                Ping All Sockets
              </button>
            </div>
            <div className="overflow-x-auto rounded-xl border border-white/10 bg-[#0D121A]">
              {fleet.length === 0 ? (
                <p className="py-10 text-center text-xs text-zinc-500">No WhatsApp sessions registered yet.</p>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-white/10 text-[11px] text-zinc-400">
                    <tr>
                      <th className="px-3 py-2.5">Account</th>
                      <th className="px-3 py-2.5">Phone</th>
                      <th className="px-3 py-2.5">DB Status</th>
                      <th className="px-3 py-2.5">Live Socket</th>
                      <th className="px-3 py-2.5 text-right">Control</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.06]">
                    {fleet.map((s) => (
                      <tr key={s.sessionId}>
                        <td className="px-3 py-2.5 font-medium text-white">{s.userName}</td>
                        <td className="px-3 py-2.5 font-mono text-zinc-300">{s.phoneNumber || '—'}</td>
                        <td className="px-3 py-2.5 font-mono text-zinc-300">{s.dbStatus}</td>
                        <td className={`px-3 py-2.5 font-mono font-semibold ${s.liveConnected ? 'text-[#34D399]' : 'text-amber-300'}`}>
                          {s.liveConnected ? 'LIVE' : s.connecting ? 'CONNECTING' : 'OFFLINE'}
                        </td>
                        <td className="px-3 py-2.5 text-right space-x-2">
                          <button
                            type="button"
                            onClick={() => void handleSessionAction(s.sessionId, 'reconnect')}
                            className="rounded-lg border border-[#10B981]/40 px-2.5 py-1 text-[11px] text-[#34D399]"
                          >
                            Reconnect
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleSessionAction(s.sessionId, 'disconnect')}
                            className="rounded-lg border border-red-900/60 px-2.5 py-1 text-[11px] text-red-300"
                          >
                            Stop
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </section>
        )}

        {/* AI POOL */}
        {tab === 'ai_pool' && (
          <div className="space-y-5">
            <section className="surface-card-accent space-y-4 rounded-2xl p-4 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-2 font-display text-base font-semibold text-white">
                    <Cpu className="h-4 w-4 text-[#34D399]" /> Text-Only Credit Guard &amp; Model Control
                  </h2>
                  <p className="text-xs text-zinc-300">
                    Locks the platform to verified $0 free text models so AI credits are never wasted.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busyAi}
                    onClick={() => void handleTestLiveReply()}
                    className="min-h-[38px] rounded-xl border border-[#10B981]/45 bg-[#10B981]/10 px-3 text-xs font-semibold text-[#34D399] disabled:opacity-50"
                  >
                    Test Live Reply
                  </button>
                  <button
                    type="button"
                    disabled={busyAi}
                    onClick={() => void handleTestAllKeys()}
                    className="min-h-[38px] rounded-xl border border-white/15 bg-[#0D121A] px-3 text-xs font-semibold text-white disabled:opacity-50"
                  >
                    Recheck All Keys
                  </button>
                  <button
                    type="button"
                    disabled={busyAi}
                    onClick={() => void handleSaveAiControl()}
                    className="neon-glow-btn min-h-[38px] rounded-xl bg-[#10B981] px-4 text-xs font-semibold text-[#04120B] disabled:opacity-50"
                  >
                    Save AI Policy
                  </button>
                </div>
              </div>

              <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3 text-xs">
                {(
                  [
                    ['freeOnlyMode', 'Free-Only Mode ($0 verified)'],
                    ['textOnlyMode', 'Strict Text-Only Mode'],
                    ['responseCacheEnabled', 'Safe Response Caching'],
                    ['autoSelectEnabled', 'Auto-Select Best Free Model'],
                    ['singleModelLock', 'Lock Single Model'],
                    ['allowPaidFallback', 'Allow Paid Fallback'],
                  ] as const
                ).map(([k, label]) => (
                  <label
                    key={k}
                    className="flex min-h-[42px] cursor-pointer items-center justify-between rounded-xl border border-white/10 bg-[#0D121A] px-3"
                  >
                    <span>{label}</span>
                    <input
                      type="checkbox"
                      checked={Boolean(aiControl[k])}
                      onChange={(e) => setAiControl({ ...aiControl, [k]: e.target.checked })}
                      className="h-4 w-4 accent-[#10B981]"
                    />
                  </label>
                ))}
              </div>

              <div className="grid gap-3 sm:grid-cols-3 text-xs">
                <div>
                  <label className="mb-1 block text-zinc-400">Preferred Single Model</label>
                  <input
                    placeholder="e.g. nvidia/nemotron-3.5-lightning:free"
                    value={aiControl.preferredModelId || ''}
                    onChange={(e) => setAiControl({ ...aiControl, preferredModelId: e.target.value || null })}
                    className="glass-input min-h-[40px] w-full rounded-xl px-3 font-mono text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-zinc-400">Daily Global Request Cap</label>
                  <input
                    type="number"
                    value={aiControl.globalDailyRequestCap}
                    onChange={(e) =>
                      setAiControl({ ...aiControl, globalDailyRequestCap: Number(e.target.value) || 500 })
                    }
                    className="glass-input min-h-[40px] w-full rounded-xl px-3 font-mono text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-zinc-400">Max Output Tokens</label>
                  <input
                    type="number"
                    value={aiControl.maxOutputTokensDefault}
                    onChange={(e) =>
                      setAiControl({ ...aiControl, maxOutputTokensDefault: Number(e.target.value) || 400 })
                    }
                    className="glass-input min-h-[40px] w-full rounded-xl px-3 font-mono text-white"
                  />
                </div>
              </div>
            </section>

            <section className="surface-card space-y-4 rounded-2xl p-4 sm:p-5">
              <h3 className="font-display text-sm font-semibold text-white">OpenRouter Key Pool ({keys.length})</h3>
              <form onSubmit={handleImportKeys} className="flex flex-col gap-2 sm:flex-row">
                <textarea
                  rows={2}
                  placeholder="Paste sk-or-v1-... keys (one per line). Stored encrypted in PostgreSQL."
                  value={importKeysText}
                  onChange={(e) => setImportKeysText(e.target.value)}
                  className="glass-input flex-1 rounded-xl p-2.5 font-mono text-xs text-white"
                />
                <button
                  type="submit"
                  disabled={busyAi}
                  className="neon-glow-btn inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[#10B981] px-4 text-xs font-semibold text-[#04120B]"
                >
                  <Plus className="h-4 w-4" /> Import &amp; Test
                </button>
              </form>

              <div className="overflow-x-auto rounded-xl border border-white/10 bg-[#0D121A]">
                {keys.length === 0 ? (
                  <p className="py-8 text-center text-xs text-zinc-500">No OpenRouter keys in pool yet.</p>
                ) : (
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-white/10 text-[11px] text-zinc-400">
                      <tr>
                        <th className="px-3 py-2.5">Label</th>
                        <th className="px-3 py-2.5">Masked Key</th>
                        <th className="px-3 py-2.5">Tier</th>
                        <th className="px-3 py-2.5">Status</th>
                        <th className="px-3 py-2.5">Daily Remaining</th>
                        <th className="px-3 py-2.5 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.06]">
                      {keys.map((k) => (
                        <tr key={k.id}>
                          <td className="px-3 py-2.5 font-medium text-white">{k.label}</td>
                          <td className="px-3 py-2.5 font-mono text-zinc-400">{k.maskedKey}</td>
                          <td className="px-3 py-2.5 font-mono text-[10px] text-[#38BDF8]">{k.poolTier}</td>
                          <td className={`px-3 py-2.5 font-mono text-[11px] ${k.status === 'ACTIVE' ? 'text-[#34D399]' : 'text-amber-300'}`}>
                            {k.status}
                          </td>
                          <td className="px-3 py-2.5 font-mono tabular-nums text-zinc-300">
                            {k.dailyRemaining != null ? k.dailyRemaining : '—'}
                          </td>
                          <td className="px-3 py-2.5 text-right">
                            {confirmDeleteKeyId === k.id ? (
                              <span className="inline-flex gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteKey(k.id)}
                                  className="rounded bg-red-600 px-2 py-1 text-[10px] font-semibold text-white"
                                >
                                  Confirm
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteKeyId(null)}
                                  className="rounded border border-white/15 px-2 py-1 text-[10px] text-zinc-300"
                                >
                                  Cancel
                                </button>
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteKeyId(k.id)}
                                className="inline-flex items-center gap-1 rounded-lg border border-red-900/50 px-2 py-1 text-[11px] text-red-300"
                              >
                                <Trash2 className="h-3 w-3" /> Delete
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </section>

            {models.length > 0 && (() => {
              const topFour = (aiControl.fallbackOrder || []).slice(0, 4);
              const q = modelSearch.trim().toLowerCase();
              const visibleModels = models.filter((m) => {
                if (modelFreeOnly && !m.freeVerified && !m.isFreeVariant) return false;
                if (!q) return true;
                return m.modelId.toLowerCase().includes(q) || (m.displayName || '').toLowerCase().includes(q);
              });

              return (
                <section className="surface-card space-y-4 rounded-2xl p-4 sm:p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h3 className="font-display text-sm font-semibold text-white">
                        Active User AI Lineup ({topFour.length}/4 models)
                      </h3>
                      <p className="mt-0.5 text-xs text-zinc-400">
                        Pick up to 4 healthy models to share user traffic evenly and stay resilient for everyone, with automatic failover.
                      </p>
                    </div>
                  </div>

                  {topFour.length > 0 ? (
                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                      {topFour.map((id, idx) => (
                        <div
                          key={id}
                          className="flex items-center justify-between gap-2 rounded-xl border border-[#10B981]/35 bg-[#10B981]/10 px-3 py-2 text-[11px]"
                        >
                          <div className="min-w-0">
                            <span className="font-mono font-semibold text-[#34D399]">#{idx + 1}</span>
                            <p className="truncate font-mono text-white" title={id}>{id}</p>
                          </div>
                          <button
                            type="button"
                            disabled={busyAi}
                            onClick={() => void handleToggleTopModel(id)}
                            className="shrink-0 rounded-lg border border-white/15 px-2 py-0.5 text-[10px] text-zinc-200 hover:border-red-500/60 hover:text-red-300"
                          >
                            Remove
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="rounded-xl border border-white/10 bg-[#0D121A] px-3 py-2.5 text-xs text-zinc-400">
                      No lineup pinned yet — click <strong>Use (#1–4)</strong> below to pick up to 4 models.
                    </p>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <h3 className="font-display text-sm font-semibold text-white">
                      Model Registry ({visibleModels.length})
                    </h3>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        placeholder="Filter models..."
                        value={modelSearch}
                        onChange={(e) => setModelSearch(e.target.value)}
                        className="glass-input min-h-[34px] w-44 rounded-lg px-2.5 font-mono text-xs text-white"
                      />
                      <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-white/10 bg-[#0D121A] px-2.5 py-1.5 text-[11px] text-zinc-300">
                        <input
                          type="checkbox"
                          checked={modelFreeOnly}
                          onChange={(e) => setModelFreeOnly(e.target.checked)}
                          className="h-3.5 w-3.5 accent-[#10B981]"
                        />
                        Free only
                      </label>
                    </div>
                  </div>

                  <div className="max-h-96 overflow-auto rounded-xl border border-white/10 bg-[#0D121A]">
                    <table className="w-full text-left text-xs">
                      <thead className="sticky top-0 z-10 border-b border-white/10 bg-[#0D121A] text-[11px] text-zinc-400">
                        <tr>
                          <th className="px-3 py-2">Model ID</th>
                          <th className="px-3 py-2">Free</th>
                          <th className="px-3 py-2">Status</th>
                          <th className="px-3 py-2 text-right">Latency</th>
                          <th className="px-3 py-2 text-right">OK / Fail</th>
                          <th className="px-3 py-2 text-right">Controls</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/[0.06]">
                        {visibleModels.slice(0, 60).map((m) => {
                          const topIdx = topFour.findIndex((id) => id.toLowerCase() === m.modelId.toLowerCase());
                          const isTop = topIdx !== -1;
                          const isBusy = busyModelId === m.modelId;
                          const testRes = modelTestResults[m.modelId];

                          return (
                            <tr key={m.modelId} className={!m.adminEnabled ? 'opacity-60' : undefined}>
                              <td className="px-3 py-2">
                                <div className="font-mono text-white">{m.modelId}</div>
                                {testRes && (
                                  <div
                                    className={`mt-0.5 text-[10px] ${
                                      testRes.ok ? 'text-[#34D399]' : 'text-red-300'
                                    }`}
                                  >
                                    {testRes.ok ? 'TEST OK' : 'TEST FAIL'}
                                    {testRes.latencyMs ? ` · ${testRes.latencyMs}ms` : ''} — {testRes.detail}
                                  </div>
                                )}
                              </td>
                              <td className="px-3 py-2 font-mono text-[#34D399]">
                                {m.freeVerified ? '$0' : m.isFreeVariant ? 'Free*' : 'Paid'}
                              </td>
                              <td className="px-3 py-2 font-mono text-[11px] text-zinc-300">
                                {m.adminEnabled ? m.status : 'DISABLED'}
                              </td>
                              <td className="px-3 py-2 text-right font-mono tabular-nums text-zinc-400">
                                {m.lastLatencyMs ? `${m.lastLatencyMs}ms` : '—'}
                              </td>
                              <td className="px-3 py-2 text-right font-mono tabular-nums text-zinc-300">
                                {m.successCount} / {m.failCount}
                              </td>
                              <td className="px-3 py-2 text-right">
                                <div className="inline-flex flex-wrap justify-end gap-1.5">
                                  <button
                                    type="button"
                                    disabled={busyAi || (!isTop && topFour.length >= 4)}
                                    onClick={() => void handleToggleTopModel(m.modelId)}
                                    className={`rounded-lg px-2 py-1 text-[10px] font-semibold transition-colors disabled:opacity-40 ${
                                      isTop
                                        ? 'bg-[#10B981] text-[#04120B]'
                                        : 'border border-[#10B981]/40 text-[#34D399] hover:bg-[#10B981]/15'
                                    }`}
                                  >
                                    {isTop ? `In Top 4 (#${topIdx + 1})` : 'Use (#1–4)'}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleToggleModelEnabled(m)}
                                    className={`rounded-lg border px-2 py-1 text-[10px] font-medium disabled:opacity-40 ${
                                      m.adminEnabled
                                        ? 'border-white/15 text-zinc-200 hover:border-amber-400/60 hover:text-amber-200'
                                        : 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                                    }`}
                                  >
                                    {m.adminEnabled ? 'Disable' : 'Enable'}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleTestSingleModel(m)}
                                    className="rounded-lg border border-[#38BDF8]/40 px-2 py-1 text-[10px] font-medium text-[#38BDF8] hover:bg-[#38BDF8]/10 disabled:opacity-40"
                                  >
                                    {isBusy ? 'Testing…' : 'Test'}
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>
              );
            })()}
          </div>
        )}

        {/* FEATURE FLAGS */}
        {tab === 'features' && (
          <section className="surface-card space-y-4 rounded-2xl p-4 sm:p-5">
            <h2 className="font-display text-base font-semibold text-white">Global Feature Switches</h2>
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {Object.entries(flags).length === 0 ? (
                <p className="py-6 text-xs text-zinc-500">Feature flags unavailable while database is offline.</p>
              ) : (
                Object.entries(flags).map(([k, val]) => (
                  <label
                    key={k}
                    className="flex min-h-[44px] cursor-pointer items-center justify-between rounded-xl border border-white/10 bg-[#0D121A] px-3.5 text-xs"
                  >
                    <span className="font-mono text-zinc-200">{k}</span>
                    <input
                      type="checkbox"
                      checked={Boolean(val)}
                      onChange={() => void handleToggleFlag(k)}
                      className="h-4 w-4 accent-[#10B981]"
                    />
                  </label>
                ))
              )}
            </div>
          </section>
        )}

        {/* MEMORY PDFs */}
        {tab === 'memory' && (
          <section className="surface-card space-y-4 rounded-2xl p-4 sm:p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-base font-semibold text-white">System AI Memory PDFs ({memoryPdfs.length})</h2>
              <button
                type="button"
                onClick={async () => {
                  const res = await apiFetch<{ message?: string }>('/api/admin/memory-pdfs/consolidate', {
                    method: 'POST',
                  });
                  setNotice(res.message || 'Idle memory PDF compilation completed.');
                  await loadTabData('memory');
                }}
                className="neon-glow-btn min-h-[38px] rounded-xl bg-[#10B981] px-3.5 text-xs font-semibold text-[#04120B]"
              >
                Run Idle Compile
              </button>
            </div>
            {memoryPdfs.length === 0 ? (
              <p className="py-8 text-center text-xs text-zinc-500">No memory PDFs generated yet.</p>
            ) : (
              <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                {memoryPdfs.map((pdf) => (
                  <div key={pdf.id} className="rounded-xl border border-white/10 bg-[#0D121A] p-3.5 text-xs">
                    <p className="truncate font-semibold text-white">{pdf.title}</p>
                    <p className="mt-0.5 truncate text-[11px] text-zinc-400">{pdf.contactName || pdf.remoteJid}</p>
                    <p className="mt-1.5 font-mono text-[10px] text-zinc-500">{pdf.factsCount} facts · {pdf.byteSize} B</p>
                    <button
                      type="button"
                      onClick={() => void handleDownloadPdf(pdf)}
                      className="mt-2.5 inline-flex min-h-[34px] w-full items-center justify-center gap-1 rounded-lg border border-white/15 text-zinc-200 hover:border-[#10B981]"
                    >
                      <Download className="h-3.5 w-3.5" /> Download PDF
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* WORKER INTELLIGENCE CENTER */}
        {tab === 'worker_intel' && (
          <WorkerIntelligenceCenter
            pingingFleet={pingingFleet}
            onPingFleet={handlePingFleet}
          />
        )}

        {/* EMBED HTML IFRAME GENERATOR */}
        {tab === 'embed' && <EmbedHtmlCard />}

        {/* ACTIVITY LOGS */}
        {tab === 'logs' && (
          <section className="surface-card space-y-3 rounded-2xl p-4 sm:p-5">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-semibold text-white">Worker Activity Logs</h2>
              <button
                type="button"
                onClick={() => void loadTabData('logs')}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-white/15 px-3 text-xs text-zinc-200"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Refresh
              </button>
            </div>
            <div className="max-h-[480px] space-y-1.5 overflow-y-auto">
              {logs.length === 0 ? (
                <p className="py-8 text-center text-xs text-zinc-500">No recent worker events recorded.</p>
              ) : (
                logs.map((entry, idx) => (
                  <div
                    key={`${entry.at}-${idx}`}
                    className={`rounded-xl border px-3 py-2 text-xs ${
                      entry.ok ? 'border-white/10 bg-[#0D121A]' : 'border-red-900/50 bg-red-950/25'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-white">{entry.summary}</span>
                      <span className="font-mono text-[10px] tabular-nums text-zinc-500">
                        {entry.category} · {new Date(entry.at).toLocaleTimeString()}
                      </span>
                    </div>
                    {entry.detail && <p className="mt-0.5 text-[11px] text-zinc-400">{entry.detail}</p>}
                  </div>
                ))
              )}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
