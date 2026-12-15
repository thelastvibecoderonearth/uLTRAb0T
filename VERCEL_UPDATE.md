# Ultimate Bot v3.0.0 — Complete Worker + Vercel Sync, Login Fix & UI Upgrade Guide

> **Scope & Truthfulness Note**
> This repository (`@workspace/api-server`) is the standalone **WhatsApp Worker & Admin Operations Console** service.
> The separate **Vercel Next.js web application** lives in its own repository outside this workspace.
> Every **Worker HTTP route, WebSocket event, Neon SQL table/column, Baileys command, and auth fix** documented below is verified directly against the live worker codebase in this repository.
> Copy-paste the **Vercel Auth Fixes, Corrected API Route Handlers, Neon Schema Updates, and UI Upgrade Spec** below into your Vercel Next.js repo so both apps are 100% synchronized.

> **Authoritative Companion Guide**: See **[`vercel.md`](./vercel.md)** for the full **Worker Intelligence Center**, **7-Stage Health Contract**, **SSRF-Safe Dynamic URL Resolution**, **Phonebook Contact Import Component**, and **AI Memory PDF Proxy Routes**.

---

## 1. What Was Fixed & Upgraded in Worker v3.0.0 (Synced State)

1. **WhatsApp Worker Always-On + PostgreSQL Leader Lease (`worker-lease.ts`, `session-manager.ts`)**:
   - Coordinates multi-replica handoffs via PostgreSQL server-time `worker_leader_lease` + monotonic `fencingToken` so new deployments take over cleanly without `440 connectionReplaced` kicks.
   - Exposes 7 differentiated operational stages on `/health` and `GET /internal/worker/health`, plus 30s watchdog sweeps, 2m presence checks, 3m fleet keep-alive, and `POST /internal/whatsapp/channel/ensure` recovery.
2. **Always-Reply AI, Immediate Typing Indicator & Zero-Stress Auto Contact Sync (`ai-router.ts`, `session-manager.ts`, `memory-pdf-service.ts`)**:
   - **Immediate WhatsApp typing indicator**: Sends `composing` presence right when inbound AI replies begin thinking (with a 4s refresh heartbeat and guaranteed `paused` cleanup), plus live edits on DMs.
   - **Automatic WhatsApp contact syncing**: Captures and batch-syncs contacts, chat names, group members, and `@lid` <-> `+phone` pairs automatically on `connection.open`, `messaging-history.set`, `chats.upsert`, `group-participants.update`, and `messages.upsert` (no manual import stress).
   - **Idle AI Memory PDF Archiving**: When the worker is idle, learned contact facts, preferences, mood baselines, and highlights are consolidated into searchable `%PDF-1.4` dossiers (`bot_memory_pdfs` + `bot_knowledge_chunks`) using **0 OpenRouter tokens**.
3. **Anti-Delete Messages & Media Vault (`session-manager.ts`, `vault-service.ts`, `user-settings.ts`, `feature-flags.ts`)**:
   - Caches recent messages and eligible media in memory (`rememberAntiDeleteMessage`) and forwards deleted messages/media (`protocolMessage REVOKE`) to the owner's self-chat AND persists them in `whatsapp_deleted_messages` so users can also view/download recovered items in the UI (`POST /internal/whatsapp/anti-delete/list`).
