import crypto from 'node:crypto';
import type { Pool } from 'pg';
import type { Contact, WASocket } from '@whiskeysockets/baileys';
import {
  isHostedLidUser,
  isHostedPnUser,
  isJidGroup,
  isLidUser,
  isPnUser,
  jidNormalizedUser,
} from '@whiskeysockets/baileys';
import { sanitizeShortText } from './behavior-store.js';

export type IdentityResolutionStatus = 'resolved' | 'unresolved_lid' | 'group';
export type StatusWatchMode = 'default' | 'watch' | 'exclude';

export interface ResolvedIdentity {
  rawJid: string;
  canonicalJid: string;
  phoneJid: string | null;
  lidJid: string | null;
  phoneNumber: string | null;
  displayName: string | null;
  isGroup: boolean;
  isLid: boolean;
  resolutionStatus: IdentityResolutionStatus;
}

export interface WhatsAppContactRecord {
  id: string;
  userId: string;
  sessionId: string | null;
  primaryJid: string;
  lidJid: string | null;
  phoneJid: string | null;
  phoneNumber: string | null;
  displayName: string | null;
  verifiedName: string | null;
  notifyName: string | null;
  isGroup: boolean;
  resolutionStatus: IdentityResolutionStatus;
  statusWatchMode: StatusWatchMode;
  customNotes: string | null;
  lastSeenAt: string | null;
  updatedAt: string;
}

const memLidToPn = new Map<string, string>();
const memPnToLid = new Map<string, string>();

function cacheKey(userId: string, jid: string): string {
  return `${userId}::${jid}`;
}

export function isLidIdentifier(jid: string | undefined | null): boolean {
  if (!jid) return false;
  return Boolean(isLidUser(jid) || isHostedLidUser(jid) || jid.endsWith('@lid') || jid.endsWith('@hosted.lid'));
}

export function isPhoneIdentifier(jid: string | undefined | null): boolean {
  if (!jid) return false;
  return Boolean(isPnUser(jid) || isHostedPnUser(jid) || jid.endsWith('@s.whatsapp.net') || jid.endsWith('@c.us'));
}

export function normalizeLidJid(jid: string | undefined | null): string | null {
  if (!jid) return null;
  const trimmed = jid.trim();
  if (!isLidIdentifier(trimmed)) return null;
  const normalized = jidNormalizedUser(trimmed);
  if (!normalized) return null;
  return normalized.endsWith('@lid') || normalized.endsWith('@hosted.lid')
    ? normalized.replace(/@hosted\.lid$/, '@lid')
    : `${normalized.split(':')[0].split('@')[0]}@lid`;
}

export function normalizePhoneJid(jidOrPhone: string | undefined | null): string | null {
  if (!jidOrPhone) return null;
  const trimmed = jidOrPhone.trim();
  if (!trimmed || isLidIdentifier(trimmed) || trimmed.endsWith('@g.us')) return null;
  if (trimmed.includes('@')) {
    const normalized = jidNormalizedUser(trimmed);
    const digits = normalized.split(':')[0].split('@')[0].replace(/\D/g, '');
    if (digits.length < 6 || digits.length > 16) return null;
    return `${digits}@s.whatsapp.net`;
  }
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 6 || digits.length > 16) return null;
  const intl = digits.startsWith('0') && digits.length >= 9 && digits.length <= 10 ? `254${digits.slice(1)}` : digits;
  return `${intl}@s.whatsapp.net`;
}

export function extractPhoneDigits(phoneJid: string | undefined | null): string | null {
  if (!phoneJid || isLidIdentifier(phoneJid) || phoneJid.endsWith('@g.us')) return null;
  const raw = phoneJid.split(':')[0].split('@')[0].replace(/\D/g, '');
  return raw.length >= 6 && raw.length <= 16 ? raw : null;
}

export function formatIdentityDisplay(identity: {
  displayName?: string | null;
  phoneNumber?: string | null;
  canonicalJid: string;
  lidJid?: string | null;
  isGroup?: boolean;
}): string {
  const cleanName = sanitizeShortText(identity.displayName, 80);
  if (cleanName && identity.phoneNumber) {
    return `${cleanName} (+${identity.phoneNumber})`;
  }
  if (cleanName) return cleanName;
  if (identity.phoneNumber) return `+${identity.phoneNumber}`;
  if (identity.isGroup) return identity.canonicalJid;
  if (identity.lidJid || isLidIdentifier(identity.canonicalJid)) {
    const lidCode = (identity.lidJid || identity.canonicalJid).split('@')[0];
    const tail = lidCode.slice(-4);
    return `Unresolved Contact (LID ••${tail})`;
  }
  return identity.canonicalJid;
}

