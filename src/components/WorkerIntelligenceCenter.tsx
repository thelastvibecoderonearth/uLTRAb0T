import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Cpu,
  Database,
  History,
  Loader2,
  Play,
  RefreshCw,
  Server,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wifi,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { CompactListSkeleton } from './LoadingSkeletons';

interface WorkerStateStages {
  workerProcessOnline: boolean;
  databaseConnected: boolean;
  workerLeaseAcquired: boolean;
  whatsappSessionInitialized: boolean;
  whatsappAuthenticated: boolean;
  whatsappConnected: boolean;
  messageProcessingOperational: boolean;
}

interface WorkerLeaseTelemetry {
  active: boolean;
  ownerId?: string | null;
  fencingToken?: number | string | null;
  expiresAt?: string | null;
  ttlRemainingMs?: number | null;
}

interface DiscoveredRouteEntry {
  method: string;
  path: string;
  category: string;
  safety: 'read_only_safe' | 'mutating';
  status: 'compatible' | 'missing' | 'extra';
}

interface WorkerIntelProbeResult {
  reachable: boolean;
  targetUrl: string;
  workerVersion: string | null;
  authStatus: 'verified' | 'unauthorized' | 'unreachable' | 'unconfigured';
  authError: string | null;
  checkedAt: string;
  publicHealth: Record<string, unknown> | null;
  workerHealth: Record<string, unknown> | null;
  manifest: Record<string, unknown> | null;
  diagnostics: Record<string, unknown> | null;
  stateStages: WorkerStateStages;
  lease: WorkerLeaseTelemetry;
  routeComparison: DiscoveredRouteEntry[];
  missingCount: number;
  compatibleCount: number;
}

interface IntegrationHistoryRow {
  id: string;
  eventType: string;
  status: string;
  targetUrl: string | null;
  workerVersion: string | null;
  summary: string;
  createdAt: string;
}

interface WorkerAiFinding {
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO';
  area: string;
  finding: string;
  recommendation: string;
  serverTarget?: string | null;
  errorDetail?: string | null;
  copyableError?: string | null;
}

interface RequestTestItem {
  id: string;
  name: string;
  target: string;
  method: string;
  status: number | null;
  ok: boolean;
  latencyMs: number;
  summary: string;
  errorMessage: string | null;
  location: string | null;
  fixHint: string | null;
  copyableError: string | null;
}

interface ServerRequestErrorItem {
  id: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  message: string;
  location: string | null;
  fixHint: string;
  copyableBlock: string;
  occurredAt: string;
}

interface WorkerAiReportRow {
  id: string;
  severity: string;
  title: string;
  summary: string;
  findings: WorkerAiFinding[];
  targetUrl: string | null;
  workerVersion: string | null;
  engineUsed: string;
  createdAt: string;
  copyableReport?: string | null;
}

interface WorkerIntelStateResponse {
  ok: boolean;
  workerConfig: {
    url: string;
    label?: string | null;
    autoRegistered?: boolean;
    updatedAt?: string | null;
  };
  history: IntegrationHistoryRow[];
  aiReports: WorkerAiReportRow[];
  liveProbe: WorkerIntelProbeResult;
}

interface RouteTestResult {
  ok: boolean;
  path: string;
  method: string;
  status: number;
  latencyMs: number;
  summary: string;
  preview: unknown;
}

const STAGE_LABELS: Array<{ key: keyof WorkerStateStages; label: string; short: string }> = [
  { key: 'workerProcessOnline', label: 'Worker Process Online', short: 'Process' },
  { key: 'databaseConnected', label: 'Database Connected', short: 'Neon DB' },
  { key: 'workerLeaseAcquired', label: 'Leader Lease Acquired', short: 'Lease' },
  { key: 'whatsappSessionInitialized', label: 'Session Initialized', short: 'Session' },
  { key: 'whatsappAuthenticated', label: 'WhatsApp Authenticated', short: 'Auth' },
  { key: 'whatsappConnected', label: 'WhatsApp Connected', short: 'Socket' },
  { key: 'messageProcessingOperational', label: 'Message Pipeline Ready', short: 'Pipeline' },
];

