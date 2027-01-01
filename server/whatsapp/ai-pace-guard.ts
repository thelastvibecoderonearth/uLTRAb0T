import type { Pool } from 'pg';

export interface AiPaceConfig {
  enabled: boolean;
  minCooldownMs: number;
  maxRepliesPerMinute: number;
  maxRepliesPerHour: number;
  maxConsecutiveReplies: number;
  pauseMinutes: number;
  duplicateWindowMs: number;
  stopOnClosers: boolean;
}

export const DEFAULT_AI_PACE_CONFIG: AiPaceConfig = {
  enabled: true,
  minCooldownMs: 3_500,
  maxRepliesPerMinute: 6,
  maxRepliesPerHour: 35,
  maxConsecutiveReplies: 10,
  pauseMinutes: 10,
  duplicateWindowMs: 45_000,
  stopOnClosers: true,
};

interface ChatPaceState {
  replyTimestamps: number[];
  lastReplyAt: number;
  lastInboundNorm: string;
  lastInboundAt: number;
  pausedUntil: number;
  explicitMuteUntil: number;
}

const MAX_TRACKED_CHATS = 5_000;
const paceStates = new Map<string, ChatPaceState>();
let cachedPaceConfig: { value: AiPaceConfig; loadedAt: number } | null = null;

function clamp(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function normalizeAiPaceConfig(raw: Record<string, unknown> | null | undefined): AiPaceConfig {
  const obj = raw || {};
  return {
    enabled: obj.enabled === undefined ? true : Boolean(obj.enabled),
    minCooldownMs: clamp(obj.minCooldownMs, DEFAULT_AI_PACE_CONFIG.minCooldownMs, 0, 60_000),
    maxRepliesPerMinute: clamp(obj.maxRepliesPerMinute, DEFAULT_AI_PACE_CONFIG.maxRepliesPerMinute, 1, 60),
    maxRepliesPerHour: clamp(obj.maxRepliesPerHour, DEFAULT_AI_PACE_CONFIG.maxRepliesPerHour, 2, 500),
    maxConsecutiveReplies: clamp(obj.maxConsecutiveReplies, DEFAULT_AI_PACE_CONFIG.maxConsecutiveReplies, 2, 60),
    pauseMinutes: clamp(obj.pauseMinutes, DEFAULT_AI_PACE_CONFIG.pauseMinutes, 1, 1440),
    duplicateWindowMs: clamp(obj.duplicateWindowMs, DEFAULT_AI_PACE_CONFIG.duplicateWindowMs, 0, 300_000),
    stopOnClosers: obj.stopOnClosers === undefined ? true : Boolean(obj.stopOnClosers),
  };
}

export async function getAiPaceConfig(pool: Pool, force = false): Promise<AiPaceConfig> {
  if (!force && cachedPaceConfig && Date.now() - cachedPaceConfig.loadedAt < 30_000) {
    return cachedPaceConfig.value;
  }
  const res = await pool
    .query<{ value: unknown }>(`SELECT value FROM system_settings WHERE key = 'ai_pace_config' LIMIT 1`)
    .catch(() => ({ rows: [] as Array<{ value: unknown }> }));
  const raw = res.rows[0]?.value;
  let obj: Record<string, unknown> | null = null;
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) obj = parsed as Record<string, unknown>;
    } catch {
      obj = null;
    }
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  }
  const cfg = normalizeAiPaceConfig(obj);
  cachedPaceConfig = { value: cfg, loadedAt: Date.now() };
  return cfg;
}

