import type { Pool } from 'pg';
import QRCode from 'qrcode';
import type { WAMessage, WASocket } from '@whiskeysockets/baileys';
import { downloadMediaMessage, jidNormalizedUser } from '@whiskeysockets/baileys';
import pino from 'pino';
import { resolveLogLevel } from '../lib/logger.js';
import {
  getDynamicFreeModelsForModality,
  isCreditOrQuotaError,
  isFreeOpenRouterModel,
  isKeyFreeTierOnly,
  isModelCoolingDown,
  markKeyFreeTierOnly,
  markModelCooldown,
  markModelHealthy,
  refreshLiveOpenRouterCatalog,
  resolveEnvApiKeyForProvider,
  resolveSharedEncryptedKeyForType,
} from './ai-router.js';
import {
  getAiControlConfig,
  isProviderAllowedUnderFreeMode,
  recordOpenRouterCall,
  resolveOpenRouterApiKeys,
} from './openrouter-quota.js';
import { decryptWorkerSecret } from './neon-auth-state.js';
import { formatIdentityDisplay, isLidIdentifier, normalizePhoneJid, resolveIdentity } from './identity-resolver.js';
import {
  addGroupWarning,
  createScheduledMessage,
  getGroupWarnings,
  getUserBotSettings,
  listScheduledMessages,
  resetGroupWarnings,
  updateUserBotSettings,
} from './user-settings.js';
import { parseReminderCommand, sanitizeShortText } from './behavior-store.js';
import { getGlobalFeatureFlags } from './feature-flags.js';

const logger = pino({ level: resolveLogLevel() });
const groupFloodWindow = new Map<string, number[]>();

// Safe recursive-descent math expression evaluator (no eval/Function)
export function evaluateMathExpression(expr: string): { ok: true; value: string } | { ok: false; error: string } {
  const input = expr.replace(/\s+/g, '').slice(0, 180);
  if (!input) return { ok: false, error: 'Enter a mathematical expression (e.g. .calc (15*8)+sqrt(144)).' };

  type Tok = { type: 'num'; val: number } | { type: 'op'; val: string } | { type: 'id'; val: string };
  const tokens: Tok[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i];
    if ((ch >= '0' && ch <= '9') || ch === '.') {
      let j = i;
      let dots = 0;
      while (j < input.length && ((input[j] >= '0' && input[j] <= '9') || input[j] === '.')) {
        if (input[j] === '.') dots += 1;
        j += 1;
      }
      if (dots > 1) return { ok: false, error: 'Invalid number formatting.' };
      const num = Number(input.slice(i, j));
      if (!Number.isFinite(num)) return { ok: false, error: 'Invalid number.' };
      tokens.push({ type: 'num', val: num });
      i = j;
      continue;
    }
    if (/[+\-*/%^()]/.test(ch)) {
      tokens.push({ type: 'op', val: ch });
      i += 1;
      continue;
    }
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')) {
      let j = i;
      while (j < input.length && /[a-zA-Z]/.test(input[j])) j += 1;
      tokens.push({ type: 'id', val: input.slice(i, j).toLowerCase() });
      i = j;
      continue;
    }
    return { ok: false, error: `Unsupported character "${ch}" in expression.` };
  }

  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const parseExpr = (): number => {
    let left = parseTerm();
    while (peek()?.type === 'op' && (peek()!.val === '+' || peek()!.val === '-')) {
      const op = (consume() as { type: 'op'; val: string }).val;
      const right = parseTerm();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  };

  const parseTerm = (): number => {
    let left = parsePower();
    while (peek()?.type === 'op' && (peek()!.val === '*' || peek()!.val === '/' || peek()!.val === '%')) {
      const op = (consume() as { type: 'op'; val: string }).val;
      const right = parsePower();
      if ((op === '/' || op === '%') && right === 0) throw new Error('Division by zero');
      left = op === '*' ? left * right : op === '/' ? left / right : left % right;
    }
    return left;
  };

  const parsePower = (): number => {
    const base = parseUnary();
    if (peek()?.type === 'op' && peek()!.val === '^') {
      consume();
      const exp = parsePower();
      return Math.pow(base, exp);
    }
    return base;
  };

  const parseUnary = (): number => {
    if (peek()?.type === 'op' && peek()!.val === '-') {
      consume();
      return -parseUnary();
    }
    if (peek()?.type === 'op' && peek()!.val === '+') {
      consume();
      return parseUnary();
    }
    return parsePrimary();
  };

  const parsePrimary = (): number => {
    const t = peek();
    if (!t) throw new Error('Unexpected end of expression');
    if (t.type === 'num') {
      consume();
      return t.val;
    }
    if (t.type === 'id') {
      consume();
      if (t.val === 'pi') return Math.PI;
      if (t.val === 'e') return Math.E;
      if (peek()?.type === 'op' && peek()!.val === '(') {
        consume();
        const arg = parseExpr();
        if (peek()?.type !== 'op' || peek()!.val !== ')') throw new Error('Missing closing parenthesis');
        consume();
        if (t.val === 'sqrt') return Math.sqrt(arg);
        if (t.val === 'abs') return Math.abs(arg);
        if (t.val === 'round') return Math.round(arg);
        if (t.val === 'floor') return Math.floor(arg);
        if (t.val === 'ceil') return Math.ceil(arg);
        if (t.val === 'sin') return Math.sin(arg);
        if (t.val === 'cos') return Math.cos(arg);
        if (t.val === 'tan') return Math.tan(arg);
        if (t.val === 'log') return Math.log10(arg);
        if (t.val === 'ln') return Math.log(arg);
      }
      throw new Error(`Unknown identifier "${t.val}"`);
    }
    if (t.type === 'op' && t.val === '(') {
      consume();
      const val = parseExpr();
      if (peek()?.type !== 'op' || peek()!.val !== ')') throw new Error('Missing closing parenthesis');
      consume();
      return val;
    }
    throw new Error('Invalid syntax');
  };

  try {
    const result = parseExpr();
    if (pos !== tokens.length || !Number.isFinite(result)) {
      return { ok: false, error: 'Could not evaluate that expression.' };
    }
    const formatted = Number.isInteger(result) ? String(result) : Number(result.toFixed(6)).toString();
    return { ok: true, value: formatted };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Invalid expression' };
  }
}

