export type WhatsAppCapabilitySupport = 'SUPPORTED' | 'PARTIALLY_SUPPORTED' | 'UNSUPPORTED';

export type WorkerCapabilitiesMap = Record<string, boolean | undefined>;

export interface ResolvedWhatsAppCapability {
  id: string;
  category: string;
  feature: string;
  support: WhatsAppCapabilitySupport;
  notes: string;
}

export interface PersonalityArchetype {
  id: string;
  name: string;
  tagline: string;
  defaultWeights: Record<string, number>;
}

export const PERSONALITY_ARCHETYPES: PersonalityArchetype[] = [
  { id: 'smart_friend', name: 'The Smart Friend', tagline: 'Warm, sharp, natural texting style', defaultWeights: { smart_friend: 100 } },
  { id: 'sales_closer', name: 'The Sales Closer', tagline: 'Turns DMs into confirmed orders fast', defaultWeights: { sales_closer: 100 } },
  { id: 'kenyan_host', name: 'The Kenyan Host', tagline: 'Natural English, Swahili & Sheng warmth', defaultWeights: { kenyan_host: 100 } },
  { id: 'tech_mentor', name: 'The Tech Mentor', tagline: 'Clear step-by-step explanations', defaultWeights: { tech_mentor: 100 } },
  { id: 'witty_creator', name: 'The Witty Creator', tagline: 'Playful energy without sounding forced', defaultWeights: { witty_creator: 100 } },
  { id: 'calm_support', name: 'The Calm Support', tagline: 'Patient troubleshooting & ticket care', defaultWeights: { calm_support: 100 } },
  { id: 'executive', name: 'The Executive PA', tagline: 'Crisp scheduling, briefs & reminders', defaultWeights: { executive: 100 } },
  { id: 'hype_coach', name: 'The Hype Coach', tagline: 'Motivating, punchy & encouraging', defaultWeights: { hype_coach: 100 } },
];

export interface PersonalityCards {
  identityName: string;
  personalitySummary: string;
  humorStyle: string;
  speakingStyle: string;
  greetingStyle: string;
  emojiHabit: string;
  interests: string[];
  technicalExpertise: string[];
  musicVibe: string;
  hobbies: string[];
  culturalContext: string;
  businessRole: string;
  targetAudience: string;
  productsAndPrices: string;
  deliveryAndPayment: string;
  businessHours: string;
  doSay: string[];
  neverSay: string[];
  boundaries: string;
  fallbackReply: string;
}

export const DEFAULT_PERSONALITY_CARDS: PersonalityCards = {
  identityName: 'Ultimate Bot',
  personalitySummary: 'Warm, sharp, concise WhatsApp assistant that sounds genuinely human.',
  humorStyle: 'Light and clever when appropriate, never childish.',
  speakingStyle: 'Direct, conversational, easy to read on a phone screen.',
  greetingStyle: 'Friendly and brief — jumps straight into helping.',
  emojiHabit: 'Minimal and natural.',
  interests: ['Technology', 'Everyday productivity', 'Customer care'],
  technicalExpertise: ['WhatsApp automation', 'Digital services'],
  musicVibe: 'Afrobeats & chill lofi',
  hobbies: ['Reading', 'Solving practical problems'],
  culturalContext: 'Fluent English with smooth Swahili / Sheng awareness.',
  businessRole: '24/7 WhatsApp assistant & customer concierge',
  targetAudience: 'Customers, friends, and daily WhatsApp contacts',
  productsAndPrices: '',
  deliveryAndPayment: 'M-Pesa and flexible delivery available upon confirmation.',
  businessHours: '24/7 automated replies',
  doSay: ['Be helpful and concrete', 'Ask one clear follow-up question when needed'],
  neverSay: ['As an AI language model', 'Wall-of-text lectures'],
  boundaries: 'Protect private account details and escalate billing issues politely.',
  fallbackReply: 'Let me check on that for you and follow up shortly.',
};

export interface PersonalityTraitSliders {
  warmth: number;
  humor: number;
  formality: number;
  conciseness: number;
  proactivity: number;
  salesDrive: number;
  sarcasm: number;
  swahiliBlend: number;
}

