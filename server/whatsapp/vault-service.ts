import crypto from 'node:crypto';
import type { Pool } from 'pg';
import type { WAMessage, WASocket } from '@whiskeysockets/baileys';
import { downloadMediaMessage, jidNormalizedUser } from '@whiskeysockets/baileys';
import pino from 'pino';
import { resolveLogLevel } from '../lib/logger.js';
import { sanitizeShortText } from './behavior-store.js';
import { normalizePhoneJid } from './identity-resolver.js';
import { recordWorkerActivity } from './worker-activity.js';
import { publishWorkerEvent } from './ws-hub.js';

const logger = pino({ level: resolveLogLevel() });
const MAX_DB_MEDIA_BYTES = 380_000; // 380 KB DB base64 cache cap for 1,000-user ~200 MB budget (owner chat forward sends full buffer)

export interface ViewOnceItemRecord {
  id: string;
  userId: string;
  sessionId: string;
  waMessageId: string;
  chatJid: string;
  senderJid: string;
  senderName: string | null;
  mediaType: 'image' | 'video' | 'audio';
  caption: string | null;
  mimetype: string | null;
  fileLength: number | null;
  hasMedia: boolean;
  mediaDataUrl: string | null;
  forwardedToOwner: boolean;
  capturedAt: string;
}

export interface DeletedMessageRecord {
  id: string;
  userId: string;
  sessionId: string;
  waMessageId: string;
  chatJid: string;
  chatLabel: string | null;
  senderJid: string;
  senderName: string | null;
  mediaType: 'text' | 'image' | 'video' | 'audio' | 'sticker' | 'document' | 'other';
  textContent: string | null;
  mimetype: string | null;
  fileName: string | null;
  hasMedia: boolean;
  mediaDataUrl: string | null;
  deletedAt: string;
}

function buildDataUrl(b64: string | null, mime: string | null, fallbackMime: string): string | null {
  if (!b64) return null;
  const cleanMime = (mime || fallbackMime).split(';')[0].trim() || fallbackMime;
  return `data:${cleanMime};base64,${b64}`;
}

function mapViewOnceRow(r: Record<string, unknown>, includeMediaData = true): ViewOnceItemRecord {
  const mt = String(r.media_type || 'image');
  const mediaType: ViewOnceItemRecord['mediaType'] =
    mt === 'video' || mt === 'audio' ? mt : 'image';
  const b64 = includeMediaData && r.media_data_b64 ? String(r.media_data_b64) : null;
  const mimetype = r.mimetype ? String(r.mimetype) : null;
  const fallbackMime =
    mediaType === 'video' ? 'video/mp4' : mediaType === 'audio' ? 'audio/ogg' : 'image/jpeg';
  return {
    id: String(r.id),
    userId: String(r.user_id),
    sessionId: String(r.session_id),
    waMessageId: String(r.wa_message_id),
    chatJid: String(r.chat_jid),
    senderJid: String(r.sender_jid),
    senderName: r.sender_name ? String(r.sender_name) : null,
    mediaType,
    caption: r.caption ? String(r.caption) : null,
    mimetype,
    fileLength: r.file_length !== null && r.file_length !== undefined ? Number(r.file_length) : null,
    hasMedia: Boolean(r.has_media ?? r.media_data_b64),
    mediaDataUrl: buildDataUrl(b64, mimetype, fallbackMime),
    forwardedToOwner: Boolean(r.forwarded_to_owner),
    capturedAt: new Date(String(r.captured_at)).toISOString(),
  };
}

