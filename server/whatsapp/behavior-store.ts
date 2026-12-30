import crypto from 'node:crypto';
import type { Pool } from 'pg';

export type ReplyMode = 'always_reply' | 'almost_always' | 'balanced' | 'smart_silence';
export type EmpathyLevel = 'high' | 'balanced' | 'direct';
export type FlirtLevel = 'off' | 'subtle' | 'playful' | 'romantic';
export type PersonaGender = 'neutral' | 'female' | 'male' | 'custom';
export type DayMood = 'great' | 'good' | 'neutral' | 'stressed' | 'rough' | 'masked_pain';

export interface WorkerBehaviorConfig {
  replyMode: ReplyMode;
  pauseOnOwnerTakeover: boolean;
  manualTakeoverPauseMinutes: number;
  humanTypingSimulation: boolean;
  liveTypingStream: boolean;
  smartSilenceInGroupsOnly: boolean;
  memoryLearningEnabled: boolean;
  emotionTrackingEnabled: boolean;
  maskedEmotionDetection: boolean;
  emotionalCheckInEnabled: boolean;
  empathyLevel: EmpathyLevel;
  flirtEnabled: boolean;
  flirtLevel: FlirtLevel;
  personaGender: PersonaGender;
  personaCustomGender: string;
  personaAge: number | null;
  personaVibe: string;
  customVibeNote: string;
  remindersEnabled: boolean;
  updatedAt: string;
}

export interface ContactMoodEntry {
  mood: DayMood;
  emotionalState: string;
  masked: boolean;
  at: string;
}

export interface ContactProfileRecord {
  id: string;
  userId: string;
  sessionId: string | null;
  remoteJid: string;
  displayName: string | null;
  dayMood: DayMood;
  moodConfidence: number;
  emotionalState: string | null;
  maskedEmotionDetected: boolean;
  maskedEmotionNote: string | null;
  relationshipVibe: string | null;
  personalityNotes: string | null;
  likes: string[];
  dislikes: string[];
  facts: string[];
  adminNotes: string | null;
  flirtOverride: FlirtLevel | null;
  moodHistory: ContactMoodEntry[];
  interactionsCount: number;
  lastMoodAt: string | null;
  updatedAt: string;
}

export interface DueReminderRow {
  id: string;
  userId: string;
  sessionId: string;
  remoteJid: string;
  reminderText: string;
  triggerAt: Date;
}

export const DEFAULT_BEHAVIOR_CONFIG: WorkerBehaviorConfig = {
  replyMode: 'always_reply',
  pauseOnOwnerTakeover: false,
  manualTakeoverPauseMinutes: 0,
  humanTypingSimulation: true,
  liveTypingStream: true,
  smartSilenceInGroupsOnly: true,
  memoryLearningEnabled: true,
  emotionTrackingEnabled: true,
  maskedEmotionDetection: true,
  emotionalCheckInEnabled: true,
  empathyLevel: 'high',
  flirtEnabled: false,
  flirtLevel: 'off',
  personaGender: 'neutral',
  personaCustomGender: '',
  personaAge: null,
  personaVibe: 'warm_human',
  customVibeNote: '',
  remindersEnabled: true,
  updatedAt: new Date(0).toISOString(),
};

const VALID_REPLY_MODES = new Set<ReplyMode>(['always_reply', 'almost_always', 'balanced', 'smart_silence']);
const VALID_EMPATHY_LEVELS = new Set<EmpathyLevel>(['high', 'balanced', 'direct']);
const VALID_FLIRT_LEVELS = new Set<FlirtLevel>(['off', 'subtle', 'playful', 'romantic']);
const VALID_GENDERS = new Set<PersonaGender>(['neutral', 'female', 'male', 'custom']);
const VALID_VIBES = new Set<string>([
  'warm_human',
  'confident_charming',
  'chill_bestie',
  'witty_sharp',
  'caring_soft',
  'executive_pro',
  'custom',
]);
const VALID_DAY_MOODS = new Set<DayMood>(['great', 'good', 'neutral', 'stressed', 'rough', 'masked_pain']);

let cachedBehaviorConfig: WorkerBehaviorConfig | null = null;
let cachedBehaviorAt = 0;
const BEHAVIOR_CACHE_TTL_MS = 10_000;

