import type { Pool } from 'pg';
import pino from 'pino';
import { downloadMediaMessage, proto, type WAMessage, type WAMessageKey, type WASocket } from '@whiskeysockets/baileys';
import { resolveLogLevel } from '../lib/logger.js';
import { getEffectiveOpenRouterPresets, refreshLiveOpenRouterCatalog } from './ai-router.js';
import {
  clearContactMemoryByJid,
  createReminder,
  getBehaviorConfig,
  getContactProfile,
  parseReminderCommand,
  sanitizeShortText,
} from './behavior-store.js';
import {
  deleteAccountMemories,
  retrieveRelevantAccountMemories,
} from './account-memory.js';
import {
  checkWhatsAppNumberStatus,
  computeShipCompatibility,
  createStickerReply,
  evaluateMathExpression,
  fetchAndSendProfilePic,
  fetchFunPrompt,
  fetchWeatherReport,
  formatFancyTextReply,
  formatWorldTimeReport,
  generateQrImageReply,
  handleGroupCommand,
  handleScheduleCommand,
  lookupDictionaryWord,
  sendNativeWhatsAppPoll,
  toMathBold,
  toSmallCaps,
  translateText,
} from './feature-modules.js';
import { getGlobalFeatureFlags } from './feature-flags.js';
import {
  formatIdentityDisplay,
  listUserContacts,
  normalizePhoneJid,
  resolveOutboundTarget,
  syncGroupDirectory,
} from './identity-resolver.js';
import { resolvePublicAppUrl } from './neon-auth-state.js';
import { handleStatusCommand, saveStatusPreferences } from './status-service.js';
import {
  DEFAULT_OWNER_NAME,
  getUserBotSettings,
  listScheduledMessages,
  updateUserBotSettings,
} from './user-settings.js';
import {
  getOwnerSelfJidForSock,
  listViewOnceItems,
  saveViewOnceItemToOwner,
  sendMediaBufferToChat,
  unwrapViewOnceInner,
} from './vault-service.js';
import { WORKER_VERSION } from './worker-meta.js';

interface MenuSessionState {
  category: number; // 0 = main menu, 1..10 = category view
  expiresAt: number;
}

export interface MenuCategoryDef {
  id: number;
  title: string;
  sectionCode: string;
  aliases: string[];
  description: string;
  commands: string[];
}

export interface MenuRenderContext {
  prefix: string;
  botMode: 'public' | 'private';
  menuStyle: 1 | 2 | 3;
  botName: string;
  ownerName: string;
  pushName?: string;
  latencyMs: number;
  uptimeSec: number;
  appUrl: string;
}

export const MENU_CATEGORIES: MenuCategoryDef[] = [
  {
    id: 1,
    title: 'OWNER',
    sectionCode: 'OWNER-CMDS',
    aliases: ['ownermenu', 'owner-cmds', 'ownercmds'],
    description: 'Bot mode, WhatsApp pairing, prefix & privacy',
    commands: [
      'mode',
      'pair',
      'setmenu',
      'setprefix',
      'setbotname',
      'setownername',
      'alwaysonline',
      'block',
      'unblock',
      'del',
      'forward',
      'antidelete',
      'ai',
      'set',
      'settings',
      'contacts',
    ],
  },
  {
    id: 2,
    title: 'AI',
    sectionCode: 'AI-CMDS',
    aliases: ['aimenu', 'ai-cmds', 'aicmds'],
    description: 'Human persona, fast AI models, memory & chat recap',
    commands: ['persona', 'vibe', 'model', 'memory', 'forget', 'recap', 'search'],
  },
  {
    id: 3,
    title: 'STATUS',
    sectionCode: 'STATUS-CMDS',
    aliases: ['statusmenu', 'status-cmds', 'statuscmds'],
    description: 'View, react to & save WhatsApp statuses',
    commands: ['status', 'savestatus', 'autoview', 'autoreact', 'autostatusview'],
  },
  {
    id: 4,
    title: 'ADMIN',
    sectionCode: 'ADMIN-CMDS',
    aliases: ['adminmenu', 'groupmenu', 'admin-cmds', 'group-cmds'],
    description: 'Moderation, mentions, invites, lock & roles',
    commands: [
      'group',
      'groupinfo',
      'tagall',
      'hidetag',
      'mute',
      'unmute',
      'link',
      'revoke',
      'getgdesc',
      'setgname',
      'setgdesc',
      'kick',
      'promote',
      'demote',
      'warn',
      'resetwarn',
    ],
  },
  {
    id: 5,
    title: 'AUTOMATION',
    sectionCode: 'AUTO-CMDS',
    aliases: ['automationmenu', 'automenu', 'auto-cmds'],
    description: 'Welcome, goodbye, anti-link & anti-spam guards',
    commands: ['welcome', 'goodbye', 'antilink', 'antispam'],
  },
  {
    id: 6,
    title: 'MEDIA',
    sectionCode: 'MEDIA-CMDS',
    aliases: ['mediamenu', 'media-cmds', 'mediacmds'],
    description: 'AI images, view-once saver, stickers & links',
    commands: ['img', 'edit', 'sticker', 'dl', 'vv', 'viewonce'],
  },
  {
    id: 7,
    title: 'SCHEDULING',
    sectionCode: 'SCHEDULE-CMDS',
    aliases: ['schedulemenu', 'remindermenu', 'schedule-cmds'],
    description: 'Timed reminders & recurring scheduled messages',
    commands: ['remind', 'schedule', 'schedules'],
  },
  {
    id: 8,
    title: 'GENERAL',
    sectionCode: 'GENERAL-CMDS',
    aliases: ['generalmenu', 'whatsappmenu', 'wamenu', 'general-cmds'],
    description: 'Diagnostics, JIDs, profile pics, pins & WA lookup',
    commands: [
      'menu',
      'allmenu',
      'ping',
      'alive',
      'uptime',
      'botinfo',
      'owner',
      'jid',
      'lid',
      'checkwa',
      'wame',
      'getpp',
      'pinmsg',
      'unpinmsg',
      'help',
    ],
  },
  {
    id: 9,
    title: 'TOOLS',
    sectionCode: 'TOOLS-CMDS',
    aliases: ['utilmenu', 'toolsmenu', 'utilitiesmenu', 'tools-cmds'],
    description: 'Calculator, weather, translator, QR, polls & fonts',
    commands: ['calc', 'weather', 'tr', 'qr', 'poll', 'fancy', 'define', 'time'],
  },
  {
    id: 10,
    title: 'FUN',
    sectionCode: 'FUN-CMDS',
    aliases: ['funmenu', 'gamesmenu', 'fun-cmds'],
    description: 'Jokes, quotes, trivia facts, truth/dare & match meter',
    commands: ['joke', 'quote', 'fact', 'truth', 'dare', 'wyr', 'compliment', 'ship'],
  },
];

export const TOTAL_REAL_COMMANDS = MENU_CATEGORIES.reduce((sum, c) => sum + c.commands.length, 0);

const activeMenus = new Map<string, MenuSessionState>();
const MENU_TTL_MS = 3 * 60 * 1000;

function menuKey(sessionId: string, chatJid: string, senderJid: string): string {
  return `${sessionId}::${chatJid}::${senderJid}`;
}

export function formatBotUptime(uptimeSec: number): string {
  const s = Math.max(0, Math.floor(uptimeSec));
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0 || days > 0) parts.push(`${hours}h`);
  parts.push(`${mins}m`, `${secs}s`);
  return parts.join(' ');
}

function defaultContext(prefixOrCtx?: string | Partial<MenuRenderContext>): MenuRenderContext {
  if (typeof prefixOrCtx === 'string' || prefixOrCtx === undefined) {
    return {
      prefix: prefixOrCtx || '.',
      botMode: 'public',
      menuStyle: 3,
      botName: 'ULTIMATE RESPONDER',
      ownerName: DEFAULT_OWNER_NAME,
      pushName: undefined,
      latencyMs: 12,
      uptimeSec: Math.floor(process.uptime()),
      appUrl: 'https://ultrab0t-production.up.railway.app/',
    };
  }
  const styleRaw = prefixOrCtx.menuStyle;
  const menuStyle: 1 | 2 | 3 = styleRaw === 1 ? 1 : styleRaw === 2 ? 2 : 3;
  return {
    prefix: prefixOrCtx.prefix || '.',
    botMode: prefixOrCtx.botMode || 'public',
    menuStyle,
    botName: prefixOrCtx.botName || 'ULTIMATE RESPONDER',
    ownerName: prefixOrCtx.ownerName || DEFAULT_OWNER_NAME,
    pushName: prefixOrCtx.pushName ? String(prefixOrCtx.pushName).trim().slice(0, 32) : undefined,
    latencyMs: Number.isFinite(prefixOrCtx.latencyMs) ? Math.max(1, Math.round(prefixOrCtx.latencyMs!)) : 12,
    uptimeSec: Number.isFinite(prefixOrCtx.uptimeSec) ? Math.max(0, Math.round(prefixOrCtx.uptimeSec!)) : Math.floor(process.uptime()),
    appUrl: prefixOrCtx.appUrl || 'https://ultrab0t-production.up.railway.app/',
  };
}

function smallCapsBrand(botName: string): string {
  const slug = botName
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 26);
  return toSmallCaps(slug || 'ultimate-bot');
}

function formatFooter(appUrl: string): string {
  return [
    '╭━─━─━❮ ⚡ BOT LINK ⚡ ❯━─━',
    `> » ${appUrl}`,
    `╰━ ${toMathBold('Faster')} • ${toMathBold('Reliable')} • ${toMathBold('Safe')}`,
  ].join('\n');
}

export function formatBoxCard(params: {
  botName: string;
  title: string;
  rows: Array<[string, string]>;
  appUrl?: string;
}): string {
  const lines = [
    `╭━━━━❲〘 \`${smallCapsBrand(params.botName)}\` 〙❳━━━`,
    `> ╭━━━❪ ${toMathBold(params.title.toUpperCase())} ❫━━━─`,
    ...params.rows.map(([k, v]) => `> ┃ *${k}:* ${v}`),
    '> ╰━',
    '╰━━━━━━━❮ ◈ ❯━━━━━━',
  ];
  if (params.appUrl) {
    lines.push('', formatFooter(params.appUrl));
  }
  return lines.join('\n');
}

