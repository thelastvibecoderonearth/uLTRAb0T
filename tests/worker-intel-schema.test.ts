import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import { ensurePlatformTables } from '../server/whatsapp/platform-schema.js';
import { listWorkerIntegrationHistory, recordWorkerIntegrationHistory } from '../server/whatsapp/worker-intelligence.js';
import { listWorkerAiReports } from '../server/whatsapp/worker-ai-engineer.js';

function createMockPool(onQuery: (sql: string, params?: unknown[]) => { rows: unknown[] }) {
  const queries: Array<{ sql: string; params?: unknown[] }> = [];
  const pool = {
    async query(sql: string, params?: unknown[]) {
      queries.push({ sql, params });
      return onQuery(sql, params);
    },
  } as unknown as Pool;
  return { pool, queries };
}

test('platform schema creates and migrates all Vercel Drizzle columns for worker_ai_reports & worker_integration_history', async () => {
  const { pool, queries } = createMockPool(() => ({ rows: [] }));
  await ensurePlatformTables(pool);

  const allSql = queries.map((q) => q.sql).join('\n');

  const expectedReportCols = [
    'id',
    'severity',
    'title',
    'summary',
    'findings',
    'target_url',
    'worker_version',
    'engine_used',
    'created_at',
  ];
  for (const col of expectedReportCols) {
    assert.match(
      allSql,
      new RegExp(`worker_ai_reports[\\s\\S]*\\b${col}\\b`, 'i'),
      `Missing worker_ai_reports column: ${col}`
    );
  }

  const expectedHistoryCols = [
    'id',
    'event_type',
    'status',
    'target_url',
    'worker_version',
    'summary',
    'details',
    'created_at',
  ];
  for (const col of expectedHistoryCols) {
    assert.match(
      allSql,
      new RegExp(`worker_integration_history[\\s\\S]*\\b${col}\\b`, 'i'),
      `Missing worker_integration_history column: ${col}`
    );
  }

  assert.match(allSql, /ALTER TABLE worker_ai_reports ADD COLUMN IF NOT EXISTS summary/i);
  assert.match(allSql, /ALTER TABLE worker_ai_reports ADD COLUMN IF NOT EXISTS findings/i);
  assert.match(allSql, /ALTER TABLE worker_ai_reports ADD COLUMN IF NOT EXISTS target_url/i);
  assert.match(allSql, /ALTER TABLE worker_ai_reports ADD COLUMN IF NOT EXISTS worker_version/i);
  assert.match(allSql, /ALTER TABLE worker_ai_reports ADD COLUMN IF NOT EXISTS engine_used/i);
  assert.match(allSql, /ALTER TABLE worker_integration_history ADD COLUMN IF NOT EXISTS status/i);
  assert.match(allSql, /ALTER TABLE worker_integration_history ADD COLUMN IF NOT EXISTS target_url/i);
});

test('worker_integration_history writes and reads both worker-native and Vercel column names', async () => {
  const { pool, queries } = createMockPool((sql) => {
    if (/SELECT/i.test(sql)) {
      return {
        rows: [
          {
            id: '00000000-0000-0000-0000-000000000001',
            event_type: 'discovery',
            worker_url: 'https://worker.example.up.railway.app',
            overall_status: 'healthy',
            summary: 'All routes healthy',
            health_snapshot: {},
            route_summary: {},
            details: { ok: true },
            worker_version: '3.0.0',
            created_at: new Date('2026-12-15T00:00:00Z'),
          },
        ],
      };
    }
    return { rows: [] };
  });

  await recordWorkerIntegrationHistory(pool, {
    eventType: 'discovery',
    workerUrl: 'https://worker.example.up.railway.app',
    overallStatus: 'healthy',
    summary: 'All routes healthy',
    workerVersion: '3.0.0',
  });

  const insertSql = queries.find((q) => /INSERT INTO worker_integration_history/i.test(q.sql));
  assert.ok(insertSql, 'Expected INSERT into worker_integration_history');
  assert.match(insertSql.sql, /\bworker_url\b/);
  assert.match(insertSql.sql, /\btarget_url\b/);
  assert.match(insertSql.sql, /\boverall_status\b/);
  assert.match(insertSql.sql, /\bstatus\b/);

  const rows = await listWorkerIntegrationHistory(pool, 8);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].workerUrl, 'https://worker.example.up.railway.app');
  assert.equal(rows[0].overallStatus, 'healthy');

  const selectSql = queries.find((q) => /FROM worker_integration_history/i.test(q.sql));
  assert.ok(selectSql);
  assert.match(selectSql.sql, /COALESCE\(worker_url,\s*target_url\)/i);
  assert.match(selectSql.sql, /COALESCE\(overall_status,\s*status/i);
});

test('listWorkerAiReports tolerates rows created using Vercel Drizzle columns only', async () => {
  const { pool } = createMockPool(() => ({
    rows: [
      {
        id: '00000000-0000-0000-0000-000000000002',
        severity: 'low',
        title: 'Vercel-authored report',
        summary: 'Zero errors detected',
        findings: [{ title: 'Healthy' }],
        target_url: 'https://worker.example.up.railway.app',
        worker_version: '3.0.0',
        engine_used: 'vercel-checker',
        created_at: new Date('2026-12-15T00:00:00Z'),
        updated_at: new Date('2026-12-15T00:00:00Z'),
      },
    ],
  }));

  const reports = await listWorkerAiReports(pool, 10);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].issueKey, 'general');
  assert.equal(reports[0].summary, 'Zero errors detected');
  assert.equal(reports[0].engineUsed, 'vercel-checker');
  assert.equal(reports[0].targetUrl, 'https://worker.example.up.railway.app');
  assert.equal(reports[0].workerVersion, '3.0.0');
  assert.equal(reports[0].findings.length, 1);
});