async function queryMappedPnForLid(pool: Pool, userId: string, lidJid: string): Promise<string | null> {
  const cached = memLidToPn.get(cacheKey(userId, lidJid));
  if (cached) return cached;
  const res = await pool
    .query<{ phone_jid: string }>(
      `SELECT phone_jid FROM whatsapp_lid_mappings WHERE user_id = $1 AND lid_jid = $2 LIMIT 1`,
      [userId, lidJid]
    )
    .catch(() => ({ rows: [] as Array<{ phone_jid: string }> }));
  const found = res.rows[0]?.phone_jid ?? null;
  if (found) {
    memLidToPn.set(cacheKey(userId, lidJid), found);
    memPnToLid.set(cacheKey(userId, found), lidJid);
  }
  return found;
}

async function queryMappedLidForPn(pool: Pool, userId: string, phoneJid: string): Promise<string | null> {
  const cached = memPnToLid.get(cacheKey(userId, phoneJid));
  if (cached) return cached;
  const res = await pool
    .query<{ lid_jid: string }>(
      `SELECT lid_jid FROM whatsapp_lid_mappings WHERE user_id = $1 AND phone_jid = $2 ORDER BY updated_at DESC LIMIT 1`,
      [userId, phoneJid]
    )
    .catch(() => ({ rows: [] as Array<{ lid_jid: string }> }));
  const found = res.rows[0]?.lid_jid ?? null;
  if (found) {
    memPnToLid.set(cacheKey(userId, phoneJid), found);
    memLidToPn.set(cacheKey(userId, found), phoneJid);
  }
  return found;
}

export async function recordLidMapping(
  pool: Pool,
  params: {
    userId: string;
    sessionId?: string | null;
    lidJid: string;
    phoneJid: string;
    displayName?: string | null;
    source?: string;
    confidence?: number;
  }
): Promise<{ lidJid: string; phoneJid: string; phoneNumber: string } | null> {
  const lidJid = normalizeLidJid(params.lidJid);
  const phoneJid = normalizePhoneJid(params.phoneJid);
  const phoneNumber = extractPhoneDigits(phoneJid);
  if (!lidJid || !phoneJid || !phoneNumber) return null;

  memLidToPn.set(cacheKey(params.userId, lidJid), phoneJid);
  memPnToLid.set(cacheKey(params.userId, phoneJid), lidJid);

  await pool
    .query(
      `INSERT INTO whatsapp_lid_mappings (id, user_id, lid_jid, phone_jid, phone_number, source, confidence)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (user_id, lid_jid) DO UPDATE
       SET phone_jid = EXCLUDED.phone_jid,
           phone_number = EXCLUDED.phone_number,
           source = EXCLUDED.source,
           confidence = GREATEST(whatsapp_lid_mappings.confidence, EXCLUDED.confidence),
           updated_at = NOW()`,
      [
        crypto.randomUUID(),
        params.userId,
        lidJid,
        phoneJid,
        phoneNumber,
        sanitizeShortText(params.source || 'baileys', 32) || 'baileys',
        Math.max(1, Math.min(100, Number(params.confidence ?? 100))),
      ]
    )
    .catch(() => {});

  const cleanName = sanitizeShortText(params.displayName, 80) || null;
  await upsertNormalizedContact(pool, {
    userId: params.userId,
    sessionId: params.sessionId ?? null,
    primaryJid: phoneJid,
    lidJid,
    phoneJid,
    phoneNumber,
    displayName: cleanName,
    isGroup: false,
    resolutionStatus: 'resolved',
  }).catch(() => {});

  await retroactivelyResolveIdentity(pool, {
    userId: params.userId,
    lidJid,
    phoneJid,
    phoneNumber,
    displayName: cleanName,
  }).catch(() => {});

  return { lidJid, phoneJid, phoneNumber };
}

