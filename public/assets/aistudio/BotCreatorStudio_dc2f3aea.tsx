import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  FileText,
  Loader2,
  RotateCcw,
  Send,
  Sparkles,
  Wand2,
} from 'lucide-react';
import {
  PERSONALITY_ARCHETYPES,
  normalizePersonalityStudio,
  type PersonalityStudioConfig,
} from '../../shared/botTypes';
import { apiFetch } from '../lib/api';

export interface CreatorProfileDraft {
  botName: string;
  tone: string;
  language: string;
  responseLength: 'concise' | 'balanced' | 'detailed';
  systemPrompt: string;
  welcomeMessage: string;
  studio: PersonalityStudioConfig;
}

interface CreatorEventRow {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  status: string;
  createdAt: string;
}

interface BotCreatorStudioProps {
  currentProfile: CreatorProfileDraft;
  readyDocCount: number;
  onApplied: () => Promise<void> | void;
  onGoToStudio: () => void;
}

const STARTER_PROMPTS = [
  'Funny, chill, loves music and knows a lot about technology.',
  'Warm Nairobi boutique host — speaks English & Swahili, shares prices and M-Pesa delivery fast.',
  'Sharp sarcastic friend who hates robotic phrases and keeps replies under 3 lines.',
  'Suggest improvements to make my assistant sound more natural and engaging.',
];

