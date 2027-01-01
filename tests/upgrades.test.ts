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

test('WhatsApp Cyber HUD menu style 3 renders decorated layout and keeps styles 1 & 2 working', () => {
  const cyber = renderMainMenu({ prefix: '.', menuStyle: 3, ownerName: 'Alex' });
  assert.match(cyber, /┌─\[/);
  assert.match(cyber, /\[01\]/);
  assert.match(cyber, /QUICK EXEC/);
  assert.match(cyber, /https:\/\/ultrab0t-production\.up\.railway\.app/);

  const category = renderCategoryMenu('ai', { prefix: '.', menuStyle: 3 });
  assert.match(category, /┌─\[/);
  assert.match(category, /\.ai/);

  const all = renderAllMenu({ prefix: '.', menuStyle: 3 });
  assert.match(all, /┌─\[/);
  assert.match(all, /CORE MODULES|OWNER|AI/i);

  const compact = renderMainMenu({ prefix: '.', menuStyle: 1 });
  const boxed = renderMainMenu({ prefix: '.', menuStyle: 2 });
  assert.ok(compact.length > 40);
  assert.ok(boxed.length > 40);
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
