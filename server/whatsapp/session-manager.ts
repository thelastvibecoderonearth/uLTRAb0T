import crypto from 'node:crypto';
import makeWASocket, {
  Browsers,
  Contact,
  DEFAULT_CONNECTION_CONFIG,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  makeCacheableSignalKeyStore,
  proto,
  WAMessage,
  WAMessageKey,
  WASocket,
  WAVersion,
} from '@whiskeysockets/baileys';
import { Boom } from '@hapi/boom';
import pino from 'pino';
import type { Pool } from 'pg';
import { resolveLogLevel } from '../lib/logger.js';
import { getGlobalFeatureFlags } from './feature-flags.js';
import { inspectEncryptedCredsStatus, resolvePublicAppUrl, useNeonAuthState } from './neon-auth-state.js';
import { FairAccountScheduler } from './fair-scheduler.js';
import { deliverConnectionWelcomeOnce } from './welcome-delivery.js';
import {
  checkAiReplyEligibility,
  detectImageIntent,
  generateClientAiReply,
  generateOrEditImageBuffer,
  parseWorkerStudioRules,
  synthesizeSpeechBuffer,
  transcribeAudioBuffer,
  type AiModality,
  type MultimodalAudioPart,
  type MultimodalImagePart,
  type MultimodalVideoPart,
  type OwnerPresenceContext,
} from './ai-router.js';
import { getAiControlConfig } from './openrouter-quota.js';
import { evaluateAiPaceGuard, getAiPaceConfig, recordAiPaceReplySent } from './ai-pace-guard.js';
import { isValidAudioBuffer } from './openrouter-tester.js';
import { buildVCard, extractDocumentText, parseVCardSummary, resolveMediaPayload } from './media-utils.js';
import { recordWorkerActivity } from './worker-activity.js';
import {
  claimDueReminders,
  createReminder,
  getBehaviorConfig,
  markReminderRetryOrFailed,
  markReminderSent,
  parseReminderCommand,
  upsertContactMemory,
} from './behavior-store.js';
import { ensurePlatformTables } from './platform-schema.js';
import {
  recordLidMapping,
  resolveIdentity,
  resolveOutboundTarget,
  syncGroupDirectory,
  syncWhatsAppContacts,
} from './identity-resolver.js';
import {
  deliverStatusToOwnerChat,
  getStatusItemById,
  ingestStatusMessage,
  purgeExpiredStatuses,
  reactToStatusMessage,
} from './status-service.js';
import {
  checkGroupAntiLinkAndSpam,
  handleGroupWelcomeGoodbyeEvent,
} from './feature-modules.js';
import { extractCommandTokens, formatBoxCard, routePlatformCommand } from './menu-router.js';
import {
  claimDueScheduledMessages,
  getUserBotSettings,
  markScheduledRetryOrFailed,
  markScheduledSent,
} from './user-settings.js';
import {
  captureViewOnceMessage,
  recordDeletedMessageRecovery,
  saveViewOnceItemToOwner,
  unwrapViewOnceInner,
} from './vault-service.js';
import { publishWorkerEvent } from './ws-hub.js';
import { getWorkerInstanceId, getWorkerLeaseOwner } from './worker-lease.js';

const logger = pino({ level: resolveLogLevel() });
const VERSION_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const WATCHDOG_INTERVAL_MS = 30_000;
const PRESENCE_PING_INTERVAL_MS = 2 * 60 * 1000;
const BOT_KEEPALIVE_INTERVAL_MS = 3 * 60 * 1000;
const PREKEY_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;
const RESTORE_CONCURRENCY = 20;
const PING_CONCURRENCY = 25;
const WATCHDOG_PING_BATCH = 35;
const TRANSIENT_BACKOFFS_MS = [3_000, 6_000, 12_000, 24_000, 30_000];

export type KeepAliveSource = 'worker_timer' | 'vercel' | 'job' | 'admin';

export type KeepAliveSweepResult = {
  checkedAt: string;
  source: KeepAliveSource;
  totalDesired: number;
  pinged: number;
  alive: number;
  recovered: number;
  failed: number;
  durationMs: number;
};

function normalizeBareJid(jid: string | undefined | null): string {
  if (!jid) return '';
  return jid.split(':')[0].split('@')[0];
}

export function normalizeWhatsAppPhone(raw: string | undefined | null): string | null {
  if (!raw) return null;
  let digits = raw.replace(/\D/g, '');
  if (!digits) return null;
  if (digits.startsWith('00') && digits.length > 10) {
    digits = digits.slice(2);
  }
  if (digits.startsWith('2540') && digits.length === 13 && (digits[4] === '7' || digits[4] === '1')) {
    return `254${digits.slice(4)}`;
  }
  if (digits.startsWith('0') && digits.length >= 9 && digits.length <= 10) {
    return `254${digits.slice(1)}`;
  }
  return digits;
}

export function buildProgressiveTextChunks(fullText: string): string[] {
  const clean = fullText.trim();
  if (!clean || clean.length < 32) return clean ? [clean] : [];
  const tokens = clean.match(/\S+\s*/g);
  if (!tokens || tokens.length < 6) return [clean];

  const total = tokens.length;
  const cuts =
    total <= 12
      ? [Math.max(2, Math.ceil(total * 0.34)), Math.max(4, Math.ceil(total * 0.72)), total]
      : [
          Math.max(3, Math.ceil(total * 0.24)),
          Math.max(5, Math.ceil(total * 0.52)),
          Math.max(7, Math.ceil(total * 0.8)),
          total,
        ];

  const chunks: string[] = [];
  for (let i = 0; i < cuts.length; i++) {
    const endIdx = Math.min(total, cuts[i]);
    const sliceText = endIdx >= total ? clean : tokens.slice(0, endIdx).join('').trimEnd();
    if (!sliceText) continue;
    if (chunks.length === 0 || chunks[chunks.length - 1] !== sliceText) {
      chunks.push(sliceText);
    }
  }
  if (chunks.length === 0 || chunks[chunks.length - 1] !== clean) {
    chunks.push(clean);
  }
  return chunks.slice(0, 4);
}

export function normalizeRecipientJid(rawTo: string): string {
  const trimmed = rawTo.trim();
  if (!trimmed) throw new Error('Recipient JID or phone number is required');
  if (trimmed.includes('@')) return trimmed;
  let digits = trimmed.replace(/\D/g, '');
  if (!digits) throw new Error('Invalid recipient phone number');
  if (digits.startsWith('00') && digits.length > 10) {
    digits = digits.slice(2);
  }
  const normalized = digits.startsWith('0') && digits.length >= 9 && digits.length <= 10 ? `254${digits.slice(1)}` : digits;
  return `${normalized}@s.whatsapp.net`;
}

type QuotedMessageContext = {
  stanzaId?: string;
  participant?: string;
  text?: string;
};

type ExtractedRichMessage =
  | {
      kind: 'text';
      text: string;
      mentionedJid: string[];
      quotedContext?: QuotedMessageContext;
    }
  | {
      kind: 'media';
      mediaKind: 'image' | 'sticker' | 'audio' | 'document' | 'video';
      caption: string;
      mimeType?: string;
      fileName?: string;
      seconds?: number;
      fileLength?: number;
      mentionedJid: string[];
      quotedContext?: QuotedMessageContext;
    }
  | {
      kind: 'structured';
      label: string;
      text: string;
      mentionedJid: string[];
      quotedContext?: QuotedMessageContext;
    }
  | { kind: 'ignore' };

type CachedAntiDeleteEntry = {
  messageId: string;
  chatJid: string;
  senderJid: string;
  senderName?: string;
  timestamp: number;
  kind: 'text' | 'image' | 'video' | 'audio' | 'sticker' | 'document' | 'other';
  text?: string;
  caption?: string;
  mimeType?: string;
  fileName?: string;
  mediaBuffer?: Buffer;
  isViewOnce?: boolean;
};

function isViewOnceMessage(rawMessage: proto.IMessage | null | undefined): boolean {
  if (!rawMessage) return false;
  if (rawMessage.viewOnceMessage || rawMessage.viewOnceMessageV2 || rawMessage.viewOnceMessageV2Extension) {
    return true;
  }
  const inner = unwrapMessageContent(rawMessage);
  if (!inner) return false;
  return Boolean(inner.imageMessage?.viewOnce || inner.videoMessage?.viewOnce || inner.audioMessage?.viewOnce);
}

function unwrapMessageContent(rawMessage: proto.IMessage | null | undefined): proto.IMessage | null {
  let msg: proto.IMessage | null | undefined = rawMessage;
  for (let i = 0; i < 5 && msg; i++) {
    if (msg.ephemeralMessage?.message) msg = msg.ephemeralMessage.message;
    else if (msg.viewOnceMessage?.message) msg = msg.viewOnceMessage.message;
    else if (msg.viewOnceMessageV2?.message) msg = msg.viewOnceMessageV2.message;
    else if (msg.viewOnceMessageV2Extension?.message) msg = msg.viewOnceMessageV2Extension.message;
    else if (msg.documentWithCaptionMessage?.message) msg = msg.documentWithCaptionMessage.message;
    else if (msg.editedMessage?.message) msg = msg.editedMessage.message;
    else break;
  }
  return msg ?? null;
}

function extractPlainTextPreview(rawMessage: proto.IMessage | null | undefined): string {
  const msg = unwrapMessageContent(rawMessage);
  if (!msg) return '';
  return (
    msg.conversation ||
    msg.extendedTextMessage?.text ||
    msg.imageMessage?.caption ||
    msg.videoMessage?.caption ||
    msg.documentMessage?.caption ||
    msg.buttonsResponseMessage?.selectedDisplayText ||
    msg.listResponseMessage?.title ||
    (msg.locationMessage ? `Location (${msg.locationMessage.degreesLatitude}, ${msg.locationMessage.degreesLongitude})` : '') ||
    (msg.audioMessage ? '[Voice note]' : '') ||
    ''
  ).trim();
}

function extractContextInfo(msg: proto.IMessage): proto.IContextInfo | null {
  return (
    msg.extendedTextMessage?.contextInfo ||
    msg.imageMessage?.contextInfo ||
    msg.videoMessage?.contextInfo ||
    msg.audioMessage?.contextInfo ||
    msg.documentMessage?.contextInfo ||
    msg.stickerMessage?.contextInfo ||
    msg.locationMessage?.contextInfo ||
    msg.contactMessage?.contextInfo ||
    null
  );
}

function extractIncomingMessage(rawMessage: proto.IMessage | null | undefined): ExtractedRichMessage {
  const msg = unwrapMessageContent(rawMessage);
  if (!msg) return { kind: 'ignore' };

  if (msg.protocolMessage || msg.reactionMessage || msg.senderKeyDistributionMessage) {
    return { kind: 'ignore' };
  }

  const ctx = extractContextInfo(msg);
  const mentionedJid = Array.isArray(ctx?.mentionedJid) ? ctx.mentionedJid.filter(Boolean) : [];
  const quotedText = ctx?.quotedMessage ? extractPlainTextPreview(ctx.quotedMessage) : '';
  const quotedContext: QuotedMessageContext | undefined =
    ctx?.stanzaId || quotedText
      ? {
          stanzaId: ctx?.stanzaId ?? undefined,
          participant: ctx?.participant ? normalizeBareJid(ctx.participant) : undefined,
          text: quotedText || undefined,
        }
      : undefined;

  if (msg.imageMessage) {
    return {
      kind: 'media',
      mediaKind: 'image',
      caption: (msg.imageMessage.caption || '').trim(),
      mimeType: msg.imageMessage.mimetype || 'image/jpeg',
      fileLength: Number(msg.imageMessage.fileLength || 0),
      mentionedJid,
      quotedContext,
    };
  }

  if (msg.stickerMessage) {
    return {
      kind: 'media',
      mediaKind: 'sticker',
      caption: '',
      mimeType: msg.stickerMessage.mimetype || 'image/webp',
      fileLength: Number(msg.stickerMessage.fileLength || 0),
      mentionedJid,
      quotedContext,
    };
  }

  if (msg.audioMessage) {
    return {
      kind: 'media',
      mediaKind: 'audio',
      caption: '',
      mimeType: msg.audioMessage.mimetype || 'audio/ogg',
      seconds: msg.audioMessage.seconds ?? undefined,
      fileLength: Number(msg.audioMessage.fileLength || 0),
      mentionedJid,
      quotedContext,
    };
  }

  if (msg.documentMessage) {
    return {
      kind: 'media',
      mediaKind: 'document',
      caption: (msg.documentMessage.caption || '').trim(),
      mimeType: msg.documentMessage.mimetype || 'application/octet-stream',
      fileName: msg.documentMessage.fileName || msg.documentMessage.title || 'document',
      fileLength: Number(msg.documentMessage.fileLength || 0),
      mentionedJid,
      quotedContext,
    };
  }

  if (msg.videoMessage) {
    return {
      kind: 'media',
      mediaKind: 'video',
      caption: (msg.videoMessage.caption || '').trim(),
      mimeType: msg.videoMessage.mimetype || 'video/mp4',
      seconds: msg.videoMessage.seconds ?? undefined,
      fileLength: Number(msg.videoMessage.fileLength || 0),
      mentionedJid,
      quotedContext,
    };
  }

  if (msg.locationMessage || msg.liveLocationMessage) {
    const loc = msg.locationMessage || msg.liveLocationMessage;
    const lat = loc?.degreesLatitude;
    const lng = loc?.degreesLongitude;
    const locName = msg.locationMessage?.name || '';
    const addr = msg.locationMessage?.address || '';
    const coords = lat !== undefined && lng !== undefined ? `${lat}, ${lng}` : 'Unknown coordinates';
    const mapUrl = lat !== undefined && lng !== undefined ? `https://maps.google.com/?q=${lat},${lng}` : '';
    const desc = [
      `[Shared Location]:`,
      locName ? `Place: ${locName}` : '',
      addr ? `Address: ${addr}` : '',
      `Coordinates: ${coords}`,
      mapUrl ? `Map: ${mapUrl}` : '',
    ]
      .filter(Boolean)
      .join(' ');
    return { kind: 'structured', label: 'location', text: desc, mentionedJid, quotedContext };
  }

  if (msg.contactMessage || msg.contactsArrayMessage) {
    const cards = msg.contactsArrayMessage?.contacts ?? (msg.contactMessage ? [msg.contactMessage] : []);
    const summaries = cards.map((c) => parseVCardSummary(c.vcard, c.displayName)).filter(Boolean);
    const desc = `[Shared Contact${summaries.length > 1 ? 's' : ''}]: ${summaries.join(' | ') || 'Contact card'}`;
    return { kind: 'structured', label: 'contact', text: desc, mentionedJid, quotedContext };
  }

  if (msg.productMessage?.product) {
    const p = msg.productMessage.product;
    const priceStr =
      p.priceAmount1000 && p.currencyCode
        ? ` (${p.currencyCode} ${(Number(p.priceAmount1000) / 1000).toFixed(2)})`
        : '';
    const desc = `[WhatsApp Business Product Inquiry]: ${p.title || 'Product'}${priceStr}${p.description ? ` — ${p.description.slice(0, 300)}` : ''}`;
    return { kind: 'structured', label: 'product', text: desc, mentionedJid, quotedContext };
  }

  if (msg.orderMessage) {
    const o = msg.orderMessage;
    const desc = `[WhatsApp Business Order]: ${o.itemCount ?? 1} item(s)${o.message ? ` — ${o.message}` : ''}`;
    return { kind: 'structured', label: 'order', text: desc, mentionedJid, quotedContext };
  }

  const text =
    msg.conversation ||
    msg.extendedTextMessage?.text ||
    msg.buttonsResponseMessage?.selectedDisplayText ||
    msg.listResponseMessage?.title ||
    msg.templateButtonReplyMessage?.selectedDisplayText ||
    '';

  if (text.trim()) {
    return { kind: 'text', text: text.trim(), mentionedJid, quotedContext };
  }

  return { kind: 'ignore' };
}

type SessionStartParams = {
  userId: string;
  sessionId: string;
  method: 'pairing_code' | 'qr';
  phoneNumber?: string;
  freshAuth?: boolean;
  waitForCodeMs?: number;
};

const ACTIVE_SESSIONS_QUERY = `
  SELECT bc.user_id::text AS user_id, bc.session_id, bc.phone_number, bc.connection_method, bc.encrypted_creds
  FROM bot_connections bc
  INNER JOIN users u ON u.id = bc.user_id
  LEFT JOIN LATERAL (
    SELECT status, trial_ends_at, current_period_end
    FROM subscriptions
    WHERE user_id = u.id
    ORDER BY updated_at DESC NULLS LAST
    LIMIT 1
  ) s ON TRUE
  WHERE u.status = 'active'
    AND bc.encrypted_creds IS NOT NULL
    AND COALESCE((bc.metadata->>'manuallyPaused')::boolean, false) = false
    AND COALESCE(bc.metadata->>'authAlert', '') NOT IN ('logged_out', 'forbidden', 'session_invalid', 'connection_replaced')
    AND (
      u.role = 'admin'
      OR s.status IS NULL
      OR s.status IN ('free', 'pending_trial')
      OR (s.status = 'trialing' AND (s.trial_ends_at IS NULL OR s.trial_ends_at > NOW()))
      OR (s.status = 'active' AND (s.current_period_end IS NULL OR s.current_period_end > NOW()))
    )
    AND (
      bc.status IN ('connected', 'reconnecting', 'initializing', 'disconnected')
      OR (
        bc.status = 'error'
        AND COALESCE(bc.last_error, '') NOT ILIKE '%logged out%'
        AND COALESCE(bc.last_error, '') NOT ILIKE '%invalid%'
        AND COALESCE(bc.last_error, '') NOT ILIKE '%replaced%'
        AND COALESCE(bc.last_error, '') NOT ILIKE '%rejected%'
        AND COALESCE(bc.last_error, '') NOT ILIKE '%suspended%'
        AND COALESCE(bc.last_error, '') NOT ILIKE '%403%'
      )
    )
`;

type BufferedChatMessage = {
  messageId: string;
  text: string;
  rawMessage: WAMessage;
  isBotMentioned: boolean;
  quotedContext?: QuotedMessageContext;
};

type PendingTextBatch = {
  timer: NodeJS.Timeout;
  sock: WASocket;
  userId: string;
  sessionId: string;
  remoteJid: string;
  items: BufferedChatMessage[];
};

export class WhatsAppSessionManager {
  private sockets = new Map<string, WASocket>();
  private sessionFlushers = new Map<string, () => Promise<void>>();
  private timers = new Map<string, NodeJS.Timeout>();
  private manualDisconnects = new Set<string>();
  private reconnectAttempts = new Map<string, number>();
  private lastPresencePing = new Map<string, number>();
  private lastPreKeyCheck = new Map<string, number>();
  private sessionStartedAt = new Map<string, number>();
  private badSessionStrikes = new Map<string, number>();
  private startingSessions = new Set<string>();
  private authenticatedSessions = new Set<string>();
  private desiredSessions = new Map<string, Omit<SessionStartParams, 'freshAuth' | 'waitForCodeMs'>>();
  private sessionStarts = new Map<string, Promise<{ pairingCode?: string; qr?: string }>>();
  private chatQueues = new Map<string, Promise<void>>();
  private readonly fairScheduler = new FairAccountScheduler({
    maxGlobalConcurrency: Math.max(4, Number(process.env.MAX_CONCURRENT_MESSAGES) || 20),
    maxPerAccountConcurrency: 2,
    maxQueuePerAccount: 50,
  });
  private recentMessages = new Map<string, Map<string, WAMessage>>();
  private recentBotSentIds = new Map<string, Set<string>>();
  private antiDeleteCache = new Map<string, Map<string, CachedAntiDeleteEntry>>();
  private antiDeleteCacheBytes = 0;
  private processedRevokeKeys = new Set<string>();
  private lastOwnerSessionActivityAt = new Map<string, number>();
  private lastOwnerChatActivityAt = new Map<string, number>();
  private ownerPresenceState = new Map<string, { state: 'online' | 'away'; at: number }>();
  private pendingTextBatches = new Map<string, PendingTextBatch>();
  private callReplyCooldowns = new Map<string, number>();
  private cachedVersion: WAVersion | null = null;
  private cachedVersionAt = 0;
  private watchdogTimer: NodeJS.Timeout | null = null;
  private keepAliveTimer: NodeJS.Timeout | null = null;
  private keepAliveInFlight: Promise<KeepAliveSweepResult> | null = null;
  private lastKeepAliveStatus: KeepAliveSweepResult | null = null;
  private watchdogRunning = false;
  private lastStatusPurgeAt = 0;
  private leasePaused = true;
  private fencingToken = 0;
  private shuttingDown = false;
  private messagesInboundTotal = 0;
  private messagesOutboundTotal = 0;
  private lastInboundAt: string | null = null;
  private lastOutboundAt: string | null = null;
  private lastWatchdogAt: string | null = null;
  private lastErrorAt: string | null = null;
  private lastErrorMessage: string | null = null;
  private inFlightAiReplies = 0;
  private lastInboundWorkAt = 0;
  private autoContactQueue = new Map<
    string,
    { userId: string; sessionId: string; sock: WASocket; items: Map<string, Partial<Contact>> }
  >();
  private autoContactTimers = new Map<string, NodeJS.Timeout>();
  private lastOpenContactSyncAt = new Map<string, number>();

  constructor(private readonly pool: Pool) {}

  public isWorkerBusy(): boolean {
    return this.inFlightAiReplies > 0 || Date.now() - this.lastInboundWorkAt < 12_000;
  }

  private queueAutoContactSync(params: {
    userId: string;
    sessionId: string;
    sock: WASocket;
    items: Array<Partial<Contact>>;
  }) {
    if (!params.items.length || this.manualDisconnects.has(params.sessionId)) return;
    let bucket = this.autoContactQueue.get(params.sessionId);
    if (!bucket) {
      bucket = {
        userId: params.userId,
        sessionId: params.sessionId,
        sock: params.sock,
        items: new Map<string, Partial<Contact>>(),
      };
      this.autoContactQueue.set(params.sessionId, bucket);
    }
    bucket.sock = params.sock;
    for (const item of params.items) {
      const key = String(item.id || item.lid || item.phoneNumber || '').trim();
      if (!key || key === 'status@broadcast' || key.endsWith('@newsletter') || key.endsWith('@broadcast')) continue;
      const prev = bucket.items.get(key) || {};
      bucket.items.set(key, {
        ...prev,
        ...item,
        name: item.name || prev.name,
        notify: item.notify || prev.notify,
        verifiedName: item.verifiedName || prev.verifiedName,
        lid: item.lid || prev.lid,
        phoneNumber: item.phoneNumber || prev.phoneNumber,
      });
    }
    if (bucket.items.size >= 60) {
      void this.flushAutoContactSync(params.sessionId);
      return;
    }
    if (!this.autoContactTimers.has(params.sessionId)) {
      const t = setTimeout(() => {
        this.autoContactTimers.delete(params.sessionId);
        void this.flushAutoContactSync(params.sessionId);
      }, 1_800);
      t.unref();
      this.autoContactTimers.set(params.sessionId, t);
    }
  }

  private async flushAutoContactSync(sessionId: string): Promise<void> {
    const existingTimer = this.autoContactTimers.get(sessionId);
    if (existingTimer) {
      clearTimeout(existingTimer);
      this.autoContactTimers.delete(sessionId);
    }
    const bucket = this.autoContactQueue.get(sessionId);
    if (!bucket || bucket.items.size === 0) return;
    this.autoContactQueue.delete(sessionId);
    if (this.sockets.get(sessionId) !== bucket.sock || this.manualDisconnects.has(sessionId)) return;

    const batch = Array.from(bucket.items.values());
    await ensurePlatformTables(this.pool).catch(() => {});
    const res = await syncWhatsAppContacts(this.pool, {
      userId: bucket.userId,
      sessionId: bucket.sessionId,
      contacts: batch,
      source: 'auto_whatsapp_sync',
      sock: bucket.sock,
    }).catch(() => ({ synced: 0, mappedPairs: 0 }));

    if (res.synced > 0 || res.mappedPairs > 0) {
      publishWorkerEvent({
        type: 'contact.updated',
        userId: bucket.userId,
        sessionId: bucket.sessionId,
        payload: { source: 'auto_whatsapp_sync', ...res },
      });
    }
  }

  private rememberRecentMessage(sessionId: string, msg: WAMessage) {
    const id = msg.key?.id;
    if (!id) return;
    let map = this.recentMessages.get(sessionId);
    if (!map) {
      map = new Map<string, WAMessage>();
      this.recentMessages.set(sessionId, map);
    }
    if (map.has(id)) map.delete(id);
    map.set(id, msg);
    if (map.size > 250) {
      const oldest = map.keys().next().value;
      if (oldest) map.delete(oldest);
    }
  }

  private getRecentMessage(sessionId: string, messageId: string): WAMessage | undefined {
    return this.recentMessages.get(sessionId)?.get(messageId);
  }

  private rememberBotSentId(sessionId: string, messageId: string | undefined | null) {
    if (!messageId) return;
    let set = this.recentBotSentIds.get(sessionId);
    if (!set) {
      set = new Set<string>();
      this.recentBotSentIds.set(sessionId, set);
    }
    set.add(messageId);
    if (set.size > 400) {
      const oldest = set.values().next().value;
      if (oldest) set.delete(oldest);
    }
  }

  private isBotSentMessage(sessionId: string, messageId: string): boolean {
    return Boolean(this.recentBotSentIds.get(sessionId)?.has(messageId));
  }

