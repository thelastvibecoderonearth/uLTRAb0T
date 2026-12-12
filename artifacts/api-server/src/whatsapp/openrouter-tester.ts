import zlib from 'node:zlib';
import type { Pool } from 'pg';
import { logger } from '../lib/logger.js';
import { resolvePublicAppUrl } from './neon-auth-state.js';
import {
  estimateModelUsdCost,
  evaluateAiBudgetGate,
  fetchOpenRouterKeyQuota,
  getAiControlConfig,
  isRpmHeadroomTight,
  recheckAllKeysDue24h,
  recordAiUsageTelemetry,
  recordOpenRouterCall,
  resolveOpenRouterApiKeys,
  saveAiControlConfig,
} from './openrouter-quota.js';
import {
  getRegistryModel,
  invalidateRegistryModelsCache,
  listRegistryModels,
  syncOpenRouterCatalog,
  verifySingleModelAgainstOpenRouterCatalog,
  type ApiContractType,
  type OpenRouterRegistryRecord,
  type RegistryModelStatus,
} from './openrouter-catalog.js';
import { recordWorkerActivity } from './worker-activity.js';

export interface ModelProbeResult {
  ok: boolean;
  skipped?: boolean;
  modelId: string;
  testCategory: ApiContractType;
  endpointUsed: string;
  status: RegistryModelStatus;
  httpStatus: number | null;
  latencyMs: number;
  responsePreview?: string;
  errorReason?: string;
  quotaBlocked?: boolean;
}

