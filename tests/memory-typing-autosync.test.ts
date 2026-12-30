import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import type { Pool } from 'pg';
import {
  buildMemoryPdfBuffer,
  extractDeterministicMemoryFacts,
  runIdleMemoryPdfConsolidation,
} from '../server/whatsapp/memory-pdf-service.js';
import { extractPdfBufferText } from '../server/whatsapp/knowledge-rag.js';
import { compactHistoryForComplexity } from '../server/whatsapp/ai-router.js';
import { DEFAULT_AI_CONTROL_CONFIG } from '../server/whatsapp/openrouter-quota.js';
import { adminPage, serviceWorkerScript } from '../server/whatsapp/admin-page.js';

test('buildMemoryPdfBuffer creates valid %PDF-1.4 binary readable by extractPdfBufferText', () => {
  const buf = buildMemoryPdfBuffer({
    title: 'Memory Dossier: Alice',
    subtitle: 'Contact 254712345678@s.whatsapp.net',
    sections: [
      {
        heading: 'Saved Preferences & Remembered Facts',
        lines: [
          'Likes: iced latte, morning jazz',
          'Location: Nairobi',
          'Work: Product Designer',
        ],
      },
      {
        heading: 'Rolling Conversation Summary',
        lines: ['Planning an upcoming design sprint next week.'],
      },
    ],
  });

  const asciiHeader = buf.subarray(0, 8).toString('latin1');
  assert.equal(asciiHeader, '%PDF-1.4');
  assert.ok(buf.toString('latin1').includes('%%EOF'));

  const extracted = extractPdfBufferText(buf);
  assert.ok(extracted.pageCount >= 1);
  assert.ok(extracted.text.includes('Memory Dossier: Alice'));
  assert.ok(extracted.text.includes('iced latte'));
  assert.ok(extracted.text.includes('Nairobi'));
  assert.ok(extracted.text.includes('design sprint'));
});

test('extractDeterministicMemoryFacts mines key user info with zero AI calls', () => {
  const facts = extractDeterministicMemoryFacts([
    { direction: 'outbound', content: 'Hey there!' },
    { direction: 'inbound', content: 'My name is Daniel and I live in Mombasa.' },
    { direction: 'inbound', content: 'I work as a marine engineer and I love fresh mango juice.' },
    { direction: 'inbound', content: 'Please note my birthday is October 12.' },
  ]);

  assert.ok(facts.some((f) => f.includes('Daniel')));
  assert.ok(facts.some((f) => f.includes('Mombasa')));
  assert.ok(facts.some((f) => f.includes('marine engineer')));
  assert.ok(facts.some((f) => f.includes('mango juice')));
  assert.ok(facts.some((f) => f.includes('October 12')));
});

test('runIdleMemoryPdfConsolidation skips when busy, builds PDF when idle, and skips duplicate rebuilds', async () => {
  let savedRow: Record<string, unknown> | null = null;
  const mockPool = {
    query: async (sql: string, params: unknown[] = []) => {
      const q = sql.trim();
      if (q.includes('SELECT DISTINCT ON (src.user_id, src.remote_jid)')) {
        return { rows: [{ user_id: 'user-1', remote_jid: '254712345678@s.whatsapp.net' }] };
      }
      if (q.includes('FROM bot_contact_profiles')) {
        return {
          rows: [
            {
              display_name: 'Alice',
              day_mood: 'good',
              emotional_state: 'cheerful',
              personality_notes: 'Warm & concise',
              likes: ['espresso'],
              dislikes: ['spam'],
              facts: ['Lives in Nairobi'],
              admin_notes: 'VIP client',
              interactions_count: 5,
              last_seen_at: new Date(),
            },
          ],
        };
      }
      if (q.includes('FROM whatsapp_contacts')) {
        return { rows: [{ display_name: 'Alice', phone_number: '254712345678', custom_notes: null }] };
      }
      if (q.includes('FROM bot_messages')) {
        return { rows: [{ direction: 'inbound', content: 'Remember that I prefer afternoon calls.', created_at: new Date() }] };
      }
      if (q.includes('FROM bot_personalities')) {
        return { rows: [{ personality_studio: null }] };
      }
      if (q.includes('FROM bot_memory_pdfs')) {
        if (!savedRow) return { rows: [] };
        return { rows: [savedRow] };
      }
      if (q.startsWith('INSERT INTO bot_memory_pdfs')) {
        savedRow = {
          id: params[0],
          content_hash: params[6],
          byte_size: params[9],
          facts_count: params[8],
          title: params[4],
          last_consolidated_at: new Date(),
          created_at: new Date(),
          updated_at: new Date(),
        };
        return { rows: [savedRow] };
      }
      if (q.includes('FROM bot_knowledge_docs')) {
        return { rows: [] };
      }
      if (q.startsWith('INSERT INTO bot_knowledge_docs') || q.startsWith('DELETE FROM bot_knowledge_chunks') || q.startsWith('INSERT INTO bot_knowledge_chunks')) {
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
  } as unknown as Pool;

  // 1. Busy -> skips cleanly without DB work
  const busyRes = await runIdleMemoryPdfConsolidation(mockPool, {
    isWorkerBusy: () => true,
  });
  assert.equal(busyRes.skippedBusy, true);
  assert.equal(busyRes.scanned, 0);

  // 2. Idle -> builds PDF & indexes
  const firstRun = await runIdleMemoryPdfConsolidation(mockPool, {
    isWorkerBusy: () => false,
  });
  assert.equal(firstRun.skippedBusy, false);
  assert.equal(firstRun.scanned, 1);
  assert.equal(firstRun.updated, 1);

  // 3. Repeat idle run with unchanged memory -> skips rebuild completely
  const secondRun = await runIdleMemoryPdfConsolidation(mockPool, {
    isWorkerBusy: () => false,
  });
  assert.equal(secondRun.updated, 0);
  assert.equal(secondRun.skippedUnchanged, 1);
});

test('compactHistoryForComplexity and AI defaults optimize token consumption', () => {
  const longText = 'x'.repeat(600);
  const greetingHistory = compactHistoryForComplexity([{ role: 'user', content: longText }], 'simple_greeting');
  assert.ok(greetingHistory[0].content.length <= 160);
  assert.ok(greetingHistory[0].content.endsWith('...'));

  const chatHistory = compactHistoryForComplexity([{ role: 'assistant', content: longText }], 'standard_chat');
  assert.ok(chatHistory[0].content.length <= 360);

  assert.ok(DEFAULT_AI_CONTROL_CONFIG.maxOutputTokensDefault <= 450);
  assert.equal(DEFAULT_AI_CONTROL_CONFIG.fallbackOrder[0], 'nvidia/nemotron-3.5-lightning:free');
});

test('adminPage and serviceWorkerScript contain syntactically valid JavaScript', () => {
  new vm.Script(serviceWorkerScript);
  assert.ok(adminPage.includes('Easy 3-Step Control'));
  assert.ok(adminPage.includes('preset-ultra-saver'));
  assert.ok(adminPage.includes('consolidate-memory-pdfs-btn'));
  assert.ok(adminPage.includes('Automatic Sync Active'));
  const scriptMatches = [...adminPage.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.ok(scriptMatches.length >= 1);
  for (const m of scriptMatches) {
    if (m[1].trim()) {
      new vm.Script(m[1]);
    }
  }
});
