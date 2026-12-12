import crypto from 'node:crypto';
import zlib from 'node:zlib';
import type { Pool } from 'pg';
import { embedTextsViaOpenRouter, rerankChunksViaOpenRouter } from './openrouter-gateway.js';

export interface DocumentChunkItem {
  chunkIndex: number;
  pageNumber: number | null;
  content: string;
  contentHash: string;
  keywords: string[];
  tokenEstimate: number;
}

const STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for', 'of', 'with', 'by', 'from',
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did',
  'will', 'would', 'could', 'should', 'can', 'may', 'might', 'shall', 'it', 'its', 'this', 'that',
  'these', 'those', 'i', 'me', 'my', 'you', 'your', 'we', 'our', 'they', 'their', 'he', 'she',
  'his', 'her', 'what', 'which', 'who', 'whom', 'where', 'when', 'why', 'how', 'please', 'tell',
  'give', 'show', 'about', 'into', 'just', 'like', 'know', 'want', 'need', 'some', 'any', 'all',
  'not', 'no', 'yes', 'ok', 'okay', 'hi', 'hey', 'hello', 'sasa', 'niaje', 'mambo', 'vipi', 'poa',
]);

const GREETING_ONLY_RE =
  /^(?:hi+|hey+|hello+|yo+|sup|what'?s up|wsg|sasa|mambo|niaje|vipi|habari|ok|okay|cool|nice|great|thanks|thank you|ty|thx|asante|shukran|good\s*(?:morning|afternoon|evening|night)|morning|evening|gm|gn|haha+|hehe+|lol+|lmao+)[.!~👋😊🔥😂🤣❤️🙌✨\s]*$/i;

export function sha256Text(raw: string): string {
  return crypto.createHash('sha256').update(raw.trim().replace(/\s+/g, ' ')).digest('hex');
}

export function extractKeywords(text: string, maxKeywords = 24): string[] {
  const freq = new Map<string, number>();
  const words = text
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w) && !/^\d+$/.test(w));
  for (const w of words) {
    freq.set(w, (freq.get(w) || 0) + 1);
  }
  return Array.from(freq.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxKeywords)
    .map(([word]) => word);
}

/**
 * Local zero-credit PDF text extractor (handles uncompressed text streams & FlateDecode compressed streams).
 * Eliminates external OCR/LLM calls during document ingestion.
 */