function mapDeletedRow(r: Record<string, unknown>, includeMediaData = true): DeletedMessageRecord {
  const mt = String(r.media_type || 'text');
  const mediaType: DeletedMessageRecord['mediaType'] =
    mt === 'image' || mt === 'video' || mt === 'audio' || mt === 'sticker' || mt === 'document' || mt === 'other'
      ? mt
      : 'text';
  const b64 = includeMediaData && r.media_data_b64 ? String(r.media_data_b64) : null;
  const mimetype = r.mimetype ? String(r.mimetype) : null;
  const fallbackMime =
    mediaType === 'video'
      ? 'video/mp4'
      : mediaType === 'audio'
        ? 'audio/ogg'
        : mediaType === 'sticker'
          ? 'image/webp'
          : mediaType === 'document'
            ? 'application/octet-stream'
            : 'image/jpeg';
  return {
    id: String(r.id),
    userId: String(r.user_id),
    sessionId: String(r.session_id),
    waMessageId: String(r.wa_message_id),
    chatJid: String(r.chat_jid),
    chatLabel: r.chat_label ? String(r.chat_label) : null,
    senderJid: String(r.sender_jid),
    senderName: r.sender_name ? String(r.sender_name) : null,
    mediaType,
    textContent: r.text_content ? String(r.text_content) : null,
    mimetype,
    fileName: r.file_name ? String(r.file_name) : null,
    hasMedia: Boolean(r.has_media ?? r.media_data_b64),
    mediaDataUrl: buildDataUrl(b64, mimetype, fallbackMime),
    deletedAt: new Date(String(r.deleted_at)).toISOString(),
  };
}

export function getOwnerSelfJidForSock(sock: WASocket): string | null {
  const raw = sock.user?.id;
  if (!raw) return null;
  const pn = normalizePhoneJid(raw);
  if (pn) return pn;
  try {
    return jidNormalizedUser(raw);
  } catch {
    return null;
  }
}

export function unwrapViewOnceInner(
  rawMessage: WAMessage
): {
  isViewOnce: boolean;
  mediaType: 'image' | 'video' | 'audio' | null;
  caption: string | null;
  mimetype: string | null;
  fileLength: number | null;
  normalizedForDownload: WAMessage;
} {
  let msg = rawMessage.message;
  let flagged = Boolean((rawMessage.key as { isViewOnce?: boolean } | undefined)?.isViewOnce);

  for (let i = 0; i < 6 && msg; i++) {
    if (msg.viewOnceMessage?.message) {
      flagged = true;
      msg = msg.viewOnceMessage.message;
    } else if (msg.viewOnceMessageV2?.message) {
      flagged = true;
      msg = msg.viewOnceMessageV2.message;
    } else if (msg.viewOnceMessageV2Extension?.message) {
      flagged = true;
      msg = msg.viewOnceMessageV2Extension.message;
    } else if (msg.ephemeralMessage?.message) {
      msg = msg.ephemeralMessage.message;
    } else {
      break;
    }
  }

  if (msg?.imageMessage) {
    if (msg.imageMessage.viewOnce) flagged = true;
    return {
      isViewOnce: flagged,
      mediaType: 'image',
      caption: msg.imageMessage.caption ? sanitizeShortText(msg.imageMessage.caption, 800) : null,
      mimetype: msg.imageMessage.mimetype || 'image/jpeg',
      fileLength: msg.imageMessage.fileLength ? Number(msg.imageMessage.fileLength) : null,
      normalizedForDownload: { ...rawMessage, message: msg },
    };
  }
  if (msg?.videoMessage) {
    if (msg.videoMessage.viewOnce) flagged = true;
    return {
      isViewOnce: flagged,
      mediaType: 'video',
      caption: msg.videoMessage.caption ? sanitizeShortText(msg.videoMessage.caption, 800) : null,
      mimetype: msg.videoMessage.mimetype || 'video/mp4',
      fileLength: msg.videoMessage.fileLength ? Number(msg.videoMessage.fileLength) : null,
      normalizedForDownload: { ...rawMessage, message: msg },
    };
  }
  if (msg?.audioMessage) {
    if (msg.audioMessage.viewOnce) flagged = true;
    return {
      isViewOnce: flagged,
      mediaType: 'audio',
      caption: null,
      mimetype: msg.audioMessage.mimetype || 'audio/ogg; codecs=opus',
      fileLength: msg.audioMessage.fileLength ? Number(msg.audioMessage.fileLength) : null,
      normalizedForDownload: { ...rawMessage, message: msg },
    };
  }

  return {
    isViewOnce: flagged,
    mediaType: null,
    caption: null,
    mimetype: null,
    fileLength: null,
    normalizedForDownload: rawMessage,
  };
}