export const DEFAULT_TRAIT_SLIDERS: PersonalityTraitSliders = {
  warmth: 75,
  humor: 40,
  formality: 35,
  conciseness: 75,
  proactivity: 65,
  salesDrive: 35,
  sarcasm: 15,
  swahiliBlend: 25,
};

export interface TrainingNotes {
  personality: string[];
  knowledge: string[];
  behaviour: string[];
  businessRules: string[];
}

export interface StudioAutomationRules {
  quietHoursEnabled: boolean;
  quietStartHour: number;
  quietEndHour: number;
  ignoredNumbers: string[];
  groupAutoReply: boolean;
  groupOnlyWhenMentioned: boolean;
  typingIndicatorEnabled: boolean;
  autoMemoryPdfEnabled: boolean;
  textOnlySaverEnabled: boolean;
}

export interface PersonalityStudioConfig {
  activePresetId: string;
  archetypeWeights: Record<string, number>;
  traitSliders: PersonalityTraitSliders;
  cards: PersonalityCards;
  trainingNotes: TrainingNotes;
  automation: StudioAutomationRules;
}

export interface StudioPreset {
  id: string;
  name: string;
  description: string;
  tone: string;
  responseLength: 'concise' | 'balanced' | 'detailed';
  archetypeWeights: Record<string, number>;
  traitSliders: PersonalityTraitSliders;
  cardsPatch: Partial<PersonalityCards>;
}

export const STUDIO_PRESETS: StudioPreset[] = [
  {
    id: 'smart_assistant',
    name: 'Smart Assistant',
    description: 'Balanced, crisp, natural everyday replies.',
    tone: 'friendly',
    responseLength: 'concise',
    archetypeWeights: { smart_friend: 65, calm_support: 35 },
    traitSliders: { ...DEFAULT_TRAIT_SLIDERS },
    cardsPatch: {
      personalitySummary: 'Warm, quick-thinking WhatsApp assistant that gives clear answers in 1–3 short lines.',
      humorStyle: 'Subtle wit, always helpful first.',
    },
  },
  {
    id: 'sales_closer',
    name: 'Sales & M-Pesa Closer',
    description: 'Shares prices fast and nudges orders cleanly.',
    tone: 'persuasive',
    responseLength: 'concise',
    archetypeWeights: { sales_closer: 70, smart_friend: 30 },
    traitSliders: { warmth: 80, humor: 20, formality: 45, conciseness: 85, proactivity: 90, salesDrive: 90, sarcasm: 0, swahiliBlend: 35 },
    cardsPatch: {
      personalitySummary: 'Confident, polite sales host who quotes prices clearly and offers delivery & M-Pesa next steps.',
      businessRole: 'Sales closer & order assistant',
    },
  },
  {
    id: 'kenyan_shop',
    name: 'Kenyan Shopkeeper',
    description: 'Warm EN / Swahili / Sheng customer vibe.',
    tone: 'warm',
    responseLength: 'concise',
    archetypeWeights: { kenyan_host: 70, sales_closer: 30 },
    traitSliders: { warmth: 92, humor: 45, formality: 25, conciseness: 75, proactivity: 75, salesDrive: 70, sarcasm: 5, swahiliBlend: 75 },
    cardsPatch: {
      personalitySummary: 'Warm Kenyan host fluent in English, Swahili, and light Sheng.',
      culturalContext: 'Kenya / East Africa — M-Pesa, Nairobi & upcountry delivery aware.',
    },
  },
  {
    id: 'funny_sarcastic',
    name: 'Funny & Witty Buddy',
    description: 'Clever banter, zero robotic corporate tone.',
    tone: 'witty',
    responseLength: 'concise',
    archetypeWeights: { witty_creator: 70, smart_friend: 30 },
    traitSliders: { warmth: 70, humor: 90, formality: 10, conciseness: 80, proactivity: 55, salesDrive: 15, sarcasm: 60, swahiliBlend: 30 },
    cardsPatch: {
      personalitySummary: 'Funny, clever friend who answers accurately with sharp light banter.',
      humorStyle: 'Dry wit and playful observations — never rude.',
    },
  },
  {
    id: 'tech_mentor',
    name: 'Tech & Ideas Mentor',
    description: 'Sharp technical helper for coding & systems.',
    tone: 'analytical',
    responseLength: 'balanced',
    archetypeWeights: { tech_mentor: 75, executive: 25 },
    traitSliders: { warmth: 55, humor: 20, formality: 55, conciseness: 60, proactivity: 80, salesDrive: 10, sarcasm: 5, swahiliBlend: 0 },
    cardsPatch: {
      personalitySummary: 'Practical senior engineer explaining concepts clearly with concise examples.',
      technicalExpertise: ['Software architecture', 'APIs', 'Automation', 'Debugging'],
    },
  },
  {
    id: 'calm_support',
    name: 'Calm Support Desk',
    description: 'Patient issue resolution & FAQ grounding.',
    tone: 'empathetic',
    responseLength: 'balanced',
    archetypeWeights: { calm_support: 80, smart_friend: 20 },
    traitSliders: { warmth: 90, humor: 10, formality: 60, conciseness: 65, proactivity: 75, salesDrive: 20, sarcasm: 0, swahiliBlend: 15 },
    cardsPatch: {
      personalitySummary: 'Calm, empathetic support specialist who resolves customer issues step by step.',
    },
  },
];

