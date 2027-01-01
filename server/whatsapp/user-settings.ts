import crypto from 'node:crypto';
import type { Pool } from 'pg';
import { sanitizeShortText } from './behavior-store.js';
import { publishWorkerEvent } from './ws-hub.js';

export type AiSelectionMode = 'auto' | 'specific' | 'task_specific' | 'preferred_with_fallback';

export interface AiLastSwitchRecord {
  fromModel: string | null;
  toModel: string;
  task: string;
  reason: string;
  switchedAt: string;
}

export interface UserBotSettings {
  userId: string;
  commandPrefix: string;
  botMode: 'public' | 'private';
  menuStyle: 1 | 2 | 3;
  ownerName: string | null;
  aiEnabled: boolean;
  autoReplyEnabled: boolean;
  aiModel: string | null;
  aiImageModel: string | null;
  aiAudioModel: string | null;
  aiVideoModel: string | null;
  aiSelectionMode: AiSelectionMode;
  aiTaskModels: Record<string, string>;
  aiLastSwitch: AiLastSwitchRecord | null;
  language: string;
  responseStyle: 'concise' | 'natural' | 'detailed';
  flirtLevel: 'off' | 'subtle' | 'playful' | 'romantic';
  personaGender: 'neutral' | 'female' | 'male' | 'custom';
  personaAge: number | null;
  personaVibe: string;
  memoryEnabled: boolean;
  groupManagementEnabled: boolean;
  welcomeEnabled: boolean;
  welcomeMessage: string | null;
  goodbyeEnabled: boolean;
  goodbyeMessage: string | null;
  antiLinkEnabled: boolean;
  antiSpamEnabled: boolean;
  antiDeleteEnabled: boolean;
  viewOnceEnabled: boolean;
  viewOnceAutoSave: boolean;
  maxWarnings: number;
  statusViewerEnabled: boolean;
  mediaToolsEnabled: boolean;
  schedulingEnabled: boolean;
  utilitiesEnabled: boolean;
  updatedAt: string;
}

export interface ScheduledMessageRecord {
  id: string;
  userId: string;
  sessionId: string;
  remoteJid: string;
  content: string;
  sendAt: string;
  recurrence: 'none' | 'daily' | 'weekly';
  status: string;
  attempts: number;
  lastError: string | null;
  createdAt: string;
  sentAt: string | null;
}

export const DEFAULT_OWNER_NAME = 'khamic inc';

const DEFAULT_SETTINGS_BASE: Omit<UserBotSettings, 'userId' | 'updatedAt'> = {
  commandPrefix: '.',
  botMode: 'public',
  menuStyle: 3,
  ownerName: DEFAULT_OWNER_NAME,
  aiEnabled: true,
  autoReplyEnabled: true,
  aiModel: null,
  aiImageModel: null,
  aiAudioModel: null,
  aiVideoModel: null,
  aiSelectionMode: 'auto',
  aiTaskModels: {},
  aiLastSwitch: null,
  language: 'auto',
  responseStyle: 'natural',
  flirtLevel: 'off',
  personaGender: 'neutral',
  personaAge: null,
  personaVibe: 'warm_human',
  memoryEnabled: true,
  groupManagementEnabled: true,
  welcomeEnabled: false,
  welcomeMessage: 'Welcome {name} to {group}!',
  goodbyeEnabled: false,
  goodbyeMessage: 'Goodbye {name}, wishing you the best!',
  antiLinkEnabled: false,
  antiSpamEnabled: false,
  antiDeleteEnabled: true,
  viewOnceEnabled: true,
  viewOnceAutoSave: true,
  maxWarnings: 3,
  statusViewerEnabled: true,
  mediaToolsEnabled: true,
  schedulingEnabled: true,
  utilitiesEnabled: true,
};

const VALID_PREFIXES = new Set(['.', '!', '/', '#']);
const VALID_STYLES = new Set(['concise', 'natural', 'detailed']);
const VALID_FLIRT = new Set(['off', 'subtle', 'playful', 'romantic']);
const VALID_GENDER = new Set(['neutral', 'female', 'male', 'custom']);
const VALID_RECURRENCE = new Set(['none', 'daily', 'weekly']);
const VALID_AI_MODES = new Set(['auto', 'specific', 'task_specific', 'preferred_with_fallback']);