export default function WorkerIntelligenceCenter({
  initialWorkerUrl = '',
  onWorkerSaved,
  onPingFleet,
  onTestEngine,
  pingingFleet = false,
  testingEngine = false,
}: {
  initialWorkerUrl?: string;
  onWorkerSaved?: (url: string) => void;
  onPingFleet?: () => Promise<void> | void;
  onTestEngine?: () => Promise<void> | void;
  pingingFleet?: boolean;
  testingEngine?: boolean;
}) {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [urlInput, setUrlInput] = useState(initialWorkerUrl);
  const [labelInput, setLabelInput] = useState('');
  const [probe, setProbe] = useState<WorkerIntelProbeResult | null>(null);
  const [history, setHistory] = useState<IntegrationHistoryRow[]>([]);
  const [aiReports, setAiReports] = useState<WorkerAiReportRow[]>([]);

  const [savingUrl, setSavingUrl] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [testingRouteKey, setTestingRouteKey] = useState<string | null>(null);
  const [analyzingAi, setAnalyzingAi] = useState(false);

  const [routeFilter, setRouteFilter] = useState<'all' | 'read_safe' | 'compatible' | 'missing'>('all');
  const [routeTestResult, setRouteTestResult] = useState<RouteTestResult | null>(null);
  const [showRawPreview, setShowRawPreview] = useState(false);
  const [checkupTests, setCheckupTests] = useState<RequestTestItem[]>([]);
  const [checkupSummary, setCheckupSummary] = useState<{
    total: number;
    passed: number;
    failed: number;
    checkedAt: string;
    durationMs: number;
  } | null>(null);
  const [checkupErrorDetail, setCheckupErrorDetail] = useState<string | null>(null);
  const [checkupCopyReport, setCheckupCopyReport] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  async function copyText(key: string, text: string) {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2200);
    } catch {
      setError('Unable to copy to clipboard on this browser.');
    }
  }

  const loadIntelState = useCallback(async (silent = false) => {
    if (silent) setRefreshing(true);
    else setLoading(true);
    try {
      const res = await apiFetch<WorkerIntelStateResponse>('/api/admin/worker-intel/state');
      setProbe(res.liveProbe);
      setHistory(res.history || []);
      setAiReports(res.aiReports || []);
      if (res.workerConfig?.url) {
        setUrlInput((prev) => prev || res.workerConfig.url);
      }
      if (res.workerConfig?.label) {
        setLabelInput((prev) => prev || res.workerConfig.label || '');
      }
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load worker intelligence state');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadIntelState(false);
  }, [loadIntelState]);

  async function handleSaveAndVerify(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = urlInput.trim();
    if (!cleaned) {
      setError('Enter a public https:// Railway worker URL.');
      return;
    }
    setSavingUrl(true);
    setError('');
    setNotice('');
    try {
      const res = await apiFetch<{ ok: boolean; url: string; discovery: WorkerIntelProbeResult }>(
        '/api/admin/worker-intel/save-url',
        {
          method: 'POST',
          body: JSON.stringify({ url: cleaned, label: labelInput.trim() || undefined }),
        }
      );
      setUrlInput(res.url);
      setProbe(res.discovery);
      setNotice(
        res.discovery.reachable && res.discovery.authStatus === 'verified'
          ? `Saved & verified ${res.url} (${res.discovery.compatibleCount} compatible routes).`
          : `Saved ${res.url} — status: ${res.discovery.authStatus.toUpperCase()}.`
      );
      onWorkerSaved?.(res.url);
      await loadIntelState(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save and verify worker URL');
    } finally {
      setSavingUrl(false);
    }
  }

  async function handleDiscoverRoutes() {
    setDiscovering(true);
    setError('');
    setNotice('');
    try {
      const res = await apiFetch<{ ok: boolean; discovery: WorkerIntelProbeResult }>(
        '/api/admin/worker-intel/discover',
        {
          method: 'POST',
          body: JSON.stringify({ url: urlInput.trim() || undefined }),
        }
      );
      setProbe(res.discovery);
      setNotice(
        `Route discovery complete: ${res.discovery.compatibleCount} compatible, ${res.discovery.missingCount} missing (auth: ${res.discovery.authStatus}).`
      );
      await loadIntelState(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Route discovery failed');
    } finally {
      setDiscovering(false);
    }
  }

  async function handleTestSafeRoute(path: string, negativeUnsignedCheck = false) {
    const key = negativeUnsignedCheck ? '__unsigned_401__' : path;
    setTestingRouteKey(key);
    setError('');
    try {
      const res = await apiFetch<RouteTestResult>('/api/admin/worker-intel/test-route', {
        method: 'POST',
        body: JSON.stringify({ path, negativeUnsignedCheck }),
      });
      setRouteTestResult(res);
      setShowRawPreview(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Safe route check failed');
    } finally {
      setTestingRouteKey(null);
    }
  }

  async function handleRunAiAudit() {
    setAnalyzingAi(true);
    setError('');
    setNotice('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        report: WorkerAiReportRow;
        requestTests?: RequestTestItem[];
        requestSummary?: {
          total: number;
          passed: number;
          failed: number;
          checkedAt: string;
          durationMs: number;
        };
        recentErrors?: ServerRequestErrorItem[];
        aiCheckupError?: string | null;
        copyableReport?: string | null;
      }>('/api/admin/worker-intel/ai-analyze', { method: 'POST' });

      const enrichedReport: WorkerAiReportRow = {
        ...res.report,
        copyableReport: res.copyableReport ?? res.report.copyableReport ?? null,
      };
      setAiReports((prev) => [enrichedReport, ...prev]);
      setCheckupTests(res.requestTests ?? []);
      setCheckupSummary(res.requestSummary ?? null);
      setCheckupErrorDetail(res.aiCheckupError ?? null);
      setCheckupCopyReport(res.copyableReport ?? null);
      const failText =
        res.requestSummary && res.requestSummary.failed > 0
          ? ` · ${res.requestSummary.failed} failed request test(s)`
          : '';
      setNotice(`AI Checkup completed (${res.report.severity} · ${res.report.engineUsed}${failText}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to run AI checkup');
    } finally {
      setAnalyzingAi(false);
    }
  }

  const filteredRoutes = useMemo(() => {
    const list = probe?.routeComparison ?? [];
    return list.filter((r) => {
      if (routeFilter === 'read_safe') return r.safety === 'read_only_safe';
      if (routeFilter === 'compatible') return r.status === 'compatible';
      if (routeFilter === 'missing') return r.status === 'missing';
      return true;
    });
  }, [probe?.routeComparison, routeFilter]);

  const latestReport = aiReports[0] ?? null;

  if (loading && !probe) {
    return (
      <section className="neon-glow-card rounded-2xl p-4 sm:p-6">
        <CompactListSkeleton rows={5} />
      </section>
    );
  }

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* A. Worker Connection & Action Bar */}
      <section className="neon-glow-card min-w-0 space-y-4 rounded-2xl p-4 sm:p-6">
        <div className="flex flex-col gap-3 border-b border-white/10 pb-3.5 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 font-display text-base font-semibold text-white">
              <Server className="h-4 w-4 shrink-0 text-[#34D399]" />
              <span className="break-words">Worker Intelligence Center</span>
            </h2>
            <p className="mt-1 text-xs text-zinc-400">
              Save your Railway HTTPS worker URL, verify HMAC-SHA256 signing, inspect live 7-stage diagnostics, and run read-safe endpoint checks.
            </p>
          </div>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void loadIntelState(true)}
            className="inline-flex min-h-[40px] w-full shrink-0 items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-[#0D121A] px-3.5 py-2 text-xs font-medium text-zinc-200 hover:border-[#10B981] hover:text-[#34D399] disabled:opacity-50 sm:w-auto"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin text-[#34D399]' : ''}`} />
            {refreshing ? 'Refreshing...' : 'Refresh Telemetry'}
          </button>
        </div>

        {/* Auth & Probe Summary Strip */}
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <div className="min-w-0 rounded-xl border border-white/10 bg-[#0D121A]/85 p-3 text-xs">
            <span className="block truncate text-[11px] text-zinc-400">HMAC Auth</span>
            <p
              className={`mt-1 break-words font-mono font-semibold uppercase ${
                probe?.authStatus === 'verified'
                  ? 'text-[#34D399]'
                  : probe?.authStatus === 'unauthorized'
                    ? 'text-red-400'
                    : 'text-amber-300'
              }`}
            >
              {probe?.authStatus || 'UNKNOWN'}
            </p>
          </div>
          <div className="min-w-0 rounded-xl border border-white/10 bg-[#0D121A]/85 p-3 text-xs">
            <span className="block truncate text-[11px] text-zinc-400">Worker Version</span>
            <p className="mt-1 break-words font-mono font-semibold text-white">
              {probe?.workerVersion ? `v${probe.workerVersion}` : probe?.reachable ? 'Online' : 'Offline'}
            </p>
          </div>
          <div className="min-w-0 rounded-xl border border-white/10 bg-[#0D121A]/85 p-3 text-xs">
            <span className="block truncate text-[11px] text-zinc-400">Route Parity</span>
            <p className="mt-1 break-words font-mono font-semibold tabular-nums text-[#38BDF8]">
              {probe?.compatibleCount ?? 0} OK · {probe?.missingCount ?? 0} missing
            </p>
          </div>
          <div className="min-w-0 rounded-xl border border-white/10 bg-[#0D121A]/85 p-3 text-xs">
            <span className="block truncate text-[11px] text-zinc-400">DB Leader Lease</span>
            <p className={`mt-1 break-words font-mono font-semibold ${probe?.lease?.active ? 'text-[#34D399]' : 'text-amber-300'}`}>
              {probe?.lease?.active
                ? `ACTIVE${probe.lease.fencingToken != null ? ` (#${probe.lease.fencingToken})` : ''}`
                : 'INACTIVE'}
            </p>
          </div>
        </div>

        <form onSubmit={handleSaveAndVerify} className="space-y-3">
          <div className="grid gap-2.5 sm:grid-cols-12">
            <div className="sm:col-span-8">
              <label className="mb-1 block text-xs text-zinc-400">Public Railway Worker HTTPS URL</label>
              <input
                type="url"
                required
                placeholder="https://your-worker.up.railway.app"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                className="glass-input min-h-[44px] w-full rounded-xl px-3.5 py-2 font-mono text-xs text-white"
              />
            </div>
            <div className="sm:col-span-4">
              <label className="mb-1 block text-xs text-zinc-400">Label (Optional)</label>
              <input
                placeholder="e.g. Railway Primary"
                value={labelInput}
                onChange={(e) => setLabelInput(e.target.value)}
                className="glass-input min-h-[44px] w-full rounded-xl px-3.5 py-2 text-xs text-white"
              />
            </div>
          </div>

          <div className="grid gap-2 sm:flex sm:flex-wrap">
            <button
              type="submit"
              disabled={savingUrl}
              className="neon-glow-btn inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[#10B981] px-4 py-2 text-xs font-semibold text-[#04120B] disabled:opacity-50"
            >
              {savingUrl ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
              {savingUrl ? 'Saving & Verifying...' : 'Save & Auto-Verify'}
            </button>
            <button
              type="button"
              disabled={discovering}
              onClick={() => void handleDiscoverRoutes()}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-[#0D121A] px-4 py-2 text-xs font-semibold text-white hover:border-[#38BDF8] hover:text-[#38BDF8] disabled:opacity-50"
            >
              {discovering ? <Loader2 className="h-4 w-4 animate-spin" /> : <Activity className="h-4 w-4" />}
              {discovering ? 'Discovering Routes...' : 'Discover Routes'}
            </button>
            {onTestEngine && (
              <button
                type="button"
                disabled={testingEngine}
                onClick={() => void onTestEngine()}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-[#0D121A] px-4 py-2 text-xs font-semibold text-zinc-200 hover:border-[#10B981] disabled:opacity-50"
              >
                {testingEngine ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wifi className="h-4 w-4" />}
                {testingEngine ? 'Testing Engine...' : 'Test Engine'}
              </button>
            )}
            {onPingFleet && (
              <button
                type="button"
                disabled={pingingFleet}
                onClick={() => void onPingFleet()}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[#10B981]/40 bg-[#10B981]/10 px-4 py-2 text-xs font-semibold text-[#34D399] hover:bg-[#10B981] hover:text-[#04120B] disabled:opacity-50"
              >
                {pingingFleet ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                {pingingFleet ? 'Pinging Fleet...' : 'Ping Fleet'}
              </button>
            )}
          </div>
        </form>

        {notice && (
          <p className="rounded-xl border border-[#10B981]/40 bg-[#10B981]/10 px-3.5 py-2.5 text-xs text-[#34D399]">
            {notice}
          </p>
        )}
        {error && (
          <div className="flex flex-col gap-2 rounded-xl border border-red-900/60 bg-red-950/35 px-3.5 py-2.5 text-xs text-red-300 sm:flex-row sm:items-center sm:justify-between">
            <p className="min-w-0 break-words">{error}</p>
            <button
              type="button"
              onClick={() => void copyText('intel-err', `Worker Intelligence Error:\n${error}`)}
              className="inline-flex min-h-[32px] shrink-0 items-center justify-center gap-1 rounded-lg border border-red-500/40 bg-red-950/50 px-2.5 py-1 text-[11px] font-semibold text-red-200 hover:bg-red-900/40"
            >
              {copiedKey === 'intel-err' ? <Check className="h-3 w-3 text-[#34D399]" /> : <Copy className="h-3 w-3" />}
              {copiedKey === 'intel-err' ? 'Copied' : 'Copy Error'}
            </button>
          </div>
        )}
        {probe?.authError && !error && (
          <div className="flex flex-col gap-2 rounded-xl border border-amber-600/40 bg-amber-950/25 px-3.5 py-2.5 text-xs text-amber-200 sm:flex-row sm:items-center sm:justify-between">
            <p className="min-w-0 break-words">{probe.authError}</p>
            <button
              type="button"
              onClick={() =>
                void copyText(
                  'probe-auth-err',
                  `Worker Auth Probe Error:\nTarget: ${probe.targetUrl || 'Unconfigured'}\nStatus: ${probe.authStatus}\nError: ${probe.authError}\nFix: Verify APP_SECRET matches on Vercel and Railway worker, then redeploy/re-discover.`
                )
              }
              className="inline-flex min-h-[32px] shrink-0 items-center justify-center gap-1 rounded-lg border border-amber-500/40 bg-amber-950/50 px-2.5 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-900/40"
            >
              {copiedKey === 'probe-auth-err' ? <Check className="h-3 w-3 text-[#34D399]" /> : <Copy className="h-3 w-3" />}
              {copiedKey === 'probe-auth-err' ? 'Copied' : 'Copy Error'}
            </button>
          </div>
        )}
      </section>

      {/* B. 7-Stage Health Grid & DB Lease Telemetry */}
      {probe && (
        <section className="glass-card min-w-0 space-y-4 rounded-2xl p-4 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
            <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-white">
              <Database className="h-4 w-4 shrink-0 text-[#38BDF8]" /> 7-Stage Worker State &amp; DB Leader Lease
            </h3>
            <span className="font-mono text-[11px] tabular-nums text-zinc-400">
              Checked {new Date(probe.checkedAt).toLocaleTimeString()}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-7">
            {STAGE_LABELS.map((stage) => {
              const ok = Boolean(probe.stateStages?.[stage.key]);
              return (
                <div
                  key={stage.key}
                  className={`min-w-0 rounded-xl border p-3 text-xs ${
                    ok
                      ? 'border-[#10B981]/30 bg-[#10B981]/10'
                      : 'border-white/10 bg-[#0D121A]/85'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="truncate font-mono text-[10px] uppercase text-zinc-400">{stage.short}</span>
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${ok ? 'bg-[#10B981]' : 'bg-zinc-600'}`}
                      aria-hidden="true"
                    />
                  </div>
                  <p className={`mt-1.5 break-words font-semibold leading-snug ${ok ? 'text-[#34D399]' : 'text-zinc-400'}`}>
                    {ok ? 'Operational' : 'Pending'}
                  </p>
                  <p className="mt-0.5 break-words text-[11px] text-zinc-500">{stage.label}</p>
                </div>
              );
            })}
          </div>

          <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-white/10 bg-[#0D121A]/85 p-3.5 text-xs sm:grid-cols-4">
            <div className="min-w-0">
              <span className="text-zinc-400">Lease Holder</span>
              <p className="mt-0.5 truncate font-mono text-white">
                {probe.lease?.ownerId || 'Standby'}
              </p>
            </div>
            <div className="min-w-0">
              <span className="text-zinc-400">Fencing Token</span>
              <p className="mt-0.5 truncate font-mono text-[#38BDF8]">
                {probe.lease?.fencingToken != null ? String(probe.lease.fencingToken) : '—'}
              </p>
            </div>
            <div className="min-w-0">
              <span className="text-zinc-400">Connected Sockets</span>
              <p className="mt-0.5 font-mono text-[#34D399]">
                {Number(probe.workerHealth?.connectedSessions ?? probe.publicHealth?.connectedSessions ?? 0)}
              </p>
            </div>
            <div className="min-w-0">
              <span className="text-zinc-400">Lease Expiry</span>
              <p className="mt-0.5 font-mono tabular-nums text-zinc-300">
                {probe.lease?.expiresAt ? new Date(probe.lease.expiresAt).toLocaleTimeString() : '—'}
              </p>
            </div>
          </div>
        </section>
      )}

      {/* C. Route Explorer & Read-Safe Tester */}
      {probe && (
        <section className="glass-card min-w-0 space-y-4 rounded-2xl p-4 sm:p-6">
          <div className="flex flex-col gap-3 border-b border-white/10 pb-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-white">
                <ShieldCheck className="h-4 w-4 shrink-0 text-[#34D399]" /> Endpoint Compatibility &amp; Read-Safe Probe
              </h3>
              <p className="mt-0.5 text-xs text-zinc-400">
                Inspect v3.0.0 worker routes and test read-only diagnostics or verify HMAC rejection.
              </p>
            </div>
            <button
              type="button"
              disabled={testingRouteKey === '__unsigned_401__'}
              onClick={() => void handleTestSafeRoute('__unsigned_401__', true)}
              className="inline-flex min-h-[40px] w-full shrink-0 items-center justify-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-950/25 px-3.5 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-950/45 disabled:opacity-50 sm:w-auto"
            >
              {testingRouteKey === '__unsigned_401__' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ShieldAlert className="h-3.5 w-3.5" />
              )}
              {testingRouteKey === '__unsigned_401__' ? 'Checking 401...' : 'Check Unsigned 401'}
            </button>
          </div>

          <div className="no-scrollbar flex gap-1.5 overflow-x-auto pb-1 text-xs">
            {(
              [
                { id: 'all', label: `All (${probe.routeComparison.length})` },
                {
                  id: 'read_safe',
                  label: `Read-Safe (${probe.routeComparison.filter((r) => r.safety === 'read_only_safe').length})`,
                },
                { id: 'compatible', label: `Compatible (${probe.compatibleCount})` },
                { id: 'missing', label: `Missing (${probe.missingCount})` },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setRouteFilter(f.id)}
                className={`min-h-[38px] shrink-0 whitespace-nowrap rounded-lg px-3 py-1.5 font-medium transition-colors ${
                  routeFilter === f.id
                    ? 'bg-[#10B981] font-semibold text-[#04120B]'
                    : 'border border-white/10 bg-[#0D121A] text-zinc-300 hover:text-white'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          {routeTestResult && (
            <div
              className={`min-w-0 space-y-2 rounded-xl border p-3.5 text-xs ${
                routeTestResult.ok
                  ? 'border-[#10B981]/40 bg-[#10B981]/10'
                  : 'border-red-900/60 bg-red-950/30'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className={`min-w-0 break-words font-semibold ${routeTestResult.ok ? 'text-[#34D399]' : 'text-red-300'}`}>
                  {routeTestResult.summary}
                </span>
                <div className="flex shrink-0 items-center gap-2">
                  {!routeTestResult.ok && (
                    <button
                      type="button"
                      onClick={() =>
                        void copyText(
                          'route-test-err',
                          `Route Probe Error\nEndpoint: ${routeTestResult.method} ${routeTestResult.path}\nHTTP Status: ${routeTestResult.status}\nLatency: ${routeTestResult.latencyMs}ms\nSummary: ${routeTestResult.summary}\nPreview:\n${JSON.stringify(routeTestResult.preview, null, 2)}`
                        )
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-red-500/40 bg-red-950/40 px-2 py-1 text-[11px] font-semibold text-red-200 hover:bg-red-900/40"
                    >
                      {copiedKey === 'route-test-err' ? <Check className="h-3 w-3 text-[#34D399]" /> : <Copy className="h-3 w-3" />}
                      {copiedKey === 'route-test-err' ? 'Copied' : 'Copy Error'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowRawPreview((v) => !v)}
                    className="inline-flex items-center gap-1 font-mono text-[11px] text-zinc-300 hover:text-white"
                  >
                    {showRawPreview ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                    {showRawPreview ? 'Hide JSON' : 'Inspect JSON'}
                  </button>
                </div>
              </div>
              {showRawPreview && (
                <pre className="max-h-48 overflow-auto rounded-lg border border-white/10 bg-[#080B10] p-2.5 font-mono text-[11px] text-zinc-300">
                  {JSON.stringify(routeTestResult.preview, null, 2)}
                </pre>
              )}
            </div>
          )}

          {/* Mobile Card List */}
          <div className="max-h-[360px] space-y-2 overflow-y-auto md:hidden">
            {filteredRoutes.map((route) => {
              const testingThis = testingRouteKey === route.path;
              return (
                <div
                  key={`${route.method}:${route.path}`}
                  className="rounded-xl border border-white/10 bg-[#0D121A]/85 p-3 text-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <span className="font-mono text-[10px] font-semibold text-[#38BDF8]">{route.method}</span>
                      <p className="break-all font-mono text-white">{route.path}</p>
                      <p className="mt-0.5 text-[11px] text-zinc-400">{route.category}</p>
                    </div>
                    <span
                      className={`shrink-0 font-mono text-[10px] font-semibold uppercase ${
                        route.status === 'compatible'
                          ? 'text-[#34D399]'
                          : route.status === 'extra'
                            ? 'text-[#38BDF8]'
                            : 'text-amber-300'
                      }`}
                    >
                      {route.status}
                    </span>
                  </div>
                  {route.safety === 'read_only_safe' && (
                    <button
                      type="button"
                      disabled={testingThis}
                      onClick={() => void handleTestSafeRoute(route.path)}
                      className="mt-2.5 inline-flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-lg border border-[#10B981]/40 bg-[#10B981]/10 px-3 py-1.5 font-semibold text-[#34D399] disabled:opacity-50"
                    >
                      {testingThis ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                      {testingThis ? 'Testing Endpoint...' : 'Test Read-Safe Route'}
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {/* Desktop Table */}
          <div className="hidden max-h-[360px] overflow-auto rounded-xl border border-white/10 bg-[#0D121A]/85 md:block">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 border-b border-white/10 bg-[#0D121A] text-[11px] text-zinc-400">
                <tr>
                  <th className="py-2 pr-3 pl-3">Method</th>
                  <th className="px-2.5 py-2">Path</th>
                  <th className="px-2.5 py-2">Category</th>
                  <th className="px-2.5 py-2">Status</th>
                  <th className="py-2 pr-3 pl-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {filteredRoutes.map((route) => {
                  const testingThis = testingRouteKey === route.path;
                  return (
                    <tr key={`${route.method}:${route.path}`} className="hover:bg-white/[0.02]">
                      <td className="py-2 pr-3 pl-3 font-mono font-semibold text-[#38BDF8]">{route.method}</td>
                      <td className="px-2.5 py-2 font-mono text-white">{route.path}</td>
                      <td className="px-2.5 py-2 text-zinc-400">{route.category}</td>
                      <td
                        className={`px-2.5 py-2 font-mono text-[11px] font-semibold uppercase ${
                          route.status === 'compatible'
                            ? 'text-[#34D399]'
                            : route.status === 'extra'
                              ? 'text-[#38BDF8]'
                              : 'text-amber-300'
                        }`}
                      >
                        {route.status}
                      </td>
                      <td className="py-2 pr-3 pl-2.5 text-right">
                        {route.safety === 'read_only_safe' ? (
                          <button
                            type="button"
                            disabled={testingThis}
                            onClick={() => void handleTestSafeRoute(route.path)}
                            className="inline-flex h-7 items-center gap-1 rounded-lg border border-[#10B981]/40 px-2.5 text-[11px] font-semibold text-[#34D399] hover:bg-[#10B981] hover:text-[#04120B] disabled:opacity-50"
                          >
                            {testingThis ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
                            {testingThis ? 'Testing...' : 'Test'}
                          </button>
                        ) : (
                          <span className="font-mono text-[10px] text-zinc-500">Mutating</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* D & E: AI Checkup & Request Diagnostics + Integration History */}
      <div className="grid gap-4 lg:grid-cols-12 sm:gap-6">
        <section className="glass-card min-w-0 space-y-4 rounded-2xl p-4 sm:p-6 lg:col-span-7">
          <div className="flex flex-col gap-3 border-b border-white/10 pb-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-white">
                <Sparkles className="h-4 w-4 shrink-0 text-[#34D399]" /> AI Checkup &amp; Request Tests
              </h3>
              <p className="mt-0.5 text-xs text-zinc-400">
                Runs live API, DB, AI Pool, and worker request checks + generates copyable server fix blocks.
              </p>
            </div>
            <button
              type="button"
              disabled={analyzingAi}
              onClick={() => void handleRunAiAudit()}
              className="neon-glow-btn inline-flex min-h-[40px] w-full shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[#10B981] px-4 py-2 text-xs font-semibold text-[#04120B] disabled:opacity-50 sm:w-auto"
            >
              {analyzingAi ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Cpu className="h-3.5 w-3.5" />}
              {analyzingAi ? 'Running AI Checkup...' : 'Run AI Checkup'}
            </button>
          </div>

          {checkupErrorDetail && (
            <div className="flex flex-col gap-2 rounded-xl border border-amber-500/40 bg-amber-950/30 p-3 text-xs text-amber-200 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="font-semibold text-amber-100">AI Provider Checkup Fallback Triggered</p>
                <p className="mt-0.5 break-words font-mono text-[11px] text-amber-200/90">{checkupErrorDetail}</p>
              </div>
              <button
                type="button"
                onClick={() =>
                  void copyText(
                    'ai-checkup-err',
                    `AI Checkup Error:\n${checkupErrorDetail}\nFix: Verify active OpenRouter/AI keys and credits in Admin -> AI Pool.`
                  )
                }
                className="inline-flex min-h-[34px] shrink-0 items-center justify-center gap-1 rounded-lg border border-amber-400/40 bg-amber-950/60 px-2.5 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-900/50"
              >
                {copiedKey === 'ai-checkup-err' ? <Check className="h-3 w-3 text-[#34D399]" /> : <Copy className="h-3 w-3" />}
                {copiedKey === 'ai-checkup-err' ? 'Copied' : 'Copy Error'}
              </button>
            </div>
          )}

          {checkupTests.length > 0 && (
            <div className="space-y-2.5 rounded-xl border border-white/10 bg-[#0D121A]/85 p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-white">
                  Live Request Tests{' '}
                  {checkupSummary ? `(${checkupSummary.passed}/${checkupSummary.total} passed · ${checkupSummary.durationMs}ms)` : ''}
                </span>
                {(checkupCopyReport || latestReport?.copyableReport) && (
                  <button
                    type="button"
                    onClick={() =>
                      void copyText(
                        'full-checkup-report',
                        checkupCopyReport || latestReport?.copyableReport || ''
                      )
                    }
                    className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[#38BDF8]/40 bg-[#38BDF8]/10 px-2.5 py-1 text-[11px] font-semibold text-[#38BDF8] hover:bg-[#38BDF8]/20"
                  >
                    {copiedKey === 'full-checkup-report' ? <Check className="h-3 w-3 text-[#34D399]" /> : <Copy className="h-3 w-3" />}
                    {copiedKey === 'full-checkup-report' ? 'Copied Report' : 'Copy Server Fix Report'}
                  </button>
                )}
              </div>

              <div className="grid gap-2 sm:grid-cols-2">
                {checkupTests.map((t) => (
                  <div
                    key={t.id}
                    className={`min-w-0 rounded-xl border p-2.5 ${
                      t.ok
                        ? 'border-[#10B981]/25 bg-[#10B981]/5'
                        : 'border-red-900/60 bg-red-950/30'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-white">{t.name}</p>
                        <p className="truncate font-mono text-[10px] text-zinc-400">
                          {t.method} {t.target}
                        </p>
                      </div>
                      <span
                        className={`shrink-0 font-mono text-[10px] font-semibold ${
                          t.ok ? 'text-[#34D399]' : 'text-red-400'
                        }`}
                      >
                        {t.ok ? 'PASS' : 'FAIL'} · {t.status ?? 'ERR'} · {t.latencyMs}ms
                      </span>
                    </div>
                    <p className={`mt-1 break-words text-[11px] ${t.ok ? 'text-zinc-300' : 'text-red-300'}`}>
                      {t.errorMessage || t.summary}
                    </p>
                    {!t.ok && t.fixHint && (
                      <p className="mt-1 break-words text-[11px] text-amber-200">Fix: {t.fixHint}</p>
                    )}
                    {!t.ok && (t.copyableError || t.errorMessage) && (
                      <button
                        type="button"
                        onClick={() =>
                          void copyText(
                            `checkup-test-${t.id}`,
                            t.copyableError ||
                              `Failed Check: ${t.name}\nTarget: ${t.method} ${t.target}\nStatus: ${t.status ?? 'ERR'}\nError: ${t.errorMessage || t.summary}\nFix: ${t.fixHint || 'Inspect server logs.'}`
                          )
                        }
                        className="mt-2 inline-flex min-h-[30px] w-full items-center justify-center gap-1 rounded-lg border border-red-500/40 bg-red-950/50 px-2 py-1 text-[11px] font-semibold text-red-200 hover:bg-red-900/40"
                      >
                        {copiedKey === `checkup-test-${t.id}` ? (
                          <Check className="h-3 w-3 text-[#34D399]" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        {copiedKey === `checkup-test-${t.id}` ? 'Copied Error' : 'Copy Error'}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {!latestReport ? (
            <p className="py-6 text-center text-xs text-zinc-500">
              No AI checkups run yet. Tap Run AI Checkup above.
            </p>
          ) : (
            <div className="space-y-3 text-xs">
              <div className="min-w-0 rounded-xl border border-white/10 bg-[#0D121A]/85 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 break-words font-semibold text-white">{latestReport.title}</span>
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <span
                      className={`font-mono text-[11px] font-semibold ${
                        latestReport.severity === 'CRITICAL'
                          ? 'text-red-400'
                          : latestReport.severity === 'HIGH' || latestReport.severity === 'MEDIUM'
                            ? 'text-amber-300'
                            : 'text-[#34D399]'
                      }`}
                    >
                      {latestReport.severity} · {latestReport.engineUsed}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const fallbackReport = [
                          `${latestReport.title} [${latestReport.severity}]`,
                          `Engine: ${latestReport.engineUsed}`,
                          `Summary: ${latestReport.summary}`,
                          ...(latestReport.findings || []).map(
                            (f, idx) =>
                              `${idx + 1}. [${f.severity}] ${f.area}: ${f.finding}${f.errorDetail ? `\n   Error: ${f.errorDetail}` : ''}\n   Fix: ${f.recommendation}`
                          ),
                        ].join('\n');
                        void copyText(
                          `report-${latestReport.id}`,
                          latestReport.copyableReport || checkupCopyReport || fallbackReport
                        );
                      }}
                      className="inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-white/15 bg-[#080B10] px-2.5 py-1 text-[11px] font-semibold text-zinc-200 hover:border-[#38BDF8] hover:text-[#38BDF8]"
                    >
                      {copiedKey === `report-${latestReport.id}` ? (
                        <Check className="h-3 w-3 text-[#34D399]" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      {copiedKey === `report-${latestReport.id}` ? 'Copied' : 'Copy Report'}
                    </button>
                  </div>
                </div>
                <p className="mt-2 whitespace-pre-wrap break-words leading-relaxed text-zinc-200">{latestReport.summary}</p>
                <p className="mt-2 font-mono text-[10px] text-zinc-500">
                  Generated {new Date(latestReport.createdAt).toLocaleString()}
                </p>
              </div>

              {Array.isArray(latestReport.findings) && latestReport.findings.length > 0 && (
                <div className="space-y-2">
                  {latestReport.findings.map((f, idx) => {
                    const copyKey = `finding-${latestReport.id}-${idx}`;
                    const copyPayload =
                      f.copyableError ||
                      `Area: ${f.area} [${f.severity}]${f.serverTarget ? `\nServer Target: ${f.serverTarget}` : ''}\nIssue: ${f.finding}${f.errorDetail ? `\nError: ${f.errorDetail}` : ''}\nFix: ${f.recommendation}`;
                    const isIssue = f.severity === 'CRITICAL' || f.severity === 'HIGH' || f.severity === 'MEDIUM' || Boolean(f.errorDetail || f.copyableError);
                    return (
                      <div
                        key={`${f.area}-${idx}`}
                        className="min-w-0 rounded-xl border border-white/10 bg-[#0D121A]/85 p-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="min-w-0 break-words font-semibold text-white">{f.area}</span>
                          <div className="flex shrink-0 items-center gap-2">
                            <span
                              className={`font-mono text-[10px] font-semibold ${
                                f.severity === 'CRITICAL'
                                  ? 'text-red-400'
                                  : f.severity === 'HIGH' || f.severity === 'MEDIUM'
                                    ? 'text-amber-300'
                                    : 'text-[#34D399]'
                              }`}
                            >
                              {f.severity}
                            </span>
                            {isIssue && (
                              <button
                                type="button"
                                onClick={() => void copyText(copyKey, copyPayload)}
                                className="inline-flex min-h-[28px] items-center gap-1 rounded-md border border-white/15 bg-[#080B10] px-2 py-0.5 text-[10px] font-semibold text-zinc-200 hover:border-[#38BDF8] hover:text-[#38BDF8]"
                              >
                                {copiedKey === copyKey ? (
                                  <Check className="h-3 w-3 text-[#34D399]" />
                                ) : (
                                  <Copy className="h-3 w-3" />
                                )}
                                {copiedKey === copyKey ? 'Copied' : 'Copy Error'}
                              </button>
                            )}
                          </div>
                        </div>
                        {f.serverTarget && (
                          <p className="mt-1 break-all font-mono text-[10px] text-[#38BDF8]">{f.serverTarget}</p>
                        )}
                        <p className="mt-1 break-words text-zinc-300">{f.finding}</p>
                        {f.errorDetail && (
                          <pre className="mt-1.5 overflow-x-auto whitespace-pre-wrap break-words rounded-lg border border-red-900/50 bg-red-950/30 p-2 font-mono text-[11px] text-red-200">
                            {f.errorDetail}
                          </pre>
                        )}
                        <p className="mt-1.5 break-words text-[11px] text-[#34D399]">Next: {f.recommendation}</p>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </section>

        <section className="glass-card min-w-0 space-y-3 rounded-2xl p-4 sm:p-6 lg:col-span-5">
          <div className="flex items-center justify-between border-b border-white/10 pb-3">
            <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-white">
              <History className="h-4 w-4 shrink-0 text-[#38BDF8]" /> Integration History ({history.length})
            </h3>
            <Clock className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
          </div>

          {history.length === 0 ? (
            <p className="py-6 text-center text-xs text-zinc-500">
              Save or discover a worker URL to record telemetry snapshots.
            </p>
          ) : (
            <div className="max-h-[340px] space-y-2 overflow-y-auto pr-1 text-xs">
              {history.map((h) => (
                <div key={h.id} className="min-w-0 rounded-xl border border-white/10 bg-[#0D121A]/85 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 break-all font-mono text-[11px] font-semibold text-white">{h.eventType}</span>
                    <span
                      className={`shrink-0 font-mono text-[10px] font-semibold uppercase ${
                        h.status === 'success' ? 'text-[#34D399]' : 'text-amber-300'
                      }`}
                    >
                      {h.status}
                    </span>
                  </div>
                  <p className="mt-1 break-words text-zinc-300">{h.summary}</p>
                  <p className="mt-1 font-mono text-[10px] tabular-nums text-zinc-500">
                    {new Date(h.createdAt).toLocaleString()}
                    {h.workerVersion ? ` · v${h.workerVersion}` : ''}
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