export async function retroactivelyResolveIdentity(
  pool: Pool,
  params: {
    userId: string;
    lidJid: string;
    phoneJid: string;
    phoneNumber: string;
    displayName?: string | null;
  }
): Promise<void> {
  const client = await pool.connect().catch(() => null);
  if (!client) return;

  try {
    await client.query('BEGIN');

    // Merge unresolved LID contact row into phone_jid row cleanly
    const existingPhoneRow = await client.query<{
      id: string;
      status_watch_mode: string;
      custom_notes: string | null;
      display_name: string | null;
    }>(
      `SELECT id, status_watch_mode, custom_notes, display_name
       FROM whatsapp_contacts
       WHERE user_id = $1 AND primary_jid = $2
       LIMIT 1`,
      [params.userId, params.phoneJid]
    );
    const existingLidRow = await client.query<{
      id: string;
      status_watch_mode: string;
      custom_notes: string | null;
      display_name: string | null;
    }>(
      `SELECT id, status_watch_mode, custom_notes, display_name
       FROM whatsapp_contacts
       WHERE user_id = $1 AND primary_jid = $2
       LIMIT 1`,
      [params.userId, params.lidJid]
    );

    if (existingLidRow.rows[0]) {
      const lidRow = existingLidRow.rows[0];
      if (existingPhoneRow.rows[0]) {
        const pnRow = existingPhoneRow.rows[0];
        const mergedWatch = pnRow.status_watch_mode !== 'default' ? pnRow.status_watch_mode : lidRow.status_watch_mode;
        const mergedNotes = pnRow.custom_notes || lidRow.custom_notes;
        const mergedName = pnRow.display_name || params.displayName || lidRow.display_name;
        await client.query(
          `UPDATE whatsapp_contacts
           SET lid_jid = COALESCE(lid_jid, $1),
               phone_jid = $2,
               phone_number = $3,
               display_name = COALESCE($4, display_name),
               status_watch_mode = $5,
               custom_notes = $6,
               resolution_status = 'resolved',
               updated_at = NOW()
           WHERE id = $7`,
          [params.lidJid, params.phoneJid, params.phoneNumber, mergedName, mergedWatch, mergedNotes, pnRow.id]
        );
        await client.query(`DELETE FROM whatsapp_contacts WHERE id = $1`, [lidRow.id]);
      } else {
        await client.query(
          `UPDATE whatsapp_contacts
           SET primary_jid = $1,
               lid_jid = COALESCE(lid_jid, $2),
               phone_jid = $1,
               phone_number = $3,
               display_name = COALESCE($4, display_name),
               resolution_status = 'resolved',
               updated_at = NOW()
           WHERE id = $5`,
          [params.phoneJid, params.lidJid, params.phoneNumber, params.displayName || lidRow.display_name, lidRow.id]
        );
      }
    }

    // Migrate bot_contact_profiles cleanly if an unresolved LID profile exists
    const pnProfile = await client.query<{ id: string }>(
      `SELECT id FROM bot_contact_profiles WHERE user_id = $1 AND remote_jid = $2 LIMIT 1`,
      [params.userId, params.phoneJid]
    );
    if (!pnProfile.rows[0]) {
      await client
        .query(
          `UPDATE bot_contact_profiles
           SET remote_jid = $1,
               display_name = COALESCE(display_name, $2),
               updated_at = NOW()
           WHERE user_id = $3 AND remote_jid = $4`,
          [params.phoneJid, params.displayName ?? null, params.userId, params.lidJid]
        )
        .catch(() => {});
    }

    await client
      .query(
        `UPDATE whatsapp_status_items
         SET sender_resolved_jid = $1,
             sender_phone_number = $2,
             sender_name = COALESCE(sender_name, $3)
         WHERE user_id = $4 AND (sender_lid_jid = $5 OR sender_raw_jid = $5) AND sender_resolved_jid IS NULL`,
        [params.phoneJid, params.phoneNumber, params.displayName ?? null, params.userId, params.lidJid]
      )
      .catch(() => {});

    await client
      .query(
        `UPDATE bot_messages
         SET remote_jid = $1
         WHERE user_id = $2 AND remote_jid = $3`,
        [params.phoneJid, params.userId, params.lidJid]
      )
      .catch(() => {});

    await client
      .query(
        `UPDATE bot_reminders
         SET remote_jid = $1
         WHERE user_id = $2 AND remote_jid = $3 AND status = 'pending'`,
        [params.phoneJid, params.userId, params.lidJid]
      )
      .catch(() => {});

    await client
      .query(
        `UPDATE bot_scheduled_messages
         SET remote_jid = $1
         WHERE user_id = $2 AND remote_jid = $3 AND status = 'pending'`,
        [params.phoneJid, params.userId, params.lidJid]
      )
      .catch(() => {});

    await client.query('COMMIT');
  } catch {
    await client.query('ROLLBACK').catch(() => {});
  } finally {
    client.release();
  }
}

export async function upsertNormalizedContact(
  pool: Pool,
  params: {
    userId: string;
    sessionId?: string | null;
    primaryJid: string;
    lidJid?: string | null;
    phoneJid?: string | null;
    phoneNumber?: string | null;
    displayName?: string | null;
    verifiedName?: string | null;
    notifyName?: string | null;
    isGroup: boolean;
    resolutionStatus: IdentityResolutionStatus;
  }
): Promise<void> {
  const displayName = sanitizeShortText(params.displayName, 80) || null;
  const verifiedName = sanitizeShortText(params.verifiedName, 80) || null;
  const notifyName = sanitizeShortText(params.notifyName, 80) || null;

  await pool.query(
    `INSERT INTO whatsapp_contacts (
       id, user_id, session_id, primary_jid, lid_jid, phone_jid, phone_number,
       display_name, verified_name, notify_name, is_group, resolution_status, last_seen_at, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW(), NOW())
     ON CONFLICT (user_id, primary_jid) DO UPDATE
     SET session_id = COALESCE(EXCLUDED.session_id, whatsapp_contacts.session_id),
         lid_jid = COALESCE(EXCLUDED.lid_jid, whatsapp_contacts.lid_jid),
         phone_jid = COALESCE(EXCLUDED.phone_jid, whatsapp_contacts.phone_jid),
         phone_number = COALESCE(EXCLUDED.phone_number, whatsapp_contacts.phone_number),
         display_name = COALESCE(EXCLUDED.display_name, whatsapp_contacts.display_name),
         verified_name = COALESCE(EXCLUDED.verified_name, whatsapp_contacts.verified_name),
         notify_name = COALESCE(EXCLUDED.notify_name, whatsapp_contacts.notify_name),
         is_group = EXCLUDED.is_group,
         resolution_status = CASE
           WHEN EXCLUDED.resolution_status = 'resolved' OR whatsapp_contacts.resolution_status = 'resolved' THEN 'resolved'
           WHEN EXCLUDED.is_group THEN 'group'
           ELSE whatsapp_contacts.resolution_status
         END,
         last_seen_at = NOW(),
         updated_at = NOW()`,
    [
      crypto.randomUUID(),
      params.userId,
      params.sessionId ?? null,
      params.primaryJid,
      params.lidJid ?? null,
      params.phoneJid ?? null,
      params.phoneNumber ?? null,
      displayName,
      verifiedName,
      notifyName,
      params.isGroup,
      params.resolutionStatus,
    ]
  );
}

