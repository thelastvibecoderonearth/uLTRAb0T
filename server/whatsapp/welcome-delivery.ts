import type { Pool } from 'pg';
import type { WASocket } from '@whiskeysockets/baileys';

export const MAX_WELCOME_ATTEMPTS = 3;
const RETRY_DELAYS_MS = [1_500, 4_000];

export function resolveOwnAccountChatJid(rawUserId: string | undefined | null): string | null {
  if (!rawUserId) return null;
  const trimmed = String(rawUserId).trim();
  if (!trimmed) return null;
  // Convert device-qualified JID "254712345678:12@s.whatsapp.net" -> "254712345678@s.whatsapp.net"
  const [userPart, domainPart] = trimmed.split('@');
  const bareUser = (userPart || '').split(':')[0].replace(/[^\d]/g, '');
  if (!bareUser || bareUser.length < 7) return null;
  const domain = domainPart && domainPart.toLowerCase() === 'lid' ? 'lid' : 's.whatsapp.net';
  return `${bareUser}@${domain}`;
}

export function buildConnectionWelcomeMessage(params: {
  pushName?: string | null;
  prefix?: string | null;
  appUrl?: string | null;
}): string {
  const name = params.pushName ? String(params.pushName).trim().slice(0, 32).toUpperCase() : 'FRIEND';
  const prefix = (params.prefix || '.').trim() || '.';
  const url = (params.appUrl || 'https://ultrab0t-production.up.railway.app/').trim();
  return [
    `╭━━━━━━━━━━━━━━━━━━━━━━━━╮`,
    `┃  🟢 *ULTIMATEBOT CONNECTED*`,
    `┃  [ TUGI-RESPONDER READY ]`,
    `╰━━━━━━━━━━━━━━━━━━━━━━━━╯`,
    '',
    `👋 Hello, *${name}*!`,
    '',
    `I'm *Tugi-Responder*, your personalized WhatsApp helper inside *UltimateBot*.`,
    '',
    `🟢 *Connection Status:* ONLINE`,
    `🟢 *AI Assistant:* INITIALIZED`,
    `🟢 *Memory:* Isolated to your account`,
    '',
    `Type \`${prefix}menu\` anytime to open your command centre.`,
    '',
    `Example:`,
    `\`${prefix}menu\``,
    '',
    `Dashboard: ${url}`,
    `💚 *Powered by Ultimate Tech ©*`,
  ].join('\n');
}

export function shouldAttemptWelcomeDelivery(row: {
  welcome_sent_at: Date | string | null;
  welcome_attempts: number | null;
  welcome_account_jid?: string | null;
}, ownJid: string): boolean {
  if (row.welcome_sent_at) return false;
  if ((row.welcome_attempts ?? 0) >= MAX_WELCOME_ATTEMPTS) return false;
  if (row.welcome_account_jid && row.welcome_account_jid === ownJid && row.welcome_sent_at) return false;
  return true;
}

const inFlightWelcomes = new Set<string>();

export async function deliverConnectionWelcomeOnce(
  pool: Pool,
  params: {
    sessionId: string;
    userId: string;
    sock: Pick<WASocket, 'sendMessage' | 'user'>;
    prefix?: string;
    appUrl?: string;
    onSent?: (sent: unknown) => void;
    sleepFn?: (ms: number) => Promise<void>;
  }
): Promise<{ sent: boolean; skipped?: string; error?: string; targetJid?: string; attempts: number }> {
  const ownJid = resolveOwnAccountChatJid(params.sock.user?.id);
  if (!ownJid) {
    return { sent: false, skipped: 'missing_own_jid', attempts: 0 };
  }

  // Prevent concurrent double-sends inside the same worker process
  if (inFlightWelcomes.has(params.sessionId)) {
    return { sent: false, skipped: 'in_flight', targetJid: ownJid, attempts: 0 };
  }
  inFlightWelcomes.add(params.sessionId);

  const sleep = params.sleepFn ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  try {
    const check = await pool
      .query<{
        welcome_sent_at: Date | null;
        welcome_attempts: number | null;
        welcome_account_jid: string | null;
      }>(
        `SELECT welcome_sent_at, welcome_attempts, welcome_account_jid
         FROM bot_connections
         WHERE session_id = $1 AND user_id = $2
         LIMIT 1`,
        [params.sessionId, params.userId]
      )
      .catch(() => null);

    if (!check || !check.rows[0]) {
      return { sent: false, skipped: 'connection_row_unavailable', targetJid: ownJid, attempts: 0 };
    }

    const row = check.rows[0];
    if (!shouldAttemptWelcomeDelivery(row, ownJid)) {
      return {
        sent: false,
        skipped: row.welcome_sent_at ? 'already_sent' : 'max_attempts_reached',
        targetJid: ownJid,
        attempts: Number(row.welcome_attempts || 0),
      };
    }

    const messageText = buildConnectionWelcomeMessage({
      pushName: params.sock.user?.name || null,
      prefix: params.prefix,
      appUrl: params.appUrl,
    });

    let attemptsUsed = Number(row.welcome_attempts || 0);
    let lastError = '';

    while (attemptsUsed < MAX_WELCOME_ATTEMPTS) {
      // Increment attempt atomically only if still unsent
      const claim = await pool
        .query<{ welcome_attempts: number }>(
          `UPDATE bot_connections
           SET welcome_attempts = welcome_attempts + 1,
               welcome_account_jid = $3,
               updated_at = NOW()
           WHERE session_id = $1
             AND user_id = $2
             AND welcome_sent_at IS NULL
             AND welcome_attempts < $4
           RETURNING welcome_attempts`,
          [params.sessionId, params.userId, ownJid, MAX_WELCOME_ATTEMPTS]
        )
        .catch(() => null);

      if (!claim || claim.rowCount === 0) {
        return { sent: false, skipped: 'already_claimed_or_sent', targetJid: ownJid, attempts: attemptsUsed };
      }

      attemptsUsed = Number(claim.rows[0]?.welcome_attempts || attemptsUsed + 1);

      try {
        const sentMsg = await params.sock.sendMessage(ownJid, { text: messageText });
        params.onSent?.(sentMsg);
        await pool
          .query(
            `UPDATE bot_connections
             SET welcome_sent_at = NOW(),
                 welcome_last_error = NULL,
                 welcome_account_jid = $3,
                 updated_at = NOW()
             WHERE session_id = $1 AND user_id = $2`,
            [params.sessionId, params.userId, ownJid]
          )
          .catch(() => {});
        return { sent: true, targetJid: ownJid, attempts: attemptsUsed };
      } catch (err) {
        lastError = (err instanceof Error ? err.message : String(err)).slice(0, 240);
        await pool
          .query(
            `UPDATE bot_connections
             SET welcome_last_error = $3,
                 updated_at = NOW()
             WHERE session_id = $1 AND user_id = $2`,
            [params.sessionId, params.userId, lastError]
          )
          .catch(() => {});

        const delay = RETRY_DELAYS_MS[attemptsUsed - 1];
        if (attemptsUsed < MAX_WELCOME_ATTEMPTS && delay) {
          await sleep(delay);
        }
      }
    }

    return { sent: false, error: lastError || 'Welcome send failed', targetJid: ownJid, attempts: attemptsUsed };
  } finally {
    inFlightWelcomes.delete(params.sessionId);
  }
}