function makeTinyPngBase64(width = 16, height = 16): string {
  const rowBytes = 1 + width * 4;
  const raw = Buffer.alloc(rowBytes * height);
  for (let y = 0; y < height; y++) {
    raw[y * rowBytes] = 0;
    for (let x = 0; x < width; x++) {
      const idx = y * rowBytes + 1 + x * 4;
      raw[idx] = 64;
      raw[idx + 1] = 180;
      raw[idx + 2] = 140;
      raw[idx + 3] = 255;
    }
  }
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const typeBuf = Buffer.from(type, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
}

function makeTinySilentWavBase64(): string {
  const sampleRate = 8000;
  const numSamples = 1600; // 0.2s quiet tone
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  return buf.toString('base64');
}

export function isValidAudioBuffer(buf: Buffer): { valid: boolean; format: 'ogg' | 'mp3' | 'wav' | 'flac' | 'unknown' } {
  if (!buf || buf.length < 32) return { valid: false, format: 'unknown' };
  const head4 = buf.subarray(0, 4).toString('ascii');
  if (head4 === 'OggS') return { valid: true, format: 'ogg' };
  if (head4 === 'RIFF') return { valid: true, format: 'wav' };
  if (head4 === 'fLaC') return { valid: true, format: 'flac' };
  const head3 = buf.subarray(0, 3).toString('ascii');
  if (head3 === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) {
    return { valid: true, format: 'mp3' };
  }
  return { valid: false, format: 'unknown' };
}

function extractTextFromChoice(choice: { message?: { content?: unknown; reasoning?: unknown }; text?: unknown } | undefined): string {
  if (!choice) return '';
  if (typeof choice.text === 'string' && choice.text.trim()) return choice.text.trim();
  const c = choice.message?.content;
  if (typeof c === 'string' && c.trim()) return c.trim();
  if (Array.isArray(c)) {
    const joined = c
      .map((part) => (part && typeof part === 'object' && 'text' in part && typeof (part as { text?: unknown }).text === 'string'
        ? (part as { text: string }).text
        : ''))
      .join(' ')
      .trim();
    if (joined) return joined;
  }
  if (typeof choice.message?.reasoning === 'string' && choice.message.reasoning.trim()) {
    return choice.message.reasoning.trim();
  }
  return '';
}

async function logTestHistory(
  pool: Pool,
  model: OpenRouterRegistryRecord,
  result: ModelProbeResult,
  triggeredBy: string
): Promise<void> {
  await pool
    .query(
      `INSERT INTO ai_model_test_history (
         model_id, test_category, endpoint_used, status, ok, http_status,
         latency_ms, pricing_snapshot, response_preview, error_reason, triggered_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11)`,
      [
        model.modelId,
        result.testCategory,
        result.endpointUsed,
        result.status,
        result.ok,
        result.httpStatus,
        result.latencyMs,
        JSON.stringify(model.pricingJson || {}),
        result.responsePreview ? result.responsePreview.slice(0, 300) : null,
        result.errorReason ? result.errorReason.slice(0, 400) : null,
        triggeredBy.slice(0, 50),
      ]
    )
    .catch(() => {});
}

export async function runSingleModelTest(
  pool: Pool,
  modelId: string,
  triggeredBy = 'manual',
  options?: { forceBypassQuota?: boolean }
): Promise<ModelProbeResult> {
  let model = await getRegistryModel(pool, modelId);
  if (!model) {
    await syncOpenRouterCatalog(pool, `lookup_before_test:${modelId}`);
    model = await getRegistryModel(pool, modelId);
  }
  if (!model) {
    return {
      ok: false,
      modelId,
      testCategory: 'chat',
      endpointUsed: 'https://openrouter.ai/api/v1/models',
      status: 'EXPIRED_REMOVED',
      httpStatus: 404,
      latencyMs: 0,
      errorReason: 'Model is not listed in the live OpenRouter catalogue.',
    };
  }

  const controlCfg = await getAiControlConfig(pool);
  if ((controlCfg.freeOnlyMode || !controlCfg.allowPaidFallback) && !model.freeVerified) {
    return {
      ok: false,
      skipped: true,
      modelId: model.modelId,
      testCategory: model.apiContract,
      endpointUsed: 'policy:free_only',
      status: model.status === 'NO_LONGER_FREE' ? 'NO_LONGER_FREE' : 'UNSUPPORTED',
      httpStatus: null,
      latencyMs: 0,
      errorReason: controlCfg.freeOnlyMode
        ? `Blocked by FREE ONLY mode (${model.freeVerificationNote || 'pricing is not verified free'}).`
        : 'Blocked: paid model probes require Paid Fallback to be enabled.',
    };
  }

  const budgetGate = await evaluateAiBudgetGate(pool, {
    feature: 'probe',
    modelId: model.modelId,
    isFreeRequest: Boolean(model.freeVerified),
    estimatedInputTokens: 20,
  });
  if (!budgetGate.allowed && !options?.forceBypassQuota) {
    return {
      ok: false,
      skipped: true,
      quotaBlocked: true,
      modelId: model.modelId,
      testCategory: model.apiContract,
      endpointUsed: 'policy:budget_guard',
      status: model.status,
      httpStatus: 429,
      latencyMs: 0,
      errorReason: budgetGate.reason || 'Probe paused by spending controller.',
    };
  }

  if (model.status === 'EXPIRED_REMOVED') {
    return {
      ok: false,
      skipped: true,
      modelId: model.modelId,
      testCategory: model.apiContract,
      endpointUsed: 'registry',
      status: 'EXPIRED_REMOVED',
      httpStatus: 404,
      latencyMs: 0,
      errorReason: 'Model was removed from OpenRouter catalogue; historical records preserved.',
    };
  }

  const apiKeys = await resolveOpenRouterApiKeys(pool);
  const apiKey = apiKeys[0] || '';
  if (!apiKey) {
    return {
      ok: false,
      skipped: true,
      modelId: model.modelId,
      testCategory: model.apiContract,
      endpointUsed: 'auth',
      status: model.status,
      httpStatus: null,
      latencyMs: 0,
      errorReason: 'No OpenRouter API key available on server.',
    };
  }

  const quota = await fetchOpenRouterKeyQuota(pool);
  if (quota.isQuotaExhausted && !options?.forceBypassQuota) {
    return {
      ok: false,
      skipped: true,
      quotaBlocked: true,
      modelId: model.modelId,
      testCategory: model.apiContract,
      endpointUsed: 'https://openrouter.ai/api/v1/key',
      status: model.status,
      httpStatus: 429,
      latencyMs: 0,
      errorReason:
        quota.pausedTestingReason ||
        'OpenRouter free daily request quota is exhausted (0 remaining). Automated probes skipped to conserve quota.',
    };
  }

  await pool
    .query(`UPDATE openrouter_model_registry SET status = 'TESTING', updated_at = NOW() WHERE model_id = $1`, [model.modelId])
    .catch(() => {});

  const publicAppUrl = await resolvePublicAppUrl(pool).catch(() => 'https://ultimatebot.vercel.app');
  const makeHeaders = (keyForReq: string) => ({
    'Content-Type': 'application/json',
    Authorization: `Bearer ${keyForReq}`,
    'HTTP-Referer': publicAppUrl,
    'X-Title': 'Ultimate Bot AI Control Center',
  });

  let endpointUsed = 'https://openrouter.ai/api/v1/chat/completions';
  let requestBody: Record<string, unknown> = {
    model: model.modelId,
    max_tokens: 18,
    messages: [{ role: 'user', content: 'Reply with OK' }],
  };
  let expectsBinaryAudio = false;
  const contract = model.apiContract;

  if (contract === 'embeddings') {
    endpointUsed = 'https://openrouter.ai/api/v1/embeddings';
    requestBody = { model: model.modelId, input: 'Ultimate Bot health check' };
  } else if (contract === 'rerank') {
    endpointUsed = 'https://openrouter.ai/api/v1/rerank';
    requestBody = {
      model: model.modelId,
      query: 'hello greeting',
      documents: ['Hello, how are you today?', 'Quarterly fiscal spreadsheet'],
      top_n: 1,
    };
  } else if (contract === 'transcription') {
    endpointUsed = 'https://openrouter.ai/api/v1/audio/transcriptions';
    requestBody = {
      model: model.modelId,
      input_audio: { data: makeTinySilentWavBase64(), format: 'wav' },
    };
  } else if (contract === 'tts') {
    endpointUsed = 'https://openrouter.ai/api/v1/audio/speech';
    requestBody = {
      model: model.modelId,
      input: 'Hello',
      voice: 'alloy',
      response_format: 'mp3',
    };
    expectsBinaryAudio = true;
  } else if (contract === 'decision') {
    endpointUsed = 'https://openrouter.ai/api/alpha/decisions';
    requestBody = {
      model: model.modelId,
      input: 'Choose YES if "Hello" is a greeting.',
      choices: ['YES', 'NO'],
    };
  } else if (contract === 'toolcall') {
    endpointUsed = 'https://openrouter.ai/api/v1/chat/completions';
    requestBody = {
      model: model.modelId,
      max_tokens: 48,
      messages: [{ role: 'user', content: 'Call the ping_pong tool with value="ok".' }],
      tools: [
        {
          type: 'function',
          function: {
            name: 'ping_pong',
            description: 'Return ok confirmation',
            parameters: {
              type: 'object',
              properties: { value: { type: 'string' } },
              required: ['value'],
            },
          },
        },
      ],
    };
  } else if (contract === 'vision_chat' || contract === 'video_chat') {
    endpointUsed = 'https://openrouter.ai/api/v1/chat/completions';
    requestBody = {
      model: model.modelId,
      max_tokens: 18,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Reply with OK' },
            { type: 'image_url', image_url: { url: `data:image/png;base64,${makeTinyPngBase64(16, 16)}` } },
          ],
        },
      ],
    };
  } else if (contract === 'audio_chat') {
    endpointUsed = 'https://openrouter.ai/api/v1/chat/completions';
    requestBody = {
      model: model.modelId,
      max_tokens: 18,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Reply with OK' },
            { type: 'input_audio', input_audio: { data: makeTinySilentWavBase64(), format: 'wav' } },
          ],
        },
      ],
    };
  }

  const startedAt = Date.now();
  let httpStatus: number | null = null;
  let result: ModelProbeResult;

  try {
    const isBackgroundTrigger =
      triggeredBy === 'scheduler' ||
      triggeredBy === 'scheduled' ||
      triggeredBy === 'startup_scheduler' ||
      triggeredBy === 'self_heal';
    const keysToTry = apiKeys.slice(0, isBackgroundTrigger ? 1 : 2);
    let activeKeyUsed = keysToTry[0];
    let res = await fetch(endpointUsed, {
      method: 'POST',
      headers: makeHeaders(activeKeyUsed),
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(14_000),
    });

    for (let kIdx = 1; kIdx < keysToTry.length && (res.status === 401 || res.status === 403 || res.status === 429); kIdx += 1) {
      const prevErr = await res.text().catch(() => '');
      recordOpenRouterCall(res.status, prevErr, activeKeyUsed, pool);
      activeKeyUsed = keysToTry[kIdx];
      res = await fetch(endpointUsed, {
        method: 'POST',
        headers: makeHeaders(activeKeyUsed),
        body: JSON.stringify(requestBody),
        signal: AbortSignal.timeout(14_000),
      });
    }

    const latencyMs = Date.now() - startedAt;
    httpStatus = res.status;

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      recordOpenRouterCall(res.status, errText, activeKeyUsed, pool);

      const prevFails = model.consecutiveFailures + 1;
      let nextStatus: RegistryModelStatus = 'DEGRADED';
      let cooldownMinutes = Math.min(60, 5 * 2 ** Math.min(prevFails - 1, 3));

      if (res.status === 429) {
        nextStatus = 'RATE_LIMITED';
        cooldownMinutes = /per[- ]?day|daily|requests per day/i.test(errText) ? 60 : Math.min(30, 2 * 2 ** Math.min(prevFails - 1, 3));
      } else if (res.status === 402) {
        nextStatus = 'TEMPORARILY_UNAVAILABLE';
        cooldownMinutes = 60;
      } else if (res.status === 404 || res.status === 410) {
        const recheck = await verifySingleModelAgainstOpenRouterCatalog(pool, model.modelId);
        if (!recheck.existsInLiveCatalog) {
          nextStatus = 'EXPIRED_REMOVED';
          cooldownMinutes = 1440;
        } else if (!recheck.freeVerified && controlCfg.freeOnlyMode) {
          nextStatus = 'NO_LONGER_FREE';
          cooldownMinutes = 1440;
        } else if (contract === 'tts' || contract === 'transcription' || contract === 'decision' || contract === 'rerank' || contract === 'embeddings') {
          nextStatus = 'UNSUPPORTED';
          cooldownMinutes = 180;
        } else {
          nextStatus = prevFails >= 3 ? 'TEMPORARILY_UNAVAILABLE' : 'DEGRADED';
        }
      } else if (res.status === 405 || res.status === 501) {
        nextStatus = 'UNSUPPORTED';
        cooldownMinutes = 180;
      } else if (prevFails >= 3) {
        nextStatus = 'TEMPORARILY_UNAVAILABLE';
      }

      const reasonStr = `HTTP ${res.status}: ${errText.slice(0, 180) || res.statusText}`;
      await pool
        .query(
          `UPDATE openrouter_model_registry
           SET status = $1,
               last_tested_at = NOW(),
               last_latency_ms = $2,
               last_http_status = $3,
               last_failure_reason = $4,
               test_category = $5,
               fail_count = fail_count + 1,
               consecutive_failures = consecutive_failures + 1,
               cooldown_until = NOW() + ($6::text || ' minutes')::interval,
               updated_at = NOW()
           WHERE model_id = $7`,
          [nextStatus, latencyMs, httpStatus, reasonStr, contract, String(cooldownMinutes), model.modelId]
        )
        .catch(() => {});

      result = {
        ok: false,
        modelId: model.modelId,
        testCategory: contract,
        endpointUsed,
        status: nextStatus,
        httpStatus,
        latencyMs,
        errorReason: reasonStr,
      };
      void recordAiUsageTelemetry(pool, {
        userId: null,
        modelId: model.modelId,
        feature: 'probe',
        promptTokens: 0,
        completionTokens: 0,
        estimatedCostUsd: 0,
        isFree: Boolean(model.freeVerified),
        apiKey: activeKeyUsed,
        status: 'error',
        latencyMs,
        errorReason: reasonStr,
      });
      await logTestHistory(pool, model, result, triggeredBy);
      return result;
    }

    recordOpenRouterCall(res.status, undefined, activeKeyUsed, pool);

    let okValid = false;
    let preview = '';
    let failureMsg = '';

    if (expectsBinaryAudio) {
      const ab = await res.arrayBuffer();
      const buf = Buffer.from(ab);
      const audioCheck = isValidAudioBuffer(buf);
      if (audioCheck.valid) {
        okValid = true;
        preview = `Valid ${audioCheck.format.toUpperCase()} audio stream (${buf.length} bytes)`;
      } else {
        const textPeek = buf.toString('utf8', 0, Math.min(200, buf.length)).trim();
        failureMsg = `Returned non-audio payload (${buf.length} bytes): ${textPeek.slice(0, 120)}`;
      }
    } else {
      const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (!json) {
        failureMsg = 'Returned non-JSON response payload';
      } else if (contract === 'embeddings') {
        const data = json.data as Array<{ embedding?: unknown[] }> | undefined;
        if (Array.isArray(data) && Array.isArray(data[0]?.embedding) && data[0].embedding.length > 0) {
          okValid = true;
          preview = `Embedding vector dims=${data[0].embedding.length}`;
        } else {
          failureMsg = `Missing embedding vector in response: ${JSON.stringify(json).slice(0, 140)}`;
        }
      } else if (contract === 'rerank') {
        const results = json.results as Array<Record<string, unknown>> | undefined;
        if (Array.isArray(results) && results.length > 0) {
          okValid = true;
          preview = `Reranked ${results.length} result(s)`;
        } else {
          failureMsg = `Missing rerank results: ${JSON.stringify(json).slice(0, 140)}`;
        }
      } else if (contract === 'transcription') {
        const txt = typeof json.text === 'string' ? json.text.trim() : undefined;
        if (txt !== undefined) {
          okValid = true;
          preview = txt ? `Transcript: "${txt.slice(0, 80)}"` : 'Valid transcription endpoint JSON';
        } else {
          failureMsg = `Unexpected transcription response shape: ${JSON.stringify(json).slice(0, 140)}`;
        }
      } else if (contract === 'decision') {
        if (json.decision !== undefined || json.choice !== undefined || json.output !== undefined || Array.isArray(json.choices)) {
          okValid = true;
          preview = `Decision response: ${JSON.stringify(json).slice(0, 120)}`;
        } else {
          failureMsg = `Unexpected decision response shape: ${JSON.stringify(json).slice(0, 140)}`;
        }
      } else {
        const choices = json.choices as Array<{ message?: { content?: unknown; reasoning?: unknown; tool_calls?: unknown[] }; text?: unknown }> | undefined;
        const ch = choices?.[0];
        const toolCalls = ch?.message?.tool_calls;
        const txt = extractTextFromChoice(ch);
        if (contract === 'toolcall' && Array.isArray(toolCalls) && toolCalls.length > 0) {
          okValid = true;
          preview = `Tool call returned (${toolCalls.length})`;
        } else if (txt) {
          okValid = true;
          preview = txt.slice(0, 160);
        } else {
          failureMsg = 'Empty chat/completion content returned';
        }
      }
    }

    if (okValid) {
      await pool
        .query(
          `UPDATE openrouter_model_registry
           SET status = 'HEALTHY',
               last_tested_at = NOW(),
               last_success_at = NOW(),
               last_latency_ms = $1,
               last_http_status = $2,
               last_failure_reason = NULL,
               test_category = $3,
               success_count = success_count + 1,
               consecutive_failures = 0,
               cooldown_until = NULL,
               updated_at = NOW()
           WHERE model_id = $4`,
          [latencyMs, httpStatus, contract, model.modelId]
        )
        .catch(() => {});

      const probeEstUsd = estimateModelUsdCost({
        pricingJson: model.pricingJson,
        promptTokens: 16,
        completionTokens: 8,
        isFree: Boolean(model.freeVerified),
      });
      void recordAiUsageTelemetry(pool, {
        userId: null,
        modelId: model.modelId,
        feature: 'probe',
        promptTokens: 16,
        completionTokens: 8,
        estimatedCostUsd: probeEstUsd,
        isFree: Boolean(model.freeVerified),
        apiKey: activeKeyUsed,
        status: 'ok',
        latencyMs,
      });

      result = {
        ok: true,
        modelId: model.modelId,
        testCategory: contract,
        endpointUsed,
        status: 'HEALTHY',
        httpStatus,
        latencyMs,
        responsePreview: preview,
      };
    } else {
      const nextStatus: RegistryModelStatus = model.consecutiveFailures + 1 >= 3 ? 'TEMPORARILY_UNAVAILABLE' : 'DEGRADED';
      await pool
        .query(
          `UPDATE openrouter_model_registry
           SET status = $1,
               last_tested_at = NOW(),
               last_latency_ms = $2,
               last_http_status = $3,
               last_failure_reason = $4,
               test_category = $5,
               fail_count = fail_count + 1,
               consecutive_failures = consecutive_failures + 1,
               cooldown_until = NOW() + INTERVAL '15 minutes',
               updated_at = NOW()
           WHERE model_id = $6`,
          [nextStatus, latencyMs, httpStatus, failureMsg, contract, model.modelId]
        )
        .catch(() => {});

      result = {
        ok: false,
        modelId: model.modelId,
        testCategory: contract,
        endpointUsed,
        status: nextStatus,
        httpStatus,
        latencyMs,
        errorReason: failureMsg,
      };
    }

    await logTestHistory(pool, model, result, triggeredBy);
    invalidateRegistryModelsCache();
    return result;
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const msg = err instanceof Error ? err.message.slice(0, 180) : 'Request timeout or network error';
    const nextStatus: RegistryModelStatus = model.consecutiveFailures + 1 >= 3 ? 'TEMPORARILY_UNAVAILABLE' : 'DEGRADED';

    await pool
      .query(
        `UPDATE openrouter_model_registry
         SET status = $1,
             last_tested_at = NOW(),
             last_latency_ms = $2,
             last_failure_reason = $3,
             test_category = $4,
             fail_count = fail_count + 1,
             consecutive_failures = consecutive_failures + 1,
             cooldown_until = NOW() + INTERVAL '10 minutes',
             updated_at = NOW()
         WHERE model_id = $5`,
        [nextStatus, latencyMs, msg, contract, model.modelId]
      )
      .catch(() => {});

    result = {
      ok: false,
      modelId: model.modelId,
      testCategory: contract,
      endpointUsed,
      status: nextStatus,
      httpStatus: null,
      latencyMs,
      errorReason: msg,
    };
    await logTestHistory(pool, model, result, triggeredBy);
    invalidateRegistryModelsCache();
    return result;
  }
}

