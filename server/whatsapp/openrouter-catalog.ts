import type { Pool } from 'pg';
import { getAiControlConfig, isFreeVariantSlug, saveAiControlConfig } from './openrouter-quota.js';

export type AiTaskType =
  | 'general_chat'
  | 'advanced_reasoning'
  | 'coding_technical'
  | 'image_understanding'
  | 'document_pdf_understanding'
  | 'video_understanding'
  | 'audio_understanding'
  | 'speech_transcription'
  | 'text_to_speech'
  | 'structured_tool_calling'
  | 'embeddings_retrieval'
  | 'reranking_search'
  | 'decision_routing';

export type ApiContractType =
  | 'chat'
  | 'vision_chat'
  | 'video_chat'
  | 'audio_chat'
  | 'toolcall'
  | 'transcription'
  | 'tts'
  | 'decision'
  | 'embeddings'
  | 'rerank'
  | 'image_gen'
  | 'video_gen'
  | 'router';

export type RegistryModelStatus =
  | 'AVAILABLE'
  | 'TESTING'
  | 'HEALTHY'
  | 'DEGRADED'
  | 'RATE_LIMITED'
  | 'TEMPORARILY_UNAVAILABLE'
  | 'EXPIRED_REMOVED'
  | 'NO_LONGER_FREE'
  | 'UNSUPPORTED'
  | 'DISABLED_BY_ADMIN';

export interface InitialCandidateSeed {
  modelId: string;
  displayName: string;
  group: 'text_multimodal' | 'voice_transcription' | 'specialist';
  expectedContract: ApiContractType;
}