export function formatCmdSection(sectionCode: string, cmds: string[]): string {
  return [
    `╭━━⟦ \`${toMathBold(sectionCode)}\` ⟧`,
    '> ╭━',
    ...cmds.map((c) => `> ├⊷ ${c}`),
    '> ╰━',
    '╰━━',
  ].join('\n');
}

function renderHeroHeader(ctx: MenuRenderContext, title = 'MENU'): string {
  const modeLabel = ctx.botMode === 'private' ? '🔒 Private' : '🌍 Public';
  if (ctx.menuStyle === 1) {
    return [
      `*${ctx.botName.toUpperCase()} — ${title}*`,
      `• *Prefix:* [ ${ctx.prefix} ] · *Mode:* ${modeLabel}`,
      `• *Platform:* ${toMathBold('Ultimate Tech')} ⓒ · *Style:* ${ctx.menuStyle}`,
      `• *Latency:* ${ctx.latencyMs} ms · *Uptime:* ${formatBotUptime(ctx.uptimeSec)}`,
      `• *Version:* v${WORKER_VERSION} · *Commands:* ${TOTAL_REAL_COMMANDS}`,
      `• *Owner:* ${ctx.ownerName}`,
    ].join('\n');
  }
  return formatBoxCard({
    botName: ctx.botName,
    title,
    rows: [
      ['Prefix', `[ ${ctx.prefix} ]`],
      ['Mode', modeLabel],
      ['Platform', `${toMathBold('Ultimate Tech')} ⓒ`],
      ['Menustyle', String(ctx.menuStyle)],
      ['Latency', `${ctx.latencyMs} ms`],
      ['Uptime', formatBotUptime(ctx.uptimeSec)],
      ['Version', `v${WORKER_VERSION}`],
      ['Commands', String(TOTAL_REAL_COMMANDS)],
      ['Owner', ctx.ownerName],
    ],
  });
}

const CATEGORY_DISPLAY_META: Record<number, { emoji: string; label: string }> = {
  1: { emoji: '🟢', label: 'OWNER' },
  2: { emoji: '🟢', label: 'ARTIFICIAL INTELLIGENCE' },
  3: { emoji: '🟢', label: 'SYSTEM STATUS' },
  4: { emoji: '🟢', label: 'ADMINISTRATION' },
  5: { emoji: '🟢', label: 'AUTOMATION' },
  6: { emoji: '🟢', label: 'MEDIA CENTRE' },
  7: { emoji: '🟢', label: 'SCHEDULING' },
  8: { emoji: '🟢', label: 'GENERAL' },
  9: { emoji: '🟢', label: 'UTILITIES & TOOLS' },
  10: { emoji: '🟢', label: 'ENTERTAINMENT' },
};

function renderDecoratedBanner(ctx: MenuRenderContext, titleOverride?: string): string {
  const brand = titleOverride
    ? titleOverride.toUpperCase().slice(0, 22)
    : 'ULTIMATE TECH ©';
  const sub = titleOverride ? 'ULTIMATEBOT · TUGI-RESPONDER' : '[ SYSTEM INITIALIZED ]';
  return [
    `╭━━━━━━━━━━━━━━━━━━━━━━━━╮`,
    `┃  🟢 ${toMathBold(brand)}`,
    `┃  ${sub}`,
    `╰━━━━━━━━━━━━━━━━━━━━━━━━╯`,
  ].join('\n');
}

function renderDecoratedFooter(ctx: MenuRenderContext, tagline = 'YOUR WHATSAPP. YOUR COMMAND CENTRE.'): string {
  return [
    `╭━━〔 🌐 CONNECTIVITY 〕━━╮`,
    `┃ 🟢 DASHBOARD ACCESS`,
    `┃ ${ctx.appUrl}`,
    `┃`,
    `┃ 🟢 All systems ready.`,
    `┃ 🟢 Awaiting command...`,
    `╰━━━━━━━━━━━━━━━━━━━━━━━━╯`,
    `  ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄`,
    `  █ ACCESS GRANTED █`,
    `  ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀`,
    `*${tagline}*`,
    `💚 *POWERED BY ULTIMATE TECH ©*`,
  ].join('\n');
}

export function renderMainMenu(prefixOrCtx?: string | Partial<MenuRenderContext>): string {
  const ctx = defaultContext(prefixOrCtx);
  const p = ctx.prefix;

  if (ctx.menuStyle === 1) {
    const header = renderHeroHeader(ctx, 'MENU');
    const lines = MENU_CATEGORIES.map(
      (c) => `🟢 ${c.id}. *${c.title}* (${c.commands.length}) — *${p}${c.aliases[0]}* — ${c.description}`
    );
    return [
      header,
      '',
      ...lines,
      '',
      `Reply *1-${MENU_CATEGORIES.length}* for a section, or run *${p}allmenu* to view all ${TOTAL_REAL_COMMANDS} commands.`,
      `_${ctx.appUrl}_`,
    ].join('\n');
  }

  if (ctx.menuStyle === 3) {
    const pad = (n: number) => String(n).padStart(2, '0');
    const greetingName = ctx.pushName ? ctx.pushName.toUpperCase() : 'FRIEND';
    const modeLabel = ctx.botMode === 'private' ? 'PRIVATE 🔴' : 'PUBLIC 🟢';
    const categoryBlocks = MENU_CATEGORIES.map((c) => {
      const meta = CATEGORY_DISPLAY_META[c.id] || { emoji: '🟢', label: c.title };
      return `┃ ${meta.emoji} ${pad(c.id)} ▸ *${meta.label}*\n┃    └ \`${p}${c.aliases[0]}\``;
    });

    return [
      renderDecoratedBanner(ctx),
      `   ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄`,
      `   █ ULTIMATE OS █`,
      `   █ ░▒▓ BOT ▓▒░ █`,
      `   █ SYSTEM: ON  █`,
      `   ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀`,
      `╭━━〔 💚 WELCOME 〕━━╮`,
      `┃ 👋 Hello, *${greetingName}*!`,
      `┃ Personal WhatsApp command centre.`,
      `┃ 🟢 Connection established.`,
      `┃ 🟢 Tugi-Responder initialized.`,
      `┃ 🟢 Systems operational.`,
      `╰━━━━━━━━━━━━━━━━━━╯`,
      `╭━━〔 💻 SYSTEM INFO 〕━━╮`,
      `┃ 🟢 Platform  : ULTIMATEBOT`,
      `┃ 🟢 Assistant : Tugi-Responder`,
      `┃ 🟢 Version   : v${WORKER_VERSION}`,
      `┃ 🟢 Mode      : ${modeLabel}`,
      `┃ 🟢 Prefix    : [ ${p} ]`,
      `┃ 🟢 Commands  : ${TOTAL_REAL_COMMANDS}`,
      `┃ 🟢 Status    : ONLINE (${ctx.latencyMs}ms)`,
      `┃ 🟢 Owner     : ${ctx.ownerName}`,
      `╰━━━━━━━━━━━━━━━━━━━━━━╯`,
      `╭━━〔 📂 COMMAND TERMINAL 〕━━╮`,
      ...categoryBlocks,
      `╰━━━━━━━━━━━━━━━━━━━━━━━━━━╯`,
      `╭━━〔 ⚡ QUICK EXECUTION 〕━━╮`,
      `┃ 🟢 \`${p}allmenu\` — All ${TOTAL_REAL_COMMANDS} commands`,
      `┃ 🟢 \`${p}pair 2547XXXXXXXX\` — Pairing code`,
      `┃ 🟢 \`${p}mode public\` — Access mode`,
      `┃ 🟢 \`${p}setmenu 1|2|3\` — Switch layout`,
      `┃ 🟢 REPLY 1–${MENU_CATEGORIES.length} — Open category`,
      `╰━━━━━━━━━━━━━━━━━━━━━━━━━━╯`,
      renderDecoratedFooter(ctx),
    ].join('\n');
  }

  const header = renderHeroHeader(ctx, 'MENU');
  const indexSection = [
    `╭━━⟦ \`${toMathBold('CATEGORIES')}\` ⟧`,
    '> ╭━',
    ...MENU_CATEGORIES.map(
      (c) => `> ├⊷ 🟢 *${c.id}.* ${toMathBold(c.title)} [${c.commands.length}] → ${p}${c.aliases[0]}`
    ),
    '> ╰━',
    '╰━━',
  ].join('\n');

  const quickTips = [
    `╭━━⟦ \`${toMathBold('QUICK-ACCESS')}\` ⟧`,
    '> ╭━',
    `> ├⊷ 🟢 Reply *1-${MENU_CATEGORIES.length}* to open any folder`,
    `> ├⊷ 🟢 *${p}allmenu* — Show all ${TOTAL_REAL_COMMANDS} commands`,
    `> ├⊷ 🟢 *${p}mode public|private* — Access mode`,
    `> ├⊷ 🟢 *${p}pair <phone>* — Link WhatsApp code`,
    `> ├⊷ 🟢 *${p}setmenu 1|2|3* — Switch menu layout`,
    '> ╰━',
    '╰━━',
  ].join('\n');

  return [header, '', indexSection, '', quickTips, '', formatFooter(ctx.appUrl)].join('\n');
}

