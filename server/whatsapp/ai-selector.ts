import type { Pool } from 'pg';
import { getAiControlConfig, isFreeVariantSlug, type AiControlConfig } from './openrouter-quota.js';
import {
  listRegistryModels,
  type AiTaskType,
  type ApiContractType,
  type OpenRouterRegistryRecord,
} from './openrouter-catalog.js';
import { getUserBotSettings, type AiSelectionMode, type UserBotSettings } from './user-settings.js';
import { publishWorkerEvent } from './ws-hub.js';

export const AI_TASK_LABELS: Record<AiTaskType, { title: string; subtitle: string }> = {
  general_chat: { title: 'General AI Chat', subtitle: 'Everyday WhatsApp replies and natural conversation' },
  advanced_reasoning: { title: 'Deep Thinking & Reasoning', subtitle: 'Complex analysis, math, logic, and multi-step planning' },
  coding_technical: { title: 'Coding & Technical Help', subtitle: 'Debugging, code snippets, technical explanations' },
  image_understanding: { title: 'Photo & Image Understanding', subtitle: 'Reading screenshots, receipts, and photos' },
  document_pdf_understanding: { title: 'Document & PDF Understanding', subtitle: 'Summarizing long files, PDFs, and notes' },
  video_understanding: { title: 'Video Understanding', subtitle: 'Inspecting short WhatsApp video clips' },
  audio_understanding: { title: 'Voice & Audio Understanding', subtitle: 'Listening to voice notes and spoken context' },
  speech_transcription: { title: 'Speech Transcription', subtitle: 'Converting spoken voice notes to accurate text' },
  text_to_speech: { title: 'Text-to-Speech Voice', subtitle: 'Turning AI replies into natural voice audio' },
  structured_tool_calling: { title: 'Structured Tool Calling', subtitle: 'JSON schemas and function/tool selection' },
  embeddings_retrieval: { title: 'Embeddings & Knowledge Search', subtitle: 'Vector search across saved knowledge docs' },
  reranking_search: { title: 'Reranking & Relevance', subtitle: 'Ranking retrieved knowledge chunks by relevance' },
  decision_routing: { title: 'Decision Routing', subtitle: 'Fast calibrated routing and classification' },
};

const CHAT_CONTRACTS = new Set<ApiContractType>(['chat', 'vision_chat', 'video_chat', 'audio_chat', 'router']);

export type PromptComplexity =
  | 'simple_greeting'
  | 'standard_chat'
  | 'complex_reasoning'
  | 'coding_technical'
  | 'summarization'
  | 'translation'
  | 'document_qa';