export const INITIAL_OPENROUTER_CANDIDATES: InitialCandidateSeed[] = [
  // Text and multimodal models
  { modelId: 'nvidia/nemotron-3-ultra-550b-a55b:free', displayName: 'NVIDIA Nemotron 3 Ultra', group: 'text_multimodal', expectedContract: 'chat' },
  { modelId: 'nvidia/nemotron-3.5-super-vl:free', displayName: 'NVIDIA Nemotron 3.5 Super VL', group: 'text_multimodal', expectedContract: 'video_chat' },
  { modelId: 'meta/muse-ember-1.1:free', displayName: 'Meta Muse Ember 1.1', group: 'text_multimodal', expectedContract: 'audio_chat' },
  { modelId: 'nvidia/nemotron-3.5-lightning:free', displayName: 'NVIDIA Nemotron 3.5 Lightning', group: 'text_multimodal', expectedContract: 'chat' },
  { modelId: 'recursive/flint-v1.1:free', displayName: 'Recursive Flint 1.1', group: 'text_multimodal', expectedContract: 'chat' },
  { modelId: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free', displayName: 'NVIDIA Nemotron 3 Nano Omni', group: 'text_multimodal', expectedContract: 'audio_chat' },
  { modelId: 'particle-ai/particle-1:free', displayName: 'Particle AI Particle-1', group: 'text_multimodal', expectedContract: 'vision_chat' },
  { modelId: 'liquid/lfm-3-1.7b:free', displayName: 'LiquidAI LFM3-1.7B', group: 'text_multimodal', expectedContract: 'chat' },
  { modelId: 'google/gemma-4-26b-a4b-it:free', displayName: 'Google Gemma 4 26B A4B', group: 'text_multimodal', expectedContract: 'video_chat' },
  { modelId: 'google/gemma-4-31b-it:free', displayName: 'Google Gemma 4 31B', group: 'text_multimodal', expectedContract: 'video_chat' },
  { modelId: '~recursive/flint-latest:free', displayName: 'Recursive Flint Latest', group: 'text_multimodal', expectedContract: 'chat' },
  // Voice and transcription
  { modelId: 'fish-audio/transcribe-2-pro:free', displayName: 'Fish Audio Transcribe 2 Pro', group: 'voice_transcription', expectedContract: 'transcription' },
  { modelId: 'fish-audio/s3-pro:free', displayName: 'Fish Audio S3 Pro', group: 'voice_transcription', expectedContract: 'tts' },
  { modelId: 'heygen/heygen-voice-1-turbo:free', displayName: 'HeyGen Voice Turbo', group: 'voice_transcription', expectedContract: 'tts' },
  { modelId: 'fish-audio/s2.1-pro-free:free', displayName: 'Fish Audio S2.1 Pro Free', group: 'voice_transcription', expectedContract: 'tts' },
  // Specialist models
  { modelId: 'perplexity/pplx-decider-v1.3:free', displayName: 'Perplexity Decider V1.3', group: 'specialist', expectedContract: 'decision' },
  { modelId: 'perplexity/pplx-decider-flash-v1.3:free', displayName: 'Perplexity Decider Flash V1.3', group: 'specialist', expectedContract: 'decision' },
  { modelId: '~perplexity/pplx-decider-flash-latest:free', displayName: 'Perplexity Decider Flash Latest', group: 'specialist', expectedContract: 'decision' },
  { modelId: '~perplexity/pplx-decider-latest:free', displayName: 'Perplexity Decider Latest', group: 'specialist', expectedContract: 'decision' },
  { modelId: 'antdigital/lingdt-decision-fast-1.0:free', displayName: 'Ant Digital LingDT Decision Fast 1.0', group: 'specialist', expectedContract: 'decision' },
  { modelId: 'respan/span-01-lite:free', displayName: 'Respan Span-01 Lite', group: 'specialist', expectedContract: 'decision' },
  { modelId: 'scaledown/toolcall:free', displayName: 'ScaleDown Toolcall', group: 'specialist', expectedContract: 'toolcall' },
  { modelId: 'nvidia/nemotron-3.5-embed-1b:free', displayName: 'NVIDIA Nemotron 3.5 Embed 1B', group: 'specialist', expectedContract: 'embeddings' },
  { modelId: 'nvidia/nemotron-3.5-embed-8b:free', displayName: 'NVIDIA Nemotron 3.5 Embed 8B', group: 'specialist', expectedContract: 'embeddings' },
  { modelId: 'nvidia/nemotron-3.5-rerank-8b:free', displayName: 'NVIDIA Nemotron 3.5 Rerank 8B', group: 'specialist', expectedContract: 'rerank' },
];

export const INITIAL_CANDIDATE_IDS = new Set(INITIAL_OPENROUTER_CANDIDATES.map((c) => c.modelId.toLowerCase()));

export interface OpenRouterRawModel {
  id: string;
  name?: string;
  description?: string;
  context_length?: number;
  architecture?: {
    modality?: string;
    input_modalities?: string[];
    output_modalities?: string[];
  };
  pricing?: Record<string, unknown>;
  supported_parameters?: string[];
  per_request_limits?: unknown;
  top_provider?: Record<string, unknown>;
}

export interface OpenRouterRegistryRecord {
  modelId: string;
  displayName: string;
  providerSlug: string;
  description: string;
  inputModalities: string[];
  outputModalities: string[];
  supportedParameters: string[];
  contextLength: number;
  pricingJson: Record<string, string>;
  isFreeVariant: boolean;
  isZeroPriced: boolean;
  freeVerified: boolean;
  freeVerificationNote: string;
  inStandardEndpoint: boolean;
  inAllModalitiesEndpoint: boolean;
  isInitialCandidate: boolean;
  apiContract: ApiContractType;
  taskCapabilities: AiTaskType[];
  status: RegistryModelStatus;
  adminEnabled: boolean;
  preferredRank: number | null;
  fallbackPriority: number;
  firstSeenAt: string;
  lastSeenAt: string;
  removedAt: string | null;
  lastTestedAt: string | null;
  lastSuccessAt: string | null;
  lastLatencyMs: number | null;
  lastHttpStatus: number | null;
  lastFailureReason: string | null;
  testCategory: string | null;
  successCount: number;
  failCount: number;
  consecutiveFailures: number;
  cooldownUntil: string | null;
  updatedAt: string;
}

export interface PricingAnalysis {
  pricingNormalized: Record<string, string>;
  isZeroPriced: boolean;
  isFreeVariant: boolean;
  freeVerified: boolean;
  note: string;
  nonZeroFields: string[];
}

export function analyzeOpenRouterPricing(
  pricing: Record<string, unknown> | undefined | null,
  modelId: string
): PricingAnalysis {
  const isFreeVariant = isFreeVariantSlug(modelId);
  const pricingNormalized: Record<string, string> = {};
  const nonZeroFields: string[] = [];

  if (!pricing || typeof pricing !== 'object') {
    return {
      pricingNormalized: {},
      isZeroPriced: false,
      isFreeVariant,
      freeVerified: false,
      note: 'Missing pricing metadata from OpenRouter; blocked from free tier.',
      nonZeroFields: ['missing'],
    };
  }

  let parsedNumericCount = 0;
  for (const [k, rawVal] of Object.entries(pricing)) {
    if (rawVal === null || rawVal === undefined) continue;
    const strVal = String(rawVal).trim();
    if (!strVal) continue;
    pricingNormalized[k] = strVal;
    const num = Number(strVal);
    if (Number.isFinite(num)) {
      parsedNumericCount += 1;
      if (num > 0) {
        nonZeroFields.push(`${k}=${strVal}`);
      }
    } else if (typeof rawVal === 'object') {
      // Nested tiered pricing objects
      nonZeroFields.push(`${k}=object`);
    }
  }

  const isZeroPriced = parsedNumericCount > 0 && nonZeroFields.length === 0;
  const freeVerified = isZeroPriced && isFreeVariant;

  let note = '';
  if (freeVerified) {
    note =
      modelId.toLowerCase() === 'openrouter/free'
        ? 'Verified OpenRouter Free Auto Router ($0 across all pricing fields).'
        : 'Verified free variant (:free) with all pricing fields equal to 0.';
  } else if (isZeroPriced && !isFreeVariant) {
    note = 'All reported pricing fields are 0, but model lacks :free variant suffix — requires verification / not guaranteed free tier.';
  } else if (nonZeroFields.length > 0) {
    note = `Non-zero pricing detected (${nonZeroFields.slice(0, 3).join(', ')}). Not eligible for Free-Only mode.`;
  } else {
    note = 'No valid zero-cost pricing fields found.';
  }

  return {
    pricingNormalized,
    isZeroPriced,
    isFreeVariant,
    freeVerified,
    note,
    nonZeroFields,
  };
}

export function classifyModelContractAndTasks(params: {
  modelId: string;
  name: string;
  description: string;
  inputModalities: string[];
  outputModalities: string[];
  supportedParameters: string[];
  contextLength: number;
}): { apiContract: ApiContractType; taskCapabilities: AiTaskType[] } {
  const idLower = params.modelId.toLowerCase();
  const inMods = new Set(params.inputModalities.map((m) => m.toLowerCase()));
  const outMods = new Set(params.outputModalities.map((m) => m.toLowerCase()));
  const supParams = new Set(params.supportedParameters.map((p) => p.toLowerCase()));
  const descLower = `${params.name} ${params.description}`.toLowerCase();

  let apiContract: ApiContractType = 'chat';
  if (idLower === 'openrouter/free') {
    apiContract = 'router';
  } else if (outMods.has('embeddings') || idLower.includes('embed')) {
    apiContract = 'embeddings';
  } else if (outMods.has('rerank') || idLower.includes('rerank')) {
    apiContract = 'rerank';
  } else if (outMods.has('decisions') || idLower.includes('decider') || idLower.includes('decision') || idLower.includes('span-01')) {
    apiContract = 'decision';
  } else if (outMods.has('transcription') || idLower.includes('transcribe')) {
    apiContract = 'transcription';
  } else if (outMods.has('speech') || (outMods.has('audio') && !outMods.has('text')) || idLower.includes('s3-pro') || idLower.includes('s2.1-pro') || idLower.includes('voice')) {
    apiContract = 'tts';
  } else if (outMods.has('video') && !outMods.has('text')) {
    apiContract = 'video_gen';
  } else if (outMods.has('image') && !outMods.has('text')) {
    apiContract = 'image_gen';
  } else if (idLower.includes('toolcall') && !inMods.has('image') && !inMods.has('video')) {
    apiContract = 'toolcall';
  } else if (outMods.has('text') && inMods.has('audio')) {
    apiContract = 'audio_chat';
  } else if (outMods.has('text') && inMods.has('video')) {
    apiContract = 'video_chat';
  } else if (outMods.has('text') && inMods.has('image')) {
    apiContract = 'vision_chat';
  } else if (outMods.has('text')) {
    apiContract = 'chat';
  }

  const tasks = new Set<AiTaskType>();
  if (apiContract === 'embeddings') {
    tasks.add('embeddings_retrieval');
  } else if (apiContract === 'rerank') {
    tasks.add('reranking_search');
  } else if (apiContract === 'decision') {
    tasks.add('decision_routing');
  } else if (apiContract === 'transcription') {
    tasks.add('speech_transcription');
  } else if (apiContract === 'tts') {
    tasks.add('text_to_speech');
  } else if (apiContract === 'toolcall') {
    tasks.add('structured_tool_calling');
  } else if (outMods.has('text') || apiContract === 'router') {
    tasks.add('general_chat');
    if (
      supParams.has('reasoning') ||
      supParams.has('include_reasoning') ||
      /(?:ultra|550b|flint|reasoning|omni|31b|super-vl|muse-ember)/i.test(idLower) ||
      /(?:reasoning|complex|math|logic)/i.test(descLower)
    ) {
      tasks.add('advanced_reasoning');
    }
    if (
      params.contextLength >= 128_000 ||
      /(?:code|coding|ultra|550b|flint|lightning|gemma-4|particle|muse-ember|nemotron)/i.test(idLower) ||
      /(?:coding|code|programming|software)/i.test(descLower)
    ) {
      tasks.add('coding_technical');
    }
    if (inMods.has('image')) {
      tasks.add('image_understanding');
    }
    if (inMods.has('file') || inMods.has('image') || params.contextLength >= 200_000) {
      tasks.add('document_pdf_understanding');
    }
    if (inMods.has('video')) {
      tasks.add('video_understanding');
    }
    if (inMods.has('audio')) {
      tasks.add('audio_understanding');
      // Audio-capable chat models can also transcribe voice notes via chat/completions
      tasks.add('speech_transcription');
    }
    if (supParams.has('tools') || supParams.has('tool_choice') || supParams.has('structured_outputs')) {
      tasks.add('structured_tool_calling');
    }
  }

  return {
    apiContract,
    taskCapabilities: Array.from(tasks),
  };
}

let catalogSyncInFlight: Promise<CatalogSyncSummary> | null = null;

export interface CatalogSyncSummary {
  ok: boolean;
  syncedAt: string;
  standardCount: number;
  allModalitiesCount: number;
  totalCatalogModels: number;
  verifiedFreeCount: number;
  zeroPricedNonFreeCount: number;
  discoveredCount: number;
  updatedCount: number;
  pricingChangedCount: number;
  removedCount: number;
  restoredCount: number;
  initialCandidatesVerified: number;
  initialCandidatesMissing: string[];
  error?: string;
}

function parseJsonStringArray(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((v): v is string => typeof v === 'string');
  if (typeof raw === 'string') {
    try {
      const p: unknown = JSON.parse(raw);
      return Array.isArray(p) ? p.filter((v): v is string => typeof v === 'string') : [];
    } catch {
      return [];
    }
  }
  return [];
}

function parseJsonStringObj(raw: unknown): Record<string, string> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) out[k] = String(v);
    return out;
  }
  if (typeof raw === 'string') {
    try {
      const p: unknown = JSON.parse(raw);
      if (p && typeof p === 'object' && !Array.isArray(p)) {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(p)) out[k] = String(v);
        return out;
      }
    } catch {
      return {};
    }
  }
  return {};
}

