import type { Pool } from 'pg';
import { logger } from '../lib/logger.js';
import { resolveOutboundTarget } from './identity-resolver.js';
import { cleanEnv, decryptWorkerSecret, inspectEncryptedCredsStatus } from './neon-auth-state.js';
import { normalizeWhatsAppPhone, type WhatsAppSessionManager } from './session-manager.js';
import { createScheduledMessage } from './user-settings.js';
import { recordWorkerActivity } from './worker-activity.js';
import { publishWorkerEvent } from './ws-hub.js';

type WorkerJobRow = {
  id: string;
  type: string;
  payload: unknown;
};

let lipwaTokenCache: { token: string; expiresAt: number } | null = null;

function parseObject(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

async function assertUserActive(pool: Pool, userId: string): Promise<void> {
  const res = await pool.query<{ status: string }>(`SELECT status FROM users WHERE id = $1 LIMIT 1`, [userId]);
  if (!res.rows[0] || res.rows[0].status !== 'active') {
    throw new Error('User account is not active');
  }
}

async function loadLipwaCredentials(pool: Pool): Promise<{ email: string; password: string }> {
  const res = await pool
    .query<{ value: unknown }>(`SELECT value FROM system_settings WHERE key = 'lipwa_config' LIMIT 1`)
    .catch(() => ({ rows: [] as Array<{ value: unknown }> }));
  const obj = parseObject(res.rows[0]?.value);
  const dbEmail = typeof obj.email === 'string' ? obj.email.trim() : '';
  let dbPassword = '';
  if (typeof obj.encryptedPassword === 'string' && obj.encryptedPassword.trim()) {
    try {
      dbPassword = decryptWorkerSecret(obj.encryptedPassword.trim());
    } catch {
      dbPassword = '';
    }
  }

  const email = dbEmail || cleanEnv('LIPWA_EMAIL');
  const password = dbPassword || cleanEnv('LIPWA_PASSWORD');
  if (!email || !password) {
    throw new Error('Lipwa credentials are not configured');
  }
  return { email, password };
}

async function loginLipwa(pool: Pool, forceRefresh = false): Promise<string> {
  const now = Date.now();
  if (!forceRefresh && lipwaTokenCache && lipwaTokenCache.expiresAt > now) {
    return lipwaTokenCache.token;
  }

  const { email, password } = await loadLipwaCredentials(pool);
  const res = await fetch('https://pay.lipwa.app/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://account.lipwa.app',
      Referer: 'https://account.lipwa.app/',
    },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`Lipwa authentication failed (HTTP ${res.status})`);
  }
  const json = (await res.json()) as {
    token?: string;
    access_token?: string;
    data?: { token?: string; access_token?: string };
  };
  const token = json.token || json.access_token || json.data?.token || json.data?.access_token;
  if (!token) {
    throw new Error('Lipwa login response missing token');
  }

  lipwaTokenCache = { token, expiresAt: now + 24 * 60 * 1000 };
  return token;
}

type LipwaTx = {
  payment_date?: string;
  phone?: string;
  amount?: number | string;
  transaction_type?: string;
  reference?: string;
  receipt_number?: string;
};

