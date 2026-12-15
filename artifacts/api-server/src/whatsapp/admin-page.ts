export const securityHeaders = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy':
    "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

export const pwaManifest = JSON.stringify({
  id: '/',
  name: 'Ultimate Bot WhatsApp Worker',
  short_name: 'UltimateBot',
  description: 'Operations console and multi-device WhatsApp worker workspace backed by Neon PostgreSQL.',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  display_override: ['standalone', 'minimal-ui'],
  orientation: 'portrait-primary',
  background_color: '#080b0f',
  theme_color: '#080b0f',
  icons: [
    {
      src: '/pwa-192x192.png',
      sizes: '192x192',
      type: 'image/png',
      purpose: 'any',
    },
    {
      src: '/pwa-512x512.png',
      sizes: '512x512',
      type: 'image/png',
      purpose: 'any',
    },
    {
      src: '/pwa-maskable-512x512.png',
      sizes: '512x512',
      type: 'image/png',
      purpose: 'maskable',
    },
    {
      src: '/icon.svg',
      sizes: 'any',
      type: 'image/svg+xml',
      purpose: 'any',
    },
  ],
});

export const appIconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="112" fill="#080b0f"/>
  <rect x="20" y="20" width="472" height="472" rx="96" fill="none" stroke="#1e293b" stroke-width="8"/>
  <path d="M256 100c-91.7 0-166 65.6-166 146.5 0 32.1 12.2 61.7 33 85.7L102 422l97.2-28.4A184 184 0 0 0 256 393c91.7 0 166-65.6 166-146.5S347.7 100 256 100Z" fill="#10b981"/>
  <circle cx="198" cy="246" r="15" fill="#080b0f"/>
  <circle cx="256" cy="246" r="15" fill="#080b0f"/>
  <circle cx="314" cy="246" r="15" fill="#080b0f"/>
</svg>`;

export const serviceWorkerScript = `const CACHE_NAME = "ultimate-bot-shell-v7";
const STATIC_ASSETS = [
  "/manifest.webmanifest",
  "/pwa-192x192.png",
  "/pwa-512x512.png",
  "/pwa-maskable-512x512.png",
  "/apple-touch-icon.png",
  "/icon.svg"
];

function offlineHtmlFallback() {
  return new Response(
    "<!doctype html><html><head><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1,viewport-fit=cover'><title>UltimateBot Offline</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#080b0f;color:#f1f5f9;font-family:system-ui,sans-serif;padding:24px;text-align:center}main{max-width:440px;padding:28px 24px;border:1px solid rgba(255,255,255,.1);border-radius:16px;background:#0e1319}h1{margin:0 0 10px;font-size:22px;color:#34d399}p{margin:0 0 18px;color:#94a3b8;font-size:15px;line-height:1.55}button{min-height:46px;padding:0 20px;border:1px solid #10b981;border-radius:10px;background:#10b981;color:#04150e;font-size:15px;font-weight:700;cursor:pointer}</style></head><body><main><h1>Offline Shell Ready</h1><p>No connection was detected and no cached console snapshot is saved on this device yet. Reconnect once and reload to store the offline workspace.</p><button onclick='location.reload()'>Retry Connection</button></main></body></html>",
    { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } }
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(STATIC_ASSETS))
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "CLEAR_AUTH_CACHE") {
    event.waitUntil(
      caches.open(CACHE_NAME).then((cache) => cache.delete("/")).catch(() => {})
    );
  }
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith("/admin/api/") || url.pathname.startsWith("/internal/") || url.pathname === "/health") {
    event.respondWith(
      fetch(event.request, { cache: "no-store" }).catch(() =>
        new Response(
          JSON.stringify({
            ok: false,
            offline: true,
            error: "Offline mode — changes remain saved locally and will sync when online."
          }),
          {
            status: 503,
            headers: { "Content-Type": "application/json; charset=utf-8" }
          }
        )
      )
    );
    return;
  }

  if (STATIC_ASSETS.includes(url.pathname)) {
    event.respondWith(
      caches.match(event.request).then((cached) => {
        const networkFetch = fetch(event.request)
          .then((response) => {
            if (response && response.ok) {
              const copy = response.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy)).catch(() => {});
            }
            return response;
          })
          .catch(() => cached);
        return cached || networkFetch;
      })
    );
    return;
  }

  if (url.pathname === "/" || url.pathname === "/login") {
    event.respondWith(
      fetch(event.request, { cache: "no-store" })
        .then((response) => {
          if (response && response.ok && response.type === "basic") {
            let finalPath = url.pathname;
            try {
              finalPath = new URL(response.url).pathname;
            } catch {}
            if (finalPath === "/" || finalPath === "/login") {
              const copy = response.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(finalPath, copy)).catch(() => {});
            }
          }
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE_NAME);
          if (url.pathname === "/") {
            const matchedAdmin = await cache.match("/");
            if (matchedAdmin) return matchedAdmin;
          }
          const matchedLogin = await cache.match("/login");
          if (matchedLogin) return matchedLogin;
          return offlineHtmlFallback();
        })
    );
    return;
  }

  event.respondWith(
    fetch(event.request, { cache: "no-store" }).catch(async () => {
      const cached = await caches.match(event.request);
      return cached || offlineHtmlFallback();
    })
  );
});`;

const sharedHeadMeta = `  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#080b0f">
  <meta name="mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-title" content="UltimateBot">
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
  <meta name="description" content="Operations console and multi-device WhatsApp worker workspace backed by Neon PostgreSQL.">
  <link rel="manifest" href="/manifest.webmanifest">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  <link rel="icon" href="/pwa-192x192.png" sizes="192x192" type="image/png">`;

const sharedStyles = `  <style>
    :root {
      color-scheme: dark;
      --bg: #080b0f;
      --surface: #0e1319;
      --surface-elevated: #131a22;
      --surface-inset: #0a0e13;
      --border: rgba(255, 255, 255, 0.08);
      --border-strong: rgba(255, 255, 255, 0.16);
      --border-focus: #10b981;
      --text: #f1f5f9;
      --text-secondary: #cbd5e1;
      --text-muted: #94a3b8;
      --text-dim: #64748b;
      --accent: #10b981;
      --accent-hover: #34d399;
      --accent-soft: rgba(16, 185, 129, 0.12);
      --accent-ink: #04150e;
      --warn: #f59e0b;
      --warn-soft: rgba(245, 158, 11, 0.12);
      --danger: #ef4444;
      --danger-border: rgba(239, 68, 68, 0.42);
      --danger-bg: rgba(239, 68, 68, 0.10);
      --danger-text: #fecaca;
      --font-sans: "Plus Jakarta Sans", "Outfit", "DM Sans", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      --font-mono: "JetBrains Mono", "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      --ease-out: cubic-bezier(0.16, 1, 0.3, 1);
      font-family: var(--font-sans);
      background: var(--bg);
      color: var(--text);
    }

    *, *::before, *::after { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    html, body {
      margin: 0;
      padding: 0;
      overflow-x: clip;
      -webkit-text-size-adjust: 100%;
    }
    html { scroll-behavior: smooth; }
    body {
      min-height: 100vh;
      min-height: 100dvh;
      overscroll-behavior-y: contain;
      background:
        radial-gradient(920px 360px at 50% -10%, rgba(16, 185, 129, 0.08), transparent 65%),
        var(--bg);
      color: var(--text);
      font-size: 15px;
      line-height: 1.55;
      letter-spacing: 0.005em;
      -webkit-font-smoothing: antialiased;
    }

    .tabular { font-variant-numeric: tabular-nums; }
    .mono { font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
    .hidden { display: none !important; }

    button, input, select, textarea { font: inherit; color: inherit; }
    button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      min-height: 42px;
      padding: 0 16px;
      border: 1px solid var(--border-strong);
      border-radius: 10px;
      background: var(--surface-elevated);
      color: var(--text);
      font-size: 14px;
      font-weight: 600;
      white-space: nowrap;
      flex-shrink: 0;
      cursor: pointer;
      transition: background 160ms var(--ease-out), border-color 160ms var(--ease-out), color 160ms var(--ease-out), transform 120ms var(--ease-out);
    }
    button:hover:not(:disabled) {
      border-color: rgba(255, 255, 255, 0.28);
      background: #18212c;
    }
    button:active:not(:disabled) { transform: scale(0.985); }
    button:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible, summary:focus-visible {
      outline: 2px solid var(--border-focus);
      outline-offset: 2px;
    }
    button:disabled { opacity: 0.45; cursor: not-allowed; transform: none; }

    .btn-primary {
      border-color: var(--accent);
      background: var(--accent);
      color: var(--accent-ink);
      font-weight: 700;
    }
    .btn-primary:hover:not(:disabled) {
      background: var(--accent-hover);
      border-color: var(--accent-hover);
    }
    .btn-ghost {
      background: transparent;
      border-color: var(--border);
      color: var(--text-secondary);
    }
    .btn-ghost:hover:not(:disabled) {
      background: rgba(255, 255, 255, 0.04);
      border-color: var(--border-strong);
      color: var(--text);
    }
    .btn-danger {
      border-color: var(--danger-border);
      background: var(--danger-bg);
      color: var(--danger-text);
    }
    .btn-danger:hover:not(:disabled) {
      border-color: var(--danger);
      background: rgba(239, 68, 68, 0.18);
    }
    .btn-sm {
      min-height: 36px;
      padding: 0 12px;
      font-size: 13px;
      border-radius: 8px;
    }
    .btn-lg { min-height: 48px; padding: 0 20px; font-size: 15px; }

    input, select, textarea {
      width: 100%;
      min-height: 44px;
      padding: 10px 13px;
      border: 1px solid var(--border-strong);
      border-radius: 10px;
      background: var(--surface-inset);
      color: var(--text);
      font-size: 14.5px;
      line-height: 1.45;
      transition: border-color 160ms var(--ease-out), background 160ms var(--ease-out);
    }
    input:hover, select:hover, textarea:hover { border-color: rgba(255, 255, 255, 0.24); }
    textarea {
      min-height: 104px;
      resize: vertical;
      font-family: var(--font-mono);
      font-size: 13.5px;
    }
    input.pin-input {
      min-height: 50px;
      font-family: var(--font-mono);
      font-size: 17px;
      letter-spacing: 0.12em;
    }
    input::placeholder, textarea::placeholder { color: var(--text-dim); }
    label {
      display: block;
      margin: 0 0 6px;
      color: var(--text-secondary);
      font-size: 13.5px;
      font-weight: 600;
    }
    .field-doc {
      margin: 6px 0 0;
      color: var(--text-muted);
      font-size: 12.5px;
      line-height: 1.45;
    }
    .input-row { display: flex; gap: 8px; align-items: stretch; }
    .input-row input { flex: 1; min-width: 0; }
    .input-row button { flex: none; min-width: 76px; min-height: 44px; }

    input[type="checkbox"] {
      width: 18px;
      height: 18px;
      min-height: 18px;
      margin: 0;
      accent-color: var(--accent);
      flex: none;
      cursor: pointer;
    }
    .checkline {
      display: flex;
      align-items: center;
      gap: 10px;
      min-height: 44px;
      margin: 0;
      padding: 10px 13px;
      border: 1px solid var(--border-strong);
      border-radius: 10px;
      background: var(--surface-inset);
      color: var(--text);
      font-size: 14px;
      font-weight: 500;
      cursor: pointer;
    }

    code {
      font-family: var(--font-mono);
      font-size: 0.9em;
      color: #6ee7b7;
    }

    .btn-spinner {
      width: 14px;
      height: 14px;
      flex: none;
      border: 2px solid currentColor;
      border-right-color: transparent;
      border-radius: 50%;
      display: inline-block;
      animation: ub-spin 0.65s linear infinite;
    }
    @keyframes ub-spin { to { transform: rotate(360deg); } }

    .notice {
      display: none;
      margin-top: 14px;
      padding: 12px 14px;
      border: 1px solid rgba(16, 185, 129, 0.35);
      border-radius: 10px;
      background: rgba(16, 185, 129, 0.08);
      color: #d1fae5;
      font-size: 13.5px;
      line-height: 1.5;
    }
    .notice.error {
      border-color: var(--danger-border);
      background: var(--danger-bg);
      color: var(--danger-text);
    }
    .notice.visible { display: block; }

    .offline-banner {
      margin-bottom: 16px;
      padding: 12px 14px;
      border: 1px solid rgba(245, 158, 11, 0.35);
      border-radius: 10px;
      background: rgba(245, 158, 11, 0.09);
      color: #fef3c7;
      font-size: 13.5px;
      line-height: 1.5;
    }

    .live-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      flex: none;
      background: var(--text-dim);
    }
    .live-dot.online {
      background: var(--accent);
      box-shadow: 0 0 0 4px rgba(16, 185, 129, 0.16);
    }
    .live-dot.offline {
      background: var(--danger);
      box-shadow: 0 0 0 4px rgba(239, 68, 68, 0.16);
    }

    /* Segmented Tabs (Interactive filters only) */
    .segmented {
      display: inline-flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px;
      padding: 4px;
      border: 1px solid var(--border);
      border-radius: 10px;
      background: var(--surface-inset);
    }
    .segmented button {
      min-height: 32px;
      padding: 0 12px;
      border: 0;
      border-radius: 7px;
      background: transparent;
      color: var(--text-muted);
      font-size: 13px;
      font-weight: 600;
    }
    .segmented button:hover:not(:disabled) {
      color: var(--text);
      background: rgba(255, 255, 255, 0.04);
    }
    .segmented button.active {
      background: var(--surface-elevated);
      color: var(--text);
      border: 1px solid var(--border-strong);
    }

    /* Modals */
    .modal-backdrop {
      position: fixed;
      inset: 0;
      z-index: 80;
      display: grid;
      place-items: center;
      padding: 16px;
      background: rgba(4, 6, 9, 0.78);
      backdrop-filter: blur(8px);
    }
    .modal-card {
      width: min(100%, 540px);
      max-height: 88vh;
      max-height: 88dvh;
      overflow-y: auto;
      -webkit-overflow-scrolling: touch;
      padding: 22px;
      border: 1px solid var(--border-strong);
      border-radius: 16px;
      background: var(--surface);
    }
    .modal-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 10px;
    }
    .modal-head h2 { margin: 0; font-size: 18px; }
    .install-steps {
      display: grid;
      gap: 0;
      margin-top: 14px;
      border: 1px solid var(--border);
      border-radius: 12px;
      background: var(--surface-inset);
      overflow: hidden;
    }
    .install-step {
      padding: 14px 16px;
    }
    .install-step + .install-step {
      border-top: 1px solid var(--border);
    }
    .install-step h3 { margin: 0; font-size: 14.5px; color: #34d399; }
    .install-step p { margin: 5px 0 0; color: var(--text-muted); font-size: 13.5px; line-height: 1.5; }

    /* Login Shell */
    .auth-shell {
      min-height: 100vh;
      min-height: 100dvh;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: max(20px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right)) calc(32px + env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left));
    }
    .auth-frame {
      width: min(100%, 480px);
    }
    .auth-topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding-bottom: 16px;
      margin-bottom: 18px;
      border-bottom: 1px solid var(--border);
    }
    .brand {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      color: var(--text);
      font-size: 16px;
      font-weight: 700;
      letter-spacing: -0.02em;
      white-space: nowrap;
      flex-shrink: 0;
      text-decoration: none;
    }
    .brand svg { width: 24px; height: 24px; flex: none; }

    /* Workspace Shell */
    .app-shell {
      display: flex;
      min-height: 100vh;
      min-height: 100dvh;
      width: 100%;
      overflow-x: clip;
    }
    .sidebar {
      display: none;
      width: 248px;
      flex: none;
      flex-direction: column;
      justify-content: space-between;
      border-right: 1px solid var(--border);
      background: var(--surface-inset);
      padding: 18px 14px;
      position: sticky;
      top: 0;
      height: 100vh;
      height: 100dvh;
    }
    .sidebar-brand {
      padding: 4px 10px 18px;
      border-bottom: 1px solid var(--border);
      margin-bottom: 14px;
    }
    .sidebar-nav {
      display: grid;
      gap: 4px;
    }
    .nav-btn {
      justify-content: flex-start;
      width: 100%;
      min-height: 40px;
      padding: 0 12px;
      border: 1px solid transparent;
      border-radius: 9px;
      background: transparent;
      color: var(--text-muted);
      font-size: 14px;
      font-weight: 600;
      gap: 10px;
    }
    .nav-btn svg { width: 17px; height: 17px; flex: none; opacity: 0.8; }
    .nav-btn:hover:not(:disabled) {
      background: rgba(255, 255, 255, 0.04);
      border-color: transparent;
      color: var(--text);
    }
    .nav-btn.active {
      background: var(--surface-elevated);
      border-color: var(--border-strong);
      color: var(--text);
    }
    .nav-btn.active svg { color: var(--accent); opacity: 1; }
    .sidebar-foot {
      padding-top: 14px;
      border-top: 1px solid var(--border);
      display: grid;
      gap: 8px;
      font-size: 12.5px;
      color: var(--text-muted);
    }
    .sidebar-status-line {
      display: flex;
      align-items: center;
      gap: 9px;
      color: var(--text);
      font-weight: 600;
    }
    .sidebar-meta-line {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      color: var(--text-muted);
      font-size: 12px;
      font-variant-numeric: tabular-nums;
    }

    .workspace-main {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      overflow-x: clip;
    }
    .topbar {
      position: sticky;
      top: 0;
      z-index: 30;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      min-height: 58px;
      padding: max(8px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right)) 8px max(16px, env(safe-area-inset-left));
      border-bottom: 1px solid var(--border);
      background: rgba(8, 11, 15, 0.90);
      backdrop-filter: blur(12px);
    }
    .topbar-left {
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;
    }
    .mobile-brand { display: inline-flex; }
    .breadcrumb {
      display: none;
      align-items: center;
      gap: 8px;
      font-size: 14px;
      color: var(--text-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .breadcrumb strong { color: var(--text); font-weight: 650; }
    .topbar-right {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }
    .kbd-hint {
      font-family: var(--font-mono);
      font-size: 11.5px;
      color: var(--text-muted);
      padding-left: 4px;
    }

    .viewport {
      width: min(100%, 1240px);
      margin: 0 auto;
      padding: 20px 16px calc(86px + env(safe-area-inset-bottom));
    }

    .section-view {
      display: none;
      animation: view-enter 160ms var(--ease-out);
    }
    .section-view.active { display: block; }
    @keyframes view-enter {
      from { opacity: 0; transform: translateY(4px); }
      to { opacity: 1; transform: translateY(0); }
    }

    .view-header {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      justify-content: space-between;
      gap: 16px;
      padding-bottom: 18px;
      border-bottom: 1px solid var(--border);
      margin-bottom: 20px;
    }
    .view-header h1 {
      margin: 0;
      font-size: clamp(22px, 3vw, 28px);
      line-height: 1.2;
      letter-spacing: -0.025em;
      text-wrap: balance;
    }
    .view-sub {
      margin: 6px 0 0;
      color: var(--text-muted);
      font-size: 14px;
      max-width: 68ch;
    }
    .view-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }

    /* Flat 1-elevation Panel & Stat Strip */
    .panel {
      padding: 20px;
      border: 1px solid var(--border);
      border-radius: 14px;
      background: var(--surface);
    }
    .panel + .panel { margin-top: 18px; }
    .panel-head {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 16px;
    }
    .panel-head h2 {
      margin: 0;
      font-size: 17px;
      line-height: 1.3;
      letter-spacing: -0.015em;
    }
    .panel-copy {
      margin: 4px 0 0;
      color: var(--text-muted);
      font-size: 13.5px;
      line-height: 1.5;
    }
    .meta-inline {
      color: var(--text-muted);
      font-size: 13px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }

    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      border: 1px solid var(--border);
      border-radius: 14px;
      background: var(--surface);
      overflow: hidden;
      margin-bottom: 18px;
    }
    .kpi-cell {
      padding: 16px 18px;
      min-width: 0;
    }
    .kpi-cell + .kpi-cell {
      border-left: 1px solid var(--border);
    }
    .kpi-label {
      display: block;
      color: var(--text-muted);
      font-size: 12.5px;
      font-weight: 600;
    }
    .kpi-val {
      display: block;
      margin-top: 6px;
      color: var(--text);
      font-size: 22px;
      font-weight: 700;
      letter-spacing: -0.02em;
      font-variant-numeric: tabular-nums;
      overflow-wrap: anywhere;
    }
    .kpi-sub {
      display: block;
      margin-top: 4px;
      color: var(--text-dim);
      font-size: 12.5px;
      font-variant-numeric: tabular-nums;
    }

    .split-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 18px;
      align-items: stretch;
      margin-bottom: 18px;
    }
    .split-grid > .panel { margin-top: 0; display: flex; flex-direction: column; justify-content: space-between; }

    .url-box {
      padding: 12px 14px;
      overflow-wrap: anywhere;
      border: 1px solid var(--border-strong);
      border-radius: 10px;
      background: var(--surface-inset);
      color: #34d399;
      font: 13.5px/1.5 var(--font-mono);
    }
    .btn-row {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 12px;
    }
    .divider {
      height: 1px;
      background: var(--border);
      margin: 16px 0;
    }
    .kv-list {
      display: grid;
      gap: 10px;
    }
    .kv-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 6px 12px;
      font-size: 13.5px;
      padding: 6px 0;
      border-bottom: 1px solid var(--border);
    }
    .kv-row:last-child { border-bottom: 0; }
    .kv-key { color: var(--text-muted); }
    .kv-val { color: var(--text); font-weight: 600; font-variant-numeric: tabular-nums; text-align: right; overflow-wrap: anywhere; }

    /* Capabilities Grid */
    .cap-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 18px;
    }
    .cap-group h3 {
      margin: 0 0 10px;
      font-size: 13.5px;
      font-weight: 700;
      color: var(--text);
      padding-bottom: 8px;
      border-bottom: 1px solid var(--border);
    }
    .cap-items { display: grid; gap: 6px; }
    .cap-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 13px;
      padding: 3px 0;
    }
    .cap-name { color: var(--text-secondary); }
    .cap-state { font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; }
    .cap-state.on { color: #34d399; }
    .cap-state.off { color: var(--text-dim); }

    /* High-density Data Table */
    .table-toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 14px;
    }
    .table-search {
      width: min(100%, 280px);
      min-height: 38px;
      padding: 6px 12px;
      font-size: 13.5px;
    }
    .table-wrap {
      width: 100%;
      overflow-x: auto;
      -webkit-overflow-scrolling: touch;
      overscroll-behavior-x: contain;
      border: 1px solid var(--border);
      border-radius: 12px;
      background: var(--surface-inset);
    }
    table {
      width: 100%;
      border-collapse: collapse;
      min-width: 720px;
      font-size: 13.5px;
    }
    th {
      text-align: left;
      padding: 10px 14px;
      font-size: 12px;
      font-weight: 650;
      color: var(--text-muted);
      border-bottom: 1px solid var(--border);
      background: rgba(255, 255, 255, 0.02);
      white-space: nowrap;
    }
    td {
      padding: 10px 14px;
      border-bottom: 1px solid var(--border);
      color: var(--text-secondary);
      vertical-align: middle;
      font-variant-numeric: tabular-nums;
    }
    tr:last-child td { border-bottom: 0; }
    tbody tr:hover { background: rgba(255, 255, 255, 0.025); }
    .th-right, .td-right { text-align: right; }
    .row-actions {
      display: inline-flex;
      align-items: center;
      justify-content: flex-end;
      gap: 6px;
    }
    .state-ok { color: #34d399; font-weight: 650; }
    .state-warn { color: #fbbf24; font-weight: 650; }
    .state-err { color: #fca5a5; font-weight: 650; }
    .state-muted { color: var(--text-dim); font-weight: 600; }

    /* Forms & Pairing */
    .form-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 14px;
    }
    .field { min-width: 0; }
    .field.full { grid-column: 1 / -1; }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      margin-top: 16px;
    }
    .confirm-inline {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
      margin-top: 14px;
      padding: 12px 14px;
      border: 1px solid var(--danger-border);
      border-radius: 10px;
      background: var(--danger-bg);
    }
    .confirm-inline p {
      margin: 0;
      flex: 1 1 260px;
      color: var(--danger-text);
      font-size: 13.5px;
    }
    .code-wrap {
      display: none;
      margin-top: 16px;
      padding: 18px 14px;
      border: 1px solid rgba(16, 185, 129, 0.35);
      border-radius: 12px;
      background: var(--surface-inset);
      text-align: center;
    }
    .code-wrap.visible { display: block; }
    .code-digits {
      color: #34d399;
      font: 700 clamp(22px, 7vw, 30px)/1.25 var(--font-mono);
      font-variant-numeric: tabular-nums;
      letter-spacing: clamp(0.08em, 1.8vw, 0.2em);
      overflow-wrap: anywhere;
      word-break: break-word;
    }
    .qr-box {
      display: none;
      margin: 16px auto 0;
      width: min(100%, 260px);
      padding: 12px;
      border-radius: 12px;
      background: #ffffff;
    }
    .qr-box.visible { display: block; }
    .qr-box img { display: block; width: 100%; height: auto; }

    /* AI Provider Roster */
    .provider-toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
      margin-bottom: 14px;
    }
    .provider-toolbar select { flex: 1 1 240px; }
    .provider-cards {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 12px;
      margin-bottom: 18px;
    }
    .provider-card {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 14px 16px;
      border: 1px solid var(--border);
      border-radius: 12px;
      background: var(--surface-inset);
      transition: border-color 160ms var(--ease-out);
    }
    .provider-card:hover { border-color: var(--border-strong); }
    .provider-card.active {
      border-color: var(--accent);
      background: rgba(16, 185, 129, 0.05);
    }
    .provider-card-select {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 4px;
      width: 100%;
      min-height: 40px;
      padding: 0;
      border: 0;
      border-radius: 0;
      background: transparent;
      text-align: left;
      white-space: normal;
    }
    .provider-card-select:hover:not(:disabled) { background: transparent; border: 0; }
    .provider-card-top {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 10px;
      width: 100%;
    }
    .provider-card-title {
      color: var(--text);
      font-size: 15px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      overflow-wrap: anywhere;
    }
    .provider-card-meta {
      color: var(--text-muted);
      font-size: 12.5px;
      line-height: 1.45;
      font-variant-numeric: tabular-nums;
      overflow-wrap: anywhere;
    }
    .provider-card-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      padding-top: 10px;
      border-top: 1px solid var(--border);
    }
    .provider-card-result {
      font-size: 12.5px;
      line-height: 1.45;
      color: var(--text-muted);
      font-variant-numeric: tabular-nums;
      overflow-wrap: anywhere;
    }
    .provider-card-result.ok { color: #6ee7b7; }
    .provider-card-result.err { color: var(--danger-text); }
    .provider-mode-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 11px 14px;
      margin-bottom: 14px;
      border: 1px solid var(--border);
      border-radius: 10px;
      background: var(--surface-inset);
      font-size: 13.5px;
      font-weight: 600;
    }

    .bulk-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
      margin: 12px 0 14px;
    }
    .bulk-chip {
      display: flex;
      align-items: center;
      gap: 10px;
      min-height: 44px;
      margin: 0;
      padding: 8px 12px;
      border: 1px solid var(--border);
      border-radius: 9px;
      background: var(--surface-inset);
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
    }
    .bulk-chip span { overflow-wrap: anywhere; line-height: 1.3; }

    .test-output {
      display: none;
      margin-top: 14px;
      padding: 14px;
      border: 1px solid var(--border-strong);
      border-radius: 10px;
      background: var(--surface-inset);
      font-size: 13.5px;
      line-height: 1.55;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .test-output.visible { display: block; }
    .test-output.ok { border-color: rgba(16, 185, 129, 0.4); color: #e2e8f0; }
    .test-output.err { border-color: var(--danger-border); color: var(--danger-text); }
    .test-meta {
      margin-bottom: 6px;
      color: #34d399;
      font-size: 12.5px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
    }
    .test-output.err .test-meta { color: #fca5a5; }
    .sample-row { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; }

    .doc-details {
      margin-top: 16px;
      border: 1px solid var(--border);
      border-radius: 12px;
      background: var(--surface-inset);
      padding: 13px 15px;
    }
    .doc-details summary {
      cursor: pointer;
      color: var(--text);
      font-size: 14px;
      font-weight: 650;
      list-style: none;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .doc-details summary::-webkit-details-marker { display: none; }
    .doc-details[open] summary { margin-bottom: 12px; color: #34d399; }
    .doc-list { margin: 0; padding-left: 18px; color: var(--text-muted); font-size: 13.5px; line-height: 1.6; }
    .doc-list li + li { margin-top: 6px; }
    .doc-list strong { color: var(--text); }

    /* Logs */
    .logs-summary {
      padding: 12px 14px;
      border: 1px solid var(--border);
      border-radius: 10px;
      background: var(--surface-inset);
      font-size: 13.5px;
      line-height: 1.5;
      color: var(--text-secondary);
      margin-bottom: 10px;
    }
    .logs-summary strong { color: #34d399; }
    .logs-summary.waiting strong { color: #fbbf24; }
    .logs-list {
      border: 1px solid var(--border);
      border-radius: 12px;
      background: var(--surface-inset);
      max-height: 520px;
      overflow-y: auto;
    }
    .log-row {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
      padding: 11px 14px;
      border-bottom: 1px solid var(--border);
      font-size: 13.5px;
    }
    .log-row:last-child { border-bottom: 0; }
    .log-row.err { background: rgba(239, 68, 68, 0.06); }
    .log-main { min-width: 0; flex: 1; }
    .log-head {
      display: flex;
      align-items: baseline;
      flex-wrap: wrap;
      gap: 8px;
      color: var(--text);
      font-weight: 600;
      overflow-wrap: anywhere;
    }
    .log-cat {
      font: 700 11.5px/1.2 var(--font-mono);
      color: #34d399;
    }
    .log-row.err .log-cat { color: #fca5a5; }
    .log-detail {
      margin-top: 3px;
      color: var(--text-muted);
      font-size: 12.5px;
      overflow-wrap: anywhere;
    }
    .log-time {
      flex: none;
      color: var(--text-dim);
      font: 12px/1.4 var(--font-mono);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }

    /* Guide grid */
    .guide-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 14px;
      margin-bottom: 18px;
    }
    .guide-card {
      padding: 16px;
      border: 1px solid var(--border);
      border-radius: 12px;
      background: var(--surface-inset);
    }
    .guide-step { color: #34d399; font-size: 12.5px; font-weight: 700; }
    .guide-card h3 { margin: 6px 0 0; font-size: 15.5px; }
    .guide-card p { margin: 6px 0 0; color: var(--text-muted); font-size: 13.5px; line-height: 1.5; }
    .cmd-list {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
    }
    .cmd-item {
      padding: 12px 14px;
      border: 1px solid var(--border);
      border-radius: 10px;
      background: var(--surface-inset);
      font-size: 13.5px;
      color: var(--text-muted);
    }
    .cmd-item code { display: inline-block; margin-bottom: 4px; font-weight: 700; color: #34d399; }

    /* Global Function Switches */
    .switch-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
    }
    .switch-card {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
      padding: 13px 14px;
      border: 1px solid var(--border);
      border-radius: 12px;
      background: var(--surface-inset);
      transition: border-color 160ms var(--ease-out);
    }
    .switch-card:hover { border-color: var(--border-strong); }
    .switch-card.warning { border-color: rgba(245, 158, 11, 0.35); background: rgba(245, 158, 11, 0.05); }
    .switch-card.warning.active { border-color: rgba(239, 68, 68, 0.55); background: rgba(239, 68, 68, 0.09); }
    .switch-copy { min-width: 0; flex: 1 1 auto; }
    .switch-title {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 13.5px;
      font-weight: 700;
      color: var(--text);
    }
    .switch-desc {
      margin-top: 3px;
      font-size: 12px;
      line-height: 1.4;
      color: var(--text-muted);
    }
    .switch-state {
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.04em;
      padding: 2px 7px;
      border-radius: 6px;
      background: rgba(148, 163, 184, 0.14);
      color: var(--text-muted);
    }
    .switch-state.on {
      background: rgba(16, 185, 129, 0.16);
      color: #34d399;
    }
    .switch-state.warn-on {
      background: rgba(239, 68, 68, 0.18);
      color: #fca5a5;
    }
    .switch-control {
      position: relative;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 48px;
      min-height: 44px;
      flex: none;
      cursor: pointer;
    }
    .switch-control input {
      position: absolute;
      opacity: 0;
      width: 48px;
      height: 44px;
      margin: 0;
      cursor: pointer;
    }
    .switch-track {
      width: 44px;
      height: 24px;
      border-radius: 999px;
      background: rgba(148, 163, 184, 0.28);
      border: 1px solid var(--border-strong);
      position: relative;
      transition: background 160ms var(--ease-out), border-color 160ms var(--ease-out);
    }
    .switch-track::after {
      content: "";
      position: absolute;
      top: 2px;
      left: 2px;
      width: 18px;
      height: 18px;
      border-radius: 50%;
      background: #f8fafc;
      transition: transform 160ms var(--ease-out);
    }
    .switch-control input:checked + .switch-track {
      background: var(--accent);
      border-color: var(--accent);
    }
    .switch-card.warning .switch-control input:checked + .switch-track {
      background: #ef4444;
      border-color: #ef4444;
    }
    .switch-control input:checked + .switch-track::after {
      transform: translateX(20px);
    }
    .switch-control input:focus-visible + .switch-track {
      outline: 2px solid #34d399;
      outline-offset: 2px;
    }

    /* Command Palette */
    .cmdk-card {
      width: min(100%, 540px);
      padding: 0;
      border: 1px solid var(--border-strong);
      border-radius: 14px;
      background: var(--surface);
      overflow: hidden;
    }
    .cmdk-input-wrap {
      padding: 12px 14px;
      border-bottom: 1px solid var(--border);
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .cmdk-input-wrap input {
      border: 0;
      background: transparent;
      min-height: 36px;
      padding: 4px 0;
      outline: none;
    }
    .cmdk-list {
      max-height: 340px;
      overflow-y: auto;
      padding: 6px;
    }
    .cmdk-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      width: 100%;
      min-height: 42px;
      padding: 0 12px;
      border: 0;
      border-radius: 8px;
      background: transparent;
      color: var(--text-secondary);
      font-size: 13.5px;
      font-weight: 500;
      text-align: left;
    }
    .cmdk-item:hover, .cmdk-item.active {
      background: var(--surface-elevated);
      color: var(--text);
    }
    .cmdk-group { color: var(--text-dim); font-size: 12px; }

    /* Toast Stack */
    .toast-stack {
      position: fixed;
      right: 16px;
      bottom: 80px;
      z-index: 75;
      display: grid;
      gap: 8px;
      width: min(360px, calc(100vw - 32px));
      pointer-events: none;
    }
    .toast-item {
      pointer-events: auto;
      padding: 11px 14px;
      border: 1px solid var(--border-strong);
      border-radius: 10px;
      background: var(--surface-elevated);
      color: var(--text);
      font-size: 13.5px;
      line-height: 1.45;
      animation: view-enter 160ms var(--ease-out);
    }
    .toast-item.ok { border-color: rgba(16, 185, 129, 0.45); }
    .toast-item.err { border-color: var(--danger-border); color: var(--danger-text); }

    /* Mobile Bottom Nav (Strictly < 15% mobile height) */
    .bottom-nav {
      position: fixed;
      left: 0;
      right: 0;
      bottom: 0;
      z-index: 45;
      display: flex;
      align-items: stretch;
      overflow-x: auto;
      -webkit-overflow-scrolling: touch;
      scroll-snap-type: x proximity;
      scrollbar-width: none;
      gap: 2px;
      height: calc(60px + env(safe-area-inset-bottom));
      padding: 4px max(6px, env(safe-area-inset-left)) env(safe-area-inset-bottom) max(6px, env(safe-area-inset-right));
      background: rgba(8, 11, 15, 0.96);
      backdrop-filter: blur(12px);
      border-top: 1px solid var(--border);
    }
    .bottom-nav::-webkit-scrollbar { display: none; }
    .bottom-tab {
      flex: 1 0 68px;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 3px;
      min-height: 48px;
      padding: 2px 6px;
      border: 0;
      border-radius: 8px;
      background: transparent;
      color: var(--text-muted);
      font-size: 11px;
      font-weight: 600;
      white-space: nowrap;
      scroll-snap-align: center;
    }
    .bottom-tab svg { width: 19px; height: 19px; flex: none; }
    .bottom-tab.active {
      color: #34d399;
      background: rgba(16, 185, 129, 0.10);
    }

    .skeleton-row {
      height: 42px;
      border-bottom: 1px solid var(--border);
      background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.03), transparent);
    }

    .key-dropzone {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 6px;
      padding: 18px 16px;
      border: 1.5px dashed var(--border-strong);
      border-radius: 12px;
      background: var(--surface-inset);
      text-align: center;
      cursor: pointer;
      transition: border-color 140ms ease, background 140ms ease;
      margin-bottom: 12px;
    }
    .key-dropzone:hover, .key-dropzone.dragover {
      border-color: #10b981;
      background: rgba(16, 185, 129, 0.06);
    }
    .key-dropzone-title { font-size: 14px; font-weight: 650; color: var(--text); }
    .key-dropzone-sub { font-size: 12.5px; color: var(--text-muted); line-height: 1.45; }
    .key-upload-results {
      margin-top: 10px;
      margin-bottom: 12px;
      border: 1px solid var(--border);
      border-radius: 10px;
      background: var(--surface-inset);
      max-height: 220px;
      overflow-y: auto;
      display: none;
    }
    .key-upload-results.show { display: block; }

    .footer-note {
      margin-top: 24px;
      padding-top: 14px;
      border-top: 1px solid var(--border);
      color: var(--text-dim);
      font-size: 12.5px;
      line-height: 1.5;
    }

    @media (min-width: 960px) {
      .sidebar { display: flex; }
      .mobile-brand { display: none; }
      .breadcrumb { display: inline-flex; }
      .bottom-nav { display: none; }
      .viewport { padding: 26px 32px 48px; }
      .toast-stack { bottom: 24px; right: 24px; }
    }

    @media (max-width: 959px) {
      input, select, textarea, .table-search { font-size: 16px; }
      .btn-sm { min-height: 44px; padding: 0 14px; }
      .segmented {
        display: flex;
        flex-wrap: nowrap;
        overflow-x: auto;
        -webkit-overflow-scrolling: touch;
        scrollbar-width: none;
        max-width: 100%;
      }
      .segmented::-webkit-scrollbar { display: none; }
      .segmented button { min-height: 44px; flex-shrink: 0; }
      .table-search { width: 100%; min-height: 44px; }
      .kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .kpi-cell:nth-child(odd) { border-left: 0; }
      .kpi-cell:nth-child(n+3) { border-top: 1px solid var(--border); }
      .split-grid { grid-template-columns: 1fr; }
      .cap-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .guide-grid { grid-template-columns: 1fr; }
      .provider-cards, .bulk-grid, .cmd-list, .form-grid, .switch-grid { grid-template-columns: 1fr; }
      .field.full { grid-column: auto; }
      .kbd-hint { display: none; }
      .toast-stack { bottom: calc(74px + env(safe-area-inset-bottom)); }
    }

    @media (max-width: 640px) {
      .modal-backdrop {
        align-items: end;
        justify-items: stretch;
        padding: 0;
      }
      .modal-card, .cmdk-card {
        width: 100%;
        max-height: 88dvh;
        border-radius: 18px 18px 0 0;
        border-bottom: 0;
        padding-bottom: calc(20px + env(safe-area-inset-bottom));
      }
    }

    @media (max-width: 540px) {
      .kpi-grid { grid-template-columns: 1fr; }
      .kpi-cell + .kpi-cell { border-left: 0; border-top: 1px solid var(--border); }
      .cap-grid { grid-template-columns: 1fr; }
      .topbar { padding: max(8px, env(safe-area-inset-top)) 12px 8px; gap: 8px; }
      .brand { font-size: 14.5px; gap: 8px; }
      .viewport { padding: 14px 12px calc(84px + env(safe-area-inset-bottom)); }
      .panel { padding: 15px 14px; }
      .view-header { gap: 12px; padding-bottom: 14px; margin-bottom: 16px; }
    }

    @media (max-width: 420px) {
      .topbar-right { gap: 6px; }
      .topbar .btn-sm { padding: 0 10px; font-size: 12.5px; }
      #ws-status-pill { font-size: 11px; }
      .view-actions { width: 100%; }
      .view-actions > button { flex: 1 1 auto; }
      .actions > button { flex: 1 1 auto; }
      .input-row { flex-direction: column; }
      .input-row button { width: 100%; }
      .provider-card-actions > button { flex: 1 1 calc(50% - 6px); }
    }

    @media (prefers-reduced-motion: reduce) {
      .section-view, .toast-item { animation: none; }
      .btn-spinner { animation-duration: 1.5s; }
    }
    .ai-badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 8px;
      border-radius: 6px;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.03em;
      background: rgba(148, 163, 184, 0.14);
      color: var(--text-secondary);
      white-space: nowrap;
    }
    .ai-badge.ok { background: rgba(16, 185, 129, 0.16); color: #34d399; }
    .ai-badge.warn { background: rgba(245, 158, 11, 0.18); color: #fbbf24; }
    .ai-badge.err { background: rgba(239, 68, 68, 0.18); color: #fca5a5; }
    .ai-badge.accent { background: rgba(59, 130, 246, 0.18); color: #93c5fd; }
    .task-matrix-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 10px;
      margin-top: 10px;
    }
    .task-matrix-card {
      padding: 11px 13px;
      border: 1px solid var(--border);
      border-radius: 10px;
      background: var(--surface-inset);
      display: grid;
      gap: 4px;
    }
    .task-matrix-title { font-size: 13px; font-weight: 700; color: var(--text); }
    .task-matrix-sub { font-size: 11.5px; color: var(--text-muted); line-height: 1.35; }
    .task-matrix-top { font-size: 12px; font-family: var(--font-mono); color: #34d399; overflow-wrap: anywhere; }
    @media (max-width: 959px) {
      .task-matrix-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
    @media (max-width: 540px) {
      .task-matrix-grid { grid-template-columns: 1fr; }
    }
    .stage-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
      gap: 10px;
      margin-top: 12px;
    }
    .stage-card {
      padding: 12px 13px;
      border: 1px solid var(--border);
      border-radius: 10px;
      background: var(--surface-inset);
      display: grid;
      gap: 5px;
    }
    .stage-card.ok { border-color: rgba(16, 185, 129, 0.35); background: rgba(16, 185, 129, 0.06); }
    .stage-card.warn { border-color: rgba(245, 158, 11, 0.35); background: rgba(245, 158, 11, 0.06); }
    .stage-card-title { font-size: 12.5px; font-weight: 700; color: var(--text); }
    .stage-card-sub { font-size: 11.5px; color: var(--text-muted); line-height: 1.35; }
    .diff-pre {
      margin: 10px 0 0;
      padding: 12px 14px;
      border-radius: 10px;
      border: 1px solid var(--border-strong);
      background: #070a0e;
      color: #cbd5e1;
      font: 12px/1.5 var(--font-mono);
      overflow-x: auto;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .intel-report-card {
      padding: 14px 16px;
      border: 1px solid var(--border);
      border-radius: 12px;
      background: var(--surface-inset);
      display: grid;
      gap: 8px;
    }
    .intel-report-card + .intel-report-card { margin-top: 10px; }
  </style>`;

const brandLogoSvg = `<svg viewBox="0 0 64 64" fill="none" aria-hidden="true">
  <rect width="64" height="64" rx="14" fill="#101820" stroke="rgba(255,255,255,0.12)" stroke-width="2"/>
  <path d="M32 13c-11.2 0-20.2 8-20.2 17.8 0 3.9 1.4 7.5 4 10.5L13.3 52l11.8-3.4c2.1.6 4.4 1 6.9 1 11.2 0 20.2-8 20.2-17.8S43.2 13 32 13Z" fill="#10b981"/>
  <circle cx="24.8" cy="30.8" r="2.1" fill="#080b0f"/>
  <circle cx="32" cy="30.8" r="2.1" fill="#080b0f"/>
  <circle cx="39.2" cy="30.8" r="2.1" fill="#080b0f"/>
</svg>`;

const installModalMarkup = `  <div id="install-modal" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="install-modal-title">
    <div class="modal-card">
      <div class="modal-head">
        <h2 id="install-modal-title">Install App &amp; WebView Guide</h2>
        <button id="close-install-modal" class="btn-sm" type="button">Close</button>
      </div>
      <p class="panel-copy">Install this console as a standalone mobile app with offline workspace caching, or wrap the HTTPS URL inside a native mobile WebView.</p>
      <div class="install-steps">
        <div class="install-step">
          <h3>Android (Chrome / Edge / Samsung Internet)</h3>
          <p>Tap <strong>Install App</strong> inside Overview or open the browser menu and select <strong>Install app</strong> / <strong>Add to Home screen</strong>.</p>
        </div>
        <div class="install-step">
          <h3>iPhone &amp; iPad (Safari)</h3>
          <p>Open this HTTPS URL in Safari, tap the <strong>Share</strong> icon, and choose <strong>Add to Home Screen</strong>.</p>
        </div>
        <div class="install-step">
          <h3>Offline &amp; Autosave Behavior</h3>
          <p>Your worker roster, fleet snapshot, and form drafts stay cached locally and auto-save every 2 seconds. Non-secret edits queue offline and sync back to Neon automatically once signal returns.</p>
        </div>
        <div class="install-step">
          <h3>Android / iOS WebView Integration</h3>
          <p>Point your native <code>WebView</code> / <code>WKWebView</code> container to this HTTPS origin with JavaScript, DOM Storage, and cookies enabled. Session cookies automatically use <code>SameSite=None; Secure; Partitioned</code> over HTTPS.</p>
        </div>
      </div>
    </div>
  </div>`;

const sharedPwaScript = `    const $ = (id) => document.getElementById(id);
    const installButton = $("install-app");
    const openGuideButton = $("open-guide");
    const installModal = $("install-modal");
    const closeInstallModal = $("close-install-modal");
    const installHint = $("install-hint");
    const offlineBanner = $("offline-banner");
    const isStandalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
    let installPrompt = null;

    function updateOfflineBanner() {
      if (!offlineBanner) return;
      offlineBanner.classList.toggle("hidden", navigator.onLine !== false);
    }
    updateOfflineBanner();
    window.addEventListener("online", updateOfflineBanner);
    window.addEventListener("offline", updateOfflineBanner);

    if (installButton && !isStandalone) {
      installButton.classList.remove("hidden");
    }

    window.addEventListener("beforeinstallprompt", (event) => {
      event.preventDefault();
      installPrompt = event;
      if (installButton) {
        installButton.classList.remove("hidden");
        installButton.textContent = "Install App";
      }
      if (installHint) {
        installHint.classList.remove("hidden");
        installHint.textContent = "Install ready — tap Install App to add UltimateBot to your home screen.";
      }
    });

    function openInstallModal() {
      if (installModal) installModal.classList.remove("hidden");
    }
    function hideInstallModal() {
      if (installModal) installModal.classList.add("hidden");
    }

    if (openGuideButton) openGuideButton.addEventListener("click", openInstallModal);
    if (closeInstallModal) closeInstallModal.addEventListener("click", hideInstallModal);
    if (installModal) {
      installModal.addEventListener("click", (event) => {
        if (event.target === installModal) hideInstallModal();
      });
    }
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && installModal && !installModal.classList.contains("hidden")) hideInstallModal();
    });

    if (installButton) {
      installButton.addEventListener("click", async () => {
        if (!installPrompt) {
          openInstallModal();
          return;
        }
        const prompt = installPrompt;
        installPrompt = null;
        await prompt.prompt();
        const choice = await prompt.userChoice;
        if (installHint) {
          installHint.classList.remove("hidden");
          installHint.textContent = choice.outcome === "accepted"
            ? "UltimateBot was installed to your device."
            : "Install cancelled. Open WebView Guide anytime for manual steps.";
        }
      });
    }

    window.addEventListener("appinstalled", () => {
      if (installButton) installButton.classList.add("hidden");
      if (installHint) installHint.classList.add("hidden");
      hideInstallModal();
    });

    if ("serviceWorker" in navigator && (window.isSecureContext || window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1")) {
      navigator.serviceWorker.register("/service-worker.js", { scope: "/" }).catch(() => {});
    }

    function notice(id, message, isError) {
      const element = $(id);
      if (!element) return;
      element.textContent = message;
      element.className = "notice visible" + (isError ? " error" : "");
    }

    function clearNotice(id) {
      const element = $(id);
      if (!element) return;
      element.textContent = "";
      element.className = "notice";
    }

    async function clearAuthShellCache() {
      try {
        if ("caches" in window) {
          const cache = await caches.open("ultimate-bot-shell-v5");
          await cache.delete("/");
        }
        if ("serviceWorker" in navigator && navigator.serviceWorker.controller) {
          navigator.serviceWorker.controller.postMessage({ type: "CLEAR_AUTH_CACHE" });
        }
      } catch {}
    }

    function setButtonLoading(buttonOrId, loading, loadingLabel, restoreLabel) {
      const btn = typeof buttonOrId === "string" ? $(buttonOrId) : buttonOrId;
      if (!btn) return;
      if (loading) {
        if (!btn.dataset.origLabel) {
          btn.dataset.origLabel = (btn.textContent || "").trim();
        }
        btn.disabled = true;
        btn.setAttribute("aria-busy", "true");
        const spinner = document.createElement("span");
        spinner.className = "btn-spinner";
        spinner.setAttribute("aria-hidden", "true");
        btn.replaceChildren(spinner, document.createTextNode(loadingLabel || "Working…"));
      } else {
        btn.disabled = false;
        btn.removeAttribute("aria-busy");
        btn.textContent = restoreLabel || btn.dataset.origLabel || btn.textContent || "";
        delete btn.dataset.origLabel;
      }
    }

    async function api(path, options) {
      const settings = options || {};
      const method = settings.method || "GET";
      const timeoutMs = Number(settings.timeoutMs) || 15000;
      const headers = { "Accept": "application/json" };
      try {
        const st = sessionStorage.getItem("ub_admin_token");
        const sd = sessionStorage.getItem("ub_admin_device");
        if (st && sd) {
          headers["X-Admin-Token"] = st;
          headers["X-Admin-Device"] = sd;
        }
      } catch {}
      const request = { method, credentials: "same-origin", cache: "no-store", headers };
      if (method !== "GET") {
        headers["Content-Type"] = "application/json";
        headers["X-Admin-Request"] = "1";
        request.body = JSON.stringify(settings.body || {});
      }

      const runOnce = async () => {
        const controller = typeof AbortController === "function" ? new AbortController() : null;
        const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
        if (controller) request.signal = controller.signal;
        try {
          return await fetch(path, request);
        } finally {
          if (timer) clearTimeout(timer);
        }
      };

      let response;
      try {
        response = await runOnce();
        if (method === "GET" && (response.status === 502 || response.status === 504)) {
          await new Promise((r) => setTimeout(r, 350));
          response = await runOnce();
        }
      } catch (err) {
        const timedOut = err && err.name === "AbortError";
        const offlineErr = new Error(timedOut
          ? "Request timed out — check network stability and retry."
          : "Offline mode — unable to reach the worker right now.");
        if (!timedOut) offlineErr.offline = true;
        throw offlineErr;
      }

      const data = await response.json().catch(() => ({}));
      if (response.status === 503 && data && data.offline) {
        const offlineErr = new Error(data.error || "Offline mode — unable to reach the worker right now.");
        offlineErr.offline = true;
        throw offlineErr;
      }
      if (response.status === 401 && window.location.pathname !== "/login") {
        try {
          sessionStorage.removeItem("ub_admin_token");
          sessionStorage.removeItem("ub_admin_device");
        } catch {}
        await clearAuthShellCache();
        window.location.replace("/login");
        throw new Error(data.error || "Admin session expired.");
      }
      if (!response.ok) {
        const err = new Error(data.error || "The request could not be completed.");
        err.status = response.status;
        throw err;
      }
      return data;
    }`;

export const loginPage = `<!doctype html>
<html lang="en">
<head>
${sharedHeadMeta}
  <title>Sign In · Ultimate Bot Worker</title>
${sharedStyles}
</head>
<body>
  <main class="auth-shell">
    <div class="auth-frame">
      <header class="auth-topbar">
        <div class="brand">${brandLogoSvg}<span>Ultimate Bot</span></div>
        <button id="open-guide" class="btn-sm btn-ghost" type="button">Install Guide</button>
      </header>

      <div class="panel" style="margin-bottom:16px;padding:13px 16px" aria-label="Worker connectivity">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px">
          <div style="display:flex;align-items:center;gap:10px;min-width:0">
            <span id="light" class="live-dot" aria-hidden="true"></span>
            <div style="min-width:0">
              <div id="status" style="font-size:13.5px;font-weight:700" role="status" aria-live="polite">Checking worker…</div>
              <div id="detail" class="tabular" style="font-size:12.5px;color:var(--text-muted)">Verifying shared Neon database</div>
            </div>
          </div>
          <button id="refresh" class="btn-sm" type="button">Check</button>
        </div>
      </div>

      <div id="offline-banner" class="offline-banner hidden" role="status" aria-live="polite">
        You are offline. Signing in requires a live connection to verify your Admin PIN on the server.
      </div>

      <section class="panel" aria-label="Admin authentication">
        <div class="panel-head">
          <div>
            <h1 style="margin:0;font-size:22px;letter-spacing:-0.02em">Worker Admin Sign In</h1>
            <p class="panel-copy">Verify your server-side PIN to manage multi-device WhatsApp sessions and the AI worker pool.</p>
          </div>
        </div>

        <form id="login-form">
          <div class="form-grid">
            <div class="field full">
              <label for="admin-pin">Worker Admin PIN</label>
              <input name="username" type="text" value="worker-admin" autocomplete="username" hidden aria-hidden="true" tabindex="-1">
              <div class="input-row">
                <input id="admin-pin" class="pin-input" name="pin" type="password" inputmode="text" minlength="4" maxlength="256" autocomplete="current-password" placeholder="Enter Admin PIN" required autofocus>
                <button id="toggle-pin" type="button" aria-pressed="false">Show</button>
              </div>
              <p class="field-doc">Verified server-side against <code>WORKER_ADMIN_PIN</code> with rate limiting.</p>
            </div>
          </div>
          <div class="actions">
            <button id="login-button" class="btn-primary btn-lg" style="width:100%" type="submit">Sign In &amp; Open Console</button>
          </div>
        </form>

        <form id="setup-form" class="hidden">
          <div class="form-grid">
            <div class="field full">
              <label for="setup-pin">Create First-Run Admin PIN</label>
              <div class="input-row">
                <input id="setup-pin" class="pin-input" name="setupPin" type="password" inputmode="text" minlength="8" maxlength="256" autocomplete="new-password" placeholder="Choose Admin PIN (8+ chars)" required>
                <button id="toggle-setup-pin" type="button" aria-pressed="false">Show</button>
              </div>
              <p class="field-doc">No <code>WORKER_ADMIN_PIN</code> secret is set yet. Create an initial PIN here or configure it in environment secrets.</p>
            </div>
          </div>
          <div class="actions">
            <button id="setup-button" class="btn-primary btn-lg" style="width:100%" type="submit">Set PIN &amp; Open Console</button>
          </div>
        </form>

        <div id="login-notice" class="notice" role="status" aria-live="polite"></div>
      </section>

      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:14px">
        <span style="font-size:12.5px;color:var(--text-dim)">Auto-login active for 25 days on this device · HttpOnly session</span>
        <button id="install-app" class="btn-sm btn-ghost" type="button">Install App</button>
      </div>
      <p id="install-hint" class="field-doc hidden" role="status" aria-live="polite"></p>
    </div>
  </main>

${installModalMarkup}

  <script>
${sharedPwaScript}

    function bindPinToggle(buttonId, inputId) {
      const btn = $(buttonId);
      const input = $(inputId);
      btn.addEventListener("click", () => {
        const show = input.type === "password";
        input.type = show ? "text" : "password";
        btn.textContent = show ? "Hide" : "Show";
        btn.setAttribute("aria-pressed", show ? "true" : "false");
      });
    }
    bindPinToggle("toggle-pin", "admin-pin");
    bindPinToggle("toggle-setup-pin", "setup-pin");

    async function refreshHealth() {
      if (navigator.onLine === false) {
        $("light").className = "live-dot offline";
        $("status").textContent = "Offline";
        $("detail").textContent = "Reconnect to verify PIN";
        return;
      }
      try {
        const response = await fetch("/health", { cache: "no-store", headers: { "X-Admin-Console": "1" } });
        const data = await response.json();
        if (!response.ok || data.ok !== true) throw new Error("offline");
        $("light").className = "live-dot online";
        $("status").textContent = "Worker Online · v" + (data.version || "2.0.0");
        $("detail").textContent = "Neon DB connected · " + (Number.isFinite(data.activeSessions) ? data.activeSessions : 0) + " active sockets";
      } catch {
        $("light").className = "live-dot offline";
        $("status").textContent = "Worker Offline";
        $("detail").textContent = "Health or Neon DB check unavailable";
      }
    }

    $("refresh").addEventListener("click", async () => {
      setButtonLoading("refresh", true, "Checking…");
      try {
        await Promise.allSettled([refreshHealth(), checkSession()]);
      } finally {
        setButtonLoading("refresh", false, null, "Check");
      }
    });

    async function openConsoleAfterAuth(authData) {
      await clearAuthShellCache();
      let cookieWorked = false;
      try {
        const res = await fetch("/admin/api/session", { credentials: "same-origin", cache: "no-store" });
        const verify = await res.json().catch(() => ({}));
        cookieWorked = Boolean(verify && verify.authenticated);
      } catch {}
      if (cookieWorked) {
        try {
          sessionStorage.removeItem("ub_admin_token");
          sessionStorage.removeItem("ub_admin_device");
        } catch {}
        window.location.replace("/");
        return;
      }
      if (authData && authData.token && authData.deviceToken) {
        try {
          sessionStorage.setItem("ub_admin_token", authData.token);
          sessionStorage.setItem("ub_admin_device", authData.deviceToken);
        } catch {}
        const pageRes = await fetch("/", {
          credentials: "same-origin",
          cache: "no-store",
          headers: {
            "X-Admin-Token": authData.token,
            "X-Admin-Device": authData.deviceToken,
          },
        });
        if (pageRes.ok) {
          const html = await pageRes.text();
          if (html && html.includes("Operations Console")) {
            window.history.replaceState(null, "", "/");
            document.open();
            document.write(html);
            document.close();
            return;
          }
        }
      }
      throw new Error("Signed in, but this browser blocked session storage. Open this URL in a normal browser tab.");
    }

    $("login-form").addEventListener("submit", async function (event) {
      event.preventDefault();
      clearNotice("login-notice");
      if (navigator.onLine === false) {
        notice("login-notice", "You are offline. Reconnect to verify your Admin PIN.", true);
        return;
      }
      setButtonLoading("login-button", true, "Signing in…");
      const pin = $("admin-pin").value;
      try {
        const authData = await api("/admin/api/login", { method: "POST", body: { pin } });
        $("admin-pin").value = "";
        await openConsoleAfterAuth(authData);
      } catch (error) {
        notice("login-notice", error.message || "Admin access could not be verified.", true);
        setButtonLoading("login-button", false, null, "Sign In & Open Console");
      }
    });

    $("setup-form").addEventListener("submit", async function (event) {
      event.preventDefault();
      clearNotice("login-notice");
      if (navigator.onLine === false) {
        notice("login-notice", "You are offline. Reconnect to save the initial Admin PIN.", true);
        return;
      }
      setButtonLoading("setup-button", true, "Saving PIN…");
      const pin = $("setup-pin").value;
      try {
        const authData = await api("/admin/api/setup-pin", { method: "POST", body: { pin } });
        $("setup-pin").value = "";
        await openConsoleAfterAuth(authData);
      } catch (error) {
        notice("login-notice", error.message || "Could not save initial admin PIN.", true);
        setButtonLoading("setup-button", false, null, "Set PIN & Open Console");
      }
    });

    async function checkSession() {
      if (navigator.onLine === false) return;
      try {
        const data = await api("/admin/api/session");
        if (data.authenticated) {
          const st = sessionStorage.getItem("ub_admin_token");
          const sd = sessionStorage.getItem("ub_admin_device");
          if (st && sd) {
            await openConsoleAfterAuth({ token: st, deviceToken: sd });
          } else {
            window.location.replace("/");
          }
          return;
        }
        const needsSetup = Boolean(data.needsSetup);
        $("login-form").classList.toggle("hidden", needsSetup);
        $("setup-form").classList.toggle("hidden", !needsSetup);
        if (needsSetup) {
          notice("login-notice", "WORKER_ADMIN_PIN is not configured yet. Create a first-run admin PIN above.", false);
        }
      } catch {}
    }

    window.addEventListener("online", () => {
      refreshHealth();
      checkSession();
    });

    refreshHealth();
    checkSession();
  </script>
</body>
</html>`;

export const adminPage = `<!doctype html>
<html lang="en">
<head>
${sharedHeadMeta}
  <title>Ultimate Bot · Operations Console</title>
${sharedStyles}
</head>
<body>
  <div class="app-shell">
    <aside class="sidebar" aria-label="Workspace navigation">
      <div>
        <div class="sidebar-brand">
          <div class="brand">${brandLogoSvg}<span>Ultimate Bot</span></div>
        </div>
        <nav class="sidebar-nav" aria-label="Primary sections">
          <button type="button" class="nav-btn active" data-nav-tab="overview">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/></svg>
            <span>Home</span>
          </button>
          <button type="button" class="nav-btn" data-nav-tab="whatsapp">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.5 8.5 0 0 1-12.5 7.5L3 21l2-5.2A8.5 8.5 0 1 1 21 11.5Z"/></svg>
            <span>WhatsApp</span>
          </button>
          <button type="button" class="nav-btn" data-nav-tab="contacts">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 19.5a6.5 6.5 0 0 1 13 0"/><circle cx="17.5" cy="10.5" r="2.5"/><path d="M16 19.5a5 5 0 0 1 6 0"/></svg>
            <span>Contacts &amp; Status</span>
          </button>
          <button type="button" class="nav-btn" data-nav-tab="workers">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2v4"/><path d="M12 18v4"/><path d="M4.93 4.93l2.83 2.83"/><path d="M16.24 16.24l2.83 2.83"/><path d="M2 12h4"/><path d="M18 12h4"/><circle cx="12" cy="12" r="4"/></svg>
            <span>AI Models</span>
          </button>
          <button type="button" class="nav-btn" data-nav-tab="persona">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>
            <span>Bot Personality</span>
          </button>
          <button type="button" class="nav-btn" data-nav-tab="platform">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M4 12h16"/><path d="M4 17h16"/><circle cx="9" cy="7" r="2" fill="currentColor"/><circle cx="15" cy="12" r="2" fill="currentColor"/><circle cx="10" cy="17" r="2" fill="currentColor"/></svg>
            <span>Features &amp; Users</span>
          </button>
          <button type="button" class="nav-btn" data-nav-tab="worker-intel">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/></svg>
            <span>Worker Intel</span>
          </button>
          <button type="button" class="nav-btn" data-nav-tab="logs">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16"/><path d="M4 12h16"/><path d="M4 18h10"/></svg>
            <span>Live Logs</span>
          </button>
          <button type="button" class="nav-btn" data-nav-tab="guide">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.7 2.2c-.8.4-1.2 1-1.2 1.8"/><circle cx="12" cy="16.5" r=".6" fill="currentColor"/></svg>
            <span>Help</span>
          </button>
        </nav>
      </div>

      <div class="sidebar-foot">
        <div class="sidebar-status-line">
          <span id="light" class="live-dot" aria-hidden="true"></span>
          <span id="status" role="status" aria-live="polite">Checking</span>
        </div>
        <div id="detail" style="font-size:12px;color:var(--text-muted);line-height:1.4">Checking server &amp; database…</div>
        <div class="sidebar-meta-line">
          <span id="rail-version">Server</span>
          <span id="rail-uptime">—</span>
        </div>
        <div id="autosave-status" class="tabular" style="font-size:12px;color:var(--text-dim)">Auto-saving drafts</div>
      </div>
    </aside>

    <div class="workspace-main">
      <header class="topbar">
        <div class="topbar-left">
          <div class="brand mobile-brand">${brandLogoSvg}<span>Ultimate Bot</span></div>
          <div class="breadcrumb" aria-label="Current view">
            <span>Admin</span>
            <span aria-hidden="true">/</span>
            <strong id="breadcrumb-view">Home</strong>
          </div>
        </div>
        <div class="topbar-right">
          <span id="ws-status-pill" class="meta-inline" title="Live connection status">Connecting</span>
          <button id="open-cmdk" class="btn-sm btn-ghost" type="button" title="Quick jump menu">
            <span>Quick Menu</span>
            <span class="kbd-hint">Ctrl+K</span>
          </button>
          <button id="logout" class="btn-sm" type="button">Sign Out</button>
        </div>
      </header>

      <main class="viewport">
        <div id="offline-banner" class="offline-banner hidden" role="status" aria-live="polite">
          You are offline — showing your last saved info. Changes will sync automatically once your internet returns.
        </div>

        <!-- VIEW 1: OVERVIEW -->
        <section id="sec-overview" class="section-view active" data-tab-section="overview">
          <div class="view-header">
            <div>
              <h1>Bot Dashboard</h1>
              <p class="view-sub">Keep all WhatsApp bots online 24/7 with automatic health checks, saved settings, and live monitoring.</p>
            </div>
            <div class="view-actions">
              <button id="refresh" class="btn-sm" type="button">Refresh</button>
              <button id="ping-all-bots-btn" class="btn-sm btn-primary" type="button">Check All Bots</button>
            </div>
          </div>

          <div class="kpi-grid" aria-label="Live metrics">
            <div class="kpi-cell">
              <span class="kpi-label">Connected Bots</span>
              <strong id="kpi-sockets" class="kpi-val">—</strong>
              <span id="kpi-sockets-sub" class="kpi-sub">Checking WhatsApp lines…</span>
            </div>
            <div class="kpi-cell">
              <span class="kpi-label">Messages (Last 24h)</span>
              <strong id="kpi-messages" class="kpi-val">—</strong>
              <span id="kpi-messages-sub" class="kpi-sub">Received &amp; sent today</span>
            </div>
            <div class="kpi-cell">
              <span class="kpi-label">AI Models Ready</span>
              <strong id="kpi-providers" class="kpi-val">—</strong>
              <span id="kpi-providers-sub" class="kpi-sub">Main &amp; backup AI accounts</span>
            </div>
            <div class="kpi-cell">
              <span class="kpi-label">System Health</span>
              <strong id="kpi-runtime" class="kpi-val">—</strong>
              <span id="kpi-runtime-sub" class="kpi-sub">Checking database…</span>
            </div>
          </div>

          <div class="panel" aria-label="Quick setup and shortcuts" style="margin-bottom:18px">
            <div class="panel-head">
              <div>
                <h2>Easy 3-Step Control</h2>
                <p class="panel-copy">Everything runs automatically once WhatsApp is linked. Contacts sync on their own and AI saves learned user facts into PDFs whenever idle.</p>
              </div>
              <span class="ai-badge ok">AUTO SYNC &amp; MEMORY ON</span>
            </div>
            <div class="btn-row">
              <button id="qa-go-whatsapp" class="btn-sm btn-primary" type="button">1. Link WhatsApp</button>
              <button id="qa-go-workers" class="btn-sm" type="button">2. AI Saver &amp; Keys</button>
              <button id="qa-go-persona" class="btn-sm" type="button">3. Personality &amp; Memory PDFs</button>
              <button id="qa-go-contacts" class="btn-sm btn-ghost" type="button">Contacts &amp; Statuses</button>
            </div>
          </div>

          <div class="split-grid">
            <div class="panel" aria-label="Website connection">
              <div>
                <div class="panel-head">
                  <div>
                    <h2>Website Link (Vercel)</h2>
                    <p class="panel-copy">Paste this address into your Vercel website settings as <code>WHATSAPP_WORKER_URL</code> so your website and WhatsApp stay linked.</p>
                  </div>
                </div>
                <div id="url-label" style="font-size:12.5px;color:var(--text-muted);margin-bottom:6px">Bot Server Address</div>
                <div id="url" class="url-box">Loading address…</div>
                <p id="url-hint" class="field-doc">Your website pings this address automatically to keep everything in sync.</p>
                <p id="install-hint" class="field-doc hidden" role="status" aria-live="polite"></p>
              </div>
              <div class="btn-row">
                <button id="copy" class="btn-sm btn-primary" type="button">Copy Server Address</button>
                <button id="install-app" class="btn-sm" type="button">Install App</button>
                <button id="open-guide" class="btn-sm btn-ghost" type="button">Phone Install Guide</button>
              </div>
            </div>

            <div class="panel" aria-label="Connection health and queues">
              <div>
                <div class="panel-head">
                  <div>
                    <h2>Connection Health &amp; Queues</h2>
                    <p class="panel-copy">Every active bot is checked automatically every 10 minutes so it stays online and never misses messages.</p>
                  </div>
                </div>
                <div class="kv-list">
                  <div class="kv-row">
                    <span class="kv-key">Last Auto Health Check</span>
                    <span id="ov-last-sweep" class="kv-val">Waiting…</span>
                  </div>
                  <div class="kv-row">
                    <span class="kv-key">Last Website Sync</span>
                    <span id="ov-vercel-fetch" class="kv-val">None yet this boot</span>
                  </div>
                  <div class="kv-row">
                    <span class="kv-key">Tasks Waiting</span>
                    <span id="ov-pending-jobs" class="kv-val">0</span>
                  </div>
                  <div class="kv-row">
                    <span class="kv-key">Messages Waiting to Retry</span>
                    <span id="ov-pending-retries" class="kv-val">0</span>
                  </div>
                  <div class="kv-row">
                    <span class="kv-key">Accounts &amp; Plans</span>
                    <span id="ov-users-plans" class="kv-val">—</span>
                  </div>
                  <div class="kv-row">
                    <span class="kv-key">Saved Contacts / Privacy IDs</span>
                    <span id="ov-contacts-lids" class="kv-val">—</span>
                  </div>
                  <div class="kv-row">
                    <span class="kv-key">Today's Statuses / Scheduled</span>
                    <span id="ov-statuses-scheduled" class="kv-val">—</span>
                  </div>
                </div>
              </div>
              <div class="btn-row">
                <button id="ov-open-logs" class="btn-sm" type="button">View Live Logs</button>
                <button id="ov-open-fleet" class="btn-sm btn-ghost" type="button">View WhatsApp Bots</button>
                <button id="ov-open-contacts" class="btn-sm btn-ghost" type="button">Contacts &amp; Statuses</button>
              </div>
            </div>
          </div>

          <div class="panel" aria-label="Bot features status">
            <div class="panel-head">
              <div>
                <h2>Bot Features Status</h2>
                <p class="panel-copy">Quick view of all features currently active on this bot server.</p>
              </div>
              <span id="cap-version-meta" class="meta-inline">Checking…</span>
            </div>
            <div id="capabilities-grid" class="cap-grid"></div>
          </div>
        </section>

        <!-- VIEW 2: WHATSAPP -->
        <section id="sec-whatsapp" class="section-view" data-tab-section="whatsapp">
          <div class="view-header">
            <div>
              <h1>WhatsApp Connections</h1>
              <p class="view-sub">Link your main admin WhatsApp number and check, reconnect, or pause any connected user bot.</p>
            </div>
            <div class="view-actions">
              <button id="fleet-refresh-btn" class="btn-sm" type="button">Refresh List</button>
            </div>
          </div>

          <div class="panel" aria-label="Admin device pairing">
            <div class="panel-head">
              <div>
                <h2>Link Your Admin WhatsApp</h2>
                <p class="panel-copy">Connect, reconnect, or unlink the main admin WhatsApp number.</p>
              </div>
              <span id="wa-state" class="meta-inline">Not checked</span>
            </div>

            <form id="connect-form">
              <div class="form-grid">
                <div class="field">
                  <label for="wa-phone">Admin WhatsApp Number</label>
                  <input id="wa-phone" name="phoneNumber" type="tel" inputmode="tel" autocomplete="tel" placeholder="e.g. 0712345678 or 254712345678" required>
                  <p class="field-doc">Numbers starting with <code>0</code> automatically format to <code>254...</code>. Include country code for non-KE lines.</p>
                </div>
                <div class="field">
                  <label for="wa-method">How to Connect</label>
                  <select id="wa-method" name="method">
                    <option value="pairing_code">8-Digit Pairing Code (Best on Phone)</option>
                    <option value="qr">QR Code (Scan from Another Screen)</option>
                  </select>
                  <p class="field-doc">Use 8-digit code if connecting on the same phone; use QR if scanning from a laptop.</p>
                </div>
              </div>

              <div class="actions">
                <button id="connect-button" class="btn-primary" type="submit">Link WhatsApp</button>
                <button id="reconnect-button" type="button" class="hidden">Reconnect WhatsApp</button>
                <button id="disconnect-button" type="button" class="btn-danger hidden">Unlink &amp; Clear Session</button>
              </div>
            </form>

            <div id="disconnect-confirm" class="confirm-inline hidden" role="alert">
              <p>Unlink this WhatsApp number? You will need to link it again before the bot can reply.</p>
              <button id="confirm-disconnect-btn" class="btn-sm btn-danger" type="button">Confirm Unlink</button>
              <button id="cancel-disconnect-btn" class="btn-sm" type="button">Cancel</button>
            </div>

            <div id="pairing-code-wrap" class="code-wrap">
              <div id="pairing-code" class="code-digits" aria-live="polite"></div>
              <div style="margin-top:12px">
                <button id="copy-pairing-code" class="btn-sm" type="button">Copy Pairing Code</button>
              </div>
            </div>
            <div id="qr-box" class="qr-box"><img id="qr-image" referrerpolicy="no-referrer" alt="WhatsApp device linking QR code"></div>
            <p id="pairing-hint" class="field-doc" style="margin-top:12px">Open WhatsApp on your phone → Linked devices → Link a device, then enter the code or scan the QR.</p>

            <details class="doc-details">
              <summary><span>How Linking Works</span><span>Toggle ▾</span></summary>
              <ul class="doc-list">
                <li><strong>Link WhatsApp:</strong> Creates a fresh pairing code or QR code. Only available when no active session is saved.</li>
                <li><strong>Reconnect WhatsApp:</strong> Wakes up an already-linked WhatsApp line without needing a new code.</li>
                <li><strong>Unlink &amp; Clear Session:</strong> Logs out cleanly from Linked Devices so you can link a new number.</li>
              </ul>
            </details>
            <div id="wa-notice" class="notice" role="status" aria-live="polite"></div>
          </div>

          <div class="panel" aria-label="Connected user bots roster">
            <div class="panel-head">
              <div>
                <h2>All WhatsApp Accounts</h2>
                <p class="panel-copy">Live list of every connected WhatsApp account and whether it is currently online.</p>
              </div>
              <span id="fleet-count-meta" class="meta-inline">0 accounts</span>
            </div>

            <div class="table-toolbar">
              <div class="segmented" id="fleet-filter-bar" role="tablist" aria-label="Filter sessions by status">
                <button type="button" class="active" data-fleet-filter="all">All</button>
                <button type="button" data-fleet-filter="connected">Online</button>
                <button type="button" data-fleet-filter="reconnecting">Reconnecting</button>
                <button type="button" data-fleet-filter="attention">Needs Fix</button>
                <button type="button" data-fleet-filter="disconnected">Paused</button>
              </div>
              <input id="fleet-search" class="table-search" type="search" placeholder="Search phone or name…">
            </div>

            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Account / Phone</th>
                    <th>Session ID</th>
                    <th>Status</th>
                    <th>Method</th>
                    <th>Last Activity</th>
                    <th class="th-right">Actions</th>
                  </tr>
                </thead>
                <tbody id="fleet-tbody">
                  <tr><td colspan="6"><div class="skeleton-row"></div><div class="skeleton-row"></div></td></tr>
                </tbody>
              </table>
            </div>
          </div>
        </section>

        <!-- VIEW 3: AI MODELS -->
        <section id="sec-workers" class="section-view" data-tab-section="workers">
          <div class="view-header">
            <div>
              <h1>AI Models &amp; API Keys</h1>
              <p class="view-sub">Live OpenRouter free-model discovery, self-testing engine, quota protection, and API key failover.</p>
            </div>
            <div class="view-actions">
              <button id="ai-ctrl-sync-btn" class="btn-sm" type="button">Refresh OpenRouter Catalogue</button>
              <button id="ai-ctrl-test-due-btn" class="btn-sm" type="button">Run Due Tests</button>
              <button id="new-provider" class="btn-sm btn-primary" type="button">+ Add AI Model</button>
            </div>
          </div>

          <div class="panel" aria-label="OpenRouter AI Control Center">
            <div class="panel-head">
              <div>
                <h2>OpenRouter AI Control Center</h2>
                <p class="panel-copy">Live catalogue verification against OpenRouter pricing &amp; modalities, strict paid-usage shield, and per-task automatic failover.</p>
              </div>
              <span id="ai-ctrl-shield-pill" class="ai-badge ok">FREE ONLY: ON</span>
            </div>

            <div class="kpi-grid" aria-label="OpenRouter discovery and quota metrics">
              <div class="kpi-cell">
                <span class="kpi-label">Free Verified Models</span>
                <strong id="ai-kpi-free" class="kpi-val">—</strong>
                <span id="ai-kpi-free-sub" class="kpi-sub">Checking live catalogue…</span>
              </div>
              <div class="kpi-cell">
                <span class="kpi-label">Model Health Pool</span>
                <strong id="ai-kpi-healthy" class="kpi-val">—</strong>
                <span id="ai-kpi-healthy-sub" class="kpi-sub">Verified via real probes</span>
              </div>
              <div class="kpi-cell">
                <span class="kpi-label">OpenRouter Free Quota</span>
                <strong id="ai-kpi-quota" class="kpi-val">—</strong>
                <span id="ai-kpi-quota-sub" class="kpi-sub">Checking /api/v1/key…</span>
              </div>
              <div class="kpi-cell">
                <span class="kpi-label">Rate &amp; Sync Timing</span>
                <strong id="ai-kpi-rpm" class="kpi-val">—</strong>
                <span id="ai-kpi-rpm-sub" class="kpi-sub">Scheduler active</span>
              </div>
            </div>

            <div id="ai-ctrl-quota-banner" class="logs-summary">
              <strong>Quota Guard Active:</strong> Checking OpenRouter live account quota…
            </div>

            <div class="btn-row" style="margin:10px 0 14px">
              <button id="preset-ultra-saver" class="btn-sm btn-primary" type="button">One-Click: Ultra Token Saver (Fast Free Text)</button>
              <button id="preset-balanced-free" class="btn-sm" type="button">One-Click: Balanced Free Pool</button>
            </div>

            <div class="switch-grid" style="margin-bottom:14px">
              <div class="switch-card">
                <div class="switch-copy">
                  <div class="switch-title"><span>FREE ONLY (Block All Paid Models)</span><span id="ctrl-free-only-badge" class="switch-state on">ON</span></div>
                  <div class="switch-desc">Strictly allows only OpenRouter models verified at $0 pricing &amp; free variants. Paid providers are blocked.</div>
                </div>
                <label class="switch-control" aria-label="Free Only Mode"><input id="ctrl-free-only" type="checkbox" checked><span class="switch-track"></span></label>
              </div>
              <div class="switch-card">
                <div class="switch-copy">
                  <div class="switch-title"><span>Text-Only Mode (Block Photos, Audio, Video &amp; Image Gen)</span><span id="ctrl-text-only-badge" class="switch-state on">ON</span></div>
                  <div class="switch-desc">Blocks non-text media AI processing (images, voice notes, stickers, video, TTS, .img/.edit) so 100% of free daily credits serve text replies.</div>
                </div>
                <label class="switch-control" aria-label="Text-Only Mode"><input id="ctrl-text-only" type="checkbox" checked><span class="switch-track"></span></label>
              </div>
              <div class="switch-card">
                <div class="switch-copy">
                  <div class="switch-title"><span>Single-Model Lock (Force Only Chosen Model App-Wide)</span><span id="ctrl-single-model-lock-badge" class="switch-state">OFF</span></div>
                  <div class="switch-desc">Locks the entire app to only the chosen App-Wide Active Model below, failing over across keys instead of switching models.</div>
                </div>
                <label class="switch-control" aria-label="Single-Model Lock"><input id="ctrl-single-model-lock" type="checkbox"><span class="switch-track"></span></label>
              </div>
              <div class="switch-card">
                <div class="switch-copy">
                  <div class="switch-title"><span>Automatic Task AI Selection</span><span id="ctrl-auto-select-badge" class="switch-state on">ON</span></div>
                  <div class="switch-desc">Automatically detects each message task and ranks verified free models with instant failover.</div>
                </div>
                <label class="switch-control" aria-label="Auto Select Enabled"><input id="ctrl-auto-select" type="checkbox" checked><span class="switch-track"></span></label>
              </div>
              <div class="switch-card">
                <div class="switch-copy">
                  <div class="switch-title"><span>Allow openrouter/free Smart Router</span><span id="ctrl-free-router-badge" class="switch-state on">ON</span></div>
                  <div class="switch-desc">Include OpenRouter's free router in fallback pools when direct models are rate-limited.</div>
                </div>
                <label class="switch-control" aria-label="Allow openrouter/free"><input id="ctrl-free-router" type="checkbox" checked><span class="switch-track"></span></label>
              </div>
              <div class="switch-card">
                <div class="switch-copy">
                  <div class="switch-title"><span>Allow Paid Fallback (Requires Free-Only OFF)</span><span id="ctrl-allow-paid-fallback-badge" class="switch-state">OFF</span></div>
                  <div class="switch-desc">Double-lock safety gate: paid OpenRouter/Gemini fallback stays blocked even if Free-Only is OFF unless explicitly enabled here.</div>
                </div>
                <label class="switch-control" aria-label="Allow Paid Fallback"><input id="ctrl-allow-paid-fallback" type="checkbox"><span class="switch-track"></span></label>
              </div>
              <div class="switch-card">
                <div class="switch-copy">
                  <div class="switch-title"><span>Response Caching (Save Tokens &amp; Credits)</span><span id="ctrl-response-cache-badge" class="switch-state on">ON</span></div>
                  <div class="switch-desc">Reuses verified Neon/memory TTL answers for identical translations and static FAQ queries with 0 extra API calls.</div>
                </div>
                <label class="switch-control" aria-label="Response Cache Enabled"><input id="ctrl-response-cache" type="checkbox" checked><span class="switch-track"></span></label>
              </div>
              <div class="switch-card">
                <div class="switch-copy">
                  <div class="switch-title"><span>Auto Conversation Summarizer</span><span id="ctrl-auto-summarize-badge" class="switch-state on">ON</span></div>
                  <div class="switch-desc">Compresses long chats into rolling memory snapshots so prompts stay fast, accurate, and low-token.</div>
                </div>
                <label class="switch-control" aria-label="Auto Summarize Enabled"><input id="ctrl-auto-summarize" type="checkbox" checked><span class="switch-track"></span></label>
              </div>
            </div>

            <div class="form-grid">
              <div class="field">
                <label for="ctrl-test-freq">Self-Test Check Frequency</label>
                <select id="ctrl-test-freq">
                  <option value="15">Every 15 minutes (only if quota allows)</option>
                  <option value="60">Every 1 hour</option>
                  <option value="360">Every 6 hours</option>
                  <option value="720">Every 12 hours</option>
                  <option value="1440" selected>Every 24 hours (Recommended · Saves Quota)</option>
                </select>
              </div>
              <div class="field">
                <label for="ctrl-max-probes">Max Probes Per Cycle</label>
                <select id="ctrl-max-probes">
                  <option value="1" selected>1 model per cycle (Recommended · Saves Quota)</option>
                  <option value="2">2 models per cycle</option>
                  <option value="3">3 models per cycle</option>
                  <option value="5">5 models per cycle</option>
                  <option value="8">8 models per cycle</option>
                </select>
              </div>
              <div class="field full">
                <label for="ctrl-preferred-model">App-Wide Active Model (Single Model or Auto)</label>
                <select id="ctrl-preferred-model">
                  <option value="">Auto Rank by Health, Latency &amp; Task Fit</option>
                </select>
              </div>
              <div class="field">
                <label for="ctrl-daily-usd">Global Daily USD Spend Limit ($)</label>
                <input id="ctrl-daily-usd" type="number" min="0" max="1000" step="0.05" value="0.50">
              </div>
              <div class="field">
                <label for="ctrl-monthly-usd">Global Monthly USD Spend Limit ($)</label>
                <input id="ctrl-monthly-usd" type="number" min="0" max="10000" step="0.25" value="5.00">
              </div>
              <div class="field">
                <label for="ctrl-daily-req-cap">Global Daily Request Cap (0 = Unlimited)</label>
                <input id="ctrl-daily-req-cap" type="number" min="0" max="200000" step="50" value="2500">
              </div>
              <div class="field">
                <label for="ctrl-user-req-cap">Per-User Daily Request Cap (0 = Unlimited)</label>
                <input id="ctrl-user-req-cap" type="number" min="0" max="20000" step="10" value="150">
              </div>
              <div class="field">
                <label for="ctrl-user-usd">Per-User Daily USD Cap ($)</label>
                <input id="ctrl-user-usd" type="number" min="0" max="500" step="0.05" value="0.15">
              </div>
              <div class="field">
                <label for="ctrl-max-in-tokens">Max Input Tokens / Request</label>
                <input id="ctrl-max-in-tokens" type="number" min="800" max="64000" step="200" value="4500">
              </div>
              <div class="field">
                <label for="ctrl-max-out-tokens">Default Max Output Tokens / Reply</label>
                <input id="ctrl-max-out-tokens" type="number" min="120" max="4096" step="50" value="450">
              </div>
              <div class="field">
                <label for="ctrl-summarize-every">Summarize Chat Every N Messages</label>
                <input id="ctrl-summarize-every" type="number" min="6" max="60" step="1" value="12">
              </div>
            </div>

            <div class="actions">
              <button id="ctrl-save-btn" class="btn-primary" type="button">Save AI Control Settings</button>
              <button id="ctrl-quota-btn" type="button">Refresh Live Quota</button>
            </div>
            <div id="ai-ctrl-notice" class="notice" role="status" aria-live="polite"></div>

            <details class="doc-details">
              <summary><span>Automatic Task Selector Matrix (All 13 Capabilities)</span><span>Expand ▾</span></summary>
              <div id="ai-ctrl-task-grid" class="task-matrix-grid"></div>
            </details>

            <div class="divider"></div>

            <div class="panel-head" style="margin-bottom:10px">
              <div>
                <h2 style="font-size:15.5px">Live OpenRouter Model Registry</h2>
                <p class="panel-copy">Every candidate verified against live OpenRouter endpoints, pricing, modalities, and contract tests.</p>
              </div>
              <span id="ai-ctrl-reg-count" class="meta-inline">0 models</span>
            </div>

            <div class="table-toolbar">
              <div class="segmented" id="ai-ctrl-filter-bar" role="tablist" aria-label="Filter OpenRouter models">
                <button type="button" class="active" data-ai-filter="free_verified">Free Verified</button>
                <button type="button" data-ai-filter="initial25">Initial 25</button>
                <button type="button" data-ai-filter="healthy">Healthy</button>
                <button type="button" data-ai-filter="degraded">Degraded</button>
                <button type="button" data-ai-filter="unavailable">Expired / Paid</button>
                <button type="button" data-ai-filter="all">All</button>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
                <select id="ai-ctrl-contract-filter" aria-label="Filter by API contract" style="min-width:165px">
                  <option value="all">All Contracts</option>
                  <option value="chat">Text Chat</option>
                  <option value="vision_chat">Vision Chat</option>
                  <option value="video_chat">Video Chat</option>
                  <option value="audio_chat">Audio Chat</option>
                  <option value="toolcall">Tool Calling</option>
                  <option value="transcription">Transcription</option>
                  <option value="tts">Text-to-Speech</option>
                  <option value="decision">Decision Router</option>
                  <option value="embeddings">Embeddings</option>
                  <option value="rerank">Reranking</option>
                </select>
                <input id="ai-ctrl-search" class="table-search" type="search" placeholder="Search model ID or provider…">
              </div>
            </div>

            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Model &amp; Provider</th>
                    <th>Contract &amp; Modalities</th>
                    <th>Pricing Shield</th>
                    <th>Live Status &amp; Latency</th>
                    <th class="th-right">Admin Actions</th>
                  </tr>
                </thead>
                <tbody id="ai-ctrl-registry-tbody">
                  <tr><td colspan="5" style="text-align:center;padding:22px;color:var(--text-muted)">Loading live OpenRouter registry…</td></tr>
                </tbody>
              </table>
            </div>

            <details class="doc-details">
              <summary><span>Self-Test History &amp; Failures (<span id="ai-ctrl-hist-count">0</span>)</span><span>Expand ▾</span></summary>
              <div id="ai-ctrl-history-list" class="logs-list" style="max-height:320px"></div>
            </details>

            <details class="doc-details">
              <summary><span>Catalogue Change Audit Log (<span id="ai-ctrl-audit-count">0</span>)</span><span>Expand ▾</span></summary>
              <div id="ai-ctrl-audit-list" class="logs-list" style="max-height:320px"></div>
            </details>
          </div>

          <div class="panel" aria-label="Credit Optimization and Spending Analytics">
            <div class="panel-head">
              <div>
                <h2>Credit Optimization &amp; Spending Analytics</h2>
                <p class="panel-copy">Real-time OpenRouter token savings, cache hit rates, daily/monthly spend caps, budget threshold alerts, and usage breakdowns by model, feature, and user.</p>
              </div>
              <div class="view-actions">
                <span id="ai-alerts-pill" class="ai-badge ok">0 Active Alerts</span>
                <button id="ai-analytics-refresh-btn" class="btn-sm" type="button">Refresh Analytics</button>
                <button id="ctrl-ack-alerts-btn" class="btn-sm btn-ghost" type="button">Acknowledge Alerts</button>
              </div>
            </div>

            <div class="kpi-grid">
              <div class="kpi-cell">
                <span class="kpi-label">Today Spend / Daily Cap</span>
                <strong id="ai-spend-kpi-today" class="kpi-val">$0.0000</strong>
                <span id="ai-spend-kpi-today-sub" class="kpi-sub">0 reqs today</span>
              </div>
              <div class="kpi-cell">
                <span class="kpi-label">Monthly Spend / Limit</span>
                <strong id="ai-spend-kpi-month" class="kpi-val">$0.0000</strong>
                <span id="ai-spend-kpi-month-sub" class="kpi-sub">0 reqs this month</span>
              </div>
              <div class="kpi-cell">
                <span class="kpi-label">Tokens Used Today</span>
                <strong id="ai-spend-kpi-tokens" class="kpi-val">0</strong>
                <span id="ai-spend-kpi-tokens-sub" class="kpi-sub">0 in / 0 out</span>
              </div>
              <div class="kpi-cell">
                <span class="kpi-label">Cache Hits &amp; Saved</span>
                <strong id="ai-spend-kpi-cache" class="kpi-val">0 hits</strong>
                <span id="ai-spend-kpi-cache-sub" class="kpi-sub">0 tokens saved</span>
              </div>
            </div>

            <div id="ai-budget-alerts-list" class="logs-list" style="max-height:190px;margin-bottom:14px">
              <div class="log-row"><div class="log-main"><div class="log-head"><span class="log-cat">OK</span><span>No active budget or quota alerts.</span></div></div></div>
            </div>

            <details class="doc-details" open>
              <summary><span>Usage by Model (Last 30 Days)</span><span>Toggle ▾</span></summary>
              <div class="table-wrap" style="margin-top:10px">
                <table>
                  <thead>
                    <tr>
                      <th>Model ID</th>
                      <th>Requests</th>
                      <th>Cached</th>
                      <th>Failed</th>
                      <th>Tokens (In / Out)</th>
                      <th>Avg Latency</th>
                      <th class="th-right">Est. Cost</th>
                    </tr>
                  </thead>
                  <tbody id="ai-analytics-model-tbody">
                    <tr><td colspan="7" style="text-align:center;padding:14px;color:var(--text-muted)">Loading model analytics…</td></tr>
                  </tbody>
                </table>
              </div>
            </details>

            <details class="doc-details">
              <summary><span>Usage by Feature &amp; Top Active Users (30 Days)</span><span>Expand ▾</span></summary>
              <div class="table-wrap" style="margin-top:10px;margin-bottom:12px">
                <table>
                  <thead>
                    <tr>
                      <th>Feature</th>
                      <th>Today / Cap</th>
                      <th>30d Requests</th>
                      <th>Cached</th>
                      <th>Failed</th>
                      <th>Tokens</th>
                      <th class="th-right">Est. Cost</th>
                    </tr>
                  </thead>
                  <tbody id="ai-analytics-feature-tbody">
                    <tr><td colspan="7" style="text-align:center;padding:14px;color:var(--text-muted)">Loading feature breakdown…</td></tr>
                  </tbody>
                </table>
              </div>
              <div class="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>User</th>
                      <th>Today Reqs</th>
                      <th>30d Requests</th>
                      <th>Total Tokens</th>
                      <th class="th-right">Today / 30d USD</th>
                    </tr>
                  </thead>
                  <tbody id="ai-analytics-user-tbody">
                    <tr><td colspan="5" style="text-align:center;padding:14px;color:var(--text-muted)">No per-user AI requests logged yet.</td></tr>
                  </tbody>
                </table>
              </div>
            </details>
          </div>

          <div class="panel" aria-label="OpenRouter API Key Pool and Bulk Upload">
            <div class="panel-head">
              <div>
                <h2>OpenRouter Key Pool &amp; Bulk .txt Upload</h2>
                <p class="panel-copy">Upload a <code>.txt</code> file (10+ keys at once) or paste new OpenRouter keys. The system selects up to <strong>10 Active keys</strong> first and automatically pulls replacements from the database reserve if any hit quota — plus auto-rechecks every saved key every <strong>24 hours</strong> using 0 credits.</p>
              </div>
              <span id="ai-keys-pool-pill" class="ai-badge ok">0/10 Active Batch</span>
            </div>

            <label id="ai-keys-dropzone" class="key-dropzone" for="ai-keys-file-input">
              <input id="ai-keys-file-input" type="file" accept=".txt,text/plain" style="display:none">
              <span class="key-dropzone-title">Drop a .txt file of OpenRouter keys here, or click to browse</span>
              <span class="key-dropzone-sub">Supports 1–200 keys per upload (one <code>sk-or-v1-...</code> per line, or <code>Label | sk-or-v1-...</code>). Autosaves &amp; tests every key immediately using 0 credits.</span>
            </label>

            <div class="form-grid">
              <div class="field full">
                <label for="ai-keys-paste-input">Or Paste New OpenRouter Keys (1–200 keys, one per line)</label>
                <textarea id="ai-keys-paste-input" rows="3" autocomplete="off" spellcheck="false" placeholder="sk-or-v1-...&#10;Key 2 | sk-or-v1-..."></textarea>
              </div>
            </div>

            <div class="actions">
              <button id="ai-keys-save-btn" class="btn-primary" type="button">Save &amp; Test Keys (0 Credits)</button>
              <button id="ai-keys-test-all-btn" type="button">Re-Check All Keys (0 Credits)</button>
            </div>
            <div id="ai-keys-notice" class="notice" role="status" aria-live="polite"></div>
            <div id="ai-keys-upload-results" class="key-upload-results" aria-live="polite"></div>

            <div class="table-toolbar" style="margin-top:14px">
              <div class="segmented" id="ai-keys-filter-bar" role="tablist" aria-label="Filter saved OpenRouter keys">
                <button type="button" class="active" data-key-filter="all">All</button>
                <button type="button" data-key-filter="active10">Active 10 Batch</button>
                <button type="button" data-key-filter="reserve">DB Reserve</button>
                <button type="button" data-key-filter="exhausted">Exhausted</button>
                <button type="button" data-key-filter="invalid">Invalid / Paused</button>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
                <span id="ai-keys-visible-count" class="meta-inline">0 keys</span>
                <input id="ai-keys-search" class="table-search" type="search" placeholder="Search key label or masked ID…">
              </div>
            </div>

            <div class="table-wrap" style="margin-top:10px">
              <table>
                <thead>
                  <tr>
                    <th>Key Label &amp; Masked ID</th>
                    <th>Status</th>
                    <th>Quota &amp; Tier (0-Credit Check)</th>
                    <th class="th-right">Pool Actions</th>
                  </tr>
                </thead>
                <tbody id="ai-keys-tbody">
                  <tr><td colspan="4" style="text-align:center;padding:18px;color:var(--text-muted)">Loading OpenRouter key pool…</td></tr>
                </tbody>
              </table>
            </div>
          </div>

          <div class="panel" aria-label="Modality AI router and manual picker">
            <div class="panel-head">
              <div>
                <h2>Active Bot AI Selector (Auto by Input + Manual Override)</h2>
                <p class="panel-copy">The bot automatically picks a fast, free OpenRouter AI for each input (Text, Photo, Voice Note, Video) with your memory, feelings, and settings — or you can manually pin your favorite AI for each type below.</p>
              </div>
              <span id="modality-router-badge" class="meta-inline">Auto Free Router</span>
            </div>
            <div class="form-grid">
              <div class="field">
                <label for="active-model-text">Text Chat AI</label>
                <select id="active-model-text" aria-label="Text Chat AI model">
                  <option value="">Auto Free Router (24+ :free models + failover)</option>
                </select>
              </div>
              <div class="field">
                <label for="active-model-image">Photo &amp; Image Vision AI</label>
                <select id="active-model-image" aria-label="Photo and Image Vision AI model">
                  <option value="">Auto Free Vision Pool (:free VL models)</option>
                </select>
              </div>
              <div class="field">
                <label for="active-model-audio">Voice Note &amp; Audio AI</label>
                <select id="active-model-audio" aria-label="Voice Note and Audio AI model">
                  <option value="">Auto Free Audio Pool (:free audio models)</option>
                </select>
              </div>
              <div class="field">
                <label for="active-model-video">Video Clip AI</label>
                <select id="active-model-video" aria-label="Video Clip AI model">
                  <option value="">Auto Free Video Pool (:free video/frame models)</option>
                </select>
              </div>
            </div>
            <div class="actions">
              <button id="apply-modality-models-btn" class="btn-primary" type="button">Apply Selected AIs</button>
              <button id="reset-modality-models-btn" type="button">Use Auto Free Pool</button>
              <button id="sync-capable-openrouter-btn" type="button">⚡ Sync 40+ Capable OpenRouter Models</button>
            </div>
            <div id="modality-notice" class="notice" role="status" aria-live="polite"></div>
          </div>

          <div class="panel" aria-label="AI provider settings">
            <div class="panel-head">
              <div>
                <h2>Your AI Models (Priority Order)</h2>
                <p class="panel-copy">Enabled models run in order (1 = first choice, 2 = backup). If any hits quota or rate limits, the next fastest :free OpenRouter AI takes over automatically.</p>
              </div>
              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                <button id="quick-add-fast-openrouter" class="btn-sm btn-primary" type="button">⚡ Sync All Free &amp; Fast OpenRouter Models</button>
                <span id="provider-count" class="meta-inline">0 models</span>
              </div>
            </div>

            <div id="provider-cards" class="provider-cards" aria-label="Configured AI workers"></div>

            <div class="provider-toolbar">
              <select id="provider-select" aria-label="Saved AI workers"></select>
              <button id="clone-provider" class="hidden" type="button">+ Add Another Key</button>
            </div>

            <div id="provider-mode" class="provider-mode-bar">
              <span id="provider-mode-text">Creating New AI Worker</span>
              <span id="provider-sync-badge" class="meta-inline">Draft ready</span>
            </div>
            <p id="provider-key-note" class="field-doc" style="margin-bottom:14px"></p>

            <form id="provider-form">
              <div class="form-grid">
                <div class="field">
                  <label for="provider-name">Display Name</label>
                  <input id="provider-name" name="name" maxlength="60" placeholder="e.g. OpenRouter Main" required>
                  <p class="field-doc">Any short label you recognize (2–60 letters).</p>
                </div>
                <div class="field">
                  <label for="provider-type">AI Service</label>
                  <select id="provider-type" name="providerType">
                    <option value="openrouter">OpenRouter</option>
                    <option value="openai">OpenAI</option>
                    <option value="groq">Groq</option>
                    <option value="deepseek">DeepSeek</option>
                    <option value="gemini">Gemini</option>
                    <option value="together">Together</option>
                    <option value="custom">Other (OpenAI-compatible)</option>
                  </select>
                  <p class="field-doc">Fills in the server address and default model automatically.</p>
                </div>
                <div class="field full">
                  <label for="provider-url">Server Web Address (HTTPS)</label>
                  <input id="provider-url" name="baseUrl" type="url" inputmode="url" maxlength="300" placeholder="https://openrouter.ai/api/v1" required>
                  <p class="field-doc">Keep the default unless you use a custom AI provider.</p>
                </div>
                <div class="field">
                  <label for="provider-model">Model Name</label>
                  <input id="provider-model" name="defaultModel" maxlength="120" placeholder="openrouter/free" required>
                  <select id="openrouter-quick-pick" aria-label="Quick pick fast OpenRouter model" style="margin-top:8px">
                    <option value="">Pick from 32 fast OpenRouter models…</option>
                  </select>
                </div>
                <div class="field">
                  <label for="provider-key">API Key (optional if already saved)</label>
                  <div class="input-row">
                    <input id="provider-key" name="apiKey" type="text" maxlength="400" autocomplete="off" spellcheck="false" placeholder="Leave blank to reuse existing key">
                    <button id="toggle-provider-key" type="button" aria-pressed="true">Hide</button>
                  </div>
                  <label class="checkline" style="margin-top:8px"><input id="provider-reuse-key" type="checkbox" checked> Auto-use existing saved key for this service if blank</label>
                  <p id="provider-key-help" class="field-doc">Leave blank to inherit your existing OpenRouter key automatically.</p>
                </div>
                <div class="field">
                  <label for="provider-priority">Order (1 = Use First)</label>
                  <input id="provider-priority" name="priority" type="number" inputmode="numeric" min="1" max="100" step="1" value="1" required>
                </div>
                <div class="field">
                  <label for="provider-enabled">Turn On / Off</label>
                  <label class="checkline"><input id="provider-enabled" type="checkbox" checked> Use this AI model for replies</label>
                </div>
              </div>
              <div class="actions">
                <button id="save-provider" class="btn-primary" type="submit">Save AI Model</button>
                <button id="test-provider-btn" type="button">Test Key</button>
                <button id="clear-provider-key-btn" type="button" class="hidden">Clear Key</button>
                <button id="delete-provider-btn" type="button" class="btn-danger hidden">Delete</button>
              </div>
            </form>

            <div id="delete-provider-confirm" class="confirm-inline hidden" role="alert">
              <p id="delete-provider-confirm-text">Delete this AI worker from Neon? Any linked usage history will be unlinked cleanly.</p>
              <button id="confirm-delete-provider-btn" class="btn-sm btn-danger" type="button">Confirm Delete</button>
              <button id="cancel-delete-provider-btn" class="btn-sm" type="button">Cancel</button>
            </div>

            <div id="provider-notice" class="notice" role="status" aria-live="polite"></div>
            <div id="provider-test-output" class="test-output" aria-live="polite">
              <div id="provider-test-meta" class="test-meta"></div>
              <div id="provider-test-reply"></div>
            </div>

            <details id="bulk-details" class="doc-details">
              <summary><span>Batch Builder · Add up to 45 Free &amp; Fast Models at Once</span><span>Expand ▾</span></summary>
              <p class="panel-copy">Pick any of the free &amp; fast OpenRouter models below (zero-credit <code>:free</code> text, vision, audio, and video models + ultra-fast models). Leave Shared API Key blank to automatically reuse your existing saved key!</p>
              <div class="sample-row" style="margin-top:12px">
                <button id="bulk-select-free" class="btn-sm btn-primary" type="button">Select All Free ($0 Credit) Models</button>
                <button id="bulk-select-all" class="btn-sm" type="button">Select All Models</button>
                <button id="bulk-clear-all" class="btn-sm btn-ghost" type="button">Clear Selection</button>
              </div>
              <div id="bulk-presets" class="bulk-grid" aria-label="Fast OpenRouter models"></div>
              <div class="form-grid">
                <div class="field full">
                  <label for="bulk-custom-models">Extra Model IDs (optional, one per line)</label>
                  <textarea id="bulk-custom-models" placeholder="anthropic/claude-3.7-sonnet&#10;Fast Llama | meta-llama/llama-3.3-70b-instruct:free"></textarea>
                  <p class="field-doc">Format each line as <code>model_id</code> or <code>Custom Name | model_id</code>.</p>
                </div>
                <div class="field">
                  <label for="bulk-type">Batch Provider</label>
                  <select id="bulk-type">
                    <option value="openrouter">OpenRouter (https://openrouter.ai/api/v1)</option>
                    <option value="openai">OpenAI (https://api.openai.com/v1)</option>
                    <option value="groq">Groq (https://api.groq.com/openai/v1)</option>
                    <option value="deepseek">DeepSeek (https://api.deepseek.com/v1)</option>
                    <option value="gemini">Gemini (OpenAI-compatible)</option>
                    <option value="together">Together (https://api.together.xyz/v1)</option>
                  </select>
                </div>
                <div class="field">
                  <label for="bulk-api-key">Shared API Key (optional — reuses existing key if blank)</label>
                  <div class="input-row">
                    <input id="bulk-api-key" type="text" maxlength="400" autocomplete="off" spellcheck="false" placeholder="Leave blank to reuse existing saved key">
                    <button id="toggle-bulk-key" type="button" aria-pressed="true">Hide</button>
                  </div>
                  <label class="checkline" style="margin-top:8px"><input id="bulk-reuse-key" type="checkbox" checked> Reuse existing saved key for this provider</label>
                </div>
              </div>
              <div class="actions">
                <button id="bulk-add-button" class="btn-primary" type="button">Add Selected Models to Pool</button>
              </div>
              <div id="bulk-notice" class="notice" role="status" aria-live="polite"></div>
            </details>
          </div>

          <div class="panel" aria-label="Live bot tester">
            <div class="panel-head">
              <div>
                <h2>Test Your Bot Reply</h2>
                <p class="panel-copy">Send a practice message here to preview how your bot replies using your personality and AI keys.</p>
              </div>
            </div>
            <div class="sample-row">
              <button type="button" class="btn-sm bot-sample" data-sample="Hello! Who are you and how are you doing today?">Hello!</button>
              <button type="button" class="btn-sm bot-sample" data-sample="!help">!help</button>
              <button type="button" class="btn-sm bot-sample" data-sample="!persona">!persona</button>
              <button type="button" class="btn-sm bot-sample" data-sample="!search latest tech news">!search news</button>
            </div>
            <form id="bot-test-form">
              <div class="form-grid">
                <div class="field full">
                  <label for="bot-test-message">Practice Message</label>
                  <input id="bot-test-message" maxlength="2000" placeholder="Type a message or !command to test…" value="Hey! Confirm you can reply nicely." required>
                </div>
              </div>
              <div class="actions">
                <button id="bot-test-run" class="btn-primary" type="submit">Test Bot Now</button>
              </div>
            </form>
            <div id="bot-test-notice" class="notice" role="status" aria-live="polite"></div>
            <div id="bot-test-output" class="test-output" aria-live="polite">
              <div id="bot-test-meta" class="test-meta"></div>
              <div id="bot-test-reply"></div>
            </div>
          </div>
        </section>

        <!-- VIEW 3.5: BOT PERSONALITY & EMOTIONS -->
        <section id="sec-persona" class="section-view" data-tab-section="persona">
          <div class="view-header">
            <div>
              <h1>Bot Personality &amp; Emotions</h1>
              <p class="view-sub">Choose how your bot talks, how caring or flirty it is, and check what it has learned about the people who text it.</p>
            </div>
            <div class="view-actions">
              <button id="refresh-behavior-btn" class="btn-sm" type="button">Refresh List</button>
            </div>
          </div>

          <div class="panel" aria-label="Reply style and persona controls">
            <div class="panel-head">
              <div>
                <h2>Always-On Replies, Feelings &amp; Personality</h2>
                <p class="panel-copy">Your bot always replies to incoming messages (no pausing or ignoring) and simulates real-person typing before answering.</p>
              </div>
              <span id="behavior-meta" class="meta-inline">Always Reply: ON</span>
            </div>

            <form id="behavior-form">
              <div class="switch-grid" style="margin-bottom:16px">
                <div class="switch-card">
                  <div class="switch-copy">
                    <div class="switch-title">
                      <span>Always Reply to Messages</span>
                      <span class="switch-state on">ALWAYS ON</span>
                    </div>
                    <div class="switch-desc">Your bot answers every message naturally without ignoring chats or pausing when you type.</div>
                  </div>
                </div>
                <div class="switch-card">
                  <div class="switch-copy">
                    <div class="switch-title">
                      <span>Show "Typing..." While AI Thinks</span>
                      <span id="beh-typing-badge" class="switch-state on">ON</span>
                    </div>
                    <div class="switch-desc">Shows WhatsApp's live "typing…" bubble immediately while the AI thinks (works in private chats and groups).</div>
                  </div>
                  <label class="switch-control" aria-label="Show typing like a real person">
                    <input id="beh-human-typing" type="checkbox" checked>
                    <span class="switch-track"></span>
                  </label>
                </div>
                <div class="switch-card">
                  <div class="switch-copy">
                    <div class="switch-title">
                      <span>Type Words Live in Chat (Hacker Typing)</span>
                      <span id="beh-live-typing-badge" class="switch-state on">ON</span>
                    </div>
                    <div class="switch-desc">After the 0.5s pause, types the reply word-by-word inside WhatsApp in real time (shows WhatsApp's small Edited tag).</div>
                  </div>
                  <label class="switch-control" aria-label="Type words live in chat">
                    <input id="beh-live-typing" type="checkbox" checked>
                    <span class="switch-track"></span>
                  </label>
                </div>
              </div>

              <div class="form-grid">
                <div class="field">
                  <label for="beh-empathy">How Caring &amp; Sensitive</label>
                  <select id="beh-empathy">
                    <option value="high">Very Caring (Notices hidden sadness, tone &amp; warmth)</option>
                    <option value="balanced">Balanced (Warm and natural)</option>
                    <option value="direct">Short &amp; Direct (Helpful and brief)</option>
                  </select>
                </div>
                <div class="field">
                  <label for="beh-gender">Bot Gender</label>
                  <select id="beh-gender">
                    <option value="neutral">Neutral / Any</option>
                    <option value="female">Female</option>
                    <option value="male">Male</option>
                    <option value="custom">Custom</option>
                  </select>
                </div>
                <div class="field" id="beh-custom-gender-wrap">
                  <label for="beh-custom-gender">Custom Gender Name</label>
                  <input id="beh-custom-gender" maxlength="40" placeholder="e.g. non-binary">
                </div>
                <div class="field">
                  <label for="beh-age">Bot Age (18–99 or leave blank)</label>
                  <input id="beh-age" type="number" inputmode="numeric" min="18" max="99" step="1" placeholder="Optional (18+)">
                  <p class="field-doc">Must be 18 or older if entered.</p>
                </div>
                <div class="field">
                  <label for="beh-vibe">Personality Style (Vibe)</label>
                  <select id="beh-vibe">
                    <option value="warm_human">Warm &amp; Human (Friendly and caring)</option>
                    <option value="confident_charming">Confident &amp; Charming</option>
                    <option value="chill_bestie">Chill Bestie</option>
                    <option value="witty_sharp">Funny &amp; Witty</option>
                    <option value="caring_soft">Gentle &amp; Sweet</option>
                    <option value="executive_pro">Polite &amp; Professional</option>
                    <option value="custom">Use My Custom Note Below</option>
                  </select>
                </div>
                <div class="field">
                  <label for="beh-flirt-level">Flirt Level (Private Chats Only)</label>
                  <select id="beh-flirt-level">
                    <option value="off">Off</option>
                    <option value="subtle">Light &amp; Sweet (Gentle compliments)</option>
                    <option value="playful">Playful (Teasing &amp; fun)</option>
                    <option value="romantic">Romantic (Warm &amp; affectionate 18+)</option>
                  </select>
                  <p class="field-doc">Automatically pauses flirting if the person sounds stressed, sad, or hiding pain.</p>
                </div>
                <div class="field full">
                  <label for="beh-vibe-note">Extra Personality Notes (Optional)</label>
                  <textarea id="beh-vibe-note" maxlength="400" placeholder="e.g. Talk like a close friend who remembers small details, cracks light jokes, and checks on people kindly."></textarea>
                </div>
              </div>

              <div class="form-grid" style="margin-top:12px">
                <div class="field">
                  <label class="checkline"><input id="beh-memory-on" type="checkbox" checked> Remember what people like, dislike &amp; share</label>
                </div>
                <div class="field">
                  <label class="checkline"><input id="beh-emotion-on" type="checkbox" checked> Guess if someone's day is good or bad from texts</label>
                </div>
                <div class="field">
                  <label class="checkline"><input id="beh-masked-on" type="checkbox" checked> Spot fake smiles (e.g. 😂/🙂 used when hurting)</label>
                </div>
                <div class="field">
                  <label class="checkline"><input id="beh-checkin-on" type="checkbox" checked> Gently check in when someone seems down</label>
                </div>
                <div class="field">
                  <label class="checkline"><input id="beh-flirt-on" type="checkbox"> Turn ON Flirt Mode in private 1-on-1 chats</label>
                </div>
                <div class="field">
                  <label class="checkline"><input id="beh-reminders-on" type="checkbox" checked> Allow WhatsApp reminders (!remind)</label>
                </div>
              </div>

              <div class="actions">
                <button id="save-behavior-btn" class="btn-primary" type="submit">Save Personality Settings</button>
              </div>
            </form>
            <div id="behavior-notice" class="notice" role="status" aria-live="polite"></div>
          </div>

          <div class="panel" aria-label="Contact emotional radar and learned memory">
            <div class="panel-head">
              <div>
                <h2>What the Bot Knows About People</h2>
                <p class="panel-copy">Live mood read (including hidden sadness behind smiley emojis), saved likes/facts, notes, and per-person flirt rules.</p>
              </div>
              <span id="contacts-count-meta" class="meta-inline">0 people</span>
            </div>

            <div class="table-toolbar">
              <div class="segmented" id="contacts-filter-bar" role="tablist" aria-label="Filter contacts by mood">
                <button type="button" class="active" data-contact-filter="all">All</button>
                <button type="button" data-contact-filter="masked">Masked Hurt</button>
                <button type="button" data-contact-filter="rough">Rough / Stressed</button>
                <button type="button" data-contact-filter="good">Good / Great</button>
              </div>
              <input id="contacts-search" class="table-search" type="search" placeholder="Search contact, mood, or likes…">
            </div>

            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Contact</th>
                    <th>Day Mood Prediction</th>
                    <th>Likes, Facts &amp; Personality</th>
                    <th>Owner Override</th>
                    <th class="th-right">Actions</th>
                  </tr>
                </thead>
                <tbody id="contacts-tbody">
                  <tr><td colspan="5" style="text-align:center;padding:24px;color:var(--text-muted)">Loading learned contacts…</td></tr>
                </tbody>
              </table>
            </div>

            <div id="contact-edit-box" class="doc-details hidden" style="margin-top:16px">
              <div class="panel-head" style="margin-bottom:10px">
                <div>
                  <h2 id="contact-edit-title" style="font-size:15.5px">Edit Contact Memory</h2>
                  <p class="panel-copy">Customize name, per-contact flirt setting, likes, or private owner notes.</p>
                </div>
                <button id="contact-edit-cancel" class="btn-sm btn-ghost" type="button">Close</button>
              </div>
              <form id="contact-edit-form">
                <div class="form-grid">
                  <div class="field">
                    <label for="ce-name">Preferred Name</label>
                    <input id="ce-name" maxlength="80" placeholder="Display name">
                  </div>
                  <div class="field">
                    <label for="ce-flirt">Flirt Override</label>
                    <select id="ce-flirt">
                      <option value="">Use global setting</option>
                      <option value="off">Force Off</option>
                      <option value="subtle">Subtle</option>
                      <option value="playful">Playful</option>
                      <option value="romantic">Romantic</option>
                    </select>
                  </div>
                  <div class="field">
                    <label for="ce-likes">Likes (comma-separated)</label>
                    <input id="ce-likes" maxlength="400" placeholder="coffee, jazz, late night drives">
                  </div>
                  <div class="field">
                    <label for="ce-dislikes">Dislikes (comma-separated)</label>
                    <input id="ce-dislikes" maxlength="400" placeholder="mornings, fake promises">
                  </div>
                  <div class="field full">
                    <label for="ce-notes">Owner Notes (used gently in AI context)</label>
                    <input id="ce-notes" maxlength="300" placeholder="e.g. Close friend going through exams — check in kindly">
                  </div>
                </div>
                <div class="actions">
                  <button id="ce-save-btn" class="btn-primary btn-sm" type="submit">Save Contact Override</button>
                </div>
              </form>
            </div>
          </div>

          <div class="panel" aria-label="AI Memory PDFs consolidated when idle">
            <div class="panel-head">
              <div>
                <h2>AI Memory PDFs (Auto-Saved When Idle)</h2>
                <p class="panel-copy">When the bot isn't busy replying, it saves what it learned about each person into compact searchable PDF dossiers in Neon so future replies remember details without wasting extra AI tokens.</p>
              </div>
              <div class="btn-row" style="margin-top:0">
                <span id="memory-pdfs-meta" class="meta-inline">0 PDFs saved</span>
                <button id="consolidate-memory-pdfs-btn" class="btn-sm btn-primary" type="button">Consolidate Memory PDFs Now</button>
              </div>
            </div>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Contact</th>
                    <th>Facts Saved</th>
                    <th>PDF Size</th>
                    <th>Updated</th>
                    <th class="th-right">Download</th>
                  </tr>
                </thead>
                <tbody id="memory-pdfs-tbody">
                  <tr><td colspan="5" style="text-align:center;padding:20px;color:var(--text-muted)">Memory PDFs generate automatically whenever the worker is idle.</td></tr>
                </tbody>
              </table>
            </div>
          </div>

          <div class="panel" aria-label="Scheduled WhatsApp reminders">
            <div class="panel-head">
              <div>
                <h2>Scheduled WhatsApp Reminders</h2>
                <p class="panel-copy">Reminders created via <code>!remind &lt;time&gt; &lt;note&gt;</code> in chat are delivered automatically by the 30s watchdog.</p>
              </div>
              <span id="reminders-count-meta" class="meta-inline">0 queued</span>
            </div>
            <div id="reminders-list" class="logs-list"></div>
          </div>
        </section>

        <!-- VIEW 4: LIVE LOGS -->
        <section id="sec-logs" class="section-view" data-tab-section="logs">
          <div class="view-header">
            <div>
              <h1>Live Activity Logs</h1>
              <p class="view-sub">Watch website sync checks, 10-minute health checks, WhatsApp messages, and errors in real time.</p>
            </div>
            <div class="view-actions">
              <button id="logs-live-toggle" class="btn-sm" type="button" aria-pressed="true">Auto Refresh: On</button>
              <button id="refresh-logs-btn" class="btn-sm" type="button">Refresh</button>
              <button id="clear-logs-btn" class="btn-sm btn-ghost" type="button">Clear</button>
            </div>
          </div>

          <div class="panel" aria-label="Worker logs stream">
            <div id="keepalive-status-banner" class="logs-summary">
              <strong>Auto Health Check Active:</strong> Checking status…
            </div>
            <div id="vercel-fetch-banner" class="logs-summary waiting">
              <strong>Waiting for Website Sync:</strong> Make sure <code>WHATSAPP_WORKER_URL</code> on your Vercel site points to this server address.
            </div>

            <div class="table-toolbar" style="margin-top:14px">
              <div class="segmented" id="logs-filter-bar" role="tablist" aria-label="Filter logs by category">
                <button type="button" class="active" data-log-filter="all">All</button>
                <button type="button" data-log-filter="vercel">Website</button>
                <button type="button" data-log-filter="whatsapp">WhatsApp</button>
                <button type="button" data-log-filter="job">Tasks</button>
                <button type="button" data-log-filter="system">System</button>
              </div>
              <input id="logs-search" class="table-search" type="search" placeholder="Search logs…">
            </div>

            <div id="logs-list" class="logs-list" aria-live="polite"></div>
          </div>
        </section>

        <!-- VIEW 4.5: CONTACTS & STATUS VIEWER -->
        <section id="sec-contacts" class="section-view" data-tab-section="contacts">
          <div class="view-header">
            <div>
              <h1>Contacts &amp; Status Saver</h1>
              <p class="view-sub">View saved contacts with real phone numbers, choose who to watch for WhatsApp statuses, and save active statuses to your chat.</p>
            </div>
            <div class="view-actions">
              <select id="dir-user-select" aria-label="Select account user" style="min-width:210px"></select>
              <button id="sync-contacts-btn" class="btn-sm btn-primary" type="button">Sync Contacts</button>
              <button id="refresh-contacts-status-btn" class="btn-sm" type="button">Refresh</button>
            </div>
          </div>

          <div class="panel" aria-label="Status monitoring preferences">
            <div class="panel-head">
              <div>
                <h2>Status Viewer &amp; Auto-Reaction Settings</h2>
                <p class="panel-copy">Choose per user whether contacts' statuses are marked as viewed, automatically reacted to with emojis, or saved to your own chat. Matches your <code>.status</code>, <code>.autoview</code>, and <code>.autoreact</code> commands.</p>
              </div>
              <span id="status-prefs-meta" class="meta-inline">All contacts</span>
            </div>

            <form id="status-prefs-form">
              <div class="form-grid">
                <div class="field">
                  <label for="sp-mode">Who to Watch</label>
                  <select id="sp-mode">
                    <option value="all">Everyone (Except Excluded)</option>
                    <option value="selected">Selected Contacts Only</option>
                    <option value="exclude">Everyone Except Excluded</option>
                  </select>
                </div>
                <div class="field">
                  <label>Viewing &amp; Saving</label>
                  <div class="kv-list" style="gap:6px">
                    <label class="checkline"><input id="sp-enabled" type="checkbox" checked> Turn ON Status Monitor</label>
                    <label class="checkline"><input id="sp-autoview" type="checkbox" checked> Mark Contacts' Statuses as Viewed (<code>.autoview</code>)</label>
                    <label class="checkline"><input id="sp-autodownload" type="checkbox"> Automatically send new statuses to my own chat</label>
                    <label class="checkline"><input id="sp-notify" type="checkbox"> Send me a WhatsApp alert when someone posts a status</label>
                  </div>
                </div>
                <div class="field">
                  <label>Auto Emoji Reactions</label>
                  <div class="kv-list" style="gap:8px">
                    <label class="checkline"><input id="sp-autoreact" type="checkbox"> Automatically react to statuses with emojis (<code>.autoreact</code>)</label>
                    <div>
                      <label for="sp-react-emojis" style="font-size:12px">Single Emoji or Emoji List (comma or space separated)</label>
                      <input id="sp-react-emojis" maxlength="140" placeholder="❤️, 🔥, 😍, 👏">
                    </div>
                  </div>
                </div>
                <div class="field">
                  <label for="sp-react-mode">How Emoji Is Picked</label>
                  <select id="sp-react-mode">
                    <option value="rotate">Rotate Through List (One After Another)</option>
                    <option value="random">Random From List</option>
                    <option value="single">Always First Emoji</option>
                  </select>
                </div>
                <div class="field full">
                  <label>Types to Save</label>
                  <div class="btn-row" style="margin-top:4px">
                    <label class="checkline"><input id="sp-img" type="checkbox" checked> Photos</label>
                    <label class="checkline"><input id="sp-vid" type="checkbox" checked> Videos</label>
                    <label class="checkline"><input id="sp-txt" type="checkbox" checked> Text Statuses</label>
                  </div>
                </div>
              </div>
              <div class="actions">
                <button id="sp-save-btn" class="btn-primary btn-sm" type="submit">Save Status Settings</button>
              </div>
            </form>
            <div id="status-prefs-notice" class="notice" role="status" aria-live="polite"></div>
          </div>

          <div class="panel" aria-label="Saved WhatsApp contacts">
            <div class="panel-head">
              <div>
                <h2>Saved Contacts &amp; Phone Numbers</h2>
                <p class="panel-copy"><strong>Automatic Sync Active:</strong> Contacts, chats, group participants, and WhatsApp privacy IDs (<code>@lid</code>) sync automatically from WhatsApp with zero manual steps.</p>
              </div>
              <span id="dir-contacts-meta" class="meta-inline">0 contacts</span>
            </div>

            <details class="doc-details" style="margin-bottom:14px">
              <summary><span>Optional: Import Extra Contacts From Phonebook / .vcf / .csv</span><span id="phone-import-support">Toggle ▾</span></summary>
              <div class="form-grid" style="margin-top:12px">
                <div class="field">
                  <label for="import-default-cc">Default Country Code</label>
                  <input id="import-default-cc" maxlength="6" value="254" placeholder="254">
                </div>
                <div class="field">
                  <label for="import-contacts-file">Upload .vcf (vCard) or .csv</label>
                  <input id="import-contacts-file" type="file" accept=".vcf,.vcard,.csv,.txt,text/vcard,text/csv,text/plain">
                </div>
                <div class="field full">
                  <label for="import-contacts-paste">Or Paste Contacts (e.g. <code>Alice, +254712345678</code> one per line)</label>
                  <textarea id="import-contacts-paste" rows="3" placeholder="John Doe, +254712345678&#10;Jane Smith, 0722000111"></textarea>
                </div>
              </div>
              <div class="actions">
                <button id="pick-phone-contacts-btn" class="btn-sm btn-primary" type="button">Pick From Phone Contacts</button>
                <button id="import-paste-contacts-btn" class="btn-sm" type="button">Import Uploaded / Pasted Contacts</button>
              </div>
              <div id="phone-import-notice" class="notice" role="status" aria-live="polite"></div>
            </details>

            <div class="table-toolbar">
              <div class="segmented" id="dir-res-filter" role="tablist" aria-label="Filter contacts">
                <button type="button" class="active" data-dir-filter="all">All</button>
                <button type="button" data-dir-filter="resolved">Has Phone Number</button>
                <button type="button" data-dir-filter="unresolved_lid">Privacy ID Only</button>
                <button type="button" data-dir-filter="group">Groups</button>
              </div>
              <input id="dir-contacts-search" class="table-search" type="search" placeholder="Search name or phone…">
            </div>

            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Phone Number</th>
                    <th>WhatsApp Privacy ID</th>
                    <th>Status Watch</th>
                    <th class="th-right">Watch Setting</th>
                  </tr>
                </thead>
                <tbody id="dir-contacts-tbody">
                  <tr><td colspan="5" style="text-align:center;padding:24px;color:var(--text-muted)">Pick a user above to view their contacts.</td></tr>
                </tbody>
              </table>
            </div>
          </div>

          <div class="panel" aria-label="Recent 24h statuses">
            <div class="panel-head">
              <div>
                <h2>Recent Status Updates (Last 24h)</h2>
                <p class="panel-copy">Statuses posted by your contacts in the last 24 hours. React with an emoji or save directly to WhatsApp.</p>
              </div>
              <span id="statuses-count-meta" class="meta-inline">0 active</span>
            </div>

            <div class="table-toolbar">
              <div class="segmented" id="status-type-filter" role="tablist" aria-label="Filter statuses by type">
                <button type="button" class="active" data-status-type="all">All</button>
                <button type="button" data-status-type="image">Photos</button>
                <button type="button" data-status-type="video">Videos</button>
                <button type="button" data-status-type="text">Text</button>
              </div>
              <input id="status-search" class="table-search" type="search" placeholder="Search sender or caption…">
            </div>

            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Sender</th>
                    <th>Type &amp; State</th>
                    <th>Caption / Text</th>
                    <th>Posted</th>
                    <th class="th-right">React &amp; Save</th>
                  </tr>
                </thead>
                <tbody id="statuses-tbody">
                  <tr><td colspan="5" style="text-align:center;padding:24px;color:var(--text-muted)">No recent statuses saved yet.</td></tr>
                </tbody>
              </table>
            </div>
          </div>

          <div class="panel" aria-label="My status reactions list">
            <div class="panel-head">
              <div>
                <h2>My Status Reactions History</h2>
                <p class="panel-copy">All automatic and manual emoji reactions sent from this user's WhatsApp bot to different contacts' statuses.</p>
              </div>
              <span id="status-reactions-meta" class="meta-inline">0 reactions</span>
            </div>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Contact</th>
                    <th>Emoji</th>
                    <th>Mode</th>
                    <th>Status Preview</th>
                    <th>Time</th>
                  </tr>
                </thead>
                <tbody id="status-reactions-tbody">
                  <tr><td colspan="5" style="text-align:center;padding:20px;color:var(--text-muted)">No status reactions sent yet.</td></tr>
                </tbody>
              </table>
            </div>
          </div>

          <div class="panel" aria-label="View-Once media vault">
            <div class="panel-head">
              <div>
                <h2>View-Once Vault (See &amp; Save)</h2>
                <p class="panel-copy">Captured view-once photos, videos, and voice notes. View right here, download to your device, or send to WhatsApp anytime (<code>.vv</code>).</p>
              </div>
              <span id="view-once-meta" class="meta-inline">0 items</span>
            </div>
            <div id="view-once-list" class="logs-list"></div>
          </div>

          <div class="panel" aria-label="Recovered deleted messages vault">
            <div class="panel-head">
              <div>
                <h2>Recovered Deleted Messages (Anti-Delete)</h2>
                <p class="panel-copy">Messages and media deleted by contacts before you read them, recovered automatically.</p>
              </div>
              <span id="anti-delete-meta" class="meta-inline">0 recovered</span>
            </div>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Sender &amp; Chat</th>
                    <th>Type</th>
                    <th>Recovered Text / Media</th>
                    <th>Deleted</th>
                  </tr>
                </thead>
                <tbody id="anti-delete-tbody">
                  <tr><td colspan="4" style="text-align:center;padding:20px;color:var(--text-muted)">No deleted messages recovered yet.</td></tr>
                </tbody>
              </table>
            </div>
          </div>
        </section>

        <!-- VIEW 4.8: FEATURES & USER CONTROLS -->
        <section id="sec-platform" class="section-view" data-tab-section="platform">
          <div class="view-header">
            <div>
              <h1>Features &amp; User Controls</h1>
              <p class="view-sub">Turn bot features ON or OFF for everyone or for a specific user, check plans, and manage scheduled messages.</p>
            </div>
            <div class="view-actions">
              <button id="refresh-platform-btn" class="btn-sm" type="button">Refresh</button>
            </div>
          </div>

          <div class="panel" aria-label="Global admin function switches">
            <div class="panel-head">
              <div>
                <h2>Master Feature Switches (All Bots)</h2>
                <p class="panel-copy">Turn any major bot feature ON or OFF instantly across every connected WhatsApp account.</p>
              </div>
              <div class="btn-row" style="margin-top:0">
                <span id="global-flags-meta" class="meta-inline">Loading switches…</span>
                <button id="reset-global-flags-btn" class="btn-sm btn-ghost" type="button">Turn All Back On</button>
              </div>
            </div>
            <div id="global-flags-grid" class="switch-grid"></div>
            <div id="global-flags-notice" class="notice" role="status" aria-live="polite"></div>
          </div>

          <div class="panel" aria-label="Users and plans directory">
            <div class="panel-head">
              <div>
                <h2>User Accounts &amp; Plans</h2>
                <p class="panel-copy">All registered user bots. Click Features next to any user to customize their settings.</p>
              </div>
              <span id="users-count-meta" class="meta-inline">0 users</span>
            </div>

            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Account</th>
                    <th>Phone</th>
                    <th>Plan &amp; Status</th>
                    <th>WhatsApp Status</th>
                    <th class="th-right">Manage</th>
                  </tr>
                </thead>
                <tbody id="users-tbody">
                  <tr><td colspan="5" style="text-align:center;padding:24px;color:var(--text-muted)">Loading user accounts…</td></tr>
                </tbody>
              </table>
            </div>
          </div>

          <div class="panel" aria-label="Per-user bot settings">
            <div class="panel-head">
              <div>
                <h2>Single-User Feature Settings</h2>
                <p class="panel-copy">Customize commands, anti-delete, group protection, status saver, welcome messages, and AI style for one account.</p>
              </div>
              <select id="settings-user-select" aria-label="Select user for settings" style="min-width:210px"></select>
            </div>

            <div id="us-ai-switch-banner" class="notice" role="status" aria-live="polite" style="margin-bottom:14px"></div>
            <div id="us-ai-summary-note" class="logs-summary" style="margin-bottom:14px">
              <strong>Protected Free AI Pool:</strong> Automatically picks the best available free assistant for each message.
            </div>

            <form id="user-settings-form">
              <div class="form-grid">
                <div class="field">
                  <label for="us-prefix">Command Symbol</label>
                  <select id="us-prefix">
                    <option value=".">. (dot — e.g. .menu, .status)</option>
                    <option value="!">! (bang — e.g. !menu, !help)</option>
                    <option value="/">/ (slash)</option>
                    <option value="#"># (hash)</option>
                  </select>
                </div>
                <div class="field">
                  <label for="us-ai-mode">AI Selection Experience</label>
                  <select id="us-ai-mode">
                    <option value="auto">Auto AI (Recommended — Best Free Assistant Per Task)</option>
                    <option value="preferred_with_fallback">Preferred Model + Automatic Failover</option>
                    <option value="task_specific">Task-Specific Preferences</option>
                    <option value="specific">Pinned Favorite Model</option>
                  </select>
                </div>
                <div class="field">
                  <label for="us-model-select">Text Bot AI Model (Auto Free Pool or Manual)</label>
                  <select id="us-model-select" aria-label="Pick text bot AI model" style="margin-bottom:8px">
                    <option value="">Auto Pool (Failover + :free Zero-Credit Backup)</option>
                  </select>
                  <input id="us-model" maxlength="120" placeholder="Leave blank for Auto Pool, or pick above">
                </div>
                <div class="field">
                  <label for="us-image-model">Photo/Image AI (Auto Free Vision Pool)</label>
                  <select id="us-image-model" aria-label="Pick image vision AI model">
                    <option value="">Auto Free Vision Pool (:free)</option>
                  </select>
                </div>
                <div class="field">
                  <label for="us-audio-model">Voice/Audio AI (Auto Free Audio Pool)</label>
                  <select id="us-audio-model" aria-label="Pick voice audio AI model">
                    <option value="">Auto Free Audio Pool (:free)</option>
                  </select>
                </div>
                <div class="field">
                  <label for="us-video-model">Video Clip AI (Auto Free Video Pool)</label>
                  <select id="us-video-model" aria-label="Pick video AI model">
                    <option value="">Auto Free Video Pool (:free)</option>
                  </select>
                </div>
                <div class="field">
                  <label for="us-lang">Reply Language</label>
                  <input id="us-lang" maxlength="32" placeholder="auto">
                </div>
                <div class="field">
                  <label for="us-style">Reply Length &amp; Tone</label>
                  <select id="us-style">
                    <option value="concise">Short &amp; Quick</option>
                    <option value="natural">Natural (Recommended)</option>
                    <option value="detailed">Detailed</option>
                  </select>
                </div>
                <div class="field">
                  <label for="us-flirt">Flirt Setting</label>
                  <select id="us-flirt">
                    <option value="off">Off</option>
                    <option value="subtle">Light &amp; Sweet</option>
                    <option value="playful">Playful</option>
                    <option value="romantic">Romantic</option>
                  </select>
                </div>
                <div class="field">
                  <label for="us-maxwarn">Warnings Before Group Removal</label>
                  <input id="us-maxwarn" type="number" min="1" max="10" step="1" value="3">
                </div>
                <div class="field full">
                  <label>Turn Features ON / OFF for This User</label>
                  <div class="form-grid" style="margin-top:6px">
                    <label class="checkline"><input id="us-ai" type="checkbox" checked> AI Chat &amp; Replies</label>
                    <label class="checkline"><input id="us-autoreply" type="checkbox" checked> Auto-Reply to Incoming Texts</label>
                    <label class="checkline"><input id="us-antidelete" type="checkbox" checked> Anti-Delete (Save Deleted Texts &amp; Media)</label>
                    <label class="checkline"><input id="us-viewonce" type="checkbox" checked> View-Once Saver (.vv)</label>
                    <label class="checkline"><input id="us-viewonce-auto" type="checkbox" checked> Auto-Send View-Once to Own Chat</label>
                    <label class="checkline"><input id="us-memory" type="checkbox" checked> Remember Contact Likes &amp; Mood</label>
                    <label class="checkline"><input id="us-status" type="checkbox" checked> Status Saver (.status)</label>
                    <label class="checkline"><input id="us-group" type="checkbox" checked> Group Admin Tools</label>
                    <label class="checkline"><input id="us-welcome" type="checkbox"> Welcome New Group Members</label>
                    <label class="checkline"><input id="us-goodbye" type="checkbox"> Goodbye Messages</label>
                    <label class="checkline"><input id="us-antilink" type="checkbox"> Block Links in Groups</label>
                    <label class="checkline"><input id="us-antispam" type="checkbox"> Stop Spam Floods in Groups</label>
                    <label class="checkline"><input id="us-media" type="checkbox" checked> Stickers, Photos &amp; Downloads</label>
                    <label class="checkline"><input id="us-schedule" type="checkbox" checked> Scheduled Messages &amp; Reminders</label>
                    <label class="checkline"><input id="us-util" type="checkbox" checked> Weather, Calculator &amp; Translate</label>
                  </div>
                </div>
                <div class="field">
                  <label for="us-welcome-msg">Welcome Message</label>
                  <input id="us-welcome-msg" maxlength="400" placeholder="Welcome {name} to {group}!">
                </div>
                <div class="field">
                  <label for="us-goodbye-msg">Goodbye Message</label>
                  <input id="us-goodbye-msg" maxlength="400" placeholder="Goodbye {name}, wishing you the best!">
                </div>
              </div>
              <div class="actions">
                <button id="us-save-btn" class="btn-primary" type="submit">Save User Settings</button>
              </div>
            </form>
            <div id="user-settings-notice" class="notice" role="status" aria-live="polite"></div>
          </div>

          <div class="panel" aria-label="Scheduled messages and delivery retry queues">
            <div class="panel-head">
              <div>
                <h2>Scheduled Messages &amp; Delivery Retry Queues</h2>
                <p class="panel-copy">Live view of <code>bot_scheduled_messages</code>, <code>bot_failed_messages</code>, and <code>worker_jobs</code>.</p>
              </div>
              <span id="queues-count-meta" class="meta-inline">0 items</span>
            </div>

            <div class="table-wrap" style="margin-bottom:14px">
              <table>
                <thead>
                  <tr>
                    <th>Queue / Target</th>
                    <th>Content / Type</th>
                    <th>Status / Attempts</th>
                    <th>Next Run / Error</th>
                    <th class="th-right">Action</th>
                  </tr>
                </thead>
                <tbody id="queues-tbody">
                  <tr><td colspan="5" style="text-align:center;padding:24px;color:var(--text-muted)">Loading queues…</td></tr>
                </tbody>
              </table>
            </div>
          </div>
        </section>

        <!-- VIEW 4.8: WORKER INTELLIGENCE CENTER -->
        <section id="sec-worker-intel" class="section-view" data-tab-section="worker-intel">
          <div class="view-header">
            <div>
              <h1>Worker Intelligence Center</h1>
              <p class="view-sub">Connect, discover, benchmark, and verify the Railway Baileys worker, inspect all 7 operational stages, explore signed endpoints safely, and review text-only engineering diagnostics.</p>
            </div>
            <div class="view-actions">
              <button id="intel-refresh-btn" class="btn-sm" type="button">Refresh Telemetry</button>
              <button id="intel-discover-btn" class="btn-sm btn-primary" type="button">Discover Routes</button>
              <button id="intel-run-diag-btn" class="btn-sm" type="button">Run Safe Tests</button>
            </div>
          </div>

          <!-- A. WORKER CONNECTION -->
          <div class="panel" aria-label="Worker Connection Manager">
            <div class="panel-head">
              <div>
                <h2>A. Worker Connection</h2>
                <p class="panel-copy">Configure the external HTTPS Railway worker base URL (SSRF-verified) or inspect this live worker runtime, HMAC authentication, and contract compatibility.</p>
              </div>
              <span id="intel-conn-badge" class="ai-badge accent">Checking…</span>
            </div>
            <div class="form-grid">
              <div class="field">
                <label for="intel-worker-url">Railway Worker Base URL (HTTPS)</label>
                <input id="intel-worker-url" type="url" placeholder="https://your-worker.up.railway.app">
              </div>
              <div class="field">
                <label for="intel-worker-label">Environment Label</label>
                <input id="intel-worker-label" maxlength="80" placeholder="Railway Production Worker">
              </div>
            </div>
            <div class="actions">
              <button id="intel-save-url-btn" class="btn-sm btn-primary" type="button">Save &amp; Auto-Verify</button>
              <button id="intel-test-conn-btn" class="btn-sm" type="button">Test Connection</button>
              <button id="intel-reconnect-diag-btn" class="btn-sm" type="button">Reconnect Diagnostics</button>
            </div>
            <div class="kv-list" style="margin-top:12px">
              <div class="kv-row"><span>Worker Target / Instance</span><strong id="intel-meta-target" class="tabular">—</strong></div>
              <div class="kv-row"><span>Version &amp; Manifest</span><strong id="intel-meta-version" class="tabular">—</strong></div>
              <div class="kv-row"><span>Last Health Check</span><strong id="intel-meta-verified" class="tabular">—</strong></div>
              <div class="kv-row"><span>Last Auth / Error Note</span><strong id="intel-meta-error">—</strong></div>
            </div>
            <div id="intel-conn-notice" class="notice" role="status" aria-live="polite"></div>
          </div>

          <!-- B. LIVE HEALTH (7 STAGES) -->
          <div class="panel" aria-label="Live Worker 7-Stage Health">
            <div class="panel-head">
              <div>
                <h2>B. Live Health (Differentiated 7-Stage Pipeline)</h2>
                <p class="panel-copy">HTTP process liveness never implies WhatsApp connectivity. Each stage is verified independently from runtime, PostgreSQL server time, lease fencing, and Baileys socket events.</p>
              </div>
              <span id="intel-lease-badge" class="meta-inline">Lease unknown</span>
            </div>
            <div id="intel-stages-grid" class="stage-grid"></div>
            <div class="kpi-grid" style="margin-top:14px;margin-bottom:0">
              <div class="kpi-cell">
                <span class="kpi-label">Active Lease &amp; Fencing</span>
                <strong id="intel-kpi-lease" class="kpi-val">—</strong>
                <span id="intel-kpi-lease-sub" class="kpi-sub">DB server clock</span>
              </div>
              <div class="kpi-cell">
                <span class="kpi-label">WhatsApp Sessions</span>
                <strong id="intel-kpi-sessions" class="kpi-val">—</strong>
                <span id="intel-kpi-sessions-sub" class="kpi-sub">Connected vs desired</span>
              </div>
              <div class="kpi-cell">
                <span class="kpi-label">Queues &amp; Messages</span>
                <strong id="intel-kpi-queues" class="kpi-val">—</strong>
                <span id="intel-kpi-queues-sub" class="kpi-sub">Jobs · due retries</span>
              </div>
              <div class="kpi-cell">
                <span class="kpi-label">Uptime &amp; Memory</span>
                <strong id="intel-kpi-memory" class="kpi-val">—</strong>
                <span id="intel-kpi-memory-sub" class="kpi-sub">RSS / Heap · heartbeat</span>
              </div>
            </div>
          </div>

          <!-- C. ROUTE EXPLORER -->
          <div class="panel" aria-label="Autonomous Route Explorer">
            <div class="panel-head">
              <div>
                <h2>C. Route Explorer &amp; Compatibility Matrix</h2>
                <p class="panel-copy">Compares discovered worker routes against <code>VERCEL_ROUTE_CONTRACT</code>. Only <strong>READ SAFE</strong> endpoints can be probed here; stateful WhatsApp write routes are protected.</p>
              </div>
              <span id="intel-route-summary" class="meta-inline">0 routes</span>
            </div>
            <div class="table-toolbar">
              <div class="segmented" id="intel-route-filter" role="tablist" aria-label="Filter routes">
                <button type="button" class="active" data-intel-rfilter="all">All</button>
                <button type="button" data-intel-rfilter="read_only_safe">Read-Safe Only</button>
                <button type="button" data-intel-rfilter="compatible">Compatible</button>
                <button type="button" data-intel-rfilter="issues">Missing / Mismatch</button>
              </div>
              <input id="intel-route-search" class="table-search" type="search" placeholder="Filter by path, method, or category…">
            </div>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Method &amp; Path</th>
                    <th>Auth &amp; Safety</th>
                    <th>Compatibility</th>
                    <th>Notes</th>
                    <th class="th-right">Safe Probe</th>
                  </tr>
                </thead>
                <tbody id="intel-routes-tbody">
                  <tr><td colspan="5" style="text-align:center;padding:22px;color:var(--text-muted)">Click "Discover Routes" to populate route telemetry.</td></tr>
                </tbody>
              </table>
            </div>
          </div>

          <!-- D. AI ENGINEERING REPORT -->
          <div class="panel" aria-label="AI Engineering Diagnostics">
            <div class="panel-head">
              <div>
                <h2>D. AI Engineering Report (Text-Only Reasoning)</h2>
                <p class="panel-copy">Runs zero-credit deterministic invariant checks first, with optional text-only OpenRouter architecture review and explicit human-approved patch staging.</p>
              </div>
              <span id="intel-ai-badge" class="meta-inline">0 reports</span>
            </div>
            <div class="form-grid">
              <div class="field full">
                <label for="intel-ai-hint">Optional Specific Concern / Issue Hint</label>
                <input id="intel-ai-hint" maxlength="280" placeholder="e.g. Check reconnect backoff behavior on 440 replaced errors">
              </div>
            </div>
            <div class="actions">
              <button id="intel-ai-analyze-btn" class="btn-sm btn-primary" type="button">Analyze With AI (Text Only)</button>
              <button id="intel-det-audit-btn" class="btn-sm" type="button">Deterministic Audit (0 Credits)</button>
            </div>
            <div id="intel-ai-notice" class="notice" role="status" aria-live="polite"></div>
            <div id="intel-reports-list" style="margin-top:14px"></div>
          </div>

          <!-- E. INTEGRATION HISTORY -->
          <div class="panel" aria-label="Integration History">
            <div class="panel-head">
              <div>
                <h2>E. Integration History</h2>
                <p class="panel-copy">Sanitized Neon audit log of URL updates, route discoveries, compatibility runs, AI engineering reports, and applied patches.</p>
              </div>
              <span id="intel-history-meta" class="meta-inline">0 events</span>
            </div>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Event</th>
                    <th>Status</th>
                    <th>Target</th>
                    <th>Summary</th>
                  </tr>
                </thead>
                <tbody id="intel-history-tbody">
                  <tr><td colspan="5" style="text-align:center;padding:20px;color:var(--text-muted)">No integration events recorded yet.</td></tr>
                </tbody>
              </table>
            </div>
          </div>
        </section>

        <!-- VIEW 5: HELP -->
        <section id="sec-guide" class="section-view" data-tab-section="guide">
          <div class="view-header">
            <div>
              <h1>Help &amp; Bot Commands</h1>
              <p class="view-sub">Quick guide to how your WhatsApp bots stay online and the commands you can text in WhatsApp.</p>
            </div>
          </div>

          <div class="panel" aria-label="Architecture guide">
            <div class="guide-grid">
              <div class="guide-card">
                <div class="guide-step">01 · Saved Automatically</div>
                <h3>Everything Synced</h3>
                <p>Your WhatsApp connections, contacts, saved statuses, AI keys, and user settings stay saved safely in your database and sync with your website.</p>
              </div>
              <div class="guide-card">
                <div class="guide-step">02 · Always Online 24/7</div>
                <h3>Auto Reconnect</h3>
                <p>Active bots check in automatically every 10 minutes and reconnect on their own if a connection drops.</p>
              </div>
              <div class="guide-card">
                <div class="guide-step">03 · Full User Controls</div>
                <h3>Status, View-Once &amp; Anti-Delete</h3>
                <p>Each user can toggle status auto-view, custom emoji reactions, view-once saving (<code>.vv</code>), and deleted message recovery.</p>
              </div>
            </div>

            <h2 style="font-size:16px;margin:0 0 12px">WhatsApp Commands You Can Text</h2>
            <div class="cmd-list">
              <div class="cmd-item"><code>.menu</code> (or <code>!help</code>)<br>Opens the main bot menu; reply <code>1</code>–<code>10</code> to browse or <code>0</code> to go back.</div>
              <div class="cmd-item"><code>.antidelete on</code> / <code>.antidelete off</code><br>Recovers deleted text messages, photos, videos, voice notes, stickers &amp; files privately into your own chat and Vault.</div>
              <div class="cmd-item"><code>.vv</code> / <code>.vv list</code> / <code>.vv save 1</code><br>Saves replied view-once photos, videos &amp; audio, or turn ON/OFF auto-saving with <code>.vv on|off</code>.</div>
              <div class="cmd-item"><code>.autoview on|off</code> / <code>.autoreact ❤️ 🔥</code><br>Choose whether statuses are viewed automatically and react with one emoji or a list (<code>.status reactions</code>).</div>
              <div class="cmd-item"><code>.status list</code> / <code>.status watch</code> / <code>.status all</code><br>Watch contacts' WhatsApp statuses and save photos, videos, or text statuses to your own chat.</div>
              <div class="cmd-item"><code>.schedule &lt;time&gt; | &lt;number&gt; | &lt;msg&gt;</code><br>Schedules one-time, <code>daily</code>, or <code>weekly</code> WhatsApp messages.</div>
              <div class="cmd-item"><code>!remind &lt;time&gt; &lt;note&gt;</code><br>Sets a WhatsApp reminder (example: <code>!remind 30m call Sam</code>).</div>
              <div class="cmd-item"><code>.tagall</code> / <code>.kick</code> / <code>.warn</code> / <code>.antilink on</code><br>Group tools, spam/link blockers, and custom welcome or goodbye messages.</div>
              <div class="cmd-item"><code>.weather &lt;city&gt;</code> / <code>.calc &lt;math&gt;</code> / <code>.tr &lt;lang&gt; &lt;text&gt;</code><br>Weather lookup, calculator, translation, group polls (<code>.poll</code>), stickers (<code>.sticker</code>), and web search (<code>!search</code>).</div>
              <div class="cmd-item"><code>!vibe</code> / <code>!persona</code> / <code>!memory</code> / <code>!forget</code><br>Check personality settings, see mood &amp; saved likes, or clear someone's memory.</div>
            </div>

            <div class="divider"></div>
            <h2 style="font-size:16px;margin:0 0 10px">Connecting to Your Vercel Website</h2>
            <ul class="doc-list">
              <li><strong>Copy Your Server Address:</strong> Copy the link from the Home screen and set it as <code>WHATSAPP_WORKER_URL</code> in Vercel.</li>
              <li><strong>Keep Your Database &amp; Secret Matching:</strong> Make sure Vercel and this server share the same database and secret key.</li>
              <li><strong>Full Setup Steps:</strong> See <code>vercel.md</code> in the repository root for complete integration instructions.</li>
            </ul>
          </div>
        </section>

        <p class="footer-note">Your API keys and WhatsApp logins stay safely encrypted on the server and are never stored in plain browser storage.</p>
      </main>
    </div>
  </div>

  <nav class="bottom-nav" aria-label="Mobile workspace navigation">
    <button type="button" class="bottom-tab active" data-nav-tab="overview">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/></svg>
      <span>Home</span>
    </button>
    <button type="button" class="bottom-tab" data-nav-tab="whatsapp">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.5 8.5 0 0 1-12.5 7.5L3 21l2-5.2A8.5 8.5 0 1 1 21 11.5Z"/></svg>
      <span>WhatsApp</span>
    </button>
    <button type="button" class="bottom-tab" data-nav-tab="contacts">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 19.5a6.5 6.5 0 0 1 13 0"/></svg>
      <span>Statuses</span>
    </button>
    <button type="button" class="bottom-tab" data-nav-tab="workers">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2v4"/><path d="M12 18v4"/><circle cx="12" cy="12" r="4"/></svg>
      <span>AI Keys</span>
    </button>
    <button type="button" class="bottom-tab" data-nav-tab="persona">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>
      <span>Persona</span>
    </button>
    <button type="button" class="bottom-tab" data-nav-tab="platform">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M4 12h16"/><path d="M4 17h16"/></svg>
      <span>Features</span>
    </button>
    <button type="button" class="bottom-tab" data-nav-tab="worker-intel">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/></svg>
      <span>Intel</span>
    </button>
    <button type="button" class="bottom-tab" data-nav-tab="logs">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16"/><path d="M4 12h16"/><path d="M4 18h10"/></svg>
      <span>Logs</span>
    </button>
    <button type="button" class="bottom-tab" data-nav-tab="guide">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.7 2.2c-.8.4-1.2 1-1.2 1.8"/><circle cx="12" cy="16.5" r=".6" fill="currentColor"/></svg>
      <span>Help</span>
    </button>
  </nav>

  <div id="cmdk-modal" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-label="Quick Menu">
    <div class="cmdk-card">
      <div class="cmdk-input-wrap">
        <input id="cmdk-input" type="text" placeholder="Type where to go (WhatsApp, AI, Personality, Check Bots)…" autocomplete="off">
        <button id="cmdk-close" class="btn-sm btn-ghost" type="button">Esc</button>
      </div>
      <div id="cmdk-list" class="cmdk-list" role="listbox"></div>
    </div>
  </div>

  <div id="toast-stack" class="toast-stack" aria-live="polite" aria-atomic="true"></div>

${installModalMarkup}

  <script>
${sharedPwaScript}
    const workerUrl = window.location.origin;
    const isPreview = window.location.protocol !== "https:" ||
      window.location.hostname.endsWith(".replit.dev") ||
      window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1";

    const SNAPSHOT_KEY = "ub_worker_snapshot_v1";
    const DRAFT_KEY = "ub_worker_draft_v1";
    const QUEUE_KEY = "ub_worker_offline_queue_v1";

    const TAB_LABELS = {
      overview: "Home",
      whatsapp: "WhatsApp",
      contacts: "Contacts & Status",
      workers: "AI Models",
      persona: "Bot Personality",
      platform: "Features & Users",
      "worker-intel": "Worker Intel",
      logs: "Live Logs",
      guide: "Help"
    };

    const PROVIDER_PRESETS = {
      openrouter: { name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
      openai: { name: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
      groq: { name: "Groq", baseUrl: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile" },
      deepseek: { name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
      gemini: { name: "Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-flash" },
      together: { name: "Together", baseUrl: "https://api.together.xyz/v1", model: "meta-llama/Llama-3.3-70B-Instruct-Turbo" },
      custom: { name: "Custom Provider", baseUrl: "https://", model: "" }
    };

    let OPENROUTER_STARTER_MODELS = [
      { name: "OR Free Auto Router", model: "openrouter/free", tier: "free", speedTag: "Free · Auto Router", modalities: ["text", "image", "audio", "video"] },
      { name: "OR Gemma 4 26B Free (Vision/Video)", model: "google/gemma-4-26b-a4b-it:free", tier: "free", speedTag: "Free · Fast Vision/Video", modalities: ["text", "image", "video"] },
      { name: "OR Nemotron 3.5 Super VL Free", model: "nvidia/nemotron-3.5-super-vl:free", tier: "free", speedTag: "Free · Super Vision/Video", modalities: ["text", "image", "video"] },
      { name: "OR Gemma 4 31B Free (Vision/Video)", model: "google/gemma-4-31b-it:free", tier: "free", speedTag: "Free · Smart Vision/Video", modalities: ["text", "image", "video"] },
      { name: "OR Particle 1 Free (Vision)", model: "particle-ai/particle-1:free", tier: "free", speedTag: "Free · Vision + Text", modalities: ["text", "image"] },
      { name: "OR Nemotron 3.5 Lightning Free", model: "nvidia/nemotron-3.5-lightning:free", tier: "free", speedTag: "Free · Ultra-Fast Text", modalities: ["text"] },
      { name: "OR Nemotron 3 Nano Omni Free", model: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free", tier: "free", speedTag: "Free · Omni Audio/Img/Vid", modalities: ["text", "image", "audio", "video"] },
      { name: "OR Muse Ember 1.1 Free (Omni)", model: "meta/muse-ember-1.1:free", tier: "free", speedTag: "Free · Text/Img/Audio/Vid", modalities: ["text", "image", "audio", "video"] },
      { name: "OR Nemotron 3 Ultra 550B Free", model: "nvidia/nemotron-3-ultra-550b-a55b:free", tier: "free", speedTag: "Free · Flagship 550B", modalities: ["text"] },
      { name: "OR Flint v1.1 Free", model: "recursive/flint-v1.1:free", tier: "free", speedTag: "Free · Reasoning", modalities: ["text"] },
      { name: "OR Liquid LFM 3 1.7B Free", model: "liquid/lfm-3-1.7b:free", tier: "free", speedTag: "Free · Instant Lite", modalities: ["text"] },
      { name: "OR Gemini 2.5 Flash (Omni)", model: "google/gemini-2.5-flash", tier: "fast", speedTag: "Fast · Omni", modalities: ["text", "image", "audio", "video"] },
      { name: "OR Gemini 2.5 Flash Lite (Omni)", model: "google/gemini-2.5-flash-lite", tier: "fast", speedTag: "Ultra-Fast · Omni", modalities: ["text", "image", "audio", "video"] },
      { name: "OR GPT-4o Mini (Vision)", model: "openai/gpt-4o-mini", tier: "fast", speedTag: "Fast · Vision", modalities: ["text", "image"] },
      { name: "OR GPT-4.1 Mini (Vision)", model: "openai/gpt-4.1-mini", tier: "fast", speedTag: "Fast · Vision", modalities: ["text", "image"] },
      { name: "OR GPT-4.1 Nano (Vision)", model: "openai/gpt-4.1-nano", tier: "fast", speedTag: "Ultra-Fast · Vision", modalities: ["text", "image"] },
      { name: "OR Claude 3.5 Haiku (Vision)", model: "anthropic/claude-3.5-haiku", tier: "fast", speedTag: "Fast · Human", modalities: ["text", "image"] },
      { name: "OR DeepSeek V3", model: "deepseek/deepseek-chat-v3-0324", tier: "fast", speedTag: "Fast · Low-Cost", modalities: ["text"] },
      { name: "OR Llama 4 Scout (Vision)", model: "meta-llama/llama-4-scout", tier: "fast", speedTag: "Ultra-Fast · Vision", modalities: ["text", "image"] },
      { name: "OR Qwen Turbo", model: "qwen/qwen-turbo", tier: "fast", speedTag: "Ultra-Fast", modalities: ["text"] },
      { name: "OR Grok 3 Mini Beta", model: "x-ai/grok-3-mini-beta", tier: "fast", speedTag: "Fast · Witty", modalities: ["text"] }
    ];

    const CAPABILITY_GROUPS = [
      {
        title: "Messaging & Menu",
        items: [
          ["alwaysReply", "Always Replies (No Pausing)"],
          ["antiDelete", "Anti-Delete (Texts & Media)"],
          ["quotedReplies", "Reply-To Messages"],
          ["forwarding", "Forward Messages"],
          ["reactions", "Emoji Reactions"],
          ["editMessage", "Edit Messages"],
          ["deleteMessage", "Delete Messages"],
          ["mentions", "@Mentions"],
          ["interactiveMenu", "Menu Commands (.menu)"]
        ]
      },
      {
        title: "Photos, Voice & Tools",
        items: [
          ["imageVision", "Reads Photos"],
          ["imageGeneration", "Creates AI Images"],
          ["imageEditing", "Edits Photos"],
          ["videoUnderstanding", "Reads Video Info"],
          ["voiceTranscription", "Listens to Voice Notes"],
          ["audioReply", "Voice Replies"],
          ["mediaSend", "Sends Photos & Files"],
          ["stickersGifs", "Stickers & GIFs"],
          ["utilities", "Weather / Calc / Translate"]
        ]
      },
      {
        title: "Groups, Contacts & Statuses",
        items: [
          ["lidResolution", "Name & Phone Match"],
          ["statusViewer", "Status Saver"],
          ["statusAutoView", "Auto-View Statuses (Per User)"],
          ["statusEmojiReactions", "Status Emoji Reactions & Log"],
          ["viewOnceSaver", "View-Once Saver (.vv)"],
          ["statusDetection", "Detects New Statuses"],
          ["statusPublish", "Posts Status Updates"],
          ["groupMetadata", "Group Info"],
          ["groupEvents", "Welcome & Goodbye"],
          ["groupModeration", "Anti-Link & Anti-Spam"],
          ["callEvents", "Call Alerts & Auto-Reply"],
          ["polls", "Group Polls"]
        ]
      },
      {
        title: "Feelings, Memory & Scheduling",
        items: [
          ["webSocketStream", "Instant Live Updates"],
          ["contactMemoryProfiling", "Remembers Likes & Facts"],
          ["emotionPrediction", "Day-Mood Check"],
          ["maskedEmotionDetection", "Spots Hidden Hurt"],
          ["personaFlirtSettings", "Personality & Flirt Mode"],
          ["scheduledMessages", "Scheduled Messages"],
          ["scheduledReminders", "Reminders (!remind)"],
          ["readReceipts", "Read Ticks"],
          ["presenceIndicators", "Shows Typing... (0.5s Delay)"],
          ["liveTypingStream", "Live Word Typing (Hacker Mode)"],
          ["disappearingMessages", "Disappearing Chats"],
          ["contactCards", "Contact Cards"],
          ["locationMessages", "Locations"],
          ["interactiveMessages", "Interactive Lists"],
          ["channels", "WhatsApp Channels"]
        ]
      }
    ];

    let providers = [];
    let fleetConnections = [];
    let fleetFilter = "all";
    let platformUsers = [];
    let selectedDirectoryUserId = "";
    let selectedSettingsUserId = "";
    let directoryContacts = [];
    let directoryFilter = "all";
    let statusItems = [];
    let statusTypeFilter = "all";
    let statusPreferences = null;
    let statusReactionsList = [];
    let viewOnceItems = [];
    let deletedMessagesList = [];
    let queuesData = { workerJobs: [], failedMessages: [], scheduledMessages: [] };
    let globalFeatureFlags = null;
    let adminWs = null;
    let adminWsReconnectTimer = null;
    let adminWsAttempts = 0;
    let contactProfiles = [];
    let memoryPdfs = [];
    let memoryWorkerBusy = false;
    let contactMoodFilter = "all";
    let editingContactId = null;
    let behaviorConfig = null;
    let scheduledReminders = [];
    let logEntries = [];
    let logFilter = "all";
    let logsLivePolling = true;
    let editingProviderId = null;
    let cloneSourceName = "";
    let currentConnection = null;
    let activeTab = "overview";
    let waPhoneDirty = false;
    let providerDraftDirty = false;
    let isSavingProvider = false;
    let lastSerializedDraft = "";
    let lastSyncedSignature = "";
    let autosaveDebounceTimer = null;
    let disconnectResetTimer = null;
    let deleteProviderResetTimer = null;
    let latestCapabilities = null;
    let latestVersion = "3.0.0";
    let fleetLoadedOnce = false;
    const providerTestResults = new Map();
    const inMemoryPendingKeys = new Map();

    function showToast(message, isError) {
      const stack = $("toast-stack");
      if (!stack) return;
      const item = document.createElement("div");
      item.className = "toast-item " + (isError ? "err" : "ok");
      item.textContent = message;
      stack.append(item);
      while (stack.children.length > 4) {
        stack.removeChild(stack.firstChild);
      }
      setTimeout(() => {
        if (item.parentNode) item.remove();
      }, 3800);
    }

    function readJsonStorage(key, fallback) {
      try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : fallback;
      } catch {
        return fallback;
      }
    }

    function writeJsonStorage(key, value) {
      try {
        localStorage.setItem(key, JSON.stringify(value));
      } catch {}
    }

    function formatClock(dateValue) {
      try {
        return new Date(dateValue || Date.now()).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
      } catch {
        return "now";
      }
    }

    function formatRelative(dateValue) {
      if (!dateValue) return "—";
      const ts = typeof dateValue === "number" ? dateValue : Date.parse(dateValue);
      if (!Number.isFinite(ts)) return "—";
      const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
      if (sec < 60) return sec + "s ago";
      const min = Math.floor(sec / 60);
      if (min < 60) return min + "m ago";
      const hr = Math.floor(min / 60);
      if (hr < 48) return hr + "h ago";
      return Math.floor(hr / 24) + "d ago";
    }

    function formatUptime(sec) {
      const s = Math.max(0, Math.floor(Number(sec) || 0));
      const d = Math.floor(s / 86400);
      const h = Math.floor((s % 86400) / 3600);
      const m = Math.floor((s % 3600) / 60);
      if (d > 0) return d + "d " + h + "h";
      if (h > 0) return h + "h " + m + "m";
      return m + "m " + (s % 60) + "s";
    }

    function getPendingQueue() {
      const list = readJsonStorage(QUEUE_KEY, []);
      return Array.isArray(list) ? list : [];
    }

    function setPendingQueue(list) {
      writeJsonStorage(QUEUE_KEY, list);
      updateAutosaveIndicator();
    }

    function updateAutosaveIndicator(customLabel, mode) {
      const el = $("autosave-status");
      const badge = $("provider-sync-badge");
      const pendingCount = getPendingQueue().length;
      if (pendingCount > 0) {
        const text = pendingCount + " queued for Neon sync";
        el.textContent = text;
        el.style.color = "#fbbf24";
        if (badge) badge.textContent = text;
        return;
      }
      if (customLabel) {
        el.textContent = customLabel;
        el.style.color = mode === "synced" ? "#34d399" : mode === "queued" ? "#fbbf24" : "var(--text-muted)";
        if (badge) badge.textContent = customLabel;
        return;
      }
      const fallbackText = providerDraftDirty ? "Draft edited · autosaving" : "Autosave active (2s)";
      el.textContent = fallbackText;
      el.style.color = "var(--text-dim)";
      if (badge) badge.textContent = providerDraftDirty ? "Unsaved changes" : "In sync";
    }

    function setActiveTab(tabName, updateHash) {
      const valid = new Set(["overview", "whatsapp", "contacts", "workers", "persona", "platform", "worker-intel", "logs", "guide"]);
      activeTab = valid.has(tabName) ? tabName : "overview";
      document.querySelectorAll("[data-tab-section]").forEach((sec) => {
        sec.classList.toggle("active", sec.getAttribute("data-tab-section") === activeTab);
      });
      document.querySelectorAll("[data-nav-tab]").forEach((btn) => {
        const isCurrent = btn.getAttribute("data-nav-tab") === activeTab;
        btn.classList.toggle("active", isCurrent);
        if (isCurrent && btn.classList.contains("bottom-tab") && typeof btn.scrollIntoView === "function") {
          try {
            btn.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
          } catch {}
        }
      });
      if ($("breadcrumb-view")) {
        $("breadcrumb-view").textContent = TAB_LABELS[activeTab] || "Overview";
      }
      if (updateHash && window.location.hash !== "#" + activeTab) {
        try {
          history.replaceState(null, "", "#" + activeTab);
        } catch {
          window.location.hash = activeTab;
        }
      }
      window.scrollTo({ top: 0, behavior: "auto" });
      persistDraftToLocal(false);
    }

    document.querySelectorAll("[data-nav-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        setActiveTab(btn.getAttribute("data-nav-tab"), true);
      });
    });

    if ($("ov-open-logs")) $("ov-open-logs").addEventListener("click", () => setActiveTab("logs", true));
    if ($("ov-open-fleet")) $("ov-open-fleet").addEventListener("click", () => setActiveTab("whatsapp", true));
    if ($("ov-open-contacts")) $("ov-open-contacts").addEventListener("click", () => setActiveTab("contacts", true));
    if ($("qa-go-whatsapp")) $("qa-go-whatsapp").addEventListener("click", () => setActiveTab("whatsapp", true));
    if ($("qa-go-workers")) $("qa-go-workers").addEventListener("click", () => setActiveTab("workers", true));
    if ($("qa-go-persona")) $("qa-go-persona").addEventListener("click", () => setActiveTab("persona", true));
    if ($("qa-go-contacts")) $("qa-go-contacts").addEventListener("click", () => setActiveTab("contacts", true));

    $("url").textContent = workerUrl;
    $("url-label").textContent = isPreview ? "Preview / Active Worker Endpoint" : "Public HTTPS Worker Endpoint";
    if (isPreview) {
      $("url-hint").textContent = "Local/preview origin detected. Copy your deployed Railway HTTPS URL into Vercel WHATSAPP_WORKER_URL for production.";
    }

    function renderCapabilitiesMatrix(caps, version) {
      const grid = $("capabilities-grid");
      const meta = $("cap-version-meta");
      if (!grid) return;
      if (version) latestVersion = version;
      if (caps) latestCapabilities = caps;
      if (meta) {
        const capObj = latestCapabilities || {};
        const enabledCount = Object.values(capObj).filter(Boolean).length;
        const totalCount = Object.keys(capObj).length;
        meta.textContent = "v" + latestVersion + (totalCount ? (" · " + enabledCount + " / " + totalCount + " active") : "");
      }
      grid.replaceChildren();
      for (const group of CAPABILITY_GROUPS) {
        const col = document.createElement("div");
        col.className = "cap-group";
        const heading = document.createElement("h3");
        heading.textContent = group.title;
        const list = document.createElement("div");
        list.className = "cap-items";
        for (const [key, label] of group.items) {
          const row = document.createElement("div");
          row.className = "cap-row";
          const name = document.createElement("span");
          name.className = "cap-name";
          name.textContent = label;
          const val = document.createElement("span");
          const isOn = Boolean(latestCapabilities && latestCapabilities[key]);
          val.className = "cap-state " + (isOn ? "on" : "off");
          val.textContent = latestCapabilities ? (isOn ? "Enabled" : "Off") : "—";
          row.append(name, val);
          list.append(row);
        }
        col.append(heading, list);
        grid.append(col);
      }
    }
    renderCapabilitiesMatrix(null, "3.0.0");

    function renderFleetTable() {
      const tbody = $("fleet-tbody");
      const countEl = $("fleet-count-meta");
      if (!tbody) return;
      const query = ($("fleet-search") ? $("fleet-search").value : "").trim().toLowerCase();

      const filtered = fleetConnections.filter((item) => {
        const bucket = item.needsAttention
          ? "attention"
          : (item.status === "connected" || item.liveSocket)
            ? "connected"
            : (item.status === "reconnecting" || item.status === "initializing" || String(item.status || "").startsWith("waiting_"))
              ? "reconnecting"
              : "disconnected";
        if (fleetFilter !== "all" && bucket !== fleetFilter) return false;
        if (!query) return true;
        const haystack = [
          item.phoneNumber || "",
          item.accountName || "",
          item.sessionId || "",
          item.status || ""
        ].join(" ").toLowerCase();
        return haystack.includes(query);
      });

      if (countEl) {
        countEl.textContent = filtered.length + " of " + fleetConnections.length + " sessions";
      }

      tbody.replaceChildren();
      if (!fleetLoadedOnce && !fleetConnections.length) {
        for (let i = 0; i < 3; i += 1) {
          const tr = document.createElement("tr");
          const td = document.createElement("td");
          td.colSpan = 6;
          td.style.padding = "0";
          const sk = document.createElement("div");
          sk.className = "skeleton-row";
          td.append(sk);
          tr.append(td);
          tbody.append(tr);
        }
        return;
      }

      if (!filtered.length) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 6;
        td.style.textAlign = "center";
        td.style.padding = "26px 16px";
        td.style.color = "var(--text-muted)";
        td.textContent = fleetConnections.length
          ? "No WhatsApp sessions match the active filter."
          : "No WhatsApp sessions registered in Neon yet. Link your first device above or connect via the Vercel app.";
        tr.append(td);
        tbody.append(tr);
        return;
      }

      for (const item of filtered) {
        const tr = document.createElement("tr");

        const tdAccount = document.createElement("td");
        const acctMain = document.createElement("div");
        acctMain.style.fontWeight = "650";
        acctMain.style.color = "var(--text)";
        acctMain.textContent = item.phoneNumber || "Unlinked Number";
        const acctSub = document.createElement("div");
        acctSub.style.fontSize = "12px";
        acctSub.style.color = "var(--text-muted)";
        acctSub.textContent = (item.accountName ? item.accountName + " · " : "") + (item.userRole || "user");
        tdAccount.append(acctMain, acctSub);

        const tdSession = document.createElement("td");
        tdSession.className = "mono";
        tdSession.style.fontSize = "12.5px";
        tdSession.textContent = String(item.sessionId || "").slice(0, 18);
        tdSession.title = item.sessionId || "";

        const tdStatus = document.createElement("td");
        const st = document.createElement("div");
        if (item.needsAttention) {
          st.className = "state-err";
          st.textContent = "Attention · " + (item.status || "error");
        } else if (item.liveSocket) {
          st.className = "state-ok";
          st.textContent = "Connected · Live";
        } else if (item.connecting || item.status === "reconnecting" || item.status === "initializing" || item.status === "connected") {
          st.className = "state-warn";
          st.textContent = item.connecting ? "Restoring socket…" : "Reconnecting…";
        } else {
          st.className = "state-muted";
          st.textContent = String(item.status || "disconnected").replaceAll("_", " ");
        }
        tdStatus.append(st);
        if (item.lastError) {
          const errSub = document.createElement("div");
          errSub.style.fontSize = "11.5px";
          errSub.style.color = "var(--danger-text)";
          errSub.style.maxWidth = "230px";
          errSub.textContent = item.lastError.slice(0, 72);
          tdStatus.append(errSub);
        }

        const tdMethod = document.createElement("td");
        tdMethod.textContent = item.method === "qr" ? "QR Code" : "Pairing Code";

        const tdActivity = document.createElement("td");
        tdActivity.textContent = formatRelative(item.lastActivityAt || item.lastConnectedAt);

        const tdActions = document.createElement("td");
        tdActions.className = "td-right";
        const rowActions = document.createElement("div");
        rowActions.className = "row-actions";

        const pingBtn = document.createElement("button");
        pingBtn.type = "button";
        pingBtn.className = "btn-sm";
        pingBtn.textContent = "Ping";
        pingBtn.addEventListener("click", async () => {
          setButtonLoading(pingBtn, true, "Pinging…");
          try {
            const res = await api("/admin/api/whatsapp/session-ping", {
              method: "POST",
              body: { sessionId: item.sessionId }
            });
            const outcome = res.result || {};
            showToast(
              outcome.alive
                ? "Session " + (item.phoneNumber || item.sessionId.slice(0, 10)) + " alive (" + outcome.latencyMs + "ms)"
                : "Ping result: " + (outcome.reason || "recovering"),
              !outcome.alive && !outcome.recovered
            );
            await refreshOverview();
          } catch (err) {
            showToast(err.message || "Ping failed.", true);
          } finally {
            setButtonLoading(pingBtn, false, null, "Ping");
          }
        });

        const recBtn = document.createElement("button");
        recBtn.type = "button";
        recBtn.className = "btn-sm btn-ghost";
        recBtn.textContent = "Reconnect";
        recBtn.disabled = !item.hasSavedSession;
        recBtn.addEventListener("click", async () => {
          setButtonLoading(recBtn, true, "Starting…");
          try {
            await api("/admin/api/whatsapp/session-reconnect", {
              method: "POST",
              body: { sessionId: item.sessionId }
            });
            showToast("Reconnect queued for " + (item.phoneNumber || item.sessionId.slice(0, 12)), false);
            await refreshOverview();
          } catch (err) {
            showToast(err.message || "Reconnect failed.", true);
          } finally {
            setButtonLoading(recBtn, false, null, "Reconnect");
          }
        });

        const pauseBtn = document.createElement("button");
        pauseBtn.type = "button";
        pauseBtn.className = "btn-sm btn-ghost";
        pauseBtn.textContent = "Pause";
        pauseBtn.addEventListener("click", async () => {
          setButtonLoading(pauseBtn, true, "Pausing…");
          try {
            await api("/admin/api/whatsapp/session-pause", {
              method: "POST",
              body: { sessionId: item.sessionId }
            });
            showToast("Paused " + (item.phoneNumber || item.sessionId.slice(0, 12)), false);
            await refreshOverview();
          } catch (err) {
            showToast(err.message || "Pause failed.", true);
          } finally {
            setButtonLoading(pauseBtn, false, null, "Pause");
          }
        });

        rowActions.append(pingBtn, recBtn, pauseBtn);
        tdActions.append(rowActions);
        tr.append(tdAccount, tdSession, tdStatus, tdMethod, tdActivity, tdActions);
        tbody.append(tr);
      }
    }

    document.querySelectorAll("[data-fleet-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        fleetFilter = btn.getAttribute("data-fleet-filter") || "all";
        document.querySelectorAll("[data-fleet-filter]").forEach((b) => b.classList.toggle("active", b === btn));
        renderFleetTable();
      });
    });
    if ($("fleet-search")) {
      $("fleet-search").addEventListener("input", renderFleetTable);
    }

    function nextUniqueProviderName(baseLabel) {
      const cleanBase = String(baseLabel || "AI Worker").replace(/\\s+\\d+$/, "").trim() || "AI Worker";
      const used = new Set(providers.map((item) => item.name.trim().toLowerCase()));
      if (!used.has(cleanBase.toLowerCase())) return cleanBase;
      let index = 2;
      while (used.has((cleanBase + " " + index).toLowerCase())) {
        index += 1;
      }
      return cleanBase + " " + index;
    }

    function nextPriority() {
      if (!providers.length) return 1;
      const maxPriority = providers.reduce((max, item) => Math.max(max, Number(item.priority) || 1), 0);
      return Math.min(100, maxPriority + 1);
    }

    function currentProviderFormValues() {
      return {
        id: editingProviderId,
        name: $("provider-name").value.trim(),
        providerType: $("provider-type").value,
        baseUrl: $("provider-url").value.trim(),
        defaultModel: $("provider-model").value.trim(),
        priority: Number($("provider-priority").value),
        enabled: $("provider-enabled").checked
      };
    }

    function providerSignature(v) {
      return JSON.stringify({
        id: v.id || null,
        name: v.name,
        providerType: v.providerType,
        baseUrl: v.baseUrl,
        defaultModel: v.defaultModel,
        priority: Number(v.priority),
        enabled: Boolean(v.enabled)
      });
    }

    function validateProviderFields(v, apiKeyValue) {
      if (!v.name || v.name.length < 2 || v.name.length > 60) return "AI worker name must be 2–60 characters.";
      if (!v.defaultModel || v.defaultModel.length < 2 || v.defaultModel.length > 120 || /\\s/.test(v.defaultModel)) {
        return "Enter a valid model ID without spaces.";
      }
      if (!Number.isInteger(v.priority) || v.priority < 1 || v.priority > 100) {
        return "Priority must be a whole number from 1 to 100.";
      }
      let parsed;
      try {
        parsed = new URL(v.baseUrl);
      } catch {
        return "Enter a valid HTTPS Base URL.";
      }
      if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash) {
        return "API Base URL must use https:// with no query string or embedded credentials.";
      }
      const key = String(apiKeyValue || "").replace(/^Bearer\\s+/i, "").trim();
      if (key && (key.length < 8 || key.length > 400)) {
        return "API key must be 8–400 characters (or leave blank to add it later).";
      }
      return null;
    }

    function persistDraftToLocal(showSavedClock) {
      const values = currentProviderFormValues();
      const draft = {
        activeTab,
        waPhone: $("wa-phone").value.trim(),
        waMethod: $("wa-method").value,
        providerDraft: {
          editingProviderId,
          cloneSourceName,
          name: $("provider-name").value,
          providerType: $("provider-type").value,
          baseUrl: $("provider-url").value,
          defaultModel: $("provider-model").value,
          priority: $("provider-priority").value,
          enabled: $("provider-enabled").checked,
          dirty: providerDraftDirty,
          updatedAt: Date.now()
        }
      };
      const serialized = JSON.stringify({
        activeTab: draft.activeTab,
        waPhone: draft.waPhone,
        waMethod: draft.waMethod,
        p: [
          draft.providerDraft.editingProviderId,
          draft.providerDraft.name,
          draft.providerDraft.providerType,
          draft.providerDraft.baseUrl,
          draft.providerDraft.defaultModel,
          draft.providerDraft.priority,
          draft.providerDraft.enabled,
          draft.providerDraft.dirty
        ]
      });
      if (serialized !== lastSerializedDraft) {
        writeJsonStorage(DRAFT_KEY, draft);
        lastSerializedDraft = serialized;
        if (showSavedClock && getPendingQueue().length === 0) {
          updateAutosaveIndicator("Saved locally · " + formatClock(), "");
        }
      }
      if (values && $("provider-key").value) {
        inMemoryPendingKeys.set("__active_key__", $("provider-key").value);
      } else {
        inMemoryPendingKeys.delete("__active_key__");
      }
    }

    function saveSnapshot(partial) {
      const sanitized = { ...partial };
      if (Array.isArray(sanitized.providers)) {
        sanitized.providers = sanitized.providers.map((item) => {
          const copy = { ...item };
          delete copy.apiKey;
          return copy;
        });
      }
      const current = readJsonStorage(SNAPSHOT_KEY, {});
      writeJsonStorage(SNAPSHOT_KEY, { ...current, ...sanitized });
    }

    function formatKeyPreview(provider) {
      if (provider.maskedKey) {
        return "Key: " + provider.maskedKey;
      }
      if (provider.hasApiKey) return "Key encrypted in Neon";
      return "No key yet";
    }

    function resetDeleteProviderConfirm() {
      $("delete-provider-confirm").classList.add("hidden");
      if (deleteProviderResetTimer) {
        clearTimeout(deleteProviderResetTimer);
        deleteProviderResetTimer = null;
      }
    }

    async function runSingleProviderTest(providerObj, cardResultEl, buttonEl) {
      if (navigator.onLine === false) {
        notice("provider-notice", "You are offline. Reconnect to run a live AI worker test.", true);
        return;
      }
      if (buttonEl) setButtonLoading(buttonEl, true, "Testing…");
      clearNotice("provider-notice");
      try {
        const useLiveForm = Boolean(providerObj && providerObj.id === editingProviderId);
        const typedKey = $("provider-key").value.trim();
        const body = providerObj
          ? {
              id: providerObj.id,
              ...(useLiveForm && providerDraftDirty ? currentProviderFormValues() : {}),
              ...(useLiveForm && typedKey ? { apiKey: typedKey } : {}),
            }
          : { ...currentProviderFormValues(), ...(typedKey ? { apiKey: typedKey } : {}) };
        const data = await api("/admin/api/providers/test", { method: "POST", body });
        const targetId = providerObj ? providerObj.id : editingProviderId;
        if (targetId) providerTestResults.set(targetId, data);
        if (cardResultEl) {
          cardResultEl.className = "provider-card-result " + (data.ok ? "ok" : "err");
          cardResultEl.textContent = data.ok
            ? "Tested OK (" + data.latencyMs + "ms): " + String(data.reply || "").slice(0, 90)
            : "Test failed (" + data.latencyMs + "ms): " + (data.error || "Unknown error");
        }
        $("provider-test-output").className = "test-output visible " + (data.ok ? "ok" : "err");
        $("provider-test-meta").textContent = (providerObj ? providerObj.name : ($("provider-name").value.trim() || "AI Worker")) +
          " · " + (data.model || "model") + " · " + data.latencyMs + "ms · " + (data.ok ? "PASS" : "FAILED");
        $("provider-test-reply").textContent = data.ok ? (data.reply || "OK") : (data.error || "Request failed.");
        if (targetId) {
          const item = providers.find((p) => p.id === targetId);
          if (item) item.lastStatus = data.ok ? "healthy" : "error";
        }
      } catch (err) {
        if (cardResultEl) {
          cardResultEl.className = "provider-card-result err";
          cardResultEl.textContent = err.message || "Test could not run.";
        }
        $("provider-test-output").className = "test-output visible err";
        $("provider-test-meta").textContent = "AI Worker Test Error";
        $("provider-test-reply").textContent = err.message || "Test could not run.";
      } finally {
        if (buttonEl) {
          setButtonLoading(buttonEl, false, null, buttonEl.id === "test-provider-btn" ? "Test Key" : "Test AI");
        }
      }
    }

    async function toggleProviderEnabled(provider, btnEl) {
      if (navigator.onLine === false) {
        showToast("Reconnect to toggle AI worker state.", true);
        return;
      }
      if (String(provider.id || "").startsWith("pending_")) {
        showToast("Sync offline queue first before toggling.", true);
        return;
      }
      const nextEnabled = !provider.enabled;
      setButtonLoading(btnEl, true, nextEnabled ? "Enabling…" : "Pausing…");
      try {
        await api("/admin/api/providers/save", {
          method: "POST",
          body: {
            id: provider.id,
            name: provider.name,
            providerType: provider.providerType,
            baseUrl: provider.baseUrl,
            defaultModel: provider.defaultModel,
            priority: provider.priority,
            enabled: nextEnabled,
          }
        });
        showToast(provider.name + (nextEnabled ? " enabled" : " paused"), false);
        await loadProviders(editingProviderId || provider.id);
      } catch (err) {
        showToast(err.message || "Toggle failed.", true);
      }
    }

    async function deleteWorkerById(id, name) {
      if (navigator.onLine === false) {
        notice("provider-notice", "You are offline. Reconnect to delete an AI worker from Neon.", true);
        return;
      }
      if (!id || String(id).startsWith("pending_")) {
        const remaining = getPendingQueue().filter((q) => ("pending_" + q.queueId) !== id);
        setPendingQueue(remaining);
        providers = providers.filter((p) => p.id !== id);
        saveSnapshot({ providers });
        setProviderForm(providers[0] || null, null, true);
        return;
      }
      try {
        await api("/admin/api/providers/delete", { method: "POST", body: { id } });
        resetDeleteProviderConfirm();
        providerTestResults.delete(id);
        providers = providers.filter((p) => p.id !== id);
        saveSnapshot({ providers });
        if (editingProviderId === id) {
          editingProviderId = null;
          providerDraftDirty = false;
        }
        notice("provider-notice", "Deleted AI worker '" + name + "' from Neon.", false);
        await loadProviders(providers[0] ? providers[0].id : null);
      } catch (err) {
        notice("provider-notice", err.message || "Could not delete AI worker.", true);
      }
    }

    function renderProviderCards(activeId) {
      const container = $("provider-cards");
      container.replaceChildren();
      const pendingCount = getPendingQueue().length;
      $("provider-count").textContent = providers.length + (providers.length === 1 ? " worker" : " workers") + (pendingCount ? " · " + pendingCount + " queued" : "");
      if (!providers.length) {
        const empty = document.createElement("div");
        empty.className = "logs-summary";
        empty.textContent = "No AI workers saved yet. Fill in the form below or expand Batch Builder to import models.";
        container.append(empty);
        return;
      }
      for (const provider of providers) {
        const card = document.createElement("div");
        card.className = "provider-card" + (provider.id === activeId ? " active" : "");

        const selectBtn = document.createElement("button");
        selectBtn.type = "button";
        selectBtn.className = "provider-card-select";

        const top = document.createElement("div");
        top.className = "provider-card-top";

        const title = document.createElement("span");
        title.className = "provider-card-title";
        title.textContent = "#" + provider.priority + " · " + provider.name;

        const stateText = document.createElement("span");
        stateText.style.fontSize = "12.5px";
        stateText.style.fontWeight = "650";
        stateText.style.flex = "none";
        if (!provider.enabled) {
          stateText.className = "state-err";
          stateText.textContent = "Paused";
        } else if (!provider.hasApiKey) {
          stateText.className = "state-warn";
          stateText.textContent = "Needs key";
        } else if (provider.lastStatus === "healthy") {
          stateText.className = "state-ok";
          stateText.textContent = "Tested OK";
        } else if (provider.lastStatus === "error") {
          stateText.className = "state-err";
          stateText.textContent = "Test error";
        } else {
          stateText.className = "state-ok";
          stateText.textContent = "Active";
        }

        top.append(title, stateText);

        const presetMeta = OPENROUTER_STARTER_MODELS.find((m) => String(m.model).toLowerCase() === String(provider.defaultModel || "").toLowerCase());
        const modTag = presetMeta && Array.isArray(presetMeta.modalities) ? " · [" + presetMeta.modalities.join("/") + "]" : "";
        const meta = document.createElement("span");
        meta.className = "provider-card-meta";
        meta.textContent = provider.providerType + " · " + provider.defaultModel + modTag + " · " + formatKeyPreview(provider);

        selectBtn.append(top, meta);
        selectBtn.addEventListener("click", () => {
          $("provider-select").value = provider.id;
          setProviderForm(provider, null, true);
        });

        const resultEl = document.createElement("div");
        const cachedTest = providerTestResults.get(provider.id);
        if (cachedTest) {
          resultEl.className = "provider-card-result " + (cachedTest.ok ? "ok" : "err");
          resultEl.textContent = cachedTest.ok
            ? "Tested OK (" + cachedTest.latencyMs + "ms): " + String(cachedTest.reply || "").slice(0, 90)
            : "Test failed (" + cachedTest.latencyMs + "ms): " + (cachedTest.error || "Failed");
        } else {
          resultEl.className = "provider-card-result hidden";
        }

        const actionsRow = document.createElement("div");
        actionsRow.className = "provider-card-actions";

        const activateBtn = document.createElement("button");
        activateBtn.type = "button";
        activateBtn.className = "btn-sm btn-primary";
        activateBtn.textContent = provider.priority === 1 && provider.enabled ? "#1 Primary" : "Use #1";
        activateBtn.addEventListener("click", async (e) => {
          e.stopPropagation();
          setButtonLoading(activateBtn, true, "Setting…");
          try {
            await api("/admin/api/providers/select-model", {
              method: "POST",
              body: { providerId: provider.id, model: provider.defaultModel, applyAll: true }
            });
            showToast(provider.name + " set as Active #1 Bot AI", false);
            await Promise.allSettled([loadProviders(provider.id), refreshOverview()]);
          } catch (err) {
            showToast(err.message || "Could not activate worker.", true);
          } finally {
            setButtonLoading(activateBtn, false, null, "Use #1");
          }
        });

        const testBtn = document.createElement("button");
        testBtn.type = "button";
        testBtn.className = "btn-sm";
        testBtn.textContent = "Test AI";
        testBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          resultEl.classList.remove("hidden");
          runSingleProviderTest(provider, resultEl, testBtn);
        });

        const toggleBtn = document.createElement("button");
        toggleBtn.type = "button";
        toggleBtn.className = "btn-sm btn-ghost";
        toggleBtn.textContent = provider.enabled ? "Pause" : "Enable";
        toggleBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          toggleProviderEnabled(provider, toggleBtn);
        });

        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "btn-sm btn-ghost";
        editBtn.textContent = provider.hasApiKey ? "Edit" : "Add Key";
        editBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          $("provider-select").value = provider.id;
          setProviderForm(provider, null, true);
          if (!provider.hasApiKey) $("provider-key").focus();
          else $("provider-name").focus();
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "btn-sm btn-danger";
        delBtn.textContent = "Delete";
        let delArmed = false;
        let delArmTimer = null;
        delBtn.addEventListener("click", async (e) => {
          e.stopPropagation();
          if (!delArmed) {
            delArmed = true;
            delBtn.textContent = "Confirm?";
            if (delArmTimer) clearTimeout(delArmTimer);
            delArmTimer = setTimeout(() => {
              delArmed = false;
              delBtn.textContent = "Delete";
            }, 4000);
            return;
          }
          if (delArmTimer) clearTimeout(delArmTimer);
          setButtonLoading(delBtn, true, "Deleting…");
          await deleteWorkerById(provider.id, provider.name);
        });

        actionsRow.append(activateBtn, testBtn, toggleBtn, editBtn, delBtn);
        card.append(selectBtn, resultEl, actionsRow);
        container.append(card);
      }
    }

    function renderProviderSelect(selectedId) {
      const select = $("provider-select");
      select.replaceChildren();
      if (!providers.length) {
        const option = document.createElement("option");
        option.value = "";
        option.textContent = "No AI workers saved yet — create one below";
        select.append(option);
        return;
      }
      for (const provider of providers) {
        const option = document.createElement("option");
        option.value = provider.id;
        option.textContent = "#" + provider.priority + " · " + provider.name + " (" + provider.providerType + ")" + (provider.hasApiKey ? "" : " · needs key") + (provider.enabled ? "" : " · paused");
        select.append(option);
      }
      if (selectedId && providers.some((p) => p.id === selectedId)) {
        select.value = selectedId;
      }
    }

    function updateProviderModeUi(provider, customCloneLabel) {
      renderProviderCards(editingProviderId);
      $("clone-provider").classList.toggle("hidden", !provider);
      $("delete-provider-btn").classList.toggle("hidden", !provider);
      $("clear-provider-key-btn").classList.toggle("hidden", !(provider && provider.hasApiKey));
      resetDeleteProviderConfirm();
      $("provider-mode-text").textContent = provider
        ? "Editing Saved AI Worker: " + provider.name
        : (customCloneLabel ? "Adding Another Key Like " + customCloneLabel : "Creating New AI Worker");

      $("provider-key").required = false;
      $("provider-key").placeholder = provider
        ? (provider.hasApiKey ? "Encrypted key on server (leave blank to keep)" : "Paste API key to activate this worker")
        : "Paste API key now or leave blank to inherit";
      $("provider-key-help").textContent = provider
        ? (provider.hasApiKey ? ("Encrypted on server (" + (provider.maskedKey || "saved") + "). Never sent back to browser.") : "No key saved yet. Paste an API key whenever ready.")
        : "Optional when creating: add names/models first, or reuse existing key on server.";
      $("provider-key-note").textContent = provider
        ? (provider.hasApiKey ? "Key encrypted and active on server. Edits auto-save every 2s." : "Waiting for API key (skipped safely in live replies until added).")
        : "Drafting new AI worker. Non-secret fields auto-save locally every 2s.";
      $("save-provider").textContent = provider ? "Save Changes" : "Add AI Worker";
    }

    function setProviderForm(provider, cloneSource, clearDirty) {
      editingProviderId = provider ? provider.id : null;
      cloneSourceName = cloneSource ? cloneSource.name : "";
      const presetKey = cloneSource ? cloneSource.providerType : (provider ? provider.providerType : "openrouter");
      const preset = PROVIDER_PRESETS[presetKey] || PROVIDER_PRESETS.openrouter;

      if (provider) {
        $("provider-name").value = provider.name;
        $("provider-type").value = provider.providerType;
        $("provider-url").value = provider.baseUrl;
        $("provider-model").value = provider.defaultModel;
        $("provider-priority").value = String(provider.priority);
        $("provider-enabled").checked = Boolean(provider.enabled);
        if (clearDirty !== false) $("provider-key").value = "";
        lastSyncedSignature = providerSignature(provider);
      } else if (cloneSource) {
        $("provider-name").value = nextUniqueProviderName(cloneSource.name);
        $("provider-type").value = cloneSource.providerType;
        $("provider-url").value = cloneSource.baseUrl;
        $("provider-model").value = cloneSource.defaultModel;
        $("provider-priority").value = String(nextPriority());
        $("provider-enabled").checked = true;
        if (clearDirty !== false) $("provider-key").value = "";
        lastSyncedSignature = "";
      } else {
        $("provider-name").value = nextUniqueProviderName(preset.name);
        $("provider-type").value = "openrouter";
        $("provider-url").value = preset.baseUrl;
        $("provider-model").value = preset.model;
        $("provider-priority").value = String(nextPriority());
        $("provider-enabled").checked = true;
        if (clearDirty !== false) $("provider-key").value = "";
        lastSyncedSignature = "";
      }

      if (clearDirty !== false) {
        providerDraftDirty = false;
        inMemoryPendingKeys.delete("__active_key__");
      }
      updateProviderModeUi(provider, cloneSourceName);
      clearNotice("provider-notice");
      persistDraftToLocal(false);
    }

    function enqueueProviderOperation(values, apiKeyValue) {
      const queue = getPendingQueue();
      const keyStr = String(apiKeyValue || "").trim();
      const existingIndex = values.id
        ? queue.findIndex((item) => item.id === values.id)
        : queue.findIndex((item) => !item.id && item.name.toLowerCase() === values.name.toLowerCase());
      const queueId = existingIndex >= 0 ? queue[existingIndex].queueId : ("q_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7));

      if (keyStr) inMemoryPendingKeys.set(queueId, keyStr);

      const existingSaved = values.id ? providers.find((p) => p.id === values.id) : null;
      const item = {
        queueId,
        id: values.id || null,
        name: values.name,
        providerType: values.providerType,
        baseUrl: values.baseUrl,
        defaultModel: values.defaultModel,
        priority: Number(values.priority),
        enabled: Boolean(values.enabled),
        needsKeyFromMemory: Boolean(keyStr),
        queuedAt: Date.now()
      };

      if (existingIndex >= 0) queue[existingIndex] = item;
      else queue.push(item);
      setPendingQueue(queue);

      const optimistic = {
        id: values.id || ("pending_" + queueId),
        name: item.name,
        providerType: item.providerType,
        baseUrl: item.baseUrl,
        defaultModel: item.defaultModel,
        priority: item.priority,
        enabled: item.enabled,
        maskedKey: keyStr ? "pending sync" : (existingSaved ? existingSaved.maskedKey || "" : ""),
        hasApiKey: Boolean(keyStr) || Boolean(existingSaved && existingSaved.hasApiKey)
      };
      const idx = providers.findIndex((p) => p.id === optimistic.id);
      if (idx >= 0) providers[idx] = optimistic;
      else providers.push(optimistic);
      providers.sort((a, b) => (a.priority - b.priority) || a.name.localeCompare(b.name));
      saveSnapshot({ providers });
      renderProviderSelect(optimistic.id);
      renderProviderCards(optimistic.id);
    }

    async function flushOfflineQueue() {
      if (navigator.onLine === false) return false;
      const queue = getPendingQueue();
      if (!queue.length) return true;

      const remaining = [];
      let syncedAny = false;
      let needsKeyRecovery = null;

      for (const item of queue) {
        const memoryKey = inMemoryPendingKeys.get(item.queueId) || "";
        if (!item.id && item.needsKeyFromMemory && !memoryKey) {
          needsKeyRecovery = item;
          continue;
        }
        try {
          const payload = {
            name: item.name,
            providerType: item.providerType,
            baseUrl: item.baseUrl,
            defaultModel: item.defaultModel,
            priority: item.priority,
            enabled: item.enabled,
            apiKey: memoryKey
          };
          if (item.id && !String(item.id).startsWith("pending_")) payload.id = item.id;
          await api("/admin/api/providers/save", { method: "POST", body: payload });
          inMemoryPendingKeys.delete(item.queueId);
          syncedAny = true;
        } catch (err) {
          if (err && err.offline) remaining.push(item);
          else notice("provider-notice", "Queued edit for " + item.name + ": " + (err.message || "Validation error"), true);
        }
      }

      setPendingQueue(remaining);

      if (needsKeyRecovery) {
        editingProviderId = null;
        $("provider-name").value = needsKeyRecovery.name;
        $("provider-type").value = needsKeyRecovery.providerType;
        $("provider-url").value = needsKeyRecovery.baseUrl;
        $("provider-model").value = needsKeyRecovery.defaultModel;
        $("provider-priority").value = String(needsKeyRecovery.priority);
        $("provider-enabled").checked = Boolean(needsKeyRecovery.enabled);
        providerDraftDirty = true;
        updateProviderModeUi(null, "");
        notice("provider-notice", "Restored offline worker '" + needsKeyRecovery.name + "'. Paste your API key and save to push to Neon.", false);
      }

      if (syncedAny) {
        updateAutosaveIndicator("Synced · " + formatClock(), "synced");
        showToast("Synced queued AI worker edits to Neon", false);
        await loadProviders(editingProviderId);
      }
      return remaining.length === 0;
    }

    async function tryQuietBackgroundSync() {
      if (navigator.onLine === false || isSavingProvider) return;
      if (!providerDraftDirty || !editingProviderId || String(editingProviderId).startsWith("pending_")) return;

      const values = currentProviderFormValues();
      const rawKey = $("provider-key").value;
      const keyChanged = rawKey.trim().length > 0;
      const sig = providerSignature(values);
      if (sig === lastSyncedSignature && !keyChanged) {
        providerDraftDirty = false;
        persistDraftToLocal(false);
        return;
      }

      const validationError = validateProviderFields(values, rawKey);
      if (validationError) return;

      isSavingProvider = true;
      try {
        const body = { ...values, apiKey: rawKey };
        const data = await api("/admin/api/providers/save", { method: "POST", body });
        providerDraftDirty = false;
        lastSyncedSignature = providerSignature(data.provider);
        const idx = providers.findIndex((p) => p.id === data.provider.id);
        if (idx >= 0) providers[idx] = data.provider;
        else providers.push(data.provider);
        providers.sort((a, b) => (a.priority - b.priority) || a.name.localeCompare(b.name));
        saveSnapshot({ providers });
        renderProviderSelect(data.provider.id);
        updateProviderModeUi(data.provider, "");
        persistDraftToLocal(false);
        updateAutosaveIndicator("Synced · " + formatClock(), "synced");
      } catch (err) {
        if (err && err.offline) {
          enqueueProviderOperation(values, rawKey);
          providerDraftDirty = false;
          persistDraftToLocal(false);
          updateAutosaveIndicator("Saved offline · queued", "queued");
        }
      } finally {
        isSavingProvider = false;
      }
    }

    async function autosaveTick() {
      persistDraftToLocal(true);
      if (navigator.onLine !== false) {
        if (getPendingQueue().length > 0) await flushOfflineQueue();
        else await tryQuietBackgroundSync();
      }
    }

    function scheduleAutosave() {
      persistDraftToLocal(false);
      if (autosaveDebounceTimer) clearTimeout(autosaveDebounceTimer);
      autosaveDebounceTimer = setTimeout(() => {
        autosaveTick();
      }, 2000);
    }

    function hydrateFromLocalStorage() {
      const hashTab = String(window.location.hash || "").replace("#", "").trim();
      const snapshot = readJsonStorage(SNAPSHOT_KEY, null);
      const draft = readJsonStorage(DRAFT_KEY, null);

      if (snapshot && snapshot.health) {
        const activeCount = Number.isFinite(snapshot.health.activeSessions) ? snapshot.health.activeSessions : 0;
        const openCount = Number.isFinite(snapshot.health.connectedSessions) ? snapshot.health.connectedSessions : activeCount;
        $("kpi-sockets").textContent = openCount + " / " + activeCount;
        if (snapshot.health.capabilities) {
          renderCapabilitiesMatrix(snapshot.health.capabilities, snapshot.health.version || "2.0.0");
        }
        if (navigator.onLine === false) {
          $("light").className = "live-dot offline";
          $("status").textContent = "Offline Snapshot";
          $("detail").textContent = "Cached at " + formatClock(snapshot.health.checkedAt);
        }
      }

      if (snapshot && Array.isArray(snapshot.providers)) {
        providers = snapshot.providers;
        renderProviderSelect(providers[0] ? providers[0].id : null);
        renderProviderCards(providers[0] ? providers[0].id : null);
      }

      if (snapshot && Array.isArray(snapshot.fleetConnections)) {
        fleetConnections = snapshot.fleetConnections;
        fleetLoadedOnce = true;
        renderFleetTable();
      }

      if (snapshot && snapshot.connection) {
        applyWhatsAppSnapshot(snapshot.connection, true);
      }

      if (draft) {
        if (hashTab && TAB_LABELS[hashTab]) setActiveTab(hashTab, false);
        else if (draft.activeTab) setActiveTab(draft.activeTab, false);
        if (draft.waPhone) $("wa-phone").value = draft.waPhone;
        if (draft.waMethod) $("wa-method").value = draft.waMethod;
        if (draft.providerDraft) {
          const pd = draft.providerDraft;
          if (pd.dirty || !providers.length) {
            editingProviderId = pd.editingProviderId || null;
            cloneSourceName = pd.cloneSourceName || "";
            if (pd.name !== undefined) $("provider-name").value = pd.name;
            if (pd.providerType) $("provider-type").value = pd.providerType;
            if (pd.baseUrl !== undefined) $("provider-url").value = pd.baseUrl;
            if (pd.defaultModel !== undefined) $("provider-model").value = pd.defaultModel;
            if (pd.priority !== undefined) $("provider-priority").value = String(pd.priority);
            if (typeof pd.enabled === "boolean") $("provider-enabled").checked = pd.enabled;
            providerDraftDirty = Boolean(pd.dirty);
            const matched = editingProviderId ? providers.find((p) => p.id === editingProviderId) : null;
            if (editingProviderId) $("provider-select").value = editingProviderId;
            updateProviderModeUi(matched, cloneSourceName);
            if (providerDraftDirty) updateAutosaveIndicator("Restored draft · " + formatClock(pd.updatedAt), "");
          } else if (pd.editingProviderId) {
            const matched = providers.find((p) => p.id === pd.editingProviderId);
            if (matched) {
              $("provider-select").value = matched.id;
              setProviderForm(matched, null, true);
            }
          }
        }
      } else {
        if (hashTab && TAB_LABELS[hashTab]) setActiveTab(hashTab, false);
        setProviderForm(providers[0] || null, null, true);
      }
    }

    async function refreshHealth() {
      if (navigator.onLine === false) {
        $("light").className = "live-dot offline";
        $("status").textContent = "Offline";
        $("detail").textContent = "Offline mode — local snapshot & 2s autosave active";
        return;
      }
      try {
        const response = await fetch("/health", { cache: "no-store", headers: { "X-Admin-Console": "1" } });
        const data = await response.json();
        if (!response.ok || data.ok !== true) throw new Error("offline");
        $("light").className = "live-dot online";
        $("status").textContent = "Worker Online";
        $("detail").textContent = "Neon DB connected · 24/7 always-on";
        if ($("rail-version")) $("rail-version").textContent = "v" + (data.version || "2.0.0");
        if ($("rail-uptime")) $("rail-uptime").textContent = "Up " + formatUptime(data.uptimeSec);

        const activeCount = Number.isFinite(data.activeSessions) ? data.activeSessions : 0;
        const connectedCount = Number.isFinite(data.connectedSessions) ? data.connectedSessions : activeCount;
        $("kpi-sockets").textContent = connectedCount + " / " + activeCount;
        $("kpi-sockets-sub").textContent = connectedCount + " open sockets · " + activeCount + " managed";

        renderCapabilitiesMatrix(data.capabilities || null, data.version || "2.0.0");
        saveSnapshot({
          health: {
            ok: true,
            version: data.version || "2.0.0",
            capabilities: data.capabilities || null,
            activeSessions: activeCount,
            connectedSessions: connectedCount,
            checkedAt: Date.now()
          }
        });
      } catch {
        $("light").className = "live-dot offline";
        $("status").textContent = "Offline";
        $("detail").textContent = "Worker unreachable — local snapshot preserved";
      }
    }

    async function refreshOverview() {
      if (navigator.onLine === false) return;
      try {
        const data = await api("/admin/api/overview");
        if (data.worker) {
          const w = data.worker;
          $("kpi-sockets").textContent = w.openSockets + " / " + w.activeSockets;
          $("kpi-runtime").textContent = "v" + (w.version || "2.0.0") + " · " + w.memoryMb + " MB";
          $("kpi-runtime-sub").textContent = "Uptime " + formatUptime(w.uptimeSec) + " · Neon healthy";
          if ($("rail-uptime")) $("rail-uptime").textContent = "Up " + formatUptime(w.uptimeSec);
          if (w.capabilities) renderCapabilitiesMatrix(w.capabilities, w.version);
          if (w.keepAlive && w.keepAlive.lastSweep && $("ov-last-sweep")) {
            const sw = w.keepAlive.lastSweep;
            $("ov-last-sweep").textContent = formatRelative(sw.checkedAt) + " (" + sw.alive + " alive, " + sw.recovered + " rec)";
          }
        }
        if (data.fleet) {
          fleetConnections = Array.isArray(data.fleet.connections) ? data.fleet.connections : [];
          fleetLoadedOnce = true;
          $("kpi-sockets-sub").textContent = data.fleet.connected + " linked · " + data.fleet.attention + " attention · " + data.fleet.total + " total";
          renderFleetTable();
          saveSnapshot({ fleetConnections: fleetConnections.slice(0, 100) });
          const primaryConn =
            fleetConnections.find((c) => c.userRole === "admin" && c.phoneNumber) ||
            fleetConnections.find((c) => c.liveSocket && c.phoneNumber) ||
            fleetConnections[0];
          if (primaryConn) {
            if ($("wa-phone") && !waPhoneDirty && !$("wa-phone").value.trim() && primaryConn.phoneNumber) {
              $("wa-phone").value = primaryConn.phoneNumber;
            }
            if (!currentConnection && $("wa-state")) {
              applyWhatsAppSnapshot({
                exists: true,
                status: primaryConn.status,
                liveSocket: Boolean(primaryConn.liveSocket),
                connecting: Boolean(primaryConn.connecting),
                method: primaryConn.method,
                phoneNumber: primaryConn.phoneNumber,
                hasSavedSession: Boolean(primaryConn.hasSavedSession),
                needsAttention: Boolean(primaryConn.needsAttention),
                lastError: primaryConn.lastError || null,
                lastConnectedAt: primaryConn.lastConnectedAt || null,
                lastActivityAt: primaryConn.lastActivityAt || null
              }, false);
            }
          }
        }
        if (data.traffic) {
          const totalMsg = (data.traffic.inbound24h || 0) + (data.traffic.outbound24h || 0);
          $("kpi-messages").textContent = String(totalMsg);
          $("kpi-messages-sub").textContent = (data.traffic.inbound24h || 0) + " in · " + (data.traffic.outbound24h || 0) + " out (24h)";
          if ($("ov-pending-jobs")) $("ov-pending-jobs").textContent = String(data.traffic.pendingJobs || 0);
          if ($("ov-pending-retries")) $("ov-pending-retries").textContent = String(data.traffic.pendingRetries || 0);
        }
        if (data.providersSummary) {
          const ps = data.providersSummary;
          $("kpi-providers").textContent = ps.enabled + " / " + ps.total;
          $("kpi-providers-sub").textContent = ps.withKey + " keyed · " + ps.healthy + " tested healthy";
        }
        if (data.usersSummary && $("ov-users-plans")) {
          const us = data.usersSummary;
          $("ov-users-plans").textContent = us.active + " active / " + us.total + " total (" + us.subscribedActive + " paid, " + us.trialing + " trial)";
        }
        if (data.platformStats) {
          const pl = data.platformStats;
          if ($("ov-contacts-lids")) $("ov-contacts-lids").textContent = pl.contactsTotal + " contacts · " + pl.unresolvedLids + " unresolved LIDs";
          if ($("ov-statuses-scheduled")) $("ov-statuses-scheduled").textContent = pl.activeStatuses24h + " statuses · " + pl.pendingScheduled + " scheduled";
        }
        if (data.featureFlags) {
          renderGlobalFeatureFlags(data.featureFlags);
        }
      } catch {}
    }

    function renderActivityLogs(data) {
      const keepAliveBanner = $("keepalive-status-banner");
      const banner = $("vercel-fetch-banner");
      const list = $("logs-list");
      if (!banner || !list) return;

      if (keepAliveBanner) {
        const sweep = data && data.keepAlive && data.keepAlive.lastSweep;
        keepAliveBanner.replaceChildren();
        const strong = document.createElement("strong");
        if (sweep) {
          strong.textContent = "10m Keep-Alive Active: ";
          const summaryTxt =
            "Last sweep " + formatRelative(sweep.checkedAt) + " (" + sweep.source + ") — " +
            sweep.alive + " alive, " + sweep.recovered + " recovered / " +
            sweep.totalDesired + " active bots in " + sweep.durationMs + "ms.";
          keepAliveBanner.append(strong, document.createTextNode(summaryTxt));
          if ($("ov-last-sweep")) $("ov-last-sweep").textContent = formatRelative(sweep.checkedAt) + " (" + sweep.alive + " alive)";
        } else {
          strong.textContent = "10m Auto Keep-Alive Active: ";
          keepAliveBanner.append(
            strong,
            document.createTextNode("Every active-plan bot is pinged every 10 minutes automatically and on Vercel ping requests.")
          );
        }
      }

      if (data && data.lastVercelFetchAt) {
        banner.className = "logs-summary";
        banner.replaceChildren();
        const strong = document.createElement("strong");
        strong.textContent = "Vercel Fetch Active (" + Number(data.vercelFetchCount || 0) + " total): ";
        banner.append(
          strong,
          document.createTextNode("Last request " + formatRelative(data.lastVercelFetchAt) + " — " + (data.lastVercelEndpoint || "GET /health"))
        );
        if ($("ov-vercel-fetch")) {
          $("ov-vercel-fetch").textContent = formatRelative(data.lastVercelFetchAt) + " (" + Number(data.vercelFetchCount || 0) + " total)";
        }
      } else {
        banner.className = "logs-summary waiting";
        banner.replaceChildren();
        const strong = document.createElement("strong");
        strong.textContent = "Waiting for Vercel fetch: ";
        banner.append(
          strong,
          document.createTextNode("No requests from Vercel yet in this boot. Ensure WHATSAPP_WORKER_URL in Vercel points to this worker.")
        );
      }

      if (data && Array.isArray(data.entries)) {
        logEntries = data.entries;
      }

      const query = ($("logs-search") ? $("logs-search").value : "").trim().toLowerCase();
      const filtered = logEntries.filter((entry) => {
        if (logFilter !== "all" && String(entry.category || "system") !== logFilter) return false;
        if (!query) return true;
        return (String(entry.summary || "") + " " + String(entry.detail || "")).toLowerCase().includes(query);
      });

      list.replaceChildren();
      if (!filtered.length) {
        const empty = document.createElement("div");
        empty.style.padding = "22px 16px";
        empty.style.textAlign = "center";
        empty.style.color = "var(--text-muted)";
        empty.textContent = logEntries.length ? "No logs match your current filter." : "No worker or Vercel events recorded yet.";
        list.append(empty);
        return;
      }

      for (const entry of filtered.slice(0, 60)) {
        const row = document.createElement("div");
        row.className = "log-row" + (entry.ok === false ? " err" : "");

        const main = document.createElement("div");
        main.className = "log-main";

        const head = document.createElement("div");
        head.className = "log-head";

        const tag = document.createElement("span");
        tag.className = "log-cat";
        tag.textContent = String(entry.category || "system").toUpperCase();

        const sum = document.createElement("span");
        sum.textContent = String(entry.summary || "");

        head.append(tag, sum);
        main.append(head);

        if (entry.detail || typeof entry.durationMs === "number") {
          const detail = document.createElement("div");
          detail.className = "log-detail tabular";
          const parts = [];
          if (entry.detail) parts.push(entry.detail);
          if (typeof entry.durationMs === "number") parts.push(entry.durationMs + "ms");
          detail.textContent = parts.join(" · ");
          main.append(detail);
        }

        const time = document.createElement("div");
        time.className = "log-time";
        time.textContent = formatClock(entry.at);

        row.append(main, time);
        list.append(row);
      }
    }

    document.querySelectorAll("[data-log-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        logFilter = btn.getAttribute("data-log-filter") || "all";
        document.querySelectorAll("[data-log-filter]").forEach((b) => b.classList.toggle("active", b === btn));
        renderActivityLogs(null);
      });
    });
    if ($("logs-search")) $("logs-search").addEventListener("input", () => renderActivityLogs(null));
    if ($("logs-live-toggle")) {
      $("logs-live-toggle").addEventListener("click", function () {
        logsLivePolling = !logsLivePolling;
        this.textContent = logsLivePolling ? "Live Poll: On" : "Live Poll: Paused";
        this.setAttribute("aria-pressed", logsLivePolling ? "true" : "false");
      });
    }

    async function refreshLogs() {
      if (navigator.onLine === false) return;
      try {
        const data = await api("/admin/api/logs");
        renderActivityLogs(data);
      } catch {}
    }

    let activeModalityModelsState = { text: "auto", image: "auto", audio: "auto", video: "auto" };

    async function loadProviders(keepId) {
      if (navigator.onLine === false) return;
      try {
        const data = await api("/admin/api/providers");
        if (Array.isArray(data.fastOpenRouterModels) && data.fastOpenRouterModels.length > 0) {
          OPENROUTER_STARTER_MODELS = data.fastOpenRouterModels;
          renderBulkPresets();
        }
        if (data.activeModalityModels) {
          activeModalityModelsState = data.activeModalityModels;
        }
        const serverProviders = data.providers || [];
        providers = serverProviders;
        saveSnapshot({ providers: serverProviders });
        populateFastModelPickers();

        const targetId = keepId || editingProviderId;
        const selected = (targetId && providers.find((p) => p.id === targetId)) || providers[0] || null;
        renderProviderSelect(selected ? selected.id : null);

        if (providerDraftDirty) {
          renderProviderCards(editingProviderId);
          return;
        }
        setProviderForm(selected, null, true);
      } catch (error) {
        if (!error.offline) {
          notice("provider-notice", error.message || "Could not load provider settings.", true);
        }
      }
    }

    let pairingPollTimer = null;
    let pairingRawCode = "";

    function formatPairingCodeDisplay(code) {
      const clean = String(code || "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
      if (clean.length === 8) return clean.slice(0, 4) + "-" + clean.slice(4);
      return String(code || "").trim();
    }

    function stopPairingFastPoll() {
      if (pairingPollTimer) {
        clearInterval(pairingPollTimer);
        pairingPollTimer = null;
      }
    }

    function startPairingFastPoll() {
      if (pairingPollTimer) return;
      pairingPollTimer = setInterval(() => {
        if (document.visibilityState !== "visible" || navigator.onLine === false) return;
        void Promise.allSettled([refreshWhatsApp(), refreshOverview()]);
      }, 2200);
    }

    function applyWhatsAppSnapshot(data, fromCache) {
      currentConnection = data;
      const stateLabel = !data.exists
        ? "No session"
        : data.liveSocket
          ? "Connected · Live"
          : data.connecting
            ? "Restoring socket…"
            : String(data.status || "disconnected").replaceAll("_", " ");
      $("wa-state").textContent = stateLabel + (fromCache ? " (cached)" : "");
      $("reconnect-button").classList.toggle("hidden", !data.hasSavedSession);
      $("disconnect-button").classList.toggle("hidden", !data.exists);
      $("connect-button").disabled = Boolean(data.hasSavedSession);
      $("connect-button").textContent = data.hasSavedSession ? "Unlink Before Linking" : "Link WhatsApp";
      pairingRawCode = !fromCache && data.pairingCode ? String(data.pairingCode).replace(/[^A-Za-z0-9]/g, "") : "";
      $("pairing-code-wrap").classList.toggle("visible", Boolean(!fromCache && data.pairingCode));
      $("pairing-code").textContent = !fromCache && data.pairingCode ? formatPairingCodeDisplay(data.pairingCode) : "";
      $("qr-box").classList.toggle("visible", Boolean(!fromCache && data.qrDataUrl));
      if (!fromCache && data.qrDataUrl) $("qr-image").src = data.qrDataUrl;
      if (fromCache || (!data.pairingCode && !data.qrDataUrl)) $("qr-image").removeAttribute("src");

      if (!fromCache && (data.status === "waiting_pairing_code" || data.status === "waiting_qr" || data.status === "initializing" || data.status === "reconnecting") && !data.liveSocket) {
        startPairingFastPoll();
      } else if (!fromCache && (data.liveSocket || data.status === "connected" || data.status === "error" || !data.exists)) {
        stopPairingFastPoll();
      }

      if (data.status === "connected" && data.liveSocket !== false) {
        $("pairing-hint").textContent = fromCache
          ? "Last known status: Linked and always-on. Refresh to confirm live state."
          : "WhatsApp is linked and always-on. Incoming messages and commands run 24/7 even when the phone is offline.";
      } else if (data.connecting || data.status === "reconnecting" || data.status === "initializing" || data.status === "connected") {
        $("pairing-hint").textContent = "WhatsApp session is auto-reconnecting in the background using saved Neon keys.";
      } else if (data.status === "waiting_pairing_code" || data.status === "waiting_qr") {
        $("pairing-hint").textContent = (!fromCache && !data.pairingCode && !data.qrDataUrl)
          ? "Pairing code expired. Tap Link WhatsApp to generate a fresh code."
          : "Open WhatsApp → Settings → Linked devices → Link a device → Link with phone number instead, then enter the 8-character code.";
      } else if (data.needsAttention) {
        $("pairing-hint").textContent = (!fromCache && data.lastError)
          ? "Connection needs attention: " + data.lastError + " — Tap Link WhatsApp or Reconnect to link cleanly."
          : "Connection needs attention. Tap Reconnect WhatsApp or Link WhatsApp to link cleanly.";
      } else {
        $("pairing-hint").textContent = "Open WhatsApp on your phone → Linked devices → Link a device, then enter the code or scan the QR.";
      }
      if (!fromCache && (data.pairingCodeExpiresAt || data.qrExpiresAt)) {
        const expiry = new Date(data.pairingCodeExpiresAt || data.qrExpiresAt);
        if (Number.isFinite(expiry.getTime())) {
          const secsLeft = Math.max(0, Math.round((expiry.getTime() - Date.now()) / 1000));
          $("pairing-hint").textContent += secsLeft > 0
            ? " (" + Math.floor(secsLeft / 60) + "m " + (secsLeft % 60) + "s remaining)"
            : " (Expired — tap Link WhatsApp again)";
        }
      }
    }

    async function refreshWhatsApp() {
      const phoneNumber = $("wa-phone").value.trim();
      if (!phoneNumber || navigator.onLine === false) return;
      try {
        const data = await api("/admin/api/whatsapp/status", { method: "POST", body: { phoneNumber } });
        applyWhatsAppSnapshot(data, false);
        saveSnapshot({
          connection: {
            exists: Boolean(data.exists),
            status: data.status,
            method: data.method,
            phoneNumber: data.phoneNumber || phoneNumber,
            hasSavedSession: Boolean(data.hasSavedSession),
            needsAttention: Boolean(data.needsAttention),
            lastConnectedAt: data.lastConnectedAt || null,
            lastActivityAt: data.lastActivityAt || null,
            checkedAt: Date.now()
          }
        });
        clearNotice("wa-notice");
      } catch (error) {
        if (!error.offline) {
          notice("wa-notice", error.message || "Could not load WhatsApp status.", true);
        }
      }
    }

    function resetDisconnectConfirm() {
      $("disconnect-confirm").classList.add("hidden");
      if (disconnectResetTimer) {
        clearTimeout(disconnectResetTimer);
        disconnectResetTimer = null;
      }
    }

    async function runFullRefresh(btnEl) {
      if (btnEl) setButtonLoading(btnEl, true, "Refreshing…");
      try {
        await Promise.allSettled([
          refreshHealth(),
          refreshOverview(),
          refreshWhatsApp(),
          flushOfflineQueue(),
          refreshLogs(),
          loadBehaviorAndContacts(),
          loadPlatformUsers(),
          loadQueuesDirectory(),
          loadGlobalFeatureFlags()
        ]);
      } finally {
        if (btnEl) {
          const origLabel = btnEl.id === "fleet-refresh-btn"
            ? "Refresh List"
            : btnEl.id === "refresh-platform-btn"
              ? "Refresh"
              : "Refresh";
          setButtonLoading(btnEl, false, null, origLabel);
        }
      }
    }

    function populateUserSelectors() {
      const dirSel = $("dir-user-select");
      const setSel = $("settings-user-select");
      const list = platformUsers;
      if (!selectedDirectoryUserId && list.length) {
        selectedDirectoryUserId = list[0].id;
      }
      if (!selectedSettingsUserId && list.length) {
        selectedSettingsUserId = list[0].id;
      }
      [dirSel, setSel].forEach((sel, idx) => {
        if (!sel) return;
        const chosen = idx === 0 ? selectedDirectoryUserId : selectedSettingsUserId;
        sel.replaceChildren();
        if (!list.length) {
          const opt = document.createElement("option");
          opt.value = "";
          opt.textContent = "No registered users yet";
          sel.append(opt);
          return;
        }
        for (const u of list) {
          const opt = document.createElement("option");
          opt.value = u.id;
          opt.textContent = (u.name || u.email || u.phone || u.id.slice(0, 8)) + " (" + u.role + " · " + u.waStatus + ")";
          if (u.id === chosen) opt.selected = true;
          sel.append(opt);
        }
      });
    }

    function renderUsersDirectory() {
      const tbody = $("users-tbody");
      const meta = $("users-count-meta");
      if (!tbody) return;
      if (meta) meta.textContent = platformUsers.length + " users";
      tbody.replaceChildren();
      if (!platformUsers.length) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 5;
        td.style.textAlign = "center";
        td.style.padding = "22px 16px";
        td.style.color = "var(--text-muted)";
        td.textContent = "No user accounts registered in Neon yet.";
        tr.append(td);
        tbody.append(tr);
        return;
      }
      for (const u of platformUsers) {
        const tr = document.createElement("tr");
        const tdAcc = document.createElement("td");
        const nameDiv = document.createElement("div");
        nameDiv.style.fontWeight = "650";
        nameDiv.style.color = "var(--text)";
        nameDiv.textContent = u.name || u.email || "User " + u.id.slice(0, 8);
        const subDiv = document.createElement("div");
        subDiv.style.fontSize = "12px";
        subDiv.style.color = "var(--text-muted)";
        subDiv.textContent = (u.email || "no-email") + " · " + (u.role || "user");
        tdAcc.append(nameDiv, subDiv);

        const tdPhone = document.createElement("td");
        tdPhone.className = "mono";
        tdPhone.textContent = u.phone || "—";

        const tdPlan = document.createElement("td");
        const stSpan = document.createElement("span");
        stSpan.className = u.subscriptionStatus === "active" ? "state-ok" : u.subscriptionStatus === "trialing" ? "state-warn" : "state-muted";
        stSpan.textContent = String(u.subscriptionStatus || "none") + " · " + (u.status || "unknown");
        tdPlan.append(stSpan);

        const tdWa = document.createElement("td");
        const waSpan = document.createElement("span");
        waSpan.className = u.liveSocket ? "state-ok" : (u.connecting || u.waStatus === "connected" || u.waStatus === "reconnecting") ? "state-warn" : "state-muted";
        waSpan.textContent = u.liveSocket
          ? "Connected · Live"
          : u.connecting
            ? "Restoring socket…"
            : String(u.waStatus || "none").replaceAll("_", " ");
        tdWa.append(waSpan);

        const tdAct = document.createElement("td");
        tdAct.className = "td-right";
        const rowAct = document.createElement("div");
        rowAct.className = "row-actions";

        const btnCfg = document.createElement("button");
        btnCfg.type = "button";
        btnCfg.className = "btn-sm";
        btnCfg.textContent = "Features";
        btnCfg.addEventListener("click", () => {
          selectedSettingsUserId = u.id;
          if ($("settings-user-select")) $("settings-user-select").value = u.id;
          void loadUserSettings(u.id);
        });

        const btnDir = document.createElement("button");
        btnDir.type = "button";
        btnDir.className = "btn-sm btn-ghost";
        btnDir.textContent = "Contacts";
        btnDir.addEventListener("click", () => {
          selectedDirectoryUserId = u.id;
          if ($("dir-user-select")) $("dir-user-select").value = u.id;
          setActiveTab("contacts", true);
          void Promise.allSettled([loadDirectoryContacts(), loadStatusViewer()]);
        });

        rowAct.append(btnCfg, btnDir);
        tdAct.append(rowAct);
        tr.append(tdAcc, tdPhone, tdPlan, tdWa, tdAct);
        tbody.append(tr);
      }
    }

    function applyUserSettingsToForm(s, aiSummary) {
      if (!s) return;
      if ($("us-prefix")) $("us-prefix").value = s.commandPrefix || ".";
      if ($("us-ai-mode")) $("us-ai-mode").value = s.aiSelectionMode || "auto";
      if ($("us-ai-switch-banner")) {
        if (aiSummary && aiSummary.lastSwitchBanner) {
          $("us-ai-switch-banner").textContent = aiSummary.lastSwitchBanner;
          $("us-ai-switch-banner").className = "notice visible";
        } else {
          $("us-ai-switch-banner").textContent = "";
          $("us-ai-switch-banner").className = "notice";
        }
      }
      if ($("us-ai-summary-note")) {
        $("us-ai-summary-note").replaceChildren();
        const strong = document.createElement("strong");
        strong.textContent = (aiSummary && aiSummary.modeLabel ? aiSummary.modeLabel : "Auto AI (Recommended)") + ": ";
        $("us-ai-summary-note").append(
          strong,
          document.createTextNode(
            (aiSummary && aiSummary.activeSummary) ||
              "Automatically picks the best verified free AI assistant for each message."
          )
        );
      }
      if ($("us-model")) $("us-model").value = s.aiModel || "";
      if ($("us-model-select")) {
        const val = s.aiModel || "";
        const optExists = Array.from($("us-model-select").options).some((o) => o.value === val);
        $("us-model-select").value = optExists ? val : "";
      }
      if ($("us-image-model")) {
        const val = s.aiImageModel || "";
        const optExists = Array.from($("us-image-model").options).some((o) => o.value === val);
        $("us-image-model").value = optExists ? val : "";
      }
      if ($("us-audio-model")) {
        const val = s.aiAudioModel || "";
        const optExists = Array.from($("us-audio-model").options).some((o) => o.value === val);
        $("us-audio-model").value = optExists ? val : "";
      }
      if ($("us-video-model")) {
        const val = s.aiVideoModel || "";
        const optExists = Array.from($("us-video-model").options).some((o) => o.value === val);
        $("us-video-model").value = optExists ? val : "";
      }
      if ($("us-lang")) $("us-lang").value = s.language || "auto";
      if ($("us-style")) $("us-style").value = s.responseStyle || "natural";
      if ($("us-flirt")) $("us-flirt").value = s.flirtLevel || "off";
      if ($("us-maxwarn")) $("us-maxwarn").value = String(s.maxWarnings || 3);
      if ($("us-ai")) $("us-ai").checked = s.aiEnabled !== false;
      if ($("us-autoreply")) $("us-autoreply").checked = s.autoReplyEnabled !== false;
      if ($("us-antidelete")) $("us-antidelete").checked = s.antiDeleteEnabled !== false;
      if ($("us-viewonce")) $("us-viewonce").checked = s.viewOnceEnabled !== false;
      if ($("us-viewonce-auto")) $("us-viewonce-auto").checked = s.viewOnceAutoSave !== false;
      if ($("us-memory")) $("us-memory").checked = s.memoryEnabled !== false;
      if ($("us-status")) $("us-status").checked = s.statusViewerEnabled !== false;
      if ($("us-group")) $("us-group").checked = s.groupManagementEnabled !== false;
      if ($("us-welcome")) $("us-welcome").checked = Boolean(s.welcomeEnabled);
      if ($("us-goodbye")) $("us-goodbye").checked = Boolean(s.goodbyeEnabled);
      if ($("us-antilink")) $("us-antilink").checked = Boolean(s.antiLinkEnabled);
      if ($("us-antispam")) $("us-antispam").checked = Boolean(s.antiSpamEnabled);
      if ($("us-media")) $("us-media").checked = s.mediaToolsEnabled !== false;
      if ($("us-schedule")) $("us-schedule").checked = s.schedulingEnabled !== false;
      if ($("us-util")) $("us-util").checked = s.utilitiesEnabled !== false;
      if ($("us-welcome-msg")) $("us-welcome-msg").value = s.welcomeMessage || "";
      if ($("us-goodbye-msg")) $("us-goodbye-msg").value = s.goodbyeMessage || "";
    }

    async function loadUserSettings(userId) {
      if (navigator.onLine === false || !userId) return;
      try {
        const res = await api("/admin/api/settings?userId=" + encodeURIComponent(userId));
        if (res.settings) applyUserSettingsToForm(res.settings, res.aiSummary || null);
      } catch {}
    }

    function renderDirectoryContacts() {
      const tbody = $("dir-contacts-tbody");
      const meta = $("dir-contacts-meta");
      if (!tbody) return;
      const query = ($("dir-contacts-search") ? $("dir-contacts-search").value : "").trim().toLowerCase();
      const filtered = directoryContacts.filter((c) => {
        if (directoryFilter !== "all" && c.resolutionStatus !== directoryFilter) return false;
        if (!query) return true;
        return [
          c.displayName || "",
          c.notifyName || "",
          c.phoneNumber || "",
          c.primaryJid || "",
          c.lidJid || ""
        ].join(" ").toLowerCase().includes(query);
      });
      if (meta) meta.textContent = filtered.length + " of " + directoryContacts.length + " contacts";
      tbody.replaceChildren();
      if (!filtered.length) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 5;
        td.style.textAlign = "center";
        td.style.padding = "22px 16px";
        td.style.color = "var(--text-muted)";
        td.textContent = directoryContacts.length ? "No contacts match the active filter." : "No contacts synced yet for this user.";
        tr.append(td);
        tbody.append(tr);
        return;
      }

      for (const c of filtered.slice(0, 120)) {
        const tr = document.createElement("tr");
        const tdName = document.createElement("td");
        const title = document.createElement("div");
        title.style.fontWeight = "650";
        title.style.color = "var(--text)";
        title.textContent = c.displayName || c.verifiedName || c.notifyName || (c.phoneNumber ? ("+" + c.phoneNumber) : c.primaryJid);
        const sub = document.createElement("div");
        sub.className = "mono";
        sub.style.fontSize = "11.5px";
        sub.style.color = "var(--text-muted)";
        sub.textContent = c.primaryJid;
        tdName.append(title, sub);

        const tdPhone = document.createElement("td");
        const phDiv = document.createElement("div");
        phDiv.className = c.resolutionStatus === "unresolved_lid" ? "state-warn" : c.resolutionStatus === "resolved" ? "state-ok" : "state-muted";
        phDiv.textContent = c.phoneNumber
          ? ("+" + c.phoneNumber)
          : c.isGroup
            ? "Group Chat"
            : "Unresolved LID (no phone fabricated)";
        tdPhone.append(phDiv);

        const tdLid = document.createElement("td");
        tdLid.className = "mono";
        tdLid.style.fontSize = "12px";
        tdLid.textContent = c.lidJid || "—";

        const tdWatch = document.createElement("td");
        tdWatch.textContent = c.statusWatchMode || "default";

        const tdAct = document.createElement("td");
        tdAct.className = "td-right";
        const rowAct = document.createElement("div");
        rowAct.className = "row-actions";
        ["watch", "exclude", "default"].forEach((mode) => {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "btn-sm" + (c.statusWatchMode === mode ? " btn-primary" : " btn-ghost");
          b.textContent = mode === "watch" ? "Watch" : mode === "exclude" ? "Exclude" : "Default";
          b.addEventListener("click", async () => {
            setButtonLoading(b, true, "…");
            try {
              await api("/admin/api/contacts/watch", {
                method: "POST",
                body: { userId: selectedDirectoryUserId || c.userId, idOrJid: c.id, statusWatchMode: mode }
              });
              showToast("Status preference updated to " + mode, false);
              await Promise.allSettled([loadDirectoryContacts(), loadStatusViewer()]);
            } catch (err) {
              showToast(err.message || "Could not update contact preference.", true);
            } finally {
              setButtonLoading(b, false, null, mode === "watch" ? "Watch" : mode === "exclude" ? "Exclude" : "Default");
            }
          });
          rowAct.append(b);
        });
        tdAct.append(rowAct);
        tr.append(tdName, tdPhone, tdLid, tdWatch, tdAct);
        tbody.append(tr);
      }
    }

    function applyStatusPrefsToForm(p) {
      if (!p) return;
      statusPreferences = p;
      if ($("sp-mode")) $("sp-mode").value = p.monitorMode || "all";
      if ($("sp-enabled")) $("sp-enabled").checked = p.enabled !== false;
      if ($("sp-autoview")) $("sp-autoview").checked = p.autoViewStatus !== false;
      if ($("sp-autoreact")) $("sp-autoreact").checked = Boolean(p.autoReactStatus);
      if ($("sp-react-emojis")) {
        $("sp-react-emojis").value = Array.isArray(p.statusReactionEmojis) ? p.statusReactionEmojis.join(" ") : "❤️ 🔥 😍 👏";
      }
      if ($("sp-react-mode")) $("sp-react-mode").value = p.statusReactionMode || "rotate";
      if ($("sp-autodownload")) $("sp-autodownload").checked = Boolean(p.autoDownloadToOwner);
      if ($("sp-notify")) $("sp-notify").checked = Boolean(p.notifyOnStatus);
      if ($("sp-img")) $("sp-img").checked = p.filterImages !== false;
      if ($("sp-vid")) $("sp-vid").checked = p.filterVideos !== false;
      if ($("sp-txt")) $("sp-txt").checked = p.filterTexts !== false;
      if ($("status-prefs-meta")) {
        $("status-prefs-meta").textContent =
          (p.enabled ? "Active" : "Paused") +
          " · View: " + (p.autoViewStatus !== false ? "ON" : "OFF") +
          (p.autoReactStatus ? (" · React: " + (p.statusReactionEmojis || []).slice(0, 3).join("")) : "");
      }
    }

    function renderStatusesList() {
      const tbody = $("statuses-tbody");
      const meta = $("statuses-count-meta");
      if (!tbody) return;
      const query = ($("status-search") ? $("status-search").value : "").trim().toLowerCase();
      const filtered = statusItems.filter((s) => {
        if (statusTypeFilter !== "all" && s.mediaType !== statusTypeFilter) return false;
        if (!query) return true;
        return [
          s.senderDisplay || "",
          s.senderPhoneNumber || "",
          s.senderRawJid || "",
          s.caption || "",
          s.textContent || ""
        ].join(" ").toLowerCase().includes(query);
      });
      if (meta) meta.textContent = filtered.length + " active";
      tbody.replaceChildren();
      if (!filtered.length) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 5;
        td.style.textAlign = "center";
        td.style.padding = "22px 16px";
        td.style.color = "var(--text-muted)";
        td.textContent = statusItems.length ? "No statuses match the active filter." : "No eligible 24h statuses recorded yet.";
        tr.append(td);
        tbody.append(tr);
        return;
      }

      for (const s of filtered) {
        const tr = document.createElement("tr");
        const tdWho = document.createElement("td");
        const nm = document.createElement("div");
        nm.style.fontWeight = "650";
        nm.style.color = "var(--text)";
        nm.textContent = s.senderDisplay || s.senderName || s.senderRawJid;
        const sub = document.createElement("div");
        sub.className = "mono";
        sub.style.fontSize = "11.5px";
        sub.style.color = "var(--text-muted)";
        sub.textContent = s.senderPhoneNumber ? ("+" + s.senderPhoneNumber) : s.senderRawJid;
        tdWho.append(nm, sub);

        const tdType = document.createElement("td");
        const flags = [
          String(s.mediaType || "text").toUpperCase(),
          s.viewedByBot ? "Viewed" : "",
          s.reactedEmoji ? ("Reacted " + s.reactedEmoji) : "",
          s.downloadedToOwner ? "Saved" : ""
        ].filter(Boolean);
        tdType.textContent = flags.join(" · ");

        const tdContent = document.createElement("td");
        tdContent.style.maxWidth = "280px";
        tdContent.textContent = s.textContent || s.caption || (s.mimetype ? ("[" + s.mimetype + "]") : "[Status Update]");

        const tdTime = document.createElement("td");
        tdTime.textContent = formatRelative(s.postedAt);

        const tdAct = document.createElement("td");
        tdAct.className = "td-right";
        const rowAct = document.createElement("div");
        rowAct.className = "row-actions";

        if (!s.isExpired) {
          ["❤️", "🔥", "😂"].forEach((em) => {
            const rb = document.createElement("button");
            rb.type = "button";
            rb.className = "btn-sm btn-ghost";
            rb.title = "React " + em + " on WhatsApp Status";
            rb.textContent = em;
            rb.addEventListener("click", async () => {
              const user = platformUsers.find((u) => u.id === s.userId);
              const sessionId = s.sessionId || (user && user.sessionId) || "";
              if (!sessionId) {
                showToast("No active WhatsApp session for this user.", true);
                return;
              }
              setButtonLoading(rb, true, "…");
              try {
                await api("/admin/api/statuses/react", {
                  method: "POST",
                  body: { userId: s.userId, sessionId, statusId: s.id, emoji: em }
                });
                showToast("Sent " + em + " reaction to " + (s.senderDisplay || "status"), false);
                await loadStatusViewer();
              } catch (err) {
                showToast(err.message || "Could not react to status.", true);
              } finally {
                setButtonLoading(rb, false, null, em);
              }
            });
            rowAct.append(rb);
          });
        }

        const dlBtn = document.createElement("button");
        dlBtn.type = "button";
        dlBtn.className = "btn-sm";
        dlBtn.disabled = s.isExpired;
        dlBtn.textContent = s.isExpired ? "Expired" : "Save";
        dlBtn.addEventListener("click", async () => {
          const user = platformUsers.find((u) => u.id === s.userId);
          const sessionId = s.sessionId || (user && user.sessionId) || "";
          if (!sessionId) {
            showToast("No active WhatsApp session for this user.", true);
            return;
          }
          setButtonLoading(dlBtn, true, "Sending…");
          try {
            await api("/admin/api/statuses/download", {
              method: "POST",
              body: { userId: s.userId, sessionId, statusId: s.id }
            });
            showToast("Delivered status to owner self-chat", false);
            await loadStatusViewer();
          } catch (err) {
            showToast(err.message || "Could not deliver status.", true);
          } finally {
            setButtonLoading(dlBtn, false, null, s.isExpired ? "Expired" : "Save");
          }
        });
        rowAct.append(dlBtn);
        tdAct.append(rowAct);
        tr.append(tdWho, tdType, tdContent, tdTime, tdAct);
        tbody.append(tr);
      }
    }

    function renderStatusReactions() {
      const tbody = $("status-reactions-tbody");
      const meta = $("status-reactions-meta");
      if (!tbody) return;
      if (meta) meta.textContent = statusReactionsList.length + " recent";
      tbody.replaceChildren();
      if (!statusReactionsList.length) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 5;
        td.style.textAlign = "center";
        td.style.padding = "20px";
        td.style.color = "var(--text-muted)";
        td.textContent = "No status reactions sent yet.";
        tr.append(td);
        tbody.append(tr);
        return;
      }
      for (const r of statusReactionsList) {
        const tr = document.createElement("tr");
        const tdWho = document.createElement("td");
        tdWho.style.fontWeight = "650";
        tdWho.textContent = r.senderName || r.senderJid;
        const tdEmoji = document.createElement("td");
        tdEmoji.style.fontSize = "18px";
        tdEmoji.textContent = r.emoji;
        const tdMode = document.createElement("td");
        tdMode.textContent = String(r.source || "auto").toUpperCase();
        const tdPrev = document.createElement("td");
        tdPrev.style.maxWidth = "260px";
        tdPrev.textContent = r.statusPreview || "—";
        const tdTime = document.createElement("td");
        tdTime.textContent = formatRelative(r.createdAt);
        tr.append(tdWho, tdEmoji, tdMode, tdPrev, tdTime);
        tbody.append(tr);
      }
    }

    function renderViewOnceVault() {
      const box = $("view-once-list");
      const meta = $("view-once-meta");
      if (!box) return;
      if (meta) meta.textContent = viewOnceItems.length + " saved";
      box.replaceChildren();
      if (!viewOnceItems.length) {
        const empty = document.createElement("div");
        empty.style.padding = "20px";
        empty.style.textAlign = "center";
        empty.style.color = "var(--text-muted)";
        empty.textContent = "No view-once photos, videos, or audio captured yet.";
        box.append(empty);
        return;
      }
      for (const it of viewOnceItems) {
        const row = document.createElement("div");
        row.className = "log-row";
        const main = document.createElement("div");
        main.className = "log-main";
        const head = document.createElement("div");
        head.className = "log-head";
        const tag = document.createElement("span");
        tag.className = "log-cat";
        tag.textContent = it.mediaType.toUpperCase() + (it.forwardedToOwner ? " · SENT TO WA" : "");
        const title = document.createElement("span");
        title.textContent = (it.senderName || it.senderJid) + " · " + formatRelative(it.capturedAt);
        head.append(tag, title);
        main.append(head);

        if (it.caption) {
          const cap = document.createElement("div");
          cap.className = "log-detail";
          cap.textContent = it.caption;
          main.append(cap);
        }
        if (it.mediaDataUrl) {
          const mediaWrap = document.createElement("div");
          mediaWrap.style.marginTop = "8px";
          if (it.mediaType === "image") {
            const img = document.createElement("img");
            img.src = it.mediaDataUrl;
            img.alt = "View-once image";
            img.style.maxWidth = "220px";
            img.style.maxHeight = "180px";
            img.style.borderRadius = "10px";
            img.style.border = "1px solid var(--border)";
            mediaWrap.append(img);
          } else if (it.mediaType === "video") {
            const vid = document.createElement("video");
            vid.src = it.mediaDataUrl;
            vid.controls = true;
            vid.style.maxWidth = "260px";
            vid.style.maxHeight = "180px";
            vid.style.borderRadius = "10px";
            mediaWrap.append(vid);
          } else {
            const aud = document.createElement("audio");
            aud.src = it.mediaDataUrl;
            aud.controls = true;
            mediaWrap.append(aud);
          }
          main.append(mediaWrap);
        }

        const actions = document.createElement("div");
        actions.className = "row-actions";
        actions.style.marginTop = "8px";
        if (it.mediaDataUrl) {
          const dlLink = document.createElement("a");
          dlLink.href = it.mediaDataUrl;
          const ext = it.mediaType === "video" ? "mp4" : it.mediaType === "audio" ? "ogg" : "jpg";
          dlLink.download = "view-once-" + it.id.slice(0, 8) + "." + ext;
          dlLink.className = "btn-sm btn-ghost";
          dlLink.textContent = "Download File";
          actions.append(dlLink);
        }
        const sendWa = document.createElement("button");
        sendWa.type = "button";
        sendWa.className = "btn-sm";
        sendWa.disabled = !it.hasMedia;
        sendWa.textContent = "Send to WhatsApp";
        sendWa.addEventListener("click", async () => {
          const user = platformUsers.find((u) => u.id === it.userId);
          const sessionId = it.sessionId || (user && user.sessionId) || "";
          if (!sessionId) {
            showToast("No active WhatsApp session for this user.", true);
            return;
          }
          setButtonLoading(sendWa, true, "Sending…");
          try {
            await api("/admin/api/view-once/save", {
              method: "POST",
              body: { userId: it.userId, sessionId, itemId: it.id }
            });
            showToast("View-once media delivered to owner WhatsApp chat", false);
            await loadStatusViewer();
          } catch (err) {
            showToast(err.message || "Could not send view-once media.", true);
          } finally {
            setButtonLoading(sendWa, false, null, "Send to WhatsApp");
          }
        });
        actions.append(sendWa);
        main.append(actions);
        row.append(main);
        box.append(row);
      }
    }

    function renderAntiDeleteVault() {
      const tbody = $("anti-delete-tbody");
      const meta = $("anti-delete-meta");
      if (!tbody) return;
      if (meta) meta.textContent = deletedMessagesList.length + " recovered";
      tbody.replaceChildren();
      if (!deletedMessagesList.length) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 4;
        td.style.textAlign = "center";
        td.style.padding = "20px";
        td.style.color = "var(--text-muted)";
        td.textContent = "No deleted messages recovered yet.";
        tr.append(td);
        tbody.append(tr);
        return;
      }
      for (const d of deletedMessagesList) {
        const tr = document.createElement("tr");
        const tdWho = document.createElement("td");
        const nm = document.createElement("div");
        nm.style.fontWeight = "650";
        nm.textContent = d.senderName || d.senderJid;
        const chatEl = document.createElement("div");
        chatEl.style.fontSize = "11.5px";
        chatEl.style.color = "var(--text-muted)";
        chatEl.textContent = d.chatLabel || d.chatJid;
        tdWho.append(nm, chatEl);

        const tdType = document.createElement("td");
        tdType.textContent = String(d.mediaType || "text").toUpperCase();

        const tdBody = document.createElement("td");
        tdBody.style.maxWidth = "340px";
        if (d.textContent) {
          const txt = document.createElement("div");
          txt.textContent = d.textContent;
          tdBody.append(txt);
        }
        if (d.mediaDataUrl) {
          const link = document.createElement("a");
          link.href = d.mediaDataUrl;
          link.download = d.fileName || ("deleted-" + d.id.slice(0, 8));
          link.className = "btn-sm btn-ghost";
          link.style.display = "inline-block";
          link.style.marginTop = "6px";
          link.textContent = "Download Recovered Media";
          tdBody.append(link);
        }

        const tdWhen = document.createElement("td");
        tdWhen.textContent = formatRelative(d.deletedAt);

        tr.append(tdWho, tdType, tdBody, tdWhen);
        tbody.append(tr);
      }
    }

    function renderQueuesDirectory() {
      const tbody = $("queues-tbody");
      const meta = $("queues-count-meta");
      if (!tbody) return;
      const rows = [];
      for (const s of queuesData.scheduledMessages || []) {
        rows.push({
          kind: "scheduled",
          id: s.id,
          label: "SCHEDULE · " + (s.recurrence || "none").toUpperCase(),
          target: s.remoteJid,
          detail: s.content,
          status: s.status,
          attempts: s.attempts,
          nextAt: s.sendAt,
          err: s.lastError
        });
      }
      for (const f of queuesData.failedMessages || []) {
        rows.push({
          kind: "failed_message",
          id: f.id,
          label: "RETRY OUTBOUND",
          target: f.remote_jid,
          detail: "Session " + String(f.session_id || "").slice(0, 10),
          status: f.status,
          attempts: f.attempts,
          nextAt: f.next_retry_at,
          err: f.last_error
        });
      }
      for (const j of queuesData.workerJobs || []) {
        rows.push({
          kind: "job",
          id: j.id,
          label: "JOB · " + j.type,
          target: "Worker Queue",
          detail: j.type,
          status: j.status,
          attempts: j.attempts + "/" + j.max_attempts,
          nextAt: j.run_after,
          err: j.last_error
        });
      }
      if (meta) meta.textContent = rows.length + " recent items";
      tbody.replaceChildren();
      if (!rows.length) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 5;
        td.style.textAlign = "center";
        td.style.padding = "22px 16px";
        td.style.color = "var(--text-muted)";
        td.textContent = "All scheduled messages, retry queues, and background jobs are clear.";
        tr.append(td);
        tbody.append(tr);
        return;
      }

      for (const item of rows.slice(0, 60)) {
        const tr = document.createElement("tr");
        const tdQ = document.createElement("td");
        const qTitle = document.createElement("div");
        qTitle.style.fontWeight = "650";
        qTitle.textContent = item.label;
        const qTarget = document.createElement("div");
        qTarget.className = "mono";
        qTarget.style.fontSize = "11.5px";
        qTarget.style.color = "var(--text-muted)";
        qTarget.textContent = item.target;
        tdQ.append(qTitle, qTarget);

        const tdDetail = document.createElement("td");
        tdDetail.style.maxWidth = "260px";
        tdDetail.textContent = String(item.detail || "").slice(0, 120);

        const tdStatus = document.createElement("td");
        const stEl = document.createElement("span");
        stEl.className = item.status === "sent" || item.status === "completed" ? "state-ok" : item.status === "failed" ? "state-err" : "state-warn";
        stEl.textContent = item.status + " (" + item.attempts + ")";
        tdStatus.append(stEl);

        const tdNext = document.createElement("td");
        tdNext.textContent = item.err ? item.err.slice(0, 80) : (item.nextAt ? new Date(item.nextAt).toLocaleString() : "—");

        const tdAct = document.createElement("td");
        tdAct.className = "td-right";
        const rowAct = document.createElement("div");
        rowAct.className = "row-actions";

        if (item.kind === "job" || item.kind === "failed_message") {
          const retryBtn = document.createElement("button");
          retryBtn.type = "button";
          retryBtn.className = "btn-sm";
          retryBtn.textContent = "Retry";
          retryBtn.addEventListener("click", async () => {
            setButtonLoading(retryBtn, true, "…");
            try {
              await api("/admin/api/queues/retry", { method: "POST", body: { kind: item.kind, id: item.id } });
              showToast("Requeued item for immediate execution", false);
              await loadQueuesDirectory();
            } catch (err) {
              showToast(err.message || "Retry failed.", true);
            } finally {
              setButtonLoading(retryBtn, false, null, "Retry");
            }
          });
          rowAct.append(retryBtn);
        }
        if ((item.kind === "scheduled" || item.kind === "failed_message") && item.status !== "sent" && item.status !== "cancelled") {
          const cancelBtn = document.createElement("button");
          cancelBtn.type = "button";
          cancelBtn.className = "btn-sm btn-ghost";
          cancelBtn.textContent = "Cancel";
          cancelBtn.addEventListener("click", async () => {
            setButtonLoading(cancelBtn, true, "…");
            try {
              await api("/admin/api/queues/cancel", { method: "POST", body: { kind: item.kind, id: item.id } });
              showToast("Cancelled queue item", false);
              await loadQueuesDirectory();
            } catch (err) {
              showToast(err.message || "Cancel failed.", true);
            } finally {
              setButtonLoading(cancelBtn, false, null, "Cancel");
            }
          });
          rowAct.append(cancelBtn);
        }
        tdAct.append(rowAct);
        tr.append(tdQ, tdDetail, tdStatus, tdNext, tdAct);
        tbody.append(tr);
      }
    }

    async function loadPlatformUsers() {
      if (navigator.onLine === false) return;
      try {
        const data = await api("/admin/api/users");
        platformUsers = Array.isArray(data.users) ? data.users : [];
        populateUserSelectors();
        renderUsersDirectory();
        if ($("wa-phone") && !waPhoneDirty && !$("wa-phone").value.trim()) {
          const adminUser = platformUsers.find((u) => u.role === "admin" && u.phone) || platformUsers.find((u) => u.phone);
          if (adminUser && adminUser.phone) {
            $("wa-phone").value = adminUser.phone;
          }
        }
        if (selectedDirectoryUserId) {
          void Promise.allSettled([loadDirectoryContacts(), loadStatusViewer()]);
        }
        if (selectedSettingsUserId) {
          void loadUserSettings(selectedSettingsUserId);
        }
      } catch {}
    }

    async function loadDirectoryContacts() {
      if (navigator.onLine === false) return;
      try {
        const qs = selectedDirectoryUserId ? ("?userId=" + encodeURIComponent(selectedDirectoryUserId)) : "";
        const data = await api("/admin/api/contacts" + qs);
        directoryContacts = Array.isArray(data.contacts) ? data.contacts : [];
        renderDirectoryContacts();
      } catch {}
    }

    async function loadStatusViewer() {
      if (navigator.onLine === false) return;
      const qs = selectedDirectoryUserId ? ("?userId=" + encodeURIComponent(selectedDirectoryUserId)) : "";
      await Promise.allSettled([
        api("/admin/api/statuses" + qs).then((data) => {
          statusItems = Array.isArray(data.statuses) ? data.statuses : [];
          if (data.preferences) applyStatusPrefsToForm(data.preferences);
          renderStatusesList();
        }),
        api("/admin/api/statuses/reactions" + qs).then((data) => {
          statusReactionsList = Array.isArray(data.reactions) ? data.reactions : [];
          renderStatusReactions();
        }),
        api("/admin/api/view-once" + qs).then((data) => {
          viewOnceItems = Array.isArray(data.items) ? data.items : [];
          renderViewOnceVault();
        }),
        api("/admin/api/anti-delete" + qs).then((data) => {
          deletedMessagesList = Array.isArray(data.items) ? data.items : [];
          renderAntiDeleteVault();
        })
      ]);
    }

    const GLOBAL_SWITCH_DEFS = [
      { key: "aiRepliesEnabled", label: "AI Replies", desc: "Turn AI replies ON or OFF across all WhatsApp chats." },
      { key: "autoReplyEnabled", label: "Automatic Replies", desc: "Always reply to incoming WhatsApp messages automatically." },
      { key: "antiDeleteEnabled", label: "Anti-Delete (Messages & Media)", desc: "Save deleted texts, photos, videos, voice notes & files to your private chat and Anti-Delete Vault." },
      { key: "viewOnceSaverEnabled", label: "View-Once Photo/Video Saver (.vv)", desc: "Allow users to view & save view-once photos, videos, and voice notes." },
      { key: "interactiveMenuEnabled", label: "Bot Menu (.menu)", desc: "Allow users to open .menu and pick options with numbers." },
      { key: "statusViewerEnabled", label: "Status Saver (.status)", desc: "Watch contacts' WhatsApp statuses, mark viewed, react with emojis, and save photos/videos." },
      { key: "mediaToolsEnabled", label: "Stickers, Photos & Downloads", desc: "Allow sticker maker, AI image tools, and media downloads." },
      { key: "groupManagementEnabled", label: "Group Admin Tools", desc: "Allow anti-link, anti-spam, warnings, and welcome/goodbye messages." },
      { key: "schedulingEnabled", label: "Reminders & Scheduled Texts", desc: "Allow !remind and .schedule delayed WhatsApp messages." },
      { key: "utilitiesEnabled", label: "Weather, Translate & Math", desc: "Allow .weather, .tr translation, .calc, and .search tools." },
      { key: "memoryAndEmotionEnabled", label: "Mood & Memory", desc: "Remember what people like and notice how their day is going." },
      { key: "flirtFeatureEnabled", label: "Flirt Mode", desc: "Allow playful or romantic flirt settings in private chats." },
      { key: "pairingCodeEnabled", label: "8-Digit Pairing Code", desc: "Allow linking WhatsApp using an 8-digit phone code." },
      { key: "qrPairingEnabled", label: "QR Code Linking", desc: "Allow linking WhatsApp by scanning a QR code." },
      { key: "maintenanceMode", label: "Pause All Bots (Maintenance)", desc: "Temporarily stop all bots from replying while keeping WhatsApp connected.", isWarning: true }
    ];

    function renderGlobalFeatureFlags(flags) {
      if (!flags || typeof flags !== "object") return;
      globalFeatureFlags = flags;
      const grid = $("global-flags-grid");
      const meta = $("global-flags-meta");
      if (!grid) return;

      const enabledCount = GLOBAL_SWITCH_DEFS.filter((d) => !d.isWarning && flags[d.key] !== false).length;
      const totalModules = GLOBAL_SWITCH_DEFS.filter((d) => !d.isWarning).length;
      if (meta) {
        meta.textContent = flags.maintenanceMode
          ? "MAINTENANCE MODE ON"
          : enabledCount + " / " + totalModules + " active";
      }

      grid.replaceChildren();
      for (const def of GLOBAL_SWITCH_DEFS) {
        const checked = def.isWarning ? Boolean(flags[def.key]) : flags[def.key] !== false;
        const card = document.createElement("div");
        card.className = "switch-card" + (def.isWarning ? " warning" : "") + (def.isWarning && checked ? " active" : "");

        const copy = document.createElement("div");
        copy.className = "switch-copy";
        const title = document.createElement("div");
        title.className = "switch-title";
        const nameSpan = document.createElement("span");
        nameSpan.textContent = def.label;
        const badge = document.createElement("span");
        badge.className = "switch-state " + (def.isWarning ? (checked ? "warn-on" : "") : (checked ? "on" : ""));
        badge.textContent = def.isWarning ? (checked ? "ACTIVE" : "OFF") : (checked ? "ON" : "OFF");
        title.append(nameSpan, badge);
        const desc = document.createElement("div");
        desc.className = "switch-desc";
        desc.textContent = def.desc;
        copy.append(title, desc);

        const ctl = document.createElement("label");
        ctl.className = "switch-control";
        ctl.setAttribute("aria-label", def.label);
        const input = document.createElement("input");
        input.type = "checkbox";
        input.checked = checked;
        const track = document.createElement("span");
        track.className = "switch-track";
        ctl.append(input, track);

        input.addEventListener("change", async () => {
          const nextVal = input.checked;
          input.disabled = true;
          clearNotice("global-flags-notice");
          try {
            const res = await api("/admin/api/features/save", {
              method: "POST",
              body: { [def.key]: nextVal }
            });
            if (res.featureFlags) renderGlobalFeatureFlags(res.featureFlags);
            showToast(def.label + " turned " + (nextVal ? "ON" : "OFF"), false);
          } catch (err) {
            input.checked = !nextVal;
            notice("global-flags-notice", err.message || "Could not update feature switch.", true);
            showToast(err.message || "Switch update failed.", true);
          } finally {
            input.disabled = false;
          }
        });

        card.append(copy, ctl);
        grid.append(card);
      }
    }

    async function loadGlobalFeatureFlags() {
      if (navigator.onLine === false) return;
      try {
        const data = await api("/admin/api/features");
        if (data.featureFlags) renderGlobalFeatureFlags(data.featureFlags);
      } catch {}
    }

    if ($("reset-global-flags-btn")) {
      $("reset-global-flags-btn").addEventListener("click", async function () {
        if (navigator.onLine === false) return;
        setButtonLoading(this, true, "Resetting…");
        clearNotice("global-flags-notice");
        try {
          const resetPatch = {};
          for (const def of GLOBAL_SWITCH_DEFS) {
            resetPatch[def.key] = !def.isWarning;
          }
          const res = await api("/admin/api/features/save", { method: "POST", body: resetPatch });
          if (res.featureFlags) renderGlobalFeatureFlags(res.featureFlags);
          showToast("Turned all features back ON", false);
          notice("global-flags-notice", "All features turned back ON.", false);
        } catch (err) {
          notice("global-flags-notice", err.message || "Could not update switches.", true);
        } finally {
          setButtonLoading(this, false, null, "Turn All Back On");
        }
      });
    }

    async function loadQueuesDirectory() {
      if (navigator.onLine === false) return;
      try {
        const data = await api("/admin/api/queues");
        queuesData = data;
        renderQueuesDirectory();
      } catch {}
    }

    let hasTokenHeaderSession = false;
    try {
      hasTokenHeaderSession = Boolean(sessionStorage.getItem("ub_admin_token"));
    } catch {}

    function connectAdminWebSocket() {
      if (navigator.onLine === false || document.visibilityState === "hidden" || typeof WebSocket !== "function") return;
      if (adminWs && (adminWs.readyState === WebSocket.OPEN || adminWs.readyState === WebSocket.CONNECTING)) return;
      const proto = window.location.protocol === "https:" ? "wss://" : "ws://";
      const pill = $("ws-status-pill");
      try {
        const ws = new WebSocket(proto + window.location.host + "/admin/ws");
        adminWs = ws;
        if (pill) pill.textContent = "Connecting";

        ws.addEventListener("open", () => {
          adminWsAttempts = 0;
          if (pill) {
            pill.textContent = "WS Live";
            pill.style.color = "#34d399";
          }
        });

        ws.addEventListener("message", (event) => {
          try {
            const msg = JSON.parse(String(event.data || "{}"));
            if (!msg || !msg.type || msg.type === "ws.ready") return;
            if (msg.type === "connection.update" || msg.type === "session.error") {
              void Promise.allSettled([refreshOverview(), refreshWhatsApp()]);
            } else if (msg.type === "contact.updated") {
              void loadDirectoryContacts();
            } else if (msg.type === "status.received" || msg.type === "status.reacted" || msg.type === "view_once.captured" || msg.type === "anti_delete.recovered") {
              void Promise.allSettled([loadStatusViewer(), refreshOverview()]);
            } else if (msg.type === "schedule.updated" || msg.type === "queue.updated") {
              void Promise.allSettled([loadQueuesDirectory(), refreshOverview()]);
            } else if (msg.type === "settings.updated") {
              if (msg.payload && msg.payload.scope === "global_features") {
                void loadGlobalFeatureFlags();
              } else if (selectedSettingsUserId) {
                void loadUserSettings(selectedSettingsUserId);
              }
            }
          } catch {}
        });

        ws.addEventListener("close", () => {
          adminWs = null;
          if (hasTokenHeaderSession && adminWsAttempts >= 1) {
            if (pill) {
              pill.textContent = "Live Sync";
              pill.style.color = "#34d399";
            }
            return;
          }
          if (pill) {
            pill.textContent = "Reconnecting";
            pill.style.color = "#fbbf24";
          }
          const delay = Math.min(15000, 1500 * Math.pow(1.5, Math.min(adminWsAttempts, 6)));
          adminWsAttempts += 1;
          if (adminWsReconnectTimer) clearTimeout(adminWsReconnectTimer);
          adminWsReconnectTimer = setTimeout(connectAdminWebSocket, delay);
        });
      } catch {
        if (pill) pill.textContent = "Live Sync";
      }
    }
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") connectAdminWebSocket();
    });

    if ($("dir-user-select")) {
      $("dir-user-select").addEventListener("change", function () {
        selectedDirectoryUserId = this.value;
        void Promise.allSettled([loadDirectoryContacts(), loadStatusViewer()]);
      });
    }
    if ($("settings-user-select")) {
      $("settings-user-select").addEventListener("change", function () {
        selectedSettingsUserId = this.value;
        void loadUserSettings(selectedSettingsUserId);
      });
    }
    if ($("sync-contacts-btn")) {
      $("sync-contacts-btn").addEventListener("click", async function () {
        const user = platformUsers.find((u) => u.id === selectedDirectoryUserId);
        if (!user || !user.sessionId) {
          showToast("Selected user has no active WhatsApp session yet.", true);
          return;
        }
        setButtonLoading(this, true, "Syncing…");
        try {
          const out = await api("/admin/api/contacts/sync", {
            method: "POST",
            body: { userId: user.id, sessionId: user.sessionId }
          });
          showToast("Synced " + (out.syncedContacts || 0) + " contacts (" + (out.lidMappingsRecorded || 0) + " LID mappings)", false);
          await loadDirectoryContacts();
        } catch (err) {
          showToast(err.message || "Contact sync failed.", true);
        } finally {
          setButtonLoading(this, false, null, "Sync Contacts");
        }
      });
    }
    if ($("refresh-contacts-status-btn")) {
      $("refresh-contacts-status-btn").addEventListener("click", async function () {
        setButtonLoading(this, true, "Refreshing…");
        try {
          await Promise.allSettled([loadDirectoryContacts(), loadStatusViewer()]);
        } finally {
          setButtonLoading(this, false, null, "Refresh");
        }
      });
    }
    document.querySelectorAll("[data-dir-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        directoryFilter = btn.getAttribute("data-dir-filter") || "all";
        document.querySelectorAll("[data-dir-filter]").forEach((b) => b.classList.toggle("active", b === btn));
        renderDirectoryContacts();
      });
    });
    if ($("dir-contacts-search")) $("dir-contacts-search").addEventListener("input", renderDirectoryContacts);

    document.querySelectorAll("[data-status-type]").forEach((btn) => {
      btn.addEventListener("click", () => {
        statusTypeFilter = btn.getAttribute("data-status-type") || "all";
        document.querySelectorAll("[data-status-type]").forEach((b) => b.classList.toggle("active", b === btn));
        renderStatusesList();
      });
    });
    if ($("status-search")) $("status-search").addEventListener("input", renderStatusesList);

    if ($("status-prefs-form")) {
      $("status-prefs-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        clearNotice("status-prefs-notice");
        if (!selectedDirectoryUserId) {
          notice("status-prefs-notice", "Select a user account first.", true);
          return;
        }
        setButtonLoading("sp-save-btn", true, "Saving…");
        try {
          const res = await api("/admin/api/statuses/preferences", {
            method: "POST",
            body: {
              userId: selectedDirectoryUserId,
              enabled: $("sp-enabled").checked,
              autoViewStatus: $("sp-autoview") ? $("sp-autoview").checked : true,
              autoReactStatus: $("sp-autoreact") ? $("sp-autoreact").checked : false,
              statusReactionEmojis: $("sp-react-emojis") ? $("sp-react-emojis").value.trim() : "❤️ 🔥 😍 👏",
              statusReactionMode: $("sp-react-mode") ? $("sp-react-mode").value : "rotate",
              monitorMode: $("sp-mode").value,
              autoDownloadToOwner: $("sp-autodownload").checked,
              notifyOnStatus: $("sp-notify").checked,
              filterImages: $("sp-img").checked,
              filterVideos: $("sp-vid").checked,
              filterTexts: $("sp-txt").checked
            }
          });
          if (res.preferences) applyStatusPrefsToForm(res.preferences);
          notice("status-prefs-notice", "Status viewer & reaction settings saved to Neon.", false);
          showToast("Saved status viewer & reaction settings", false);
        } catch (err) {
          notice("status-prefs-notice", err.message || "Could not save status preferences.", true);
        } finally {
          setButtonLoading("sp-save-btn", false, null, "Save Status Settings");
        }
      });
    }

    if ($("user-settings-form")) {
      $("user-settings-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        clearNotice("user-settings-notice");
        if (!selectedSettingsUserId) {
          notice("user-settings-notice", "Select a user account first.", true);
          return;
        }
        setButtonLoading("us-save-btn", true, "Saving…");
        try {
          const res = await api("/admin/api/settings/save", {
            method: "POST",
            body: {
              userId: selectedSettingsUserId,
              commandPrefix: $("us-prefix").value,
              aiSelectionMode: $("us-ai-mode") ? $("us-ai-mode").value : "auto",
              aiModel: $("us-model").value.trim() || null,
              aiImageModel: $("us-image-model") ? ($("us-image-model").value.trim() || null) : null,
              aiAudioModel: $("us-audio-model") ? ($("us-audio-model").value.trim() || null) : null,
              aiVideoModel: $("us-video-model") ? ($("us-video-model").value.trim() || null) : null,
              language: $("us-lang").value.trim() || "auto",
              responseStyle: $("us-style").value,
              flirtLevel: $("us-flirt").value,
              maxWarnings: Number($("us-maxwarn").value) || 3,
              aiEnabled: $("us-ai").checked,
              autoReplyEnabled: $("us-autoreply").checked,
              antiDeleteEnabled: $("us-antidelete") ? $("us-antidelete").checked : true,
              viewOnceEnabled: $("us-viewonce") ? $("us-viewonce").checked : true,
              viewOnceAutoSave: $("us-viewonce-auto") ? $("us-viewonce-auto").checked : true,
              memoryEnabled: $("us-memory").checked,
              statusViewerEnabled: $("us-status").checked,
              groupManagementEnabled: $("us-group").checked,
              welcomeEnabled: $("us-welcome").checked,
              goodbyeEnabled: $("us-goodbye").checked,
              antiLinkEnabled: $("us-antilink").checked,
              antiSpamEnabled: $("us-antispam").checked,
              mediaToolsEnabled: $("us-media").checked,
              schedulingEnabled: $("us-schedule").checked,
              utilitiesEnabled: $("us-util").checked,
              welcomeMessage: $("us-welcome-msg").value.trim() || null,
              goodbyeMessage: $("us-goodbye-msg").value.trim() || null
            }
          });
          if (res.settings) applyUserSettingsToForm(res.settings, res.aiSummary || null);
          notice("user-settings-notice", "User settings saved.", false);
          showToast("Saved user settings", false);
        } catch (err) {
          notice("user-settings-notice", err.message || "Could not save user settings.", true);
        } finally {
          setButtonLoading("us-save-btn", false, null, "Save User Settings");
        }
      });
    }

    if ($("refresh-platform-btn")) {
      $("refresh-platform-btn").addEventListener("click", () => runFullRefresh($("refresh-platform-btn")));
    }

    function syncBehaviorSwitchBadges() {
      const typingOn = Boolean(!$("beh-human-typing") || $("beh-human-typing").checked);
      if ($("beh-typing-badge")) {
        $("beh-typing-badge").textContent = typingOn ? "ON" : "OFF";
        $("beh-typing-badge").className = "switch-state" + (typingOn ? " on" : "");
      }
      const liveOn = Boolean(!$("beh-live-typing") || $("beh-live-typing").checked);
      if ($("beh-live-typing-badge")) {
        $("beh-live-typing-badge").textContent = liveOn ? "ON" : "OFF";
        $("beh-live-typing-badge").className = "switch-state" + (liveOn ? " on" : "");
      }
    }

    function applyBehaviorToForm(cfg) {
      if (!cfg) return;
      behaviorConfig = cfg;
      if ($("beh-human-typing")) {
        $("beh-human-typing").checked = cfg.humanTypingSimulation !== false;
      }
      if ($("beh-live-typing")) {
        $("beh-live-typing").checked = cfg.liveTypingStream !== false;
      }
      $("beh-empathy").value = cfg.empathyLevel || "high";
      $("beh-gender").value = cfg.personaGender || "neutral";
      $("beh-custom-gender").value = cfg.personaCustomGender || "";
      $("beh-custom-gender-wrap").classList.toggle("hidden", $("beh-gender").value !== "custom");
      $("beh-age").value = cfg.personaAge ? String(cfg.personaAge) : "";
      $("beh-vibe").value = cfg.personaVibe || "warm_human";
      $("beh-vibe-note").value = cfg.customVibeNote || "";
      $("beh-flirt-level").value = cfg.flirtLevel || "off";
      $("beh-memory-on").checked = cfg.memoryLearningEnabled !== false;
      $("beh-emotion-on").checked = cfg.emotionTrackingEnabled !== false;
      $("beh-masked-on").checked = cfg.maskedEmotionDetection !== false;
      $("beh-checkin-on").checked = cfg.emotionalCheckInEnabled !== false;
      $("beh-flirt-on").checked = Boolean(cfg.flirtEnabled);
      $("beh-reminders-on").checked = cfg.remindersEnabled !== false;
      syncBehaviorSwitchBadges();
      if ($("behavior-meta")) {
        const flirtTxt = cfg.flirtEnabled && cfg.flirtLevel !== "off" ? ("Flirt: " + cfg.flirtLevel) : "Flirt off";
        const typingTxt = cfg.liveTypingStream !== false ? "Live word typing: ON" : (cfg.humanTypingSimulation !== false ? "0.5s typing: ON" : "Typing sim: OFF");
        $("behavior-meta").textContent = "Always Reply: ON · " + typingTxt + " · " + flirtTxt;
      }
    }

    function renderContactsTable() {
      const tbody = $("contacts-tbody");
      const countEl = $("contacts-count-meta");
      if (!tbody) return;
      const query = ($("contacts-search") ? $("contacts-search").value : "").trim().toLowerCase();
      const filtered = contactProfiles.filter((c) => {
        if (contactMoodFilter === "masked" && !c.maskedEmotionDetected && c.dayMood !== "masked_pain") return false;
        if (contactMoodFilter === "rough" && c.dayMood !== "rough" && c.dayMood !== "stressed" && c.dayMood !== "masked_pain") return false;
        if (contactMoodFilter === "good" && c.dayMood !== "good" && c.dayMood !== "great") return false;
        if (!query) return true;
        const hay = [
          c.displayName || "",
          c.remoteJid || "",
          c.dayMood || "",
          c.emotionalState || "",
          (c.likes || []).join(" "),
          (c.facts || []).join(" "),
          c.adminNotes || ""
        ].join(" ").toLowerCase();
        return hay.includes(query);
      });

      if (countEl) countEl.textContent = filtered.length + " of " + contactProfiles.length + " contacts";
      tbody.replaceChildren();
      if (!filtered.length) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 5;
        td.style.textAlign = "center";
        td.style.padding = "24px 16px";
        td.style.color = "var(--text-muted)";
        td.textContent = contactProfiles.length
          ? "No contacts match the active mood filter."
          : "No learned contact profiles yet. As WhatsApp users chat, likes, facts, and day mood predictions appear here.";
        tr.append(td);
        tbody.append(tr);
        return;
      }

      for (const c of filtered) {
        const tr = document.createElement("tr");

        const tdWho = document.createElement("td");
        const nameEl = document.createElement("div");
        nameEl.style.fontWeight = "650";
        nameEl.style.color = "var(--text)";
        nameEl.textContent = c.displayName || c.remoteJid.split("@")[0];
        const jidEl = document.createElement("div");
        jidEl.className = "mono";
        jidEl.style.fontSize = "11.5px";
        jidEl.style.color = "var(--text-muted)";
        jidEl.textContent = c.remoteJid.split("@")[0] + " · " + (c.interactionsCount || 0) + " msgs";
        tdWho.append(nameEl, jidEl);

        const tdMood = document.createElement("td");
        const moodLine = document.createElement("div");
        const isPain = c.maskedEmotionDetected || c.dayMood === "masked_pain" || c.dayMood === "rough";
        const isWarn = c.dayMood === "stressed";
        moodLine.className = isPain ? "state-err" : isWarn ? "state-warn" : (c.dayMood === "good" || c.dayMood === "great") ? "state-ok" : "state-muted";
        moodLine.textContent = String(c.dayMood || "neutral").replaceAll("_", " ").toUpperCase() + " (" + c.moodConfidence + "%)";
        const stateEl = document.createElement("div");
        stateEl.style.fontSize = "12px";
        stateEl.style.color = "var(--text-muted)";
        stateEl.textContent = c.maskedEmotionNote || c.emotionalState || "Steady";
        tdMood.append(moodLine, stateEl);

        const tdMem = document.createElement("td");
        const memParts = [];
        if (c.likes && c.likes.length) memParts.push("Likes: " + c.likes.slice(0, 4).join(", "));
        if (c.dislikes && c.dislikes.length) memParts.push("Dislikes: " + c.dislikes.slice(0, 3).join(", "));
        if (c.facts && c.facts.length) memParts.push("Facts: " + c.facts.slice(0, 2).join("; "));
        if (c.personalityNotes) memParts.push("Read: " + c.personalityNotes);
        const memEl = document.createElement("div");
        memEl.style.fontSize = "12.5px";
        memEl.style.maxWidth = "320px";
        memEl.textContent = memParts.length ? memParts.join(" · ") : "Learning from next messages…";
        tdMem.append(memEl);

        const tdOverride = document.createElement("td");
        const ovLine = document.createElement("div");
        ovLine.style.fontSize = "12.5px";
        ovLine.textContent = c.flirtOverride ? ("Flirt: " + c.flirtOverride) : "Global default";
        tdOverride.append(ovLine);
        if (c.adminNotes) {
          const noteEl = document.createElement("div");
          noteEl.style.fontSize = "11.5px";
          noteEl.style.color = "var(--text-muted)";
          noteEl.textContent = c.adminNotes.slice(0, 65);
          tdOverride.append(noteEl);
        }

        const tdAct = document.createElement("td");
        tdAct.className = "td-right";
        const actions = document.createElement("div");
        actions.className = "row-actions";

        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "btn-sm";
        editBtn.textContent = "Edit";
        editBtn.addEventListener("click", () => {
          editingContactId = c.id;
          $("contact-edit-title").textContent = "Edit Memory · " + (c.displayName || c.remoteJid.split("@")[0]);
          $("ce-name").value = c.displayName || "";
          $("ce-flirt").value = c.flirtOverride || "";
          $("ce-likes").value = (c.likes || []).join(", ");
          $("ce-dislikes").value = (c.dislikes || []).join(", ");
          $("ce-notes").value = c.adminNotes || "";
          $("contact-edit-box").classList.remove("hidden");
          $("ce-name").focus();
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "btn-sm btn-ghost";
        delBtn.textContent = "Forget";
        delBtn.addEventListener("click", async () => {
          setButtonLoading(delBtn, true, "Wiping…");
          try {
            await api("/admin/api/contacts/delete", { method: "POST", body: { id: c.id } });
            showToast("Erased saved memory for " + (c.displayName || c.remoteJid.split("@")[0]), false);
            if (editingContactId === c.id) $("contact-edit-box").classList.add("hidden");
            await loadBehaviorAndContacts();
          } catch (err) {
            showToast(err.message || "Could not erase contact memory.", true);
          } finally {
            setButtonLoading(delBtn, false, null, "Forget");
          }
        });

        actions.append(editBtn, delBtn);
        tdAct.append(actions);
        tr.append(tdWho, tdMood, tdMem, tdOverride, tdAct);
        tbody.append(tr);
      }
    }

    function renderRemindersList() {
      const list = $("reminders-list");
      const countEl = $("reminders-count-meta");
      if (!list) return;
      const pending = scheduledReminders.filter((r) => r.status === "pending").length;
      if (countEl) countEl.textContent = pending + " pending · " + scheduledReminders.length + " recent";
      list.replaceChildren();
      if (!scheduledReminders.length) {
        const empty = document.createElement("div");
        empty.style.padding = "18px 16px";
        empty.style.color = "var(--text-muted)";
        empty.style.textAlign = "center";
        empty.textContent = "No WhatsApp reminders scheduled yet. Users can type !remind 30m check oven.";
        list.append(empty);
        return;
      }
      for (const r of scheduledReminders) {
        const row = document.createElement("div");
        row.className = "log-row" + (r.status === "failed" ? " err" : "");
        const main = document.createElement("div");
        main.className = "log-main";
        const head = document.createElement("div");
        head.className = "log-head";
        const tag = document.createElement("span");
        tag.className = "log-cat";
        tag.textContent = String(r.status || "pending").toUpperCase();
        const title = document.createElement("span");
        title.textContent = r.reminderText;
        head.append(tag, title);
        const det = document.createElement("div");
        det.className = "log-detail tabular";
        det.textContent = r.remoteJid.split("@")[0] + " · due " + new Date(r.triggerAt).toLocaleString();
        main.append(head, det);
        row.append(main);
        list.append(row);
      }
    }

    function renderMemoryPdfsTable() {
      const tbody = $("memory-pdfs-tbody");
      const meta = $("memory-pdfs-meta");
      if (!tbody) return;
      if (meta) {
        meta.textContent = memoryPdfs.length + " PDF(s) saved" + (memoryWorkerBusy ? " · Worker busy" : " · Idle auto-save ready");
      }
      tbody.replaceChildren();
      if (!memoryPdfs.length) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 5;
        td.style.textAlign = "center";
        td.style.padding = "20px";
        td.style.color = "var(--text-muted)";
        td.textContent = "No AI memory PDFs consolidated yet. Click Consolidate Memory PDFs Now or wait for idle sync.";
        tr.append(td);
        tbody.append(tr);
        return;
      }
      for (const pdf of memoryPdfs) {
        const tr = document.createElement("tr");
        const tdWho = document.createElement("td");
        const titleEl = document.createElement("div");
        titleEl.style.fontWeight = "600";
        titleEl.textContent = pdf.contactName || pdf.title || "Contact";
        const subEl = document.createElement("div");
        subEl.style.fontSize = "11.5px";
        subEl.style.color = "var(--text-muted)";
        subEl.textContent = String(pdf.remoteJid || "").split("@")[0];
        tdWho.append(titleEl, subEl);

        const tdFacts = document.createElement("td");
        tdFacts.textContent = String(pdf.factsCount || 0) + " facts";

        const tdSize = document.createElement("td");
        const kb = Math.max(1, Math.round(Number(pdf.byteSize || 0) / 1024));
        tdSize.textContent = kb + " KB";

        const tdWhen = document.createElement("td");
        tdWhen.style.fontSize = "12px";
        tdWhen.style.color = "var(--text-muted)";
        tdWhen.textContent = pdf.lastConsolidatedAt ? new Date(pdf.lastConsolidatedAt).toLocaleString() : "Just now";

        const tdAct = document.createElement("td");
        tdAct.className = "td-right";
        const dlLink = document.createElement("a");
        dlLink.className = "btn-sm";
        dlLink.href = "/admin/api/memory/pdf?id=" + encodeURIComponent(pdf.id);
        dlLink.textContent = "Download PDF";
        tdAct.append(dlLink);

        tr.append(tdWho, tdFacts, tdSize, tdWhen, tdAct);
        tbody.append(tr);
      }
    }

    async function loadBehaviorAndContacts() {
      if (navigator.onLine === false) return;
      try {
        const data = await api("/admin/api/behavior");
        if (data.config) applyBehaviorToForm(data.config);
        contactProfiles = Array.isArray(data.contacts) ? data.contacts : [];
        memoryPdfs = Array.isArray(data.memoryPdfs) ? data.memoryPdfs : [];
        memoryWorkerBusy = Boolean(data.workerBusy);
        scheduledReminders = Array.isArray(data.reminders) ? data.reminders : [];
        renderContactsTable();
        renderMemoryPdfsTable();
        renderRemindersList();
      } catch {}
    }

    if ($("consolidate-memory-pdfs-btn")) {
      $("consolidate-memory-pdfs-btn").addEventListener("click", async function () {
        setButtonLoading(this, true, "Saving PDFs…");
        try {
          const res = await api("/admin/api/memory/consolidate", {
            method: "POST",
            body: { force: true }
          });
          memoryPdfs = Array.isArray(res.pdfs) ? res.pdfs : memoryPdfs;
          memoryWorkerBusy = Boolean(res.workerBusy);
          renderMemoryPdfsTable();
          showToast(
            "Memory PDFs synced: " + (res.updated || 0) + " updated, " + (res.skippedUnchanged || 0) + " already up to date.",
            false
          );
        } catch (err) {
          showToast(err.message || "Could not consolidate memory PDFs.", true);
        } finally {
          setButtonLoading(this, false, null, "Consolidate Memory PDFs Now");
        }
      });
    }

    if ($("beh-human-typing")) {
      $("beh-human-typing").addEventListener("change", syncBehaviorSwitchBadges);
    }
    if ($("beh-live-typing")) {
      $("beh-live-typing").addEventListener("change", syncBehaviorSwitchBadges);
    }
    if ($("beh-gender")) {
      $("beh-gender").addEventListener("change", () => {
        $("beh-custom-gender-wrap").classList.toggle("hidden", $("beh-gender").value !== "custom");
      });
    }
    if ($("refresh-behavior-btn")) {
      $("refresh-behavior-btn").addEventListener("click", async () => {
        setButtonLoading("refresh-behavior-btn", true, "Refreshing…");
        try {
          await loadBehaviorAndContacts();
          showToast("Refreshed personality settings & contact list", false);
        } finally {
          setButtonLoading("refresh-behavior-btn", false, null, "Refresh List");
        }
      });
    }
    if ($("behavior-form")) {
      $("behavior-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        clearNotice("behavior-notice");
        const rawAge = $("beh-age").value.trim();
        const parsedAge = rawAge === "" ? null : Number(rawAge);
        if (parsedAge !== null && (!Number.isInteger(parsedAge) || parsedAge < 18 || parsedAge > 99)) {
          notice("behavior-notice", "Bot age must be blank or between 18 and 99.", true);
          return;
        }
        setButtonLoading("save-behavior-btn", true, "Saving…");
        try {
          const res = await api("/admin/api/behavior/save", {
            method: "POST",
            body: {
              replyMode: "always_reply",
              pauseOnOwnerTakeover: false,
              manualTakeoverPauseMinutes: 0,
              humanTypingSimulation: Boolean(!$("beh-human-typing") || $("beh-human-typing").checked),
              liveTypingStream: Boolean(!$("beh-live-typing") || $("beh-live-typing").checked),
              smartSilenceInGroupsOnly: true,
              memoryLearningEnabled: $("beh-memory-on").checked,
              emotionTrackingEnabled: $("beh-emotion-on").checked,
              maskedEmotionDetection: $("beh-masked-on").checked,
              emotionalCheckInEnabled: $("beh-checkin-on").checked,
              empathyLevel: $("beh-empathy").value,
              flirtEnabled: $("beh-flirt-on").checked,
              flirtLevel: $("beh-flirt-level").value,
              personaGender: $("beh-gender").value,
              personaCustomGender: $("beh-custom-gender").value.trim(),
              personaAge: parsedAge,
              personaVibe: $("beh-vibe").value,
              customVibeNote: $("beh-vibe-note").value.trim(),
              remindersEnabled: $("beh-reminders-on").checked,
            }
          });
          if (res.config) applyBehaviorToForm(res.config);
          notice("behavior-notice", "Personality, typing, and emotion settings saved.", false);
          showToast("Saved bot personality settings", false);
        } catch (err) {
          notice("behavior-notice", err.message || "Could not save personality settings.", true);
        } finally {
          setButtonLoading("save-behavior-btn", false, null, "Save Personality Settings");
        }
      });
    }
    document.querySelectorAll("[data-contact-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        contactMoodFilter = btn.getAttribute("data-contact-filter") || "all";
        document.querySelectorAll("[data-contact-filter]").forEach((b) => b.classList.toggle("active", b === btn));
        renderContactsTable();
      });
    });
    if ($("contacts-search")) $("contacts-search").addEventListener("input", renderContactsTable);
    if ($("contact-edit-cancel")) {
      $("contact-edit-cancel").addEventListener("click", () => {
        editingContactId = null;
        $("contact-edit-box").classList.add("hidden");
      });
    }
    if ($("contact-edit-form")) {
      $("contact-edit-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        if (!editingContactId) return;
        setButtonLoading("ce-save-btn", true, "Saving…");
        try {
          const splitList = (val) => String(val || "").split(",").map((s) => s.trim()).filter(Boolean);
          await api("/admin/api/contacts/update", {
            method: "POST",
            body: {
              id: editingContactId,
              displayName: $("ce-name").value.trim(),
              flirtOverride: $("ce-flirt").value || null,
              likes: splitList($("ce-likes").value),
              dislikes: splitList($("ce-dislikes").value),
              adminNotes: $("ce-notes").value.trim(),
            }
          });
          $("contact-edit-box").classList.add("hidden");
          editingContactId = null;
          showToast("Saved contact profile overrides", false);
          await loadBehaviorAndContacts();
        } catch (err) {
          showToast(err.message || "Could not save contact override.", true);
        } finally {
          setButtonLoading("ce-save-btn", false, null, "Save Contact Override");
        }
      });
    }

    $("refresh").addEventListener("click", () => runFullRefresh($("refresh")));
    if ($("fleet-refresh-btn")) $("fleet-refresh-btn").addEventListener("click", () => runFullRefresh($("fleet-refresh-btn")));

    $("ping-all-bots-btn").addEventListener("click", async () => {
      if (navigator.onLine === false) {
        showToast("You are offline. Reconnect to ping connected bots.", true);
        return;
      }
      setButtonLoading("ping-all-bots-btn", true, "Checking bots…");
      try {
        const res = await api("/admin/api/whatsapp/ping-all", { method: "POST", body: {} });
        showToast("Bot check done: " + (res.alive || 0) + " online, " + (res.recovered || 0) + " reconnected", false);
        await Promise.allSettled([refreshHealth(), refreshOverview(), refreshLogs()]);
      } catch (err) {
        showToast(err.message || "Bot check failed.", true);
      } finally {
        setButtonLoading("ping-all-bots-btn", false, null, "Check All Bots");
      }
    });

    $("refresh-logs-btn").addEventListener("click", async () => {
      setButtonLoading("refresh-logs-btn", true, "Refreshing…");
      try {
        await refreshLogs();
      } finally {
        setButtonLoading("refresh-logs-btn", false, null, "Refresh");
      }
    });

    $("clear-logs-btn").addEventListener("click", async () => {
      if (navigator.onLine === false) return;
      setButtonLoading("clear-logs-btn", true, "Clearing…");
      try {
        await api("/admin/api/logs/clear", { method: "POST", body: {} });
        await refreshLogs();
        showToast("Cleared recent activity log buffer", false);
      } finally {
        setButtonLoading("clear-logs-btn", false, null, "Clear");
      }
    });

    $("copy").addEventListener("click", async function () {
      try {
        await navigator.clipboard.writeText(workerUrl);
        this.textContent = "Copied!";
        showToast("Copied server address", false);
        setTimeout(() => { this.textContent = "Copy Server Address"; }, 1600);
      } catch {
        showToast("Clipboard unavailable on this browser", true);
      }
    });

    if ($("copy-pairing-code")) {
      $("copy-pairing-code").addEventListener("click", async function () {
        const code = pairingRawCode || $("pairing-code").textContent.replace(/[^A-Za-z0-9]/g, "").trim();
        if (!code) return;
        try {
          await navigator.clipboard.writeText(code);
          this.textContent = "Copied Code";
          showToast("Pairing code copied (" + code + ")", false);
          setTimeout(() => { this.textContent = "Copy Pairing Code"; }, 1600);
        } catch {
          showToast("Tap and hold the code to copy", true);
        }
      });
    }

    $("logout").addEventListener("click", async function () {
      setButtonLoading(this, true, "Signing out…");
      await clearAuthShellCache();
      try {
        localStorage.removeItem(SNAPSHOT_KEY);
        localStorage.removeItem(QUEUE_KEY);
        inMemoryPendingKeys.clear();
      } catch {}
      try { await api("/admin/api/logout", { method: "POST" }); } catch {}
      try {
        sessionStorage.removeItem("ub_admin_token");
        sessionStorage.removeItem("ub_admin_device");
      } catch {}
      window.location.replace("/login");
    });

    $("connect-form").addEventListener("submit", async function (event) {
      event.preventDefault();
      clearNotice("wa-notice");
      if (navigator.onLine === false) {
        notice("wa-notice", "You are offline. Reconnect to start a new WhatsApp pairing.", true);
        return;
      }
      if (currentConnection && currentConnection.hasSavedSession) {
        notice("wa-notice", "A saved session exists. Reconnect it, or unlink it before linking a new device.", true);
        return;
      }
      setButtonLoading("connect-button", true, "Generating code…");
      $("pairing-code-wrap").classList.remove("visible");
      $("qr-box").classList.remove("visible");
      try {
        const data = await api("/admin/api/whatsapp/connect", {
          method: "POST",
          timeoutMs: 28000,
          body: { phoneNumber: $("wa-phone").value.trim(), method: $("wa-method").value },
        });
        if (data.pairingCode) {
          pairingRawCode = String(data.pairingCode).replace(/[^A-Za-z0-9]/g, "");
          $("pairing-code").textContent = formatPairingCodeDisplay(data.pairingCode);
          $("pairing-code-wrap").classList.add("visible");
          notice("wa-notice", "Pairing code ready! Open WhatsApp → Linked devices → Link with phone number and enter the code above.", false);
        } else if (data.qrDataUrl) {
          $("qr-image").src = data.qrDataUrl;
          $("qr-box").classList.add("visible");
          notice("wa-notice", "QR code ready! Scan it from WhatsApp → Linked devices → Link a device.", false);
        } else {
          notice("wa-notice", "Waiting for WhatsApp handshake… Keep this page open for a few seconds or retry.", true);
        }
        startPairingFastPoll();
        await Promise.allSettled([refreshWhatsApp(), refreshOverview()]);
      } catch (error) {
        notice("wa-notice", error.message || "WhatsApp pairing could not start.", true);
      } finally {
        const hasSaved = Boolean(currentConnection && currentConnection.hasSavedSession);
        setButtonLoading("connect-button", false, null, hasSaved ? "Unlink Before Linking" : "Link WhatsApp");
        $("connect-button").disabled = hasSaved;
      }
    });

    $("reconnect-button").addEventListener("click", async function () {
      if (navigator.onLine === false) {
        notice("wa-notice", "You are offline. Reconnect to resume the saved session.", true);
        return;
      }
      setButtonLoading(this, true, "Reconnecting…");
      try {
        await api("/admin/api/whatsapp/reconnect", {
          method: "POST",
          body: { phoneNumber: $("wa-phone").value.trim() },
        });
        notice("wa-notice", "Reconnect requested. Resuming saved credentials in Neon.", false);
        await Promise.allSettled([refreshWhatsApp(), refreshOverview()]);
      } catch (error) {
        notice("wa-notice", error.message || "Reconnect could not start.", true);
      } finally {
        setButtonLoading(this, false, null, "Reconnect WhatsApp");
      }
    });

    $("disconnect-button").addEventListener("click", () => {
      $("disconnect-confirm").classList.remove("hidden");
      if (disconnectResetTimer) clearTimeout(disconnectResetTimer);
      disconnectResetTimer = setTimeout(resetDisconnectConfirm, 8000);
    });
    $("cancel-disconnect-btn").addEventListener("click", resetDisconnectConfirm);
    $("confirm-disconnect-btn").addEventListener("click", async function () {
      if (navigator.onLine === false) {
        notice("wa-notice", "You are offline. Reconnect to clear saved credentials.", true);
        resetDisconnectConfirm();
        return;
      }
      setButtonLoading(this, true, "Unlinking…");
      try {
        await api("/admin/api/whatsapp/disconnect", {
          method: "POST",
          body: { phoneNumber: $("wa-phone").value.trim() },
        });
        currentConnection = null;
        resetDisconnectConfirm();
        notice("wa-notice", "WhatsApp disconnected and credentials wiped from Neon.", false);
        await Promise.allSettled([refreshWhatsApp(), refreshOverview()]);
      } catch (error) {
        notice("wa-notice", error.message || "Disconnect could not be completed.", true);
      } finally {
        setButtonLoading(this, false, null, "Confirm Unlink");
      }
    });

    function bindSecretVisibility(buttonId, inputId) {
      const btn = $(buttonId);
      const input = $(inputId);
      if (!btn || !input) return;
      btn.addEventListener("click", () => {
        const isText = input.type === "text";
        input.type = isText ? "password" : "text";
        btn.textContent = isText ? "Show" : "Hide";
        btn.setAttribute("aria-pressed", isText ? "false" : "true");
      });
    }
    bindSecretVisibility("toggle-provider-key", "provider-key");
    bindSecretVisibility("toggle-bulk-key", "bulk-api-key");

    function populateFastModelPickers() {
      const quickPick = $("openrouter-quick-pick");
      if (quickPick) {
        const prev = quickPick.value;
        quickPick.replaceChildren();
        const def = document.createElement("option");
        def.value = "";
        def.textContent = "Pick from " + OPENROUTER_STARTER_MODELS.length + " fast OpenRouter models…";
        quickPick.append(def);

        const freeGrp = document.createElement("optgroup");
        freeGrp.label = "Free / Zero-Credit Fast Models (Works Even at $0 Credits)";
        const fastGrp = document.createElement("optgroup");
        fastGrp.label = "Ultra-Fast Standard OpenRouter Models";

        for (const item of OPENROUTER_STARTER_MODELS) {
          const opt = document.createElement("option");
          opt.value = item.model;
          opt.textContent = item.name + " · " + item.model + " (" + (item.speedTag || item.tier || "Fast") + ")";
          if (item.tier === "free" || String(item.model).endsWith(":free") || item.model === "openrouter/free") {
            freeGrp.append(opt);
          } else {
            fastGrp.append(opt);
          }
        }
        if (freeGrp.children.length) quickPick.append(freeGrp);
        if (fastGrp.children.length) quickPick.append(fastGrp);
        if (prev) quickPick.value = prev;
      }

      const usSelect = $("us-model-select");
      if (usSelect) {
        const currentModel = $("us-model") ? $("us-model").value.trim() : "";
        usSelect.replaceChildren();
        const autoOpt = document.createElement("option");
        autoOpt.value = "";
        autoOpt.textContent = "Auto Pool (Failover + :free Zero-Credit Backup)";
        usSelect.append(autoOpt);

        const seenModels = new Set([""]);
        if (Array.isArray(providers) && providers.length) {
          const savedGrp = document.createElement("optgroup");
          savedGrp.label = "Saved AI Workers";
          for (const p of providers) {
            if (!p.defaultModel || seenModels.has(p.defaultModel)) continue;
            seenModels.add(p.defaultModel);
            const opt = document.createElement("option");
            opt.value = p.defaultModel;
            opt.textContent = p.name + " · " + p.defaultModel;
            savedGrp.append(opt);
          }
          if (savedGrp.children.length) usSelect.append(savedGrp);
        }

        const freeGrp2 = document.createElement("optgroup");
        freeGrp2.label = "Free / $0 Credit Fast OpenRouter Models";
        const fastGrp2 = document.createElement("optgroup");
        fastGrp2.label = "Fast OpenRouter Models (Uses Existing Key)";
        for (const item of OPENROUTER_STARTER_MODELS) {
          if (seenModels.has(item.model)) continue;
          seenModels.add(item.model);
          const opt = document.createElement("option");
          opt.value = item.model;
          opt.textContent = item.name + " (" + item.speedTag + ")";
          if (item.tier === "free" || String(item.model).endsWith(":free") || item.model === "openrouter/free") {
            freeGrp2.append(opt);
          } else {
            fastGrp2.append(opt);
          }
        }
        if (freeGrp2.children.length) usSelect.append(freeGrp2);
        if (fastGrp2.children.length) usSelect.append(fastGrp2);
        if (currentModel && seenModels.has(currentModel)) usSelect.value = currentModel;
      }

      const populateModalitySelect = (el, modality, autoLabel, activeVal) => {
        if (!el) return;
        el.replaceChildren();
        const autoOpt = document.createElement("option");
        autoOpt.value = "";
        autoOpt.textContent = autoLabel;
        el.append(autoOpt);

        const freeGrp = document.createElement("optgroup");
        freeGrp.label = "Free ($0 Credit) " + modality.toUpperCase() + " Models";
        const fastGrp = document.createElement("optgroup");
        fastGrp.label = "Fast OpenRouter " + modality.toUpperCase() + " Models";

        for (const item of OPENROUTER_STARTER_MODELS) {
          const mods = Array.isArray(item.modalities) ? item.modalities : ["text"];
          if (!mods.includes(modality)) continue;
          const opt = document.createElement("option");
          opt.value = item.model;
          opt.textContent = item.name + " (" + item.speedTag + ")";
          if (item.tier === "free" || String(item.model).endsWith(":free") || item.model === "openrouter/free") {
            freeGrp.append(opt);
          } else {
            fastGrp.append(opt);
          }
        }
        if (freeGrp.children.length) el.append(freeGrp);
        if (fastGrp.children.length) el.append(fastGrp);
        const cleanActive = activeVal && activeVal !== "auto" ? activeVal : "";
        if (cleanActive) {
          const hasOpt = Array.from(el.options).some((o) => o.value === cleanActive);
          if (!hasOpt) {
            const customOpt = document.createElement("option");
            customOpt.value = cleanActive;
            customOpt.textContent = "Custom: " + cleanActive;
            el.append(customOpt);
          }
          el.value = cleanActive;
        } else {
          el.value = "";
        }
      };

      populateModalitySelect($("active-model-text"), "text", "Auto Free Router (24+ :free models + failover)", activeModalityModelsState.text);
      populateModalitySelect($("active-model-image"), "image", "Auto Free Vision Pool (:free VL models)", activeModalityModelsState.image);
      populateModalitySelect($("active-model-audio"), "audio", "Auto Free Audio Pool (:free audio models)", activeModalityModelsState.audio);
      populateModalitySelect($("active-model-video"), "video", "Auto Free Video Pool (:free video/frame models)", activeModalityModelsState.video);

      populateModalitySelect($("us-image-model"), "image", "Auto Free Vision Pool (:free)", $("us-image-model") ? $("us-image-model").value : "");
      populateModalitySelect($("us-audio-model"), "audio", "Auto Free Audio Pool (:free)", $("us-audio-model") ? $("us-audio-model").value : "");
      populateModalitySelect($("us-video-model"), "video", "Auto Free Video Pool (:free)", $("us-video-model") ? $("us-video-model").value : "");

      const badge = $("modality-router-badge");
      if (badge) {
        const pinnedCount = ["text", "image", "audio", "video"].filter((k) => activeModalityModelsState[k] && activeModalityModelsState[k] !== "auto").length;
        badge.textContent = pinnedCount ? (pinnedCount + " manual · " + (4 - pinnedCount) + " auto free") : "All Auto Free";
      }
    }

    if ($("us-model-select")) {
      $("us-model-select").addEventListener("change", function () {
        if ($("us-model")) $("us-model").value = this.value;
      });
    }
    if ($("us-model")) {
      $("us-model").addEventListener("input", function () {
        if (!$("us-model-select")) return;
        const val = this.value.trim();
        const exists = Array.from($("us-model-select").options).some((o) => o.value === val);
        $("us-model-select").value = exists ? val : "";
      });
    }

    function renderBulkPresets() {
      const container = $("bulk-presets");
      if (!container) return;
      container.replaceChildren();
      for (const preset of OPENROUTER_STARTER_MODELS) {
        const label = document.createElement("label");
        label.className = "bulk-chip";
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.value = preset.model;
        cb.setAttribute("data-bulk-name", preset.name);
        cb.setAttribute("data-bulk-tier", preset.tier || "fast");
        const span = document.createElement("span");
        const modTag = Array.isArray(preset.modalities) ? " [" + preset.modalities.join("/") + "]" : "";
        span.textContent = preset.name + " (" + (preset.speedTag || preset.tier || "Fast") + modTag + ") · " + preset.model;
        label.append(cb, span);
        container.append(label);
      }
      const freeCount = OPENROUTER_STARTER_MODELS.filter((m) => m.tier === "free" || String(m.model).endsWith(":free") || m.model === "openrouter/free").length;
      if ($("bulk-select-free")) $("bulk-select-free").textContent = "Select " + freeCount + " Free ($0 Credit) Models";
      if ($("bulk-select-all")) $("bulk-select-all").textContent = "Select All " + OPENROUTER_STARTER_MODELS.length + " Models";
    }
    renderBulkPresets();
    populateFastModelPickers();

    if ($("bulk-select-free")) {
      $("bulk-select-free").addEventListener("click", () => {
        document.querySelectorAll("#bulk-presets input[type='checkbox']").forEach((cb) => {
          cb.checked = cb.getAttribute("data-bulk-tier") === "free" || cb.value.endsWith(":free") || cb.value === "openrouter/free";
        });
      });
    }
    $("bulk-select-all").addEventListener("click", () => {
      document.querySelectorAll("#bulk-presets input[type='checkbox']").forEach((cb) => {
        cb.checked = true;
      });
    });
    $("bulk-clear-all").addEventListener("click", () => {
      document.querySelectorAll("#bulk-presets input[type='checkbox']").forEach((cb) => {
        cb.checked = false;
      });
    });

    async function runSyncCapableOpenRouter(btnEl, defaultLabel, noticeId) {
      clearNotice(noticeId);
      if (navigator.onLine === false) {
        notice(noticeId, "You are offline. Reconnect to sync OpenRouter models.", true);
        return;
      }
      const typedKey = $("provider-key") ? $("provider-key").value.trim() : "";
      setButtonLoading(btnEl, true, "Syncing models…");
      try {
        const data = await api("/admin/api/providers/sync-capable", {
          method: "POST",
          body: { apiKey: typedKey || "", preferFreeFirst: true }
        });
        const msg = data.usedKeySource
          ? ("Synced " + data.totalOpenRouter + " OpenRouter workers (" + data.createdCount + " added, " + data.backfilledCount + " keys linked from " + data.usedKeySource + ").")
          : "No OpenRouter API key saved yet — paste one OpenRouter key in the form below and save first.";
        notice(noticeId, msg, !data.usedKeySource);
        showToast(data.usedKeySource ? ("Synced " + data.totalOpenRouter + " OpenRouter models") : "Paste an OpenRouter key first", !data.usedKeySource);
        await Promise.allSettled([loadProviders(editingProviderId), refreshOverview()]);
      } catch (error) {
        notice(noticeId, error.message || "Could not sync capable OpenRouter models.", true);
      } finally {
        setButtonLoading(btnEl, false, null, defaultLabel);
      }
    }

    if ($("sync-capable-openrouter-btn")) {
      $("sync-capable-openrouter-btn").addEventListener("click", function () {
        void runSyncCapableOpenRouter(this, "⚡ Sync 40+ Capable OpenRouter Models", "modality-notice");
      });
    }

    if ($("apply-modality-models-btn")) {
      $("apply-modality-models-btn").addEventListener("click", async function () {
        clearNotice("modality-notice");
        if (navigator.onLine === false) {
          notice("modality-notice", "You are offline. Reconnect to save AI model choices.", true);
          return;
        }
        setButtonLoading(this, true, "Applying…");
        try {
          const data = await api("/admin/api/providers/select-model", {
            method: "POST",
            body: {
              applyAll: true,
              textModel: $("active-model-text") ? ($("active-model-text").value || null) : null,
              imageModel: $("active-model-image") ? ($("active-model-image").value || null) : null,
              audioModel: $("active-model-audio") ? ($("active-model-audio").value || null) : null,
              videoModel: $("active-model-video") ? ($("active-model-video").value || null) : null,
            }
          });
          if (data.activeModalityModels) activeModalityModelsState = data.activeModalityModels;
          populateFastModelPickers();
          notice("modality-notice", "Saved AI routing for Text, Photos, Voice Notes, and Videos across active users.", false);
          showToast("Saved modality AI preferences", false);
          await Promise.allSettled([loadProviders(editingProviderId), loadAiControlState(), selectedSettingsUserId ? loadUserSettings(selectedSettingsUserId) : Promise.resolve()]);
        } catch (error) {
          notice("modality-notice", error.message || "Could not save modality AI preferences.", true);
        } finally {
          setButtonLoading(this, false, null, "Apply Selected AIs");
        }
      });
    }

    if ($("reset-modality-models-btn")) {
      $("reset-modality-models-btn").addEventListener("click", async function () {
        clearNotice("modality-notice");
        setButtonLoading(this, true, "Resetting…");
        try {
          const data = await api("/admin/api/providers/select-model", {
            method: "POST",
            body: { applyAll: true, textModel: null, imageModel: null, audioModel: null, videoModel: null, singleModelLock: false }
          });
          if (data.activeModalityModels) activeModalityModelsState = data.activeModalityModels;
          populateFastModelPickers();
          notice("modality-notice", "Reset all inputs (Text, Photo, Voice, Video) to Auto Free OpenRouter Pool.", false);
          showToast("All AI inputs set to Auto Free Pool", false);
          await Promise.allSettled([loadProviders(editingProviderId), loadAiControlState(), selectedSettingsUserId ? loadUserSettings(selectedSettingsUserId) : Promise.resolve()]);
        } catch (error) {
          notice("modality-notice", error.message || "Could not reset AI preferences.", true);
        } finally {
          setButtonLoading(this, false, null, "Use Auto Free Pool");
        }
      });
    }

    if ($("quick-add-fast-openrouter")) {
      $("quick-add-fast-openrouter").addEventListener("click", function () {
        void runSyncCapableOpenRouter(this, "⚡ Sync All Free & Fast OpenRouter Models", "provider-notice");
      });
    }

    $("bulk-add-button").addEventListener("click", async function () {
      clearNotice("bulk-notice");
      if (navigator.onLine === false) {
        notice("bulk-notice", "You are offline. Reconnect to batch-add models to Neon.", true);
        return;
      }
      const items = [];
      document.querySelectorAll("#bulk-presets input[type='checkbox']:checked").forEach((cb) => {
        items.push({ name: cb.getAttribute("data-bulk-name") || "", defaultModel: cb.value });
      });

      const customLines = $("bulk-custom-models").value.split(/\\r?\\n/);
      for (const rawLine of customLines) {
        const line = rawLine.trim();
        if (!line) continue;
        if (line.includes("|")) {
          const parts = line.split("|");
          const customName = parts[0].trim();
          const modelId = parts.slice(1).join("|").trim();
          if (modelId) items.push({ name: customName, defaultModel: modelId });
        } else {
          items.push({ defaultModel: line });
        }
      }

      if (!items.length) {
        notice("bulk-notice", "Select at least 1 model checkbox or type model IDs above.", true);
        return;
      }
      if (items.length > 45) {
        notice("bulk-notice", "Add up to 45 models per batch (" + items.length + " selected).", true);
        return;
      }

      const batchType = $("bulk-type").value;
      const preset = PROVIDER_PRESETS[batchType] || PROVIDER_PRESETS.openrouter;
      const sharedKey = $("bulk-api-key").value;
      const reuseKey = $("bulk-reuse-key") ? $("bulk-reuse-key").checked : true;

      setButtonLoading(this, true, "Adding " + items.length + " models…");
      try {
        const data = await api("/admin/api/providers/bulk-save", {
          method: "POST",
          body: {
            providerType: batchType,
            baseUrl: preset.baseUrl,
            apiKey: sharedKey,
            reuseExistingKey: reuseKey,
            skipExisting: true,
            enabled: true,
            startPriority: nextPriority(),
            items
          }
        });
        $("bulk-custom-models").value = "";
        const msg = "Added " + data.createdCount + " AI worker(s)" +
          (data.skippedCount ? " (" + data.skippedCount + " already in pool)" : "") +
          (data.reusedExistingKeyFrom ? " · Reused key from " + data.reusedExistingKeyFrom : "") + ".";
        notice("bulk-notice", msg, false);
        showToast("Added " + data.createdCount + " models to AI pool", false);
        await Promise.allSettled([
          loadProviders(data.providers && data.providers[0] ? data.providers[0].id : editingProviderId),
          refreshOverview()
        ]);
      } catch (error) {
        notice("bulk-notice", error.message || "Batch add could not be completed.", true);
      } finally {
        setButtonLoading(this, false, null, "Add Selected Models to Pool");
      }
    });

    $("openrouter-quick-pick").addEventListener("change", function () {
      if (!this.value) return;
      $("provider-model").value = this.value;
      if ($("provider-type").value === "custom") {
        $("provider-type").value = "openrouter";
        $("provider-url").value = PROVIDER_PRESETS.openrouter.baseUrl;
      }
      if (!editingProviderId) {
        const shortModel = this.value.split("/").pop() || "OpenRouter";
        $("provider-name").value = nextUniqueProviderName(shortModel);
      }
      this.value = "";
      providerDraftDirty = true;
      scheduleAutosave();
    });

    $("test-provider-btn").addEventListener("click", () => {
      runSingleProviderTest(null, null, $("test-provider-btn"));
    });

    $("clear-provider-key-btn").addEventListener("click", async function () {
      if (!editingProviderId) return;
      clearNotice("provider-notice");
      if (navigator.onLine === false) {
        notice("provider-notice", "You are offline. Reconnect to clear a saved key.", true);
        return;
      }
      setButtonLoading(this, true, "Clearing…");
      try {
        const values = currentProviderFormValues();
        const data = await api("/admin/api/providers/save", {
          method: "POST",
          body: { ...values, apiKey: "", clearApiKey: true }
        });
        $("provider-key").value = "";
        notice("provider-notice", "API key cleared for '" + data.provider.name + "'.", false);
        await loadProviders(data.provider.id);
      } catch (error) {
        notice("provider-notice", error.message || "Could not clear API key.", true);
      } finally {
        setButtonLoading(this, false, null, "Clear Key");
      }
    });

    $("delete-provider-btn").addEventListener("click", () => {
      if (!editingProviderId) return;
      const current = providers.find((p) => p.id === editingProviderId);
      $("delete-provider-confirm-text").textContent =
        "Delete AI worker '" + (current ? current.name : "selected worker") + "' from Neon?";
      $("delete-provider-confirm").classList.remove("hidden");
      if (deleteProviderResetTimer) clearTimeout(deleteProviderResetTimer);
      deleteProviderResetTimer = setTimeout(resetDeleteProviderConfirm, 8000);
    });
    $("cancel-delete-provider-btn").addEventListener("click", resetDeleteProviderConfirm);
    $("confirm-delete-provider-btn").addEventListener("click", async function () {
      if (!editingProviderId) return;
      const current = providers.find((p) => p.id === editingProviderId);
      setButtonLoading(this, true, "Deleting…");
      try {
        await deleteWorkerById(editingProviderId, current ? current.name : "AI Worker");
      } finally {
        setButtonLoading(this, false, null, "Confirm Delete");
      }
    });

    document.querySelectorAll(".bot-sample").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("bot-test-message").value = btn.getAttribute("data-sample") || "";
        $("bot-test-message").focus();
      });
    });

    $("bot-test-form").addEventListener("submit", async function (event) {
      event.preventDefault();
      clearNotice("bot-test-notice");
      if (navigator.onLine === false) {
        notice("bot-test-notice", "You are offline. Reconnect to run a live bot test.", true);
        return;
      }
      const message = $("bot-test-message").value.trim();
      if (!message) {
        notice("bot-test-notice", "Enter a test message first.", true);
        return;
      }
      setButtonLoading("bot-test-run", true, "Running dry run…");
      try {
        const data = await api("/admin/api/bot/test", {
          method: "POST",
          body: { message, phoneNumber: $("wa-phone").value.trim() }
        });
        $("bot-test-output").className = "test-output visible " + (data.ok ? "ok" : "err");
        const who = data.providerName ? (data.providerName + " (" + data.model + ")") : (data.mode === "command" ? "Built-in Command" : "Bot Pool");
        $("bot-test-meta").textContent = who + " · " + data.latencyMs + "ms · " + (data.ok ? "REPLIED" : "FAILED");
        let bodyText = data.ok ? (data.reply || "OK") : (data.error || "Bot test failed.");
        if (data.warning) bodyText += "\\n\\nNote: " + data.warning;
        if (Array.isArray(data.attempts) && data.attempts.length > 1) {
          bodyText += "\\n\\nFailover trace:\\n" + data.attempts.map((a) => "• " + a.name + " (" + a.model + "): " + (a.ok ? "OK " + a.latencyMs + "ms" : a.error)).join("\\n");
        }
        $("bot-test-reply").textContent = bodyText;
      } catch (error) {
        notice("bot-test-notice", error.message || "Bot test could not run.", true);
      } finally {
        setButtonLoading("bot-test-run", false, null, "Test Bot Now");
      }
    });

    $("wa-phone").addEventListener("input", () => {
      waPhoneDirty = true;
      scheduleAutosave();
    });
    $("wa-phone").addEventListener("change", () => {
      persistDraftToLocal(true);
      refreshWhatsApp();
    });
    $("wa-method").addEventListener("change", () => persistDraftToLocal(true));

    $("provider-select").addEventListener("change", function () {
      const provider = providers.find((item) => item.id === this.value);
      setProviderForm(provider || null, null, true);
    });
    $("new-provider").addEventListener("click", function () {
      setActiveTab("workers", true);
      $("provider-select").value = "";
      setProviderForm(null, null, true);
      $("provider-name").focus();
    });
    $("clone-provider").addEventListener("click", function () {
      const current = providers.find((item) => item.id === editingProviderId);
      $("provider-select").value = "";
      setProviderForm(null, current || null, false);
      $("provider-key").value = "";
      providerDraftDirty = true;
      persistDraftToLocal(true);
      $("provider-key").focus();
    });
    $("provider-type").addEventListener("change", function () {
      const preset = PROVIDER_PRESETS[this.value];
      if (!editingProviderId && preset) {
        $("provider-name").value = nextUniqueProviderName(preset.name);
        $("provider-url").value = preset.baseUrl;
        $("provider-model").value = preset.model;
      }
      providerDraftDirty = true;
      scheduleAutosave();
    });

    ["provider-name", "provider-url", "provider-model", "provider-priority", "provider-key"].forEach((id) => {
      $(id).addEventListener("input", () => {
        providerDraftDirty = true;
        updateAutosaveIndicator("Editing…", "");
        scheduleAutosave();
      });
    });
    $("provider-enabled").addEventListener("change", () => {
      providerDraftDirty = true;
      updateAutosaveIndicator("Saving…", "");
      scheduleAutosave();
    });

    $("provider-form").addEventListener("submit", async function (event) {
      event.preventDefault();
      clearNotice("provider-notice");
      const values = currentProviderFormValues();
      const apiKey = $("provider-key").value;
      const validationError = validateProviderFields(values, apiKey);
      if (validationError) {
        notice("provider-notice", validationError, true);
        return;
      }

      if (navigator.onLine === false) {
        enqueueProviderOperation(values, apiKey);
        providerDraftDirty = false;
        persistDraftToLocal(false);
        notice("provider-notice", "Offline — saved locally and queued for automatic Neon sync.", false);
        return;
      }

      setButtonLoading("save-provider", true, "Saving…");
      isSavingProvider = true;
      try {
        const reuseKey = $("provider-reuse-key") ? $("provider-reuse-key").checked : true;
        const body = { ...values, apiKey, reuseExistingKey: reuseKey };
        if (!values.id || String(values.id).startsWith("pending_")) delete body.id;
        const data = await api("/admin/api/providers/save", { method: "POST", body });
        $("provider-key").value = "";
        inMemoryPendingKeys.delete("__active_key__");
        providerDraftDirty = false;
        lastSyncedSignature = providerSignature(data.provider);
        notice("provider-notice", data.provider.hasApiKey
          ? "AI worker and key saved to Neon PostgreSQL."
          : "AI worker saved — paste its API key whenever ready.", false);
        showToast("Saved AI worker '" + data.provider.name + "'", false);
        await Promise.allSettled([loadProviders(data.provider.id), refreshOverview()]);
        persistDraftToLocal(false);
        updateAutosaveIndicator("Synced · " + formatClock(), "synced");
      } catch (error) {
        if (error && error.offline) {
          enqueueProviderOperation(values, apiKey);
          providerDraftDirty = false;
          persistDraftToLocal(false);
          notice("provider-notice", "Connection lost — saved locally and queued.", false);
        } else {
          notice("provider-notice", error.message || "Provider settings could not be saved.", true);
        }
      } finally {
        isSavingProvider = false;
        setButtonLoading("save-provider", false, null, editingProviderId ? "Save Changes" : "Add AI Worker");
      }
    });

    /* Quick Menu (Ctrl+K / Cmd+K) */
    const COMMANDS = [
      { id: "nav-overview", label: "Go to Home", group: "Page", run: () => setActiveTab("overview", true) },
      { id: "nav-fleet", label: "Go to WhatsApp Connections", group: "Page", run: () => setActiveTab("whatsapp", true) },
      { id: "nav-contacts", label: "Go to Contacts & Status Saver", group: "Page", run: () => setActiveTab("contacts", true) },
      { id: "nav-workers", label: "Go to AI Models & Keys", group: "Page", run: () => setActiveTab("workers", true) },
      { id: "nav-persona", label: "Go to Bot Personality & Emotions", group: "Page", run: () => setActiveTab("persona", true) },
      { id: "nav-platform", label: "Go to Features & User Controls", group: "Page", run: () => setActiveTab("platform", true) },
      { id: "nav-worker-intel", label: "Go to Worker Intelligence Center", group: "Page", run: () => setActiveTab("worker-intel", true) },
      { id: "nav-logs", label: "Go to Live Logs", group: "Page", run: () => setActiveTab("logs", true) },
      { id: "nav-guide", label: "Go to Help & Commands", group: "Page", run: () => setActiveTab("guide", true) },
      { id: "act-intel-diag", label: "Run Worker Safe Diagnostics", group: "Action", run: () => { setActiveTab("worker-intel", true); if ($("intel-run-diag-btn")) $("intel-run-diag-btn").click(); } },
      { id: "act-ping", label: "Check All WhatsApp Bots Now", group: "Action", run: () => $("ping-all-bots-btn").click() },
      { id: "act-refresh", label: "Refresh Everything", group: "Action", run: () => runFullRefresh($("refresh")) },
      { id: "act-new-ai", label: "Add New AI Model", group: "Action", run: () => $("new-provider").click() },
      { id: "act-copy-url", label: "Copy Bot Server Address", group: "Action", run: () => $("copy").click() },
      { id: "act-guide", label: "Open Phone Install Guide", group: "Action", run: () => openInstallModal() }
    ];
    let cmdkActiveIndex = 0;
    let cmdkVisibleList = COMMANDS;

    function renderCmdkList() {
      const q = ($("cmdk-input") ? $("cmdk-input").value : "").trim().toLowerCase();
      cmdkVisibleList = COMMANDS.filter((c) => !q || c.label.toLowerCase().includes(q) || c.group.toLowerCase().includes(q));
      if (cmdkActiveIndex >= cmdkVisibleList.length) cmdkActiveIndex = 0;
      const list = $("cmdk-list");
      list.replaceChildren();
      if (!cmdkVisibleList.length) {
        const empty = document.createElement("div");
        empty.style.padding = "14px 12px";
        empty.style.color = "var(--text-muted)";
        empty.style.fontSize = "13.5px";
        empty.textContent = "No matching commands.";
        list.append(empty);
        return;
      }
      cmdkVisibleList.forEach((cmd, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "cmdk-item" + (idx === cmdkActiveIndex ? " active" : "");
        const left = document.createElement("span");
        left.textContent = cmd.label;
        const right = document.createElement("span");
        right.className = "cmdk-group";
        right.textContent = cmd.group;
        btn.append(left, right);
        btn.addEventListener("click", () => {
          closeCmdk();
          cmd.run();
        });
        list.append(btn);
      });
    }

    function openCmdk() {
      $("cmdk-modal").classList.remove("hidden");
      $("cmdk-input").value = "";
      cmdkActiveIndex = 0;
      renderCmdkList();
      $("cmdk-input").focus();
    }
    function closeCmdk() {
      $("cmdk-modal").classList.add("hidden");
    }

    if ($("open-cmdk")) $("open-cmdk").addEventListener("click", openCmdk);
    if ($("cmdk-close")) $("cmdk-close").addEventListener("click", closeCmdk);
    if ($("cmdk-modal")) {
      $("cmdk-modal").addEventListener("click", (e) => {
        if (e.target === $("cmdk-modal")) closeCmdk();
      });
    }
    if ($("cmdk-input")) {
      $("cmdk-input").addEventListener("input", () => {
        cmdkActiveIndex = 0;
        renderCmdkList();
      });
      $("cmdk-input").addEventListener("keydown", (e) => {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          if (cmdkVisibleList.length) cmdkActiveIndex = (cmdkActiveIndex + 1) % cmdkVisibleList.length;
          renderCmdkList();
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          if (cmdkVisibleList.length) cmdkActiveIndex = (cmdkActiveIndex - 1 + cmdkVisibleList.length) % cmdkVisibleList.length;
          renderCmdkList();
        } else if (e.key === "Enter" && cmdkVisibleList[cmdkActiveIndex]) {
          e.preventDefault();
          const chosen = cmdkVisibleList[cmdkActiveIndex];
          closeCmdk();
          chosen.run();
        }
      });
    }

    document.addEventListener("keydown", (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if ($("cmdk-modal").classList.contains("hidden")) openCmdk();
        else closeCmdk();
      } else if (event.key === "Escape" && !$("cmdk-modal").classList.contains("hidden")) {
        closeCmdk();
      }
    });

    window.addEventListener("online", async () => {
      updateOfflineBanner();
      await flushOfflineQueue();
      await Promise.allSettled([refreshHealth(), refreshOverview(), loadProviders(editingProviderId), refreshWhatsApp(), refreshLogs(), loadBehaviorAndContacts()]);
    });
    window.addEventListener("offline", () => {
      updateOfflineBanner();
      persistDraftToLocal(true);
      refreshHealth();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        persistDraftToLocal(true);
      } else {
        void Promise.allSettled([refreshHealth(), refreshOverview(), refreshLogs()]);
      }
    });
    window.addEventListener("pagehide", () => persistDraftToLocal(true));
    window.addEventListener("beforeunload", () => persistDraftToLocal(true));

    let aiCtrlState = null;
    let aiCtrlFilter = "free_verified";
    let aiKeyFilter = "all";

    function aiStatusBadgeClass(status) {
      const s = String(status || "");
      if (s === "HEALTHY") return "ok";
      if (s === "AVAILABLE" || s === "TESTING") return "accent";
      if (s === "DEGRADED" || s === "RATE_LIMITED" || s === "TEMPORARILY_UNAVAILABLE") return "warn";
      return "err";
    }

    function syncAiCtrlToggleBadges() {
      const freeOnlyOn = $("ctrl-free-only") ? Boolean($("ctrl-free-only").checked) : true;
      const paidFbEl = $("ctrl-allow-paid-fallback");
      if (paidFbEl) {
        if (freeOnlyOn && paidFbEl.checked) paidFbEl.checked = false;
        paidFbEl.disabled = freeOnlyOn;
      }
      const pairs = [
        ["ctrl-free-only", "ctrl-free-only-badge"],
        ["ctrl-text-only", "ctrl-text-only-badge"],
        ["ctrl-single-model-lock", "ctrl-single-model-lock-badge"],
        ["ctrl-auto-select", "ctrl-auto-select-badge"],
        ["ctrl-free-router", "ctrl-free-router-badge"],
        ["ctrl-allow-paid-fallback", "ctrl-allow-paid-fallback-badge"],
        ["ctrl-response-cache", "ctrl-response-cache-badge"],
        ["ctrl-auto-summarize", "ctrl-auto-summarize-badge"]
      ];
      for (const [inputId, badgeId] of pairs) {
        const el = $(inputId);
        const bg = $(badgeId);
        if (!el || !bg) continue;
        const on = Boolean(el.checked);
        bg.textContent = on ? "ON" : "OFF";
        bg.className = "switch-state" + (on ? " on" : "");
      }
    }

    function renderAiSpendAnalytics(analytics) {
      if (!analytics) return;
      const totals = analytics.totals || {};
      const budgets = analytics.budgets || {};

      if ($("ai-spend-kpi-today")) {
        $("ai-spend-kpi-today").textContent = "$" + Number(totals.todayCostUsd || 0).toFixed(4);
      }
      if ($("ai-spend-kpi-today-sub")) {
        const capTxt = budgets.dailyRequestCap > 0 ? ("/" + String(budgets.dailyRequestCap)) : "";
        $("ai-spend-kpi-today-sub").textContent =
          String(totals.todayRequests || 0) + capTxt + " reqs · $" + Number(budgets.dailyUsdLimit || 0).toFixed(2) + " daily limit";
      }
      if ($("ai-spend-kpi-month")) {
        $("ai-spend-kpi-month").textContent = "$" + Number(totals.monthlyCostUsd || 0).toFixed(4);
      }
      if ($("ai-spend-kpi-month-sub")) {
        $("ai-spend-kpi-month-sub").textContent =
          String(totals.monthlyRequests || 0) + " reqs · $" + Number(budgets.monthlyUsdLimit || 0).toFixed(2) + " monthly cap";
      }
      if ($("ai-spend-kpi-tokens")) {
        $("ai-spend-kpi-tokens").textContent = Number(totals.todayTotalTokens || 0).toLocaleString();
      }
      if ($("ai-spend-kpi-tokens-sub")) {
        $("ai-spend-kpi-tokens-sub").textContent =
          Number(totals.todayPromptTokens || 0).toLocaleString() + " in / " + Number(totals.todayCompletionTokens || 0).toLocaleString() + " out";
      }
      if ($("ai-spend-kpi-cache")) {
        $("ai-spend-kpi-cache").textContent = Number(totals.cacheHitCount || 0).toLocaleString() + " hits";
      }
      if ($("ai-spend-kpi-cache-sub")) {
        $("ai-spend-kpi-cache-sub").textContent =
          Number(totals.cacheTokensSaved || 0).toLocaleString() + " tokens saved (" + Number(totals.todayCached || 0) + " today)";
      }

      const unack = Number(analytics.unacknowledgedAlerts || 0);
      const alertsPill = $("ai-alerts-pill");
      if (alertsPill) {
        alertsPill.textContent = unack === 0 ? "0 Active Alerts" : (String(unack) + " Active Alert" + (unack === 1 ? "" : "s"));
        alertsPill.className = "ai-badge " + (unack === 0 ? "ok" : "warn");
      }

      const alertsList = $("ai-budget-alerts-list");
      if (alertsList) {
        alertsList.replaceChildren();
        const alerts = Array.isArray(analytics.alerts) ? analytics.alerts : [];
        if (!alerts.length) {
          const emptyRow = document.createElement("div");
          emptyRow.className = "log-row";
          const main = document.createElement("div");
          main.className = "log-main";
          const head = document.createElement("div");
          head.className = "log-head";
          const cat = document.createElement("span");
          cat.className = "log-cat";
          cat.textContent = "OK";
          const txt = document.createElement("span");
          txt.textContent = "No budget threshold or spend alerts triggered.";
          head.append(cat, txt);
          main.append(head);
          emptyRow.append(main);
          alertsList.append(emptyRow);
        } else {
          for (const al of alerts) {
            const row = document.createElement("div");
            row.className = "log-row" + (!al.acknowledged && al.severity === "critical" ? " err" : "");
            const main = document.createElement("div");
            main.className = "log-main";
            const head = document.createElement("div");
            head.className = "log-head";
            const cat = document.createElement("span");
            cat.className = "log-cat";
            cat.textContent = String(al.severity || "info").toUpperCase() + (al.acknowledged ? " · ACK" : "");
            const txt = document.createElement("span");
            txt.textContent = al.message || al.alertType || "Budget notice";
            head.append(cat, txt);
            main.append(head);
            const tm = document.createElement("div");
            tm.className = "log-time";
            tm.textContent = formatRelative(al.createdAt);
            row.append(main, tm);
            alertsList.append(row);
          }
        }
      }

      const mkCell = (txt, cls) => {
        const td = document.createElement("td");
        if (cls) td.className = cls;
        td.textContent = txt;
        return td;
      };

      const mBody = $("ai-analytics-model-tbody");
      if (mBody) {
        mBody.replaceChildren();
        const rows = Array.isArray(analytics.byModel) ? analytics.byModel : [];
        if (!rows.length) {
          const tr = document.createElement("tr");
          const td = mkCell("No AI model telemetry logged yet.", null);
          td.colSpan = 7;
          td.style.textAlign = "center";
          td.style.color = "var(--text-muted)";
          tr.append(td);
          mBody.append(tr);
        } else {
          for (const m of rows) {
            const tr = document.createElement("tr");
            tr.append(
              mkCell(m.modelId + (m.freeRequests > 0 && m.paidRequests === 0 ? " (Free)" : "")),
              mkCell(String(m.requests || 0)),
              mkCell(String(m.cached || 0)),
              mkCell(String(m.failed || 0), (m.failed || 0) > 0 ? "state-warn" : ""),
              mkCell(Number(m.promptTokens || 0).toLocaleString() + " / " + Number(m.completionTokens || 0).toLocaleString()),
              mkCell(m.avgLatencyMs ? (String(m.avgLatencyMs) + "ms") : "—"),
              mkCell("$" + Number(m.costUsd || 0).toFixed(4), "td-right")
            );
            mBody.append(tr);
          }
        }
      }

      const fBody = $("ai-analytics-feature-tbody");
      if (fBody) {
        fBody.replaceChildren();
        const rows = Array.isArray(analytics.byFeature) ? analytics.byFeature : [];
        if (!rows.length) {
          const tr = document.createElement("tr");
          const td = mkCell("No feature usage logged yet.", null);
          td.colSpan = 7;
          td.style.textAlign = "center";
          td.style.color = "var(--text-muted)";
          tr.append(td);
          fBody.append(tr);
        } else {
          for (const f of rows) {
            const tr = document.createElement("tr");
            tr.append(
              mkCell(String(f.feature || "chat")),
              mkCell(String(f.todayRequests || 0) + (f.dailyCap > 0 ? (" / " + String(f.dailyCap)) : "")),
              mkCell(String(f.requests || 0)),
              mkCell(String(f.cached || 0)),
              mkCell(String(f.failed || 0), (f.failed || 0) > 0 ? "state-warn" : ""),
              mkCell(Number(f.totalTokens || 0).toLocaleString()),
              mkCell("$" + Number(f.costUsd || 0).toFixed(4), "td-right")
            );
            fBody.append(tr);
          }
        }
      }

      const uBody = $("ai-analytics-user-tbody");
      if (uBody) {
        uBody.replaceChildren();
        const rows = Array.isArray(analytics.byUser) ? analytics.byUser : [];
        if (!rows.length) {
          const tr = document.createElement("tr");
          const td = mkCell("No per-user AI requests logged yet.", null);
          td.colSpan = 5;
          td.style.textAlign = "center";
          td.style.color = "var(--text-muted)";
          tr.append(td);
          uBody.append(tr);
        } else {
          for (const u of rows) {
            const tr = document.createElement("tr");
            tr.append(
              mkCell(u.displayName || u.userId),
              mkCell(String(u.todayRequests || 0)),
              mkCell(String(u.requests || 0)),
              mkCell(Number(u.totalTokens || 0).toLocaleString()),
              mkCell("$" + Number(u.todayCostUsd || 0).toFixed(4) + " / $" + Number(u.costUsd || 0).toFixed(4), "td-right")
            );
            uBody.append(tr);
          }
        }
      }
    }

    function renderAiControlState(state) {
      if (!state) return;
      aiCtrlState = state;
      const cfg = state.config || {};
      const quota = state.quota || {};
      const counts = state.summaryCounts || {};

      if ($("ctrl-free-only")) $("ctrl-free-only").checked = cfg.freeOnlyMode !== false;
      if ($("ctrl-allow-paid-fallback")) $("ctrl-allow-paid-fallback").checked = Boolean(cfg.allowPaidFallback) && cfg.freeOnlyMode === false;
      if ($("ctrl-text-only")) $("ctrl-text-only").checked = cfg.textOnlyMode !== false;
      if ($("ctrl-single-model-lock")) $("ctrl-single-model-lock").checked = Boolean(cfg.singleModelLock);
      if ($("ctrl-auto-select")) $("ctrl-auto-select").checked = cfg.autoSelectEnabled !== false;
      if ($("ctrl-free-router")) $("ctrl-free-router").checked = cfg.useOpenRouterFreeRouter !== false;
      if ($("ctrl-response-cache")) $("ctrl-response-cache").checked = cfg.responseCacheEnabled !== false;
      if ($("ctrl-auto-summarize")) $("ctrl-auto-summarize").checked = cfg.autoSummarizeEnabled !== false;
      if ($("ctrl-test-freq")) $("ctrl-test-freq").value = String(cfg.testFrequencyMinutes || 1440);
      if ($("ctrl-max-probes")) $("ctrl-max-probes").value = String(cfg.maxTestsPerCycle || 1);
      if ($("ctrl-daily-usd")) $("ctrl-daily-usd").value = String(cfg.globalDailyBudgetUsd ?? 0.5);
      if ($("ctrl-monthly-usd")) $("ctrl-monthly-usd").value = String(cfg.globalMonthlyBudgetUsd ?? 5.0);
      if ($("ctrl-daily-req-cap")) $("ctrl-daily-req-cap").value = String(cfg.globalDailyRequestCap ?? 2500);
      if ($("ctrl-user-req-cap")) $("ctrl-user-req-cap").value = String(cfg.perUserDailyRequestCap ?? 150);
      if ($("ctrl-user-usd")) $("ctrl-user-usd").value = String(cfg.perUserDailyBudgetUsd ?? 0.15);
      if ($("ctrl-max-in-tokens")) $("ctrl-max-in-tokens").value = String(cfg.maxInputTokensPerRequest ?? 6000);
      if ($("ctrl-max-out-tokens")) $("ctrl-max-out-tokens").value = String(cfg.maxOutputTokensDefault ?? 600);
      if ($("ctrl-summarize-every")) $("ctrl-summarize-every").value = String(cfg.summarizeEveryMessages ?? 14);
      syncAiCtrlToggleBadges();

      const shieldPill = $("ai-ctrl-shield-pill");
      if (shieldPill) {
        const shieldParts = [
          cfg.freeOnlyMode !== false ? "FREE ONLY: ON" : (cfg.allowPaidFallback ? "PAID FALLBACK: ON" : "FREE ONLY OFF (PAID LOCKED)")
        ];
        if (cfg.textOnlyMode !== false) shieldParts.push("TEXT-ONLY");
        if (cfg.responseCacheEnabled !== false) shieldParts.push("CACHE ON");
        if (cfg.singleModelLock && cfg.preferredModelId) shieldParts.push("LOCKED");
        shieldPill.textContent = shieldParts.join(" · ");
        shieldPill.className = "ai-badge " + (cfg.freeOnlyMode !== false ? "ok" : "warn");
      }

      if ($("ai-kpi-free")) {
        $("ai-kpi-free").textContent = String(counts.freeVerified || 0) + " / " + String(counts.total || 0);
      }
      if ($("ai-kpi-free-sub")) {
        $("ai-kpi-free-sub").textContent =
          String(counts.initialCandidatesPresent || 0) + "/" + String(counts.initialCandidatesTotal || 25) + " initial candidates listed";
      }
      if ($("ai-kpi-healthy")) {
        $("ai-kpi-healthy").textContent = String(counts.healthy || 0) + " healthy";
      }
      if ($("ai-kpi-healthy-sub")) {
        $("ai-kpi-healthy-sub").textContent =
          String(counts.available || 0) + " ready · " + String(counts.degraded || 0) + " degraded · " + String(counts.unavailable || 0) + " inactive";
      }
      if ($("ai-kpi-quota")) {
        const rem = quota.dailyRemaining;
        const lim = quota.dailyLimit;
        $("ai-kpi-quota").textContent =
          rem !== null && rem !== undefined
            ? (String(rem) + (lim ? " / " + String(lim) : "") + " left")
            : (quota.hasKey ? "Active" : "No Key");
      }
      if ($("ai-kpi-quota-sub")) {
        const usedTxt = quota.dailyUsed !== null && quota.dailyUsed !== undefined ? ("Used: " + quota.dailyUsed + " today") : "Daily usage tracked";
        $("ai-kpi-quota-sub").textContent = usedTxt + (quota.keyLabel ? (" · " + quota.keyLabel) : "");
      }
      if ($("ai-kpi-rpm")) {
        $("ai-kpi-rpm").textContent = String(quota.rpmUsed || 0) + " / " + String(quota.rpmLimit || 20) + " RPM";
      }
      if ($("ai-kpi-rpm-sub")) {
        const parts = [];
        if (cfg.lastKeyRecheckAt) parts.push("24h Key Check " + formatRelative(cfg.lastKeyRecheckAt));
        if (cfg.lastCatalogSyncAt) parts.push("Catalog " + formatRelative(cfg.lastCatalogSyncAt));
        $("ai-kpi-rpm-sub").textContent = parts.length ? parts.join(" · ") : "24h Key Check Active";
      }

      const banner = $("ai-ctrl-quota-banner");
      if (banner) {
        banner.replaceChildren();
        const strong = document.createElement("strong");
        if (quota.pausedTestingReason) {
          banner.className = "logs-summary waiting";
          strong.textContent = "Self-Testing Paused to Save Quota: ";
          banner.append(strong, document.createTextNode(quota.pausedTestingReason));
        } else if (quota.lastError) {
          banner.className = "logs-summary waiting";
          strong.textContent = "Quota Check Notice: ";
          banner.append(strong, document.createTextNode(quota.lastError));
        } else {
          banner.className = "logs-summary";
          strong.textContent = cfg.freeOnlyMode !== false ? "Paid-Usage Shield Active: " : "Paid Models Enabled by Admin: ";
          const modeNotes = [];
          modeNotes.push(
            cfg.freeOnlyMode !== false
              ? "All paid models & providers are blocked."
              : "Paid fallback is currently allowed by admin."
          );
          if (cfg.textOnlyMode !== false) {
            modeNotes.push("Text-Only Mode ON (non-text media blocked with 0 credits).");
          }
          if (cfg.singleModelLock && cfg.preferredModelId) {
            modeNotes.push("Locked app-wide to " + cfg.preferredModelId + ".");
          }
          banner.append(strong, document.createTextNode(modeNotes.join(" ")));
        }
      }

      const prefSel = $("ctrl-preferred-model");
      if (prefSel) {
        prefSel.replaceChildren();
        const autoOpt = document.createElement("option");
        autoOpt.value = "";
        autoOpt.textContent = "Auto Rank by Health, Latency & Task Fit";
        prefSel.append(autoOpt);
        const allowPaid = cfg.freeOnlyMode === false;
        const candidateModels = (state.models || []).filter(
          (m) => m.status !== "EXPIRED_REMOVED" && (m.freeVerified || allowPaid)
        );
        const seenIds = new Set();
        for (const m of candidateModels) {
          seenIds.add(m.modelId);
          const opt = document.createElement("option");
          opt.value = m.modelId;
          opt.textContent = (m.displayName || m.modelId) + " (" + m.modelId + ")";
          prefSel.append(opt);
        }
        if (cfg.preferredModelId && !seenIds.has(cfg.preferredModelId)) {
          const customOpt = document.createElement("option");
          customOpt.value = cfg.preferredModelId;
          customOpt.textContent = cfg.preferredModelId + " (Saved Custom)";
          prefSel.append(customOpt);
        }
        prefSel.value = cfg.preferredModelId || "";
      }

      const taskGrid = $("ai-ctrl-task-grid");
      if (taskGrid) {
        taskGrid.replaceChildren();
        for (const tc of state.taskCandidates || []) {
          const card = document.createElement("div");
          card.className = "task-matrix-card";
          const tTitle = document.createElement("div");
          tTitle.className = "task-matrix-title";
          tTitle.textContent = tc.title + " (" + tc.candidateCount + ")";
          const tSub = document.createElement("div");
          tSub.className = "task-matrix-sub";
          tSub.textContent = tc.subtitle;
          const tTop = document.createElement("div");
          tTop.className = "task-matrix-top";
          tTop.textContent = tc.topModelId ? ("#1: " + tc.topModelId + " [" + tc.topModelStatus + "]") : "No eligible free model";
          card.append(tTitle, tSub, tTop);
          taskGrid.append(card);
        }
      }

      renderAiSpendAnalytics(state.analytics || null);
      renderAiKeyPool(state.keyPool || [], state.keySummary || null, cfg);
      renderAiRegistryTable();
      renderAiHistoryAndAudit();
    }

    function renderAiKeyPool(keys, summary, cfg) {
      const pill = $("ai-keys-pool-pill");
      if (pill) {
        const batchSize = summary ? Number(summary.activeBatchSize ?? summary.activeKeys ?? 0) : (Array.isArray(keys) ? keys.filter((k) => k.poolTier === "ACTIVE_10").length : 0);
        const batchTarget = summary ? Number(summary.activeBatchTarget || 10) : 10;
        const reserve = summary ? Number(summary.reserveKeys || 0) : (Array.isArray(keys) ? keys.filter((k) => k.poolTier === "DB_RESERVE").length : 0);
        const rem = summary ? Number(summary.combinedDailyRemaining || 0) : 0;
        const total = summary ? Number(summary.totalKeys || 0) : (Array.isArray(keys) ? keys.length : 0);
        const recheckLabel = (cfg && cfg.lastKeyRecheckAt) ? (" · 24h check " + formatRelative(cfg.lastKeyRecheckAt)) : " · Auto-recheck 24h";
        pill.textContent =
          String(batchSize) + "/" + String(batchTarget) + " Active Batch" +
          (reserve > 0 ? (" · " + String(reserve) + " DB Reserve") : "") +
          (rem > 0 ? (" · " + rem + " reqs left") : "") +
          recheckLabel;
        pill.className = "ai-badge " + (batchSize > 0 ? "ok" : total > 0 ? "warn" : "bad");
      }

      const tbody = $("ai-keys-tbody");
      if (!tbody) return;
      tbody.replaceChildren();
      const allKeys = Array.isArray(keys) ? keys : [];
      const keySearch = ($("ai-keys-search") ? $("ai-keys-search").value : "").trim().toLowerCase();
      const list = allKeys.filter((k) => {
        const st = String(k.status || "UNTESTED");
        const tier = String(k.poolTier || "");
        if (aiKeyFilter === "active10" && tier !== "ACTIVE_10") return false;
        if (aiKeyFilter === "reserve" && tier !== "DB_RESERVE") return false;
        if (aiKeyFilter === "exhausted" && st !== "QUOTA_EXHAUSTED" && st !== "RATE_LIMITED") return false;
        if (aiKeyFilter === "invalid" && st !== "INVALID" && k.enabled !== false) return false;
        if (keySearch) {
          const hay = ((k.label || "") + " " + (k.maskedKey || "") + " " + st + " " + tier).toLowerCase();
          if (!hay.includes(keySearch)) return false;
        }
        return true;
      });
      if ($("ai-keys-visible-count")) {
        $("ai-keys-visible-count").textContent = String(list.length) + " of " + String(allKeys.length) + " keys";
      }
      if (!list.length) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 4;
        td.style.textAlign = "center";
        td.style.padding = "18px";
        td.style.color = "var(--text-muted)";
        td.textContent = allKeys.length
          ? "No keys match the active filter or search."
          : "No OpenRouter keys in pool yet. Upload a .txt file or paste keys above to autosave and verify with 0 credits.";
        tr.append(td);
        tbody.append(tr);
        return;
      }

      for (const k of list) {
        const tr = document.createElement("tr");

        const tdMain = document.createElement("td");
        const lbl = document.createElement("div");
        lbl.style.fontWeight = "600";
        lbl.style.color = "var(--text)";
        lbl.textContent = k.label || "OpenRouter Key";
        const masked = document.createElement("div");
        masked.className = "mono";
        masked.style.fontSize = "12px";
        masked.style.color = "var(--text-muted)";
        masked.textContent = (k.maskedKey || "sk-or-...") + " · Priority " + String(k.priority ?? 10);
        tdMain.append(lbl, masked);

        const tdStatus = document.createElement("td");
        const stBadge = document.createElement("span");
        const st = String(k.status || "UNTESTED");
        stBadge.className = "ai-badge " + (st === "ACTIVE" ? "ok" : (st === "UNTESTED" || st === "RATE_LIMITED" || st === "QUOTA_EXHAUSTED") ? "warn" : "bad");
        stBadge.textContent = st;
        tdStatus.append(stBadge);

        const tier = String(k.poolTier || "");
        if (tier === "ACTIVE_10" || tier === "DB_RESERVE") {
          const tierEl = document.createElement("div");
          tierEl.style.fontSize = "11px";
          tierEl.style.fontWeight = "600";
          tierEl.style.marginTop = "4px";
          tierEl.style.color = tier === "ACTIVE_10" ? "#34d399" : "var(--text-muted)";
          tierEl.textContent = tier === "ACTIVE_10" ? "● In Active 10 Batch" : "○ Waiting in DB Reserve";
          tdStatus.append(tierEl);
        }
        if (!k.enabled) {
          const dis = document.createElement("div");
          dis.style.fontSize = "11.5px";
          dis.style.color = "var(--text-dim)";
          dis.style.marginTop = "4px";
          dis.textContent = "Paused by admin";
          tdStatus.append(dis);
        }

        const tdQuota = document.createElement("td");
        const qMain = document.createElement("div");
        qMain.style.fontSize = "12.5px";
        qMain.style.color = "var(--text-secondary)";
        if (k.dailyRemaining !== null && k.dailyRemaining !== undefined) {
          qMain.textContent =
            (k.isFreeTier ? "Free Tier · " : "Paid Tier · ") +
            String(k.dailyRemaining) +
            (k.dailyLimit ? ("/" + String(k.dailyLimit)) : "") +
            " reqs left today (used " + String(k.dailyUsed ?? 0) + ")";
        } else if (k.limitRemaining !== null && k.limitRemaining !== undefined) {
          qMain.textContent = (k.isFreeTier ? "Free Tier · $" : "Paid Tier · $") + Number(k.limitRemaining).toFixed(4) + " limit left";
        } else {
          qMain.textContent = k.isFreeTier ? "Free Tier (50/day cap · check ready)" : "Paid / Custom Limit";
        }
        const qSub = document.createElement("div");
        qSub.style.fontSize = "11.5px";
        qSub.style.color = st === "INVALID" || st === "QUOTA_EXHAUSTED" ? "#fbbf24" : "var(--text-dim)";
        qSub.textContent = k.lastError ? k.lastError : (k.lastCheckedAt ? ("Verified " + formatRelative(k.lastCheckedAt)) : "Not verified yet");
        tdQuota.append(qMain, qSub);

        const tdAct = document.createElement("td");
        tdAct.className = "td-right";
        const actWrap = document.createElement("div");
        actWrap.style.display = "inline-flex";
        actWrap.style.gap = "6px";
        actWrap.style.flexWrap = "wrap";
        actWrap.style.justifyContent = "flex-end";

        const btnTest = document.createElement("button");
        btnTest.type = "button";
        btnTest.className = "btn-sm";
        btnTest.textContent = "Test (0 Cr)";
        btnTest.addEventListener("click", async () => {
          setButtonLoading(btnTest, true, "…");
          try {
            const res = await api("/admin/api/ai-control/keys/test", { method: "POST", body: { id: k.id, mode: "zero_credit" } });
            const msg = (res.check && res.check.message) ? res.check.message : (res.ok ? "Key active (0 credits spent)" : "Key check failed");
            showToast(msg, res.check && res.check.status === "INVALID");
            await loadAiControlState();
          } catch (err) {
            showToast(err.message || "Key test failed", true);
          } finally {
            setButtonLoading(btnTest, false, null, "Test (0 Cr)");
          }
        });

        const btnLiveTest = document.createElement("button");
        btnLiveTest.type = "button";
        btnLiveTest.className = "btn-sm btn-ghost";
        btnLiveTest.title = "Sends 1 tiny prompt (6 tokens) to verify live chat works with this key";
        btnLiveTest.textContent = "Live Test";
        btnLiveTest.addEventListener("click", async () => {
          setButtonLoading(btnLiveTest, true, "…");
          try {
            const chosenModel = $("ctrl-preferred-model") ? ($("ctrl-preferred-model").value || undefined) : undefined;
            const res = await api("/admin/api/ai-control/keys/test", {
              method: "POST",
              body: { id: k.id, mode: "live_chat", modelId: chosenModel }
            });
            const lp = res.liveProbe;
            const msg = lp ? lp.message : ((res.check && res.check.message) || "Live test finished");
            showToast(msg, lp ? !lp.ok : !res.ok);
            await loadAiControlState();
          } catch (err) {
            showToast(err.message || "Live key test failed", true);
          } finally {
            setButtonLoading(btnLiveTest, false, null, "Live Test");
          }
        });

        const btnToggle = document.createElement("button");
        btnToggle.type = "button";
        btnToggle.className = "btn-sm btn-ghost";
        btnToggle.textContent = k.enabled ? "Pause" : "Enable";
        btnToggle.addEventListener("click", async () => {
          try {
            await api("/admin/api/ai-control/keys/update", { method: "POST", body: { id: k.id, enabled: !k.enabled } });
            await loadAiControlState();
          } catch (err) {
            showToast(err.message || "Update failed", true);
          }
        });

        const btnDel = document.createElement("button");
        btnDel.type = "button";
        btnDel.className = "btn-sm btn-danger";
        btnDel.textContent = "Delete";
        btnDel.addEventListener("click", async () => {
          try {
            await api("/admin/api/ai-control/keys/delete", { method: "POST", body: { id: k.id } });
            showToast("Removed key " + (k.maskedKey || ""), false);
            await loadAiControlState();
          } catch (err) {
            showToast(err.message || "Delete failed", true);
          }
        });

        actWrap.append(btnTest, btnLiveTest, btnToggle, btnDel);
        tdAct.append(actWrap);

        tr.append(tdMain, tdStatus, tdQuota, tdAct);
        tbody.append(tr);
      }
    }

    function renderKeyUploadOutcomes(results) {
      const box = $("ai-keys-upload-results");
      if (!box) return;
      box.replaceChildren();
      const list = Array.isArray(results) ? results : [];
      if (!list.length) {
        box.classList.remove("show");
        return;
      }
      box.classList.add("show");
      for (const r of list) {
        const row = document.createElement("div");
        const isErr = r.check && r.check.status === "INVALID";
        row.className = "log-row" + (isErr ? " err" : "");
        const main = document.createElement("div");
        main.className = "log-main";
        const head = document.createElement("div");
        head.className = "log-head";
        const cat = document.createElement("span");
        cat.className = "log-cat";
        cat.textContent = (r.check && r.check.status) ? r.check.status : "SAVED";
        const tit = document.createElement("span");
        tit.textContent = (r.label || "Key") + " (" + (r.maskedKey || "") + ") · " + (r.action === "updated" ? "Updated" : "Saved");
        head.append(cat, tit);
        const det = document.createElement("div");
        det.className = "log-detail";
        det.textContent = (r.check && r.check.message) ? r.check.message : "Autosaved and checked using 0 credits.";
        main.append(head, det);
        row.append(main);
        box.append(row);
      }
    }

    async function submitAndTestOpenRouterKeysText(rawText, sourceLabel) {
      clearNotice("ai-keys-notice");
      const trimmed = String(rawText || "").trim();
      if (!trimmed) {
        notice("ai-keys-notice", "Select a .txt file or paste at least one OpenRouter API key first.", true);
        return;
      }
      notice("ai-keys-notice", "Autosaving keys & running 0-credit verification (" + sourceLabel + ")…", false);
      try {
        const res = await api("/admin/api/ai-control/keys/upload", {
          method: "POST",
          body: { rawText: trimmed, autoTest: true }
        });
        if ($("ai-keys-paste-input")) $("ai-keys-paste-input").value = "";
        if ($("ai-keys-file-input")) $("ai-keys-file-input").value = "";
        renderKeyUploadOutcomes(res.results || []);
        const active = (res.results || []).filter((x) => x.check && x.check.status === "ACTIVE").length;
        const exhausted = (res.results || []).filter((x) => x.check && x.check.status === "QUOTA_EXHAUSTED").length;
        const invalid = (res.results || []).filter((x) => x.check && x.check.status === "INVALID").length;
        const summaryMsg =
          "Autosaved " + String(res.totalValidParsed || 0) + " key(s) (" +
          String(res.savedCount || 0) + " new, " + String(res.updatedCount || 0) + " updated) · " +
          String(active) + " active, " + String(exhausted) + " quota-full, " + String(invalid) + " invalid (0 credits spent).";
        notice("ai-keys-notice", summaryMsg, invalid > 0 && active === 0);
        showToast(String(res.totalValidParsed || 0) + " keys autosaved & checked (0 credits)", invalid > 0 && active === 0);
        await loadAiControlState();
      } catch (err) {
        notice("ai-keys-notice", err.message || "Could not upload OpenRouter keys.", true);
        showToast(err.message || "Key upload failed", true);
      }
    }

    function renderAiRegistryTable() {
      const tbody = $("ai-ctrl-registry-tbody");
      if (!tbody || !aiCtrlState) return;
      const models = Array.isArray(aiCtrlState.models) ? aiCtrlState.models : [];
      const contractF = ($("ai-ctrl-contract-filter") ? $("ai-ctrl-contract-filter").value : "all");
      const q = ($("ai-ctrl-search") ? $("ai-ctrl-search").value : "").trim().toLowerCase();

      const filtered = models.filter((m) => {
        if (aiCtrlFilter === "free_verified" && (!m.freeVerified || m.status === "EXPIRED_REMOVED")) return false;
        if (aiCtrlFilter === "initial25" && !m.isInitialCandidate) return false;
        if (aiCtrlFilter === "healthy" && m.status !== "HEALTHY") return false;
        if (aiCtrlFilter === "degraded" && !["DEGRADED", "RATE_LIMITED", "TEMPORARILY_UNAVAILABLE"].includes(m.status)) return false;
        if (aiCtrlFilter === "unavailable" && !["EXPIRED_REMOVED", "NO_LONGER_FREE", "UNSUPPORTED", "DISABLED_BY_ADMIN"].includes(m.status)) return false;
        if (contractF !== "all" && m.apiContract !== contractF) return false;
        if (q) {
          const hay = (m.modelId + " " + m.displayName + " " + m.providerSlug + " " + m.apiContract).toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      if ($("ai-ctrl-reg-count")) {
        $("ai-ctrl-reg-count").textContent = filtered.length + " of " + models.length + " models";
      }

      tbody.replaceChildren();
      if (!filtered.length) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 5;
        td.style.textAlign = "center";
        td.style.padding = "22px";
        td.style.color = "var(--text-muted)";
        td.textContent = "No models match this filter. Click Refresh OpenRouter Catalogue above to sync live models.";
        tr.append(td);
        tbody.append(tr);
        return;
      }

      for (const m of filtered.slice(0, 120)) {
        const tr = document.createElement("tr");

        const tdModel = document.createElement("td");
        const title = document.createElement("div");
        title.style.fontWeight = "650";
        title.style.color = "var(--text)";
        title.textContent = m.displayName || m.modelId;
        const idRow = document.createElement("div");
        idRow.className = "mono";
        idRow.style.fontSize = "11.5px";
        idRow.style.color = "var(--text-muted)";
        idRow.textContent = m.modelId + (m.isInitialCandidate ? " · Candidate25" : "");
        tdModel.append(title, idRow);

        const tdContract = document.createElement("td");
        const contractBadge = document.createElement("span");
        contractBadge.className = "ai-badge accent";
        contractBadge.textContent = String(m.apiContract || "chat").toUpperCase();
        const modTxt = document.createElement("div");
        modTxt.style.fontSize = "11.5px";
        modTxt.style.color = "var(--text-muted)";
        modTxt.style.marginTop = "4px";
        const inM = (m.inputModalities || []).join(",") || "text";
        const outM = (m.outputModalities || []).join(",") || "text";
        modTxt.textContent = inM + " -> " + outM + (m.contextLength ? (" · " + Math.round(m.contextLength / 1000) + "k") : "");
        tdContract.append(contractBadge, modTxt);

        const tdPrice = document.createElement("td");
        const priceBadge = document.createElement("span");
        priceBadge.className = "ai-badge " + (m.freeVerified ? "ok" : "err");
        priceBadge.textContent = m.freeVerified ? "FREE VERIFIED ($0)" : (m.isZeroPriced ? "NON-:FREE $0" : "PAID");
        const priceNote = document.createElement("div");
        priceNote.style.fontSize = "11.5px";
        priceNote.style.color = "var(--text-muted)";
        priceNote.style.marginTop = "4px";
        priceNote.textContent = String(m.freeVerificationNote || "").slice(0, 56);
        tdPrice.append(priceBadge, priceNote);

        const tdHealth = document.createElement("td");
        const stBadge = document.createElement("span");
        stBadge.className = "ai-badge " + aiStatusBadgeClass(m.status);
        stBadge.textContent = m.status;
        const hSub = document.createElement("div");
        hSub.style.fontSize = "11.5px";
        hSub.style.color = "var(--text-muted)";
        hSub.style.marginTop = "4px";
        const parts = [];
        if (m.lastLatencyMs) parts.push(m.lastLatencyMs + "ms");
        parts.push(m.successCount + "ok/" + m.failCount + "err");
        if (m.lastFailureReason) parts.push(String(m.lastFailureReason).slice(0, 48));
        hSub.textContent = parts.join(" · ");
        tdHealth.append(stBadge, hSub);

        const tdAct = document.createElement("td");
        tdAct.className = "td-right";
        const rowAct = document.createElement("div");
        rowAct.className = "row-actions";

        const testBtn = document.createElement("button");
        testBtn.type = "button";
        testBtn.className = "btn-sm";
        testBtn.textContent = "Test";
        testBtn.disabled = m.status === "EXPIRED_REMOVED";
        testBtn.addEventListener("click", async () => {
          setButtonLoading(testBtn, true, "…");
          try {
            const res = await api("/admin/api/ai-control/test-model", {
              method: "POST",
              body: { modelId: m.modelId, force: true }
            });
            const p = res.probe || {};
            showToast(
              p.ok
                ? ("PASS: " + m.modelId + " (" + p.latencyMs + "ms)")
                : ("FAIL: " + m.modelId + " — " + (p.errorReason || p.status)),
              !p.ok
            );
            await loadAiControlState();
          } catch (err) {
            showToast(err.message || "Model test failed.", true);
          } finally {
            setButtonLoading(testBtn, false, null, "Test");
          }
        });

        const curCfg = (aiCtrlState && aiCtrlState.config) || {};
        const isPinned = Boolean(curCfg.singleModelLock && curCfg.preferredModelId === m.modelId);
        const pinBtn = document.createElement("button");
        pinBtn.type = "button";
        pinBtn.className = "btn-sm " + (isPinned ? "btn-primary" : "btn-ghost");
        pinBtn.textContent = isPinned ? "Pinned ✓" : "Pin Model";
        pinBtn.disabled = m.status === "EXPIRED_REMOVED";
        pinBtn.addEventListener("click", async () => {
          setButtonLoading(pinBtn, true, "…");
          try {
            await api("/admin/api/ai-control/settings", {
              method: "POST",
              body: {
                preferredModelId: m.modelId,
                singleModelLock: true
              }
            });
            showToast("Pinned app-wide model: " + m.modelId, false);
            await loadAiControlState();
          } catch (err) {
            showToast(err.message || "Could not pin model.", true);
          } finally {
            setButtonLoading(pinBtn, false, null, isPinned ? "Pinned ✓" : "Pin Model");
          }
        });

        const toggleBtn = document.createElement("button");
        toggleBtn.type = "button";
        toggleBtn.className = "btn-sm btn-ghost";
        toggleBtn.textContent = m.adminEnabled ? "Disable" : "Enable";
        toggleBtn.addEventListener("click", async () => {
          setButtonLoading(toggleBtn, true, "…");
          try {
            await api("/admin/api/ai-control/model-config", {
              method: "POST",
              body: { modelId: m.modelId, adminEnabled: !m.adminEnabled }
            });
            showToast((!m.adminEnabled ? "Enabled " : "Disabled ") + m.modelId, false);
            await loadAiControlState();
          } catch (err) {
            showToast(err.message || "Update failed.", true);
          } finally {
            setButtonLoading(toggleBtn, false, null, m.adminEnabled ? "Disable" : "Enable");
          }
        });

        rowAct.append(testBtn, pinBtn, toggleBtn);
        tdAct.append(rowAct);
        tr.append(tdModel, tdContract, tdPrice, tdHealth, tdAct);
        tbody.append(tr);
      }
    }

    function renderAiHistoryAndAudit() {
      if (!aiCtrlState) return;
      const histList = $("ai-ctrl-history-list");
      const auditList = $("ai-ctrl-audit-list");
      const hist = Array.isArray(aiCtrlState.testHistory) ? aiCtrlState.testHistory : [];
      const audit = Array.isArray(aiCtrlState.auditLog) ? aiCtrlState.auditLog : [];
      if ($("ai-ctrl-hist-count")) $("ai-ctrl-hist-count").textContent = String(hist.length);
      if ($("ai-ctrl-audit-count")) $("ai-ctrl-audit-count").textContent = String(audit.length);

      if (histList) {
        histList.replaceChildren();
        if (!hist.length) {
          const empty = document.createElement("div");
          empty.style.padding = "16px";
          empty.style.color = "var(--text-muted)";
          empty.textContent = "No self-test records yet. Run due tests or test any model above when quota is available.";
          histList.append(empty);
        } else {
          for (const h of hist) {
            const row = document.createElement("div");
            row.className = "log-row" + (h.resultStatus === "HEALTHY" ? "" : " err");
            const main = document.createElement("div");
            main.className = "log-main";
            const head = document.createElement("div");
            head.className = "log-head";
            const cat = document.createElement("span");
            cat.className = "log-cat";
            cat.textContent = h.resultStatus;
            const tit = document.createElement("span");
            tit.textContent = h.modelId + " (" + h.testCategory + ")";
            head.append(cat, tit);
            const det = document.createElement("div");
            det.className = "log-detail";
            det.textContent = (h.responsePreview || h.errorReason || h.endpointUsed) + " · " + h.latencyMs + "ms · by " + h.triggeredBy;
            main.append(head, det);
            const tm = document.createElement("div");
            tm.className = "log-time";
            tm.textContent = formatRelative(h.createdAt);
            row.append(main, tm);
            histList.append(row);
          }
        }
      }

      if (auditList) {
        auditList.replaceChildren();
        if (!audit.length) {
          const empty = document.createElement("div");
          empty.style.padding = "16px";
          empty.style.color = "var(--text-muted)";
          empty.textContent = "No catalogue changes logged yet.";
          auditList.append(empty);
        } else {
          for (const a of audit) {
            const row = document.createElement("div");
            row.className = "log-row";
            const main = document.createElement("div");
            main.className = "log-main";
            const head = document.createElement("div");
            head.className = "log-head";
            const cat = document.createElement("span");
            cat.className = "log-cat";
            cat.textContent = a.eventType;
            const tit = document.createElement("span");
            tit.textContent = a.summary;
            head.append(cat, tit);
            main.append(head);
            const tm = document.createElement("div");
            tm.className = "log-time";
            tm.textContent = formatRelative(a.createdAt);
            row.append(main, tm);
            auditList.append(row);
          }
        }
      }
    }

    async function loadAiControlState() {
      if (navigator.onLine === false) return;
      try {
        const data = await api("/admin/api/ai-control/state");
        renderAiControlState(data);
      } catch {}
    }

    [
      "ctrl-free-only",
      "ctrl-allow-paid-fallback",
      "ctrl-text-only",
      "ctrl-single-model-lock",
      "ctrl-auto-select",
      "ctrl-free-router",
      "ctrl-response-cache",
      "ctrl-auto-summarize"
    ].forEach((id) => {
      if ($(id)) $(id).addEventListener("change", syncAiCtrlToggleBadges);
    });

    if ($("ai-analytics-refresh-btn")) {
      $("ai-analytics-refresh-btn").addEventListener("click", async function () {
        setButtonLoading(this, true, "Refreshing…");
        try {
          const res = await api("/admin/api/ai-control/analytics");
          if (res.analytics) renderAiSpendAnalytics(res.analytics);
          showToast("Refreshed AI spending & optimization metrics", false);
        } catch (err) {
          showToast(err.message || "Could not refresh analytics", true);
        } finally {
          setButtonLoading(this, false, null, "Refresh Analytics");
        }
      });
    }

    if ($("ctrl-ack-alerts-btn")) {
      $("ctrl-ack-alerts-btn").addEventListener("click", async function () {
        setButtonLoading(this, true, "Updating…");
        try {
          const res = await api("/admin/api/ai-control/alerts/ack", { method: "POST", body: {} });
          if (res.analytics) renderAiSpendAnalytics(res.analytics);
          showToast("Acknowledged " + String(res.acknowledgedCount || 0) + " alert(s)", false);
        } catch (err) {
          showToast(err.message || "Could not acknowledge alerts", true);
        } finally {
          setButtonLoading(this, false, null, "Acknowledge Alerts");
        }
      });
    }

    document.querySelectorAll("[data-key-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        aiKeyFilter = btn.getAttribute("data-key-filter") || "all";
        document.querySelectorAll("[data-key-filter]").forEach((b) => b.classList.toggle("active", b === btn));
        if (aiCtrlState) renderAiKeyPool(aiCtrlState.keyPool || [], aiCtrlState.keySummary || null, aiCtrlState.config || {});
      });
    });
    if ($("ai-keys-search")) {
      $("ai-keys-search").addEventListener("input", () => {
        if (aiCtrlState) renderAiKeyPool(aiCtrlState.keyPool || [], aiCtrlState.keySummary || null, aiCtrlState.config || {});
      });
    }

    document.querySelectorAll("[data-ai-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        aiCtrlFilter = btn.getAttribute("data-ai-filter") || "free_verified";
        document.querySelectorAll("[data-ai-filter]").forEach((b) => b.classList.toggle("active", b === btn));
        renderAiRegistryTable();
      });
    });
    if ($("ai-ctrl-contract-filter")) $("ai-ctrl-contract-filter").addEventListener("change", renderAiRegistryTable);
    if ($("ai-ctrl-search")) $("ai-ctrl-search").addEventListener("input", renderAiRegistryTable);

    async function applyAiControlPreset(presetName, btnEl, defaultLabel) {
      clearNotice("ai-ctrl-notice");
      setButtonLoading(btnEl, true, "Applying…");
      try {
        const isUltra = presetName === "ultra_saver";
        const res = await api("/admin/api/ai-control/settings", {
          method: "POST",
          body: {
            freeOnlyMode: true,
            allowPaidFallback: false,
            textOnlyMode: true,
            singleModelLock: false,
            autoSelectEnabled: true,
            useOpenRouterFreeRouter: true,
            responseCacheEnabled: true,
            autoSummarizeEnabled: true,
            summarizeEveryMessages: isUltra ? 10 : 12,
            maxInputTokensPerRequest: isUltra ? 3600 : 4500,
            maxOutputTokensDefault: isUltra ? 320 : 450,
            testFrequencyMinutes: 1440,
            maxTestsPerCycle: 1
          }
        });
        notice(
          "ai-ctrl-notice",
          (isUltra ? "Applied Ultra Token Saver preset" : "Applied Balanced Free Pool preset") +
            " (Free-Only ON · Text-Only ON · Cache ON · Max Out: " + (res.config ? res.config.maxOutputTokensDefault : 320) + ").",
          false
        );
        showToast("Updated AI preset", false);
        await loadAiControlState();
      } catch (err) {
        notice("ai-ctrl-notice", err.message || "Could not apply preset.", true);
      } finally {
        setButtonLoading(btnEl, false, null, defaultLabel);
      }
    }
    if ($("preset-ultra-saver")) {
      $("preset-ultra-saver").addEventListener("click", function () {
        void applyAiControlPreset("ultra_saver", this, "One-Click: Ultra Token Saver (Fast Free Text)");
      });
    }
    if ($("preset-balanced-free")) {
      $("preset-balanced-free").addEventListener("click", function () {
        void applyAiControlPreset("balanced_free", this, "One-Click: Balanced Free Pool");
      });
    }

    if ($("ctrl-save-btn")) {
      $("ctrl-save-btn").addEventListener("click", async function () {
        clearNotice("ai-ctrl-notice");
        setButtonLoading(this, true, "Saving…");
        try {
          const freeOnlyMode = $("ctrl-free-only") ? $("ctrl-free-only").checked : true;
          const allowPaidFallback = !freeOnlyMode && ($("ctrl-allow-paid-fallback") ? $("ctrl-allow-paid-fallback").checked : false);
          const numOr = (id, fb) => {
            const el = $(id);
            if (!el) return fb;
            const n = Number(el.value);
            return Number.isFinite(n) ? n : fb;
          };
          const res = await api("/admin/api/ai-control/settings", {
            method: "POST",
            body: {
              freeOnlyMode,
              allowPaidFallback,
              textOnlyMode: $("ctrl-text-only") ? $("ctrl-text-only").checked : true,
              singleModelLock: $("ctrl-single-model-lock") ? $("ctrl-single-model-lock").checked : false,
              autoSelectEnabled: $("ctrl-auto-select") ? $("ctrl-auto-select").checked : true,
              useOpenRouterFreeRouter: $("ctrl-free-router") ? $("ctrl-free-router").checked : true,
              responseCacheEnabled: $("ctrl-response-cache") ? $("ctrl-response-cache").checked : true,
              autoSummarizeEnabled: $("ctrl-auto-summarize") ? $("ctrl-auto-summarize").checked : true,
              summarizeEveryMessages: numOr("ctrl-summarize-every", 12),
              maxInputTokensPerRequest: numOr("ctrl-max-in-tokens", 4500),
              maxOutputTokensDefault: numOr("ctrl-max-out-tokens", 450),
              globalDailyBudgetUsd: numOr("ctrl-daily-usd", 0.5),
              globalMonthlyBudgetUsd: numOr("ctrl-monthly-usd", 5.0),
              globalDailyRequestCap: numOr("ctrl-daily-req-cap", 2500),
              perUserDailyRequestCap: numOr("ctrl-user-req-cap", 150),
              perUserDailyBudgetUsd: numOr("ctrl-user-usd", 0.15),
              testFrequencyMinutes: Number($("ctrl-test-freq") ? $("ctrl-test-freq").value : 1440) || 1440,
              maxTestsPerCycle: Number($("ctrl-max-probes") ? $("ctrl-max-probes").value : 1) || 1,
              preferredModelId: $("ctrl-preferred-model") ? ($("ctrl-preferred-model").value || null) : null
            }
          });
          notice(
            "ai-ctrl-notice",
            "Saved AI Control settings (Free-Only: " + (res.config.freeOnlyMode ? "ON" : "OFF") +
              " · Paid Fallback: " + (res.config.allowPaidFallback ? "ON" : "OFF") +
              " · Cache: " + (res.config.responseCacheEnabled ? "ON" : "OFF") +
              (res.config.singleModelLock && res.config.preferredModelId ? (" · Locked: " + res.config.preferredModelId) : "") + ").",
            false
          );
          showToast("Saved AI Control Center settings", false);
          await loadAiControlState();
        } catch (err) {
          notice("ai-ctrl-notice", err.message || "Could not save AI Control settings.", true);
        } finally {
          setButtonLoading(this, false, null, "Save AI Control Settings");
        }
      });
    }

    if ($("ai-ctrl-sync-btn")) {
      $("ai-ctrl-sync-btn").addEventListener("click", async function () {
        clearNotice("ai-ctrl-notice");
        setButtonLoading(this, true, "Syncing…");
        try {
          const res = await api("/admin/api/ai-control/refresh-catalog", { method: "POST", body: {} });
          const s = res.sync || {};
          notice(
            "ai-ctrl-notice",
            res.ok
              ? ("Catalogue synced: " + (s.verifiedFreeCount || 0) + " verified free models, " + (s.initialCandidatesVerified || 0) + "/25 initial candidates found.")
              : (s.error || "OpenRouter sync failed."),
            !res.ok
          );
          showToast(res.ok ? ("Synced " + (s.verifiedFreeCount || 0) + " free models") : "Sync error", !res.ok);
          await loadAiControlState();
        } catch (err) {
          notice("ai-ctrl-notice", err.message || "Catalogue sync failed.", true);
        } finally {
          setButtonLoading(this, false, null, "Refresh OpenRouter Catalogue");
        }
      });
    }

    if ($("ctrl-quota-btn")) {
      $("ctrl-quota-btn").addEventListener("click", async function () {
        clearNotice("ai-ctrl-notice");
        setButtonLoading(this, true, "Checking…");
        try {
          await api("/admin/api/ai-control/refresh-quota", { method: "POST", body: {} });
          showToast("Refreshed live OpenRouter quota", false);
          await loadAiControlState();
        } catch (err) {
          notice("ai-ctrl-notice", err.message || "Quota check failed.", true);
        } finally {
          setButtonLoading(this, false, null, "Refresh Live Quota");
        }
      });
    }

    if ($("ai-ctrl-test-due-btn")) {
      $("ai-ctrl-test-due-btn").addEventListener("click", async function () {
        clearNotice("ai-ctrl-notice");
        setButtonLoading(this, true, "Probing…");
        try {
          const res = await api("/admin/api/ai-control/test-due", { method: "POST", body: {} });
          if (res.skippedReason) {
            notice("ai-ctrl-notice", res.skippedReason, false);
            showToast(res.skippedReason, false);
          } else {
            const msg = "Self-test finished: " + (res.ranCount || 0) + " ran (" + (res.passedCount || 0) + " healthy, " + (res.failedCount || 0) + " failed).";
            notice("ai-ctrl-notice", msg, false);
            showToast(msg, false);
          }
          await loadAiControlState();
        } catch (err) {
          notice("ai-ctrl-notice", err.message || "Self-test cycle failed.", true);
        } finally {
          setButtonLoading(this, false, null, "Run Due Tests");
        }
      });
    }

    if ($("ai-keys-file-input")) {
      $("ai-keys-file-input").addEventListener("change", async function () {
        const file = this.files && this.files[0];
        if (!file) return;
        if (file.size > 512 * 1024) {
          notice("ai-keys-notice", "That file is too large. Please upload a .txt file under 512 KB.", true);
          this.value = "";
          return;
        }
        const text = await file.text();
        await submitAndTestOpenRouterKeysText(text, file.name);
      });
    }

    if ($("ai-keys-dropzone")) {
      const dz = $("ai-keys-dropzone");
      dz.addEventListener("dragover", (e) => {
        e.preventDefault();
        dz.classList.add("dragover");
      });
      dz.addEventListener("dragleave", () => dz.classList.remove("dragover"));
      dz.addEventListener("drop", async (e) => {
        e.preventDefault();
        dz.classList.remove("dragover");
        const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (!file) return;
        if (file.size > 512 * 1024) {
          notice("ai-keys-notice", "That file is too large. Please upload a .txt file under 512 KB.", true);
          return;
        }
        const text = await file.text();
        await submitAndTestOpenRouterKeysText(text, file.name);
      });
    }

    if ($("ai-keys-save-btn")) {
      $("ai-keys-save-btn").addEventListener("click", async function () {
        const raw = $("ai-keys-paste-input") ? $("ai-keys-paste-input").value : "";
        setButtonLoading(this, true, "Saving & Checking…");
        try {
          await submitAndTestOpenRouterKeysText(raw, "pasted keys");
        } finally {
          setButtonLoading(this, false, null, "Save & Test Keys (0 Credits)");
        }
      });
    }

    if ($("ai-keys-test-all-btn")) {
      $("ai-keys-test-all-btn").addEventListener("click", async function () {
        clearNotice("ai-keys-notice");
        setButtonLoading(this, true, "Checking…");
        try {
          const res = await api("/admin/api/ai-control/keys/test-all", { method: "POST", body: {} });
          const msg =
            "Checked " + String(res.testedCount || 0) + " key(s) with 0 credits: " +
            String(res.activeCount || 0) + " active, " +
            String(res.exhaustedCount || 0) + " daily-exhausted, " +
            String(res.invalidCount || 0) + " invalid.";
          notice("ai-keys-notice", msg, false);
          showToast(msg, false);
          await loadAiControlState();
        } catch (err) {
          notice("ai-keys-notice", err.message || "Could not check keys.", true);
        } finally {
          setButtonLoading(this, false, null, "Re-Check All Keys (0 Credits)");
        }
      });
    }

    /* ===== PHONE CONTACTS IMPORT (.vcf / .csv / Contact Picker API) ===== */
    (function initPhoneContactsImport() {
      const supportEl = $("phone-import-support");
      const hasContactPicker = Boolean(navigator.contacts && typeof navigator.contacts.select === "function");
      if (supportEl) {
        supportEl.textContent = hasContactPicker
          ? "Phone picker + .vcf/.csv ready"
          : "Use .vcf/.csv upload or paste (picker is Chrome Android only)";
      }

      function parseVcfContacts(text) {
        const blocks = String(text || "").split(/BEGIN:VCARD/i);
        const list = [];
        for (const block of blocks) {
          if (!block || !/END:VCARD/i.test(block)) continue;
          const unfolded = block.replace(/\\r\\n[ \\t]/g, "").replace(/\\n[ \\t]/g, "");
          const lines = unfolded.split(/\\r?\\n/);
          let fn = "";
          const tels = [];
          for (const rawLine of lines) {
            const idx = rawLine.indexOf(":");
            if (idx === -1) continue;
            const key = rawLine.slice(0, idx).toUpperCase();
            const val = rawLine.slice(idx + 1).trim();
            if (!val) continue;
            if (key === "FN" || key.startsWith("FN;")) {
              fn = val;
            } else if (key === "TEL" || key.startsWith("TEL;")) {
              tels.push(val);
            }
          }
          for (const tel of tels) {
            list.push({ name: fn || undefined, phone: tel });
          }
        }
        return list;
      }

      function parseDelimitedOrTextContacts(text) {
        const trimmed = String(text || "").trim();
        if (!trimmed) return [];
        if (/BEGIN:VCARD/i.test(trimmed)) return parseVcfContacts(trimmed);
        const lines = trimmed.split(/\\r?\\n/).map((l) => l.trim()).filter(Boolean);
        const out = [];
        for (const line of lines) {
          if (/^name[,;\\t]/i.test(line) && /phone|tel|number/i.test(line)) continue;
          const parts = line.split(/[,;\\t|]/).map((s) => s.trim().replace(/^["']|["']$/g, ""));
          if (parts.length >= 2) {
            const p0HasDigits = (parts[0].replace(/\\D/g, "").length >= 7) && !/[a-z]/i.test(parts[0]);
            const phone = p0HasDigits ? parts[0] : parts[1];
            const name = p0HasDigits ? parts[1] : parts[0];
            if (phone) out.push({ name: name || undefined, phone });
          } else {
            const digits = line.replace(/\\D/g, "");
            if (digits.length >= 7) out.push({ phone: line });
          }
        }
        return out;
      }

      async function submitImportedContacts(contacts, sourceLabel) {
        clearNotice("phone-import-notice");
        const userId = selectedDirectoryUserId || ($("dir-user-select") ? $("dir-user-select").value : "");
        if (!userId) {
          notice("phone-import-notice", "Select a user in the dropdown at the top first.", true);
          return;
        }
        if (!Array.isArray(contacts) || contacts.length === 0) {
          notice("phone-import-notice", "No valid phone numbers were found in " + sourceLabel + ".", true);
          return;
        }
        const user = platformUsers.find((u) => u.id === userId);
        const defaultCountryCode = ($("import-default-cc") ? $("import-default-cc").value : "254").replace(/\\D/g, "") || "254";
        const out = await api("/admin/api/contacts/import", {
          method: "POST",
          body: {
            userId,
            sessionId: user && user.sessionId ? user.sessionId : undefined,
            defaultCountryCode,
            contacts: contacts.slice(0, 500)
          }
        });
        const msg =
          "Imported from " + sourceLabel + ": " +
          String(out.imported || 0) + " added, " +
          String(out.updated || 0) + " updated, " +
          String(out.skipped || 0) + " skipped.";
        notice("phone-import-notice", msg, false);
        showToast(msg, false);
        await loadDirectoryContacts();
      }

      if ($("pick-phone-contacts-btn")) {
        $("pick-phone-contacts-btn").addEventListener("click", async function () {
          clearNotice("phone-import-notice");
          if (!hasContactPicker) {
            notice("phone-import-notice", "Native phone contact picker requires Chrome/WebView on Android over HTTPS. On iPhone or desktop, upload a .vcf file or paste numbers below.", true);
            return;
          }
          setButtonLoading(this, true, "Opening phonebook…");
          try {
            const picked = await navigator.contacts.select(["name", "tel"], { multiple: true });
            const flattened = [];
            for (const item of (picked || [])) {
              const displayName = Array.isArray(item.name) && item.name[0] ? String(item.name[0]).trim() : undefined;
              const tels = Array.isArray(item.tel) ? item.tel : [];
              for (const tel of tels) {
                if (tel) flattened.push({ name: displayName, phone: String(tel) });
              }
            }
            await submitImportedContacts(flattened, "phone contact picker");
          } catch (err) {
            notice("phone-import-notice", (err && err.message) || "Contact picker cancelled or unavailable.", true);
          } finally {
            setButtonLoading(this, false, null, "Pick From Phone Contacts");
          }
        });
      }

      if ($("import-contacts-file")) {
        $("import-contacts-file").addEventListener("change", async function () {
          const file = this.files && this.files[0];
          if (!file) return;
          if (file.size > 2 * 1024 * 1024) {
            notice("phone-import-notice", "Contacts file exceeds 2 MB limit.", true);
            return;
          }
          const text = await file.text();
          const parsed = parseDelimitedOrTextContacts(text);
          if ($("import-contacts-paste") && parsed.length > 0) {
            $("import-contacts-paste").value = parsed.slice(0, 120).map((c) => (c.name ? (c.name + ", " + c.phone) : c.phone)).join("\\n");
          }
          try {
            await submitImportedContacts(parsed, file.name);
          } catch (err) {
            notice("phone-import-notice", err.message || "Could not import contacts file.", true);
          }
        });
      }

      if ($("import-paste-contacts-btn")) {
        $("import-paste-contacts-btn").addEventListener("click", async function () {
          const raw = $("import-contacts-paste") ? $("import-contacts-paste").value : "";
          const parsed = parseDelimitedOrTextContacts(raw);
          setButtonLoading(this, true, "Importing…");
          try {
            await submitImportedContacts(parsed, "pasted list");
          } catch (err) {
            notice("phone-import-notice", err.message || "Could not import contacts.", true);
          } finally {
            setButtonLoading(this, false, null, "Import Uploaded / Pasted Contacts");
          }
        });
      }
    })();

    /* ===== WORKER INTELLIGENCE CENTER ===== */
    let workerIntelState = null;
    let intelRouteFilter = "all";
    const intelRouteTestResults = new Map();

    function renderWorkerIntelState() {
      if (!workerIntelState) return;
      const cfg = workerIntelState.config || {};
      const disc = workerIntelState.discovery || {};
      const health = disc.health || workerIntelState.localTelemetry || {};
      const stages = health.stateStages || {
        workerProcessOnline: true,
        databaseConnected: Boolean(workerIntelState.localTelemetry),
        workerLeaseAcquired: Boolean(workerIntelState.localTelemetry && workerIntelState.localTelemetry.workerLeaseAcquired),
        whatsappSessionInitialized: false,
        whatsappAuthenticated: false,
        whatsappConnected: false,
        messageProcessingOperational: false
      };

      if ($("intel-worker-url") && document.activeElement !== $("intel-worker-url")) {
        $("intel-worker-url").value = cfg.workerUrl || "";
      }
      if ($("intel-worker-label") && document.activeElement !== $("intel-worker-label")) {
        $("intel-worker-label").value = cfg.label || "Railway Production Worker";
      }

      const overall = disc.overallStatus || (stages.workerLeaseAcquired && stages.databaseConnected ? "healthy" : "degraded");
      if ($("intel-conn-badge")) {
        $("intel-conn-badge").className = "ai-badge " + (overall === "healthy" ? "ok" : overall === "degraded" ? "warn" : "err");
        $("intel-conn-badge").textContent = overall.toUpperCase();
      }
      if ($("intel-meta-target")) {
        $("intel-meta-target").textContent = (disc.targetUrl || cfg.workerUrl || "self://127.0.0.1") + " · " + (workerIntelState.instanceId || "");
      }
      if ($("intel-meta-version")) {
        const cs = disc.compatibilitySummary || {};
        $("intel-meta-version").textContent =
          "v" + (disc.workerVersion || workerIntelState.workerVersion || "—") +
          " · " + (cs.compatible || 0) + "/" + (cs.totalChecked || 0) + " contract routes OK";
      }
      if ($("intel-meta-verified")) {
        $("intel-meta-verified").textContent = disc.checkedAt ? new Date(disc.checkedAt).toLocaleString() : (cfg.lastVerifiedAt ? new Date(cfg.lastVerifiedAt).toLocaleString() : "Never");
      }
      if ($("intel-meta-error")) {
        $("intel-meta-error").textContent = Array.isArray(disc.errors) && disc.errors.length ? disc.errors.join(" | ") : "No transport or HMAC auth errors";
      }

      const stageDefs = [
        ["workerProcessOnline", "1. Process Online", "HTTP server listening"],
        ["databaseConnected", "2. Neon Database", "PostgreSQL reachable"],
        ["workerLeaseAcquired", "3. Worker Lease", "Exclusive leader lock"],
        ["whatsappSessionInitialized", "4. WA Initialized", "Baileys socket allocated"],
        ["whatsappAuthenticated", "5. WA Authenticated", "Registered creds valid"],
        ["whatsappConnected", "6. WA Connected", "Live WhatsApp link open"],
        ["messageProcessingOperational", "7. Message Pipeline", "Inbound/outbound active"]
      ];
      if ($("intel-stages-grid")) {
        $("intel-stages-grid").innerHTML = stageDefs.map(([k, title, sub]) => {
          const active = Boolean(stages[k]);
          return (
            '<div class="stage-card ' + (active ? "ok" : "warn") + '">' +
              '<div style="display:flex;justify-content:space-between;gap:8px;align-items:center">' +
                '<span class="stage-card-title">' + escHtml(title) + "</span>" +
                '<span class="ai-badge ' + (active ? "ok" : "warn") + '">' + (active ? "ACTIVE" : "IDLE / OFF") + "</span>" +
              "</div>" +
              '<span class="stage-card-sub">' + escHtml(sub) + "</span>" +
            "</div>"
          );
        }).join("");
      }

      const leaseObj = health.lease || workerIntelState.leaseOwner || {};
      const sessionsObj = health.sessions || (workerIntelState.localTelemetry && workerIntelState.localTelemetry.sessions) || {};
      const queuesObj = health.queues || {};
      const msgObj = health.messageProcessing || {};
      const memObj = workerIntelState.memory || health.memory || {};
      const uptimeSec = Number(health.uptimeSec || 0);

      if ($("intel-lease-badge")) {
        $("intel-lease-badge").textContent = leaseObj.ownerId ? ("Owner: " + leaseObj.ownerId + " · Token #" + (leaseObj.fencingToken || 0)) : "No lease owner";
      }
      if ($("intel-kpi-lease")) {
        $("intel-kpi-lease").textContent = stages.workerLeaseAcquired ? ("LEADER #" + (leaseObj.fencingToken || 0)) : "STANDBY";
      }
      if ($("intel-kpi-lease-sub")) {
        $("intel-kpi-lease-sub").textContent = leaseObj.expiresAtIso ? ("Expires " + new Date(leaseObj.expiresAtIso).toLocaleTimeString()) : "No expiry info";
      }
      if ($("intel-kpi-sessions")) {
        $("intel-kpi-sessions").textContent = String(sessionsObj.connected || 0) + " / " + String(sessionsObj.desired || 0);
      }
      if ($("intel-kpi-sessions-sub")) {
        $("intel-kpi-sessions-sub").textContent = "Reconnecting: " + String(sessionsObj.reconnecting || 0) + " · Degraded: " + String(sessionsObj.degraded || 0);
      }
      if ($("intel-kpi-queues")) {
        $("intel-kpi-queues").textContent = String(queuesObj.pendingJobs || 0) + " jobs · " + String(queuesObj.pendingOutboundDue || 0) + " due";
      }
      if ($("intel-kpi-queues-sub")) {
        $("intel-kpi-queues-sub").textContent = "In: " + String(msgObj.inboundTotal || 0) + " · Out: " + String(msgObj.outboundTotal || 0);
      }
      if ($("intel-kpi-memory")) {
        $("intel-kpi-memory").textContent = String(memObj.rssMb || 0) + " MB RSS";
      }
      if ($("intel-kpi-memory-sub")) {
        $("intel-kpi-memory-sub").textContent = "Heap: " + String(memObj.heapUsedMb || 0) + " MB · Up " + Math.floor(uptimeSec / 60) + "m";
      }

      renderWorkerIntelRoutes();
      renderWorkerIntelReports();
      renderWorkerIntelHistory();
    }

    function renderWorkerIntelRoutes() {
      const tbody = $("intel-routes-tbody");
      if (!tbody || !workerIntelState) return;
      const disc = workerIntelState.discovery || {};
      const items = Array.isArray(disc.routeCompatibility) && disc.routeCompatibility.length
        ? disc.routeCompatibility
        : (workerIntelState.manifestRoutes || []).map((r) => ({
            id: r.id,
            path: r.path,
            method: r.method,
            auth: r.auth,
            category: r.category,
            safety: r.safety,
            compatibility: "compatible",
            notes: r.summary
          }));

      const q = ($("intel-route-search") ? $("intel-route-search").value : "").trim().toLowerCase();
      const filtered = items.filter((r) => {
        if (intelRouteFilter === "read_only_safe" && r.safety !== "read_only_safe") return false;
        if (intelRouteFilter === "compatible" && r.compatibility !== "compatible") return false;
        if (intelRouteFilter === "issues" && r.compatibility === "compatible") return false;
        if (q) {
          const hay = (r.path + " " + r.method + " " + (r.category || "") + " " + (r.notes || "")).toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      if ($("intel-route-summary")) {
        const cs = disc.compatibilitySummary || {};
        $("intel-route-summary").textContent =
          String(items.length) + " routes · " + String(cs.compatible || items.length) + " compatible · " + String(cs.missing || 0) + " missing";
      }

      tbody.replaceChildren();
      if (!filtered.length) {
        const tr = document.createElement("tr");
        tr.innerHTML = '<td colspan="5" style="text-align:center;padding:22px;color:var(--text-muted)">No routes match the current filter.</td>';
        tbody.append(tr);
        return;
      }

      for (const r of filtered) {
        const probe = intelRouteTestResults.get(r.id);
        const tr = document.createElement("tr");

        const tdPath = document.createElement("td");
        tdPath.innerHTML = '<span class="ai-badge accent">' + escHtml(r.method) + "</span> <code>" + escHtml(r.path) + "</code>";

        const tdAuth = document.createElement("td");
        tdAuth.innerHTML =
          '<span class="ai-badge">' + escHtml(r.auth) + "</span> " +
          (r.safety === "read_only_safe"
            ? '<span class="ai-badge ok">READ SAFE</span>'
            : '<span class="ai-badge warn">WRITE GUARD</span>');

        const tdCompat = document.createElement("td");
        const cCls = r.compatibility === "compatible" ? "ok" : r.compatibility === "missing" || r.compatibility === "incompatible" ? "err" : "warn";
        tdCompat.innerHTML = '<span class="ai-badge ' + cCls + '">' + escHtml(String(r.compatibility || "compatible").toUpperCase()) + "</span>";

        const tdNotes = document.createElement("td");
        tdNotes.style.fontSize = "12.5px";
        tdNotes.textContent = probe
          ? ((probe.ok ? "PASS " : "FAIL ") + (probe.status ? ("HTTP " + probe.status + " ") : "") + "(" + probe.latencyMs + "ms): " + probe.summary)
          : (r.notes || "");
        if (probe) tdNotes.style.color = probe.ok ? "#34d399" : "var(--danger-text)";

        const tdAct = document.createElement("td");
        tdAct.className = "th-right";
        if (r.safety === "read_only_safe" && r.method !== "WS") {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "btn-sm";
          btn.textContent = "Test";
          btn.addEventListener("click", async () => {
            setButtonLoading(btn, true, "…");
            try {
              const wUrl = $("intel-worker-url") ? $("intel-worker-url").value.trim() : "";
              const res = await api("/admin/api/worker-intel/test-route", {
                method: "POST",
                body: { routeId: r.id, path: r.path, method: r.method, workerUrl: wUrl || undefined }
              });
              intelRouteTestResults.set(r.id, res.result);
              renderWorkerIntelRoutes();
            } catch (err) {
              showToast(err.message || "Route probe failed", true);
            } finally {
              setButtonLoading(btn, false, null, "Test");
            }
          });
          tdAct.append(btn);
        } else {
          tdAct.innerHTML = '<span style="font-size:12px;color:var(--text-dim)">Protected</span>';
        }

        tr.append(tdPath, tdAuth, tdCompat, tdNotes, tdAct);
        tbody.append(tr);
      }
    }

    function renderWorkerIntelReports() {
      const box = $("intel-reports-list");
      if (!box || !workerIntelState) return;
      const reports = Array.isArray(workerIntelState.reports) ? workerIntelState.reports : [];
      if ($("intel-ai-badge")) {
        const openCount = reports.filter((r) => r.status === "open" || r.status === "patch_ready").length;
        $("intel-ai-badge").textContent = String(openCount) + " open · " + String(reports.length) + " total";
      }

      box.replaceChildren();
      if (!reports.length) {
        const empty = document.createElement("p");
        empty.style.color = "var(--text-muted)";
        empty.style.fontSize = "13.5px";
        empty.textContent = 'No engineering reports generated yet. Run "Deterministic Audit (0 Credits)" or "Analyze With AI (Text Only)" above.';
        box.append(empty);
        return;
      }

      for (const rep of reports) {
        const card = document.createElement("div");
        card.className = "intel-report-card";
        const sevCls = rep.severity === "critical" || rep.severity === "high" ? "err" : rep.severity === "medium" ? "warn" : "ok";
        const stCls = rep.status === "applied" ? "ok" : rep.status === "patch_ready" ? "accent" : rep.status === "dismissed" ? "" : "warn";

        const head = document.createElement("div");
        head.style.display = "flex";
        head.style.flexWrap = "wrap";
        head.style.justifyContent = "space-between";
        head.style.gap = "8px";
        head.innerHTML =
          '<strong style="font-size:14.5px">' + escHtml(rep.title) + "</strong>" +
          '<div style="display:flex;gap:6px;flex-wrap:wrap">' +
            '<span class="ai-badge ' + sevCls + '">' + escHtml(String(rep.severity).toUpperCase()) + "</span>" +
            '<span class="ai-badge ' + stCls + '">' + escHtml(String(rep.status).toUpperCase()) + "</span>" +
            (rep.modelUsed ? ('<span class="ai-badge">' + escHtml(rep.modelUsed) + "</span>") : "") +
          "</div>";

        const cause = document.createElement("div");
        cause.style.fontSize = "13px";
        cause.style.color = "var(--text-secondary)";
        cause.textContent = "Root Cause: " + rep.rootCause;

        const fix = document.createElement("div");
        fix.style.fontSize = "12.5px";
        fix.style.color = "var(--text-muted)";
        fix.textContent = "Recommended Fix: " + rep.recommendedFix + (Array.isArray(rep.affectedFiles) && rep.affectedFiles.length ? (" · Files: " + rep.affectedFiles.join(", ")) : "");

        card.append(head, cause, fix);

        if (rep.patchDiff) {
          const pre = document.createElement("pre");
          pre.className = "diff-pre";
          pre.textContent = rep.patchDiff;
          card.append(pre);
        }

        const actions = document.createElement("div");
        actions.className = "actions";
        actions.style.marginTop = "4px";

        if (rep.status !== "applied" && rep.status !== "dismissed") {
          if (!rep.patchDiff) {
            const genBtn = document.createElement("button");
            genBtn.type = "button";
            genBtn.className = "btn-sm";
            genBtn.textContent = "Generate Patch (Text AI)";
            genBtn.addEventListener("click", async () => {
              setButtonLoading(genBtn, true, "Drafting…");
              try {
                const res = await api("/admin/api/worker-intel/ai-generate-patch", {
                  method: "POST",
                  body: { reportId: rep.id }
                });
                notice("intel-ai-notice", res.ok ? "Patch staged for your review below." : (res.error || "Could not stage patch."), !res.ok);
                await loadWorkerIntelState();
              } catch (err) {
                notice("intel-ai-notice", err.message || "Patch generation failed.", true);
              } finally {
                setButtonLoading(genBtn, false, null, "Generate Patch (Text AI)");
              }
            });
            actions.append(genBtn);
          } else {
            const applyBtn = document.createElement("button");
            applyBtn.type = "button";
            applyBtn.className = "btn-sm btn-primary";
            applyBtn.textContent = "Approve & Apply Patch";
            applyBtn.addEventListener("click", async () => {
              if (!applyBtn.dataset.confirmPending) {
                applyBtn.dataset.confirmPending = "1";
                applyBtn.textContent = "Click Again to Confirm Apply";
                setTimeout(() => {
                  delete applyBtn.dataset.confirmPending;
                  applyBtn.textContent = "Approve & Apply Patch";
                }, 4000);
                return;
              }
              setButtonLoading(applyBtn, true, "Applying…");
              try {
                const res = await api("/admin/api/worker-intel/ai-apply-patch", {
                  method: "POST",
                  body: { reportId: rep.id, confirmed: true }
                });
                notice("intel-ai-notice", res.message || "Patch applied.", !res.ok);
                showToast(res.ok ? "Approved patch applied" : "Patch failed", !res.ok);
                await loadWorkerIntelState();
              } catch (err) {
                notice("intel-ai-notice", err.message || "Patch apply failed.", true);
              } finally {
                setButtonLoading(applyBtn, false, null, "Approve & Apply Patch");
              }
            });
            actions.append(applyBtn);
          }

          const disBtn = document.createElement("button");
          disBtn.type = "button";
          disBtn.className = "btn-sm btn-ghost";
          disBtn.textContent = "Dismiss";
          disBtn.addEventListener("click", async () => {
            try {
              await api("/admin/api/worker-intel/ai-dismiss", { method: "POST", body: { reportId: rep.id } });
              await loadWorkerIntelState();
            } catch {}
          });
          actions.append(disBtn);
        }

        if (actions.childElementCount > 0) card.append(actions);
        box.append(card);
      }
    }

    function renderWorkerIntelHistory() {
      const tbody = $("intel-history-tbody");
      if (!tbody || !workerIntelState) return;
      const list = Array.isArray(workerIntelState.history) ? workerIntelState.history : [];
      if ($("intel-history-meta")) $("intel-history-meta").textContent = String(list.length) + " events";
      tbody.replaceChildren();
      if (!list.length) {
        tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;padding:20px;color:var(--text-muted)">No integration events recorded yet.</td></tr>';
        return;
      }
      for (const h of list) {
        const tr = document.createElement("tr");
        const stCls = h.overallStatus === "healthy" ? "ok" : h.overallStatus === "degraded" ? "warn" : h.overallStatus === "offline" || h.overallStatus === "auth_error" ? "err" : "";
        tr.innerHTML =
          '<td class="tabular">' + escHtml(new Date(h.createdAt).toLocaleString()) + "</td>" +
          '<td><code>' + escHtml(h.eventType) + "</code></td>" +
          '<td><span class="ai-badge ' + stCls + '">' + escHtml(String(h.overallStatus || "unknown").toUpperCase()) + "</span></td>" +
          '<td style="font-size:12px">' + escHtml(h.workerUrl || "self") + (h.workerVersion ? (" (v" + escHtml(h.workerVersion) + ")") : "") + "</td>" +
          '<td style="font-size:12.5px">' + escHtml(h.summary) + "</td>";
        tbody.append(tr);
      }
    }

    async function loadWorkerIntelState() {
      try {
        workerIntelState = await api("/admin/api/worker-intel/state");
        renderWorkerIntelState();
      } catch {
        // Ignore transient offline errors on background poll
      }
    }

    document.querySelectorAll("[data-intel-rfilter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        intelRouteFilter = btn.getAttribute("data-intel-rfilter") || "all";
        document.querySelectorAll("[data-intel-rfilter]").forEach((b) => b.classList.toggle("active", b === btn));
        renderWorkerIntelRoutes();
      });
    });
    if ($("intel-route-search")) $("intel-route-search").addEventListener("input", renderWorkerIntelRoutes);

    if ($("intel-refresh-btn")) {
      $("intel-refresh-btn").addEventListener("click", async function () {
        setButtonLoading(this, true, "Refreshing…");
        try {
          await loadWorkerIntelState();
        } finally {
          setButtonLoading(this, false, null, "Refresh Telemetry");
        }
      });
    }

    if ($("intel-save-url-btn")) {
      $("intel-save-url-btn").addEventListener("click", async function () {
        clearNotice("intel-conn-notice");
        const workerUrl = $("intel-worker-url") ? $("intel-worker-url").value.trim() : "";
        const label = $("intel-worker-label") ? $("intel-worker-label").value.trim() : "";
        setButtonLoading(this, true, "Verifying…");
        try {
          const res = await api("/admin/api/worker-intel/save-url", { method: "POST", body: { workerUrl, label } });
          notice("intel-conn-notice", "Saved URL & verified worker (" + ((res.discovery && res.discovery.overallStatus) || "checked") + ").", false);
          showToast("Saved & verified worker URL", false);
          await loadWorkerIntelState();
        } catch (err) {
          notice("intel-conn-notice", err.message || "Could not save/verify worker URL.", true);
        } finally {
          setButtonLoading(this, false, null, "Save & Auto-Verify");
        }
      });
    }

    async function runIntelDiscoverAction(btn, label) {
      clearNotice("intel-conn-notice");
      const workerUrl = $("intel-worker-url") ? $("intel-worker-url").value.trim() : "";
      setButtonLoading(btn, true, "Checking…");
      try {
        const res = await api("/admin/api/worker-intel/discover", { method: "POST", body: { workerUrl: workerUrl || undefined } });
        const d = res.discovery || {};
        notice(
          "intel-conn-notice",
          "Discovery status: " + (d.overallStatus || "unknown") + " (" +
            ((d.compatibilitySummary && d.compatibilitySummary.compatible) || 0) + " compatible routes).",
          !res.ok
        );
        await loadWorkerIntelState();
      } catch (err) {
        notice("intel-conn-notice", err.message || "Worker discovery failed.", true);
      } finally {
        setButtonLoading(btn, false, null, label);
      }
    }

    if ($("intel-discover-btn")) {
      $("intel-discover-btn").addEventListener("click", function () { void runIntelDiscoverAction(this, "Discover Routes"); });
    }
    if ($("intel-test-conn-btn")) {
      $("intel-test-conn-btn").addEventListener("click", function () { void runIntelDiscoverAction(this, "Test Connection"); });
    }

    if ($("intel-reconnect-diag-btn")) {
      $("intel-reconnect-diag-btn").addEventListener("click", async function () {
        clearNotice("intel-conn-notice");
        const workerUrl = $("intel-worker-url") ? $("intel-worker-url").value.trim() : "";
        setButtonLoading(this, true, "Testing sockets…");
        try {
          const res = await api("/admin/api/worker-intel/reconnect-diagnostics", { method: "POST", body: { workerUrl: workerUrl || undefined } });
          const ps = res.pingSweep || {};
          notice("intel-conn-notice", "Reconnect diagnostics: " + (ps.alive || 0) + " alive, " + (ps.recovered || 0) + " recovered, " + (ps.failed || 0) + " failed.", false);
          await loadWorkerIntelState();
        } catch (err) {
          notice("intel-conn-notice", err.message || "Reconnect diagnostics failed.", true);
        } finally {
          setButtonLoading(this, false, null, "Reconnect Diagnostics");
        }
      });
    }

    if ($("intel-run-diag-btn")) {
      $("intel-run-diag-btn").addEventListener("click", async function () {
        clearNotice("intel-ai-notice");
        const workerUrl = $("intel-worker-url") ? $("intel-worker-url").value.trim() : "";
        setButtonLoading(this, true, "Running safe tests…");
        try {
          const res = await api("/admin/api/worker-intel/run-diagnostics", { method: "POST", body: { workerUrl: workerUrl || undefined } });
          const st = res.safeTests || {};
          for (const r of (st.results || [])) {
            intelRouteTestResults.set(r.routeId, r);
          }
          notice("intel-ai-notice", "Safe diagnostics finished: " + (st.passedCount || 0) + " passed, " + (st.failedCount || 0) + " failed (unsigned 401 guard=" + (st.unsignedRejectionPassed ? "PASS" : "FAIL") + ").", Boolean(st.failedCount));
          await loadWorkerIntelState();
        } catch (err) {
          notice("intel-ai-notice", err.message || "Safe diagnostics failed.", true);
        } finally {
          setButtonLoading(this, false, null, "Run Safe Tests");
        }
      });
    }

    async function runIntelEngineeringAction(btn, useOpenRouter, origLabel) {
      clearNotice("intel-ai-notice");
      const workerUrl = $("intel-worker-url") ? $("intel-worker-url").value.trim() : "";
      const issueHint = $("intel-ai-hint") ? $("intel-ai-hint").value.trim() : "";
      setButtonLoading(btn, true, useOpenRouter ? "Analyzing (Text AI)…" : "Auditing (0 credits)…");
      try {
        const res = await api("/admin/api/worker-intel/ai-analyze", {
          method: "POST",
          body: { workerUrl: workerUrl || undefined, useOpenRouter, issueHint: issueHint || undefined }
        });
        notice(
          "intel-ai-notice",
          "Engineering audit saved " + ((res.savedReports && res.savedReports.length) || 0) + " report(s)" +
            (res.usedAi ? (" via " + res.modelUsed) : " (0-credit deterministic engine)") +
            (res.aiError ? (" · " + res.aiError) : ""),
          false
        );
        await loadWorkerIntelState();
      } catch (err) {
        notice("intel-ai-notice", err.message || "Engineering analysis failed.", true);
      } finally {
        setButtonLoading(btn, false, null, origLabel);
      }
    }

    if ($("intel-ai-analyze-btn")) {
      $("intel-ai-analyze-btn").addEventListener("click", function () { void runIntelEngineeringAction(this, true, "Analyze With AI (Text Only)"); });
    }
    if ($("intel-det-audit-btn")) {
      $("intel-det-audit-btn").addEventListener("click", function () { void runIntelEngineeringAction(this, false, "Deterministic Audit (0 Credits)"); });
    }

    hydrateFromLocalStorage();
    setActiveTab(activeTab, false);
    connectAdminWebSocket();
    Promise.allSettled([
      refreshHealth(),
      refreshOverview(),
      flushOfflineQueue().then(() => loadProviders(editingProviderId)),
      loadAiControlState(),
      refreshWhatsApp(),
      refreshLogs(),
      loadBehaviorAndContacts(),
      loadPlatformUsers(),
      loadQueuesDirectory(),
      loadGlobalFeatureFlags(),
      loadWorkerIntelState(),
    ]);
    setInterval(autosaveTick, 2000);
    setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void refreshHealth();
    }, 10000);
    setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void Promise.allSettled([refreshOverview(), refreshWhatsApp()]);
    }, 6000);
    setInterval(() => {
      if (document.visibilityState !== "visible" || !logsLivePolling) return;
      void refreshLogs();
    }, 5000);
  </script>
</body>
</html>`;