export function mapRegistryRow(row: Record<string, unknown>): OpenRouterRegistryRecord {
  return {
    modelId: String(row.model_id),
    displayName: String(row.display_name || row.model_id),
    providerSlug: String(row.provider_slug || ''),
    description: String(row.description || ''),
    inputModalities: parseJsonStringArray(row.input_modalities),
    outputModalities: parseJsonStringArray(row.output_modalities),
    supportedParameters: parseJsonStringArray(row.supported_parameters),
    contextLength: Number(row.context_length || 0),
    pricingJson: parseJsonStringObj(row.pricing_json),
    isFreeVariant: Boolean(row.is_free_variant),
    isZeroPriced: Boolean(row.is_zero_priced),
    freeVerified: Boolean(row.free_verified),
    freeVerificationNote: String(row.free_verification_note || ''),
    inStandardEndpoint: Boolean(row.in_standard_endpoint),
    inAllModalitiesEndpoint: Boolean(row.in_all_modalities_endpoint),
    isInitialCandidate: Boolean(row.is_initial_candidate),
    apiContract: String(row.api_contract || 'chat') as ApiContractType,
    taskCapabilities: parseJsonStringArray(row.task_capabilities) as AiTaskType[],
    status: String(row.status || 'AVAILABLE') as RegistryModelStatus,
    adminEnabled: row.admin_enabled !== undefined ? Boolean(row.admin_enabled) : true,
    preferredRank: row.preferred_rank !== null && row.preferred_rank !== undefined ? Number(row.preferred_rank) : null,
    fallbackPriority: Number(row.fallback_priority ?? 100),
    firstSeenAt: row.first_seen_at ? new Date(String(row.first_seen_at)).toISOString() : new Date().toISOString(),
    lastSeenAt: row.last_seen_at ? new Date(String(row.last_seen_at)).toISOString() : new Date().toISOString(),
    removedAt: row.removed_at ? new Date(String(row.removed_at)).toISOString() : null,
    lastTestedAt: row.last_tested_at ? new Date(String(row.last_tested_at)).toISOString() : null,
    lastSuccessAt: row.last_success_at ? new Date(String(row.last_success_at)).toISOString() : null,
    lastLatencyMs: row.last_latency_ms !== null && row.last_latency_ms !== undefined ? Number(row.last_latency_ms) : null,
    lastHttpStatus: row.last_http_status !== null && row.last_http_status !== undefined ? Number(row.last_http_status) : null,
    lastFailureReason: row.last_failure_reason ? String(row.last_failure_reason) : null,
    testCategory: row.test_category ? String(row.test_category) : null,
    successCount: Number(row.success_count || 0),
    failCount: Number(row.fail_count || 0),
    consecutiveFailures: Number(row.consecutive_failures || 0),
    cooldownUntil: row.cooldown_until ? new Date(String(row.cooldown_until)).toISOString() : null,
    updatedAt: row.updated_at ? new Date(String(row.updated_at)).toISOString() : new Date().toISOString(),
  };
}

