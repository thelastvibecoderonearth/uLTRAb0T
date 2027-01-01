import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import type { Pool } from 'pg';
import { cleanEnv, decryptWorkerSecret, resolvePublicAppUrl } from './neon-auth-state.js';
import {
  estimateModelUsdCost,
  evaluateAiBudgetGate,
  getAiControlConfig,
  getKeyWaitSlotDelayMs,
  isFreeVariantSlug,
  isProviderAllowedUnderFreeMode,
  recordAiUsageTelemetry,
  recordOpenRouterCall,
  resolveOpenRouterApiKeys,
  trackKeyInFlight,
  type AiUsageFeature,
} from './openrouter-quota.js';
import {
  listRegistryModels,
  type AiTaskType,
  type OpenRouterRegistryRecord,
} from './openrouter-catalog.js';
import {
  detectAiTaskType,
  recordUserModelSwitch,
  selectRankedCandidatesForTask,
  type PromptComplexity,
} from './ai-selector.js';

const gatewayDepthStorage = new AsyncLocalStorage<number>();
const MAX_GATEWAY_RECURSION_DEPTH = 2;

const memoryResponseCache = new Map<string, { text: string; modelId: string; expiresAt: number }>();
const inFlightGatewayRequests = new Map<string, Promise<GatewayChatResult>>();
let activeAiRequests = 0;

export function getActiveAiRequestCount(): number {
  return activeAiRequests;
}

export function buildInFlightDedupKey(req: GatewayChatRequest): string | null {
  if (req.skipDedup) return null;
  const userScope = req.userId || 'anon';
  const lastMsg = req.messages[req.messages.length - 1];
  const lastContent = typeof lastMsg?.content === 'string' ? lastMsg.content.trim() : '';
  if (!lastContent || lastContent.length < 2) return null;
  const digest = crypto
    .createHash('sha256')
    .update(JSON.stringify([userScope, req.feature, req.preferredModelId || '', req.messages.length, lastContent.slice(0, 400)]))
    .digest('hex')
    .slice(0, 24);
  return `${userScope}:${req.feature}:${digest}`;
}

export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 3.8));
}

export function estimateMessagesTokens(
  messages: Array<{ role: string; content: unknown }>
): number {
  let total = 12;
  for (const m of messages) {
    total += 6;
    if (typeof m.content === 'string') {
      total += estimateTextTokens(m.content);
    } else if (Array.isArray(m.content)) {
      for (const part of m.content) {
        if (typeof part === 'string') {
          total += estimateTextTokens(part);
        } else if (part && typeof part === 'object') {
          const p = part as Record<string, unknown>;
          if (typeof p.text === 'string') total += estimateTextTokens(p.text);
          else if (p.type === 'image_url') total += 280;
          else if (p.type === 'input_audio') total += 400;
          else if (p.type === 'video_url') total += 650;
          else total += 60;
        }
      }
    }
  }
  return total;
}

