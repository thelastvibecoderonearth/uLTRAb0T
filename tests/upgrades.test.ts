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

test('WhatsApp decorated Ultimate Responder menu style 3 renders rounded layout with dynamic pushName and keeps styles 1 & 2 working', () => {
  const main = renderMainMenu({ prefix: '.', menuStyle: 3, ownerName: 'khamic inc', pushName: 'Alex' });
  assert.match(main, /╭━━━〔 ⚡/);
  assert.match(main, /HELLO, ALEX!/);
  assert.match(main, /BOT INFORMATION/);
  assert.match(main, /COMMAND CENTRE/);
  assert.match(main, /QUICK COMMANDS/);
  assert.match(main, /CONNECT WITH US/);
  assert.match(main, /https:\/\/ultrab0t-production\.up\.railway\.app/);
  assert.match(main, /YOUR WHATSAPP\. YOUR COMMAND CENTRE\./);

  const category = renderCategoryMenu(2, { prefix: '.', menuStyle: 3 });
  assert.match(category, /╭━━〔/);
  assert.match(category, /ARTIFICIAL INTELLIGENCE/);
  assert.match(category, /USAGE GUIDE/);

  const all = renderAllMenu({ prefix: '.', menuStyle: 3 });
  assert.match(all, /ALL COMMANDS|OWNER/);
  assert.match(all, /CONNECT WITH US/);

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