export async function fetchWeatherReport(city: string): Promise<string> {
  const cleanCity = sanitizeShortText(city, 80);
  if (!cleanCity) return 'Provide a city name (e.g. *.weather Nairobi*).';

  try {
    const geoRes = await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(cleanCity)}&count=1&language=en&format=json`,
      { signal: AbortSignal.timeout(8_000) }
    );
    if (!geoRes.ok) return 'Weather lookup service is temporarily unavailable.';
    const geo = (await geoRes.json()) as {
      results?: Array<{ name: string; country?: string; latitude: number; longitude: number; timezone?: string }>;
    };
    const place = geo.results?.[0];
    if (!place) return `Could not find a city matching "${cleanCity}".`;

    const wxRes = await fetch(
      `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,relative_humidity_2m,apparent_temperature,wind_speed_10m,weather_code&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=1`,
      { signal: AbortSignal.timeout(8_000) }
    );
    if (!wxRes.ok) return 'Weather forecast service is temporarily unavailable.';
    const wx = (await wxRes.json()) as {
      current?: {
        temperature_2m?: number;
        apparent_temperature?: number;
        relative_humidity_2m?: number;
        wind_speed_10m?: number;
        weather_code?: number;
      };
      daily?: {
        temperature_2m_max?: number[];
        temperature_2m_min?: number[];
      };
    };

    const cur = wx.current;
    if (!cur) return 'Forecast data is currently unavailable for that location.';
    const code = Number(cur.weather_code ?? 0);
    const cond =
      code === 0
        ? 'Clear sky'
        : code <= 3
          ? 'Partly cloudy'
          : code <= 48
            ? 'Foggy'
            : code <= 67
              ? 'Rain'
              : code <= 77
                ? 'Snow'
                : code <= 82
                  ? 'Rain showers'
                  : 'Thunderstorm';

    const hi = wx.daily?.temperature_2m_max?.[0];
    const lo = wx.daily?.temperature_2m_min?.[0];
    const hiLo = hi !== undefined && lo !== undefined ? `\n• High / Low: ${hi}°C / ${lo}°C` : '';
    return [
      `🌤️ *Weather — ${place.name}${place.country ? `, ${place.country}` : ''}*`,
      `• Condition: ${cond}`,
      `• Temperature: ${cur.temperature_2m ?? '?'}°C (feels like ${cur.apparent_temperature ?? '?'}°C)${hiLo}`,
      `• Humidity: ${cur.relative_humidity_2m ?? '?'}% · Wind: ${cur.wind_speed_10m ?? '?'} km/h`,
    ].join('\n');
  } catch {
    return 'Unable to reach weather service right now. Try again shortly.';
  }
}

export async function translateText(pool: Pool, targetLang: string, text: string): Promise<string> {
  const cleanLang = sanitizeShortText(targetLang, 30);
  const cleanText = sanitizeShortText(text, 900);
  if (!cleanLang || !cleanText) {
    return 'Usage: *.tr <language> <text>* (example: *.tr es Good morning friend*)';
  }

  // Try configured active LLM first (reusing shared keys & failing over to :free OpenRouter models on quota errors)
  const provRes = await pool
    .query<{ base_url: string; default_model: string; provider_type: string; encrypted_api_key: string }>(
      `SELECT base_url, default_model, provider_type, encrypted_api_key
       FROM ai_providers WHERE enabled = true ORDER BY priority ASC LIMIT 6`
    )
    .catch(() => ({ rows: [] as Array<{ base_url: string; default_model: string; provider_type: string; encrypted_api_key: string }> }));

  const ctrlCfg = await getAiControlConfig(pool).catch(() => null);
  const shieldFreeOnly = ctrlCfg ? ctrlCfg.freeOnlyMode : true;

  void refreshLiveOpenRouterCatalog().catch(() => null);
  const dynamicFree = getDynamicFreeModelsForModality('text');
  const poolOrKeys = await resolveOpenRouterApiKeys(pool).catch(() => [] as string[]);
  const triedPairs = new Set<string>();
  let orAttempted = false;
  let orCalls = 0;

  for (const p of provRes.rows) {
    // Strictly block paid non-OpenRouter providers when Free-Only Shield is enabled
    if (shieldFreeOnly && p.provider_type !== 'openrouter') {
      continue;
    }
    if (p.provider_type === 'openrouter' && (orAttempted || orCalls >= 2)) {
      continue;
    }

    let key = '';
    if (p.provider_type === 'openrouter' && poolOrKeys.length > 0) {
      key = poolOrKeys[0];
      orAttempted = true;
    } else {
      try {
        key = p.encrypted_api_key ? decryptWorkerSecret(p.encrypted_api_key) : '';
      } catch {
        key = '';
      }
      if (!key) {
        const shared = await resolveSharedEncryptedKeyForType(pool, p.provider_type).catch(() => null);
        key = shared?.plainApiKey || resolveEnvApiKeyForProvider(p.provider_type);
      }
      if (p.provider_type === 'openrouter' && key) orAttempted = true;
    }
    if (!key) continue;

    const freeOnly =
      p.provider_type === 'openrouter' && (shieldFreeOnly || isKeyFreeTierOnly(key));
    const modelsToTry =
      p.provider_type === 'openrouter'
        ? Array.from(
            new Set([
              ...(freeOnly && !isFreeOpenRouterModel(p.default_model) ? [] : [p.default_model]),
              ...dynamicFree.slice(0, 6),
            ])
          ).filter(Boolean)
        : [p.default_model];

    const healthyFirst = [
      ...modelsToTry.filter((m) => !isModelCoolingDown(key, m)),
      ...modelsToTry.filter((m) => isModelCoolingDown(key, m)),
    ].slice(0, p.provider_type === 'openrouter' ? 2 : 3);

    const base = p.base_url.trim().replace(/\/+$/, '');
    const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;

    for (const model of healthyFirst) {
      if (p.provider_type === 'openrouter' && orCalls >= 2) break;
      if (
        p.provider_type === 'openrouter' &&
        !isProviderAllowedUnderFreeMode(p.provider_type, model, freeOnly)
      ) {
        continue;
      }
      const pairKey = `${key.slice(-8)}::${model}`;
      if (triedPairs.has(pairKey)) continue;
      triedPairs.add(pairKey);
      if (p.provider_type === 'openrouter') orCalls += 1;

      const t0 = Date.now();
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
          body: JSON.stringify({
            model,
            max_tokens: 350,
            messages: [
              {
                role: 'system',
                content: `Translate the user's text accurately into ${cleanLang}. Reply with ONLY the translated text.`,
              },
              { role: 'user', content: cleanText },
            ],
          }),
          signal: AbortSignal.timeout(12_000),
        });
        if (res.ok) {
          if (p.provider_type === 'openrouter') recordOpenRouterCall(res.status, undefined, key, pool);
          const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
          const out = json.choices?.[0]?.message?.content?.trim();
          if (out) {
            markModelHealthy(key, 'text', model, Date.now() - t0);
            return `🌐 *${cleanLang}:*\n${out}`;
          }
        } else {
          const errText = await res.text().catch(() => '');
          if (p.provider_type === 'openrouter') recordOpenRouterCall(res.status, errText, key, pool);
          if (isCreditOrQuotaError(res.status, errText)) {
            if (p.provider_type === 'openrouter' && !isFreeOpenRouterModel(model)) {
              markKeyFreeTierOnly(key, 'translate_credit_limit');
            }
            markModelCooldown(key, model, 20 * 60_000, 'credit_limit');
          } else if (res.status === 429) {
            markModelCooldown(key, model, 45_000, 'rate_limit');
          } else if (res.status === 404) {
            markModelCooldown(key, model, 60 * 60_000, 'model_not_found');
          }
          if (res.status === 401) break;
        }
      } catch {
        // try next
      }
    }
  }

  // Public MyMemory fallback when ISO 2-letter target code is provided
  if (/^[a-z]{2}(?:-[a-z]{2})?$/i.test(cleanLang)) {
    try {
      const mm = await fetch(
        `https://api.mymemory.translated.net/get?q=${encodeURIComponent(cleanText)}&langpair=en|${encodeURIComponent(cleanLang.toLowerCase())}`,
        { signal: AbortSignal.timeout(8_000) }
      );
      if (mm.ok) {
        const json = (await mm.json()) as { responseData?: { translatedText?: string } };
        const translated = json.responseData?.translatedText?.trim();
        if (translated) return `🌐 *${cleanLang}:*\n${translated}`;
      }
    } catch {
      // ignore
    }
  }

  return 'Translation requires an active AI worker key or a 2-letter language code (e.g. *.tr es hello*).';
}