async function fetchLipwaTransactions(pool: Pool): Promise<LipwaTx[]> {
  let token = await loginLipwa(pool, false);
  let res = await fetch('https://pay.lipwa.app/transactions', {
    headers: {
      Authorization: `Bearer ${token}`,
      Origin: 'https://account.lipwa.app',
      Referer: 'https://account.lipwa.app/',
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 401) {
    token = await loginLipwa(pool, true);
    res = await fetch('https://pay.lipwa.app/transactions', {
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: 'https://account.lipwa.app',
        Referer: 'https://account.lipwa.app/',
      },
      signal: AbortSignal.timeout(15_000),
    });
  }
  if (!res.ok) return [];
  const data = (await res.json()) as LipwaTx[] | { transactions?: LipwaTx[]; data?: LipwaTx[] };
  if (Array.isArray(data)) return data;
  if (Array.isArray(data.transactions)) return data.transactions;
  if (Array.isArray(data.data)) return data.data;
  return [];
}

async function runLipwaPollJob(
  pool: Pool,
  manager: WhatsAppSessionManager,
  payload: Record<string, unknown>
): Promise<void> {
  const paymentId = typeof payload.paymentId === 'string' ? payload.paymentId.trim() : '';
  const userId = typeof payload.userId === 'string' ? payload.userId.trim() : '';
  const planId = typeof payload.planId === 'string' ? payload.planId.trim() : null;
  const durationDays = Number(payload.durationDays) > 0 ? Math.round(Number(payload.durationDays)) : 30;
  const targetPhone = normalizeWhatsAppPhone(typeof payload.phone === 'string' ? payload.phone : '');
  const amountKes = Number(payload.amountKes);
  const pushId = typeof payload.pushId === 'string' ? payload.pushId.trim() : '';
  const startedAt = Number(payload.startedAtMs) || Date.now();
  const deadlineMs = startedAt + 120_000;
  const needle = pushId.replace(/^ws_CO_/, '');

  if (!paymentId || !userId || !targetPhone || !Number.isFinite(amountKes)) {
    throw new Error('Invalid LIPWA_POLL payload');
  }

  while (Date.now() < deadlineMs) {
    const payRes = await pool.query<{ status: string }>(`SELECT status FROM payments WHERE id = $1 LIMIT 1`, [
      paymentId,
    ]);
    if (payRes.rows[0]?.status === 'CONFIRMED') {
      return;
    }

    try {
      const transactions = await fetchLipwaTransactions(pool);
      for (const tx of transactions) {
        const txDateMs = tx.payment_date ? Date.parse(tx.payment_date) : Number.NaN;
        if (Number.isFinite(txDateMs) && txDateMs < startedAt - 15_000) continue;
        if (normalizeWhatsAppPhone(tx.phone) !== targetPhone) continue;
        if (Number(tx.amount) !== amountKes) continue;
        if (tx.transaction_type && tx.transaction_type !== 'Credit') continue;
        if (needle && tx.reference && !String(tx.reference).includes(needle)) continue;
        const receipt = typeof tx.receipt_number === 'string' ? tx.receipt_number.trim() : '';
        if (!receipt) continue;

        const usedRes = await pool.query<{ id: string }>(
          `SELECT id::text AS id FROM payments WHERE receipt_number = $1 AND id <> $2 LIMIT 1`,
          [receipt, paymentId]
        );
        if (usedRes.rows.length > 0) continue;

        await pool.query(
          `UPDATE payments
           SET status = 'CONFIRMED',
               receipt_number = $1,
               raw_response = $2::jsonb,
               confirmed_at = NOW()
           WHERE id = $3 AND status <> 'CONFIRMED'`,
          [receipt, JSON.stringify(tx), paymentId]
        );

        const subUpd = await pool.query(
          `UPDATE subscriptions
           SET status = 'active',
               plan_id = COALESCE($2, plan_id),
               current_period_start = NOW(),
               current_period_end = NOW() + ($3::int * interval '1 day'),
               updated_at = NOW()
           WHERE user_id = $1`,
          [userId, planId, durationDays]
        );
        if (subUpd.rowCount === 0) {
          await pool.query(
            `INSERT INTO subscriptions (user_id, plan_id, status, current_period_start, current_period_end)
             VALUES ($1, $2, 'active', NOW(), NOW() + ($3::int * interval '1 day'))`,
            [userId, planId, durationDays]
          );
        }

        const connRes = await pool
          .query<{
            session_id: string;
            connection_method: string | null;
            phone_number: string | null;
            status: string;
            encrypted_creds: string | null;
          }>(
            `SELECT bc.session_id, bc.connection_method, bc.phone_number, bc.status, bc.encrypted_creds
             FROM bot_connections bc
             INNER JOIN users u ON u.id = bc.user_id
             WHERE bc.user_id = $1 AND u.status = 'active'
             LIMIT 1`,
            [userId]
          )
          .catch(() => ({
            rows: [] as Array<{
              session_id: string;
              connection_method: string | null;
              phone_number: string | null;
              status: string;
              encrypted_creds: string | null;
            }>,
          }));
        const conn = connRes.rows[0];
        if (conn && inspectEncryptedCredsStatus(conn.encrypted_creds).registered && conn.status !== 'connected') {
          await manager
            .startSession({
              userId,
              sessionId: conn.session_id,
              method: conn.connection_method === 'qr' ? 'qr' : 'pairing_code',
              phoneNumber: conn.phone_number ?? undefined,
              freshAuth: false,
              waitForCodeMs: 0,
            })
            .catch(() => {});
        }
        return;
      }
    } catch (err) {
      logger.warn({ err: err instanceof Error ? err.message : String(err), paymentId }, 'Lipwa poll cycle failed');
    }

    await new Promise((resolve) => setTimeout(resolve, 3000));
  }

  await pool
    .query(`UPDATE payments SET status = 'TIMEOUT' WHERE id = $1 AND status = 'PENDING'`, [paymentId])
    .catch(() => {});
  throw new Error('Payment confirmation timed out');
}

async function executeWorkerJob(
  pool: Pool,
  manager: WhatsAppSessionManager,
  job: WorkerJobRow
): Promise<void> {
  const startedAt = Date.now();
  const payload = parseObject(job.payload);
  try {
    if (job.type === 'WA_CONNECT' || job.type === 'WA_RECONNECT') {
      const userId = typeof payload.userId === 'string' ? payload.userId.trim() : '';
      const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : '';
      if (!userId || !sessionId) throw new Error('userId and sessionId are required');
      await assertUserActive(pool, userId);

      let method: 'qr' | 'pairing_code' | null =
        payload.method === 'qr' ? 'qr' : payload.method === 'pairing_code' ? 'pairing_code' : null;
      let phone = normalizeWhatsAppPhone(typeof payload.phoneNumber === 'string' ? payload.phoneNumber : null);
      if (job.type === 'WA_RECONNECT' && (!method || !phone)) {
        const saved = await pool.query<{ connection_method: string | null; phone_number: string | null }>(
          `SELECT connection_method, phone_number FROM bot_connections WHERE session_id = $1 LIMIT 1`,
          [sessionId]
        );
        if (!method) {
          method = saved.rows[0]?.connection_method === 'pairing_code' ? 'pairing_code' : 'qr';
        }
        if (!phone) {
          phone = normalizeWhatsAppPhone(saved.rows[0]?.phone_number);
        }
      }
      if (!method) method = 'qr';

      await manager.startSession({
        userId,
        sessionId,
        method,
        phoneNumber: phone ?? undefined,
        freshAuth: job.type === 'WA_CONNECT' ? Boolean(payload.freshAuth ?? true) : false,
        waitForCodeMs: job.type === 'WA_CONNECT' ? 8_000 : 0,
      });
    } else if (job.type === 'WA_DISCONNECT') {
      const userId = typeof payload.userId === 'string' && payload.userId.trim() ? payload.userId.trim() : undefined;
      const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : '';
      if (!sessionId) throw new Error('sessionId is required');
      await manager.disconnectSession(sessionId, userId);
    } else if (job.type === 'WA_PAUSE') {
      const userId = typeof payload.userId === 'string' && payload.userId.trim() ? payload.userId.trim() : undefined;
      const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : '';
      const reason = typeof payload.reason === 'string' ? payload.reason.trim() : undefined;
      if (!sessionId) throw new Error('sessionId is required');
      await manager.pauseSession(sessionId, userId, reason);
    } else if (job.type === 'WA_SEND_MESSAGE') {
      const userId = typeof payload.userId === 'string' ? payload.userId.trim() : '';
      const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : '';
      const to = typeof payload.to === 'string' ? payload.to.trim() : '';
      const text = typeof payload.text === 'string' ? payload.text : '';
      const waMessageId =
        typeof payload.waMessageId === 'string' && payload.waMessageId.trim() ? payload.waMessageId.trim() : undefined;
      const quotedMessageId =
        typeof payload.quotedMessageId === 'string' && payload.quotedMessageId.trim()
          ? payload.quotedMessageId.trim()
          : undefined;
      const forwardFromJid =
        typeof payload.forwardFromJid === 'string' && payload.forwardFromJid.trim()
          ? payload.forwardFromJid.trim()
          : undefined;
      const forwardMessageId =
        typeof payload.forwardMessageId === 'string' && payload.forwardMessageId.trim()
          ? payload.forwardMessageId.trim()
          : undefined;
      const mentions = Array.isArray(payload.mentions) ? payload.mentions.map(String) : undefined;
      if (!userId || !sessionId || !to || (!text && !forwardMessageId)) {
        throw new Error('userId, sessionId, to, and text (or forwardMessageId) are required');
      }
      await manager.sendTextMessage({
        userId,
        sessionId,
        to,
        text,
        waMessageId,
        quotedMessageId,
        mentions,
        forwardFromJid,
        forwardMessageId,
      });
    } else if (job.type === 'WA_ACTION') {
      const userId = typeof payload.userId === 'string' ? payload.userId.trim() : '';
      const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : '';
      const remoteJid = typeof payload.remoteJid === 'string' ? payload.remoteJid.trim() : '';
      const action = typeof payload.action === 'string' ? payload.action.trim() : '';
      const actionPayload = parseObject(payload.payload);
      if (!userId || !sessionId || !remoteJid || !action) {
        throw new Error('userId, sessionId, remoteJid, and action are required');
      }
      await assertUserActive(pool, userId);
      const owns = await manager.verifyOwnership(userId, sessionId);
      if (!owns) throw new Error('Forbidden: WhatsApp session ownership check failed');
      await manager.dispatchAction({ userId, sessionId, remoteJid, action, payload: actionPayload });
    } else if (job.type === 'WA_SEND_MEDIA') {
      const userId = typeof payload.userId === 'string' ? payload.userId.trim() : '';
      const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : '';
      const remoteJid = typeof payload.remoteJid === 'string' ? payload.remoteJid.trim() : '';
      const mediaType = String(payload.mediaType || '').trim() as 'image' | 'video' | 'audio' | 'document' | 'sticker';
      const urlOrBase64 = typeof payload.urlOrBase64 === 'string' ? payload.urlOrBase64.trim() : '';
      if (!userId || !sessionId || !remoteJid || !urlOrBase64) {
        throw new Error('userId, sessionId, remoteJid, and urlOrBase64 are required');
      }
      if (!['image', 'video', 'audio', 'document', 'sticker'].includes(mediaType)) {
        throw new Error('Invalid mediaType');
      }
      await manager.sendMedia({
        userId,
        sessionId,
        remoteJid,
        mediaType,
        urlOrBase64,
        mimeType: typeof payload.mimeType === 'string' ? payload.mimeType : undefined,
        fileName: typeof payload.fileName === 'string' ? payload.fileName : undefined,
        caption: typeof payload.caption === 'string' ? payload.caption : undefined,
        ptt: Boolean(payload.ptt),
      });
    } else if (job.type === 'WA_PUBLISH_STATUS') {
      const userId = typeof payload.userId === 'string' ? payload.userId.trim() : '';
      const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : '';
      if (!userId || !sessionId) {
        throw new Error('userId and sessionId are required');
      }
      await manager.publishStatus({
        userId,
        sessionId,
        text: typeof payload.text === 'string' ? payload.text : undefined,
        imageBase64OrUrl: typeof payload.imageBase64OrUrl === 'string' ? payload.imageBase64OrUrl : undefined,
        caption: typeof payload.caption === 'string' ? payload.caption : undefined,
        backgroundColor: typeof payload.backgroundColor === 'string' ? payload.backgroundColor : undefined,
      });
    } else if (job.type === 'WA_KEEPALIVE' || job.type === 'WA_PING') {
      const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : '';
      const userId = typeof payload.userId === 'string' ? payload.userId.trim() : '';
      if (sessionId) {
        if (userId) {
          await assertUserActive(pool, userId);
          const owns = await manager.verifyOwnership(userId, sessionId);
          if (!owns) throw new Error('Forbidden: WhatsApp session ownership check failed');
        }
        await manager.pingSession(sessionId, 'job');
      } else {
        await manager.pingAllConnectedBots('job');
      }
    } else if (job.type === 'WA_SYNC_CONTACTS') {
      const userId = typeof payload.userId === 'string' ? payload.userId.trim() : '';
      const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : '';
      if (!userId || !sessionId) throw new Error('userId and sessionId are required');
      await assertUserActive(pool, userId);
      const owns = await manager.verifyOwnership(userId, sessionId);
      if (!owns) throw new Error('Forbidden: WhatsApp session ownership check failed');
      await manager.syncContactsForSession({ userId, sessionId });
    } else if (job.type === 'WA_DOWNLOAD_STATUS') {
      const userId = typeof payload.userId === 'string' ? payload.userId.trim() : '';
      const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : '';
      const statusId = typeof payload.statusId === 'string' ? payload.statusId.trim() : '';
      if (!userId || !sessionId || !statusId) throw new Error('userId, sessionId, and statusId are required');
      await assertUserActive(pool, userId);
      const owns = await manager.verifyOwnership(userId, sessionId);
      if (!owns) throw new Error('Forbidden: WhatsApp session ownership check failed');
      const dl = await manager.downloadStatusForUser({ userId, sessionId, statusId });
      if (!dl.ok) throw new Error(dl.error || 'Failed to download status');
    } else if (job.type === 'WA_SCHEDULED_SEND') {
      const userId = typeof payload.userId === 'string' ? payload.userId.trim() : '';
      const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : '';
      const to = typeof payload.to === 'string' ? payload.to.trim() : '';
      const content = typeof payload.content === 'string' ? payload.content.trim() : '';
      const sendAtRaw = typeof payload.sendAt === 'string' ? payload.sendAt : '';
      const recurrence =
        payload.recurrence === 'daily' || payload.recurrence === 'weekly' ? payload.recurrence : 'none';
      if (!userId || !sessionId || !to || !content) {
        throw new Error('userId, sessionId, to, and content are required');
      }
      await assertUserActive(pool, userId);
      const owns = await manager.verifyOwnership(userId, sessionId);
      if (!owns) throw new Error('Forbidden: WhatsApp session ownership check failed');
      const target = await resolveOutboundTarget(pool, userId, to);
      const sendAt = sendAtRaw ? new Date(sendAtRaw) : new Date();
      if (Number.isNaN(sendAt.getTime())) throw new Error('Invalid sendAt timestamp');
      if (sendAt.getTime() <= Date.now() + 5000) {
        await manager.sendTextMessage({ userId, sessionId, to: target.targetJid, text: content });
      } else {
        await createScheduledMessage(pool, {
          userId,
          sessionId,
          remoteJid: target.targetJid,
          content,
          sendAt,
          recurrence,
        });
      }
    } else if (job.type === 'LIPWA_POLL') {
      await runLipwaPollJob(pool, manager, payload);
    } else {
      throw new Error(`Unknown worker job type: ${job.type}`);
    }

    await pool.query(`UPDATE worker_jobs SET status = 'completed', locked_at = NULL WHERE id = $1`, [job.id]);
    if (typeof payload.userId === 'string' && payload.userId.trim()) {
      publishWorkerEvent({
        type: 'queue.updated',
        userId: payload.userId.trim(),
        sessionId: typeof payload.sessionId === 'string' ? payload.sessionId.trim() : undefined,
        payload: { kind: 'job_completed', jobId: job.id, jobType: job.type },
      });
    }
    recordWorkerActivity({
      category: 'job',
      summary: `Job ${job.type} completed`,
      ok: true,
      durationMs: Date.now() - startedAt,
    });
  } catch (err) {
    const msg = (err instanceof Error ? err.message : String(err)).slice(0, 400);
    await pool
      .query(`UPDATE worker_jobs SET status = 'failed', locked_at = NULL, last_error = $1 WHERE id = $2`, [msg, job.id])
      .catch(() => {});
    if (typeof payload.userId === 'string' && payload.userId.trim()) {
      publishWorkerEvent({
        type: 'queue.updated',
        userId: payload.userId.trim(),
        sessionId: typeof payload.sessionId === 'string' ? payload.sessionId.trim() : undefined,
        payload: { kind: 'job_failed', jobId: job.id, jobType: job.type, error: msg.slice(0, 140) },
      });
    }
    recordWorkerActivity({
      category: 'job',
      summary: `Job ${job.type} failed`,
      detail: msg.slice(0, 120),
      ok: false,
      durationMs: Date.now() - startedAt,
    });
  }
}

let jobPollerTelemetry = {
  running: false,
  lastPollAt: null as string | null,
  lastJobAt: null as string | null,
  jobsExecuted: 0,
  jobsFailed: 0,
};

export function getJobPollerTelemetry() {
  return { ...jobPollerTelemetry };
}

export function startJobPoller(
  pool: Pool,
  manager: WhatsAppSessionManager,
  options?: { isLeader?: () => boolean }
): { stop: () => void } {
  let polling = false;
  let stopped = false;
  const isLeader = options?.isLeader ?? (() => true);
  jobPollerTelemetry.running = true;

  const pollOnce = async () => {
    if (stopped || polling || !isLeader()) return;
    polling = true;
    jobPollerTelemetry.lastPollAt = new Date().toISOString();
    const client = await pool.connect().catch(() => null);
    if (!client) {
      polling = false;
      return;
    }

    const claimed: WorkerJobRow[] = [];
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE worker_jobs
         SET status = CASE WHEN attempts < max_attempts THEN 'pending' ELSE 'failed' END,
             locked_at = NULL,
             last_error = CASE WHEN attempts >= max_attempts THEN 'Worker restarted before job finished' ELSE last_error END
         WHERE status = 'processing' AND locked_at < NOW() - interval '90 seconds'`
      );

      const res = await client.query<WorkerJobRow>(
        `SELECT id::text AS id, type, payload
         FROM worker_jobs
         WHERE status = 'pending' AND run_after <= NOW()
         ORDER BY created_at ASC
         LIMIT 10
         FOR UPDATE SKIP LOCKED`
      );

      for (const row of res.rows) {
        await client.query(
          `UPDATE worker_jobs SET status = 'processing', locked_at = NOW(), attempts = attempts + 1 WHERE id = $1`,
          [row.id]
        );
        claimed.push(row);
      }
      await client.query('COMMIT');
    } catch {
      await client.query('ROLLBACK').catch(() => {});
    } finally {
      client.release();
      polling = false;
    }

    for (const job of claimed) {
      if (stopped || !isLeader()) break;
      jobPollerTelemetry.lastJobAt = new Date().toISOString();
      void executeWorkerJob(pool, manager, job)
        .then(() => {
          jobPollerTelemetry.jobsExecuted += 1;
        })
        .catch(() => {
          jobPollerTelemetry.jobsFailed += 1;
        });
    }
  };

  const timer = setInterval(() => {
    void pollOnce();
  }, 1000);
  timer.unref();
  void pollOnce();

  return {
    stop: () => {
      stopped = true;
      jobPollerTelemetry.running = false;
      clearInterval(timer);
    },
  };
}
