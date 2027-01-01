import assert from 'node:assert/strict';
import test from 'node:test';
import {
  renderAllMenu,
  renderCategoryMenu,
  renderMainMenu,
} from '../server/whatsapp/menu-router.js';
import { extractHeuristicContactInsights } from '../server/whatsapp/ai-router.js';
import { extractDeterministicMemoryFacts } from '../server/whatsapp/memory-pdf-service.js';
import {
  compactJsonValue,
  resolveStoragePressureTier,
} from '../server/whatsapp/db-maintenance.js';

import {
  buildInlineIframeSnippet,
  buildStandaloneIframeHtml,
} from '../src/lib/embedHtml.js';
import { rotatePrimaryModelPool } from '../server/whatsapp/ai-selector.js';
import { resolveOptimalMaxTokens } from '../server/whatsapp/openrouter-gateway.js';
import {
  matchLipwaTransaction,
  normalizeMpesaPhone,
} from '../server/whatsapp/lipwa-service.js';
import {
  evaluateAiPaceGuard,
  isBareCloserAck,
  isExplicitStopText,
  isResumeText,
  resetAiPaceGuardForTests,
} from '../server/whatsapp/ai-pace-guard.js';
import { DIRECT_PROVIDER_PRESETS } from '../server/whatsapp/direct-providers.js';

test('WhatsApp decorated Ultimate Responder menu style 3 renders rounded layout with dynamic pushName and keeps styles 1 & 2 working', () => {
  const main = renderMainMenu({ prefix: '.', menuStyle: 3, ownerName: 'khamic inc', pushName: 'Alex' });
  assert.match(main, /ULTIMATE OS/);
  assert.match(main, /Hello,\s*\*?Alex\*?!/i);
  assert.match(main, /SYSTEM INFO/);
  assert.match(main, /COMMAND TERMINAL/);
  assert.match(main, /QUICK EXECUTION/);
  assert.match(main, /CONNECTIVITY/);
  assert.match(main, /ACCESS GRANTED/);
  assert.match(main, /https:\/\/ultrab0t-production\.up\.railway\.app/);
  assert.match(main, /YOUR WHATSAPP\. YOUR COMMAND CENTRE\./);

  const category = renderCategoryMenu(2, { prefix: '.', menuStyle: 3 });
  assert.match(category, /╭━━〔/);
  assert.match(category, /ARTIFICIAL INTELLIGENCE/);
  assert.match(category, /USAGE GUIDE/);

  const all = renderAllMenu({ prefix: '.', menuStyle: 3 });
  assert.match(all, /ALL COMMANDS|OWNER/);
  assert.match(all, /CONNECTIVITY/);

  const compact = renderMainMenu({ prefix: '.', menuStyle: 1 });
  const boxed = renderMainMenu({ prefix: '.', menuStyle: 2 });
  assert.ok(compact.length > 40);
  assert.ok(boxed.length > 40);
});

test('Embed HTML generator builds standalone index.html and inline iframe snippet with single swappable URL', () => {
  const html = buildStandaloneIframeHtml({
    targetUrl: 'https://ultrab0t-production.up.railway.app/',
    pageTitle: 'Ultimate Bot',
    description: 'WhatsApp AI Command Centre',
    includeLoadingOverlay: true,
    allowClipboardAndMedia: true,
  });
  assert.match(html, /<!doctype html>/i);
  assert.match(html, /var BOT_APP_URL = "https:\/\/ultrab0t-production\.up\.railway\.app\/"/);
  assert.match(html, /<iframe[\s\S]*id="ub-app-frame"/);
  assert.match(html, /ub-loader/);

  const snippet = buildInlineIframeSnippet({
    targetUrl: 'ultrab0t-production.up.railway.app',
    pageTitle: 'Ultimate Bot',
    allowClipboardAndMedia: false,
  });
  assert.match(snippet, /src="https:\/\/ultrab0t-production\.up\.railway\.app"/);
  assert.equal(/microphone/.test(snippet), false);
});

test('extractHeuristicContactInsights captures compact user & people nibs while skipping stopwords', () => {
  const text =
    'My name is Brian. I live in Nairobi and I am 24 years old. I work as a designer and my goal is launching a studio. My brother Alex lives nearby, my bestie Maya loves coffee, and my mom is always calling. Napenda jazz and sipendi traffic.';
  const result = extractHeuristicContactInsights(text);

  assert.equal(result.displayName, 'Brian');
  assert.ok(result.likes.some((l) => /jazz/i.test(l)), `likes=${JSON.stringify(result.likes)}`);
  assert.ok(result.dislikes.some((d) => /traffic/i.test(d)), `dislikes=${JSON.stringify(result.dislikes)}`);
  assert.ok(result.facts.some((f) => /Nairobi/i.test(f)), `facts=${JSON.stringify(result.facts)}`);
  assert.ok(result.facts.some((f) => /Age: 24/.test(f)), `facts=${JSON.stringify(result.facts)}`);
  assert.ok(result.facts.some((f) => /Goal:/i.test(f)), `facts=${JSON.stringify(result.facts)}`);
  assert.ok(result.facts.some((f) => f === 'Brother: Alex'), `facts=${JSON.stringify(result.facts)}`);
  assert.ok(result.facts.some((f) => f === 'Bestie: Maya'), `facts=${JSON.stringify(result.facts)}`);
  assert.equal(
    result.facts.some((f) => /^Mom: is$/i.test(f)),
    false,
    'Should not capture stopwords as person names'
  );
});