export async function saveAiPaceConfig(pool: Pool, patch: Partial<AiPaceConfig>): Promise<AiPaceConfig> {
  const current = await getAiPaceConfig(pool, true);
  const next = normalizeAiPaceConfig({ ...current, ...patch } as Record<string, unknown>);
  await pool.query(
    `INSERT INTO system_settings (key, value, updated_at)
     VALUES ('ai_pace_config', $1::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [JSON.stringify(next)]
  );
  cachedPaceConfig = { value: next, loadedAt: Date.now() };
  return next;
}

export function isExplicitStopText(text: string): boolean {
  const clean = text.trim().toLowerCase();
  if (!clean || clean.length > 120) return false;
  return /\b(?:stop\s+(?:texting|replying|messaging|talking)|leave\s+me\s+alone|shut\s+up|don'?t\s+(?:text|reply|message)\s+me|do\s+not\s+(?:text|reply|message)|unsubscribe|mute\s+bot|acha\s+kunisms|wacha\s+kunisms|nyamaza|stop\s+bot)\b/i.test(
    clean
  );
}

export function isResumeText(text: string): boolean {
  const clean = text.trim().toLowerCase();
  return /^(?:resume|start\s+again|unmute|talk\s+to\s+me|come\s+back|reply\s+now|endelea)[.!]*$/i.test(clean);
}

export function isBareCloserAck(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.includes('?') || trimmed.length > 26) return false;
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length > 3) return false;
  // Pure acknowledgment emojis
  if (/^[\s👍👌🙏❤️🤝💯👏😊🔥✅🫡🫶]+$/u.test(trimmed)) return true;
  const clean = trimmed.toLowerCase().replace(/[.!,~]+$/g, '').trim();
  return /^(?:k|kk|ok|okay|okey|alright|aight|got it|noted|cool|nice|sure|bet|fine|true|word|same|sawa|poa|fiti|asante|thanks|thx|ty|thank you|tysm|np|no problem|bye|bye bye|gn|goodnight|good night|ttyl|see ya|baadaye|lala salama|peace|done)$/.test(
    clean
  );
}

function getOrCreateState(chatKey: string): ChatPaceState {
  let state = paceStates.get(chatKey);
  if (!state) {
    if (paceStates.size >= MAX_TRACKED_CHATS) {
      const oldestKey = paceStates.keys().next().value;
      if (oldestKey) paceStates.delete(oldestKey);
    }
    state = {
      replyTimestamps: [],
      lastReplyAt: 0,
      lastInboundNorm: '',
      lastInboundAt: 0,
      pausedUntil: 0,
      explicitMuteUntil: 0,
    };
    paceStates.set(chatKey, state);
  }
  return state;
}

export function resetAiPaceGuardForTests(): void {
  paceStates.clear();
  cachedPaceConfig = null;
}

export function evaluateAiPaceGuard(params: {
  chatKey: string;
  text: string;
  config?: AiPaceConfig;
  nowMs?: number;
  recordIfAllowed?: boolean;
}): {
  allow: boolean;
  reason?: string;
  cooldownUntilMs?: number;
} {
  const cfg = params.config ?? DEFAULT_AI_PACE_CONFIG;
  if (!cfg.enabled) return { allow: true };

  const now = params.nowMs ?? Date.now();
  const state = getOrCreateState(params.chatKey);
  const normText = params.text.trim().toLowerCase().replace(/\s+/g, ' ');

  if (isExplicitStopText(params.text)) {
    state.explicitMuteUntil = now + 24 * 60 * 60_000;
    return { allow: false, reason: 'explicit_stop_request', cooldownUntilMs: state.explicitMuteUntil };
  }

  if (state.explicitMuteUntil > now) {
    if (isResumeText(params.text)) {
      state.explicitMuteUntil = 0;
    } else {
      return { allow: false, reason: 'chat_muted_by_user', cooldownUntilMs: state.explicitMuteUntil };
    }
  }

  if (state.pausedUntil > now) {
    return { allow: false, reason: 'loop_breaker_paused', cooldownUntilMs: state.pausedUntil };
  }

  // Prune timestamps older than 1 hour
  state.replyTimestamps = state.replyTimestamps.filter((ts) => now - ts < 3_600_000);

  // Stop awkward endless replies on bare closers ("ok", "sawa", "thanks", "👍") right after bot already replied
  if (
    cfg.stopOnClosers &&
    state.lastReplyAt > 0 &&
    now - state.lastReplyAt < 10 * 60_000 &&
    isBareCloserAck(params.text)
  ) {
    return { allow: false, reason: 'natural_conversation_closer' };
  }

  // Deduplicate identical rapid repeated message bursts
  if (
    cfg.duplicateWindowMs > 0 &&
    normText.length >= 2 &&
    state.lastInboundNorm === normText &&
    now - state.lastInboundAt < cfg.duplicateWindowMs
  ) {
    return { allow: false, reason: 'duplicate_message_throttled' };
  }

  // Minimum per-chat cooldown gap
  if (cfg.minCooldownMs > 0 && state.lastReplyAt > 0 && now - state.lastReplyAt < cfg.minCooldownMs) {
    return {
      allow: false,
      reason: 'min_cooldown_active',
      cooldownUntilMs: state.lastReplyAt + cfg.minCooldownMs,
    };
  }

  // Rolling 1-minute limit
  const repliesLastMinute = state.replyTimestamps.filter((ts) => now - ts < 60_000).length;
  if (repliesLastMinute >= cfg.maxRepliesPerMinute) {
    return {
      allow: false,
      reason: 'rate_limit_per_minute',
      cooldownUntilMs: now + 15_000,
    };
  }

  // Rolling 1-hour limit
  if (state.replyTimestamps.length >= cfg.maxRepliesPerHour) {
    return {
      allow: false,
      reason: 'rate_limit_per_hour',
      cooldownUntilMs: now + 5 * 60_000,
    };
  }

  // Endless loop / ping-pong breaker (10-minute rolling window)
  const repliesLast10Min = state.replyTimestamps.filter((ts) => now - ts < 10 * 60_000).length;
  if (repliesLast10Min >= cfg.maxConsecutiveReplies) {
    state.pausedUntil = now + cfg.pauseMinutes * 60_000;
    return {
      allow: false,
      reason: 'loop_breaker_triggered',
      cooldownUntilMs: state.pausedUntil,
    };
  }

  state.lastInboundNorm = normText;
  state.lastInboundAt = now;

  if (params.recordIfAllowed !== false) {
    state.lastReplyAt = now;
    state.replyTimestamps.push(now);
  }

  return { allow: true };
}

export function recordAiPaceReplySent(chatKey: string, nowMs?: number): void {
  const now = nowMs ?? Date.now();
  const state = getOrCreateState(chatKey);
  state.lastReplyAt = now;
  state.replyTimestamps = state.replyTimestamps.filter((ts) => now - ts < 3_600_000);
  state.replyTimestamps.push(now);
}
