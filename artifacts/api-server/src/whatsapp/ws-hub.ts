import crypto from 'node:crypto';
import type http from 'node:http';
import type net from 'node:net';
import { hasAdminSession } from './admin-auth.js';
import { getWorkerSigningSecret } from './neon-auth-state.js';

export type WorkerWsEventType =
  | 'hello'
  | 'connection.update'
  | 'message.inbound'
  | 'message.outbound'
  | 'message.status'
  | 'contact.updated'
  | 'status.received'
  | 'status.reacted'
  | 'view_once.captured'
  | 'anti_delete.recovered'
  | 'queue.updated'
  | 'settings.updated'
  | 'activity.logged';

export interface WorkerEventEnvelope {
  id: string;
  type: WorkerWsEventType;
  userId?: string;
  sessionId?: string;
  ts: string;
  payload: Record<string, unknown>;
}

interface WsClient {
  id: string;
  socket: net.Socket;
  kind: 'admin' | 'vercel_user';
  userId?: string;
  sessionId?: string;
  alive: boolean;
  buffer: Buffer;
}

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const clients = new Set<WsClient>();
const seenWsNonces = new Map<string, number>();

let heartbeatTimer: NodeJS.Timeout | null = null;

function ensureWsHeartbeat(): void {
  if (heartbeatTimer) return;
  heartbeatTimer = setInterval(() => {
    for (const c of clients) {
      if (!c.alive || c.socket.destroyed) {
        clients.delete(c);
        try {
          c.socket.destroy();
        } catch {
          // ignore
        }
        continue;
      }
      c.alive = false;
      sendControlFrame(c.socket, 0x9, Buffer.alloc(0));
    }
  }, 25_000);
  heartbeatTimer.unref();
}

function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function sendControlFrame(socket: net.Socket, opcode: number, payload: Buffer): void {
  if (socket.destroyed || !socket.writable) return;
  try {
    socket.write(encodeWsFrame(opcode, payload.subarray(0, 125)));
  } catch {
    // ignore closed socket
  }
}

function sendTextFrame(socket: net.Socket, jsonStr: string): void {
  if (socket.destroyed || !socket.writable) return;
  try {
    socket.write(encodeWsFrame(0x1, Buffer.from(jsonStr, 'utf8')));
  } catch {
    // ignore
  }
}

function parseIncomingFrames(client: WsClient): void {
  while (client.buffer.length >= 2) {
    const b0 = client.buffer[0];
    const b1 = client.buffer[1];
    const opcode = b0 & 0x0f;
    const masked = Boolean(b1 & 0x80);
    let payloadLen = b1 & 0x7f;
    let offset = 2;

    if (payloadLen === 126) {
      if (client.buffer.length < 4) return;
      payloadLen = client.buffer.readUInt16BE(2);
      offset = 4;
    } else if (payloadLen === 127) {
      if (client.buffer.length < 10) return;
      const bigLen = client.buffer.readBigUInt64BE(2);
      if (bigLen > BigInt(64 * 1024)) {
        client.socket.destroy();
        clients.delete(client);
        return;
      }
      payloadLen = Number(bigLen);
      offset = 10;
    }

    const maskLen = masked ? 4 : 0;
    const totalLen = offset + maskLen + payloadLen;
    if (client.buffer.length < totalLen) return;

    const maskKey = masked ? client.buffer.subarray(offset, offset + 4) : null;
    const rawPayload = Buffer.from(client.buffer.subarray(offset + maskLen, totalLen));
    client.buffer = client.buffer.subarray(totalLen);

    if (maskKey) {
      for (let i = 0; i < rawPayload.length; i += 1) {
        rawPayload[i] ^= maskKey[i % 4];
      }
    }

    client.alive = true;

    if (opcode === 0x8) {
      sendControlFrame(client.socket, 0x8, Buffer.alloc(0));
      client.socket.end();
      clients.delete(client);
      return;
    }
    if (opcode === 0x9) {
      sendControlFrame(client.socket, 0xA, rawPayload);
      continue;
    }
    if (opcode === 0xA) {
      continue;
    }
    if (opcode === 0x1) {
      const msg = rawPayload.toString('utf8').trim();
      if (msg === 'ping' || msg === '{"type":"ping"}') {
        sendTextFrame(client.socket, JSON.stringify({ type: 'pong', ts: new Date().toISOString() }));
      }
    }
  }
}

export function verifyWsHmacToken(params: {
  userId: string;
  sessionId?: string;
  timestamp: string;
  signature: string;
}): boolean {
  const { userId, sessionId, timestamp, signature } = params;
  if (!userId || !/^\d{13}$/.test(timestamp) || !/^[a-f0-9]{64}$/i.test(signature)) {
    return false;
  }
  const now = Date.now();
  const ageMs = Math.abs(now - Number(timestamp));
  if (!Number.isFinite(ageMs) || ageMs > 60_000) return false;

  for (const [k, exp] of seenWsNonces) {
    if (exp <= now) seenWsNonces.delete(k);
  }
  const nonceKey = `${timestamp}:${signature}`;
  if (seenWsNonces.has(nonceKey)) return false;

  let secret: string;
  try {
    secret = getWorkerSigningSecret();
  } catch {
    return false;
  }

  const canonical = sessionId ? `${timestamp}.WS:${userId}:${sessionId}` : `${timestamp}.WS:${userId}`;
  const expected = crypto.createHmac('sha256', secret).update(canonical).digest('hex');
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(signature, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return false;
  }
  seenWsNonces.set(nonceKey, now + 60_000);
  return true;
}