export async function resolveIdentity(
  pool: Pool,
  params: {
    userId: string;
    sessionId?: string | null;
    rawJid: string;
    altJid?: string | null;
    pushName?: string | null;
    sock?: WASocket;
    persist?: boolean;
  }
): Promise<ResolvedIdentity> {
  const rawTrimmed = params.rawJid.trim();
  const normalizedRaw = jidNormalizedUser(rawTrimmed) || rawTrimmed;
  const cleanPushName = sanitizeShortText(params.pushName, 80) || null;

  if (isJidGroup(normalizedRaw) || normalizedRaw.endsWith('@g.us')) {
    if (params.persist) {
      await upsertNormalizedContact(pool, {
        userId: params.userId,
        sessionId: params.sessionId,
        primaryJid: normalizedRaw,
        displayName: cleanPushName,
        isGroup: true,
        resolutionStatus: 'group',
      }).catch(() => {});
    }
    return {
      rawJid: rawTrimmed,
      canonicalJid: normalizedRaw,
      phoneJid: null,
      lidJid: null,
      phoneNumber: null,
      displayName: cleanPushName,
      isGroup: true,
      isLid: false,
      resolutionStatus: 'group',
    };
  }

  let lidJid = normalizeLidJid(normalizedRaw) || normalizeLidJid(params.altJid);
  let phoneJid = normalizePhoneJid(normalizedRaw) || normalizePhoneJid(params.altJid);

  // Persist direct alt mapping when Baileys supplies both on a message key
  if (lidJid && phoneJid) {
    await recordLidMapping(pool, {
      userId: params.userId,
      sessionId: params.sessionId,
      lidJid,
      phoneJid,
      displayName: cleanPushName,
      source: 'message_alt',
    }).catch(() => {});
  }

  // Try resolving LID -> PN via Signal store then DB
  if (lidJid && !phoneJid) {
    const signalLidStore = params.sock?.signalRepository?.lidMapping;
    if (signalLidStore) {
      try {
        const pnFromSignal = await signalLidStore.getPNForLID(lidJid);
        const normalizedPn = normalizePhoneJid(pnFromSignal);
        if (normalizedPn) {
          phoneJid = normalizedPn;
          await recordLidMapping(pool, {
            userId: params.userId,
            sessionId: params.sessionId,
            lidJid,
            phoneJid: normalizedPn,
            displayName: cleanPushName,
            source: 'signal_lid_store',
          }).catch(() => {});
        }
      } catch {
        // ignore signal store lookup failure
      }
    }
    if (!phoneJid) {
      phoneJid = await queryMappedPnForLid(pool, params.userId, lidJid);
    }
  }

  // Enrich PN with known LID if available
  if (phoneJid && !lidJid) {
    const signalLidStore = params.sock?.signalRepository?.lidMapping;
    if (signalLidStore) {
      try {
        const lidFromSignal = normalizeLidJid(await signalLidStore.getLIDForPN(phoneJid));
        if (lidFromSignal) {
          lidJid = lidFromSignal;
          await recordLidMapping(pool, {
            userId: params.userId,
            sessionId: params.sessionId,
            lidJid: lidFromSignal,
            phoneJid,
            displayName: cleanPushName,
            source: 'signal_pn_lookup',
          }).catch(() => {});
        }
      } catch {
        // ignore
      }
    }
    if (!lidJid) {
      lidJid = await queryMappedLidForPn(pool, params.userId, phoneJid);
    }
  }

  const phoneNumber = extractPhoneDigits(phoneJid);
  const canonicalJid = phoneJid || lidJid || normalizedRaw;
  const isLidOnly = !phoneJid && Boolean(lidJid);
  const resolutionStatus: IdentityResolutionStatus = phoneJid ? 'resolved' : 'unresolved_lid';

  // Fetch existing displayName if pushName not provided
  let resolvedName = cleanPushName;
  if (!resolvedName) {
    const existing = await pool
      .query<{ display_name: string | null; notify_name: string | null; verified_name: string | null }>(
        `SELECT display_name, notify_name, verified_name
         FROM whatsapp_contacts
         WHERE user_id = $1 AND (primary_jid = $2 OR ($3::text IS NOT NULL AND lid_jid = $3))
         LIMIT 1`,
        [params.userId, canonicalJid, lidJid]
      )
      .catch(() => ({
        rows: [] as Array<{ display_name: string | null; notify_name: string | null; verified_name: string | null }>,
      }));
    const row = existing.rows[0];
    resolvedName = row?.display_name || row?.verified_name || row?.notify_name || null;
  }

  if (params.persist !== false) {
    await upsertNormalizedContact(pool, {
      userId: params.userId,
      sessionId: params.sessionId,
      primaryJid: canonicalJid,
      lidJid,
      phoneJid,
      phoneNumber,
      notifyName: cleanPushName,
      displayName: resolvedName,
      isGroup: false,
      resolutionStatus,
    }).catch(() => {});
  }

  return {
    rawJid: rawTrimmed,
    canonicalJid,
    phoneJid,
    lidJid,
    phoneNumber,
    displayName: resolvedName,
    isGroup: false,
    isLid: isLidOnly,
    resolutionStatus,
  };
}

