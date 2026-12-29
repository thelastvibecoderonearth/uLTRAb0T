import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Loader2,
  MessageSquarePlus,
  Plus,
  RotateCcw,
  Send,
  ShieldCheck,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import type { TrainingNotes } from '../../shared/botTypes';
import { apiFetch } from '../lib/api';

interface ProposedTrainingPatch {
  category: 'personality' | 'knowledge' | 'behaviour' | 'businessRules';
  summary: string;
  notesToAdd: string[];
  sliderAdjustments?: Record<string, number>;
  archetypeAdjustments?: Record<string, number>;
  languagePatch?: string;
  tonePatch?: string;
}

interface TrainingEventRow {
  id: string;
  mode: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  proposedPatch: ProposedTrainingPatch | null;
  status: 'logged' | 'pending_approval' | 'applied' | 'rejected' | 'undone' | 'drafted' | string;
  createdAt: string;
}

interface TrainingChatPanelProps {
  onNotesOrConfigChanged: () => Promise<void> | void;
}

const TRAINING_STARTERS = [
  'I want my assistant to be funny but clever — not childish jokes.',
  'It should understand Kenyan Sheng and Swahili smoothly.',
  'When someone asks about my business, always mention our delivery options.',
  'Keep replies short by default and explain technical topics with clear examples.',
];

const CATEGORY_LABELS: Record<keyof TrainingNotes, string> = {
  personality: 'PERSONALITY',
  knowledge: 'KNOWLEDGE',
  behaviour: 'BEHAVIOUR',
  businessRules: 'BUSINESS RULES',
};