export function detectAiTaskType(params: {
  text?: string;
  mediaModality?: 'text' | 'image' | 'audio' | 'video';
  hasDocument?: boolean;
  hasTools?: boolean;
  explicitTask?: AiTaskType;
}): AiTaskType {
  if (params.explicitTask) return params.explicitTask;
  if (params.mediaModality === 'video') return 'video_understanding';
  if (params.mediaModality === 'audio') return 'audio_understanding';
  if (params.mediaModality === 'image') return 'image_understanding';
  if (params.hasDocument) return 'document_pdf_understanding';
  if (params.hasTools) return 'structured_tool_calling';

  const raw = (params.text || '').trim();
  if (!raw) return 'general_chat';

  if (
    /```|\b(?:function|const |let |import |export |SELECT |CREATE TABLE|npm |typescript|javascript|python|sql|docker|regex|stack trace|bug|compile|debug|api endpoint)\b/i.test(
      raw
    )
  ) {
    return 'coding_technical';
  }
  if (
    raw.length >= 240 ||
    /\b(?:step[- ]by[- ]step|analyze|architecture|trade[- ]offs|compare|reason|prove|derive|strategy|diagnose|calculate)\b/i.test(
      raw
    )
  ) {
    return 'advanced_reasoning';
  }
  return 'general_chat';
}

function taskSuitabilityBonus(model: OpenRouterRegistryRecord, task: AiTaskType, complexity?: PromptComplexity): number {
  const id = model.modelId.toLowerCase();
  let bonus = 0;

  if (complexity === 'simple_greeting' || complexity === 'translation' || complexity === 'summarization') {
    // Prefer fast direct-text free models that reliably populate message.content on short token budgets
    if (id === 'google/gemma-4-26b-a4b-it:free') bonus += 44;
    else if (id === 'liquid/lfm-3-1.7b:free') bonus += 40;
    else if (id === 'openrouter/free') bonus += 32;
    else if (id === 'nvidia/nemotron-3.5-lightning:free') bonus += 26;
    else if (/(?:lite|mini|nano|flash|lightning|1\.7b|3b|4b|8b)/i.test(id)) bonus += 18;
    else if (id === 'nvidia/nemotron-3-ultra-550b-a55b:free') bonus -= 16;
  } else if (complexity === 'standard_chat') {
    if (id === 'google/gemma-4-26b-a4b-it:free') bonus += 36;
    else if (id === 'liquid/lfm-3-1.7b:free') bonus += 30;
    else if (id === 'google/gemma-4-31b-it:free') bonus += 26;
    else if (id === 'openrouter/free') bonus += 24;
    else if (id === 'nvidia/nemotron-3.5-lightning:free') bonus += 22;
    else if (id === 'nvidia/nemotron-3.5-super-vl:free') bonus += 20;
    else if (id === 'nvidia/nemotron-3-ultra-550b-a55b:free') bonus -= 6;
  } else if (complexity === 'complex_reasoning') {
    if (id === 'nvidia/nemotron-3-ultra-550b-a55b:free') bonus += 40;
    else if (id === 'recursive/flint-v1.1:free' || id === '~recursive/flint-latest:free') bonus += 30;
    else if (id === 'google/gemma-4-31b-it:free') bonus += 24;
  }

  if (task === 'general_chat') {
    if (id === 'google/gemma-4-26b-a4b-it:free') bonus += 32;
    else if (id === 'liquid/lfm-3-1.7b:free') bonus += 26;
    else if (id === 'google/gemma-4-31b-it:free') bonus += 22;
    else if (id === 'openrouter/free') bonus += 20;
    else if (id === 'nvidia/nemotron-3.5-lightning:free') bonus += 18;
    else if (id === 'nvidia/nemotron-3.5-super-vl:free') bonus += 16;
  } else if (task === 'advanced_reasoning') {
    if (id === 'nvidia/nemotron-3-ultra-550b-a55b:free') bonus += 35;
    else if (id === 'recursive/flint-v1.1:free' || id === '~recursive/flint-latest:free') bonus += 26;
    else if (id === 'nvidia/nemotron-3.5-super-vl:free') bonus += 22;
    else if (id === 'google/gemma-4-31b-it:free') bonus += 20;
    else if (model.supportedParameters.includes('reasoning')) bonus += 18;
  } else if (task === 'coding_technical') {
    if (id === 'nvidia/nemotron-3-ultra-550b-a55b:free') bonus += 32;
    else if (id === 'nvidia/nemotron-3.5-lightning:free') bonus += 25;
    else if (id === 'recursive/flint-v1.1:free') bonus += 22;
    else if (id === 'google/gemma-4-31b-it:free') bonus += 20;
    else if (id === 'nvidia/nemotron-3.5-super-vl:free') bonus += 18;
  } else if (task === 'image_understanding') {
    if (id === 'google/gemma-4-26b-a4b-it:free') bonus += 30;
    else if (id === 'nvidia/nemotron-3.5-super-vl:free') bonus += 28;
    else if (id === 'particle-ai/particle-1:free') bonus += 24;
    else if (id === 'google/gemma-4-31b-it:free') bonus += 22;
    else if (id === 'meta/muse-ember-1.1:free') bonus += 18;
  } else if (task === 'document_pdf_understanding') {
    if (model.inputModalities.includes('file')) bonus += 30;
    if (model.contextLength >= 500_000) bonus += 20;
    else if (model.contextLength >= 200_000) bonus += 12;
  } else if (task === 'video_understanding') {
    if (id === 'google/gemma-4-26b-a4b-it:free') bonus += 30;
    else if (id === 'nvidia/nemotron-3.5-super-vl:free') bonus += 28;
    else if (id === 'google/gemma-4-31b-it:free') bonus += 24;
    else if (id === 'meta/muse-ember-1.1:free') bonus += 18;
  } else if (task === 'audio_understanding') {
    if (id === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free') bonus += 32;
    else if (id === 'meta/muse-ember-1.1:free') bonus += 28;
  } else if (task === 'speech_transcription') {
    if (id === 'fish-audio/transcribe-2-pro:free') bonus += 35;
    else if (id === 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free') bonus += 22;
    else if (id === 'meta/muse-ember-1.1:free') bonus += 18;
  } else if (task === 'text_to_speech') {
    if (id === 'fish-audio/s3-pro:free') bonus += 30;
    else if (id === 'heygen/heygen-voice-1-turbo:free') bonus += 25;
    else if (id === 'fish-audio/s2.1-pro-free:free') bonus += 20;
  } else if (task === 'structured_tool_calling') {
    if (id === 'scaledown/toolcall:free') bonus += 32;
    else if (model.supportedParameters.includes('tools') && model.supportedParameters.includes('structured_outputs')) {
      bonus += 24;
    } else if (model.supportedParameters.includes('tools')) {
      bonus += 16;
    }
  } else if (task === 'embeddings_retrieval') {
    if (id === 'nvidia/nemotron-3.5-embed-8b:free') bonus += 28;
    else if (id === 'nvidia/nemotron-3.5-embed-1b:free') bonus += 24;
  } else if (task === 'reranking_search') {
    if (id === 'nvidia/nemotron-3.5-rerank-8b:free') bonus += 30;
  }

  return bonus;
}

export function isModelEligibleForTask(
  model: OpenRouterRegistryRecord,
  task: AiTaskType,
  cfg: AiControlConfig
): boolean {
  if (!model.adminEnabled) return false;
  if (
    model.status === 'DISABLED_BY_ADMIN' ||
    model.status === 'EXPIRED_REMOVED' ||
    model.status === 'NO_LONGER_FREE' ||
    model.status === 'UNSUPPORTED'
  ) {
    return false;
  }
  const enforceFree = cfg.freeOnlyMode || !cfg.allowPaidFallback;
  if (enforceFree && (!model.freeVerified || !isFreeVariantSlug(model.modelId))) {
    return false;
  }
  if (!cfg.useOpenRouterFreeRouter && model.modelId.toLowerCase() === 'openrouter/free') {
    return false;
  }

  if (task === 'general_chat' || task === 'advanced_reasoning' || task === 'coding_technical' || task === 'document_pdf_understanding') {
    if (!CHAT_CONTRACTS.has(model.apiContract)) return false;
    // Exclude draft ~ models unless explicitly pinned elsewhere
    if (model.modelId.startsWith('~')) return false;
    return model.outputModalities.includes('text') || model.modelId === 'openrouter/free';
  }
  if (task === 'image_understanding') {
    return CHAT_CONTRACTS.has(model.apiContract) && (model.inputModalities.includes('image') || model.modelId === 'openrouter/free');
  }
  if (task === 'video_understanding') {
    return CHAT_CONTRACTS.has(model.apiContract) && (model.inputModalities.includes('video') || model.modelId === 'openrouter/free');
  }
  if (task === 'audio_understanding') {
    return CHAT_CONTRACTS.has(model.apiContract) && (model.inputModalities.includes('audio') || model.modelId === 'openrouter/free');
  }
  if (task === 'speech_transcription') {
    return (
      model.apiContract === 'transcription' ||
      (CHAT_CONTRACTS.has(model.apiContract) && (model.inputModalities.includes('audio') || model.modelId === 'openrouter/free'))
    );
  }
  if (task === 'text_to_speech') {
    return model.apiContract === 'tts';
  }
  if (task === 'structured_tool_calling') {
    return (
      model.apiContract === 'toolcall' ||
      (CHAT_CONTRACTS.has(model.apiContract) &&
        (model.supportedParameters.includes('tools') || model.supportedParameters.includes('structured_outputs')))
    );
  }
  if (task === 'embeddings_retrieval') {
    return model.apiContract === 'embeddings';
  }
  if (task === 'reranking_search') {
    return model.apiContract === 'rerank';
  }
  if (task === 'decision_routing') {
    return model.apiContract === 'decision';
  }
  return false;
}

export interface SelectorDecision {
  task: AiTaskType;
  complexity?: PromptComplexity;
  selectionMode: AiSelectionMode;
  freeOnlyMode: boolean;
  allowPaidFallback: boolean;
  textOnlyMode: boolean;
  singleModelLock: boolean;
  autoSelectEnabled: boolean;
  pinnedModelId: string | null;
  rankedCandidates: OpenRouterRegistryRecord[];
  candidateIds: string[];
  excludedReasons: Record<string, string>;
}

const NON_TEXT_MEDIA_TASKS = new Set<AiTaskType>([
  'image_understanding',
  'video_understanding',
  'audio_understanding',
  'speech_transcription',
  'text_to_speech',
]);

let activePoolRotationCursor = 0;

/**
 * Rotates up to `maxPrimary` healthy, non-cooling models at the front of a ranked
 * candidate list so multi-user traffic spreads evenly across the admin's active lineup
 * without hammering a single model into 429 rate limits.
 */
export function rotatePrimaryModelPool<T extends { modelId: string }>(
  ranked: T[],
  primaryIds: string[],
  cursor?: number
): T[] {
  if (ranked.length <= 1 || primaryIds.length === 0) return ranked;
  const primarySet = new Set(primaryIds.slice(0, 4).map((id) => id.toLowerCase()));
  const primary = ranked.filter((m) => primarySet.has(m.modelId.toLowerCase()));
  if (primary.length <= 1) return ranked;
  const rest = ranked.filter((m) => !primarySet.has(m.modelId.toLowerCase()));
  const idx =
    cursor !== undefined
      ? Math.abs(Math.floor(cursor)) % primary.length
      : (activePoolRotationCursor = (activePoolRotationCursor + 1) % primary.length);
  return [...primary.slice(idx), ...primary.slice(0, idx), ...rest];
}

export async function selectRankedCandidatesForTask(
  pool: Pool,
  params: {
    task: AiTaskType;
    complexity?: PromptComplexity;
    estimatedInputTokens?: number;
    userId?: string;
    requireChatEndpoint?: boolean;
  }
): Promise<SelectorDecision> {
  const [controlCfg, userSettings, registryRows] = await Promise.all([
    getAiControlConfig(pool),
    params.userId ? getUserBotSettings(pool, params.userId).catch(() => null) : Promise.resolve(null),
    listRegistryModels(pool, { excludeRemoved: false }),
  ]);

  const selectionMode: AiSelectionMode =
    controlCfg.singleModelLock && controlCfg.preferredModelId
      ? 'specific'
      : userSettings?.aiSelectionMode || 'auto';

  if (controlCfg.textOnlyMode && NON_TEXT_MEDIA_TASKS.has(params.task)) {
    return {
      task: params.task,
      complexity: params.complexity,
      selectionMode,
      freeOnlyMode: controlCfg.freeOnlyMode,
      allowPaidFallback: controlCfg.allowPaidFallback,
      textOnlyMode: true,
      singleModelLock: controlCfg.singleModelLock,
      autoSelectEnabled: controlCfg.autoSelectEnabled,
      pinnedModelId: null,
      rankedCandidates: [],
      candidateIds: [],
      excludedReasons: { '*': 'TEXT_ONLY_MODE' },
    };
  }

  let pinnedModelId: string | null = null;

  if (controlCfg.singleModelLock && controlCfg.preferredModelId) {
    pinnedModelId = controlCfg.preferredModelId;
  } else if (selectionMode === 'specific' && userSettings?.aiModel) {
    pinnedModelId = userSettings.aiModel;
  } else if (selectionMode === 'task_specific') {
    const byTask = userSettings?.aiTaskModels?.[params.task];
    const byModality =
      params.task === 'image_understanding'
        ? userSettings?.aiImageModel
        : params.task === 'audio_understanding' || params.task === 'speech_transcription'
          ? userSettings?.aiAudioModel
          : params.task === 'video_understanding'
            ? userSettings?.aiVideoModel
            : userSettings?.aiModel;
    pinnedModelId = byTask || byModality || controlCfg.preferredModelId || null;
  } else if (selectionMode === 'preferred_with_fallback') {
    pinnedModelId =
      userSettings?.aiTaskModels?.[params.task] ||
      userSettings?.aiModel ||
      controlCfg.taskPreferredModels[params.task] ||
      controlCfg.preferredModelId ||
      null;
  } else {
    // auto mode: still honor admin preferred ranking if configured
    pinnedModelId = controlCfg.taskPreferredModels[params.task] || controlCfg.preferredModelId || null;
  }

  const nowMs = Date.now();
  const excludedReasons: Record<string, string> = {};
  const fallbackRankMap = new Map<string, number>();
  controlCfg.fallbackOrder.forEach((id, idx) => fallbackRankMap.set(id.toLowerCase(), idx + 1));
  const enforceFree = controlCfg.freeOnlyMode || !controlCfg.allowPaidFallback;
  const minContextNeeded = (params.estimatedInputTokens ?? 0) + 512;

  const eligible = registryRows.filter((m) => {
    if (!isModelEligibleForTask(m, params.task, controlCfg)) {
      if (enforceFree && !m.freeVerified) {
        excludedReasons[m.modelId] = m.status === 'NO_LONGER_FREE' ? 'NO_LONGER_FREE' : 'NOT_VERIFIED_FREE';
      } else if (!m.adminEnabled || m.status === 'DISABLED_BY_ADMIN') {
        excludedReasons[m.modelId] = 'DISABLED_BY_ADMIN';
      } else if (m.status === 'EXPIRED_REMOVED') {
        excludedReasons[m.modelId] = 'EXPIRED_REMOVED';
      } else if (m.status === 'UNSUPPORTED') {
        excludedReasons[m.modelId] = 'UNSUPPORTED';
      }
      return false;
    }
    if (params.requireChatEndpoint && !CHAT_CONTRACTS.has(m.apiContract)) {
      return false;
    }
    if (m.modelId.startsWith('~') && m.modelId !== pinnedModelId) {
      return false;
    }
    if (minContextNeeded > 512 && m.contextLength > 0 && m.contextLength < minContextNeeded) {
      excludedReasons[m.modelId] = `CONTEXT_TOO_SMALL(${m.contextLength}<${minContextNeeded})`;
      return false;
    }
    return true;
  });

  const scoreModel = (m: OpenRouterRegistryRecord): number => {
    let score = 0;
    const isCooling = m.cooldownUntil && Date.parse(m.cooldownUntil) > nowMs;

    if (pinnedModelId && m.modelId.toLowerCase() === pinnedModelId.toLowerCase()) {
      score += 500;
    }
    if (m.status === 'HEALTHY') score += 220;
    else if (m.status === 'AVAILABLE') score += 140;
    else if (m.status === 'DEGRADED') score += 60;
    else if (m.status === 'RATE_LIMITED' || m.status === 'TEMPORARILY_UNAVAILABLE') score += 15;

    if (isCooling) score -= 180;

    // Strongly prefer verified $0 free models even when paid fallback is permitted
    if (m.freeVerified && isFreeVariantSlug(m.modelId)) {
      score += 95;
    }

    if (m.preferredRank !== null) {
      score += Math.max(0, 120 - m.preferredRank * 5);
    }
    const fbIdx = fallbackRankMap.get(m.modelId.toLowerCase());
    if (fbIdx !== undefined) {
      // Strongly prioritize the admin's top 4 active user models while keeping fallbacks ready
      score += fbIdx <= 4 ? 170 - fbIdx * 6 : Math.max(0, 60 - fbIdx * 3);
    }

    score += taskSuitabilityBonus(m, params.task, params.complexity);

    const totalRuns = m.successCount + m.failCount;
    if (totalRuns > 0) {
      const reliability = m.successCount / totalRuns;
      score += Math.round(reliability * 45);
    }
    if (m.lastLatencyMs && m.lastLatencyMs > 0) {
      // Lower latency gets up to +30
      score += Math.max(0, 30 - Math.min(30, Math.round(m.lastLatencyMs / 250)));
    }
    if (m.contextLength >= 250_000) score += 10;
    if (m.modelId.toLowerCase() === 'openrouter/free') {
      // Keep openrouter/free as smart router slightly below specifically verified top models unless pinned
      score -= 10;
    }
    return score;
  };

  let ranked = [...eligible].sort((a, b) => scoreModel(b) - scoreModel(a));

  // Rotate evenly across up to 4 healthy admin-selected active models in auto mode
  if (!controlCfg.singleModelLock && selectionMode === 'auto' && controlCfg.fallbackOrder.length > 0) {
    const healthyPrimaryIds = controlCfg.fallbackOrder
      .slice(0, 4)
      .filter((id) =>
        ranked.some(
          (m) =>
            m.modelId.toLowerCase() === id.toLowerCase() &&
            (!m.cooldownUntil || Date.parse(m.cooldownUntil) <= nowMs) &&
            m.status !== 'RATE_LIMITED' &&
            m.status !== 'TEMPORARILY_UNAVAILABLE'
        )
      );
    if (healthyPrimaryIds.length > 1) {
      ranked = rotatePrimaryModelPool(ranked, healthyPrimaryIds);
    }
  }

  if (controlCfg.singleModelLock && pinnedModelId) {
    const lockedMatch = ranked.find((r) => r.modelId.toLowerCase() === pinnedModelId!.toLowerCase());
    const lockedCandidates = lockedMatch ? [lockedMatch] : [];
    const lockedIds = lockedMatch
      ? [lockedMatch.modelId]
      : !enforceFree || isFreeVariantSlug(pinnedModelId)
        ? [pinnedModelId]
        : [];
    return {
      task: params.task,
      complexity: params.complexity,
      selectionMode: 'specific',
      freeOnlyMode: controlCfg.freeOnlyMode,
      allowPaidFallback: controlCfg.allowPaidFallback,
      textOnlyMode: controlCfg.textOnlyMode,
      singleModelLock: true,
      autoSelectEnabled: controlCfg.autoSelectEnabled,
      pinnedModelId,
      rankedCandidates: lockedCandidates,
      candidateIds: lockedIds,
      excludedReasons,
    };
  }

  return {
    task: params.task,
    complexity: params.complexity,
    selectionMode,
    freeOnlyMode: controlCfg.freeOnlyMode,
    allowPaidFallback: controlCfg.allowPaidFallback,
    textOnlyMode: controlCfg.textOnlyMode,
    singleModelLock: false,
    autoSelectEnabled: controlCfg.autoSelectEnabled,
    pinnedModelId,
    rankedCandidates: ranked,
    candidateIds: ranked.map((r) => r.modelId),
    excludedReasons,
  };
}

export async function recordUserModelSwitch(
  pool: Pool,
  params: {
    userId: string;
    fromModel: string | null;
    toModel: string;
    task: string;
    reason: string;
  }
): Promise<void> {
  if (!params.userId || !params.toModel) return;
  if (params.fromModel && params.fromModel === params.toModel) return;

  const payload = {
    fromModel: params.fromModel,
    toModel: params.toModel,
    task: params.task,
    reason: params.reason.slice(0, 160),
    switchedAt: new Date().toISOString(),
  };

  await pool
    .query(
      `UPDATE bot_user_settings
       SET ai_last_switch = $1::jsonb, updated_at = NOW()
       WHERE user_id = $2`,
      [JSON.stringify(payload), params.userId]
    )
    .catch(() => {});

  publishWorkerEvent({
    type: 'settings.updated',
    userId: params.userId,
    payload: { aiLastSwitch: payload },
  });
}

export function describeUserTaskSummary(userSettings: UserBotSettings | null, controlCfg: AiControlConfig): {
  modeLabel: string;
  activeSummary: string;
  lastSwitchBanner: string | null;
} {
  const mode = userSettings?.aiSelectionMode || 'auto';
  const modeLabel =
    mode === 'auto'
      ? 'Auto AI (Recommended)'
      : mode === 'specific'
        ? 'Pinned Favorite AI'
        : mode === 'task_specific'
          ? 'Best AI Per Task'
          : 'Preferred AI + Auto Failover';

  const activeSummary = controlCfg.freeOnlyMode
    ? 'Protected Free AI Pool · Automatically selects the best verified free assistant for your message and switches seamlessly if busy.'
    : 'Custom AI Pool · Free + configured models enabled by administrator.';

  const sw = userSettings?.aiLastSwitch;
  const lastSwitchBanner =
    sw && Date.now() - Date.parse(sw.switchedAt) < 24 * 60 * 60_000
      ? 'Your AI assistant switched to another available model so your conversation can continue.'
      : null;

  return { modeLabel, activeSummary, lastSwitchBanner };
}
