import crypto from 'node:crypto';
import type { Pool } from 'pg';
import { indexDocumentWithChangeDetection } from './knowledge-rag.js';
import { logger } from '../lib/logger.js';
import { sanitizeShortText } from './behavior-store.js';
import { recordWorkerActivity } from './worker-activity.js';

export interface MemoryPdfRecord {
  id: string;
  userId: string;
  remoteJid: string;
  contactName: string | null;
  title: string;
  contentText: string;
  contentHash: string;
  factsCount: number;
  byteSize: number;
  lastConsolidatedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface MemoryPdfDownload extends MemoryPdfRecord {
  pdfBuffer: Buffer;
}

export interface MemoryConsolidationRunResult {
  ok: boolean;
  skippedBusy: boolean;
  reason?: string;
  scanned: number;
  updated: number;
  skippedUnchanged: number;
  errors: number;
}

function toAsciiPdfSafe(input: string): string {
  return String(input || '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2022/g, '*')
    .replace(/[^\x20-\x7E\n]/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function escapePdfLiteral(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function wrapLine(text: string, maxChars = 84): string[] {
  const clean = toAsciiPdfSafe(text);
  if (!clean) return [''];
  if (clean.length <= maxChars) return [clean];

  const out: string[] = [];
  const words = clean.split(' ');
  let cur = '';
  for (const w of words) {
    if (!w) continue;
    if (w.length > maxChars) {
      if (cur) {
        out.push(cur);
        cur = '';
      }
      for (let i = 0; i < w.length; i += maxChars) {
        out.push(w.slice(i, i + maxChars));
      }
      continue;
    }
    const candidate = cur ? `${cur} ${w}` : w;
    if (candidate.length <= maxChars) {
      cur = candidate;
    } else {
      if (cur) out.push(cur);
      cur = w;
    }
  }
  if (cur) out.push(cur);
  return out.length > 0 ? out : [''];
}

/**
 * Generates a pure-TypeScript multi-page %PDF-1.4 document with Helvetica Type1 text operators
 * so both standard PDF viewers and local extractPdfBufferText() read every line accurately.
 */
export function buildMemoryPdfBuffer(params: {
  title: string;
  subtitle?: string;
  sections: Array<{ heading: string; lines: string[] }>;
}): Buffer {
  const titleLine = toAsciiPdfSafe(params.title || 'AI Contact Memory Dossier').slice(0, 88);
  const subtitleLine = toAsciiPdfSafe(params.subtitle || '').slice(0, 96);

  type RenderLine = { text: string; bold: boolean; gapAfter?: number };
  const allLines: RenderLine[] = [{ text: titleLine, bold: true, gapAfter: 2 }];
  if (subtitleLine) {
    allLines.push({ text: subtitleLine, bold: false, gapAfter: 6 });
  }
  allLines.push({ text: '--------------------------------------------------------------------------------', bold: false, gapAfter: 4 });

  for (const sec of params.sections) {
    const cleanLines = sec.lines.map((l) => toAsciiPdfSafe(l)).filter(Boolean);
    if (cleanLines.length === 0) continue;
    allLines.push({ text: toAsciiPdfSafe(sec.heading).toUpperCase(), bold: true });
    for (const rawLine of cleanLines) {
      for (const wrapped of wrapLine(rawLine, 84)) {
        allLines.push({ text: wrapped, bold: false });
      }
    }
    allLines.push({ text: '', bold: false, gapAfter: 4 });
  }

  const linesPerPage = 46;
  const pages: RenderLine[][] = [];
  for (let i = 0; i < allLines.length; i += linesPerPage) {
    pages.push(allLines.slice(i, i + linesPerPage));
  }
  if (pages.length === 0) {
    pages.push([{ text: titleLine, bold: true }]);
  }

  // Object layout:
  // 1: Catalog
  // 2: Pages
  // 3: Font F1 Helvetica
  // 4: Font F2 Helvetica-Bold
  // Then per page (i = 0..N-1):
  //   5 + i*2: Page object
  //   6 + i*2: Content stream object
  const pageCount = pages.length;
  const pageObjIds: number[] = [];
  const objects: Array<{ id: number; body: string }> = [];

  for (let i = 0; i < pageCount; i += 1) {
    const pageId = 5 + i * 2;
    const contentId = pageId + 1;
    pageObjIds.push(pageId);

    const ops: string[] = ['BT', '/F1 10 Tf', '48 756 Td', '14 TL'];
    let curBold = false;
    for (const row of pages[i]) {
      if (row.bold !== curBold) {
        curBold = row.bold;
        ops.push(curBold ? '/F2 11 Tf' : '/F1 10 Tf');
      }
      if (row.text) {
        ops.push(`(${escapePdfLiteral(row.text)}) Tj`);
      }
      ops.push('T*');
    }
    ops.push('ET');
    const streamStr = ops.join('\n') + '\n';

    objects.push({
      id: pageId,
      body:
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ` +
        `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>`,
    });
    objects.push({
      id: contentId,
      body: `<< /Length ${Buffer.byteLength(streamStr, 'latin1')} >>\nstream\n${streamStr}endstream`,
    });
  }

  const allObjs: Array<{ id: number; body: string }> = [
    { id: 1, body: '<< /Type /Catalog /Pages 2 0 R >>' },
    {
      id: 2,
      body: `<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageCount} >>`,
    },
    { id: 3, body: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>' },
    { id: 4, body: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>' },
    ...objects,
  ].sort((a, b) => a.id - b.id);

  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n%UltimateBotMemory\n', 'latin1')];
  let offset = chunks[0].length;
  const offsets: number[] = [0];

  for (const obj of allObjs) {
    offsets[obj.id] = offset;
    const block = Buffer.from(`${obj.id} 0 obj\n${obj.body}\nendobj\n`, 'latin1');
    chunks.push(block);
    offset += block.length;
  }

  const xrefOffset = offset;
  const xrefLines = [`xref\n0 ${allObjs.length + 1}`, '0000000000 65535 f '];
  for (let i = 1; i <= allObjs.length; i += 1) {
    xrefLines.push(`${String(offsets[i] || 0).padStart(10, '0')} 00000 n `);
  }
  const trailer =
    `${xrefLines.join('\n')}\n` +
    `trailer\n<< /Size ${allObjs.length + 1} /Root 1 0 R >>\n` +
    `startxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(Buffer.from(trailer, 'latin1'));

  return Buffer.concat(chunks);
}

function deterministicUuidForMemory(userId: string, remoteJid: string): string {
  const hex = crypto.createHash('sha256').update(`memory_pdf::${userId}::${remoteJid}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function extractDeterministicMemoryFacts(messages: Array<{ direction: string; content: string }>): string[] {
  const facts: string[] = [];
  const seen = new Set<string>();
  const relStopwords = /^(?:is|was|has|had|said|told|went|just|and|or|but|likes|loves|hates|always|never|wants|needs|got|did|does|can|will|would|the|this|that|very|really|also|too|now|here|there|my|me|he|she|they|we|you|him|her)$/i;
  const relMap: Record<string, string> = {
    bro: 'Brother',
    brother: 'Brother',
    sis: 'Sister',
    sister: 'Sister',
    mom: 'Mom',
    mum: 'Mom',
    mother: 'Mother',
    dad: 'Dad',
    father: 'Father',
    gf: 'Girlfriend',
    girlfriend: 'Girlfriend',
    bf: 'Boyfriend',
    boyfriend: 'Boyfriend',
    wife: 'Wife',
    husband: 'Husband',
    partner: 'Partner',
    boss: 'Boss',
    friend: 'Friend',
    bestie: 'Bestie',
    cousin: 'Cousin',
    roommate: 'Roommate',
    mentor: 'Mentor',
  };

  const addFact = (raw: string) => {
    const clean = sanitizeShortText(raw, 110);
    if (!clean || clean.length < 4) return;
    const norm = clean.toLowerCase();
    if (seen.has(norm)) return;
    seen.add(norm);
    facts.push(clean);
  };

  for (const msg of messages) {
    if (msg.direction !== 'inbound') continue;
    const text = (msg.content || '').trim();
    if (!text || text.length < 6 || text.startsWith('.') || text.startsWith('!')) continue;

    const nameM = text.match(/\b(?:my name is|call me|i am called|i go by|jina langu ni)\s+([a-z][a-z' -]{1,28})/i);
    if (nameM?.[1]) addFact(`Preferred name: ${nameM[1].trim()}`);

    const cityM = text.match(/\b(?:i live in|i stay in|i am from|based in|natoka|naishi)\s+([a-z0-9 ,'-]{2,36})/i);
    if (cityM?.[1]) addFact(`Location: ${cityM[1].trim()}`);

    const workM = text.match(/\b(?:i work as|i work at|my job is|i study|i am studying|student at|i run a)\s+([^.!?\n]{3,56})/i);
    if (workM?.[1]) addFact(`Work/Study: ${workM[1].trim()}`);

    const ageM = text.match(/\b(?:i am|i'?m|turning)\s+(\d{1,2})\s*(?:years?\s+old|yrs?\s+old|yo)\b/i);
    if (ageM?.[1]) {
      const ageNum = Number(ageM[1]);
      if (ageNum >= 10 && ageNum <= 99) addFact(`Age: ${ageNum}`);
    }

    const bdayM = text.match(/\b(?:my birthday is|born on)\s+([^.!?\n]{3,36})/i);
    if (bdayM?.[1]) addFact(`Birthday: ${bdayM[1].trim()}`);

    const goalM = text.match(/\b(?:my goal is|i'?m working on|i am working on|planning to|saving for)\s+([^.!?\n]{3,56})/i);
    if (goalM?.[1]) addFact(`Goal: ${goalM[1].trim()}`);

    const prefM = text.match(/\b(?:i really love|i love|my favorite is|i prefer|napenda|i hate|i dislike|sipendi)\s+([^.!?\n]{3,56})/i);
    if (prefM?.[0]) addFact(`Preference: ${prefM[0].trim()}`);

    const relRegex = /\b[Mm]y\s+(bro(?:ther)?|sis(?:ter)?|mom|mum|mother|dad|father|gf|girlfriend|bf|boyfriend|wife|husband|partner|boss|friend|bestie|cousin|roommate|mentor)\s+(?:is\s+|named\s+|called\s+)?([A-Z][a-z]{1,18})\b/g;
    let rm: RegExpExecArray | null;
    while ((rm = relRegex.exec(text)) !== null) {
      const person = rm[2].trim();
      if (relStopwords.test(person)) continue;
      addFact(`${relMap[rm[1].toLowerCase()] || rm[1]}: ${person}`);
    }

    const rememberM = text.match(/\b(?:remember that|don't forget|please note)\s+([^.!?\n]{4,96})/i);
    if (rememberM?.[1]) addFact(`Note: ${rememberM[1].trim()}`);
  }

  return facts.slice(0, 16);
}

export async function consolidateContactMemoryToPdf(
  pool: Pool,
  params: { userId: string; remoteJid: string; generateEmbeddings?: boolean }
): Promise<{
  ok: boolean;
  updated: boolean;
  skippedUnchanged: boolean;
  record?: MemoryPdfRecord;
}> {
  const [profileRes, contactRes, msgsRes, personalityRes] = await Promise.all([
    pool
      .query<{
        display_name: string | null;
        day_mood: string | null;
        emotional_state: string | null;
        personality_notes: string | null;
        likes: unknown;
        dislikes: unknown;
        facts: unknown;
        admin_notes: string | null;
        interactions_count: number | null;
        last_seen_at: Date | null;
      }>(
        `SELECT display_name, day_mood, emotional_state, personality_notes, likes, dislikes, facts, admin_notes, interactions_count, last_seen_at
         FROM bot_contact_profiles
         WHERE user_id = $1 AND remote_jid = $2
         LIMIT 1`,
        [params.userId, params.remoteJid]
      )
      .catch(() => ({ rows: [] as Array<never> })),
    pool
      .query<{
        display_name: string | null;
        phone_number: string | null;
        custom_notes: string | null;
      }>(
        `SELECT display_name, phone_number, custom_notes
         FROM whatsapp_contacts
         WHERE user_id = $1 AND primary_jid = $2
         LIMIT 1`,
        [params.userId, params.remoteJid]
      )
      .catch(() => ({ rows: [] as Array<never> })),
    pool
      .query<{ direction: string; content: string; created_at: Date }>(
        `SELECT direction, content, created_at
         FROM bot_messages
         WHERE user_id = $1 AND remote_jid = $2
         ORDER BY created_at DESC
         LIMIT 36`,
        [params.userId, params.remoteJid]
      )
      .catch(() => ({ rows: [] as Array<never> })),
    pool
      .query<{ personality_studio: unknown }>(
        `SELECT personality_studio FROM bot_personalities WHERE user_id = $1 LIMIT 1`,
        [params.userId]
      )
      .catch(() => ({ rows: [] as Array<never> })),
  ]);

  const profile = profileRes.rows[0];
  const contact = contactRes.rows[0];
  const messages = [...msgsRes.rows].reverse();

  const toStringArr = (v: unknown): string[] =>
    Array.isArray(v) ? v.map((x) => String(x || '').trim()).filter(Boolean) : [];

  const likes = toStringArr(profile?.likes);
  const dislikes = toStringArr(profile?.dislikes);
  const storedFacts = toStringArr(profile?.facts);
  const minedFacts = extractDeterministicMemoryFacts(messages);
  const mergedFacts = Array.from(new Set([...storedFacts, ...minedFacts])).slice(0, 30);

  let studioSummary = '';
  const studioRaw = personalityRes.rows[0]?.personality_studio;
  const studioObj =
    studioRaw && typeof studioRaw === 'string'
      ? (() => {
          try {
            return JSON.parse(studioRaw) as Record<string, unknown>;
          } catch {
            return null;
          }
        })()
      : (studioRaw as Record<string, unknown> | null);

  if (studioObj && typeof studioObj === 'object' && studioObj.conversationSummaries) {
    const summaries = studioObj.conversationSummaries as Record<string, { summary?: string }>;
    const bare = params.remoteJid.split('@')[0];
    studioSummary = String(summaries[params.remoteJid]?.summary || summaries[bare]?.summary || '').trim();
  }

  const contactName =
    sanitizeShortText(profile?.display_name || contact?.display_name, 80) ||
    contact?.phone_number ||
    params.remoteJid.split('@')[0];

  const totalSignalCount =
    likes.length +
    dislikes.length +
    mergedFacts.length +
    (studioSummary ? 1 : 0) +
    (profile?.admin_notes ? 1 : 0) +
    (contact?.custom_notes ? 1 : 0);

  // Only build PDFs when there is meaningful remembered info or at least 3 exchanged turns
  if (totalSignalCount === 0 && messages.length < 3) {
    return { ok: true, updated: false, skippedUnchanged: false };
  }

  const recentInboundHighlights = messages
    .filter((m) => m.direction === 'inbound' && m.content && !m.content.startsWith('.'))
    .slice(-6)
    .map((m) => `- ${sanitizeShortText(m.content, 150)}`);

  const sections: Array<{ heading: string; lines: string[] }> = [
    {
      heading: 'Contact Identity & Mood Baseline',
      lines: [
        `Name: ${contactName}`,
        `WhatsApp ID: ${params.remoteJid}`,
        contact?.phone_number ? `Phone: +${contact.phone_number}` : '',
        profile?.day_mood ? `Recent Mood: ${profile.day_mood}` : '',
        profile?.emotional_state ? `Emotional Read: ${profile.emotional_state}` : '',
        profile?.personality_notes ? `Communication Style: ${profile.personality_notes}` : '',
        profile?.admin_notes ? `Owner Note: ${profile.admin_notes}` : '',
        contact?.custom_notes ? `Directory Note: ${contact.custom_notes}` : '',
      ].filter(Boolean),
    },
    {
      heading: 'Saved Preferences & Remembered Facts',
      lines: [
        likes.length ? `Likes: ${likes.join(', ')}` : '',
        dislikes.length ? `Dislikes: ${dislikes.join(', ')}` : '',
        ...mergedFacts.map((f) => `* ${f}`),
      ].filter(Boolean),
    },
    {
      heading: 'Rolling Conversation Summary',
      lines: studioSummary ? [studioSummary] : [],
    },
    {
      heading: 'Recent Key User Messages',
      lines: recentInboundHighlights,
    },
  ];

  const canonicalText = sections
    .map((s) => `${s.heading}\n${s.lines.join('\n')}`)
    .filter((block) => block.trim().length > 0)
    .join('\n\n')
    .trim();

  const contentHash = crypto.createHash('sha256').update(canonicalText).digest('hex');

  const existingRes = await pool
    .query<{ id: string; content_hash: string; last_consolidated_at: Date; created_at: Date; updated_at: Date; byte_size: number; facts_count: number; title: string }>(
      `SELECT id::text AS id, content_hash, last_consolidated_at, created_at, updated_at, byte_size, facts_count, title
       FROM bot_memory_pdfs
       WHERE user_id = $1 AND remote_jid = $2
       LIMIT 1`,
      [params.userId, params.remoteJid]
    )
    .catch(() => ({ rows: [] as Array<never> }));

  const existing = existingRes.rows[0];
  if (existing && existing.content_hash === contentHash) {
    return {
      ok: true,
      updated: false,
      skippedUnchanged: true,
      record: {
        id: existing.id,
        userId: params.userId,
        remoteJid: params.remoteJid,
        contactName,
        title: existing.title,
        contentText: canonicalText,
        contentHash,
        factsCount: existing.facts_count,
        byteSize: existing.byte_size,
        lastConsolidatedAt: existing.last_consolidated_at.toISOString(),
        createdAt: existing.created_at.toISOString(),
        updatedAt: existing.updated_at.toISOString(),
      },
    };
  }

  const title = `Memory Dossier: ${contactName}`.slice(0, 140);
  const compactText = canonicalText.slice(0, 6000);
  // Store empty pdf_b64 to avoid duplicating binary PDF base64 in limited PostgreSQL storage;
  // getMemoryPdfById regenerates the exact PDF on demand from content_text.
  const pdfBuffer = buildMemoryPdfBuffer({
    title,
    subtitle: `Contact ${params.remoteJid} | Synced from AI Long-Term Memory`,
    sections,
  });
  const factsCount = mergedFacts.length + likes.length + dislikes.length;
  const pdfId = existing?.id || deterministicUuidForMemory(params.userId, params.remoteJid);

  const savedRes = await pool.query<{
    id: string;
    last_consolidated_at: Date;
    created_at: Date;
    updated_at: Date;
  }>(
    `INSERT INTO bot_memory_pdfs (
       id, user_id, remote_jid, contact_name, title, content_text, content_hash,
       pdf_b64, facts_count, byte_size, last_consolidated_at, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, '', $8, $9, NOW(), NOW())
     ON CONFLICT (user_id, remote_jid) DO UPDATE SET
       contact_name = EXCLUDED.contact_name,
       title = EXCLUDED.title,
       content_text = EXCLUDED.content_text,
       content_hash = EXCLUDED.content_hash,
       pdf_b64 = '',
       facts_count = EXCLUDED.facts_count,
       byte_size = EXCLUDED.byte_size,
       last_consolidated_at = NOW(),
       updated_at = NOW()
     RETURNING id::text AS id, last_consolidated_at, created_at, updated_at`,
    [
      pdfId,
      params.userId,
      params.remoteJid,
      contactName,
      title,
      compactText,
      contentHash,
      factsCount,
      pdfBuffer.length,
    ]
  );

  // Index into Neon knowledge chunks (0 AI tokens — local keyword/BM25 retrieval)
  const docId = deterministicUuidForMemory(params.userId, params.remoteJid);
  await indexDocumentWithChangeDetection(pool, {
    docId,
    userId: params.userId,
    title,
    fileName: `memory_${params.remoteJid.replace(/[^a-zA-Z0-9._-]/g, '_')}.pdf`,
    docType: 'memory_pdf',
    collection: 'ai_memory',
    contentText: canonicalText,
    generateEmbeddings: Boolean(params.generateEmbeddings),
  }).catch((err) => {
    logger.warn({ err, remoteJid: params.remoteJid }, 'Failed indexing memory PDF into bot_knowledge_chunks');
  });

  const savedRow = savedRes.rows[0];
  return {
    ok: true,
    updated: true,
    skippedUnchanged: false,
    record: {
      id: savedRow.id,
      userId: params.userId,
      remoteJid: params.remoteJid,
      contactName,
      title,
      contentText: canonicalText,
      contentHash,
      factsCount,
      byteSize: pdfBuffer.length,
      lastConsolidatedAt: savedRow.last_consolidated_at.toISOString(),
      createdAt: savedRow.created_at.toISOString(),
      updatedAt: savedRow.updated_at.toISOString(),
    },
  };
}

export async function runIdleMemoryPdfConsolidation(
  pool: Pool,
  options?: {
    isWorkerBusy?: () => boolean;
    force?: boolean;
    userId?: string;
    maxPerCycle?: number;
  }
): Promise<MemoryConsolidationRunResult> {
  if (!options?.force && options?.isWorkerBusy?.()) {
    return {
      ok: true,
      skippedBusy: true,
      reason: 'Worker is currently processing live AI replies or inbound traffic',
      scanned: 0,
      updated: 0,
      skippedUnchanged: 0,
      errors: 0,
    };
  }

  const limit = Math.max(1, Math.min(40, options?.maxPerCycle ?? 15));
  const candidateRows = await pool
    .query<{ user_id: string; remote_jid: string }>(
      `SELECT DISTINCT ON (src.user_id, src.remote_jid) src.user_id::text AS user_id, src.remote_jid
       FROM (
         SELECT p.user_id::text AS user_id, p.remote_jid, p.updated_at
         FROM bot_contact_profiles p
         WHERE ($1::text IS NULL OR p.user_id::text = $1)
           AND p.remote_jid NOT LIKE '%@g.us'
         UNION ALL
         SELECT m.user_id::text AS user_id, m.remote_jid, MAX(m.created_at) AS updated_at
         FROM bot_messages m
         WHERE ($1::text IS NULL OR m.user_id::text = $1)
           AND m.remote_jid NOT LIKE '%@g.us'
           AND m.remote_jid <> 'status@broadcast'
         GROUP BY m.user_id, m.remote_jid
         HAVING COUNT(*) >= 3
       ) src
       ORDER BY src.user_id, src.remote_jid, src.updated_at DESC
       LIMIT $2`,
      [options?.userId || null, limit]
    )
    .catch(() => ({ rows: [] as Array<{ user_id: string; remote_jid: string }> }));

  let updated = 0;
  let skippedUnchanged = 0;
  let errors = 0;

  for (const row of candidateRows.rows) {
    if (!options?.force && options?.isWorkerBusy?.()) {
      break;
    }
    try {
      const res = await consolidateContactMemoryToPdf(pool, {
        userId: row.user_id,
        remoteJid: row.remote_jid,
        generateEmbeddings: false,
      });
      if (res.updated) updated += 1;
      else if (res.skippedUnchanged) skippedUnchanged += 1;
    } catch {
      errors += 1;
    }
  }

  if (updated > 0) {
    recordWorkerActivity({
      category: 'system',
      summary: `Consolidated ${updated} AI Memory PDF(s) while idle`,
      detail: `Scanned ${candidateRows.rows.length}, unchanged ${skippedUnchanged}`,
      ok: true,
    });
  }

  return {
    ok: true,
    skippedBusy: false,
    scanned: candidateRows.rows.length,
    updated,
    skippedUnchanged,
    errors,
  };
}

export async function listMemoryPdfs(
  pool: Pool,
  options?: { userId?: string; limit?: number }
): Promise<MemoryPdfRecord[]> {
  const limit = Math.max(1, Math.min(200, options?.limit ?? 60));
  const res = await pool
    .query<{
      id: string;
      user_id: string;
      remote_jid: string;
      contact_name: string | null;
      title: string;
      content_text: string;
      content_hash: string;
      facts_count: number;
      byte_size: number;
      last_consolidated_at: Date;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT id::text AS id, user_id::text AS user_id, remote_jid, contact_name, title, content_text, content_hash,
              facts_count, byte_size, last_consolidated_at, created_at, updated_at
       FROM bot_memory_pdfs
       WHERE ($1::text IS NULL OR user_id::text = $1)
       ORDER BY last_consolidated_at DESC
       LIMIT $2`,
      [options?.userId || null, limit]
    )
    .catch(() => ({ rows: [] as Array<never> }));

  return res.rows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    remoteJid: r.remote_jid,
    contactName: r.contact_name,
    title: r.title,
    contentText: r.content_text,
    contentHash: r.content_hash,
    factsCount: Number(r.facts_count || 0),
    byteSize: Number(r.byte_size || 0),
    lastConsolidatedAt: r.last_consolidated_at.toISOString(),
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  }));
}

export async function getMemoryPdfById(
  pool: Pool,
  id: string,
  userId?: string
): Promise<MemoryPdfDownload | null> {
  const res = await pool
    .query<{
      id: string;
      user_id: string;
      remote_jid: string;
      contact_name: string | null;
      title: string;
      content_text: string;
      content_hash: string;
      pdf_b64: string;
      facts_count: number;
      byte_size: number;
      last_consolidated_at: Date;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT id::text AS id, user_id::text AS user_id, remote_jid, contact_name, title, content_text, content_hash,
              pdf_b64, facts_count, byte_size, last_consolidated_at, created_at, updated_at
       FROM bot_memory_pdfs
       WHERE id::text = $1 AND ($2::text IS NULL OR user_id::text = $2)
       LIMIT 1`,
      [id, userId || null]
    )
    .catch(() => ({ rows: [] as Array<never> }));

  const row = res.rows[0];
  if (!row) return null;
  const pdfBuffer =
    row.pdf_b64 && row.pdf_b64.length > 0
      ? Buffer.from(row.pdf_b64, 'base64')
      : buildMemoryPdfBuffer({
          title: row.title || `Memory Dossier: ${row.contact_name || row.remote_jid}`,
          subtitle: `Contact ${row.remote_jid} | Generated on demand`,
          sections: [
            {
              heading: 'Long-Term Memory Notes',
              lines: (row.content_text || '').split(/\r?\n/).filter(Boolean).slice(0, 120),
            },
          ],
        });
  return {
    id: row.id,
    userId: row.user_id,
    remoteJid: row.remote_jid,
    contactName: row.contact_name,
    title: row.title,
    contentText: row.content_text,
    contentHash: row.content_hash,
    factsCount: Number(row.facts_count || 0),
    byteSize: pdfBuffer.length,
    lastConsolidatedAt: row.last_consolidated_at.toISOString(),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    pdfBuffer,
  };
}

let idleMemoryLoopTimer: NodeJS.Timeout | null = null;
let idleMemoryLoopInFlight = false;

export function startIdleMemoryPdfLoop(
  pool: Pool,
  options: {
    isLeader: () => boolean;
    isWorkerBusy: () => boolean;
    intervalMs?: number;
  }
) {
  stopIdleMemoryPdfLoop();
  const intervalMs = Math.max(30_000, options.intervalMs ?? 90_000);
  idleMemoryLoopTimer = setInterval(() => {
    if (idleMemoryLoopInFlight || !options.isLeader() || options.isWorkerBusy()) {
      return;
    }
    idleMemoryLoopInFlight = true;
    void runIdleMemoryPdfConsolidation(pool, {
      isWorkerBusy: options.isWorkerBusy,
      maxPerCycle: 10,
    })
      .catch(() => {})
      .finally(() => {
        idleMemoryLoopInFlight = false;
      });
  }, intervalMs);
  idleMemoryLoopTimer.unref();
}

export function stopIdleMemoryPdfLoop() {
  if (idleMemoryLoopTimer) {
    clearInterval(idleMemoryLoopTimer);
    idleMemoryLoopTimer = null;
  }
}
