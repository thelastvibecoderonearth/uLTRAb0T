<div align="center">

![Ultimate Bot WhatsApp Worker Banner](./docs/assets/ultimate-bot-banner.gif)

# Ultimate Bot — WhatsApp Worker & Admin Console

**Persistent Baileys WhatsApp Multi-Device Worker, Automatic Contact & Memory PDF Engine, Token-Optimized OpenRouter AI Router, Shared Neon PostgreSQL Sync & Installable PWA/WebView Admin App**

[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-ESM_Server-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![WhatsApp Baileys](https://img.shields.io/badge/Baileys-7.0_Multi--Device-25D366?style=for-the-badge&logo=whatsapp&logoColor=white)](https://github.com/WhiskeySockets/Baileys)
[![Neon PostgreSQL](https://img.shields.io/badge/Neon-Single_PostgreSQL-00E599?style=for-the-badge&logo=postgresql&logoColor=080D0A)](https://neon.tech/)
[![PWA & WebView](https://img.shields.io/badge/PWA_%26_WebView-Installable-00E676?style=for-the-badge&logo=googlechrome&logoColor=080D0A)](#-installable-pwa--webview-support)

</div>

---

## Live Architecture Flow

<div align="center">

![Ultimate Bot Worker Pipeline](./docs/assets/worker-flow.gif)

</div>

**Ultimate Bot WhatsApp Worker** (`@workspace/api-server`) is a standalone, always-on Node.js service built to keep WhatsApp Multi-Device sessions (`@whiskeysockets/baileys`) online 24/7, share **one single Neon PostgreSQL database** with your external **Vercel Next.js** application (see [`vercel.md`](./vercel.md)), and run an installable mobile-first **PWA & WebView Admin Console**.

---

## Key Capabilities

### 1. WhatsApp Multi-Device & Reliability Engine (`session-manager.ts`, `worker-lease.ts`, `identity-resolver.ts`)
- **Pairing Code & QR Linking**: Pair any Android or iOS WhatsApp device via **8-character Pairing Code** (automatically normalizing local numbers like `07XXXXXXXX` -> `2547XXXXXXXX`) or **QR Code** rendered directly in the UI.
- **PostgreSQL Leader Lease (`worker_leader_lease`)**: Atomic server-clock PostgreSQL row locking with a monotonic `fencingToken` guarantees only one active worker manages Baileys sockets across rolling Railway deploys—preventing duplicate `440 connectionReplaced` kicks.
- **Live Typing While AI Thinks**: Immediately triggers WhatsApp `composing` presence on incoming DMs and eligible groups with a 4-second refresh heartbeat while the AI thinks, optional live streaming message edits, and guaranteed `paused` cleanup.
- **Zero-Stress Automatic Contact Syncing**: Automatically captures, normalizes, and batch-syncs contacts, chat display names, group participants, and `@lid` <-> `+phone` pairs from live WhatsApp events (`connection.open`, `messaging-history.set`, `chats.upsert`, `group-participants.update`, and `messages.upsert`) with no manual import required (while also supporting optional phonebook / `.vcf` / `.csv` import).
- **Persistent Session Restoration & Watchdog**: Encrypted Baileys credentials (`bot_connections.encrypted_creds`) and Signal keys (`whatsapp_auth_keys`) stay persisted in Neon so sessions survive restarts and `515` stream handshakes cleanly.

### 2. Token-Optimized AI Engine & Idle Memory PDFs (`ai-router.ts`, `ai-selector.ts`, `memory-pdf-service.ts`, `openrouter-*`)
- **Verified `$0` Free Text Model Routing**: Discovers and health-tests OpenRouter models with controlled low-token checks, prioritizing fast verified free text models (`nvidia/nemotron-3.5-lightning:free`, `google/gemma-4-26b-a4b-it:free`, `liquid/lfm-3-1.7b:free`) and failing over automatically across your saved OpenRouter key pool.
- **Strict Token & Credit Protection**: Uses complexity-aware history windows (`compactHistoryForComplexity`), concise system prompts, dynamic output `max_tokens` caps, incremental personality updates, and per-user/global spending limits (`4500` input / `450` output defaults).
- **Idle AI Memory PDF Archiving (`bot_memory_pdfs`)**: When the worker is idle (zero in-flight AI replies and outside the 12s recent-message cooldown), learned contact facts, preferences, mood baselines, and conversation highlights are automatically consolidated into searchable `%PDF-1.4` dossiers in Neon and indexed locally into `bot_knowledge_chunks` (`ai_memory`) using **0 OpenRouter tokens**.

### 3. Interactive `.menu`, Status Vault, View-Once & Anti-Delete (`menu-router.ts`, `feature-modules.ts`, `status-service.ts`, `vault-service.ts`)
- **10-Category Interactive `.menu` + `.allmenu`**: Supports compact (`Style 1`) and boxed (`Style 2`) layouts, public/private bot modes, and 88+ WhatsApp commands (`.model`, `.vv`, `.autoview`, `.autoreact`, `.pair`, `.schedule`, `.antilink`, `.weather`, `.poll`, `.sticker`, etc.).
- **Status Auto-View & Emoji Reactions**: Monitors non-view-once 24h statuses, auto-views or auto-reacts with configurable emojis (`single` / `rotate` / `random`), and logs reaction history.
- **View-Once & Anti-Delete Vaults**: Captures view-once media (`whatsapp_view_once_items`) and deleted messages/media (`whatsapp_deleted_messages`) to owner chat and the web vaults.

### 4. Single Shared Neon Database (`neon-auth-state.ts`, `platform-schema.ts`)
This worker shares **one Neon PostgreSQL database** (`DATABASE_URL` / `NEON_DATABASE_URL`) with the Vercel web app (see [`vercel.md`](./vercel.md) and [`VERCEL_UPDATE.md`](./VERCEL_UPDATE.md)):

| Shared Neon Table | Purpose |
| :--- | :--- |
| `users`, `sessions`, `subscriptions` | Account verification, active status, and auth tokens |
| `bot_connections`, `whatsapp_auth_keys` | Multi-tenant WhatsApp sessions and AES-256-GCM encrypted Baileys Signal keys |
| `whatsapp_lid_mappings`, `whatsapp_contacts` | Auto-synced contact directory, `@lid` <-> `+phone` resolutions, and status watch rules |
| `bot_memory_pdfs`, `bot_knowledge_docs`, `bot_knowledge_chunks` | Idle-generated AI memory `.pdf` dossiers and local RAG knowledge chunks |
| `bot_personalities`, `bot_contact_profiles`, `bot_messages` | Structured AI personas, mood/hurt radar, and deduplicated chat history |
| `whatsapp_status_preferences`, `whatsapp_status_items`, `whatsapp_status_reactions` | 24h status monitoring, auto-view/react preferences, and reaction audit logs |
| `whatsapp_view_once_items`, `whatsapp_deleted_messages` | Captured view-once media and anti-delete recovery logs |
| `bot_user_settings`, `bot_scheduled_messages`, `bot_group_warnings`, `bot_failed_messages` | Per-user preferences, scheduled sends, moderation warnings, and retry queue |
| `openrouter_api_keys`, `ai_providers`, `ai_models`, `ai_usage` | Multi-key OpenRouter pool, health scores, credit budgets, and usage logs |
| `system_settings`, `worker_jobs`, `worker_integration_history`, `worker_ai_reports` | Worker URL (`worker_config`), `worker_leader_lease`, global `feature_flags`, and Worker Intelligence Center reports |

### 5. Simplified Admin Console (`/` & `/login`) & Worker Intelligence Center
- **`GET /login`**: Standalone PIN sign-in with timing-safe verification, rate limiting, and 25-day persistent device sessions (`admin_device_sessions`).
- **`GET /`**: Guided **Easy 3-Step Control** quick-start bar, **7-Stage Live Health** monitor, **One-Click AI Token-Saver Presets**, **AI Memory PDF Archive** viewer/downloader, **Auto-Synced Contacts** + collapsible phonebook import, **OpenRouter Key Pool & 24h Quota Checker**, and **Worker Intelligence Center** route diagnostics.

### 6. Installable PWA & WebView Support
- **Web App Manifest** (`/manifest.webmanifest`) with `display: "standalone"` and PNG icons (`/pwa-192x192.png`, `/pwa-512x512.png`, `/pwa-maskable-512x512.png`, `/apple-touch-icon.png`, `/icon.svg`).
- **Service Worker** (`/service-worker.js`, `ultimate-bot-shell-v7`) handles offline shell fallback while keeping `/`, `/login`, `/health`, `/admin/api/*`, and `/internal/*` network-fresh.
- **WebView-Ready Auth**: Issues `HttpOnly; SameSite=None; Secure; Partitioned` cookies over HTTPS alongside `sessionStorage` token fallback for Android `WebView` and iOS `WKWebView`.

---

## HTTP & WebSocket API Summary

> For full Vercel Next.js App Router examples, HMAC signing helpers, SSRF checks, Phonebook Import UI, AI Memory PDF proxy routes, and Neon SQL schemas, see **[`vercel.md`](./vercel.md)** (authoritative) and **[`VERCEL_UPDATE.md`](./VERCEL_UPDATE.md)**.

### Public, Admin & Intelligence Routes
| Method & Path | Access | Description |
| :--- | :--- | :--- |
| `GET` / `HEAD /health` | Public | 7-stage worker + Neon DB telemetry (`?keepalive=1` supported) |
| `GET` / `HEAD /healthz`, `/readyz` | Public | Fast container liveness/readiness probes |
| `GET /login`, `GET /` | Public / Admin Cookie | Admin PIN login and Operations Console |
| `GET /internal/worker/manifest` | HMAC (`X-Worker-*`) | Machine-readable route manifest, capabilities & auth contract |
| `GET /internal/worker/health` | HMAC (`X-Worker-*`) | Full 7-stage telemetry, lease `fencingToken`, queues & WS stats |
| `POST /internal/worker/diagnostics` | HMAC (`X-Worker-*`) | Non-destructive diagnostic snapshot of lease, sessions & recent errors |
| `WS /internal/ws` | WS HMAC (`userId`, `ts`, `sig`) | Real-time multi-tenant push stream for Vercel dashboards |
| `GET` / `POST /admin/api/*` | Admin Session | Admin console REST API (sessions, providers, AI control, memory PDFs, contacts, worker intel, settings, features) |

### Authenticated Vercel Bridge Routes (`40` `POST /internal/whatsapp/*` Endpoints)
All calls require `X-Worker-Timestamp` (±60s) and `X-Worker-Signature` (`HMAC-SHA256(APP_SECRET, "${timestamp}.${rawBody}")`):

- **Session & Always-On**: `/connect`, `/reconnect`, `/disconnect`, `/pause`, `/ping`, `/diagnostics`, `/channel/ensure`
- **Messaging & Actions**: `/send`, `/send-media`, `/send-location`, `/send-contact`, `/react`, `/edit`, `/delete`, `/pin`, `/ephemeral`, `/read`, `/presence`, `/poll`, `/status`, `/group/metadata`, `/action`
- **Contacts & AI Memory PDFs**: `/contacts/list`, `/contacts/sync`, `/contacts/update`, `/contacts/import`, `/memory/list`, `/memory/consolidate`, `/memory/pdf`
- **Statuses, Vaults & Settings**: `/statuses/list`, `/statuses/download`, `/statuses/preferences`, `/statuses/react`, `/statuses/reactions`, `/view-once/list`, `/view-once/save`, `/anti-delete/list`, `/settings`, `/schedules`, `/retries`

---

## Environment Variables

Configure these server-side environment variables (see `.env.example`):

| Variable | Required | Description |
| :--- | :--- | :--- |
| `DATABASE_URL` / `NEON_DATABASE_URL` | **Yes** | Shared Neon PostgreSQL connection string (`?sslmode=require`). |
| `APP_SECRET` | **Yes** | Master secret shared identically with Vercel (AES-256-GCM encryption + HMAC-SHA256 auth). |
| `WORKER_SIGNING_SECRET` | Optional | Optional dedicated HMAC secret overriding `APP_SECRET` (must match on Vercel & Worker). |
| `WORKER_ADMIN_PIN` | Recommended | Admin PIN protecting `/login` and `/`. |
| `PORT` | Optional | HTTP server bind port (defaults to `3000`). |
| `LOG_LEVEL` | Optional | Pino log level (`trace`, `debug`, `info`, `warn`, `error`, `fatal`, `silent`). |

---

## Local Development & Verification

```bash
# 1. Install workspace dependencies
npm install

# 2. Typecheck all workspaces
npm run typecheck

# 3. Build production bundle
npm run build

# 4. Run development server (port 3000)
npm run dev

# 5. Start production bundle
npm run start
```

---

## Project Structure

```text
.
├── .env.example                               # Required environment variables template
├── package.json                               # Workspace scripts (typecheck, build, dev, start)
├── vercel.md                                  # Authoritative Vercel <-> Railway Worker guide
├── VERCEL_UPDATE.md                           # Full Vercel migration SQL, Auth & UI parity spec
├── docs/assets/                               # README banner & pipeline diagrams
├── artifacts/
│   └── api-server/
│       ├── build.mjs                          # esbuild production bundler
│       ├── tests/                             # Worker reliability, lease, typing, memory PDF & auto-sync tests
│       └── src/
│           ├── index.ts                       # Worker HTTP entrypoint
│           ├── lib/logger.ts                  # Pino logger
│           └── whatsapp/
│               ├── index.ts                   # HTTP + WS server, PWA routes & 40 /internal/whatsapp/* endpoints
│               ├── platform-schema.ts         # Idempotent Neon schema migrations (incl. bot_memory_pdfs)
│               ├── worker-lease.ts            # PostgreSQL server-time leader lease + fencingToken
│               ├── worker-manifest.ts         # Signed route manifest & Vercel compatibility contract
│               ├── worker-meta.ts             # Worker version, instance ID & capability flags
│               ├── worker-activity.ts         # Bounded telemetry & diagnostic event ring buffer
│               ├── worker-diagnostics.ts      # 7-stage health & non-destructive diagnostic checks
│               ├── worker-intelligence.ts     # SSRF-safe remote URL validation & Worker Intel center
│               ├── worker-ai-engineer.ts      # Deterministic invariants + text-only engineering report
│               ├── worker-jobs.ts             # Leader-gated WA_* background job queue
│               ├── session-manager.ts         # Baileys sockets, immediate typing, auto-contact sync & reconnect
│               ├── neon-auth-state.ts         # Encrypted Neon Baileys auth state (AES-256-GCM)
│               ├── identity-resolver.ts       # @lid <-> +phone resolution & contact batch sync/import
│               ├── memory-pdf-service.ts      # Idle %PDF-1.4 contact memory consolidator & local indexer
│               ├── knowledge-rag.ts           # Local PDF/text chunking & memory retrieval
│               ├── ai-router.ts               # Token-optimized prompt builder, history compactor & AI execution
│               ├── ai-selector.ts             # Complexity detection & fast verified free-model ranking
│               ├── openrouter-catalog.ts      # OpenRouter model catalogue discovery & pricing checks
│               ├── openrouter-quota.ts        # Multi-key OpenRouter pool, 24h quota checks & credit budgets
│               ├── openrouter-tester.ts       # Controlled low-token model health probing
│               ├── openrouter-gateway.ts      # Centralized OpenRouter request & failover gateway
│               ├── behavior-store.ts          # Incremental personality profiles & emotion/mood tracking
│               ├── menu-router.ts             # 10-category interactive .menu & command dispatcher
│               ├── feature-modules.ts         # Moderation, weather/math/translate, stickers & schedules
│               ├── feature-flags.ts           # Global feature switches persisted in Neon
│               ├── status-service.ts          # 24h status capture, auto-view & emoji reaction engine
│               ├── vault-service.ts           # View-once & anti-delete media/text vault storage
│               ├── user-settings.ts           # Per-user bot mode, prefix, AI overrides & schedules
│               ├── media-utils.ts             # SSRF-safe media download & buffer helpers
│               ├── ws-hub.ts                  # RFC 6455 WebSocket hub (/internal/ws, /admin/ws)
│               ├── pwa-icons.ts               # Pure-Node PNG icon generator
│               ├── admin-auth.ts              # Timing-safe PIN auth, rate limiting & WebView cookies
│               ├── admin-api.ts               # Admin console REST API handlers
│               └── admin-page.ts              # /login, / operations console & PWA service worker
└── lib/                                       # Shared workspace packages (db, api-spec, api-zod)
```