export interface DueTestsRunSummary {
  ok: boolean;
  ranCount: number;
  passedCount: number;
  failedCount: number;
  skippedReason?: string;
  results: ModelProbeResult[];
}

let dueTestsInFlight: Promise<DueTestsRunSummary> | null = null;

export async function runDueHealthChecks(
  pool: Pool,
  triggeredBy = 'scheduler',
  maxTestsOverride?: number
): Promise<DueTestsRunSummary> {
  if (dueTestsInFlight) return dueTestsInFlight;

  dueTestsInFlight = (async (): Promise<DueTestsRunSummary> => {
    const cfg = await getAiControlConfig(pool);
    const quota = await fetchOpenRouterKeyQuota(pool, triggeredBy === 'manual_admin');
    if (!quota.hasKey) {
      return {
        ok: false,
        ranCount: 0,
        passedCount: 0,
        failedCount: 0,
        skippedReason: 'No OpenRouter API key configured on server.',
        results: [],
      };
    }
    if (quota.isQuotaExhausted) {
      return {
        ok: true,
        ranCount: 0,
        passedCount: 0,
        failedCount: 0,
        skippedReason: quota.pausedTestingReason || 'Daily free quota exhausted (0 remaining); self-testing paused to preserve quota.',
        results: [],
      };
    }

    const isBackground = triggeredBy !== 'manual' && triggeredBy !== 'manual_admin';
    if (isBackground && quota.dailyRemaining !== null && quota.dailyRemaining <= 15) {
      return {
        ok: true,
        ranCount: 0,
        passedCount: 0,
        failedCount: 0,
        skippedReason: `Conserving remaining daily quota (${quota.dailyRemaining} left) for live WhatsApp replies.`,
        results: [],
      };
    }

    const candidates = await listRegistryModels(pool, {
      onlyFreeVerified: cfg.freeOnlyMode,
      excludeRemoved: true,
    });

    const nowMs = Date.now();
    const minIntervalMs = cfg.testFrequencyMinutes * 60_000;
    const eligible = candidates
      .filter((m) => {
        if (!m.adminEnabled) return false;
        if (m.status === 'DISABLED_BY_ADMIN' || m.status === 'EXPIRED_REMOVED' || m.status === 'NO_LONGER_FREE' || m.status === 'UNSUPPORTED') {
          return false;
        }
        if (cfg.textOnlyMode && m.apiContract !== 'chat' && m.apiContract !== 'router') {
          return false;
        }
        if (cfg.singleModelLock && cfg.preferredModelId && m.modelId.toLowerCase() !== cfg.preferredModelId.toLowerCase()) {
          return false;
        }
        if (m.cooldownUntil && Date.parse(m.cooldownUntil) > nowMs) return false;
        if (!m.lastTestedAt) return true;
        return nowMs - Date.parse(m.lastTestedAt) >= minIntervalMs;
      })
      .sort((a, b) => {
        // Prioritize untested initial candidates & chat/multimodal models first
        const aUntested = a.lastTestedAt ? 1 : 0;
        const bUntested = b.lastTestedAt ? 1 : 0;
        if (aUntested !== bUntested) return aUntested - bUntested;
        const aInit = a.isInitialCandidate ? 0 : 1;
        const bInit = b.isInitialCandidate ? 0 : 1;
        if (aInit !== bInit) return aInit - bInit;
        const aTime = a.lastTestedAt ? Date.parse(a.lastTestedAt) : 0;
        const bTime = b.lastTestedAt ? Date.parse(b.lastTestedAt) : 0;
        return aTime - bTime;
      });

    const maxToRun = Math.max(
      1,
      Math.min(
        maxTestsOverride ?? cfg.maxTestsPerCycle,
        quota.dailyRemaining !== null ? Math.max(1, quota.dailyRemaining) : cfg.maxTestsPerCycle
      )
    );

    const results: ModelProbeResult[] = [];
    let passedCount = 0;
    let failedCount = 0;

    for (const item of eligible.slice(0, maxToRun)) {
      if (isRpmHeadroomTight()) {
        break;
      }
      const res = await runSingleModelTest(pool, item.modelId, triggeredBy);
      results.push(res);
      if (res.quotaBlocked) {
        break;
      }
      if (res.ok) passedCount += 1;
      else if (!res.skipped) failedCount += 1;
    }

    await saveAiControlConfig(pool, { lastTestCycleAt: new Date().toISOString() });

    if (results.length > 0) {
      recordWorkerActivity({
        category: 'system',
        summary: `AI self-test ran ${results.length} due probe(s) (${passedCount} healthy)`,
        detail: `Trigger: ${triggeredBy}`,
        ok: failedCount === 0 || passedCount > 0,
      });
    }

    return {
      ok: true,
      ranCount: results.length,
      passedCount,
      failedCount,
      results,
    };
  })();

  try {
    return await dueTestsInFlight;
  } finally {
    dueTestsInFlight = null;
  }
}