function parseTaskModelsMap(raw: unknown): Record<string, string> {
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string') {
      const cleanK = sanitizeShortText(k, 50);
      const cleanV = sanitizeShortText(v, 140);
      if (cleanK && cleanV && cleanV !== 'auto') out[cleanK] = cleanV;
    }
  }
  return out;
}

function parseLastSwitch(raw: unknown): AiLastSwitchRecord | null {
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const r = obj as Record<string, unknown>;
  if (typeof r.toModel !== 'string' || !r.toModel.trim()) return null;
  return {
    fromModel: typeof r.fromModel === 'string' && r.fromModel.trim() ? r.fromModel.trim() : null,
    toModel: r.toModel.trim(),
    task: typeof r.task === 'string' ? r.task : 'general_chat',
    reason: typeof r.reason === 'string' ? r.reason : 'failover',
    switchedAt: typeof r.switchedAt === 'string' ? r.switchedAt : new Date().toISOString(),
  };
}

function mapSettingsRow(userId: string, row?: Record<string, unknown>, personaRow?: Record<string, unknown>): UserBotSettings {
  const prefixRaw = String(row?.command_prefix || personaRow?.command_prefix || DEFAULT_SETTINGS_BASE.commandPrefix).trim();
  const commandPrefix = VALID_PREFIXES.has(prefixRaw) ? prefixRaw : '.';

  const modeRaw = String(row?.bot_mode || 'public').trim().toLowerCase();
  const botMode: 'public' | 'private' = modeRaw === 'private' ? 'private' : 'public';

  const menuStyleRaw = Number(row?.menu_style ?? 3);
  const menuStyle: 1 | 2 | 3 = menuStyleRaw === 1 ? 1 : menuStyleRaw === 2 ? 2 : 3;

  const ownerName = row?.owner_name ? sanitizeShortText(row.owner_name, 60) || DEFAULT_OWNER_NAME : DEFAULT_OWNER_NAME;

  const styleRaw = String(row?.response_style || 'natural');
  const responseStyle = VALID_STYLES.has(styleRaw) ? (styleRaw as UserBotSettings['responseStyle']) : 'natural';

  const flirtRaw = String(row?.flirt_level || 'off');
  const flirtLevel = VALID_FLIRT.has(flirtRaw) ? (flirtRaw as UserBotSettings['flirtLevel']) : 'off';

  const genderRaw = String(row?.persona_gender || 'neutral');
  const personaGender = VALID_GENDER.has(genderRaw) ? (genderRaw as UserBotSettings['personaGender']) : 'neutral';

  const ageNum = row?.persona_age !== null && row?.persona_age !== undefined ? Number(row.persona_age) : null;
  const personaAge = ageNum && Number.isInteger(ageNum) && ageNum >= 18 && ageNum <= 99 ? ageNum : null;

  const maxWarnRaw = Number(row?.max_warnings ?? 3);
  const maxWarnings = Number.isInteger(maxWarnRaw) && maxWarnRaw >= 1 && maxWarnRaw <= 10 ? maxWarnRaw : 3;

  return {
    userId,
    commandPrefix,
    botMode,
    menuStyle,
    ownerName,
    aiEnabled: row?.ai_enabled !== undefined ? Boolean(row.ai_enabled) : true,
    autoReplyEnabled:
      row?.auto_reply_enabled !== undefined
        ? Boolean(row.auto_reply_enabled)
        : personaRow?.auto_reply_enabled !== undefined
          ? Boolean(personaRow.auto_reply_enabled)
          : true,
    aiModel: row?.ai_model ? String(row.ai_model) : personaRow?.model_id ? String(personaRow.model_id) : null,
    aiImageModel: row?.ai_image_model ? String(row.ai_image_model) : null,
    aiAudioModel: row?.ai_audio_model ? String(row.ai_audio_model) : null,
    aiVideoModel: row?.ai_video_model ? String(row.ai_video_model) : null,
    aiSelectionMode: VALID_AI_MODES.has(String(row?.ai_selection_mode || '').trim())
      ? (String(row?.ai_selection_mode).trim() as AiSelectionMode)
      : 'auto',
    aiTaskModels: parseTaskModelsMap(row?.ai_task_models),
    aiLastSwitch: parseLastSwitch(row?.ai_last_switch),
    language: sanitizeShortText(row?.language || personaRow?.language || 'auto', 40) || 'auto',
    responseStyle,
    flirtLevel,
    personaGender,
    personaAge,
    personaVibe: sanitizeShortText(row?.persona_vibe || 'warm_human', 40) || 'warm_human',
    memoryEnabled: row?.memory_enabled !== undefined ? Boolean(row.memory_enabled) : true,
    groupManagementEnabled: row?.group_management_enabled !== undefined ? Boolean(row.group_management_enabled) : true,
    welcomeEnabled: row?.welcome_enabled !== undefined ? Boolean(row.welcome_enabled) : false,
    welcomeMessage:
      row?.welcome_message !== undefined && row.welcome_message !== null
        ? sanitizeShortText(row.welcome_message, 400)
        : DEFAULT_SETTINGS_BASE.welcomeMessage,
    goodbyeEnabled: row?.goodbye_enabled !== undefined ? Boolean(row.goodbye_enabled) : false,
    goodbyeMessage:
      row?.goodbye_message !== undefined && row.goodbye_message !== null
        ? sanitizeShortText(row.goodbye_message, 400)
        : DEFAULT_SETTINGS_BASE.goodbyeMessage,
    antiLinkEnabled: row?.anti_link_enabled !== undefined ? Boolean(row.anti_link_enabled) : false,
    antiSpamEnabled: row?.anti_spam_enabled !== undefined ? Boolean(row.anti_spam_enabled) : false,
    antiDeleteEnabled: row?.anti_delete_enabled !== undefined ? Boolean(row.anti_delete_enabled) : true,
    viewOnceEnabled: row?.view_once_enabled !== undefined ? Boolean(row.view_once_enabled) : true,
    viewOnceAutoSave: row?.view_once_auto_save !== undefined ? Boolean(row.view_once_auto_save) : true,
    maxWarnings,
    statusViewerEnabled: row?.status_viewer_enabled !== undefined ? Boolean(row.status_viewer_enabled) : true,
    mediaToolsEnabled: row?.media_tools_enabled !== undefined ? Boolean(row.media_tools_enabled) : true,
    schedulingEnabled: row?.scheduling_enabled !== undefined ? Boolean(row.scheduling_enabled) : true,
    utilitiesEnabled: row?.utilities_enabled !== undefined ? Boolean(row.utilities_enabled) : true,
    updatedAt: row?.updated_at ? new Date(String(row.updated_at)).toISOString() : new Date().toISOString(),
  };
}