export function renderCategoryMenu(
  category: number,
  prefixOrCtx?: string | Partial<MenuRenderContext>
): string {
  const ctx = defaultContext(prefixOrCtx);
  const p = ctx.prefix;
  const cat = MENU_CATEGORIES.find((c) => c.id === category);
  if (!cat) return renderMainMenu(ctx);

  const detailedLines = getCategoryDetailedLines(cat.id, p);

  if (ctx.menuStyle === 1) {
    return [
      `🟢 *${cat.id}. ${cat.title} MENU (${cat.commands.length})*`,
      `_${cat.description}_`,
      '',
      ...detailedLines,
      '',
      `Reply *0* for Main Menu or run *${p}allmenu*.`,
    ].join('\n');
  }

  if (ctx.menuStyle === 3) {
    const pad = String(cat.id).padStart(2, '0');
    const meta = CATEGORY_DISPLAY_META[cat.id] || { emoji: '🟢', label: cat.title };
    const cmdLines = cat.commands.map((cmd) => `┃ 🟢 \`${p}${cmd}\``);
    return [
      renderDecoratedBanner(ctx, `${pad}. ${meta.label}`),
      `╭━━〔 ${meta.emoji} ${meta.label} (${cat.commands.length}) 〕━━╮`,
      `┃ _${cat.description}_`,
      ...cmdLines,
      `╰━━━━━━━━━━━━━━━━━━━━━━━━━━╯`,
      `╭━━〔 📖 USAGE GUIDE 〕━━╮`,
      ...detailedLines.slice(0, 14).map((line) => `┃ 🟢 ${line}`),
      `╰━━━━━━━━━━━━━━━━━━━━━━━━━━╯`,
      renderDecoratedFooter(ctx, `REPLY 0 FOR MAIN MENU · ${p}ALLMENU FOR ALL ${TOTAL_REAL_COMMANDS} COMMANDS`),
    ].join('\n');
  }

  const header = formatBoxCard({
    botName: ctx.botName,
    title: `${cat.title} MENU`,
    rows: [
      ['Category', `${cat.id}/${MENU_CATEGORIES.length}`],
      ['Commands', String(cat.commands.length)],
      ['Prefix', `[ ${p} ]`],
      ['Owner', ctx.ownerName],
    ],
  });

  const listBlock = formatCmdSection(cat.sectionCode, cat.commands);
  const guideBlock = [
    `╭━━⟦ \`${toMathBold('USAGE-GUIDE')}\` ⟧`,
    '> ╭━',
    ...detailedLines.map((line) => `> ├⊷ ${line}`),
    '> ╰━',
    '╰━━',
  ].join('\n');

  return [
    header,
    '',
    listBlock,
    '',
    guideBlock,
    '',
    `Reply *0* for Main Menu · *${p}allmenu* for every command.`,
    '',
    formatFooter(ctx.appUrl),
  ].join('\n');
}

export function renderAllMenu(prefixOrCtx?: string | Partial<MenuRenderContext>): string {
  const ctx = defaultContext(prefixOrCtx);

  if (ctx.menuStyle === 1) {
    const header = renderHeroHeader(ctx, 'ALL MENU');
    const blocks = MENU_CATEGORIES.map((c) => `🟢 *${c.id}. ${c.title}:* ${c.commands.map((cmd) => `${ctx.prefix}${cmd}`).join(', ')}`);
    return [header, '', ...blocks, '', `_${ctx.appUrl}_`].join('\n');
  }

  if (ctx.menuStyle === 3) {
    const sections = MENU_CATEGORIES.map((c) => {
      const meta = CATEGORY_DISPLAY_META[c.id] || { emoji: '🟢', label: c.title };
      const cmdLine = c.commands.map((cmd) => `${ctx.prefix}${cmd}`).join(' · ');
      return [
        `╭━━〔 ${meta.emoji} ${String(c.id).padStart(2, '0')}. ${meta.label} (${c.commands.length}) 〕━━╮`,
        `┃ ${cmdLine}`,
        `╰━━━━━━━━━━━━━━━━━━━━━━━━━━╯`,
      ].join('\n');
    });
    return [
      renderDecoratedBanner(ctx, 'ALL COMMANDS'),
      ...sections,
      renderDecoratedFooter(ctx, `REPLY 1–${MENU_CATEGORIES.length} FOR GUIDE · ${ctx.prefix}SETMENU 1|2|3`),
    ].join('\n');
  }

  const header = renderHeroHeader(ctx, 'ALL MENU');
  const sections = MENU_CATEGORIES.map((c) => formatCmdSection(c.sectionCode, c.commands));
  return [header, '', ...sections, '', formatFooter(ctx.appUrl)].join('\n\n');
}

function getCategoryDetailedLines(catId: number, p: string): string[] {
  switch (catId) {
    case 1:
      return [
        `*${p}mode public|private* — Switch who can run commands`,
        `*${p}pair 2547...* — Generate 8-digit WhatsApp pairing code`,
        `*${p}setmenu 1|2|3* — Menu layout (1=compact, 2=boxed, 3=cyber)`,
        `*${p}setprefix .* — Change command prefix (. ! / #)`,
        `*${p}setbotname <name>* — Rename your bot in menus`,
        `*${p}setownername <name>* — Change Owner label`,
        `*${p}alwaysonline on|off* — Set online presence`,
        `*${p}block* / *${p}unblock* — Reply, tag, or pass phone`,
        `*${p}del* — Delete replied bot/user message`,
        `*${p}forward 2547...* — Forward replied text safely`,
        `*${p}antidelete on|off* — Recover deleted chats & media`,
        `*${p}ai on|off* — Toggle AI assistant replies`,
        `*${p}settings* — Inspect full bot configuration`,
        `*${p}contacts [sync|name]* — Synced directory & LIDs`,
      ];
    case 2:
      return [
        `*${p}persona* — Active AI personality & voice`,
        `*${p}vibe* — Mood, persona & flirt settings`,
        `*${p}model [num|slug|auto]* — Pick from 32 fast OpenRouter models`,
        `*${p}memory* — Inspect saved facts for this chat`,
        `*${p}forget* — Clear saved memory for this chat`,
        `*${p}recap* — Summarize recent messages`,
        `*${p}search <query>* — Live web search`,
      ];
    case 3:
      return [
        `*${p}status* — Status overview & counts`,
        `*${p}autoview on|off* — Toggle viewing contacts' statuses`,
        `*${p}autoreact on|off* — Toggle auto emoji reactions`,
        `*${p}status emojis ❤️ 🔥 😍* — Set 1 emoji or list`,
        `*${p}status reactions* — View your recent reactions`,
        `*${p}status list [image|video|text]* — Active statuses`,
        `*${p}status dl <number>* / *${p}savestatus* — Save status`,
        `*${p}status watch <name|phone>* — Monitor contact`,
        `*${p}autostatusview on|off* — Auto-forward new statuses`,
      ];
    case 4:
      return [
        `*${p}group* / *${p}groupinfo* — Group stats & active guards`,
        `*${p}tagall [msg]* / *${p}hidetag [msg]* — Group mentions`,
        `*${p}mute* / *${p}unmute* — Lock/open messaging to admins`,
        `*${p}link* / *${p}revoke* — Fetch or reset invite link`,
        `*${p}getgdesc* / *${p}setgname* / *${p}setgdesc* — Info tools`,
        `*${p}kick @user* / *${p}promote @user* / *${p}demote @user*`,
        `*${p}warn @user* / *${p}resetwarn @user* — Strike warnings`,
      ];
    case 5:
      return [
        `*${p}welcome on|off [msg]* — Join greeting message`,
        `*${p}goodbye on|off [msg]* — Leave greeting message`,
        `*${p}antilink on|off* — Delete unauthorized links + warn`,
        `*${p}antispam on|off* — Flood protection + warnings`,
      ];
    case 6:
      return [
        `*${p}vv* / *${p}viewonce* — Save replied or captured view-once media`,
        `*${p}vv list* / *${p}vv save <#>* — Browse or re-send saved view-once`,
        `*${p}img <prompt>* — Generate an AI image`,
        `*${p}edit <instruction>* — Edit attached/replied photo`,
        `*${p}sticker* — Convert attached/replied photo to sticker`,
        `*${p}dl <url>* — Inspect & extract download links`,
      ];
    case 7:
      return [
        `*${p}remind 20m <note>* — Quick chat reminder`,
        `*${p}schedule 2h +2547... | <msg>* — Timed WhatsApp send`,
        `*${p}schedules* — List pending scheduled messages`,
      ];
    case 8:
      return [
        `*${p}menu* / *${p}allmenu* — Open interactive menu`,
        `*${p}ping* / *${p}alive* / *${p}uptime* — Speed & health check`,
        `*${p}botinfo* / *${p}owner* — Bot specs & owner contact`,
        `*${p}jid* / *${p}lid* — Current chat & replied user JID/LID`,
        `*${p}checkwa 2547...* — Verify if number is on WhatsApp`,
        `*${p}wame [phone]* — Direct wa.me chat link`,
        `*${p}getpp [@user|phone]* — Fetch visible profile photo`,
        `*${p}pinmsg* / *${p}unpinmsg* — Pin or unpin replied message`,
      ];
    case 9:
      return [
        `*${p}calc <expr>* — Safe math expression evaluator`,
        `*${p}weather <city>* — Live Open-Meteo weather forecast`,
        `*${p}tr <lang> <text>* — Translate into any language`,
        `*${p}qr <text|url>* — Generate crisp PNG QR code`,
        `*${p}poll Question | Opt1 | Opt2* — Native WhatsApp poll`,
        `*${p}fancy <text>* — Stylish Unicode fonts`,
        `*${p}define <word>* — English dictionary lookup`,
        `*${p}time [city|tz]* — World clock timezone lookup`,
      ];
    case 10:
      return [
        `*${p}joke* / *${p}quote* / *${p}fact* — Fresh daily prompts`,
        `*${p}truth* / *${p}dare* / *${p}wyr* — Group & DM icebreakers`,
        `*${p}compliment* — Warm human-sounding hype`,
        `*${p}ship Name1 & Name2* — Playful match meter`,
      ];
    default:
      return [];
  }
}

