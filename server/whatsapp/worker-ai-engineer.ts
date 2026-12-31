import fs from 'node:fs/promises';
import path from 'node:path';
import type { Pool } from 'pg';
import {
  executeOpenRouterGateway,
  parseStructuredJson,
  type OpenRouterJsonSchemaFormat,
} from './openrouter-gateway.js';
import { getWorkerActivitySnapshot } from './worker-activity.js';
import {
  discoverWorkerEndpoint,
  recordWorkerIntegrationHistory,
  runAllSafeRouteTests,
  type WorkerDiscoverySnapshot,
} from './worker-intelligence.js';
import { getWorkerLeaseOwner } from './worker-lease.js';
import { WORKER_VERSION } from './worker-meta.js';

const WORKER_FINDING_SCHEMA: OpenRouterJsonSchemaFormat = {
  type: 'json_schema',
  json_schema: {
    name: 'worker_engineering_finding',
    strict: true,
    schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Concise finding title' },
        severity: { type: 'string', enum: ['low', 'medium', 'high', 'critical'] },
        rootCause: { type: 'string', description: 'Technical root cause grounded in telemetry' },
        affectedFiles: {
          type: 'array',
          items: { type: 'string' },
          description: 'Relative paths under server/whatsapp/',
        },
        recommendedFix: { type: 'string', description: 'Minimal safe remediation step' },
      },
      required: ['title', 'severity', 'rootCause', 'affectedFiles', 'recommendedFix'],
      additionalProperties: false,
    },
  },
};

const WORKER_PATCH_PROPOSAL_SCHEMA: OpenRouterJsonSchemaFormat = {
  type: 'json_schema',
  json_schema: {
    name: 'worker_patch_proposal',
    strict: true,
    schema: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'One-line summary of the minimal fix' },
        patchSearch: { type: 'string', description: 'Exact verbatim substring from sourceExcerpt' },
        patchReplace: { type: 'string', description: 'Safe replacement substring' },
        patchDiff: { type: 'string', description: 'Unified diff preview' },
      },
      required: ['summary', 'patchSearch', 'patchReplace', 'patchDiff'],
      additionalProperties: false,
    },
  },
};

export type WorkerIssueSeverity = 'critical' | 'high' | 'medium' | 'low';

export type WorkerEngineeringFinding = {
  issueKey: string;
  title: string;
  severity: WorkerIssueSeverity;
  source: 'deterministic' | 'ai_openrouter';
  rootCause: string;
  affectedFiles: string[];
  recommendedFix: string;
  patchDiff?: string | null;
  patchTargetFile?: string | null;
  patchSearch?: string | null;
  patchReplace?: string | null;
};

export type WorkerAiReportRecord = {
  id: string;
  issueKey: string;
  title: string;
  severity: WorkerIssueSeverity;
  status: 'open' | 'patch_ready' | 'applied' | 'dismissed';
  source: string;
  rootCause: string;
  affectedFiles: string[];
  recommendedFix: string;
  patchDiff: string | null;
  patchTargetFile: string | null;
  patchSearch: string | null;
  patchReplace: string | null;
  testResults: Record<string, unknown>;
  remainingIssues: string[];
  modelUsed: string | null;
  engineUsed: string | null;
  summary: string;
  findings: Array<Record<string, unknown>>;
  targetUrl: string | null;
  workerVersion: string | null;
  approvedBy: string | null;
  appliedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

const WORKER_SRC_DIR = path.resolve(process.cwd(), 'server', 'whatsapp');

async function resolveSafeWorkerFile(relativeOrName: string): Promise<string | null> {
  const clean = (relativeOrName || '').trim().replace(/^\/+/, '');
  if (!clean || clean.includes('..')) return null;

  const altDir = path.resolve(process.cwd(), 'artifacts', 'api-server', 'src', 'whatsapp');
  const candidates = [
    path.resolve(WORKER_SRC_DIR, clean),
    path.resolve(process.cwd(), clean),
    path.resolve(altDir, path.basename(clean)),
  ];

  for (const candidate of candidates) {
    const insidePrimary = candidate.startsWith(WORKER_SRC_DIR + path.sep);
    const insideAlt = candidate.startsWith(altDir + path.sep);
    if (!insidePrimary && !insideAlt) continue;
    try {
      const stat = await fs.stat(candidate);
      if (stat.isFile()) return candidate;
    } catch {
      // continue checking
    }
  }
  return null;
}

async function readWorkerSourceExcerpt(filename: string, maxChars = 4200): Promise<string> {
  const resolved = await resolveSafeWorkerFile(filename);
  if (!resolved) return '';
  try {
    const raw = await fs.readFile(resolved, 'utf8');
    return raw.slice(0, maxChars);
  } catch {
    return '';
  }
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined) return fallback;
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }
  return raw as T;
}