4. **Per-User Status Auto-View, Emoji Reactions & History (`status-service.ts`)**:
   - Each user can independently toggle `autoViewStatus` (mark contacts' statuses viewed or skip via `.autoview on|off`), toggle `autoReactStatus` (`.autoreact on|off`), configure either a single emoji or an emoji list (`statusReactionEmojis`, `statusReactionMode: "single" | "rotate" | "random"` via `.status emojis ...`), manually react (`.status react <#> ❤️`), and review every status reaction sent (`whatsapp_status_reactions` + `POST /internal/whatsapp/statuses/reactions`).
5. **View-Once Photo, Video & Audio Viewer & Saver (`.vv`, `vault-service.ts`)**:
   - Captures incoming view-once photos, videos, and audio into `whatsapp_view_once_items` (`viewOnceEnabled` + `viewOnceAutoSave` per user, `viewOnceSaverEnabled` global flag) so users can preview/download them in the dashboard AND send/unwrap them on WhatsApp via `.vv` / `.vv list` / `.vv save <#>` (`POST /internal/whatsapp/view-once/list`, `POST /internal/whatsapp/view-once/save`).
6. **Upgraded Box-Drawn `.menu`, Owner `khamic inc` & 88 Real Commands (`menu-router.ts`, `feature-modules.ts`)**:
   - Stylish `Style 2` boxed quote cards (`╭━━━━❲〘 ... 〙❳━━━`) + compact `Style 1`, defaulting **Owner** to `khamic inc` (changeable via `.setownername <name>`).
   - **10 interactive categories** (`1`–`10` + `0` home): `OWNER` (`.ownermenu`), `AI` (`.aimenu`), `STATUS` (`.statusmenu`), `ADMIN` (`.adminmenu`), `AUTOMATION` (`.automationmenu`), `MEDIA` (`.mediamenu`), `SCHEDULING` (`.schedulemenu`), `GENERAL` (`.generalmenu`), `TOOLS` (`.utilmenu`), `FUN` (`.funmenu`), plus `.allmenu`.
   - New working WhatsApp commands: `.model`, `.vv`/`.viewonce`, `.autoview on|off`, `.autoreact on|off`, `.status reactions`, `.status emojis`, `.mode public|private`, `.pair <phone>`, `.setmenu 1|2`, `.setprefix`, `.setbotname`, `.setownername`, `.alwaysonline on|off`, `.block`/`.unblock`, `.del`, `.forward`, `.antidelete on|off`, `.savestatus`, `.autostatusview`, `.hidetag`, `.mute`/`.unmute`, `.getgdesc`, `.setgname`, `.setgdesc`, `.ping`, `.alive`, `.uptime`, `.botinfo`, `.owner`, `.jid`, `.lid`, `.checkwa`, `.wame`, `.getpp`, `.pinmsg`/`.unpinmsg`, `.qr`, `.poll`, `.fancy`, `.define`, `.time`, `.joke`, `.quote`, `.fact`, `.truth`, `.dare`, `.wyr`, `.compliment`, `.ship`.
7. **25-Day Same-Device Admin Auto-Login & Reverse-Proxy Auth Fix (`admin-auth.ts`, `admin-api.ts`, `admin-page.ts`)**:
   - Fixed 403 reverse-proxy origin rejections when proxies forward `Host: 127.0.0.1:3000`, stabilized device-family hashing across `fetch()` vs navigation, persisted first-run setup PINs and 25-day sessions (`admin_device_sessions`) in Neon, and added `X-Admin-Token` / `X-Admin-Device` `sessionStorage` fallback if embedded frames block third-party cookies.
8. **OpenRouter Credit-Limit (`402`) Auto-Failover + 41 Free & Fast Models + Per-Modality Routing (`ai-router.ts`, `admin-api.ts`, `admin-page.ts`)**:
   - Automatically clamps affordable `max_tokens` on HTTP `402`, puts credit-exhausted or quota-limited models on cooldown, and fails over seamlessly across **25 zero-credit `:free` OpenRouter models** (`openrouter/free`, `google/gemini-2.0-flash-exp:free`, `qwen/qwen2.5-vl-72b-instruct:free`, `google/gemma-3n-e4b-it:free`, `meta-llama/llama-3.3-70b-instruct:free`, `google/gemma-3-27b-it:free`, `deepseek/deepseek-chat-v3-0324:free`, etc.) using your **existing saved OpenRouter key**.
   - **Auto-Selects the Right AI by Input Type**: Text -> Text AI, Photos/Images -> Free Vision AI (`ai_image_model`), Voice Notes/Audio -> Free Audio AI (`ai_audio_model`, including OpenRouter `input_audio` transcription fallback), Videos -> Free Video/Frame AI (`ai_video_model`), while preserving each contact's memory, feelings/mood tracking, flirt mode, and user settings on every reply.
   - Admins can leave any modality on **Auto Free Pool** or manually override any Text/Image/Audio/Video model via `#sec-workers` (**Active Bot AI Selector**), `POST /admin/api/providers/select-model`, `POST /admin/api/providers/sync-capable`, User Settings, or WhatsApp `.model` / `.model img|audio|video <num|slug|auto>`.

---

## 2. Fixing "Vercel App Not Logging In" (Root Causes & Exact Fixes)

If users (or admins) submit the login form on your Vercel Next.js app and either get an error, `401`/`403`, or redirect right back to `/login`, apply **all 5 fixes below** in your Vercel repo:

### Fix 2.1 Common Root Causes Blocking Login on Vercel
1. **Middleware Redirect Loop (`middleware.ts`)**: Edge middleware intercepts `/api/auth/*`, `/login`, `/register`, `/api/health`, `/manifest.webmanifest`, or `/_next/*`, OR redirects `/dashboard -> /login` when Next.js runs in an iframe with `SameSite=Strict` cookies.
2. **Cookie Attributes Dropping Session on HTTPS / Preview / Iframe**:
   - Setting `secure: true` on `http://localhost` drops cookies locally.
   - Setting `sameSite: 'strict'` drops cookies when returning from OAuth/external links or embedded views.
   - Missing `Path=/` or setting `domain` explicitly to a hardcoded domain breaks `*.vercel.app` previews.
3. **NextAuth / Auth.js Trust Host Error (`UntrustedHost` / CSRF Mismatch)**:
   - If using NextAuth/Auth.js v5 on Vercel or custom domains, missing `AUTH_TRUST_HOST=true` (and `trustHost: true`) rejects `POST /api/auth/callback/credentials` silently.
4. **Email Normalization & `users` Query Mismatch**:
   - Login query checks `WHERE email = $1` case-sensitively without `LOWER(TRIM(email)) = LOWER(TRIM($1))` or fails when `password_hash` uses `scrypt` vs `bcrypt`, or when `users.status` is `'active'` vs null.
5. **Secret Mismatch Between Vercel & Worker**:
   - Both apps must share the exact same `APP_SECRET` (and `WORKER_SIGNING_SECRET` if set separately) and `DATABASE_URL` / `NEON_DATABASE_URL`.

### Fix 2.2 Drop-In 25-Day Session Helper for Vercel (`lib/auth.ts`)

```ts
import crypto from 'node:crypto';
import { cookies } from 'next/headers';
import { NextRequest } from 'next/server';
import { pool } from '@/lib/db'; // your Neon pg Pool / Drizzle client

export const AUTH_COOKIE_NAME = 'ub_session';
export const SESSION_MAX_AGE_SEC = 25 * 24 * 60 * 60; // 25 days

export interface AuthUser {
  id: string;
  email: string;
  name: string | null;
  phone: string | null;
  role: 'user' | 'admin';
  status: string;
}

function getAuthSecret(): string {
  const s = (process.env.AUTH_SECRET || process.env.APP_SECRET || process.env.NEXTAUTH_SECRET || '').trim();
  if (!s) throw new Error('APP_SECRET or AUTH_SECRET is missing on Vercel');
  return s;
}

export function signAuthToken(userId: string, issuedAtMs = Date.now()): string {
  const payload = `${userId}.${issuedAtMs}`;
  const sig = crypto.createHmac('sha256', getAuthSecret()).update(`ub-v1:${payload}`).digest('hex');
  return `${payload}.${sig}`;
}

export function verifyAuthToken(token: string | undefined | null): { userId: string; issuedAtMs: number } | null {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [userId, issuedRaw, sig] = parts;
  const issuedAtMs = Number(issuedRaw);
  if (!userId || !Number.isFinite(issuedAtMs) || !/^[a-f0-9]{64}$/i.test(sig)) return null;
  if (Date.now() - issuedAtMs > SESSION_MAX_AGE_SEC * 1000) return null;

  const expected = crypto
    .createHmac('sha256', getAuthSecret())
    .update(`ub-v1:${userId}.${issuedRaw}`)
    .digest('hex');
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(sig, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return { userId, issuedAtMs };
}

export function buildSessionCookieOptions() {
  const isProdHttps = process.env.NODE_ENV === 'production' || process.env.VERCEL === '1';
  return {
    name: AUTH_COOKIE_NAME,
    httpOnly: true,
    path: '/',
    maxAge: SESSION_MAX_AGE_SEC,
    sameSite: 'lax' as const,
    secure: isProdHttps,
  };
}

export async function getCurrentUser(req?: NextRequest): Promise<AuthUser | null> {
  let token: string | undefined;
  if (req) {
    token = req.cookies.get(AUTH_COOKIE_NAME)?.value;
    if (!token) {
      const authHeader = req.headers.get('authorization');
      if (authHeader?.toLowerCase().startsWith('bearer ')) {
        token = authHeader.slice(7).trim();
      }
    }
  } else {
    const cookieStore = await cookies();
    token = cookieStore.get(AUTH_COOKIE_NAME)?.value;
  }

  const verified = verifyAuthToken(token);
  if (!verified) return null;

  const res = await pool.query<AuthUser>(
    `SELECT id::text AS id, email, name, phone, COALESCE(role, 'user') AS role, COALESCE(status, 'active') AS status
     FROM users
     WHERE id::text = $1
     LIMIT 1`,
    [verified.userId]
  );
  const user = res.rows[0];
  if (!user || user.status !== 'active') return null;
  return user;
}
```

### Fix 2.3 Exact Vercel Login, Logout & Session API Routes (`app/api/auth/...`)

#### `app/api/auth/login/route.ts`
Supports both **scrypt** (`salt:hash` or `scrypt$...`) and **bcrypt** (`$2a$` / `$2b$` / `$2y$` via `bcryptjs`) depending on how your `users.password_hash` column is stored:

```ts
import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { pool } from '@/lib/db';
import { buildSessionCookieOptions, signAuthToken } from '@/lib/auth';

async function verifyPassword(plain: string, storedHash: string): Promise<boolean> {
  if (!plain || !storedHash) return false;
  // 1. bcrypt ($2a$ / $2b$ / $2y$)
  if (storedHash.startsWith('$2')) {
    const bcrypt = await import('bcryptjs');
    return bcrypt.compare(plain, storedHash);
  }
  // 2. scrypt ("salt:hex" or "scrypt:salt:hex")
  const parts = storedHash.split(':');
  const salt = parts.length === 3 && parts[0] === 'scrypt' ? parts[1] : parts[0];
  const hex = parts.length === 3 && parts[0] === 'scrypt' ? parts[2] : parts[1];
  if (salt && hex) {
    const expected = Buffer.from(hex, 'hex');
    const actual = crypto.scryptSync(plain, salt, expected.length);
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  }
  return false;
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    const rawIdentifier = String(body?.email || body?.identifier || body?.phone || '').trim();
    const password = String(body?.password || '');

    if (!rawIdentifier || !password) {
      return NextResponse.json({ error: 'Email (or phone) and password are required.' }, { status: 400 });
    }

    const emailLower = rawIdentifier.toLowerCase();
    const digitsOnly = rawIdentifier.replace(/\D/g, '');
    const phoneCandidates = digitsOnly
      ? Array.from(
          new Set([
            digitsOnly,
            digitsOnly.startsWith('0') ? `254${digitsOnly.slice(1)}` : digitsOnly,
            digitsOnly.startsWith('254') ? `0${digitsOnly.slice(3)}` : digitsOnly,
          ])
        )
      : [];

    const userRes = await pool.query<{
      id: string;
      email: string;
      name: string | null;
      phone: string | null;
      role: string;
      status: string;
      password_hash: string;
    }>(
      `SELECT id::text AS id, email, name, phone, COALESCE(role, 'user') AS role,
              COALESCE(status, 'active') AS status, password_hash
       FROM users
       WHERE LOWER(TRIM(email)) = $1
          OR ($2::text[] IS NOT NULL AND array_length($2::text[], 1) > 0
              AND regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g') = ANY($2::text[]))
       LIMIT 1`,
      [emailLower, phoneCandidates.length ? phoneCandidates : null]
    );

    const user = userRes.rows[0];
    if (!user) {
      return NextResponse.json({ error: 'Invalid email or password.' }, { status: 401 });
    }
    if (user.status !== 'active') {
      return NextResponse.json({ error: 'This account is suspended or inactive.' }, { status: 403 });
    }

    const ok = await verifyPassword(password, user.password_hash);
    if (!ok) {
      return NextResponse.json({ error: 'Invalid email or password.' }, { status: 401 });
    }

    const token = signAuthToken(user.id);
    const res = NextResponse.json({
      ok: true,
      authenticated: true,
      token, // optional bearer fallback if browser blocks cookies
      user: { id: user.id, email: user.email, name: user.name, phone: user.phone, role: user.role },
    });
    res.cookies.set({ ...buildSessionCookieOptions(), value: token });
    return res;
  } catch (err) {
    console.error('[auth/login] error:', err);
    return NextResponse.json({ error: 'Unable to sign in right now. Check database connection.' }, { status: 500 });
  }
}
```

#### `app/api/auth/session/route.ts` & `app/api/auth/logout/route.ts`

```ts
// app/api/auth/session/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';

export async function GET(req: NextRequest) {
  const user = await getCurrentUser(req);
  if (!user) {
    return NextResponse.json({ authenticated: false, user: null }, { status: 200 });
  }
  return NextResponse.json({ authenticated: true, user }, { status: 200 });
}
```

```ts
// app/api/auth/logout/route.ts
import { NextResponse } from 'next/server';
import { buildSessionCookieOptions } from '@/lib/auth';

export async function POST() {
  const res = NextResponse.json({ ok: true });
  res.cookies.set({ ...buildSessionCookieOptions(), value: '', maxAge: 0 });
  return res;
}
```

### Fix 2.4 Non-Looping, Edge-Safe Next.js `middleware.ts`

```ts
import { NextRequest, NextResponse } from 'next/server';

const AUTH_COOKIE_NAME = 'ub_session';
const SESSION_MAX_AGE_MS = 25 * 24 * 60 * 60 * 1000;
const PUBLIC_PATHS = ['/', '/login', '/register', '/forgot-password'];

async function verifySessionEdge(token: string | undefined): Promise<boolean> {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [userId, issuedRaw, sigHex] = parts;
  const issuedAtMs = Number(issuedRaw);
  if (!userId || !Number.isFinite(issuedAtMs) || !/^[a-f0-9]{64}$/i.test(sigHex)) return false;
  if (Date.now() - issuedAtMs > SESSION_MAX_AGE_MS) return false;

  const secret = (process.env.AUTH_SECRET || process.env.APP_SECRET || process.env.NEXTAUTH_SECRET || '').trim();
  if (!secret) return false;

  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(`ub-v1:${userId}.${issuedRaw}`));
  const expectedHex = Array.from(new Uint8Array(mac))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return expectedHex.toLowerCase() === sigHex.toLowerCase();
}

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // Never intercept Next internals, API routes (each verifies auth itself), or public pages
  if (
    pathname.startsWith('/_next') ||
    pathname.startsWith('/api/') ||
    pathname.startsWith('/favicon') ||
    pathname.endsWith('.png') ||
    pathname.endsWith('.svg') ||
    pathname === '/manifest.webmanifest' ||
    PUBLIC_PATHS.includes(pathname)
  ) {
    return NextResponse.next();
  }

  // Protected app pages (/dashboard, /admin, /settings, etc.)
  const token = req.cookies.get(AUTH_COOKIE_NAME)?.value;
  const valid = await verifySessionEdge(token);
  if (!valid) {
    const loginUrl = new URL('/login', req.url);
    loginUrl.searchParams.set('next', pathname);
    return NextResponse.redirect(loginUrl);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
```

> **Why Web Crypto here?** `middleware.ts` runs on Vercel Edge Runtime by default and **cannot** import `pg` (`lib/db`) or `next/headers`. Verifying with `crypto.subtle` keeps middleware fast on Edge without pulling Node/PostgreSQL into Edge bundles.

### Fix 2.5 Login Form Client Submit Rule (`app/login/page.tsx`)
In your client submit handler:
1. Send `{ credentials: 'same-origin', headers: { 'Content-Type': 'application/json' } }`.
2. After `POST /api/auth/login` returns `200`, check `GET /api/auth/session` before navigating:
   - If `authenticated: true`: `router.replace(nextPath || '/dashboard'); router.refresh();`
   - If `authenticated: false` (rare cookie-blocked embed): show an explicit banner instead of silently looping back to `/login`.

---

## 3. Complete Verified Worker Endpoints (`40` WhatsApp + `3` Worker Intel + WebSockets + Health)

Every route on the Worker lives under the exact paths below (verified directly against `artifacts/api-server/src/whatsapp/index.ts`).

### Public, Health, Intelligence & Admin Console Routes
| Method & Path | Auth | Purpose |
| :--- | :--- | :--- |
| `GET` / `HEAD /health` | Public | Verifies Neon (`SELECT 1`), returns `{ ok, service, version: "3.0.0", instanceId, leaderLeaseActive, stateStages, sessions, lease, queues, messageProcessing, memory, alwaysOnline, database, capabilities, featureFlags }`. Supports `?keepalive=1`. |
| `GET` / `HEAD /healthz` & `/readyz` | Public | Fast readiness probe returning `{ ok: true, service, alwaysOnline, database, uptimeSec }`. |
| `GET /internal/worker/manifest` | HMAC (`ts.`) | Signed route manifest, capability map & Vercel contract metadata. |
| `GET /internal/worker/health` | HMAC (`ts.`) | Signed full 7-stage telemetry, lease fencing token, queues, memory & WS stats. |
| `POST /internal/worker/diagnostics` | HMAC (`ts.body`) | Non-destructive worker diagnostic checks, lease state & sanitized recent logs. |
| `GET /login` | Public | Worker Admin Console PIN sign-in UI (supports 25-day auto-login & iframe fallback). |
| `GET /` | Admin Session | Worker Operations Console (redirects `302` to `/login` when unauthenticated). |
| `GET /admin/ws` | Admin Session (WS) | Real-time RFC 6455 WebSocket stream for the Worker Admin Console. |
| `GET /internal/ws` | HMAC Query/Headers (WS) | Real-time RFC 6455 WebSocket stream scoped strictly to `userId` (and optional `sessionId`). |
| `GET /manifest.webmanifest`, `/service-worker.js`, `/pwa-*.png`, `/apple-touch-icon.png`, `/icon.svg` | Public | PWA manifest, offline shell service worker (`ultimate-bot-shell-v7`), and icons. |

### Complete List of 40 Authenticated Worker Bridge Routes (`POST /internal/whatsapp/*`)
Every route requires `Content-Type: application/json`, `X-Worker-Timestamp`, `X-Worker-Signature`, active `userId`, and (when `sessionId` is required/supplied) `verifyOwnership(userId, sessionId)`:

#### A. Session Lifecycle, Always-On & Diagnostics
1. `POST /internal/whatsapp/connect` — `{ userId, sessionId, method: "pairing_code" | "qr", phoneNumber?, freshAuth?: true }`
2. `POST /internal/whatsapp/reconnect` — `{ userId, sessionId, method?, phoneNumber? }`
3. `POST /internal/whatsapp/disconnect` — `{ sessionId, userId? }`
4. `POST /internal/whatsapp/pause` — `{ sessionId, userId?, reason? }`
5. `POST /internal/whatsapp/ping` — `{ userId, sessionId }` (single session) or `{}` (fleet sweep)
6. `POST /internal/whatsapp/diagnostics` — `{ userId, sessionId }` -> session health, queues, `unresolvedLidCount`, `activeLast24h`, `keepAlive`, `wsStats`, `featureFlags`
7. `POST /internal/whatsapp/channel/ensure` — `{ userId, sessionId?, waitMs?: 4500 }` (**Always-On Channel Guard**)

#### B. Messaging, Actions & Rich Media (All Resolve `@lid` Safely)
8. `POST /internal/whatsapp/send` — `{ userId, sessionId, to, text?, waMessageId?, quotedMessageId?, mentions?, forwardFromJid?, forwardMessageId? }`
9. `POST /internal/whatsapp/send-media` — `{ userId, sessionId, remoteJid, mediaType: "image"|"video"|"audio"|"document"|"sticker", urlOrBase64, mimeType?, fileName?, caption?, ptt? }` (24 MB limit)
10. `POST /internal/whatsapp/send-location` — `{ userId, sessionId, remoteJid, latitude, longitude, name?, address? }`
11. `POST /internal/whatsapp/send-contact` — `{ userId, sessionId, remoteJid, displayName, phone }`
12. `POST /internal/whatsapp/react` — `{ userId, sessionId, remoteJid, targetMessageId, emoji, fromMe? }`
13. `POST /internal/whatsapp/edit` — `{ userId, sessionId, remoteJid, targetMessageId, newText }`
14. `POST /internal/whatsapp/delete` — `{ userId, sessionId, remoteJid, targetMessageId, fromMe?: true }`
15. `POST /internal/whatsapp/pin` — `{ userId, sessionId, remoteJid, targetMessageId, pin?: true, durationSec?, fromMe? }`
16. `POST /internal/whatsapp/ephemeral` — `{ userId, sessionId, remoteJid, expirationSec }`
17. `POST /internal/whatsapp/read` — `{ userId, sessionId, remoteJid, messageIds: string[] }`
18. `POST /internal/whatsapp/presence` — `{ userId, sessionId, remoteJid, state: "composing"|"recording"|"paused"|"available" }`
19. `POST /internal/whatsapp/poll` — `{ userId, sessionId, remoteJid, name, values: string[], selectableCount? }`
20. `POST /internal/whatsapp/status` — `{ userId, sessionId, text?, imageBase64OrUrl?, caption?, backgroundColor? }` (24 MB limit)
21. `POST /internal/whatsapp/group/metadata` — `{ userId, sessionId, groupJid }`
22. `POST /internal/whatsapp/action` — `{ userId, sessionId, remoteJid, action, payload }` (24 MB limit)

#### C. Contacts, AI Memory PDFs, Status Viewer, Vaults & Settings
23. `POST /internal/whatsapp/contacts/list` — `{ userId, search?, statusWatchMode?: "default"|"watch"|"exclude", resolutionStatus?: "resolved"|"unresolved_lid"|"group", includeGroups?, limit?, offset? }` (auto-synced from WhatsApp!)
24. `POST /internal/whatsapp/contacts/sync` — `{ userId, sessionId }`
25. `POST /internal/whatsapp/contacts/update` — `{ userId, sessionId?, idOrJid, statusWatchMode?: "default"|"watch"|"exclude", customNotes?, displayName? }`
26. `POST /internal/whatsapp/contacts/import` — `{ userId, sessionId?, defaultCountryCode?, contacts: Array<{ name?, phone, customNotes?, statusWatchMode? }> }` *(optional phonebook / `.vcf` / `.csv` import)*
27. `POST /internal/whatsapp/memory/list` — `{ userId, limit? }` -> `{ ok, pdfs, workerBusy }` (idle-consolidated contact AI memory PDFs)
28. `POST /internal/whatsapp/memory/consolidate` — `{ userId, force?, limit? }` (skips while worker is busy unless `force: true`)
29. `POST /internal/whatsapp/memory/pdf` — `{ userId, id }` -> `{ ok, id, title, contactName, remoteJid, factsCount, byteSize, lastConsolidatedAt, pdfBase64 }`
30. `POST /internal/whatsapp/statuses/list` — `{ userId, mediaType?: "text"|"image"|"video"|"audio", contactQuery?, includeExpired?, limit?, offset? }`
31. `POST /internal/whatsapp/statuses/download` — `{ userId, sessionId, statusId }`
32. `POST /internal/whatsapp/statuses/preferences` — `{ userId, action?: "get"|"update", enabled?, autoViewStatus?, autoReactStatus?, statusReactionEmojis?, statusReactionMode?: "single"|"rotate"|"random", monitorMode?: "all"|"selected"|"exclude", autoDownloadToOwner?, notifyOnStatus?, filterImages?, filterVideos?, filterTexts?, watchedJids?, excludedJids? }`
33. `POST /internal/whatsapp/statuses/react` — `{ userId, sessionId, statusId, emoji }`
34. `POST /internal/whatsapp/statuses/reactions` — `{ userId, limit?, offset? }`
35. `POST /internal/whatsapp/view-once/list` — `{ userId, limit?, offset?, includeMedia?: true }`
36. `POST /internal/whatsapp/view-once/save` — `{ userId, sessionId, itemId }`
37. `POST /internal/whatsapp/anti-delete/list` — `{ userId, limit?, offset?, includeMedia?: true }`
38. `POST /internal/whatsapp/settings` — `{ userId, action?: "get"|"update", scope?: "global", ... }`
39. `POST /internal/whatsapp/schedules` — `{ userId, action?: "list"|"create"|"cancel", sessionId?, to?, content?, sendAt?, recurrence?, id?, status?, limit? }`
40. `POST /internal/whatsapp/retries` — `{ userId, action?: "list"|"retry"|"cancel", id? }`

---

## 4. Security, HMAC Signing & WebSocket Auth Spec

1. **HTTP Signing (`X-Worker-Timestamp` + `X-Worker-Signature`)**:
   - `timestamp`: 13-digit Unix ms (`String(Date.now())`), rejected outside `±60s`.
   - `canonicalPayload`: `` `${timestamp}.${rawBody}` ``.
   - `signature`: `crypto.createHmac('sha256', WORKER_SIGNING_SECRET).update(canonicalPayload).digest('hex')`.
   - Secret resolution on Worker checks `WORKER_SIGNING_SECRET`, then `APP_SECRET` (or Neon `system_settings.key = 'app_auto_secrets'`).
   - Enforces `360 req/min` per IP (`429 Retry-After: 60`) and 60s signature replay cache.
2. **WebSocket Signing (`/internal/ws`)**:
   ```ts
   const ts = String(Date.now());
   const canonical = sessionId ? `${ts}.WS:${userId}:${sessionId}` : `${ts}.WS:${userId}`;
   const sig = crypto.createHmac('sha256', WORKER_SIGNING_SECRET).update(canonical).digest('hex');
   const wsUrl = `${wsOrigin}/internal/ws?userId=${encodeURIComponent(userId)}${sessionId ? `&sessionId=${encodeURIComponent(sessionId)}` : ''}&ts=${ts}&sig=${sig}`;
   ```
3. **WebSocket Events**:
   `connection.update`, `message.inbound`, `message.outbound`, `message.status`, `contact.updated`, `status.received`, `status.reacted`, `view_once.captured`, `anti_delete.recovered`, `queue.updated`, `settings.updated`, `activity.logged`, `hello`.
   Ping keep-alive runs every `25s` and handles text `"ping"` -> `{"type":"pong","ts":"..."}`.

---

## 5. Complete Synced Neon PostgreSQL Migration SQL & Drizzle Schema

The Worker executes `ensurePlatformTables(pool)` automatically at startup, and adding these exact tables/columns to your Vercel migration & Drizzle `schema.ts` guarantees zero column drift:

### Idempotent SQL (`migrations/20261208_ultimate_bot_sync.sql`)

```sql
-- 1. Baileys LID <-> Phone Number JID mapping
CREATE TABLE IF NOT EXISTS whatsapp_lid_mappings (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  lid_jid TEXT NOT NULL,
  phone_jid TEXT NOT NULL,
  phone_number TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'baileys',
  confidence INTEGER NOT NULL DEFAULT 100,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, lid_jid)
);
CREATE INDEX IF NOT EXISTS idx_wa_lid_map_phone ON whatsapp_lid_mappings (user_id, phone_jid);

-- 2. Normalized per-user WhatsApp Contacts Directory
CREATE TABLE IF NOT EXISTS whatsapp_contacts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  session_id TEXT,
  primary_jid TEXT NOT NULL,
  lid_jid TEXT,
  phone_jid TEXT,
  phone_number TEXT,
  display_name TEXT,
  verified_name TEXT,
  notify_name TEXT,
  is_group BOOLEAN NOT NULL DEFAULT false,
  resolution_status TEXT NOT NULL DEFAULT 'unresolved_lid', -- 'resolved' | 'unresolved_lid' | 'group'
  status_watch_mode TEXT NOT NULL DEFAULT 'default',       -- 'default' | 'watch' | 'exclude'
  custom_notes TEXT,
  last_seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, primary_jid)
);
CREATE INDEX IF NOT EXISTS idx_wa_contacts_user_updated ON whatsapp_contacts (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_wa_contacts_user_lid ON whatsapp_contacts (user_id, lid_jid) WHERE lid_jid IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_wa_contacts_user_phone ON whatsapp_contacts (user_id, phone_jid) WHERE phone_jid IS NOT NULL;

-- 3. Per-user Status Viewer & Auto-Reaction Preferences
CREATE TABLE IF NOT EXISTS whatsapp_status_preferences (
  user_id TEXT PRIMARY KEY,
  enabled BOOLEAN NOT NULL DEFAULT true,
  auto_view_status BOOLEAN NOT NULL DEFAULT true,
  auto_react_status BOOLEAN NOT NULL DEFAULT false,
  status_reaction_emojis JSONB NOT NULL DEFAULT '["❤️","🔥","😍","👏"]'::jsonb,
  status_reaction_mode TEXT NOT NULL DEFAULT 'rotate',      -- 'single' | 'rotate' | 'random'
  monitor_mode TEXT NOT NULL DEFAULT 'all',                -- 'all' | 'selected' | 'exclude'
  auto_download_to_owner BOOLEAN NOT NULL DEFAULT false,
  notify_on_status BOOLEAN NOT NULL DEFAULT false,
  filter_images BOOLEAN NOT NULL DEFAULT true,
  filter_videos BOOLEAN NOT NULL DEFAULT true,
  filter_texts BOOLEAN NOT NULL DEFAULT true,
  watched_jids JSONB NOT NULL DEFAULT '[]'::jsonb,
  excluded_jids JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Active 24h Status Updates History (with view/reaction state)
CREATE TABLE IF NOT EXISTS whatsapp_status_items (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  status_wa_id TEXT NOT NULL,
  sender_raw_jid TEXT NOT NULL,
  sender_resolved_jid TEXT,
  sender_lid_jid TEXT,
  sender_phone_number TEXT,
  sender_name TEXT,
  media_type TEXT NOT NULL,
  text_content TEXT,
  caption TEXT,
  mimetype TEXT,
  file_length INTEGER,
  media_preview_b64 TEXT,
  raw_message_json JSONB,
  viewed_by_bot BOOLEAN NOT NULL DEFAULT false,
  viewed_at TIMESTAMPTZ,
  reacted_emoji TEXT,
  reacted_at TIMESTAMPTZ,
  downloaded_to_owner BOOLEAN NOT NULL DEFAULT false,
  notified_owner BOOLEAN NOT NULL DEFAULT false,
  posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (session_id, status_wa_id)
);
CREATE INDEX IF NOT EXISTS idx_wa_status_items_user_posted ON whatsapp_status_items (user_id, posted_at DESC);
CREATE INDEX IF NOT EXISTS idx_wa_status_items_expires ON whatsapp_status_items (expires_at ASC);

-- 4b. Per-user Status Emoji Reactions Log
CREATE TABLE IF NOT EXISTS whatsapp_status_reactions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  status_item_id TEXT,
  status_wa_id TEXT NOT NULL,
  sender_jid TEXT NOT NULL,
  sender_name TEXT,
  emoji TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'auto',                     -- 'auto' | 'manual'
  status_preview TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_wa_status_reactions_user ON whatsapp_status_reactions (user_id, created_at DESC);

-- 4c. View-Once Media Vault (See & Save)
CREATE TABLE IF NOT EXISTS whatsapp_view_once_items (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  wa_message_id TEXT NOT NULL,
  chat_jid TEXT NOT NULL,
  sender_jid TEXT NOT NULL,
  sender_name TEXT,
  media_type TEXT NOT NULL,                                -- 'image' | 'video' | 'audio'
  caption TEXT,
  mimetype TEXT,
  file_length INTEGER,
  media_data_b64 TEXT,
  forwarded_to_owner BOOLEAN NOT NULL DEFAULT false,
  captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (session_id, wa_message_id)
);
CREATE INDEX IF NOT EXISTS idx_wa_view_once_user ON whatsapp_view_once_items (user_id, captured_at DESC);

-- 4d. Recovered Deleted Messages Log (Anti-Delete)
CREATE TABLE IF NOT EXISTS whatsapp_deleted_messages (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  wa_message_id TEXT NOT NULL,
  chat_jid TEXT NOT NULL,
  chat_label TEXT,
  sender_jid TEXT NOT NULL,
  sender_name TEXT,
  media_type TEXT NOT NULL,
  text_content TEXT,
  mimetype TEXT,
  file_name TEXT,
  media_data_b64 TEXT,
  deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (session_id, wa_message_id)
);
CREATE INDEX IF NOT EXISTS idx_wa_deleted_msgs_user ON whatsapp_deleted_messages (user_id, deleted_at DESC);

-- 5. Per-user Modular Automation Settings (includes Mode, Menu Style, Owner, View-Once & Anti-Delete)
CREATE TABLE IF NOT EXISTS bot_user_settings (
  user_id TEXT PRIMARY KEY,
  command_prefix TEXT NOT NULL DEFAULT '.',
  bot_mode TEXT NOT NULL DEFAULT 'public',                 -- 'public' | 'private'
  menu_style INTEGER NOT NULL DEFAULT 2,                   -- 1 (compact) | 2 (boxed)
  owner_name TEXT DEFAULT 'khamic inc',
  ai_enabled BOOLEAN NOT NULL DEFAULT true,
  auto_reply_enabled BOOLEAN NOT NULL DEFAULT true,
  ai_model TEXT,
  language TEXT NOT NULL DEFAULT 'auto',
  response_style TEXT NOT NULL DEFAULT 'natural',
  flirt_level TEXT NOT NULL DEFAULT 'off',
  persona_gender TEXT NOT NULL DEFAULT 'neutral',
  persona_age INTEGER,
  persona_vibe TEXT NOT NULL DEFAULT 'warm_human',
  memory_enabled BOOLEAN NOT NULL DEFAULT true,
  group_management_enabled BOOLEAN NOT NULL DEFAULT true,
  welcome_enabled BOOLEAN NOT NULL DEFAULT false,
  welcome_message TEXT,
  goodbye_enabled BOOLEAN NOT NULL DEFAULT false,
  goodbye_message TEXT,
  anti_link_enabled BOOLEAN NOT NULL DEFAULT false,
  anti_spam_enabled BOOLEAN NOT NULL DEFAULT false,
  anti_delete_enabled BOOLEAN NOT NULL DEFAULT true,
  view_once_enabled BOOLEAN NOT NULL DEFAULT true,
  view_once_auto_save BOOLEAN NOT NULL DEFAULT true,
  max_warnings INTEGER NOT NULL DEFAULT 3,
  status_viewer_enabled BOOLEAN NOT NULL DEFAULT true,
  media_tools_enabled BOOLEAN NOT NULL DEFAULT true,
  scheduling_enabled BOOLEAN NOT NULL DEFAULT true,
  utilities_enabled BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Idempotent upgrades for existing Neon databases
ALTER TABLE whatsapp_status_preferences ADD COLUMN IF NOT EXISTS auto_view_status BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE whatsapp_status_preferences ADD COLUMN IF NOT EXISTS auto_react_status BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE whatsapp_status_preferences ADD COLUMN IF NOT EXISTS status_reaction_emojis JSONB NOT NULL DEFAULT '["❤️","🔥","😍","👏"]'::jsonb;
ALTER TABLE whatsapp_status_preferences ADD COLUMN IF NOT EXISTS status_reaction_mode TEXT NOT NULL DEFAULT 'rotate';
ALTER TABLE whatsapp_status_items ADD COLUMN IF NOT EXISTS viewed_by_bot BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE whatsapp_status_items ADD COLUMN IF NOT EXISTS viewed_at TIMESTAMPTZ;
ALTER TABLE whatsapp_status_items ADD COLUMN IF NOT EXISTS reacted_emoji TEXT;
ALTER TABLE whatsapp_status_items ADD COLUMN IF NOT EXISTS reacted_at TIMESTAMPTZ;
ALTER TABLE bot_user_settings ADD COLUMN IF NOT EXISTS bot_mode TEXT NOT NULL DEFAULT 'public';
ALTER TABLE bot_user_settings ADD COLUMN IF NOT EXISTS menu_style INTEGER NOT NULL DEFAULT 2;
ALTER TABLE bot_user_settings ADD COLUMN IF NOT EXISTS owner_name TEXT DEFAULT 'khamic inc';
ALTER TABLE bot_user_settings ALTER COLUMN owner_name SET DEFAULT 'khamic inc';
ALTER TABLE bot_user_settings ADD COLUMN IF NOT EXISTS anti_delete_enabled BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE bot_user_settings ADD COLUMN IF NOT EXISTS view_once_enabled BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE bot_user_settings ADD COLUMN IF NOT EXISTS view_once_auto_save BOOLEAN NOT NULL DEFAULT true;

-- 6. Scheduled WhatsApp Messages
CREATE TABLE IF NOT EXISTS bot_scheduled_messages (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  remote_jid TEXT NOT NULL,
  content TEXT NOT NULL,
  send_at TIMESTAMPTZ NOT NULL,
  recurrence TEXT NOT NULL DEFAULT 'none',
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_bot_scheduled_messages_due ON bot_scheduled_messages (status, send_at ASC);

-- 7. Group Moderation Warnings
CREATE TABLE IF NOT EXISTS bot_group_warnings (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  group_jid TEXT NOT NULL,
  participant_jid TEXT NOT NULL,
  warning_count INTEGER NOT NULL DEFAULT 0,
  last_reason TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, group_jid, participant_jid)
);

-- 8. Admin Console 25-day Device Sessions & Retry Timestamp Compatibility
CREATE TABLE IF NOT EXISTS admin_device_sessions (
  nonce TEXT PRIMARY KEY,
  device_hash TEXT NOT NULL,
  issued_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked BOOLEAN NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS idx_admin_device_sessions_expires ON admin_device_sessions (expires_at DESC);
ALTER TABLE bot_failed_messages ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- 9. Idle-Consolidated AI Contact Memory PDFs
CREATE TABLE IF NOT EXISTS bot_memory_pdfs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  session_id TEXT,
  remote_jid TEXT NOT NULL,
  contact_name TEXT,
  title TEXT NOT NULL,
  facts_count INTEGER NOT NULL DEFAULT 0,
  byte_size INTEGER NOT NULL DEFAULT 0,
  content_hash TEXT NOT NULL,
  content_text TEXT NOT NULL,
  pdf_b64 TEXT NOT NULL,
  knowledge_doc_id TEXT,
  last_consolidated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, remote_jid)
);
CREATE INDEX IF NOT EXISTS idx_bot_memory_pdfs_user_updated ON bot_memory_pdfs (user_id, updated_at DESC);
```

### Drizzle ORM `botUserSettings` Definition (`db/schema.ts`)

```ts
export const botUserSettings = pgTable('bot_user_settings', {
  userId: text('user_id').primaryKey(),
  commandPrefix: text('command_prefix').notNull().default('.'),
  botMode: text('bot_mode').notNull().default('public'),
  menuStyle: integer('menu_style').notNull().default(2),
  ownerName: text('owner_name').default('khamic inc'),
  aiEnabled: boolean('ai_enabled').notNull().default(true),
  autoReplyEnabled: boolean('auto_reply_enabled').notNull().default(true),
  aiModel: text('ai_model'),
  language: text('language').notNull().default('auto'),
  responseStyle: text('response_style').notNull().default('natural'),
  flirtLevel: text('flirt_level').notNull().default('off'),
  personaGender: text('persona_gender').notNull().default('neutral'),
  personaAge: integer('persona_age'),
  personaVibe: text('persona_vibe').notNull().default('warm_human'),
  memoryEnabled: boolean('memory_enabled').notNull().default(true),
  groupManagementEnabled: boolean('group_management_enabled').notNull().default(true),
  welcomeEnabled: boolean('welcome_enabled').notNull().default(false),
  welcomeMessage: text('welcome_message'),
  goodbyeEnabled: boolean('goodbye_enabled').notNull().default(false),
  goodbyeMessage: text('goodbye_message'),
  antiLinkEnabled: boolean('anti_link_enabled').notNull().default(false),
  antiSpamEnabled: boolean('anti_spam_enabled').notNull().default(false),
  antiDeleteEnabled: boolean('anti_delete_enabled').notNull().default(true),
  viewOnceEnabled: boolean('view_once_enabled').notNull().default(true),
  viewOnceAutoSave: boolean('view_once_auto_save').notNull().default(true),
  maxWarnings: integer('max_warnings').notNull().default(3),
  statusViewerEnabled: boolean('status_viewer_enabled').notNull().default(true),
  mediaToolsEnabled: boolean('media_tools_enabled').notNull().default(true),
  schedulingEnabled: boolean('scheduling_enabled').notNull().default(true),
  utilitiesEnabled: boolean('utilities_enabled').notNull().default(true),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
```

---

## 6. Corrected & Complete Vercel Backend API Routes (`app/api/...`)

### 6.1 Shared Signed Worker Client (`lib/whatsapp-worker.ts`)

```ts
import crypto from 'node:crypto';

function getWorkerBaseUrl(): string {
  const url = (process.env.WHATSAPP_WORKER_URL || process.env.WORKER_PUBLIC_URL || '').trim();
  if (!url) throw new Error('WHATSAPP_WORKER_URL is not configured');
  return url.replace(/\/+$/, '');
}

function getWorkerSecret(): string {
  const secret = (process.env.WORKER_SIGNING_SECRET || process.env.APP_SECRET || '').trim();
  if (!secret) throw new Error('WORKER_SIGNING_SECRET / APP_SECRET is not configured');
  return secret;
}

export async function callWorker<T = unknown>(
  path: string,
  payload: Record<string, unknown>,
  timeoutMs = 20_000
): Promise<T> {
  const baseUrl = getWorkerBaseUrl();
  const secret = getWorkerSecret();
  const rawBody = JSON.stringify(payload);
  const ts = String(Date.now());
  const sig = crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');

  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Worker-Timestamp': ts,
      'X-Worker-Signature': sig,
    },
    body: rawBody,
    cache: 'no-store',
    signal: AbortSignal.timeout(timeoutMs),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Worker returned HTTP ${res.status}`);
  }
  return data as T;
}