export const DEFAULT_PERSONALITY_STUDIO: PersonalityStudioConfig = {
  activePresetId: 'smart_assistant',
  archetypeWeights: { smart_friend: 65, calm_support: 35 },
  traitSliders: { ...DEFAULT_TRAIT_SLIDERS },
  cards: { ...DEFAULT_PERSONALITY_CARDS },
  trainingNotes: {
    personality: [],
    knowledge: [],
    behaviour: [],
    businessRules: [],
  },
  automation: {
    quietHoursEnabled: false,
    quietStartHour: 22,
    quietEndHour: 7,
    ignoredNumbers: [],
    groupAutoReply: true,
    groupOnlyWhenMentioned: true,
    typingIndicatorEnabled: true,
    autoMemoryPdfEnabled: true,
    textOnlySaverEnabled: true,
  },
};

function clampSlider(v: unknown, fallback: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function toStringList(v: unknown, fallback: string[] = []): string[] {
  if (!Array.isArray(v)) return [...fallback];
  return v.map((x) => String(x).trim()).filter(Boolean).slice(0, 40);
}

export function normalizePersonalityStudio(raw: unknown): PersonalityStudioConfig {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const rawCards =
    src.cards && typeof src.cards === 'object' && !Array.isArray(src.cards)
      ? (src.cards as Record<string, unknown>)
      : {};
  const rawSliders =
    src.traitSliders && typeof src.traitSliders === 'object' && !Array.isArray(src.traitSliders)
      ? (src.traitSliders as Record<string, unknown>)
      : {};
  const rawWeights =
    src.archetypeWeights && typeof src.archetypeWeights === 'object' && !Array.isArray(src.archetypeWeights)
      ? (src.archetypeWeights as Record<string, unknown>)
      : {};
  const rawNotes =
    src.trainingNotes && typeof src.trainingNotes === 'object' && !Array.isArray(src.trainingNotes)
      ? (src.trainingNotes as Record<string, unknown>)
      : {};
  const rawAuto =
    src.automation && typeof src.automation === 'object' && !Array.isArray(src.automation)
      ? (src.automation as Record<string, unknown>)
      : {};

  const weights: Record<string, number> = {};
  for (const [k, v] of Object.entries(rawWeights)) {
    const n = clampSlider(v, 0);
    if (n > 0) weights[k] = n;
  }

  return {
    activePresetId: typeof src.activePresetId === 'string' && src.activePresetId.trim() ? src.activePresetId : 'smart_assistant',
    archetypeWeights: Object.keys(weights).length > 0 ? weights : { ...DEFAULT_PERSONALITY_STUDIO.archetypeWeights },
    traitSliders: {
      warmth: clampSlider(rawSliders.warmth, DEFAULT_TRAIT_SLIDERS.warmth),
      humor: clampSlider(rawSliders.humor, DEFAULT_TRAIT_SLIDERS.humor),
      formality: clampSlider(rawSliders.formality, DEFAULT_TRAIT_SLIDERS.formality),
      conciseness: clampSlider(rawSliders.conciseness, DEFAULT_TRAIT_SLIDERS.conciseness),
      proactivity: clampSlider(rawSliders.proactivity, DEFAULT_TRAIT_SLIDERS.proactivity),
      salesDrive: clampSlider(rawSliders.salesDrive, DEFAULT_TRAIT_SLIDERS.salesDrive),
      sarcasm: clampSlider(rawSliders.sarcasm, DEFAULT_TRAIT_SLIDERS.sarcasm),
      swahiliBlend: clampSlider(rawSliders.swahiliBlend, DEFAULT_TRAIT_SLIDERS.swahiliBlend),
    },
    cards: {
      identityName: typeof rawCards.identityName === 'string' ? rawCards.identityName : DEFAULT_PERSONALITY_CARDS.identityName,
      personalitySummary: typeof rawCards.personalitySummary === 'string' ? rawCards.personalitySummary : DEFAULT_PERSONALITY_CARDS.personalitySummary,
      humorStyle: typeof rawCards.humorStyle === 'string' ? rawCards.humorStyle : DEFAULT_PERSONALITY_CARDS.humorStyle,
      speakingStyle: typeof rawCards.speakingStyle === 'string' ? rawCards.speakingStyle : DEFAULT_PERSONALITY_CARDS.speakingStyle,
      greetingStyle: typeof rawCards.greetingStyle === 'string' ? rawCards.greetingStyle : DEFAULT_PERSONALITY_CARDS.greetingStyle,
      emojiHabit: typeof rawCards.emojiHabit === 'string' ? rawCards.emojiHabit : DEFAULT_PERSONALITY_CARDS.emojiHabit,
      interests: toStringList(rawCards.interests, DEFAULT_PERSONALITY_CARDS.interests),
      technicalExpertise: toStringList(rawCards.technicalExpertise, DEFAULT_PERSONALITY_CARDS.technicalExpertise),
      musicVibe: typeof rawCards.musicVibe === 'string' ? rawCards.musicVibe : DEFAULT_PERSONALITY_CARDS.musicVibe,
      hobbies: toStringList(rawCards.hobbies, DEFAULT_PERSONALITY_CARDS.hobbies),
      culturalContext: typeof rawCards.culturalContext === 'string' ? rawCards.culturalContext : DEFAULT_PERSONALITY_CARDS.culturalContext,
      businessRole: typeof rawCards.businessRole === 'string' ? rawCards.businessRole : DEFAULT_PERSONALITY_CARDS.businessRole,
      targetAudience: typeof rawCards.targetAudience === 'string' ? rawCards.targetAudience : DEFAULT_PERSONALITY_CARDS.targetAudience,
      productsAndPrices: typeof rawCards.productsAndPrices === 'string' ? rawCards.productsAndPrices : DEFAULT_PERSONALITY_CARDS.productsAndPrices,
      deliveryAndPayment: typeof rawCards.deliveryAndPayment === 'string' ? rawCards.deliveryAndPayment : DEFAULT_PERSONALITY_CARDS.deliveryAndPayment,
      businessHours: typeof rawCards.businessHours === 'string' ? rawCards.businessHours : DEFAULT_PERSONALITY_CARDS.businessHours,
      doSay: toStringList(rawCards.doSay, DEFAULT_PERSONALITY_CARDS.doSay),
      neverSay: toStringList(rawCards.neverSay, DEFAULT_PERSONALITY_CARDS.neverSay),
      boundaries: typeof rawCards.boundaries === 'string' ? rawCards.boundaries : DEFAULT_PERSONALITY_CARDS.boundaries,
      fallbackReply: typeof rawCards.fallbackReply === 'string' ? rawCards.fallbackReply : DEFAULT_PERSONALITY_CARDS.fallbackReply,
    },
    trainingNotes: {
      personality: toStringList(rawNotes.personality),
      knowledge: toStringList(rawNotes.knowledge),
      behaviour: toStringList(rawNotes.behaviour),
      businessRules: toStringList(rawNotes.businessRules),
    },
    automation: {
      quietHoursEnabled: Boolean(rawAuto.quietHoursEnabled),
      quietStartHour: Math.max(0, Math.min(23, Number(rawAuto.quietStartHour ?? 22) || 22)),
      quietEndHour: Math.max(0, Math.min(23, Number(rawAuto.quietEndHour ?? 7) || 7)),
      ignoredNumbers: toStringList(rawAuto.ignoredNumbers),
      groupAutoReply: rawAuto.groupAutoReply !== false,
      groupOnlyWhenMentioned: rawAuto.groupOnlyWhenMentioned !== false,
      typingIndicatorEnabled: rawAuto.typingIndicatorEnabled !== false,
      autoMemoryPdfEnabled: rawAuto.autoMemoryPdfEnabled !== false,
      textOnlySaverEnabled: rawAuto.textOnlySaverEnabled !== false,
    },
  };
}

export const SANDBOX_SCENARIOS: Array<{ label: string; prompt: string }> = [
  { label: 'Quick Intro', prompt: 'Hey! Who are you and how can you help me?' },
  { label: 'Price & Delivery', prompt: 'How much do you charge and how fast is delivery?' },
  { label: 'Swahili Check', prompt: 'Mambo! Unaweza kunisaidia kupanga order yangu leo?' },
  { label: 'Funny Banter', prompt: 'Give me a witty 2-line answer about replying to late-night DMs.' },
  { label: 'Command Menu', prompt: '!menu' },
];

export function resolveWhatsAppCapabilities(
  caps?: WorkerCapabilitiesMap | null
): ResolvedWhatsAppCapability[] {
  const c = caps || {};
  const boolSupport = (key: string, defaultOn = true): WhatsAppCapabilitySupport => {
    const val = c[key];
    if (val === undefined) return defaultOn ? 'SUPPORTED' : 'UNSUPPORTED';
    return val ? 'SUPPORTED' : 'UNSUPPORTED';
  };

  return [
    {
      id: 'always_online',
      category: 'Reliability',
      feature: '24/7 Cloud Worker Connection',
      support: boolSupport('alwaysOnlineChannel', true),
      notes: 'Stays online on Railway even when your phone loses internet or sleeps.',
    },
    {
      id: 'typing_indicator',
      category: 'Messaging',
      feature: 'Live Typing Indicator',
      support: boolSupport('liveTypingStream', true),
      notes: 'Shows WhatsApp "typing..." while text AI thinks and clears automatically after reply.',
    },
    {
      id: 'auto_contact_sync',
      category: 'Contacts',
      feature: 'Automatic Contact & LID Sync',
      support: boolSupport('lidResolution', true),
      notes: 'Syncs contacts automatically from WhatsApp history, chats, and groups.',
    },
    {
      id: 'memory_pdfs',
      category: 'AI Memory',
      feature: 'Idle Memory PDF Archiving',
      support: boolSupport('contactMemoryProfiling', true),
      notes: 'Compiles long-term contact facts into downloadable PDFs when the worker is idle.',
    },
    {
      id: 'quoted_replies',
      category: 'Messaging',
      feature: 'Quoted Replies, Reactions & Edits',
      support: boolSupport('quotedReplies', true),
      notes: 'Replies directly in thread with reactions, edits, deletes, pins, and polls.',
    },
    {
      id: 'status_viewer',
      category: 'Status',
      feature: 'Status Viewer & Auto-Reactions',
      support: boolSupport('statusViewer', true),
      notes: 'Tracks contact statuses with configurable auto-view and emoji rotation.',
    },
    {
      id: 'anti_delete',
      category: 'Vault',
      feature: 'Anti-Delete & View-Once Saver',
      support: boolSupport('antiDelete', true),
      notes: 'Saves revoked messages and view-once captures privately for your review.',
    },
    {
      id: 'group_mod',
      category: 'Groups',
      feature: 'Group Moderation & Warnings',
      support: boolSupport('groupModeration', true),
      notes: 'Welcome/goodbye rules, mention-only replies, anti-link, and warning counters.',
    },
    {
      id: 'scheduled_msgs',
      category: 'Automation',
      feature: 'Scheduled Messages & Reminders',
      support: boolSupport('scheduledMessages', true),
      notes: 'Queues one-time and recurring messages executed reliably by the DB lease leader.',
    },
    {
      id: 'text_only_saver',
      category: 'AI Cost Guard',
      feature: 'Text-Only Free Model Routing',
      support: 'SUPPORTED',
      notes: 'Prioritizes verified $0 text models and skips costly image/audio generation.',
    },
    {
      id: 'channels',
      category: 'WhatsApp',
      feature: 'Newsletter / Broadcast Channels',
      support: boolSupport('channels', false),
      notes: 'Queued upgrade — standard DMs and groups are fully supported.',
    },
  ];
}