export async function syncWhatsAppContacts(
  pool: Pool,
  params: {
    userId: string;
    sessionId: string;
    contacts: Array<Partial<Contact>>;
    source: string;
    sock?: WASocket;
  }
): Promise<{ synced: number; mappedPairs: number }> {
  let synced = 0;
  let mappedPairs = 0;

  for (const c of params.contacts) {
    const rawId = typeof c.id === 'string' ? c.id.trim() : '';
    const rawLid = typeof c.lid === 'string' ? c.lid.trim() : '';
    const rawPn = typeof c.phoneNumber === 'string' ? c.phoneNumber.trim() : '';
    if (!rawId && !rawLid && !rawPn) continue;

    const lidJid = normalizeLidJid(rawLid) || normalizeLidJid(rawId);
    const phoneJid = normalizePhoneJid(rawPn) || normalizePhoneJid(rawId);
    const displayName = sanitizeShortText(c.name || c.verifiedName || c.notify, 80) || null;
    const verifiedName = sanitizeShortText(c.verifiedName, 80) || null;
    const notifyName = sanitizeShortText(c.notify, 80) || null;

    if (lidJid && phoneJid) {
      const mapped = await recordLidMapping(pool, {
        userId: params.userId,
        sessionId: params.sessionId,
        lidJid,
        phoneJid,
        displayName,
        source: params.source,
      }).catch(() => null);
      if (mapped) mappedPairs += 1;
    }

    const isGrp = Boolean(isJidGroup(rawId) || rawId.endsWith('@g.us'));
    if (isGrp) {
      await upsertNormalizedContact(pool, {
        userId: params.userId,
        sessionId: params.sessionId,
        primaryJid: jidNormalizedUser(rawId),
        displayName,
        verifiedName,
        notifyName,
        isGroup: true,
        resolutionStatus: 'group',
      }).catch(() => {});
      synced += 1;
      continue;
    }

    let resolvedPn = phoneJid;
    if (!resolvedPn && lidJid) {
      resolvedPn = await queryMappedPnForLid(pool, params.userId, lidJid);
      if (!resolvedPn && params.sock?.signalRepository?.lidMapping) {
        try {
          const pnFromSig = normalizePhoneJid(await params.sock.signalRepository.lidMapping.getPNForLID(lidJid));
          if (pnFromSig) {
            resolvedPn = pnFromSig;
            await recordLidMapping(pool, {
              userId: params.userId,
              sessionId: params.sessionId,
              lidJid,
              phoneJid: pnFromSig,
              displayName,
              source: `${params.source}_signal`,
            }).catch(() => {});
            mappedPairs += 1;
          }
        } catch {
          // ignore
        }
      }
    }

    const phoneNumber = extractPhoneDigits(resolvedPn);
    const primaryJid = resolvedPn || lidJid || (rawId ? jidNormalizedUser(rawId) : '');
    if (!primaryJid) continue;

    await upsertNormalizedContact(pool, {
      userId: params.userId,
      sessionId: params.sessionId,
      primaryJid,
      lidJid,
      phoneJid: resolvedPn,
      phoneNumber,
      displayName,
      verifiedName,
      notifyName,
      isGroup: false,
      resolutionStatus: resolvedPn ? 'resolved' : 'unresolved_lid',
    }).catch(() => {});
    synced += 1;
  }

  return { synced, mappedPairs };
}