export async function createStickerReply(params: {
  sock: WASocket;
  sessionId: string;
  remoteJid: string;
  rawMessage: WAMessage;
  quotedMessage?: WAMessage;
}): Promise<{ ok: boolean; error?: string }> {
  const m = params.rawMessage.message;
  const hasDirectImage = Boolean(m?.imageMessage || m?.stickerMessage);
  const quotedImg = m?.extendedTextMessage?.contextInfo?.quotedMessage?.imageMessage;
  const targetMsg = hasDirectImage
    ? params.rawMessage
    : quotedImg
      ? ({
          key: {
            remoteJid: params.remoteJid,
            id: m?.extendedTextMessage?.contextInfo?.stanzaId || `q_${Date.now()}`,
            fromMe: false,
          },
          message: { imageMessage: quotedImg },
        } as WAMessage)
      : params.quotedMessage;

  if (!targetMsg) {
    return { ok: false, error: 'Send or reply to an image with *.sticker* to convert it into a WhatsApp sticker.' };
  }
  try {
    const buf = await downloadMediaMessage(
      targetMsg,
      'buffer',
      {},
      {
        logger: logger.child({ sessionId: params.sessionId }, { level: 'fatal' }),
        reuploadRequest: params.sock.updateMediaMessage,
      }
    );
    if (!buf || buf.length === 0 || buf.length > 4 * 1024 * 1024) {
      return { ok: false, error: 'Image must be non-empty and under 4MB to create a sticker.' };
    }
    await params.sock.sendMessage(params.remoteJid, { sticker: buf }, { quoted: params.rawMessage });
    return { ok: true };
  } catch {
    return { ok: false, error: 'Could not process image into sticker. Send a standard JPEG/PNG/WebP image.' };
  }
}

async function isParticipantGroupAdmin(sock: WASocket, groupJid: string, participantJids: string[]): Promise<boolean> {
  try {
    const meta = await sock.groupMetadata(groupJid);
    const wanted = new Set(participantJids.map((j) => j.split(':')[0].split('@')[0]));
    return meta.participants.some((p) => {
      if (p.admin !== 'admin' && p.admin !== 'superadmin') return false;
      const pBare = p.id.split(':')[0].split('@')[0];
      const lidBare = typeof p.lid === 'string' ? p.lid.split(':')[0].split('@')[0] : '';
      const pnBare = typeof p.phoneNumber === 'string' ? p.phoneNumber.split(':')[0].split('@')[0] : '';
      return wanted.has(pBare) || (lidBare && wanted.has(lidBare)) || (pnBare && wanted.has(pnBare));
    });
  } catch {
    return false;
  }
}