export function createWorkerWsUrl(userId: string, sessionId?: string): string {
  const baseUrl = getWorkerBaseUrl();
  const secret = getWorkerSecret();
  const wsOrigin = baseUrl.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
  const ts = String(Date.now());
  const canonical = sessionId ? `${ts}.WS:${userId}:${sessionId}` : `${ts}.WS:${userId}`;
  const sig = crypto.createHmac('sha256', secret).update(canonical).digest('hex');
  const params = new URLSearchParams({ userId, ts, sig });
  if (sessionId) params.set('sessionId', sessionId);
  return `${wsOrigin}/internal/ws?${params.toString()}`;
}

export async function ensureUserChannelOnline(userId: string, sessionId?: string) {
  return callWorker<{
    ok: boolean;
    userId: string;
    sessionId: string | null;
    paired: boolean;
    status: string;
    alive: boolean;
    recovered: boolean;
    alwaysOnline: boolean;
    lastActivityAt: string | null;
    lastError: string | null;
    reason?: string;
  }>('/internal/whatsapp/channel/ensure', { userId, sessionId, waitMs: 4500 });
}

export async function keepFleetAlive() {
  return callWorker<{ ok: boolean; totalDesired: number; alive: number; recovered: number; failed: number }>(
    '/internal/whatsapp/ping',
    {},
    20_000
  );
}
```

### 6.2 Full Route Map (Verify Every File & Path in Your Vercel App)

Always read `user` from `await getCurrentUser(req)` (never trust a client-passed `userId`):

| Vercel App Router File | Methods | Exact Worker Endpoint(s) Called |
| :--- | :--- | :--- |
| `app/api/auth/login/route.ts` | `POST` | Neon `users` verify + issues 25-day cookie (`ub_session`) |
| `app/api/auth/logout/route.ts` | `POST` | Clears `ub_session` cookie |
| `app/api/auth/session/route.ts` | `GET` | Verifies `getCurrentUser(req)` -> `{ authenticated, user }` |
| `app/api/whatsapp/connect/route.ts` | `POST` | `POST /internal/whatsapp/connect` (`pairing_code` or `qr`, checks `freshAuth: true`) |
| `app/api/whatsapp/reconnect/route.ts` | `POST` | `POST /internal/whatsapp/reconnect` |
| `app/api/whatsapp/disconnect/route.ts` | `POST` | `POST /internal/whatsapp/disconnect` |
| `app/api/whatsapp/pause/route.ts` | `POST` | `POST /internal/whatsapp/pause` |
| `app/api/whatsapp/status/route.ts` | `GET` | Reads `bot_connections` + calls `ensureUserChannelOnline` if stale (`>90s`) |
| `app/api/whatsapp/channel/ensure/route.ts` | `GET`, `POST` | `POST /internal/whatsapp/channel/ensure` |
| `app/api/whatsapp/send/route.ts` | `POST` | `POST /internal/whatsapp/send` (or `send-media` / `poll` / `react`) |
| `app/api/whatsapp/ws-token/route.ts` | `GET` | Mints 60s signed `wss://.../internal/ws?...` URL |
| `app/api/whatsapp/contacts/route.ts` | `GET`, `POST`, `PATCH` | `contacts/list`, `contacts/sync`, `contacts/update` *(auto-synced by worker)* |
| `app/api/whatsapp/contacts/import/route.ts` | `POST` | `POST /internal/whatsapp/contacts/import` *(optional phonebook / `.vcf` / `.csv`)* |
| `app/api/whatsapp/memory/route.ts` | `GET`, `POST` | `POST /internal/whatsapp/memory/list`, `POST /internal/whatsapp/memory/consolidate` |
| `app/api/whatsapp/memory/[id]/pdf/route.ts` | `GET` | `POST /internal/whatsapp/memory/pdf` (streams `application/pdf`) |
| `app/api/whatsapp/statuses/route.ts` | `GET`, `POST`, `PATCH` | `statuses/list`, `statuses/download`, `statuses/preferences`, `statuses/react`, `statuses/reactions` |
| `app/api/whatsapp/view-once/route.ts` | `GET`, `POST` | `POST /internal/whatsapp/view-once/list`, `POST /internal/whatsapp/view-once/save` |
| `app/api/whatsapp/anti-delete/route.ts` | `GET` | `POST /internal/whatsapp/anti-delete/list` |
| `app/api/whatsapp/settings/route.ts` | `GET`, `PUT` | `POST /internal/whatsapp/settings` (`get` / `update` / `scope: "global"`) |
| `app/api/whatsapp/schedules/route.ts` | `GET`, `POST`, `DELETE` | `POST /internal/whatsapp/schedules` (`list` / `create` / `cancel`) |
| `app/api/whatsapp/retries/route.ts` | `GET`, `POST`, `DELETE` | `POST /internal/whatsapp/retries` (`list` / `retry` / `cancel`) |
| `app/api/whatsapp/diagnostics/route.ts` | `GET` | `POST /internal/whatsapp/diagnostics` |
| `app/api/admin/worker-intel/*` | `GET`, `POST` | `/internal/worker/manifest`, `/internal/worker/health`, `/internal/worker/diagnostics` (see [`vercel.md`](./vercel.md)) |
| `app/api/cron/whatsapp-keepalive/route.ts` | `GET` | `GET /health?keepalive=1` + `POST /internal/whatsapp/ping` (fleet keep-alive) |

