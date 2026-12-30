import { useState } from 'react';
import {
  AlertTriangle,
  Edit3,
  Eye,
  FileText,
  FolderOpen,
  HelpCircle,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';

export interface KnowledgeDocCard {
  id: string;
  title: string;
  fileName: string;
  docType: string;
  sourceType?: string;
  collection: string;
  status: string;
  charCount: number;
  fileSizeBytes: number;
  pageCount: number | null;
  chunkCount: number;
  preview: string;
  errorMessage: string | null;
  createdAt: string;
  updatedAt?: string;
}

interface KnowledgeChunkPreview {
  id: string;
  chunkIndex: number;
  pageNumber: number | null;
  content: string;
  tokenEstimate: number;
}

interface TestCitation {
  docId: string;
  docTitle: string;
  fileName: string;
  collection: string;
  pageNumber: number | null;
  chunkIndex: number;
  score: number;
  excerpt: string;
}

interface KnowledgeBaseManagerProps {
  docs: KnowledgeDocCard[];
  onRefresh: () => Promise<void> | void;
  onGoToPlayground: () => void;
}

const DEFAULT_COLLECTIONS = ['General', 'Prices & Catalog', 'FAQs', 'Business Rules', 'Brand Story'];

export default function KnowledgeBaseManager({
  docs,
  onRefresh,
  onGoToPlayground,
}: KnowledgeBaseManagerProps) {
  const [testQuery, setTestQuery] = useState('');
  const [testingKb, setTestingKb] = useState(false);
  const [testResponse, setTestResponse] = useState<{
    found: boolean;
    answer: string;
    citations: TestCitation[];
  } | null>(null);

  const [addMode, setAddMode] = useState<'faq' | 'text'>('faq');
  const [collection, setCollection] = useState('FAQs');
  const [customCollection, setCustomCollection] = useState('');
  const [titleInput, setTitleInput] = useState('');
  const [rawTextInput, setRawTextInput] = useState('');
  const [faqItems, setFaqItems] = useState<Array<{ q: string; a: string }>>([{ q: '', a: '' }]);
  const [submittingEntry, setSubmittingEntry] = useState(false);

  const [searchTerm, setSearchTerm] = useState('');
  const [collectionFilter, setCollectionFilter] = useState('All');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const [inspectDoc, setInspectDoc] = useState<{
    doc: KnowledgeDocCard & { contentText?: string };
    chunks: KnowledgeChunkPreview[];
  } | null>(null);

  const [editingDoc, setEditingDoc] = useState<KnowledgeDocCard | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editCollection, setEditCollection] = useState('General');
  const [editContent, setEditContent] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [busyDocAction, setBusyDocAction] = useState<string | null>(null);

  const effectiveCollection = customCollection.trim() || collection;

  async function runTestKnowledge(e: React.FormEvent) {
    e.preventDefault();
    if (testQuery.trim().length < 2) return;
    setTestingKb(true);
    setError('');
    try {
      const res = await apiFetch<{
        found: boolean;
        answer: string;
        citations: TestCitation[];
      }>('/api/bot/knowledge/test', {
        method: 'POST',
        body: JSON.stringify({
          query: testQuery.trim(),
          collection: collectionFilter !== 'All' ? collectionFilter : undefined,
        }),
      });
      setTestResponse(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to search saved memory & FAQ cards');
    } finally {
      setTestingKb(false);
    }
  }

  async function handleTextSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (rawTextInput.trim().length < 10) {
      setError('Enter at least 10 characters for your memory note.');
      return;
    }
    setSubmittingEntry(true);
    setError('');
    setNotice('');
    try {
      const res = await apiFetch<{ doc: KnowledgeDocCard }>('/api/bot/knowledge', {
        method: 'POST',
        body: JSON.stringify({
          title: titleInput.trim() || 'Memory & Rule Card',
          fileName: 'memory-note.md',
          rawText: rawTextInput,
          collection: effectiveCollection,
          sourceType: 'text',
        }),
      });
      setTitleInput('');
      setRawTextInput('');
      setNotice(`Saved "${res.doc.title}" — ready for instant recall.`);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save memory note');
    } finally {
      setSubmittingEntry(false);
    }
  }

  async function handleFaqSubmit(e: React.FormEvent) {
    e.preventDefault();
    const validPairs = faqItems.filter((item) => item.q.trim() && item.a.trim());
    if (validPairs.length === 0) {
      setError('Add at least one Question and Answer pair.');
      return;
    }
    setSubmittingEntry(true);
    setError('');
    setNotice('');
    const formatted = validPairs
      .map((item, idx) => `## Q${idx + 1}: ${item.q.trim()}\n${item.a.trim()}`)
      .join('\n\n');

    try {
      const res = await apiFetch<{ doc: KnowledgeDocCard }>('/api/bot/knowledge', {
        method: 'POST',
        body: JSON.stringify({
          title: titleInput.trim() || `FAQ Card (${validPairs.length} Q&A)`,
          fileName: 'faqs.md',
          rawText: formatted,
          collection: effectiveCollection === 'General' ? 'FAQs' : effectiveCollection,
          sourceType: 'faq',
        }),
      });
      setTitleInput('');
      setFaqItems([{ q: '', a: '' }]);
      setNotice(`Saved FAQ card "${res.doc.title}".`);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save FAQ card');
    } finally {
      setSubmittingEntry(false);
    }
  }

  async function openInspect(docId: string) {
    setBusyDocAction(`inspect:${docId}`);
    setError('');
    try {
      const res = await apiFetch<{
        doc: KnowledgeDocCard & { contentText?: string };
        chunks: KnowledgeChunkPreview[];
      }>(`/api/bot/knowledge/${docId}`);
      setInspectDoc(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load card preview');
    } finally {
      setBusyDocAction(null);
    }
  }

  async function openEdit(doc: KnowledgeDocCard) {
    setBusyDocAction(`edit:${doc.id}`);
    setError('');
    try {
      const res = await apiFetch<{ doc: KnowledgeDocCard & { contentText?: string } }>(
        `/api/bot/knowledge/${doc.id}`
      );
      setEditingDoc(res.doc);
      setEditTitle(res.doc.title);
      setEditCollection(res.doc.collection || 'General');
      setEditContent(res.doc.contentText || '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load card for editing');
    } finally {
      setBusyDocAction(null);
    }
  }

  async function saveEditDoc(e: React.FormEvent) {
    e.preventDefault();
    if (!editingDoc) return;
    setSavingEdit(true);
    setError('');
    try {
      await apiFetch(`/api/bot/knowledge/${editingDoc.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: editTitle.trim(),
          collection: editCollection.trim() || 'General',
          contentText: editContent.trim() ? editContent : undefined,
        }),
      });
      setEditingDoc(null);
      setNotice('Memory card updated.');
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save edits');
    } finally {
      setSavingEdit(false);
    }
  }

  async function reprocessDoc(id: string) {
    setBusyDocAction(`refresh:${id}`);
    setError('');
    try {
      const res = await apiFetch<{ doc: KnowledgeDocCard }>(`/api/bot/knowledge/${id}/reprocess`, {
        method: 'POST',
      });
      setNotice(
        res.doc.status === 'ready'
          ? `Refreshed "${res.doc.title}".`
          : `Refresh finished with status ${res.doc.status}`
      );
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Refresh failed');
    } finally {
      setBusyDocAction(null);
    }
  }

  async function deleteDoc(id: string) {
    setBusyDocAction(`delete:${id}`);
    setError('');
    try {
      await apiFetch(`/api/bot/knowledge/${id}`, { method: 'DELETE' });
      setNotice('Memory card removed.');
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to remove card');
    } finally {
      setBusyDocAction(null);
    }
  }

  const allCollections = Array.from(
    new Set(['All', ...DEFAULT_COLLECTIONS, ...docs.map((d) => d.collection || 'General')])
  );

  const filteredDocs = docs.filter((d) => {
    if (collectionFilter !== 'All' && (d.collection || 'General') !== collectionFilter) return false;
    if (searchTerm.trim()) {
      const q = searchTerm.toLowerCase();
      return (
        d.title.toLowerCase().includes(q) ||
        d.preview.toLowerCase().includes(q) ||
        (d.collection || '').toLowerCase().includes(q)
      );
    }
    return true;
  });

  const readyCount = docs.filter((d) => d.status === 'ready').length;

  return (
    <div className="space-y-5">
      {/* Add Memory or FAQ Cards */}
      <section className="surface-card-accent rounded-2xl p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-4">
          <div>
            <h2 className="font-display text-base font-semibold text-white sm:text-lg">
              FAQ &amp; Memory Cards
            </h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              Teach prices, policies, and quick Q&amp;A answers using clean prompt cards — no files or code required.
            </p>
          </div>
          <div className="grid w-full grid-cols-2 rounded-xl border border-white/10 bg-[#0A0F17] p-1 text-xs sm:flex sm:w-auto">
            <button
              type="button"
              onClick={() => setAddMode('faq')}
              className={`min-h-[38px] rounded-lg px-3 py-1.5 font-semibold transition-colors sm:px-3.5 ${
                addMode === 'faq' ? 'bg-[#10B981] text-[#04120B]' : 'text-zinc-400 hover:text-white'
              }`}
            >
              FAQ Cards
            </button>
            <button
              type="button"
              onClick={() => setAddMode('text')}
              className={`min-h-[38px] rounded-lg px-3 py-1.5 font-semibold transition-colors sm:px-3.5 ${
                addMode === 'text' ? 'bg-[#10B981] text-[#04120B]' : 'text-zinc-400 hover:text-white'
              }`}
            >
              Memory Note Card
            </button>
          </div>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs text-zinc-400">Card Title (Optional)</label>
            <input
              value={titleInput}
              onChange={(e) => setTitleInput(e.target.value)}
              placeholder="e.g. Delivery & Pricing FAQs"
              className="glass-input min-h-[42px] w-full rounded-xl px-3 py-2 text-xs text-white"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-400">Category</label>
            <select
              value={collection}
              onChange={(e) => setCollection(e.target.value)}
              className="glass-input min-h-[42px] w-full rounded-xl px-3 py-2 text-xs text-white"
            >
              {DEFAULT_COLLECTIONS.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-400">Custom Category (Optional)</label>
            <input
              value={customCollection}
              onChange={(e) => setCustomCollection(e.target.value)}
              placeholder="e.g. Nairobi Store"
              className="glass-input min-h-[42px] w-full rounded-xl px-3 py-2 text-xs text-white"
            />
          </div>
        </div>

        {addMode === 'faq' ? (
          <form onSubmit={handleFaqSubmit} className="mt-4 space-y-3">
            {faqItems.map((pair, idx) => (
              <div key={idx} className="grid gap-2.5 rounded-xl border border-white/10 bg-[#0A0F17] p-3 sm:grid-cols-12">
                <input
                  value={pair.q}
                  onChange={(e) =>
                    setFaqItems((prev) => prev.map((it, i) => (i === idx ? { ...it, q: e.target.value } : it)))
                  }
                  placeholder={`Question ${idx + 1} (e.g. How much is delivery?)`}
                  className="glass-input min-h-[42px] rounded-xl px-3 py-2 text-xs text-white sm:col-span-5"
                />
                <input
                  value={pair.a}
                  onChange={(e) =>
                    setFaqItems((prev) => prev.map((it, i) => (i === idx ? { ...it, a: e.target.value } : it)))
                  }
                  placeholder="Exact reply..."
                  className="glass-input min-h-[42px] rounded-xl px-3 py-2 text-xs text-white sm:col-span-6"
                />
                <button
                  type="button"
                  onClick={() =>
                    setFaqItems((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== idx) : prev))
                  }
                  className="flex min-h-[42px] items-center justify-center rounded-xl border border-white/10 p-2 text-zinc-400 hover:text-red-400 sm:col-span-1"
                  aria-label="Remove FAQ row"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setFaqItems((prev) => [...prev, { q: '', a: '' }])}
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-white/15 px-3.5 py-2 text-xs font-semibold text-zinc-200 hover:border-[#10B981]"
              >
                <Plus className="h-3.5 w-3.5" /> Add Another Q&amp;A
              </button>
              <button
                type="submit"
                disabled={submittingEntry}
                className="neon-glow-btn inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[#10B981] px-5 py-2 text-xs font-semibold text-[#04120B] disabled:opacity-45"
              >
                {submittingEntry ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <HelpCircle className="h-3.5 w-3.5" />}
                {submittingEntry ? 'Saving FAQ...' : 'Save FAQ Card'}
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleTextSubmit} className="mt-4 space-y-3">
            <textarea
              rows={5}
              value={rawTextInput}
              onChange={(e) => setRawTextInput(e.target.value)}
              placeholder="Write facts, menu items, opening hours, or key guidelines your bot should remember..."
              className="glass-input w-full rounded-xl p-3.5 text-sm text-white placeholder:text-zinc-600"
            />
            <button
              type="submit"
              disabled={submittingEntry || rawTextInput.trim().length < 10}
              className="neon-glow-btn inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#10B981] px-5 py-2 text-xs font-semibold text-[#04120B] disabled:opacity-45"
            >
              {submittingEntry ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              <span>{submittingEntry ? 'Saving Card...' : 'Save Memory Note Card'}</span>
            </button>
          </form>
        )}

        {notice && <p className="mt-3 text-xs text-[#34D399]">{notice}</p>}
        {error && <p className="mt-3 text-xs text-red-400">{error}</p>}
      </section>

      {/* Quick Memory Recall Test */}
      <section className="surface-card rounded-2xl p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3.5">
          <div>
            <h3 className="font-display text-base font-semibold text-white">Test Memory Recall</h3>
            <p className="mt-0.5 text-xs text-zinc-400">
              Ask a customer question to confirm your bot pulls the right facts from your saved cards.
            </p>
          </div>
          <button
            type="button"
            onClick={onGoToPlayground}
            className="min-h-[40px] rounded-xl border border-[#10B981]/40 px-3.5 py-1.5 text-xs font-semibold text-[#34D399] hover:bg-[#10B981] hover:text-[#04120B]"
          >
            Open Playground →
          </button>
        </div>

        <form onSubmit={runTestKnowledge} className="mt-4 flex flex-col gap-2.5 sm:flex-row">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-3.5 left-3.5 h-4 w-4 text-zinc-500" />
            <input
              value={testQuery}
              onChange={(e) => setTestQuery(e.target.value)}
              placeholder="Ask anything covered by your FAQ or Memory cards..."
              className="glass-input min-h-[44px] w-full rounded-xl py-2.5 pr-4 pl-10 text-sm text-white placeholder:text-zinc-500"
            />
          </div>
          <button
            type="submit"
            disabled={testingKb || testQuery.trim().length < 2}
            className="neon-glow-btn inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-xl bg-[#10B981] px-5 py-2.5 text-sm font-semibold text-[#04120B] disabled:opacity-45"
          >
            {testingKb ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            <span>{testingKb ? 'Checking...' : 'Test Recall'}</span>
          </button>
        </form>

        {testResponse && (
          <div className="mt-4 space-y-3 rounded-xl border border-white/10 bg-[#0A0F17] p-4 text-xs">
            <p className={`font-semibold ${testResponse.found ? 'text-[#34D399]' : 'text-amber-300'}`}>
              {testResponse.found
                ? `Matched ${testResponse.citations.length} saved card(s):`
                : 'No matching card found'}
            </p>
            <p className="whitespace-pre-wrap text-sm leading-relaxed text-zinc-200">{testResponse.answer}</p>
          </div>
        )}
      </section>

      {/* Saved Cards Library */}
      <section className="surface-card rounded-2xl p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-4">
          <div>
            <h3 className="font-display text-base font-semibold text-white">
              Saved Memory &amp; FAQ Cards ({docs.length})
            </h3>
            <p className="mt-0.5 font-mono text-xs tabular-nums text-zinc-400">
              {readyCount} active
            </p>
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-zinc-500" />
            <input
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Filter cards..."
              className="glass-input min-h-[40px] w-full rounded-xl py-2 pr-3 pl-9 text-xs text-white"
            />
          </div>
        </div>

        <div className="no-scrollbar mt-3 flex gap-1.5 overflow-x-auto pb-1 text-xs">
          {allCollections.map((col) => (
            <button
              key={col}
              type="button"
              onClick={() => setCollectionFilter(col)}
              className={`inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-lg px-3 py-1.5 font-medium transition-colors ${
                collectionFilter === col
                  ? 'bg-[#10B981] font-semibold text-[#04120B]'
                  : 'border border-white/10 bg-[#0A0F17] text-zinc-300 hover:border-white/30'
              }`}
            >
              <FolderOpen className="h-3 w-3" />
              <span>{col}</span>
            </button>
          ))}
        </div>

        {filteredDocs.length === 0 ? (
          <p className="py-10 text-center text-xs text-zinc-500">
            No FAQ or Memory cards saved in this category yet.
          </p>
        ) : (
          <div className="mt-4 grid gap-3.5 md:grid-cols-2">
            {filteredDocs.map((doc) => {
              const isFailed = doc.status === 'failed';
              const isReady = doc.status === 'ready';
              return (
                <article
                  key={doc.id}
                  className={`flex min-w-0 flex-col justify-between gap-3 rounded-xl border p-4 text-xs ${
                    isFailed ? 'border-red-900/70 bg-red-950/20' : 'border-white/10 bg-[#0A0F17]'
                  }`}
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <FileText className="h-4 w-4 shrink-0 text-[#34D399]" />
                          <h4 className="truncate text-sm font-semibold text-white">{doc.title}</h4>
                        </div>
                        <p className="mt-1 font-mono text-[11px] tabular-nums text-zinc-400">
                          {doc.collection || 'General'} · {new Date(doc.createdAt).toLocaleDateString()}
                        </p>
                      </div>

                      <span
                        className={`shrink-0 font-mono text-[11px] font-semibold uppercase ${
                          isReady ? 'text-[#34D399]' : isFailed ? 'text-red-400' : 'text-[#38BDF8]'
                        }`}
                      >
                        {isReady ? 'ACTIVE' : doc.status}
                      </span>
                    </div>

                    {isFailed && doc.errorMessage ? (
                      <div className="flex items-start gap-2 rounded-lg border border-red-900/60 bg-red-950/30 p-2.5 text-red-300">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-400" />
                        <span>{doc.errorMessage}</span>
                      </div>
                    ) : (
                      <p className="line-clamp-2 rounded-lg bg-white/[0.03] p-2.5 text-xs text-zinc-300">
                        {doc.preview || 'No preview available.'}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 border-t border-white/10 pt-2.5">
                    <button
                      type="button"
                      disabled={busyDocAction === `inspect:${doc.id}`}
                      onClick={() => void openInspect(doc.id)}
                      className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-white/15 px-3 py-1 text-zinc-200 hover:border-[#10B981] hover:text-[#34D399] disabled:opacity-50"
                    >
                      {busyDocAction === `inspect:${doc.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Eye className="h-3.5 w-3.5" />}
                      {busyDocAction === `inspect:${doc.id}` ? 'Opening...' : 'View'}
                    </button>
                    <button
                      type="button"
                      disabled={busyDocAction === `edit:${doc.id}`}
                      onClick={() => void openEdit(doc)}
                      className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-white/15 px-3 py-1 text-zinc-200 hover:border-[#38BDF8] hover:text-[#38BDF8] disabled:opacity-50"
                    >
                      {busyDocAction === `edit:${doc.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Edit3 className="h-3.5 w-3.5" />}
                      {busyDocAction === `edit:${doc.id}` ? 'Loading...' : 'Edit'}
                    </button>
                    <button
                      type="button"
                      disabled={busyDocAction === `refresh:${doc.id}` || busyDocAction === `delete:${doc.id}`}
                      onClick={() => void reprocessDoc(doc.id)}
                      className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-white/15 px-3 py-1 text-zinc-200 hover:border-[#10B981] disabled:opacity-50"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${busyDocAction === `refresh:${doc.id}` ? 'animate-spin' : ''}`} />
                      {busyDocAction === `refresh:${doc.id}` ? 'Refreshing...' : 'Refresh'}
                    </button>
                    <button
                      type="button"
                      disabled={busyDocAction === `delete:${doc.id}` || busyDocAction === `refresh:${doc.id}`}
                      onClick={() => void deleteDoc(doc.id)}
                      className="ml-auto inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-red-900/60 px-3 py-1 text-red-400 hover:bg-red-950/35 disabled:opacity-50"
                    >
                      {busyDocAction === `delete:${doc.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                      {busyDocAction === `delete:${doc.id}` ? 'Deleting...' : 'Delete'}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Preview Modal */}
      {inspectDoc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#080B10]/90 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="surface-card-accent flex max-h-[85vh] w-full max-w-2xl flex-col rounded-2xl p-5 sm:p-6">
            <div className="flex items-start justify-between gap-3 border-b border-white/10 pb-3">
              <div>
                <h4 className="font-display text-base font-semibold text-white">{inspectDoc.doc.title}</h4>
                <p className="font-mono text-xs text-zinc-400">{inspectDoc.doc.collection}</p>
              </div>
              <button
                type="button"
                onClick={() => setInspectDoc(null)}
                className="flex h-10 w-10 items-center justify-center rounded-lg border border-white/10 text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="my-4 space-y-3 overflow-y-auto pr-1 text-xs">
              {inspectDoc.chunks.length === 0 ? (
                <p className="text-zinc-400">
                  {inspectDoc.doc.errorMessage || 'No saved text in this card.'}
                </p>
              ) : (
                inspectDoc.chunks.map((c) => (
                  <div key={c.id} className="rounded-xl border border-white/10 bg-[#0A0F17] p-3.5">
                    <p className="whitespace-pre-wrap leading-relaxed text-zinc-200">{c.content}</p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Edit Modal */}
      {editingDoc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#080B10]/90 p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={saveEditDoc}
            className="surface-card-accent max-h-[90vh] w-full max-w-xl space-y-4 overflow-y-auto rounded-2xl p-4 sm:p-6"
          >
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <h4 className="font-display text-base font-semibold text-white">Edit Memory Card</h4>
              <button
                type="button"
                onClick={() => setEditingDoc(null)}
                className="flex h-10 w-10 items-center justify-center rounded-lg border border-white/10 text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs text-zinc-400">Title</label>
                <input
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="glass-input min-h-[42px] w-full rounded-xl px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-zinc-400">Category</label>
                <input
                  value={editCollection}
                  onChange={(e) => setEditCollection(e.target.value)}
                  className="glass-input min-h-[42px] w-full rounded-xl px-3 py-2 text-xs text-white"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs text-zinc-400">Card Details</label>
              <textarea
                rows={8}
                value={editContent}
                onChange={(e) => setEditContent(e.target.value)}
                className="glass-input w-full rounded-xl p-3 text-xs text-white"
              />
            </div>

            <div className="flex justify-end gap-2 border-t border-white/10 pt-3">
              <button
                type="button"
                onClick={() => setEditingDoc(null)}
                className="min-h-[42px] rounded-xl border border-white/15 px-4 py-2 text-xs text-zinc-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="neon-glow-btn inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[#10B981] px-5 py-2 text-xs font-semibold text-[#04120B] disabled:opacity-50"
              >
                {savingEdit && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {savingEdit ? 'Saving...' : 'Save Card'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