function rejectUpgrade(socket: net.Socket, status: number, message: string): void {
  if (!socket.destroyed && socket.writable) {
    socket.write(
      `HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\n${message}`
    );
  }
  socket.destroy();
}

export function handleWorkerWebSocketUpgrade(
  req: http.IncomingMessage,
  socket: net.Socket,
  head: Buffer
): void {
  const wsKey = typeof req.headers['sec-websocket-key'] === 'string' ? req.headers['sec-websocket-key'].trim() : '';
  if (!wsKey) {
    rejectUpgrade(socket, 400, 'Missing Sec-WebSocket-Key');
    return;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(req.url || '/', 'http://localhost');
  } catch {
    rejectUpgrade(socket, 400, 'Invalid Request URL');
    return;
  }

  const pathname = parsedUrl.pathname;
  let kind: 'admin' | 'vercel_user' | null = null;
  let userId: string | undefined;
  let sessionId: string | undefined;

  if (pathname === '/admin/ws') {
    if (!hasAdminSession(req)) {
      rejectUpgrade(socket, 401, 'Admin authentication required');
      return;
    }
    kind = 'admin';
  } else if (pathname === '/internal/ws') {
    const qUserId = (parsedUrl.searchParams.get('userId') || String(req.headers['x-user-id'] || '')).trim();
    const qSessionId = (parsedUrl.searchParams.get('sessionId') || String(req.headers['x-session-id'] || '')).trim();
    const ts = (parsedUrl.searchParams.get('ts') || String(req.headers['x-worker-timestamp'] || '')).trim();
    const sig = (parsedUrl.searchParams.get('sig') || String(req.headers['x-worker-signature'] || '')).trim();
    if (
      !verifyWsHmacToken({
        userId: qUserId,
        sessionId: qSessionId || undefined,
        timestamp: ts,
        signature: sig,
      })
    ) {
      rejectUpgrade(socket, 401, 'Invalid WebSocket worker signature');
      return;
    }
    kind = 'vercel_user';
    userId = qUserId;
    sessionId = qSessionId || undefined;
  } else {
    rejectUpgrade(socket, 404, 'WebSocket endpoint not found');
    return;
  }

  const accept = crypto.createHash('sha1').update(`${wsKey}${WS_GUID}`).digest('base64');
  socket.write(
    [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      'X-Content-Type-Options: nosniff',
      '',
      '',
    ].join('\r\n')
  );

  ensureWsHeartbeat();

  const client: WsClient = {
    id: crypto.randomUUID(),
    socket,
    kind,
    userId,
    sessionId,
    alive: true,
    buffer: head && head.length > 0 ? Buffer.from(head) : Buffer.alloc(0),
  };
  clients.add(client);

  socket.on('data', (chunk: Buffer) => {
    client.buffer = Buffer.concat([client.buffer, chunk]);
    if (client.buffer.length > 128 * 1024) {
      clients.delete(client);
      socket.destroy();
      return;
    }
    parseIncomingFrames(client);
  });

  socket.on('close', () => {
    clients.delete(client);
  });
  socket.on('error', () => {
    clients.delete(client);
  });

  sendTextFrame(
    socket,
    JSON.stringify({
      id: crypto.randomUUID(),
      type: 'hello',
      userId,
      sessionId,
      ts: new Date().toISOString(),
      payload: {
        scope: kind,
        connectedClients: clients.size,
      },
    } satisfies WorkerEventEnvelope)
  );
}

export function publishWorkerEvent(params: {
  type: WorkerWsEventType;
  userId?: string;
  sessionId?: string;
  adminOnly?: boolean;
  payload: Record<string, unknown>;
}): void {
  if (clients.size === 0) return;

  const envelope: WorkerEventEnvelope = {
    id: crypto.randomUUID(),
    type: params.type,
    userId: params.userId,
    sessionId: params.sessionId,
    ts: new Date().toISOString(),
    payload: params.payload,
  };
  const serialized = JSON.stringify(envelope);

  for (const client of clients) {
    if (client.socket.destroyed) {
      clients.delete(client);
      continue;
    }
    if (client.kind === 'admin') {
      sendTextFrame(client.socket, serialized);
      continue;
    }
    if (params.adminOnly) continue;
    if (!params.userId || client.userId?.toLowerCase() !== params.userId.toLowerCase()) continue;
    if (client.sessionId && params.sessionId && client.sessionId !== params.sessionId) continue;
    sendTextFrame(client.socket, serialized);
  }
}

export function getWsStats(): { totalClients: number; adminClients: number; vercelClients: number } {
  let adminClients = 0;
  let vercelClients = 0;
  for (const c of clients) {
    if (c.kind === 'admin') adminClients += 1;
    else vercelClients += 1;
  }
  return {
    totalClients: clients.size,
    adminClients,
    vercelClients,
  };
}

export function stopWsHub(): void {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  for (const c of clients) {
    try {
      sendControlFrame(c.socket, 0x8, Buffer.alloc(0));
      c.socket.destroy();
    } catch {
      // ignore
    }
  }
  clients.clear();
  seenWsNonces.clear();
}