let schedulerStartupTimer: NodeJS.Timeout | null = null;
let schedulerIntervalTimer: NodeJS.Timeout | null = null;

async function runSchedulerTick(pool: Pool, initialBoot = false): Promise<void> {
  try {
    const cfg = await getAiControlConfig(pool);
    const now = Date.now();
    const lastSyncMs = cfg.lastCatalogSyncAt ? Date.parse(cfg.lastCatalogSyncAt) : 0;
    const syncDue =
      initialBoot ||
      !Number.isFinite(lastSyncMs) ||
      now - lastSyncMs >= cfg.catalogSyncIntervalMinutes * 60_000;

    if (syncDue) {
      const syncOut = await syncOpenRouterCatalog(pool, initialBoot ? 'startup' : 'scheduled');
      if (syncOut.ok) {
        logger.info(
          {
            verifiedFreeCount: syncOut.verifiedFreeCount,
            initialCandidatesVerified: syncOut.initialCandidatesVerified,
            discovered: syncOut.discoveredCount,
            removed: syncOut.removedCount,
          },
          'OpenRouter live catalogue synced cleanly'
        );
      }
    }

    // Run 0-credit 24-hour key pool recheck (recovers keys whose daily quota has reset, spends 0 credits)
    const keyRecheck = await recheckAllKeysDue24h(pool).catch(() => null);
    if (keyRecheck?.ran && keyRecheck.checkedCount > 0) {
      recordWorkerActivity({
        category: 'system',
        summary: `24h key recheck checked ${keyRecheck.checkedCount} key(s) using 0 credits (${keyRecheck.activeCount} active)`,
        detail: keyRecheck.recoveredCount > 0 ? `Recovered ${keyRecheck.recoveredCount} reset key(s)` : `Active pool refreshed`,
        ok: true,
      });
    }

    await fetchOpenRouterKeyQuota(pool, false);

    // Conserve daily chat quota: passive telemetry from live replies already marks models HEALTHY,
    // so background probes only run if zero healthy chat models exist in registry.
    const lastTestMs = cfg.lastTestCycleAt ? Date.parse(cfg.lastTestCycleAt) : 0;
    const intervalElapsed = !Number.isFinite(lastTestMs) || now - lastTestMs >= cfg.testFrequencyMinutes * 60_000;
    let shouldRunProbe = cfg.autoSelectEnabled && intervalElapsed;
    if (shouldRunProbe) {
      const healthyChat = await listRegistryModels(pool, { onlyFreeVerified: cfg.freeOnlyMode, status: 'HEALTHY', contract: 'chat' }).catch(() => []);
      if (healthyChat.length > 0) {
        shouldRunProbe = false;
      }
    }

    if (shouldRunProbe) {
      await runDueHealthChecks(pool, initialBoot ? 'startup_scheduler' : 'scheduled');
    }
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : String(err) }, 'OpenRouter scheduler tick error');
  }
}

export function startOpenRouterScheduler(pool: Pool): void {
  if (!schedulerStartupTimer) {
    schedulerStartupTimer = setTimeout(() => {
      schedulerStartupTimer = null;
      void runSchedulerTick(pool, true);
    }, 3_500);
    schedulerStartupTimer.unref();
  }
  if (!schedulerIntervalTimer) {
    schedulerIntervalTimer = setInterval(() => {
      void runSchedulerTick(pool, false);
    }, 5 * 60_000);
    schedulerIntervalTimer.unref();
  }
}

export function stopOpenRouterScheduler(): void {
  if (schedulerStartupTimer) {
    clearTimeout(schedulerStartupTimer);
    schedulerStartupTimer = null;
  }
  if (schedulerIntervalTimer) {
    clearInterval(schedulerIntervalTimer);
    schedulerIntervalTimer = null;
  }
}
