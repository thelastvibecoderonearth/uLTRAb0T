import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  HelpCircle,
  KeyRound,
  Loader2,
  Lock,
  MessageCircle,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { apiFetch, setAuthToken } from '../lib/api';
import TextSizeControl from './TextSizeControl';

export interface SessionUser {
  id: string;
  email: string | null;
  fullName: string;
  phone: string | null;
  role: string;
  status: string;
}

export interface AuthSuccessOptions {
  redirectTo?: 'settings';
  mustSetPassword?: boolean;
}

interface AuthViewProps {
  mode: 'login' | 'register';
  onSwitchMode: (mode: 'login' | 'register' | 'landing') => void;
  onSuccess: (user: SessionUser, options?: AuthSuccessOptions) => void;
}

type RecoveryStep = 'identify' | 'code' | 'relink';

export default function AuthView({ mode, onSwitchMode, onSuccess }: AuthViewProps) {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  // Forgot Password + Last Connected WhatsApp Device Relink state
  const [forgotOpen, setForgotOpen] = useState(false);
  const [recoveryStep, setRecoveryStep] = useState<RecoveryStep>('identify');
  const [lastWaNumber, setLastWaNumber] = useState('');
  const [recoveryToken, setRecoveryToken] = useState('');
  const [maskedPhone, setMaskedPhone] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [relinkMode, setRelinkMode] = useState<'pairing_code' | 'qr'>('pairing_code');
  const [relinkStatusText, setRelinkStatusText] = useState('');
  const [copiedCode, setCopiedCode] = useState(false);
  const [recoveryBusy, setRecoveryBusy] = useState(false);

  const isRegister = mode === 'register';

  // Poll WhatsApp relink status when user is linking their last connected device
  useEffect(() => {
    if (!forgotOpen || recoveryStep !== 'relink' || !recoveryToken) return;
    let cancelled = false;

    const checkStatus = async () => {
      try {
        const res = await apiFetch<{
          verified?: boolean;
          status?: string;
          pairingCode?: string | null;
          qrDataUrl?: string | null;
          lastError?: string | null;
          token?: string;
          user?: SessionUser;
          mustSetPassword?: boolean;
          redirectTo?: 'settings';
        }>('/api/auth/forgot-password/relink-status', {
          method: 'POST',
          body: JSON.stringify({ recoveryToken }),
        });
        if (cancelled) return;

        if (res.pairingCode) setPairingCode(res.pairingCode);
        if (res.qrDataUrl) setQrDataUrl(res.qrDataUrl);
        if (res.status) setRelinkStatusText(res.status.replace(/_/g, ' '));
        if (res.lastError) setError(res.lastError);

        if (res.verified && res.user?.id) {
          if (res.token) setAuthToken(res.token);
          onSuccess(res.user, { redirectTo: 'settings', mustSetPassword: true });
        }
      } catch (err) {
        if (!cancelled && err instanceof Error) {
          setError(err.message);
        }
      }
    };

    const timer = setInterval(() => void checkStatus(), 1600);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [forgotOpen, recoveryStep, recoveryToken, onSuccess]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = identifier.trim();
    if (!cleaned || !password) {
      setError(
        isRegister
          ? 'Enter your mobile number and choose a password (6+ characters).'
          : 'Enter your phone number (or email) and password.'
      );
      return;
    }

    setError('');
    setLoading(true);
    try {
      const endpoint = isRegister ? '/api/auth/register' : '/api/auth/login';
      const payload = isRegister
        ? { phone: cleaned, password }
        : { identifier: cleaned, phone: cleaned, password };

      const res = await apiFetch<{ ok?: boolean; token?: string; user?: SessionUser }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (!res?.user || !res.user.id) {
        throw new Error('Sign-in succeeded without an active user session. Please try again.');
      }
      if (res.token) {
        setAuthToken(res.token);
      }
      onSuccess(res.user);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to continue. Check your credentials and try again.'
      );
    } finally {
      setLoading(false);
    }
  }

  async function startRecovery(preferredMode: 'auto' | 'relink') {
    const idVal = identifier.trim();
    const devVal = (lastWaNumber || identifier).trim();
    if (!idVal || !devVal) {
      setError('Enter your account phone/email and your last connected WhatsApp number.');
      return;
    }
    setError('');
    setRecoveryBusy(true);
    try {
      const res = await apiFetch<{
        recoveryToken: string;
        method: 'whatsapp_code' | 'relink';
        maskedPhone: string;
        pairingCode?: string | null;
        qrDataUrl?: string | null;
      }>('/api/auth/forgot-password/start', {
        method: 'POST',
        body: JSON.stringify({
          identifier: idVal,
          lastWhatsAppNumber: devVal,
          mode: preferredMode,
        }),
      });
      setRecoveryToken(res.recoveryToken);
      setMaskedPhone(res.maskedPhone || '');
      if (res.method === 'whatsapp_code') {
        setRecoveryStep('code');
      } else {
        setRelinkMode('pairing_code');
        setPairingCode(res.pairingCode ?? null);
        setQrDataUrl(res.qrDataUrl ?? null);
        setRelinkStatusText('waiting pairing code');
        setRecoveryStep('relink');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start password recovery.');
    } finally {
      setRecoveryBusy(false);
    }
  }

  async function switchRelinkMethod(nextMethod: 'pairing_code' | 'qr') {
    if (!recoveryToken || recoveryBusy) return;
    setError('');
    setRecoveryBusy(true);
    setRelinkMode(nextMethod);
    try {
      const res = await apiFetch<{
        status?: string;
        pairingCode?: string | null;
        qrDataUrl?: string | null;
      }>('/api/auth/forgot-password/relink-method', {
        method: 'POST',
        body: JSON.stringify({ recoveryToken, method: nextMethod }),
      });
      setPairingCode(res.pairingCode ?? null);
      setQrDataUrl(res.qrDataUrl ?? null);
      if (res.status) setRelinkStatusText(res.status.replace(/_/g, ' '));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to switch relink method.');
    } finally {
      setRecoveryBusy(false);
    }
  }

  async function verifyCodeSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!recoveryToken || !recoveryCode.trim()) {
      setError('Enter the 6-digit code sent to your WhatsApp.');
      return;
    }
    setError('');
    setRecoveryBusy(true);
    try {
      const res = await apiFetch<{
        token?: string;
        user?: SessionUser;
        mustSetPassword?: boolean;
        redirectTo?: 'settings';
      }>('/api/auth/forgot-password/verify-code', {
        method: 'POST',
        body: JSON.stringify({ recoveryToken, code: recoveryCode.trim() }),
      });
      if (!res?.user?.id) {
        throw new Error('Verification failed. Try again.');
      }
      if (res.token) setAuthToken(res.token);
      onSuccess(res.user, { redirectTo: 'settings', mustSetPassword: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid verification code.');
    } finally {
      setRecoveryBusy(false);
    }
  }

  async function copyPairingCode() {
    if (!pairingCode || typeof navigator === 'undefined' || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(pairingCode);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2500);
    } catch {
      // ignore
    }
  }

  function resetRecovery() {
    setForgotOpen(false);
    setRecoveryStep('identify');
    setRecoveryToken('');
    setRecoveryCode('');
    setPairingCode(null);
    setQrDataUrl(null);
    setRelinkStatusText('');
    setError('');
  }

  return (
    <div className="pt-safe pb-safe relative flex min-h-screen flex-col justify-center overflow-x-clip bg-[#080B10] bg-[radial-gradient(ellipse_80%_45%_at_50%_-10%,rgba(16,185,129,0.12),transparent_65%)] px-4 py-6 sm:px-6 sm:py-10">
      <div className="relative z-10 mx-auto w-full max-w-md space-y-4">
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => (forgotOpen ? resetRecovery() : onSwitchMode('landing'))}
            className="inline-flex min-h-[44px] items-center gap-2 text-sm font-medium text-slate-300 transition-colors hover:text-[#34D399]"
          >
            <ArrowLeft className="h-4 w-4" />
            {forgotOpen ? 'Back to Sign In' : 'Back to Ultimate Bot'}
          </button>
          <TextSizeControl compact />
        </div>

        {forgotOpen ? (
          <div className="surface-card-accent min-w-0 rounded-2xl p-4 sm:p-7">
            <div className="mb-5 flex items-center gap-3.5 border-b border-slate-400/15 pb-4">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-[#34D399]">
                <KeyRound className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <h1 className="font-display text-xl font-semibold tracking-tight text-[#F1F5F9]">
                  Recover Account Access
                </h1>
                <p className="mt-0.5 text-xs text-[#94A3B8] sm:text-sm">
                  Verify or relink your last connected WhatsApp number — then set a new password in Settings
                </p>
              </div>
            </div>

            {recoveryStep === 'identify' && (
              <div className="space-y-4">
                <div>
                  <label htmlFor="rec-id" className="mb-1.5 block text-sm font-medium text-[#CBD5E1]">
                    Account Phone Number or Email
                  </label>
                  <input
                    id="rec-id"
                    type="text"
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="e.g. 0712345678 or you@domain.com"
                    className="glass-input min-h-[48px] w-full rounded-xl px-4 py-3 font-mono text-base text-[#F1F5F9] placeholder:font-sans placeholder:text-slate-500"
                  />
                </div>

                <div>
                  <label htmlFor="rec-wa" className="mb-1.5 block text-sm font-medium text-[#CBD5E1]">
                    Last Connected WhatsApp Number
                  </label>
                  <input
                    id="rec-wa"
                    type="tel"
                    value={lastWaNumber}
                    onChange={(e) => setLastWaNumber(e.target.value)}
                    placeholder="Same or linked WhatsApp number (e.g. 254712345678)"
                    className="glass-input min-h-[48px] w-full rounded-xl px-4 py-3 font-mono text-base text-[#F1F5F9] placeholder:font-sans placeholder:text-slate-500"
                  />
                  <p className="mt-1 text-xs text-[#94A3B8]">
                    If your bot is online, we send a 6-digit code to WhatsApp. Otherwise, you can relink that exact device to log straight in.
                  </p>
                </div>

                {error && (
                  <div
                    role="alert"
                    className="flex items-start gap-2.5 rounded-xl border border-red-500/40 bg-red-950/45 px-3.5 py-2.5 text-sm text-red-200"
                  >
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                    <span>{error}</span>
                  </div>
                )}

                <div className="space-y-2.5 pt-1">
                  <button
                    type="button"
                    disabled={recoveryBusy}
                    onClick={() => void startRecovery('auto')}
                    className="neon-glow-btn inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#10B981] py-3 text-sm font-semibold text-[#04120B] transition-colors hover:bg-[#34D399] disabled:opacity-50"
                  >
                    {recoveryBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <MessageCircle className="h-4 w-4" />}
                    Send WhatsApp Code or Relink
                  </button>

                  <button
                    type="button"
                    disabled={recoveryBusy}
                    onClick={() => void startRecovery('relink')}
                    className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 py-2.5 text-xs font-semibold text-[#34D399] transition-colors hover:bg-emerald-500/20 disabled:opacity-50"
                  >
                    <Smartphone className="h-4 w-4" />
                    Relink Last Connected WhatsApp Device
                  </button>
                </div>
              </div>
            )}

            {recoveryStep === 'code' && (
              <form onSubmit={verifyCodeSubmit} className="space-y-4">
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-[#34D399]">
                  A 6-digit recovery code was sent to <span className="font-mono font-semibold">{maskedPhone}</span> on WhatsApp.
                </div>

                <div>
                  <label htmlFor="rec-code" className="mb-1.5 block text-sm font-medium text-[#CBD5E1]">
                    6-Digit WhatsApp Code
                  </label>
                  <input
                    id="rec-code"
                    type="text"
                    inputMode="numeric"
                    maxLength={8}
                    value={recoveryCode}
                    onChange={(e) => setRecoveryCode(e.target.value)}
                    placeholder="Enter 6-digit code"
                    className="glass-input min-h-[48px] w-full rounded-xl px-4 py-3 text-center font-mono text-xl tracking-[0.25em] text-[#F1F5F9] placeholder:text-sm placeholder:tracking-normal placeholder:text-slate-500"
                  />
                </div>

                {error && (
                  <div
                    role="alert"
                    className="flex items-start gap-2.5 rounded-xl border border-red-500/40 bg-red-950/45 px-3.5 py-2.5 text-sm text-red-200"
                  >
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                    <span>{error}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={recoveryBusy}
                  className="neon-glow-btn inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#10B981] py-3 text-sm font-semibold text-[#04120B] hover:bg-[#34D399] disabled:opacity-50"
                >
                  {recoveryBusy && <Loader2 className="h-4 w-4 animate-spin" />}
                  Verify &amp; Open Settings to Set Password
                </button>

                <button
                  type="button"
                  disabled={recoveryBusy}
                  onClick={() => void startRecovery('relink')}
                  className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl border border-slate-400/20 bg-[#0D121A] text-xs font-medium text-[#CBD5E1] hover:border-emerald-500/40 hover:text-[#34D399]"
                >
                  <Smartphone className="h-3.5 w-3.5" /> Didn&apos;t get code? Relink WhatsApp Device Instead
                </button>
              </form>
            )}

            {recoveryStep === 'relink' && (
              <div className="space-y-4">
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs leading-relaxed text-[#CBD5E1]">
                  Link <span className="font-mono font-semibold text-[#34D399]">{maskedPhone}</span> in WhatsApp →{' '}
                  <strong className="text-white">Linked Devices</strong>. Once connected, you will be signed in and sent straight to <strong className="text-white">Settings → Change Password</strong>.
                </div>

                <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-slate-400/15 bg-[#0D121A] p-1">
                  <button
                    type="button"
                    onClick={() => void switchRelinkMethod('pairing_code')}
                    className={`min-h-[40px] rounded-lg text-xs font-semibold transition-colors ${
                      relinkMode === 'pairing_code' ? 'bg-[#10B981] text-[#04120B]' : 'text-[#94A3B8] hover:text-white'
                    }`}
                  >
                    Pairing Code
                  </button>
                  <button
                    type="button"
                    onClick={() => void switchRelinkMethod('qr')}
                    className={`min-h-[40px] rounded-lg text-xs font-semibold transition-colors ${
                      relinkMode === 'qr' ? 'bg-[#10B981] text-[#04120B]' : 'text-[#94A3B8] hover:text-white'
                    }`}
                  >
                    QR Fallback
                  </button>
                </div>

                {relinkMode === 'pairing_code' ? (
                  pairingCode ? (
                    <div className="rounded-xl border border-emerald-500/35 bg-[#0D121A] p-4 text-center">
                      <div className="flex items-center justify-between text-xs text-[#94A3B8]">
                        <span>WhatsApp Pairing Code</span>
                        <button
                          type="button"
                          onClick={() => void copyPairingCode()}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-400/20 px-2.5 py-1 text-[11px] font-medium text-[#34D399] hover:border-emerald-500/50"
                        >
                          {copiedCode ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                          {copiedCode ? 'Copied' : 'Copy'}
                        </button>
                      </div>
                      <p className="my-3 break-all font-mono text-2xl font-bold tracking-[0.12em] text-[#34D399] select-all sm:text-3xl sm:tracking-[0.2em]">
                        {pairingCode}
                      </p>
                      <a
                        href="whatsapp://"
                        className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl bg-[#10B981] px-4 py-2 text-xs font-bold text-[#04120B] hover:bg-[#34D399]"
                      >
                        <ExternalLink className="h-4 w-4" /> OPEN WHATSAPP
                      </a>
                    </div>
                  ) : (
                    <div className="flex items-center justify-center gap-2 rounded-xl border border-slate-400/15 bg-[#0D121A] p-6 text-xs text-[#94A3B8]">
                      <Loader2 className="h-4 w-4 animate-spin text-[#34D399]" />
                      <span>Requesting pairing code for {maskedPhone}...</span>
                    </div>
                  )
                ) : qrDataUrl ? (
                  <div className="flex flex-col items-center gap-2 rounded-xl border border-emerald-500/30 bg-[#0D121A] p-4">
                    <div className="rounded-xl bg-white p-2.5">
                      <img src={qrDataUrl} alt="WhatsApp Recovery QR" className="h-48 w-48" />
                    </div>
                    <p className="text-xs text-[#94A3B8]">Scan with WhatsApp Linked Devices</p>
                  </div>
                ) : (
                  <div className="flex items-center justify-center gap-2 rounded-xl border border-slate-400/15 bg-[#0D121A] p-6 text-xs text-[#94A3B8]">
                    <QrCode className="h-4 w-4 text-[#34D399]" />
                    <span>Generating QR code...</span>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#94A3B8]">
                  <span className="inline-flex items-center gap-1.5">
                    <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-[#34D399]" />
                    Waiting for WhatsApp link ({relinkStatusText || 'checking'})
                  </span>
                  <button
                    type="button"
                    onClick={() => void switchRelinkMethod(relinkMode)}
                    className="shrink-0 font-semibold text-[#34D399] hover:underline"
                  >
                    Regenerate
                  </button>
                </div>

                {error && (
                  <div
                    role="alert"
                    className="flex items-start gap-2.5 rounded-xl border border-red-500/40 bg-red-950/45 px-3.5 py-2.5 text-sm text-red-200"
                  >
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                    <span>{error}</span>
                  </div>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="surface-card-accent min-w-0 rounded-2xl p-4 sm:p-7">
            <div className="mb-5 flex items-center gap-3.5 border-b border-slate-400/15 pb-4">
              <img src="/icon.svg" alt="Ultimate Bot" className="h-11 w-11 shrink-0 rounded-xl" />
              <div className="min-w-0">
                <h1 className="font-display text-xl font-semibold tracking-tight text-[#F1F5F9]">
                  {isRegister ? 'Create Your Bot Account' : 'Sign In to Ultimate Bot'}
                </h1>
                <p className="mt-0.5 text-sm text-[#94A3B8]">
                  {isRegister
                    ? 'Free plan included · Phone & password only'
                    : 'Sign in with your phone number or email'}
                </p>
              </div>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="auth-identifier"
                  className="mb-1.5 block text-sm font-medium text-[#CBD5E1]"
                >
                  {isRegister ? 'Phone Number (with country code)' : 'Phone Number or Email'}
                </label>
                <input
                  id="auth-identifier"
                  type={isRegister ? 'tel' : 'text'}
                  autoComplete="username"
                  required
                  placeholder={isRegister ? 'e.g. 0712345678 or 254712345678' : 'e.g. 0712345678 or you@domain.com'}
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  className="glass-input min-h-[48px] w-full rounded-xl px-4 py-3 font-mono text-base text-[#F1F5F9] placeholder:font-sans placeholder:text-slate-500"
                />
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label htmlFor="auth-password" className="block text-sm font-medium text-[#CBD5E1]">
                    Password
                  </label>
                  {!isRegister ? (
                    <button
                      type="button"
                      onClick={() => {
                        setError('');
                        setForgotOpen(true);
                        setRecoveryStep('identify');
                      }}
                      className="text-xs font-semibold text-[#34D399] hover:underline"
                    >
                      Forgot Password?
                    </button>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-[11px] text-[#94A3B8]">
                      <Lock className="h-3 w-3 text-[#34D399]" /> Encrypted session
                    </span>
                  )}
                </div>
                <div className="relative">
                  <input
                    id="auth-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete={isRegister ? 'new-password' : 'current-password'}
                    required
                    minLength={isRegister ? 6 : undefined}
                    placeholder={isRegister ? 'Minimum 6 characters' : 'Enter your password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="glass-input min-h-[48px] w-full rounded-xl py-3 pr-12 pl-4 text-base text-[#F1F5F9] placeholder:text-slate-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute inset-y-0 right-1.5 my-auto inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-white/[0.06] hover:text-white"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border border-red-500/40 bg-red-950/45 px-3.5 py-2.5 text-sm text-red-200"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                  <span>{error}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="neon-glow-btn inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#10B981] py-3 text-base font-semibold text-[#04120B] transition-all hover:bg-[#34D399] disabled:opacity-50"
              >
                {loading && <Loader2 className="h-4 w-4 animate-spin" />}
                {loading
                  ? 'Opening Workspace...'
                  : isRegister
                    ? 'Create Free Account'
                    : 'Sign In'}
              </button>
            </form>

            <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-400/15 pt-4 text-sm text-[#94A3B8]">
              <span>
                {isRegister ? 'Already have an account?' : 'New to Ultimate Bot?'}{' '}
                <button
                  type="button"
                  onClick={() => {
                    setError('');
                    onSwitchMode(isRegister ? 'login' : 'register');
                  }}
                  className="font-semibold text-[#34D399] hover:underline"
                >
                  {isRegister ? 'Sign In' : 'Create Account'}
                </button>
              </span>

              <a
                href="https://wa.me/254746100508?text=Hello%20Ultimate%20Bot%20Support%2C%20I%20need%20help%20signing%20in."
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[36px] items-center gap-1.5 text-[#CBD5E1] transition-colors hover:text-[#34D399]"
              >
                <MessageCircle className="h-4 w-4" /> Help
              </a>
            </div>
          </div>
        )}

        <div className="surface-card rounded-2xl p-4 text-sm text-[#CBD5E1]">
          <p className="flex items-center gap-1.5 font-semibold text-[#F1F5F9]">
            <HelpCircle className="h-4 w-4 text-[#34D399]" /> Quick Access Guide
          </p>
          <p className="mt-1.5 leading-relaxed text-[#94A3B8]">
            Use any Kenyan or international mobile format such as{' '}
            <span className="font-mono text-[#E2E8F0]">0712345678</span>,{' '}
            <span className="font-mono text-[#E2E8F0]">254712345678</span>, or your registered email. Forgot your
            password? Recover via your last connected WhatsApp number.
          </p>
        </div>
      </div>
    </div>
  );
}