export async function captureViewOnceMessage(
  pool: Pool,
  params: {
    sock: WASocket;
    userId: string;
    sessionId: string;
    rawMessage: WAMessage;
    chatJid: string;
    senderJid: string;
    senderName?: string | null;
    autoForwardToOwner: boolean;
    onBotSent?: (sent: WAMessage | undefined) => void;
  }
): Promise<{ ok: boolean; item?: ViewOnceItemRecord; buffer?: Buffer; error?: string }> {
  const waMessageId = params.rawMessage.key?.id?.trim();
  if (!waMessageId) return { ok: false, error: 'Missing WhatsApp message ID.' };

  const info = unwrapViewOnceInner(params.rawMessage);
  if (!info.isViewOnce || !info.mediaType) {
    return { ok: false, error: 'Message is not view-once media.' };
  }

  let mediaBuf: Buffer | undefined;
  try {
    const dl = await downloadMediaMessage(
      info.normalizedForDownload,
      'buffer',
      {},
      {
        logger: logger.child({ sessionId: params.sessionId }, { level: 'fatal' }),
        reuploadRequest: params.sock.updateMediaMessage,
      }
    );
    if (dl && dl.length > 0 && dl.length <= 16 * 1024 * 1024) {
      mediaBuf = dl;
    }
  } catch (err) {
    logger.warn(
      { err: err instanceof Error ? err.message : String(err), sessionId: params.sessionId, waMessageId },
      'Could not download view-once media'
    );
  }

  const dbB64 =
    mediaBuf && mediaBuf.length <= MAX_DB_MEDIA_BYTES ? mediaBuf.toString('base64') : null;
  const senderDisplay = sanitizeShortText(params.senderName || '', 120) || params.senderJid.split('@')[0];

  const id = crypto.randomUUID();
  const ins = await pool.query<Record<string, unknown>>(
    `INSERT INTO whatsapp_view_once_items (
       id, user_id, session_id, wa_message_id, chat_jid, sender_jid, sender_name,
       media_type, caption, mimetype, file_length, media_data_b64, forwarded_to_owner
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     ON CONFLICT (session_id, wa_message_id) DO UPDATE SET
       media_data_b64 = COALESCE(whatsapp_view_once_items.media_data_b64, EXCLUDED.media_data_b64)
     RETURNING *`,
    [
      id,
      params.userId,
      params.sessionId,
      waMessageId,
      params.chatJid,
      params.senderJid,
      senderDisplay,
      info.mediaType,
      info.caption,
      info.mimetype,
      mediaBuf ? mediaBuf.length : info.fileLength,
      dbB64,
      false,
    ]
  );

  const item = mapViewOnceRow(ins.rows[0], true);

  let forwarded = false;
  if (params.autoForwardToOwner && mediaBuf) {
    const ownerJid = getOwnerSelfJidForSock(params.sock);
    if (ownerJid) {
      const sentOk = await sendMediaBufferToChat({
        sock: params.sock,
        targetJid: ownerJid,
        mediaType: info.mediaType,
        buffer: mediaBuf,
        mimetype: info.mimetype,
        caption: `👁️‍🗨️ *View-Once Saved*\n• *From:* ${senderDisplay}\n• *Type:* ${info.mediaType.toUpperCase()}${info.caption ? `\n• *Caption:* ${info.caption}` : ''}`,
        onBotSent: params.onBotSent,
      });
      if (sentOk) {
        forwarded = true;
        await pool
          .query(`UPDATE whatsapp_view_once_items SET forwarded_to_owner = true WHERE id = $1`, [item.id])
          .catch(() => {});
        item.forwardedToOwner = true;
      }
    }
  }

  recordWorkerActivity({
    category: 'whatsapp',
    summary: `View-Once ${info.mediaType} captured from ${senderDisplay}`,
    detail: forwarded ? 'Saved & forwarded to owner chat' : 'Saved to View-Once Vault',
    ok: true,
  });
  publishWorkerEvent({
    type: 'view_once.captured',
    userId: params.userId,
    sessionId: params.sessionId,
    payload: {
      item: { ...item, mediaDataUrl: null },
    },
  });

  return { ok: true, item, buffer: mediaBuf };
}