export async function getUserBotSettings(pool: Pool, userId: string): Promise<UserBotSettings> {
  const [settingsRes, personaRes] = await Promise.all([
    pool
      .query<Record<string, unknown>>(`SELECT * FROM bot_user_settings WHERE user_id = $1 LIMIT 1`, [userId])
      .catch(() => ({ rows: [] as Array<Record<string, unknown>> })),
    pool
      .query<Record<string, unknown>>(
        `SELECT command_prefix, auto_reply_enabled, model_id, language FROM bot_personalities WHERE user_id = $1 LIMIT 1`,
        [userId]
      )
      .catch(() => ({ rows: [] as Array<Record<string, unknown>> })),
  ]);

  if (!settingsRes.rows[0]) {
    const initial = mapSettingsRow(userId, undefined, personaRes.rows[0]);
    await pool
      .query(
        `INSERT INTO bot_user_settings (
           user_id, command_prefix, bot_mode, menu_style, owner_name, ai_enabled, auto_reply_enabled,
           ai_model, ai_image_model, ai_audio_model, ai_video_model, language,
           response_style, flirt_level, persona_gender, persona_age, persona_vibe, memory_enabled,
           group_management_enabled, welcome_enabled, welcome_message, goodbye_enabled, goodbye_message,
           anti_link_enabled, anti_spam_enabled, anti_delete_enabled, view_once_enabled, view_once_auto_save,
           max_warnings, status_viewer_enabled, media_tools_enabled, scheduling_enabled, utilities_enabled
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33)
         ON CONFLICT (user_id) DO NOTHING`,
        [
          userId,
          initial.commandPrefix,
          initial.botMode,
          initial.menuStyle,
          initial.ownerName,
          initial.aiEnabled,
          initial.autoReplyEnabled,
          initial.aiModel,
          initial.aiImageModel,
          initial.aiAudioModel,
          initial.aiVideoModel,
          initial.language,
          initial.responseStyle,
          initial.flirtLevel,
          initial.personaGender,
          initial.personaAge,
          initial.personaVibe,
          initial.memoryEnabled,
          initial.groupManagementEnabled,
          initial.welcomeEnabled,
          initial.welcomeMessage,
          initial.goodbyeEnabled,
          initial.goodbyeMessage,
          initial.antiLinkEnabled,
          initial.antiSpamEnabled,
          initial.antiDeleteEnabled,
          initial.viewOnceEnabled,
          initial.viewOnceAutoSave,
          initial.maxWarnings,
          initial.statusViewerEnabled,
          initial.mediaToolsEnabled,
          initial.schedulingEnabled,
          initial.utilitiesEnabled,
        ]
      )
      .catch(() => {});
    return initial;
  }

  return mapSettingsRow(userId, settingsRes.rows[0], personaRes.rows[0]);
}

