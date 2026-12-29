import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  HelpCircle,
  Loader2,
  MessageCircle,
  MessageSquare,
  Power,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import {
  resolveWhatsAppCapabilities,
  type WhatsAppCapabilitySupport,
  type WorkerCapabilitiesMap,
} from '../../shared/botTypes';
import { apiFetch } from '../lib/api';
import { CompactListSkeleton } from './LoadingSkeletons';

export interface WaConnectionState {
  sessionId: string;
  status: string;
  connectionMethod: 'pairing_code' | 'qr' | null;
  phoneNumber: string | null;
  accountName?: string | null;
  accountJid?: string | null;
  pairingCode: string | null;
  pairingCodeExpiresAt: string | null;
  qrDataUrl: string | null;
  qrExpiresAt: string | null;
  qrExpired?: boolean;
  lastError: string | null;
  authAlert?: string | null;
  lastDisconnectCode?: number | null;
  lastConnectedAt: string | null;
  lastActivityAt: string | null;
  workerConfigured: boolean;
  engineMode?: 'built-in' | 'external' | 'worker_queue' | 'worker_required';
  workerHealth?: {
    connectedSessions: number;
    activeSockets: number;
    workerDatabase?: string | null;
    workerVersion?: string | null;
    capabilities?: WorkerCapabilitiesMap;
    uptimeSec?: number | null;
    lastSweepAt?: string | null;
  };
}

const WHATSAPP_HELP_URL =
  'https://wa.me/254746100508?text=Hello%20Ultimate%20Bot%20Support%2C%20I%20need%20help%20linking%20my%20WhatsApp.';

function formatStatusLabel(status: string | undefined): { label: string; toneClass: string; spinning?: boolean } {
  switch (status) {
    case 'connected':
      return { label: 'Connected', toneClass: 'text-[#34D399]' };
    case 'initializing':
    case 'connecting':
      return { label: 'Connecting', toneClass: 'text-[#38BDF8]', spinning: true };
    case 'waiting_qr':
      return { label: 'Scan QR', toneClass: 'text-[#38BDF8]' };
    case 'waiting_pairing_code':
      return { label: 'Enter Code', toneClass: 'text-[#38BDF8]' };
    case 'reconnecting':
      return { label: 'Reconnecting', toneClass: 'text-amber-300', spinning: true };
    case 'error':
      return { label: 'Needs Attention', toneClass: 'text-red-400' };
    case 'disconnected':
    default:
      return { label: 'Not Linked', toneClass: 'text-zinc-400' };
  }
}

function formatCapabilityBadge(support: WhatsAppCapabilitySupport): { label: string; cls: string } {
  if (support === 'SUPPORTED') {
    return { label: 'Supported', cls: 'text-[#34D399]' };
  }
  if (support === 'PARTIALLY_SUPPORTED') {
    return { label: 'Partial', cls: 'text-[#38BDF8]' };
  }
  return { label: 'Queued Upgrade', cls: 'text-zinc-400' };
}

function getWhatsAppDeepLink(): { href: string; isAndroid: boolean } {
  if (typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent)) {
    return {
      href: 'whatsapp://send',
      isAndroid: true,
    };
  }
  return {
    href: 'whatsapp://',
    isAndroid: false,
  };
}