export default function BotCreatorStudio({
  currentProfile,
  readyDocCount,
  onApplied,
  onGoToStudio,
}: BotCreatorStudioProps) {
  const [mode, setMode] = useState<'chat' | 'material'>('chat');
  const [messages, setMessages] = useState<Array<{ role: 'user' | 'assistant'; content: string }>>([]);
  const [draft, setDraft] = useState<CreatorProfileDraft>(currentProfile);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);

  const [materialText, setMaterialText] = useState('');
  const [botNameHint, setBotNameHint] = useState(currentProfile.botName || '');
  const [includeDocs, setIncludeDocs] = useState(true);
  const [extractingMaterial, setExtractingMaterial] = useState(false);
  const [materialSummary, setMaterialSummary] = useState<{
    trustedSummary: string;
    referenceSummary: string;
  } | null>(null);

  const [applying, setApplying] = useState(false);
  const [snapshotLabel, setSnapshotLabel] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const loadCreatorHistory = useCallback(async () => {
    try {
      const res = await apiFetch<{
        events: CreatorEventRow[];
        currentProfile?: CreatorProfileDraft;
      }>('/api/bot/creator');
      const chatMsgs = (res.events || [])
        .filter((e) => e.role === 'user' || e.role === 'assistant')
        .map((e) => ({
          role: e.role === 'user' ? ('user' as const) : ('assistant' as const),
          content: e.content,
        }));
      if (chatMsgs.length > 0) {
        setMessages(chatMsgs);
      } else {
        setMessages([
          {
            role: 'assistant',
            content:
              "Let's build your assistant together. What kind of personality, interests, or job are we giving it? You can answer casually, edit any detail on the right, or finish anytime.",
          },
        ]);
      }
      if (res.currentProfile) {
        setDraft({
          ...res.currentProfile,
          studio: normalizePersonalityStudio(res.currentProfile.studio),
        });
      }
    } catch {
      setMessages([
        {
          role: 'assistant',
          content:
            "Let's build your assistant together. Tell me its vibe, what it should know, or what you want it to help people with.",
        },
      ]);
    }
  }, []);

  useEffect(() => {
    void loadCreatorHistory();
  }, [loadCreatorHistory]);

  async function sendCreatorMessage(override?: string) {
    const text = (override ?? input).trim();
    if (!text || sending) return;
    if (!override) setInput('');
    setError('');
    setNotice('');
    setSending(true);
    const nextHistory = [...messages, { role: 'user' as const, content: text }];
    setMessages(nextHistory);

    try {
      const res = await apiFetch<{
        assistantReply: string;
        extractedProfile: CreatorProfileDraft;
        changedFields?: string[];
      }>('/api/bot/creator/chat', {
        method: 'POST',
        body: JSON.stringify({
          message: text,
          history: messages.slice(-12),
          draftProfile: draft,
        }),
      });
      setMessages((prev) => [...prev, { role: 'assistant', content: res.assistantReply }]);
      if (res.extractedProfile) {
        setDraft({
          ...res.extractedProfile,
          studio: normalizePersonalityStudio(res.extractedProfile.studio),
        });
        if (res.changedFields?.length) {
          setNotice(`Live preview updated: ${res.changedFields.join(', ')}.`);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach Creation AI right now');
    } finally {
      setSending(false);
    }
  }

  async function handleExtractMaterial(e: React.FormEvent) {
    e.preventDefault();
    if (materialText.trim().length < 10) {
      setError('Paste at least 10 characters of instructions, description, or FAQs.');
      return;
    }
    setExtractingMaterial(true);
    setError('');
    setNotice('');
    setMaterialSummary(null);
    try {
      const res = await apiFetch<{
        extractedProfile: CreatorProfileDraft;
        trustedSummary: string;
        referenceSummary: string;
      }>('/api/bot/creator/from-material', {
        method: 'POST',
        body: JSON.stringify({
          materialText,
          botNameHint: botNameHint.trim() || undefined,
          includeKnowledgeDocs: includeDocs,
        }),
      });
      if (res.extractedProfile) {
        setDraft({
          ...res.extractedProfile,
          studio: normalizePersonalityStudio(res.extractedProfile.studio),
        });
      }
      setMaterialSummary({
        trustedSummary: res.trustedSummary,
        referenceSummary: res.referenceSummary,
      });
      setNotice(
        'Extracted configuration into the Live Bot Preview on the right. Review or edit anything, then click Save & Apply.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to extract profile from material');
    } finally {
      setExtractingMaterial(false);
    }
  }

  async function handleApplyDraft() {
    if (!draft.botName.trim() || draft.botName.trim().length < 2) {
      setError('Please enter a Bot Name of at least 2 characters in the preview panel.');
      return;
    }
    setApplying(true);
    setError('');
    setNotice('');
    try {
      await apiFetch('/api/bot/creator/apply', {
        method: 'POST',
        body: JSON.stringify({
          botName: draft.botName.trim(),
          tone: draft.tone || 'friendly',
          language: draft.language || 'Auto-detect',
          responseLength: draft.responseLength || 'balanced',
          systemPrompt:
            draft.systemPrompt.trim().length >= 5
              ? draft.systemPrompt.trim()
              : draft.studio.cards.personalitySummary || 'Warm, helpful WhatsApp assistant.',
          welcomeMessage: draft.welcomeMessage || '',
          studio: draft.studio,
          saveSnapshotLabel: snapshotLabel.trim() || undefined,
        }),
      });
      setSnapshotLabel('');
      setNotice('Bot profile saved and activated across Playground and WhatsApp.');
      await onApplied();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save created bot');
    } finally {
      setApplying(false);
    }
  }

  async function resetCreatorChat() {
    setError('');
    try {
      await apiFetch('/api/bot/creator/history', { method: 'DELETE' });
      setMessages([
        {
          role: 'assistant',
          content:
            "Fresh start! Tell me what vibe, humour, interests, language, or business role you want this bot to have.",
        },
      ]);
      setNotice('Creator conversation cleared.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to clear chat history');
    }
  }

  const activeArchetypes = Object.entries(draft.studio.archetypeWeights)
    .filter(([, w]) => w > 0)
    .sort((a, b) => b[1] - a[1]);

  return (
    <div className="space-y-5">
      <section className="glass-card rounded-2xl p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-display text-lg font-semibold text-white">
              <Wand2 className="h-4 w-4 text-[#34D399]" /> Tell Your Bot Your Personality
            </h2>
            <p className="mt-0.5 text-sm text-zinc-400">
              Chat or write a quick prompt describing your vibe, rules, and tone — we turn it into live Personality Cards and traits immediately.
            </p>
          </div>
          <div className="grid w-full grid-cols-2 rounded-xl border border-white/10 bg-[#0A0F17] p-1 text-xs sm:flex sm:w-auto">
            <button
              type="button"
              onClick={() => setMode('chat')}
              className={`min-h-[40px] rounded-lg px-3 py-1.5 font-semibold transition-colors sm:px-3.5 ${
                mode === 'chat' ? 'bg-[#10B981] text-[#04120B]' : 'text-zinc-400 hover:text-white'
              }`}
            >
              Chat &amp; Prompt
            </button>
            <button
              type="button"
              onClick={() => setMode('material')}
              className={`min-h-[40px] rounded-lg px-3 py-1.5 font-semibold transition-colors sm:px-3.5 ${
                mode === 'material' ? 'bg-[#10B981] text-[#04120B]' : 'text-zinc-400 hover:text-white'
              }`}
            >
              Write Prompt Bio
            </button>
          </div>
        </div>
      </section>

      <div className="grid gap-4 sm:gap-5 lg:grid-cols-12">
        {/* Left: Conversational Creator OR Material Extractor */}
        <section className="neon-glow-card flex min-w-0 flex-col justify-between rounded-2xl p-4 sm:p-6 lg:col-span-7">
          {mode === 'chat' ? (
            <>
              <div className="flex flex-col gap-2.5 border-b border-white/10 pb-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <h3 className="font-display text-sm font-semibold text-white">Creation Assistant</h3>
                  <p className="text-xs text-zinc-400">
                    Separate from WhatsApp customer chats · Answer in your own words
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={sending}
                    onClick={() =>
                      void sendCreatorMessage(
                        'Suggest specific improvements to make this bot sound funnier, more memorable, and natural.'
                      )
                    }
                    className="inline-flex min-h-[36px] flex-1 items-center justify-center gap-1.5 rounded-lg border border-[#38BDF8]/40 bg-[#38BDF8]/10 px-3 py-1 text-xs font-semibold text-[#38BDF8] hover:bg-[#38BDF8]/20 disabled:opacity-50 sm:flex-initial"
                  >
                    <Sparkles className="h-3.5 w-3.5 shrink-0" /> Suggest Improvements
                  </button>
                  <button
                    type="button"
                    onClick={() => void resetCreatorChat()}
                    className="inline-flex min-h-[36px] items-center justify-center gap-1 rounded-lg border border-white/15 px-2.5 py-1 text-xs text-zinc-400 hover:text-white"
                  >
                    <RotateCcw className="h-3.5 w-3.5" /> Reset
                  </button>
                </div>
              </div>

              <div className="my-4 max-h-[380px] min-h-[250px] space-y-3 overflow-y-auto pr-1 text-sm">
                {messages.map((m, idx) => (
                  <div
                    key={`${m.role}-${idx}`}
                    className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      className={`max-w-[88%] rounded-2xl px-4 py-2.5 leading-relaxed ${
                        m.role === 'user'
                          ? 'border border-[#10B981]/40 bg-[#10B981]/10 text-white'
                          : 'border border-white/10 bg-[#0D121A]/85 text-zinc-200'
                      }`}
                    >
                      <p className="whitespace-pre-wrap">{m.content}</p>
                    </div>
                  </div>
                ))}
                {sending && (
                  <div className="flex items-center gap-2 text-xs text-[#34D399]">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Updating your bot profile...</span>
                  </div>
                )}
              </div>

              <div className="space-y-3 border-t border-white/10 pt-3">
                <div className="flex flex-wrap gap-1.5">
                  {STARTER_PROMPTS.map((sample) => (
                    <button
                      key={sample}
                      type="button"
                      disabled={sending}
                      onClick={() => void sendCreatorMessage(sample)}
                      className="rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1.5 text-left text-xs text-zinc-300 transition-colors hover:border-[#10B981]/50 hover:text-[#34D399]"
                    >
                      {sample.length > 52 ? `${sample.slice(0, 52)}…` : sample}
                    </button>
                  ))}
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void sendCreatorMessage();
                  }}
                  className="flex gap-2"
                >
                  <input
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    placeholder="Describe personality, interests, language, or rules..."
                    className="glass-input min-w-0 flex-1 rounded-xl px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-500"
                  />
                  <button
                    type="submit"
                    disabled={sending || !input.trim()}
                    className="neon-glow-btn inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl bg-[#10B981] px-4 py-2 text-sm font-semibold text-[#04120B] disabled:opacity-40"
                  >
                    <Send className="h-4 w-4" />
                    <span>Send</span>
                  </button>
                </form>
              </div>
            </>
          ) : (
            <form onSubmit={handleExtractMaterial} className="space-y-4">
              <div className="border-b border-white/10 pb-3">
                <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-white">
                  <FileText className="h-4 w-4 text-[#38BDF8]" /> Describe Your Bot in One Prompt
                </h3>
                <p className="mt-1 text-xs text-zinc-400">
                  Write a character description, customer FAQ, or business vibe. Your saved FAQ cards stay separate for exact reference answers.
                </p>
              </div>

              <div>
                <label className="mb-1.5 block text-xs text-zinc-400">Optional Bot Name Hint</label>
                <input
                  value={botNameHint}
                  onChange={(e) => setBotNameHint(e.target.value)}
                  placeholder="e.g. Nia, KicksNairobi Bot, VibeBot"
                  className="glass-input min-h-[42px] w-full rounded-xl px-3.5 py-2 text-sm text-white"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-xs text-zinc-400">
                  Tell Your Bot Its Personality, Tone &amp; Rules
                </label>
                <textarea
                  rows={8}
                  value={materialText}
                  onChange={(e) => setMaterialText(e.target.value)}
                  placeholder={`Example:\nYou help customers at my Nairobi sneaker shop. Sound friendly, sharp, and natural in English & Sheng. Always share KES prices clearly, mention same-day CBD delivery (KES 250), and skip robotic greetings.`}
                  className="glass-input w-full rounded-xl p-3.5 text-sm text-white placeholder:text-zinc-600"
                />
              </div>

              <label className="flex cursor-pointer items-center gap-2.5 text-xs text-zinc-300">
                <input
                  type="checkbox"
                  checked={includeDocs}
                  onChange={(e) => setIncludeDocs(e.target.checked)}
                  className="accent-[#10B981]"
                />
                <span>
                  Include my {readyDocCount} saved FAQ &amp; memory card{readyDocCount === 1 ? '' : 's'} as context
                </span>
              </label>

              {materialSummary && (
                <div className="space-y-2 rounded-xl border border-white/10 bg-[#0D121A]/85 p-3.5 text-xs">
                  <p className="text-[#34D399]">
                    <span className="font-semibold">Trusted Instructions Extracted: </span>
                    {materialSummary.trustedSummary}
                  </p>
                  <p className="text-zinc-300">
                    <span className="font-semibold text-[#38BDF8]">Reference Knowledge Boundary: </span>
                    {materialSummary.referenceSummary}
                  </p>
                </div>
              )}

              <button
                type="submit"
                disabled={extractingMaterial || materialText.trim().length < 10}
                className="neon-glow-btn inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-[#10B981] px-5 py-2.5 text-sm font-semibold text-[#04120B] disabled:opacity-45"
              >
                {extractingMaterial ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Sparkles className="h-4 w-4" />
                )}
                <span>{extractingMaterial ? 'Extracting Bot Setup...' : 'Generate Emerging Profile'}</span>
              </button>
            </form>
          )}
        </section>

        {/* Right: Live Emerging Editable Bot Preview */}
        <section className="glass-card flex min-w-0 flex-col justify-between space-y-4 rounded-2xl p-4 sm:p-6 lg:col-span-5">
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
              <div className="min-w-0">
                <h3 className="font-display text-sm font-semibold text-white">Live Emerging Profile</h3>
                <p className="text-xs text-zinc-400">Edit any field directly before applying</p>
              </div>
              <button
                type="button"
                onClick={onGoToStudio}
                className="shrink-0 text-xs font-semibold text-[#38BDF8] hover:underline"
              >
                Open Full Mixer →
              </button>
            </div>

            <div>
              <label className="mb-1 block text-xs text-zinc-400">Bot Name</label>
              <input
                value={draft.botName}
                onChange={(e) => setDraft((prev) => ({ ...prev, botName: e.target.value }))}
                className="glass-input min-h-[42px] w-full rounded-xl px-3 py-2 text-sm font-semibold text-white"
              />
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <div className="min-w-0">
                <label className="mb-1 block text-xs text-zinc-400">Tone</label>
                <select
                  value={draft.tone}
                  onChange={(e) => setDraft((prev) => ({ ...prev, tone: e.target.value }))}
                  className="glass-input min-h-[40px] w-full rounded-xl px-2.5 py-2 text-xs text-white"
                >
                  <option value="friendly">Friendly</option>
                  <option value="professional">Professional</option>
                  <option value="concise">Concise</option>
                  <option value="sales">Sales</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs text-zinc-400">Language</label>
                <select
                  value={draft.language}
                  onChange={(e) => setDraft((prev) => ({ ...prev, language: e.target.value }))}
                  className="glass-input w-full rounded-xl px-2.5 py-2 text-xs text-white"
                >
                  <option value="Auto-detect">Auto-detect</option>
                  <option value="English">English</option>
                  <option value="Swahili">Swahili</option>
                  <option value="English & Swahili">EN + SW</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs text-zinc-400">Length</label>
                <select
                  value={draft.responseLength}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      responseLength: e.target.value as 'concise' | 'balanced' | 'detailed',
                    }))
                  }
                  className="glass-input w-full rounded-xl px-2.5 py-2 text-xs text-white"
                >
                  <option value="concise">Short</option>
                  <option value="balanced">Balanced</option>
                  <option value="detailed">Detailed</option>
                </select>
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs text-zinc-400">Personality Core</label>
              <textarea
                rows={2}
                value={draft.studio.cards.personalitySummary}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    studio: {
                      ...prev.studio,
                      cards: { ...prev.studio.cards, personalitySummary: e.target.value },
                    },
                  }))
                }
                className="glass-input w-full rounded-xl p-2.5 text-xs text-white"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs text-zinc-400">Interests &amp; Knowledge Areas (comma-separated)</label>
              <input
                value={[...draft.studio.cards.interests, ...draft.studio.cards.technicalExpertise].join(', ')}
                onChange={(e) => {
                  const list = e.target.value
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean);
                  setDraft((prev) => ({
                    ...prev,
                    studio: {
                      ...prev.studio,
                      cards: { ...prev.studio.cards, interests: list },
                    },
                  }));
                }}
                className="glass-input w-full rounded-xl px-3 py-2 text-xs text-white"
              />
            </div>

            {activeArchetypes.length > 0 && (
              <div className="rounded-xl border border-white/10 bg-[#0D121A]/85 p-3 text-xs">
                <p className="font-semibold text-zinc-300">Archetype Blend</p>
                <p className="mt-1 font-mono tabular-nums text-[#34D399]">
                  {activeArchetypes
                    .slice(0, 4)
                    .map(([id, w]) => {
                      const found = PERSONALITY_ARCHETYPES.find((a) => a.id === id);
                      return `${w}% ${found ? found.name.replace(/^The\s+/i, '') : id}`;
                    })
                    .join(' · ')}
                </p>
              </div>
            )}

            <div>
              <label className="mb-1 block text-xs text-zinc-400">Behaviour &amp; Purpose Summary</label>
              <textarea
                rows={3}
                value={draft.systemPrompt}
                onChange={(e) => setDraft((prev) => ({ ...prev, systemPrompt: e.target.value }))}
                className="glass-input w-full rounded-xl p-2.5 text-xs text-white"
              />
            </div>
          </div>

          <div className="space-y-3 border-t border-white/10 pt-3">
            <input
              value={snapshotLabel}
              onChange={(e) => setSnapshotLabel(e.target.value)}
              placeholder="Optional version snapshot label (e.g. V1 Tech Buddy)"
              className="glass-input w-full rounded-xl px-3 py-2 text-xs text-white placeholder:text-zinc-600"
            />
            {notice && <p className="text-xs text-[#34D399]">{notice}</p>}
            {error && <p className="text-xs text-red-400">{error}</p>}
            <button
              type="button"
              disabled={applying}
              onClick={() => void handleApplyDraft()}
              className="neon-glow-btn inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-[#10B981] px-5 py-2.5 text-sm font-semibold text-[#04120B] disabled:opacity-50"
            >
              {applying ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
              <span>{applying ? 'Applying Bot...' : 'Save & Apply Bot Profile'}</span>
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