### 6.3 Example Route Fixes (`connect`, `status`, `settings`, `channel/ensure`, `ws-token`)

```ts
// app/api/whatsapp/connect/route.ts
import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { pool } from '@/lib/db';
import { callWorker } from '@/lib/whatsapp-worker';

export async function POST(req: NextRequest) {
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const method = body?.method === 'qr' ? 'qr' : 'pairing_code';
  const rawPhone = typeof body?.phoneNumber === 'string' ? body.phoneNumber.replace(/\D/g, '') : '';
  const phoneNumber = rawPhone.startsWith('0') && rawPhone.length <= 10 ? `254${rawPhone.slice(1)}` : rawPhone;

  if (method === 'pairing_code' && (phoneNumber.length < 8 || phoneNumber.length > 15)) {
    return NextResponse.json({ error: 'Enter a valid WhatsApp number with country code (e.g. 254712345678).' }, { status: 400 });
  }

  // Ensure a bot_connections row exists for this userId
  let connRes = await pool.query<{ session_id: string }>(
    `SELECT session_id FROM bot_connections WHERE user_id = $1 LIMIT 1`,
    [user.id]
  );
  let sessionId = connRes.rows[0]?.session_id;
  if (!sessionId) {
    sessionId = `wa_${crypto.randomBytes(6).toString('hex')}_${Date.now().toString(36)}`;
    await pool.query(
      `INSERT INTO bot_connections (user_id, session_id, phone_number, connection_method, status)
       VALUES ($1, $2, $3, $4, 'disconnected')
       ON CONFLICT (user_id) DO NOTHING`,
      [user.id, sessionId, phoneNumber || null, method]
    );
    connRes = await pool.query<{ session_id: string }>(
      `SELECT session_id FROM bot_connections WHERE user_id = $1 LIMIT 1`,
      [user.id]
    );
    sessionId = connRes.rows[0]?.session_id || sessionId;
  }

  const out = await callWorker('/internal/whatsapp/connect', {
    userId: user.id,
    sessionId,
    method,
    phoneNumber: phoneNumber || undefined,
    freshAuth: true,
  });
  return NextResponse.json({ sessionId, ...out });
}
```