export function classifyPromptComplexity(params: {
  text?: string;
  feature?: AiUsageFeature;
  hasDocument?: boolean;
  hasMedia?: boolean;
  historyCount?: number;
}): PromptComplexity {
  if (params.feature === 'translate') return 'translation';
  if (params.feature === 'summarize') return 'summarization';
  if (params.hasDocument) return 'document_qa';

  const raw = (params.text || '').trim();
  if (!raw) return params.hasMedia ? 'standard_chat' : 'simple_greeting';

  if (
    /```|\b(?:function|const |let |import |export |SELECT |CREATE TABLE|npm |typescript|javascript|python|sql|docker|regex|stack trace|bug|compile|debug|api endpoint)\b/i.test(
      raw
    )
  ) {
    return 'coding_technical';
  }

  const wordCount = raw.split(/\s+/).filter(Boolean).length;
  const isGreetingLike =
    wordCount <= 6 &&
    raw.length <= 45 &&
    !params.hasMedia &&
    !/\b(?:why|how|explain|compare|analyze|summarize|plan|strategy|calculate|write a|draft)\b/i.test(raw);
  if (isGreetingLike) return 'simple_greeting';

  if (
    raw.length >= 220 ||
    (params.historyCount ?? 0) >= 12 ||
    /\b(?:step[- ]by[- ]step|analyze|architecture|trade[- ]offs|compare|reason|prove|derive|strategy|diagnose|detailed|comprehensive)\b/i.test(
      raw
    )
  ) {
    return 'complex_reasoning';
  }

  return 'standard_chat';
}

export function resolveOptimalMaxTokens(
  complexity: PromptComplexity,
  configuredDefault: number,
  requestedMax?: number
): number {
  const defaultCap = Math.max(120, Math.round(configuredDefault || 360));
  const complexityCap =
    complexity === 'simple_greeting'
      ? Math.min(defaultCap, 120)
      : complexity === 'translation'
        ? Math.min(defaultCap, 240)
        : complexity === 'summarization'
          ? Math.min(defaultCap, 260)
          : defaultCap;
  const target = requestedMax !== undefined ? Math.min(requestedMax, complexityCap) : complexityCap;
  return Math.max(64, Math.min(defaultCap, Math.round(target)));
}

export function buildResponseCacheKey(parts: {
  scope: string;
  userId?: string | null;
  prompt: string;
  contextHash?: string | null;
}): string {
  const digest = crypto
    .createHash('sha256')
    .update(
      JSON.stringify([
        parts.scope,
        parts.userId || '',
        parts.prompt.trim().toLowerCase(),
        parts.contextHash || '',
      ])
    )
    .digest('hex');
  return `${parts.scope}:${digest}`;
}

export async function getCachedAiResponse(
  pool: Pool,
  cacheKey: string
): Promise<{ text: string; modelId: string } | null> {
  const now = Date.now();
  const memHit = memoryResponseCache.get(cacheKey);
  if (memHit && memHit.expiresAt > now) {
    void pool
      .query(`UPDATE ai_response_cache SET hit_count = hit_count + 1 WHERE cache_key = $1`, [cacheKey])
      .catch(() => {});
    return { text: memHit.text, modelId: memHit.modelId };
  }
  if (memHit && memHit.expiresAt <= now) {
    memoryResponseCache.delete(cacheKey);
  }

  const res = await pool
    .query<{ response_text: string; model_id: string | null }>(
      `UPDATE ai_response_cache
       SET hit_count = hit_count + 1
       WHERE cache_key = $1 AND expires_at > NOW()
       RETURNING response_text, model_id`,
      [cacheKey]
    )
    .catch(() => ({ rows: [] as Array<{ response_text: string; model_id: string | null }> }));

  if (!res.rows[0]?.response_text) return null;
  const out = {
    text: res.rows[0].response_text,
    modelId: res.rows[0].model_id || 'cache',
  };
  if (memoryResponseCache.size > 500) {
    const firstKey = memoryResponseCache.keys().next().value;
    if (firstKey) memoryResponseCache.delete(firstKey);
  }
  memoryResponseCache.set(cacheKey, {
    ...out,
    expiresAt: now + 30 * 60_000,
  });
  return out;
}

export async function setCachedAiResponse(
  pool: Pool,
  params: {
    cacheKey: string;
    scope: string;
    userId?: string | null;
    modelId: string;
    promptText: string;
    contextHash?: string | null;
    responseText: string;
    ttlSeconds?: number;
    tokensSaved?: number;
  }
): Promise<void> {
  const ttlSec = Math.max(60, Math.min(30 * 86_400, params.ttlSeconds ?? 86_400));
  const promptHash = crypto.createHash('sha256').update(params.promptText).digest('hex');

  if (memoryResponseCache.size > 500) {
    const firstKey = memoryResponseCache.keys().next().value;
    if (firstKey) memoryResponseCache.delete(firstKey);
  }
  memoryResponseCache.set(params.cacheKey, {
    text: params.responseText,
    modelId: params.modelId,
    expiresAt: Date.now() + Math.min(ttlSec * 1000, 30 * 60_000),
  });

  await pool
    .query(
      `INSERT INTO ai_response_cache (
         cache_key, scope, user_id, model_id, prompt_hash, context_hash, response_text, tokens_saved, expires_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW() + make_interval(secs => $9))
       ON CONFLICT (cache_key) DO UPDATE SET
         response_text = EXCLUDED.response_text,
         model_id = EXCLUDED.model_id,
         tokens_saved = EXCLUDED.tokens_saved,
         expires_at = EXCLUDED.expires_at`,
      [
        params.cacheKey,
        params.scope.slice(0, 40),
        params.userId || null,
        params.modelId.slice(0, 140),
        promptHash,
        params.contextHash || null,
        params.responseText,
        Math.max(10, Math.round(params.tokensSaved ?? estimateTextTokens(params.promptText + params.responseText))),
        ttlSec,
      ]
    )
    .catch(() => {});
}

// Local gateway cooldown tracking (prevents repeated failures per key+model)
const gatewayCooldowns = new Map<string, { until: number; reason: string }>();

function gwKeyFp(apiKey: string): string {
  const t = apiKey.trim();
  return t.length > 10 ? `${t.slice(0, 4)}..${t.slice(-8)}` : t;
}

function gwCooldownKey(apiKey: string, model: string): string {
  return `${gwKeyFp(apiKey)}::${model.toLowerCase()}`;
}

export function isGatewayModelCoolingDown(apiKey: string, model: string): boolean {
  const entry = gatewayCooldowns.get(gwCooldownKey(apiKey, model));
  if (!entry) return false;
  if (entry.until <= Date.now()) {
    gatewayCooldowns.delete(gwCooldownKey(apiKey, model));
    return false;
  }
  return true;
}

export function markGatewayModelCooldown(apiKey: string, model: string, durationMs: number, reason: string): void {
  if (gatewayCooldowns.size > 1500) {
    const now = Date.now();
    for (const [k, v] of gatewayCooldowns) {
      if (v.until <= now) gatewayCooldowns.delete(k);
    }
  }
  gatewayCooldowns.set(gwCooldownKey(apiKey, model), { until: Date.now() + durationMs, reason });
}

function extractGatewayChoiceText(choice: unknown): string {
  if (!choice || typeof choice !== 'object') return '';
  const c = choice as { message?: { content?: unknown }; text?: unknown };
  const raw = c.message?.content;
  if (typeof raw === 'string') return raw.trim();
  if (Array.isArray(raw)) {
    const joined = raw
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && 'text' in part && typeof (part as { text?: unknown }).text === 'string') {
          return (part as { text: string }).text;
        }
        return '';
      })
      .join('\n')
      .trim();
    if (joined) return joined;
  }
  if (typeof c.text === 'string' && c.text.trim()) return c.text.trim();
  return '';
}

export interface OpenRouterJsonSchemaFormat {
  type: 'json_schema';
  json_schema: {
    name: string;
    strict: true;
    schema: Record<string, unknown>;
  };
}

export function isUnsupportedStructuredParamError(status: number, bodyText: string): boolean {
  if (status !== 400 && status !== 404 && status !== 422) return false;
  return /no endpoints found|does not support|not supported|unsupported parameter|unknown.*plugin|response[-_ ]?format|structured[-_ ]?output|require[-_ ]?parameters|response[-_ ]?healing|json[-_ ]?schema/i.test(
    bodyText
  );
}

export function parseStructuredJson<T = Record<string, unknown>>(raw: string): T | null {
  const trimmed = (raw || '').trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    // Strip optional markdown code fences or surrounding prose when a fallback model lacks strict mode
  }
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(unfenced) as T;
  } catch {
    // Try extracting the outermost JSON object/array
  }
  const objStart = unfenced.indexOf('{');
  const objEnd = unfenced.lastIndexOf('}');
  if (objStart >= 0 && objEnd > objStart) {
    try {
      return JSON.parse(unfenced.slice(objStart, objEnd + 1)) as T;
    } catch {
      // fall through
    }
  }
  const arrStart = unfenced.indexOf('[');
  const arrEnd = unfenced.lastIndexOf(']');
  if (arrStart >= 0 && arrEnd > arrStart) {
    try {
      return JSON.parse(unfenced.slice(arrStart, arrEnd + 1)) as T;
    } catch {
      // fall through
    }
  }
  return null;
}

export function buildOpenRouterChatBody(params: {
  model: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: unknown }>;
  maxTokens: number;
  temperature?: number;
  responseFormat?: OpenRouterJsonSchemaFormat;
  requireParameters?: boolean;
  responseHealing?: boolean;
  useStructured?: boolean;
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: params.model,
    messages: params.messages,
    max_tokens: params.maxTokens,
    ...(params.temperature !== undefined ? { temperature: params.temperature } : {}),
  };
  if (params.responseFormat && params.useStructured !== false) {
    body.response_format = params.responseFormat;
    if (params.requireParameters !== false) {
      body.provider = { require_parameters: true };
    }
    if (params.responseHealing !== false) {
      body.plugins = [{ id: 'response-healing' }];
    }
  }
  return body;
}

export interface GatewayChatRequest {
  feature: AiUsageFeature;
  userId?: string | null;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: unknown }>;
  explicitTask?: AiTaskType;
  complexity?: PromptComplexity;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  preferredModelId?: string | null;
  responseFormat?: OpenRouterJsonSchemaFormat;
  requireParameters?: boolean;
  responseHealing?: boolean;
  cacheKey?: string;
  cacheScope?: string;
  cacheTtlSeconds?: number;
  contextHash?: string | null;
  skipDedup?: boolean;
  validateReply?: (reply: string) => boolean;
}

export interface GatewayChatResult {
  ok: boolean;
  text?: string;
  parsedJson?: unknown;
  usedStructuredOutput?: boolean;
  modelId?: string;
  providerName?: string;
  cached?: boolean;
  blockedByBudget?: boolean;
  promptTokens?: number;
  completionTokens?: number;
  estimatedCostUsd?: number;
  isFree?: boolean;
  latencyMs: number;
  error?: string;
  attempts: Array<{ provider: string; model: string; ok: boolean; latencyMs: number; error?: string }>;
}

/**
 * Single centralized OpenRouter & AI completion gateway.
 * Enforces: recursion guard, safe TTL cache, spending/request budgets, verified $0 free-only rules,
 * prompt complexity routing, active 10 + reserve key rotation, model cooldowns, and unified telemetry.
 */
export async function executeOpenRouterGateway(
  pool: Pool,
  req: GatewayChatRequest
): Promise<GatewayChatResult> {
  const startedAt = Date.now();
  const depth = gatewayDepthStorage.getStore() ?? 0;
  if (depth >= MAX_GATEWAY_RECURSION_DEPTH) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      error: 'Blocked recursive AI gateway call to protect credits and quota.',
      attempts: [],
    };
  }

  const dedupKey = buildInFlightDedupKey(req);
  if (dedupKey) {
    const existing = inFlightGatewayRequests.get(dedupKey);
    if (existing) {
      return existing;
    }
  }

  const runPromise = gatewayDepthStorage.run(depth + 1, async () => {
    activeAiRequests += 1;
    try {
    const controlCfg = await getAiControlConfig(pool);
    const estInputTokens = estimateMessagesTokens(req.messages);

    // 1. Check safe response cache first (0 tokens & 0 API requests)
    if (req.cacheKey && controlCfg.responseCacheEnabled) {
      const hit = await getCachedAiResponse(pool, req.cacheKey);
      const cachedParsed = req.responseFormat && hit ? parseStructuredJson(hit.text) : undefined;
      if (
        hit &&
        (!req.responseFormat || cachedParsed !== null) &&
        (!req.validateReply || req.validateReply(hit.text))
      ) {
        const latencyMs = Date.now() - startedAt;
        void recordAiUsageTelemetry(pool, {
          userId: req.userId,
          modelId: hit.modelId,
          feature: req.feature,
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
          isFree: true,
          status: 'ok',
          latencyMs,
          cached: true,
        });
        return {
          ok: true,
          text: hit.text,
          ...(req.responseFormat ? { parsedJson: cachedParsed } : {}),
          modelId: hit.modelId,
          providerName: 'Response Cache',
          cached: true,
          isFree: true,
          estimatedCostUsd: 0,
          latencyMs,
          attempts: [{ provider: 'cache', model: hit.modelId, ok: true, latencyMs }],
        };
      }
    }

    const lastUserMsg = [...req.messages].reverse().find((m) => m.role === 'user');
    const lastUserText = typeof lastUserMsg?.content === 'string' ? lastUserMsg.content : '';
    const complexity =
      req.complexity ??
      classifyPromptComplexity({
        text: lastUserText,
        feature: req.feature,
        historyCount: Math.max(0, req.messages.length - 2),
      });

    const task =
      req.explicitTask ??
      detectAiTaskType({
        text: lastUserText,
        hasDocument: req.feature === 'document',
      });

    const [selector, registryAll, openrouterKeys, publicAppUrl] = await Promise.all([
      selectRankedCandidatesForTask(pool, {
        task,
        complexity,
        estimatedInputTokens: estInputTokens,
        userId: req.userId || undefined,
        requireChatEndpoint: true,
      }),
      listRegistryModels(pool, { excludeRemoved: false }).catch(() => [] as OpenRouterRegistryRecord[]),
      resolveOpenRouterApiKeys(pool).catch(() => [] as string[]),
      resolvePublicAppUrl(pool).catch(() => 'https://ultimatebot.vercel.app'),
    ]);

    const regMap = new Map(registryAll.map((r) => [r.modelId.toLowerCase(), r]));
    const enforceFree = controlCfg.freeOnlyMode || !controlCfg.allowPaidFallback;

    const rawCandidates = Array.from(
      new Set([
        ...(req.preferredModelId ? [req.preferredModelId] : []),
        ...selector.candidateIds,
        ...(enforceFree
          ? [
              'nvidia/nemotron-3.5-super-vl:free',
              'google/gemma-4-26b-a4b-it:free',
              'liquid/lfm-3-1.7b:free',
              'google/gemma-4-31b-it:free',
              'openrouter/free',
              'nvidia/nemotron-3.5-lightning:free',
            ]
          : []),
      ])
    ).filter((m) => {
      if (!controlCfg.useOpenRouterFreeRouter && m.toLowerCase() === 'openrouter/free') return false;
      const reg = regMap.get(m.toLowerCase());
      if (enforceFree) {
        if (!isFreeVariantSlug(m)) return false;
        if (reg && (!reg.freeVerified || reg.status === 'NO_LONGER_FREE' || reg.status === 'EXPIRED_REMOVED')) {
          return false;
        }
      }
      if (reg && (!reg.adminEnabled || reg.status === 'DISABLED_BY_ADMIN' || reg.status === 'EXPIRED_REMOVED' || reg.status === 'UNSUPPORTED')) {
        return false;
      }
      return true;
    });

    // When a JSON Schema is requested, prioritize models that advertise OpenRouter structured_outputs support
    const orderedByCapability = req.responseFormat
      ? [
          ...rawCandidates.filter((m) => regMap.get(m.toLowerCase())?.supportedParameters.includes('structured_outputs')),
          ...rawCandidates.filter((m) => !regMap.get(m.toLowerCase())?.supportedParameters.includes('structured_outputs')),
        ]
      : rawCandidates;

    const candidateModels = orderedByCapability.slice(0, controlCfg.singleModelLock ? 1 : 8);

    // Budget gatekeeper before sending any external OpenRouter call
    const firstModel = candidateModels[0] || '';
    const firstReg = regMap.get(firstModel.toLowerCase());
    const firstIsFree = Boolean(firstModel && isFreeVariantSlug(firstModel) && (!firstReg || firstReg.freeVerified));
    const preGate = await evaluateAiBudgetGate(pool, {
      feature: req.feature,
      userId: req.userId,
      modelId: firstModel || null,
      isFreeRequest: firstIsFree,
      estimatedInputTokens: estInputTokens,
    });

    if (!preGate.allowed) {
      void recordAiUsageTelemetry(pool, {
        userId: req.userId,
        modelId: firstModel || 'budget-guard',
        feature: req.feature,
        promptTokens: estInputTokens,
        completionTokens: 0,
        estimatedCostUsd: 0,
        isFree: firstIsFree,
        status: 'blocked',
        latencyMs: Date.now() - startedAt,
        errorReason: preGate.reason,
      });
      return {
        ok: false,
        blockedByBudget: true,
        latencyMs: Date.now() - startedAt,
        error: preGate.reason || 'Blocked by AI spending controller.',
        attempts: [],
      };
    }

    const attempts: GatewayChatResult['attempts'] = [];
    const maxTokens = resolveOptimalMaxTokens(
      complexity,
      controlCfg.maxOutputTokensDefault,
      req.maxTokens
    );
    const overallBudgetMs = Math.max(8_000, Math.min(25_000, req.timeoutMs ?? 18_000));
    const overallDeadline = startedAt + overallBudgetMs;

    if (openrouterKeys.length > 0 && candidateModels.length > 0) {
      const slotDelay = getKeyWaitSlotDelayMs(openrouterKeys);
      if (slotDelay > 0) await new Promise((r) => setTimeout(r, slotDelay));

      const maxCalls = controlCfg.singleModelLock ? 2 : 6;
      const failedModelsThisCall = new Set<string>();
      let callsSent = 0;

      for (const apiKey of openrouterKeys.slice(0, 3)) {
        if (callsSent >= maxCalls || Date.now() >= overallDeadline) break;
        const orderedModels = [
          ...candidateModels.filter((m) => !isGatewayModelCoolingDown(apiKey, m) && !failedModelsThisCall.has(m.toLowerCase())),
          ...candidateModels.filter((m) => isGatewayModelCoolingDown(apiKey, m) && !failedModelsThisCall.has(m.toLowerCase())),
        ].slice(0, controlCfg.singleModelLock ? 1 : 6);

        for (const model of orderedModels) {
          if (callsSent >= maxCalls) break;
          const remainingMs = overallDeadline - Date.now();
          if (remainingMs < 2_500) break;
          const perAttemptTimeoutMs = Math.max(
            2_500,
            Math.min(remainingMs, candidateModels.length > 1 ? 8_500 : 12_000)
          );
          const reg = regMap.get(model.toLowerCase()) || null;
          const isFreeModel = Boolean(isFreeVariantSlug(model) && (!reg || reg.freeVerified));
          const gate = await evaluateAiBudgetGate(pool, {
            feature: req.feature,
            userId: req.userId,
            modelId: model,
            isFreeRequest: isFreeModel,
            estimatedInputTokens: estInputTokens,
          });
          if (!gate.allowed) {
            attempts.push({ provider: 'OpenRouter', model, ok: false, latencyMs: 0, error: gate.reason });
            continue;
          }

          const supportsStructured =
            !reg ||
            reg.supportedParameters.length === 0 ||
            reg.supportedParameters.includes('structured_outputs');
          const tryStructuredFirst = Boolean(req.responseFormat) && (supportsStructured || req.requireParameters === true);

          callsSent += 1;
          const t0 = Date.now();
          trackKeyInFlight(apiKey, 1);
          try {
            let usedStructuredForAttempt = tryStructuredFirst;
            const sendAttempt = (useStructured: boolean, timeoutMs: number) =>
              fetch('https://openrouter.ai/api/v1/chat/completions', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${apiKey}`,
                  'HTTP-Referer': publicAppUrl,
                  'X-Title': 'Ultimate Bot',
                },
                body: JSON.stringify(
                  buildOpenRouterChatBody({
                    model,
                    messages: req.messages,
                    maxTokens,
                    temperature: req.temperature,
                    responseFormat: req.responseFormat,
                    requireParameters: req.requireParameters,
                    responseHealing: req.responseHealing,
                    useStructured,
                  })
                ),
                signal: AbortSignal.timeout(timeoutMs),
              });

            let res = await sendAttempt(usedStructuredForAttempt, perAttemptTimeoutMs);
            let stepMs = Date.now() - t0;

            if (!res.ok) {
              let errText = await res.text().catch(() => '');
              // If the chosen model/provider rejects response_format, require_parameters, or response-healing,
              // retry once without those extra fields (unless the caller strictly mandated requireParameters).
              if (
                usedStructuredForAttempt &&
                req.requireParameters !== true &&
                isUnsupportedStructuredParamError(res.status, errText) &&
                callsSent < maxCalls &&
                overallDeadline - Date.now() >= 3_500
              ) {
                callsSent += 1;
                usedStructuredForAttempt = false;
                res = await sendAttempt(false, Math.max(2_500, Math.min(overallDeadline - Date.now(), 8_000)));
                stepMs = Date.now() - t0;
                if (!res.ok) {
                  errText = await res.text().catch(() => '');
                }
              }

              if (!res.ok) {
                recordOpenRouterCall(res.status, errText, apiKey, pool);
                if (res.status === 429) {
                  markGatewayModelCooldown(apiKey, model, 60_000, 'rate_limit');
                } else if (res.status === 404 && !isUnsupportedStructuredParamError(res.status, errText)) {
                  markGatewayModelCooldown(apiKey, model, 60 * 60_000, 'not_found');
                  failedModelsThisCall.add(model.toLowerCase());
                } else if (res.status === 402) {
                  markGatewayModelCooldown(apiKey, model, 20 * 60_000, 'credit_limit');
                } else if (res.status >= 500) {
                  markGatewayModelCooldown(apiKey, model, 2 * 60_000, 'server_error');
                  failedModelsThisCall.add(model.toLowerCase());
                }
                const errSummary = `HTTP ${res.status}: ${errText.slice(0, 120)}`;
                attempts.push({ provider: 'OpenRouter', model, ok: false, latencyMs: stepMs, error: errSummary });
                void recordAiUsageTelemetry(pool, {
                  userId: req.userId,
                  modelId: model,
                  feature: req.feature,
                  promptTokens: 0,
                  completionTokens: 0,
                  estimatedCostUsd: 0,
                  isFree: isFreeModel,
                  apiKey,
                  status: 'error',
                  latencyMs: stepMs,
                  errorReason: errSummary,
                });
                if (res.status === 401 || res.status === 403) break;
                if (res.status === 429 && /per[- ]?day|daily|requests per day/i.test(errText)) break;
                // Brief exponential backoff for transient 429/5xx before trying next fallback candidate
                if ((res.status === 429 || res.status >= 500) && overallDeadline - Date.now() > 3_500) {
                  const backoffMs = Math.min(1_600, 250 * 2 ** Math.min(callsSent - 1, 3));
                  await new Promise((r) => setTimeout(r, backoffMs));
                }
                continue;
              }
            }

            recordOpenRouterCall(res.status, undefined, apiKey, pool);
            const json = (await res.json()) as {
              model?: string;
              choices?: Array<{ message?: { content?: unknown; reasoning?: unknown }; text?: unknown; finish_reason?: string }>;
              usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
            };
            const firstChoice = json.choices?.[0];
            const text = extractGatewayChoiceText(firstChoice);
            const parsedJson = req.responseFormat ? parseStructuredJson(text) : undefined;
            const failedJsonParse = Boolean(req.responseFormat && text && parsedJson === null);
            if (!text || failedJsonParse || (req.validateReply && !req.validateReply(text))) {
              const hasReasoningOnly = Boolean(
                !text &&
                  firstChoice?.message &&
                  typeof firstChoice.message.reasoning === 'string' &&
                  firstChoice.message.reasoning.trim().length > 0
              );
              const reasonTag = hasReasoningOnly
                ? 'reasoning_only_empty_content'
                : failedJsonParse
                  ? 'invalid_structured_json'
                  : 'empty_or_invalid_reply';
              markGatewayModelCooldown(
                apiKey,
                model,
                hasReasoningOnly ? 10 * 60_000 : failedJsonParse ? 60_000 : 2 * 60_000,
                reasonTag
              );
              failedModelsThisCall.add(model.toLowerCase());
              void pool
                .query(
                  `UPDATE openrouter_model_registry
                   SET fail_count = fail_count + 1, consecutive_failures = consecutive_failures + 1,
                       last_failure_reason = $1, cooldown_until = NOW() + INTERVAL '5 minutes', updated_at = NOW()
                   WHERE model_id = $2`,
                  [reasonTag, model]
                )
                .catch(() => {});
              void recordAiUsageTelemetry(pool, {
                userId: req.userId,
                modelId: model,
                feature: req.feature,
                promptTokens: json.usage?.prompt_tokens ?? estInputTokens,
                completionTokens: json.usage?.completion_tokens ?? 0,
                estimatedCostUsd: 0,
                isFree: isFreeModel,
                apiKey,
                status: 'error',
                latencyMs: stepMs,
                errorReason: reasonTag,
              });
              attempts.push({
                provider: 'OpenRouter',
                model,
                ok: false,
                latencyMs: stepMs,
                error: hasReasoningOnly
                  ? 'Model returned reasoning only with empty text'
                  : failedJsonParse
                    ? 'Model returned malformed JSON instead of matching schema'
                    : 'Empty or invalid reply',
              });
              continue;
            }

            const resolvedModel = json.model || model;
            const promptTokens = json.usage?.prompt_tokens ?? estInputTokens;
            const completionTokens = json.usage?.completion_tokens ?? estimateTextTokens(text);
            const resolvedReg = regMap.get(resolvedModel.toLowerCase()) || reg;
            const resolvedIsFree = Boolean(
              isFreeVariantSlug(resolvedModel) || (resolvedReg ? resolvedReg.freeVerified : isFreeModel)
            );
            const costUsd = estimateModelUsdCost({
              pricingJson: resolvedReg?.pricingJson,
              promptTokens,
              completionTokens,
              isFree: resolvedIsFree,
            });

            void pool
              .query(
                `UPDATE openrouter_model_registry
                 SET status = 'HEALTHY', last_success_at = NOW(), last_latency_ms = $1,
                     success_count = success_count + 1, consecutive_failures = 0, cooldown_until = NULL, updated_at = NOW()
                 WHERE model_id = $2`,
                [stepMs, model]
              )
              .catch(() => {});

            void recordAiUsageTelemetry(pool, {
              userId: req.userId,
              modelId: resolvedModel,
              feature: req.feature,
              promptTokens,
              completionTokens,
              totalTokens: json.usage?.total_tokens ?? promptTokens + completionTokens,
              estimatedCostUsd: costUsd,
              isFree: resolvedIsFree,
              apiKey,
              status: 'ok',
              latencyMs: stepMs,
            });

            if (callsSent > 1 && firstModel && model !== firstModel && req.userId) {
              void recordUserModelSwitch(pool, {
                userId: req.userId,
                fromModel: firstModel,
                toModel: model,
                task,
                reason: attempts[0]?.error || 'automatic_failover',
              });
            }

            if (req.cacheKey && controlCfg.responseCacheEnabled) {
              void setCachedAiResponse(pool, {
                cacheKey: req.cacheKey,
                scope: req.cacheScope || req.feature,
                userId: req.userId,
                modelId: resolvedModel,
                promptText: lastUserText || req.cacheKey,
                contextHash: req.contextHash,
                responseText: text,
                ttlSeconds: req.cacheTtlSeconds ?? 86_400,
                tokensSaved: promptTokens + completionTokens,
              });
            }

            attempts.push({ provider: 'OpenRouter', model: resolvedModel, ok: true, latencyMs: stepMs });
            return {
              ok: true,
              text,
              ...(req.responseFormat ? { parsedJson, usedStructuredOutput: usedStructuredForAttempt } : {}),
              modelId: resolvedModel,
              providerName: 'OpenRouter',
              cached: false,
              promptTokens,
              completionTokens,
              estimatedCostUsd: costUsd,
              isFree: resolvedIsFree,
              latencyMs: Date.now() - startedAt,
              attempts,
            };
          } catch (err) {
            const stepMs = Date.now() - t0;
            const msg = err instanceof Error ? err.message.slice(0, 120) : 'Request failed';
            if (perAttemptTimeoutMs >= 5_000) {
              markGatewayModelCooldown(apiKey, model, 90_000, 'timeout_or_network');
              void pool
                .query(
                  `UPDATE openrouter_model_registry
                   SET fail_count = fail_count + 1, consecutive_failures = consecutive_failures + 1,
                       last_failure_reason = $1, cooldown_until = NOW() + INTERVAL '90 seconds', updated_at = NOW()
                   WHERE model_id = $2`,
                  [msg.slice(0, 120), model]
                )
                .catch(() => {});
            }
            failedModelsThisCall.add(model.toLowerCase());
            void recordAiUsageTelemetry(pool, {
              userId: req.userId,
              modelId: model,
              feature: req.feature,
              promptTokens: 0,
              completionTokens: 0,
              estimatedCostUsd: 0,
              isFree: isFreeModel,
              apiKey,
              status: 'error',
              latencyMs: stepMs,
              errorReason: msg,
            });
            attempts.push({ provider: 'OpenRouter', model, ok: false, latencyMs: stepMs, error: msg });
          } finally {
            trackKeyInFlight(apiKey, -1);
          }
        }
      }
    }

    // Direct Gemini / Grok keys enabled by admin act as fallback if OpenRouter fails;
    // other paid providers only run when freeOnlyMode is off AND allowPaidFallback is on.
    const allowPaidCustom = !controlCfg.freeOnlyMode && controlCfg.allowPaidFallback;
    const provRes = await pool
      .query<{ id: string; name: string; provider_type: string; base_url: string; encrypted_api_key: string; default_model: string }>(
        allowPaidCustom
          ? `SELECT id::text AS id, name, provider_type, base_url, encrypted_api_key, default_model
             FROM ai_providers
             WHERE enabled = true AND provider_type <> 'openrouter'
             ORDER BY priority ASC
             LIMIT 4`
          : `SELECT id::text AS id, name, provider_type, base_url, encrypted_api_key, default_model
             FROM ai_providers
             WHERE enabled = true AND provider_type IN ('gemini', 'grok')
             ORDER BY priority ASC
             LIMIT 2`
      )
      .catch(() => ({ rows: [] as Array<{ id: string; name: string; provider_type: string; base_url: string; encrypted_api_key: string; default_model: string }> }));

    for (const p of provRes.rows) {
      const isDirectEnabled = p.provider_type === 'gemini' || p.provider_type === 'grok';
      if (!isDirectEnabled && !isProviderAllowedUnderFreeMode(p.provider_type, p.default_model, controlCfg.freeOnlyMode)) continue;
      let key = '';
      try {
        key = p.encrypted_api_key ? decryptWorkerSecret(p.encrypted_api_key) : '';
      } catch {
        key = '';
      }
      if (!key) {
        key =
          cleanEnv(`${p.provider_type.toUpperCase()}_API_KEY`) ||
          (p.provider_type === 'grok' ? cleanEnv('XAI_API_KEY') : '');
      }
      if (!key) continue;

      const gate = await evaluateAiBudgetGate(pool, {
        feature: req.feature,
        userId: req.userId,
        modelId: p.default_model,
        isFreeRequest: p.provider_type === 'gemini',
        estimatedInputTokens: estInputTokens,
      });
      if (!gate.allowed) {
        return {
          ok: false,
          blockedByBudget: true,
          latencyMs: Date.now() - startedAt,
          error: gate.reason,
          attempts,
        };
      }

      const t0 = Date.now();
      try {
        const base = p.base_url.trim().replace(/\/+$/, '');
        const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
          body: JSON.stringify({
            model: p.default_model,
            messages: req.messages,
            max_tokens: maxTokens,
            ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
            ...(req.responseFormat ? { response_format: req.responseFormat } : {}),
          }),
          signal: AbortSignal.timeout(req.timeoutMs ?? 12_000),
        });
        const stepMs = Date.now() - t0;
        if (!res.ok) continue;
        const json = (await res.json()) as {
          model?: string;
          choices?: Array<{ message?: { content?: unknown }; text?: unknown }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
        };
        const text = extractGatewayChoiceText(json.choices?.[0]);
        const parsedJson = req.responseFormat ? parseStructuredJson(text) : undefined;
        if (!text || (req.responseFormat && parsedJson === null) || (req.validateReply && !req.validateReply(text))) continue;
        const promptTokens = json.usage?.prompt_tokens ?? estInputTokens;
        const completionTokens = json.usage?.completion_tokens ?? estimateTextTokens(text);
        const isFreeProvider = p.provider_type === 'gemini';
        const costUsd = isFreeProvider
          ? 0
          : Math.round(((promptTokens * 0.0000003) + (completionTokens * 0.0000012)) * 1_000_000) / 1_000_000;
        void recordAiUsageTelemetry(pool, {
          userId: req.userId,
          providerId: p.id,
          modelId: json.model || p.default_model,
          feature: req.feature,
          promptTokens,
          completionTokens,
          estimatedCostUsd: costUsd,
          isFree: isFreeProvider,
          apiKey: key,
          status: 'ok',
          latencyMs: stepMs,
        });
        attempts.push({ provider: p.name, model: json.model || p.default_model, ok: true, latencyMs: stepMs });
        return {
          ok: true,
          text,
          ...(req.responseFormat ? { parsedJson, usedStructuredOutput: true } : {}),
          modelId: json.model || p.default_model,
          providerName: p.name,
          cached: false,
          promptTokens,
          completionTokens,
          estimatedCostUsd: costUsd,
          isFree: isFreeProvider,
          latencyMs: Date.now() - startedAt,
          attempts,
        };
      } catch {
        // continue
      }
    }

    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      error: attempts[0]?.error || 'No verified OpenRouter model succeeded within quota/budget constraints.',
      attempts,
    };
    } finally {
      activeAiRequests = Math.max(0, activeAiRequests - 1);
    }
  });

  if (dedupKey) {
    inFlightGatewayRequests.set(dedupKey, runPromise);
    void runPromise.finally(() => {
      if (inFlightGatewayRequests.get(dedupKey) === runPromise) {
        inFlightGatewayRequests.delete(dedupKey);
      }
    });
  }
  return runPromise;
}