export default function WhatsAppConnectCard({
  onConnectedChange,
  isLiveWs = false,
  initialData = null,
}: {
  onConnectedChange?: () => void;
  isLiveWs?: boolean;
  initialData?: WaConnectionState | null;
}) {
  const [wa, setWa] = useState<WaConnectionState | null>(initialData);
  const [method, setMethod] = useState<'qr' | 'pairing_code'>(
    initialData?.connectionMethod || 'pairing_code'
  );
  const [phoneInput, setPhoneInput] = useState(initialData?.phoneNumber || '');
  const [busyAction, setBusyAction] = useState<'connect' | 'reconnect' | 'disconnect' | null>(null);
  const busy = busyAction !== null;
  const [refreshingState, setRefreshingState] = useState(false);
  const [ensuringChannel, setEnsuringChannel] = useState(false);
  const [channelNotice, setChannelNotice] = useState('');
  const [copiedCode, setCopiedCode] = useState(false);
  const [autoCopyHint, setAutoCopyHint] = useState('');
  const [openAppNotice, setOpenAppNotice] = useState('');
  const [error, setError] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [lastRequestedAt, setLastRequestedAt] = useState(0);
  const [showCapabilities, setShowCapabilities] = useState(false);
  const [capFilter, setCapFilter] = useState<'ALL' | 'SUPPORTED' | 'PARTIALLY_SUPPORTED' | 'UNSUPPORTED'>('ALL');
  const lastAutoCopiedCodeRef = useRef<string | null>(initialData?.pairingCode ?? null);
  const methodInitializedRef = useRef(Boolean(initialData?.connectionMethod));

  useEffect(() => {
    if (initialData && !wa) {
      setWa(initialData);
      if (initialData.phoneNumber) setPhoneInput(initialData.phoneNumber);
      if (!methodInitializedRef.current && initialData.connectionMethod) {
        setMethod(initialData.connectionMethod);
        methodInitializedRef.current = true;
      }
    }
  }, [initialData, wa]);

  const tryCopyCode = useCallback(async (code: string, silent = false) => {
    if (!code || typeof navigator === 'undefined' || !navigator.clipboard) {
      if (!silent) setAutoCopyHint('Copy the pairing code above before switching to WhatsApp.');
      return;
    }
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      setAutoCopyHint('Code copied — ready to paste in WhatsApp.');
      setTimeout(() => setCopiedCode(false), 2400);
    } catch {
      if (!silent) {
        setAutoCopyHint('Tap Copy Code above before opening WhatsApp.');
      }
    }
  }, []);

  const loadState = useCallback(async (manual = false) => {
    if (manual) setRefreshingState(true);
    try {
      const data = await apiFetch<WaConnectionState>('/api/whatsapp');
      setWa((prev) => {
        if (prev?.status !== 'connected' && data.status === 'connected') {
          onConnectedChange?.();
        }
        return data;
      });
      setPhoneInput((prev) => prev || data.phoneNumber || '');
      if (!methodInitializedRef.current && data.connectionMethod) {
        setMethod(data.connectionMethod);
        methodInitializedRef.current = true;
      }
      if (data.pairingCode && data.pairingCode !== lastAutoCopiedCodeRef.current) {
        lastAutoCopiedCodeRef.current = data.pairingCode;
        void tryCopyCode(data.pairingCode, true);
      }
    } catch {
      // ignore transient network glitches while polling
    } finally {
      if (manual) setRefreshingState(false);
    }
  }, [onConnectedChange, tryCopyCode]);

  const isPendingHandshake =
    wa?.status === 'initializing' ||
    wa?.status === 'connecting' ||
    wa?.status === 'waiting_qr' ||
    wa?.status === 'waiting_pairing_code' ||
    wa?.status === 'reconnecting';

  useEffect(() => {
    if (!initialData) {
      void loadState();
    }

    const intervalMs = isPendingHandshake
      ? isLiveWs
        ? 2600
        : 1500
      : isLiveWs
        ? 25_000
        : 12_000;

    const poll = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void loadState();
    }, intervalMs);

    const tick = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      setNowMs(Date.now());
    }, 1000);

    const onResume = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      setNowMs(Date.now());
      void loadState();
    };

    window.addEventListener('focus', onResume);
    window.addEventListener('online', onResume);
    document.addEventListener('visibilitychange', onResume);

    return () => {
      clearInterval(poll);
      clearInterval(tick);
      window.removeEventListener('focus', onResume);
      window.removeEventListener('online', onResume);
      document.removeEventListener('visibilitychange', onResume);
    };
  }, [initialData, loadState, isPendingHandshake, isLiveWs]);

  const cooldownLeftSec = Math.max(0, Math.ceil((lastRequestedAt + 5000 - nowMs) / 1000));

  async function startConnect(chosenMethod: 'pairing_code' | 'qr', explicitPhone?: string) {
    if (busy) return;
    const effectivePhone = (explicitPhone ?? phoneInput).trim();
    if (chosenMethod === 'pairing_code') {
      const digits = effectivePhone.replace(/\D/g, '').replace(/^0/, '254');
      if (digits.length < 10 || digits.length > 15) {
        setError('Enter your WhatsApp phone number with country code (e.g. 254712345678).');
        return;
      }
      if (explicitPhone) {
        setPhoneInput(explicitPhone);
        setMethod('pairing_code');
      }
    }
    if (cooldownLeftSec > 0 && wa?.status !== 'error') {
      setError(`Wait ${cooldownLeftSec}s before requesting a new ${chosenMethod === 'qr' ? 'QR code' : 'pairing code'}.`);
      return;
    }

    setBusyAction('connect');
    setError('');
    setAutoCopyHint('');
    setOpenAppNotice('');
    setLastRequestedAt(Date.now());
    try {
      const res = await apiFetch<{
        status?: string;
        pairingCode?: string | null;
        pairingCodeExpiresAt?: string | null;
        qr?: string | null;
        qrDataUrl?: string | null;
        qrExpiresAt?: string | null;
      }>('/api/whatsapp/connect', {
        method: 'POST',
        body: JSON.stringify({
          method: chosenMethod,
          phoneNumber: chosenMethod === 'pairing_code' ? effectivePhone : undefined,
        }),
      });
      if (res.pairingCode) {
        lastAutoCopiedCodeRef.current = res.pairingCode;
        void tryCopyCode(res.pairingCode, false);
      }
      setWa((prev) =>
        prev
          ? {
              ...prev,
              status: res.status || (res.qrDataUrl ? 'waiting_qr' : res.pairingCode ? 'waiting_pairing_code' : 'initializing'),
              connectionMethod: chosenMethod,
              pairingCode: res.pairingCode ?? (chosenMethod === 'pairing_code' ? prev.pairingCode : null),
              pairingCodeExpiresAt: res.pairingCodeExpiresAt ?? prev.pairingCodeExpiresAt,
              qrDataUrl: res.qrDataUrl ?? (chosenMethod === 'qr' ? prev.qrDataUrl : null),
              qrExpiresAt: res.qrExpiresAt ?? prev.qrExpiresAt,
              lastError: null,
            }
          : prev
      );
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start WhatsApp connection');
      await loadState();
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDisconnect() {
    if (busy) return;
    setBusyAction('disconnect');
    setError('');
    try {
      await apiFetch('/api/whatsapp/disconnect', { method: 'POST' });
      lastAutoCopiedCodeRef.current = null;
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Disconnect failed');
    } finally {
      setBusyAction(null);
    }
  }

  async function handleReconnect() {
    if (busy) return;
    setBusyAction('reconnect');
    setError('');
    setChannelNotice('');
    try {
      await apiFetch('/api/whatsapp/reconnect', { method: 'POST' });
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reconnect failed');
      await loadState();
    } finally {
      setBusyAction(null);
    }
  }

  async function handleEnsureChannel() {
    if (ensuringChannel) return;
    setEnsuringChannel(true);
    setError('');
    setChannelNotice('');
    try {
      const res = await apiFetch<{ status?: string; source?: string; detail?: string }>(
        '/api/whatsapp/channel/ensure',
        { method: 'POST' }
      );
      setChannelNotice(
        res.status === 'connected'
          ? 'WhatsApp line verified online and active.'
          : res.detail || `Channel check completed (${res.status || 'reconnecting'}).`
      );
      await loadState();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify WhatsApp channel');
    } finally {
      setEnsuringChannel(false);
    }
  }

  function handleOpenWhatsApp() {
    if (wa?.pairingCode) {
      void tryCopyCode(wa.pairingCode, true);
    }
    const { isAndroid } = getWhatsAppDeepLink();
    setOpenAppNotice(
      isAndroid
        ? 'Opening WhatsApp — go to Linked Devices → Link a Device → Link with phone number instead.'
        : 'Switch to WhatsApp → Settings → Linked Devices → Link with phone number instead.'
    );
  }

  const isConnected = wa?.status === 'connected';
  const isReconnecting = wa?.status === 'reconnecting' && !wa?.authAlert;
  const statusMeta = formatStatusLabel(wa?.status);
  const pairingLeftSec = wa?.pairingCodeExpiresAt
    ? Math.max(0, Math.floor((new Date(wa.pairingCodeExpiresAt).getTime() - nowMs) / 1000))
    : 0;
  const pairingExpired = Boolean(wa?.pairingCode && wa?.pairingCodeExpiresAt && pairingLeftSec <= 0);
  const qrLeftSec = wa?.qrExpiresAt
    ? Math.max(0, Math.floor((new Date(wa.qrExpiresAt).getTime() - nowMs) / 1000))
    : 0;
  const qrActive = Boolean(wa?.qrDataUrl) && (wa?.qrExpiresAt ? qrLeftSec > 0 : true);
  const { href: whatsappDeepLink } = getWhatsAppDeepLink();

  const resolvedCapabilities = resolveWhatsAppCapabilities(wa?.workerHealth?.capabilities);
  const filteredCaps =
    capFilter === 'ALL' ? resolvedCapabilities : resolvedCapabilities.filter((c) => c.support === capFilter);

  return (
    <div className="space-y-4">
      <section className="surface-card-accent rounded-2xl p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-4">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-[#0A0F17]">
              <MessageSquare className={`h-5 w-5 ${isConnected ? 'text-[#34D399]' : 'text-zinc-400'}`} />
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-base font-semibold text-white sm:text-lg">
                Connect Your WhatsApp
              </h2>
              <p className="truncate font-mono text-xs text-zinc-400">
                {wa?.phoneNumber
                  ? `${wa.accountName ? `${wa.accountName} · ` : ''}+${wa.phoneNumber}`
                  : 'Link once with Pairing Code or QR — stays active 24/7'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              disabled={refreshingState}
              onClick={() => void loadState(true)}
              aria-label="Refresh WhatsApp status"
              className="flex h-11 w-11 items-center justify-center rounded-xl border border-white/10 bg-[#0A0F17] text-zinc-300 transition-colors hover:border-[#10B981]/50 hover:text-[#34D399] disabled:opacity-60"
            >
              <RefreshCw className={`h-4 w-4 ${refreshingState ? 'animate-spin text-[#34D399]' : ''}`} />
            </button>
            <div className={`inline-flex items-center gap-1.5 text-xs font-semibold sm:text-sm ${statusMeta.toneClass}`}>
              {isConnected ? (
                <CheckCircle2 className="h-4 w-4" />
              ) : statusMeta.spinning ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <AlertCircle className="h-4 w-4" />
              )}
              <span>{statusMeta.label}</span>
            </div>
          </div>
        </div>

        {wa && !wa.workerConfigured && !isConnected && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/35 bg-amber-950/25 px-3.5 py-3 text-xs text-amber-200">
            <span>
              WhatsApp cloud server is waking up or standing by. Tap Refresh in a few seconds, or reach support.
            </span>
            <a
              href={WHATSAPP_HELP_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-[36px] items-center gap-1.5 font-semibold text-[#34D399] hover:underline"
            >
              <MessageCircle className="h-3.5 w-3.5" /> WhatsApp Help
            </a>
          </div>
        )}

        {wa?.authAlert && !isConnected && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-900/60 bg-red-950/30 px-3.5 py-3 text-xs text-red-200">
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-red-300">
                Session needs re-linking ({wa.authAlert.replace(/_/g, ' ')})
              </p>
              <p className="mt-0.5 text-red-200/85">
                {wa.authAlert === 'logged_out'
                  ? 'This link was removed from WhatsApp Linked Devices. Request a fresh code or QR below.'
                  : wa.authAlert === 'connection_replaced'
                    ? 'Another WhatsApp Web session replaced this link. Reconnect or pair again cleanly.'
                    : 'Authentication expired — link once more so auto-replies resume.'}
              </p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void startConnect(method)}
              className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-xl border border-red-400/40 bg-red-500/20 px-3.5 py-2 font-semibold text-white hover:bg-red-500/35 disabled:opacity-50"
            >
              {busyAction === 'connect' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {busyAction === 'connect' ? 'Re-Linking...' : 'Re-Link Device'}
            </button>
          </div>
        )}

        {!wa ? (
          <div className="mt-5">
            <CompactListSkeleton rows={3} />
          </div>
        ) : isConnected ? (
          <div className="mt-4 space-y-4 sm:mt-5">
            <div className="rounded-xl border border-[#10B981]/30 bg-[#10B981]/10 px-4 py-3 text-xs leading-relaxed text-[#34D399] sm:text-sm">
              Online 24/7 — your assistant keeps replying on WhatsApp automatically even when your phone or browser closes.
            </div>
            <div className="grid grid-cols-1 gap-3.5 border-b border-white/10 pb-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="min-w-0">
                <p className="text-xs text-zinc-400">WhatsApp Account</p>
                <p className="mt-1 break-words text-sm font-semibold text-white sm:text-base">
                  {wa.accountName || (wa.phoneNumber ? `+${wa.phoneNumber}` : 'Linked Device')}
                </p>
                {wa.phoneNumber && <p className="break-all font-mono text-xs text-zinc-400">+{wa.phoneNumber}</p>}
              </div>
              <div className="min-w-0">
                <p className="text-xs text-zinc-400">Link Method</p>
                <p className="mt-1 text-sm font-semibold text-white sm:text-base">
                  {wa.connectionMethod === 'qr' ? 'QR Code' : 'Pairing Code'}
                </p>
              </div>
              <div className="min-w-0">
                <p className="text-xs text-zinc-400">Last Connected</p>
                <p className="mt-1 break-words font-mono text-xs tabular-nums text-zinc-200 sm:text-sm">
                  {wa.lastConnectedAt ? new Date(wa.lastConnectedAt).toLocaleString() : 'Just now'}
                </p>
              </div>
              <div className="min-w-0">
                <p className="text-xs text-zinc-400">Cloud Sync</p>
                <p className="mt-1 break-words font-mono text-xs tabular-nums text-[#34D399] sm:text-sm">
                  {wa.lastActivityAt ? new Date(wa.lastActivityAt).toLocaleString() : 'Active 24/7'}
                </p>
              </div>
            </div>

            {channelNotice && (
              <p className="break-words rounded-xl border border-[#10B981]/30 bg-[#10B981]/10 px-3.5 py-2.5 text-xs text-[#34D399]">
                {channelNotice}
              </p>
            )}

            <div className="grid grid-cols-1 gap-2.5 sm:flex sm:flex-wrap">
              <button
                type="button"
                onClick={() => void handleEnsureChannel()}
                disabled={ensuringChannel || busy}
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-[#10B981]/40 bg-[#10B981]/10 px-4 py-2 text-xs font-semibold text-[#34D399] transition-colors hover:bg-[#10B981]/20 disabled:opacity-50 sm:w-auto"
              >
                {ensuringChannel ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
                {ensuringChannel ? 'Checking Line...' : 'Verify Line'}
              </button>
              <button
                type="button"
                onClick={handleReconnect}
                disabled={busy}
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-white/15 bg-[#0A0F17] px-4 py-2 text-xs font-semibold text-white transition-colors hover:border-[#10B981] disabled:opacity-50 sm:w-auto"
              >
                {busyAction === 'reconnect' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                {busyAction === 'reconnect' ? 'Reconnecting...' : 'Reconnect'}
              </button>
              <button
                type="button"
                onClick={handleDisconnect}
                disabled={busy}
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-red-900/60 bg-red-950/30 px-4 py-2 text-xs font-semibold text-red-400 transition-colors hover:bg-red-950/60 disabled:opacity-50 sm:w-auto"
              >
                {busyAction === 'disconnect' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Power className="h-3.5 w-3.5" />}
                {busyAction === 'disconnect' ? 'Disconnecting...' : 'Disconnect'}
              </button>
            </div>
          </div>
        ) : isReconnecting ? (
          <div className="mt-4 space-y-4">
            <div className="rounded-xl border border-amber-500/35 bg-amber-950/25 p-4 sm:p-5">
              <div className="flex items-start gap-3">
                <Loader2 className="mt-0.5 h-5 w-5 shrink-0 animate-spin text-amber-300" />
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-amber-200">Restoring your WhatsApp link...</p>
                  <p className="text-xs leading-relaxed text-zinc-300">
                    Your credentials are saved on the cloud worker. No need to scan again unless you want to switch phones.
                  </p>
                </div>
              </div>

              {channelNotice && (
                <p className="mt-3 rounded-lg border border-[#10B981]/30 bg-[#0A0F17] px-3 py-2 text-xs text-[#34D399]">
                  {channelNotice}
                </p>
              )}
              {(error || wa.lastError) && (
                <p className="mt-3 rounded-lg border border-red-900/60 bg-red-950/35 px-3 py-2 text-xs text-red-300">
                  {error || wa.lastError}
                </p>
              )}

              <div className="mt-4 flex flex-wrap gap-2.5">
                <button
                  type="button"
                  disabled={ensuringChannel || busy}
                  onClick={() => void handleEnsureChannel()}
                  className="neon-glow-btn inline-flex min-h-[44px] items-center gap-2 whitespace-nowrap rounded-xl bg-[#10B981] px-4 py-2 text-xs font-semibold text-[#04120B] disabled:opacity-50"
                >
                  {ensuringChannel ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                  {ensuringChannel ? 'Checking...' : 'Check Connection'}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleDisconnect}
                  className="inline-flex min-h-[44px] items-center gap-1.5 whitespace-nowrap rounded-xl border border-red-900/60 bg-red-950/30 px-4 py-2 text-xs font-semibold text-red-400 hover:bg-red-950/60 disabled:opacity-50"
                >
                  {busyAction === 'disconnect' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Power className="h-3.5 w-3.5" />}
                  {busyAction === 'disconnect' ? 'Resetting...' : 'Reset Link'}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            {wa.phoneNumber && !wa.pairingCode && !qrActive && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#10B981]/30 bg-[#10B981]/10 px-3.5 py-3">
                <div className="min-w-0 flex-1">
                  <p className="break-all text-xs font-semibold text-[#34D399]">
                    Saved Number: +{wa.phoneNumber}
                  </p>
                  <p className="mt-0.5 text-[11px] text-zinc-300">
                    Tap once for a fresh 8-character WhatsApp pairing code.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void startConnect('pairing_code', wa.phoneNumber || undefined)}
                  className="neon-glow-btn inline-flex min-h-[44px] w-full shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[#10B981] px-4 py-2 text-xs font-semibold text-[#04120B] disabled:opacity-50 sm:w-auto"
                >
                  {busyAction === 'connect' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Smartphone className="h-3.5 w-3.5" />}
                  {busyAction === 'connect' ? 'Requesting...' : `Relink +${wa.phoneNumber}`}
                </button>
              </div>
            )}

            <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-white/10 bg-[#0A0F17] p-1.5">
              <button
                type="button"
                onClick={() => {
                  setMethod('pairing_code');
                  setError('');
                }}
                className={`flex min-h-[44px] items-center justify-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-xs font-semibold transition-colors ${
                  method === 'pairing_code' ? 'bg-[#10B981] text-[#04120B]' : 'text-zinc-400 hover:text-white'
                }`}
              >
                <Smartphone className="h-4 w-4" /> Pairing Code
              </button>
              <button
                type="button"
                onClick={() => {
                  setMethod('qr');
                  setError('');
                }}
                className={`flex min-h-[44px] items-center justify-center gap-2 whitespace-nowrap rounded-lg px-3 py-2 text-xs font-semibold transition-colors ${
                  method === 'qr' ? 'bg-[#10B981] text-[#04120B]' : 'text-zinc-400 hover:text-white'
                }`}
              >
                <QrCode className="h-4 w-4" /> QR Code
              </button>
            </div>

            {method === 'pairing_code' ? (
              <div className="space-y-4">
                <div className="flex flex-col gap-2.5 sm:flex-row sm:gap-3">
                  <div className="min-w-0 flex-1">
                    <input
                      type="tel"
                      inputMode="tel"
                      placeholder="WhatsApp number (e.g. 254712345678)"
                      value={phoneInput}
                      onChange={(e) => setPhoneInput(e.target.value)}
                      className="glass-input min-h-[46px] w-full rounded-xl px-4 py-2.5 font-mono text-sm text-white placeholder:text-zinc-500"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={busy || (cooldownLeftSec > 0 && !pairingExpired && wa.status !== 'error')}
                    onClick={() => void startConnect('pairing_code')}
                    className="neon-glow-btn inline-flex min-h-[46px] items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-[#10B981] px-5 py-2.5 text-xs font-semibold text-[#04120B] transition-opacity hover:bg-[#34D399] disabled:opacity-50"
                  >
                    {busy ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" /> Getting Code...
                      </>
                    ) : pairingExpired ? (
                      <>
                        <RefreshCw className="h-4 w-4" /> New Pairing Code
                      </>
                    ) : wa.pairingCode ? (
                      <>
                        <RefreshCw className="h-4 w-4" />
                        {cooldownLeftSec > 0 ? `Wait (${cooldownLeftSec}s)` : 'New Code'}
                      </>
                    ) : (
                      'Get Pairing Code'
                    )}
                  </button>
                  {isPendingHandshake && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleDisconnect}
                      className="inline-flex min-h-[46px] items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-red-900/60 bg-red-950/30 px-4 py-2.5 text-xs font-semibold text-red-400 transition-colors hover:bg-red-950/60 disabled:opacity-50"
                    >
                      {busyAction === 'disconnect' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Power className="h-4 w-4" />}
                      {busyAction === 'disconnect' ? 'Cancelling...' : 'Cancel'}
                    </button>
                  )}
                </div>

                {(wa.status === 'initializing' || wa.status === 'connecting') && !wa.pairingCode && (
                  <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-white/10 bg-[#0A0F17] p-6 text-xs text-zinc-300">
                    <Loader2 className="h-6 w-6 animate-spin text-[#34D399]" />
                    <span>Requesting your 8-character WhatsApp pairing code...</span>
                  </div>
                )}

                {wa.pairingCode && (
                  <div
                    className={`rounded-xl border p-4 sm:p-5 ${
                      pairingExpired
                        ? 'border-amber-600/50 bg-amber-950/20'
                        : 'border-[#10B981]/40 bg-[#0A0F17]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
                      <span className="text-xs font-semibold text-zinc-200">
                        {pairingExpired ? 'Pairing Code Expired' : 'WhatsApp Pairing Code'}
                      </span>
                      <div className="flex items-center gap-2.5">
                        <span
                          className={`font-mono text-xs tabular-nums ${
                            pairingExpired ? 'font-semibold text-amber-300' : 'text-zinc-400'
                          }`}
                        >
                          {pairingLeftSec > 0 ? `${pairingLeftSec}s left` : 'Expired'}
                        </span>
                        <button
                          type="button"
                          onClick={() => void tryCopyCode(wa.pairingCode || '', false)}
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-white/15 bg-white/[0.05] px-3 py-1 text-xs font-medium text-[#34D399] hover:border-[#10B981]"
                        >
                          {copiedCode ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                          {copiedCode ? 'Copied' : 'Copy'}
                        </button>
                      </div>
                    </div>

                    <p
                      className={`my-4 break-all text-center font-mono text-2xl font-bold tracking-[0.12em] select-all sm:text-4xl sm:tracking-[0.22em] ${
                        pairingExpired ? 'text-zinc-500 line-through' : 'text-[#34D399]'
                      }`}
                    >
                      {wa.pairingCode}
                    </p>

                    {autoCopyHint && (
                      <p className="mb-3 text-center text-xs text-[#34D399]">{autoCopyHint}</p>
                    )}

                    <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-center">
                      {!pairingExpired ? (
                        <a
                          href={whatsappDeepLink}
                          onClick={handleOpenWhatsApp}
                          className="neon-glow-btn inline-flex min-h-[46px] items-center justify-center gap-2 rounded-xl bg-[#10B981] px-5 py-2.5 text-xs font-bold tracking-wide text-[#04120B]"
                        >
                          <ExternalLink className="h-4 w-4" /> OPEN WHATSAPP
                        </a>
                      ) : (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void startConnect('pairing_code')}
                          className="neon-glow-btn inline-flex min-h-[46px] items-center justify-center gap-2 rounded-xl bg-[#10B981] px-5 py-2.5 text-xs font-bold text-[#04120B] disabled:opacity-50"
                        >
                          <RefreshCw className="h-4 w-4" /> Generate Fresh Code
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setMethod('qr')}
                        className="inline-flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/[0.04] px-4 py-2.5 text-xs font-semibold text-zinc-200 hover:border-[#38BDF8] hover:text-[#38BDF8]"
                      >
                        <QrCode className="h-4 w-4" /> Switch to QR Code
                      </button>
                    </div>

                    {openAppNotice && (
                      <p className="mt-3 rounded-lg border border-[#38BDF8]/30 bg-[#38BDF8]/10 px-3 py-2 text-xs text-[#38BDF8]">
                        {openAppNotice}
                      </p>
                    )}

                    <ol className="mt-4 space-y-1.5 border-t border-white/10 pt-3 text-xs text-zinc-300">
                      <li>1. Open WhatsApp → Settings → <strong className="text-white">Linked Devices</strong></li>
                      <li>2. Tap <strong className="text-white">Link a Device</strong> → <strong className="text-[#34D399]">Link with phone number instead</strong></li>
                      <li>3. Enter the code above — your dashboard updates automatically as soon as it links.</li>
                    </ol>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-xs text-zinc-400">
                    Open WhatsApp → Linked Devices → Link a Device and scan the QR below
                  </p>
                  <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
                    {qrActive || wa.status === 'waiting_qr' || wa.status === 'initializing' ? (
                      <button
                        type="button"
                        disabled={busy || (cooldownLeftSec > 0 && qrLeftSec > 0)}
                        onClick={() => void startConnect('qr')}
                        className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-[#10B981]/50 bg-[#10B981]/12 px-4 py-2 text-xs font-semibold text-[#34D399] transition-colors hover:bg-[#10B981] hover:text-[#04120B] disabled:opacity-50 sm:w-auto"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
                        {busy ? 'Refreshing...' : cooldownLeftSec > 0 && qrLeftSec > 0 ? `Wait (${cooldownLeftSec}s)` : 'Refresh QR'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void startConnect('qr')}
                        className="neon-glow-btn inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-[#10B981] px-4 py-2 text-xs font-semibold text-[#04120B] disabled:opacity-50 sm:w-auto"
                      >
                        <QrCode className="h-4 w-4" />
                        {busy ? 'Generating...' : 'Generate QR Code'}
                      </button>
                    )}

                    {isPendingHandshake && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={handleDisconnect}
                        className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-red-900/60 bg-red-950/30 px-4 py-2 text-xs font-semibold text-red-400 transition-colors hover:bg-red-950/60 disabled:opacity-50 sm:w-auto"
                      >
                        {busyAction === 'disconnect' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Power className="h-4 w-4" />}
                        {busyAction === 'disconnect' ? 'Cancelling...' : 'Cancel'}
                      </button>
                    )}
                  </div>
                </div>

                {(wa.status === 'initializing' || wa.status === 'connecting') && !qrActive && (
                  <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-white/10 bg-[#0A0F17] p-8 text-xs text-zinc-400">
                    <Loader2 className="h-6 w-6 animate-spin text-[#34D399]" />
                    <span>Preparing live WhatsApp QR code...</span>
                  </div>
                )}

                {wa.qrDataUrl && (
                  <div className="flex flex-col items-center gap-3 rounded-xl border border-[#10B981]/30 bg-[#0A0F17] p-5">
                    <div className={`rounded-xl bg-white p-3 ${!qrActive ? 'opacity-40 grayscale' : ''}`}>
                      <img src={wa.qrDataUrl} alt="WhatsApp Link QR Code" className="h-52 w-52" />
                    </div>
                    <p className={`font-mono text-xs tabular-nums ${qrActive ? 'text-zinc-300' : 'font-semibold text-amber-300'}`}>
                      {qrLeftSec > 0
                        ? `Expires in ${qrLeftSec}s`
                        : 'QR expired — tap Refresh QR or switch to Pairing Code'}
                    </p>
                  </div>
                )}
              </div>
            )}

            {wa.status === 'error' && !busy && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleReconnect}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-white/15 bg-[#0A0F17] px-4 py-2 text-xs font-semibold text-white hover:border-[#10B981]"
                >
                  <RefreshCw className="h-3.5 w-3.5" /> Retry Connection
                </button>
              </div>
            )}

            {(error || wa.lastError) && (
              <p className="rounded-xl border border-red-900/60 bg-red-950/35 px-3.5 py-2.5 text-xs text-red-400">
                {error || wa.lastError}
              </p>
            )}
          </div>
        )}
      </section>

      {/* Collapsible Supported Features */}
      <section className="surface-card rounded-2xl p-4 sm:p-5">
        <button
          type="button"
          onClick={() => setShowCapabilities((v) => !v)}
          className="flex min-h-[44px] w-full items-center justify-between gap-3 text-left"
        >
          <div>
            <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-white">
              <ShieldCheck className="h-4 w-4 text-[#38BDF8]" /> WhatsApp Feature Support
            </h3>
            <p className="mt-0.5 text-xs text-zinc-400">
              Live capabilities supported on your connected WhatsApp session.
            </p>
          </div>
          <span className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-white/15 px-3 py-1.5 text-xs font-semibold text-zinc-200">
            {showCapabilities ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            {showCapabilities ? 'Hide' : 'View'}
          </span>
        </button>

        {showCapabilities && (
          <div className="mt-4 space-y-3 border-t border-white/10 pt-4">
            <div className="flex flex-wrap gap-1.5 text-xs">
              {(
                [
                  { id: 'ALL', label: 'All' },
                  { id: 'SUPPORTED', label: 'Supported' },
                  { id: 'PARTIALLY_SUPPORTED', label: 'Partial' },
                  { id: 'UNSUPPORTED', label: 'Upcoming' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setCapFilter(f.id)}
                  className={`min-h-[36px] rounded-lg px-3 py-1.5 font-medium transition-colors ${
                    capFilter === f.id
                      ? 'bg-[#10B981] font-semibold text-[#04120B]'
                      : 'border border-white/10 bg-[#0A0F17] text-zinc-300 hover:border-white/25'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <div className="grid gap-2.5 sm:grid-cols-2">
              {filteredCaps.map((cap) => {
                const badge = formatCapabilityBadge(cap.support);
                return (
                  <div
                    key={cap.id}
                    className="min-w-0 rounded-xl border border-white/10 bg-[#0A0F17] p-3 text-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <span className="font-mono text-[10px] uppercase text-zinc-500">{cap.category}</span>
                        <p className="break-words font-semibold text-white">{cap.feature}</p>
                      </div>
                      <span className={`shrink-0 font-mono text-[10px] font-semibold uppercase ${badge.cls}`}>
                        {badge.label}
                      </span>
                    </div>
                    <p className="mt-1.5 break-words leading-relaxed text-zinc-400">{cap.notes}</p>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>

      <div className="surface-card rounded-2xl p-4 text-sm text-zinc-400 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="flex items-center gap-1.5 font-semibold text-white">
            <HelpCircle className="h-4 w-4 text-[#34D399]" /> Quick Linking Steps
          </p>
          <a
            href={WHATSAPP_HELP_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[36px] items-center gap-1.5 text-sm text-[#34D399] hover:underline"
          >
            <MessageCircle className="h-4 w-4" /> Support (+254 746 100 508)
          </a>
        </div>
        <ol className="mt-3 grid gap-2.5 text-xs sm:grid-cols-3 sm:text-sm">
          <li>1. Enter your number and tap Get Pairing Code (or switch to QR).</li>
          <li>2. Tap OPEN WHATSAPP → Linked Devices → Link with phone number instead.</li>
          <li>3. Your Free Plan stays active 24/7 even when your phone goes offline.</li>
        </ol>
      </div>
    </div>
  );
}