```ts
// app/api/whatsapp/settings/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { callWorker } from '@/lib/whatsapp-worker';

export async function GET(req: NextRequest) {
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const data = await callWorker('/internal/whatsapp/settings', { userId: user.id, action: 'get' });
  return NextResponse.json(data);
}

export async function PUT(req: NextRequest) {
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const data = await callWorker('/internal/whatsapp/settings', {
    userId: user.id,
    action: 'update',
    ...body,
  });
  return NextResponse.json(data);
}
```

```ts
// app/api/whatsapp/ws-token/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { createWorkerWsUrl } from '@/lib/whatsapp-worker';

export async function GET(req: NextRequest) {
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const sessionId = req.nextUrl.searchParams.get('sessionId') || undefined;
  return NextResponse.json({ ok: true, wsUrl: createWorkerWsUrl(user.id, sessionId) });
}
```

```ts
// app/api/whatsapp/status/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { pool } from '@/lib/db';
import { ensureUserChannelOnline } from '@/lib/whatsapp-worker';

export async function GET(req: NextRequest) {
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const rowRes = await pool.query<{
    session_id: string;
    status: string;
    connection_method: string | null;
    phone_number: string | null;
    pairing_code: string | null;
    qr_code: string | null;
    last_error: string | null;
    last_activity_at: Date | null;
    last_connected_at: Date | null;
  }>(
    `SELECT session_id, status, connection_method, phone_number, pairing_code, qr_code,
            last_error, last_activity_at, last_connected_at
     FROM bot_connections WHERE user_id = $1 LIMIT 1`,
    [user.id]
  );

  const conn = rowRes.rows[0] ?? null;
  if (!conn) {
    return NextResponse.json({ ok: true, connected: false, status: 'disconnected', connection: null });
  }

  const lastActMs = conn.last_activity_at ? new Date(conn.last_activity_at).getTime() : 0;
  if (conn.status !== 'connected' || Date.now() - lastActMs > 90_000) {
    const ensured = await ensureUserChannelOnline(user.id, conn.session_id).catch(() => null);
    if (ensured) {
      return NextResponse.json({ ok: true, ensured, connection: { ...conn, status: ensured.status } });
    }
  }
  return NextResponse.json({ ok: true, connection: conn });
}
```