  private rememberAntiDeleteMessage(sessionId: string, sock: WASocket, msg: WAMessage) {
    const id = msg.key?.id;
    const rawChatJid = msg.key?.remoteJid;
    if (!id || !rawChatJid || msg.key?.fromMe) return;
    if (rawChatJid === 'status@broadcast' || rawChatJid.endsWith('@newsletter') || rawChatJid.endsWith('@broadcast')) {
      return;
    }
    const isViewOnce = isViewOnceMessage(msg.message);

    const inner = unwrapMessageContent(msg.message);
    if (!inner || inner.protocolMessage || inner.reactionMessage || inner.senderKeyDistributionMessage) return;

    let kind: CachedAntiDeleteEntry['kind'] = 'other';
    let text: string | undefined;
    let caption: string | undefined;
    let mimeType: string | undefined;
    let fileName: string | undefined;
    let fileLength = 0;

    if (inner.imageMessage) {
      kind = 'image';
      caption = (inner.imageMessage.caption || '').trim() || undefined;
      mimeType = inner.imageMessage.mimetype || 'image/jpeg';
      fileLength = Number(inner.imageMessage.fileLength || 0);
    } else if (inner.videoMessage) {
      kind = 'video';
      caption = (inner.videoMessage.caption || '').trim() || undefined;
      mimeType = inner.videoMessage.mimetype || 'video/mp4';
      fileLength = Number(inner.videoMessage.fileLength || 0);
    } else if (inner.audioMessage) {
      kind = 'audio';
      mimeType = inner.audioMessage.mimetype || 'audio/ogg; codecs=opus';
      fileLength = Number(inner.audioMessage.fileLength || 0);
    } else if (inner.stickerMessage) {
      kind = 'sticker';
      mimeType = inner.stickerMessage.mimetype || 'image/webp';
      fileLength = Number(inner.stickerMessage.fileLength || 0);
    } else if (inner.documentMessage) {
      kind = 'document';
      caption = (inner.documentMessage.caption || '').trim() || undefined;
      mimeType = inner.documentMessage.mimetype || 'application/octet-stream';
      fileName = inner.documentMessage.fileName || inner.documentMessage.title || 'document';
      fileLength = Number(inner.documentMessage.fileLength || 0);
    } else {
      const plain = extractPlainTextPreview(msg.message);
      if (!plain) return;
      kind = 'text';
      text = plain;
    }

    const chatJid =
      rawChatJid.endsWith('@lid') && msg.key?.remoteJidAlt?.endsWith('@s.whatsapp.net')
        ? msg.key.remoteJidAlt
        : rawChatJid;
    const senderJid =
      chatJid.endsWith('@g.us')
        ? msg.key?.participant || msg.key?.participantAlt || chatJid
        : chatJid;

    const entry: CachedAntiDeleteEntry = {
      messageId: id,
      chatJid,
      senderJid,
      senderName: msg.pushName || undefined,
      timestamp: Date.now(),
      kind,
      text,
      caption,
      mimeType,
      fileName,
      isViewOnce,
    };

    let map = this.antiDeleteCache.get(sessionId);
    if (!map) {
      map = new Map<string, CachedAntiDeleteEntry>();
      this.antiDeleteCache.set(sessionId, map);
    }
    if (map.has(id)) {
      const prev = map.get(id);
      if (prev?.mediaBuffer) this.antiDeleteCacheBytes = Math.max(0, this.antiDeleteCacheBytes - prev.mediaBuffer.length);
      map.delete(id);
    }
    map.set(id, entry);
    if (map.size > 350) {
      const oldestKey = map.keys().next().value;
      if (oldestKey) {
        const old = map.get(oldestKey);
        if (old?.mediaBuffer) this.antiDeleteCacheBytes = Math.max(0, this.antiDeleteCacheBytes - old.mediaBuffer.length);
        map.delete(oldestKey);
      }
    }

    const isMedia = kind === 'image' || kind === 'video' || kind === 'audio' || kind === 'sticker' || kind === 'document';
    if (isMedia && (!fileLength || fileLength <= 4 * 1024 * 1024)) {
      const dlTarget = isViewOnce ? unwrapViewOnceInner(msg).normalizedForDownload : msg;
      void downloadMediaMessage(
        dlTarget,
        'buffer',
        {},
        { logger: logger.child({ sessionId }, { level: 'fatal' }), reuploadRequest: sock.updateMediaMessage }
      )
        .then((buf) => {
          if (!buf || buf.length === 0 || buf.length > 4 * 1024 * 1024) return;
          entry.mediaBuffer = buf;
          this.antiDeleteCacheBytes += buf.length;
          // Evict oldest media buffers if global anti-delete cache exceeds 40 MB
          if (this.antiDeleteCacheBytes > 40 * 1024 * 1024) {
            for (const sessionMap of this.antiDeleteCache.values()) {
              for (const cached of sessionMap.values()) {
                if (cached.mediaBuffer && cached !== entry) {
                  this.antiDeleteCacheBytes = Math.max(0, this.antiDeleteCacheBytes - cached.mediaBuffer.length);
                  cached.mediaBuffer = undefined;
                  if (this.antiDeleteCacheBytes <= 30 * 1024 * 1024) break;
                }
              }
              if (this.antiDeleteCacheBytes <= 30 * 1024 * 1024) break;
            }
          }
        })
        .catch(() => {});
    }
  }

  private getAntiDeleteMessage(sessionId: string, messageId: string): CachedAntiDeleteEntry | undefined {
    return this.antiDeleteCache.get(sessionId)?.get(messageId);
  }

