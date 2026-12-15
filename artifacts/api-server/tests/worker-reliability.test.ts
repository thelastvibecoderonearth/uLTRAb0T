import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import type { Pool } from 'pg';
import { adminPage } from '../src/whatsapp/admin-page.js';
import { importPhoneContacts } from '../src/whatsapp/identity-resolver.js';
import { WhatsAppSessionManager } from '../src/whatsapp/session-manager.js';
import {
  compareManifestWithContract,
  normalizeAndValidateWorkerUrl,
} from '../src/whatsapp/worker-intelligence.js';
import {
  acquireOrRenewWorkerLease,
  forceClaimWorkerLease,
  releaseWorkerLease,
  verifyWorkerLeaseOwnership,
} from '../src/whatsapp/worker-lease.js';
import { buildWorkerManifestPayload } from '../src/whatsapp/worker-manifest.js';

function createMockLeasePool() {
  let storedRow: Record<string, unknown> | null = null;
  let dbNowMs = 1_700_000_000_000;
  let lockChain: Promise<void> = Promise.resolve();

  const pool = {
    connect: async () => {
      let releaseLock: () => void = () => {};
      const myTurn = new Promise<void>((res) => {
        releaseLock = res;
      });
      const prev = lockChain;
      lockChain = prev.then(() => myTurn);
      await prev;

      let released = false;
      const finishTx = () => {
        if (!released) {
          released = true;
          releaseLock();
        }
      };

      return {
        query: async (sql: string, params?: unknown[]) => {
          if (sql === 'BEGIN') return { rows: [], rowCount: 0 };
          if (sql === 'COMMIT' || sql === 'ROLLBACK') {
            return { rows: [], rowCount: 0 };
          }
          if (sql.includes('INSERT INTO system_settings')) {
            if (!storedRow) storedRow = {};
            return { rows: [], rowCount: 1 };
          }
          if (sql.includes('SELECT value') && sql.includes('FOR UPDATE')) {
            return {
              rows: [{ value: storedRow, db_now_ms: dbNowMs }],
              rowCount: 1,
            };
          }
          if (sql.includes('UPDATE system_settings')) {
            storedRow = JSON.parse(String(params?.[1] || '{}'));
            return { rows: [], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        },
        release: finishTx,
      };
    },
    query: async (sql: string) => {
      if (sql.includes('SELECT value') && sql.includes('FROM system_settings')) {
        return {
          rows: storedRow ? [{ value: storedRow, db_now_ms: dbNowMs }] : [],
          rowCount: storedRow ? 1 : 0,
        };
      }
      return { rows: [], rowCount: 0 };
    },
  } as unknown as Pool;

  return {
    pool,
    advanceDbClock: (ms: number) => {
      dbNowMs += ms;
    },
  };
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (addr && typeof addr === 'object') {
        const p = addr.port;
        srv.close(() => resolve(p));
      } else {
        srv.close(() => reject(new Error('Failed allocating port')));
      }
    });
  });
}

function signHmac(secret: string, bodyStr = '', offsetMs = 0) {
  const ts = String(Date.now() + offsetMs);
  const sig = crypto.createHmac('sha256', secret).update(`${ts}.${bodyStr}`).digest('hex');
  return { ts, sig };
}

test('worker-lease: atomic acquisition, concurrent standby block, DB-time expiry takeover, monotonic fencing & owner-only release', async () => {
  const mock = createMockLeasePool();

  // Simultaneous startup contention: worker-a and worker-b race
  const [a1, b1] = await Promise.all([
    acquireOrRenewWorkerLease(mock.pool, 'worker-a', 25_000),
    acquireOrRenewWorkerLease(mock.pool, 'worker-b', 25_000),
  ]);
  assert.equal(a1.acquired, true);
  assert.equal(a1.fencingToken, 1);
  assert.equal(b1.acquired, false);
  assert.equal(b1.currentOwner, 'worker-a');

  // forceClaim must NOT steal from active live leader
  const stealAttempt = await forceClaimWorkerLease(mock.pool, 'worker-b', 25_000);
  assert.equal(stealAttempt, false);

  // Ownership + fencing token verification
  assert.equal((await verifyWorkerLeaseOwnership(mock.pool, 'worker-a', 1)).valid, true);
  assert.equal((await verifyWorkerLeaseOwnership(mock.pool, 'worker-a', 99)).valid, false);
  assert.equal((await verifyWorkerLeaseOwnership(mock.pool, 'worker-b')).valid, false);

  // Worker B cannot release Worker A's lease
  assert.equal(await releaseWorkerLease(mock.pool, 'worker-b'), false);

  // Advance DB clock past 25s expiry -> Worker B takes over with incremented fencingToken = 2
  mock.advanceDbClock(26_000);
  const b2 = await acquireOrRenewWorkerLease(mock.pool, 'worker-b', 25_000);
  assert.equal(b2.acquired, true);
  assert.equal(b2.currentOwner, 'worker-b');
  assert.equal(b2.fencingToken, 2);

  // Worker B cleanly releases its own lease, allowing Worker A to acquire with token = 3
  assert.equal(await releaseWorkerLease(mock.pool, 'worker-b'), true);
  const a2 = await acquireOrRenewWorkerLease(mock.pool, 'worker-a', 25_000);
  assert.equal(a2.acquired, true);
  assert.equal(a2.fencingToken, 3);
});