```ts
// app/api/whatsapp/channel/ensure/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { ensureUserChannelOnline } from '@/lib/whatsapp-worker';

async function runEnsure(req: NextRequest) {
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
  const sessionId =
    (typeof body?.sessionId === 'string' && body.sessionId.trim()) ||
    req.nextUrl.searchParams.get('sessionId') ||
    undefined;
  const out = await ensureUserChannelOnline(user.id, sessionId);
  return NextResponse.json(out);
}

export const GET = runEnsure;
export const POST = runEnsure;
```

```ts
// app/api/cron/whatsapp-keepalive/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { keepFleetAlive } from '@/lib/whatsapp-worker';

export async function GET(req: NextRequest) {
  const auth = req.headers.get('authorization');
  if (process.env.CRON_SECRET && auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const baseUrl = (process.env.WHATSAPP_WORKER_URL || '').replace(/\/+$/, '');
  const [health, fleet] = await Promise.all([
    baseUrl
      ? fetch(`${baseUrl}/health?keepalive=1`, { cache: 'no-store', signal: AbortSignal.timeout(10_000) }).then((r) =>
          r.json().catch(() => null)
        )
      : null,
    keepFleetAlive().catch((err) => ({ ok: false, error: err instanceof Error ? err.message : 'Ping failed' })),
  ]);
  return NextResponse.json({ ok: true, health, fleet });
}
```