export async function sendMediaBufferToChat(params: {
  sock: WASocket;
  targetJid: string;
  mediaType: 'image' | 'video' | 'audio';
  buffer: Buffer;
  mimetype?: string | null;
  caption?: string;
  quoted?: WAMessage;
  onBotSent?: (sent: WAMessage | undefined) => void;
}): Promise<boolean> {
  try {
    let sent: WAMessage | undefined;
    if (params.mediaType === 'image') {
      sent = await params.sock.sendMessage(
        params.targetJid,
        { image: params.buffer, mimetype: params.mimetype || 'image/jpeg', caption: params.caption },
        params.quoted ? { quoted: params.quoted } : undefined
      );
    } else if (params.mediaType === 'video') {
      sent = await params.sock.sendMessage(
        params.targetJid,
        { video: params.buffer, mimetype: params.mimetype || 'video/mp4', caption: params.caption },
        params.quoted ? { quoted: params.quoted } : undefined
      );
    } else {
      if (params.caption) {
        const infoMsg = await params.sock.sendMessage(params.targetJid, { text: params.caption });
        params.onBotSent?.(infoMsg);
      }
      sent = await params.sock.sendMessage(
        params.targetJid,
        { audio: params.buffer, mimetype: params.mimetype || 'audio/ogg; codecs=opus', ptt: true },
        params.quoted ? { quoted: params.quoted } : undefined
      );
    }
    params.onBotSent?.(sent);
    return true;
  } catch {
    return false;
  }
}

export async function listViewOnceItems(
  pool: Pool,
  params: { userId?: string; limit?: number; offset?: number; includeMedia?: boolean }
): Promise<{ items: ViewOnceItemRecord[]; total: number }> {
  const where = params.userId ? 'WHERE user_id = $1' : '';
  const vals: unknown[] = params.userId ? [params.userId] : [];
  const limit = Math.max(1, Math.min(80, Math.floor(params.limit ?? 30)));
  const offset = Math.max(0, Math.floor(params.offset ?? 0));
  const includeMedia = params.includeMedia !== false;

  const cols = includeMedia
    ? `id, user_id, session_id, wa_message_id, chat_jid, sender_jid, sender_name,
       media_type, caption, mimetype, file_length, (media_data_b64 IS NOT NULL) AS has_media,
       media_data_b64, forwarded_to_owner, captured_at`
    : `id, user_id, session_id, wa_message_id, chat_jid, sender_jid, sender_name,
       media_type, caption, mimetype, file_length, (media_data_b64 IS NOT NULL) AS has_media,
       NULL::text AS media_data_b64, forwarded_to_owner, captured_at`;

  const [rowsRes, totalRes] = await Promise.all([
    pool
      .query<Record<string, unknown>>(
        `SELECT ${cols}
         FROM whatsapp_view_once_items
         ${where}
         ORDER BY captured_at DESC
         LIMIT $${vals.length + 1} OFFSET $${vals.length + 2}`,
        [...vals, limit, offset]
      )
      .catch(() => ({ rows: [] as Array<Record<string, unknown>> })),
    pool
      .query<{ total: string }>(`SELECT COUNT(*)::text AS total FROM whatsapp_view_once_items ${where}`, vals)
      .catch(() => ({ rows: [{ total: '0' }] })),
  ]);

  return {
    items: rowsRes.rows.map((r) => mapViewOnceRow(r, includeMedia)),
    total: Number(totalRes.rows[0]?.total) || 0,
  };
}

export async function saveViewOnceItemToOwner(
  pool: Pool,
  params: {
    sock: WASocket;
    userId: string;
    itemId: string;
    targetJid?: string;
    onBotSent?: (sent: WAMessage | undefined) => void;
  }
): Promise<{ ok: boolean; error?: string }> {
  const res = await pool
    .query<Record<string, unknown>>(
      `SELECT * FROM whatsapp_view_once_items WHERE id = $1 AND user_id = $2 LIMIT 1`,
      [params.itemId, params.userId]
    )
    .catch(() => ({ rows: [] as Array<Record<string, unknown>> }));
  const row = res.rows[0];
  if (!row) return { ok: false, error: 'View-once item not found for this user.' };

  const item = mapViewOnceRow(row, true);
  if (!row.media_data_b64) {
    return { ok: false, error: 'Original view-once media was larger than the 3.5MB vault limit.' };
  }
  const destJid = params.targetJid || getOwnerSelfJidForSock(params.sock);
  if (!destJid) return { ok: false, error: 'Owner WhatsApp chat is not ready yet.' };

  const buf = Buffer.from(String(row.media_data_b64), 'base64');
  const sentOk = await sendMediaBufferToChat({
    sock: params.sock,
    targetJid: destJid,
    mediaType: item.mediaType,
    buffer: buf,
    mimetype: item.mimetype,
    caption: `👁️‍🗨️ *View-Once Media Saved*\n• *From:* ${item.senderName || item.senderJid}\n• *Type:* ${item.mediaType.toUpperCase()}${item.caption ? `\n• *Caption:* ${item.caption}` : ''}`,
    onBotSent: params.onBotSent,
  });
  if (!sentOk) return { ok: false, error: 'Failed delivering saved view-once media to WhatsApp.' };

  await pool
    .query(`UPDATE whatsapp_view_once_items SET forwarded_to_owner = true WHERE id = $1`, [item.id])
    .catch(() => {});
  return { ok: true };
}