/**
 * Optional free OpenRouter embeddings helper for document/PDF semantic retrieval.
 * Never spends money under Free-Only Mode: skips with [] unless a verified $0 embedding model exists.
 */
export async function embedTextsViaOpenRouter(
  pool: Pool,
  params: { userId?: string | null; texts: string[] }
): Promise<number[][] | null> {
  if (!params.texts.length) return null;
  const ctrl = await getAiControlConfig(pool);
  const selector = await selectRankedCandidatesForTask(pool, {
    task: 'embeddings_retrieval',
    userId: params.userId || undefined,
  });
  const model = selector.candidateIds[0];
  if (!model) return null;
  const isFree = isFreeVariantSlug(model);
  if ((ctrl.freeOnlyMode || !ctrl.allowPaidFallback) && !isFree) return null;

  const gate = await evaluateAiBudgetGate(pool, {
    feature: 'document',
    userId: params.userId,
    modelId: model,
    isFreeRequest: isFree,
    estimatedInputTokens: params.texts.reduce((acc, t) => acc + estimateTextTokens(t), 0),
  });
  if (!gate.allowed) return null;

  const keys = await resolveOpenRouterApiKeys(pool).catch(() => [] as string[]);
  const apiKey = keys[0];
  if (!apiKey) return null;

  const t0 = Date.now();
  try {
    const res = await fetch('https://openrouter.ai/api/v1/embeddings', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'X-Title': 'Ultimate Bot',
      },
      body: JSON.stringify({ model, input: params.texts.slice(0, 16) }),
      signal: AbortSignal.timeout(8_000),
    });
    const latencyMs = Date.now() - t0;
    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      recordOpenRouterCall(res.status, errTxt, apiKey, pool);
      return null;
    }
    recordOpenRouterCall(res.status, undefined, apiKey, pool);
    const json = (await res.json()) as {
      data?: Array<{ embedding?: number[] }>;
      usage?: { prompt_tokens?: number; total_tokens?: number };
    };
    const vectors = (json.data || []).map((d) => d.embedding || []);
    if (!vectors.length || !vectors[0]?.length) return null;
    void recordAiUsageTelemetry(pool, {
      userId: params.userId,
      modelId: model,
      feature: 'document',
      promptTokens: json.usage?.prompt_tokens ?? 120,
      completionTokens: 0,
      totalTokens: json.usage?.total_tokens ?? 120,
      estimatedCostUsd: 0,
      isFree,
      apiKey,
      status: 'ok',
      latencyMs,
    });
    return vectors;
  } catch {
    return null;
  }
}