async function insertAuditEvent(
  pool: Pool,
  eventType: string,
  modelId: string,
  summary: string,
  details?: Record<string, unknown>
): Promise<void> {
  await pool
    .query(
      `INSERT INTO ai_catalog_audit_log (event_type, model_id, summary, details)
       VALUES ($1, $2, $3, $4::jsonb)`,
      [eventType, modelId, summary.slice(0, 300), JSON.stringify(details || {})]
    )
    .catch(() => {});
}

export async function syncOpenRouterCatalog(
  pool: Pool,
  reason = 'manual'
): Promise<CatalogSyncSummary> {
  if (catalogSyncInFlight) return catalogSyncInFlight;

  catalogSyncInFlight = (async (): Promise<CatalogSyncSummary> => {
    const syncedAt = new Date().toISOString();
    try {
      const [stdRes, allRes] = await Promise.all([
        fetch('https://openrouter.ai/api/v1/models', {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(18_000),
        }),
        fetch('https://openrouter.ai/api/v1/models?output_modalities=all', {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(18_000),
        }),
      ]);

      if (!stdRes.ok || !allRes.ok) {
        return {
          ok: false,
          syncedAt,
          standardCount: 0,
          allModalitiesCount: 0,
          totalCatalogModels: 0,
          verifiedFreeCount: 0,
          zeroPricedNonFreeCount: 0,
          discoveredCount: 0,
          updatedCount: 0,
          pricingChangedCount: 0,
          removedCount: 0,
          restoredCount: 0,
          initialCandidatesVerified: 0,
          initialCandidatesMissing: [],
          error: `OpenRouter catalogue returned HTTP ${!stdRes.ok ? stdRes.status : allRes.status}`,
        };
      }

      const [stdJson, allJson] = await Promise.all([
        stdRes.json() as Promise<{ data?: OpenRouterRawModel[] }>,
        allRes.json() as Promise<{ data?: OpenRouterRawModel[] }>,
      ]);

      const stdList = Array.isArray(stdJson.data) ? stdJson.data : [];
      const allList = Array.isArray(allJson.data) ? allJson.data : [];

      if (allList.length < 50 && stdList.length < 50) {
        return {
          ok: false,
          syncedAt,
          standardCount: stdList.length,
          allModalitiesCount: allList.length,
          totalCatalogModels: 0,
          verifiedFreeCount: 0,
          zeroPricedNonFreeCount: 0,
          discoveredCount: 0,
          updatedCount: 0,
          pricingChangedCount: 0,
          removedCount: 0,
          restoredCount: 0,
          initialCandidatesVerified: 0,
          initialCandidatesMissing: [],
          error: 'OpenRouter returned an unexpectedly small model list; keeping existing registry untouched.',
        };
      }

      const stdIds = new Set(stdList.map((m) => m.id).filter(Boolean));
      const mergedMap = new Map<string, { raw: OpenRouterRawModel; inStd: boolean; inAll: boolean }>();

      for (const m of stdList) {
        if (!m.id) continue;
        mergedMap.set(m.id, { raw: m, inStd: true, inAll: false });
      }
      for (const m of allList) {
        if (!m.id) continue;
        const prev = mergedMap.get(m.id);
        mergedMap.set(m.id, {
          raw: m,
          inStd: prev?.inStd || stdIds.has(m.id),
          inAll: true,
        });
      }

      const existingRes = await pool
        .query<Record<string, unknown>>(`SELECT * FROM openrouter_model_registry`)
        .catch(() => ({ rows: [] as Array<Record<string, unknown>> }));
      const existingById = new Map<string, OpenRouterRegistryRecord>();
      for (const row of existingRes.rows) {
        const mapped = mapRegistryRow(row);
        existingById.set(mapped.modelId, mapped);
      }

      let verifiedFreeCount = 0;
      let zeroPricedNonFreeCount = 0;
      let discoveredCount = 0;
      let updatedCount = 0;
      let pricingChangedCount = 0;
      let removedCount = 0;
      let restoredCount = 0;

      const controlCfg = await getAiControlConfig(pool).catch(() => null);
      const fallbackOrderLower = new Map<string, number>();
      if (controlCfg?.fallbackOrder) {
        controlCfg.fallbackOrder.forEach((id, idx) => fallbackOrderLower.set(id.toLowerCase(), idx + 1));
      }

      // Persist all free variants, initial candidates, and $0 non-:free candidates (so admin sees transparent flags without bloating DB with 700+ paid-only models, though if a paid model was previously tracked in registry we also reconcile it!)
      for (const [modelId, item] of mergedMap.entries()) {
        const m = item.raw;
        const pricing = analyzeOpenRouterPricing(m.pricing, modelId);
        const isInitial = INITIAL_CANDIDATE_IDS.has(modelId.toLowerCase());
        const existing = existingById.get(modelId);

        if (pricing.freeVerified) verifiedFreeCount += 1;
        else if (pricing.isZeroPriced) zeroPricedNonFreeCount += 1;

        const shouldTrack =
          pricing.freeVerified ||
          pricing.isZeroPriced ||
          isInitial ||
          isFreeVariantSlug(modelId) ||
          Boolean(existing);

        if (!shouldTrack) continue;

        const inputModalities = Array.isArray(m.architecture?.input_modalities) && m.architecture.input_modalities.length
          ? m.architecture.input_modalities.map(String)
          : ['text'];
        const outputModalities = Array.isArray(m.architecture?.output_modalities) && m.architecture.output_modalities.length
          ? m.architecture.output_modalities.map(String)
          : ['text'];
        const supportedParameters = Array.isArray(m.supported_parameters) ? m.supported_parameters.map(String) : [];
        const contextLength = Math.max(0, Math.round(Number(m.context_length || 0)));
        const displayName = String(m.name || modelId);
        const providerSlug = modelId.includes('/') ? modelId.split('/')[0] : 'openrouter';
        const description = String(m.description || '').slice(0, 1200);

        const classified = classifyModelContractAndTasks({
          modelId,
          name: displayName,
          description,
          inputModalities,
          outputModalities,
          supportedParameters,
          contextLength,
        });

        let nextStatus: RegistryModelStatus = existing?.status || 'AVAILABLE';
        let adminEnabled = existing ? existing.adminEnabled : true;
        if (!pricing.freeVerified && pricing.isFreeVariant) {
          // Model claims :free or previously was free, but pricing fields > 0
          nextStatus = 'NO_LONGER_FREE';
          adminEnabled = false;
        } else if (!pricing.freeVerified && !pricing.isZeroPriced && existing) {
          nextStatus = 'NO_LONGER_FREE';
          adminEnabled = false;
        } else if (existing && (existing.status === 'EXPIRED_REMOVED' || existing.status === 'NO_LONGER_FREE') && pricing.freeVerified) {
          nextStatus = 'AVAILABLE';
          adminEnabled = true;
          restoredCount += 1;
          await insertAuditEvent(pool, 'RESTORED', modelId, `Model ${modelId} reappeared as verified free.`, {
            reason,
          });
        }

        if (!existing) {
          discoveredCount += 1;
          await insertAuditEvent(
            pool,
            'DISCOVERED',
            modelId,
            `Discovered ${pricing.freeVerified ? 'verified FREE' : pricing.isZeroPriced ? '$0 unverified' : 'non-free'} model (${classified.apiContract}) via OpenRouter catalogue.`,
            {
              reason,
              inStandardEndpoint: item.inStd,
              inAllModalitiesEndpoint: item.inAll,
              inputModalities,
              outputModalities,
              pricing: pricing.pricingNormalized,
            }
          );
        } else {
          if (existing.freeVerified && !pricing.freeVerified) {
            pricingChangedCount += 1;
            await insertAuditEvent(
              pool,
              'PRICING_CHANGED',
              modelId,
              `Pricing changed for ${modelId}: no longer verified free (${pricing.nonZeroFields.join(', ')}). Disabled automatically.`,
              { oldPricing: existing.pricingJson, newPricing: pricing.pricingNormalized, reason }
            );
          } else {
            const capsChanged =
              JSON.stringify(existing.inputModalities) !== JSON.stringify(inputModalities) ||
              JSON.stringify(existing.outputModalities) !== JSON.stringify(outputModalities) ||
              existing.contextLength !== contextLength ||
              JSON.stringify(existing.supportedParameters) !== JSON.stringify(supportedParameters);
            if (capsChanged) {
              updatedCount += 1;
              await insertAuditEvent(
                pool,
                'CAPABILITIES_UPDATED',
                modelId,
                `Metadata/capabilities updated for ${modelId} (ctx=${contextLength}, in=${inputModalities.join(',')}, out=${outputModalities.join(',')}).`,
                {
                  previous: {
                    inputModalities: existing.inputModalities,
                    outputModalities: existing.outputModalities,
                    contextLength: existing.contextLength,
                  },
                  current: { inputModalities, outputModalities, contextLength },
                }
              );
            }
          }
        }

        const fbPrio = existing?.fallbackPriority ?? fallbackOrderLower.get(modelId.toLowerCase()) ?? (isInitial ? 25 : 100);

        await pool.query(
          `INSERT INTO openrouter_model_registry (
             model_id, display_name, provider_slug, description,
             input_modalities, output_modalities, supported_parameters, context_length,
             pricing_json, is_free_variant, is_zero_priced, free_verified, free_verification_note,
             in_standard_endpoint, in_all_modalities_endpoint, is_initial_candidate,
             api_contract, task_capabilities, status, admin_enabled, fallback_priority,
             first_seen_at, last_seen_at, removed_at, updated_at
           )
           VALUES (
             $1,$2,$3,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8,$9::jsonb,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb,$19,$20,$21,NOW(),NOW(),NULL,NOW()
           )
           ON CONFLICT (model_id) DO UPDATE SET
             display_name = EXCLUDED.display_name,
             provider_slug = EXCLUDED.provider_slug,
             description = EXCLUDED.description,
             input_modalities = EXCLUDED.input_modalities,
             output_modalities = EXCLUDED.output_modalities,
             supported_parameters = EXCLUDED.supported_parameters,
             context_length = EXCLUDED.context_length,
             pricing_json = EXCLUDED.pricing_json,
             is_free_variant = EXCLUDED.is_free_variant,
             is_zero_priced = EXCLUDED.is_zero_priced,
             free_verified = EXCLUDED.free_verified,
             free_verification_note = EXCLUDED.free_verification_note,
             in_standard_endpoint = EXCLUDED.in_standard_endpoint,
             in_all_modalities_endpoint = EXCLUDED.in_all_modalities_endpoint,
             is_initial_candidate = EXCLUDED.is_initial_candidate,
             api_contract = EXCLUDED.api_contract,
             task_capabilities = EXCLUDED.task_capabilities,
             status = $19,
             admin_enabled = $20,
             last_seen_at = NOW(),
             removed_at = NULL,
             updated_at = NOW()`,
          [
            modelId,
            displayName.slice(0, 200),
            providerSlug,
            description,
            JSON.stringify(inputModalities),
            JSON.stringify(outputModalities),
            JSON.stringify(supportedParameters),
            contextLength,
            JSON.stringify(pricing.pricingNormalized),
            pricing.isFreeVariant,
            pricing.isZeroPriced,
            pricing.freeVerified,
            pricing.note,
            item.inStd,
            item.inAll,
            isInitial,
            classified.apiContract,
            JSON.stringify(classified.taskCapabilities),
            nextStatus,
            adminEnabled,
            fbPrio,
          ]
        );
      }

      // Detect removed/expired models previously in registry (keep historical test records intact!)
      for (const existing of existingById.values()) {
        if (!mergedMap.has(existing.modelId) && existing.status !== 'EXPIRED_REMOVED') {
          removedCount += 1;
          await pool
            .query(
              `UPDATE openrouter_model_registry
               SET status = 'EXPIRED_REMOVED',
                   free_verified = false,
                   removed_at = NOW(),
                   updated_at = NOW()
               WHERE model_id = $1`,
              [existing.modelId]
            )
            .catch(() => {});
          await insertAuditEvent(
            pool,
            'REMOVED_FROM_CATALOG',
            existing.modelId,
            `Model ${existing.modelId} was removed from live OpenRouter catalogue; marked EXPIRED_REMOVED while preserving test history.`,
            { reason, previousStatus: existing.status }
          );
        }
      }

      const initialCandidatesMissing: string[] = [];
      let initialCandidatesVerified = 0;
      for (const c of INITIAL_OPENROUTER_CANDIDATES) {
        const live = mergedMap.get(c.modelId);
        if (!live) {
          initialCandidatesMissing.push(c.modelId);
        } else {
          const p = analyzeOpenRouterPricing(live.raw.pricing, c.modelId);
          if (p.freeVerified) initialCandidatesVerified += 1;
        }
      }

      await saveAiControlConfig(pool, { lastCatalogSyncAt: syncedAt });
      invalidateRegistryModelsCache();

      return {
        ok: true,
        syncedAt,
        standardCount: stdList.length,
        allModalitiesCount: allList.length,
        totalCatalogModels: mergedMap.size,
        verifiedFreeCount,
        zeroPricedNonFreeCount,
        discoveredCount,
        updatedCount,
        pricingChangedCount,
        removedCount,
        restoredCount,
        initialCandidatesVerified,
        initialCandidatesMissing,
      };
    } catch (err) {
      return {
        ok: false,
        syncedAt,
        standardCount: 0,
        allModalitiesCount: 0,
        totalCatalogModels: 0,
        verifiedFreeCount: 0,
        zeroPricedNonFreeCount: 0,
        discoveredCount: 0,
        updatedCount: 0,
        pricingChangedCount: 0,
        removedCount: 0,
        restoredCount: 0,
        initialCandidatesVerified: 0,
        initialCandidatesMissing: [],
        error: err instanceof Error ? err.message.slice(0, 180) : 'OpenRouter sync error',
      };
    } finally {
      catalogSyncInFlight = null;
    }
  })();

  return catalogSyncInFlight;
}