export async function recordDeletedMessageRecovery(
  pool: Pool,
  params: {
    userId: string;
    sessionId: string;
    waMessageId: string;
    chatJid: string;
    chatLabel: string;
    senderJid: string;
    senderName: string;
    mediaType: DeletedMessageRecord['mediaType'];
    textContent?: string | null;
    mimetype?: string | null;
    fileName?: string | null;
    mediaBuffer?: Buffer;
  }
): Promise<DeletedMessageRecord | null> {
  const id = crypto.randomUUID();
  const dbB64 =
    params.mediaBuffer && params.mediaBuffer.length <= 2 * 1024 * 1024
      ? params.mediaBuffer.toString('base64')
      : null;

  const res = await pool
    .query<Record<string, unknown>>(
      `INSERT INTO whatsapp_deleted_messages (
         id, user_id, session_id, wa_message_id, chat_jid, chat_label,
         sender_jid, sender_name, media_type, text_content, mimetype, file_name, media_data_b64
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       ON CONFLICT (session_id, wa_message_id) DO NOTHING
       RETURNING *`,
      [
        id,
        params.userId,
        params.sessionId,
        params.waMessageId,
        params.chatJid,
        sanitizeShortText(params.chatLabel, 120),
        params.senderJid,
        sanitizeShortText(params.senderName, 120),
        params.mediaType,
        params.textContent ? sanitizeShortText(params.textContent, 2000) : null,
        params.mimetype ? sanitizeShortText(params.mimetype, 100) : null,
        params.fileName ? sanitizeShortText(params.fileName, 120) : null,
        dbB64,
      ]
    )
    .catch(() => ({ rows: [] as Array<Record<string, unknown>> }));

  if (!res.rows[0]) return null;
  return mapDeletedRow(res.rows[0], false);
}

export async function listDeletedMessages(
  pool: Pool,
  params: { userId?: string; limit?: number; offset?: number; includeMedia?: boolean }
): Promise<{ items: DeletedMessageRecord[]; total: number }> {
  const where = params.userId ? 'WHERE user_id = $1' : '';
  const vals: unknown[] = params.userId ? [params.userId] : [];
  const limit = Math.max(1, Math.min(80, Math.floor(params.limit ?? 30)));
  const offset = Math.max(0, Math.floor(params.offset ?? 0));
  const includeMedia = params.includeMedia !== false;

  const cols = includeMedia
    ? `id, user_id, session_id, wa_message_id, chat_jid, chat_label, sender_jid, sender_name,
       media_type, text_content, mimetype, file_name, (media_data_b64 IS NOT NULL) AS has_media,
       media_data_b64, deleted_at`
    : `id, user_id, session_id, wa_message_id, chat_jid, chat_label, sender_jid, sender_name,
       media_type, text_content, mimetype, file_name, (media_data_b64 IS NOT NULL) AS has_media,
       NULL::text AS media_data_b64, deleted_at`;

  const [rowsRes, totalRes] = await Promise.all([
    pool
      .query<Record<string, unknown>>(
        `SELECT ${cols}
         FROM whatsapp_deleted_messages
         ${where}
         ORDER BY deleted_at DESC
         LIMIT $${vals.length + 1} OFFSET $${vals.length + 2}`,
        [...vals, limit, offset]
      )
      .catch(() => ({ rows: [] as Array<Record<string, unknown>> })),
    pool
      .query<{ total: string }>(`SELECT COUNT(*)::text AS total FROM whatsapp_deleted_messages ${where}`, vals)
      .catch(() => ({ rows: [{ total: '0' }] })),
  ]);

  return {
    items: rowsRes.rows.map((r) => mapDeletedRow(r, includeMedia)),
    total: Number(totalRes.rows[0]?.total) || 0,
  };
}
