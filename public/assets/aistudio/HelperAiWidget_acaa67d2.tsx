import { useState } from 'react';
import { MessageCircle, Send, X } from 'lucide-react';
import { apiFetch } from '../lib/api';
import MarkdownRenderer from './MarkdownRenderer';

interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
  engine?: string;
}

const WHATSAPP_HELP_LINK =
  'https://wa.me/254746100508?text=Hello%20Ultimate%20Bot%20Support%2C%20I%20need%20help%20setting%20up%20my%20bot.';

const QUICK_QUESTIONS = [
  'How do I connect my WhatsApp?',
  'How do I tell my bot its personality?',
  'How does M-Pesa billing work?',
];

export default function HelperAiWidget({ contextHint = 'App' }: { contextHint?: string }) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [messages, setMessages] = useState<ChatTurn[]>([
    {
      role: 'assistant',
      content:
        'Hi there! Need a hand linking WhatsApp, shaping your bot with Personality Cards and prompts, or checking M-Pesa billing? Ask away or reach us on WhatsApp.',
      engine: 'Support Guide',
    },
  ]);

  async function askQuestion(questionText: string) {
    const q = questionText.trim();
    if (!q || loading) return;

    const historySnapshot = messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .slice(-6)
      .map((m) => ({ role: m.role, content: m.content }));

    setMessages((prev) => [...prev, { role: 'user', content: q }]);
    setInput('');
    setLoading(true);
    try {
      const res = await apiFetch<{ reply: string; engine: string }>('/api/helper-ai', {
        method: 'POST',
        body: JSON.stringify({
          question: q,
          contextHint,
          history: historySnapshot,
        }),
      });
      setMessages((prev) => [...prev, { role: 'assistant', content: res.reply, engine: res.engine }]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content:
            err instanceof Error
              ? err.message
              : 'Assistant is temporarily busy. Message us on WhatsApp at +254 746 100 508 anytime.',
        },
      ]);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="pointer-events-none fixed right-3 bottom-[78px] z-40 flex flex-col items-end gap-2 sm:right-6 lg:bottom-6">
      {open && (
        <section
          aria-label="Ultimate Bot Help"
          className="surface-card-accent pointer-events-auto flex max-h-[65vh] w-[min(92vw,375px)] flex-col overflow-hidden rounded-2xl shadow-2xl"
        >
          <div className="flex items-center justify-between border-b border-slate-400/15 px-4 py-3">
            <div className="flex items-center gap-2.5">
              <img src="/icon.svg" alt="Ultimate Bot" className="h-8 w-8 rounded-lg" />
              <div>
                <p className="font-display text-sm font-semibold text-[#F1F5F9]">Ultimate Bot Help</p>
                <p className="text-[11px] text-[#34D399]">Quick Setup &amp; Support</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close Helper AI"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-white/10 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 space-y-2.5 overflow-y-auto px-3.5 py-3 text-xs">
            {messages.map((m, idx) => (
              <div
                key={idx}
                className={`rounded-xl px-3.5 py-2.5 leading-relaxed ${
                  m.role === 'user'
                    ? 'ml-8 whitespace-pre-wrap bg-[#10B981] font-medium text-[#04120B]'
                    : 'mr-4 border border-slate-400/15 bg-[#161D28] text-[#E2E8F0]'
                }`}
              >
                {m.role === 'user' ? m.content : <MarkdownRenderer content={m.content} />}
              </div>
            ))}
            {loading && (
              <div className="mr-8 rounded-xl border border-slate-400/15 bg-[#161D28] px-3.5 py-2.5 text-[#94A3B8]">
                Thinking...
              </div>
            )}
          </div>

          <div className="space-y-2 border-t border-slate-400/15 bg-[#0B0F16] px-3 py-2.5">
            <div className="no-scrollbar flex gap-1.5 overflow-x-auto pb-0.5">
              {QUICK_QUESTIONS.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => void askQuestion(q)}
                  className="shrink-0 whitespace-nowrap rounded-lg border border-slate-400/15 bg-[#10151D] px-2.5 py-1 text-[11px] text-[#CBD5E1] transition-colors hover:border-[#10B981]/50 hover:text-[#34D399]"
                >
                  {q}
                </button>
              ))}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void askQuestion(input);
              }}
              className="flex gap-2"
            >
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Ask Helper AI anything..."
                className="glass-input min-w-0 flex-1 rounded-lg px-3 py-2 text-xs text-[#F1F5F9] placeholder:text-slate-500"
              />
              <button
                type="submit"
                disabled={loading || !input.trim()}
                aria-label="Send question"
                className="neon-glow-btn inline-flex min-h-[38px] items-center justify-center rounded-lg bg-[#10B981] px-3 py-2 text-[#04120B] transition-colors hover:bg-[#34D399] disabled:opacity-40"
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            </form>

            <a
              href={WHATSAPP_HELP_LINK}
              target="_blank"
              rel="noopener noreferrer"
              className="flex min-h-[38px] w-full items-center justify-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 py-2 text-xs font-semibold text-[#34D399] transition-colors hover:bg-[#10B981] hover:text-[#04120B]"
            >
              <MessageCircle className="h-3.5 w-3.5" /> WhatsApp Support (+254 746 100 508)
            </a>
          </div>
        </section>
      )}

      <div className="pointer-events-auto flex items-center gap-2">
        <a
          href={WHATSAPP_HELP_LINK}
          target="_blank"
          rel="noopener noreferrer"
          title="WhatsApp Support (+254 746 100 508)"
          className="glass-card hidden items-center gap-2 whitespace-nowrap rounded-full px-3.5 py-2.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:border-emerald-500/40 hover:text-[#34D399] sm:inline-flex"
        >
          <MessageCircle className="h-4 w-4 text-[#34D399]" />
          <span>WhatsApp Help</span>
        </a>

        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-label="Toggle Helper AI"
          className="neon-glow-card flex min-h-[42px] touch-manipulation items-center gap-2 whitespace-nowrap rounded-full py-1.5 pr-3.5 pl-1.5 text-xs font-semibold text-[#F1F5F9] transition-transform hover:scale-[1.03]"
        >
          <img
            src="/icon.svg"
            alt="Ultimate Bot AI"
            className="h-7 w-7 rounded-full border border-emerald-500/40 sm:h-8 sm:w-8"
          />
          <span>{open ? 'Hide Helper' : 'Helper AI'}</span>
        </button>
      </div>
    </div>
  );
}