test('session-manager: starts paused until leader lease granted & exposes accurate 7-stage reliability telemetry', () => {
  const unconfiguredPool = {
    query: async () => ({ rows: [], rowCount: 0 }),
    connect: async () => ({ query: async () => ({ rows: [], rowCount: 0 }), release: () => {} }),
  } as unknown as Pool;

  const manager = new WhatsAppSessionManager(unconfiguredPool);
  const initial = manager.getReliabilityTelemetry();
  assert.equal(initial.workerLeaseAcquired, false);
  assert.equal(initial.stateStages.workerLeaseAcquired, false);
  assert.equal(initial.stateStages.whatsappConnected, false);

  manager.setLeadershipState(true, 7);
  const acquired = manager.getReliabilityTelemetry();
  assert.equal(acquired.workerLeaseAcquired, true);
  assert.equal(acquired.fencingToken, 7);
  assert.equal(acquired.stateStages.workerLeaseAcquired, true);

  manager.setLeadershipState(false, 7);
  assert.equal(manager.getReliabilityTelemetry().workerLeaseAcquired, false);
});

test('worker-manifest & SSRF validator: contract coverage is 100% and internal/metadata URLs are blocked', async () => {
  const manifest = buildWorkerManifestPayload();
  const fullCompat = compareManifestWithContract(manifest.routes);
  assert.equal(fullCompat.summary.missing, 0);
  assert.equal(fullCompat.summary.incompatible, 0);
  assert.ok(manifest.routes.some((r) => r.path === '/internal/whatsapp/contacts/import'));

  const partialCompat = compareManifestWithContract([
    { path: '/health', method: 'GET', auth: 'none' },
  ]);
  assert.ok(partialCompat.summary.missing > 0);

  const badUrls = [
    'http://example.com',
    'https://localhost:3000',
    'https://127.0.0.1:8080',
    'https://169.254.169.254/latest/meta-data',
    'https://10.0.0.5',
    'https://192.168.1.10',
    'https://[::1]/worker',
    'https://user:pass@worker.example.com',
    'https://worker.example.com?token=abc',
  ];
  for (const url of badUrls) {
    const res = await normalizeAndValidateWorkerUrl(url);
    assert.equal(res.ok, false, `Expected ${url} to be rejected by SSRF guard`);
  }
});

test('identity-resolver: importPhoneContacts normalizes local numbers, deduplicates, and writes idempotent SQL', async () => {
  const insertedJids: string[] = [];
  const mockPool = {
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes('FROM whatsapp_lid_mappings')) {
        return { rows: [] };
      }
      if (sql.includes('INSERT INTO whatsapp_contacts')) {
        insertedJids.push(String(params?.[3] || ''));
        return { rows: [{ inserted: true }] };
      }
      return { rows: [] };
    },
  } as unknown as Pool;

  const out = await importPhoneContacts(mockPool, {
    userId: 'user-123',
    defaultCountryCode: '254',
    contacts: [
      { name: 'Alice', phone: '0712 345 678' },
      { name: 'Alice Dup', phone: '+254712345678' },
      { name: 'Bob', phone: '2540722000111' },
      { name: 'Invalid', phone: 'abc' },
    ],
  });

  assert.equal(out.ok, true);
  assert.equal(out.imported, 2);
  assert.equal(out.skipped, 1);
  assert.deepEqual(insertedJids, ['254712345678@s.whatsapp.net', '254722000111@s.whatsapp.net']);
});