```json
// vercel.json (keep-alive cron every 5 minutes)
{
  "crons": [
    {
      "path": "/api/cron/whatsapp-keepalive",
      "schedule": "*/5 * * * *"
    }
  ]
}
```

---

## 7. Vercel Frontend UI Upgrade Guide (Modern Design & Synced Controls)

Bring the Vercel UI up to parity with the upgraded Worker Console:

1. **Design Direction (Obsidian & Emerald Operations Shell)**:
   - Dark obsidian surfaces (`#080B0F` background, `#0E1319` cards, `1px solid rgba(255,255,255,0.08)` borders), high-contrast text (`#F1F5F9`), emerald `#10B981` primary accents, amber `#F59E0B` reconnecting alerts, crisp monospace badges (`JetBrains Mono`) for pairing codes & JIDs, `tabular-nums` for latencies/uptime/counts, zero generic SaaS fluff.
   - Mobile-first sticky top header + responsive bottom navigation bar (`Overview`, `WhatsApp`, `Bot Menu & Modes`, `Contacts`, `Statuses`, `Schedules`, `Settings`).
2. **Auth & Onboarding Screen (`/login`, `/register`)**:
   - Single centered card with email OR phone sign-in, password **Show/Hide** toggle, loading spinner state on submit, clear inline error notice (for wrong password, suspended account, or blocked browser cookies), and `"Stay signed in for 25 days"` reassurance.