export async function updateUserBotSettings(
  pool: Pool,
  userId: string,
  patch: Record<string, unknown>
): Promise<{ ok: true; settings: UserBotSettings } | { ok: false; error: string }> {
  const current = await getUserBotSettings(pool, userId);
  const next: UserBotSettings = { ...current };

  if (patch.commandPrefix !== undefined) {
    const p = String(patch.commandPrefix).trim();
    if (!VALID_PREFIXES.has(p)) {
      return { ok: false, error: 'Command prefix must be one of: . ! / #' };
    }
    next.commandPrefix = p;
  }
  if (patch.botMode !== undefined) {
    const m = String(patch.botMode).trim().toLowerCase();
    if (m !== 'public' && m !== 'private') {
      return { ok: false, error: 'botMode must be public or private.' };
    }
    next.botMode = m;
  }
  if (patch.menuStyle !== undefined) {
    const ms = Number(patch.menuStyle);
    if (ms !== 1 && ms !== 2 && ms !== 3) {
      return { ok: false, error: 'menuStyle must be 1 (compact), 2 (boxed), or 3 (cyber).' };
    }
    next.menuStyle = ms;
  }
  if (patch.ownerName !== undefined) {
    next.ownerName = patch.ownerName ? sanitizeShortText(patch.ownerName, 60) || DEFAULT_OWNER_NAME : DEFAULT_OWNER_NAME;
  }
  if (patch.aiEnabled !== undefined) next.aiEnabled = Boolean(patch.aiEnabled);
  if (patch.autoReplyEnabled !== undefined) next.autoReplyEnabled = Boolean(patch.autoReplyEnabled);
  if (patch.aiModel !== undefined) {
    next.aiModel = patch.aiModel ? sanitizeShortText(patch.aiModel, 140) || null : null;
  }
  if (patch.aiImageModel !== undefined) {
    next.aiImageModel = patch.aiImageModel ? sanitizeShortText(patch.aiImageModel, 140) || null : null;
  }
  if (patch.aiAudioModel !== undefined) {
    next.aiAudioModel = patch.aiAudioModel ? sanitizeShortText(patch.aiAudioModel, 140) || null : null;
  }
  if (patch.aiVideoModel !== undefined) {
    next.aiVideoModel = patch.aiVideoModel ? sanitizeShortText(patch.aiVideoModel, 140) || null : null;
  }
  if (patch.aiSelectionMode !== undefined) {
    const mode = String(patch.aiSelectionMode).trim();
    if (!VALID_AI_MODES.has(mode)) {
      return { ok: false, error: 'aiSelectionMode must be auto, specific, task_specific, or preferred_with_fallback.' };
    }
    next.aiSelectionMode = mode as AiSelectionMode;
  }
  if (patch.aiTaskModels !== undefined) {
    next.aiTaskModels = parseTaskModelsMap(patch.aiTaskModels);
  }
  if (patch.language !== undefined) {
    next.language = sanitizeShortText(patch.language, 40) || 'auto';
  }
  if (patch.responseStyle !== undefined) {
    const s = String(patch.responseStyle).trim();
    if (!VALID_STYLES.has(s)) {
      return { ok: false, error: 'responseStyle must be concise, natural, or detailed.' };
    }
    next.responseStyle = s as UserBotSettings['responseStyle'];
  }
  if (patch.flirtLevel !== undefined) {
    const f = String(patch.flirtLevel).trim();
    if (!VALID_FLIRT.has(f)) {
      return { ok: false, error: 'flirtLevel must be off, subtle, playful, or romantic.' };
    }
    next.flirtLevel = f as UserBotSettings['flirtLevel'];
  }
  if (patch.personaGender !== undefined) {
    const g = String(patch.personaGender).trim();
    if (!VALID_GENDER.has(g)) {
      return { ok: false, error: 'personaGender must be neutral, female, male, or custom.' };
    }
    next.personaGender = g as UserBotSettings['personaGender'];
  }
  if (patch.personaAge !== undefined) {
    if (patch.personaAge === null || patch.personaAge === '') {
      next.personaAge = null;
    } else {
      const n = Number(patch.personaAge);
      if (!Number.isInteger(n) || n < 18 || n > 99) {
        return { ok: false, error: 'personaAge must be between 18 and 99 (or null).' };
      }
      next.personaAge = n;
    }
  }
  if (patch.personaVibe !== undefined) {
    next.personaVibe = sanitizeShortText(patch.personaVibe, 40) || 'warm_human';
  }
  if (patch.memoryEnabled !== undefined) next.memoryEnabled = Boolean(patch.memoryEnabled);
  if (patch.groupManagementEnabled !== undefined) next.groupManagementEnabled = Boolean(patch.groupManagementEnabled);
  if (patch.welcomeEnabled !== undefined) next.welcomeEnabled = Boolean(patch.welcomeEnabled);
  if (patch.welcomeMessage !== undefined) {
    next.welcomeMessage = patch.welcomeMessage ? sanitizeShortText(patch.welcomeMessage, 400) : null;
  }
  if (patch.goodbyeEnabled !== undefined) next.goodbyeEnabled = Boolean(patch.goodbyeEnabled);
  if (patch.goodbyeMessage !== undefined) {
    next.goodbyeMessage = patch.goodbyeMessage ? sanitizeShortText(patch.goodbyeMessage, 400) : null;
  }
  if (patch.antiLinkEnabled !== undefined) next.antiLinkEnabled = Boolean(patch.antiLinkEnabled);
  if (patch.antiSpamEnabled !== undefined) next.antiSpamEnabled = Boolean(patch.antiSpamEnabled);
  if (patch.antiDeleteEnabled !== undefined) next.antiDeleteEnabled = Boolean(patch.antiDeleteEnabled);
  if (patch.viewOnceEnabled !== undefined) next.viewOnceEnabled = Boolean(patch.viewOnceEnabled);
  if (patch.viewOnceAutoSave !== undefined) next.viewOnceAutoSave = Boolean(patch.viewOnceAutoSave);
  if (patch.maxWarnings !== undefined) {
    const w = Number(patch.maxWarnings);
    if (!Number.isInteger(w) || w < 1 || w > 10) {
      return { ok: false, error: 'maxWarnings must be between 1 and 10.' };
    }
    next.maxWarnings = w;
  }
  if (patch.statusViewerEnabled !== undefined) next.statusViewerEnabled = Boolean(patch.statusViewerEnabled);
  if (patch.mediaToolsEnabled !== undefined) next.mediaToolsEnabled = Boolean(patch.mediaToolsEnabled);
  if (patch.schedulingEnabled !== undefined) next.schedulingEnabled = Boolean(patch.schedulingEnabled);
  if (patch.utilitiesEnabled !== undefined) next.utilitiesEnabled = Boolean(patch.utilitiesEnabled);

  const res = await pool.query<Record<string, unknown>>(
    `INSERT INTO bot_user_settings (
       user_id, command_prefix, bot_mode, menu_style, owner_name, ai_enabled, auto_reply_enabled,
       ai_model, ai_image_model, ai_audio_model, ai_video_model, ai_selection_mode, ai_task_models, language,
       response_style, flirt_level, persona_gender, persona_age, persona_vibe, memory_enabled,
       group_management_enabled, welcome_enabled, welcome_message, goodbye_enabled, goodbye_message,
       anti_link_enabled, anti_spam_enabled, anti_delete_enabled, view_once_enabled, view_once_auto_save,
       max_warnings, status_viewer_enabled, media_tools_enabled, scheduling_enabled, utilities_enabled, updated_at
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,NOW())
     ON CONFLICT (user_id) DO UPDATE SET
       command_prefix = EXCLUDED.command_prefix,
       bot_mode = EXCLUDED.bot_mode,
       menu_style = EXCLUDED.menu_style,
       owner_name = EXCLUDED.owner_name,
       ai_enabled = EXCLUDED.ai_enabled,
       auto_reply_enabled = EXCLUDED.auto_reply_enabled,
       ai_model = EXCLUDED.ai_model,
       ai_image_model = EXCLUDED.ai_image_model,
       ai_audio_model = EXCLUDED.ai_audio_model,
       ai_video_model = EXCLUDED.ai_video_model,
       ai_selection_mode = EXCLUDED.ai_selection_mode,
       ai_task_models = EXCLUDED.ai_task_models,
       language = EXCLUDED.language,
       response_style = EXCLUDED.response_style,
       flirt_level = EXCLUDED.flirt_level,
       persona_gender = EXCLUDED.persona_gender,
       persona_age = EXCLUDED.persona_age,
       persona_vibe = EXCLUDED.persona_vibe,
       memory_enabled = EXCLUDED.memory_enabled,
       group_management_enabled = EXCLUDED.group_management_enabled,
       welcome_enabled = EXCLUDED.welcome_enabled,
       welcome_message = EXCLUDED.welcome_message,
       goodbye_enabled = EXCLUDED.goodbye_enabled,
       goodbye_message = EXCLUDED.goodbye_message,
       anti_link_enabled = EXCLUDED.anti_link_enabled,
       anti_spam_enabled = EXCLUDED.anti_spam_enabled,
       anti_delete_enabled = EXCLUDED.anti_delete_enabled,
       view_once_enabled = EXCLUDED.view_once_enabled,
       view_once_auto_save = EXCLUDED.view_once_auto_save,
       max_warnings = EXCLUDED.max_warnings,
       status_viewer_enabled = EXCLUDED.status_viewer_enabled,
       media_tools_enabled = EXCLUDED.media_tools_enabled,
       scheduling_enabled = EXCLUDED.scheduling_enabled,
       utilities_enabled = EXCLUDED.utilities_enabled,
       updated_at = NOW()
     RETURNING *`,
    [
      userId,
      next.commandPrefix,
      next.botMode,
      next.menuStyle,
      next.ownerName,
      next.aiEnabled,
      next.autoReplyEnabled,
      next.aiModel,
      next.aiImageModel,
      next.aiAudioModel,
      next.aiVideoModel,
      next.aiSelectionMode,
      JSON.stringify(next.aiTaskModels || {}),
      next.language,
      next.responseStyle,
      next.flirtLevel,
      next.personaGender,
      next.personaAge,
      next.personaVibe,
      next.memoryEnabled,
      next.groupManagementEnabled,
      next.welcomeEnabled,
      next.welcomeMessage,
      next.goodbyeEnabled,
      next.goodbyeMessage,
      next.antiLinkEnabled,
      next.antiSpamEnabled,
      next.antiDeleteEnabled,
      next.viewOnceEnabled,
      next.viewOnceAutoSave,
      next.maxWarnings,
      next.statusViewerEnabled,
      next.mediaToolsEnabled,
      next.schedulingEnabled,
      next.utilitiesEnabled,
    ]
  );

  // Synchronize compatible fields into bot_personalities cleanly if a row exists
  await pool
    .query(
      `UPDATE bot_personalities
       SET command_prefix = $1,
           auto_reply_enabled = $2,
           language = COALESCE($3, language),
           model_id = COALESCE($4, model_id),
           updated_at = NOW()
       WHERE user_id = $5`,
      [next.commandPrefix, next.autoReplyEnabled && next.aiEnabled, next.language, next.aiModel, userId]
    )
    .catch(() => {});

  const saved = mapSettingsRow(userId, res.rows[0]);
  publishWorkerEvent({
    type: 'settings.updated',
    userId,
    payload: { settings: saved },
  });
  return { ok: true, settings: saved };
}

