import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App';
import { initUiTextScale } from './lib/textScale';
import './index.css';

const PRELOAD_RELOAD_KEY = 'ub_preload_reloaded';

async function clearServiceWorkerCachesAndReload() {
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
    // ignore cleanup errors
  }
  window.location.reload();
}

function renderBootFallback(detail?: string) {
  const rootEl = document.getElementById('root');
  if (!rootEl || rootEl.dataset.appMounted === '1') return;

  rootEl.textContent = '';
  const wrap = document.createElement('div');
  wrap.className = 'flex min-h-screen items-center justify-center bg-[#080B10] px-4 text-center text-[#F1F5F9]';

  const card = document.createElement('div');
  card.className = 'glass-card w-full max-w-sm rounded-2xl p-6';

  const title = document.createElement('h1');
  title.className = 'font-display text-lg font-semibold text-white';
  title.textContent = 'Unable to Load Workspace';

  const desc = document.createElement('p');
  desc.className = 'mt-2 text-xs leading-relaxed text-[#94A3B8]';
  desc.textContent =
    detail || 'A cached file may be out of date after an update. Tap below to refresh cleanly.';

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className =
    'neon-glow-btn mt-5 inline-flex min-h-[44px] w-full items-center justify-center rounded-xl bg-[#10B981] px-4 py-2.5 text-sm font-semibold text-[#04120B] hover:bg-[#34D399]';
  btn.textContent = 'Refresh App';
  btn.onclick = () => {
    void clearServiceWorkerCachesAndReload();
  };

  card.append(title, desc, btn);
  wrap.appendChild(card);
  rootEl.appendChild(wrap);
}

if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    try {
      if (window.sessionStorage.getItem(PRELOAD_RELOAD_KEY) !== '1') {
        window.sessionStorage.setItem(PRELOAD_RELOAD_KEY, '1');
        window.location.reload();
        return;
      }
    } catch {
      // ignore storage errors
    }
    renderBootFallback('A newer version of Ultimate Bot was deployed. Refresh to load it.');
  });

  window.addEventListener('error', (event) => {
    const rootEl = document.getElementById('root');
    if (rootEl && rootEl.dataset.appMounted !== '1') {
      renderBootFallback(event.message || undefined);
    }
  });

  window.setTimeout(() => {
    const rootEl = document.getElementById('root');
    if (rootEl && rootEl.dataset.appMounted !== '1') {
      renderBootFallback('Startup took too long. Tap below to refresh with the latest files.');
    }
  }, 5000);
}

try {
  initUiTextScale();
} catch {
  // Non-fatal in restricted WebViews
}

try {
  registerSW({
    immediate: true,
    onRegisteredSW(_swUrl, registration) {
      if (registration) {
        void registration.update().catch(() => {});
      }
    },
    onRegisterError() {
      // Non-fatal in restricted WebViews or private contexts
    },
  });
} catch {
  // Ignore SW registration errors so the app always boots
}

const rootEl = document.getElementById('root');
if (rootEl) {
  try {
    createRoot(rootEl).render(<App />);
    try {
      window.sessionStorage.removeItem(PRELOAD_RELOAD_KEY);
    } catch {
      // ignore
    }
  } catch (err) {
    renderBootFallback(err instanceof Error ? err.message : undefined);
  }
}