export async function syncGroupDirectory(
  pool: Pool,
  params: { userId: string; sessionId: string; sock: WASocket }
): Promise<{ groups: number; contactsSynced: number; mappedPairs: number }> {
  let groupsMap: Record<string, { id: string; subject?: string; participants?: Array<Partial<Contact>> }> = {};
  try {
    groupsMap = await params.sock.groupFetchAllParticipating();
  } catch {
    return { groups: 0, contactsSynced: 0, mappedPairs: 0 };
  }

  const groupEntries = Object.values(groupsMap);
  let contactsSynced = 0;
  let mappedPairs = 0;

  for (const g of groupEntries) {
    if (g.id) {
      await upsertNormalizedContact(pool, {
        userId: params.userId,
        sessionId: params.sessionId,
        primaryJid: jidNormalizedUser(g.id),
        displayName: sanitizeShortText(g.subject, 80) || g.id,
        isGroup: true,
        resolutionStatus: 'group',
      }).catch(() => {});
    }
    if (Array.isArray(g.participants) && g.participants.length > 0) {
      const res = await syncWhatsAppContacts(pool, {
        userId: params.userId,
        sessionId: params.sessionId,
        contacts: g.participants,
        source: 'group_metadata',
        sock: params.sock,
      });
      contactsSynced += res.synced;
      mappedPairs += res.mappedPairs;
    }
  }

  return { groups: groupEntries.length, contactsSynced, mappedPairs };
}

export async function resolveOutboundTarget(
  pool: Pool,
  userId: string,
  rawTarget: string,
  sock?: WASocket
): Promise<{ targetJid: string; resolvedPhoneJid: string | null; lidJid: string | null }> {
  const trimmed = rawTarget.trim();
  if (!trimmed) throw new Error('Recipient JID or phone number is required');

  if (trimmed.endsWith('@g.us') || trimmed === 'status@broadcast') {
    return { targetJid: trimmed, resolvedPhoneJid: null, lidJid: null };
  }

  if (isLidIdentifier(trimmed)) {
    const lid = normalizeLidJid(trimmed)!;
    let pn = await queryMappedPnForLid(pool, userId, lid);
    if (!pn && sock?.signalRepository?.lidMapping) {
      try {
        pn = normalizePhoneJid(await sock.signalRepository.lidMapping.getPNForLID(lid));
        if (pn) {
          await recordLidMapping(pool, {
            userId,
            lidJid: lid,
            phoneJid: pn,
            source: 'outbound_signal_lookup',
          }).catch(() => {});
        }
      } catch {
        // ignore
      }
    }
    return { targetJid: pn || lid, resolvedPhoneJid: pn, lidJid: lid };
  }

  const pn = normalizePhoneJid(trimmed);
  if (!pn) throw new Error('Invalid recipient WhatsApp phone number or JID');
  const lid = await queryMappedLidForPn(pool, userId, pn);
  return { targetJid: pn, resolvedPhoneJid: pn, lidJid: lid };
}

function mapContactRow(row: Record<string, unknown>): WhatsAppContactRecord {
  const resRaw = String(row.resolution_status || 'unresolved_lid');
  const watchRaw = String(row.status_watch_mode || 'default');
  return {
    id: String(row.id),
    userId: String(row.user_id),
    sessionId: row.session_id ? String(row.session_id) : null,
    primaryJid: String(row.primary_jid),
    lidJid: row.lid_jid ? String(row.lid_jid) : null,
    phoneJid: row.phone_jid ? String(row.phone_jid) : null,
    phoneNumber: row.phone_number ? String(row.phone_number) : null,
    displayName: row.display_name ? String(row.display_name) : null,
    verifiedName: row.verified_name ? String(row.verified_name) : null,
    notifyName: row.notify_name ? String(row.notify_name) : null,
    isGroup: Boolean(row.is_group),
    resolutionStatus:
      resRaw === 'resolved' || resRaw === 'group' ? (resRaw as IdentityResolutionStatus) : 'unresolved_lid',
    statusWatchMode: watchRaw === 'watch' || watchRaw === 'exclude' ? (watchRaw as StatusWatchMode) : 'default',
    customNotes: row.custom_notes ? String(row.custom_notes) : null,
    lastSeenAt: row.last_seen_at ? new Date(String(row.last_seen_at)).toISOString() : null,
    updatedAt: row.updated_at ? new Date(String(row.updated_at)).toISOString() : new Date().toISOString(),
  };
}

