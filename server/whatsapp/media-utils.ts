import dns from 'node:dns/promises';
import net from 'node:net';
import zlib from 'node:zlib';

export function isPrivateIpAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const p = ip.split('.').map(Number);
    if (p.length !== 4 || p.some((n) => Number.isNaN(n))) return true;
    const [a, b] = p;
    return (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  const l = ip.toLowerCase();
  return (
    l === '::1' ||
    l === '::' ||
    l.startsWith('fc') ||
    l.startsWith('fd') ||
    l.startsWith('fe80') ||
    l.startsWith('::ffff:127.') ||
    l.startsWith('::ffff:10.') ||
    l.startsWith('::ffff:192.168.') ||
    l.startsWith('::ffff:169.254.')
  );
}

export async function assertSafeRemoteUrl(rawUrl: string): Promise<URL> {
  const u = new URL(rawUrl.trim());
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are allowed.');
  }
  const host = u.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Local or internal hostnames are not allowed.');
  }
  if (net.isIP(host) && isPrivateIpAddress(host)) {
    throw new Error('Private or loopback IP addresses are not allowed.');
  }
  const records: Array<{ address: string; family: number }> = await dns
    .lookup(host, { all: true })
    .catch(() => []);
  if (records.length === 0 || records.some((r) => isPrivateIpAddress(r.address))) {
    throw new Error('Hostname failed public DNS resolution.');
  }
  return u;
}

export async function fetchPublicMediaBytes(
  rawUrl: string,
  maxBytes = 16 * 1024 * 1024,
  redirectsLeft = 3
): Promise<{ buffer: Buffer; mimeType: string }> {
  const safeUrl = await assertSafeRemoteUrl(rawUrl);
  const res = await fetch(safeUrl.toString(), {
    redirect: 'manual',
    headers: { 'User-Agent': 'UltimateBot/2.0 (+https://ultimatebot.vercel.app)' },
    signal: AbortSignal.timeout(20_000),
  });

  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get('location');
    if (loc && redirectsLeft > 0) {
      return fetchPublicMediaBytes(new URL(loc, safeUrl).toString(), maxBytes, redirectsLeft - 1);
    }
    throw new Error('Too many redirects fetching remote media.');
  }

  if (!res.ok) {
    throw new Error(`Remote media URL returned HTTP ${res.status}`);
  }

  const contentLength = Number(res.headers.get('content-length') || '0');
  if (contentLength > maxBytes) {
    throw new Error(`Media exceeds ${Math.round(maxBytes / (1024 * 1024))}MB limit.`);
  }

  const reader = res.body?.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  if (reader) {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`Media exceeds ${Math.round(maxBytes / (1024 * 1024))}MB limit.`);
        }
        chunks.push(Buffer.from(value));
      }
    }
  } else {
    const ab = await res.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      throw new Error(`Media exceeds ${Math.round(maxBytes / (1024 * 1024))}MB limit.`);
    }
    chunks.push(Buffer.from(ab));
  }

  const mimeType = (res.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim();
  return { buffer: Buffer.concat(chunks), mimeType };
}

export async function resolveMediaPayload(
  urlOrBase64: string,
  maxBytes = 16 * 1024 * 1024
): Promise<{ buffer: Buffer; mimeType?: string }> {
  const trimmed = urlOrBase64.trim();
  if (!trimmed) {
    throw new Error('urlOrBase64 is required.');
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return fetchPublicMediaBytes(trimmed, maxBytes);
  }

  const dataUrlMatch = trimmed.match(/^data:([^;,]+)?(?:;charset=[^;,]+)?;base64,([\s\S]+)$/i);
  const mimeType = dataUrlMatch?.[1]?.trim() || undefined;
  const b64 = (dataUrlMatch ? dataUrlMatch[2] : trimmed).replace(/\s+/g, '');
  const estimatedBytes = Math.floor((b64.length * 3) / 4);
  if (estimatedBytes > maxBytes) {
    throw new Error(`Media exceeds ${Math.round(maxBytes / (1024 * 1024))}MB limit.`);
  }
  const buffer = Buffer.from(b64, 'base64');
  if (buffer.length === 0 || buffer.length > maxBytes) {
    throw new Error(buffer.length === 0 ? 'Invalid empty base64 media payload.' : `Media exceeds ${Math.round(maxBytes / (1024 * 1024))}MB limit.`);
  }
  return { buffer, mimeType };
}