3. **WhatsApp Connection Card (Anti-Flicker + Always-On)**:
   - Displays **Connected** (green), **Reconnecting automatically...** (amber — do **not** show "Scan QR again" during `515` stream restarts or worker deploys!), or **Pairing Required**.
   - **8-Digit Pairing Code Panel**: Prominent copyable `ABCD-EFGH` badge with step-by-step WhatsApp Linked Devices guide (`Settings → Linked Devices → Link with phone number`), plus optional QR toggle (`pairingCodeEnabled` / `qrPairingEnabled` respected from `/api/whatsapp/settings` -> `featureFlags`).
   - **Always-On Channel Guard**: On dashboard mount and whenever `lastActivityAt` is >90s old, call `POST /api/whatsapp/channel/ensure` automatically, then subscribe to `/api/whatsapp/ws-token` WebSocket for instant `connection.update`, `message.*`, `status.received`, `contact.updated`, and `settings.updated` updates.
4. **Bot Mode, Menu Style, View-Once & Command Center Tab**:
   - **Bot Mode Toggle**: `🌍 Public` (everyone can run public commands) vs `🔒 Private` (only owner runs commands; AI conversations stay active).
   - **Menu Design Selector**: `Style 2 — Stylized Box Cards` (default) vs `Style 1 — Compact Clean`.
   - **Owner Name Input**: Defaults to `khamic inc` (`ownerName`), plus **Command Prefix** selector (`.`, `!`, `/`, `#`).
   - **Anti-Delete Shield & Vault Toggle** (`antiDeleteEnabled`): Recover deleted chats and eligible media to owner self-chat + view/download recovered items in `/api/whatsapp/anti-delete`.
   - **View-Once Saver Toggle** (`viewOnceEnabled`, `viewOnceAutoSave`): Capture view-once photos, videos, and audio; render inline previews + Download + **"Send to WhatsApp"** button via `/api/whatsapp/view-once`.
   - **88-Command Directory Explorer**: Filterable 10-category drawer (`OWNER`, `AI`, `STATUS`, `ADMIN`, `AUTOMATION`, `MEDIA`, `SCHEDULING`, `GENERAL`, `TOOLS`, `FUN`) showing copyable WhatsApp commands (`.menu`, `.allmenu`, `.model`, `.vv`, `.autoview`, `.autoreact`, `.pair`, `.mode`, `.qr`, `.poll`, `.fancy`, `.define`, `.time`, `.checkwa`, `.getpp`, `.hidetag`, `.ship`, etc.) matching the active user prefix.
   - **Fast OpenRouter Model Selector (`aiModel`)**: Let users choose from the 32 fast OpenRouter models (including 16 `:free` zero-credit models) or leave blank for Auto Pool (`openrouter/free` + existing-key credit failover).
5. **Contacts (`@lid` Safe), 24h Status Viewer, Emoji Reactions & Vaults Tabs**:
   - **Contacts**: Show `displayName`, formatted `+phoneNumber`, and `"Unresolved LID"` pill when `resolutionStatus === 'unresolved_lid'` (never strip `@lid` and treat the ID as a phone number!), plus **"Sync Contacts"** (`POST /api/whatsapp/contacts`) and `Default` / `Watch` / `Exclude` buttons.
   - **Status Controls & Reactions**: Per-user **Auto-View Statuses** (`autoViewStatus`) toggle, **Auto Emoji Reactions** (`autoReactStatus`), customizable **Single Emoji or Emoji List** (`statusReactionEmojis`), picker mode (`rotate | random | single`), quick emoji reaction buttons (`❤️`, `🔥`, `😂`) on each 24h status, plus **My Status Reactions History** feed (`statuses/reactions`).
   - **View-Once & Anti-Delete Vaults**: Live panels updated over WS (`view_once.captured`, `anti_delete.recovered`) allowing users to view images/videos/voice notes inline, download files, or forward back to WhatsApp.
   - **Schedules & Retries**: Create daily/weekly/one-shot scheduled messages, cancel pending queues, and one-click retry failed deliveries (`GET/POST/DELETE /api/whatsapp/schedules` & `/retries`).
6. **Admin Global Feature Switches Panel (`user.role === 'admin'`)**:
   - Read `featureFlags` from `GET /health` or `/api/whatsapp/settings`, and allow admins to toggle global switches (`aiRepliesEnabled`, `interactiveMenuEnabled`, `statusViewerEnabled`, `viewOnceSaverEnabled`, `mediaToolsEnabled`, `groupManagementEnabled`, `schedulingEnabled`, `utilitiesEnabled`, `memoryAndEmotionEnabled`, `flirtFeatureEnabled`, `antiDeleteEnabled`, `pairingCodeEnabled`, `qrPairingEnabled`, `maintenanceMode`) cleanly via your admin endpoint or Worker Admin Console.

---

## 8. Required Environment Variables Checklist (Both Apps Must Match)

| Variable | Vercel | Worker | Notes |
| :--- | :--- | :--- | :--- |
| `DATABASE_URL` / `NEON_DATABASE_URL` | Yes | Yes | Identical Neon PostgreSQL URL (`sslmode=require`). |
| `APP_SECRET` | Yes | Yes | Identical 32+ char hex secret (signs Vercel auth cookies + Worker HMAC). |
| `WORKER_SIGNING_SECRET` | Optional | Optional | Set identically on both if overriding `APP_SECRET`. |
| `WHATSAPP_WORKER_URL` | Yes | — | Public HTTPS URL of your Worker (no trailing slash). |
| `APP_URL` / `NEXT_PUBLIC_APP_URL` | Yes | Optional | Public HTTPS URL of your Vercel app (shown in WhatsApp `.menu` footer). |
| `WORKER_ADMIN_PIN` | — | Recommended | PIN for Worker Admin Console (`/login`). |
| `CRON_SECRET` | Recommended | — | Secures `GET /api/cron/whatsapp-keepalive`. |
| `AUTH_TRUST_HOST` | `true` | — | Required if Vercel uses NextAuth/Auth.js v5 behind custom/preview domains. |