export async function handleGroupCommand(
  pool: Pool,
  params: {
    sock: WASocket;
    userId: string;
    sessionId: string;
    remoteJid: string;
    senderJid: string;
    isOwner: boolean;
    rawMessage: WAMessage;
    command: string;
    argsText: string;
    prefix: string;
    onBotSent?: (sent: WAMessage | undefined) => void;
  }
): Promise<string> {
  if (!params.remoteJid.endsWith('@g.us')) {
    return 'Group management commands can only be used inside a WhatsApp group.';
  }

  const [globalFlags, settings] = await Promise.all([
    getGlobalFeatureFlags(pool),
    getUserBotSettings(pool, params.userId),
  ]);
  if (globalFlags.maintenanceMode && !params.isOwner) {
    return '';
  }
  if (!globalFlags.groupManagementEnabled) {
    return 'Group management is currently disabled by administrator.';
  }
  if (!settings.groupManagementEnabled) {
    return `Group management is currently disabled in Bot Settings (*${params.prefix}menu* → 8).`;
  }

  const meta = await params.sock.groupMetadata(params.remoteJid);
  const senderKeys = [params.senderJid];
  const isSenderAuthorized = params.isOwner || (await isParticipantGroupAdmin(params.sock, params.remoteJid, senderKeys));

  if (params.command === 'group' || params.command === 'groupinfo') {
    const admins = meta.participants.filter((p) => p.admin === 'admin' || p.admin === 'superadmin').length;
    return [
      `*Group Info — ${meta.subject}*`,
      `• Members: ${meta.participants.length} (${admins} admin${admins === 1 ? '' : 's'})`,
      `• Welcome: ${settings.welcomeEnabled ? 'ON' : 'OFF'} · Goodbye: ${settings.goodbyeEnabled ? 'ON' : 'OFF'}`,
      `• Anti-Link: ${settings.antiLinkEnabled ? 'ON' : 'OFF'} · Anti-Spam: ${settings.antiSpamEnabled ? 'ON' : 'OFF'}`,
      `• Max Warnings: ${settings.maxWarnings}`,
      meta.desc ? `\n_${meta.desc.slice(0, 260)}_` : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  if (!isSenderAuthorized) {
    return 'Only the bot owner or a group admin can run moderation commands.';
  }

  const ownKeys = [params.sock.user?.id || '', params.sock.user?.lid || ''].filter(Boolean);
  const botIsAdmin = await isParticipantGroupAdmin(params.sock, params.remoteJid, ownKeys);

  if (params.command === 'link' || params.command === 'grouplink') {
    if (!botIsAdmin) return 'Make the bot a group admin first to fetch the invite link.';
    const code = await params.sock.groupInviteCode(params.remoteJid);
    return `🔗 *Group Invite Link:*\nhttps://chat.whatsapp.com/${code}`;
  }

  if (params.command === 'revoke' || params.command === 'revokelink') {
    if (!botIsAdmin) return 'Make the bot a group admin first to revoke the invite link.';
    const code = await params.sock.groupRevokeInvite(params.remoteJid);
    return `♻️ *Group Invite Link Revoked.*\nNew link: https://chat.whatsapp.com/${code}`;
  }

  if (params.command === 'getgdesc' || params.command === 'getgroupdesc') {
    return meta.desc
      ? `📝 *Group Description — ${meta.subject}*\n\n${meta.desc}`
      : `📝 *${meta.subject}* has no description set yet.`;
  }

  if (params.command === 'mute' || params.command === 'close') {
    if (!botIsAdmin) return 'Make the bot a group admin first to lock group messaging.';
    await params.sock.groupSettingUpdate(params.remoteJid, 'announcement');
    return '🔒 *Group muted.* Only group admins can send messages now.';
  }

  if (params.command === 'unmute' || params.command === 'open') {
    if (!botIsAdmin) return 'Make the bot a group admin first to open group messaging.';
    await params.sock.groupSettingUpdate(params.remoteJid, 'not_announcement');
    return '🔓 *Group unmuted.* All members can send messages again.';
  }

  if (params.command === 'setgname') {
    if (!botIsAdmin) return 'Make the bot a group admin first to rename the group.';
    const nextName = sanitizeShortText(params.argsText, 100);
    if (!nextName) return `Usage: *${params.prefix}setgname <new group name>*`;
    await params.sock.groupUpdateSubject(params.remoteJid, nextName);
    return `✅ Group renamed to *${nextName}*.`;
  }

  if (params.command === 'setgdesc') {
    if (!botIsAdmin) return 'Make the bot a group admin first to update the description.';
    const nextDesc = params.argsText.trim().slice(0, 512);
    if (!nextDesc) return `Usage: *${params.prefix}setgdesc <new description>*`;
    await params.sock.groupUpdateDescription(params.remoteJid, nextDesc);
    return `✅ Updated group description.`;
  }

  if (params.command === 'hidetag') {
    const mentions = meta.participants.map((p) => p.id);
    const note = params.argsText.trim() || '📢 Announcement';
    const sent = await params.sock.sendMessage(params.remoteJid, {
      text: note,
      mentions,
    });
    params.onBotSent?.(sent);
    return '';
  }

  if (params.command === 'tagall') {
    const mentions = meta.participants.map((p) => p.id);
    const note = params.argsText.trim() || 'Attention everyone';
    const tags = mentions.map((j) => `@${j.split(':')[0].split('@')[0]}`).join(' ');
    const sent = await params.sock.sendMessage(params.remoteJid, {
      text: `📢 *${note}*\n\n${tags}`,
      mentions,
    });
    params.onBotSent?.(sent);
    return '';
  }

  if (params.command === 'welcome' || params.command === 'goodbye' || params.command === 'antilink' || params.command === 'antispam') {
    if (!params.isOwner) return 'Only the bot owner can change group automation settings.';
    const [toggle, ...msgParts] = params.argsText.trim().split(/\s+/);
    const val = (toggle || '').toLowerCase();
    if (val !== 'on' && val !== 'off') {
      return `Usage: *${params.prefix}${params.command} on* or *${params.prefix}${params.command} off*`;
    }
    const boolVal = val === 'on';
    const customMsg = msgParts.join(' ').trim();
    const patch: Record<string, unknown> =
      params.command === 'welcome'
        ? { welcomeEnabled: boolVal, ...(customMsg ? { welcomeMessage: customMsg } : {}) }
        : params.command === 'goodbye'
          ? { goodbyeEnabled: boolVal, ...(customMsg ? { goodbyeMessage: customMsg } : {}) }
          : params.command === 'antilink'
            ? { antiLinkEnabled: boolVal }
            : { antiSpamEnabled: boolVal };
    await updateUserBotSettings(pool, params.userId, patch);
    return `✅ *${params.command}* set to *${boolVal ? 'ON' : 'OFF'}*.`;
  }

  const ctxMentions = params.rawMessage.message?.extendedTextMessage?.contextInfo?.mentionedJid ?? [];
  const quotedParticipant = params.rawMessage.message?.extendedTextMessage?.contextInfo?.participant;
  const typedTarget = params.argsText.trim() ? normalizePhoneJid(params.argsText.trim()) : null;
  const targetJid = ctxMentions[0] || quotedParticipant || typedTarget;
  if (!targetJid) {
    return `Tag/reply to a member or specify a phone number: *${params.prefix}${params.command} @user*`;
  }

  if (params.command === 'warn') {
    const count = await addGroupWarning(pool, {
      userId: params.userId,
      groupJid: params.remoteJid,
      participantJid: targetJid,
      reason: params.argsText || 'Warned by admin',
    });
    if (count >= settings.maxWarnings && botIsAdmin) {
      await params.sock.groupParticipantsUpdate(params.remoteJid, [targetJid], 'remove').catch(() => {});
      await resetGroupWarnings(pool, { userId: params.userId, groupJid: params.remoteJid, participantJid: targetJid });
      return `⚠️ @${targetJid.split('@')[0]} reached ${count}/${settings.maxWarnings} warnings and was removed.`;
    }
    return `⚠️ Warning issued to @${targetJid.split('@')[0]} (${count}/${settings.maxWarnings}).`;
  }

  if (params.command === 'resetwarn') {
    await resetGroupWarnings(pool, { userId: params.userId, groupJid: params.remoteJid, participantJid: targetJid });
    return `✅ Warnings reset for @${targetJid.split('@')[0]}.`;
  }

  if (!botIsAdmin) {
    return 'Make the bot a group admin first to perform kick/promote/demote.';
  }

  if (params.command === 'kick' || params.command === 'remove') {
    await params.sock.groupParticipantsUpdate(params.remoteJid, [targetJid], 'remove');
    return `👢 Removed participant from group.`;
  }
  if (params.command === 'promote') {
    await params.sock.groupParticipantsUpdate(params.remoteJid, [targetJid], 'promote');
    return `⭐ Promoted participant to admin.`;
  }
  if (params.command === 'demote') {
    await params.sock.groupParticipantsUpdate(params.remoteJid, [targetJid], 'demote');
    return `📉 Demoted participant.`;
  }

  return `Unknown group command "${params.command}".`;
}

export async function checkGroupAntiLinkAndSpam(
  pool: Pool,
  params: {
    sock: WASocket;
    userId: string;
    sessionId: string;
    remoteJid: string;
    senderJid: string;
    text: string;
    rawMessage: WAMessage;
  }
): Promise<boolean> {
  if (!params.remoteJid.endsWith('@g.us')) return false;
  const [globalFlags, settings] = await Promise.all([
    getGlobalFeatureFlags(pool),
    getUserBotSettings(pool, params.userId),
  ]);
  if (globalFlags.maintenanceMode || !globalFlags.groupManagementEnabled) return false;
  if (!settings.groupManagementEnabled || (!settings.antiLinkEnabled && !settings.antiSpamEnabled)) return false;

  const isAdmin = await isParticipantGroupAdmin(params.sock, params.remoteJid, [params.senderJid]);
  if (isAdmin) return false;

  const hasLink = /(?:chat\.whatsapp\.com\/[A-Za-z0-9]+|https?:\/\/\S+)/i.test(params.text);
  let reason: string | null = null;

  if (settings.antiLinkEnabled && hasLink) {
    reason = 'Unauthorized link posted (Anti-Link)';
  } else if (settings.antiSpamEnabled) {
    const key = `${params.sessionId}::${params.remoteJid}::${params.senderJid}`;
    const now = Date.now();
    const recent = (groupFloodWindow.get(key) || []).filter((ts) => now - ts < 8_000);
    recent.push(now);
    groupFloodWindow.set(key, recent);
    if (recent.length >= 6) {
      reason = 'Message flooding detected (Anti-Spam)';
    }
  }

  if (!reason) return false;

  const ownKeys = [params.sock.user?.id || '', params.sock.user?.lid || ''].filter(Boolean);
  const botIsAdmin = await isParticipantGroupAdmin(params.sock, params.remoteJid, ownKeys);
  if (botIsAdmin && params.rawMessage.key?.id) {
    await params.sock.sendMessage(params.remoteJid, { delete: params.rawMessage.key }).catch(() => {});
  }

  const count = await addGroupWarning(pool, {
    userId: params.userId,
    groupJid: params.remoteJid,
    participantJid: params.senderJid,
    reason,
  });

  if (count >= settings.maxWarnings && botIsAdmin) {
    await params.sock.groupParticipantsUpdate(params.remoteJid, [params.senderJid], 'remove').catch(() => {});
    await resetGroupWarnings(pool, {
      userId: params.userId,
      groupJid: params.remoteJid,
      participantJid: params.senderJid,
    });
    await params.sock
      .sendMessage(params.remoteJid, {
        text: `🚫 Removed participant after ${count}/${settings.maxWarnings} warnings (${reason}).`,
      })
      .catch(() => {});
  } else {
    const prevCount = await getGroupWarnings(pool, {
      userId: params.userId,
      groupJid: params.remoteJid,
      participantJid: params.senderJid,
    });
    await params.sock
      .sendMessage(params.remoteJid, {
        text: `⚠️ Warning ${prevCount}/${settings.maxWarnings}: ${reason}.`,
      })
      .catch(() => {});
  }
  return true;
}

export async function handleGroupWelcomeGoodbyeEvent(
  pool: Pool,
  params: {
    sock: WASocket;
    userId: string;
    sessionId: string;
    groupJid: string;
    action: string;
    participants: string[];
  }
): Promise<void> {
  if (params.action !== 'add' && params.action !== 'remove') return;
  const [globalFlags, settings] = await Promise.all([
    getGlobalFeatureFlags(pool),
    getUserBotSettings(pool, params.userId),
  ]);
  if (globalFlags.maintenanceMode || !globalFlags.groupManagementEnabled || !settings.groupManagementEnabled) return;
  if (params.action === 'add' && !settings.welcomeEnabled) return;
  if (params.action === 'remove' && !settings.goodbyeEnabled) return;

  let groupSubject = 'this group';
  try {
    const meta = await params.sock.groupMetadata(params.groupJid);
    if (meta.subject) groupSubject = meta.subject;
  } catch {
    // ignore
  }

  const names: string[] = [];
  const mentions: string[] = [];
  for (const p of params.participants.slice(0, 6)) {
    const id = await resolveIdentity(pool, {
      userId: params.userId,
      sessionId: params.sessionId,
      rawJid: p,
      sock: params.sock,
      persist: true,
    });
    names.push(
      formatIdentityDisplay({
        displayName: id.displayName,
        phoneNumber: id.phoneNumber,
        canonicalJid: id.canonicalJid,
        lidJid: id.lidJid,
      })
    );
    if (!isLidIdentifier(id.canonicalJid)) mentions.push(id.canonicalJid);
    else mentions.push(p);
  }

  const template =
    params.action === 'add'
      ? settings.welcomeMessage || 'Welcome {name} to {group}!'
      : settings.goodbyeMessage || 'Goodbye {name}!';
  const msg = template.replace(/\{name\}/gi, names.join(', ')).replace(/\{group\}/gi, groupSubject);
  await params.sock.sendMessage(params.groupJid, { text: msg, mentions }).catch(() => {});
}

export async function handleScheduleCommand(
  pool: Pool,
  params: {
    sock: WASocket;
    userId: string;
    sessionId: string;
    remoteJid: string;
    argsText: string;
    prefix: string;
  }
): Promise<string> {
  const [globalFlags, settings] = await Promise.all([
    getGlobalFeatureFlags(pool),
    getUserBotSettings(pool, params.userId),
  ]);
  if (globalFlags.maintenanceMode) {
    return 'Bot is currently in maintenance mode.';
  }
  if (!globalFlags.schedulingEnabled) {
    return 'Scheduling is currently disabled by administrator.';
  }
  if (!settings.schedulingEnabled) {
    return 'Scheduling is currently disabled in Bot Settings.';
  }

  const trimmed = params.argsText.trim();
  if (!trimmed || trimmed.toLowerCase() === 'list') {
    const items = await listScheduledMessages(pool, { userId: params.userId, status: 'pending', limit: 10 });
    if (items.length === 0) {
      return `No pending scheduled messages.\nUsage: *${params.prefix}schedule 30m check the oven* or *${params.prefix}schedule 2h +254712345678 | Happy birthday!*`;
    }
    const lines = items.map((s, idx) => {
      const when = new Date(s.sendAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      return `${idx + 1}. [${when}] → ${s.remoteJid.split('@')[0]}: "${s.content.slice(0, 60)}" (id: ${s.id.slice(0, 8)})`;
    });
    return `*Pending Scheduled Messages*\n${lines.join('\n')}`;
  }

  // Try syntax: "<timeSpec> <targetJidOrPhone> | <message>" or fallback to parseReminderCommand for current chat
  const pipeIdx = trimmed.indexOf('|');
  if (pipeIdx > 0) {
    const left = trimmed.slice(0, pipeIdx).trim();
    const content = trimmed.slice(pipeIdx + 1).trim();
    const leftParts = left.split(/\s+/);
    const targetToken = leftParts.length >= 2 ? leftParts[leftParts.length - 1] : 'me';
    const timeSpec = leftParts.length >= 2 ? leftParts.slice(0, -1).join(' ') : leftParts[0];

    const parsed = parseReminderCommand(`${params.prefix}remind ${timeSpec} ${content}`, params.prefix);
    if (!parsed.matched || !parsed.ok) {
      return parsed.matched ? parsed.error : `Invalid schedule format.`;
    }

    let targetJid = params.remoteJid;
    if (targetToken.toLowerCase() !== 'me' && targetToken.toLowerCase() !== 'here') {
      targetJid = targetToken.includes('@')
        ? jidNormalizedUser(targetToken)
        : normalizePhoneJid(targetToken) || params.remoteJid;
    }

    const created = await createScheduledMessage(pool, {
      userId: params.userId,
      sessionId: params.sessionId,
      remoteJid: targetJid,
      content: parsed.reminderText,
      sendAt: parsed.triggerAt,
    });
    return `📅 Scheduled message for *${parsed.humanWhen}* → ${targetJid.split('@')[0]} (id: ${created.id.slice(0, 8)}).`;
  }

  const parsed = parseReminderCommand(`${params.prefix}remind ${trimmed}`, params.prefix);
  if (!parsed.matched || !parsed.ok) {
    return parsed.matched ? parsed.error : `Usage: *${params.prefix}schedule 30m Hello!*`;
  }
  const created = await createScheduledMessage(pool, {
    userId: params.userId,
    sessionId: params.sessionId,
    remoteJid: params.remoteJid,
    content: parsed.reminderText,
    sendAt: parsed.triggerAt,
  });
  return `📅 Scheduled message for *${parsed.humanWhen}* in this chat (id: ${created.id.slice(0, 8)}).`;
}

const SMALL_CAPS_MAP: Record<string, string> = {
  a: 'ᴀ', b: 'ʙ', c: 'ᴄ', d: 'ᴅ', e: 'ᴇ', f: 'ꜰ', g: 'ɢ', h: 'ʜ', i: 'ɪ', j: 'ᴊ',
  k: 'ᴋ', l: 'ʟ', m: 'ᴍ', n: 'ɴ', o: 'ᴏ', p: 'ᴘ', q: 'ǫ', r: 'ʀ', s: 'ꜱ', t: 'ᴛ',
  u: 'ᴜ', v: 'ᴠ', w: 'ᴡ', x: 'x', y: 'ʏ', z: 'ᴢ',
};

function mapAsciiOffset(input: string, upperStart: number, lowerStart: number, digitStart?: number): string {
  let out = '';
  for (const ch of input) {
    const code = ch.charCodeAt(0);
    if (code >= 65 && code <= 90) out += String.fromCodePoint(upperStart + (code - 65));
    else if (code >= 97 && code <= 122) out += String.fromCodePoint(lowerStart + (code - 97));
    else if (digitStart !== undefined && code >= 48 && code <= 57) out += String.fromCodePoint(digitStart + (code - 48));
    else out += ch;
  }
  return out;
}

export function toSmallCaps(input: string): string {
  return [...input].map((ch) => SMALL_CAPS_MAP[ch.toLowerCase()] ?? ch).join('');
}

export function toMathBold(input: string): string {
  return mapAsciiOffset(input, 0x1d400, 0x1d41a, 0x1d7ce);
}

export function formatFancyTextReply(input: string, prefix = '.'): string {
  const clean = sanitizeShortText(input, 120);
  if (!clean) return `Usage: *${prefix}fancy Ultimate Bot*`;
  return [
    `✨ *Stylish Fonts for:* ${clean}`,
    '',
    `1. *Small Caps:* ${toSmallCaps(clean)}`,
    `2. *Bold Serif:* ${toMathBold(clean)}`,
    `3. *Sans Bold:* ${mapAsciiOffset(clean, 0x1d5d4, 0x1d5ee, 0x1d7ec)}`,
    `4. *Monospace:* ${mapAsciiOffset(clean, 0x1d670, 0x1d68a, 0x1d7f6)}`,
    `5. *Double-Struck:* ${mapAsciiOffset(clean, 0x1d538, 0x1d552, 0x1d7d8)}`,
  ].join('\n');
}

const CITY_TIMEZONE_ALIASES: Record<string, string> = {
  nairobi: 'Africa/Nairobi',
  kenya: 'Africa/Nairobi',
  mombasa: 'Africa/Nairobi',
  kampala: 'Africa/Kampala',
  uganda: 'Africa/Kampala',
  kigali: 'Africa/Kigali',
  dar: 'Africa/Dar_es_Salaam',
  tanzania: 'Africa/Dar_es_Salaam',
  lagos: 'Africa/Lagos',
  nigeria: 'Africa/Lagos',
  accra: 'Africa/Accra',
  ghana: 'Africa/Accra',
  johannesburg: 'Africa/Johannesburg',
  cairo: 'Africa/Cairo',
  london: 'Europe/London',
  uk: 'Europe/London',
  paris: 'Europe/Paris',
  berlin: 'Europe/Berlin',
  dubai: 'Asia/Dubai',
  uae: 'Asia/Dubai',
  riyadh: 'Asia/Riyadh',
  india: 'Asia/Kolkata',
  mumbai: 'Asia/Kolkata',
  delhi: 'Asia/Kolkata',
  tokyo: 'Asia/Tokyo',
  singapore: 'Asia/Singapore',
  sydney: 'Australia/Sydney',
  newyork: 'America/New_York',
  nyc: 'America/New_York',
  losangeles: 'America/Los_Angeles',
  la: 'America/Los_Angeles',
  chicago: 'America/Chicago',
  toronto: 'America/Toronto',
  utc: 'UTC',
  eat: 'Africa/Nairobi',
};

export function formatWorldTimeReport(query: string): string {
  const raw = sanitizeShortText(query, 60);
  const key = raw.toLowerCase().replace(/[^a-z0-9/_-]/g, '');
  const tz = raw ? CITY_TIMEZONE_ALIASES[key] || raw : 'Africa/Nairobi';
  try {
    const now = new Date();
    const formatted = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      weekday: 'short',
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      timeZoneName: 'short',
    }).format(now);
    return `🕒 *Current Time (${tz})*\n${formatted}`;
  } catch {
    return `❌ Unknown city or timezone "${raw}". Try *nairobi*, *london*, *dubai*, *tokyo*, or *America/New_York*.`;
  }
}

export async function lookupDictionaryWord(word: string, prefix = '.'): Promise<string> {
  const clean = sanitizeShortText(word, 50).replace(/[^a-zA-Z-]/g, '');
  if (!clean) return `Usage: *${prefix}define serendipity*`;
  try {
    const res = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(clean)}`, {
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return `No dictionary entry found for "*${clean}*".`;
    const data = (await res.json()) as Array<{
      word?: string;
      phonetic?: string;
      meanings?: Array<{
        partOfSpeech?: string;
        definitions?: Array<{ definition?: string; example?: string }>;
      }>;
    }>;
    const entry = data[0];
    if (!entry?.meanings?.length) return `No definitions found for "*${clean}*".`;
    const lines = [`📖 *${entry.word || clean}*${entry.phonetic ? ` (${entry.phonetic})` : ''}`];
    for (const m of entry.meanings.slice(0, 3)) {
      const def = m.definitions?.[0];
      if (!def?.definition) continue;
      lines.push(`\n_${m.partOfSpeech || 'term'}_: ${def.definition}`);
      if (def.example) lines.push(`> Example: "${def.example}"`);
    }
    return lines.join('\n');
  } catch {
    return 'Dictionary service is temporarily unreachable. Try again in a moment.';
  }
}

const FALLBACK_JOKES = [
  'Why do programmers prefer dark mode?\nBecause light attracts bugs.',
  'I told my phone I needed more space.\nNow it keeps suggesting we take a break.',
  'Parallel lines have so much in common.\nIt is a shame they will never meet.',
  'My wallet is like an onion.\nOpening it makes me cry.',
];

const FALLBACK_QUOTES = [
  'Discipline weighs ounces; regret weighs tons.',
  'Small consistent steps quietly beat sudden bursts of motivation.',
  'Do what makes your future self proud of how you handled today.',
  'Protect your peace like your battery at 3%.',
];

const FALLBACK_FACTS = [
  'Honey never spoils — archaeologists have tasted 3,000-year-old pots of honey from Egyptian tombs and found it still edible.',
  'Octopuses have three hearts and blue copper-based blood.',
  'A day on Venus is longer than a year on Venus.',
  'Bananas are botanically classified as berries, whereas strawberries are not.',
];

const TRUTHS = [
  'What is one goal you are secretly working toward this year that most people do not know about?',
  'Who is the last person whose text made you smile without meaning to?',
  'What is a green flag in people that instantly wins you over?',
  'If you could relive one single day from the past two years, which day would it be?',
];

const DARES = [
  'Send a genuine 1-line compliment to the 3rd contact in your recent chats.',
  'Drop a voice note saying "good vibes only today" without laughing.',
  'Text someone you miss "Hey, just checking you are doing okay today."',
  'Tell the group one bold goal you are committing to finish this week.',
];

const WYR_PROMPTS = [
  'Would you rather always know when someone is lying, OR never be lied to again?',
  'Would you rather have 10x focus for 2 hours a day, OR need only 3 hours of sleep with full energy?',
  'Would you rather travel anywhere free forever, OR eat any meal anywhere free forever?',
  'Would you rather relive your funniest memory, OR get a sneak peek at 5 years from today?',
];

const COMPLIMENTS = [
  'Your vibe genuinely makes conversations feel lighter without even trying.',
  'You actually notice the small details other people walk right past.',
  'You handle chaos with way more grace than you give yourself credit for.',
  'Anyone who gets your undivided attention is honestly lucky.',
];

function pickRandom<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

export async function fetchFunPrompt(
  kind: 'joke' | 'quote' | 'fact' | 'truth' | 'dare' | 'wyr' | 'compliment'
): Promise<string> {
  if (kind === 'truth') return `🎯 *Truth:*\n${pickRandom(TRUTHS)}`;
  if (kind === 'dare') return `🔥 *Dare:*\n${pickRandom(DARES)}`;
  if (kind === 'wyr') return `⚖️ *Would You Rather:*\n${pickRandom(WYR_PROMPTS)}`;
  if (kind === 'compliment') return `✨ ${pickRandom(COMPLIMENTS)}`;

  if (kind === 'joke') {
    try {
      const r = await fetch('https://official-joke-api.appspot.com/random_joke', { signal: AbortSignal.timeout(5_000) });
      if (r.ok) {
        const j = (await r.json()) as { setup?: string; punchline?: string };
        if (j.setup && j.punchline) return `😂 *Joke:*\n${j.setup}\n\n${j.punchline}`;
      }
    } catch {
      // use curated fallback
    }
    return `😂 *Joke:*\n${pickRandom(FALLBACK_JOKES)}`;
  }

  if (kind === 'fact') {
    try {
      const r = await fetch('https://uselessfacts.jsph.pl/api/v2/facts/random?language=en', {
        signal: AbortSignal.timeout(5_000),
      });
      if (r.ok) {
        const f = (await r.json()) as { text?: string };
        if (f.text) return `🧠 *Fact:*\n${f.text}`;
      }
    } catch {
      // use curated fallback
    }
    return `🧠 *Fact:*\n${pickRandom(FALLBACK_FACTS)}`;
  }

  return `💭 *Quote:*\n"${pickRandom(FALLBACK_QUOTES)}"`;
}

export function computeShipCompatibility(rawArgs: string, senderFallback: string, prefix = '.'): string {
  const parts = rawArgs
    .replace(/@/g, '')
    .split(/[,+|&]|\s+x\s+|\s+and\s+|\s+/i)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0) {
    return `Usage: *${prefix}ship Alex & Sam* or *${prefix}ship @user1 @user2*`;
  }
  const a = parts[0];
  const b = parts[1] || senderFallback;
  const normalized = [a.toLowerCase(), b.toLowerCase()].sort().join('::');
  let hash = 7;
  for (let i = 0; i < normalized.length; i++) {
    hash = (hash * 31 + normalized.charCodeAt(i)) % 101;
  }
  const pct = Math.max(12, Math.min(99, hash));
  const filled = Math.round(pct / 10);
  const bar = '█'.repeat(filled) + '░'.repeat(10 - filled);
  const verdict =
    pct >= 85
      ? 'Instant chemistry — practically unfair ❤️‍🔥'
      : pct >= 65
        ? 'Strong sparks & effortless banter ✨'
        : pct >= 45
          ? 'Interesting balance — could surprise everyone 👀'
          : 'Better as chaos partners-in-crime 😂';
  return `💘 *Match Meter: ${a} × ${b}*\n[${bar}] *${pct}%*\n${verdict}`;
}

export async function generateQrImageReply(params: {
  sock: WASocket;
  chatJid: string;
  text: string;
  rawMessage: WAMessage;
  prefix: string;
  onBotSent?: (sent: WAMessage | undefined) => void;
}): Promise<{ ok: boolean; error?: string }> {
  const clean = params.text.trim().slice(0, 800);
  if (!clean) {
    return { ok: false, error: `Usage: *${params.prefix}qr https://example.com*` };
  }
  try {
    const png = await QRCode.toBuffer(clean, { width: 512, margin: 2 });
    const sent = await params.sock.sendMessage(
      params.chatJid,
      { image: png, caption: `📱 *QR Code*\n${clean.slice(0, 180)}` },
      { quoted: params.rawMessage }
    );
    params.onBotSent?.(sent);
    return { ok: true };
  } catch {
    return { ok: false, error: 'Could not generate QR code for that text.' };
  }
}