function decodePdfLiteralStrings(content: string): string {
  const parts: string[] = [];
  const tjArrayRegex = /\[([^\]]*)\]\s*TJ/g;
  let arrMatch: RegExpExecArray | null;
  const consumedRanges: Array<[number, number]> = [];

  while ((arrMatch = tjArrayRegex.exec(content)) !== null) {
    consumedRanges.push([arrMatch.index, arrMatch.index + arrMatch[0].length]);
    const inner = arrMatch[1];
    const strRegex = /\(((?:\\.|[^\\()])*)\)/g;
    let sMatch: RegExpExecArray | null;
    const lineParts: string[] = [];
    while ((sMatch = strRegex.exec(inner)) !== null) {
      lineParts.push(unescapePdfString(sMatch[1]));
    }
    if (lineParts.length) parts.push(lineParts.join(''));
  }

  const singleTjRegex = /\(((?:\\.|[^\\()])*)\)\s*(?:Tj|'|")/g;
  let singleMatch: RegExpExecArray | null;
  while ((singleMatch = singleTjRegex.exec(content)) !== null) {
    const idx = singleMatch.index;
    if (consumedRanges.some(([a, b]) => idx >= a && idx <= b)) continue;
    const decoded = unescapePdfString(singleMatch[1]);
    if (decoded) parts.push(decoded);
  }

  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

function unescapePdfString(raw: string): string {
  return raw
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\([()\\])/g, '$1')
    .replace(/\\([0-7]{1,3})/g, (_, oct: string) => String.fromCharCode(parseInt(oct, 8)));
}

export function extractPdfText(buffer: Buffer, maxChars = 10_000): string {
  const latin = buffer.toString('latin1');
  const extracted: string[] = [];
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\n?endstream/g;
  let m: RegExpExecArray | null;

  while ((m = streamRegex.exec(latin)) !== null) {
    const startOffset = m.index + m[0].indexOf(m[1]);
    const rawStream = buffer.subarray(startOffset, startOffset + m[1].length);
    let textChunk = '';
    try {
      const inflated = zlib.inflateSync(rawStream);
      textChunk = inflated.toString('latin1');
    } catch {
      textChunk = m[1];
    }

    if (textChunk.includes('Tj') || textChunk.includes('TJ')) {
      const decoded = decodePdfLiteralStrings(textChunk);
      if (decoded) extracted.push(decoded);
    }

    if (extracted.join('\n').length >= maxChars) break;
  }

  if (extracted.length === 0) {
    const direct = decodePdfLiteralStrings(latin);
    if (direct) extracted.push(direct);
  }

  return extracted
    .join('\n')
    .replace(/[^\x09\x0A\x0D\x20-\x7E\u00A0-\uFFFF]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxChars);
}

const TEXT_DOC_EXTS = new Set(['txt', 'md', 'csv', 'json', 'ts', 'tsx', 'js', 'jsx', 'py', 'html', 'htm', 'xml', 'yaml', 'yml', 'log']);

export function extractDocumentText(
  buffer: Buffer,
  fileName: string | null | undefined,
  mimeType: string | null | undefined,
  maxChars = 10_000
): string | null {
  const lowerName = (fileName || '').toLowerCase();
  const ext = lowerName.includes('.') ? lowerName.split('.').pop() || '' : '';
  const mime = (mimeType || '').toLowerCase();

  if (ext === 'pdf' || mime === 'application/pdf') {
    const pdfText = extractPdfText(buffer, maxChars);
    return pdfText || null;
  }

  if (TEXT_DOC_EXTS.has(ext) || mime.startsWith('text/') || mime === 'application/json') {
    const text = buffer.toString('utf8').replace(/\0/g, '').trim();
    return text ? text.slice(0, maxChars) : null;
  }

  return null;
}

export function buildVCard(displayName: string, phone: string): string {
  const safeName = displayName.replace(/[\r\n;]/g, ' ').trim() || 'Contact';
  const digits = phone.replace(/\D/g, '');
  const formatted = digits.startsWith('0') && digits.length >= 9 ? `254${digits.slice(1)}` : digits;
  return [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `FN:${safeName}`,
    `TEL;type=CELL;type=VOICE;waid=${formatted}:+${formatted}`,
    'END:VCARD',
  ].join('\n');
}

export function parseVCardSummary(vcard: string | null | undefined, fallbackName?: string | null): string {
  if (!vcard) return fallbackName || 'Contact';
  const fn = vcard.match(/^FN[^:]*:(.+)$/im)?.[1]?.trim() || fallbackName || 'Contact';
  const tels = Array.from(vcard.matchAll(/^TEL[^:]*:(.+)$/gim))
    .map((m) => m[1].trim())
    .filter(Boolean);
  return tels.length > 0 ? `${fn} (${tels.join(', ')})` : fn;
}