test('extractDeterministicMemoryFacts captures people, goals, age, and Swahili cues', () => {
  const facts = extractDeterministicMemoryFacts([
    {
      direction: 'inbound',
      content:
        'Jina langu ni Zane. Naishi Mombasa. I am 27 years old. Saving for a bike. My sister Chloe visits often. My dad was proud.',
    },
    {
      direction: 'outbound',
      content: 'My name is Bot and I live in Cloud.',
    },
  ]);

  assert.ok(facts.some((f) => /Zane/i.test(f)));
  assert.ok(facts.some((f) => /Mombasa/i.test(f)));
  assert.ok(facts.some((f) => /Age: 27/.test(f)));
  assert.ok(facts.some((f) => /Goal: a bike/i.test(f)));
  assert.ok(facts.some((f) => f === 'Sister: Chloe'));
  assert.equal(
    facts.some((f) => /Dad: was/i.test(f)),
    false,
    'Should ignore stopword after relationship'
  );
  assert.equal(
    facts.some((f) => /Cloud/i.test(f)),
    false,
    'Should ignore outbound bot messages'
  );
});

test('compactJsonValue strips null/empty keys without dropping false or 0', () => {
  const input = {
    a: 0,
    b: false,
    c: null,
    d: undefined,
    e: '',
    f: { nestedEmpty: '', nestedNull: null },
    g: { keep: 'ok', drop: '' },
    h: ['x', '', null, {}, { ok: true }],
  };
  assert.deepEqual(compactJsonValue(input), {
    a: 0,
    b: false,
    g: { keep: 'ok' },
    h: ['x', { ok: true }],
  });
});

test('resolveStoragePressureTier scales accurately across a 200 MB budget', () => {
  const mb = 1024 * 1024;
  assert.equal(resolveStoragePressureTier(60 * mb, 200 * mb).tier, 'normal');
  assert.equal(resolveStoragePressureTier(150 * mb, 200 * mb).tier, 'pressure');
  assert.equal(resolveStoragePressureTier(180 * mb, 200 * mb).tier, 'critical');
});

test('rotatePrimaryModelPool balances requests across up to 4 active models while keeping fallback intact', () => {
  const ranked = [
    { modelId: 'm1:free' },
    { modelId: 'm2:free' },
    { modelId: 'm3:free' },
    { modelId: 'm4:free' },
    { modelId: 'fallback:free' },
  ];
  const primary = ['m1:free', 'm2:free', 'm3:free', 'm4:free'];

  const r0 = rotatePrimaryModelPool(ranked, primary, 0).map((m) => m.modelId);
  const r1 = rotatePrimaryModelPool(ranked, primary, 1).map((m) => m.modelId);
  const r3 = rotatePrimaryModelPool(ranked, primary, 3).map((m) => m.modelId);

  assert.deepEqual(r0, ['m1:free', 'm2:free', 'm3:free', 'm4:free', 'fallback:free']);
  assert.deepEqual(r1, ['m2:free', 'm3:free', 'm4:free', 'm1:free', 'fallback:free']);
  assert.deepEqual(r3, ['m4:free', 'm1:free', 'm2:free', 'm3:free', 'fallback:free']);
});

test('resolveOptimalMaxTokens trims token budgets on simple tasks to minimize AI credit usage', () => {
  assert.equal(resolveOptimalMaxTokens('simple_greeting', 360), 120);
  assert.equal(resolveOptimalMaxTokens('translation', 360), 240);
  assert.equal(resolveOptimalMaxTokens('summarization', 360), 260);
  assert.equal(resolveOptimalMaxTokens('standard_chat', 360), 360);
  assert.equal(resolveOptimalMaxTokens('simple_greeting', 360, 500), 120);
  assert.equal(resolveOptimalMaxTokens('coding_technical', 360, 200), 200);
});

