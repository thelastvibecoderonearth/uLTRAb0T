# Ultimate Bot — Authoritative Vercel ↔ Railway Worker Integration Guide (`vercel.md`)

> **Audience**: Software engineers and AI coding agents working on the external **Vercel Next.js (App Router)** repository (`ultimatebot-web` or equivalent).  
> **Scope & Truthfulness**: Every endpoint path, HMAC canonical format, request/response field, PostgreSQL table, 7-stage health signal, and worker lease behavior in this document matches the verified runtime implementation in this Railway worker repository (`@workspace/api-server`).  
> Never assume HTTP `/health === 200` means WhatsApp sockets are live—always read the 7 differentiated health stages described below.

---

## 1. System Architecture Overview

Ultimate Bot runs a **split distributed architecture** backed by one shared **Neon PostgreSQL** database:

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                     VERCEL (Next.js App Router)                         │
│  • User auth (login/register, 25-day HTTP-only session cookies)         │
│  • Customer Dashboard (WhatsApp pairing, Contacts + Phonebook Import,   │
│    Statuses, View-Once, Anti-Delete, AI Settings, Schedules)            │
│  • Admin Worker Intelligence Center (Railway URL manager, route probe)  │
│  • Serverless API routes -> signed HMAC HTTP calls + WSS WS token mint  │
└───────────────┬─────────────────────────────────────────┬───────────────┘
                │ Signed HTTPS (HMAC-SHA256)              │ Shared Neon PostgreSQL
                │ GET /internal/worker/*                  │ (users, bot_connections,
                │ POST /internal/whatsapp/*               │  whatsapp_auth_keys,
                │ WSS  /internal/ws?...                   │  whatsapp_contacts,
                ▼                                         │  system_settings, ...)
┌─────────────────────────────────────────────────────────▼───────────────┐
│                 RAILWAY WORKER (@workspace/api-server)                  │
│  • Persistent Baileys multi-session engine (active sessions + reconnect)│
│  • PostgreSQL server-time leader lease (`worker_leader_lease`) +        │
│    monotonic `fencingToken` preventing duplicate sockets across deploys │
│  • Leader-gated job poller (`WA_*` jobs) + 30s socket watchdog          │
│  • Signed `/internal/worker/*` discovery/health/diagnostics endpoints   │
│  • Built-in Worker Admin Operations Console (`/` & `/admin/api/*`)       │
└─────────────────────────────────────────────────────────────────────────┘
```

### Key Architectural Principles
1. **Stateful Sockets Stay on Railway Only**: Vercel serverless functions are stateless and must **never** run Baileys sockets directly. Vercel only reads/writes PostgreSQL or calls HMAC-signed worker routes.
2. **Never Conflate Process Liveness With WhatsApp Connectivity**: Always evaluate all **7 stages**:
   - `workerProcessOnline`
   - `databaseConnected`
   - `workerLeaseAcquired`
   - `whatsappSessionInitialized`
   - `whatsappAuthenticated`
   - `whatsappConnected`
   - `messageProcessingOperational`
3. **Dynamic Worker URL Resolution**: Your Vercel client should check `system_settings (key = 'worker_config')` in Neon first (saved from the Worker Intelligence Center) and fall back to `process.env.WHATSAPP_WORKER_URL`.
4. **Built-In Autonomous Worker Features (Zero Extra Work Needed on Vercel)**:
   - **Immediate WhatsApp Typing Indicator**: Worker sends `composing` presence right as inbound AI messages start thinking, refreshes every 4s, and emits `paused` in `finally`.
   - **Zero-Stress Auto Contact Sync**: Worker automatically syncs contacts, chat names, group participants, and `@lid` <-> `+phone` pairs across WhatsApp events (`connection.open`, `messaging-history.set`, `chats.upsert`, `group-participants.update`, `messages.upsert`). Manual phonebook/vCard import (`/internal/whatsapp/contacts/import`) is strictly optional.
   - **Idle AI Memory PDF Archiving**: When idle (no active AI replies), the worker consolidates learned contact facts into searchable `%PDF-1.4` dossiers stored in `bot_memory_pdfs` and indexed into `bot_knowledge_chunks` using **0 OpenRouter tokens**.
   - **Token-Optimized Verified `$0` Free Text Models**: Tight system prompts, complexity-tuned history limits, and prioritized free text models (`nvidia/nemotron-3.5-lightning:free`, `google/gemma-4-26b-a4b-it:free`, `liquid/lfm-3-1.7b:free`).

---

## 2. Environment Variables Setup

### 2.1 Shared Variables (MUST Be Identical on Railway & Vercel)
| Variable | Required | Purpose |
| :--- | :---: | :--- |
| `DATABASE_URL` (or `NEON_DATABASE_URL`) | **Yes** | Pooled Neon PostgreSQL connection string (`?sslmode=require`). |
| `APP_SECRET` | **Yes** | 32+ char random hex secret. Signs Vercel auth cookies AND computes Worker HTTP/WS HMAC signatures (`WORKER_SIGNING_SECRET` overrides if set explicitly on both). |

### 2.2 Vercel-Only Environment Variables
| Variable | Required | Purpose |
| :--- | :---: | :--- |
| `WHATSAPP_WORKER_URL` | **Yes** | Public HTTPS URL of Railway worker, no trailing slash (e.g. `https://worker.up.railway.app`). Overridden dynamically if an admin saves a verified URL into `system_settings.worker_config`. |
| `APP_URL` / `NEXT_PUBLIC_APP_URL` | Yes | Public Vercel URL (e.g. `https://yourapp.vercel.app`). |
| `CRON_SECRET` | Recommended | Protects `GET /api/cron/whatsapp-keepalive`. |
| `AUTH_TRUST_HOST` | If NextAuth v5 | Set to `true` for preview & custom domains. |

### 2.3 Railway-Only Environment Variables
| Variable | Required | Purpose |
| :--- | :---: | :--- |
| `PORT` | Managed | Railway sets `PORT`; server defaults to `3000`. |
| `WORKER_ADMIN_PIN` | Recommended | PIN protecting the worker's built-in admin console (`/login`). |
| `RAILWAY_PUBLIC_DOMAIN` | Auto | Railway populates this automatically so the worker registers `https://<domain>` in `system_settings.worker_config` if unconfigured. |

---

## 3. Authentication & HMAC Signing Contract

Every `/internal/*` route on the Railway worker is protected by **timing-safe HMAC-SHA256** with a **±60 second replay window**.

### 3.1 Secret Derivation
- Worker checks `process.env.WORKER_SIGNING_SECRET || process.env.APP_SECRET || <auto-generated DB fallback in system_settings>`.
- Both Vercel and Railway **must** use the exact same secret string. Never expose `APP_SECRET` or `WHATSAPP_WORKER_SECRET` to client-side React bundles (`NEXT_PUBLIC_*`) or API JSON responses.

### 3.2 HTTP Signing Specification
Required headers on every `/internal/worker/*` and `/internal/whatsapp/*` call:
- `X-Worker-Timestamp`: 13-digit Unix epoch milliseconds (`String(Date.now())`)
- `X-Worker-Signature`: lowercase 64-char hex HMAC-SHA256
- `X-Request-Id`: unique UUID per request (recommended for tracing)
- `Content-Type`: `application/json` (required on `POST`)

Canonical string to sign:
- **For `POST` requests**: `` `${timestamp}.${rawJsonBodyString}` ``
- **For `GET` requests** (empty body): `` `${timestamp}.` ``

### 3.3 WebSocket Signing Specification (`GET /internal/ws`)
Browser clients must **never** possess `APP_SECRET`. Instead, an authenticated Next.js route mints a short-lived signed `wss://` URL:
- Canonical string:
  - With `sessionId`: `` `${ts}.WS:${userId}:${sessionId}` ``
  - Without `sessionId`: `` `${ts}.WS:${userId}` ``
- Query parameters: `userId`, `ts`, `sig` (plus optional `sessionId`).
- Connection must open within ±60 seconds; nonce replays are rejected by the worker.

### 3.4 Drop-In Vercel Worker Client (`lib/whatsapp-worker.ts`)

```ts
import crypto from 'node:crypto';
import { pool } from '@/lib/db';

function getWorkerSecret(): string {
  const s = (process.env.WORKER_SIGNING_SECRET || process.env.APP_SECRET || '').trim();
  if (!s) throw new Error('APP_SECRET (or WORKER_SIGNING_SECRET) is missing on Vercel.');
  return s;
}

export async function resolveWorkerBaseUrl(): Promise<string> {
  // 1. Prefer verified admin-saved URL in Neon system_settings.worker_config
  try {
    const res = await pool.query<{ value: unknown }>(
      `SELECT value FROM system_settings WHERE key = 'worker_config' LIMIT 1`
    );
    const val = res.rows[0]?.value;
    const obj = typeof val === 'string' ? JSON.parse(val) : val;
    const dbUrl = typeof obj?.url === 'string' ? obj.url.trim().replace(/\/+$/, '') : '';
    if (dbUrl.startsWith('https://')) return dbUrl;
  } catch {
    // Fall back safely to env var
  }
  const envUrl = (process.env.WHATSAPP_WORKER_URL || '').trim().replace(/\/+$/, '');
  if (!envUrl) throw new Error('WHATSAPP_WORKER_URL is not configured.');
  return envUrl;
}

export function signWorkerPayload(rawBody = '') {
  const ts = String(Date.now());
  const requestId = crypto.randomUUID();
  const sig = crypto
    .createHmac('sha256', getWorkerSecret())
    .update(`${ts}.${rawBody}`)
    .digest('hex');
  return { ts, sig, requestId };
}

export async function callWorkerPost<T = Record<string, unknown>>(
  path: string,
  payload: Record<string, unknown>,
  timeoutMs = 15_000,
  overrideBaseUrl?: string
): Promise<T> {
  const baseUrl = (overrideBaseUrl || (await resolveWorkerBaseUrl())).replace(/\/+$/, '');
  const rawBody = JSON.stringify(payload ?? {});
  const { ts, sig, requestId } = signWorkerPayload(rawBody);

  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Worker-Timestamp': ts,
      'X-Worker-Signature': sig,
      'X-Request-Id': requestId,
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

export async function callWorkerGet<T = Record<string, unknown>>(
  path: string,
  timeoutMs = 10_000,
  overrideBaseUrl?: string
): Promise<T> {
  const baseUrl = (overrideBaseUrl || (await resolveWorkerBaseUrl())).replace(/\/+$/, '');
  const { ts, sig, requestId } = signWorkerPayload('');

  const res = await fetch(`${baseUrl}${path}`, {
    method: 'GET',
    headers: {
      'X-Worker-Timestamp': ts,
      'X-Worker-Signature': sig,
      'X-Request-Id': requestId,
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(timeoutMs),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Worker returned HTTP ${res.status}`);
  }
  return data as T;
}

export async function createWorkerWsUrl(userId: string, sessionId?: string): Promise<string> {
  const baseUrl = await resolveWorkerBaseUrl();
  const wsOrigin = baseUrl.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
  const ts = String(Date.now());
  const canonical = sessionId ? `${ts}.WS:${userId}:${sessionId}` : `${ts}.WS:${userId}`;
  const sig = crypto.createHmac('sha256', getWorkerSecret()).update(canonical).digest('hex');
  const params = new URLSearchParams({ userId, ts, sig });
  if (sessionId) params.set('sessionId', sessionId);
  return `${wsOrigin}/internal/ws?${params.toString()}`;
}
```

---

## 4. Authoritative Worker Endpoint Reference

### 4.1 Worker Health, Manifest & Intelligence Endpoints
| Method & Path | Auth | Safety | Key Response Fields |
| :--- | :--- | :--- | :--- |
| `GET /health` | None | Safe Read | `{ ok, service, version, instanceId, leaderLeaseActive, stateStages, sessions, lease, queues, messageProcessing, memory, database }` |
| `GET /healthz` | None | Safe Read | `{ ok, service, alwaysOnline, database, uptimeSec }` |
| `GET /readyz` | None | Safe Read | `{ ok, service, alwaysOnline, database, uptimeSec }` |
| `GET /internal/worker/manifest` | HMAC (`ts.`) | Safe Read | `{ ok, version, capabilities, authContract, routes[], vercelContract[] }` |
| `GET /internal/worker/health` | HMAC (`ts.`) | Safe Read | Full 7-stage telemetry, lease fencing token, sessions, queues, message counters, watchdog, memory, WS stats |
| `POST /internal/worker/diagnostics` | HMAC | Safe Read | `{ ok, overallStatus, checks, stateStages, lease, sessions, queues, recentErrors, telemetry }` |
| `WS /internal/ws` | WS HMAC | Safe Stream | Live user-scoped push events (`hello`, `connection.update`, `contact.updated`, `message.*`, `status.*`, `view_once.*`, `anti_delete.*`) |

### 4.2 WhatsApp Session, Messaging, Contacts, Memory PDFs & Features (`40` `POST`, HMAC-signed JSON)
| Path | Session Required | Purpose |
| :--- | :---: | :--- |
| `/internal/whatsapp/connect` | Yes (`userId`, `sessionId`) | Start QR or 8-char `pairing_code` linking (`freshAuth: true` clears old creds cleanly) |
| `/internal/whatsapp/reconnect` | Yes | Restore session from persisted Neon auth keys |
| `/internal/whatsapp/disconnect` | `sessionId` | Log out & clear WhatsApp credentials |
| `/internal/whatsapp/pause` | `sessionId` | Pause socket locally while keeping credentials intact in Neon |
| `/internal/whatsapp/ping` | Optional | Non-destructive keep-alive ping across all bots (`{}`) or one `userId`+`sessionId` |
| `/internal/whatsapp/channel/ensure` | `userId` | Verify live socket or trigger immediate recovery (`waitMs` optional, default 4500ms) |
| `/internal/whatsapp/diagnostics` | Yes | Per-session connection, DB creds status, queue health & recent logs |
| `/internal/whatsapp/send` | Yes | Send text message (`to`, `text`, optional `quotedMessageId`, `mentions`) |
| `/internal/whatsapp/send-media` | Yes | Send image/video/audio/document/sticker (`mediaBase64` or URL) |
| `/internal/whatsapp/send-location` | Yes | Send GPS pin (`latitude`, `longitude`, optional `name`, `address`) |
| `/internal/whatsapp/send-contact` | Yes | Send vCard contact card (`contactName`, `contactPhone`) |
| `/internal/whatsapp/action` | Yes | Unified media/chat action handler (`sendMedia`, `edit`, `delete`, `react`, `forward`, `read`, `presence`, `poll`, `pin`) |
| `/internal/whatsapp/react` | Yes | Send emoji reaction (`to`, `waMessageId`, `emoji`) |
| `/internal/whatsapp/edit` | Yes | Edit previously sent message |
| `/internal/whatsapp/delete` | Yes | Delete message for everyone |
| `/internal/whatsapp/pin` | Yes | Pin/unpin message (`pinSeconds`) |
| `/internal/whatsapp/ephemeral` | Yes | Set disappearing messages timer |
| `/internal/whatsapp/read` | Yes | Send read receipts (`messageIds`) |
| `/internal/whatsapp/presence` | Yes | Send `composing` / `recording` / `paused` / `available` |
| `/internal/whatsapp/poll` | Yes | Send WhatsApp poll (`question`, `options[]`, `selectableCount`) |
| `/internal/whatsapp/group/metadata` | Yes | Fetch group name, description, and participant list (`groupJid`) |
| `/internal/whatsapp/contacts/list` | **No** (`userId` only) | List normalized contacts & resolved `@lid` <-> `+phone` numbers (auto-synced from WhatsApp!) |
| `/internal/whatsapp/contacts/sync` | Yes | Pull live WhatsApp contacts/groups into Neon |
| `/internal/whatsapp/contacts/update` | **No** (`userId` only) | Update contact watch mode (`default` / `watch` / `exclude`), display name, or notes |
| **`/internal/whatsapp/contacts/import`** | **No** (`userId` only) | Optional manual import from phonebook / `.vcf` / `.csv` / pasted numbers (`contacts[]`, optional `defaultCountryCode`) |
| **`/internal/whatsapp/memory/list`** | **No** (`userId` only) | List consolidated AI Long-Term Memory PDFs created automatically when the worker is idle |
| **`/internal/whatsapp/memory/consolidate`** | **No** (`userId` only) | Trigger AI memory -> PDF consolidation (`force?: boolean`, skips while busy unless forced) |
| **`/internal/whatsapp/memory/pdf`** | **No** (`userId` only) | Fetch base64 `.pdf` dossier (`{ id, title, pdfBase64 }`) for download on Vercel |
| `/internal/whatsapp/status` | Yes | Publish personal WhatsApp status |
| `/internal/whatsapp/statuses/list` | **No** (`userId` only) | List captured 24h statuses |
| `/internal/whatsapp/statuses/download` | Yes | Download/save specific status media to owner chat |
| `/internal/whatsapp/statuses/preferences` | **No** (`userId` only) | Get/save `autoViewStatus`, `autoReactStatus`, emoji list, notification rules |
| `/internal/whatsapp/statuses/react` | Yes | Manually react to a contact's status with an emoji |
| `/internal/whatsapp/statuses/reactions` | **No** (`userId` only) | List sent status reaction history |
| `/internal/whatsapp/view-once/list` | **No** (`userId` only) | List captured view-once media |
| `/internal/whatsapp/view-once/save` | Yes | Forward captured view-once item to owner's WhatsApp chat |
| `/internal/whatsapp/anti-delete/list` | **No** (`userId` only) | List recovered deleted messages/media |
| `/internal/whatsapp/settings` | **No** (`userId` only) | Read/update per-user bot settings or global `featureFlags` |
| `/internal/whatsapp/schedules` | **No** (`userId` only) | List, create (`sessionId` needed), or cancel scheduled messages |
| `/internal/whatsapp/retries` | **No** (`userId` only) | List, retry, or cancel failed outbound retries |

---

## 5. Phonebook Contact Import Feature (For Any Vercel User)

Every authenticated Vercel user can import contacts from their phone into their private WhatsApp directory (`whatsapp_contacts`) **even before or after pairing WhatsApp**, using:
1. **Native Mobile Contact Picker API** (`navigator.contacts.select(['name', 'tel'], { multiple: true })`) — works natively on **Chrome / Android WebView / Samsung Internet** over HTTPS without broad OS permissions.
2. **Universal `.vcf` (vCard) & `.csv` File Upload** — works identically on **iPhone Safari / iOS WKWebView**, **Desktop**, and older Android WebViews (users tap *Share / Export Contacts (.vcf)* from Apple Contacts or Google Contacts).
3. **Quick Copy/Paste Batch Import** — accepts `Name, +254712345678` or raw phone numbers one per line, normalizing local numbers (e.g., `0712345678` -> `254712345678` via `defaultCountryCode`).

### 5.1 Vercel Next.js API Route: `app/api/whatsapp/contacts/import/route.ts`

```ts
import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { pool } from '@/lib/db';
import { callWorkerPost } from '@/lib/whatsapp-worker';

export interface ImportContactItem {
  name?: string;
  phone: string;
  customNotes?: string;
  statusWatchMode?: 'default' | 'watch' | 'exclude';
}

export async function POST(req: NextRequest) {
  const user = await getCurrentUser(req);
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const rawContacts = Array.isArray(body?.contacts) ? body.contacts : [];
  if (rawContacts.length === 0) {
    return NextResponse.json({ error: 'Provide at least one contact with a phone number.' }, { status: 400 });
  }
  if (rawContacts.length > 500) {
    return NextResponse.json({ error: 'Maximum 500 contacts per import batch.' }, { status: 400 });
  }

  const sanitizedContacts: ImportContactItem[] = rawContacts
    .filter((c: unknown): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
    .map((c) => ({
      name: typeof c.name === 'string' ? c.name.trim().slice(0, 80) : undefined,
      phone: typeof c.phone === 'string' ? c.phone.trim() : '',
      customNotes: typeof c.customNotes === 'string' ? c.customNotes.trim().slice(0, 300) : undefined,
      statusWatchMode:
        c.statusWatchMode === 'watch' || c.statusWatchMode === 'exclude' || c.statusWatchMode === 'default'
          ? c.statusWatchMode
          : undefined,
    }))
    .filter((c) => c.phone.replace(/\D/g, '').length >= 7);

  if (sanitizedContacts.length === 0) {
    return NextResponse.json({ error: 'No valid phone numbers found in import payload.' }, { status: 400 });
  }

  // Look up user's sessionId if they have paired one (optional: import works even without an active session)
  const connRes = await pool
    .query<{ session_id: string }>(`SELECT session_id FROM bot_connections WHERE user_id = $1 LIMIT 1`, [user.id])
    .catch(() => ({ rows: [] as Array<{ session_id: string }> }));
  const sessionId =
    (typeof body?.sessionId === 'string' && body.sessionId.trim()) ||
    connRes.rows[0]?.session_id ||
    undefined;

  const defaultCountryCode =
    typeof body?.defaultCountryCode === 'string'
      ? body.defaultCountryCode.replace(/\D/g, '').slice(0, 5) || '254'
      : '254';

  const result = await callWorkerPost<{
    ok: boolean;
    imported: number;
    updated: number;
    skipped: number;
    totalProcessed: number;
    contacts: Array<{ displayName: string | null; phoneNumber: string; primaryJid: string }>;
  }>('/internal/whatsapp/contacts/import', {
    userId: user.id,
    sessionId,
    defaultCountryCode,
    contacts: sanitizedContacts,
  });

  return NextResponse.json(result);
}
```

### 5.2 Drop-In React Component: `components/ImportPhoneContacts.tsx`

```tsx
'use client';

import React, { useEffect, useState } from 'react';

type ImportedItem = { name?: string; phone: string };

function parseVcf(raw: string): ImportedItem[] {
  const blocks = raw.split(/BEGIN:VCARD/i);
  const out: ImportedItem[] = [];
  for (const block of blocks) {
    if (!/END:VCARD/i.test(block)) continue;
    const unfolded = block.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '');
    let fn = '';
    const tels: string[] = [];
    for (const line of unfolded.split(/\r?\n/)) {
      const idx = line.indexOf(':');
      if (idx === -1) continue;
      const key = line.slice(0, idx).toUpperCase();
      const val = line.slice(idx + 1).trim();
      if (!val) continue;
      if (key === 'FN' || key.startsWith('FN;')) fn = val;
      else if (key === 'TEL' || key.startsWith('TEL;')) tels.push(val);
    }
    for (const phone of tels) {
      out.push({ name: fn || undefined, phone });
    }
  }
  return out;
}

function parseCsvOrText(raw: string): ImportedItem[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (/BEGIN:VCARD/i.test(trimmed)) return parseVcf(trimmed);

  const out: ImportedItem[] = [];
  for (const line of trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
    if (/^name[,;\t]/i.test(line) && /phone|tel|number/i.test(line)) continue;
    const parts = line.split(/[,;\t|]/).map((s) => s.trim().replace(/^["']|["']$/g, ''));
    if (parts.length >= 2) {
      const p0IsPhone = parts[0].replace(/\D/g, '').length >= 7 && !/[a-z]/i.test(parts[0]);
      out.push({
        name: (p0IsPhone ? parts[1] : parts[0]) || undefined,
        phone: p0IsPhone ? parts[0] : parts[1],
      });
    } else if (line.replace(/\D/g, '').length >= 7) {
      out.push({ phone: line });
    }
  }
  return out;
}

export function ImportPhoneContacts({ onImported }: { onImported?: () => void }) {
  const [hasContactPicker, setHasContactPicker] = useState(false);
  const [countryCode, setCountryCode] = useState('254');
  const [pasteText, setPasteText] = useState('');
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);

  useEffect(() => {
    const nav = navigator as Navigator & {
      contacts?: { select?: (props: string[], opts?: { multiple?: boolean }) => Promise<Array<{ name?: string[]; tel?: string[] }>> };
    };
    setHasContactPicker(Boolean(nav.contacts && typeof nav.contacts.select === 'function'));
  }, []);

  async function uploadBatch(contacts: ImportedItem[], sourceLabel: string) {
    if (contacts.length === 0) {
      setNotice({ text: `No valid phone numbers found in ${sourceLabel}.`, error: true });
      return;
    }
    setLoading(true);
    setNotice(null);
    try {
      const res = await fetch('/api/whatsapp/contacts/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          defaultCountryCode: countryCode,
          contacts: contacts.slice(0, 500),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Import failed');
      setNotice({
        text: `Imported from ${sourceLabel}: ${data.imported} added, ${data.updated} updated (${data.skipped} skipped).`,
      });
      onImported?.();
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : 'Import failed', error: true });
    } finally {
      setLoading(false);
    }
  }

  async function handleNativePicker() {
    const nav = navigator as Navigator & {
      contacts?: { select?: (props: string[], opts?: { multiple?: boolean }) => Promise<Array<{ name?: string[]; tel?: string[] }>> };
    };
    if (!nav.contacts?.select) {
      setNotice({
        text: 'Phone Contact Picker works on Chrome/Android WebView over HTTPS. On iPhone or desktop, upload a .vcf file or paste numbers below.',
        error: true,
      });
      return;
    }
    try {
      const picked = await nav.contacts.select(['name', 'tel'], { multiple: true });
      const items: ImportedItem[] = [];
      for (const entry of picked) {
        const name = Array.isArray(entry.name) ? entry.name[0] : undefined;
        for (const phone of entry.tel || []) {
          if (phone) items.push({ name, phone });
        }
      }
      await uploadBatch(items, 'phonebook');
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        setNotice({ text: 'Phonebook picker was cancelled or blocked.', error: true });
      }
    }
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      setNotice({ text: 'File must be smaller than 2 MB.', error: true });
      return;
    }
    const text = await file.text();
    const items = parseCsvOrText(text);
    await uploadBatch(items, file.name);
  }

  return (
    <div className="rounded-xl border border-white/10 bg-[#0E1319] p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-slate-100">Import Contacts From Phone</h3>
          <p className="text-xs text-slate-400">
            Pick directly from Android phonebook, upload a <code>.vcf</code> / <code>.csv</code> export (iPhone &amp; Android), or paste numbers.
          </p>
        </div>
        <span className="text-xs text-emerald-400">
          {hasContactPicker ? 'Phone Picker Ready' : '.vcf / .csv / Paste Ready'}
        </span>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-xs text-slate-300 space-y-1 block">
          <span>Default Country Code</span>
          <input
            value={countryCode}
            onChange={(e) => setCountryCode(e.target.value.replace(/\D/g, '').slice(0, 5))}
            placeholder="254"
            className="w-full rounded-lg border border-white/10 bg-[#080B0F] px-3 py-2 text-sm text-slate-100"
          />
        </label>
        <label className="text-xs text-slate-300 space-y-1 block">
          <span>Upload .vcf (vCard) or .csv</span>
          <input
            type="file"
            accept=".vcf,.vcard,.csv,.txt,text/vcard,text/csv"
            onChange={handleFileChange}
            className="w-full rounded-lg border border-white/10 bg-[#080B0F] px-3 py-1.5 text-sm text-slate-200"
          />
        </label>
      </div>

      <textarea
        rows={3}
        value={pasteText}
        onChange={(e) => setPasteText(e.target.value)}
        placeholder={'Alice, +254712345678\nBob, 0722000111'}
        className="w-full rounded-lg border border-white/10 bg-[#080B0F] p-2.5 text-sm text-slate-100"
      />

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={loading}
          onClick={handleNativePicker}
          className="rounded-lg bg-emerald-500 px-3.5 py-2 text-sm font-semibold text-slate-950 disabled:opacity-50"
        >
          {loading ? 'Importing…' : 'Pick From Phone Contacts'}
        </button>
        <button
          type="button"
          disabled={loading || !pasteText.trim()}
          onClick={() => uploadBatch(parseCsvOrText(pasteText), 'pasted list')}
          className="rounded-lg border border-white/15 px-3.5 py-2 text-sm font-medium text-slate-200 disabled:opacity-50"
        >
          Import Pasted Numbers
        </button>
      </div>

      {notice && (
        <p className={`text-xs ${notice.error ? 'text-rose-400' : 'text-emerald-400'}`}>
          {notice.text}
        </p>
      )}
    </div>
  );
}
```

> **Note**: Because **automatic WhatsApp contact syncing** now captures contacts, chat names, group members, and `@lid` <-> `+phone` pairs in the background, keep this Phonebook Import section inside a collapsible *"Optional: Import Phone Contacts"* panel in your Vercel UI so users are never forced to import manually.

---

## 5b. AI Long-Term Memory PDFs (Vercel Proxy Routes)

When the Railway worker is idle, it automatically consolidates learned facts, preferences, and conversation highlights for each contact into searchable `.pdf` dossiers (`bot_memory_pdfs`) with **0 AI tokens spent**. Your Vercel Next.js app can expose a clean read/download/consolidate API:

```ts
// app/api/whatsapp/memory/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { callWorkerPost } from '@/lib/whatsapp-worker';

export async function GET(req: NextRequest) {
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const limitParam = Number(req.nextUrl.searchParams.get('limit') || '30');
  const limit = Number.isFinite(limitParam) ? Math.min(100, Math.max(1, limitParam)) : 30;
  const data = await callWorkerPost<{ ok: boolean; pdfs: unknown[]; workerBusy: boolean }>(
    '/internal/whatsapp/memory/list',
    { userId: user.id, limit }
  );
  return NextResponse.json(data);
}

export async function POST(req: NextRequest) {
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const data = await callWorkerPost('/internal/whatsapp/memory/consolidate', {
    userId: user.id,
    force: Boolean(body?.force),
    limit: typeof body?.limit === 'number' ? body.limit : 20,
  });
  return NextResponse.json(data);
}
```

```ts
// app/api/whatsapp/memory/[id]/pdf/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { callWorkerPost } from '@/lib/whatsapp-worker';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const { id } = await context.params;
  const item = await callWorkerPost<{
    ok: boolean;
    id: string;
    title: string;
    pdfBase64: string;
  }>('/internal/whatsapp/memory/pdf', { userId: user.id, id });

  const buffer = Buffer.from(item.pdfBase64, 'base64');
  const safeName = (item.title || 'contact-memory')
    .replace(/[^a-z0-9._-]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();

  return new NextResponse(buffer, {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${safeName || 'contact-memory'}.pdf"`,
      'Cache-Control': 'no-store',
    },
  });
}
```

---

## 6. Worker Intelligence Center (Vercel Admin Dashboard Spec)

Inside Vercel's Admin UI (`user.role === 'admin'`), create a dedicated **"Worker Intelligence Center"** section backed by server-side Next.js Admin API routes:

### 6.1 Required Admin Proxy Routes on Vercel (`app/api/admin/worker-intel/...`)
Every route MUST check `const user = await getCurrentUser(req); if (!user || user.role !== 'admin') return 403;`:

| Vercel Admin Route | Behavior |
| :--- | :--- |
| `GET /api/admin/worker-intel/state` | Loads `system_settings.worker_config`, queries `worker_integration_history` & `worker_ai_reports` from Neon, fetches `GET /internal/worker/health`, `GET /internal/worker/manifest`, and `POST /internal/worker/diagnostics`. |
| `POST /api/admin/worker-intel/save-url` | **SSRF-validates** submitted URL (`https:` only, resolves DNS with `dns.lookup({ all: true })` and blocks loopback/RFC1918/CGNAT/link-local `169.254.*`/ULA), saves into `system_settings.key='worker_config'` (`{ url, autoRegistered: false, label, updatedAt }`), then runs discovery & safe route verification automatically. |
| `POST /api/admin/worker-intel/discover` | Fetches `/health`, signed `GET /internal/worker/manifest`, signed `GET /internal/worker/health`, signed `POST /internal/worker/diagnostics`, compares remote `routes` against expected contract, stores sanitized snapshot in `worker_integration_history`. |
| `POST /api/admin/worker-intel/test-route` | Allows testing ONLY routes with `safety === 'read_only_safe'` (`/health`, `/healthz`, `/readyz`, `/internal/worker/manifest`, `/internal/worker/health`, `/internal/worker/diagnostics`, `/internal/whatsapp/ping` `{}`), plus negative unsigned 401 check. Never sends live WhatsApp messages or disconnects accounts. |
| `POST /api/admin/worker-intel/ai-analyze` | Proxies admin request to worker `/admin/api/worker-intel/ai-analyze` or reads `worker_ai_reports` directly in Neon (text-only telemetry, zero secrets in prompt). |

### 6.2 Five UI Sub-Sections in Vercel Admin
1. **A. Worker Connection**: HTTPS URL input, `Save & Auto-Verify`, `Test Connection`, `Discover Routes`, `Reconnect Diagnostics`, version/build badge, last verification time & auth/error status.
2. **B. Live Health (7 Stages)**: Visual grid of `workerProcessOnline`, `databaseConnected`, `workerLeaseAcquired`, `whatsappSessionInitialized`, `whatsappAuthenticated`, `whatsappConnected`, `messageProcessingOperational` + active DB lease owner + `fencingToken` + lease expiry countdown + connected vs desired vs degraded vs reconnecting counts + queue depth + RSS/Heap memory.
3. **C. Route Explorer**: Filterable table (`All` / `Read-Safe Only` / `Compatible` / `Missing/Mismatch`) with individual `Test` button on `READ SAFE` endpoints and `Protected` lock indicator on mutating routes.
4. **D. AI Engineering Report**: Deterministic invariant checklist + text-only OpenRouter findings, severity tags (`CRITICAL`/`HIGH`/`MEDIUM`/`LOW`), diff viewer, two-step confirmation for staged patches (patches must ONLY be applied on the worker repo when admin explicitly confirms).
5. **E. Integration History**: Clean table reading `worker_integration_history` (timestamp, event type, status, target URL, worker version, summary).

---

## 7. Neon Database Tables Used Across Both Services

Both Vercel and Railway share these key tables (created/updated idempotently by the worker's `ensurePlatformTables()` & `ensureBehaviorTables()`):
- `users`, `sessions` — accounts, subscription status, active flag (`status = 'active'`).
- `bot_connections` — WhatsApp session IDs, connection state (`connected`, `reconnecting`, `needs_reauth`, `disconnected`, `paused`), phone number, pairing code/QR, encrypted credentials (`encrypted_creds`), last error/activity.
- `whatsapp_auth_keys` — encrypted Signal/Baileys pre-keys & sessions.
- `whatsapp_contacts` — normalized `primary_jid`, `phone_jid`, `phone_number`, `lid_jid`, `display_name`, `resolution_status`, `status_watch_mode`, `custom_notes` (**populated automatically from WhatsApp events, chats, groups & messages**).
- `bot_memory_pdfs`, `bot_knowledge_docs`, `bot_knowledge_chunks` — idle-consolidated per-contact AI Memory PDFs (`pdf_b64`, `content_text`, `content_hash`, `facts_count`) indexed locally into `bot_knowledge_chunks` (`collection = 'ai_memory'`) with zero extra OpenRouter tokens.
- `whatsapp_lid_mappings` — `@lid` ↔ `+phone` identity resolutions.
- `whatsapp_statuses`, `whatsapp_status_preferences`, `whatsapp_status_reactions` — 24h status saver + auto-view / auto-react settings & history.
- `whatsapp_view_once_items`, `whatsapp_deleted_messages` — media/text vaults.
- `bot_user_settings` — per-user bot mode, menu style, prefix, AI model overrides, anti-delete, view-once, group protection toggles.
- `bot_scheduled_messages`, `bot_failed_messages`, `worker_jobs` — schedules, dead-letter retries, and leader-gated job queue.
- `system_settings` — `worker_config` (Railway URL), `worker_leader_lease` (`ownerId`, `fencingToken`, PostgreSQL `NOW()` expiry), global `feature_flags`, `ai_control_config`.
- `worker_integration_history` — sanitized discovery, diagnostics, and patch audit log (never stores secrets). Unified columns: `id`, `event_type`, `status`, `overall_status`, `target_url`, `worker_url`, `worker_version`, `summary`, `details`, `health_snapshot`, `route_summary`, `created_at`.
- `worker_ai_reports` — engineering findings, severity, staged diffs, and test verification results. Unified columns: `id`, `severity`, `title`, `summary`, `findings`, `target_url`, `worker_version`, `engine_used`, `issue_key`, `status`, `source`, `root_cause`, `affected_files`, `recommended_fix`, `patch_diff`, `patch_target_file`, `patch_search`, `patch_replace`, `test_results`, `remaining_issues`, `model_used`, `approved_by`, `applied_at`, `created_at`, `updated_at`.

---

## 8. Worker Leader Lease & Failover Guarantees

1. **PostgreSQL Server-Clock Lease (`worker_leader_lease`)**: Expiry is computed using PostgreSQL `EXTRACT(EPOCH FROM NOW()) * 1000`, never local container clocks.
2. **Row-Lock Serialization**: Acquisition inserts `{}` with `ON CONFLICT DO NOTHING` and locks with `SELECT ... FOR UPDATE` so simultaneous Railway replicas never split-brain.
3. **Monotonic Fencing Token**: Every leadership acquisition/handoff increments `fencingToken`.
4. **No Force-Steal Over Live Leader**: Standby containers wait cleanly on `standbyLeaseTimer` with `leasePaused = true` and do not spawn Baileys sockets or run `worker_jobs` until the active leader releases on `SIGTERM`/`SIGINT` or genuinely expires after 25s.

---

## 9. Local Development & Verification Workflow

```bash
# Run worker typecheck & build locally
npm run typecheck
npm run build

# Start Railway worker locally (PORT=3000)
DATABASE_URL="postgres://..." APP_SECRET="dev-secret-hex" npm run dev
```

On Vercel locally (`next dev`):
```bash
DATABASE_URL="postgres://..." APP_SECRET="dev-secret-hex" WHATSAPP_WORKER_URL="http://localhost:3000" npm run dev
```
*(Note: Allow `http://localhost` only in local development; saved URLs stored in `system_settings.worker_config` from Admin UI must strictly be public `https://` URLs passing SSRF DNS validation.)*

---

## 10. Troubleshooting Common Integration Issues

1. **HTTP 401 `Invalid worker signature` on `/internal/*`**
   - Check that `APP_SECRET` (and `WORKER_SIGNING_SECRET` if used) match identically on Vercel and Railway.
   - Check that GET requests sign `` `${ts}.` `` (with empty body string after the dot) and POST requests sign the exact raw serialized JSON string sent in `fetch(..., { body })`.
   - Ensure system clocks on Vercel/worker are accurate within ±60 seconds.
2. **`/health` returns `200`, why are WhatsApp messages not replying?**
   - Inspect `GET /internal/worker/health` -> `stateStages`: check if `workerLeaseAcquired === false` (another replica holds the 25s lease), `whatsappAuthenticated === false` (device needs pairing), or `whatsappConnected === false` (check `sessions.byStatus`).
3. **Phone Contact Picker button shows "unsupported" in mobile WebView / iPhone Safari**
   - `navigator.contacts.select` is supported only on Chrome Android / Android WebView (M80+) over HTTPS. The UI component above automatically guides iOS/Desktop users to export & upload a `.vcf` vCard or paste phone numbers cleanly.
4. **Duplicate WhatsApp `440 connectionReplaced` errors**
   - Verify no second worker instance connects to the same Neon database with an older code version lacking DB-time row-locked lease gating (`worker_leader_lease`). Check `/internal/worker/health` -> `lease.ownerId` and `lease.fencingToken`.