export function extractCommandTokens(
  rawText: string,
  userPrefix: string
): { isCommand: boolean; command: string; argsText: string; usedPrefix: string } {
  const trimmed = rawText.trim();
  if (!trimmed) return { isCommand: false, command: '', argsText: '', usedPrefix: '' };

  const prefixes = Array.from(new Set([userPrefix, '.', '!', '/', '#'].filter(Boolean)));
  const matchedPrefix = prefixes.find((p) => trimmed.startsWith(p));
  if (!matchedPrefix) {
    return { isCommand: false, command: '', argsText: '', usedPrefix: '' };
  }

  const body = trimmed.slice(matchedPrefix.length).trim();
  if (!body || /\s/.test(trimmed[matchedPrefix.length] || '')) {
    return { isCommand: false, command: '', argsText: '', usedPrefix: '' };
  }

  const spaceIdx = body.search(/\s/);
  const command = (spaceIdx === -1 ? body : body.slice(0, spaceIdx)).toLowerCase();
  const argsText = spaceIdx === -1 ? '' : body.slice(spaceIdx + 1).trim();
  if (!/^[a-z0-9_-]{1,32}$/.test(command)) {
    return { isCommand: false, command: '', argsText: '', usedPrefix: '' };
  }
  return { isCommand: true, command, argsText, usedPrefix: matchedPrefix };
}

function resolveTargetFromMessage(
  rawMessage: WAMessage,
  argsText: string
): string | null {
  const ctx =
    rawMessage.message?.extendedTextMessage?.contextInfo ||
    rawMessage.message?.imageMessage?.contextInfo ||
    rawMessage.message?.videoMessage?.contextInfo;
  const mentioned = ctx?.mentionedJid?.[0];
  if (mentioned) return mentioned;
  if (ctx?.participant) return ctx.participant;
  const typed = argsText.trim() ? normalizePhoneJid(argsText.trim()) : null;
  if (typed) return typed;
  return null;
}

function resolveQuotedKey(rawMessage: WAMessage, chatJid: string): WAMessageKey | null {
  const ctx =
    rawMessage.message?.extendedTextMessage?.contextInfo ||
    rawMessage.message?.imageMessage?.contextInfo ||
    rawMessage.message?.videoMessage?.contextInfo;
  if (!ctx?.stanzaId) return null;
  return {
    remoteJid: chatJid,
    id: ctx.stanzaId,
    fromMe: false,
    ...(ctx.participant ? { participant: ctx.participant } : {}),
  };
}