test('Lipwa phone normalization and transaction matching verify fresh push id, phone, amount, and Credit type', () => {
  assert.equal(normalizeMpesaPhone('0706359366'), '254706359366');
  assert.equal(normalizeMpesaPhone('+254 706 359 366'), '254706359366');
  assert.equal(normalizeMpesaPhone('712345678'), '254712345678');

  const startedAtMs = Date.parse('2027-01-01T10:00:00.000Z');
  const pushId = 'ws_CO_0101202710000123456';
  const goodTx = {
    payment_date: '2027-01-01T10:00:25.000Z',
    phone: '254706359366',
    amount: 500,
    transaction_type: 'Credit',
    reference: 'STK-0101202710000123456-OK',
    receipt_number: 'UA12BC34DE',
  };
  assert.equal(
    matchLipwaTransaction(goodTx, { phone: '0706359366', amount: 500, pushId, startedAtMs }),
    true
  );
  // Stale transaction rejected
  assert.equal(
    matchLipwaTransaction(
      { ...goodTx, payment_date: '2027-01-01T09:58:00.000Z' },
      { phone: '0706359366', amount: 500, pushId, startedAtMs }
    ),
    false
  );
  // Wrong reference rejected
  assert.equal(
    matchLipwaTransaction(
      { ...goodTx, reference: 'OTHER_REF_999' },
      { phone: '0706359366', amount: 500, pushId, startedAtMs }
    ),
    false
  );
  // Wrong amount and Debit type rejected
  assert.equal(
    matchLipwaTransaction(
      { ...goodTx, amount: 100 },
      { phone: '0706359366', amount: 500, pushId, startedAtMs }
    ),
    false
  );
  assert.equal(
    matchLipwaTransaction(
      { ...goodTx, transaction_type: 'Debit' },
      { phone: '0706359366', amount: 500, pushId, startedAtMs }
    ),
    false
  );
});

test('AI pace guard enforces cooldown, duplicate burst throttling, natural closers, explicit stop/resume, and loop breaker', () => {
  resetAiPaceGuardForTests();
  const baseCfg = {
    enabled: true,
    minCooldownMs: 3_000,
    maxRepliesPerMinute: 3,
    maxRepliesPerHour: 10,
    maxConsecutiveReplies: 4,
    pauseMinutes: 10,
    duplicateWindowMs: 30_000,
    stopOnClosers: true,
  };

  assert.equal(isExplicitStopText('stop texting me please'), true);
  assert.equal(isExplicitStopText('acha kunisms'), true);
  assert.equal(isResumeText('resume'), true);
  assert.equal(isBareCloserAck('sawa'), true);
  assert.equal(isBareCloserAck('👍'), true);
  assert.equal(isBareCloserAck('okay?'), false);

  const chat = 'sess1::254700000001@s.whatsapp.net';
  // 1st message allowed
  assert.equal(evaluateAiPaceGuard({ chatKey: chat, text: 'Hello there', config: baseCfg, nowMs: 1_000 }).allow, true);
  // Immediate reply blocked by cooldown
  assert.equal(
    evaluateAiPaceGuard({ chatKey: chat, text: 'Another question', config: baseCfg, nowMs: 2_000 }).reason,
    'min_cooldown_active'
  );
  // Duplicate burst throttled
  assert.equal(
    evaluateAiPaceGuard({ chatKey: chat, text: 'Hello there', config: baseCfg, nowMs: 5_000 }).reason,
    'duplicate_message_throttled'
  );
  // Natural closer right after reply stays silent
  assert.equal(
    evaluateAiPaceGuard({ chatKey: chat, text: 'thanks', config: baseCfg, nowMs: 6_000 }).reason,
    'natural_conversation_closer'
  );
  // Per-minute limit triggers after 3 replies in 60s
  assert.equal(evaluateAiPaceGuard({ chatKey: chat, text: 'msg 2', config: baseCfg, nowMs: 10_000 }).allow, true);
  assert.equal(evaluateAiPaceGuard({ chatKey: chat, text: 'msg 3', config: baseCfg, nowMs: 20_000 }).allow, true);
  assert.equal(
    evaluateAiPaceGuard({ chatKey: chat, text: 'msg 4', config: baseCfg, nowMs: 30_000 }).reason,
    'rate_limit_per_minute'
  );
  // Loop breaker triggers after maxConsecutiveReplies within 10m
  assert.equal(evaluateAiPaceGuard({ chatKey: chat, text: 'msg 5', config: baseCfg, nowMs: 80_000 }).allow, true);
  assert.equal(
    evaluateAiPaceGuard({ chatKey: chat, text: 'msg 6', config: baseCfg, nowMs: 90_000 }).reason,
    'loop_breaker_triggered'
  );

  // Explicit stop mutes chat until user explicitly says resume
  const chat2 = 'sess1::254700000002@s.whatsapp.net';
  assert.equal(
    evaluateAiPaceGuard({ chatKey: chat2, text: 'stop replying', config: baseCfg, nowMs: 1_000 }).reason,
    'explicit_stop_request'
  );
  assert.equal(
    evaluateAiPaceGuard({ chatKey: chat2, text: 'hey are you there', config: baseCfg, nowMs: 5_000 }).reason,
    'chat_muted_by_user'
  );
  assert.equal(evaluateAiPaceGuard({ chatKey: chat2, text: 'resume', config: baseCfg, nowMs: 6_000 }).allow, true);
});

test('Direct AI provider presets configure Gemini and Grok over HTTPS', () => {
  assert.ok(DIRECT_PROVIDER_PRESETS.gemini.baseUrl.startsWith('https://'));
  assert.ok(DIRECT_PROVIDER_PRESETS.grok.baseUrl.startsWith('https://'));
  assert.equal(DIRECT_PROVIDER_PRESETS.gemini.envVar, 'GEMINI_API_KEY');
  assert.equal(DIRECT_PROVIDER_PRESETS.grok.envVar, 'GROK_API_KEY');
});

