import { Component, type ComponentType, type ErrorInfo, type ReactNode, lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, apiFetch, setAuthToken } from './lib/api';
import { readLocalDraft, writeLocalDraft } from './lib/draftStorage';
import type { AuthSuccessOptions, SessionUser } from './components/AuthView';
import {
  AdminWorkspaceSkeleton,
  CustomerWorkspaceSkeleton,
} from './components/LoadingSkeletons';
import LandingView from './components/LandingView';
import NeonBootLoader from './components/NeonBootLoader';
import { OfflineIndicator } from './components/PWAInstallButton';

const CHUNK_RELOAD_KEY = 'ub_chunk_reloaded';

function lazyWithRetry<T extends ComponentType<any>>(factory: () => Promise<{ default: T }>) {
  return lazy(async () => {
    try {
      const mod = await factory();
      try {
        window.sessionStorage.removeItem(CHUNK_RELOAD_KEY);
      } catch {
        // ignore
      }
      return mod;
    } catch (err) {
      if (typeof window !== 'undefined') {
        let alreadyReloaded = false;
        try {
          alreadyReloaded = window.sessionStorage.getItem(CHUNK_RELOAD_KEY) === '1';
          if (!alreadyReloaded) {
            window.sessionStorage.setItem(CHUNK_RELOAD_KEY, '1');
            window.location.reload();
          }
        } catch {
          // ignore
        }
      }
      throw err;
    }
  });
}

class AppErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean }> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[Ultimate Bot] Render error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-[#080B10] px-4 text-center text-[#F1F5F9]">
          <div className="glass-card w-full max-w-sm rounded-2xl p-6">
            <img src="/icon.svg" alt="Ultimate Bot" className="mx-auto h-11 w-11 rounded-xl" />
            <h1 className="mt-4 font-display text-lg font-semibold text-white">App Updated or Interrupted</h1>
            <p className="mt-2 text-xs leading-relaxed text-[#94A3B8]">
              Reload to fetch the latest Ultimate Bot interface.
            </p>
            <button
              type="button"
              onClick={() => {
                void (async () => {
                  try {
                    if ('serviceWorker' in navigator) {
                      const regs = await navigator.serviceWorker.getRegistrations();
                      await Promise.all(regs.map((r) => r.unregister()));
                    }
                    if ('caches' in window) {
                      const names = await window.caches.keys();
                      await Promise.all(names.map((n) => window.caches.delete(n)));
                    }
                  } catch {
                    // ignore
                  }
                  window.location.reload();
                })();
              }}
              className="neon-glow-btn mt-5 inline-flex min-h-[44px] w-full items-center justify-center rounded-xl bg-[#10B981] px-4 py-2.5 text-sm font-semibold text-[#04120B] hover:bg-[#34D399]"
            >
              Reload App
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

class QuietBoundary extends Component<{ children: ReactNode }, { hasError: boolean }> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  componentDidCatch() {
    // Keep floating helper failure silent
  }

  render() {
    return this.state.hasError ? null : this.props.children;
  }
}

const AuthView = lazyWithRetry(() => import('./components/AuthView'));
const CustomerDashboard = lazyWithRetry(() => import('./components/CustomerDashboard'));
const AdminDashboard = lazyWithRetry(() => import('./components/AdminDashboard'));
const HelperAiWidget = lazyWithRetry(() => import('./components/HelperAiWidget'));

type AppView = 'landing' | 'login' | 'register' | 'dashboard' | 'admin';

const SESSION_HINT_KEY = 'ub_session_hint';
const POST_AUTH_TAB_KEY = 'ub_post_auth_tab';

function initialViewFromPath(): AppView {
  if (typeof window === 'undefined') return 'landing';
  const p = window.location.pathname.replace(/\/+$/, '') || '/';
  if (p === '/login') return 'login';
  if (p === '/register') return 'register';
  if (p === '/dashboard') return 'dashboard';
  if (p === '/admin') return 'admin';
  return 'landing';
}