function mapScheduledRow(r: Record<string, unknown>): ScheduledMessageRecord {
  const rec = String(r.recurrence || 'none');
  return {
    id: String(r.id),
    userId: String(r.user_id),
    sessionId: String(r.session_id),
    remoteJid: String(r.remote_jid),
    content: String(r.content),
    sendAt: new Date(String(r.send_at)).toISOString(),
    recurrence: VALID_RECURRENCE.has(rec) ? (rec as ScheduledMessageRecord['recurrence']) : 'none',
    status: String(r.status || 'pending'),
    attempts: Number(r.attempts || 0),
    lastError: r.last_error ? String(r.last_error) : null,
    createdAt: new Date(String(r.created_at)).toISOString(),
    sentAt: r.sent_at ? new Date(String(r.sent_at)).toISOString() : null,
  };
}

export async function createScheduledMessage(
  pool: Pool,
  params: {
    userId: string;
    sessionId: string;
    remoteJid: string;
    content: string;
    sendAt: Date;
    recurrence?: 'none' | 'daily' | 'weekly';
  }
): Promise<ScheduledMessageRecord> {
  const id = crypto.randomUUID();
  const recurrence = params.recurrence && VALID_RECURRENCE.has(params.recurrence) ? params.recurrence : 'none';
  const cleanContent = sanitizeShortText(params.content, 1500);
  if (!cleanContent) throw new Error('Scheduled message content is required.');
  if (params.sendAt.getTime() < Date.now() - 5000) {
    throw new Error('Scheduled send time must be in the future.');
  }

  const res = await pool.query<Record<string, unknown>>(
    `INSERT INTO bot_scheduled_messages (id, user_id, session_id, remote_jid, content, send_at, recurrence, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')
     RETURNING *`,
    [id, params.userId, params.sessionId, params.remoteJid, cleanContent, params.sendAt, recurrence]
  );
  const record = mapScheduledRow(res.rows[0]);
  publishWorkerEvent({
    type: 'queue.updated',
    userId: params.userId,
    sessionId: params.sessionId,
    payload: { kind: 'scheduled_created', id: record.id },
  });
  return record;
}