export async function routePlatformCommand(
  pool: Pool,
  params: {
    sock: WASocket;
    userId: string;
    sessionId: string;
    chatJid: string;
    senderJid: string;
    isOwner: boolean;
    text: string;
    rawMessage: WAMessage;
    onBotSent?: (sent: WAMessage | undefined) => void;
    onPairPhone?: (phoneInput: string) => Promise<{
      ok: boolean;
      code?: string;
      phone?: string;
      targetName?: string;
      error?: string;
    }>;
    botName?: string;
    appUrl?: string;
    messageTimestampMs?: number;
  }
): Promise<{ handled: boolean; reply?: string }> {
  const [settings, globalFlags, personaRes, appUrl] = await Promise.all([
    getUserBotSettings(pool, params.userId),
    getGlobalFeatureFlags(pool),
    pool
      .query<{ bot_name: string }>(`SELECT bot_name FROM bot_personalities WHERE user_id = $1 LIMIT 1`, [params.userId])
      .catch(() => ({ rows: [] as Array<{ bot_name: string }> })),
    params.appUrl ? Promise.resolve(params.appUrl) : resolvePublicAppUrl(pool),
  ]);

  if (globalFlags.maintenanceMode && !params.isOwner) {
    return { handled: false };
  }

  // Private mode locks bot commands to the owner only; conversational AI still replies normally
  if (settings.botMode === 'private' && !params.isOwner) {
    return { handled: false };
  }

  const p = settings.commandPrefix || '.';
  const botName = params.botName || personaRes.rows[0]?.bot_name || 'ULTIMATE BOT';
  const ownerName = settings.ownerName || DEFAULT_OWNER_NAME;
  const latencyMs = params.messageTimestampMs
    ? Math.max(4, Math.min(2500, Date.now() - params.messageTimestampMs))
    : 12;

  const ctx: MenuRenderContext = {
    prefix: p,
    botMode: settings.botMode,
    menuStyle: settings.menuStyle,
    botName,
    ownerName,
    pushName: params.rawMessage?.pushName || undefined,
    latencyMs,
    uptimeSec: Math.floor(process.uptime()),
    appUrl,
  };

  const trimmed = params.text.trim();
  const key = menuKey(params.sessionId, params.chatJid, params.senderJid);

  // Clean expired menu state
  const existingMenu = activeMenus.get(key);
  if (existingMenu && existingMenu.expiresAt <= Date.now()) {
    activeMenus.delete(key);
  }

  // Handle stateful numeric reply after .menu (0 = Main Menu, 1..10 = Category)
  const activeMenu = activeMenus.get(key);
  if (activeMenu && /^(?:[0-9]|10)$/.test(trimmed)) {
    if (!globalFlags.interactiveMenuEnabled) {
      activeMenus.delete(key);
      return { handled: false };
    }
    const choice = Number(trimmed);
    activeMenu.expiresAt = Date.now() + MENU_TTL_MS;
    if (choice === 0) {
      activeMenu.category = 0;
      return { handled: true, reply: renderMainMenu(ctx) };
    }
    if (choice >= 1 && choice <= MENU_CATEGORIES.length) {
      activeMenu.category = choice;
      return { handled: true, reply: renderCategoryMenu(choice, ctx) };
    }
  }

  const { isCommand, command, argsText } = extractCommandTokens(trimmed, p);
  if (!isCommand) return { handled: false };

  // ── 1. Navigation & Menu Commands ──
  if (command === 'menu' || command === 'help' || command === 'listmenu') {
    if (!globalFlags.interactiveMenuEnabled) {
      return { handled: true, reply: '🔴 Interactive menu is currently disabled by administrator.' };
    }
    const argLower = argsText.toLowerCase();
    if (argLower === 'all' || argLower === 'full') {
      return { handled: true, reply: renderAllMenu(ctx) };
    }
    if (/^(?:[1-9]|10)$/.test(argLower)) {
      const cat = Number(argLower);
      activeMenus.set(key, { category: cat, expiresAt: Date.now() + MENU_TTL_MS });
      return { handled: true, reply: renderCategoryMenu(cat, ctx) };
    }
    const matchedCat = MENU_CATEGORIES.find(
      (c) => c.title.toLowerCase() === argLower || c.aliases.includes(`${argLower}menu`) || c.aliases.includes(argLower)
    );
    if (matchedCat) {
      activeMenus.set(key, { category: matchedCat.id, expiresAt: Date.now() + MENU_TTL_MS });
      return { handled: true, reply: renderCategoryMenu(matchedCat.id, ctx) };
    }
    activeMenus.set(key, { category: 0, expiresAt: Date.now() + MENU_TTL_MS });
    return { handled: true, reply: renderMainMenu(ctx) };
  }

  if (command === 'allmenu' || command === 'fullmenu') {
    if (!globalFlags.interactiveMenuEnabled) {
      return { handled: true, reply: '🔴 Interactive menu is currently disabled by administrator.' };
    }
    return { handled: true, reply: renderAllMenu(ctx) };
  }

  const subCat = MENU_CATEGORIES.find((c) => c.aliases.includes(command));
  if (subCat) {
    if (!globalFlags.interactiveMenuEnabled) {
      return { handled: true, reply: '🔴 Interactive menu is currently disabled by administrator.' };
    }
    activeMenus.set(key, { category: subCat.id, expiresAt: Date.now() + MENU_TTL_MS });
    return { handled: true, reply: renderCategoryMenu(subCat.id, ctx) };
  }

  // ── 2. General / Diagnostics / WhatsApp Native Tools ──
  if (command === 'ping') {
    const start = Date.now();
    const uptime = formatBotUptime(ctx.uptimeSec);
    const speed = Math.max(latencyMs, Date.now() - start + 4);
    return {
      handled: true,
      reply: formatBoxCard({
        botName,
        title: 'PING',
        rows: [
          ['Speed', `${speed} ms`],
          ['Mode', ctx.botMode === 'private' ? '🔒 Private' : '🌍 Public'],
          ['Uptime', uptime],
          ['Owner', ownerName],
        ],
      }),
    };
  }

  if (command === 'alive' || command === 'uptime' || command === 'botinfo') {
    return {
      handled: true,
      reply: formatBoxCard({
        botName,
        title: command === 'uptime' ? 'UPTIME' : 'BOTINFO',
        rows: [
          ['Status', '🟢 Online & Active'],
          ['Version', `v${WORKER_VERSION}`],
          ['Mode', ctx.botMode === 'private' ? '🔒 Private' : '🌍 Public'],
          ['Menustyle', String(ctx.menuStyle)],
          ['Uptime', formatBotUptime(ctx.uptimeSec)],
          ['Commands', String(TOTAL_REAL_COMMANDS)],
          ['Owner', ownerName],
        ],
        appUrl,
      }),
    };
  }

  if (command === 'owner') {
    return {
      handled: true,
      reply: formatBoxCard({
        botName,
        title: 'OWNER',
        rows: [
          ['Owner', ownerName],
          ['Bot', botName],
          ['Mode', ctx.botMode === 'private' ? '🔒 Private' : '🌍 Public'],
          ['Dashboard', appUrl],
        ],
        appUrl,
      }),
    };
  }

  if (command === 'jid' || command === 'getjid') {
    const target = resolveTargetFromMessage(params.rawMessage, argsText);
    return {
      handled: true,
      reply: formatBoxCard({
        botName,
        title: 'JID',
        rows: [
          ['Chat JID', `\`${params.chatJid}\``],
          ['Your JID', `\`${params.senderJid}\``],
          ...(target ? ([['Target JID', `\`${target}\``]] as Array<[string, string]>) : []),
        ],
      }),
    };
  }

  if (command === 'lid') {
    const target = resolveTargetFromMessage(params.rawMessage, argsText) || params.senderJid;
    const ownLid = params.sock.user?.lid || 'Unavailable';
    return {
      handled: true,
      reply: formatBoxCard({
        botName,
        title: 'LID',
        rows: [
          ['Sender / Target', `\`${target}\``],
          ['Bot LID', `\`${ownLid}\``],
        ],
      }),
    };
  }

  if (command === 'checkwa') {
    const reply = await checkWhatsAppNumberStatus({
      sock: params.sock,
      phoneInput: argsText,
      prefix: p,
    });
    return { handled: true, reply };
  }

  if (command === 'wame') {
    const rawDigits = (argsText || params.senderJid.split('@')[0]).replace(/\D/g, '');
    const intl = rawDigits.startsWith('0') && rawDigits.length <= 10 ? `254${rawDigits.slice(1)}` : rawDigits;
    if (intl.length < 8) {
      return { handled: true, reply: `Usage: *${p}wame 254712345678*` };
    }
    return {
      handled: true,
      reply: `🔗 *Direct WhatsApp Link:*\nhttps://wa.me/${intl}`,
    };
  }

  if (command === 'getpp') {
    const target = resolveTargetFromMessage(params.rawMessage, argsText) || params.chatJid;
    const res = await fetchAndSendProfilePic({
      sock: params.sock,
      chatJid: params.chatJid,
      targetJid: target,
      rawMessage: params.rawMessage,
      onBotSent: params.onBotSent,
    });
    return { handled: true, reply: res.ok ? undefined : res.error };
  }

  if (command === 'pinmsg' || command === 'unpinmsg') {
    const quotedKey = resolveQuotedKey(params.rawMessage, params.chatJid);
    if (!quotedKey?.id) {
      return { handled: true, reply: `Reply to a message with *${p}${command}* to ${command === 'pinmsg' ? 'pin' : 'unpin'} it.` };
    }
    try {
      await params.sock.sendMessage(params.chatJid, {
        pin: quotedKey,
        type: command === 'pinmsg' ? proto.PinInChat.Type.PIN_FOR_ALL : proto.PinInChat.Type.UNPIN_FOR_ALL,
        time: 86400,
      });
      return {
        handled: true,
        reply: command === 'pinmsg' ? '📌 Message pinned in chat (24h).' : '📌 Message unpinned.',
      };
    } catch {
      return { handled: true, reply: 'Could not pin/unpin that message (check group admin permissions).' };
    }
  }

  // ── 3. Owner Configuration & Control Commands ──
  if (command === 'mode' || command === 'botmode') {
    if (!params.isOwner) {
      return { handled: true, reply: '🔴 Restricted: only the bot owner can switch bot mode.' };
    }
    const modeArg = argsText.toLowerCase();
    if (modeArg !== 'public' && modeArg !== 'private') {
      return {
        handled: true,
        reply: formatBoxCard({
          botName,
          title: 'BOTMODE',
          rows: [
            ['Current Mode', settings.botMode === 'private' ? '🔒 Private' : '🌍 Public'],
            ['Usage', `${p}mode public  |  ${p}mode private`],
          ],
          appUrl,
        }),
      };
    }
    await updateUserBotSettings(pool, params.userId, { botMode: modeArg });
    return {
      handled: true,
      reply: formatBoxCard({
        botName,
        title: 'BOTMODE',
        rows: [
          ['Bot Mode', `Set to ${modeArg === 'private' ? '🔒 Private' : '🌍 Public'}`],
          ['Access', modeArg === 'private' ? 'Owner commands only' : 'Everyone can use public tools'],
          ['Owner', ownerName],
        ],
        appUrl,
      }),
    };
  }

  if (command === 'setmenu' || command === 'setmenustyle' || command === 'menustyle') {
    if (!params.isOwner) {
      return { handled: true, reply: '🔴 Restricted: only the bot owner can change the menu style.' };
    }
    const num = Number(argsText.trim());
    if (num !== 1 && num !== 2 && num !== 3) {
      return {
        handled: true,
        reply: `🟢 Current menu style: *${settings.menuStyle}*.\nUsage: *${p}setmenu 1* (compact), *${p}setmenu 2* (boxed), or *${p}setmenu 3* (Tugi-Responder).`,
      };
    }
    await updateUserBotSettings(pool, params.userId, { menuStyle: num });
    return {
      handled: true,
      reply: formatBoxCard({
        botName,
        title: 'MENUSTYLE',
        rows: [
          ['Style', String(num)],
          ['Layout', num === 3 ? 'Cyber HUD' : num === 2 ? 'Stylized Boxed' : 'Compact Clean'],
        ],
        appUrl,
      }),
    };
  }

  if (command === 'setprefix') {
    if (!params.isOwner) {
      return { handled: true, reply: 'Only the bot owner can change the command prefix.' };
    }
    const val = argsText.trim();
    const upd = await updateUserBotSettings(pool, params.userId, { commandPrefix: val });
    if (!upd.ok) return { handled: true, reply: `❌ ${upd.error}` };
    return {
      handled: true,
      reply: formatBoxCard({
        botName,
        title: 'PREFIX',
        rows: [
          ['Command Prefix', `[ ${upd.settings.commandPrefix} ]`],
          ['Example', `${upd.settings.commandPrefix}menu`],
        ],
      }),
    };
  }

  if (command === 'setbotname') {
    if (!params.isOwner) {
      return { handled: true, reply: 'Only the bot owner can rename the bot.' };
    }
    const nextName = sanitizeShortText(argsText, 40);
    if (!nextName) return { handled: true, reply: `Usage: *${p}setbotname Ultimate Bot*` };
    await pool
      .query(
        `UPDATE bot_personalities SET bot_name = $1, updated_at = NOW() WHERE user_id = $2`,
        [nextName, params.userId]
      )
      .catch(() => {});
    return {
      handled: true,
      reply: formatBoxCard({
        botName: nextName,
        title: 'BOTNAME',
        rows: [
          ['Bot Name', nextName],
          ['Preview', `\`${smallCapsBrand(nextName)}\``],
        ],
      }),
    };
  }

  if (command === 'setownername') {
    if (!params.isOwner) {
      return { handled: true, reply: 'Only the bot owner can set the Owner name.' };
    }
    const nextOwner = sanitizeShortText(argsText, 50);
    if (!nextOwner) return { handled: true, reply: `Usage: *${p}setownername khamic inc*` };
    await updateUserBotSettings(pool, params.userId, { ownerName: nextOwner });
    return {
      handled: true,
      reply: formatBoxCard({
        botName,
        title: 'OWNERNAME',
        rows: [['Owner Name', nextOwner]],
      }),
    };
  }

  if (command === 'alwaysonline') {
    if (!params.isOwner) {
      return { handled: true, reply: 'Only the bot owner can toggle online presence.' };
    }
    const mode = argsText.trim().toLowerCase();
    if (mode !== 'on' && mode !== 'off') {
      return { handled: true, reply: `Usage: *${p}alwaysonline on* or *${p}alwaysonline off*` };
    }
    await params.sock.sendPresenceUpdate(mode === 'on' ? 'available' : 'unavailable').catch(() => {});
    return {
      handled: true,
      reply: formatBoxCard({
        botName,
        title: 'PRESENCE',
        rows: [['Presence State', mode === 'on' ? '🟢 Available (Online)' : '⚪ Unavailable']],
      }),
    };
  }

  if (command === 'block' || command === 'unblock') {
    if (!params.isOwner) {
      return { handled: true, reply: 'Only the bot owner can block or unblock contacts.' };
    }
    const target = resolveTargetFromMessage(params.rawMessage, argsText);
    if (!target) {
      return { handled: true, reply: `Reply to a contact, tag them, or pass a number: *${p}${command} 2547...*` };
    }
    try {
      await params.sock.updateBlockStatus(target, command === 'block' ? 'block' : 'unblock');
      return {
        handled: true,
        reply: command === 'block' ? `🚫 Blocked *${target.split('@')[0]}*.` : `✅ Unblocked *${target.split('@')[0]}*.`,
      };
    } catch {
      return { handled: true, reply: `Could not ${command} that contact right now.` };
    }
  }

  if (command === 'del' || command === 'delete') {
    if (!params.isOwner) {
      return { handled: true, reply: 'Only the bot owner can delete messages with this command.' };
    }
    const quotedKey = resolveQuotedKey(params.rawMessage, params.chatJid);
    if (!quotedKey?.id) {
      return { handled: true, reply: `Reply to the message you want to delete and send *${p}del*.` };
    }
    try {
      await params.sock.sendMessage(params.chatJid, { delete: quotedKey });
      return { handled: true };
    } catch {
      return { handled: true, reply: 'Could not delete that message (ensure bot is admin for others’ messages in groups).' };
    }
  }

  if (command === 'forward') {
    if (!params.isOwner) {
      return { handled: true, reply: 'Only the bot owner can forward messages.' };
    }
    const quotedText =
      params.rawMessage.message?.extendedTextMessage?.contextInfo?.quotedMessage?.conversation ||
      params.rawMessage.message?.extendedTextMessage?.contextInfo?.quotedMessage?.extendedTextMessage?.text ||
      params.rawMessage.message?.extendedTextMessage?.contextInfo?.quotedMessage?.imageMessage?.caption ||
      '';
    const targetPhone = argsText.trim();
    if (!quotedText || !targetPhone) {
      return { handled: true, reply: `Reply to a message with *${p}forward 254712345678*` };
    }
    try {
      const target = await resolveOutboundTarget(pool, params.userId, targetPhone, params.sock);
      const sent = await params.sock.sendMessage(target.targetJid, { text: quotedText });
      params.onBotSent?.(sent);
      return { handled: true, reply: `📤 Forwarded message to *${target.targetJid.split('@')[0]}*.` };
    } catch {
      return { handled: true, reply: 'Could not resolve destination number to forward.' };
    }
  }

  if (command === 'pair') {
    if (!params.isOwner) {
      return { handled: true, reply: '🔴 Restricted: only the bot owner can link a WhatsApp session.' };
    }
    const cleanPhone = argsText.replace(/[^\d+]/g, '');
    if (cleanPhone.replace(/\D/g, '').length < 8) {
      return {
        handled: true,
        reply: formatBoxCard({
          botName,
          title: 'PAIR',
          rows: [
            ['Usage', `${p}pair 254712345678`],
            ['Note', 'Enter country code + phone digits'],
          ],
          appUrl,
        }),
      };
    }
    if (!params.onPairPhone) {
      return { handled: true, reply: `🔴 WhatsApp pairing is available in the web dashboard: ${appUrl}` };
    }
    const pairResult = await params.onPairPhone(cleanPhone);
    if (!pairResult.ok) {
      return {
        handled: true,
        reply: formatBoxCard({
          botName,
          title: 'PAIR',
          rows: [
            ['Status', '🔴 Could Not Generate Code'],
            ['Reason', pairResult.error || 'Pairing unavailable right now'],
          ],
          appUrl,
        }),
      };
    }
    return {
      handled: true,
      reply: formatBoxCard({
        botName,
        title: 'PAIR',
        rows: [
          ['Status', '🟢 Pairing Code Ready'],
          ['Target', `+${pairResult.phone || cleanPhone.replace(/\D/g, '')}`],
          ...(pairResult.targetName ? ([['Account', pairResult.targetName]] as Array<[string, string]>) : []),
          ['Code', `\`${pairResult.code}\``],
          ['Steps', 'WhatsApp → Linked Devices → Link with phone number'],
        ],
        appUrl,
      }),
    };
  }

  if (command === 'status' || command === 'savestatus' || command === 'autostatusview' || command === 'autoview' || command === 'autoreact') {
    if (!globalFlags.statusViewerEnabled) {
      return { handled: true, reply: 'Status Viewer is currently disabled by administrator.' };
    }
    if (!settings.statusViewerEnabled) {
      return { handled: true, reply: `Status Viewer is disabled. Enable it with *${p}set status on* (owner).` };
    }
    if (!params.isOwner) {
      return { handled: true, reply: 'Status Viewer is private to the bot owner.' };
    }
    if (command === 'autoview') {
      const mode = argsText.trim().toLowerCase();
      if (mode !== 'on' && mode !== 'off') {
        return { handled: true, reply: `Usage: *${p}autoview on* or *${p}autoview off*` };
      }
      await saveStatusPreferences(pool, params.userId, { autoViewStatus: mode === 'on', ...(mode === 'on' ? { enabled: true } : {}) });
      return { handled: true, reply: `✅ Status Auto-View turned *${mode.toUpperCase()}*.` };
    }
    if (command === 'autoreact') {
      const mode = argsText.trim().toLowerCase();
      if (mode === 'on' || mode === 'off') {
        await saveStatusPreferences(pool, params.userId, { autoReactStatus: mode === 'on', ...(mode === 'on' ? { enabled: true } : {}) });
        return { handled: true, reply: `✅ Status Auto Emoji Reactions turned *${mode.toUpperCase()}*.` };
      }
      if (argsText.trim()) {
        const saved = await saveStatusPreferences(pool, params.userId, {
          autoReactStatus: true,
          enabled: true,
          statusReactionEmojis: argsText.trim(),
        });
        if (!saved.ok) return { handled: true, reply: `❌ ${saved.error}` };
        return { handled: true, reply: `✅ Status Auto-React ON with emojis: ${saved.preferences.statusReactionEmojis.join(' ')}` };
      }
      return { handled: true, reply: `Usage: *${p}autoreact on|off* or *${p}autoreact ❤️ 🔥 😍*` };
    }

    const mappedArgs =
      command === 'savestatus'
        ? argsText.trim()
          ? `dl ${argsText.trim()}`
          : 'dl 1'
        : command === 'autostatusview'
          ? `downloads ${argsText.trim() || 'on'}`
          : argsText;
    const reply = await handleStatusCommand(pool, {
      sock: params.sock,
      userId: params.userId,
      sessionId: params.sessionId,
      argsText: mappedArgs,
      prefix: p,
    });
    return { handled: true, reply };
  }

  if (command === 'vv' || command === 'viewonce') {
    if (!globalFlags.viewOnceSaverEnabled) {
      return { handled: true, reply: 'View-Once Saver is currently disabled by administrator.' };
    }
    if (!params.isOwner) {
      return { handled: true, reply: 'View-Once Saver is private to the bot owner.' };
    }
    const cleanArgs = argsText.trim();
    const [subRaw, ...restParts] = cleanArgs.split(/\s+/).filter(Boolean);
    const sub = (subRaw || '').toLowerCase();
    const rest = restParts.join(' ').trim();

    if (sub === 'on' || sub === 'off') {
      await updateUserBotSettings(pool, params.userId, { viewOnceEnabled: sub === 'on' });
      return { handled: true, reply: `✅ View-Once Saver turned *${sub.toUpperCase()}*.` };
    }
    if (sub === 'autosave') {
      if (rest.toLowerCase() !== 'on' && rest.toLowerCase() !== 'off') {
        return { handled: true, reply: `Usage: *${p}vv autosave on* or *${p}vv autosave off*` };
      }
      await updateUserBotSettings(pool, params.userId, { viewOnceAutoSave: rest.toLowerCase() === 'on' });
      return { handled: true, reply: `✅ View-Once Auto-Save to owner chat turned *${rest.toUpperCase()}*.` };
    }
    if (sub === 'list') {
      const { items, total } = await listViewOnceItems(pool, { userId: params.userId, limit: 12, includeMedia: false });
      if (items.length === 0) {
        return { handled: true, reply: `No view-once media captured yet. Send *${p}vv on* or reply *${p}vv* to any view-once message.` };
      }
      const lines = items.map((it, idx) => {
        const agoMin = Math.max(1, Math.floor((Date.now() - Date.parse(it.capturedAt)) / 60_000));
        const when = agoMin < 60 ? `${agoMin}m ago` : `${Math.floor(agoMin / 60)}h ago`;
        return `${idx + 1}. *${it.senderName || it.senderJid}* [${it.mediaType.toUpperCase()}] (${when})${it.caption ? ` — "${it.caption.slice(0, 40)}"` : ''}`;
      });
      return {
        handled: true,
        reply: `*View-Once Vault (${total} saved)*\n${lines.join('\n')}\n\nSend *${p}vv save 1* to receive it in WhatsApp.`,
      };
    }
    if (sub === 'save') {
      const idx = Number(rest);
      const { items } = await listViewOnceItems(pool, { userId: params.userId, limit: 20, includeMedia: false });
      const target =
        Number.isInteger(idx) && idx >= 1 && idx <= items.length
          ? items[idx - 1]
          : items.find((x) => x.id === rest);
      if (!target) {
        return { handled: true, reply: `Item not found. Run *${p}vv list* and send *${p}vv save 1*.` };
      }
      const out = await saveViewOnceItemToOwner(pool, {
        sock: params.sock,
        userId: params.userId,
        itemId: target.id,
        onBotSent: params.onBotSent,
      });
      return {
        handled: true,
        reply: out.ok
          ? `✅ Sent view-once ${target.mediaType} from *${target.senderName || target.senderJid}* to your chat.`
          : `❌ ${out.error || 'Could not save view-once item.'}`,
      };
    }

    const ctx = params.rawMessage.message?.extendedTextMessage?.contextInfo;
    if (ctx?.quotedMessage) {
      const quotedMsg: WAMessage = {
        key: {
          remoteJid: params.chatJid,
          id: ctx.stanzaId || '',
          fromMe: false,
          participant: ctx.participant || undefined,
        },
        message: ctx.quotedMessage,
      };
      const vo = unwrapViewOnceInner(quotedMsg);
      if (vo.mediaType) {
        try {
          const vvLogger = pino({ level: resolveLogLevel() }).child({ userId: params.userId }, { level: 'fatal' });
          const buf = await downloadMediaMessage(
            vo.normalizedForDownload,
            'buffer',
            {},
            { logger: vvLogger, reuploadRequest: params.sock.updateMediaMessage }
          );
          if (buf && buf.length > 0) {
            const targetJid = sub === 'here' ? params.chatJid : getOwnerSelfJidForSock(params.sock) || params.chatJid;
            const ok = await sendMediaBufferToChat({
              sock: params.sock,
              targetJid,
              mediaType: vo.mediaType,
              buffer: buf,
              mimetype: vo.mimetype,
              caption: `👁️‍🗨️ *View-Once Unwrapped*${vo.caption ? `\n${vo.caption}` : ''}`,
              onBotSent: params.onBotSent,
            });
            if (ok) {
              return { handled: true, reply: targetJid === params.chatJid ? undefined : '✅ View-once media sent to your private chat.' };
            }
          }
        } catch {
          // fall through to DB lookup by stanzaId
        }
      }
      if (ctx.stanzaId) {
        const dbMatch = await pool
          .query<{ id: string }>(
            `SELECT id::text AS id FROM whatsapp_view_once_items WHERE user_id = $1 AND wa_message_id = $2 LIMIT 1`,
            [params.userId, ctx.stanzaId]
          )
          .catch(() => ({ rows: [] as Array<{ id: string }> }));
        if (dbMatch.rows[0]?.id) {
          const out = await saveViewOnceItemToOwner(pool, {
            sock: params.sock,
            userId: params.userId,
            itemId: dbMatch.rows[0].id,
            targetJid: sub === 'here' ? params.chatJid : undefined,
            onBotSent: params.onBotSent,
          });
          if (out.ok) {
            return { handled: true, reply: sub === 'here' ? undefined : '✅ Saved view-once media sent to your private chat.' };
          }
        }
      }
      return { handled: true, reply: 'Could not extract view-once media from that replied message (check *.vv list* if already saved).' };
    }

    const { total } = await listViewOnceItems(pool, { userId: params.userId, limit: 1, includeMedia: false });
    return {
      handled: true,
      reply: formatBoxCard({
        botName,
        title: 'VIEW-ONCE VAULT',
        rows: [
          ['Status', settings.viewOnceEnabled ? '👁️‍🗨️ ON' : '⚪ OFF'],
          ['Auto-Save', settings.viewOnceAutoSave ? 'ON (to your chat)' : 'Vault Only'],
          ['Captured', `${total} item(s)`],
          ['Commands', `${p}vv on|off · ${p}vv list · ${p}vv save 1 · reply ${p}vv`],
        ],
        appUrl,
      }),
    };
  }

  if (command === 'settings' || command === 'getsettings') {
    if (!params.isOwner) {
      return { handled: true, reply: 'Only the bot owner can inspect or change Bot Settings.' };
    }
    return {
      handled: true,
      reply: formatBoxCard({
        botName,
        title: 'SETTINGS',
        rows: [
          ['Prefix', `[ ${settings.commandPrefix} ]`],
          ['Mode', settings.botMode === 'private' ? '🔒 Private' : '🌍 Public'],
          ['Menustyle', String(settings.menuStyle)],
          ['Owner', ownerName],
          ['AI Replies', settings.aiEnabled ? 'ON' : 'OFF'],
          ['Style / Lang', `${settings.responseStyle} · ${settings.language}`],
          ['Persona', `${settings.personaVibe} (${settings.personaGender}) · Flirt: ${settings.flirtLevel}`],
          ['Memory', settings.memoryEnabled ? 'ON' : 'OFF'],
          ['Status Viewer', settings.statusViewerEnabled ? 'ON' : 'OFF'],
          ['View-Once', settings.viewOnceEnabled ? (settings.viewOnceAutoSave ? 'ON (Auto-Save)' : 'ON') : 'OFF'],
          ['Anti-Delete', settings.antiDeleteEnabled ? 'ON' : 'OFF'],
          ['Group Guards', `Welcome ${settings.welcomeEnabled ? 'ON' : 'OFF'} · AntiLink ${settings.antiLinkEnabled ? 'ON' : 'OFF'} · AntiSpam ${settings.antiSpamEnabled ? 'ON' : 'OFF'}`],
        ],
        appUrl,
      }),
    };
  }

  if (command === 'antidelete') {
    if (!params.isOwner) {
      return { handled: true, reply: 'Only the bot owner can change Anti-Delete settings.' };
    }
    const mode = argsText.toLowerCase();
    if (mode !== 'on' && mode !== 'off') {
      return {
        handled: true,
        reply: formatBoxCard({
          botName,
          title: 'ANTIDELETE',
          rows: [
            ['Current', settings.antiDeleteEnabled ? '🛡️ ON' : '⚪ OFF'],
            ['Usage', `${p}antidelete on  |  ${p}antidelete off`],
          ],
        }),
      };
    }
    await updateUserBotSettings(pool, params.userId, { antiDeleteEnabled: mode === 'on' });
    return {
      handled: true,
      reply: formatBoxCard({
        botName,
        title: 'ANTIDELETE',
        rows: [
          ['Status', mode === 'on' ? '🛡️ Turned ON' : '⚪ Turned OFF'],
          ['Scope', 'Deleted text & media recovery to owner chat'],
        ],
      }),
    };
  }

  if (command === 'set' || command === 'ai') {
    if (!params.isOwner) {
      return { handled: true, reply: 'Only the bot owner can modify bot settings.' };
    }
    if (command === 'ai') {
      const mode = argsText.toLowerCase();
      if (mode !== 'on' && mode !== 'off') {
        return { handled: true, reply: `Usage: *${p}ai on* or *${p}ai off*` };
      }
      await updateUserBotSettings(pool, params.userId, { aiEnabled: mode === 'on', autoReplyEnabled: mode === 'on' });
      return { handled: true, reply: `✅ AI Assistant turned *${mode.toUpperCase()}*.` };
    }

    const [fieldRaw, ...valParts] = argsText.split(/\s+/);
    const field = (fieldRaw || '').toLowerCase();
    const val = valParts.join(' ').trim();
    if (!field || !val) {
      return {
        handled: true,
        reply: `Usage: *${p}set <prefix|mode|menustyle|ownername|model|style|flirt|lang|memory|status|viewonce|antidelete> <value>*`,
      };
    }

    let patch: Record<string, unknown> | null = null;
    if (field === 'prefix') patch = { commandPrefix: val };
    else if (field === 'mode' || field === 'botmode') patch = { botMode: val.toLowerCase() };
    else if (field === 'menustyle' || field === 'menu') patch = { menuStyle: Number(val) };
    else if (field === 'ownername' || field === 'owner') patch = { ownerName: val };
    else if (field === 'model' || field === 'aimodel') patch = { aiModel: val.toLowerCase() === 'auto' ? null : val };
    else if (field === 'autoreply') patch = { autoReplyEnabled: val.toLowerCase() === 'on' };
    else if (field === 'style') patch = { responseStyle: val.toLowerCase() };
    else if (field === 'flirt') patch = { flirtLevel: val.toLowerCase() };
    else if (field === 'lang' || field === 'language') patch = { language: val };
    else if (field === 'memory') patch = { memoryEnabled: val.toLowerCase() === 'on' };
    else if (field === 'status') patch = { statusViewerEnabled: val.toLowerCase() === 'on' };
    else if (field === 'viewonce' || field === 'vv') patch = { viewOnceEnabled: val.toLowerCase() === 'on' };
    else if (field === 'viewonceautosave') patch = { viewOnceAutoSave: val.toLowerCase() === 'on' };
    else if (field === 'groups') patch = { groupManagementEnabled: val.toLowerCase() === 'on' };
    else if (field === 'antidelete') patch = { antiDeleteEnabled: val.toLowerCase() === 'on' };

    if (!patch) {
      return { handled: true, reply: `Unsupported setting "${field}". Run *${p}ownermenu* for valid options.` };
    }
    const upd = await updateUserBotSettings(pool, params.userId, patch);
    if (!upd.ok) return { handled: true, reply: `❌ ${upd.error}` };
    return { handled: true, reply: `✅ Updated *${field}* to *${val}*.` };
  }

  if (command === 'contacts') {
    if (!params.isOwner) {
      return { handled: true, reply: 'Contacts directory is restricted to the bot owner.' };
    }
    if (argsText.toLowerCase() === 'sync') {
      const synced = await syncGroupDirectory(pool, {
        userId: params.userId,
        sessionId: params.sessionId,
        sock: params.sock,
      });
      return {
        handled: true,
        reply: `✅ Synchronized ${synced.groups} group(s), ${synced.contactsSynced} contact record(s), and ${synced.mappedPairs} LID→phone mapping(s).`,
      };
    }
    const res = await listUserContacts(pool, {
      userId: params.userId,
      search: argsText || undefined,
      limit: 12,
    });
    if (res.contacts.length === 0) {
      return {
        handled: true,
        reply: `No matching synced contacts found. Try *${p}contacts sync* to pull group participants.`,
      };
    }
    const lines = res.contacts.map((c, idx) => {
      const disp = formatIdentityDisplay({
        displayName: c.displayName || c.notifyName || c.verifiedName,
        phoneNumber: c.phoneNumber,
        canonicalJid: c.primaryJid,
        lidJid: c.lidJid,
      });
      return `${idx + 1}. ${disp} [${c.resolutionStatus}]`;
    });
    return {
      handled: true,
      reply: `*Contacts (${res.total} total, ${res.unresolvedLidCount} unresolved LID)*\n${lines.join('\n')}`,
    };
  }

  // ── 4. Utilities & Tools ──
  if (command === 'calc') {
    if (!globalFlags.utilitiesEnabled) return { handled: true, reply: 'Utilities are currently disabled by administrator.' };
    if (!settings.utilitiesEnabled) return { handled: true, reply: 'Utilities are disabled in Bot Settings.' };
    const out = evaluateMathExpression(argsText);
    return { handled: true, reply: out.ok ? `🧮 Result: *${out.value}*` : `❌ ${out.error}` };
  }

  if (command === 'weather') {
    if (!globalFlags.utilitiesEnabled) return { handled: true, reply: 'Utilities are currently disabled by administrator.' };
    if (!settings.utilitiesEnabled) return { handled: true, reply: 'Utilities are disabled in Bot Settings.' };
    const report = await fetchWeatherReport(argsText);
    return { handled: true, reply: report };
  }

  if (command === 'tr' || command === 'translate') {
    if (!globalFlags.utilitiesEnabled) return { handled: true, reply: 'Utilities are currently disabled by administrator.' };
    if (!settings.utilitiesEnabled) return { handled: true, reply: 'Utilities are disabled in Bot Settings.' };
    const [lang, ...txt] = argsText.split(/\s+/);
    const out = await translateText(pool, lang || '', txt.join(' '));
    return { handled: true, reply: out };
  }

  if (command === 'qr') {
    if (!globalFlags.utilitiesEnabled) return { handled: true, reply: 'Utilities are currently disabled by administrator.' };
    if (!settings.utilitiesEnabled) return { handled: true, reply: 'Utilities are disabled in Bot Settings.' };
    const res = await generateQrImageReply({
      sock: params.sock,
      chatJid: params.chatJid,
      text: argsText,
      rawMessage: params.rawMessage,
      prefix: p,
      onBotSent: params.onBotSent,
    });
    return { handled: true, reply: res.ok ? undefined : res.error };
  }

  if (command === 'poll') {
    const res = await sendNativeWhatsAppPoll({
      sock: params.sock,
      chatJid: params.chatJid,
      argsText,
      prefix: p,
      onBotSent: params.onBotSent,
    });
    return { handled: true, reply: res.ok ? undefined : res.error };
  }

  if (command === 'fancy') {
    return { handled: true, reply: formatFancyTextReply(argsText, p) };
  }

  if (command === 'define') {
    if (!globalFlags.utilitiesEnabled) return { handled: true, reply: 'Utilities are currently disabled by administrator.' };
    if (!settings.utilitiesEnabled) return { handled: true, reply: 'Utilities are disabled in Bot Settings.' };
    return { handled: true, reply: await lookupDictionaryWord(argsText, p) };
  }

  if (command === 'time') {
    return { handled: true, reply: formatWorldTimeReport(argsText) };
  }

  if (command === 'sticker') {
    if (!globalFlags.mediaToolsEnabled) return { handled: true, reply: 'Media Tools are currently disabled by administrator.' };
    if (!settings.mediaToolsEnabled) return { handled: true, reply: 'Media Tools are disabled in Bot Settings.' };
    const res = await createStickerReply({
      sock: params.sock,
      sessionId: params.sessionId,
      remoteJid: params.chatJid,
      rawMessage: params.rawMessage,
    });
    return { handled: true, reply: res.ok ? undefined : res.error };
  }

  // ── 5. Scheduling & Reminders ──
  if (command === 'remind') {
    if (!globalFlags.schedulingEnabled || !settings.schedulingEnabled) {
      return { handled: true, reply: 'Scheduling & reminders are currently disabled.' };
    }
    const parsed = parseReminderCommand(`${p}remind ${argsText}`.trim(), p);
    if (!parsed.matched) {
      return { handled: true, reply: `Usage: *${p}remind 20m check the oven* or *${p}remind at 18:30 call Sam*` };
    }
    if (!parsed.ok) return { handled: true, reply: parsed.error };
    await createReminder(pool, {
      userId: params.userId,
      sessionId: params.sessionId,
      remoteJid: params.chatJid,
      reminderText: parsed.reminderText,
      triggerAt: parsed.triggerAt,
    });
    return {
      handled: true,
      reply: `⏰ Reminder set for *${parsed.humanWhen}* (${parsed.triggerAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} UTC): "${parsed.reminderText}"`,
    };
  }

  if (command === 'schedule' || command === 'schedules') {
    const reply = await handleScheduleCommand(pool, {
      sock: params.sock,
      userId: params.userId,
      sessionId: params.sessionId,
      remoteJid: params.chatJid,
      argsText: command === 'schedules' ? 'list' : argsText,
      prefix: p,
    });
    return { handled: true, reply };
  }

  // ── 6. Group Administration & Automation ──
  if (
    [
      'group',
      'groupinfo',
      'tagall',
      'hidetag',
      'mute',
      'close',
      'unmute',
      'open',
      'link',
      'grouplink',
      'revoke',
      'revokelink',
      'getgdesc',
      'getgroupdesc',
      'setgname',
      'setgdesc',
      'kick',
      'remove',
      'promote',
      'demote',
      'warn',
      'resetwarn',
      'welcome',
      'goodbye',
      'antilink',
      'antispam',
    ].includes(command)
  ) {
    const reply = await handleGroupCommand(pool, {
      sock: params.sock,
      userId: params.userId,
      sessionId: params.sessionId,
      remoteJid: params.chatJid,
      senderJid: params.senderJid,
      isOwner: params.isOwner,
      rawMessage: params.rawMessage,
      command,
      argsText,
      prefix: p,
      onBotSent: params.onBotSent,
    });
    return { handled: true, reply: reply || undefined };
  }

  // ── 7. Fun & Social Commands ──
  if (
    command === 'joke' ||
    command === 'quote' ||
    command === 'fact' ||
    command === 'truth' ||
    command === 'dare' ||
    command === 'wyr' ||
    command === 'compliment'
  ) {
    return { handled: true, reply: await fetchFunPrompt(command) };
  }

  if (command === 'ship') {
    const fallback = params.rawMessage.pushName || params.senderJid.split('@')[0] || 'You';
    return { handled: true, reply: computeShipCompatibility(argsText, fallback, p) };
  }

  // ── 8. AI Memory & Persona Inspection ──
  if (command === 'memory') {
    if (!globalFlags.memoryAndEmotionEnabled) {
      return { handled: true, reply: '🔴 Contact memory & emotion profiling is currently disabled by administrator.' };
    }
    const [prof, isolated] = await Promise.all([
      getContactProfile(pool, params.userId, params.chatJid),
      retrieveRelevantAccountMemories(pool, { userId: params.userId, remoteJid: params.chatJid, query: '', limit: 8 }),
    ]);
    if (!prof && isolated.length === 0) {
      return { handled: true, reply: '🟢 No memory notes stored for this chat yet.' };
    }
    return {
      handled: true,
      reply: [
        '🟢 *Isolated Account Memory*',
        prof ? `• Mood: ${prof.dayMood} (${prof.moodConfidence}%)` : null,
        prof?.emotionalState ? `• Emotional read: ${prof.emotionalState}` : null,
        prof?.likes.length ? `• Likes: ${prof.likes.join(', ')}` : null,
        prof?.facts.length ? `• Notes: ${prof.facts.slice(0, 6).join(' · ')}` : null,
        ...isolated.slice(0, 6).map((m) => `• [${m.category.replace(/_/g, ' ')}] ${m.content}`),
      ]
        .filter(Boolean)
        .join('\n'),
    };
  }

  if (command === 'forget') {
    if (!globalFlags.memoryAndEmotionEnabled) {
      return { handled: true, reply: '🔴 Contact memory & emotion profiling is currently disabled by administrator.' };
    }
    const [, removed] = await Promise.all([
      clearContactMemoryByJid(pool, params.userId, params.chatJid),
      deleteAccountMemories(pool, { userId: params.userId, remoteJid: params.chatJid }),
    ]);
    return {
      handled: true,
      reply: `🟢 Cleared remembered notes for this chat (${removed} isolated memory item(s) deleted).`,
    };
  }

  if (command === 'vibe' || command === 'persona') {
    const bCfg = await getBehaviorConfig(pool);
    const pending = (await listScheduledMessages(pool, { userId: params.userId, status: 'pending', limit: 20 })).length;
    const flirtDisplay = globalFlags.flirtFeatureEnabled ? settings.flirtLevel : 'disabled by admin';
    return {
      handled: true,
      reply: `*Persona & Vibe*\n• Vibe: ${settings.personaVibe || bCfg.personaVibe}\n• Gender: ${settings.personaGender}${settings.personaAge ? ` · Age: ${settings.personaAge}` : ''}\n• Flirt: ${flirtDisplay}\n• Scheduled queue: ${pending}`,
    };
  }

  if (command === 'model' || command === 'setmodel' || command === 'models') {
    await refreshLiveOpenRouterCatalog().catch(() => null);
    const liveModels = getEffectiveOpenRouterPresets();
    const arg = argsText.trim();
    if (!arg) {
      const listLines = liveModels.map(
        (m, idx) => `${idx + 1}. *${m.name}* (${m.speedTag} · ${m.modalities.join('/')})\n   \`${m.model}\``
      );
      return {
        handled: true,
        reply: [
          formatBoxCard({
            botName,
            title: 'FAST AI MODELS (OPENROUTER)',
            rows: [
              ['Text AI', settings.aiModel || 'Auto Free Router (:free failover)'],
              ['Photo/Image AI', settings.aiImageModel || 'Auto Free Vision Pool'],
              ['Voice/Audio AI', settings.aiAudioModel || 'Auto Free Audio Pool'],
              ['Video AI', settings.aiVideoModel || 'Auto Free Video Pool'],
              ['Total Models', String(liveModels.length)],
              ['Switch All/Text', `${p}model <num|slug|auto>`],
              ['By Media', `${p}model img|audio|video <num|slug|auto>`],
            ],
          }),
          '',
          ...listLines,
        ].join('\n'),
      };
    }
    if (!params.isOwner) {
      return { handled: true, reply: 'Only the bot owner can change the active AI model.' };
    }
    const parts = arg.split(/\s+/);
    const maybeMod = parts[0]?.toLowerCase() ?? '';
    let targetModality: 'text' | 'image' | 'audio' | 'video' = 'text';
    let modelToken = arg;
    if (['text', 'img', 'image', 'photo', 'audio', 'voice', 'video'].includes(maybeMod) && parts.length >= 2) {
      if (maybeMod === 'img' || maybeMod === 'image' || maybeMod === 'photo') targetModality = 'image';
      else if (maybeMod === 'audio' || maybeMod === 'voice') targetModality = 'audio';
      else if (maybeMod === 'video') targetModality = 'video';
      else targetModality = 'text';
      modelToken = parts.slice(1).join(' ').trim();
    }

    const lowerArg = modelToken.toLowerCase();
    const fieldName =
      targetModality === 'image'
        ? 'aiImageModel'
        : targetModality === 'audio'
          ? 'aiAudioModel'
          : targetModality === 'video'
            ? 'aiVideoModel'
            : 'aiModel';

    if (lowerArg === 'auto' || lowerArg === 'default' || lowerArg === 'clear' || lowerArg === 'reset') {
      await updateUserBotSettings(pool, params.userId, { [fieldName]: null });
      return {
        handled: true,
        reply: `✅ Switched *${targetModality.toUpperCase()} AI* to *Auto Free Pool* (fastest healthy OpenRouter \`:free\` model for ${targetModality}).`,
      };
    }
    const num = Number(modelToken);
    const matchedPreset =
      Number.isInteger(num) && num >= 1 && num <= liveModels.length
        ? liveModels[num - 1]
        : liveModels.find(
            (m) => m.model.toLowerCase() === lowerArg || m.name.toLowerCase() === lowerArg
          );
    const chosenModel = matchedPreset ? matchedPreset.model : modelToken;
    if (chosenModel.length < 2 || chosenModel.length > 120 || /\s/.test(chosenModel)) {
      return {
        handled: true,
        reply: `Invalid model selection. Run *${p}model* to see numbers 1–${liveModels.length}, or pass *${p}model auto*.`,
      };
    }
    const upd = await updateUserBotSettings(pool, params.userId, { [fieldName]: chosenModel });
    if (!upd.ok) return { handled: true, reply: `❌ ${upd.error}` };
    return {
      handled: true,
      reply: `✅ Active *${targetModality.toUpperCase()} AI* updated to *${matchedPreset ? matchedPreset.name : chosenModel}* (\`${chosenModel}\`). Automatic \`:free\` failover remains active.`,
    };
  }

  return { handled: false };
}