  private async handleMessageRevoke(params: {
    sock: WASocket;
    userId: string;
    sessionId: string;
    revokedId: string;
    chatJid: string;
    actorJid?: string;
  }) {
    const dedupKey = `${params.sessionId}::${params.revokedId}`;
    if (this.processedRevokeKeys.has(dedupKey)) return;
    this.processedRevokeKeys.add(dedupKey);
    if (this.processedRevokeKeys.size > 1500) {
      const oldest = this.processedRevokeKeys.values().next().value;
      if (oldest) this.processedRevokeKeys.delete(oldest);
    }

    const [globalFlags, userSettings] = await Promise.all([
      getGlobalFeatureFlags(this.pool),
      getUserBotSettings(this.pool, params.userId),
    ]);
    if (!globalFlags.antiDeleteEnabled || !userSettings.antiDeleteEnabled) return;

    const ownBare = normalizeBareJid(params.sock.user?.id);
    if (!ownBare) return;
    const ownChatJid = `${ownBare}@s.whatsapp.net`;

    let cached = this.getAntiDeleteMessage(params.sessionId, params.revokedId);
    if (!cached) {
      const dbRes = await this.pool
        .query<{ content: string; remote_jid: string; created_at: Date }>(
          `SELECT content, remote_jid, created_at
           FROM bot_messages
           WHERE session_id = $1 AND wa_message_id = $2 AND direction = 'inbound'
           LIMIT 1`,
          [params.sessionId, params.revokedId]
        )
        .catch(() => ({ rows: [] as Array<{ content: string; remote_jid: string; created_at: Date }> }));
      const row = dbRes.rows[0];
      if (row) {
        cached = {
          messageId: params.revokedId,
          chatJid: row.remote_jid || params.chatJid,
          senderJid: params.actorJid || row.remote_jid || params.chatJid,
          timestamp: new Date(row.created_at).getTime(),
          kind: 'text',
          text: row.content,
        };
      }
    }

    if (!cached) return;
    if (cached.isViewOnce && (!globalFlags.viewOnceSaverEnabled || !userSettings.viewOnceEnabled)) {
      return;
    }

    const senderIdentity = await resolveIdentity(this.pool, {
      userId: params.userId,
      sessionId: params.sessionId,
      rawJid: cached.senderJid || params.actorJid || params.chatJid,
      pushName: cached.senderName,
      sock: params.sock,
      persist: false,
    }).catch(() => null);

    const senderLabel =
      senderIdentity?.displayName ||
      cached.senderName ||
      (senderIdentity?.phoneNumber ? `+${senderIdentity.phoneNumber}` : null) ||
      normalizeBareJid(cached.senderJid || params.chatJid) ||
      'Unknown Contact';

    const isGroup = cached.chatJid.endsWith('@g.us');
    let chatLabel = 'Private Chat (DM)';
    if (isGroup) {
      const meta = await params.sock.groupMetadata(cached.chatJid).catch(() => null);
      chatLabel = meta?.subject ? `Group: ${meta.subject}` : `Group (${normalizeBareJid(cached.chatJid)})`;
    }

    const typeLabel =
      cached.kind === 'image'
        ? cached.isViewOnce
          ? 'View-Once Photo'
          : 'Photo'
        : cached.kind === 'video'
          ? cached.isViewOnce
            ? 'View-Once Video'
            : 'Video'
          : cached.kind === 'audio'
            ? cached.isViewOnce
              ? 'View-Once Audio'
              : 'Voice Note / Audio'
            : cached.kind === 'sticker'
              ? 'Sticker'
              : cached.kind === 'document'
                ? `Document (${cached.fileName || 'file'})`
                : 'Text Message';

    const bodyText = cached.text || cached.caption || '';

    const savedRec = await recordDeletedMessageRecovery(this.pool, {
      userId: params.userId,
      sessionId: params.sessionId,
      waMessageId: cached.messageId,
      chatJid: cached.chatJid,
      chatLabel,
      senderJid: cached.senderJid || params.chatJid,
      senderName: senderLabel,
      mediaType: cached.kind,
      textContent: bodyText || null,
      mimetype: cached.mimeType || null,
      fileName: cached.fileName || null,
      mediaBuffer: cached.mediaBuffer,
    }).catch(() => null);

    if (savedRec) {
      publishWorkerEvent({
        type: 'anti_delete.recovered',
        userId: params.userId,
        sessionId: params.sessionId,
        payload: { item: savedRec },
      });
    }

    const headerLines = [
      '🗑️ *Deleted Message Recovered*',
      `• *From:* ${senderLabel}`,
      `• *Where:* ${chatLabel}`,
      `• *Type:* ${typeLabel}`,
      bodyText ? `\n*Original Message:*\n${bodyText}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    try {
      if (cached.mediaBuffer) {
        if (cached.kind === 'image') {
          const sent = await params.sock.sendMessage(ownChatJid, {
            image: cached.mediaBuffer,
            mimetype: cached.mimeType || 'image/jpeg',
            caption: headerLines,
          });
          this.rememberBotSentId(params.sessionId, sent?.key?.id);
        } else if (cached.kind === 'video') {
          const sent = await params.sock.sendMessage(ownChatJid, {
            video: cached.mediaBuffer,
            mimetype: cached.mimeType || 'video/mp4',
            caption: headerLines,
          });
          this.rememberBotSentId(params.sessionId, sent?.key?.id);
        } else if (cached.kind === 'audio') {
          const infoSent = await params.sock.sendMessage(ownChatJid, { text: headerLines });
          this.rememberBotSentId(params.sessionId, infoSent?.key?.id);
          const audioSent = await params.sock.sendMessage(ownChatJid, {
            audio: cached.mediaBuffer,
            mimetype: cached.mimeType || 'audio/ogg; codecs=opus',
            ptt: true,
          });
          this.rememberBotSentId(params.sessionId, audioSent?.key?.id);
        } else if (cached.kind === 'sticker') {
          const infoSent = await params.sock.sendMessage(ownChatJid, { text: headerLines });
          this.rememberBotSentId(params.sessionId, infoSent?.key?.id);
          const stickerSent = await params.sock.sendMessage(ownChatJid, { sticker: cached.mediaBuffer });
          this.rememberBotSentId(params.sessionId, stickerSent?.key?.id);
        } else if (cached.kind === 'document') {
          const sent = await params.sock.sendMessage(ownChatJid, {
            document: cached.mediaBuffer,
            mimetype: cached.mimeType || 'application/octet-stream',
            fileName: cached.fileName || 'recovered-file',
            caption: headerLines,
          });
          this.rememberBotSentId(params.sessionId, sent?.key?.id);
        }
      } else {
        const sent = await params.sock.sendMessage(ownChatJid, { text: headerLines });
        this.rememberBotSentId(params.sessionId, sent?.key?.id);
      }

      recordWorkerActivity({
        category: 'whatsapp',
        summary: `Anti-Delete recovered ${typeLabel} from ${senderLabel}`,
        detail: bodyText ? bodyText.slice(0, 120) : chatLabel,
        ok: true,
      });
      publishWorkerEvent({
        type: 'activity.logged',
        userId: params.userId,
        sessionId: params.sessionId,
        payload: {
          event: 'anti_delete_recovered',
          sender: senderLabel,
          mediaType: cached.kind,
          preview: bodyText.slice(0, 120),
        },
      });
    } catch (err) {
      logger.warn(
        { err: err instanceof Error ? err.message : String(err), sessionId: params.sessionId },
        'Failed delivering anti-delete recovery message'
      );
    }
  }

  private getOwnerPresenceContext(sessionId: string, remoteJid: string): OwnerPresenceContext {
    const now = Date.now();
    const lastAny = this.lastOwnerSessionActivityAt.get(sessionId) ?? null;
    const lastChat = this.lastOwnerChatActivityAt.get(`${sessionId}::${remoteJid}`) ?? null;
    const pres = this.ownerPresenceState.get(sessionId);
    const idleMinutes = lastAny !== null ? Math.max(0, Math.floor((now - lastAny) / 60_000)) : null;

    let state: OwnerPresenceContext['state'] = 'unknown';
    if (pres && now - pres.at < 10 * 60_000) {
      state = pres.state;
    } else if (idleMinutes !== null) {
      state = idleMinutes < 3 ? 'online' : 'away';
    } else {
      state = 'away';
    }

    return {
      state,
      idleMinutes,
      ownerTextedRecentlyInChat: Boolean(lastChat !== null && now - lastChat < 10 * 60_000),
    };
  }

  private splitNaturalReplyBubbles(text: string): string[] {
    const trimmed = text.trim();
    if (!trimmed || trimmed.length > 600 || !trimmed.includes('\n\n')) return [trimmed];
    if (/https?:\/\//i.test(trimmed) || /^[-*•]\s|^\d+\.\s/m.test(trimmed)) return [trimmed];
    const parts = trimmed
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length < 2 || parts.length > 3) return [trimmed];
    if (parts.some((p) => p.length < 4 || p.length > 280)) return [trimmed];
    return parts;
  }

  private pruneCallCooldowns() {
    if (this.callReplyCooldowns.size <= 2000) return;
    const cutoff = Date.now() - 20 * 60 * 1000;
    for (const [k, ts] of this.callReplyCooldowns.entries()) {
      if (ts < cutoff) this.callReplyCooldowns.delete(k);
    }
  }

  private isAuthenticatedSocket(sessionId: string): boolean {
    const sock = this.sockets.get(sessionId);
    if (!sock || !this.authenticatedSessions.has(sessionId)) return false;
    const ws = (sock as unknown as { ws?: { isClosed?: boolean } }).ws;
    if (ws?.isClosed) return false;
    return Boolean(sock.user && sock.authState?.creds?.registered);
  }

  activeSocketCount(): number {
    return this.sockets.size;
  }

  openSocketCount(): number {
    let count = 0;
    for (const sessionId of this.sockets.keys()) {
      if (this.isAuthenticatedSocket(sessionId)) count += 1;
    }
    return count;
  }

  isSocketOpen(sessionId: string): boolean {
    return this.isAuthenticatedSocket(sessionId);
  }

  openSessionIds(): string[] {
    const ids: string[] = [];
    for (const sessionId of this.sockets.keys()) {
      if (this.isAuthenticatedSocket(sessionId)) ids.push(sessionId);
    }
    return ids;
  }

  isSessionConnecting(sessionId: string): boolean {
    if (this.isAuthenticatedSocket(sessionId)) return false;
    return Boolean(
      this.startingSessions.has(sessionId) ||
        this.sessionStarts.has(sessionId) ||
        this.timers.has(sessionId) ||
        this.sockets.has(sessionId)
    );
  }

  connectingSessionIds(): string[] {
    const ids = new Set<string>();
    for (const id of this.startingSessions) ids.add(id);
    for (const id of this.sessionStarts.keys()) ids.add(id);
    for (const id of this.timers.keys()) ids.add(id);
    for (const id of this.sockets.keys()) {
      if (!this.isAuthenticatedSocket(id)) ids.add(id);
    }
    return [...ids];
  }

  getKeepAliveStatus(): {
    intervalMs: number;
    running: boolean;
    lastSweep: KeepAliveSweepResult | null;
  } {
    return {
      intervalMs: BOT_KEEPALIVE_INTERVAL_MS,
      running: Boolean(this.keepAliveInFlight),
      lastSweep: this.lastKeepAliveStatus,
    };
  }

  setLeadershipState(hasLease: boolean, fencingToken?: number): void {
    this.leasePaused = !hasLease;
    if (typeof fencingToken === 'number' && Number.isFinite(fencingToken)) {
      this.fencingToken = fencingToken;
    }
  }

  getReliabilityTelemetry() {
    const leaseHeld = !this.leasePaused;
    const connected = this.openSocketCount();
    const reconnecting = this.connectingSessionIds().length;
    return {
      leaseHeld,
      workerLeaseAcquired: leaseHeld,
      fencingToken: this.fencingToken,
      shuttingDown: this.shuttingDown,
      desiredSessions: this.desiredSessions.size,
      initializedSockets: this.sockets.size,
      authenticatedSockets: this.authenticatedSessions.size,
      connectedSockets: connected,
      reconnectingCount: reconnecting,
      sessions: {
        desired: this.desiredSessions.size,
        initialized: this.sockets.size,
        authenticated: this.authenticatedSessions.size,
        connected,
        reconnecting,
      },
      stateStages: {
        workerProcessOnline: !this.shuttingDown,
        workerLeaseAcquired: leaseHeld,
        whatsappSessionInitialized: this.sockets.size > 0 || this.desiredSessions.size > 0,
        whatsappAuthenticated: this.authenticatedSessions.size > 0,
        whatsappConnected: connected > 0,
      },
      pendingTimers: this.timers.size,
      inFlightStarts: this.sessionStarts.size,
      watchdogActive: Boolean(this.watchdogTimer),
      watchdogRunning: this.watchdogRunning,
      lastWatchdogAt: this.lastWatchdogAt,
      keepAlive: this.getKeepAliveStatus(),
      messagesInboundTotal: this.messagesInboundTotal,
      messagesOutboundTotal: this.messagesOutboundTotal,
      lastInboundAt: this.lastInboundAt,
      lastOutboundAt: this.lastOutboundAt,
      lastErrorAt: this.lastErrorAt,
      lastErrorMessage: this.lastErrorMessage,
    };
  }

  getWorkerQueueMetrics() {
    const connectedAccounts = this.openSocketCount();
    const reconnectingAccounts = this.connectingSessionIds().length;
    const totalSockets = this.sockets.size;
    const desiredAccounts = this.desiredSessions.size;
    const disconnectedAccounts = Math.max(0, desiredAccounts - connectedAccounts - reconnectingAccounts);
    return {
      connectedAccounts,
      disconnectedAccounts,
      reconnectingAccounts,
      totalSockets,
      desiredAccounts,
      inFlightAiReplies: this.inFlightAiReplies,
      maxConcurrentAccounts: Math.max(1, Number(process.env.MAX_CONCURRENT_ACCOUNTS) || 20),
      scheduler: this.fairScheduler.getStats(),
    };
  }

  startWatchdog() {
    if (!this.watchdogTimer) {
      this.watchdogTimer = setInterval(() => {
        void this.runWatchdogTick();
      }, WATCHDOG_INTERVAL_MS);
      this.watchdogTimer.unref();
    }
    if (!this.keepAliveTimer) {
      this.keepAliveTimer = setInterval(() => {
        void this.pingAllConnectedBots('worker_timer');
      }, BOT_KEEPALIVE_INTERVAL_MS);
      this.keepAliveTimer.unref();
    }
  }

  async pingSession(
    sessionId: string,
    source: KeepAliveSource = 'vercel'
  ): Promise<{ ok: boolean; sessionId: string; alive: boolean; recovered: boolean; latencyMs: number; reason?: string }> {
    const startedAt = Date.now();
    if (this.manualDisconnects.has(sessionId)) {
      return {
        ok: false,
        sessionId,
        alive: false,
        recovered: false,
        latencyMs: Date.now() - startedAt,
        reason: 'manually_paused',
      };
    }

    const rowRes = await this.pool
      .query<{
        user_id: string;
        session_id: string;
        phone_number: string | null;
        connection_method: 'pairing_code' | 'qr' | null;
        encrypted_creds: string | null;
        user_status: string;
        user_role: string;
        sub_status: string | null;
        trial_ends_at: Date | null;
        current_period_end: Date | null;
      }>(
        `SELECT bc.user_id::text AS user_id,
                bc.session_id,
                bc.phone_number,
                bc.connection_method,
                bc.encrypted_creds,
                u.status AS user_status,
                u.role AS user_role,
                s.status AS sub_status,
                s.trial_ends_at,
                s.current_period_end
         FROM bot_connections bc
         INNER JOIN users u ON u.id = bc.user_id
         LEFT JOIN LATERAL (
           SELECT status, trial_ends_at, current_period_end
           FROM subscriptions
           WHERE user_id = u.id
           ORDER BY updated_at DESC NULLS LAST
           LIMIT 1
         ) s ON TRUE
         WHERE bc.session_id = $1
         LIMIT 1`,
        [sessionId]
      )
      .catch(() => ({
        rows: [] as Array<{
          user_id: string;
          session_id: string;
          phone_number: string | null;
          connection_method: 'pairing_code' | 'qr' | null;
          encrypted_creds: string | null;
          user_status: string;
          user_role: string;
          sub_status: string | null;
          trial_ends_at: Date | null;
          current_period_end: Date | null;
        }>,
      }));
    const row = rowRes.rows[0];
    const nowMs = Date.now();
    const hasActivePlan = Boolean(
      row &&
        (row.user_role === 'admin' ||
          !row.sub_status ||
          row.sub_status === 'free' ||
          row.sub_status === 'pending_trial' ||
          (row.sub_status === 'trialing' && (!row.trial_ends_at || row.trial_ends_at.getTime() > nowMs)) ||
          (row.sub_status === 'active' && (!row.current_period_end || row.current_period_end.getTime() > nowMs)))
    );
    const credsInfo = inspectEncryptedCredsStatus(row?.encrypted_creds);
    if (!row || row.user_status !== 'active' || !credsInfo.registered || !hasActivePlan) {
      return {
        ok: false,
        sessionId,
        alive: false,
        recovered: false,
        latencyMs: Date.now() - startedAt,
        reason: !row || row.user_status !== 'active' || !credsInfo.registered ? 'not_active_or_unlinked' : 'plan_inactive',
      };
    }

    const baseParams: Omit<SessionStartParams, 'freshAuth' | 'waitForCodeMs'> = {
      userId: row.user_id,
      sessionId: row.session_id,
      method: row.connection_method === 'qr' ? 'qr' : 'pairing_code',
      phoneNumber: row.phone_number ?? undefined,
    };
    this.desiredSessions.set(sessionId, baseParams);

    const sock = this.sockets.get(sessionId);

    if (sock && this.isAuthenticatedSocket(sessionId)) {
      try {
        await Promise.race([
          sock.sendPresenceUpdate('available'),
          new Promise<void>((_, reject) => setTimeout(() => reject(new Error('Presence ping timeout')), 8_000)),
        ]);
        const pingNow = Date.now();
        this.lastPresencePing.set(sessionId, pingNow);
        if (pingNow - (this.lastPreKeyCheck.get(sessionId) ?? 0) >= PREKEY_REFRESH_INTERVAL_MS) {
          this.lastPreKeyCheck.set(sessionId, pingNow);
          void Promise.race([
            sock.uploadPreKeysToServerIfRequired(),
            new Promise<void>((resolve) => setTimeout(resolve, 8_000)),
          ]).catch(() => {});
        }
        await this.pool
          .query(
            `UPDATE bot_connections
             SET status = 'connected',
                 last_activity_at = NOW(),
                 last_error = NULL,
                 updated_at = NOW()
             WHERE session_id = $1`,
            [sessionId]
          )
          .catch(() => {});
        recordWorkerActivity({
          category: source === 'vercel' ? 'vercel' : 'whatsapp',
          summary: `Bot keep-alive ping OK (${sessionId.slice(0, 14)})`,
          detail: `Source: ${source}`,
          ok: true,
          durationMs: Date.now() - startedAt,
        });
        return {
          ok: true,
          sessionId,
          alive: true,
          recovered: false,
          latencyMs: Date.now() - startedAt,
        };
      } catch (err) {
        logger.warn(
          { sessionId, source, err: err instanceof Error ? err.message : String(err) },
          'Single-bot keep-alive ping failed; recycling socket'
        );
        this.stopLocal(sessionId);
      }
    }

    if (!this.startingSessions.has(sessionId) && !this.sessionStarts.has(sessionId)) {
      this.scheduleReconnect(baseParams, 250);
    }
    recordWorkerActivity({
      category: source === 'vercel' ? 'vercel' : 'whatsapp',
      summary: `Bot keep-alive recovery queued (${sessionId.slice(0, 14)})`,
      detail: `Source: ${source}`,
      ok: true,
      durationMs: Date.now() - startedAt,
    });
    return {
      ok: true,
      sessionId,
      alive: false,
      recovered: true,
      latencyMs: Date.now() - startedAt,
    };
  }

  async ensureSessionOnline(
    userId: string,
    requestedSessionId?: string,
    waitMs = 4500
  ): Promise<{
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
  }> {
    const cleanUserId = userId.trim();
    if (!cleanUserId) {
      throw new Error('userId is required');
    }
    const active = await this.isUserActive(cleanUserId);
    if (!active) {
      return {
        ok: false,
        userId: cleanUserId,
        sessionId: requestedSessionId?.trim() || null,
        paired: false,
        status: 'suspended',
        alive: false,
        recovered: false,
        alwaysOnline: true,
        lastActivityAt: null,
        lastError: 'User account is suspended or inactive',
        reason: 'user_inactive',
      };
    }

    const rowRes = await this.pool.query<{
      user_id: string;
      session_id: string;
      status: string;
      connection_method: 'pairing_code' | 'qr' | null;
      phone_number: string | null;
      encrypted_creds: string | null;
      last_error: string | null;
      last_activity_at: Date | null;
      metadata: Record<string, unknown> | null;
    }>(
      requestedSessionId?.trim()
        ? `SELECT user_id::text AS user_id, session_id, status, connection_method, phone_number,
                  encrypted_creds, last_error, last_activity_at, metadata
           FROM bot_connections
           WHERE session_id = $1
           LIMIT 1`
        : `SELECT user_id::text AS user_id, session_id, status, connection_method, phone_number,
                  encrypted_creds, last_error, last_activity_at, metadata
           FROM bot_connections
           WHERE user_id = $1
           ORDER BY updated_at DESC NULLS LAST
           LIMIT 1`,
      [requestedSessionId?.trim() ? requestedSessionId.trim() : cleanUserId]
    );

    const row = rowRes.rows[0];
    if (!row) {
      return {
        ok: true,
        userId: cleanUserId,
        sessionId: requestedSessionId?.trim() || null,
        paired: false,
        status: 'not_created',
        alive: false,
        recovered: false,
        alwaysOnline: true,
        lastActivityAt: null,
        lastError: null,
        reason: 'no_session',
      };
    }

    if (row.user_id.toLowerCase() !== cleanUserId.toLowerCase()) {
      throw new Error('Forbidden: WhatsApp session ownership check failed');
    }

    if (
      (row.status === 'waiting_pairing_code' || row.status === 'waiting_qr' || row.status === 'initializing') &&
      (this.sockets.has(row.session_id) || this.startingSessions.has(row.session_id) || this.sessionStarts.has(row.session_id))
    ) {
      return {
        ok: true,
        userId: cleanUserId,
        sessionId: row.session_id,
        paired: false,
        status: row.status,
        alive: false,
        recovered: false,
        alwaysOnline: true,
        lastActivityAt: row.last_activity_at ? row.last_activity_at.toISOString() : null,
        lastError: row.last_error,
        reason: 'pairing_in_progress',
      };
    }

    const credsInfo = inspectEncryptedCredsStatus(row.encrypted_creds);
    if (!credsInfo.registered) {
      return {
        ok: true,
        userId: cleanUserId,
        sessionId: row.session_id,
        paired: false,
        status: row.status || 'disconnected',
        alive: false,
        recovered: false,
        alwaysOnline: true,
        lastActivityAt: row.last_activity_at ? row.last_activity_at.toISOString() : null,
        lastError: row.last_error,
        reason: 'not_paired',
      };
    }

    const meta = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
    const authAlert = typeof meta.authAlert === 'string' ? meta.authAlert : '';
    if (authAlert === 'logged_out' || authAlert === 'forbidden' || authAlert === 'session_invalid') {
      return {
        ok: false,
        userId: cleanUserId,
        sessionId: row.session_id,
        paired: false,
        status: row.status || 'disconnected',
        alive: false,
        recovered: false,
        alwaysOnline: true,
        lastActivityAt: row.last_activity_at ? row.last_activity_at.toISOString() : null,
        lastError: row.last_error,
        reason: authAlert,
      };
    }

    const baseParams: Omit<SessionStartParams, 'freshAuth' | 'waitForCodeMs'> = {
      userId: row.user_id,
      sessionId: row.session_id,
      method: row.connection_method === 'qr' ? 'qr' : 'pairing_code',
      phoneNumber: row.phone_number ?? undefined,
    };

    const isManuallyPaused =
      this.manualDisconnects.has(row.session_id) || Boolean(meta.manuallyPaused === true);
    if (isManuallyPaused && row.status === 'disconnected') {
      return {
        ok: true,
        userId: cleanUserId,
        sessionId: row.session_id,
        paired: true,
        status: 'disconnected',
        alive: false,
        recovered: false,
        alwaysOnline: true,
        lastActivityAt: row.last_activity_at ? row.last_activity_at.toISOString() : null,
        lastError: row.last_error,
        reason: 'manually_paused',
      };
    }

    this.desiredSessions.set(row.session_id, baseParams);
    const sock = this.sockets.get(row.session_id);

    if (sock && this.isAuthenticatedSocket(row.session_id)) {
      const now = Date.now();
      const sinceLastPing = now - (this.lastPresencePing.get(row.session_id) ?? 0);
      if (sinceLastPing > 30_000) {
        try {
          await Promise.race([
            sock.sendPresenceUpdate('available'),
            new Promise<void>((_, reject) => setTimeout(() => reject(new Error('Presence ping timeout')), 6_000)),
          ]);
          this.lastPresencePing.set(row.session_id, Date.now());
        } catch {
          this.stopLocal(row.session_id);
        }
      }
      if (this.isSocketOpen(row.session_id)) {
        await this.pool
          .query(
            `UPDATE bot_connections
             SET status = 'connected', last_activity_at = NOW(), last_error = NULL, updated_at = NOW()
             WHERE session_id = $1`,
            [row.session_id]
          )
          .catch(() => {});
        return {
          ok: true,
          userId: cleanUserId,
          sessionId: row.session_id,
          paired: true,
          status: 'connected',
          alive: true,
          recovered: false,
          alwaysOnline: true,
          lastActivityAt: new Date().toISOString(),
          lastError: null,
        };
      }
    }

    // Trigger non-destructive restore using encrypted Neon credentials
    this.manualDisconnects.delete(row.session_id);
    void this.startSession({
      ...baseParams,
      freshAuth: false,
      waitForCodeMs: 0,
    }).catch(() => {});

    const deadline = Date.now() + Math.max(0, Math.min(8000, Number(waitMs) || 0));
    while (Date.now() < deadline && !this.shuttingDown) {
      if (this.isSocketOpen(row.session_id)) {
        return {
          ok: true,
          userId: cleanUserId,
          sessionId: row.session_id,
          paired: true,
          status: 'connected',
          alive: true,
          recovered: true,
          alwaysOnline: true,
          lastActivityAt: new Date().toISOString(),
          lastError: null,
        };
      }
      await new Promise((r) => setTimeout(r, 250));
    }

    const isOpenNow = this.isSocketOpen(row.session_id);
    return {
      ok: true,
      userId: cleanUserId,
      sessionId: row.session_id,
      paired: true,
      status: isOpenNow ? 'connected' : 'reconnecting',
      alive: isOpenNow,
      recovered: true,
      alwaysOnline: true,
      lastActivityAt: isOpenNow ? new Date().toISOString() : row.last_activity_at?.toISOString() ?? null,
      lastError: null,
    };
  }

  async pingAllConnectedBots(source: KeepAliveSource = 'worker_timer'): Promise<KeepAliveSweepResult> {
    if (this.keepAliveInFlight) {
      return this.keepAliveInFlight;
    }

    const run = (async (): Promise<KeepAliveSweepResult> => {
      const startedAt = Date.now();
      let dbQueryOk = false;
      const dbRes = await this.pool
        .query<{
          user_id: string;
          session_id: string;
          phone_number: string | null;
          connection_method: 'pairing_code' | 'qr' | null;
          encrypted_creds: string | null;
        }>(ACTIVE_SESSIONS_QUERY)
        .then((r) => {
          dbQueryOk = true;
          return r;
        })
        .catch(() => ({
          rows: [] as Array<{
            user_id: string;
            session_id: string;
            phone_number: string | null;
            connection_method: 'pairing_code' | 'qr' | null;
            encrypted_creds: string | null;
          }>,
        }));

      const activeSessionIds = new Set<string>();
      for (const row of dbRes.rows) {
        if (!inspectEncryptedCredsStatus(row.encrypted_creds).registered) continue;
        activeSessionIds.add(row.session_id);
        if (this.manualDisconnects.has(row.session_id)) continue;
        if (!this.desiredSessions.has(row.session_id)) {
          this.desiredSessions.set(row.session_id, {
            userId: row.user_id,
            sessionId: row.session_id,
            method: row.connection_method === 'qr' ? 'qr' : 'pairing_code',
            phoneNumber: row.phone_number ?? undefined,
          });
        }
      }

      if (dbQueryOk) {
        for (const [sessionId] of this.desiredSessions.entries()) {
          if (activeSessionIds.has(sessionId)) continue;
          if (this.startingSessions.has(sessionId) || this.sessionStarts.has(sessionId)) continue;
          this.desiredSessions.delete(sessionId);
          this.stopLocal(sessionId);
        }
      }

      const targets = Array.from(this.desiredSessions.entries()).filter(
        ([sessionId]) => !this.manualDisconnects.has(sessionId)
      );

      let pinged = 0;
      let alive = 0;
      let recovered = 0;
      let failed = 0;
      const aliveSessionIds: string[] = [];

      if (targets.length > 0 && !this.shuttingDown && !this.leasePaused) {
        let cursor = 0;
        const workerCount = Math.min(PING_CONCURRENCY, targets.length);
        const workers = Array.from({ length: workerCount }, async () => {
          while (!this.shuttingDown) {
            const idx = cursor;
            cursor += 1;
            if (idx >= targets.length) break;

            const [sessionId, baseParams] = targets[idx];
            if (this.manualDisconnects.has(sessionId)) continue;
            if (this.startingSessions.has(sessionId) || this.sessionStarts.has(sessionId)) continue;

            const now = Date.now();
            const sock = this.sockets.get(sessionId);
            const ws = sock
              ? (sock as unknown as { ws?: { isOpen?: boolean; isClosed?: boolean; isConnecting?: boolean } }).ws
              : undefined;
            const startedSessionAt = this.sessionStartedAt.get(sessionId) ?? now;
            const isAuthed = this.isAuthenticatedSocket(sessionId);
            const stuckHandshake = Boolean(sock && !isAuthed && now - startedSessionAt > 55_000);
            const staleNotOpen = Boolean(sock && ws && !ws.isOpen && !ws.isConnecting && now - startedSessionAt > 55_000);

            if (!sock || ws?.isClosed || stuckHandshake || staleNotOpen) {
              if (sock) this.stopLocal(sessionId);
              if (!this.timers.has(sessionId)) {
                this.scheduleReconnect(baseParams, 300 + (idx % 12) * 120);
              }
              recovered += 1;
              continue;
            }

            if (!isAuthed) continue;

            pinged += 1;
            try {
              await Promise.race([
                sock.sendPresenceUpdate('available'),
                new Promise<void>((_, reject) => setTimeout(() => reject(new Error('Keep-alive ping timeout')), 8_000)),
              ]);
              const pingNow = Date.now();
              this.lastPresencePing.set(sessionId, pingNow);
              if (pingNow - (this.lastPreKeyCheck.get(sessionId) ?? 0) >= PREKEY_REFRESH_INTERVAL_MS) {
                this.lastPreKeyCheck.set(sessionId, pingNow);
                void Promise.race([
                  sock.uploadPreKeysToServerIfRequired(),
                  new Promise<void>((resolve) => setTimeout(resolve, 8_000)),
                ]).catch(() => {});
              }
              alive += 1;
              aliveSessionIds.push(sessionId);
            } catch (err) {
              failed += 1;
              recovered += 1;
              logger.warn(
                { sessionId, source, err: err instanceof Error ? err.message : String(err) },
                '10m keep-alive ping failed; recycling WhatsApp socket'
              );
              this.stopLocal(sessionId);
              this.scheduleReconnect(baseParams, 1500 + Math.floor(Math.random() * 1000));
            }
          }
        });
        await Promise.allSettled(workers);
      }

      if (aliveSessionIds.length > 0) {
        await this.pool
          .query(
            `UPDATE bot_connections
             SET status = 'connected',
                 last_activity_at = NOW(),
                 last_error = NULL,
                 updated_at = NOW()
             WHERE session_id = ANY($1::text[])`,
            [aliveSessionIds]
          )
          .catch(() => {});
      }

      const result: KeepAliveSweepResult = {
        checkedAt: new Date().toISOString(),
        source,
        totalDesired: targets.length,
        pinged,
        alive,
        recovered,
        failed,
        durationMs: Date.now() - startedAt,
      };
      this.lastKeepAliveStatus = result;
      recordWorkerActivity({
        category: source === 'vercel' ? 'vercel' : 'whatsapp',
        summary: `10m Keep-alive (${source}): ${alive} alive, ${recovered} recovered`,
        detail: `${targets.length} active bot(s) checked (${this.openSocketCount()} open sockets)`,
        ok: failed === 0,
        durationMs: result.durationMs,
      });
      return result;
    })().finally(() => {
      this.keepAliveInFlight = null;
    });

    this.keepAliveInFlight = run;
    return run;
  }

  private async runWatchdogTick() {
    if (this.shuttingDown || this.leasePaused || this.watchdogRunning) return;
    this.watchdogRunning = true;
    this.lastWatchdogAt = new Date().toISOString();
    const now = Date.now();
    try {
      let dbQueryOk = false;
      const dbRes = await this.pool
        .query<{
          user_id: string;
          session_id: string;
          phone_number: string | null;
          connection_method: 'pairing_code' | 'qr' | null;
          encrypted_creds: string | null;
        }>(ACTIVE_SESSIONS_QUERY)
        .then((r) => {
          dbQueryOk = true;
          return r;
        })
        .catch(() => ({
          rows: [] as Array<{
            user_id: string;
            session_id: string;
            phone_number: string | null;
            connection_method: 'pairing_code' | 'qr' | null;
            encrypted_creds: string | null;
          }>,
        }));

      const activeIds = new Set<string>();
      for (const row of dbRes.rows) {
        if (!inspectEncryptedCredsStatus(row.encrypted_creds).registered) continue;
        activeIds.add(row.session_id);
        if (this.manualDisconnects.has(row.session_id)) continue;
        if (!this.desiredSessions.has(row.session_id)) {
          this.desiredSessions.set(row.session_id, {
            userId: row.user_id,
            sessionId: row.session_id,
            method: row.connection_method === 'qr' ? 'qr' : 'pairing_code',
            phoneNumber: row.phone_number ?? undefined,
          });
        }
      }

      if (dbQueryOk) {
        const stoppedIds: string[] = [];
        for (const [sessionId] of this.desiredSessions.entries()) {
          if (activeIds.has(sessionId)) continue;
          if (this.startingSessions.has(sessionId) || this.sessionStarts.has(sessionId)) continue;
          const startedAt = this.sessionStartedAt.get(sessionId) ?? 0;
          if (!this.isAuthenticatedSocket(sessionId) && now - startedAt <= 55_000) continue;
          logger.info({ sessionId }, 'Stopping socket whose connection or plan is no longer active');
          this.desiredSessions.delete(sessionId);
          this.stopLocal(sessionId);
          stoppedIds.push(sessionId);
        }
        if (stoppedIds.length > 0) {
          await this.pool
            .query(
              `UPDATE bot_connections
               SET status = 'disconnected',
                   updated_at = NOW()
               WHERE session_id = ANY($1::text[])
                 AND status IN ('connected', 'reconnecting', 'initializing')`,
              [stoppedIds]
            )
            .catch(() => {});
        }
      }

      const pingTasks: Array<Promise<void>> = [];
      const watchdogAliveIds: string[] = [];

      for (const [sessionId, baseParams] of this.desiredSessions.entries()) {
        if (this.manualDisconnects.has(sessionId)) continue;
        if (this.startingSessions.has(sessionId) || this.sessionStarts.has(sessionId)) continue;

        const sock = this.sockets.get(sessionId);
        const hasPendingTimer = this.timers.has(sessionId);

        if (!sock && !hasPendingTimer) {
          logger.warn({ sessionId }, 'Watchdog detected missing WhatsApp socket; scheduling recovery');
          this.scheduleReconnect(baseParams, 1000);
          continue;
        }

        if (sock) {
          const ws = (sock as unknown as { ws?: { isOpen?: boolean; isClosed?: boolean; isConnecting?: boolean } }).ws;
          const startedAt = this.sessionStartedAt.get(sessionId) ?? now;
          const isAuthed = this.isAuthenticatedSocket(sessionId);
          const stuckHandshake = !isAuthed && now - startedAt > 55_000;
          const staleNotOpen = Boolean(ws && !ws.isOpen && !ws.isConnecting && now - startedAt > 55_000);

          if (ws?.isClosed || stuckHandshake || staleNotOpen) {
            logger.warn(
              { sessionId, isClosed: ws?.isClosed, stuckHandshake, staleNotOpen },
              'Watchdog recycling dead/stuck WhatsApp socket'
            );
            this.stopLocal(sessionId);
            this.scheduleReconnect(baseParams, 2000);
            continue;
          }

          if (
            isAuthed &&
            pingTasks.length < WATCHDOG_PING_BATCH &&
            now - (this.lastPresencePing.get(sessionId) ?? 0) >= PRESENCE_PING_INTERVAL_MS
          ) {
            this.lastPresencePing.set(sessionId, now);
            pingTasks.push(
              Promise.race([
                sock.sendPresenceUpdate('available'),
                new Promise<void>((_, reject) => setTimeout(() => reject(new Error('Presence ping timeout')), 8_000)),
              ])
                .then(() => {
                  watchdogAliveIds.push(sessionId);
                })
                .catch((err) => {
                  logger.warn(
                    { sessionId, err: err instanceof Error ? err.message : String(err) },
                    'Presence ping failed; recycling WhatsApp socket'
                  );
                  this.stopLocal(sessionId);
                  this.scheduleReconnect(baseParams, 2000);
                })
            );
          }
        }
      }

      if (pingTasks.length > 0) {
        await Promise.allSettled(pingTasks);
      }
      if (watchdogAliveIds.length > 0) {
        await this.pool
          .query(
            `UPDATE bot_connections
             SET status = 'connected',
                 last_activity_at = NOW(),
                 last_error = NULL,
                 updated_at = NOW()
             WHERE session_id = ANY($1::text[])`,
            [watchdogAliveIds]
          )
          .catch(() => {});
      }

      await this.retryFailedOutboundMessages();
      await this.processDueReminders();
      await this.processDueScheduledMessages();
      if (Date.now() - this.lastStatusPurgeAt >= 30 * 60 * 1000) {
        this.lastStatusPurgeAt = Date.now();
        await purgeExpiredStatuses(this.pool).catch(() => 0);
      }
    } finally {
      this.watchdogRunning = false;
    }
  }

  private async processDueReminders() {
    const due = await claimDueReminders(this.pool, 10).catch(() => []);
    if (due.length === 0) return;

    await Promise.allSettled(
      due.map(async (rem) => {
        const sock = this.sockets.get(rem.sessionId);
        if (!sock || !this.isAuthenticatedSocket(rem.sessionId) || this.manualDisconnects.has(rem.sessionId)) {
          await markReminderRetryOrFailed(this.pool, rem.id, 'WhatsApp session is temporarily offline', 60);
          return;
        }
        const text = `⏰ *Reminder:* ${rem.reminderText}`;
        try {
          const resolvedTarget = await resolveOutboundTarget(this.pool, rem.userId, rem.remoteJid, sock).catch(() => ({
            targetJid: rem.remoteJid,
          }));
          const sent = await sock.sendMessage(resolvedTarget.targetJid, { text });
          const outId = sent?.key?.id || `rem_${Date.now()}_${rem.id.slice(0, 6)}`;
          this.rememberBotSentId(rem.sessionId, outId);
          if (sent) this.rememberRecentMessage(rem.sessionId, sent);
          await markReminderSent(this.pool, rem.id);
          await this.pool
            .query(
              `INSERT INTO bot_messages (user_id, session_id, remote_jid, wa_message_id, direction, content)
               VALUES ($1, $2, $3, $4, 'outbound', $5)
               ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING`,
              [rem.userId, rem.sessionId, resolvedTarget.targetJid, outId, text]
            )
            .catch(() => {});
        } catch (err) {
          await markReminderRetryOrFailed(
            this.pool,
            rem.id,
            err instanceof Error ? err.message : 'Failed to deliver reminder',
            60
          );
        }
      })
    );
  }

  private async processDueScheduledMessages() {
    const due = await claimDueScheduledMessages(this.pool, 10).catch(() => []);
    if (due.length === 0) return;

    await Promise.allSettled(
      due.map(async (sched) => {
        const sock = this.sockets.get(sched.sessionId);
        if (!sock || !this.isAuthenticatedSocket(sched.sessionId) || this.manualDisconnects.has(sched.sessionId)) {
          await markScheduledRetryOrFailed(this.pool, sched, 'WhatsApp session is temporarily offline');
          return;
        }
        try {
          const resolvedTarget = await resolveOutboundTarget(this.pool, sched.userId, sched.remoteJid, sock);
          const sent = await sock.sendMessage(resolvedTarget.targetJid, { text: sched.content });
          const outId = sent?.key?.id || `sched_${Date.now()}_${sched.id.slice(0, 6)}`;
          this.rememberBotSentId(sched.sessionId, outId);
          if (sent) this.rememberRecentMessage(sched.sessionId, sent);
          await markScheduledSent(this.pool, sched);
          await this.pool
            .query(
              `INSERT INTO bot_messages (user_id, session_id, remote_jid, wa_message_id, direction, content)
               VALUES ($1, $2, $3, $4, 'outbound', $5)
               ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING`,
              [sched.userId, sched.sessionId, resolvedTarget.targetJid, outId, sched.content]
            )
            .catch(() => {});
          publishWorkerEvent({
            type: 'message.outbound',
            userId: sched.userId,
            sessionId: sched.sessionId,
            payload: { remoteJid: resolvedTarget.targetJid, waMessageId: outId, scheduledId: sched.id },
          });
        } catch (err) {
          await markScheduledRetryOrFailed(
            this.pool,
            sched,
            err instanceof Error ? err.message : 'Failed to send scheduled message'
          );
        }
      })
    );
  }

  private async retryFailedOutboundMessages() {
    const client = await this.pool.connect().catch(() => null);
    if (!client) return;

    const claimed: Array<{
      id: string;
      user_id: string;
      session_id: string;
      remote_jid: string;
      content: string;
      attempts: number;
    }> = [];

    try {
      await client.query('BEGIN');
      // Recover stale 'processing' rows locked > 2 minutes ago
      await client
        .query(
          `UPDATE bot_failed_messages
           SET status = 'pending', locked_at = NULL, updated_at = NOW()
           WHERE status = 'processing' AND COALESCE(locked_at, updated_at) < NOW() - INTERVAL '2 minutes'`
        )
        .catch(() => {});

      const res = await client.query<{
        id: string;
        user_id: string;
        session_id: string;
        remote_jid: string;
        content: string;
        attempts: number;
      }>(
        `WITH due AS (
           SELECT id
           FROM bot_failed_messages
           WHERE status IN ('pending', 'pending_retry') AND attempts < 4 AND next_retry_at <= NOW()
           ORDER BY next_retry_at ASC
           LIMIT 10
           FOR UPDATE SKIP LOCKED
         )
         UPDATE bot_failed_messages f
         SET status = 'processing',
             locked_at = NOW(),
             updated_at = NOW()
         FROM due
         WHERE f.id = due.id
         RETURNING f.id::text AS id, f.user_id::text AS user_id, f.session_id, f.remote_jid, f.content, f.attempts`
      );
      claimed.push(...res.rows);
      await client.query('COMMIT');
    } catch {
      await client.query('ROLLBACK').catch(() => {});
    } finally {
      client.release();
    }

    if (claimed.length === 0) return;

    await Promise.allSettled(
      claimed.map(async (row) => {
        const sock = this.sockets.get(row.session_id);
        if (!sock || !this.isAuthenticatedSocket(row.session_id) || this.manualDisconnects.has(row.session_id)) {
          await this.pool
            .query(
              `UPDATE bot_failed_messages
               SET status = 'pending', locked_at = NULL, next_retry_at = NOW() + INTERVAL '45 seconds', updated_at = NOW()
               WHERE id = $1`,
              [row.id]
            )
            .catch(() => {});
          return;
        }

        const nextAttempts = (Number(row.attempts) || 0) + 1;
        try {
          const resolvedTarget = await resolveOutboundTarget(this.pool, row.user_id, row.remote_jid, sock).catch(() => ({
            targetJid: row.remote_jid,
          }));
          const sent = await sock.sendMessage(resolvedTarget.targetJid, { text: row.content });
          const outId = sent?.key?.id || `retry_${Date.now()}_${row.id.slice(0, 8)}`;
          this.rememberBotSentId(row.session_id, outId);
          if (sent) this.rememberRecentMessage(row.session_id, sent);

          await this.pool
            .query(
              `UPDATE bot_failed_messages
               SET status = 'sent', attempts = $1, locked_at = NULL, updated_at = NOW()
               WHERE id = $2`,
              [nextAttempts, row.id]
            )
            .catch(() =>
              this.pool.query(`UPDATE bot_failed_messages SET status = 'sent', attempts = $1 WHERE id = $2`, [
                nextAttempts,
                row.id,
              ])
            );

          await this.pool
            .query(
              `INSERT INTO bot_messages (user_id, session_id, remote_jid, wa_message_id, direction, content)
               VALUES ($1, $2, $3, $4, 'outbound', $5)
               ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING`,
              [row.user_id, row.session_id, resolvedTarget.targetJid, outId, row.content]
            )
            .catch(() => {});
          publishWorkerEvent({
            type: 'queue.updated',
            userId: row.user_id,
            sessionId: row.session_id,
            payload: { kind: 'retry_sent', id: row.id },
          });
        } catch (err) {
          const errMsg = (err instanceof Error ? err.message : String(err)).slice(0, 240);
          const permanent = nextAttempts >= 4;
          const backoffSec = 30 * 2 ** nextAttempts;
          await this.pool
            .query(
              `UPDATE bot_failed_messages
               SET status = $1,
                   attempts = $2,
                   last_error = $3,
                   error_message = $3,
                   locked_at = NULL,
                   next_retry_at = NOW() + make_interval(secs => $4),
                   updated_at = NOW()
               WHERE id = $5`,
              [permanent ? 'failed' : 'pending', nextAttempts, errMsg, backoffSec, row.id]
            )
            .catch(() => {});
        }
      })
    );
  }

  private async queueFailedOutboundMessage(params: {
    userId: string;
    sessionId: string;
    remoteJid: string;
    content: string;
    errorMessage: string;
  }) {
    const cleanErr = params.errorMessage.slice(0, 240);
    await this.pool
      .query(
        `INSERT INTO bot_failed_messages (user_id, session_id, remote_jid, content, last_error, error_message, attempts, status, next_retry_at)
         VALUES ($1, $2, $3, $4, $5, $5, 0, 'pending', NOW() + interval '20 seconds')`,
        [params.userId, params.sessionId, params.remoteJid, params.content, cleanErr]
      )
      .catch(() => {});
  }

  private async resolveWaVersion(forceRefresh = false): Promise<WAVersion> {
    const now = Date.now();
    if (!forceRefresh && this.cachedVersion && now - this.cachedVersionAt < VERSION_CACHE_TTL_MS) {
      return this.cachedVersion;
    }

    try {
      const waWebRes = await fetchLatestWaWebVersion({ signal: AbortSignal.timeout(3000) } as RequestInit);
      if (Array.isArray(waWebRes.version) && waWebRes.version.length === 3 && !waWebRes.isLatest === false) {
        this.cachedVersion = waWebRes.version;
        this.cachedVersionAt = now;
        return waWebRes.version;
      }
      if (Array.isArray(waWebRes.version) && waWebRes.version.length === 3 && waWebRes.version[2] > 0) {
        this.cachedVersion = waWebRes.version;
        this.cachedVersionAt = now;
        return waWebRes.version;
      }
    } catch {
      // fall back to Baileys GitHub manifest
    }

    try {
      const { version } = await fetchLatestBaileysVersion({ signal: AbortSignal.timeout(3500) } as RequestInit);
      if (Array.isArray(version) && version.length === 3) {
        this.cachedVersion = version;
        this.cachedVersionAt = now;
        return version;
      }
    } catch (err) {
      logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'fetchLatestBaileysVersion failed; using cached/default WhatsApp Web version'
      );
    }
    return this.cachedVersion ?? DEFAULT_CONNECTION_CONFIG.version;
  }

  private scheduleReconnect(baseParams: Omit<SessionStartParams, 'freshAuth' | 'waitForCodeMs'>, delayMs: number) {
    if (this.shuttingDown || this.leasePaused || this.manualDisconnects.has(baseParams.sessionId)) return;
    const existingTimer = this.timers.get(baseParams.sessionId);
    if (existingTimer) {
      clearTimeout(existingTimer);
      this.timers.delete(baseParams.sessionId);
    }

    const timer = setTimeout(() => {
      this.timers.delete(baseParams.sessionId);
      if (this.shuttingDown || this.leasePaused || this.manualDisconnects.has(baseParams.sessionId)) return;

      void this.startSession({
        ...baseParams,
        freshAuth: false,
        waitForCodeMs: 0,
      }).catch(async (err) => {
        const errMessage = err instanceof Error ? err.message : 'Reconnection failed';
        this.lastErrorAt = new Date().toISOString();
        this.lastErrorMessage = errMessage.slice(0, 200);
        logger.error({ err: errMessage, sessionId: baseParams.sessionId }, 'WhatsApp session reconnect failed; retrying');

        await this.pool
          .query(
            `UPDATE bot_connections SET status = 'reconnecting', last_error = $1, updated_at = NOW() WHERE session_id = $2`,
            [errMessage.slice(0, 240), baseParams.sessionId]
          )
          .catch(() => {});

        if (!this.shuttingDown && !this.leasePaused && !this.manualDisconnects.has(baseParams.sessionId) && this.desiredSessions.has(baseParams.sessionId)) {
          const attempt = this.reconnectAttempts.get(baseParams.sessionId) ?? 0;
          this.reconnectAttempts.set(baseParams.sessionId, attempt + 1);
          const baseDelay = TRANSIENT_BACKOFFS_MS[attempt] ?? 60_000;
          const jitter = Math.floor(Math.random() * 1500);
          this.scheduleReconnect(baseParams, baseDelay + jitter);
        }
      });
    }, delayMs);

    this.timers.set(baseParams.sessionId, timer);
  }

  async verifyOwnership(userId: string, sessionId: string): Promise<boolean> {
    const res = await this.pool.query<{ user_id: string }>(
      `SELECT user_id::text AS user_id FROM bot_connections WHERE session_id = $1 LIMIT 1`,
      [sessionId]
    );
    return (res.rows[0]?.user_id ?? '').toLowerCase() === userId.trim().toLowerCase();
  }

  async isUserActive(userId: string): Promise<boolean> {
    const res = await this.pool.query<{ status: string }>(`SELECT status FROM users WHERE id = $1 LIMIT 1`, [userId]);
    return res.rows[0]?.status === 'active';
  }

  async startSession(params: SessionStartParams): Promise<{ pairingCode?: string; qr?: string }> {
    const inFlight = this.sessionStarts.get(params.sessionId);
    if (inFlight && !params.freshAuth) {
      return inFlight;
    }

    const run = this.startSessionInternal(params).finally(() => {
      if (this.sessionStarts.get(params.sessionId) === run) {
        this.sessionStarts.delete(params.sessionId);
      }
    });
    this.sessionStarts.set(params.sessionId, run);
    return run;
  }

  private async startSessionInternal(
    params: SessionStartParams,
    attemptDepth = 0
  ): Promise<{ pairingCode?: string; qr?: string }> {
    const owns = await this.verifyOwnership(params.userId, params.sessionId);
    if (!owns) {
      throw new Error('Forbidden: WhatsApp session ownership check failed');
    }
    const active = await this.isUserActive(params.userId);
    if (!active) {
      await this.pool
        .query(
          `UPDATE bot_connections SET status = 'disconnected', last_error = 'User account is suspended or inactive', updated_at = NOW() WHERE session_id = $1`,
          [params.sessionId]
        )
        .catch(() => {});
      throw new Error('Forbidden: User account is not active');
    }

    if (params.freshAuth) {
      const globalFlags = await getGlobalFeatureFlags(this.pool).catch(() => null);
      if (globalFlags) {
        if (params.method === 'pairing_code' && !globalFlags.pairingCodeEnabled) {
          throw new Error('Pairing-code linking is disabled by the system administrator.');
        }
        if (params.method === 'qr' && !globalFlags.qrPairingEnabled) {
          throw new Error('QR code linking is disabled by the system administrator.');
        }
      }
    }

    if (this.shuttingDown) {
      throw new Error('Worker is shutting down');
    }
    if (this.leasePaused) {
      throw new Error('Standby worker does not hold active leader lease');
    }

    this.startingSessions.add(params.sessionId);
    try {
      this.manualDisconnects.delete(params.sessionId);

      if (!params.freshAuth && this.isAuthenticatedSocket(params.sessionId)) {
        const baseKeep: Omit<SessionStartParams, 'freshAuth' | 'waitForCodeMs'> = {
          userId: params.userId,
          sessionId: params.sessionId,
          method: params.method,
          phoneNumber: normalizeWhatsAppPhone(params.phoneNumber) ?? params.phoneNumber,
        };
        this.desiredSessions.set(params.sessionId, baseKeep);
        await this.pool
          .query(
            `UPDATE bot_connections
             SET status = 'connected',
                 last_error = NULL,
                 last_activity_at = NOW(),
                 metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('manuallyPaused', false),
                 updated_at = NOW()
             WHERE session_id = $1`,
            [params.sessionId]
          )
          .catch(() => {});
        return {};
      }

      this.stopLocal(params.sessionId);

      if (params.freshAuth) {
        await this.pool.query(`DELETE FROM whatsapp_auth_keys WHERE session_id = $1`, [params.sessionId]);
        await this.pool.query(
          `UPDATE bot_connections
           SET encrypted_creds = NULL,
               metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('manuallyPaused', false, 'authAlert', null),
               updated_at = NOW()
           WHERE session_id = $1`,
          [params.sessionId]
        );
        this.reconnectAttempts.delete(params.sessionId);
        this.badSessionStrikes.delete(params.sessionId);
      }

      const normalizedPhone = normalizeWhatsAppPhone(params.phoneNumber);
      if (params.freshAuth && params.method === 'pairing_code' && (!normalizedPhone || !/^\d{7,15}$/.test(normalizedPhone))) {
        throw new Error('Enter a valid WhatsApp phone number with country code (e.g. 254712345678).');
      }

      const baseParams: Omit<SessionStartParams, 'freshAuth' | 'waitForCodeMs'> = {
        userId: params.userId,
        sessionId: params.sessionId,
        method: params.method,
        phoneNumber: normalizedPhone ?? params.phoneNumber,
      };

      await this.pool.query(
        `UPDATE bot_connections
         SET status = $1,
             connection_method = $2,
             phone_number = COALESCE($3, phone_number),
             pairing_code = NULL,
             pairing_code_expires_at = NULL,
             qr_code = NULL,
             qr_expires_at = NULL,
             last_error = NULL,
             metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('manuallyPaused', false),
             updated_at = NOW()
         WHERE session_id = $4`,
        [params.freshAuth ? 'initializing' : 'reconnecting', params.method, normalizedPhone, params.sessionId]
      );

      const { state, saveCreds, flushSaves, clearAll } = await useNeonAuthState(this.pool, params.sessionId);
      const isAlreadyRegistered = Boolean(state.creds.registered || state.creds.account);
      if (!params.freshAuth && !isAlreadyRegistered) {
        await this.pool
          .query(
            `UPDATE bot_connections
             SET status = 'disconnected',
                 last_error = 'No completed WhatsApp device pairing found. Start a new pairing to link.',
                 updated_at = NOW()
             WHERE session_id = $1`,
            [params.sessionId]
          )
          .catch(() => {});
        return {};
      }
      if (isAlreadyRegistered) {
        this.desiredSessions.set(params.sessionId, baseParams);
      }

      const version = await this.resolveWaVersion(attemptDepth > 0);
      const baileysLogger = logger.child({ sessionId: params.sessionId }, { level: 'fatal' });

      const sock = makeWASocket({
        version,
        logger: baileysLogger,
        browser: Browsers.ubuntu('Chrome'),
        auth: {
          creds: state.creds,
          keys: makeCacheableSignalKeyStore(state.keys, baileysLogger),
        },
        keepAliveIntervalMs: 20_000,
        connectTimeoutMs: 60_000,
        defaultQueryTimeoutMs: 60_000,
        retryRequestDelayMs: 500,
        markOnlineOnConnect: true,
        syncFullHistory: false,
      });

      this.authenticatedSessions.delete(params.sessionId);
      this.sockets.set(params.sessionId, sock);
      this.sessionFlushers.set(params.sessionId, flushSaves);
      this.sessionStartedAt.set(params.sessionId, Date.now());
      try {
        const wsEmitter = (sock as unknown as { ws?: { on?: (ev: string, fn: (err: unknown) => void) => void } }).ws;
        wsEmitter?.on?.('error', (wsErr: unknown) => {
          logger.warn(
            { sessionId: params.sessionId, err: wsErr instanceof Error ? wsErr.message : String(wsErr) },
            'WhatsApp WebSocket stream error handled safely'
          );
        });
      } catch {
        // ignore ws listener guard errors
      }

      let pairingRequested = false;
      let issuedCodeOrQr = false;
      let resolveWait: ((result: { pairingCode?: string; qr?: string; error?: string; shouldRetryVersion?: boolean }) => void) | null = null;
      let waitTimer: NodeJS.Timeout | null = null;
      let updateChain: Promise<void> = Promise.resolve();

      const finishWait = (result: { pairingCode?: string; qr?: string; error?: string; shouldRetryVersion?: boolean }) => {
        if (waitTimer) {
          clearTimeout(waitTimer);
          waitTimer = null;
        }
        if (resolveWait) {
          const fn = resolveWait;
          resolveWait = null;
          fn(result);
        }
      };

      const codePromise = new Promise<{ pairingCode?: string; qr?: string; error?: string; shouldRetryVersion?: boolean }>((resolve) => {
        resolveWait = resolve;
        if (params.waitForCodeMs && params.waitForCodeMs > 0) {
          waitTimer = setTimeout(() => {
            waitTimer = null;
            resolveWait = null;
            resolve({ error: 'Timed out waiting for WhatsApp pairing handshake. Please retry.' });
          }, params.waitForCodeMs);
        } else {
          resolveWait = null;
          resolve({});
        }
      });

      sock.ev.on('creds.update', () => {
        if (this.sockets.get(params.sessionId) !== sock || this.manualDisconnects.has(params.sessionId)) return;
        if (state.creds.registered || state.creds.account) {
          this.desiredSessions.set(params.sessionId, baseParams);
        }
        void saveCreds().catch((err) => {
          logger.error({ err, sessionId: params.sessionId }, 'Failed to persist creds');
        });
      });

      sock.ev.on('connection.update', (update) => {
        // Serialize connection.update events so isNewLogin saves/flushes creds completely before 515 restartRequired closes/reconnects
        updateChain = updateChain.then(async () => {
          try {
            if (this.sockets.get(params.sessionId) !== sock || this.manualDisconnects.has(params.sessionId)) return;

            const { connection, lastDisconnect, qr, isNewLogin } = update;

            if (isNewLogin) {
              this.desiredSessions.set(params.sessionId, baseParams);
              await saveCreds().catch(() => {});
              await flushSaves().catch(() => {});
              await this.pool
                .query(
                  `UPDATE bot_connections
                   SET status = 'reconnecting',
                       pairing_code = NULL,
                       pairing_code_expires_at = NULL,
                       qr_code = NULL,
                       qr_expires_at = NULL,
                       last_error = NULL,
                       metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('manuallyPaused', false, 'authAlert', null),
                       updated_at = NOW()
                   WHERE session_id = $1`,
                  [params.sessionId]
                )
                .catch(() => {});
              recordWorkerActivity({
                category: 'whatsapp',
                summary: `Device paired, finishing handshake (${params.sessionId.slice(0, 14)})`,
                detail: 'Credentials saved to Neon; awaiting 515 restart',
                ok: true,
              });
              publishWorkerEvent({
                type: 'connection.update',
                userId: params.userId,
                sessionId: params.sessionId,
                payload: { status: 'reconnecting', isNewLogin: true },
              });
            }

            if (
              params.method === 'pairing_code' &&
              normalizedPhone &&
              !state.creds.registered &&
              qr &&
              !pairingRequested
            ) {
              pairingRequested = true;
              try {
                await new Promise((r) => setTimeout(r, 60));
                if (this.sockets.get(params.sessionId) !== sock || this.manualDisconnects.has(params.sessionId)) {
                  finishWait({ error: 'WhatsApp socket closed before generating pairing code.' });
                  return;
                }
                const wsCheck = (sock as unknown as { ws?: { isOpen?: boolean; isClosed?: boolean } }).ws;
                if (wsCheck?.isClosed || wsCheck?.isOpen === false) {
                  finishWait({ error: 'WhatsApp connection closed before issuing pairing code.', shouldRetryVersion: true });
                  return;
                }
                const digits = normalizedPhone;
                let code = '';
                try {
                  code = await sock.requestPairingCode(digits);
                } catch (firstErr) {
                  const firstMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
                  const wsRetry = (sock as unknown as { ws?: { isOpen?: boolean; isClosed?: boolean } }).ws;
                  if (
                    !wsRetry?.isClosed &&
                    wsRetry?.isOpen !== false &&
                    this.sockets.get(params.sessionId) === sock &&
                    !/rate|429|ban|invalid/i.test(firstMsg)
                  ) {
                    await new Promise((r) => setTimeout(r, 400));
                    code = await sock.requestPairingCode(digits);
                  } else {
                    throw firstErr;
                  }
                }
                issuedCodeOrQr = true;
                await Promise.all([
                  saveCreds().then(() => flushSaves()).catch(() => {}),
                  this.pool.query(
                    `UPDATE bot_connections
                     SET status = 'waiting_pairing_code',
                         connection_method = 'pairing_code',
                         pairing_code = $1,
                         pairing_code_expires_at = $2,
                         phone_number = $3,
                         qr_code = NULL,
                         qr_expires_at = NULL,
                         last_error = NULL,
                         updated_at = NOW()
                     WHERE session_id = $4`,
                    [code, new Date(Date.now() + 180_000), digits, params.sessionId]
                  ),
                ]);
                recordWorkerActivity({
                  category: 'whatsapp',
                  summary: `Pairing code issued (${params.sessionId.slice(0, 14)})`,
                  detail: `Phone ${digits}`,
                  ok: true,
                });
                publishWorkerEvent({
                  type: 'connection.update',
                  userId: params.userId,
                  sessionId: params.sessionId,
                  payload: { status: 'waiting_pairing_code', method: 'pairing_code', pairingCode: code },
                });
                finishWait({ pairingCode: code });
              } catch (err) {
                const errMsg = err instanceof Error ? err.message : 'Failed to request pairing code';
                await this.pool
                  .query(
                    `UPDATE bot_connections SET status = 'error', last_error = $1, updated_at = NOW() WHERE session_id = $2`,
                    [errMsg.slice(0, 240), params.sessionId]
                  )
                  .catch(() => {});
                recordWorkerActivity({
                  category: 'whatsapp',
                  summary: `Pairing code request failed (${params.sessionId.slice(0, 14)})`,
                  detail: errMsg.slice(0, 120),
                  ok: false,
                });
                publishWorkerEvent({
                  type: 'connection.update',
                  userId: params.userId,
                  sessionId: params.sessionId,
                  payload: { status: 'error', error: errMsg },
                });
                finishWait({ error: errMsg });
              }
            } else if (params.method === 'qr' && qr && !state.creds.registered) {
              issuedCodeOrQr = true;
              await this.pool
                .query(
                  `UPDATE bot_connections
                   SET status = 'waiting_qr',
                       connection_method = 'qr',
                       qr_code = $1,
                       qr_expires_at = $2,
                       pairing_code = NULL,
                       pairing_code_expires_at = NULL,
                       last_error = NULL,
                       updated_at = NOW()
                   WHERE session_id = $3`,
                  [qr, new Date(Date.now() + 45_000), params.sessionId]
                )
                .catch(() => {});
              publishWorkerEvent({
                type: 'connection.update',
                userId: params.userId,
                sessionId: params.sessionId,
                payload: { status: 'waiting_qr', method: 'qr' },
              });
              finishWait({ qr });
            }

          if (connection === 'open') {
            this.authenticatedSessions.add(params.sessionId);
            await saveCreds().catch((err) => {
              logger.warn({ err, sessionId: params.sessionId }, 'saveCreds on open failed');
            });
            await flushSaves();
            this.reconnectAttempts.delete(params.sessionId);
            this.badSessionStrikes.delete(params.sessionId);
            this.desiredSessions.set(params.sessionId, baseParams);
            const openNow = Date.now();
            this.lastPresencePing.set(params.sessionId, openNow);
            this.lastPreKeyCheck.set(params.sessionId, openNow);
            void Promise.race([
              sock.sendPresenceUpdate('available'),
              new Promise((resolve) => setTimeout(resolve, 8_000)),
            ]).catch(() => {});
            void Promise.race([
              sock.uploadPreKeysToServerIfRequired(),
              new Promise((resolve) => setTimeout(resolve, 8_000)),
            ]).catch(() => {});

            const linkedPhone = normalizeBareJid(sock.user?.id) || params.phoneNumber || null;
            const accountMeta = JSON.stringify({
              accountName: sock.user?.name || null,
              accountJid: sock.user?.id || null,
              authAlert: null,
              lastDisconnectCode: null,
              manuallyPaused: false,
            });

            await this.pool
              .query(
                `UPDATE bot_connections
                 SET status = 'connected',
                     phone_number = COALESCE($1, phone_number),
                     pairing_code = NULL,
                     pairing_code_expires_at = NULL,
                     qr_code = NULL,
                     qr_expires_at = NULL,
                     last_error = NULL,
                     first_connected_at = COALESCE(first_connected_at, NOW()),
                     last_connected_at = NOW(),
                     last_activity_at = NOW(),
                     metadata = COALESCE(metadata, '{}'::jsonb) || $2::jsonb,
                     updated_at = NOW()
                 WHERE session_id = $3`,
                [linkedPhone, accountMeta, params.sessionId]
              )
              .catch((err) => {
                logger.error({ err, sessionId: params.sessionId }, 'Failed to mark WhatsApp session connected in Neon');
              });

            await this.pool
              .query(
                `UPDATE subscriptions
                 SET status = 'active',
                     updated_at = NOW()
                 WHERE user_id = $1 AND status = 'pending_trial'`,
                [params.userId]
              )
              .catch(() => {});
            recordWorkerActivity({
              category: 'whatsapp',
              summary: `Session connected (${params.sessionId.slice(0, 14)})`,
              detail: `${this.openSocketCount()} connected / ${this.sockets.size} total socket(s)`,
              ok: true,
            });
            publishWorkerEvent({
              type: 'connection.update',
              userId: params.userId,
              sessionId: params.sessionId,
              payload: {
                status: 'connected',
                phoneNumber: linkedPhone,
                accountName: sock.user?.name || null,
              },
            });
            // Send automatic Tugi-Responder welcome message ONLY once per newly enrolled account, strictly to its own chat.
            void Promise.all([
              getUserBotSettings(this.pool, params.userId).catch(() => null),
              resolvePublicAppUrl(this.pool).catch(() => 'https://ultrab0t-production.up.railway.app/'),
            ])
              .then(([userSettings, appUrl]) =>
                deliverConnectionWelcomeOnce(this.pool, {
                  sessionId: params.sessionId,
                  userId: params.userId,
                  sock,
                  prefix: userSettings?.commandPrefix || '.',
                  appUrl,
                  onSent: (sent) => {
                    const sentId = (sent as { key?: { id?: string | null } } | null)?.key?.id;
                    if (sentId) this.rememberBotSentId(params.sessionId, sentId);
                  },
                })
              )
              .then((res) => {
                if (res.sent) {
                  recordWorkerActivity({
                    category: 'whatsapp',
                    summary: `Welcome delivered (${params.sessionId.slice(0, 14)})`,
                    detail: `Sent Tugi-Responder intro to own account chat (${res.targetJid || 'self'})`,
                    ok: true,
                  });
                } else if (res.error) {
                  logger.warn({ sessionId: params.sessionId, error: res.error, attempts: res.attempts }, 'Connection welcome delivery failed');
                }
              })
              .catch((err) => {
                logger.warn({ err, sessionId: params.sessionId }, 'Connection welcome delivery error');
              });
            const lastSyncAt = this.lastOpenContactSyncAt.get(params.sessionId) ?? 0;
            if (Date.now() - lastSyncAt > 10 * 60_000) {
              this.lastOpenContactSyncAt.set(params.sessionId, Date.now());
              void ensurePlatformTables(this.pool)
                .then(async () => {
                  const grp = await syncGroupDirectory(this.pool, {
                    userId: params.userId,
                    sessionId: params.sessionId,
                    sock,
                  }).catch(() => ({ groups: 0, contactsSynced: 0, mappedPairs: 0 }));
                  if (grp.groups > 0 || grp.contactsSynced > 0 || grp.mappedPairs > 0) {
                    publishWorkerEvent({
                      type: 'contact.updated',
                      userId: params.userId,
                      sessionId: params.sessionId,
                      payload: {
                        source: 'connection.open',
                        groups: grp.groups,
                        contactsSynced: grp.contactsSynced,
                        mappedPairs: grp.mappedPairs,
                      },
                    });
                  }
                })
                .catch(() => {});
            }
            finishWait({});
          }

          if (connection === 'close') {
            this.authenticatedSessions.delete(params.sessionId);
            const boom = lastDisconnect?.error as Boom | undefined;
            const statusCode = boom?.output?.statusCode ?? null;
            const errMsg = boom?.message || '';
            const isRegistered = Boolean(state.creds.registered || state.creds.account);

            if (isRegistered) {
              await saveCreds().catch(() => {});
              await flushSaves().catch(() => {});
            }

            if (statusCode === DisconnectReason.loggedOut) {
              this.desiredSessions.delete(params.sessionId);
              await clearAll().catch(() => {});
              await this.pool
                .query(
                  `UPDATE bot_connections
                   SET status = 'disconnected',
                       last_error = 'WhatsApp device was logged out. Click Connect WhatsApp to link again.',
                       metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('authAlert', 'logged_out', 'lastDisconnectCode', 401),
                       updated_at = NOW()
                   WHERE session_id = $1`,
                  [params.sessionId]
                )
                .catch(() => {});
              this.sockets.delete(params.sessionId);
              this.sessionStartedAt.delete(params.sessionId);
              publishWorkerEvent({
                type: 'connection.update',
                userId: params.userId,
                sessionId: params.sessionId,
                payload: { status: 'disconnected', statusCode: 401, reason: 'logged_out' },
              });
              finishWait({});
              return;
            }

            if (statusCode === DisconnectReason.badSession && isRegistered) {
              const strikes = (this.badSessionStrikes.get(params.sessionId) ?? 0) + 1;
              this.badSessionStrikes.set(params.sessionId, strikes);
              if (strikes <= 3) {
                this.desiredSessions.set(params.sessionId, baseParams);
                this.stopLocal(params.sessionId);
                await this.pool
                  .query(
                    `UPDATE bot_connections
                     SET status = 'reconnecting',
                         metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('lastDisconnectCode', $1::int),
                         updated_at = NOW()
                     WHERE session_id = $2`,
                    [statusCode, params.sessionId]
                  )
                  .catch(() => {});
                this.scheduleReconnect(baseParams, 3500 + Math.floor(Math.random() * 1500));
                finishWait({});
                return;
              }
            }

            if (statusCode === DisconnectReason.badSession || statusCode === DisconnectReason.multideviceMismatch) {
              this.desiredSessions.delete(params.sessionId);
              await clearAll().catch(() => {});
              await this.pool
                .query(
                  `UPDATE bot_connections
                   SET status = 'error',
                       last_error = 'WhatsApp session became invalid. Click Connect WhatsApp to pair a fresh device.',
                       metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('authAlert', 'session_invalid', 'lastDisconnectCode', $1::int),
                       updated_at = NOW()
                   WHERE session_id = $2`,
                  [statusCode, params.sessionId]
                )
                .catch(() => {});
              this.sockets.delete(params.sessionId);
              this.sessionStartedAt.delete(params.sessionId);
              publishWorkerEvent({
                type: 'connection.update',
                userId: params.userId,
                sessionId: params.sessionId,
                payload: { status: 'error', statusCode, reason: 'session_invalid' },
              });
              finishWait({});
              return;
            }

            if (statusCode === DisconnectReason.forbidden) {
              this.desiredSessions.delete(params.sessionId);
              this.stopLocal(params.sessionId);
              await this.pool
                .query(
                  `UPDATE bot_connections
                   SET status = 'error',
                       last_error = 'WhatsApp rejected or restricted this connection (403). Check your account and reconnect.',
                       metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('authAlert', 'forbidden', 'lastDisconnectCode', 403),
                       updated_at = NOW()
                   WHERE session_id = $1`,
                  [params.sessionId]
                )
                .catch(() => {});
              publishWorkerEvent({
                type: 'connection.update',
                userId: params.userId,
                sessionId: params.sessionId,
                payload: { status: 'error', statusCode: 403, reason: 'forbidden' },
              });
              finishWait({});
              return;
            }

            if (statusCode === DisconnectReason.connectionReplaced) {
              this.desiredSessions.delete(params.sessionId);
              this.stopLocal(params.sessionId);
              if (this.shuttingDown) {
                finishWait({});
                return;
              }
              // Guard against Railway/container rolling-deploy overlap where a newer replica claims the lease
              await new Promise((r) => setTimeout(r, 2000));
              const lease = await getWorkerLeaseOwner(this.pool).catch(() => null);
              const handedOff = Boolean(
                this.shuttingDown ||
                  (lease && lease.ownerId !== getWorkerInstanceId() && !lease.released && lease.expiresAtMs > Date.now())
              );
              if (!handedOff) {
                await this.pool
                  .query(
                    `UPDATE bot_connections
                     SET status = 'error',
                         last_error = 'Session replaced by another WhatsApp connection. Click Reconnect or Start New Pairing.',
                         metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('authAlert', 'connection_replaced', 'lastDisconnectCode', 440),
                         updated_at = NOW()
                     WHERE session_id = $1`,
                    [params.sessionId]
                  )
                  .catch(() => {});
                publishWorkerEvent({
                  type: 'connection.update',
                  userId: params.userId,
                  sessionId: params.sessionId,
                  payload: { status: 'error', statusCode: 440, reason: 'connection_replaced' },
                });
              }
              finishWait({});
              return;
            }

            if (!isRegistered && (statusCode === DisconnectReason.timedOut || /qr refs/i.test(errMsg))) {
              this.desiredSessions.delete(params.sessionId);
              this.stopLocal(params.sessionId);
              const expiredMsg =
                params.method === 'pairing_code'
                  ? 'Pairing code expired before device confirmation. Start a new pairing and enter the code in WhatsApp → Linked devices.'
                  : 'QR code expired before scanning. Start a new pairing to generate a fresh QR code.';
              await this.pool
                .query(
                  `UPDATE bot_connections
                   SET status = 'error',
                       encrypted_creds = NULL,
                       qr_code = NULL,
                       qr_expires_at = NULL,
                       pairing_code = NULL,
                       pairing_code_expires_at = NULL,
                       last_error = $1,
                       metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('lastDisconnectCode', $2::int),
                       updated_at = NOW()
                   WHERE session_id = $3`,
                  [expiredMsg, statusCode, params.sessionId]
                )
                .catch(() => {});
              publishWorkerEvent({
                type: 'connection.update',
                userId: params.userId,
                sessionId: params.sessionId,
                payload: {
                  status: 'error',
                  statusCode,
                  reason: params.method === 'pairing_code' ? 'pairing_expired' : 'qr_expired',
                },
              });
              finishWait({ error: expiredMsg });
              return;
            }

            await flushSaves().catch(() => {});

            const attempt = this.reconnectAttempts.get(params.sessionId) ?? 0;
            if (statusCode !== DisconnectReason.restartRequired) {
              this.reconnectAttempts.set(params.sessionId, attempt + 1);
            }
            if (attempt >= 2 || statusCode === 405) {
              this.cachedVersionAt = 0;
            }

            if (!isRegistered && statusCode !== DisconnectReason.restartRequired) {
              this.desiredSessions.delete(params.sessionId);
              this.stopLocal(params.sessionId);
              const pairDropMsg =
                statusCode === 405
                  ? 'WhatsApp rejected the Web handshake (405). Retrying with latest WhatsApp Web version.'
                  : issuedCodeOrQr
                    ? 'WhatsApp pairing connection dropped before device confirmation. Tap Link WhatsApp to generate a new code.'
                    : `WhatsApp connection closed before pairing code was issued (${statusCode ?? 'network'}).`;
              await this.pool
                .query(
                  `UPDATE bot_connections
                   SET status = 'error',
                       encrypted_creds = NULL,
                       qr_code = NULL,
                       qr_expires_at = NULL,
                       pairing_code = NULL,
                       pairing_code_expires_at = NULL,
                       last_error = $1,
                       metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('lastDisconnectCode', $2::int),
                       updated_at = NOW()
                   WHERE session_id = $3`,
                  [pairDropMsg, statusCode, params.sessionId]
                )
                .catch(() => {});
              finishWait({
                error: pairDropMsg,
                shouldRetryVersion: !issuedCodeOrQr && (statusCode === 405 || statusCode === 408 || statusCode === 428 || statusCode === 500 || statusCode === null),
              });
              return;
            }

            if (isRegistered) {
              this.desiredSessions.set(params.sessionId, baseParams);
            }

            this.stopLocal(params.sessionId);
            await this.pool
              .query(
                `UPDATE bot_connections
                 SET status = 'reconnecting',
                     metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('lastDisconnectCode', $1::int),
                     updated_at = NOW()
                 WHERE session_id = $2`,
                [statusCode, params.sessionId]
              )
              .catch(() => {});
            publishWorkerEvent({
              type: 'connection.update',
              userId: params.userId,
              sessionId: params.sessionId,
              payload: { status: 'reconnecting', statusCode },
            });

            const delayMs =
              statusCode === DisconnectReason.restartRequired
                ? 450
                : (TRANSIENT_BACKOFFS_MS[attempt] ?? 60_000) + Math.floor(Math.random() * 1500);

            this.scheduleReconnect(baseParams, delayMs);
            finishWait({});
          }
          } catch (err) {
            logger.error({ err, sessionId: params.sessionId }, 'Unhandled error in WhatsApp connection.update handler');
            if (state.creds.registered && !this.manualDisconnects.has(params.sessionId)) {
              this.desiredSessions.set(params.sessionId, baseParams);
              this.stopLocal(params.sessionId);
              this.scheduleReconnect(baseParams, 5000);
            }
          }
        });
      });

      sock.ev.on('contacts.upsert', (contacts) => {
        if (this.sockets.get(params.sessionId) !== sock || this.manualDisconnects.has(params.sessionId)) return;
        void ensurePlatformTables(this.pool)
          .then(() =>
            syncWhatsAppContacts(this.pool, {
              userId: params.userId,
              sessionId: params.sessionId,
              contacts,
              source: 'contacts.upsert',
              sock,
            })
          )
          .then((res) => {
            if (res.synced > 0 || res.mappedPairs > 0) {
              publishWorkerEvent({
                type: 'contact.updated',
                userId: params.userId,
                sessionId: params.sessionId,
                payload: { source: 'contacts.upsert', ...res },
              });
            }
          })
          .catch(() => {});
      });

      sock.ev.on('contacts.update', (updates) => {
        if (this.sockets.get(params.sessionId) !== sock || this.manualDisconnects.has(params.sessionId)) return;
        void ensurePlatformTables(this.pool)
          .then(() =>
            syncWhatsAppContacts(this.pool, {
              userId: params.userId,
              sessionId: params.sessionId,
              contacts: updates,
              source: 'contacts.update',
              sock,
            })
          )
          .catch(() => {});
      });

      sock.ev.on('lid-mapping.update', (pair) => {
        if (this.sockets.get(params.sessionId) !== sock || this.manualDisconnects.has(params.sessionId)) return;
        if (!pair?.lid || !pair?.pn) return;
        void ensurePlatformTables(this.pool)
          .then(() =>
            recordLidMapping(this.pool, {
              userId: params.userId,
              sessionId: params.sessionId,
              lidJid: pair.lid,
              phoneJid: pair.pn,
              source: 'lid-mapping.update',
            })
          )
          .then((mapped) => {
            if (mapped) {
              publishWorkerEvent({
                type: 'contact.updated',
                userId: params.userId,
                sessionId: params.sessionId,
                payload: { source: 'lid-mapping.update', ...mapped },
              });
            }
          })
          .catch(() => {});
      });

      sock.ev.on('messaging-history.set', (historyEv) => {
        if (this.sockets.get(params.sessionId) !== sock || this.manualDisconnects.has(params.sessionId)) return;
        void ensurePlatformTables(this.pool)
          .then(async () => {
            if (Array.isArray(historyEv.lidPnMappings)) {
              for (const pair of historyEv.lidPnMappings) {
                if (pair?.lid && pair?.pn) {
                  await recordLidMapping(this.pool, {
                    userId: params.userId,
                    sessionId: params.sessionId,
                    lidJid: pair.lid,
                    phoneJid: pair.pn,
                    source: 'history_lid_pn',
                  }).catch(() => {});
                }
              }
            }
            const combinedContacts: Array<Partial<Contact>> = [
              ...(Array.isArray(historyEv.contacts) ? historyEv.contacts : []),
            ];
            if (Array.isArray(historyEv.chats)) {
              for (const ch of historyEv.chats) {
                const cid = typeof ch?.id === 'string' ? ch.id.trim() : '';
                if (!cid || cid === 'status@broadcast' || cid.endsWith('@newsletter') || cid.endsWith('@broadcast')) {
                  continue;
                }
                combinedContacts.push({
                  id: cid,
                  name: typeof ch?.name === 'string' ? ch.name : undefined,
                });
              }
            }
            if (combinedContacts.length > 0) {
              const res = await syncWhatsAppContacts(this.pool, {
                userId: params.userId,
                sessionId: params.sessionId,
                contacts: combinedContacts,
                source: 'messaging-history.set',
                sock,
              });
              if (res.synced > 0 || res.mappedPairs > 0) {
                publishWorkerEvent({
                  type: 'contact.updated',
                  userId: params.userId,
                  sessionId: params.sessionId,
                  payload: { source: 'messaging-history.set', ...res },
                });
              }
            }
          })
          .catch(() => {});
      });

      sock.ev.on('chats.upsert', (chats) => {
        if (this.sockets.get(params.sessionId) !== sock || this.manualDisconnects.has(params.sessionId)) return;
        if (!Array.isArray(chats) || chats.length === 0) return;
        const chatContacts: Array<Partial<Contact>> = [];
        for (const ch of chats) {
          const cid = typeof ch?.id === 'string' ? ch.id.trim() : '';
          if (!cid || cid === 'status@broadcast' || cid.endsWith('@newsletter') || cid.endsWith('@broadcast')) continue;
          chatContacts.push({
            id: cid,
            name: typeof ch?.name === 'string' ? ch.name : undefined,
          });
        }
        if (chatContacts.length > 0) {
          this.queueAutoContactSync({
            userId: params.userId,
            sessionId: params.sessionId,
            sock,
            items: chatContacts,
          });
        }
      });

      sock.ev.on('messages.upsert', (event) => {
        if (this.sockets.get(params.sessionId) !== sock || this.leasePaused || this.manualDisconnects.has(params.sessionId)) return;
        if (event.type !== 'notify') return;

        const ownBareJid = normalizeBareJid(sock.user?.id);
        const ownBareLid = normalizeBareJid(sock.user?.lid);

        for (const m of event.messages) {
          this.messagesInboundTotal += 1;
          this.lastInboundWorkAt = Date.now();
          this.lastInboundAt = new Date().toISOString();
          this.rememberRecentMessage(params.sessionId, m);
          const messageId = m.key.id;
          const rawRemoteJid = m.key.remoteJid;
          if (!messageId || !rawRemoteJid) continue;
          if (rawRemoteJid.endsWith('@newsletter') || (rawRemoteJid.endsWith('@broadcast') && rawRemoteJid !== 'status@broadcast')) {
            continue;
          }
          if (rawRemoteJid !== 'status@broadcast') {
            const autoItems: Array<Partial<Contact>> = [];
            const isGrpChat = rawRemoteJid.endsWith('@g.us');
            if (!isGrpChat) {
              const rLid = rawRemoteJid.endsWith('@lid')
                ? rawRemoteJid
                : m.key.remoteJidAlt?.endsWith('@lid')
                  ? m.key.remoteJidAlt
                  : undefined;
              const rPn = rawRemoteJid.endsWith('@s.whatsapp.net')
                ? rawRemoteJid
                : m.key.remoteJidAlt?.endsWith('@s.whatsapp.net')
                  ? m.key.remoteJidAlt
                  : undefined;
              autoItems.push({
                id: rPn || rawRemoteJid,
                lid: rLid,
                phoneNumber: rPn,
                notify: !m.key.fromMe && m.pushName ? m.pushName : undefined,
              });
            } else if (m.key.participant) {
              const pRaw = m.key.participant;
              const pAlt = m.key.participantAlt || undefined;
              const pLid = pRaw.endsWith('@lid') ? pRaw : pAlt?.endsWith('@lid') ? pAlt : undefined;
              const pPn = pRaw.endsWith('@s.whatsapp.net') ? pRaw : pAlt?.endsWith('@s.whatsapp.net') ? pAlt : undefined;
              autoItems.push({
                id: pPn || pRaw,
                lid: pLid,
                phoneNumber: pPn,
                notify: !m.key.fromMe && m.pushName ? m.pushName : undefined,
              });
            }
            if (autoItems.length > 0) {
              this.queueAutoContactSync({
                userId: params.userId,
                sessionId: params.sessionId,
                sock,
                items: autoItems,
              });
            }
          }

          if (rawRemoteJid === 'status@broadcast') {
            if (m.key.fromMe) continue;
            const extractedStatus = extractIncomingMessage(m.message);
            if (extractedStatus.kind === 'ignore') continue;
            this.enqueueChatWork(params.sessionId, 'status@broadcast', async () => {
              if (this.sockets.get(params.sessionId) !== sock || this.manualDisconnects.has(params.sessionId)) return;
              await this.handleStatusUpdate({
                sock,
                userId: params.userId,
                sessionId: params.sessionId,
                message: m,
                extracted: extractedStatus,
              });
            });
            continue;
          }

          const remoteJid =
            rawRemoteJid.endsWith('@lid') && m.key.remoteJidAlt?.endsWith('@s.whatsapp.net')
              ? m.key.remoteJidAlt
              : rawRemoteJid;

          if (m.key.fromMe) {
            if (this.isBotSentMessage(params.sessionId, messageId)) continue;
            const manualPreview = extractPlainTextPreview(m.message);
            if (!manualPreview) continue;
            const resolvedJid = remoteJid;
            const targetBare = normalizeBareJid(resolvedJid);
            const isSelfChat = Boolean((ownBareJid && targetBare === ownBareJid) || (ownBareLid && targetBare === ownBareLid));

            this.enqueueChatWork(params.sessionId, resolvedJid, async () => {
              if (this.sockets.get(params.sessionId) !== sock || this.manualDisconnects.has(params.sessionId)) return;
              const identity = await resolveIdentity(this.pool, {
                userId: params.userId,
                sessionId: params.sessionId,
                rawJid: rawRemoteJid,
                altJid: m.key.remoteJidAlt,
                sock,
                persist: true,
              });
              const canonicalJid = identity.canonicalJid;

              // Allow bot owner to run explicit .menu / .pair / .mode / .status / .settings / .calc / .schedule commands from their own WhatsApp
              const userSettings = await getUserBotSettings(this.pool, params.userId).catch(() => null);
              const cmdToken = extractCommandTokens(manualPreview, userSettings?.commandPrefix || '.');
              const isMenuNum = /^(?:[0-9]|10)$/.test(manualPreview.trim());
              if (cmdToken.isCommand || isMenuNum) {
                const msgTsMs = m.messageTimestamp ? Number(m.messageTimestamp) * 1000 : undefined;
                const cmdOut = await routePlatformCommand(this.pool, {
                  sock,
                  userId: params.userId,
                  sessionId: params.sessionId,
                  chatJid: canonicalJid,
                  senderJid: sock.user?.id || canonicalJid,
                  isOwner: true,
                  text: manualPreview,
                  rawMessage: m,
                  messageTimestampMs: Number.isFinite(msgTsMs) ? msgTsMs : undefined,
                  onBotSent: (sentMsg) => {
                    const id = sentMsg?.key?.id;
                    if (id) this.rememberBotSentId(params.sessionId, id);
                    if (sentMsg) this.rememberRecentMessage(params.sessionId, sentMsg);
                  },
                  onPairPhone: (phoneInput) =>
                    this.pairPhoneFromWhatsApp({
                      requesterUserId: params.userId,
                      isOwner: true,
                      sock,
                      chatJid: canonicalJid,
                      sessionId: params.sessionId,
                      phoneInput,
                    }),
                });
                if (cmdOut.handled) {
                  if (cmdOut.reply) {
                    const sent = await sock.sendMessage(canonicalJid, { text: cmdOut.reply }).catch(() => undefined);
                    const outId = sent?.key?.id || `cmd_${Date.now()}`;
                    this.rememberBotSentId(params.sessionId, outId);
                    if (sent) this.rememberRecentMessage(params.sessionId, sent);
                  }
                  return;
                }
              }

              if (isSelfChat) return;

              const now = Date.now();
              this.lastOwnerSessionActivityAt.set(params.sessionId, now);
              this.lastOwnerChatActivityAt.set(`${params.sessionId}::${canonicalJid}`, now);

              await this.pool
                .query(
                  `INSERT INTO bot_messages (user_id, session_id, remote_jid, wa_message_id, direction, content)
                   VALUES ($1, $2, $3, $4, 'outbound', $5)
                   ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING`,
                  [params.userId, params.sessionId, canonicalJid, messageId, manualPreview]
                )
                .catch(() => {});
            });
            continue;
          }

          const senderBare = normalizeBareJid(remoteJid);
          if ((ownBareJid && senderBare === ownBareJid) || (ownBareLid && senderBare === ownBareLid)) {
            continue;
          }

          // Anti-Delete: detect "Delete for Everyone" (protocolMessage REVOKE)
          const unwrappedInbound = unwrapMessageContent(m.message);
          if (
            unwrappedInbound?.protocolMessage &&
            (unwrappedInbound.protocolMessage.type === proto.Message.ProtocolMessage.Type.REVOKE ||
              Number(unwrappedInbound.protocolMessage.type) === 0) &&
            unwrappedInbound.protocolMessage.key?.id
          ) {
            const revokedKey = unwrappedInbound.protocolMessage.key;
            const revokedId = revokedKey.id;
            const targetChat = revokedKey.remoteJid || remoteJid;
            if (revokedId && !revokedKey.fromMe) {
              this.enqueueChatWork(params.sessionId, targetChat, async () => {
                if (this.sockets.get(params.sessionId) !== sock || this.manualDisconnects.has(params.sessionId)) return;
                await this.handleMessageRevoke({
                  sock,
                  userId: params.userId,
                  sessionId: params.sessionId,
                  revokedId,
                  chatJid: targetChat,
                  actorJid: m.key.participant || remoteJid,
                });
              });
            }
            continue;
          }

          this.rememberAntiDeleteMessage(params.sessionId, sock, m);

          const extracted = extractIncomingMessage(m.message);
          if (extracted.kind === 'ignore') continue;

          const isBotMentioned = extracted.mentionedJid.some((jid) => {
            const bare = normalizeBareJid(jid);
            return Boolean((ownBareJid && bare === ownBareJid) || (ownBareLid && bare === ownBareLid));
          });

          const resolvedJid = remoteJid;
          if (
            extracted.kind === 'text' &&
            !extracted.text.trim().startsWith('!') &&
            !extracted.text.trim().startsWith('.') &&
            !extracted.text.trim().startsWith('/') &&
            !extracted.text.trim().startsWith('#') &&
            !/^(?:[0-9]|10)$/.test(extracted.text.trim())
          ) {
            this.queueCoalescedTextMessage({
              sock,
              userId: params.userId,
              sessionId: params.sessionId,
              remoteJid: resolvedJid,
              item: {
                messageId,
                text: extracted.text,
                rawMessage: m,
                isBotMentioned,
                quotedContext: extracted.quotedContext,
              },
            });
            continue;
          }

          this.flushPendingTextBatch(`${params.sessionId}::${resolvedJid}`);
          this.enqueueChatWork(params.sessionId, resolvedJid, async () => {
            if (this.sockets.get(params.sessionId) !== sock || this.manualDisconnects.has(params.sessionId)) return;
            await this.handleIncomingMessage({
              sock,
              userId: params.userId,
              sessionId: params.sessionId,
              remoteJid: resolvedJid,
              messageId,
              rawMessage: m,
              isBotMentioned,
              extracted,
            });
          });
        }
      });

      sock.ev.on('messages.reaction', (reactions) => {
        if (this.sockets.get(params.sessionId) !== sock || this.manualDisconnects.has(params.sessionId)) return;
        if (!Array.isArray(reactions) || reactions.length === 0) return;
        const first = reactions[0];
        const emoji = first.reaction?.text || '';
        const targetJid = first.key?.remoteJid || '';
        recordWorkerActivity({
          category: 'whatsapp',
          summary: `Reaction ${emoji || '(removed)'} on ${targetJid || 'chat'}`,
          detail: `Session ${params.sessionId.slice(0, 14)}`,
          ok: true,
        });
        if (!first.key?.fromMe && targetJid && !targetJid.endsWith('@g.us') && emoji) {
          const isWarm = /[❤️🧡💛💚💙💜🖤🤍💖💗💓💕💞😂🤣😊🥰😍🥳🙌✨]/u.test(emoji);
          const isSad = /[😢😭💔😞😔🥺]/u.test(emoji);
          if (isWarm || isSad) {
            void resolveIdentity(this.pool, {
              userId: params.userId,
              sessionId: params.sessionId,
              rawJid: targetJid,
              sock,
              persist: false,
            })
              .then(async (id) => {
                const cfg = await getBehaviorConfig(this.pool);
                if (!cfg.emotionTrackingEnabled) return;
                await upsertContactMemory(this.pool, {
                  userId: params.userId,
                  sessionId: params.sessionId,
                  remoteJid: id.canonicalJid,
                  dayMood: isSad ? 'rough' : 'good',
                  moodConfidence: 65,
                  emotionalState: isSad ? `Reacted with ${emoji} (heavy/sad)` : `Reacted warmly with ${emoji}`,
                  incrementInteractions: false,
                });
              })
              .catch(() => {});
          }
        }
        void this.pool
          .query(`UPDATE bot_connections SET last_activity_at = NOW(), updated_at = NOW() WHERE session_id = $1`, [
            params.sessionId,
          ])
          .catch(() => {});
      });

      sock.ev.on('messages.update', (updates) => {
        if (this.sockets.get(params.sessionId) !== sock || this.manualDisconnects.has(params.sessionId)) return;
        for (const upd of updates) {
          if (
            upd.update?.messageStubType === proto.WebMessageInfo.StubType.REVOKE &&
            upd.key?.id &&
            !upd.key.fromMe
          ) {
            const revokedId = upd.key.id;
            const targetChat = upd.key.remoteJid || '';
            if (targetChat && targetChat !== 'status@broadcast') {
              this.enqueueChatWork(params.sessionId, targetChat, async () => {
                if (this.sockets.get(params.sessionId) !== sock || this.manualDisconnects.has(params.sessionId)) return;
                await this.handleMessageRevoke({
                  sock,
                  userId: params.userId,
                  sessionId: params.sessionId,
                  revokedId,
                  chatJid: targetChat,
                  actorJid: upd.key?.participant || targetChat,
                });
              });
            }
          }
          const editedText = extractPlainTextPreview(upd.update?.message?.editedMessage?.message);
          if (editedText && upd.key?.id && !upd.key.fromMe && !this.isBotSentMessage(params.sessionId, upd.key.id)) {
            void this.pool
              .query(
                `UPDATE bot_messages SET content = $1 WHERE session_id = $2 AND wa_message_id = $3`,
                [`[Edited]: ${editedText}`, params.sessionId, upd.key.id]
              )
              .catch(() => {});
          }
          if (upd.update?.status !== undefined && upd.key?.id) {
            publishWorkerEvent({
              type: 'message.status',
              userId: params.userId,
              sessionId: params.sessionId,
              payload: {
                waMessageId: upd.key.id,
                remoteJid: upd.key.remoteJid || null,
                status: upd.update.status,
              },
            });
          }
        }
      });

      sock.ev.on('groups.upsert', (groups) => {
        if (this.sockets.get(params.sessionId) !== sock || this.manualDisconnects.has(params.sessionId)) return;
        for (const g of groups) {
          void this.saveGroupMetadataSnapshot(params.sessionId, g.id, {
            subject: g.subject,
            desc: g.desc,
            size: g.size ?? g.participants?.length,
          });
          if (Array.isArray(g.participants) && g.participants.length > 0) {
            void syncWhatsAppContacts(this.pool, {
              userId: params.userId,
              sessionId: params.sessionId,
              contacts: g.participants,
              source: 'groups.upsert',
              sock,
            }).catch(() => {});
          }
        }
      });

      sock.ev.on('groups.update', (updates) => {
        if (this.sockets.get(params.sessionId) !== sock || this.manualDisconnects.has(params.sessionId)) return;
        for (const g of updates) {
          if (!g.id) continue;
          void this.saveGroupMetadataSnapshot(params.sessionId, g.id, {
            subject: g.subject,
            desc: g.desc,
            size: g.size,
          });
        }
      });

      sock.ev.on('group-participants.update', (ev) => {
        if (this.sockets.get(params.sessionId) !== sock || this.manualDisconnects.has(params.sessionId)) return;
        recordWorkerActivity({
          category: 'whatsapp',
          summary: `Group ${ev.action} (${ev.participants.length})`,
          detail: ev.id,
          ok: true,
        });
        void this.saveGroupMetadataSnapshot(params.sessionId, ev.id, {
          lastEvent: `${ev.action} (${ev.participants.length})`,
        });
        const participantJids = ev.participants.map((p) => (typeof p === 'string' ? p : String((p as { id?: string }).id || ''))).filter(Boolean);
        if (participantJids.length > 0) {
          this.queueAutoContactSync({
            userId: params.userId,
            sessionId: params.sessionId,
            sock,
            items: participantJids.map((pid) => ({ id: pid })),
          });
        }
        void handleGroupWelcomeGoodbyeEvent(this.pool, {
          sock,
          userId: params.userId,
          sessionId: params.sessionId,
          groupJid: ev.id,
          action: ev.action,
          participants: participantJids,
        }).catch(() => {});
      });

      sock.ev.on('call', (calls) => {
        if (this.sockets.get(params.sessionId) !== sock || this.manualDisconnects.has(params.sessionId)) return;
        for (const call of calls) {
          if (call.status !== 'offer') continue;
          this.enqueueChatWork(params.sessionId, call.from || call.chatId, async () => {
            await this.handleIncomingCall({
              sock,
              userId: params.userId,
              sessionId: params.sessionId,
              call,
            });
          });
        }
      });

      sock.ev.on('presence.update', (ev) => {
        if (this.sockets.get(params.sessionId) !== sock || this.manualDisconnects.has(params.sessionId)) return;
        const ownBare = normalizeBareJid(sock.user?.id);
        const ownLid = normalizeBareJid(sock.user?.lid);
        const evBare = normalizeBareJid(ev?.id);
        if (!evBare || (evBare !== ownBare && evBare !== ownLid)) return;
        const presValues = ev.presences ? Object.values(ev.presences) : [];
        const active = presValues.some(
          (p) => p?.lastKnownPresence === 'available' || p?.lastKnownPresence === 'composing' || p?.lastKnownPresence === 'recording'
        );
        const away = presValues.some((p) => p?.lastKnownPresence === 'unavailable');
        if (active) {
          this.ownerPresenceState.set(params.sessionId, { state: 'online', at: Date.now() });
          this.lastOwnerSessionActivityAt.set(params.sessionId, Date.now());
        } else if (away) {
          this.ownerPresenceState.set(params.sessionId, { state: 'away', at: Date.now() });
        }
      });

      const outcome = await codePromise;
      if (outcome.shouldRetryVersion && params.freshAuth && attemptDepth === 0 && !this.shuttingDown) {
        this.cachedVersionAt = 0;
        this.startingSessions.delete(params.sessionId);
        return this.startSessionInternal(
          {
            ...params,
            waitForCodeMs: Math.max(12_000, params.waitForCodeMs ?? 15_000),
          },
          1
        );
      }
      if (params.waitForCodeMs && params.waitForCodeMs > 0 && outcome.error && !outcome.pairingCode && !outcome.qr) {
        throw new Error(outcome.error);
      }
      return { pairingCode: outcome.pairingCode, qr: outcome.qr };
    } finally {
      this.startingSessions.delete(params.sessionId);
    }
  }

  private async saveGroupMetadataSnapshot(
    sessionId: string,
    groupJid: string,
    patch: { subject?: string; desc?: string; size?: number; lastEvent?: string }
  ) {
    const cleanPatch = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    const payload = JSON.stringify({
      [groupJid]: {
        ...cleanPatch,
        updatedAt: new Date().toISOString(),
      },
    });
    await this.pool
      .query(
        `UPDATE bot_connections
         SET metadata = jsonb_set(
               COALESCE(metadata, '{}'::jsonb),
               '{groups}',
               COALESCE(metadata->'groups', '{}'::jsonb) || $1::jsonb,
               true
             ),
             updated_at = NOW()
         WHERE session_id = $2`,
        [payload, sessionId]
      )
      .catch(() => {});
  }

  private async handleStatusUpdate(params: {
    sock: WASocket;
    userId: string;
    sessionId: string;
    message: WAMessage;
    extracted: Exclude<ExtractedRichMessage, { kind: 'ignore' }>;
  }) {
    const active = await this.isUserActive(params.userId);
    if (!active) return;
    const globalFlags = await getGlobalFeatureFlags(this.pool).catch(() => null);
    if (globalFlags?.maintenanceMode || globalFlags?.statusViewerEnabled === false) return;
    const mediaType =
      params.extracted.kind === 'media'
        ? params.extracted.mediaKind === 'image' || params.extracted.mediaKind === 'sticker'
          ? 'image'
          : params.extracted.mediaKind === 'video'
            ? 'video'
            : params.extracted.mediaKind === 'audio'
              ? 'audio'
              : 'text'
        : 'text';

    const ingestResult = await ingestStatusMessage(this.pool, {
      sock: params.sock,
      userId: params.userId,
      sessionId: params.sessionId,
      message: params.message,
      mediaType,
      textContent:
        params.extracted.kind === 'text' || params.extracted.kind === 'structured'
          ? params.extracted.text
          : null,
      caption: params.extracted.kind === 'media' ? params.extracted.caption : null,
      mimetype: params.extracted.kind === 'media' ? params.extracted.mimeType : null,
      fileLength: params.extracted.kind === 'media' ? params.extracted.fileLength : null,
    }).catch(() => ({ stored: false as const, status: undefined }));

    const cfgRes = await this.pool
      .query<{ auto_reply_enabled: boolean; emergency_stop: boolean; personality_studio: unknown }>(
        `SELECT auto_reply_enabled, emergency_stop, personality_studio FROM bot_personalities WHERE user_id = $1 LIMIT 1`,
        [params.userId]
      )
      .catch(() => ({ rows: [] as Array<{ auto_reply_enabled: boolean; emergency_stop: boolean; personality_studio: unknown }> }));
    const cfg = cfgRes.rows[0];
    const rules = parseWorkerStudioRules(cfg?.personality_studio)?.automationRules;
    if (!rules?.statusDetectionEnabled) return;

    const participantRaw = params.message.key.participant || params.message.key.participantAlt || '';
    if (!participantRaw) return;
    const identity = await resolveIdentity(this.pool, {
      userId: params.userId,
      sessionId: params.sessionId,
      rawJid: participantRaw,
      altJid: params.message.key.participantAlt,
      pushName: params.message.pushName,
      sock: params.sock,
      persist: false,
    });
    const participant = identity.phoneJid || participantRaw;
    const preview =
      params.extracted.kind === 'text' || params.extracted.kind === 'structured'
        ? params.extracted.text
        : `[Status ${params.extracted.mediaKind}] ${params.extracted.caption}`.trim();

    if (rules.statusAutoReactEmoji && params.message.key.id && !ingestResult.status?.reactedEmoji) {
      if (ingestResult.status) {
        await reactToStatusMessage(this.pool, {
          sock: params.sock,
          userId: params.userId,
          sessionId: params.sessionId,
          statusItem: ingestResult.status,
          emoji: rules.statusAutoReactEmoji,
          rawWaMessage: params.message,
          source: 'auto',
        }).catch(() => {});
      } else {
        await params.sock
          .sendMessage('status@broadcast', {
            react: { text: rules.statusAutoReactEmoji, key: params.message.key },
          })
          .catch(() => {});
      }
    }

    if (rules.statusAutoReplyEnabled && cfg?.auto_reply_enabled && !cfg?.emergency_stop && participant.includes('@')) {
      const reply = await generateClientAiReply(this.pool, {
        userId: params.userId,
        sessionId: params.sessionId,
        remoteJid: identity.canonicalJid,
        messageId: `status_${params.message.key.id}`,
        text: `[Replying to contact's WhatsApp Status]: ${preview}`,
        alreadyPersisted: true,
      });
      if (reply?.trim()) {
        await params.sock.sendMessage(participant, { text: reply.trim() }, { quoted: params.message }).catch(() => {});
      }
    }
  }

  private async handleIncomingCall(params: {
    sock: WASocket;
    userId: string;
    sessionId: string;
    call: { id: string; from: string; chatId: string; isVideo?: boolean };
  }) {
    const active = await this.isUserActive(params.userId);
    if (!active) return;

    const callerJid = params.call.from || params.call.chatId;
    if (!callerJid) return;

    recordWorkerActivity({
      category: 'whatsapp',
      summary: `Incoming ${params.call.isVideo ? 'video' : 'voice'} call`,
      detail: normalizeBareJid(callerJid) || callerJid,
      ok: true,
    });

    const cfgRes = await this.pool
      .query<{ auto_reply_enabled: boolean; emergency_stop: boolean; personality_studio: unknown }>(
        `SELECT auto_reply_enabled, emergency_stop, personality_studio FROM bot_personalities WHERE user_id = $1 LIMIT 1`,
        [params.userId]
      )
      .catch(() => ({ rows: [] as Array<{ auto_reply_enabled: boolean; emergency_stop: boolean; personality_studio: unknown }> }));
    const cfg = cfgRes.rows[0];
    const rules = parseWorkerStudioRules(cfg?.personality_studio)?.automationRules;

    if (rules?.autoDeclineCalls) {
      await params.sock.rejectCall(params.call.id, params.call.from).catch(() => {});
    }

    const globalFlags = await getGlobalFeatureFlags(this.pool).catch(() => null);
    if (globalFlags?.maintenanceMode || globalFlags?.autoReplyEnabled === false) {
      return;
    }

    if (!cfg || !cfg.auto_reply_enabled || cfg.emergency_stop || rules?.autoReplyToCalls === false) {
      return;
    }

    const cooldownKey = `${params.sessionId}::${callerJid}`;
    const now = Date.now();
    this.pruneCallCooldowns();
    const lastSent = this.callReplyCooldowns.get(cooldownKey) ?? 0;
    if (now - lastSent < 15 * 60 * 1000) return;
    this.callReplyCooldowns.set(cooldownKey, now);

    const note =
      'Hi! This WhatsApp line uses an AI assistant and cannot answer voice/video calls right now. Please type your message here.';
    try {
      const sent = await params.sock.sendMessage(callerJid, { text: note });
      const outId = sent?.key?.id || `call_reply_${now}`;
      this.rememberBotSentId(params.sessionId, outId);
      if (sent) this.rememberRecentMessage(params.sessionId, sent);
      await this.pool
        .query(
          `INSERT INTO bot_messages (user_id, session_id, remote_jid, wa_message_id, direction, content)
           VALUES ($1, $2, $3, $4, 'outbound', $5)
           ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING`,
          [params.userId, params.sessionId, callerJid, outId, note]
        )
        .catch(() => {});
    } catch {
      // ignore call text fallback errors
    }
  }

  private enqueueChatWork(sessionId: string, remoteJid: string, fn: () => Promise<void>) {
    const queueKey = `${sessionId}::${remoteJid}`;
    void this.fairScheduler
      .enqueue(sessionId, queueKey, async () => {
        try {
          await fn();
        } catch (err) {
          logger.error({ err, sessionId, remoteJid }, 'Async incoming message error');
        }
      })
      .catch((err) => {
        logger.error({ err, sessionId, remoteJid }, 'Fair scheduler execution error');
      });
  }

  private queueCoalescedTextMessage(params: {
    sock: WASocket;
    userId: string;
    sessionId: string;
    remoteJid: string;
    item: BufferedChatMessage;
  }) {
    const key = `${params.sessionId}::${params.remoteJid}`;
    const existing = this.pendingTextBatches.get(key);
    if (existing) {
      clearTimeout(existing.timer);
      existing.items.push(params.item);
      existing.sock = params.sock;
      if (existing.items.length >= 4) {
        this.flushPendingTextBatch(key);
        return;
      }
      existing.timer = setTimeout(() => {
        this.flushPendingTextBatch(key);
      }, 100);
      return;
    }

    const batch: PendingTextBatch = {
      sock: params.sock,
      userId: params.userId,
      sessionId: params.sessionId,
      remoteJid: params.remoteJid,
      items: [params.item],
      timer: setTimeout(() => {
        this.flushPendingTextBatch(key);
      }, 100),
    };
    this.pendingTextBatches.set(key, batch);
  }

  private flushPendingTextBatch(key: string) {
    const batch = this.pendingTextBatches.get(key);
    if (!batch) return;
    clearTimeout(batch.timer);
    this.pendingTextBatches.delete(key);
    if (batch.items.length === 0) return;

    const latest = batch.items[batch.items.length - 1];
    const combinedText = batch.items.map((i) => i.text).join('\n');
    const anyMentioned = batch.items.some((i) => i.isBotMentioned);
    const quotedContext = [...batch.items].reverse().find((i) => i.quotedContext)?.quotedContext;
    const earlierBubbles = batch.items.slice(0, -1).map((i) => ({ messageId: i.messageId, text: i.text }));

    this.enqueueChatWork(batch.sessionId, batch.remoteJid, async () => {
      if (this.sockets.get(batch.sessionId) !== batch.sock || this.manualDisconnects.has(batch.sessionId)) return;
      await this.handleIncomingMessage({
        sock: batch.sock,
        userId: batch.userId,
        sessionId: batch.sessionId,
        remoteJid: batch.remoteJid,
        messageId: latest.messageId,
        rawMessage: latest.rawMessage,
        isBotMentioned: anyMentioned,
        extracted: {
          kind: 'text',
          text: combinedText,
          mentionedJid: [],
          quotedContext,
        },
        extraInboundMessages: earlierBubbles,
      });
    });
  }

  private async extractQuotedImageBuffer(
    sock: WASocket,
    sessionId: string,
    rawMessage: WAMessage
  ): Promise<{ buffer: Buffer; mimeType: string } | null> {
    const unwrapped = unwrapMessageContent(rawMessage.message);
    const ctx = unwrapped ? extractContextInfo(unwrapped) : null;
    const quotedMsg = ctx?.quotedMessage ? unwrapMessageContent(ctx.quotedMessage) : null;
    if (quotedMsg?.imageMessage) {
      const len = Number(quotedMsg.imageMessage.fileLength || 0);
      if (!len || len <= 6 * 1024 * 1024) {
        try {
          const fakeQuoted: WAMessage = {
            key: {
              remoteJid: rawMessage.key.remoteJid,
              id: ctx?.stanzaId || `q_${Date.now()}`,
              fromMe: false,
            },
            message: quotedMsg,
          };
          const buf = await downloadMediaMessage(
            fakeQuoted,
            'buffer',
            {},
            { logger: logger.child({ sessionId }, { level: 'fatal' }), reuploadRequest: sock.updateMediaMessage }
          );
          if (buf.length > 0 && buf.length <= 6 * 1024 * 1024) {
            return {
              buffer: buf,
              mimeType: (quotedMsg.imageMessage.mimetype || 'image/jpeg').split(';')[0].trim(),
            };
          }
        } catch {
          // ignore quoted image download error
        }
      }
    }
    if (ctx?.stanzaId) {
      const cached = this.getRecentMessage(sessionId, ctx.stanzaId);
      const cachedContent = cached ? unwrapMessageContent(cached.message) : null;
      if (cached && cachedContent?.imageMessage) {
        try {
          const buf = await downloadMediaMessage(
            cached,
            'buffer',
            {},
            { logger: logger.child({ sessionId }, { level: 'fatal' }), reuploadRequest: sock.updateMediaMessage }
          );
          if (buf.length > 0 && buf.length <= 6 * 1024 * 1024) {
            return {
              buffer: buf,
              mimeType: (cachedContent.imageMessage.mimetype || 'image/jpeg').split(';')[0].trim(),
            };
          }
        } catch {
          // ignore cached quoted image download error
        }
      }
    }
    return null;
  }

  private async handleIncomingMessage(params: {
    sock: WASocket;
    userId: string;
    sessionId: string;
    remoteJid: string;
    messageId: string;
    rawMessage: WAMessage;
    isBotMentioned: boolean;
    extracted: Exclude<ExtractedRichMessage, { kind: 'ignore' }>;
    extraInboundMessages?: Array<{ messageId: string; text: string }>;
  }) {
    const isGroup = params.remoteJid.endsWith('@g.us');
    const [active, chatIdentity] = await Promise.all([
      this.isUserActive(params.userId),
      resolveIdentity(this.pool, {
        userId: params.userId,
        sessionId: params.sessionId,
        rawJid: params.remoteJid,
        altJid: params.rawMessage.key.remoteJidAlt,
        pushName: isGroup ? undefined : params.rawMessage.pushName,
        sock: params.sock,
        persist: true,
      }),
    ]);
    if (!active) return;
    const canonicalRemoteJid = chatIdentity.canonicalJid;

    const rawSenderJid =
      isGroup
        ? params.rawMessage.key.participant || params.rawMessage.key.participantAlt || canonicalRemoteJid
        : params.remoteJid;
    const senderIdentity = isGroup
      ? await resolveIdentity(this.pool, {
          userId: params.userId,
          sessionId: params.sessionId,
          rawJid: rawSenderJid,
          altJid: params.rawMessage.key.participantAlt,
          pushName: params.rawMessage.pushName,
          sock: params.sock,
          persist: true,
        })
      : chatIdentity;
    const canonicalSenderJid = senderIdentity.canonicalJid;

    const ownBareJid = normalizeBareJid(params.sock.user?.id);
    const ownBareLid = normalizeBareJid(params.sock.user?.lid);
    const senderBare = normalizeBareJid(canonicalSenderJid);
    const isOwner = Boolean(
      params.rawMessage.key.fromMe ||
        (ownBareJid && senderBare === ownBareJid) ||
        (ownBareLid && senderBare === ownBareLid)
    );

    const aiControlCfg = await getAiControlConfig(this.pool).catch(() => null);
    const strictTextOnly = aiControlCfg ? aiControlCfg.textOnlyMode : true;

    let inboundContent = '';
    let aiPromptText = '';
    let mediaModality: AiModality | undefined;
    let mediaParts: MultimodalImagePart[] | undefined;
    let audioParts: MultimodalAudioPart[] | undefined;
    let videoParts: MultimodalVideoPart[] | undefined;
    let fallbackImageParts: MultimodalImagePart[] | undefined;
    let fallbackImageBuffer_unused: undefined;
    let rawImageBuffer: Buffer | undefined;
    let rawImageMimeType: string | undefined;
    let documentContext: string | undefined;
    let blockedNonTextKind: string | null = null;
    void fallbackImageBuffer_unused;

    if (params.extracted.kind === 'text' || params.extracted.kind === 'structured') {
      inboundContent = params.extracted.text;
      aiPromptText = params.extracted.text;
    } else if (params.extracted.kind === 'media') {
      const { mediaKind, caption, mimeType, fileName, seconds, fileLength } = params.extracted;
      if (strictTextOnly) {
        blockedNonTextKind = mediaKind;
        inboundContent = caption
          ? `[${mediaKind}${seconds ? ` (${seconds}s)` : ''}]: ${caption}`
          : `[${mediaKind}${seconds ? ` (${seconds}s)` : ''}]`;
        aiPromptText = '';
      } else {
      const boundedMediaDownload = async (msg: WAMessage): Promise<Buffer> =>
        Promise.race([
          downloadMediaMessage(
            msg,
            'buffer',
            {},
            { logger: logger.child({ sessionId: params.sessionId }, { level: 'fatal' }), reuploadRequest: params.sock.updateMediaMessage }
          ),
          new Promise<Buffer>((_, reject) => setTimeout(() => reject(new Error('Media download timed out')), 6_500)),
        ]);

      if (mediaKind === 'image' || mediaKind === 'sticker') {
        mediaModality = 'image';
        inboundContent = caption ? `[${mediaKind === 'sticker' ? 'Sticker' : 'Image'}]: ${caption}` : `[${mediaKind === 'sticker' ? 'Sticker' : 'Image'}]`;
        aiPromptText = caption || `The user sent a ${mediaKind}. Describe or respond helpfully to what is shown.`;
        if (!fileLength || fileLength <= 6 * 1024 * 1024) {
          try {
            const buf = await boundedMediaDownload(params.rawMessage);
            if (buf.length > 0 && buf.length <= 6 * 1024 * 1024) {
              const cleanMime = (mimeType || 'image/jpeg').split(';')[0].trim();
              mediaParts = [{ type: 'image_url', image_url: { url: `data:${cleanMime};base64,${buf.toString('base64')}` } }];
              if (mediaKind === 'image') {
                rawImageBuffer = buf;
                rawImageMimeType = cleanMime;
              }
            }
          } catch (err) {
            logger.warn({ err: err instanceof Error ? err.message : String(err), sessionId: params.sessionId }, 'Failed to download image/sticker media');
          }
        }
      } else if (mediaKind === 'audio') {
        mediaModality = 'audio';
        let transcript: string | null = null;
        if (!fileLength || fileLength <= 6 * 1024 * 1024) {
          try {
            const buf = await boundedMediaDownload(params.rawMessage);
            if (buf.length > 0 && buf.length <= 6 * 1024 * 1024) {
              const cleanAudioMime = (mimeType || 'audio/ogg').split(';')[0].trim().toLowerCase();
              const audioFmt =
                cleanAudioMime.includes('mp4') || cleanAudioMime.includes('m4a') || cleanAudioMime.includes('aac')
                  ? 'm4a'
                  : cleanAudioMime.includes('mpeg') || cleanAudioMime.includes('mp3')
                    ? 'mp3'
                    : cleanAudioMime.includes('wav')
                      ? 'wav'
                      : 'ogg';
              if (buf.length <= 5 * 1024 * 1024) {
                audioParts = [{ type: 'input_audio', input_audio: { data: buf.toString('base64'), format: audioFmt } }];
              }
              transcript = await transcribeAudioBuffer(this.pool, buf, mimeType || 'audio/ogg');
            }
          } catch (err) {
            logger.warn({ err: err instanceof Error ? err.message : String(err), sessionId: params.sessionId }, 'Failed to download audio media');
          }
        }
        if (transcript) {
          inboundContent = `[Voice note transcript]: "${transcript}"`;
          aiPromptText = transcript;
          // Avoid double-spending audio tokens/quota: transcript already decoded, route reply via fast free text model
          mediaModality = 'text';
          audioParts = undefined;
        } else {
          inboundContent = `[Voice note${seconds ? ` (${seconds}s)` : ''}]`;
          aiPromptText = audioParts?.length
            ? `The user sent a${seconds ? ` ${seconds}s` : ''} voice note. Listen carefully to their spoken words and emotional tone, and reply naturally as yourself.`
            : isGroup
              ? ''
              : `The contact sent a${seconds ? ` ${seconds}s` : ''} voice note that could not be decoded on this turn. Reply warmly and naturally in character without sounding robotic or mentioning technical errors.`;
        }
      } else if (mediaKind === 'document') {
        inboundContent = caption ? `[Document: ${fileName || 'file'}] ${caption}` : `[Document: ${fileName || 'file'}]`;
        if (!fileLength || fileLength <= 8 * 1024 * 1024) {
          try {
            const buf = await boundedMediaDownload(params.rawMessage);
            if (buf.length > 0 && buf.length <= 8 * 1024 * 1024) {
              const extractedDoc = extractDocumentText(buf, fileName, mimeType, 10_000);
              if (extractedDoc) {
                documentContext = `Filename: ${fileName || 'document'} (${mimeType || 'unknown'})\n${extractedDoc}`;
              }
            }
          } catch (err) {
            logger.warn({ err: err instanceof Error ? err.message : String(err), sessionId: params.sessionId }, 'Failed to download document media');
          }
        }
        aiPromptText = caption || (documentContext ? `Please summarize or help with the attached document "${fileName || 'document'}".` : '');
      } else if (mediaKind === 'video') {
        mediaModality = 'video';
        const thumbBytes = params.rawMessage.message?.videoMessage?.jpegThumbnail;
        if (thumbBytes && thumbBytes.length > 0) {
          const thumbBuf = Buffer.isBuffer(thumbBytes) ? thumbBytes : Buffer.from(thumbBytes);
          fallbackImageParts = [{ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${thumbBuf.toString('base64')}` } }];
        }
        // Inline full video data URIs only for short lightweight clips (<=1.8MB); larger videos use the instant keyframe thumbnail so replies never stall
        if (!fileLength || fileLength <= 1.8 * 1024 * 1024) {
          try {
            const buf = await boundedMediaDownload(params.rawMessage);
            if (buf.length > 0 && buf.length <= 1.8 * 1024 * 1024) {
              const cleanVidMime = (mimeType || 'video/mp4').split(';')[0].trim() || 'video/mp4';
              videoParts = [{ type: 'video_url', video_url: { url: `data:${cleanVidMime};base64,${buf.toString('base64')}` } }];
            }
          } catch (err) {
            logger.warn({ err: err instanceof Error ? err.message : String(err), sessionId: params.sessionId }, 'Failed to download video media');
          }
        }
        if (!videoParts?.length && fallbackImageParts?.length) {
          mediaParts = fallbackImageParts;
        }
        inboundContent = caption
          ? `[Video${seconds ? ` (${seconds}s)` : ''}]: ${caption}`
          : `[Video${seconds ? ` (${seconds}s)` : ''}]`;
        aiPromptText = caption
          ? `[User sent a ${seconds ?? '?'}s video (${mimeType || 'video/mp4'}) with caption]: ${caption}`
          : videoParts?.length || fallbackImageParts?.length
            ? `The user sent a${seconds ? ` ${seconds}s` : ''} video clip. Watch/inspect what happens in the video and reply warmly and naturally.`
            : isGroup
              ? ''
              : `The contact sent a${seconds ? ` ${seconds}s` : ''} video clip. Respond warmly and naturally as yourself without technical errors.`;
      }
      }
    }

    if (params.extraInboundMessages && params.extraInboundMessages.length > 0) {
      for (const extra of params.extraInboundMessages) {
        await this.pool
          .query(
            `INSERT INTO bot_messages (user_id, session_id, remote_jid, wa_message_id, direction, content)
             VALUES ($1, $2, $3, $4, 'inbound', $5)
             ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING`,
            [params.userId, params.sessionId, canonicalRemoteJid, extra.messageId, extra.text]
          )
          .catch(() => {});
      }
    }

    const latestInboundText =
      params.extraInboundMessages && params.extraInboundMessages.length > 0 && params.extracted.kind === 'text'
        ? params.extracted.text.split('\n').slice(params.extraInboundMessages.length).join('\n') || inboundContent
        : inboundContent;

    // Persist inbound FIRST before auto-reply or subscription checks
    const dedup = await this.pool.query(
      `INSERT INTO bot_messages (user_id, session_id, remote_jid, wa_message_id, direction, content)
       VALUES ($1, $2, $3, $4, 'inbound', $5)
       ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING
       RETURNING id`,
      [params.userId, params.sessionId, canonicalRemoteJid, params.messageId, latestInboundText]
    );
    if (dedup.rowCount === 0) return;

    publishWorkerEvent({
      type: 'message.inbound',
      userId: params.userId,
      sessionId: params.sessionId,
      payload: {
        remoteJid: canonicalRemoteJid,
        senderJid: canonicalSenderJid,
        senderName: senderIdentity.displayName,
        waMessageId: params.messageId,
        preview: latestInboundText.slice(0, 140),
      },
    });

    void this.pool
      .query(`UPDATE bot_connections SET last_activity_at = NOW(), updated_at = NOW() WHERE session_id = $1`, [
        params.sessionId,
      ])
      .catch(() => {});

    const [globalFlags, userSettings, cfgQuickRes, behaviorQuick] = await Promise.all([
      getGlobalFeatureFlags(this.pool).catch(() => null),
      getUserBotSettings(this.pool, params.userId).catch(() => null),
      this.pool
        .query<{
          auto_reply_enabled: boolean;
          emergency_stop: boolean;
          command_prefix: string | null;
          enable_group_replies: boolean | null;
          signature: string | null;
        }>(
          `SELECT auto_reply_enabled, emergency_stop, command_prefix, enable_group_replies, signature
           FROM bot_personalities WHERE user_id = $1 LIMIT 1`,
          [params.userId]
        )
        .catch(() => ({
          rows: [] as Array<{
            auto_reply_enabled: boolean;
            emergency_stop: boolean;
            command_prefix: string | null;
            enable_group_replies: boolean | null;
            signature: string | null;
          }>,
        })),
      getBehaviorConfig(this.pool),
    ]);
    if (globalFlags?.maintenanceMode && !isOwner) {
      return;
    }

    // Enforce anti-link / anti-spam moderation inside groups before AI replies
    if (isGroup && !isOwner && aiPromptText && globalFlags?.groupManagementEnabled !== false) {
      const moderated = await checkGroupAntiLinkAndSpam(this.pool, {
        sock: params.sock,
        userId: params.userId,
        sessionId: params.sessionId,
        remoteJid: canonicalRemoteJid,
        senderJid: canonicalSenderJid,
        text: aiPromptText,
        rawMessage: params.rawMessage,
      }).catch(() => false);
      if (moderated) return;
    }

    const voInfo = unwrapViewOnceInner(params.rawMessage);
    if (
      voInfo.isViewOnce &&
      voInfo.mediaType &&
      !isOwner &&
      globalFlags?.viewOnceSaverEnabled !== false &&
      userSettings?.viewOnceEnabled !== false
    ) {
      void captureViewOnceMessage(this.pool, {
        sock: params.sock,
        userId: params.userId,
        sessionId: params.sessionId,
        rawMessage: params.rawMessage,
        chatJid: canonicalRemoteJid,
        senderJid: canonicalSenderJid,
        senderName: senderIdentity.displayName,
        autoForwardToOwner: userSettings?.viewOnceAutoSave !== false,
        onBotSent: (sentMsg) => {
          const id = sentMsg?.key?.id;
          if (id) this.rememberBotSentId(params.sessionId, id);
          if (sentMsg) this.rememberRecentMessage(params.sessionId, sentMsg);
        },
      }).catch(() => {});
    }

    const userPrefix = userSettings?.commandPrefix || '.';
    const cmdTokens = extractCommandTokens(aiPromptText, userPrefix);

    // Route modular platform commands (.menu, .mode, .pair, .status, .vv, .settings, .calc, .weather, .tr, .sticker, .group, .schedule, etc.)
    if (aiPromptText) {
      const msgTsMs = params.rawMessage.messageTimestamp ? Number(params.rawMessage.messageTimestamp) * 1000 : undefined;
      const cmdOut = await routePlatformCommand(this.pool, {
        sock: params.sock,
        userId: params.userId,
        sessionId: params.sessionId,
        chatJid: canonicalRemoteJid,
        senderJid: canonicalSenderJid,
        isOwner,
        text: aiPromptText,
        rawMessage: params.rawMessage,
        messageTimestampMs: Number.isFinite(msgTsMs) ? msgTsMs : undefined,
        onBotSent: (sentMsg) => {
          const id = sentMsg?.key?.id;
          if (id) this.rememberBotSentId(params.sessionId, id);
          if (sentMsg) this.rememberRecentMessage(params.sessionId, sentMsg);
        },
        onPairPhone: (phoneInput) =>
          this.pairPhoneFromWhatsApp({
            requesterUserId: params.userId,
            isOwner,
            sock: params.sock,
            chatJid: canonicalRemoteJid,
            sessionId: params.sessionId,
            phoneInput,
          }),
      }).catch(() => ({ handled: false as const }));
      if (cmdOut.handled) {
        if (cmdOut.reply) {
          const sendOpts = isGroup ? { quoted: params.rawMessage } : undefined;
          const sent = await params.sock.sendMessage(canonicalRemoteJid, { text: cmdOut.reply }, sendOpts).catch(() => undefined);
          const outId = sent?.key?.id || `cmd_${Date.now()}`;
          this.rememberBotSentId(params.sessionId, outId);
          if (sent) this.rememberRecentMessage(params.sessionId, sent);
          await this.pool
            .query(
              `INSERT INTO bot_messages (user_id, session_id, remote_jid, wa_message_id, direction, content)
               VALUES ($1, $2, $3, $4, 'outbound', $5)
               ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING`,
              [params.userId, params.sessionId, canonicalRemoteJid, outId, cmdOut.reply]
            )
            .catch(() => {});
        }
        return;
      }
    }

    if (!aiPromptText) {
      if (isGroup) return;
      if (voInfo.isViewOnce && userSettings?.viewOnceEnabled !== false) {
        return;
      }
      if (globalFlags?.autoReplyEnabled === false || globalFlags?.aiRepliesEnabled === false) {
        return;
      }
      const cfgRes = await this.pool.query<{ auto_reply_enabled: boolean; emergency_stop: boolean }>(
        `SELECT auto_reply_enabled, emergency_stop FROM bot_personalities WHERE user_id = $1 LIMIT 1`,
        [params.userId]
      );
      const cfg = cfgRes.rows[0];
      if ((cfg && (!cfg.auto_reply_enabled || cfg.emergency_stop)) || (userSettings && !userSettings.autoReplyEnabled)) {
        return;
      }

      // Stay quiet on uncaptioned stickers so casual chats feel natural
      if (params.extracted.kind === 'media' && params.extracted.mediaKind === 'sticker') {
        return;
      }

      const label =
        params.extracted.kind === 'media'
          ? params.extracted.mediaKind === 'audio'
            ? 'voice note'
            : params.extracted.mediaKind
          : 'media';
      const note = blockedNonTextKind
        ? `Text-only mode is active — I can only answer plain text messages right now (no photos, voice notes, videos, or files). Please type your message as text!`
        : `Thanks for sending that ${label}. Please add a short caption or type your question so I can assist right away.`;
      try {
        const sent = await params.sock.sendMessage(canonicalRemoteJid, { text: note });
        const outId = sent?.key?.id || `out_${Date.now()}`;
        this.rememberBotSentId(params.sessionId, outId);
        if (sent) this.rememberRecentMessage(params.sessionId, sent);
        await this.pool.query(
          `INSERT INTO bot_messages (user_id, session_id, remote_jid, wa_message_id, direction, content)
           VALUES ($1, $2, $3, $4, 'outbound', $5)
           ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING`,
          [params.userId, params.sessionId, canonicalRemoteJid, outId, note]
        );
      } catch (err) {
        await this.queueFailedOutboundMessage({
          userId: params.userId,
          sessionId: params.sessionId,
          remoteJid: canonicalRemoteJid,
          content: note,
          errorMessage: err instanceof Error ? err.message : 'Send failed',
        });
      }
      return;
    }

    const quotedImgProbe = !strictTextOnly && !rawImageBuffer ? await this.extractQuotedImageBuffer(params.sock, params.sessionId, params.rawMessage) : null;
    const editSourceBuffer = rawImageBuffer ?? quotedImgProbe?.buffer;
    const editSourceMime = rawImageMimeType ?? quotedImgProbe?.mimeType;
    const cfgQuick = cfgQuickRes.rows[0] ?? {
      auto_reply_enabled: true,
      emergency_stop: false,
      command_prefix: '.',
      enable_group_replies: false,
      signature: null,
    };
    const cmdPrefix = cmdTokens.usedPrefix || userSettings?.commandPrefix || cfgQuick?.command_prefix || '.';

    if (
      globalFlags?.schedulingEnabled !== false &&
      behaviorQuick.remindersEnabled &&
      cfgQuick.auto_reply_enabled &&
      !cfgQuick.emergency_stop &&
      (!isGroup || cfgQuick.enable_group_replies)
    ) {
      const remCmd = parseReminderCommand(aiPromptText, cmdPrefix);
      if (remCmd.matched) {
        const sendOpts = isGroup ? { quoted: params.rawMessage } : undefined;
        let remText: string;
        if (!remCmd.ok) {
          remText = remCmd.error;
        } else {
          await createReminder(this.pool, {
            userId: params.userId,
            sessionId: params.sessionId,
            remoteJid: canonicalRemoteJid,
            reminderText: remCmd.reminderText,
            triggerAt: remCmd.triggerAt,
          });
          remText = `⏰ Got it! I'll remind you *${remCmd.humanWhen}* (${remCmd.triggerAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} UTC): "${remCmd.reminderText}"`;
        }
        const sent = await params.sock.sendMessage(canonicalRemoteJid, { text: remText }, sendOpts).catch(() => undefined);
        const outId = sent?.key?.id || `rem_ack_${Date.now()}`;
        this.rememberBotSentId(params.sessionId, outId);
        if (sent) this.rememberRecentMessage(params.sessionId, sent);
        await this.pool
          .query(
            `INSERT INTO bot_messages (user_id, session_id, remote_jid, wa_message_id, direction, content)
             VALUES ($1, $2, $3, $4, 'outbound', $5)
             ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING`,
            [params.userId, params.sessionId, canonicalRemoteJid, outId, remText]
          )
          .catch(() => {});
        return;
      }
    }

    const imgIntent = detectImageIntent(aiPromptText, cmdPrefix, Boolean(editSourceBuffer));

    if (
      imgIntent &&
      globalFlags?.mediaToolsEnabled !== false &&
      cfgQuick &&
      cfgQuick.auto_reply_enabled &&
      !cfgQuick.emergency_stop &&
      (!isGroup || cfgQuick.enable_group_replies)
    ) {
      const sendOpts = isGroup ? { quoted: params.rawMessage } : undefined;
      if (strictTextOnly) {
        const hint = "Text-only mode is active right now — image generation and photo editing are disabled to conserve credits. Send a text question instead!";
        const sent = await params.sock.sendMessage(canonicalRemoteJid, { text: hint }, sendOpts).catch(() => undefined);
        const outId = sent?.key?.id || `out_${Date.now()}`;
        this.rememberBotSentId(params.sessionId, outId);
        if (sent) this.rememberRecentMessage(params.sessionId, sent);
        return;
      }
      if (imgIntent.mode === 'edit' && !editSourceBuffer) {
        const hint = `Please attach an image or reply to an image with *${cmdPrefix}edit <what you want changed>*.`;
        const sent = await params.sock.sendMessage(canonicalRemoteJid, { text: hint }, sendOpts).catch(() => undefined);
        const outId = sent?.key?.id || `out_${Date.now()}`;
        this.rememberBotSentId(params.sessionId, outId);
        if (sent) this.rememberRecentMessage(params.sessionId, sent);
        return;
      }
      if (imgIntent.mode === 'edit' && !imgIntent.prompt) {
        const hint = `Tell me what to change on the image, for example: *${cmdPrefix}edit make the background a clean studio white*.`;
        const sent = await params.sock.sendMessage(canonicalRemoteJid, { text: hint }, sendOpts).catch(() => undefined);
        const outId = sent?.key?.id || `out_${Date.now()}`;
        this.rememberBotSentId(params.sessionId, outId);
        if (sent) this.rememberRecentMessage(params.sessionId, sent);
        return;
      }

      if (!isGroup) {
        await params.sock.sendPresenceUpdate('composing', canonicalRemoteJid).catch(() => {});
      }
      try {
        const imgResult = await generateOrEditImageBuffer(this.pool, {
          prompt: imgIntent.prompt,
          sourceImageBuffer: imgIntent.mode === 'edit' ? editSourceBuffer : undefined,
          sourceMimeType: editSourceMime,
        });
        if (imgResult.ok) {
          const cap = imgResult.caption
            ? cfgQuick.signature
              ? `${imgResult.caption}\n\n${cfgQuick.signature}`
              : imgResult.caption
            : undefined;
          const sent = await params.sock.sendMessage(
            canonicalRemoteJid,
            { image: imgResult.buffer, mimetype: imgResult.mimeType, ...(cap ? { caption: cap } : {}) },
            sendOpts
          );
          if (sent) this.rememberRecentMessage(params.sessionId, sent);
          const outId = sent?.key?.id || `img_${Date.now()}`;
          this.rememberBotSentId(params.sessionId, outId);
          await this.pool
            .query(
              `INSERT INTO bot_messages (user_id, session_id, remote_jid, wa_message_id, direction, content)
               VALUES ($1, $2, $3, $4, 'outbound', $5)
               ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING`,
              [
                params.userId,
                params.sessionId,
                canonicalRemoteJid,
                outId,
                `[${imgIntent.mode === 'edit' ? 'Edited' : 'Generated'} Image via ${imgResult.provider}]: ${imgIntent.prompt.slice(0, 120)}`,
              ]
            )
            .catch(() => {});
          return;
        }
        if (imgIntent.mode === 'edit' && editSourceBuffer) {
          const visionPrompt = `The user asked to edit the attached photo ("${imgIntent.prompt}"), but image rendering isn't available on the free model tier right now. Look closely at their photo and respond warmly in character—acknowledge what's in the image, answer helpfully, and briefly mention photo editing isn't unlocked right now without mentioning API keys or credits.`;
          const fallbackReply = await generateClientAiReply(this.pool, {
            userId: params.userId,
            sessionId: params.sessionId,
            remoteJid: canonicalRemoteJid,
            messageId: `${params.messageId}_edit_fb`,
            text: visionPrompt,
            alreadyPersisted: true,
            isBotMentioned: params.isBotMentioned,
            mediaModality: 'image',
            mediaParts: [
              {
                type: 'image_url',
                image_url: {
                  url: `data:${editSourceMime || 'image/jpeg'};base64,${editSourceBuffer.toString('base64')}`,
                },
              },
            ],
            ownerStatus: this.getOwnerPresenceContext(params.sessionId, canonicalRemoteJid),
          }).catch(() => null);
          const errReply = fallbackReply?.trim() || "I can see the photo clearly, though image editing isn't active right now—tell me what you'd like help with around it!";
          const sent = await params.sock.sendMessage(canonicalRemoteJid, { text: errReply }, sendOpts).catch(() => undefined);
          const outId = sent?.key?.id || `out_${Date.now()}`;
          this.rememberBotSentId(params.sessionId, outId);
          if (sent) this.rememberRecentMessage(params.sessionId, sent);
          return;
        }
        const errReply = "Image generation isn't unlocked on the current free AI tier yet—drop your idea in chat and I can still brainstorm, describe, or craft prompts with you!";
        const sent = await params.sock.sendMessage(canonicalRemoteJid, { text: errReply }, sendOpts).catch(() => undefined);
        const outId = sent?.key?.id || `out_${Date.now()}`;
        this.rememberBotSentId(params.sessionId, outId);
        if (sent) this.rememberRecentMessage(params.sessionId, sent);
        return;
      } finally {
        if (!isGroup) {
          await params.sock.sendPresenceUpdate('paused', canonicalRemoteJid).catch(() => {});
        }
      }
    }

    const alternateJids = Array.from(
      new Set([params.remoteJid, chatIdentity.lidJid, chatIdentity.phoneJid, params.rawMessage.key.remoteJid].filter((v): v is string => Boolean(v)))
    );

    // Per-text rate limiting & natural stop-texting guard (saves credits & prevents endless loops)
    const paceCfg = await getAiPaceConfig(this.pool).catch(() => undefined);
    const paceDecision = evaluateAiPaceGuard({
      chatKey: `${params.sessionId}::${canonicalRemoteJid}`,
      text: aiPromptText,
      config: paceCfg,
      recordIfAllowed: false,
    });
    if (!paceDecision.allow) {
      recordWorkerActivity({
        category: 'whatsapp',
        summary: `Auto-reply paused (${paceDecision.reason || 'paced'})`,
        detail: canonicalRemoteJid,
        ok: true,
      });
      return;
    }

    const preTypingStarted = Boolean(
      !isGroup &&
        behaviorQuick.humanTypingSimulation &&
        cfgQuick.auto_reply_enabled &&
        !cfgQuick.emergency_stop &&
        globalFlags?.aiRepliesEnabled !== false &&
        globalFlags?.autoReplyEnabled !== false
    );
    if (preTypingStarted) {
      void params.sock.sendPresenceUpdate('composing', canonicalRemoteJid).catch(() => {});
    }

    const eligibility = await checkAiReplyEligibility(this.pool, {
      userId: params.userId,
      sessionId: params.sessionId,
      remoteJid: canonicalRemoteJid,
      text: aiPromptText,
      isBotMentioned: params.isBotMentioned,
      quotedParticipant: params.extracted.quotedContext?.participant,
      hasMedia: Boolean(mediaParts?.length || audioParts?.length || videoParts?.length || fallbackImageParts?.length || documentContext),
      alternateJids,
    });
    if (!eligibility.eligible) {
      if (preTypingStarted) {
        await params.sock.sendPresenceUpdate('paused', canonicalRemoteJid).catch(() => {});
      }
      recordWorkerActivity({
        category: 'whatsapp',
        summary: `Reply skipped (${params.sessionId.slice(0, 12)})`,
        detail: eligibility.reason || 'Ineligible for AI reply',
        ok: true,
      });
      return;
    }

    const simulateHuman = eligibility.behaviorCfg.humanTypingSimulation;
    const liveTyping = !isGroup && eligibility.behaviorCfg.liveTypingStream;
    const showComposing = simulateHuman || liveTyping;

    if (showComposing && !preTypingStarted) {
      void params.sock.sendPresenceUpdate('composing', canonicalRemoteJid).catch(() => {});
    }

    let typingHeartbeat: NodeJS.Timeout | null = null;
    if (showComposing) {
      typingHeartbeat = setInterval(() => {
        if (this.sockets.get(params.sessionId) === params.sock && !this.manualDisconnects.has(params.sessionId)) {
          void params.sock.sendPresenceUpdate('composing', canonicalRemoteJid).catch(() => {});
        }
      }, 4_000);
      typingHeartbeat.unref();
    }

    let reply: string | null = null;
    this.inFlightAiReplies += 1;
    this.lastInboundWorkAt = Date.now();
    try {
      reply = await generateClientAiReply(this.pool, {
        userId: params.userId,
        sessionId: params.sessionId,
        remoteJid: canonicalRemoteJid,
        messageId: params.messageId,
        text: aiPromptText,
        alreadyPersisted: true,
        isBotMentioned: params.isBotMentioned,
        quotedContext: params.extracted.quotedContext,
        mediaModality,
        mediaParts,
        audioParts,
        videoParts,
        fallbackImageParts,
        documentContext,
        alternateJids,
        ownerStatus: this.getOwnerPresenceContext(params.sessionId, canonicalRemoteJid),
      });
    } catch (err) {
      if (typingHeartbeat) {
        clearInterval(typingHeartbeat);
        typingHeartbeat = null;
      }
      if (showComposing || preTypingStarted) {
        await params.sock.sendPresenceUpdate('paused', canonicalRemoteJid).catch(() => {});
      }
      throw err;
    } finally {
      this.inFlightAiReplies = Math.max(0, this.inFlightAiReplies - 1);
      this.lastInboundWorkAt = Date.now();
    }

    const trimmed = reply?.trim();
    if (!trimmed) {
      if (typingHeartbeat) {
        clearInterval(typingHeartbeat);
        typingHeartbeat = null;
      }
      if (showComposing || preTypingStarted) {
        await params.sock.sendPresenceUpdate('paused', canonicalRemoteJid).catch(() => {});
      }
      return;
    }

    const sendOpts = isGroup ? { quoted: params.rawMessage } : undefined;
    const sendWithJidFallback = async (
      payload: { text: string } | { audio: Buffer; mimetype: string; ptt: boolean }
    ): Promise<{ sent: WAMessage | undefined; targetJid: string }> => {
      try {
        const sent = await params.sock.sendMessage(canonicalRemoteJid, payload, sendOpts);
        return { sent, targetJid: canonicalRemoteJid };
      } catch (primaryErr) {
        if (params.remoteJid && params.remoteJid !== canonicalRemoteJid) {
          const sent = await params.sock.sendMessage(params.remoteJid, payload, sendOpts);
          return { sent, targetJid: params.remoteJid };
        }
        throw primaryErr;
      }
    };

    try {
      const wantsVoiceReply =
        params.extracted.kind === 'media' && params.extracted.mediaKind === 'audio' && /\b(voice|audio reply|speak)\b/i.test(aiPromptText);

      // Composing indicator is already active while AI generates; deliver immediately without extra delay
      if (showComposing) {
        void params.sock.sendPresenceUpdate('composing', canonicalRemoteJid).catch(() => {});
      }

      let sentVoiceOk = false;
      if (wantsVoiceReply) {
        const ttsBuf = await synthesizeSpeechBuffer(this.pool, trimmed);
        const audioMeta = ttsBuf ? isValidAudioBuffer(ttsBuf) : { valid: false, format: 'unknown' as const };
        if (ttsBuf && audioMeta.valid) {
          const mime =
            audioMeta.format === 'ogg'
              ? 'audio/ogg; codecs=opus'
              : audioMeta.format === 'mp3'
                ? 'audio/mpeg'
                : audioMeta.format === 'flac'
                  ? 'audio/flac'
                  : 'audio/wav';
          const { sent: ttsSent } = await sendWithJidFallback({
            audio: ttsBuf,
            mimetype: mime,
            ptt: audioMeta.format === 'ogg',
          }).catch(() => ({ sent: undefined, targetJid: canonicalRemoteJid }));
          if (ttsSent?.key?.id) {
            sentVoiceOk = true;
            this.rememberBotSentId(params.sessionId, ttsSent.key.id);
          }
        }
      }

      if (liveTyping && !sentVoiceOk) {
        const chunks = buildProgressiveTextChunks(trimmed);
        const firstChunk = chunks[0] || trimmed;
        const { sent: initialSent, targetJid } = await sendWithJidFallback({ text: firstChunk });
        if (initialSent) this.rememberRecentMessage(params.sessionId, initialSent);
        let finalOutId = initialSent?.key?.id || `out_${Date.now()}_0`;
        this.rememberBotSentId(params.sessionId, finalOutId);

        if (chunks.length > 1 && initialSent?.key?.id) {
          const editKey = initialSent.key;
          let streamBroken = false;
          for (let k = 1; k < chunks.length; k++) {
            void params.sock.sendPresenceUpdate('composing', targetJid).catch(() => {});
            await new Promise((r) => setTimeout(r, 45));
            try {
              await params.sock.sendMessage(targetJid, {
                text: chunks[k],
                edit: editKey,
              });
            } catch {
              streamBroken = true;
              break;
            }
          }
          if (streamBroken) {
            const { sent: fallbackSent } = await sendWithJidFallback({ text: trimmed });
            if (fallbackSent) this.rememberRecentMessage(params.sessionId, fallbackSent);
            finalOutId = fallbackSent?.key?.id || `out_${Date.now()}_fallback`;
            this.rememberBotSentId(params.sessionId, finalOutId);
          }
        }

        await this.pool.query(
          `INSERT INTO bot_messages (user_id, session_id, remote_jid, wa_message_id, direction, content)
           VALUES ($1, $2, $3, $4, 'outbound', $5)
           ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING`,
          [params.userId, params.sessionId, canonicalRemoteJid, finalOutId, trimmed]
        );
        publishWorkerEvent({
          type: 'message.outbound',
          userId: params.userId,
          sessionId: params.sessionId,
          payload: { remoteJid: canonicalRemoteJid, waMessageId: finalOutId, preview: trimmed.slice(0, 140) },
        });
      } else {
        const bubbles = simulateHuman && !sentVoiceOk ? this.splitNaturalReplyBubbles(trimmed) : [trimmed];
        for (let i = 0; i < bubbles.length; i++) {
          const bubbleText = bubbles[i];
          if (i > 0 && simulateHuman) {
            void params.sock.sendPresenceUpdate('composing', canonicalRemoteJid).catch(() => {});
            await new Promise((r) => setTimeout(r, 60));
          }
          const { sent } = await sendWithJidFallback({ text: bubbleText });
          if (sent) this.rememberRecentMessage(params.sessionId, sent);
          const outId = sent?.key?.id || `out_${Date.now()}_${i}`;
          this.rememberBotSentId(params.sessionId, outId);
          await this.pool.query(
            `INSERT INTO bot_messages (user_id, session_id, remote_jid, wa_message_id, direction, content)
             VALUES ($1, $2, $3, $4, 'outbound', $5)
             ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING`,
            [params.userId, params.sessionId, canonicalRemoteJid, outId, bubbleText]
          );
          publishWorkerEvent({
            type: 'message.outbound',
            userId: params.userId,
            sessionId: params.sessionId,
            payload: { remoteJid: canonicalRemoteJid, waMessageId: outId, preview: bubbleText.slice(0, 140) },
          });
        }
      }
      recordAiPaceReplySent(`${params.sessionId}::${canonicalRemoteJid}`);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Send failed';
      recordWorkerActivity({
        category: 'whatsapp',
        summary: `WhatsApp send failed (${params.sessionId.slice(0, 12)})`,
        detail: errMsg.slice(0, 180),
        ok: false,
      });
      await this.queueFailedOutboundMessage({
        userId: params.userId,
        sessionId: params.sessionId,
        remoteJid: canonicalRemoteJid,
        content: trimmed,
        errorMessage: errMsg,
      });
    } finally {
      if (typingHeartbeat) {
        clearInterval(typingHeartbeat);
        typingHeartbeat = null;
      }
      if (showComposing) {
        await params.sock.sendPresenceUpdate('paused', canonicalRemoteJid).catch(() => {});
      }
    }
  }

  private async ensureReadySocket(userId: string, sessionId: string): Promise<WASocket> {
    const owns = await this.verifyOwnership(userId, sessionId);
    if (!owns) {
      throw new Error('Forbidden: WhatsApp session ownership check failed');
    }
    const active = await this.isUserActive(userId);
    if (!active) {
      throw new Error('Forbidden: User account is not active');
    }

    let sock = this.sockets.get(sessionId);
    if (!sock || !this.isAuthenticatedSocket(sessionId)) {
      const connRes = await this.pool.query<{
        encrypted_creds: string | null;
        status: string;
        connection_method: string | null;
        phone_number: string | null;
      }>(
        `SELECT encrypted_creds, status, connection_method, phone_number
         FROM bot_connections WHERE session_id = $1 LIMIT 1`,
        [sessionId]
      );
      const conn = connRes.rows[0];
      if (!conn || !inspectEncryptedCredsStatus(conn.encrypted_creds).registered || conn.status === 'disconnected') {
        throw new Error('WhatsApp session is not paired or is disconnected. Pair WhatsApp first.');
      }

      await this.startSession({
        userId,
        sessionId,
        method: conn.connection_method === 'qr' ? 'qr' : 'pairing_code',
        phoneNumber: conn.phone_number ?? undefined,
        freshAuth: false,
        waitForCodeMs: 0,
      });

      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        if (this.isAuthenticatedSocket(sessionId)) {
          sock = this.sockets.get(sessionId);
          break;
        }
        await new Promise((r) => setTimeout(r, 250));
      }
    }

    if (!sock || !this.isAuthenticatedSocket(sessionId)) {
      throw new Error('WhatsApp session is still reconnecting. Please try again in a few seconds.');
    }
    return sock;
  }

  private async touchActivity(sessionId: string) {
    await this.pool
      .query(`UPDATE bot_connections SET last_activity_at = NOW(), updated_at = NOW() WHERE session_id = $1`, [
        sessionId,
      ])
      .catch(() => {});
  }

  async pairPhoneFromWhatsApp(params: {
    requesterUserId: string;
    isOwner: boolean;
    sock: WASocket;
    chatJid: string;
    sessionId: string;
    phoneInput: string;
  }): Promise<{ ok: boolean; code?: string; phone?: string; targetName?: string; error?: string }> {
    if (!params.isOwner) {
      return { ok: false, error: 'Only the bot owner can request a WhatsApp pairing code.' };
    }
    const flags = await getGlobalFeatureFlags(this.pool).catch(() => null);
    if (flags && !flags.pairingCodeEnabled) {
      return { ok: false, error: '8-digit pairing code linking is currently switched OFF by administrator.' };
    }

    const intlDigits = normalizeWhatsAppPhone(params.phoneInput);
    if (!intlDigits || intlDigits.length < 8 || intlDigits.length > 15) {
      return { ok: false, error: 'Provide a valid phone number with country code (e.g. 254712345678).' };
    }

    const rawDigits = params.phoneInput.replace(/\D/g, '');
    const candidateSet = new Set([rawDigits, intlDigits]);
    if (intlDigits.startsWith('254') && intlDigits.length === 12) {
      candidateSet.add(`0${intlDigits.slice(3)}`);
    }
    const candidates = [...candidateSet].filter(Boolean);

    const reqUserRes = await this.pool
      .query<{ id: string; role: string; status: string; phone: string | null; name: string | null }>(
        `SELECT id::text AS id, role, status, phone, name FROM users WHERE id = $1 LIMIT 1`,
        [params.requesterUserId]
      )
      .catch(() => ({ rows: [] as Array<{ id: string; role: string; status: string; phone: string | null; name: string | null }> }));
    const requester = reqUserRes.rows[0];
    const isAdminUser = requester?.role === 'admin' && requester?.status === 'active';

    let targetUserId = params.requesterUserId;
    let targetName = requester?.name || undefined;

    if (isAdminUser) {
      const targetRes = await this.pool.query<{ id: string; name: string | null }>(
        `SELECT id::text AS id, name
         FROM users
         WHERE status = 'active'
           AND regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g') = ANY($1::text[])
         ORDER BY created_at ASC
         LIMIT 2`,
        [candidates]
      );
      if (targetRes.rows.length > 1) {
        return { ok: false, error: 'Multiple accounts match that phone number. Pair it from the web console.' };
      }
      if (targetRes.rows.length === 1) {
        targetUserId = targetRes.rows[0].id;
        targetName = targetRes.rows[0].name || undefined;
      } else {
        // Admin pairing their own number or another account must belong to a registered user if different from requester's phone
        const reqPhoneNorm = requester?.phone ? normalizeWhatsAppPhone(requester.phone) : null;
        if (!reqPhoneNorm || reqPhoneNorm !== intlDigits) {
          return {
            ok: false,
            error: `No active registered account matches +${intlDigits}. Ask the user to register first.`,
          };
        }
      }
    } else {
      const reqPhoneNorm = requester?.phone ? normalizeWhatsAppPhone(requester.phone) : null;
      if (reqPhoneNorm && reqPhoneNorm !== intlDigits) {
        return {
          ok: false,
          error: 'You can only pair the WhatsApp number registered on your own account.',
        };
      }
    }

    const existingConnRes = await this.pool.query<{ session_id: string; status: string; encrypted_creds: string | null }>(
      `SELECT session_id, status, encrypted_creds FROM bot_connections WHERE user_id = $1 LIMIT 1`,
      [targetUserId]
    );
    let targetSessionId = existingConnRes.rows[0]?.session_id;
    const existingCreds = existingConnRes.rows[0]?.encrypted_creds;
    if (
      existingCreds &&
      inspectEncryptedCredsStatus(existingCreds).registered &&
      existingConnRes.rows[0]?.status === 'connected'
    ) {
      return {
        ok: false,
        error: `WhatsApp is already connected for +${intlDigits}. Disconnect it before generating a new pairing code.`,
      };
    }

    if (!targetSessionId) {
      targetSessionId = `wa_${crypto.randomBytes(6).toString('hex')}_${Date.now().toString(36)}`;
      await this.pool.query(
        `INSERT INTO bot_connections (user_id, session_id, phone_number, connection_method, status)
         VALUES ($1, $2, $3, 'pairing_code', 'disconnected')
         ON CONFLICT (user_id) DO NOTHING`,
        [targetUserId, targetSessionId, intlDigits]
      );
      const refetch = await this.pool.query<{ session_id: string }>(
        `SELECT session_id FROM bot_connections WHERE user_id = $1 LIMIT 1`,
        [targetUserId]
      );
      if (refetch.rows[0]?.session_id) targetSessionId = refetch.rows[0].session_id;
    }

    const progressCard = formatBoxCard({
      botName: 'ULTIMATE BOT',
      title: 'PAIR',
      rows: [
        ['Status', 'Generating code...'],
        ['Target', `+${intlDigits}`],
      ],
    });
    const sentProgress = await params.sock.sendMessage(params.chatJid, { text: progressCard }).catch(() => undefined);
    if (sentProgress?.key?.id) this.rememberBotSentId(params.sessionId, sentProgress.key.id);
    if (sentProgress) this.rememberRecentMessage(params.sessionId, sentProgress);

    try {
      const result = await this.startSession({
        userId: targetUserId,
        sessionId: targetSessionId,
        method: 'pairing_code',
        phoneNumber: intlDigits,
        freshAuth: true,
        waitForCodeMs: 18_000,
      });
      if (!result.pairingCode) {
        return {
          ok: false,
          phone: intlDigits,
          targetName,
          error: 'Timed out waiting for WhatsApp pairing code. Check worker logs or retry.',
        };
      }
      return {
        ok: true,
        code: result.pairingCode,
        phone: intlDigits,
        targetName,
      };
    } catch (err) {
      return {
        ok: false,
        phone: intlDigits,
        targetName,
        error: err instanceof Error ? err.message.slice(0, 140) : 'Pairing failed right now.',
      };
    }
  }

  async syncContactsForSession(params: {
    userId: string;
    sessionId: string;
  }): Promise<{ ok: true; groups: number; contactsSynced: number; mappedPairs: number }> {
    const sock = await this.ensureReadySocket(params.userId, params.sessionId);
    const res = await syncGroupDirectory(this.pool, {
      userId: params.userId,
      sessionId: params.sessionId,
      sock,
    });
    publishWorkerEvent({
      type: 'contact.updated',
      userId: params.userId,
      sessionId: params.sessionId,
      payload: { source: 'manual_sync', ...res },
    });
    return { ok: true, ...res };
  }

  async downloadStatusForUser(params: {
    userId: string;
    sessionId: string;
    statusId: string;
  }): Promise<{ ok: boolean; error?: string }> {
    const sock = await this.ensureReadySocket(params.userId, params.sessionId);
    const item = await getStatusItemById(this.pool, params.userId, params.statusId);
    if (!item) return { ok: false, error: 'Status item not found for this user.' };
    return deliverStatusToOwnerChat(this.pool, {
      sock,
      userId: params.userId,
      sessionId: params.sessionId,
      statusItem: item,
    });
  }

  async reactToStatusForUser(params: {
    userId: string;
    sessionId: string;
    statusId: string;
    emoji: string;
  }): Promise<{ ok: boolean; reaction?: unknown; error?: string }> {
    const sock = await this.ensureReadySocket(params.userId, params.sessionId);
    const item = await getStatusItemById(this.pool, params.userId, params.statusId);
    if (!item) return { ok: false, error: 'Status item not found for this user.' };
    return reactToStatusMessage(this.pool, {
      sock,
      userId: params.userId,
      sessionId: params.sessionId,
      statusItem: item,
      emoji: params.emoji,
      source: 'manual',
    });
  }

  async saveViewOnceForUser(params: {
    userId: string;
    sessionId: string;
    itemId: string;
  }): Promise<{ ok: boolean; error?: string }> {
    const sock = await this.ensureReadySocket(params.userId, params.sessionId);
    return saveViewOnceItemToOwner(this.pool, {
      sock,
      userId: params.userId,
      itemId: params.itemId,
      onBotSent: (sentMsg) => {
        const id = sentMsg?.key?.id;
        if (id) this.rememberBotSentId(params.sessionId, id);
        if (sentMsg) this.rememberRecentMessage(params.sessionId, sentMsg);
      },
    });
  }

  async sendTextMessage(params: {
    userId: string;
    sessionId: string;
    to: string;
    text: string;
    waMessageId?: string;
    quotedMessageId?: string;
    mentions?: string[];
    forwardFromJid?: string;
    forwardMessageId?: string;
  }): Promise<{ waMessageId: string; remoteJid: string }> {
    const sock = await this.ensureReadySocket(params.userId, params.sessionId);
    const resolved = await resolveOutboundTarget(this.pool, params.userId, params.to, sock);
    const remoteJid = resolved.targetJid;

    if (params.forwardMessageId) {
      const cached = this.getRecentMessage(params.sessionId, params.forwardMessageId);
      if (!cached) {
        throw new Error('Message to forward is no longer in worker memory cache.');
      }
      const forwarded = await sock.sendMessage(remoteJid, { forward: cached });
      if (forwarded) this.rememberRecentMessage(params.sessionId, forwarded);
      await this.touchActivity(params.sessionId);
      const outId = forwarded?.key?.id || `fwd_${Date.now()}`;
      const fwdPreview = extractPlainTextPreview(cached.message) || '[Forwarded message]';
      await this.pool.query(
        `INSERT INTO bot_messages (user_id, session_id, remote_jid, wa_message_id, direction, content)
         VALUES ($1, $2, $3, $4, 'outbound', $5)
         ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING`,
        [params.userId, params.sessionId, remoteJid, outId, fwdPreview]
      );
      return { waMessageId: outId, remoteJid };
    }

    const quotedMsg = params.quotedMessageId
      ? this.getRecentMessage(params.sessionId, params.quotedMessageId) ??
        ({
          key: { remoteJid, id: params.quotedMessageId, fromMe: false },
          message: { conversation: '' },
        } as WAMessage)
      : undefined;

    const mentions = Array.isArray(params.mentions)
      ? params.mentions.map((m) => normalizeRecipientJid(String(m))).filter(Boolean)
      : undefined;

    const sent = await sock.sendMessage(
      remoteJid,
      { text: params.text, ...(mentions?.length ? { mentions } : {}) },
      quotedMsg ? { quoted: quotedMsg } : undefined
    );
    this.messagesOutboundTotal += 1;
    this.lastOutboundAt = new Date().toISOString();
    if (sent) this.rememberRecentMessage(params.sessionId, sent);
    await this.touchActivity(params.sessionId);

    const resolvedWaId = sent?.key?.id || params.waMessageId || `out_${Date.now()}`;
    this.rememberBotSentId(params.sessionId, resolvedWaId);
    let updatedExisting = false;
    if (params.waMessageId && sent?.key?.id) {
      const upd = await this.pool.query(
        `UPDATE bot_messages
         SET wa_message_id = $1
         WHERE session_id = $2 AND wa_message_id = $3 AND direction = 'outbound'`,
        [sent.key.id, params.sessionId, params.waMessageId]
      );
      updatedExisting = (upd.rowCount ?? 0) > 0;
    }

    if (!updatedExisting) {
      await this.pool.query(
        `INSERT INTO bot_messages (user_id, session_id, remote_jid, wa_message_id, direction, content)
         VALUES ($1, $2, $3, $4, 'outbound', $5)
         ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING`,
        [params.userId, params.sessionId, remoteJid, resolvedWaId, params.text]
      );
    }

    return { waMessageId: resolvedWaId, remoteJid };
  }

  async sendReaction(params: {
    userId: string;
    sessionId: string;
    remoteJid: string;
    targetMessageId: string;
    emoji: string;
    fromMe?: boolean;
  }): Promise<{ ok: true; remoteJid: string; targetMessageId: string; emoji: string }> {
    const sock = await this.ensureReadySocket(params.userId, params.sessionId);
    const remoteJid = (await resolveOutboundTarget(this.pool, params.userId, params.remoteJid, sock)).targetJid;
    await sock.sendMessage(remoteJid, {
      react: {
        text: params.emoji,
        key: { remoteJid, id: params.targetMessageId, fromMe: Boolean(params.fromMe) },
      },
    });
    await this.touchActivity(params.sessionId);
    return { ok: true, remoteJid, targetMessageId: params.targetMessageId, emoji: params.emoji };
  }

  async editMessage(params: {
    userId: string;
    sessionId: string;
    remoteJid: string;
    targetMessageId: string;
    newText: string;
  }): Promise<{ ok: true; remoteJid: string; waMessageId: string }> {
    const sock = await this.ensureReadySocket(params.userId, params.sessionId);
    const remoteJid = (await resolveOutboundTarget(this.pool, params.userId, params.remoteJid, sock)).targetJid;
    const sent = await sock.sendMessage(remoteJid, {
      text: params.newText,
      edit: { remoteJid, id: params.targetMessageId, fromMe: true },
    });
    await this.pool
      .query(`UPDATE bot_messages SET content = $1 WHERE session_id = $2 AND wa_message_id = $3`, [
        params.newText,
        params.sessionId,
        params.targetMessageId,
      ])
      .catch(() => {});
    await this.touchActivity(params.sessionId);
    return { ok: true, remoteJid, waMessageId: sent?.key?.id || params.targetMessageId };
  }

  async deleteMessage(params: {
    userId: string;
    sessionId: string;
    remoteJid: string;
    targetMessageId: string;
    fromMe?: boolean;
  }): Promise<{ ok: true; remoteJid: string; targetMessageId: string }> {
    const sock = await this.ensureReadySocket(params.userId, params.sessionId);
    const remoteJid = (await resolveOutboundTarget(this.pool, params.userId, params.remoteJid, sock)).targetJid;
    await sock.sendMessage(remoteJid, {
      delete: { remoteJid, id: params.targetMessageId, fromMe: params.fromMe ?? true },
    });
    await this.touchActivity(params.sessionId);
    return { ok: true, remoteJid, targetMessageId: params.targetMessageId };
  }

  async pinMessage(params: {
    userId: string;
    sessionId: string;
    remoteJid: string;
    targetMessageId: string;
    pin: boolean;
    durationSec?: number;
    fromMe?: boolean;
  }): Promise<{ ok: true; remoteJid: string; pinned: boolean }> {
    const sock = await this.ensureReadySocket(params.userId, params.sessionId);
    const remoteJid = (await resolveOutboundTarget(this.pool, params.userId, params.remoteJid, sock)).targetJid;
    const key: WAMessageKey = {
      remoteJid,
      id: params.targetMessageId,
      fromMe: Boolean(params.fromMe),
    };
    const allowedDurations = [86400, 604800, 2592000] as const;
    const duration = allowedDurations.includes(params.durationSec as 86400 | 604800 | 2592000)
      ? (params.durationSec as 86400 | 604800 | 2592000)
      : 86400;
    await sock.sendMessage(remoteJid, {
      pin: key,
      type: params.pin ? proto.PinInChat.Type.PIN_FOR_ALL : proto.PinInChat.Type.UNPIN_FOR_ALL,
      time: duration,
    });
    await this.touchActivity(params.sessionId);
    return { ok: true, remoteJid, pinned: params.pin };
  }

  async setEphemeral(params: {
    userId: string;
    sessionId: string;
    remoteJid: string;
    expirationSec: number;
  }): Promise<{ ok: true; remoteJid: string; expirationSec: number }> {
    const sock = await this.ensureReadySocket(params.userId, params.sessionId);
    const remoteJid = (await resolveOutboundTarget(this.pool, params.userId, params.remoteJid, sock)).targetJid;
    await sock.sendMessage(remoteJid, {
      disappearingMessagesInChat: params.expirationSec > 0 ? params.expirationSec : false,
    });
    await this.touchActivity(params.sessionId);
    return { ok: true, remoteJid, expirationSec: params.expirationSec };
  }

  async markMessagesRead(params: {
    userId: string;
    sessionId: string;
    remoteJid: string;
    messageIds: string[];
  }): Promise<{ ok: true; remoteJid: string; count: number }> {
    const sock = await this.ensureReadySocket(params.userId, params.sessionId);
    const remoteJid = (await resolveOutboundTarget(this.pool, params.userId, params.remoteJid, sock)).targetJid;
    const keys = params.messageIds.filter(Boolean).map((id) => ({ remoteJid, id, fromMe: false }));
    if (keys.length > 0) {
      await sock.readMessages(keys);
    }
    await this.touchActivity(params.sessionId);
    return { ok: true, remoteJid, count: keys.length };
  }

  async sendPresence(params: {
    userId: string;
    sessionId: string;
    remoteJid: string;
    state: 'composing' | 'recording' | 'paused' | 'available';
  }): Promise<{ ok: true; remoteJid: string; state: string }> {
    const sock = await this.ensureReadySocket(params.userId, params.sessionId);
    const remoteJid = (await resolveOutboundTarget(this.pool, params.userId, params.remoteJid, sock)).targetJid;
    await sock.sendPresenceUpdate(params.state, remoteJid);
    return { ok: true, remoteJid, state: params.state };
  }

  async sendPoll(params: {
    userId: string;
    sessionId: string;
    remoteJid: string;
    name: string;
    values: string[];
    selectableCount?: number;
  }): Promise<{ ok: true; waMessageId: string; remoteJid: string }> {
    const sock = await this.ensureReadySocket(params.userId, params.sessionId);
    const remoteJid = (await resolveOutboundTarget(this.pool, params.userId, params.remoteJid, sock)).targetJid;
    const cleanValues = params.values.map((v) => String(v).trim()).filter(Boolean).slice(0, 12);
    if (!params.name.trim() || cleanValues.length < 2) {
      throw new Error('Poll name and at least 2 options are required');
    }
    const sent = await sock.sendMessage(remoteJid, {
      poll: {
        name: params.name.trim(),
        values: cleanValues,
        selectableCount: Math.max(1, Math.min(cleanValues.length, Number(params.selectableCount) || 1)),
      },
    });
    if (sent) this.rememberRecentMessage(params.sessionId, sent);
    const outId = sent?.key?.id || `poll_${Date.now()}`;
    await this.pool
      .query(
        `INSERT INTO bot_messages (user_id, session_id, remote_jid, wa_message_id, direction, content)
         VALUES ($1, $2, $3, $4, 'outbound', $5)
         ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING`,
        [params.userId, params.sessionId, remoteJid, outId, `[Poll] ${params.name}: ${cleanValues.join(' / ')}`]
      )
      .catch(() => {});
    await this.touchActivity(params.sessionId);
    return { ok: true, waMessageId: outId, remoteJid };
  }

  async sendMedia(params: {
    userId: string;
    sessionId: string;
    remoteJid: string;
    mediaType: 'image' | 'video' | 'audio' | 'document' | 'sticker';
    urlOrBase64: string;
    mimeType?: string;
    fileName?: string;
    caption?: string;
    ptt?: boolean;
  }): Promise<{ ok: true; waMessageId: string; remoteJid: string }> {
    const sock = await this.ensureReadySocket(params.userId, params.sessionId);
    const remoteJid = (await resolveOutboundTarget(this.pool, params.userId, params.remoteJid, sock)).targetJid;
    const { buffer, mimeType: detectedMime } = await resolveMediaPayload(params.urlOrBase64, 16 * 1024 * 1024);
    const mime = params.mimeType || detectedMime;

    let sent: WAMessage | undefined;
    if (params.mediaType === 'image') {
      sent = await sock.sendMessage(remoteJid, {
        image: buffer,
        caption: params.caption,
        mimetype: mime || 'image/jpeg',
      });
    } else if (params.mediaType === 'video') {
      sent = await sock.sendMessage(remoteJid, {
        video: buffer,
        caption: params.caption,
        mimetype: mime || 'video/mp4',
      });
    } else if (params.mediaType === 'audio') {
      sent = await sock.sendMessage(remoteJid, {
        audio: buffer,
        mimetype: mime || 'audio/ogg; codecs=opus',
        ptt: Boolean(params.ptt),
      });
    } else if (params.mediaType === 'sticker') {
      sent = await sock.sendMessage(remoteJid, {
        sticker: buffer,
      });
    } else {
      sent = await sock.sendMessage(remoteJid, {
        document: buffer,
        mimetype: mime || 'application/octet-stream',
        fileName: params.fileName || 'file',
        caption: params.caption,
      });
    }

    if (sent) this.rememberRecentMessage(params.sessionId, sent);
    const outId = sent?.key?.id || `media_${Date.now()}`;
    const label = `[Sent ${params.mediaType}${params.fileName ? `: ${params.fileName}` : ''}]${params.caption ? ` ${params.caption}` : ''}`;
    await this.pool
      .query(
        `INSERT INTO bot_messages (user_id, session_id, remote_jid, wa_message_id, direction, content)
         VALUES ($1, $2, $3, $4, 'outbound', $5)
         ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING`,
        [params.userId, params.sessionId, remoteJid, outId, label]
      )
      .catch(() => {});
    await this.touchActivity(params.sessionId);
    return { ok: true, waMessageId: outId, remoteJid };
  }

  async sendLocation(params: {
    userId: string;
    sessionId: string;
    remoteJid: string;
    latitude: number;
    longitude: number;
    name?: string;
    address?: string;
  }): Promise<{ ok: true; waMessageId: string; remoteJid: string }> {
    const sock = await this.ensureReadySocket(params.userId, params.sessionId);
    const remoteJid = (await resolveOutboundTarget(this.pool, params.userId, params.remoteJid, sock)).targetJid;
    const sent = await sock.sendMessage(remoteJid, {
      location: {
        degreesLatitude: params.latitude,
        degreesLongitude: params.longitude,
        name: params.name,
        address: params.address,
      },
    });
    if (sent) this.rememberRecentMessage(params.sessionId, sent);
    const outId = sent?.key?.id || `loc_${Date.now()}`;
    await this.pool
      .query(
        `INSERT INTO bot_messages (user_id, session_id, remote_jid, wa_message_id, direction, content)
         VALUES ($1, $2, $3, $4, 'outbound', $5)
         ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING`,
        [params.userId, params.sessionId, remoteJid, outId, `[Location] ${params.name || `${params.latitude}, ${params.longitude}`}`]
      )
      .catch(() => {});
    await this.touchActivity(params.sessionId);
    return { ok: true, waMessageId: outId, remoteJid };
  }

  async sendContact(params: {
    userId: string;
    sessionId: string;
    remoteJid: string;
    displayName: string;
    phone: string;
  }): Promise<{ ok: true; waMessageId: string; remoteJid: string }> {
    const sock = await this.ensureReadySocket(params.userId, params.sessionId);
    const remoteJid = (await resolveOutboundTarget(this.pool, params.userId, params.remoteJid, sock)).targetJid;
    const vcard = buildVCard(params.displayName, params.phone);
    const sent = await sock.sendMessage(remoteJid, {
      contacts: {
        displayName: params.displayName,
        contacts: [{ vcard }],
      },
    });
    if (sent) this.rememberRecentMessage(params.sessionId, sent);
    const outId = sent?.key?.id || `vcard_${Date.now()}`;
    await this.pool
      .query(
        `INSERT INTO bot_messages (user_id, session_id, remote_jid, wa_message_id, direction, content)
         VALUES ($1, $2, $3, $4, 'outbound', $5)
         ON CONFLICT (session_id, wa_message_id, direction) DO NOTHING`,
        [params.userId, params.sessionId, remoteJid, outId, `[Contact] ${params.displayName} (${params.phone})`]
      )
      .catch(() => {});
    await this.touchActivity(params.sessionId);
    return { ok: true, waMessageId: outId, remoteJid };
  }

  async publishStatus(params: {
    userId: string;
    sessionId: string;
    text?: string;
    imageBase64OrUrl?: string;
    caption?: string;
    backgroundColor?: string;
  }): Promise<{ ok: true; waMessageId: string; recipients: number }> {
    const sock = await this.ensureReadySocket(params.userId, params.sessionId);
    const contactsRes = await this.pool
      .query<{ remote_jid: string }>(
        `SELECT DISTINCT remote_jid
         FROM bot_messages
         WHERE user_id = $1 AND remote_jid LIKE '%@s.whatsapp.net'
         LIMIT 500`,
        [params.userId]
      )
      .catch(() => ({ rows: [] as Array<{ remote_jid: string }> }));
    const ownJid = sock.user?.id ? `${normalizeBareJid(sock.user.id)}@s.whatsapp.net` : null;
    const statusJidList = Array.from(
      new Set([...(ownJid ? [ownJid] : []), ...contactsRes.rows.map((r) => r.remote_jid)])
    );

    let sent: WAMessage | undefined;
    if (params.imageBase64OrUrl) {
      const { buffer, mimeType } = await resolveMediaPayload(params.imageBase64OrUrl, 16 * 1024 * 1024);
      sent = await sock.sendMessage(
        'status@broadcast',
        { image: buffer, caption: params.caption || params.text, mimetype: mimeType || 'image/jpeg' },
        { statusJidList } as Record<string, unknown>
      );
    } else if (params.text?.trim()) {
      sent = await sock.sendMessage(
        'status@broadcast',
        { text: params.text.trim() },
        {
          backgroundColor: params.backgroundColor || '#0b5c43',
          font: 1,
          statusJidList,
        } as Record<string, unknown>
      );
    } else {
      throw new Error('Either text or imageBase64OrUrl is required to publish a status');
    }

    await this.touchActivity(params.sessionId);
    return { ok: true, waMessageId: sent?.key?.id || `status_${Date.now()}`, recipients: statusJidList.length };
  }

  async getGroupMetadata(params: {
    userId: string;
    sessionId: string;
    groupJid: string;
  }): Promise<{
    ok: true;
    id: string;
    subject: string;
    desc: string;
    owner: string | null;
    participants: number;
    size: number;
  }> {
    const sock = await this.ensureReadySocket(params.userId, params.sessionId);
    const meta = await sock.groupMetadata(params.groupJid.trim());
    await this.saveGroupMetadataSnapshot(params.sessionId, meta.id, {
      subject: meta.subject,
      desc: meta.desc,
      size: meta.size ?? meta.participants.length,
    });
    return {
      ok: true,
      id: meta.id,
      subject: meta.subject,
      desc: meta.desc || '',
      owner: meta.owner || null,
      participants: meta.participants.length,
      size: meta.size ?? meta.participants.length,
    };
  }

  async dispatchAction(params: {
    userId: string;
    sessionId: string;
    remoteJid: string;
    action: string;
    payload: Record<string, unknown>;
  }): Promise<unknown> {
    const p = params.payload || {};
    const act = params.action.trim().toLowerCase();
    switch (act) {
      case 'react':
        return this.sendReaction({
          userId: params.userId,
          sessionId: params.sessionId,
          remoteJid: params.remoteJid,
          targetMessageId: String(p.targetMessageId || ''),
          emoji: String(p.emoji ?? ''),
          fromMe: Boolean(p.fromMe),
        });
      case 'edit':
        return this.editMessage({
          userId: params.userId,
          sessionId: params.sessionId,
          remoteJid: params.remoteJid,
          targetMessageId: String(p.targetMessageId || ''),
          newText: String(p.newText || ''),
        });
      case 'delete':
        return this.deleteMessage({
          userId: params.userId,
          sessionId: params.sessionId,
          remoteJid: params.remoteJid,
          targetMessageId: String(p.targetMessageId || ''),
          fromMe: p.fromMe === undefined ? true : Boolean(p.fromMe),
        });
      case 'pin':
      case 'unpin':
        return this.pinMessage({
          userId: params.userId,
          sessionId: params.sessionId,
          remoteJid: params.remoteJid,
          targetMessageId: String(p.targetMessageId || ''),
          pin: act === 'unpin' ? false : Boolean(p.pin ?? true),
          durationSec: p.durationSec ? Number(p.durationSec) : undefined,
          fromMe: Boolean(p.fromMe),
        });
      case 'ephemeral':
        return this.setEphemeral({
          userId: params.userId,
          sessionId: params.sessionId,
          remoteJid: params.remoteJid,
          expirationSec: Number(p.expirationSec) || 0,
        });
      case 'read':
        return this.markMessagesRead({
          userId: params.userId,
          sessionId: params.sessionId,
          remoteJid: params.remoteJid,
          messageIds: Array.isArray(p.messageIds) ? p.messageIds.map(String) : [],
        });
      case 'presence':
        return this.sendPresence({
          userId: params.userId,
          sessionId: params.sessionId,
          remoteJid: params.remoteJid,
          state: (['composing', 'recording', 'paused', 'available'].includes(String(p.state))
            ? String(p.state)
            : 'composing') as 'composing' | 'recording' | 'paused' | 'available',
        });
      case 'poll':
        return this.sendPoll({
          userId: params.userId,
          sessionId: params.sessionId,
          remoteJid: params.remoteJid,
          name: String(p.name || ''),
          values: Array.isArray(p.values) ? p.values.map(String) : [],
          selectableCount: p.selectableCount ? Number(p.selectableCount) : undefined,
        });
      case 'location':
        return this.sendLocation({
          userId: params.userId,
          sessionId: params.sessionId,
          remoteJid: params.remoteJid,
          latitude: Number(p.latitude),
          longitude: Number(p.longitude),
          name: typeof p.name === 'string' ? p.name : undefined,
          address: typeof p.address === 'string' ? p.address : undefined,
        });
      case 'contact':
        return this.sendContact({
          userId: params.userId,
          sessionId: params.sessionId,
          remoteJid: params.remoteJid,
          displayName: String(p.displayName || ''),
          phone: String(p.phone || ''),
        });
      default:
        throw new Error(`Unsupported WhatsApp action: ${params.action}`);
    }
  }

  async pauseSession(sessionId: string, userId?: string, reason?: string) {
    if (userId) {
      const owns = await this.verifyOwnership(userId, sessionId);
      if (!owns) {
        throw new Error('Forbidden: WhatsApp session ownership check failed');
      }
    }

    this.manualDisconnects.add(sessionId);
    this.desiredSessions.delete(sessionId);
    this.reconnectAttempts.delete(sessionId);
    this.badSessionStrikes.delete(sessionId);
    this.stopLocal(sessionId);

    await this.pool.query(
      `UPDATE bot_connections
       SET status = 'disconnected',
           qr_code = NULL,
           qr_expires_at = NULL,
           pairing_code = NULL,
           pairing_code_expires_at = NULL,
           last_error = $1,
           metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('manuallyPaused', true),
           updated_at = NOW()
       WHERE session_id = $2`,
      [reason?.trim() || 'Account suspended by administrator', sessionId]
    );
    const resolvedUserId =
      userId ||
      (
        await this.pool
          .query<{ user_id: string }>(`SELECT user_id::text AS user_id FROM bot_connections WHERE session_id = $1 LIMIT 1`, [sessionId])
          .catch(() => ({ rows: [] as Array<{ user_id: string }> }))
      ).rows[0]?.user_id;
    if (resolvedUserId) {
      publishWorkerEvent({
        type: 'connection.update',
        userId: resolvedUserId,
        sessionId,
        payload: { status: 'disconnected', reason: reason?.trim() || 'paused' },
      });
    }
  }

  async disconnectSession(sessionId: string, userId?: string) {
    if (userId) {
      const owns = await this.verifyOwnership(userId, sessionId);
      if (!owns) {
        throw new Error('Forbidden: WhatsApp session ownership check failed');
      }
    }

    this.manualDisconnects.add(sessionId);
    this.desiredSessions.delete(sessionId);
    this.clearSessionRuntimeState(sessionId);
    const sock = this.sockets.get(sessionId);
    this.stopLocal(sessionId);

    if (sock) {
      try {
        await Promise.race([sock.logout(), new Promise((resolve) => setTimeout(resolve, 4000))]);
      } catch {
        // ignore logout error if socket already closed
      }
    }
    const resolvedUserId =
      userId ||
      (
        await this.pool
          .query<{ user_id: string }>(`SELECT user_id::text AS user_id FROM bot_connections WHERE session_id = $1 LIMIT 1`, [sessionId])
          .catch(() => ({ rows: [] as Array<{ user_id: string }> }))
      ).rows[0]?.user_id;
    const { clearAll } = await useNeonAuthState(this.pool, sessionId);
    await clearAll();
    await this.pool
      .query(
        `UPDATE bot_connections
         SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('manuallyPaused', false, 'authAlert', null),
             updated_at = NOW()
         WHERE session_id = $1`,
        [sessionId]
      )
      .catch(() => {});
    if (resolvedUserId) {
      publishWorkerEvent({
        type: 'connection.update',
        userId: resolvedUserId,
        sessionId,
        payload: { status: 'disconnected', reason: 'manual_disconnect' },
      });
    }
  }

  async restoreActiveSessions() {
    if (this.shuttingDown || this.leasePaused) return;
    await this.resolveWaVersion().catch(() => {});
    const res = await this.pool.query<{
      user_id: string;
      session_id: string;
      phone_number: string | null;
      connection_method: 'pairing_code' | 'qr' | null;
      encrypted_creds: string | null;
    }>(ACTIVE_SESSIONS_QUERY);

    const rows = res.rows.filter((r) => inspectEncryptedCredsStatus(r.encrypted_creds).registered);
    recordWorkerActivity({
      category: 'whatsapp',
      summary: `Restoring ${rows.length} persistent WhatsApp session(s)`,
      detail: `Concurrency pool size: ${RESTORE_CONCURRENCY}`,
      ok: true,
    });
    if (rows.length === 0) return;

    let cursor = 0;
    const workerCount = Math.min(RESTORE_CONCURRENCY, rows.length);
    const workers = Array.from({ length: workerCount }, async (_, workerIdx) => {
      if (workerIdx > 0) {
        await new Promise((r) => setTimeout(r, workerIdx * 25));
      }
      while (!this.shuttingDown && !this.leasePaused) {
        const idx = cursor;
        cursor += 1;
        if (idx >= rows.length) break;
        const row = rows[idx];
        this.manualDisconnects.delete(row.session_id);
        const baseParams: Omit<SessionStartParams, 'freshAuth' | 'waitForCodeMs'> = {
          userId: row.user_id,
          sessionId: row.session_id,
          method: row.connection_method === 'qr' ? 'qr' : 'pairing_code',
          phoneNumber: row.phone_number ?? undefined,
        };
        this.desiredSessions.set(row.session_id, baseParams);
        try {
          await this.startSession({
            ...baseParams,
            freshAuth: false,
            waitForCodeMs: 0,
          });
        } catch (err) {
          logger.error({ err, sessionId: row.session_id }, 'Failed to restore WhatsApp session on boot; scheduling retry');
          this.scheduleReconnect(baseParams, 4000);
        }
      }
    });

    await Promise.allSettled(workers);
  }

  async pauseForLeaseYield() {
    this.leasePaused = true;
    for (const sessionId of [...this.desiredSessions.keys(), ...this.sockets.keys(), ...this.timers.keys()]) {
      this.stopLocal(sessionId);
    }
  }

  async resumeAfterLeaseAcquired(fencingToken?: number) {
    if (this.shuttingDown) return;
    const wasPaused = this.leasePaused;
    this.setLeadershipState(true, fencingToken);
    if (wasPaused) {
      await this.restoreActiveSessions();
    }
  }

  async shutdownAll() {
    this.shuttingDown = true;
    this.leasePaused = true;
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }

    const activeIds = Array.from(
      new Set([...this.desiredSessions.keys(), ...this.sockets.keys(), ...this.timers.keys()])
    );

    // Flush latest Signal keys & creds to PostgreSQL before terminating sockets so restarts stay seamlessly linked
    const flushJobs = Array.from(this.sessionFlushers.values()).map((fn) => fn().catch(() => {}));
    if (flushJobs.length > 0) {
      await Promise.race([
        Promise.allSettled(flushJobs),
        new Promise((resolve) => setTimeout(resolve, 4500)),
      ]);
    }

    // Mark previously connected sessions as 'reconnecting' (never 'disconnected' or logged out) on graceful redeploy
    const connectedIds = Array.from(this.authenticatedSessions);
    if (connectedIds.length > 0) {
      await this.pool
        .query(
          `UPDATE bot_connections
           SET status = 'reconnecting',
               last_error = NULL,
               updated_at = NOW()
           WHERE session_id = ANY($1::text[])
             AND COALESCE((metadata->>'manuallyPaused')::boolean, false) = false`,
          [connectedIds]
        )
        .catch(() => {});
    }

    for (const sessionId of activeIds) {
      this.manualDisconnects.add(sessionId);
      this.stopLocal(sessionId);
    }
    this.sessionFlushers.clear();
  }

  private clearSessionRuntimeState(sessionId: string) {
    this.fairScheduler.clearAccount(sessionId);
    this.reconnectAttempts.delete(sessionId);
    this.badSessionStrikes.delete(sessionId);
    this.recentMessages.delete(sessionId);
    this.recentBotSentIds.delete(sessionId);
    this.antiDeleteCache.delete(sessionId);
    this.lastOwnerSessionActivityAt.delete(sessionId);
    this.lastOwnerChatActivityAt.delete(sessionId);
    this.ownerPresenceState.delete(sessionId);
  }

  private stopLocal(sessionId: string) {
    this.fairScheduler.clearAccount(sessionId);
    const timer = this.timers.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(sessionId);
    }
    const contactTimer = this.autoContactTimers.get(sessionId);
    if (contactTimer) {
      clearTimeout(contactTimer);
      this.autoContactTimers.delete(sessionId);
    }
    this.autoContactQueue.delete(sessionId);
    this.lastOpenContactSyncAt.delete(sessionId);
    const batchPrefix = `${sessionId}::`;
    for (const [k, batch] of this.pendingTextBatches.entries()) {
      if (k.startsWith(batchPrefix)) {
        clearTimeout(batch.timer);
        this.pendingTextBatches.delete(k);
      }
    }
    this.authenticatedSessions.delete(sessionId);
    this.sessionFlushers.delete(sessionId);
    this.sessionStartedAt.delete(sessionId);
    this.lastPresencePing.delete(sessionId);
    this.lastPreKeyCheck.delete(sessionId);
    const existing = this.sockets.get(sessionId);
    if (existing) {
      this.sockets.delete(sessionId);
      try {
        const ev = existing.ev as unknown as { removeAllListeners?: (event?: string) => void };
        if (typeof ev?.removeAllListeners === 'function') {
          ev.removeAllListeners('connection.update');
          ev.removeAllListeners('creds.update');
          ev.removeAllListeners('messages.upsert');
          ev.removeAllListeners('messages.update');
          ev.removeAllListeners('contacts.upsert');
          ev.removeAllListeners('contacts.update');
          ev.removeAllListeners('call');
          ev.removeAllListeners();
        }
      } catch {
        // ignore listener cleanup errors
      }
      try {
        existing.end(undefined);
      } catch {
        // ignore
      }
      try {
        const ws = (existing as unknown as { ws?: { close?: () => void; removeAllListeners?: () => void } }).ws;
        if (typeof ws?.removeAllListeners === 'function') ws.removeAllListeners();
        if (typeof ws?.close === 'function') ws.close();
      } catch {
        // ignore
      }
    }
  }
}
