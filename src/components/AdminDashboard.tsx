import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  Code2,
  Cpu,
  CreditCard,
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
import AdminBillingPanel from './AdminBillingPanel';

type AdminTab = 'overview' | 'monitoring' | 'users' | 'fleet' | 'ai_pool' | 'plans' | 'lipwa' | 'features' | 'memory' | 'worker_intel' | 'embed' | 'logs';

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

interface LipwaConfigState {
  configured: boolean;
  enabled: boolean;
  email: string;
  channelId: string;
  hasPassword: boolean;
  baseUrl: string;
  originUrl: string;
  updatedAt: string | null;
}

interface DirectProviderRow {
  provider: 'gemini' | 'grok';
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

interface AiPaceConfigState {
  enabled: boolean;
  minCooldownMs: number;
  maxRepliesPerMinute: number;
  maxRepliesPerHour: number;
  maxConsecutiveReplies: number;
  pauseMinutes: number;
  duplicateWindowMs: number;
  stopOnClosers: boolean;
}

const ADMIN_NAV: Array<{ key: AdminTab; label: string; icon: React.ReactNode }> = [
  { key: 'overview', label: 'Overview', icon: <LayoutDashboard className="h-4 w-4" /> },
  { key: 'monitoring', label: 'Monitoring', icon: <Activity className="h-4 w-4" /> },
  { key: 'users', label: 'Users', icon: <Users className="h-4 w-4" /> },
  { key: 'fleet', label: 'WhatsApp Fleet', icon: <Smartphone className="h-4 w-4" /> },
  { key: 'ai_pool', label: 'AI Pool & Credits', icon: <KeyRound className="h-4 w-4" /> },
  { key: 'plans', label: 'Plans & Subs', icon: <CreditCard className="h-4 w-4" /> },
  { key: 'lipwa', label: 'Lipwa M-Pesa', icon: <CreditCard className="h-4 w-4" /> },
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
  const [lipwaCfg, setLipwaCfg] = useState<LipwaConfigState>({
    configured: false,
    enabled: false,
    email: '',
    channelId: '',
    hasPassword: false,
    baseUrl: 'https://pay.lipwa.app',
    originUrl: 'https://account.lipwa.app',
    updatedAt: null,
  });
  const [lipwaPasswordInput, setLipwaPasswordInput] = useState('');
  const [busyLipwa, setBusyLipwa] = useState(false);
  const [lipwaTestMsg, setLipwaTestMsg] = useState<{ ok: boolean; message: string } | null>(null);

  const [directProviders, setDirectProviders] = useState<DirectProviderRow[]>([]);
  const [directKeyInputs, setDirectKeyInputs] = useState<Record<string, string>>({ gemini: '', grok: '' });
  const [directModelInputs, setDirectModelInputs] = useState<Record<string, string>>({});
  const [busyDirect, setBusyDirect] = useState<string | null>(null);
  const [directTestMsg, setDirectTestMsg] = useState<Record<string, { ok: boolean; detail: string }>>({});

  const [aiPace, setAiPace] = useState<AiPaceConfigState>({
    enabled: true,
    minCooldownMs: 3500,
    maxRepliesPerMinute: 6,
    maxRepliesPerHour: 35,
    maxConsecutiveReplies: 10,
    pauseMinutes: 10,
    duplicateWindowMs: 45000,
    stopOnClosers: true,
  });
  const [busyPace, setBusyPace] = useState(false);

  const [monitoring, setMonitoring] = useState<{
    capturedAt: string;
    worker: {
      connectedAccounts: number;
      disconnectedAccounts: number;
      reconnectingAccounts: number;
      totalSockets: number;
      desiredAccounts: number;
      inFlightAiReplies: number;
      activeAiRequests: number;
      maxConcurrentAccounts: number;
      scheduler: {
        maxGlobalConcurrency: number;
        maxPerAccountConcurrency: number;
        activeGlobal: number;
        pendingTasks: number;
        queuedAccounts: number;
        completedCount: number;
        failedCount: number;
        droppedCount: number;
      };
    };
    accounts: { total: number; connected: number; reconnecting: number; disconnected: number };
    ai24h: {
      totalRequests: number;
      failedRequests: number;
      cachedRequests: number;
      promptTokens: number;
      completionTokens: number;
      totalTokens: number;
      estimatedCostUsd: number;
      avgLatencyMs: number;
    };
    modelDistribution: Array<{
      modelId: string;
      requests: number;
      failed: number;
      promptTokens: number;
      completionTokens: number;
      totalTokens: number;
      estimatedCostUsd: number;
      avgLatencyMs: number;
    }>;
    accountUsage: Array<{
      userId: string;
      fullName: string;
      waStatus: string;
      dailyAiLimit: number | null;
      welcomeSentAt: string | null;
      requests24h: number;
      failed24h: number;
      tokens24h: number;
      costUsd24h: number;
    }>;
  } | null>(null);
  const [limitDrafts, setLimitDrafts] = useState<Record<string, string>>({});
  const [savingLimitUserId, setSavingLimitUserId] = useState<string | null>(null);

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
      if (activeTab === 'monitoring') {
        const res = await apiFetch<{
          ok: boolean;
          capturedAt: string;
          worker: NonNullable<typeof monitoring>['worker'];
          accounts: NonNullable<typeof monitoring>['accounts'];
          ai24h: NonNullable<typeof monitoring>['ai24h'];
          modelDistribution: NonNullable<typeof monitoring>['modelDistribution'];
          accountUsage: NonNullable<typeof monitoring>['accountUsage'];
        }>('/api/admin/monitoring');
        setMonitoring({
          capturedAt: res.capturedAt,
          worker: res.worker,
          accounts: res.accounts,
          ai24h: res.ai24h,
          modelDistribution: res.modelDistribution || [],
          accountUsage: res.accountUsage || [],
        });
        setLimitDrafts((prev) => {
          const next = { ...prev };
          for (const row of res.accountUsage || []) {
            next[row.userId] = row.dailyAiLimit ? String(row.dailyAiLimit) : '';
          }
          return next;
        });
      }
      if (activeTab === 'users') {
        const res = await apiFetch<{ users: AdminUserRow[] }>('/api/admin/users');
        setUsers(res.users || []);
      }
      if (activeTab === 'fleet') {
        const res = await apiFetch<{ sessions: FleetSessionRow[] }>('/api/admin/fleet');
        setFleet(res.sessions || []);
      }
      if (activeTab === 'ai_pool') {
        const [res, directRes, paceRes] = await Promise.all([
          apiFetch<{
            keys: OpenRouterKeyRow[];
            models: ModelRow[];
            control: AiControlConfig;
          }>('/api/admin/ai-pool'),
          apiFetch<{ providers: DirectProviderRow[] }>('/api/admin/direct-providers').catch(() => ({ providers: [] })),
          apiFetch<{ config: AiPaceConfigState }>('/api/admin/ai-pace').catch(() => ({ config: null })),
        ]);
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
        if (Array.isArray(directRes.providers)) {
          setDirectProviders(directRes.providers);
          setDirectModelInputs((prev) => {
            const next = { ...prev };
            for (const p of directRes.providers) {
              if (!next[p.provider]) next[p.provider] = p.defaultModel;
            }
            return next;
          });
        }
        if (paceRes.config) setAiPace(paceRes.config);
      }
      if (activeTab === 'lipwa') {
        const res = await apiFetch<{ config: LipwaConfigState }>('/api/admin/lipwa');
        if (res.config) setLipwaCfg(res.config);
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

  async function handleSaveLipwa(e: React.FormEvent) {
    e.preventDefault();
    setBusyLipwa(true);
    setError('');
    setNotice('');
    setLipwaTestMsg(null);
    try {
      const res = await apiFetch<{ config: LipwaConfigState }>('/api/admin/lipwa', {
        method: 'POST',
        body: JSON.stringify({
          enabled: lipwaCfg.enabled,
          email: lipwaCfg.email,
          channelId: lipwaCfg.channelId,
          ...(lipwaPasswordInput.trim() ? { password: lipwaPasswordInput.trim() } : {}),
        }),
      });
      setLipwaCfg(res.config);
      setLipwaPasswordInput('');
      setNotice('Lipwa M-Pesa settings saved securely (password encrypted).');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save Lipwa settings.');
    } finally {
      setBusyLipwa(false);
    }
  }

  async function handleTestLipwa() {
    setBusyLipwa(true);
    setLipwaTestMsg(null);
    setError('');
    setNotice('');
    try {
      const res = await apiFetch<{ ok: boolean; message: string }>('/api/admin/lipwa/test', { method: 'POST' });
      setLipwaTestMsg(res);
      if (res.ok) setNotice(res.message);
      else setError(res.message);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Lipwa connection test failed.';
      setLipwaTestMsg({ ok: false, message: msg });
      setError(msg);
    } finally {
      setBusyLipwa(false);
    }
  }

  async function handleSaveDirectProvider(row: DirectProviderRow, nextEnabled?: boolean) {
    setBusyDirect(row.provider);
    setError('');
    setNotice('');
    try {
      const apiKey = (directKeyInputs[row.provider] || '').trim();
      const res = await apiFetch<{ provider: DirectProviderRow }>('/api/admin/direct-providers', {
        method: 'POST',
        body: JSON.stringify({
          provider: row.provider,
          ...(apiKey ? { apiKey } : {}),
          defaultModel: directModelInputs[row.provider] || row.defaultModel,
          enabled: nextEnabled !== undefined ? nextEnabled : row.enabled,
        }),
      });
      setDirectProviders((prev) => prev.map((p) => (p.provider === row.provider ? res.provider : p)));
      setDirectKeyInputs((prev) => ({ ...prev, [row.provider]: '' }));
      setNotice(`${row.label} settings saved securely.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed saving ${row.label}.`);
    } finally {
      setBusyDirect(null);
    }
  }

  async function handleTestDirectProvider(row: DirectProviderRow) {
    setBusyDirect(row.provider);
    setError('');
    setNotice('');
    try {
      const res = await apiFetch<{ ok: boolean; latencyMs: number; model: string; sampleOutput?: string; error?: string }>(
        '/api/admin/direct-providers/test',
        { method: 'POST', body: JSON.stringify({ provider: row.provider }) }
      );
      const detail = res.ok
        ? `OK (${res.latencyMs}ms · ${res.model}): "${res.sampleOutput || 'OK'}"`
        : res.error || 'Probe failed';
      setDirectTestMsg((prev) => ({ ...prev, [row.provider]: { ok: res.ok, detail } }));
      if (res.ok) setNotice(`${row.label} verified — ${detail}`);
      else setError(`${row.label} failed — ${detail}`);
      await loadTabData('ai_pool');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Test failed';
      setDirectTestMsg((prev) => ({ ...prev, [row.provider]: { ok: false, detail: msg } }));
      setError(msg);
    } finally {
      setBusyDirect(null);
    }
  }

  async function handleDeleteDirectProvider(row: DirectProviderRow) {
    setBusyDirect(row.provider);
    setError('');
    setNotice('');
    try {
      await apiFetch(`/api/admin/direct-providers/${encodeURIComponent(row.provider)}`, { method: 'DELETE' });
      setNotice(`${row.label} key removed.`);
      setDirectTestMsg((prev) => {
        const next = { ...prev };
        delete next[row.provider];
        return next;
      });
      await loadTabData('ai_pool');
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed removing ${row.label}.`);
    } finally {
      setBusyDirect(null);
    }
  }

  async function handleSaveAiPace() {
    setBusyPace(true);
    setError('');
    setNotice('');
    try {
      const res = await apiFetch<{ config: AiPaceConfigState }>('/api/admin/ai-pace', {
        method: 'POST',
        body: JSON.stringify(aiPace),
      });
      if (res.config) setAiPace(res.config);
      setNotice('Per-text rate limiting & smart stop-texting rules saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save pacing rules.');
    } finally {
      setBusyPace(false);
    }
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

            {/* DIRECT GEMINI & GROK API KEYS */}
            <section className="surface-card space-y-4 rounded-2xl p-4 sm:p-5">
              <div>
                <h3 className="font-display text-sm font-semibold text-white">Direct AI Provider Keys (Gemini &amp; Grok)</h3>
                <p className="mt-0.5 text-xs text-zinc-400">
                  Keys are stored encrypted in PostgreSQL and never exposed to browsers. Used automatically as direct fallback if OpenRouter fails.
                </p>
              </div>
              <div className="grid gap-3 md:grid-cols-2">
                {directProviders.map((prov) => {
                  const testMsg = directTestMsg[prov.provider];
                  const isBusy = busyDirect === prov.provider;
                  return (
                    <div key={prov.provider} className="rounded-xl border border-white/10 bg-[#0D121A] p-4 space-y-3 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="font-display text-sm font-semibold text-white">{prov.label}</p>
                          <p className="font-mono text-[11px] text-zinc-400">
                            {prov.maskedKey ? `${prov.maskedKey} (${prov.source})` : 'No key saved'}
                          </p>
                        </div>
                        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-white/10 px-2.5 py-1 text-[11px]">
                          <input
                            type="checkbox"
                            checked={prov.enabled}
                            disabled={isBusy}
                            onChange={(e) => void handleSaveDirectProvider(prov, e.target.checked)}
                            className="h-3.5 w-3.5 accent-[#10B981]"
                          />
                          Enabled
                        </label>
                      </div>
                      <div className="space-y-2">
                        <input
                          type="password"
                          autoComplete="off"
                          placeholder={prov.configured ? 'Leave blank to keep saved key' : `Paste ${prov.label} key`}
                          value={directKeyInputs[prov.provider] || ''}
                          onChange={(e) => setDirectKeyInputs((prev) => ({ ...prev, [prov.provider]: e.target.value }))}
                          className="glass-input min-h-[38px] w-full rounded-xl px-3 font-mono text-white"
                        />
                        <input
                          type="text"
                          list={`models-${prov.provider}`}
                          placeholder="Default model"
                          value={directModelInputs[prov.provider] ?? prov.defaultModel}
                          onChange={(e) => setDirectModelInputs((prev) => ({ ...prev, [prov.provider]: e.target.value }))}
                          className="glass-input min-h-[38px] w-full rounded-xl px-3 font-mono text-white"
                        />
                        <datalist id={`models-${prov.provider}`}>
                          {prov.recommendedModels.map((m) => (
                            <option key={m} value={m} />
                          ))}
                        </datalist>
                      </div>
                      {testMsg && (
                        <p className={`rounded-lg border px-2.5 py-1.5 text-[11px] ${testMsg.ok ? 'border-[#10B981]/35 bg-[#10B981]/10 text-[#34D399]' : 'border-red-900/50 bg-red-950/30 text-red-300'}`}>
                          {testMsg.detail}
                        </p>
                      )}
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleSaveDirectProvider(prov)}
                          className="neon-glow-btn min-h-[34px] rounded-lg bg-[#10B981] px-3 text-[11px] font-semibold text-[#04120B] disabled:opacity-50"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          disabled={isBusy || !prov.configured}
                          onClick={() => void handleTestDirectProvider(prov)}
                          className="min-h-[34px] rounded-lg border border-[#38BDF8]/40 px-3 text-[11px] font-medium text-[#38BDF8] disabled:opacity-40"
                        >
                          Test Live
                        </button>
                        {prov.source === 'database' && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDeleteDirectProvider(prov)}
                            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-red-900/50 px-3 text-[11px] text-red-300 disabled:opacity-40"
                          >
                            <Trash2 className="h-3 w-3" /> Delete
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* PER-TEXT RATE LIMITING & SMART STOP-TEXTING */}
            <section className="surface-card space-y-4 rounded-2xl p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="font-display text-sm font-semibold text-white">Rate Limiting &amp; Smart Stop-Texting</h3>
                  <p className="mt-0.5 text-xs text-zinc-400">
                    Throttles rapid spam bursts, pauses on natural closers (ok, sawa, thanks, 👍), honors stop requests (24h mute), and breaks endless AI loops.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busyPace}
                  onClick={() => void handleSaveAiPace()}
                  className="neon-glow-btn min-h-[36px] rounded-xl bg-[#10B981] px-4 text-xs font-semibold text-[#04120B] disabled:opacity-50"
                >
                  {busyPace ? 'Saving…' : 'Save Pacing'}
                </button>
              </div>
              <div className="grid gap-2.5 sm:grid-cols-2 text-xs">
                <label className="flex min-h-[42px] cursor-pointer items-center justify-between rounded-xl border border-white/10 bg-[#0D121A] px-3">
                  <span>Enable Per-Chat Rate Limiting</span>
                  <input
                    type="checkbox"
                    checked={aiPace.enabled}
                    onChange={(e) => setAiPace({ ...aiPace, enabled: e.target.checked })}
                    className="h-4 w-4 accent-[#10B981]"
                  />
                </label>
                <label className="flex min-h-[42px] cursor-pointer items-center justify-between rounded-xl border border-white/10 bg-[#0D121A] px-3">
                  <span>Stop on Closers (ok / sawa / thanks / 👍)</span>
                  <input
                    type="checkbox"
                    checked={aiPace.stopOnClosers}
                    onChange={(e) => setAiPace({ ...aiPace, stopOnClosers: e.target.checked })}
                    className="h-4 w-4 accent-[#10B981]"
                  />
                </label>
              </div>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5 text-xs">
                <div>
                  <label className="mb-1 block text-zinc-400">Cooldown (sec)</label>
                  <input
                    type="number"
                    min={0}
                    max={60}
                    step={0.5}
                    value={Math.round((aiPace.minCooldownMs / 1000) * 10) / 10}
                    onChange={(e) => setAiPace({ ...aiPace, minCooldownMs: Math.round(Number(e.target.value || 0) * 1000) })}
                    className="glass-input min-h-[38px] w-full rounded-xl px-3 font-mono text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-zinc-400">Max / Minute</label>
                  <input
                    type="number"
                    min={1}
                    max={60}
                    value={aiPace.maxRepliesPerMinute}
                    onChange={(e) => setAiPace({ ...aiPace, maxRepliesPerMinute: Number(e.target.value) || 6 })}
                    className="glass-input min-h-[38px] w-full rounded-xl px-3 font-mono text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-zinc-400">Max / Hour</label>
                  <input
                    type="number"
                    min={2}
                    max={500}
                    value={aiPace.maxRepliesPerHour}
                    onChange={(e) => setAiPace({ ...aiPace, maxRepliesPerHour: Number(e.target.value) || 35 })}
                    className="glass-input min-h-[38px] w-full rounded-xl px-3 font-mono text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-zinc-400">Loop Breaker (10m)</label>
                  <input
                    type="number"
                    min={2}
                    max={60}
                    value={aiPace.maxConsecutiveReplies}
                    onChange={(e) => setAiPace({ ...aiPace, maxConsecutiveReplies: Number(e.target.value) || 10 })}
                    className="glass-input min-h-[38px] w-full rounded-xl px-3 font-mono text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-zinc-400">Pause Duration (min)</label>
                  <input
                    type="number"
                    min={1}
                    max={1440}
                    value={aiPace.pauseMinutes}
                    onChange={(e) => setAiPace({ ...aiPace, pauseMinutes: Number(e.target.value) || 10 })}
                    className="glass-input min-h-[38px] w-full rounded-xl px-3 font-mono text-white"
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

        {/* LIPWA M-PESA STK PUSH */}
        {tab === 'lipwa' && (
          <section className="surface-card-accent space-y-5 rounded-2xl p-4 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="flex items-center gap-2 font-display text-base font-semibold text-white">
                  <CreditCard className="h-4 w-4 text-[#34D399]" /> Lipwa M-Pesa STK Push
                </h2>
                <p className="mt-0.5 text-xs text-zinc-300">
                  Direct M-Pesa checkout using live 80-second transaction polling — no webhook setup required.
                </p>
              </div>
              <span
                className={`rounded-lg border px-2.5 py-1 font-mono text-[10px] font-semibold uppercase ${
                  lipwaCfg.enabled
                    ? 'border-[#10B981]/45 bg-[#10B981]/15 text-[#34D399]'
                    : 'border-white/15 bg-[#0D121A] text-zinc-400'
                }`}
              >
                {lipwaCfg.enabled ? 'Active' : lipwaCfg.configured ? 'Disabled' : 'Not Configured'}
              </span>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 text-xs">
              <div className="rounded-xl border border-white/10 bg-[#0D121A] px-3.5 py-2.5">
                <p className="font-mono text-[10px] uppercase text-zinc-500">API Base URL (Fixed)</p>
                <p className="mt-0.5 font-mono text-zinc-200">{lipwaCfg.baseUrl}</p>
              </div>
              <div className="rounded-xl border border-white/10 bg-[#0D121A] px-3.5 py-2.5">
                <p className="font-mono text-[10px] uppercase text-zinc-500">Origin / Referer (Fixed)</p>
                <p className="mt-0.5 font-mono text-zinc-200">{lipwaCfg.originUrl}</p>
              </div>
            </div>

            <form onSubmit={handleSaveLipwa} className="space-y-4 text-xs">
              <label className="flex min-h-[44px] cursor-pointer items-center justify-between rounded-xl border border-white/10 bg-[#0D121A] px-3.5">
                <span>Enable M-Pesa STK Push Checkout for Customers</span>
                <input
                  type="checkbox"
                  checked={lipwaCfg.enabled}
                  onChange={(e) => setLipwaCfg({ ...lipwaCfg, enabled: e.target.checked })}
                  className="h-4 w-4 accent-[#10B981]"
                />
              </label>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-zinc-400">Lipwa Account Email</label>
                  <input
                    type="email"
                    required
                    placeholder="merchant@example.com"
                    value={lipwaCfg.email}
                    onChange={(e) => setLipwaCfg({ ...lipwaCfg, email: e.target.value })}
                    className="glass-input min-h-[40px] w-full rounded-xl px-3 text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-zinc-400">Lipwa Channel ID</label>
                  <input
                    type="text"
                    required
                    placeholder="CH_XXXXXXXX"
                    value={lipwaCfg.channelId}
                    onChange={(e) => setLipwaCfg({ ...lipwaCfg, channelId: e.target.value })}
                    className="glass-input min-h-[40px] w-full rounded-xl px-3 font-mono text-white"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-zinc-400">
                  Lipwa Password {lipwaCfg.hasPassword ? '(saved encrypted)' : ''}
                </label>
                <input
                  type="password"
                  autoComplete="new-password"
                  placeholder={lipwaCfg.hasPassword ? 'Leave blank to keep saved password' : 'Enter Lipwa password'}
                  value={lipwaPasswordInput}
                  onChange={(e) => setLipwaPasswordInput(e.target.value)}
                  className="glass-input min-h-[40px] w-full rounded-xl px-3 text-white"
                />
              </div>

              {lipwaTestMsg && (
                <p
                  className={`rounded-xl border px-3 py-2 text-xs ${
                    lipwaTestMsg.ok
                      ? 'border-[#10B981]/35 bg-[#10B981]/10 text-[#34D399]'
                      : 'border-red-900/50 bg-red-950/30 text-red-300'
                  }`}
                >
                  {lipwaTestMsg.message}
                </p>
              )}

              <div className="flex flex-wrap gap-2">
                <button
                  type="submit"
                  disabled={busyLipwa}
                  className="neon-glow-btn min-h-[40px] rounded-xl bg-[#10B981] px-4 font-semibold text-[#04120B] disabled:opacity-50"
                >
                  {busyLipwa ? 'Saving…' : 'Save Lipwa Settings'}
                </button>
                <button
                  type="button"
                  disabled={busyLipwa}
                  onClick={() => void handleTestLipwa()}
                  className="min-h-[40px] rounded-xl border border-[#38BDF8]/40 bg-[#0D121A] px-4 font-medium text-[#38BDF8] disabled:opacity-50"
                >
                  Test Lipwa Login
                </button>
              </div>
            </form>
          </section>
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

        {/* REAL-TIME MONITORING */}
        {tab === 'monitoring' && (
          <section className="space-y-4">
            <div className="surface-card flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4 sm:p-5">
              <div>
                <h2 className="font-display text-base font-semibold text-white">Live Worker &amp; AI Monitoring</h2>
                <p className="mt-0.5 text-xs text-zinc-400">
                  Real database and scheduler telemetry from the last 24 hours.
                  {monitoring?.capturedAt ? ` Updated ${new Date(monitoring.capturedAt).toLocaleTimeString()}.` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void loadTabData('monitoring')}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-white/15 px-3 text-xs text-zinc-200 hover:bg-white/5"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Refresh
              </button>
            </div>

            {monitoring ? (
              <>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div className="surface-card rounded-2xl p-4">
                    <p className="text-[11px] uppercase tracking-wider text-zinc-400">Connected Accounts</p>
                    <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-emerald-400">
                      {monitoring.worker.connectedAccounts}
                      <span className="ml-1.5 text-xs font-normal text-zinc-500">
                        / {monitoring.worker.maxConcurrentAccounts} target
                      </span>
                    </p>
                    <p className="mt-1 text-[11px] text-zinc-500">
                      DB: {monitoring.accounts.connected} live · {monitoring.accounts.reconnecting} syncing · {monitoring.accounts.disconnected} offline
                    </p>
                  </div>
                  <div className="surface-card rounded-2xl p-4">
                    <p className="text-[11px] uppercase tracking-wider text-zinc-400">Active AI / Queues</p>
                    <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-white">
                      {monitoring.worker.activeAiRequests}
                      <span className="ml-1.5 text-xs font-normal text-zinc-500">in-flight</span>
                    </p>
                    <p className="mt-1 text-[11px] text-zinc-500">
                      Pending msgs: {monitoring.worker.scheduler.pendingTasks} · Active workers: {monitoring.worker.scheduler.activeGlobal}/{monitoring.worker.scheduler.maxGlobalConcurrency}
                    </p>
                  </div>
                  <div className="surface-card rounded-2xl p-4">
                    <p className="text-[11px] uppercase tracking-wider text-zinc-400">AI Requests (24h)</p>
                    <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-white">
                      {monitoring.ai24h.totalRequests.toLocaleString()}
                    </p>
                    <p className="mt-1 text-[11px] text-zinc-500">
                      <span className={monitoring.ai24h.failedRequests > 0 ? 'text-red-400' : 'text-zinc-400'}>
                        {monitoring.ai24h.failedRequests} failed
                      </span>{' '}
                      · {monitoring.ai24h.cachedRequests} cached · avg {monitoring.ai24h.avgLatencyMs}ms
                    </p>
                  </div>
                  <div className="surface-card rounded-2xl p-4">
                    <p className="text-[11px] uppercase tracking-wider text-zinc-400">Tokens &amp; Est. Cost (24h)</p>
                    <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-white">
                      ${monitoring.ai24h.estimatedCostUsd.toFixed(4)}
                    </p>
                    <p className="mt-1 text-[11px] text-zinc-500">
                      In: {monitoring.ai24h.promptTokens.toLocaleString()} · Out: {monitoring.ai24h.completionTokens.toLocaleString()}
                    </p>
                  </div>
                </div>

                <div className="surface-card space-y-3 rounded-2xl p-4 sm:p-5">
                  <h3 className="font-display text-sm font-semibold text-white">Model Usage Distribution (24h)</h3>
                  {monitoring.modelDistribution.length === 0 ? (
                    <p className="py-4 text-xs text-zinc-500">No AI requests recorded in the last 24 hours.</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[600px] text-left text-xs">
                        <thead className="border-b border-white/10 text-[11px] uppercase text-zinc-500">
                          <tr>
                            <th className="pb-2 pr-3 font-medium">Model</th>
                            <th className="pb-2 px-2 font-medium text-right">Requests</th>
                            <th className="pb-2 px-2 font-medium text-right">Failed</th>
                            <th className="pb-2 px-2 font-medium text-right">Tokens (In/Out)</th>
                            <th className="pb-2 px-2 font-medium text-right">Avg Latency</th>
                            <th className="pb-2 pl-2 font-medium text-right">Est. Cost</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/5">
                          {monitoring.modelDistribution.map((m) => (
                            <tr key={m.modelId} className="text-zinc-200">
                              <td className="py-2 pr-3 font-mono text-[11px]">{m.modelId}</td>
                              <td className="py-2 px-2 text-right font-mono tabular-nums">{m.requests.toLocaleString()}</td>
                              <td className={`py-2 px-2 text-right font-mono tabular-nums ${m.failed > 0 ? 'text-red-400' : 'text-zinc-500'}`}>
                                {m.failed}
                              </td>
                              <td className="py-2 px-2 text-right font-mono tabular-nums text-zinc-400">
                                {m.promptTokens.toLocaleString()} / {m.completionTokens.toLocaleString()}
                              </td>
                              <td className="py-2 px-2 text-right font-mono tabular-nums text-zinc-400">{m.avgLatencyMs}ms</td>
                              <td className="py-2 pl-2 text-right font-mono tabular-nums">${m.estimatedCostUsd.toFixed(4)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                <div className="surface-card space-y-3 rounded-2xl p-4 sm:p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-display text-sm font-semibold text-white">Per-Account Usage &amp; Daily AI Limits</h3>
                    <span className="text-[11px] text-zinc-500">Leave blank to use the global per-user daily cap</span>
                  </div>
                  {monitoring.accountUsage.length === 0 ? (
                    <p className="py-4 text-xs text-zinc-500">No accounts found.</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[680px] text-left text-xs">
                        <thead className="border-b border-white/10 text-[11px] uppercase text-zinc-500">
                          <tr>
                            <th className="pb-2 pr-3 font-medium">Account</th>
                            <th className="pb-2 px-2 font-medium">Status</th>
                            <th className="pb-2 px-2 font-medium">Welcome</th>
                            <th className="pb-2 px-2 font-medium text-right">Req (24h)</th>
                            <th className="pb-2 px-2 font-medium text-right">Tokens (24h)</th>
                            <th className="pb-2 px-2 font-medium text-right">Cost (24h)</th>
                            <th className="pb-2 pl-3 font-medium text-right">Daily AI Limit</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/5">
                          {monitoring.accountUsage.map((a) => (
                            <tr key={a.userId} className="text-zinc-200">
                              <td className="py-2 pr-3 font-medium text-white">{a.fullName}</td>
                              <td className="py-2 px-2">
                                <span
                                  className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                                    a.waStatus === 'connected'
                                      ? 'bg-emerald-500/15 text-emerald-300'
                                      : 'bg-zinc-700/40 text-zinc-400'
                                  }`}
                                >
                                  {a.waStatus}
                                </span>
                              </td>
                              <td className="py-2 px-2 text-[11px] text-zinc-400">
                                {a.welcomeSentAt ? 'Sent' : 'Pending'}
                              </td>
                              <td className="py-2 px-2 text-right font-mono tabular-nums">
                                {a.requests24h}
                                {a.failed24h > 0 && <span className="ml-1 text-red-400">({a.failed24h})</span>}
                              </td>
                              <td className="py-2 px-2 text-right font-mono tabular-nums text-zinc-400">
                                {a.tokens24h.toLocaleString()}
                              </td>
                              <td className="py-2 px-2 text-right font-mono tabular-nums text-zinc-400">
                                ${a.costUsd24h.toFixed(4)}
                              </td>
                              <td className="py-2 pl-3 text-right">
                                <div className="inline-flex items-center gap-1.5">
                                  <input
                                    type="number"
                                    min={1}
                                    max={100000}
                                    placeholder="Global"
                                    value={limitDrafts[a.userId] ?? ''}
                                    onChange={(e) =>
                                      setLimitDrafts((prev) => ({ ...prev, [a.userId]: e.target.value }))
                                    }
                                    className="w-20 rounded-lg border border-white/15 bg-[#0D121A] px-2 py-1 text-right font-mono text-xs text-white focus:border-emerald-500/60 focus:outline-none"
                                  />
                                  <button
                                    type="button"
                                    disabled={savingLimitUserId === a.userId}
                                    onClick={async () => {
                                      setSavingLimitUserId(a.userId);
                                      setNotice('');
                                      setError('');
                                      try {
                                        const raw = (limitDrafts[a.userId] ?? '').trim();
                                        const dailyLimit = raw === '' ? null : Number(raw);
                                        await apiFetch('/api/admin/monitoring/account-limit', {
                                          method: 'POST',
                                          body: JSON.stringify({ userId: a.userId, dailyLimit }),
                                        });
                                        setNotice(`Updated daily AI limit for ${a.fullName}.`);
                                        await loadTabData('monitoring');
                                      } catch (err) {
                                        setError(err instanceof Error ? err.message : 'Failed to save limit.');
                                      } finally {
                                        setSavingLimitUserId(null);
                                      }
                                    }}
                                    className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-50"
                                  >
                                    {savingLimitUserId === a.userId ? '...' : 'Save'}
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="surface-card flex items-center justify-center rounded-2xl py-12 text-xs text-zinc-400">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading live telemetry...
              </div>
            )}
          </section>
        )}

        {/* PLANS, PRICES & SUBSCRIPTIONS */}
        {tab === 'plans' && <AdminBillingPanel />}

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