export async function listScheduledMessages(
  pool: Pool,
  params: { userId?: string; status?: string; limit?: number }
): Promise<ScheduledMessageRecord[]> {
  const where: string[] = [];
  const vals: unknown[] = [];
  if (params.userId) {
    vals.push(params.userId);
    where.push(`user_id = $${vals.length}`);
  }
  if (params.status) {
    vals.push(params.status);
    where.push(`status = $${vals.length}`);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limit = Math.max(1, Math.min(100, Math.floor(params.limit ?? 40)));
  vals.push(limit);

  const res = await pool
    .query<Record<string, unknown>>(
      `SELECT * FROM bot_scheduled_messages ${whereSql} ORDER BY send_at ASC LIMIT $${vals.length}`,
      vals
    )
    .catch(() => ({ rows: [] as Array<Record<string, unknown>> }));
  return res.rows.map(mapScheduledRow);
}

export async function cancelScheduledMessage(pool: Pool, userId: string | undefined, id: string): Promise<boolean> {
  const res = userId
    ? await pool.query(
        `UPDATE bot_scheduled_messages SET status = 'cancelled' WHERE id = $1 AND user_id = $2 AND status IN ('pending', 'processing')`,
        [id, userId]
      )
    : await pool.query(
        `UPDATE bot_scheduled_messages SET status = 'cancelled' WHERE id = $1 AND status IN ('pending', 'processing')`,
        [id]
      );
  return (res.rowCount ?? 0) > 0;
}

export async function claimDueScheduledMessages(pool: Pool, limit = 10): Promise<ScheduledMessageRecord[]> {
  const res = await pool
    .query<Record<string, unknown>>(
      `WITH due AS (
         SELECT id
         FROM bot_scheduled_messages
         WHERE status = 'pending' AND send_at <= NOW()
         ORDER BY send_at ASC
         LIMIT $1
         FOR UPDATE SKIP LOCKED
       )
       UPDATE bot_scheduled_messages m
       SET status = 'processing',
           attempts = m.attempts + 1
       FROM due
       WHERE m.id = due.id
       RETURNING m.*`,
      [limit]
    )
    .catch(() => ({ rows: [] as Array<Record<string, unknown>> }));
  return res.rows.map(mapScheduledRow);
}

export async function markScheduledSent(
  pool: Pool,
  record: ScheduledMessageRecord
): Promise<void> {
  if (record.recurrence === 'daily' || record.recurrence === 'weekly') {
    const intervalSql = record.recurrence === 'daily' ? `INTERVAL '1 day'` : `INTERVAL '7 days'`;
    await pool
      .query(
        `UPDATE bot_scheduled_messages
         SET status = 'pending',
             send_at = GREATEST(send_at + ${intervalSql}, NOW() + ${intervalSql}),
             sent_at = NOW(),
             last_error = NULL
         WHERE id = $1`,
        [record.id]
      )
      .catch(() => {});
    return;
  }
  await pool
    .query(`UPDATE bot_scheduled_messages SET status = 'sent', sent_at = NOW(), last_error = NULL WHERE id = $1`, [
      record.id,
    ])
    .catch(() => {});
}

export async function markScheduledRetryOrFailed(
  pool: Pool,
  record: ScheduledMessageRecord,
  error: string
): Promise<void> {
  const permanent = record.attempts >= 4;
  await pool
    .query(
      `UPDATE bot_scheduled_messages
       SET status = $1,
           last_error = $2,
           send_at = CASE WHEN $1 = 'pending' THEN NOW() + INTERVAL '45 seconds' ELSE send_at END
       WHERE id = $3`,
      [permanent ? 'failed' : 'pending', sanitizeShortText(error, 200), record.id]
    )
    .catch(() => {});
}

export async function addGroupWarning(
  pool: Pool,
  params: { userId: string; groupJid: string; participantJid: string; reason: string }
): Promise<number> {
  const res = await pool.query<{ warning_count: number }>(
    `INSERT INTO bot_group_warnings (id, user_id, group_jid, participant_jid, warning_count, last_reason, updated_at)
     VALUES ($1, $2, $3, $4, 1, $5, NOW())
     ON CONFLICT (user_id, group_jid, participant_jid) DO UPDATE SET
       warning_count = bot_group_warnings.warning_count + 1,
       last_reason = EXCLUDED.last_reason,
       updated_at = NOW()
     RETURNING warning_count`,
    [
      crypto.randomUUID(),
      params.userId,
      params.groupJid,
      params.participantJid,
      sanitizeShortText(params.reason, 180),
    ]
  );
  return Number(res.rows[0]?.warning_count ?? 1);
}

export async function resetGroupWarnings(
  pool: Pool,
  params: { userId: string; groupJid: string; participantJid: string }
): Promise<void> {
  await pool
    .query(
      `DELETE FROM bot_group_warnings WHERE user_id = $1 AND group_jid = $2 AND participant_jid = $3`,
      [params.userId, params.groupJid, params.participantJid]
    )
    .catch(() => {});
}

export async function getGroupWarnings(
  pool: Pool,
  params: { userId: string; groupJid: string; participantJid: string }
): Promise<number> {
  const res = await pool
    .query<{ warning_count: number }>(
      `SELECT warning_count FROM bot_group_warnings WHERE user_id = $1 AND group_jid = $2 AND participant_jid = $3 LIMIT 1`,
      [params.userId, params.groupJid, params.participantJid]
    )
    .catch(() => ({ rows: [] as Array<{ warning_count: number }> }));
  return Number(res.rows[0]?.warning_count ?? 0);
}