export async function fetchAndSendProfilePic(params: {
  sock: WASocket;
  chatJid: string;
  targetJid: string;
  rawMessage: WAMessage;
  onBotSent?: (sent: WAMessage | undefined) => void;
}): Promise<{ ok: boolean; error?: string }> {
  try {
    let url: string | undefined;
    try {
      url = await params.sock.profilePictureUrl(params.targetJid, 'image');
    } catch {
      url = await params.sock.profilePictureUrl(params.targetJid, 'preview').catch(() => undefined);
    }
    if (!url) {
      return { ok: false, error: 'No visible profile photo available (may be private).' };
    }
    const res = await fetch(url, { signal: AbortSignal.timeout(8_000) });
    if (!res.ok) {
      return { ok: false, error: 'Could not download that profile photo right now.' };
    }
    const buf = Buffer.from(await res.arrayBuffer());
    const sent = await params.sock.sendMessage(
      params.chatJid,
      { image: buf, caption: `🖼️ Profile picture for @${params.targetJid.split(':')[0].split('@')[0]}`, mentions: [params.targetJid] },
      { quoted: params.rawMessage }
    );
    params.onBotSent?.(sent);
    return { ok: true };
  } catch {
    return { ok: false, error: 'Unable to fetch profile photo (privacy settings or network).' };
  }
}