test('admin-page: inline script parses cleanly with vm.Script and renders Worker Intel + Phone Contacts Import', () => {
  assert.ok(adminPage.includes('id="sec-worker-intel"'));
  assert.ok(adminPage.includes('id="pick-phone-contacts-btn"'));
  assert.ok(adminPage.includes('7. Message Pipeline'));

  const scriptMatches = Array.from(adminPage.matchAll(/<script>([\s\S]*?)<\/script>/g));
  assert.ok(scriptMatches.length >= 1, 'Expected inline script block in adminPage');
  for (const match of scriptMatches) {
    assert.doesNotThrow(() => {
      new vm.Script(match[1], { filename: 'admin-page-inline.js' });
    });
  }
});

test('live worker HTTP server: enforces HMAC, serves /health, manifest, worker health, diagnostics, and exits cleanly on SIGTERM', async () => {
  const port = await getFreePort();
  const secret = 'test-hmac-secret-1234567890abcdef';
  const entryPath = path.resolve(process.cwd(), 'artifacts/api-server/dist/index.mjs');

  const child = spawn(process.execPath, [entryPath], {
    cwd: process.cwd(),
    env: {
      PATH: process.env.PATH,
      PORT: String(port),
      APP_SECRET: secret,
      NODE_ENV: 'test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    // Poll until listening
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try {
        const res = await fetch(`${baseUrl}/healthz`);
        if (res.ok) {
          ready = true;
          break;
        }
      } catch {
        // retry
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(ready, true, 'Worker server failed to bind ephemeral port');

    // Public /health exposes 7 differentiated stages accurately
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as Record<string, unknown>;
    assert.equal((healthJson.stateStages as Record<string, unknown>).workerProcessOnline, true);
    assert.equal((healthJson.stateStages as Record<string, unknown>).databaseConnected, false);
    assert.equal((healthJson.stateStages as Record<string, unknown>).whatsappConnected, false);

    // Unsigned /internal/worker/manifest strictly rejected with 401
    const unsignedManifest = await fetch(`${baseUrl}/internal/worker/manifest`);
    assert.equal(unsignedManifest.status, 401);

    // Expired timestamp (>60s) strictly rejected with 401
    const expiredHmac = signHmac(secret, '', -120_000);
    const expiredRes = await fetch(`${baseUrl}/internal/worker/health`, {
      headers: { 'X-Worker-Timestamp': expiredHmac.ts, 'X-Worker-Signature': expiredHmac.sig },
    });
    assert.equal(expiredRes.status, 401);

    // Signed GET /internal/worker/manifest succeeds
    const manifestHmac = signHmac(secret, '');
    const signedManifest = await fetch(`${baseUrl}/internal/worker/manifest`, {
      headers: { 'X-Worker-Timestamp': manifestHmac.ts, 'X-Worker-Signature': manifestHmac.sig },
    });
    assert.equal(signedManifest.status, 200);
    const manifestData = (await signedManifest.json()) as { routes?: unknown[] };
    assert.ok(Array.isArray(manifestData.routes) && manifestData.routes.length >= 30);

    // Signed GET /internal/worker/health succeeds
    const healthHmac = signHmac(secret, '');
    const signedHealth = await fetch(`${baseUrl}/internal/worker/health`, {
      headers: { 'X-Worker-Timestamp': healthHmac.ts, 'X-Worker-Signature': healthHmac.sig },
    });
    assert.equal(signedHealth.status, 200);

    // Signed POST /internal/worker/diagnostics succeeds
    const diagBody = JSON.stringify({ includeActivity: true });
    const diagHmac = signHmac(secret, diagBody);
    const signedDiag = await fetch(`${baseUrl}/internal/worker/diagnostics`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Worker-Timestamp': diagHmac.ts,
        'X-Worker-Signature': diagHmac.sig,
      },
      body: diagBody,
    });
    assert.equal(signedDiag.status, 200);
    const diagData = (await signedDiag.json()) as { checks?: unknown[] };
    assert.ok(Array.isArray(diagData.checks) && diagData.checks.length >= 4);

    // SIGTERM exits cleanly
    const exitCodePromise = new Promise<number | null>((resolve) => {
      child.once('exit', (code) => resolve(code));
    });
    child.kill('SIGTERM');
    const exitCode = await exitCodePromise;
    assert.equal(exitCode, 0);
  } finally {
    if (!child.killed && child.exitCode === null) {
      child.kill('SIGKILL');
    }
  }
});