export default function App() {
  const [view, setView] = useState<AppView>(initialViewFromPath);
  const [user, setUser] = useState<SessionUser | null>(
    () => readLocalDraft<SessionUser>(SESSION_HINT_KEY)?.data ?? null
  );
  const [checkingSession, setCheckingSession] = useState(true);
  const [mustSetPassword, setMustSetPassword] = useState(false);
  const [forceSettingsTab, setForceSettingsTab] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return window.sessionStorage.getItem(POST_AUTH_TAB_KEY) === 'settings';
    } catch {
      return false;
    }
  });
  const authEpochRef = useRef(0);

  const navigate = useCallback((next: AppView, replace = false) => {
    setView(next);
    const path = next === 'landing' ? '/' : `/${next}`;
    if (typeof window !== 'undefined' && window.location.pathname !== path) {
      if (replace) {
        window.history.replaceState({}, '', path);
      } else {
        window.history.pushState({}, '', path);
      }
    }
  }, []);

  useEffect(() => {
    const rootEl = document.getElementById('root');
    if (rootEl) rootEl.dataset.appMounted = '1';
    const onPopState = () => setView(initialViewFromPath());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Keep URL synced when an authenticated user lands on /login or /register
  useEffect(() => {
    if (user && (view === 'login' || view === 'register')) {
      if (forceSettingsTab || mustSetPassword) {
        navigate('dashboard', true);
      } else {
        navigate(user.role === 'admin' ? 'admin' : 'dashboard', true);
      }
    }
  }, [user, view, navigate, forceSettingsTab, mustSetPassword]);

  useEffect(() => {
    let active = true;
    const epochAtStart = authEpochRef.current;
    apiFetch<{ authenticated?: boolean; user: SessionUser | null; mustSetPassword?: boolean }>('/api/auth/me')
      .then((res) => {
        if (!active || authEpochRef.current !== epochAtStart) return;
        if (res.user && res.user.id) {
          setUser(res.user);
          setMustSetPassword(Boolean(res.mustSetPassword));
          if (res.mustSetPassword) {
            setForceSettingsTab(true);
          }
          writeLocalDraft(SESSION_HINT_KEY, res.user, false);
        } else {
          setAuthToken(null);
          setUser(null);
          setMustSetPassword(false);
          writeLocalDraft(SESSION_HINT_KEY, null, false);
        }
      })
      .catch((err) => {
        if (!active || authEpochRef.current !== epochAtStart) return;
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          setAuthToken(null);
          setUser(null);
          setMustSetPassword(false);
          writeLocalDraft(SESSION_HINT_KEY, null, false);
        }
      })
      .finally(() => {
        if (active && authEpochRef.current === epochAtStart) {
          setCheckingSession(false);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const handleAuthSuccess = useCallback(
    (authed: SessionUser, options?: AuthSuccessOptions) => {
      authEpochRef.current += 1;
      setCheckingSession(false);
      setUser(authed);
      writeLocalDraft(SESSION_HINT_KEY, authed, false);

      if (options?.redirectTo === 'settings' || options?.mustSetPassword) {
        setMustSetPassword(Boolean(options?.mustSetPassword));
        setForceSettingsTab(true);
        try {
          window.sessionStorage.setItem(POST_AUTH_TAB_KEY, 'settings');
        } catch {
          // ignore
        }
        navigate('dashboard');
        return;
      }

      navigate(authed.role === 'admin' ? 'admin' : 'dashboard');
    },
    [navigate]
  );

  const handlePasswordUpdated = useCallback(() => {
    setMustSetPassword(false);
    setForceSettingsTab(false);
    try {
      window.sessionStorage.removeItem(POST_AUTH_TAB_KEY);
    } catch {
      // ignore
    }
  }, []);

  const handleLogout = useCallback(async () => {
    authEpochRef.current += 1;
    await apiFetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    setAuthToken(null);
    setUser(null);
    setMustSetPassword(false);
    setForceSettingsTab(false);
    try {
      window.sessionStorage.removeItem(POST_AUTH_TAB_KEY);
    } catch {
      // ignore
    }
    writeLocalDraft(SESSION_HINT_KEY, null, false);
    navigate('login');
  }, [navigate]);

  let content: React.ReactNode;
  let suspenseFallback: React.ReactNode = <CustomerWorkspaceSkeleton />;

  if (view === 'landing') {
    suspenseFallback = <NeonBootLoader label="Opening Ultimate Bot..." sublabel="Loading overview" />;
    content = (
      <LandingView
        isAuthenticated={Boolean(user)}
        isAdmin={user?.role === 'admin'}
        onNavigate={(v) => navigate(v)}
      />
    );
  } else if (view === 'login' || view === 'register') {
    if (user) {
      suspenseFallback = user.role === 'admin' && !forceSettingsTab ? <AdminWorkspaceSkeleton /> : <CustomerWorkspaceSkeleton />;
      content =
        user.role === 'admin' && !forceSettingsTab && !mustSetPassword ? (
          <AdminDashboard onBackToClient={() => navigate('dashboard')} onLogout={handleLogout} />
        ) : (
          <CustomerDashboard
            user={user}
            onLogout={handleLogout}
            onOpenAdmin={user.role === 'admin' ? () => navigate('admin') : undefined}
            initialTabOverride={forceSettingsTab || mustSetPassword ? 'settings' : undefined}
            mustSetPassword={mustSetPassword}
            onPasswordUpdated={handlePasswordUpdated}
          />
        );
    } else {
      suspenseFallback = <NeonBootLoader label="Opening Sign In..." sublabel="Almost ready" />;
      content = (
        <AuthView
          mode={view}
          onSwitchMode={(m) => navigate(m)}
          onSuccess={handleAuthSuccess}
        />
      );
    }
  } else if (view === 'admin') {
    suspenseFallback = <AdminWorkspaceSkeleton />;
    if (!user && checkingSession) {
      content = <AdminWorkspaceSkeleton />;
    } else if (!user) {
      content = (
        <AuthView
          mode="login"
          onSwitchMode={(m) => navigate(m)}
          onSuccess={handleAuthSuccess}
        />
      );
    } else if (user.role === 'admin') {
      content = <AdminDashboard onBackToClient={() => navigate('dashboard')} onLogout={handleLogout} />;
    } else {
      suspenseFallback = <CustomerWorkspaceSkeleton />;
      content = (
        <CustomerDashboard
          user={user}
          onLogout={handleLogout}
          initialTabOverride={forceSettingsTab || mustSetPassword ? 'settings' : undefined}
          mustSetPassword={mustSetPassword}
          onPasswordUpdated={handlePasswordUpdated}
        />
      );
    }
  } else {
    suspenseFallback = <CustomerWorkspaceSkeleton />;
    if (!user && checkingSession) {
      content = <CustomerWorkspaceSkeleton />;
    } else if (!user) {
      content = (
        <AuthView
          mode="login"
          onSwitchMode={(m) => navigate(m)}
          onSuccess={handleAuthSuccess}
        />
      );
    } else {
      content = (
        <CustomerDashboard
          user={user}
          onLogout={handleLogout}
          onOpenAdmin={user.role === 'admin' ? () => navigate('admin') : undefined}
          initialTabOverride={forceSettingsTab || mustSetPassword ? 'settings' : undefined}
          mustSetPassword={mustSetPassword}
          onPasswordUpdated={handlePasswordUpdated}
        />
      );
    }
  }

  return (
    <AppErrorBoundary>
      <OfflineIndicator />
      <Suspense fallback={suspenseFallback}>{content}</Suspense>
      <QuietBoundary>
        <Suspense fallback={null}>
          <HelperAiWidget contextHint={view} />
        </Suspense>
      </QuietBoundary>
    </AppErrorBoundary>
  );
}