export async function sendNativeWhatsAppPoll(params: {
  sock: WASocket;
  chatJid: string;
  argsText: string;
  prefix: string;
  onBotSent?: (sent: WAMessage | undefined) => void;
}): Promise<{ ok: boolean; error?: string }> {
  const segments = params.argsText
    .split('|')
    .map((s) => sanitizeShortText(s, 100))
    .filter(Boolean);
  if (segments.length < 3) {
    return {
      ok: false,
      error: `Usage: *${params.prefix}poll Best weekend movie? | Action | Comedy | Sci-Fi*`,
    };
  }
  const [name, ...options] = segments;
  const values = Array.from(new Set(options)).slice(0, 12);
  if (values.length < 2) {
    return { ok: false, error: 'Provide at least 2 distinct poll options separated by `|`.' };
  }
  try {
    const sent = await params.sock.sendMessage(params.chatJid, {
      poll: { name, values, selectableCount: 1 },
    });
    params.onBotSent?.(sent);
    return { ok: true };
  } catch {
    return { ok: false, error: 'Could not send poll in this chat right now.' };
  }
}

export async function checkWhatsAppNumberStatus(params: {
  sock: WASocket;
  phoneInput: string;
  prefix: string;
}): Promise<string> {
  const digits = params.phoneInput.replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15) {
    return `Usage: *${params.prefix}checkwa 254712345678*`;
  }
  const intl = digits.startsWith('0') && digits.length <= 10 ? `254${digits.slice(1)}` : digits;
  try {
    const results = await params.sock.onWhatsApp(intl);
    const match = results?.[0];
    if (!match || !match.exists) {
      return `❌ *+${intl}* does not appear to have an active WhatsApp account.`;
    }
    return [
      `✅ *+${intl} is registered on WhatsApp!*`,
      `• JID: \`${match.jid}\``,
      `• Direct link: https://wa.me/${intl}`,
    ].join('\n');
  } catch {
    return 'Unable to verify that number on WhatsApp right now.';
  }
}
