import { useState } from 'react';
import {
  Check,
  Columns2,
  ExternalLink,
  Loader2,
  RotateCcw,
  Send,
  Sparkles,
} from 'lucide-react';
import {
  SANDBOX_SCENARIOS,
  STUDIO_PRESETS,
  type PersonalityStudioConfig,
} from '../../shared/botTypes';
import { apiFetch } from '../lib/api';
import MarkdownRenderer from './MarkdownRenderer';

export interface SavedPersonalityVersion {
  id: string;
  label: string;
  snapshot: Record<string, unknown>;
  createdAt: string;
}

interface SandboxCitation {
  docTitle: string;
  pageNumber: number | null;
  collection: string;
}

interface SandboxChatTurn {
  role: 'user' | 'assistant';
  content: string;
  providerName?: string;
  model?: string;
  totalTokens?: number;
  toolUsed?: string;
  mediaUrl?: string;
  retrievedSources?: SandboxCitation[];
  emotionalContext?: {
    mood: string;
    intent: string;
    languageSignal: string;
  };
}

interface VariantOption {
  id: string;
  label: string;
  tone?: string;
  responseLength?: 'concise' | 'balanced' | 'detailed';
  studio?: PersonalityStudioConfig;
  systemPrompt?: string;
}

interface BotPlaygroundProps {
  commandPrefix: string;
  readyDocCount: number;
  currentStudio: PersonalityStudioConfig;
  currentTone: string;
  currentResponseLength: 'concise' | 'balanced' | 'detailed';
  currentSystemPrompt: string;
  versions: SavedPersonalityVersion[];
  onApplyPresetOrVariant: (patch: {
    tone?: string;
    responseLength?: 'concise' | 'balanced' | 'detailed';
    studio?: PersonalityStudioConfig;
    systemPrompt?: string;
    label: string;
  }) => void;
  onSandboxTested: () => Promise<void> | void;
}