export default function TrainingChatPanel({ onNotesOrConfigChanged }: TrainingChatPanelProps) {
  const [events, setEvents] = useState<TrainingEventRow[]>([]);
  const [notes, setNotes] = useState<TrainingNotes>({
    personality: [],
    knowledge: [],
    behaviour: [],
    businessRules: [],
  });
  const [loading, setLoading] = useState(true);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);

  const [editingProposalId, setEditingProposalId] = useState<string | null>(null);
  const [editedProposalNotes, setEditedProposalNotes] = useState('');
  const [editedProposalCategory, setEditedProposalCategory] =
    useState<keyof TrainingNotes>('personality');

  const [newNoteCat, setNewNoteCat] = useState<keyof TrainingNotes>('personality');
  const [newNoteText, setNewNoteText] = useState('');
  const [savingNotes, setSavingNotes] = useState(false);
  const [busyEventId, setBusyEventId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const loadTraining = useCallback(async () => {
    try {
      const res = await apiFetch<{
        events: TrainingEventRow[];
        trainingNotes: TrainingNotes;
      }>('/api/bot/training');
      setEvents(res.events || []);
      if (res.trainingNotes) setNotes(res.trainingNotes);
    } catch {
      // ignore transient load failure
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTraining();
  }, [loadTraining]);

  async function sendTrainingMessage(override?: string) {
    const text = (override ?? input).trim();
    if (!text || sending) return;
    if (!override) setInput('');
    setSending(true);
    setError('');
    setNotice('');
    try {
      const res = await apiFetch<{
        assistantReply: string;
        event: TrainingEventRow;
        proposedUpdate: ProposedTrainingPatch | null;
        ignoredAsTemporaryOrDuplicate: boolean;
      }>('/api/bot/training/chat', {
        method: 'POST',
        body: JSON.stringify({ message: text }),
      });
      if (res.ignoredAsTemporaryOrDuplicate && !res.proposedUpdate) {
        setNotice('Noted in chat only — nothing permanent changed in Training Notes.');
      }
      await loadTraining();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Training chat request failed');
    } finally {
      setSending(false);
    }
  }

  async function approveProposal(event: TrainingEventRow, useEdits = false) {
    setBusyEventId(event.id);
    setError('');
    setNotice('');
    try {
      const editedList = useEdits
        ? editedProposalNotes
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined;

      const res = await apiFetch<{ trainingNotes: TrainingNotes }>('/api/bot/training/apply', {
        method: 'POST',
        body: JSON.stringify({
          eventId: event.id,
          editedNotes: editedList,
          category: useEdits ? editedProposalCategory : undefined,
        }),
      });
      if (res.trainingNotes) setNotes(res.trainingNotes);
      setEditingProposalId(null);
      setNotice('Approved and saved to Training Notes. Your bot will follow this rule going forward.');
      await Promise.all([loadTraining(), onNotesOrConfigChanged()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to apply training change');
    } finally {
      setBusyEventId(null);
    }
  }

  async function rejectProposal(eventId: string) {
    setBusyEventId(eventId);
    setError('');
    try {
      await apiFetch(`/api/bot/training/reject/${eventId}`, { method: 'POST' });
      setEditingProposalId(null);
      await loadTraining();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to discard proposal');
    } finally {
      setBusyEventId(null);
    }
  }

  async function undoAppliedEvent(eventId: string) {
    setBusyEventId(eventId);
    setError('');
    setNotice('');
    try {
      const res = await apiFetch<{ trainingNotes: TrainingNotes }>(`/api/bot/training/undo/${eventId}`, {
        method: 'POST',
      });
      if (res.trainingNotes) setNotes(res.trainingNotes);
      setNotice('Reverted that training change and restored previous notes.');
      await Promise.all([loadTraining(), onNotesOrConfigChanged()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to undo training change');
    } finally {
      setBusyEventId(null);
    }
  }

  async function persistTrainingNotes(next: TrainingNotes) {
    setSavingNotes(true);
    setError('');
    try {
      const res = await apiFetch<{ trainingNotes: TrainingNotes }>('/api/bot/training/notes', {
        method: 'PATCH',
        body: JSON.stringify(next),
      });
      if (res.trainingNotes) setNotes(res.trainingNotes);
      setNotice('Training Notes saved.');
      await onNotesOrConfigChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save Training Notes');
    } finally {
      setSavingNotes(false);
    }
  }

  async function addDirectNote(e: React.FormEvent) {
    e.preventDefault();
    const clean = newNoteText.trim();
    if (!clean) return;
    if (notes[newNoteCat].some((x) => x.toLowerCase() === clean.toLowerCase())) {
      setNotice('That note already exists in this section.');
      return;
    }
    const next: TrainingNotes = {
      ...notes,
      [newNoteCat]: [...notes[newNoteCat], clean],
    };
    setNewNoteText('');
    setNotes(next);
    await persistTrainingNotes(next);
  }

  async function removeDirectNote(cat: keyof TrainingNotes, idx: number) {
    const next: TrainingNotes = {
      ...notes,
      [cat]: notes[cat].filter((_, i) => i !== idx),
    };
    setNotes(next);
    await persistTrainingNotes(next);
  }

  async function clearTrainingChat() {
    try {
      await apiFetch('/api/bot/training/history', { method: 'DELETE' });
      setEvents([]);
      setNotice('Training chat history cleared (your saved Training Notes stay intact).');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to clear training chat');
    }
  }

  const totalNotes =
    notes.personality.length +
    notes.knowledge.length +
    notes.behaviour.length +
    notes.businessRules.length;

  return (
    <div className="space-y-5">
      <section className="surface-card rounded-2xl p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-display text-lg font-semibold text-white">
              <MessageSquarePlus className="h-4 w-4 text-[#34D399]" /> Tell &amp; Coach Your Bot
            </h2>
            <p className="mt-0.5 text-sm text-zinc-400">
              Coach your bot in plain conversation. Proposed updates show up for your approval before modifying live WhatsApp behaviour.
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 font-mono text-xs text-[#34D399]">
            <ShieldCheck className="h-4 w-4" /> Isolated From Customer Chats
          </span>
        </div>
      </section>

      <div className="grid gap-4 sm:gap-5 lg:grid-cols-12">
        {/* Left: Training Conversation + Pending Approval Cards */}
        <section className="surface-card-accent flex min-w-0 flex-col justify-between rounded-2xl p-4 sm:p-6 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
            <div>
              <h3 className="font-display text-sm font-semibold text-white">Training Chat</h3>
              <p className="text-xs text-zinc-400">
                Casual banter is ignored automatically; clear rules propose permanent Training Notes
              </p>
            </div>
            {events.length > 0 && (
              <button
                type="button"
                onClick={() => void clearTrainingChat()}
                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-white/15 px-2.5 py-1 text-xs text-zinc-400 hover:text-white"
              >
                <RotateCcw className="h-3.5 w-3.5" /> Clear Log
              </button>
            )}
          </div>

          <div className="my-4 max-h-[420px] min-h-[260px] space-y-3 overflow-y-auto pr-1 text-sm">
            {loading ? (
              <div className="flex items-center gap-2 py-8 text-xs text-zinc-400">
                <Loader2 className="h-4 w-4 animate-spin text-[#34D399]" />
                Loading training studio...
              </div>
            ) : events.length === 0 ? (
              <div className="rounded-xl border border-white/10 bg-[#0D121A]/85 p-4 text-xs text-zinc-300 leading-relaxed">
                Tell me what to learn or adjust. For example: &ldquo;Use smart dry humour, understand Kenyan Sheng, and always share delivery options when asked about pricing.&rdquo;
              </div>
            ) : (
              events.map((ev) => {
                const isUser = ev.role === 'user';
                const prop = ev.proposedPatch;
                const isPending = ev.status === 'pending_approval' && prop;
                const isApplied = ev.status === 'applied';
                const isEditingThis = editingProposalId === ev.id;

                return (
                  <div key={ev.id} className="space-y-2">
                    <div className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
                      <div
                        className={`max-w-[90%] rounded-2xl px-4 py-2.5 leading-relaxed ${
                          isUser
                            ? 'border border-[#10B981]/40 bg-[#10B981]/10 text-white'
                            : 'border border-white/10 bg-[#0D121A]/85 text-zinc-200'
                        }`}
                      >
                        <p className="whitespace-pre-wrap">{ev.content}</p>
                        {isApplied && (
                          <div className="mt-2 flex items-center justify-between gap-3 border-t border-white/10 pt-1.5 text-[11px] text-[#34D399]">
                            <span>Saved to Training Notes</span>
                            <button
                              type="button"
                              disabled={busyEventId === ev.id}
                              onClick={() => void undoAppliedEvent(ev.id)}
                              className="inline-flex items-center gap-1 text-zinc-300 hover:text-white"
                            >
                              <Undo2 className="h-3 w-3" /> Undo
                            </button>
                          </div>
                        )}
                        {ev.status === 'rejected' && (
                          <p className="mt-1.5 text-[11px] text-zinc-500">Proposal discarded</p>
                        )}
                        {ev.status === 'undone' && (
                          <p className="mt-1.5 text-[11px] text-amber-300">Change undone</p>
                        )}
                      </div>
                    </div>

                    {isPending && prop && (
                      <div className="rounded-xl border border-[#38BDF8]/45 bg-[#080B10]/90 p-3.5 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2">
                          <span className="font-mono font-semibold text-[#38BDF8]">
                            Proposed {CATEGORY_LABELS[prop.category] || prop.category} Update
                          </span>
                          <span className="text-zinc-400">Review before saving</span>
                        </div>

                        {isEditingThis ? (
                          <div className="mt-2.5 space-y-2.5">
                            <select
                              value={editedProposalCategory}
                              onChange={(e) =>
                                setEditedProposalCategory(e.target.value as keyof TrainingNotes)
                              }
                              className="glass-input w-full rounded-lg px-3 py-1.5 text-xs text-white"
                            >
                              <option value="personality">PERSONALITY</option>
                              <option value="knowledge">KNOWLEDGE</option>
                              <option value="behaviour">BEHAVIOUR</option>
                              <option value="businessRules">BUSINESS RULES</option>
                            </select>
                            <textarea
                              rows={3}
                              value={editedProposalNotes}
                              onChange={(e) => setEditedProposalNotes(e.target.value)}
                              className="glass-input w-full rounded-lg p-2.5 text-xs text-white"
                            />
                            <div className="flex flex-wrap gap-2">
                              <button
                                type="button"
                                disabled={busyEventId === ev.id}
                                onClick={() => void approveProposal(ev, true)}
                                className="inline-flex min-h-[36px] items-center gap-1 rounded-lg bg-[#10B981] px-3.5 py-1.5 font-semibold text-[#04120B]"
                              >
                                <Check className="h-3.5 w-3.5" /> Save Edited Rule
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingProposalId(null)}
                                className="min-h-[36px] rounded-lg border border-white/15 px-3 py-1.5 text-zinc-300"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <p className="mt-2 font-medium text-white">{prop.summary}</p>
                            {prop.notesToAdd?.length > 0 && (
                              <ul className="mt-1.5 space-y-1 text-zinc-300">
                                {prop.notesToAdd.map((n, i) => (
                                  <li key={`${n}-${i}`}>• {n}</li>
                                ))}
                              </ul>
                            )}
                            <div className="mt-3 flex flex-wrap gap-2">
                              <button
                                type="button"
                                disabled={busyEventId === ev.id}
                                onClick={() => void approveProposal(ev, false)}
                                className="inline-flex min-h-[38px] items-center gap-1 rounded-lg bg-[#10B981] px-3.5 py-1.5 font-semibold text-[#04120B]"
                              >
                                <Check className="h-3.5 w-3.5" /> Accept &amp; Save
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingProposalId(ev.id);
                                  setEditedProposalCategory(prop.category);
                                  setEditedProposalNotes((prop.notesToAdd || []).join('\n'));
                                }}
                                className="min-h-[38px] rounded-lg border border-white/15 px-3 py-1.5 text-zinc-200 hover:border-[#38BDF8]"
                              >
                                Edit Rule
                              </button>
                              <button
                                type="button"
                                disabled={busyEventId === ev.id}
                                onClick={() => void rejectProposal(ev.id)}
                                className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-red-900/60 px-3 py-1.5 text-red-400 hover:bg-red-950/35"
                              >
                                <X className="h-3.5 w-3.5" /> Reject
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
            {sending && (
              <div className="flex items-center gap-2 text-xs text-[#34D399]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Analyzing instruction...</span>
              </div>
            )}
          </div>

          <div className="space-y-3 border-t border-white/10 pt-3">
            {notice && <p className="text-xs text-[#34D399]">{notice}</p>}
            {error && <p className="text-xs text-red-400">{error}</p>}

            <div className="flex flex-wrap gap-1.5">
              {TRAINING_STARTERS.map((s) => (
                <button
                  key={s}
                  type="button"
                  disabled={sending}
                  onClick={() => void sendTrainingMessage(s)}
                  className="rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1.5 text-left text-xs text-zinc-300 hover:border-[#10B981]/50 hover:text-[#34D399]"
                >
                  {s.length > 48 ? `${s.slice(0, 48)}…` : s}
                </button>
              ))}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void sendTrainingMessage();
              }}
              className="flex gap-2"
            >
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Tell your bot a rule, humour tweak, or business guideline..."
                className="glass-input min-w-0 flex-1 rounded-xl px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-500"
              />
              <button
                type="submit"
                disabled={sending || !input.trim()}
                className="neon-glow-btn inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl bg-[#10B981] px-4 py-2 text-sm font-semibold text-[#04120B] disabled:opacity-40"
              >
                <Send className="h-4 w-4" />
                <span>Teach</span>
              </button>
            </form>
          </div>
        </section>

        {/* Right: Editable Training Notes Panel */}
        <section className="surface-card flex min-w-0 flex-col justify-between space-y-4 rounded-2xl p-4 sm:p-6 lg:col-span-5">
          <div className="space-y-4">
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <div>
                <h3 className="font-display text-sm font-semibold text-white">
                  Training Notes ({totalNotes})
                </h3>
                <p className="text-xs text-zinc-400">
                  Always followed across WhatsApp &amp; Playground chats. Edit anytime.
                </p>
              </div>
              {savingNotes && <Loader2 className="h-4 w-4 animate-spin text-[#34D399]" />}
            </div>

            <div className="max-h-[380px] space-y-4 overflow-y-auto pr-1">
              {(Object.keys(CATEGORY_LABELS) as Array<keyof TrainingNotes>).map((cat) => (
                <div key={cat} className="space-y-1.5">
                  <p className="font-mono text-[11px] font-semibold tracking-wider text-[#34D399]">
                    {CATEGORY_LABELS[cat]} ({notes[cat].length})
                  </p>
                  {notes[cat].length === 0 ? (
                    <p className="text-xs text-zinc-500">No notes yet.</p>
                  ) : (
                    <ul className="space-y-1.5">
                      {notes[cat].map((note, idx) => (
                        <li
                          key={`${cat}-${idx}`}
                          className="flex min-w-0 items-start justify-between gap-2 rounded-xl border border-white/10 bg-[#0D121A]/85 px-3 py-2 text-xs text-zinc-200"
                        >
                          <span className="min-w-0 break-words leading-snug">{note}</span>
                          <button
                            type="button"
                            onClick={() => void removeDirectNote(cat, idx)}
                            aria-label={`Remove note: ${note}`}
                            className="shrink-0 text-zinc-500 hover:text-red-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          </div>

          <form onSubmit={addDirectNote} className="space-y-2.5 border-t border-white/10 pt-3">
            <p className="text-xs font-semibold text-zinc-300">Add a Note Manually</p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <select
                value={newNoteCat}
                onChange={(e) => setNewNoteCat(e.target.value as keyof TrainingNotes)}
                className="glass-input min-h-[40px] min-w-0 rounded-xl px-2.5 py-2 text-xs text-white"
              >
                <option value="personality">Personality</option>
                <option value="knowledge">Knowledge</option>
                <option value="behaviour">Behaviour</option>
                <option value="businessRules">Business Rules</option>
              </select>
              <input
                value={newNoteText}
                onChange={(e) => setNewNoteText(e.target.value)}
                placeholder="Add rule or fact..."
                className="glass-input min-h-[40px] min-w-0 rounded-xl px-3 py-2 text-xs text-white sm:col-span-2"
              />
            </div>
            <button
              type="submit"
              disabled={!newNoteText.trim() || savingNotes}
              className="inline-flex min-h-[40px] w-full items-center justify-center gap-1.5 rounded-xl border border-[#10B981]/40 bg-[#10B981]/10 px-4 py-2 text-xs font-semibold text-[#34D399] hover:bg-[#10B981] hover:text-[#04120B] disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" /> Save Note
            </button>
          </form>
        </section>
      </div>
    </div>
  );
}