export function sanitizeShortText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/===/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function sanitizeStringList(raw: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const clean = sanitizeShortText(item, maxLen);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function normalizeBehaviorConfig(raw: unknown): WorkerBehaviorConfig {
  const obj =
    typeof raw === 'string'
      ? (() => {
          try {
            return JSON.parse(raw) as Record<string, unknown>;
          } catch {
            return {};
          }
        })()
      : raw && typeof raw === 'object' && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : {};

  const replyMode: ReplyMode = 'always_reply';
  const manualTakeoverPauseMinutes = 0;
  const pauseOnOwnerTakeover = false;

  const humanTypingSimulation =
    typeof obj.humanTypingSimulation === 'boolean'
      ? obj.humanTypingSimulation
      : DEFAULT_BEHAVIOR_CONFIG.humanTypingSimulation;

  const liveTypingStream =
    typeof obj.liveTypingStream === 'boolean'
      ? obj.liveTypingStream
      : DEFAULT_BEHAVIOR_CONFIG.liveTypingStream;

  const empathyLevel = VALID_EMPATHY_LEVELS.has(obj.empathyLevel as EmpathyLevel)
    ? (obj.empathyLevel as EmpathyLevel)
    : DEFAULT_BEHAVIOR_CONFIG.empathyLevel;

  const flirtEnabled = typeof obj.flirtEnabled === 'boolean' ? obj.flirtEnabled : DEFAULT_BEHAVIOR_CONFIG.flirtEnabled;
  let flirtLevel = VALID_FLIRT_LEVELS.has(obj.flirtLevel as FlirtLevel)
    ? (obj.flirtLevel as FlirtLevel)
    : DEFAULT_BEHAVIOR_CONFIG.flirtLevel;
  if (!flirtEnabled) flirtLevel = 'off';
  else if (flirtLevel === 'off') flirtLevel = 'subtle';

  const personaGender = VALID_GENDERS.has(obj.personaGender as PersonaGender)
    ? (obj.personaGender as PersonaGender)
    : DEFAULT_BEHAVIOR_CONFIG.personaGender;

  let personaAge: number | null = null;
  if (obj.personaAge !== null && obj.personaAge !== undefined && obj.personaAge !== '') {
    const n = Number(obj.personaAge);
    if (Number.isInteger(n) && n >= 18 && n <= 99) {
      personaAge = n;
    }
  }

  const personaVibe = VALID_VIBES.has(String(obj.personaVibe || ''))
    ? String(obj.personaVibe)
    : DEFAULT_BEHAVIOR_CONFIG.personaVibe;

  return {
    replyMode,
    pauseOnOwnerTakeover,
    manualTakeoverPauseMinutes,
    humanTypingSimulation,
    liveTypingStream,
    smartSilenceInGroupsOnly: true,
    memoryLearningEnabled:
      typeof obj.memoryLearningEnabled === 'boolean'
        ? obj.memoryLearningEnabled
        : DEFAULT_BEHAVIOR_CONFIG.memoryLearningEnabled,
    emotionTrackingEnabled:
      typeof obj.emotionTrackingEnabled === 'boolean'
        ? obj.emotionTrackingEnabled
        : DEFAULT_BEHAVIOR_CONFIG.emotionTrackingEnabled,
    maskedEmotionDetection:
      typeof obj.maskedEmotionDetection === 'boolean'
        ? obj.maskedEmotionDetection
        : DEFAULT_BEHAVIOR_CONFIG.maskedEmotionDetection,
    emotionalCheckInEnabled:
      typeof obj.emotionalCheckInEnabled === 'boolean'
        ? obj.emotionalCheckInEnabled
        : DEFAULT_BEHAVIOR_CONFIG.emotionalCheckInEnabled,
    empathyLevel,
    flirtEnabled,
    flirtLevel,
    personaGender,
    personaCustomGender: sanitizeShortText(obj.personaCustomGender, 40),
    personaAge,
    personaVibe,
    customVibeNote: sanitizeShortText(obj.customVibeNote, 400),
    remindersEnabled:
      typeof obj.remindersEnabled === 'boolean' ? obj.remindersEnabled : DEFAULT_BEHAVIOR_CONFIG.remindersEnabled,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date().toISOString(),
  };
}

export function validateBehaviorPatch(
  raw: Record<string, unknown>,
  current: WorkerBehaviorConfig
): { ok: true; next: WorkerBehaviorConfig } | { ok: false; error: string } {
  const next: Record<string, unknown> = { ...current };

  // Always Reply is permanently active; pause-on-text and smart-silence are disabled
  next.replyMode = 'always_reply';
  next.pauseOnOwnerTakeover = false;
  next.manualTakeoverPauseMinutes = 0;
  next.smartSilenceInGroupsOnly = true;

  if (raw.humanTypingSimulation !== undefined) {
    next.humanTypingSimulation = Boolean(raw.humanTypingSimulation);
  }
  if (raw.liveTypingStream !== undefined) {
    next.liveTypingStream = Boolean(raw.liveTypingStream);
  }
  if (raw.memoryLearningEnabled !== undefined) {
    next.memoryLearningEnabled = Boolean(raw.memoryLearningEnabled);
  }
  if (raw.emotionTrackingEnabled !== undefined) {
    next.emotionTrackingEnabled = Boolean(raw.emotionTrackingEnabled);
  }
  if (raw.maskedEmotionDetection !== undefined) {
    next.maskedEmotionDetection = Boolean(raw.maskedEmotionDetection);
  }
  if (raw.emotionalCheckInEnabled !== undefined) {
    next.emotionalCheckInEnabled = Boolean(raw.emotionalCheckInEnabled);
  }
  if (raw.remindersEnabled !== undefined) {
    next.remindersEnabled = Boolean(raw.remindersEnabled);
  }

  if (raw.empathyLevel !== undefined) {
    if (!VALID_EMPATHY_LEVELS.has(raw.empathyLevel as EmpathyLevel)) {
      return { ok: false, error: 'Choose a valid empathy level (high, balanced, or direct).' };
    }
    next.empathyLevel = raw.empathyLevel;
  }

  if (raw.flirtEnabled !== undefined) {
    next.flirtEnabled = Boolean(raw.flirtEnabled);
  }
  if (raw.flirtLevel !== undefined) {
    if (!VALID_FLIRT_LEVELS.has(raw.flirtLevel as FlirtLevel)) {
      return { ok: false, error: 'Choose a valid flirt level (off, subtle, playful, or romantic).' };
    }
    next.flirtLevel = raw.flirtLevel;
  }

  if (raw.personaGender !== undefined) {
    if (!VALID_GENDERS.has(raw.personaGender as PersonaGender)) {
      return { ok: false, error: 'Choose a valid persona gender (neutral, female, male, or custom).' };
    }
    next.personaGender = raw.personaGender;
  }
  if (raw.personaCustomGender !== undefined) {
    next.personaCustomGender = sanitizeShortText(raw.personaCustomGender, 40);
  }

  if (raw.personaAge !== undefined) {
    if (raw.personaAge === null || raw.personaAge === '') {
      next.personaAge = null;
    } else {
      const age = Number(raw.personaAge);
      if (!Number.isInteger(age) || age < 18 || age > 99) {
        return { ok: false, error: 'Persona age must be a whole adult age between 18 and 99 (or leave blank).' };
      }
      next.personaAge = age;
    }
  }

  if (raw.personaVibe !== undefined) {
    if (!VALID_VIBES.has(String(raw.personaVibe))) {
      return { ok: false, error: 'Choose a valid persona vibe preset.' };
    }
    next.personaVibe = String(raw.personaVibe);
  }
  if (raw.customVibeNote !== undefined) {
    next.customVibeNote = sanitizeShortText(raw.customVibeNote, 400);
  }

  next.updatedAt = new Date().toISOString();
  return { ok: true, next: normalizeBehaviorConfig(next) };
}

export async function ensureBehaviorTables(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS bot_contact_profiles (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      session_id TEXT,
      remote_jid TEXT NOT NULL,
      display_name TEXT,
      day_mood TEXT NOT NULL DEFAULT 'neutral',
      mood_confidence INTEGER NOT NULL DEFAULT 50,
      emotional_state TEXT,
      masked_emotion_detected BOOLEAN NOT NULL DEFAULT false,
      masked_emotion_note TEXT,
      relationship_vibe TEXT,
      personality_notes TEXT,
      likes JSONB NOT NULL DEFAULT '[]'::jsonb,
      dislikes JSONB NOT NULL DEFAULT '[]'::jsonb,
      facts JSONB NOT NULL DEFAULT '[]'::jsonb,
      admin_notes TEXT,
      flirt_override TEXT,
      mood_history JSONB NOT NULL DEFAULT '[]'::jsonb,
      interactions_count INTEGER NOT NULL DEFAULT 0,
      last_mood_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (user_id, remote_jid)
    )
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_bot_contact_profiles_updated
    ON bot_contact_profiles (updated_at DESC)
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS bot_reminders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      remote_jid TEXT NOT NULL,
      reminder_text TEXT NOT NULL,
      trigger_at TIMESTAMPTZ NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      last_error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      sent_at TIMESTAMPTZ
    )
  `);

  // Self-heal if an older/mismatched bot_reminders schema pre-existed (e.g. message/remind_at columns)
  await pool
    .query(`ALTER TABLE bot_reminders ADD COLUMN IF NOT EXISTS reminder_text TEXT NOT NULL DEFAULT ''`)
    .catch(() => {});
  await pool
    .query(`ALTER TABLE bot_reminders ADD COLUMN IF NOT EXISTS trigger_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`)
    .catch(() => {});
  await pool
    .query(`ALTER TABLE bot_reminders ADD COLUMN IF NOT EXISTS last_error TEXT`)
    .catch(() => {});
  await pool
    .query(`ALTER TABLE bot_reminders ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ`)
    .catch(() => {});
  await pool
    .query(`ALTER TABLE bot_reminders ALTER COLUMN message DROP NOT NULL`)
    .catch(() => {});
  await pool
    .query(`ALTER TABLE bot_reminders ALTER COLUMN remind_at DROP NOT NULL`)
    .catch(() => {});
  await pool
    .query(`
      UPDATE bot_reminders
      SET reminder_text = COALESCE(NULLIF(reminder_text, ''), message, ''),
          trigger_at = COALESCE(trigger_at, remind_at, created_at, NOW())
      WHERE (reminder_text IS NULL OR reminder_text = '')
         OR trigger_at IS NULL
    `)
    .catch(() => {});

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_bot_reminders_due
    ON bot_reminders (status, trigger_at ASC)
  `);
}