export default function BotPlayground({
  commandPrefix,
  readyDocCount,
  currentStudio,
  currentTone,
  currentResponseLength,
  currentSystemPrompt,
  versions,
  onApplyPresetOrVariant,
  onSandboxTested,
}: BotPlaygroundProps) {
  const [mode, setMode] = useState<'chat' | 'compare'>('chat');
  const [turns, setTurns] = useState<SandboxChatTurn[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState('');

  // Compare state
  const [variantAId, setVariantAId] = useState<string>('current');
  const [variantBId, setVariantBId] = useState<string>('preset:funny_sarcastic');
  const [comparePrompt, setComparePrompt] = useState(
    'Hey! Tell me who you are and explain how you can help me today.'
  );
  const [comparing, setComparing] = useState(false);
  const [compareError, setCompareError] = useState('');
  const [compareResult, setCompareResult] = useState<{
    a: { label: string; reply: string; providerName: string; model: string };
    b: { label: string; reply: string; providerName: string; model: string };
  } | null>(null);
  const [appliedCompareMsg, setAppliedCompareMsg] = useState('');

  const variantOptions: VariantOption[] = [
    {
      id: 'current',
      label: 'Current Active Setup',
      tone: currentTone,
      responseLength: currentResponseLength,
      studio: currentStudio,
      systemPrompt: currentSystemPrompt,
    },
    ...STUDIO_PRESETS.filter((p) => p.id !== 'custom').map((p) => ({
      id: `preset:${p.id}`,
      label: `Preset: ${p.name}`,
      tone: p.tone,
      responseLength: p.responseLength,
      studio: {
        ...currentStudio,
        activePresetId: p.id,
        archetypeWeights: { ...p.archetypeWeights },
        traitSliders: { ...p.traitSliders },
        cards: { ...currentStudio.cards, ...p.cardsPatch },
      },
    })),
    ...versions.map((v) => ({
      id: `version:${v.id}`,
      label: `Saved: ${v.label}`,
      tone: typeof v.snapshot?.tone === 'string' ? v.snapshot.tone : currentTone,
      responseLength:
        (v.snapshot?.responseLength as 'concise' | 'balanced' | 'detailed') || currentResponseLength,
      systemPrompt:
        typeof v.snapshot?.systemPrompt === 'string' ? v.snapshot.systemPrompt : currentSystemPrompt,
      studio: (v.snapshot?.personalityStudio as PersonalityStudioConfig) || currentStudio,
    })),
  ];

  async function runChatTurn(messageOverride?: string) {
    const text = (messageOverride ?? input).trim();
    if (!text || sending) return;
    if (!messageOverride) setInput('');
    setChatError('');
    setSending(true);

    const historyPayload = turns.slice(-12).map((t) => ({ role: t.role, content: t.content }));
    setTurns((prev) => [...prev, { role: 'user', content: text }]);

    try {
      const res = await apiFetch<{
        reply: string;
        providerName: string;
        model: string;
        totalTokens: number;
        toolUsed?: string;
        mediaUrl?: string;
        retrievedSources?: SandboxCitation[];
        emotionalContext?: { mood: string; intent: string; languageSignal: string };
      }>('/api/bot/test', {
        method: 'POST',
        body: JSON.stringify({
          message: text,
          history: historyPayload,
        }),
      });
      setTurns((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: res.reply,
          providerName: res.providerName,
          model: res.model,
          totalTokens: res.totalTokens,
          toolUsed: res.toolUsed,
          mediaUrl: res.mediaUrl,
          retrievedSources: res.retrievedSources,
          emotionalContext: res.emotionalContext,
        },
      ]);
      await onSandboxTested();
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Playground reply failed');
    } finally {
      setSending(false);
    }
  }

  async function runComparison(e: React.FormEvent) {
    e.preventDefault();
    if (!comparePrompt.trim()) return;
    const varA = variantOptions.find((v) => v.id === variantAId) || variantOptions[0];
    const varB = variantOptions.find((v) => v.id === variantBId) || variantOptions[1] || variantOptions[0];
    setComparing(true);
    setCompareError('');
    setAppliedCompareMsg('');
    try {
      const res = await apiFetch<{
        a: { label: string; reply: string; providerName: string; model: string };
        b: { label: string; reply: string; providerName: string; model: string };
      }>('/api/bot/compare', {
        method: 'POST',
        body: JSON.stringify({
          message: comparePrompt.trim(),
          variantA: {
            label: varA.label,
            tone: varA.tone,
            responseLength: varA.responseLength,
            studio: varA.studio,
            systemPrompt: varA.systemPrompt,
          },
          variantB: {
            label: varB.label,
            tone: varB.tone,
            responseLength: varB.responseLength,
            studio: varB.studio,
            systemPrompt: varB.systemPrompt,
          },
        }),
      });
      setCompareResult({ a: res.a, b: res.b });
    } catch (err) {
      setCompareError(err instanceof Error ? err.message : 'Comparison failed');
    } finally {
      setComparing(false);
    }
  }

  return (
    <div className="space-y-5">
      <section className="surface-card rounded-2xl p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-display text-lg font-semibold text-white">
              <Sparkles className="h-4 w-4 text-[#34D399]" /> Live Playground &amp; Comparison
            </h2>
            <p className="mt-0.5 font-mono text-xs tabular-nums text-zinc-400">
              {readyDocCount} saved memory card{readyDocCount === 1 ? '' : 's'} active · prefix{' '}
              {commandPrefix}
            </p>
          </div>
          <div className="grid w-full grid-cols-2 rounded-xl border border-white/10 bg-[#0D121A]/85 p-1 text-xs sm:flex sm:w-auto">
            <button
              type="button"
              onClick={() => setMode('chat')}
              className={`min-h-[40px] rounded-lg px-3 py-1.5 font-semibold transition-colors sm:px-3.5 ${
                mode === 'chat' ? 'bg-[#10B981] text-[#04120B]' : 'text-zinc-400 hover:text-white'
              }`}
            >
              Multi-Turn Chat
            </button>
            <button
              type="button"
              onClick={() => setMode('compare')}
              className={`inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 font-semibold transition-colors sm:px-3.5 ${
                mode === 'compare' ? 'bg-[#10B981] text-[#04120B]' : 'text-zinc-400 hover:text-white'
              }`}
            >
              <Columns2 className="h-3.5 w-3.5 shrink-0" /> Side-by-Side
            </button>
          </div>
        </div>
      </section>

      {mode === 'chat' ? (
        <section className="surface-card-accent space-y-4 rounded-2xl p-4 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
            <div>
              <h3 className="font-display text-sm font-semibold text-white">Quick Test Scenarios</h3>
              <p className="text-xs text-zinc-400">
                Test greeting, pricing, Kenyan Sheng, emotional tone, saved cards, or commands.
              </p>
            </div>
            {turns.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setTurns([]);
                  setChatError('');
                }}
                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-white/15 px-2.5 py-1 text-xs text-zinc-300 hover:text-white"
              >
                <RotateCcw className="h-3.5 w-3.5" /> Reset Chat
              </button>
            )}
          </div>

          <div className="flex flex-wrap gap-1.5">
            {SANDBOX_SCENARIOS.map((sc) => {
              const prompt = sc.prompt.startsWith('!')
                ? `${commandPrefix}${sc.prompt.slice(1)}`
                : sc.prompt;
              return (
                <button
                  key={sc.label}
                  type="button"
                  disabled={sending}
                  onClick={() => void runChatTurn(prompt)}
                  className="rounded-lg border border-white/10 bg-white/[0.04] px-3 py-1.5 text-xs text-zinc-200 transition-colors hover:border-[#10B981]/50 hover:text-[#34D399]"
                >
                  {sc.label}
                </button>
              );
            })}
          </div>

          <div className="max-h-[420px] min-h-[240px] space-y-3 overflow-y-auto rounded-xl border border-white/10 bg-[#0D121A]/85 p-4 text-sm">
            {turns.length === 0 ? (
              <p className="py-12 text-center text-xs text-zinc-500">
                Pick any scenario above or type a message below to have a multi-turn test conversation with your bot.
              </p>
            ) : (
              turns.map((turn, idx) => (
                <div
                  key={`${turn.role}-${idx}`}
                  className={`flex ${turn.role === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`max-w-[90%] space-y-2 rounded-2xl px-4 py-3 ${
                      turn.role === 'user'
                        ? 'border border-[#10B981]/40 bg-[#10B981]/10 text-white'
                        : 'border border-white/10 bg-white/[0.04] text-zinc-200'
                    }`}
                  >
                    {turn.toolUsed && (
                      <p className="font-mono text-[11px] text-[#38BDF8]">Skill triggered: {turn.toolUsed}</p>
                    )}

                    <MarkdownRenderer content={turn.content} className="text-zinc-100" />

                    {turn.mediaUrl && (
                      <a
                        href={turn.mediaUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 font-mono text-xs text-[#34D399] hover:underline"
                      >
                        <ExternalLink className="h-3.5 w-3.5" /> Open extracted media link
                      </a>
                    )}

                    {turn.retrievedSources && turn.retrievedSources.length > 0 && (
                      <div className="border-t border-white/10 pt-2 text-[11px] text-zinc-400">
                        <span className="font-semibold text-[#34D399]">Cited Sources: </span>
                        {turn.retrievedSources
                          .map(
                            (s) =>
                              `${s.docTitle}${s.pageNumber ? ` (p.${s.pageNumber})` : ''}`
                          )
                          .join(' · ')}
                      </div>
                    )}

                    {turn.role === 'assistant' && turn.model && (
                      <p className="border-t border-white/10 pt-1.5 font-mono text-[11px] tabular-nums text-zinc-500">
                        {turn.providerName} · {turn.model} · {turn.totalTokens ?? 0} tokens
                        {turn.emotionalContext
                          ? ` · Detected ${turn.emotionalContext.mood} (${turn.emotionalContext.intent})`
                          : ''}
                      </p>
                    )}
                  </div>
                </div>
              ))
            )}
            {sending && (
              <div className="flex items-center gap-2 text-xs text-[#34D399]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Generating reply...
              </div>
            )}
          </div>

          {chatError && <p className="text-xs text-red-400">{chatError}</p>}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runChatTurn();
            }}
            className="flex gap-2"
          >
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={`Say hi, test Sheng, check your cards, or type ${commandPrefix}search ...`}
              className="glass-input min-h-[44px] min-w-0 flex-1 rounded-xl px-4 py-2.5 text-sm text-white placeholder:text-zinc-500"
            />
            <button
              type="submit"
              disabled={sending || !input.trim()}
              className="neon-glow-btn inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl bg-[#10B981] px-5 py-2 text-sm font-semibold text-[#04120B] disabled:opacity-45"
            >
              <Send className="h-4 w-4" />
              <span>Send</span>
            </button>
          </form>
        </section>
      ) : (
        <section className="surface-card-accent space-y-5 rounded-2xl p-4 sm:p-6">
          <form onSubmit={runComparison} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs text-zinc-400">Version A</label>
                <select
                  value={variantAId}
                  onChange={(e) => setVariantAId(e.target.value)}
                  className="glass-input w-full rounded-xl px-3 py-2.5 text-xs text-white"
                >
                  {variantOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs text-zinc-400">Version B</label>
                <select
                  value={variantBId}
                  onChange={(e) => setVariantBId(e.target.value)}
                  className="glass-input w-full rounded-xl px-3 py-2.5 text-xs text-white"
                >
                  {variantOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                value={comparePrompt}
                onChange={(e) => setComparePrompt(e.target.value)}
                placeholder="Enter the exact customer message to compare both versions..."
                className="glass-input flex-1 rounded-xl px-3.5 py-2.5 text-sm text-white"
              />
              <button
                type="submit"
                disabled={comparing || !comparePrompt.trim()}
                className="neon-glow-btn inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-xl bg-[#10B981] px-5 py-2.5 text-sm font-semibold text-[#04120B] disabled:opacity-45"
              >
                {comparing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Columns2 className="h-4 w-4" />}
                <span>{comparing ? 'Comparing...' : 'Compare A vs B'}</span>
              </button>
            </div>
          </form>

          {compareError && <p className="text-xs text-red-400">{compareError}</p>}
          {appliedCompareMsg && <p className="text-xs text-[#34D399]">{appliedCompareMsg}</p>}

          {compareResult && (
            <div className="grid gap-4 md:grid-cols-2">
              {(['a', 'b'] as const).map((side) => {
                const res = compareResult[side];
                const chosenId = side === 'a' ? variantAId : variantBId;
                const opt = variantOptions.find((v) => v.id === chosenId);
                return (
                  <div
                    key={side}
                    className="flex min-w-0 flex-col justify-between space-y-3 rounded-xl border border-white/10 bg-[#0D121A]/85 p-4 text-xs"
                  >
                    <div className="min-w-0 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2">
                        <span className="min-w-0 break-words font-semibold text-[#34D399]">
                          Version {side.toUpperCase()}: {res.label}
                        </span>
                        <span className="break-all font-mono text-[11px] text-zinc-500">{res.model}</span>
                      </div>
                      <MarkdownRenderer content={res.reply} className="break-words text-sm text-zinc-200" />
                    </div>
                    {opt && opt.id !== 'current' && (
                      <button
                        type="button"
                        onClick={() => {
                          onApplyPresetOrVariant({
                            tone: opt.tone,
                            responseLength: opt.responseLength,
                            studio: opt.studio,
                            systemPrompt: opt.systemPrompt,
                            label: opt.label,
                          });
                          setAppliedCompareMsg(`Applied "${opt.label}" to your active assistant.`);
                        }}
                        className="inline-flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-xl border border-[#10B981]/40 bg-[#10B981]/10 px-4 py-2 font-semibold text-[#34D399] hover:bg-[#10B981] hover:text-[#04120B]"
                      >
                        <Check className="h-3.5 w-3.5" /> Use Version {side.toUpperCase()}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