let registryCache: { rows: OpenRouterRegistryRecord[]; loadedAt: number } | null = null;

export function invalidateRegistryModelsCache(): void {
  registryCache = null;
}

export async function listRegistryModels(
  pool: Pool,
  filters?: {
    onlyFreeVerified?: boolean;
    excludeRemoved?: boolean;
    status?: string;
    contract?: string;
    task?: string;
    search?: string;
  }
): Promise<OpenRouterRegistryRecord[]> {
  const now = Date.now();
  let allRows: OpenRouterRegistryRecord[];
  if (registryCache && now - registryCache.loadedAt < 15_000) {
    allRows = registryCache.rows;
  } else {
    const res = await pool
      .query<Record<string, unknown>>(
        `SELECT *
         FROM openrouter_model_registry
         ORDER BY
           CASE WHEN status = 'HEALTHY' THEN 0 WHEN status = 'AVAILABLE' THEN 1 WHEN status IN ('DEGRADED','RATE_LIMITED') THEN 2 ELSE 3 END,
           preferred_rank ASC NULLS LAST,
           fallback_priority ASC,
           is_initial_candidate DESC,
           last_latency_ms ASC NULLS LAST,
           model_id ASC`
      )
      .catch(() => ({ rows: [] as Array<Record<string, unknown>> }));
    allRows = res.rows.map(mapRegistryRow);
    registryCache = { rows: allRows, loadedAt: now };
  }

  if (
    !filters ||
    (!filters.onlyFreeVerified &&
      !filters.excludeRemoved &&
      (!filters.status || filters.status === 'all') &&
      (!filters.contract || filters.contract === 'all') &&
      (!filters.task || filters.task === 'all') &&
      (!filters.search || !filters.search.trim()))
  ) {
    return allRows;
  }

  const q = filters.search?.trim().toLowerCase() || '';
  return allRows.filter((m) => {
    if (filters.onlyFreeVerified && !m.freeVerified) return false;
    if (filters.excludeRemoved && m.status === 'EXPIRED_REMOVED') return false;
    if (filters.status && filters.status !== 'all' && m.status !== filters.status) return false;
    if (filters.contract && filters.contract !== 'all' && m.apiContract !== filters.contract) return false;
    if (filters.task && filters.task !== 'all' && !m.taskCapabilities.includes(filters.task as AiTaskType)) return false;
    if (q && !m.modelId.toLowerCase().includes(q) && !m.displayName.toLowerCase().includes(q)) return false;
    return true;
  });
}

