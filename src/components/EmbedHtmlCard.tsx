import { useMemo, useState } from 'react';
import { Check, Code2, Copy, Download, ExternalLink, Globe } from 'lucide-react';
import {
  DEFAULT_RAILWAY_URL,
  buildInlineIframeSnippet,
  buildStandaloneIframeHtml,
  normalizeEmbedUrl,
} from '../lib/embedHtml';

async function copyToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.focus();
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

export default function EmbedHtmlCard() {
  const [targetUrl, setTargetUrl] = useState(DEFAULT_RAILWAY_URL);
  const [pageTitle, setPageTitle] = useState('Ultimate Bot — WhatsApp AI Command Centre');
  const [description, setDescription] = useState(
    'Your personal WhatsApp AI command centre. Powered by Ultimate Tech.'
  );
  const [includeLoadingOverlay, setIncludeLoadingOverlay] = useState(true);
  const [allowClipboardAndMedia, setAllowClipboardAndMedia] = useState(true);
  const [mode, setMode] = useState<'standalone' | 'snippet'>('standalone');
  const [copiedState, setCopiedState] = useState<'html' | 'snippet' | null>(null);
  const [copyError, setCopyError] = useState('');

  const standaloneHtml = useMemo(
    () =>
      buildStandaloneIframeHtml({
        targetUrl,
        pageTitle,
        description,
        includeLoadingOverlay,
        allowClipboardAndMedia,
      }),
    [targetUrl, pageTitle, description, includeLoadingOverlay, allowClipboardAndMedia]
  );

  const inlineSnippet = useMemo(
    () =>
      buildInlineIframeSnippet({
        targetUrl,
        pageTitle,
        allowClipboardAndMedia,
      }),
    [targetUrl, pageTitle, allowClipboardAndMedia]
  );

  const activeCode = mode === 'standalone' ? standaloneHtml : inlineSnippet;
  const resolvedUrl = normalizeEmbedUrl(targetUrl);

  async function handleCopy(kind: 'html' | 'snippet') {
    setCopyError('');
    const content = kind === 'html' ? standaloneHtml : inlineSnippet;
    const ok = await copyToClipboard(content);
    if (!ok) {
      setCopyError('Could not copy automatically — select the code box below and copy manually.');
      return;
    }
    setCopiedState(kind);
    window.setTimeout(() => setCopiedState((cur) => (cur === kind ? null : cur)), 2400);
  }

  function handleDownloadHtml() {
    const blob = new Blob([standaloneHtml], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'index.html';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function useCurrentOrigin() {
    setTargetUrl(`${window.location.origin}/`);
  }

  return (
    <section className="surface-card space-y-5 rounded-2xl p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/10 pb-4">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 font-display text-sm font-semibold text-white sm:text-base">
            <Code2 className="h-4 w-4 text-[#34D399]" /> Domain Wrapper · Copyable HTML Iframe
          </h2>
          <p className="mt-1 text-xs text-zinc-400">
            Host this single <code className="text-zinc-200">index.html</code> on your permanent main domain.
            If your Railway domain ever changes, update just the single{' '}
            <code className="text-[#34D399]">BOT_APP_URL</code> line — your main domain stays the same.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void handleCopy('html')}
            className="neon-glow-btn inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#10B981] px-3.5 text-xs font-semibold text-[#04120B] transition-colors hover:bg-[#34D399]"
          >
            {copiedState === 'html' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copiedState === 'html' ? 'HTML Copied!' : 'Copy HTML Code'}
          </button>
          <button
            type="button"
            onClick={handleDownloadHtml}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-white/15 bg-[#0D121A] px-3 text-xs font-medium text-zinc-200 hover:border-[#10B981]"
          >
            <Download className="h-3.5 w-3.5" /> Download index.html
          </button>
        </div>
      </div>

      <div className="grid gap-3.5 sm:grid-cols-2">
        <div className="space-y-1.5 sm:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="embed-target-url" className="text-xs font-medium text-zinc-300">
              Railway / Live App URL
            </label>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setTargetUrl(DEFAULT_RAILWAY_URL)}
                className="text-[11px] font-medium text-[#34D399] hover:underline"
              >
                Use Railway URL
              </button>
              <button
                type="button"
                onClick={useCurrentOrigin}
                className="text-[11px] font-medium text-zinc-400 hover:text-zinc-200 hover:underline"
              >
                Use Current URL
              </button>
            </div>
          </div>
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Globe className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
              <input
                id="embed-target-url"
                type="url"
                value={targetUrl}
                onChange={(e) => setTargetUrl(e.target.value)}
                placeholder="https://ultrab0t-production.up.railway.app/"
                className="min-h-[40px] w-full rounded-xl border border-white/15 bg-[#070A0F] pl-9 pr-3 font-mono text-xs text-white outline-none focus:border-[#10B981]"
              />
            </div>
            <a
              href={resolvedUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-xl border border-white/15 bg-[#0D121A] px-3 text-xs text-zinc-300 hover:border-[#10B981] hover:text-white"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Test URL</span>
            </a>
          </div>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="embed-page-title" className="text-xs font-medium text-zinc-300">
            Page Title (for your main domain tab)
          </label>
          <input
            id="embed-page-title"
            type="text"
            value={pageTitle}
            onChange={(e) => setPageTitle(e.target.value)}
            className="min-h-[40px] w-full rounded-xl border border-white/15 bg-[#070A0F] px-3 text-xs text-white outline-none focus:border-[#10B981]"
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor="embed-page-desc" className="text-xs font-medium text-zinc-300">
            Link Preview Description
          </label>
          <input
            id="embed-page-desc"
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="min-h-[40px] w-full rounded-xl border border-white/15 bg-[#070A0F] px-3 text-xs text-white outline-none focus:border-[#10B981]"
          />
        </div>
      </div>

      <div className="flex flex-wrap gap-4 text-xs text-zinc-300">
        <label className="inline-flex cursor-pointer items-center gap-2">
          <input
            type="checkbox"
            checked={includeLoadingOverlay}
            onChange={(e) => setIncludeLoadingOverlay(e.target.checked)}
            className="h-4 w-4 rounded border-white/20 bg-[#070A0F] accent-[#10B981]"
          />
          Include smooth loading screen &amp; direct-link fallback
        </label>
        <label className="inline-flex cursor-pointer items-center gap-2">
          <input
            type="checkbox"
            checked={allowClipboardAndMedia}
            onChange={(e) => setAllowClipboardAndMedia(e.target.checked)}
            className="h-4 w-4 rounded border-white/20 bg-[#070A0F] accent-[#10B981]"
          />
          Allow clipboard, fullscreen &amp; mic permissions
        </label>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div className="flex gap-1.5 rounded-xl border border-white/10 bg-[#070A0F] p-1">
          <button
            type="button"
            onClick={() => setMode('standalone')}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
              mode === 'standalone'
                ? 'bg-[#10B981] font-semibold text-[#04120B]'
                : 'text-zinc-400 hover:text-white'
            }`}
          >
            Full HTML File (index.html)
          </button>
          <button
            type="button"
            onClick={() => setMode('snippet')}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
              mode === 'snippet'
                ? 'bg-[#10B981] font-semibold text-[#04120B]'
                : 'text-zinc-400 hover:text-white'
            }`}
          >
            Iframe Snippet Only
          </button>
        </div>

        <button
          type="button"
          onClick={() => void handleCopy(mode === 'standalone' ? 'html' : 'snippet')}
          className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-white/15 bg-[#0D121A] px-3 text-xs font-medium text-zinc-200 hover:border-[#10B981]"
        >
          {copiedState === (mode === 'standalone' ? 'html' : 'snippet') ? (
            <Check className="h-3.5 w-3.5 text-[#34D399]" />
          ) : (
            <Copy className="h-3.5 w-3.5" />
          )}
          {copiedState === (mode === 'standalone' ? 'html' : 'snippet')
            ? 'Copied!'
            : mode === 'standalone'
              ? 'Copy Full HTML'
              : 'Copy Snippet'}
        </button>
      </div>

      {copyError && (
        <p className="rounded-xl border border-amber-500/40 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
          {copyError}
        </p>
      )}

      <div className="overflow-hidden rounded-xl border border-white/10 bg-[#05080C]">
        <div className="flex items-center justify-between border-b border-white/10 bg-[#0B1017] px-3.5 py-2">
          <span className="font-mono text-[11px] text-zinc-400">
            {mode === 'standalone' ? 'index.html' : 'embed-snippet.html'}
          </span>
          <span className="font-mono text-[10px] text-[#34D399]">
            {activeCode.split('\n').length} lines
          </span>
        </div>
        <pre className="max-h-[380px] overflow-auto p-3.5 font-mono text-[11px] leading-relaxed text-zinc-200">
          <code>{activeCode}</code>
        </pre>
      </div>
    </section>
  );
}