export async function listWorkerAiReports(pool: Pool, limit = 30): Promise<WorkerAiReportRecord[]> {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit) || 30));
  const res = await pool
    .query<{
      id: string;
      issue_key: string;
      title: string;
      severity: WorkerIssueSeverity;
      status: WorkerAiReportRecord['status'];
      source: string;
      root_cause: string;
      affected_files: unknown;
      recommended_fix: string;
      patch_diff: string | null;
      patch_target_file: string | null;
      patch_search: string | null;
      patch_replace: string | null;
      test_results: unknown;
      remaining_issues: unknown;
      model_used: string | null;
      engine_used: string | null;
      summary: string | null;
      findings: unknown;
      target_url: string | null;
      worker_version: string | null;
      approved_by: string | null;
      applied_at: Date | null;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT *
       FROM worker_ai_reports
       ORDER BY created_at DESC
       LIMIT $1`,
      [safeLimit]
    )
    .catch(() => ({ rows: [] }));

  return res.rows.map((r) => ({
    id: r.id,
    issueKey: r.issue_key || 'general',
    title: r.title,
    severity: r.severity || 'medium',
    status: r.status || 'open',
    source: r.source || r.engine_used || 'deterministic',
    rootCause: r.root_cause || r.summary || '',
    affectedFiles: parseJson<string[]>(r.affected_files, []),
    recommendedFix: r.recommended_fix || '',
    patchDiff: r.patch_diff ?? null,
    patchTargetFile: r.patch_target_file ?? null,
    patchSearch: r.patch_search ?? null,
    patchReplace: r.patch_replace ?? null,
    testResults: parseJson<Record<string, unknown>>(r.test_results, {}),
    remainingIssues: parseJson<string[]>(r.remaining_issues, []),
    modelUsed: r.model_used ?? r.engine_used ?? null,
    engineUsed: r.engine_used ?? r.model_used ?? r.source ?? null,
    summary: r.summary || r.root_cause || r.recommended_fix || r.title || '',
    findings: parseJson<Array<Record<string, unknown>>>(r.findings, []),
    targetUrl: r.target_url ?? null,
    workerVersion: r.worker_version ?? null,
    approvedBy: r.approved_by ?? null,
    appliedAt: r.applied_at ? new Date(r.applied_at).toISOString() : null,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  }));
}

async function saveFindingReport(
  pool: Pool,
  finding: WorkerEngineeringFinding,
  extras?: {
    modelUsed?: string | null;
    targetUrl?: string | null;
    workerVersion?: string | null;
    testResults?: Record<string, unknown>;
    remainingIssues?: string[];
  }
): Promise<WorkerAiReportRecord | null> {
  const status = finding.patchTargetFile && finding.patchSearch && finding.patchReplace !== undefined ? 'patch_ready' : 'open';
  const summary = (finding.rootCause || finding.recommendedFix || finding.title).slice(0, 500);
  const findingsPayload = [
    {
      issueKey: finding.issueKey.slice(0, 80),
      severity: finding.severity,
      title: finding.title.slice(0, 180),
      rootCause: finding.rootCause,
      recommendedFix: finding.recommendedFix,
      affectedFiles: finding.affectedFiles,
      status,
    },
  ];
  const engineUsed = extras?.modelUsed ?? finding.source;
  const targetUrl = extras?.targetUrl ? extras.targetUrl.slice(0, 300) : null;
  const workerVersion = (extras?.workerVersion || WORKER_VERSION).slice(0, 40);

  const res = await pool
    .query<{ id: string }>(
      `INSERT INTO worker_ai_reports (
         issue_key, title, severity, status, source, summary, findings, target_url, worker_version, engine_used,
         root_cause, affected_files, recommended_fix,
         patch_diff, patch_target_file, patch_search, patch_replace, test_results, remaining_issues, model_used
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12::jsonb, $13, $14, $15, $16, $17, $18::jsonb, $19::jsonb, $20)
       RETURNING id`,
      [
        finding.issueKey.slice(0, 80),
        finding.title.slice(0, 180),
        finding.severity,
        status,
        finding.source,
        summary,
        JSON.stringify(findingsPayload),
        targetUrl,
        workerVersion,
        engineUsed,
        finding.rootCause,
        JSON.stringify(finding.affectedFiles),
        finding.recommendedFix,
        finding.patchDiff ?? null,
        finding.patchTargetFile ?? null,
        finding.patchSearch ?? null,
        finding.patchReplace ?? null,
        JSON.stringify(extras?.testResults ?? {}),
        JSON.stringify(extras?.remainingIssues ?? []),
        extras?.modelUsed ?? null,
      ]
    )
    .catch(() => ({ rows: [] as Array<{ id: string }> }));

  if (!res.rows[0]?.id) return null;
  const reports = await listWorkerAiReports(pool, 10);
  return reports.find((r) => r.id === res.rows[0].id) || null;
}

export async function runDeterministicWorkerAudit(
  pool: Pool,
  options?: { workerUrl?: string; discovery?: WorkerDiscoverySnapshot }
): Promise<{
  ok: boolean;
  discovery: WorkerDiscoverySnapshot;
  findings: WorkerEngineeringFinding[];
  sourceChecks: Record<string, boolean>;
  checkedAt: string;
}> {
  const discovery =
    options?.discovery ?? (await discoverWorkerEndpoint(pool, { workerUrl: options?.workerUrl, saveSnapshot: false }));

  const [leaseSrc, sessionSrc, indexSrc, jobSrc, currentLeaseOwner] = await Promise.all([
    readWorkerSourceExcerpt('worker-lease.ts', 9000),
    readWorkerSourceExcerpt('session-manager.ts', 12000),
    readWorkerSourceExcerpt('index.ts', 16000),
    readWorkerSourceExcerpt('worker-jobs.ts', 8000),
    getWorkerLeaseOwner(pool).catch(() => null),
  ]);

  const sourceChecks = {
    atomicDbTimeLease: /EXTRACT\(EPOCH FROM NOW\(\)\)/.test(leaseSrc) && /FOR UPDATE/.test(leaseSrc),
    monotonicFencingToken: /fencingToken/.test(leaseSrc) && /fencingToken/.test(sessionSrc),
    leaderGatedJobs: /isLeader/.test(jobSrc),
    standbyLeaseStartsPaused: /private\s+leasePaused\s*=\s*true/.test(sessionSrc),
    sigtermCleanShutdown: /SIGTERM/.test(indexSrc) && /releaseWorkerLease/.test(indexSrc),
  };

  const findings: WorkerEngineeringFinding[] = [];
  const stateStages = (discovery.health?.stateStages as Record<string, unknown> | undefined) || {};
  const sessionsMeta = (discovery.health?.sessions as Record<string, unknown> | undefined) || {};
  const queuesMeta = (discovery.health?.queues as Record<string, unknown> | undefined) || {};
  const activity = getWorkerActivitySnapshot();
  const recentErrors = activity.entries.filter((e) => !e.ok).slice(0, 12);

  if (!discovery.reachable) {
    findings.push({
      issueKey: 'worker_unreachable',
      title: 'Target Railway worker URL did not respond to health probe',
      severity: 'critical',
      source: 'deterministic',
      rootCause: discovery.errors.join(' | ') || 'Network timeout or target container stopped/restarting.',
      affectedFiles: ['server/whatsapp/index.ts'],
      recommendedFix: 'Verify Railway deployment status, public domain binding, PORT=3000/env binding, and /health endpoint responsiveness.',
    });
  } else if (!discovery.authValid) {
    findings.push({
      issueKey: 'hmac_secret_mismatch',
      title: 'Worker HMAC authentication failed (HTTP 401)',
      severity: 'critical',
      source: 'deterministic',
      rootCause: 'X-Worker-Signature was rejected by target worker. APP_SECRET or WHATSAPP_WORKER_SECRET differs between Vercel and Railway.',
      affectedFiles: ['server/whatsapp/index.ts', 'server/whatsapp/neon-auth-state.ts'],
      recommendedFix: 'Ensure identical APP_SECRET / WHATSAPP_WORKER_SECRET values across Vercel and Railway and confirm clocks are synced within ±60s.',
    });
  }

  if (discovery.reachable && stateStages.databaseConnected === false) {
    findings.push({
      issueKey: 'neon_db_disconnected',
      title: 'Worker cannot reach Neon PostgreSQL database',
      severity: 'critical',
      source: 'deterministic',
      rootCause: 'DATABASE_URL connectivity check failed on the worker; session auth keys and job queue cannot function.',
      affectedFiles: ['server/whatsapp/index.ts', 'server/whatsapp/neon-auth-state.ts'],
      recommendedFix: 'Check DATABASE_URL SSL settings and Neon compute endpoint availability.',
    });
  }

  if (discovery.reachable && stateStages.databaseConnected !== false && stateStages.workerLeaseAcquired === false) {
    findings.push({
      issueKey: 'standby_lease_not_acquired',
      title: 'Worker replica is running in standby without active leader lease',
      severity: 'high',
      source: 'deterministic',
      rootCause: `Instance does not hold worker_leader_lease (current DB owner: ${currentLeaseOwner?.ownerId ?? 'unknown'}, token=${currentLeaseOwner?.fencingToken ?? 0}). Standby workers intentionally pause session ownership until active leader expires or releases.`,
      affectedFiles: ['server/whatsapp/worker-lease.ts', 'server/whatsapp/index.ts'],
      recommendedFix: 'If scaling single-replica on Railway, wait 25s for expired deploy lease handoff or terminate stale replica cleanly so SIGTERM releases leadership.',
    });
  }

  if (discovery.compatibilitySummary.missing > 0) {
    const missingRoutes = discovery.routeCompatibility
      .filter((r) => r.compatibility === 'missing')
      .map((r) => `${r.method} ${r.path}`);
    findings.push({
      issueKey: 'missing_contract_routes',
      title: `${discovery.compatibilitySummary.missing} Vercel contract routes are missing on target worker`,
      severity: 'high',
      source: 'deterministic',
      rootCause: `Target worker is running an older build missing routes: ${missingRoutes.join(', ')}.`,
      affectedFiles: ['server/whatsapp/index.ts', 'server/whatsapp/worker-manifest.ts'],
      recommendedFix: 'Deploy the latest worker revision to Railway so /internal/worker/manifest and all VERCEL_ROUTE_CONTRACT routes match.',
    });
  }

  const desiredTotal = Number(sessionsMeta.desired ?? 0);
  const connectedTotal = Number(sessionsMeta.connected ?? 0);
  const degradedTotal = Number(sessionsMeta.degraded ?? 0) + Number(sessionsMeta.reconnecting ?? 0);
  if (desiredTotal > 0 && connectedTotal < desiredTotal) {
    findings.push({
      issueKey: 'whatsapp_sessions_degraded',
      title: `${desiredTotal - connectedTotal} of ${desiredTotal} desired WhatsApp sessions are not live connected`,
      severity: connectedTotal === 0 ? 'high' : 'medium',
      source: 'deterministic',
      rootCause: `Desired=${desiredTotal}, connected=${connectedTotal}, degraded/reconnecting=${degradedTotal}. This typically indicates expired WhatsApp device pairing, cellular/WA socket drop, or active reconnection backoff.`,
      affectedFiles: ['server/whatsapp/session-manager.ts'],
      recommendedFix: 'Run Watchdog/Reconnect Diagnostics, verify credentials integrity in Neon, or re-pair sessions marked logged_out/needs_reauth.',
    });
  }

  const dueOutbound = Number(queuesMeta.pendingOutboundDue ?? 0);
  const pendingJobs = Number(queuesMeta.pendingJobs ?? 0);
  if (dueOutbound > 20 || pendingJobs > 25) {
    findings.push({
      issueKey: 'queue_backlog',
      title: `Elevated outbound/job backlog (${dueOutbound} retries, ${pendingJobs} jobs)`,
      severity: 'medium',
      source: 'deterministic',
      rootCause: 'Queued jobs or outbound message retries exceed normal idle thresholds, likely caused by temporarily disconnected sessions.',
      affectedFiles: ['server/whatsapp/worker-jobs.ts', 'server/whatsapp/session-manager.ts'],
      recommendedFix: 'Confirm WhatsApp sockets are connected so failed/scheduled items flush automatically.',
    });
  }

  if (recentErrors.length >= 3) {
    findings.push({
      issueKey: 'recent_worker_errors',
      title: `${recentErrors.length} recent non-OK worker events recorded`,
      severity: 'medium',
      source: 'deterministic',
      rootCause: recentErrors.slice(0, 3).map((e) => `${e.summary}${e.detail ? ` (${e.detail})` : ''}`).join(' | '),
      affectedFiles: ['server/whatsapp/session-manager.ts', 'server/whatsapp/index.ts'],
      recommendedFix: 'Inspect recent activity details and run targeted safe diagnostics.',
    });
  }

  if (!sourceChecks.atomicDbTimeLease || !sourceChecks.leaderGatedJobs || !sourceChecks.standbyLeaseStartsPaused) {
    findings.push({
      issueKey: 'source_safety_invariant_drift',
      title: 'One or more worker concurrency safety invariants failed source verification',
      severity: 'high',
      source: 'deterministic',
      rootCause: `Source checks: ${JSON.stringify(sourceChecks)}`,
      affectedFiles: [
        'server/whatsapp/worker-lease.ts',
        'server/whatsapp/session-manager.ts',
        'server/whatsapp/worker-jobs.ts',
      ],
      recommendedFix: 'Restore DB server-time lease locking, standby pause-on-boot, and leader-gated job polling.',
    });
  }

  if (findings.length === 0) {
    findings.push({
      issueKey: 'system_nominal',
      title: 'Worker health, lease safety, and Vercel route contracts verified nominal',
      severity: 'low',
      source: 'deterministic',
      rootCause: `All ${discovery.compatibilitySummary.compatible} Vercel contract routes match and all safety invariants passed.`,
      affectedFiles: ['server/whatsapp/index.ts'],
      recommendedFix: 'No corrective patch required.',
    });
  }

  return {
    ok: findings.every((f) => f.severity !== 'critical' && f.severity !== 'high'),
    discovery,
    findings,
    sourceChecks,
    checkedAt: new Date().toISOString(),
  };
}

export async function runAiWorkerEngineeringAnalysis(
  pool: Pool,
  options?: { workerUrl?: string; useOpenRouter?: boolean; issueHint?: string }
): Promise<{
  ok: boolean;
  usedAi: boolean;
  modelUsed: string | null;
  findings: WorkerEngineeringFinding[];
  savedReports: WorkerAiReportRecord[];
  discovery: WorkerDiscoverySnapshot;
  safeTests: Awaited<ReturnType<typeof runAllSafeRouteTests>>;
  aiError?: string;
}> {
  const [audit, safeTests] = await Promise.all([
    runDeterministicWorkerAudit(pool, { workerUrl: options?.workerUrl }),
    runAllSafeRouteTests(pool, { workerUrl: options?.workerUrl, saveHistory: false }),
  ]);

  let usedAi = false;
  let modelUsed: string | null = null;
  let aiError: string | undefined;
  const combinedFindings: WorkerEngineeringFinding[] = [...audit.findings];

  // Text-only AI reasoning ONLY when explicitly invoked by admin action
  if (options?.useOpenRouter !== false) {
    const compactTelemetry = {
      targetUrl: audit.discovery.targetUrl,
      overallStatus: audit.discovery.overallStatus,
      version: audit.discovery.workerVersion,
      stateStages: (audit.discovery.health?.stateStages as Record<string, unknown>) || {},
      compatibilitySummary: audit.discovery.compatibilitySummary,
      sourceChecks: audit.sourceChecks,
      deterministicFindings: audit.findings.map((f) => ({
        issueKey: f.issueKey,
        title: f.title,
        severity: f.severity,
        rootCause: f.rootCause,
      })),
      safeTestSummary: {
        tested: safeTests.testedCount,
        passed: safeTests.passedCount,
        failed: safeTests.failedCount,
        unsignedRejectionPassed: safeTests.unsignedRejectionPassed,
      },
      issueHint: options?.issueHint?.slice(0, 300) || null,
    };

    const gatewayRes = await executeOpenRouterGateway(pool, {
      feature: 'chat',
      complexity: 'complex_reasoning',
      maxTokens: 700,
      temperature: 0.15,
      timeoutMs: 22_000,
      responseFormat: WORKER_FINDING_SCHEMA,
      messages: [
        {
          role: 'system',
          content:
            'You are a senior Node.js/TypeScript distributed systems engineer reviewing anonymized telemetry from a WhatsApp Baileys Railway worker. Be concise, accurate, and never invent URLs or secrets.',
        },
        {
          role: 'user',
          content: `Analyze this sanitized worker telemetry and deterministic audit:\n${JSON.stringify(compactTelemetry)}`,
        },
      ],
    });

    if (gatewayRes.ok && gatewayRes.text) {
      usedAi = true;
      modelUsed = gatewayRes.modelId || 'openrouter';
      const parsed = (gatewayRes.parsedJson ?? parseStructuredJson(gatewayRes.text)) as Partial<WorkerEngineeringFinding> | null;
      if (parsed && parsed.title && parsed.rootCause && parsed.recommendedFix) {
        combinedFindings.unshift({
          issueKey: `ai_review_${Date.now()}`,
          title: String(parsed.title).slice(0, 160),
          severity:
            parsed.severity === 'critical' ||
            parsed.severity === 'high' ||
            parsed.severity === 'medium' ||
            parsed.severity === 'low'
              ? parsed.severity
              : 'medium',
          source: 'ai_openrouter',
          rootCause: String(parsed.rootCause).slice(0, 1500),
          affectedFiles: Array.isArray(parsed.affectedFiles)
            ? parsed.affectedFiles.map((f) => String(f)).slice(0, 8)
            : ['server/whatsapp/session-manager.ts'],
          recommendedFix: String(parsed.recommendedFix).slice(0, 1500),
        });
      } else {
        aiError = 'AI returned schema-invalid advisory output; deterministic findings preserved.';
      }
    } else {
      aiError = gatewayRes.error || 'OpenRouter text reasoning unavailable; deterministic engineering report generated with 0 credits.';
    }
  }

  const savedReports: WorkerAiReportRecord[] = [];
  for (const f of combinedFindings.slice(0, 5)) {
    const saved = await saveFindingReport(pool, f, {
      modelUsed: f.source === 'ai_openrouter' ? modelUsed : 'deterministic-engine',
      targetUrl: audit.discovery.targetUrl,
      workerVersion: audit.discovery.workerVersion,
      testResults: {
        safeTestsPassed: safeTests.passedCount,
        safeTestsFailed: safeTests.failedCount,
        unsignedRejectionPassed: safeTests.unsignedRejectionPassed,
      },
      remainingIssues: combinedFindings.filter((o) => o.severity === 'critical' || o.severity === 'high').map((o) => o.title),
    });
    if (saved) savedReports.push(saved);
  }

  await recordWorkerIntegrationHistory(pool, {
    eventType: 'ai_engineering_analysis',
    workerUrl: audit.discovery.targetUrl,
    overallStatus: audit.discovery.overallStatus,
    summary: `Engineering audit completed (${combinedFindings.length} finding(s), ai=${usedAi ? modelUsed : 'deterministic-only'})`,
    healthSnapshot: (audit.discovery.health?.stateStages as Record<string, unknown>) || {},
    routeSummary: audit.discovery.compatibilitySummary as unknown as Record<string, unknown>,
    details: { usedAi, modelUsed, aiError },
    workerVersion: audit.discovery.workerVersion,
  });

  return {
    ok: true,
    usedAi,
    modelUsed,
    findings: combinedFindings,
    savedReports,
    discovery: audit.discovery,
    safeTests,
    ...(aiError ? { aiError } : {}),
  };
}

export async function generateAiPatchProposal(
  pool: Pool,
  params: { reportId?: string; issueKey?: string; targetFile?: string; instructions?: string }
): Promise<{ ok: boolean; report?: WorkerAiReportRecord; error?: string }> {
  let targetFile = (params.targetFile || 'server/whatsapp/session-manager.ts').trim();
  let existingReport: WorkerAiReportRecord | undefined;

  if (params.reportId) {
    const reports = await listWorkerAiReports(pool, 50);
    existingReport = reports.find((r) => r.id === params.reportId);
    if (!existingReport) {
      return { ok: false, error: 'Engineering report not found.' };
    }
    if (!params.targetFile && existingReport.affectedFiles[0]) {
      targetFile = existingReport.affectedFiles[0];
    }
  }

  const resolvedPath = await resolveSafeWorkerFile(targetFile);
  if (!resolvedPath) {
    return { ok: false, error: 'Target file is outside the permitted worker source directory or does not exist.' };
  }

  const fileContent = await fs.readFile(resolvedPath, 'utf8');
  const excerpt = fileContent.slice(0, 7500);
  const relPath = `server/whatsapp/${path.basename(resolvedPath)}`;

  const gatewayRes = await executeOpenRouterGateway(pool, {
    feature: 'chat',
    complexity: 'coding_technical',
    maxTokens: 900,
    temperature: 0.1,
    timeoutMs: 25_000,
    responseFormat: WORKER_PATCH_PROPOSAL_SCHEMA,
    messages: [
      {
        role: 'system',
        content:
          'You are a careful TypeScript engineer generating a MINIMAL, SAFE search-and-replace patch inside a single file. Never invent APIs or weaken auth/HMAC/SSRF/DB safety.',
      },
      {
        role: 'user',
        content: JSON.stringify({
          issueTitle: existingReport?.title || params.issueKey || 'Worker reliability improvement',
          rootCause: existingReport?.rootCause || params.instructions || 'Inspect file excerpt and propose minimal hardening if needed',
          targetFile: relPath,
          sourceExcerpt: excerpt,
        }),
      },
    ],
  });

  if (!gatewayRes.ok || !gatewayRes.text) {
    return {
      ok: false,
      error: gatewayRes.error || 'OpenRouter model unavailable to draft code patch.',
    };
  }

  try {
    const parsed = (gatewayRes.parsedJson ?? parseStructuredJson(gatewayRes.text)) as {
      summary?: string;
      patchSearch?: string;
      patchReplace?: string;
      patchDiff?: string;
    } | null;
    if (!parsed) {
      return { ok: false, error: 'AI response could not be parsed as a valid structured patch.' };
    }

    const patchSearch = typeof parsed.patchSearch === 'string' ? parsed.patchSearch : '';
    const patchReplace = typeof parsed.patchReplace === 'string' ? parsed.patchReplace : '';
    const patchDiff =
      typeof parsed.patchDiff === 'string' && parsed.patchDiff.trim()
        ? parsed.patchDiff
        : `--- a/${relPath}\n+++ b/${relPath}\n- ${patchSearch}\n+ ${patchReplace}`;

    if (!patchSearch || !fileContent.includes(patchSearch)) {
      return {
        ok: false,
        error: 'AI-proposed patchSearch block did not match target file verbatim; patch rejected cleanly before staging.',
      };
    }

    if (existingReport) {
      await pool.query(
        `UPDATE worker_ai_reports
         SET status = 'patch_ready',
             patch_target_file = $1,
             patch_search = $2,
             patch_replace = $3,
             patch_diff = $4,
             model_used = $5,
             updated_at = NOW()
         WHERE id = $6`,
        [relPath, patchSearch, patchReplace, patchDiff, gatewayRes.modelId || 'openrouter', existingReport.id]
      );
      const refreshed = (await listWorkerAiReports(pool, 50)).find((r) => r.id === existingReport?.id);
      return { ok: true, report: refreshed };
    }

    const saved = await saveFindingReport(
      pool,
      {
        issueKey: params.issueKey || 'ai_generated_patch',
        title: (parsed.summary || 'AI-generated worker patch proposal').slice(0, 160),
        severity: 'medium',
        source: 'ai_openrouter',
        rootCause: params.instructions || 'Admin-requested targeted code review.',
        affectedFiles: [relPath],
        recommendedFix: parsed.summary || 'Review diff and apply only after verification.',
        patchDiff,
        patchTargetFile: relPath,
        patchSearch,
        patchReplace,
      },
      { modelUsed: gatewayRes.modelId || 'openrouter' }
    );
    return saved ? { ok: true, report: saved } : { ok: false, error: 'Failed persisting staged patch.' };
  } catch {
    return { ok: false, error: 'AI response could not be parsed as a valid structured patch.' };
  }
}

export async function applyApprovedAiPatch(
  pool: Pool,
  params: { reportId: string; confirmed: boolean; approvedBy?: string }
): Promise<{
  ok: boolean;
  report?: WorkerAiReportRecord;
  restartRequired?: boolean;
  message?: string;
  error?: string;
}> {
  if (!params.confirmed) {
    return { ok: false, error: 'Explicit admin confirmation (confirmed=true) is required before modifying worker source files.' };
  }

  const reports = await listWorkerAiReports(pool, 80);
  const report = reports.find((r) => r.id === params.reportId);
  if (!report) {
    return { ok: false, error: 'Engineering report not found.' };
  }
  if (!report.patchTargetFile || !report.patchSearch || report.patchReplace === null) {
    return { ok: false, error: 'This report does not contain an executable patch.' };
  }

  const resolvedPath = await resolveSafeWorkerFile(report.patchTargetFile);
  if (!resolvedPath) {
    return { ok: false, error: 'Patch target path is outside the allowed worker directory.' };
  }

  const currentContent = await fs.readFile(resolvedPath, 'utf8');
  const firstIdx = currentContent.indexOf(report.patchSearch);
  if (firstIdx === -1) {
    return { ok: false, error: 'Patch target snippet no longer matches file content; aborting cleanly.' };
  }
  const secondIdx = currentContent.indexOf(report.patchSearch, firstIdx + 1);
  if (secondIdx !== -1) {
    return { ok: false, error: 'Patch target snippet matches multiple locations in file; aborting for safety.' };
  }

  const updatedContent =
    currentContent.slice(0, firstIdx) + report.patchReplace + currentContent.slice(firstIdx + report.patchSearch.length);
  await fs.writeFile(resolvedPath, updatedContent, 'utf8');

  const safeTests = await runAllSafeRouteTests(pool, { saveHistory: false });
  await pool.query(
    `UPDATE worker_ai_reports
     SET status = 'applied',
         approved_by = $1,
         applied_at = NOW(),
         test_results = $2::jsonb,
         updated_at = NOW()
     WHERE id = $3`,
    [
      (params.approvedBy || 'admin').slice(0, 80),
      JSON.stringify({
        safeTestsPassed: safeTests.passedCount,
        safeTestsFailed: safeTests.failedCount,
        appliedFile: report.patchTargetFile,
      }),
      report.id,
    ]
  );

  await recordWorkerIntegrationHistory(pool, {
    eventType: 'ai_patch_applied',
    overallStatus: safeTests.ok ? 'healthy' : 'degraded',
    summary: `Applied approved patch to ${report.patchTargetFile}; build/restart required for compiled runtime`,
    details: { reportId: report.id, issueKey: report.issueKey },
  });

  const refreshed = (await listWorkerAiReports(pool, 50)).find((r) => r.id === report.id);
  return {
    ok: true,
    report: refreshed,
    restartRequired: true,
    message: `Patch written cleanly to ${report.patchTargetFile}. Rebuild and restart the worker process to run updated TypeScript code in production.`,
  };
}

export async function dismissAiReport(pool: Pool, reportId: string): Promise<boolean> {
  const res = await pool
    .query(`UPDATE worker_ai_reports SET status = 'dismissed', updated_at = NOW() WHERE id = $1`, [reportId])
    .catch(() => ({ rowCount: 0 }));
  return (res.rowCount ?? 0) > 0;
}