export async function getRegistryModel(pool: Pool, modelId: string): Promise<OpenRouterRegistryRecord | null> {
  const cached = registryCache && Date.now() - registryCache.loadedAt < 15_000 ? registryCache.rows : null;
  if (cached) {
    const hit = cached.find((m) => m.modelId === modelId);
    if (hit) return hit;
  }
  const res = await pool
    .query<Record<string, unknown>>(`SELECT * FROM openrouter_model_registry WHERE model_id = $1 LIMIT 1`, [modelId])
    .catch(() => ({ rows: [] as Array<Record<string, unknown>> }));
  return res.rows[0] ? mapRegistryRow(res.rows[0]) : null;
}

export async function updateRegistryModelAdminConfig(
  pool: Pool,
  modelId: string,
  patch: { adminEnabled?: boolean; preferredRank?: number | null; fallbackPriority?: number }
): Promise<OpenRouterRegistryRecord | null> {
  const existing = await getRegistryModel(pool, modelId);
  if (!existing) return null;

  const adminEnabled = patch.adminEnabled !== undefined ? patch.adminEnabled : existing.adminEnabled;
  const preferredRank =
    patch.preferredRank !== undefined
      ? patch.preferredRank === null
        ? null
        : Math.max(1, Math.min(100, Math.round(patch.preferredRank)))
      : existing.preferredRank;
  const fallbackPriority =
    patch.fallbackPriority !== undefined
      ? Math.max(1, Math.min(1000, Math.round(patch.fallbackPriority)))
      : existing.fallbackPriority;

  let nextStatus = existing.status;
  if (patch.adminEnabled === false && existing.status !== 'EXPIRED_REMOVED' && existing.status !== 'NO_LONGER_FREE') {
    nextStatus = 'DISABLED_BY_ADMIN';
  } else if (patch.adminEnabled === true && existing.status === 'DISABLED_BY_ADMIN') {
    nextStatus = 'AVAILABLE';
  }

  const res = await pool.query<Record<string, unknown>>(
    `UPDATE openrouter_model_registry
     SET admin_enabled = $1,
         preferred_rank = $2,
         fallback_priority = $3,
         status = $4,
         updated_at = NOW()
     WHERE model_id = $5
     RETURNING *`,
    [adminEnabled, preferredRank, fallbackPriority, nextStatus, modelId]
  );
  invalidateRegistryModelsCache();

  await insertAuditEvent(pool, 'ADMIN_CONFIG_UPDATED', modelId, `Admin updated ${modelId}: enabled=${adminEnabled}, prefRank=${preferredRank ?? 'none'}, fallback=${fallbackPriority}`, {
    adminEnabled,
    preferredRank,
    fallbackPriority,
  });

  return res.rows[0] ? mapRegistryRow(res.rows[0]) : null;
}

export async function verifySingleModelAgainstOpenRouterCatalog(
  pool: Pool,
  modelId: string
): Promise<{ existsInLiveCatalog: boolean; freeVerified: boolean; note: string }> {
  const summary = await syncOpenRouterCatalog(pool, `verify_404:${modelId}`);
  const row = await getRegistryModel(pool, modelId);
  if (!summary.ok) {
    return {
      existsInLiveCatalog: Boolean(row && row.status !== 'EXPIRED_REMOVED'),
      freeVerified: Boolean(row?.freeVerified),
      note: summary.error || 'Could not recheck live catalogue.',
    };
  }
  if (!row || row.status === 'EXPIRED_REMOVED') {
    return {
      existsInLiveCatalog: false,
      freeVerified: false,
      note: 'Model is no longer present in live OpenRouter catalogue.',
    };
  }
  return {
    existsInLiveCatalog: true,
    freeVerified: row.freeVerified,
    note: row.freeVerificationNote,
  };
}