export async function getBehaviorConfig(pool: Pool, forceRefresh = false): Promise<WorkerBehaviorConfig> {
  const now = Date.now();
  if (!forceRefresh && cachedBehaviorConfig && now - cachedBehaviorAt < BEHAVIOR_CACHE_TTL_MS) {
    return cachedBehaviorConfig;
  }

  try {
    const res = await pool.query<{ value: unknown }>(
      `SELECT value FROM system_settings WHERE key = 'worker_behavior_config' LIMIT 1`
    );
    const normalized = normalizeBehaviorConfig(res.rows[0]?.value);
    cachedBehaviorConfig = normalized;
    cachedBehaviorAt = now;
    return normalized;
  } catch {
    return cachedBehaviorConfig ?? DEFAULT_BEHAVIOR_CONFIG;
  }
}

export async function saveBehaviorConfig(pool: Pool, config: WorkerBehaviorConfig): Promise<WorkerBehaviorConfig> {
  const normalized = normalizeBehaviorConfig({
    ...config,
    updatedAt: new Date().toISOString(),
  });
  await pool.query(
    `INSERT INTO system_settings (key, value, updated_at)
     VALUES ('worker_behavior_config', $1::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [JSON.stringify(normalized)]
  );
  cachedBehaviorConfig = normalized;
  cachedBehaviorAt = Date.now();
  return normalized;
}

function mapProfileRow(row: Record<string, unknown>): ContactProfileRecord {
  const dayMoodRaw = String(row.day_mood || 'neutral') as DayMood;
  const flirtRaw = row.flirt_override ? String(row.flirt_override) : null;
  const moodHistoryRaw = Array.isArray(row.mood_history) ? row.mood_history : [];
  const moodHistory: ContactMoodEntry[] = moodHistoryRaw
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
    .slice(0, 12)
    .map((entry) => ({
      mood: VALID_DAY_MOODS.has(entry.mood as DayMood) ? (entry.mood as DayMood) : 'neutral',
      emotionalState: sanitizeShortText(entry.emotionalState, 80) || 'steady',
      masked: Boolean(entry.masked),
      at: typeof entry.at === 'string' ? entry.at : new Date().toISOString(),
    }));

  return {
    id: String(row.id),
    userId: String(row.user_id),
    sessionId: row.session_id ? String(row.session_id) : null,
    remoteJid: String(row.remote_jid),
    displayName: row.display_name ? String(row.display_name) : null,
    dayMood: VALID_DAY_MOODS.has(dayMoodRaw) ? dayMoodRaw : 'neutral',
    moodConfidence: Math.max(0, Math.min(100, Number(row.mood_confidence ?? 50) || 50)),
    emotionalState: row.emotional_state ? String(row.emotional_state) : null,
    maskedEmotionDetected: Boolean(row.masked_emotion_detected),
    maskedEmotionNote: row.masked_emotion_note ? String(row.masked_emotion_note) : null,
    relationshipVibe: row.relationship_vibe ? String(row.relationship_vibe) : null,
    personalityNotes: row.personality_notes ? String(row.personality_notes) : null,
    likes: sanitizeStringList(row.likes, 15, 80),
    dislikes: sanitizeStringList(row.dislikes, 12, 80),
    facts: sanitizeStringList(row.facts, 18, 120),
    adminNotes: row.admin_notes ? String(row.admin_notes) : null,
    flirtOverride: flirtRaw && VALID_FLIRT_LEVELS.has(flirtRaw as FlirtLevel) ? (flirtRaw as FlirtLevel) : null,
    moodHistory,
    interactionsCount: Math.max(0, Number(row.interactions_count ?? 0) || 0),
    lastMoodAt: row.last_mood_at ? new Date(String(row.last_mood_at)).toISOString() : null,
    updatedAt: row.updated_at ? new Date(String(row.updated_at)).toISOString() : new Date().toISOString(),
  };
}

export async function getContactProfile(
  pool: Pool,
  userId: string,
  remoteJid: string
): Promise<ContactProfileRecord | null> {
  const res = await pool
    .query<Record<string, unknown>>(
      `SELECT * FROM bot_contact_profiles WHERE user_id = $1 AND remote_jid = $2 LIMIT 1`,
      [userId, remoteJid]
    )
    .catch(() => ({ rows: [] as Array<Record<string, unknown>> }));
  return res.rows[0] ? mapProfileRow(res.rows[0]) : null;
}

export async function listContactProfiles(pool: Pool, limit = 80): Promise<ContactProfileRecord[]> {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const res = await pool
    .query<Record<string, unknown>>(
      `SELECT * FROM bot_contact_profiles ORDER BY updated_at DESC LIMIT $1`,
      [safeLimit]
    )
    .catch(() => ({ rows: [] as Array<Record<string, unknown>> }));
  return res.rows.map(mapProfileRow);
}

function arraysEqualIgnoreCase(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].toLowerCase() !== b[i].toLowerCase()) return false;
  }
  return true;
}

export async function upsertContactMemory(
  pool: Pool,
  params: {
    userId: string;
    sessionId?: string | null;
    remoteJid: string;
    displayName?: string | null;
    dayMood?: DayMood;
    moodConfidence?: number;
    emotionalState?: string | null;
    maskedEmotionDetected?: boolean;
    maskedEmotionNote?: string | null;
    relationshipVibe?: string | null;
    personalityNotes?: string | null;
    addLikes?: string[];
    addDislikes?: string[];
    addFacts?: string[];
    incrementInteractions?: boolean;
  }
): Promise<ContactProfileRecord | null> {
  const existing = await getContactProfile(pool, params.userId, params.remoteJid);
  const id = existing?.id ?? crypto.randomUUID();

  const mergedLikes = sanitizeStringList([...(existing?.likes ?? []), ...(params.addLikes ?? [])], 15, 80);
  const mergedDislikes = sanitizeStringList([...(existing?.dislikes ?? []), ...(params.addDislikes ?? [])], 12, 80);
  const mergedFacts = sanitizeStringList([...(existing?.facts ?? []), ...(params.addFacts ?? [])], 18, 120);

  const nextMood: DayMood = params.dayMood && VALID_DAY_MOODS.has(params.dayMood)
    ? params.dayMood
    : (existing?.dayMood ?? 'neutral');
  const nextConfidence =
    params.moodConfidence !== undefined
      ? Math.max(10, Math.min(99, Math.round(params.moodConfidence)))
      : (existing?.moodConfidence ?? 50);
  const nextEmotionalState = sanitizeShortText(params.emotionalState, 120) || existing?.emotionalState || null;
  const nextMasked =
    params.maskedEmotionDetected !== undefined
      ? params.maskedEmotionDetected
      : (existing?.maskedEmotionDetected ?? false);
  const nextMaskedNote =
    params.maskedEmotionNote !== undefined
      ? sanitizeShortText(params.maskedEmotionNote, 180) || null
      : (existing?.maskedEmotionNote ?? null);

  const nextDisplayName = sanitizeShortText(params.displayName, 80) || existing?.displayName || null;
  const nextRelVibe = sanitizeShortText(params.relationshipVibe, 120) || existing?.relationshipVibe || null;
  const nextPersNotes = sanitizeShortText(params.personalityNotes, 300) || existing?.personalityNotes || null;
  const nextCount = (existing?.interactionsCount ?? 0) + (params.incrementInteractions === false ? 0 : 1);

  const profileFieldsUnchanged =
    Boolean(existing) &&
    existing!.displayName === nextDisplayName &&
    existing!.dayMood === nextMood &&
    existing!.emotionalState === nextEmotionalState &&
    existing!.maskedEmotionDetected === nextMasked &&
    existing!.maskedEmotionNote === nextMaskedNote &&
    existing!.relationshipVibe === nextRelVibe &&
    existing!.personalityNotes === nextPersNotes &&
    arraysEqualIgnoreCase(existing!.likes, mergedLikes) &&
    arraysEqualIgnoreCase(existing!.dislikes, mergedDislikes) &&
    arraysEqualIgnoreCase(existing!.facts, mergedFacts);

  if (profileFieldsUnchanged && params.incrementInteractions === false) {
    return existing;
  }

  let nextHistory = [...(existing?.moodHistory ?? [])];
  if (params.dayMood || params.emotionalState) {
    const latest = nextHistory[0];
    const recentSame =
      latest &&
      latest.mood === nextMood &&
      latest.emotionalState === (nextEmotionalState || nextMood) &&
      latest.masked === Boolean(nextMasked) &&
      Date.now() - Date.parse(latest.at) < 10 * 60_000;
    if (!recentSame) {
      nextHistory.unshift({
        mood: nextMood,
        emotionalState: nextEmotionalState || nextMood,
        masked: Boolean(nextMasked),
        at: new Date().toISOString(),
      });
      nextHistory = nextHistory.slice(0, 10);
    }
  }

  // Fast interaction-only bump if profile attributes did not change
  if (profileFieldsUnchanged && existing) {
    const bumpRes = await pool
      .query<Record<string, unknown>>(
        `UPDATE bot_contact_profiles
         SET interactions_count = $1, updated_at = NOW()
         WHERE id = $2
         RETURNING *`,
        [nextCount, existing.id]
      )
      .catch(() => ({ rows: [] as Array<Record<string, unknown>> }));
    return bumpRes.rows[0] ? mapProfileRow(bumpRes.rows[0]) : existing;
  }

  const res = await pool
    .query<Record<string, unknown>>(
      `INSERT INTO bot_contact_profiles (
         id, user_id, session_id, remote_jid, display_name, day_mood, mood_confidence,
         emotional_state, masked_emotion_detected, masked_emotion_note,
         relationship_vibe, personality_notes, likes, dislikes, facts, mood_history,
         interactions_count, last_mood_at, created_at, updated_at
       )
       VALUES (
         $1, $2, $3, $4, $5, $6, $7,
         $8, $9, $10,
         $11, $12, $13::jsonb, $14::jsonb, $15::jsonb, $16::jsonb,
         $17, NOW(), NOW(), NOW()
       )
       ON CONFLICT (user_id, remote_jid) DO UPDATE SET
         session_id = COALESCE(EXCLUDED.session_id, bot_contact_profiles.session_id),
         display_name = COALESCE(EXCLUDED.display_name, bot_contact_profiles.display_name),
         day_mood = EXCLUDED.day_mood,
         mood_confidence = EXCLUDED.mood_confidence,
         emotional_state = EXCLUDED.emotional_state,
         masked_emotion_detected = EXCLUDED.masked_emotion_detected,
         masked_emotion_note = EXCLUDED.masked_emotion_note,
         relationship_vibe = COALESCE(EXCLUDED.relationship_vibe, bot_contact_profiles.relationship_vibe),
         personality_notes = COALESCE(EXCLUDED.personality_notes, bot_contact_profiles.personality_notes),
         likes = EXCLUDED.likes,
         dislikes = EXCLUDED.dislikes,
         facts = EXCLUDED.facts,
         mood_history = EXCLUDED.mood_history,
         interactions_count = EXCLUDED.interactions_count,
         last_mood_at = NOW(),
         updated_at = NOW()
       RETURNING *`,
      [
        id,
        params.userId,
        params.sessionId ?? null,
        params.remoteJid,
        nextDisplayName,
        nextMood,
        nextConfidence,
        nextEmotionalState,
        nextMasked,
        nextMaskedNote,
        nextRelVibe,
        nextPersNotes,
        JSON.stringify(mergedLikes),
        JSON.stringify(mergedDislikes),
        JSON.stringify(mergedFacts),
        JSON.stringify(nextHistory),
        nextCount,
      ]
    )
    .catch(() => ({ rows: [] as Array<Record<string, unknown>> }));

  return res.rows[0] ? mapProfileRow(res.rows[0]) : null;
}

export interface IncrementalPersonalityPatch {
  botName?: string;
  personaPreset?: string | null;
  systemPrompt?: string;
  tone?: string;
  language?: string | null;
  responseLength?: string | null;
  welcomeMessage?: string | null;
  signature?: string | null;
  commandPrefix?: string | null;
  enableWebSearch?: boolean;
  enableUrlDownload?: boolean;
  enableGroupReplies?: boolean;
  autoReplyEnabled?: boolean;
  emergencyStop?: boolean;
  maxHistoryMessages?: number;
  modelId?: string | null;
  personalityStudio?: Record<string, unknown>;
}

/**
 * Updates bot personality in Neon incrementally with strict deep change detection.
 * Returns { changed: false, skipped: true } with zero DB writes and zero AI calls if unchanged.
 */
export async function updatePersonalityProfileIncremental(
  pool: Pool,
  userId: string,
  patch: IncrementalPersonalityPatch
): Promise<{
  ok: boolean;
  changed: boolean;
  skipped: boolean;
  updatedFields: string[];
}> {
  const existingRes = await pool
    .query<Record<string, unknown>>(`SELECT * FROM bot_personalities WHERE user_id = $1 LIMIT 1`, [userId])
    .catch(() => ({ rows: [] as Array<Record<string, unknown>> }));

  const row = existingRes.rows[0];
  if (!row) {
    const studioJson = patch.personalityStudio ? JSON.stringify(patch.personalityStudio) : '{}';
    await pool.query(
      `INSERT INTO bot_personalities (
         id, user_id, bot_name, persona_preset, system_prompt, tone, language, response_length,
         welcome_message, signature, command_prefix, enable_web_search, enable_url_download,
         enable_group_replies, auto_reply_enabled, emergency_stop, max_history_messages, model_id,
         personality_studio, updated_at
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19::jsonb,NOW())`,
      [
        crypto.randomUUID(),
        userId,
        sanitizeShortText(patch.botName, 80) || 'Ultimate Bot',
        patch.personaPreset ?? 'smart_assistant',
        (patch.systemPrompt || 'You are a smart, warm WhatsApp AI assistant.').slice(0, 4000),
        sanitizeShortText(patch.tone, 80) || 'friendly',
        sanitizeShortText(patch.language, 40) || 'auto',
        sanitizeShortText(patch.responseLength, 32) || 'balanced',
        sanitizeShortText(patch.welcomeMessage, 500) || '',
        sanitizeShortText(patch.signature, 200) || '',
        sanitizeShortText(patch.commandPrefix, 8) || '!',
        patch.enableWebSearch ?? true,
        patch.enableUrlDownload ?? true,
        patch.enableGroupReplies ?? false,
        patch.autoReplyEnabled ?? true,
        patch.emergencyStop ?? false,
        Math.max(4, Math.min(32, Math.round(patch.maxHistoryMessages ?? 16))),
        patch.modelId ?? null,
        studioJson,
      ]
    );
    return { ok: true, changed: true, skipped: false, updatedFields: Object.keys(patch) };
  }

  const updatedFields: string[] = [];
  const sets: string[] = [];
  const values: unknown[] = [];

  const pushIfChanged = (col: string, nextVal: unknown, curVal: unknown, fieldName: string, isJson = false) => {
    if (nextVal === undefined) return;
    const same = isJson
      ? JSON.stringify(nextVal ?? null) === JSON.stringify(curVal ?? null)
      : nextVal === curVal;
    if (same) return;
    updatedFields.push(fieldName);
    values.push(isJson ? JSON.stringify(nextVal) : nextVal);
    sets.push(`${col} = $${values.length}${isJson ? '::jsonb' : ''}`);
  };

  if (patch.botName !== undefined) pushIfChanged('bot_name', sanitizeShortText(patch.botName, 80) || row.bot_name, row.bot_name, 'botName');
  if (patch.personaPreset !== undefined) pushIfChanged('persona_preset', patch.personaPreset, row.persona_preset, 'personaPreset');
  if (patch.systemPrompt !== undefined) pushIfChanged('system_prompt', String(patch.systemPrompt).trim().slice(0, 4000), row.system_prompt, 'systemPrompt');
  if (patch.tone !== undefined) pushIfChanged('tone', sanitizeShortText(patch.tone, 80), row.tone, 'tone');
  if (patch.language !== undefined) pushIfChanged('language', patch.language, row.language, 'language');
  if (patch.responseLength !== undefined) pushIfChanged('response_length', patch.responseLength, row.response_length, 'responseLength');
  if (patch.welcomeMessage !== undefined) pushIfChanged('welcome_message', patch.welcomeMessage, row.welcome_message, 'welcomeMessage');
  if (patch.signature !== undefined) pushIfChanged('signature', patch.signature, row.signature, 'signature');
  if (patch.commandPrefix !== undefined) pushIfChanged('command_prefix', patch.commandPrefix, row.command_prefix, 'commandPrefix');
  if (patch.enableWebSearch !== undefined) pushIfChanged('enable_web_search', Boolean(patch.enableWebSearch), Boolean(row.enable_web_search), 'enableWebSearch');
  if (patch.enableUrlDownload !== undefined) pushIfChanged('enable_url_download', Boolean(patch.enableUrlDownload), Boolean(row.enable_url_download), 'enableUrlDownload');
  if (patch.enableGroupReplies !== undefined) pushIfChanged('enable_group_replies', Boolean(patch.enableGroupReplies), Boolean(row.enable_group_replies), 'enableGroupReplies');
  if (patch.autoReplyEnabled !== undefined) pushIfChanged('auto_reply_enabled', Boolean(patch.autoReplyEnabled), Boolean(row.auto_reply_enabled), 'autoReplyEnabled');
  if (patch.emergencyStop !== undefined) pushIfChanged('emergency_stop', Boolean(patch.emergencyStop), Boolean(row.emergency_stop), 'emergencyStop');
  if (patch.maxHistoryMessages !== undefined) {
    const clamped = Math.max(4, Math.min(32, Math.round(patch.maxHistoryMessages)));
    pushIfChanged('max_history_messages', clamped, Number(row.max_history_messages), 'maxHistoryMessages');
  }
  if (patch.modelId !== undefined) pushIfChanged('model_id', patch.modelId, row.model_id, 'modelId');

  if (patch.personalityStudio && typeof patch.personalityStudio === 'object') {
    const existingStudio =
      row.personality_studio && typeof row.personality_studio === 'object' && !Array.isArray(row.personality_studio)
        ? (row.personality_studio as Record<string, unknown>)
        : {};
    const mergedStudio = { ...existingStudio, ...patch.personalityStudio };
    pushIfChanged('personality_studio', mergedStudio, existingStudio, 'personalityStudio', true);
  }

  if (sets.length === 0) {
    return { ok: true, changed: false, skipped: true, updatedFields: [] };
  }

  sets.push('updated_at = NOW()');
  values.push(userId);
  await pool.query(
    `UPDATE bot_personalities SET ${sets.join(', ')} WHERE user_id = $${values.length}`,
    values
  );

  return { ok: true, changed: true, skipped: false, updatedFields };
}

export async function updateContactAdminOverrides(
  pool: Pool,
  params: {
    id: string;
    displayName?: string | null;
    adminNotes?: string | null;
    flirtOverride?: FlirtLevel | null;
    likes?: string[];
    dislikes?: string[];
    facts?: string[];
  }
): Promise<ContactProfileRecord | null> {
  const existingRes = await pool
    .query<Record<string, unknown>>(`SELECT * FROM bot_contact_profiles WHERE id = $1 LIMIT 1`, [params.id])
    .catch(() => ({ rows: [] as Array<Record<string, unknown>> }));
  const existing = existingRes.rows[0] ? mapProfileRow(existingRes.rows[0]) : null;
  if (!existing) return null;

  const displayName =
    params.displayName !== undefined ? sanitizeShortText(params.displayName, 80) || null : existing.displayName;
  const adminNotes =
    params.adminNotes !== undefined ? sanitizeShortText(params.adminNotes, 400) || null : existing.adminNotes;
  const flirtOverride =
    params.flirtOverride === null
      ? null
      : params.flirtOverride !== undefined && VALID_FLIRT_LEVELS.has(params.flirtOverride)
        ? params.flirtOverride
        : existing.flirtOverride;
  const likes = params.likes !== undefined ? sanitizeStringList(params.likes, 15, 80) : existing.likes;
  const dislikes = params.dislikes !== undefined ? sanitizeStringList(params.dislikes, 12, 80) : existing.dislikes;
  const facts = params.facts !== undefined ? sanitizeStringList(params.facts, 18, 120) : existing.facts;

  const res = await pool.query<Record<string, unknown>>(
    `UPDATE bot_contact_profiles
     SET display_name = $1,
         admin_notes = $2,
         flirt_override = $3,
         likes = $4::jsonb,
         dislikes = $5::jsonb,
         facts = $6::jsonb,
         updated_at = NOW()
     WHERE id = $7
     RETURNING *`,
    [
      displayName,
      adminNotes,
      flirtOverride,
      JSON.stringify(likes),
      JSON.stringify(dislikes),
      JSON.stringify(facts),
      params.id,
    ]
  );
  return res.rows[0] ? mapProfileRow(res.rows[0]) : null;
}

export async function clearContactMemoryByJid(pool: Pool, userId: string, remoteJid: string): Promise<boolean> {
  const res = await pool.query(
    `DELETE FROM bot_contact_profiles WHERE user_id = $1 AND remote_jid = $2`,
    [userId, remoteJid]
  );
  return (res.rowCount ?? 0) > 0;
}

export async function deleteContactProfileById(pool: Pool, id: string): Promise<boolean> {
  const res = await pool.query(`DELETE FROM bot_contact_profiles WHERE id = $1`, [id]);
  return (res.rowCount ?? 0) > 0;
}

export async function createReminder(
  pool: Pool,
  params: {
    userId: string;
    sessionId: string;
    remoteJid: string;
    reminderText: string;
    triggerAt: Date;
  }
): Promise<string> {
  const id = crypto.randomUUID();
  const cleanText = sanitizeShortText(params.reminderText, 400);
  await pool.query(
    `INSERT INTO bot_reminders (id, user_id, session_id, remote_jid, reminder_text, trigger_at, status)
     VALUES ($1, $2, $3, $4, $5, $6, 'pending')`,
    [id, params.userId, params.sessionId, params.remoteJid, cleanText, params.triggerAt]
  );
  return id;
}

export async function claimDueReminders(pool: Pool, limit = 12): Promise<DueReminderRow[]> {
  const res = await pool
    .query<{
      id: string;
      user_id: string;
      session_id: string;
      remote_jid: string;
      reminder_text: string;
      trigger_at: Date;
    }>(
      `WITH due AS (
         SELECT id
         FROM bot_reminders
         WHERE status = 'pending' AND trigger_at <= NOW()
         ORDER BY trigger_at ASC
         LIMIT $1
         FOR UPDATE SKIP LOCKED
       )
       UPDATE bot_reminders r
       SET status = 'processing'
       FROM due
       WHERE r.id = due.id
       RETURNING r.id, r.user_id, r.session_id, r.remote_jid, r.reminder_text, r.trigger_at`,
      [limit]
    )
    .catch(() => ({
      rows: [] as Array<{
        id: string;
        user_id: string;
        session_id: string;
        remote_jid: string;
        reminder_text: string;
        trigger_at: Date;
      }>,
    }));

  return res.rows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    sessionId: r.session_id,
    remoteJid: r.remote_jid,
    reminderText: r.reminder_text,
    triggerAt: new Date(r.trigger_at),
  }));
}

export async function markReminderSent(pool: Pool, id: string): Promise<void> {
  await pool
    .query(`UPDATE bot_reminders SET status = 'sent', sent_at = NOW(), last_error = NULL WHERE id = $1`, [id])
    .catch(() => {});
}

export async function markReminderRetryOrFailed(
  pool: Pool,
  id: string,
  error: string,
  rescheduleSec?: number
): Promise<void> {
  if (rescheduleSec && rescheduleSec > 0) {
    await pool
      .query(
        `UPDATE bot_reminders
         SET status = 'pending',
             trigger_at = NOW() + make_interval(secs => $1),
             last_error = $2
         WHERE id = $3`,
        [rescheduleSec, sanitizeShortText(error, 200), id]
      )
      .catch(() => {});
    return;
  }
  await pool
    .query(`UPDATE bot_reminders SET status = 'failed', last_error = $1 WHERE id = $2`, [
      sanitizeShortText(error, 200),
      id,
    ])
    .catch(() => {});
}

export async function listUpcomingReminders(pool: Pool, limit = 30): Promise<
  Array<{
    id: string;
    sessionId: string;
    remoteJid: string;
    reminderText: string;
    triggerAt: string;
    status: string;
  }>
> {
  const res = await pool
    .query<{
      id: string;
      session_id: string;
      remote_jid: string;
      reminder_text: string;
      trigger_at: Date;
      status: string;
    }>(
      `SELECT id, session_id, remote_jid, reminder_text, trigger_at, status
       FROM bot_reminders
       WHERE status IN ('pending', 'processing') OR trigger_at >= NOW() - INTERVAL '24 hours'
       ORDER BY trigger_at ASC
       LIMIT $1`,
      [Math.max(1, Math.min(100, limit))]
    )
    .catch(() => ({
      rows: [] as Array<{
        id: string;
        session_id: string;
        remote_jid: string;
        reminder_text: string;
        trigger_at: Date;
        status: string;
      }>,
    }));

  return res.rows.map((r) => ({
    id: r.id,
    sessionId: r.session_id,
    remoteJid: r.remote_jid,
    reminderText: r.reminder_text,
    triggerAt: new Date(r.trigger_at).toISOString(),
    status: r.status,
  }));
}

export interface EmotionalSubtextResult {
  dayMood: DayMood;
  confidence: number;
  emotionalState: string;
  maskedPain: boolean;
  maskedNote: string;
  coachingCue: string;
}

const BRIGHT_MASK_RE = /(?:😂|🤣|😅|🙂|🙃|😊|😁|😆|\b(?:haha+|hehe+|lol|lmao|lmfao|rofl)\b|\b(?:i'?m|im|i am)\s+(?:good|fine|okay|ok|alright|great|chill)\b|\ball good\b|\bno worries\b)/i;
const PAIN_AND_DISTRESS_RE =
  /(?:\b(?:cry(?:ing)?|tears?|sob(?:bing)?|hurt(?:ing|s)?|heartbroken|broken|lonely|alone|empty|numb|depress(?:ed|ing)|sad|miserable|exhausted|drained|burn(?:ed|t)\s*out|barely holding|falling apart|giving up|give up|hopeless|overwhelmed|anxious|anxiety|panic|stressed|rough\s*day|bad\s*day|hard\s*day|worst\s*day|can'?t sleep|insomnia|struggling|nobody cares|not okay|not ok|fake smile|pretending|losing it|messed up|grief|miss (?:him|her|them|you)|nimechoka|sina nguvu|huzuni|machozi|shida)\b|😭|😢|💔|😞|😔|🥀|🥹|🥲)/i;
const MINIMIZING_MASK_PHRASES_RE =
  /\b(?:it'?s\s+whatever|nothing\s+matters|doesn'?t\s+matter|i'?m\s+fine\s+i\s+guess|used\s+to\s+it|just\s+tired|story\s+of\s+my\s+life|haha\s+(?:kill|end)\s+me|laughing\s+through\s+the\s+pain|smiling\s+while|crying\s+inside)\b/i;
const GREAT_MOOD_RE =
  /(?:\b(?:amazing|awesome|incredible|thrilled|ecstatic|blessed|grateful|celebrating|got the job|promoted|passed|won|best day|hyped|so happy|overjoyed|fantastic)\b|🥳|🎉|🎊|🏆|✨)/i;
const GOOD_MOOD_RE =
  /(?:\b(?:good day|great day|feeling good|doing well|happy|relaxed|chill|peaceful|loving it|nice|sweet|glad|excited|thankful)\b|😊|😄|😁|❤️|🙌|☀️)/i;
const STRESSED_RE =
  /(?:\b(?:stressed|stressing|deadline|swamped|overloaded|hectic|chaotic|urgent|asap|annoyed|frustrated|angry|mad|fed up|headache|tired|sleepy|long day|rough morning|exhausting|pressure|stuck)\b|😩|😫|😤|🤯|🫠)/i;

export function analyzeEmotionalSubtext(
  text: string,
  recentHistory: Array<{ role: 'user' | 'assistant'; content: string }> = []
): EmotionalSubtextResult {
  const clean = text.trim();
  const hasBrightMask = BRIGHT_MASK_RE.test(clean);
  const hasPain = PAIN_AND_DISTRESS_RE.test(clean);
  const hasMinimizingMask = MINIMIZING_MASK_PHRASES_RE.test(clean);
  const hasUpsideDownOrLaughCryContrast =
    /(?:😂|🤣|😅|🙂|🙃).{0,40}(?:😭|😢|💔|🥹|🥲|😞|😔)|(?:😭|😢|💔|🥹|🥲).{0,40}(?:😂|🤣|😅|🙂)/.test(
      clean
    );

  const recentUserTexts = recentHistory
    .filter((m) => m.role === 'user')
    .slice(-4)
    .map((m) => m.content);
  const priorDistress = recentUserTexts.some((t) => PAIN_AND_DISTRESS_RE.test(t) || STRESSED_RE.test(t));

  // Detect masked hurt / smiling-while-crying
  const isShortDismissiveOk =
    clean.length <= 45 &&
    priorDistress &&
    /(?:😂|🤣|😅|🙂|🙃|haha|lol|fine|good|ok|okay|nothing)/i.test(clean);

  if (
    (hasBrightMask && hasPain) ||
    hasMinimizingMask ||
    hasUpsideDownOrLaughCryContrast ||
    isShortDismissiveOk
  ) {
    const note = isShortDismissiveOk
      ? 'Brushed off recent distress with a brief cheerful/fine reply.'
      : 'Used humor, smiling emojis, or "I\'m fine" phrasing alongside signs of hurt, stress, or exhaustion.';
    return {
      dayMood: 'masked_pain',
      confidence: hasPain || hasUpsideDownOrLaughCryContrast ? 88 : 76,
      emotionalState: 'masking hurt behind humor or a brave face',
      maskedPain: true,
      maskedNote: note,
      coachingCue:
        'SUBTEXT READ (Masked Emotion): The person used smiling/laughing emojis or "I\'m fine" phrasing that likely masks real hurt, tiredness, or stress. Be gently perceptive, warm, and safe without sounding clinical or pushy—let them feel seen and genuinely cared for.',
    };
  }

  if (PAIN_AND_DISTRESS_RE.test(clean)) {
    return {
      dayMood: 'rough',
      confidence: 86,
      emotionalState: 'hurt, overwhelmed, or having a heavy day',
      maskedPain: false,
      maskedNote: '',
      coachingCue:
        'SUBTEXT READ (Rough Day): The person appears emotionally heavy, hurt, or drained today. Lead with sincere human warmth and comfort before problem-solving.',
    };
  }

  if (STRESSED_RE.test(clean)) {
    return {
      dayMood: 'stressed',
      confidence: 80,
      emotionalState: 'stressed, pressured, or worn out',
      maskedPain: false,
      maskedNote: '',
      coachingCue:
        'SUBTEXT READ (Stressed): The person is carrying pressure or fatigue today. Keep your response grounding, supportive, and easy to digest.',
    };
  }

  if (GREAT_MOOD_RE.test(clean)) {
    return {
      dayMood: 'great',
      confidence: 85,
      emotionalState: 'energized, celebratory, or joyful',
      maskedPain: false,
      maskedNote: '',
      coachingCue:
        'SUBTEXT READ (Great Day): The person is in high spirits! Match their celebratory warmth and enthusiasm naturally.',
    };
  }

  if (GOOD_MOOD_RE.test(clean)) {
    return {
      dayMood: 'good',
      confidence: 74,
      emotionalState: 'positive, relaxed, or upbeat',
      maskedPain: false,
      maskedNote: '',
      coachingCue:
        'SUBTEXT READ (Good Day): The person seems in a good, relaxed headspace today. Match their warm energy.',
    };
  }

  if (priorDistress) {
    return {
      dayMood: 'stressed',
      confidence: 62,
      emotionalState: 'recovering from earlier stress or heaviness',
      maskedPain: false,
      maskedNote: '',
      coachingCue:
        'SUBTEXT READ (Recent Low Mood): Earlier messages in this thread showed stress or low energy—stay gently attentive and warm.',
    };
  }

  return {
    dayMood: 'neutral',
    confidence: 55,
    emotionalState: 'steady / conversational',
    maskedPain: false,
    maskedNote: '',
    coachingCue: '',
  };
}

export function parseReminderCommand(
  rawText: string,
  commandPrefix = '!'
): { matched: false } | { matched: true; ok: true; triggerAt: Date; reminderText: string; humanWhen: string } | { matched: true; ok: false; error: string } {
  const trimmed = rawText.trim();
  const escaped = commandPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const cmdMatch = trimmed.match(new RegExp(`^(?:${escaped}remind(?:er)?|\\/remind(?:er)?)\\s*(.*)$`, 'i'));
  if (!cmdMatch) return { matched: false };

  const rest = (cmdMatch[1] || '').trim();
  if (!rest) {
    return {
      matched: true,
      ok: false,
      error: `Usage: *${commandPrefix}remind 15m check the stove* or *${commandPrefix}remind 2h call Sarah* or *${commandPrefix}remind at 18:30 wrap up*.`,
    };
  }

  // Pattern 1: "[in] 1h30m <text>" or "[in] 15m <text>" or "[in] 2 days <text>"
  const relMatch = rest.match(
    /^(?:in\s+)?(?:(\d+)\s*(?:d|days?)\s*)?(?:(\d+)\s*(?:h|hr|hrs|hours?)\s*)?(?:(\d+)\s*(?:m|min|mins|minutes?)\s*)?(?:(\d+)\s*(?:s|sec|secs|seconds?)\s*)?(.+)$/i
  );
  if (relMatch && (relMatch[1] || relMatch[2] || relMatch[3] || relMatch[4])) {
    const days = Number(relMatch[1] || 0);
    const hours = Number(relMatch[2] || 0);
    const mins = Number(relMatch[3] || 0);
    const secs = Number(relMatch[4] || 0);
    const msg = sanitizeShortText(relMatch[5], 380);
    const totalMs = (((days * 24 + hours) * 60 + mins) * 60 + secs) * 1000;
    if (!msg) {
      return { matched: true, ok: false, error: 'Include what you want to be reminded about after the time.' };
    }
    if (totalMs < 15_000 || totalMs > 30 * 24 * 60 * 60 * 1000) {
      return { matched: true, ok: false, error: 'Reminder delay must be between 15 seconds and 30 days.' };
    }
    const triggerAt = new Date(Date.now() + totalMs);
    const parts = [
      days ? `${days}d` : '',
      hours ? `${hours}h` : '',
      mins ? `${mins}m` : '',
      secs ? `${secs}s` : '',
    ].filter(Boolean);
    return {
      matched: true,
      ok: true,
      triggerAt,
      reminderText: msg,
      humanWhen: `in ${parts.join(' ')}`,
    };
  }

  // Pattern 2: "[tomorrow] [at] HH:MM[am|pm] <text>"
  const clockMatch = rest.match(/^(tomorrow\s+)?(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s+(.+)$/i);
  if (clockMatch && (clockMatch[3] !== undefined || clockMatch[4] !== undefined)) {
    const isTomorrow = Boolean(clockMatch[1]);
    let hour = Number(clockMatch[2]);
    const minute = Number(clockMatch[3] || 0);
    const ampm = (clockMatch[4] || '').toLowerCase();
    const msg = sanitizeShortText(clockMatch[5], 380);

    if (ampm === 'pm' && hour < 12) hour += 12;
    else if (ampm === 'am' && hour === 12) hour = 0;

    if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || !msg) {
      return { matched: true, ok: false, error: 'Enter a valid time (e.g. 9:30am or 17:45) followed by your reminder.' };
    }

    const triggerAt = new Date();
    triggerAt.setSeconds(0, 0);
    triggerAt.setHours(hour, minute, 0, 0);
    if (isTomorrow || triggerAt.getTime() <= Date.now() + 10_000) {
      triggerAt.setDate(triggerAt.getDate() + 1);
    }
    return {
      matched: true,
      ok: true,
      triggerAt,
      reminderText: msg,
      humanWhen: triggerAt.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }),
    };
  }

  return {
    matched: true,
    ok: false,
    error: `I couldn't parse that time. Try *${commandPrefix}remind 20m drink water* or *${commandPrefix}remind at 18:00 check email*.`,
  };
}