export async function listUserContacts(
  pool: Pool,
  params: {
    userId?: string;
    search?: string;
    statusWatchMode?: StatusWatchMode;
    resolutionStatus?: IdentityResolutionStatus;
    includeGroups?: boolean;
    limit?: number;
    offset?: number;
  }
): Promise<{ contacts: WhatsAppContactRecord[]; total: number; unresolvedLidCount: number }> {
  const where: string[] = [];
  const values: unknown[] = [];

  if (params.userId) {
    values.push(params.userId);
    where.push(`user_id = $${values.length}`);
  }
  if (!params.includeGroups) {
    where.push(`is_group = false`);
  }
  if (params.statusWatchMode) {
    values.push(params.statusWatchMode);
    where.push(`status_watch_mode = $${values.length}`);
  }
  if (params.resolutionStatus) {
    values.push(params.resolutionStatus);
    where.push(`resolution_status = $${values.length}`);
  }
  if (params.search?.trim()) {
    const q = `%${params.search.trim().toLowerCase()}%`;
    values.push(q);
    const idx = values.length;
    where.push(
      `(LOWER(COALESCE(display_name, '')) LIKE $${idx}
        OR LOWER(COALESCE(notify_name, '')) LIKE $${idx}
        OR LOWER(COALESCE(verified_name, '')) LIKE $${idx}
        OR LOWER(COALESCE(phone_number, '')) LIKE $${idx}
        OR LOWER(primary_jid) LIKE $${idx}
        OR LOWER(COALESCE(lid_jid, '')) LIKE $${idx})`
    );
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const safeLimit = Math.max(1, Math.min(250, Math.floor(params.limit ?? 100)));
  const safeOffset = Math.max(0, Math.floor(params.offset ?? 0));

  const countWhere = params.userId ? `WHERE user_id = $1 AND is_group = false` : `WHERE is_group = false`;
  const countValues = params.userId ? [params.userId] : [];

  const [rowsRes, totalRes, lidRes] = await Promise.all([
    pool.query<Record<string, unknown>>(
      `SELECT * FROM whatsapp_contacts
       ${whereSql}
       ORDER BY COALESCE(last_seen_at, updated_at) DESC
       LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, safeLimit, safeOffset]
    ),
    pool.query<{ total: string }>(`SELECT COUNT(*)::text AS total FROM whatsapp_contacts ${whereSql}`, values),
    pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM whatsapp_contacts ${countWhere} AND resolution_status = 'unresolved_lid'`,
      countValues
    ),
  ]);

  return {
    contacts: rowsRes.rows.map(mapContactRow),
    total: Number(totalRes.rows[0]?.total) || 0,
    unresolvedLidCount: Number(lidRes.rows[0]?.cnt) || 0,
  };
}

export async function findContactForUserByQuery(
  pool: Pool,
  userId: string,
  target: string
): Promise<WhatsAppContactRecord | null> {
  const clean = target.trim();
  if (!clean) return null;

  const digits = clean.replace(/\D/g, '');
  const phoneVariants: string[] = [];
  if (digits.length >= 6) {
    phoneVariants.push(digits);
    if (digits.startsWith('0') && digits.length >= 9) {
      phoneVariants.push(`254${digits.slice(1)}`);
    } else if (digits.startsWith('254') && digits.length >= 12) {
      phoneVariants.push(`0${digits.slice(3)}`);
    }
  }

  const res = await pool.query<Record<string, unknown>>(
    `SELECT * FROM whatsapp_contacts
     WHERE user_id = $1
       AND is_group = false
       AND (
         primary_jid = $2
         OR lid_jid = $2
         OR phone_jid = $2
         OR ($3::text[] IS NOT NULL AND phone_number = ANY($3::text[]))
         OR LOWER(COALESCE(display_name, '')) LIKE $4
         OR LOWER(COALESCE(notify_name, '')) LIKE $4
       )
     ORDER BY CASE WHEN primary_jid = $2 OR phone_number = ANY(COALESCE($3::text[], ARRAY[]::text[])) THEN 0 ELSE 1 END,
              updated_at DESC
     LIMIT 1`,
    [userId, clean, phoneVariants.length > 0 ? phoneVariants : null, `%${clean.toLowerCase()}%`]
  );
  return res.rows[0] ? mapContactRow(res.rows[0]) : null;
}

export async function updateContactPreferences(
  pool: Pool,
  params: {
    userId?: string;
    idOrJid: string;
    statusWatchMode?: StatusWatchMode;
    customNotes?: string | null;
    displayName?: string | null;
  }
): Promise<WhatsAppContactRecord | null> {
  const key = params.idOrJid.trim();
  if (!key) return null;

  const sets: string[] = ['updated_at = NOW()'];
  const vals: unknown[] = [];

  if (params.statusWatchMode) {
    vals.push(params.statusWatchMode);
    sets.push(`status_watch_mode = $${vals.length}`);
  }
  if (params.customNotes !== undefined) {
    vals.push(params.customNotes ? sanitizeShortText(params.customNotes, 300) : null);
    sets.push(`custom_notes = $${vals.length}`);
  }
  if (params.displayName !== undefined) {
    vals.push(params.displayName ? sanitizeShortText(params.displayName, 80) : null);
    sets.push(`display_name = $${vals.length}`);
  }

  vals.push(key);
  const keyIdx = vals.length;
  const userClause = params.userId
    ? (() => {
        vals.push(params.userId);
        return `AND user_id = $${vals.length}`;
      })()
    : '';

  const res = await pool.query<Record<string, unknown>>(
    `UPDATE whatsapp_contacts
     SET ${sets.join(', ')}
     WHERE (id = $${keyIdx} OR primary_jid = $${keyIdx} OR lid_jid = $${keyIdx} OR phone_jid = $${keyIdx})
       ${userClause}
     RETURNING *`,
    vals
  );
  return res.rows[0] ? mapContactRow(res.rows[0]) : null;
}

export interface PhoneContactImportInput {
  name?: string | null;
  phone: string;
  customNotes?: string | null;
  statusWatchMode?: StatusWatchMode;
}

export async function importPhoneContacts(
  pool: Pool,
  params: {
    userId: string;
    sessionId?: string | null;
    defaultCountryCode?: string;
    contacts: PhoneContactImportInput[];
  }
): Promise<{
  ok: true;
  imported: number;
  updated: number;
  skipped: number;
  totalProcessed: number;
  contacts: Array<{ displayName: string | null; phoneNumber: string; primaryJid: string }>;
}> {
  const defaultCc = (params.defaultCountryCode || '254').replace(/\D/g, '') || '254';
  const maxBatch = 500;
  const deduped = new Map<
    string,
    { phoneJid: string; phoneNumber: string; displayName: string | null; customNotes: string | null; statusWatchMode?: StatusWatchMode }
  >();
  let skipped = 0;

  for (const raw of params.contacts.slice(0, maxBatch)) {
    const rawPhone = typeof raw?.phone === 'string' ? raw.phone.trim() : '';
    if (!rawPhone) {
      skipped += 1;
      continue;
    }
    let digits = rawPhone.replace(/\D/g, '');
    if (digits.startsWith('00') && digits.length > 10) {
      digits = digits.slice(2);
    }
    if (digits.startsWith('2540') && digits.length === 13 && (digits[4] === '7' || digits[4] === '1')) {
      digits = `254${digits.slice(4)}`;
    } else if (digits.startsWith('0') && digits.length >= 9 && digits.length <= 10) {
      digits = `${defaultCc}${digits.slice(1)}`;
    }
    const phoneJid = normalizePhoneJid(`${digits}@s.whatsapp.net`);
    const phoneNumber = extractPhoneDigits(phoneJid);
    if (!phoneJid || !phoneNumber) {
      skipped += 1;
      continue;
    }

    const displayName = sanitizeShortText(raw.name ?? '', 80) || null;
    const customNotes = sanitizeShortText(raw.customNotes ?? '', 300) || null;
    const watch =
      raw.statusWatchMode === 'watch' || raw.statusWatchMode === 'exclude' || raw.statusWatchMode === 'default'
        ? raw.statusWatchMode
        : undefined;

    const existing = deduped.get(phoneJid);
    if (!existing) {
      deduped.set(phoneJid, {
        phoneJid,
        phoneNumber,
        displayName,
        customNotes,
        statusWatchMode: watch,
      });
    } else {
      if (!existing.displayName && displayName) existing.displayName = displayName;
      if (!existing.customNotes && customNotes) existing.customNotes = customNotes;
      if (!existing.statusWatchMode && watch) existing.statusWatchMode = watch;
    }
  }

  let imported = 0;
  let updated = 0;
  const saved: Array<{ displayName: string | null; phoneNumber: string; primaryJid: string }> = [];

  for (const item of deduped.values()) {
    const mappedLid = await queryMappedLidForPn(pool, params.userId, item.phoneJid).catch(() => null);
    const res = await pool.query<{ inserted: boolean }>(
      `INSERT INTO whatsapp_contacts (
         id, user_id, session_id, primary_jid, lid_jid, phone_jid, phone_number,
         display_name, is_group, resolution_status, status_watch_mode, custom_notes, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, false, 'resolved', COALESCE($9, 'default'), $10, NOW())
       ON CONFLICT (user_id, primary_jid) DO UPDATE
       SET session_id = COALESCE(EXCLUDED.session_id, whatsapp_contacts.session_id),
           lid_jid = COALESCE(whatsapp_contacts.lid_jid, EXCLUDED.lid_jid),
           phone_jid = EXCLUDED.phone_jid,
           phone_number = EXCLUDED.phone_number,
           display_name = COALESCE(EXCLUDED.display_name, whatsapp_contacts.display_name),
           custom_notes = COALESCE(EXCLUDED.custom_notes, whatsapp_contacts.custom_notes),
           status_watch_mode = CASE WHEN $9 IS NOT NULL THEN $9 ELSE whatsapp_contacts.status_watch_mode END,
           resolution_status = 'resolved',
           updated_at = NOW()
       RETURNING (xmax = 0) AS inserted`,
      [
        crypto.randomUUID(),
        params.userId,
        params.sessionId ?? null,
        item.phoneJid,
        mappedLid,
        item.phoneJid,
        item.phoneNumber,
        item.displayName,
        item.statusWatchMode ?? null,
        item.customNotes,
      ]
    );
    if (res.rows[0]?.inserted) imported += 1;
    else updated += 1;
    saved.push({
      displayName: item.displayName,
      phoneNumber: item.phoneNumber,
      primaryJid: item.phoneJid,
    });
  }

  return {
    ok: true,
    imported,
    updated,
    skipped,
    totalProcessed: deduped.size,
    contacts: saved.slice(0, 100),
  };
}