/**
 * Optional verified free OpenRouter rerank helper for top document chunks.
 * Returns re-ordered indices or null on fallback so local BM25 always guarantees zero-downtime retrieval.
 */
export async function rerankChunksViaOpenRouter(
  pool: Pool,
  params: { userId?: string | null; query: string; documents: string[]; topN?: number }
): Promise<number[] | null> {
  if (params.documents.length <= 1) return null;
  const ctrl = await getAiControlConfig(pool);
  const selector = await selectRankedCandidatesForTask(pool, {
    task: 'reranking_search',
    userId: params.userId || undefined,
  });
  const model = selector.candidateIds[0];
  if (!model) return null;
  const isFree = isFreeVariantSlug(model);
  if ((ctrl.freeOnlyMode || !ctrl.allowPaidFallback) && !isFree) return null;

  const gate = await evaluateAiBudgetGate(pool, {
    feature: 'document',
    userId: params.userId,
    modelId: model,
    isFreeRequest: isFree,
    estimatedInputTokens: estimateTextTokens(params.query) + 300,
  });
  if (!gate.allowed) return null;

  const keys = await resolveOpenRouterApiKeys(pool).catch(() => [] as string[]);
  const apiKey = keys[0];
  if (!apiKey) return null;

  const t0 = Date.now();
  try {
    const res = await fetch('https://openrouter.ai/api/v1/rerank', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'X-Title': 'Ultimate Bot',
      },
      body: JSON.stringify({
        model,
        query: params.query.slice(0, 400),
        documents: params.documents.slice(0, 12).map((d) => d.slice(0, 1200)),
        top_n: Math.min(params.topN ?? 4, params.documents.length),
      }),
      signal: AbortSignal.timeout(6_000),
    });
    const latencyMs = Date.now() - t0;
    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      recordOpenRouterCall(res.status, errTxt, apiKey, pool);
      return null;
    }
    recordOpenRouterCall(res.status, undefined, apiKey, pool);
    const json = (await res.json()) as {
      results?: Array<{ index?: number; relevance_score?: number }>;
    };
    const indices = (json.results || [])
      .map((r) => r.index)
      .filter((idx): idx is number => typeof idx === 'number' && idx >= 0 && idx < params.documents.length);
    if (!indices.length) return null;
    void recordAiUsageTelemetry(pool, {
      userId: params.userId,
      modelId: model,
      feature: 'document',
      promptTokens: 200,
      completionTokens: 10,
      totalTokens: 210,
      estimatedCostUsd: 0,
      isFree,
      apiKey,
      status: 'ok',
      latencyMs,
    });
    return indices;
  } catch {
    return null;
  }
}