export function extractPdfBufferText(pdfBuffer: Buffer): { text: string; pageCount: number } {
  if (!pdfBuffer || pdfBuffer.length === 0) return { text: '', pageCount: 0 };
  const latin = pdfBuffer.toString('latin1');
  const pageMatches = latin.match(/\/Type\s*\/Page\b(?!s)/g);
  const pageCount = pageMatches ? pageMatches.length : 1;

  const collectedFragments: string[] = [];

  const extractPdfOperators = (streamStr: string) => {
    // Match (text) Tj or [(text) ...] TJ operators
    const tjRegex = /\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g;
    let m: RegExpExecArray | null;
    while ((m = tjRegex.exec(streamStr)) !== null) {
      const cleaned = m[1]
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, ' ')
        .replace(/\\t/g, ' ')
        .replace(/\\([()\\])/g, '$1')
        .replace(/[^\x20-\x7E\n\r]/g, ' ')
        .trim();
      if (cleaned) collectedFragments.push(cleaned);
    }
    const tjArrRegex = /\[([^\]]+)\]\s*TJ/g;
    while ((m = tjArrRegex.exec(streamStr)) !== null) {
      const inner = m[1];
      const strParts: string[] = [];
      const innerRe = /\(([^()\\]*(?:\\.[^()\\]*)*)\)/g;
      let s: RegExpExecArray | null;
      while ((s = innerRe.exec(inner)) !== null) {
        strParts.push(
          s[1]
            .replace(/\\n/g, '\n')
            .replace(/\\r/g, ' ')
            .replace(/\\t/g, ' ')
            .replace(/\\([()\\])/g, '$1')
        );
      }
      const joined = strParts.join('').replace(/[^\x20-\x7E\n\r]/g, ' ').trim();
      if (joined) collectedFragments.push(joined);
    }
  };

  // Decompress FlateDecode streams locally using node:zlib
  const streamRegex = /<<([\s\S]*?)>>\s*stream\r?\n([\s\S]*?)endstream/g;
  let sm: RegExpExecArray | null;
  let streamHits = 0;
  while ((sm = streamRegex.exec(latin)) !== null && streamHits < 300) {
    streamHits += 1;
    const dict = sm[1] || '';
    const rawStream = sm[2] || '';
    if (/\/FlateDecode/i.test(dict)) {
      try {
        const compressed = Buffer.from(rawStream, 'latin1');
        const inflated = zlib.inflateSync(compressed).toString('utf8');
        extractPdfOperators(inflated);
      } catch {
        // Fallback: ignore corrupted stream chunk
      }
    } else {
      extractPdfOperators(rawStream);
    }
  }

  let extracted = collectedFragments.join(' ').replace(/\s+/g, ' ').trim();

  // Plain-text fallback for simple/uncompressed PDFs or UTF-8 embedded text
  if (extracted.length < 30) {
    const utfText = pdfBuffer.toString('utf8');
    const plainRuns: string[] =
      utfText.match(/[A-Za-z0-9][A-Za-z0-9 ,.;:!?'"()\-/%$@#&\n]{18,}/g) ?? [];
    const filtered = plainRuns.filter(
      (r) => !/^(?:obj|endobj|stream|endstream|xref|trailer|startxref|FlateDecode|Type\s+Catalog)/i.test(r.trim())
    );
    extracted = filtered.join('\n').replace(/\s+/g, ' ').trim();
  }

  return { text: extracted, pageCount };
}

/**
 * Deterministic paragraph/sentence document chunker with SHA-256 deduplication.
 */
export function chunkDocumentText(
  rawText: string,
  opts?: { chunkSize?: number; overlap?: number; maxChunks?: number }
): DocumentChunkItem[] {
  const chunkSize = Math.max(300, Math.min(2400, opts?.chunkSize ?? 1100));
  const overlap = Math.max(0, Math.min(350, opts?.overlap ?? 140));
  const maxChunks = Math.max(1, Math.min(250, opts?.maxChunks ?? 150));

  const clean = rawText.replace(/\r\n/g, '\n').replace(/\u0000/g, '').trim();
  if (!clean) return [];

  const paragraphs = clean
    .split(/\n{2,}/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter((p) => p.length > 0);

  const rawChunks: string[] = [];
  let buffer = '';

  const pushChunk = (text: string) => {
    const t = text.trim();
    if (t.length >= 12) rawChunks.push(t);
  };

  for (const para of paragraphs) {
    if (buffer.length + para.length + 1 <= chunkSize) {
      buffer = buffer ? `${buffer}\n${para}` : para;
      continue;
    }
    if (buffer) {
      pushChunk(buffer);
      const tail = overlap > 0 ? buffer.slice(-overlap) : '';
      buffer = tail ? `${tail} ${para}` : para;
    } else {
      buffer = para;
    }

    while (buffer.length > chunkSize) {
      let splitAt = buffer.lastIndexOf('. ', chunkSize);
      if (splitAt < chunkSize * 0.45) splitAt = buffer.lastIndexOf(' ', chunkSize);
      if (splitAt < chunkSize * 0.35) splitAt = chunkSize;
      const head = buffer.slice(0, splitAt + 1);
      pushChunk(head);
      const carry = overlap > 0 ? head.slice(-overlap) : '';
      buffer = `${carry ? carry + ' ' : ''}${buffer.slice(splitAt + 1)}`.trim();
    }
  }
  if (buffer) pushChunk(buffer);

  const seenHashes = new Set<string>();
  const chunks: DocumentChunkItem[] = [];
  for (const content of rawChunks) {
    if (chunks.length >= maxChunks) break;
    const hash = sha256Text(content);
    if (seenHashes.has(hash)) continue;
    seenHashes.add(hash);
    chunks.push({
      chunkIndex: chunks.length,
      pageNumber: null,
      content,
      contentHash: hash,
      keywords: extractKeywords(content),
      tokenEstimate: Math.max(1, Math.ceil(content.length / 3.8)),
    });
  }
  return chunks;
}

/**
 * Indexes a document into Neon (`bot_knowledge_docs` + `bot_knowledge_chunks`)
 * ONLY when its SHA-256 content hash changed. Unchanged documents skip re-chunking & embeddings completely (0 tokens).
 */
export async function indexDocumentWithChangeDetection(
  pool: Pool,
  params: {
    docId?: string;
    userId: string;
    title: string;
    fileName?: string;
    docType?: string;
    collection?: string;
    contentText?: string;
    pdfBuffer?: Buffer;
    generateEmbeddings?: boolean;
  }
): Promise<{
  ok: boolean;
  docId: string;
  changed: boolean;
  skipped: boolean;
  chunksCount: number;
  embeddingsGenerated: number;
  contentHash: string;
}> {
  let rawText = (params.contentText || '').trim();
  let pageCount = 1;
  if (!rawText && params.pdfBuffer) {
    const pdfOut = extractPdfBufferText(params.pdfBuffer);
    rawText = pdfOut.text;
    pageCount = pdfOut.pageCount;
  }

  const contentHash = sha256Text(rawText || params.title);
  const collection = (params.collection || 'general').trim().slice(0, 60) || 'general';
  const docType = (params.docType || (params.pdfBuffer ? 'pdf' : 'text')).trim().slice(0, 32) || 'text';
  const title = params.title.trim().slice(0, 180) || 'Untitled Knowledge';
  const fileName = (params.fileName || `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.txt`).slice(0, 180);

  // Detect unchanged document before doing any DB rewrites or embedding calls
  const existingRes = params.docId
    ? await pool
        .query<{ id: string; content_hash: string | null; chunk_count: number | null; status: string | null }>(
          `SELECT id::text AS id, content_hash, chunk_count, status FROM bot_knowledge_docs WHERE id = $1 AND user_id = $2 LIMIT 1`,
          [params.docId, params.userId]
        )
        .catch(() => ({ rows: [] as Array<{ id: string; content_hash: string | null; chunk_count: number | null; status: string | null }> }))
    : await pool
        .query<{ id: string; content_hash: string | null; chunk_count: number | null; status: string | null }>(
          `SELECT id::text AS id, content_hash, chunk_count, status FROM bot_knowledge_docs WHERE user_id = $1 AND LOWER(title) = LOWER($2) LIMIT 1`,
          [params.userId, title]
        )
        .catch(() => ({ rows: [] as Array<{ id: string; content_hash: string | null; chunk_count: number | null; status: string | null }> }));

  const existing = existingRes.rows[0];
  if (
    existing &&
    existing.content_hash === contentHash &&
    (existing.chunk_count ?? 0) > 0 &&
    existing.status === 'ready'
  ) {
    return {
      ok: true,
      docId: existing.id,
      changed: false,
      skipped: true,
      chunksCount: existing.chunk_count ?? 0,
      embeddingsGenerated: 0,
      contentHash,
    };
  }

  const chunks = chunkDocumentText(rawText);
  const docId = existing?.id || params.docId || crypto.randomUUID();
  const charCount = rawText.length;

  await pool.query(
    `INSERT INTO bot_knowledge_docs (
       id, user_id, title, file_name, doc_type, char_count, content_text,
       source_type, collection, status, page_count, chunk_count, content_hash, last_indexed_at, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'ready', $10, $11, $12, NOW(), NOW())
     ON CONFLICT (id) DO UPDATE SET
       title = EXCLUDED.title,
       file_name = EXCLUDED.file_name,
       doc_type = EXCLUDED.doc_type,
       char_count = EXCLUDED.char_count,
       content_text = EXCLUDED.content_text,
       collection = EXCLUDED.collection,
       status = 'ready',
       page_count = EXCLUDED.page_count,
       chunk_count = EXCLUDED.chunk_count,
       content_hash = EXCLUDED.content_hash,
       last_indexed_at = NOW(),
       updated_at = NOW()`,
    [
      docId,
      params.userId,
      title,
      fileName,
      docType,
      charCount,
      rawText.slice(0, 120_000),
      params.pdfBuffer ? 'pdf_local' : 'manual',
      collection,
      pageCount,
      chunks.length,
      contentHash,
    ]
  );

  // Optional zero-cost embeddings if an OpenRouter free embedding model exists
  let vectors: number[][] | null = null;
  if (params.generateEmbeddings !== false && chunks.length > 0 && chunks.length <= 24) {
    vectors = await embedTextsViaOpenRouter(pool, {
      userId: params.userId,
      texts: chunks.map((c) => c.content.slice(0, 1200)),
    }).catch(() => null);
  }

  await pool.query(`DELETE FROM bot_knowledge_chunks WHERE doc_id = $1`, [docId]).catch(() => {});

  for (let i = 0; i < chunks.length; i += 1) {
    const ch = chunks[i];
    const vec = vectors?.[i] && vectors[i].length > 0 ? vectors[i] : null;
    await pool
      .query(
        `INSERT INTO bot_knowledge_chunks (
           id, doc_id, user_id, chunk_index, page_number, collection, content, keywords, token_estimate, content_hash, embedding_json
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)`,
        [
          crypto.randomUUID(),
          docId,
          params.userId,
          ch.chunkIndex,
          ch.pageNumber ?? 1,
          collection,
          ch.content,
          ch.keywords.join(', '),
          ch.tokenEstimate,
          ch.contentHash,
          vec ? JSON.stringify(vec) : null,
        ]
      )
      .catch(() => {});
  }

  return {
    ok: true,
    docId,
    changed: true,
    skipped: false,
    chunksCount: chunks.length,
    embeddingsGenerated: vectors ? vectors.filter((v) => v.length > 0).length : 0,
    contentHash,
  };
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

/**
 * Relevance-gated RAG retriever:
 * - Returns '' immediately (0 tokens injected) on greetings/chitchat or zero-overlap queries.
 * - Combines weighted BM25 term matching + phrase match + optional cosine similarity / rerank.
 */
export async function retrieveRelevantKnowledge(
  pool: Pool,
  params: {
    userId: string;
    query: string;
    maxChars?: number;
    maxChunks?: number;
    useOptionalRerank?: boolean;
  }
): Promise<string> {
  const maxChars = Math.max(400, Math.min(6000, params.maxChars ?? 3600));
  const maxChunks = Math.max(1, Math.min(6, params.maxChunks ?? 4));
  const cleanQuery = params.query.trim();
  if (!cleanQuery) return '';

  const wordCount = cleanQuery.split(/\s+/).filter(Boolean).length;
  if (wordCount <= 4 && GREETING_ONLY_RE.test(cleanQuery)) {
    return '';
  }

  const terms = extractKeywords(cleanQuery, 16);
  if (terms.length === 0) {
    return '';
  }

  const chunkRows = await pool
    .query<Record<string, unknown>>(
      `SELECT d.title, COALESCE(d.doc_type, 'doc') AS doc_type,
              c.content, c.keywords, c.embedding_json, c.content_hash
       FROM bot_knowledge_chunks c
       INNER JOIN bot_knowledge_docs d ON d.id = c.doc_id
       WHERE d.user_id = $1 AND COALESCE(d.status, 'ready') = 'ready'
       ORDER BY c.created_at DESC
       LIMIT 250`,
      [params.userId]
    )
    .catch(() => ({ rows: [] as Array<Record<string, unknown>> }));

  let rawCandidates: Array<{
    title: string;
    docType: string;
    content: string;
    keywords: string[];
    embedding: number[] | null;
    contentHash: string;
  }> = chunkRows.rows
    .map((r) => ({
      title: String(r.title || 'Knowledge'),
      docType: String(r.doc_type || 'doc'),
      content: String(r.content ?? r.content_text ?? r.text ?? '').trim(),
      keywords: Array.isArray(r.keywords)
        ? r.keywords.map(String)
        : typeof r.keywords === 'string'
          ? r.keywords
              .split(/[,\s]+/)
              .map((s) => s.trim())
              .filter(Boolean)
          : [],
      embedding: Array.isArray(r.embedding_json) ? r.embedding_json.map(Number) : null,
      contentHash: String(r.content_hash || ''),
    }))
    .filter((c) => c.content.length > 0);

  if (rawCandidates.length === 0) {
    const docsRes = await pool
      .query<{ title: string; doc_type: string; content_text: string }>(
        `SELECT title, COALESCE(doc_type, 'doc') AS doc_type, content_text
         FROM bot_knowledge_docs
         WHERE user_id = $1 AND COALESCE(status, 'ready') = 'ready'
         ORDER BY created_at DESC
         LIMIT 25`,
        [params.userId]
      )
      .catch(() => ({ rows: [] as Array<{ title: string; doc_type: string; content_text: string }> }));

    for (const doc of docsRes.rows) {
      for (const ch of chunkDocumentText(doc.content_text, { maxChunks: 12 })) {
        rawCandidates.push({
          title: doc.title,
          docType: doc.doc_type,
          content: ch.content,
          keywords: ch.keywords,
          embedding: null,
          contentHash: ch.contentHash,
        });
      }
    }
  }

  if (rawCandidates.length === 0) return '';

  // Deduplicate identical chunk hashes across multiple docs
  const seenContent = new Set<string>();
  rawCandidates = rawCandidates.filter((c) => {
    const h = c.contentHash || sha256Text(c.content);
    if (seenContent.has(h)) return false;
    seenContent.add(h);
    return true;
  });

  const lowerQuery = cleanQuery.toLowerCase();
  const hasEmbeddings = rawCandidates.some((c) => c.embedding && c.embedding.length > 0);
  let queryVec: number[] | null = null;
  if (hasEmbeddings) {
    const vecs = await embedTextsViaOpenRouter(pool, { userId: params.userId, texts: [cleanQuery] }).catch(() => null);
    queryVec = vecs?.[0] && vecs[0].length > 0 ? vecs[0] : null;
  }

  const scored = rawCandidates
    .map((c) => {
      const hay = `${c.title} ${c.content}`.toLowerCase();
      const titleLower = c.title.toLowerCase();
      let score = 0;

      for (const term of terms) {
        if (titleLower.includes(term)) score += 2.2;
        if (c.keywords.includes(term)) score += 1.6;
        else if (hay.includes(term)) score += 1.1;
      }

      if (lowerQuery.length >= 6 && hay.includes(lowerQuery)) {
        score += 3.0;
      }

      if (queryVec && c.embedding && c.embedding.length === queryVec.length) {
        const sim = cosineSimilarity(queryVec, c.embedding);
        if (sim > 0.35) score += sim * 4.5;
      }

      return { item: c, score };
    })
    // Critical credit optimization: strictly require positive relevance (> 0.8) so unrelated turns get 0 doc tokens
    .filter((entry) => entry.score >= 1.0)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) return '';

  let ordered = scored.slice(0, Math.min(10, scored.length)).map((s) => s.item);

  if (params.useOptionalRerank !== false && ordered.length > 4) {
    const rerankIdx = await rerankChunksViaOpenRouter(pool, {
      userId: params.userId,
      query: cleanQuery,
      documents: ordered.map((o) => `${o.title}: ${o.content}`),
      topN: maxChunks,
    }).catch(() => null);
    if (rerankIdx && rerankIdx.length > 0) {
      ordered = rerankIdx.map((idx) => ordered[idx]).filter(Boolean);
    }
  }

  let out = '';
  let budget = maxChars;
  let taken = 0;
  for (const item of ordered) {
    if (budget <= 120 || taken >= maxChunks) break;
    const excerpt = item.content.slice(0, Math.min(1300, budget)).trim();
    if (!excerpt) continue;
    out += `\n[${item.docType.toUpperCase()}: ${item.title}]\n${excerpt}\n`;
    budget -= excerpt.length + 24;
    taken += 1;
  }

  return out.trim();
}
