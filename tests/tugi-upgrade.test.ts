import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import {
  MENU_CATEGORIES,
  TOTAL_REAL_COMMANDS,
  renderAllMenu,
  renderCategoryMenu,
  renderMainMenu,
} from '../server/whatsapp/menu-router.ts';
import {
  MAX_WELCOME_ATTEMPTS,
  buildConnectionWelcomeMessage,
  deliverConnectionWelcomeOnce,
  resolveOwnAccountChatJid,
  shouldAttemptWelcomeDelivery,
} from '../server/whatsapp/welcome-delivery.ts';
import {
  deleteAccountMemories,
  extractUsefulAccountMemories,
  formatRelevantMemoriesBlock,
  isSensitiveMemoryContent,
  retrieveRelevantAccountMemories,
  scoreMemoryRelevance,
  upsertAccountMemories,
} from '../server/whatsapp/account-memory.ts';
import { FairAccountScheduler } from '../server/whatsapp/fair-scheduler.ts';
import {
  buildInFlightDedupKey,
  getActiveAiRequestCount,
  resolveOptimalMaxTokens,
  type GatewayChatRequest,
} from '../server/whatsapp/openrouter-gateway.ts';

function createMockConnectionPool(initial: {
  welcome_sent_at: Date | null;
  welcome_attempts: number;
  welcome_account_jid: string | null;
}) {
  const state = { ...initial, lastError: null as string | null };
  const queries: Array<{ sql: string; params: unknown[] }> = [];

  const pool = {
    async query(sql: string, params: unknown[] = []) {
      queries.push({ sql, params });
      if (/SELECT\s+welcome_sent_at/i.test(sql)) {
        return { rows: [{ ...state }], rowCount: 1 };
      }
      if (/SET\s+welcome_attempts\s*=\s*welcome_attempts\s*\+\s*1/i.test(sql)) {
        if (state.welcome_sent_at || state.welcome_attempts >= MAX_WELCOME_ATTEMPTS) {
          return { rows: [], rowCount: 0 };
        }
        state.welcome_attempts += 1;
        state.welcome_account_jid = String(params[2] ?? state.welcome_account_jid ?? '');
        return { rows: [{ welcome_attempts: state.welcome_attempts }], rowCount: 1 };
      }
      if (/SET\s+welcome_sent_at\s*=\s*NOW\(\)/i.test(sql)) {
        state.welcome_sent_at = new Date();
        state.welcome_account_jid = String(params[2] ?? state.welcome_account_jid ?? '');
        state.lastError = null;
        return { rows: [], rowCount: 1 };
      }
      if (/SET\s+welcome_last_error/i.test(sql)) {
        state.lastError = String(params[2] ?? '');
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
  } as unknown as Pool;

  return { pool, state, queries };
}

test('Tugi-Responder menu renders compact red/green theme across Styles 1, 2, and 3', () => {
  assert.equal(MENU_CATEGORIES.length, 10);
  assert.ok(TOTAL_REAL_COMMANDS >= 80);

  const style3 = renderMainMenu({
    prefix: '.',
    menuStyle: 3,
    botMode: 'public',
    pushName: 'Kham',
    appUrl: 'https://ultrab0t-production.up.railway.app/',
  });
  assert.match(style3, /TUGI-RESPONDER/i);
  assert.match(style3, /ULTIMATE OS/i);
  assert.match(style3, /ACCESS GRANTED/i);
  assert.match(style3, /🟢/);
  assert.match(style3, /\.allmenu/);
  assert.match(style3, /\.pair/);
  assert.match(style3, /\.mode/);
  assert.match(style3, /\.setmenu/);

  const privateMenu = renderMainMenu({
    prefix: '.',
    menuStyle: 3,
    botMode: 'private',
    pushName: 'Kham',
  });
  assert.match(privateMenu, /🔴/);
  assert.match(privateMenu, /PRIVATE/i);

  const style1 = renderMainMenu({ prefix: '.', menuStyle: 1, botMode: 'public' });
  const style2 = renderMainMenu({ prefix: '.', menuStyle: 2, botMode: 'public' });
  assert.ok(style1.includes('🟢') && style1.includes('.ownermenu'));
  assert.ok(style2.includes('🟢') && style2.includes('.aimenu'));

  const catMenu = renderCategoryMenu(2, { prefix: '.', menuStyle: 3, botMode: 'public' });
  assert.ok(catMenu && catMenu.includes('🟢'));

  const allMenu = renderAllMenu({ prefix: '.', menuStyle: 3, botMode: 'public' });
  assert.ok(allMenu.includes('TUGI-RESPONDER') && allMenu.includes('🟢'));
});

test('Own account JID resolution normalizes device-qualified WhatsApp IDs safely', () => {
  assert.equal(resolveOwnAccountChatJid('254712345678:12@s.whatsapp.net'), '254712345678@s.whatsapp.net');
  assert.equal(resolveOwnAccountChatJid('254712345678:3@lid'), '254712345678@lid');
  assert.equal(resolveOwnAccountChatJid(''), null);
  assert.equal(resolveOwnAccountChatJid('123@s.whatsapp.net'), null);
});

test('Connection welcome sends strictly once to own chat on enrollment and skips on reconnect', async () => {
  const { pool, state } = createMockConnectionPool({
    welcome_sent_at: null,
    welcome_attempts: 0,
    welcome_account_jid: null,
  });

  const sentTo: Array<{ jid: string; text: string }> = [];
  const sock = {
    user: { id: '254700112233:4@s.whatsapp.net', name: 'Alex' },
    async sendMessage(jid: string, payload: { text: string }) {
      sentTo.push({ jid, text: payload.text });
      return { key: { id: 'wamid-1' } };
    },
  };

  const first = await deliverConnectionWelcomeOnce(pool, {
    sessionId: 'sess-welcome-1',
    userId: 'user-1',
    sock,
    prefix: '.',
    sleepFn: async () => {},
  });
  assert.equal(first.sent, true);
  assert.equal(first.targetJid, '254700112233@s.whatsapp.net');
  assert.equal(sentTo.length, 1);
  assert.equal(sentTo[0].jid, '254700112233@s.whatsapp.net');
  assert.match(sentTo[0].text, /Tugi-Responder/i);
  assert.match(sentTo[0].text, /\.menu/);
  assert.ok(state.welcome_sent_at);

  // Simulated reconnect / worker restart MUST NOT send a duplicate welcome
  const second = await deliverConnectionWelcomeOnce(pool, {
    sessionId: 'sess-welcome-1',
    userId: 'user-1',
    sock,
    prefix: '.',
    sleepFn: async () => {},
  });
  assert.equal(second.sent, false);
  assert.equal(second.skipped, 'already_sent');
  assert.equal(sentTo.length, 1);
});

test('Welcome delivery retries with backoff and stops at MAX_WELCOME_ATTEMPTS', async () => {
  const { pool, state } = createMockConnectionPool({
    welcome_sent_at: null,
    welcome_attempts: 0,
    welcome_account_jid: null,
  });

  let sendCalls = 0;
  const sock = {
    user: { id: '254799887766:1@s.whatsapp.net', name: 'Sam' },
    async sendMessage() {
      sendCalls += 1;
      throw new Error('temporary network drop');
    },
  };

  const res = await deliverConnectionWelcomeOnce(pool, {
    sessionId: 'sess-welcome-retry',
    userId: 'user-retry',
    sock,
    sleepFn: async () => {},
  });
  assert.equal(res.sent, false);
  assert.equal(sendCalls, MAX_WELCOME_ATTEMPTS);
  assert.equal(state.welcome_attempts, MAX_WELCOME_ATTEMPTS);
  assert.equal(
    shouldAttemptWelcomeDelivery(
      { welcome_sent_at: state.welcome_sent_at, welcome_attempts: state.welcome_attempts },
      '254799887766@s.whatsapp.net'
    ),
    false
  );

  // Message formatter sanity
  const msg = buildConnectionWelcomeMessage({ pushName: 'Sam', prefix: '!' });
  assert.match(msg, /!menu/);
});

test('FairAccountScheduler runs 20 simultaneous accounts with per-chat order and error isolation', async () => {
  const scheduler = new FairAccountScheduler({
    maxGlobalConcurrency: 20,
    maxPerAccountConcurrency: 2,
    maxQueuePerAccount: 50,
  });

  const finishedAccounts: string[] = [];
  const chatOrder: string[] = [];
  const tasks: Promise<void>[] = [];

  for (let i = 1; i <= 20; i++) {
    const accountId = `acct-${String(i).padStart(2, '0')}`;
    const chatKey = `${accountId}::peer-1`;

    tasks.push(
      scheduler
        .enqueue(accountId, chatKey, async () => {
          await new Promise((r) => setTimeout(r, 15));
          if (i === 7) {
            throw new Error('simulated account 7 failure');
          }
          chatOrder.push(`${accountId}:1`);
        })
        .catch(() => {
          // Account 7 fails independently without breaking any other account
        })
    );

    tasks.push(
      scheduler.enqueue(accountId, chatKey, async () => {
        await new Promise((r) => setTimeout(r, 5));
        chatOrder.push(`${accountId}:2`);
        finishedAccounts.push(accountId);
      })
    );
  }

  await Promise.all(tasks);

  assert.equal(finishedAccounts.length, 20);
  // Verify per-chat strict ordering for every non-failing account
  for (let i = 1; i <= 20; i++) {
    if (i === 7) continue;
    const accountId = `acct-${String(i).padStart(2, '0')}`;
    const idx1 = chatOrder.indexOf(`${accountId}:1`);
    const idx2 = chatOrder.indexOf(`${accountId}:2`);
    assert.ok(idx1 >= 0 && idx2 > idx1, `Expected strict ordering for ${accountId}`);
  }

  // Verify clean removal on disconnect
  scheduler.clearAccount('acct-01');
  const stats = scheduler.getStats();
  assert.equal(stats.pendingTasks, 0);
  assert.equal(stats.activeGlobal, 0);
  assert.ok(stats.completedCount >= 39);
});

test('AI gateway deduplication key, active counter, and optimal token budget helpers', () => {
  const baseReq: GatewayChatRequest = {
    feature: 'chat',
    userId: 'user-a',
    messages: [{ role: 'user', content: 'Hello Tugi' }],
    maxTokens: 200,
  };
  const keyA = buildInFlightDedupKey(baseReq);
  const keyASame = buildInFlightDedupKey({ ...baseReq });
  const keyB = buildInFlightDedupKey({ ...baseReq, userId: 'user-b' });
  const keySkip = buildInFlightDedupKey({ ...baseReq, skipDedup: true });

  assert.ok(keyA);
  assert.equal(keyA, keyASame);
  assert.notEqual(keyA, keyB);
  assert.equal(keySkip, null);
  assert.equal(getActiveAiRequestCount(), 0);

  const simpleTokens = resolveOptimalMaxTokens({
    complexity: 'simple',
    defaultMaxOutputTokens: 400,
    requestedMaxTokens: 350,
  });
  const complexTokens = resolveOptimalMaxTokens({
    complexity: 'complex',
    defaultMaxOutputTokens: 400,
    requestedMaxTokens: 350,
  });
  assert.ok(simpleTokens <= complexTokens);
});

test('Account memory enforces strict user isolation, filters sensitive data, replaces stale facts, and ranks relevance', async () => {
  // Sensitive info rejection
  assert.equal(isSensitiveMemoryContent('My password is SuperSecret123'), true);
  assert.equal(isSensitiveMemoryContent('OTP code 482910'), true);
  assert.equal(isSensitiveMemoryContent('API key sk-or-v1-abcdef1234567890abcdef1234'), true);
  assert.equal(isSensitiveMemoryContent('Card 4532 1234 5678 9010'), true);
  assert.equal(isSensitiveMemoryContent('Prefers concise Swahili replies'), false);

  const extractedBad = extractUsefulAccountMemories({
    messageText: 'My OTP is 123456 do not forget',
    facts: ['city: Nairobi'],
  });
  assert.equal(extractedBad.length, 0);

  const extractedGood = extractUsefulAccountMemories({
    messageText: 'I live in Nairobi and love black coffee',
    likes: ['black coffee'],
    facts: ['city: Nairobi'],
    styleSummary: 'Short friendly replies',
  });
  assert.equal(extractedGood.length, 3);

  // In-memory mock DB mirroring account_memories uniqueness & strict user_id filtering
  type Row = {
    id: string;
    user_id: string;
    account_session_id: string;
    remote_jid: string;
    category: 'preferences' | 'personal_context' | 'conversation_context' | 'communication_style';
    memory_key: string | null;
    content: string;
    content_hash: string;
    relevance: number;
    created_at: Date;
    updated_at: Date;
  };
  const rows: Row[] = [];
  let seq = 1;
  const mockPool = {
    async query(sql: string, params: unknown[] = []) {
      if (/DELETE FROM account_memories/i.test(sql) && /memory_key\s*=\s*\$4/i.test(sql)) {
        const [uid, jid, cat, key, hash] = params;
        for (let i = rows.length - 1; i >= 0; i--) {
          const r = rows[i];
          if (r.user_id === uid && r.remote_jid === jid && r.category === cat && r.memory_key === key && r.content_hash !== hash) {
            rows.splice(i, 1);
          }
        }
        return { rows: [], rowCount: 1 };
      }
      if (/DELETE FROM account_memories/i.test(sql)) {
        const [uid, jid] = params;
        let removed = 0;
        for (let i = rows.length - 1; i >= 0; i--) {
          if (rows[i].user_id === uid && (!jid || rows[i].remote_jid === jid)) {
            rows.splice(i, 1);
            removed += 1;
          }
        }
        return { rows: [], rowCount: removed };
      }
      if (/INSERT INTO account_memories/i.test(sql)) {
        const [uid, sid, jid, cat, key, content, hash, rel] = params as [
          string, string, string, Row['category'], string | null, string, string, number
        ];
        const existing = rows.find((r) => r.user_id === uid && r.remote_jid === jid && r.category === cat && r.content_hash === hash);
        if (existing) {
          existing.relevance = Math.max(existing.relevance, rel);
          existing.updated_at = new Date();
          return { rows: [], rowCount: 1 };
        }
        rows.push({
          id: `mem-${seq++}`,
          user_id: uid,
          account_session_id: sid,
          remote_jid: jid,
          category: cat,
          memory_key: key,
          content,
          content_hash: hash,
          relevance: rel,
          created_at: new Date(),
          updated_at: new Date(),
        });
        return { rows: [], rowCount: 1 };
      }
      if (/SELECT[\s\S]+FROM account_memories/i.test(sql)) {
        const [uid, jid] = params;
        return { rows: rows.filter((r) => r.user_id === uid && r.remote_jid === jid), rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
  } as unknown as Pool;

  await upsertAccountMemories(mockPool, {
    userId: 'user-A',
    accountSessionId: 'sess-A',
    remoteJid: '254711111111@s.whatsapp.net',
    candidates: [
      { category: 'personal_context', memoryKey: 'city', content: 'City: Mombasa', relevance: 0.8 },
      { category: 'preferences', memoryKey: 'drink', content: 'Prefers espresso coffee', relevance: 0.7 },
    ],
  });
  // Update outdated city fact
  await upsertAccountMemories(mockPool, {
    userId: 'user-A',
    accountSessionId: 'sess-A',
    remoteJid: '254711111111@s.whatsapp.net',
    candidates: [{ category: 'personal_context', memoryKey: 'city', content: 'City: Nairobi', relevance: 0.85 }],
  });
  // Save a memory for User B on the exact same remote_jid
  await upsertAccountMemories(mockPool, {
    userId: 'user-B',
    accountSessionId: 'sess-B',
    remoteJid: '254711111111@s.whatsapp.net',
    candidates: [{ category: 'personal_context', memoryKey: 'city', content: 'City: Kisumu', relevance: 0.9 }],
  });

  const userAMem = await retrieveRelevantAccountMemories(mockPool, {
    userId: 'user-A',
    remoteJid: '254711111111@s.whatsapp.net',
    query: 'recommend coffee in my city',
    limit: 5,
  });
  assert.equal(userAMem.length, 2);
  assert.ok(userAMem.some((m) => m.content === 'City: Nairobi'));
  assert.ok(!userAMem.some((m) => m.content.includes('Mombasa'))); // stale replaced
  assert.ok(!userAMem.some((m) => m.content.includes('Kisumu'))); // strict isolation

  const block = formatRelevantMemoriesBlock(userAMem);
  assert.match(block, /Nairobi/);

  const relCoffee = scoreMemoryRelevance(
    { content: 'Prefers espresso coffee', category: 'preferences', relevance: 0.7, updatedAt: new Date() },
    ['espresso', 'coffee']
  );
  const relOther = scoreMemoryRelevance(
    { content: 'Plays weekend chess', category: 'preferences', relevance: 0.7, updatedAt: new Date() },
    ['espresso', 'coffee']
  );
  assert.ok(relCoffee > relOther);

  const deleted = await deleteAccountMemories(mockPool, {
    userId: 'user-A',
    remoteJid: '254711111111@s.whatsapp.net',
  });
  assert.equal(deleted, 2);
  const afterDel = await retrieveRelevantAccountMemories(mockPool, {
    userId: 'user-A',
    remoteJid: '254711111111@s.whatsapp.net',
    query: 'city',
  });
  assert.equal(afterDel.length, 0);
  // User B data remains untouched
  const userBMem = await retrieveRelevantAccountMemories(mockPool, {
    userId: 'user-B',
    remoteJid: '254711111111@s.whatsapp.net',
    query: 'city',
  });
  assert.equal(userBMem.length, 1);
});

test('Graceful degradation when PostgreSQL fails during welcome delivery or memory lookup', async () => {
  const failingPool = {
    async query() {
      throw new Error('ECONNREFUSED: Neon temporarily unreachable');
    },
  } as unknown as Pool;

  const welcomeRes = await deliverConnectionWelcomeOnce(failingPool, {
    sessionId: 'sess-db-down',
    userId: 'user-db-down',
    sock: {
      user: { id: '254700000001:1@s.whatsapp.net', name: 'Test' },
      async sendMessage() {
        return { key: { id: 'should-not-send' } };
      },
    },
    sleepFn: async () => {},
  });
  assert.equal(welcomeRes.sent, false);

  const memRes = await retrieveRelevantAccountMemories(failingPool, {
    userId: 'user-db-down',
    remoteJid: '254700000002@s.whatsapp.net',
    query: 'hello',
  });
  assert.deepEqual(memRes, []);
});
