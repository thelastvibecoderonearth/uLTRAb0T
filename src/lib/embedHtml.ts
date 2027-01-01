export const DEFAULT_RAILWAY_URL = 'https://ultrab0t-production.up.railway.app/';

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function normalizeEmbedUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_RAILWAY_URL;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

export function buildStandaloneIframeHtml(opts: {
  targetUrl: string;
  pageTitle: string;
  description: string;
  includeLoadingOverlay: boolean;
  allowClipboardAndMedia: boolean;
}): string {
  const safeUrl = normalizeEmbedUrl(opts.targetUrl);
  const safeTitle = escapeHtmlAttr(opts.pageTitle.trim() || 'Ultimate Bot — WhatsApp Command Centre');
  const safeDesc = escapeHtmlAttr(
    opts.description.trim() || 'Your personal WhatsApp AI command centre. Powered by Ultimate Tech.'
  );
  const allowAttr = opts.allowClipboardAndMedia
    ? 'clipboard-read; clipboard-write; microphone; camera; fullscreen; autoplay'
    : 'clipboard-read; clipboard-write; fullscreen';

  const loaderMarkup = opts.includeLoadingOverlay
    ? `
    <div id="ub-loader" class="ub-loader" aria-live="polite">
      <div class="ub-card">
        <div class="ub-spinner" aria-hidden="true"></div>
        <h1>Loading Ultimate Bot…</h1>
        <p>Connecting to your live command centre.</p>
        <a id="ub-direct-link" class="ub-btn" href="${escapeHtmlAttr(safeUrl)}" target="_blank" rel="noopener noreferrer">
          Open Directly ↗
        </a>
      </div>
    </div>`
    : '';

  const loaderStyles = opts.includeLoadingOverlay
    ? `
      .ub-loader {
        position: fixed;
        inset: 0;
        z-index: 20;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 20px;
        background: #080b10;
        transition: opacity 0.25s ease, visibility 0.25s ease;
      }
      .ub-loader.is-hidden {
        opacity: 0;
        visibility: hidden;
        pointer-events: none;
      }
      .ub-card {
        width: 100%;
        max-width: 360px;
        border: 1px solid rgba(16, 185, 129, 0.28);
        background: #0d121a;
        border-radius: 16px;
        padding: 24px;
        text-align: center;
        box-shadow: 0 20px 60px rgba(0, 0, 0, 0.45);
      }
      .ub-spinner {
        width: 36px;
        height: 36px;
        margin: 0 auto 14px;
        border-radius: 999px;
        border: 3px solid rgba(16, 185, 129, 0.2);
        border-top-color: #10b981;
        animation: ub-spin 0.8s linear infinite;
      }
      .ub-card h1 {
        margin: 0 0 6px;
        font-size: 16px;
        font-weight: 600;
        color: #f1f5f9;
      }
      .ub-card p {
        margin: 0 0 16px;
        font-size: 13px;
        color: #94a3b8;
      }
      .ub-btn {
        display: inline-block;
        padding: 9px 14px;
        border-radius: 10px;
        background: rgba(16, 185, 129, 0.14);
        border: 1px solid rgba(16, 185, 129, 0.4);
        color: #34d399;
        font-size: 12px;
        font-weight: 600;
        text-decoration: none;
      }
      @keyframes ub-spin {
        to { transform: rotate(360deg); }
      }`
    : '';

  const loaderScript = opts.includeLoadingOverlay
    ? `
      var loader = document.getElementById("ub-loader");
      var directLink = document.getElementById("ub-direct-link");
      if (directLink) directLink.href = BOT_APP_URL;
      frame.addEventListener("load", function () {
        if (loader) loader.classList.add("is-hidden");
      });
      setTimeout(function () {
        if (loader) loader.classList.add("is-hidden");
      }, 6000);`
    : '';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <title>${safeTitle}</title>
    <meta name="description" content="${safeDesc}" />
    <meta property="og:title" content="${safeTitle}" />
    <meta property="og:description" content="${safeDesc}" />
    <meta name="theme-color" content="#080b10" />
    <style>
      html, body {
        margin: 0;
        padding: 0;
        width: 100%;
        height: 100%;
        overflow: hidden;
        background: #080b10;
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      .ub-frame {
        position: fixed;
        inset: 0;
        width: 100vw;
        height: 100vh;
        height: 100dvh;
        border: 0;
        background: #080b10;
      }${loaderStyles}
    </style>
  </head>
  <body>${loaderMarkup}
    <iframe
      id="ub-app-frame"
      class="ub-frame"
      title="${safeTitle}"
      allow="${allowAttr}"
      referrerpolicy="strict-origin-when-cross-origin"
      loading="eager"
      allowfullscreen
    ></iframe>
    <script>
      // Change ONLY this single line if your Railway domain ever changes:
      var BOT_APP_URL = ${JSON.stringify(safeUrl)};
      var frame = document.getElementById("ub-app-frame");
      frame.src = BOT_APP_URL;${loaderScript}
    </script>
  </body>
</html>`;
}

export function buildInlineIframeSnippet(opts: {
  targetUrl: string;
  pageTitle: string;
  allowClipboardAndMedia: boolean;
}): string {
  const safeUrl = normalizeEmbedUrl(opts.targetUrl);
  const safeTitle = escapeHtmlAttr(opts.pageTitle.trim() || 'Ultimate Bot — WhatsApp Command Centre');
  const allowAttr = opts.allowClipboardAndMedia
    ? 'clipboard-read; clipboard-write; microphone; camera; fullscreen; autoplay'
    : 'clipboard-read; clipboard-write; fullscreen';

  return `<iframe
  src="${escapeHtmlAttr(safeUrl)}"
  title="${safeTitle}"
  style="width:100%;height:100dvh;min-height:680px;border:0;border-radius:12px;background:#080b10;"
  allow="${allowAttr}"
  referrerpolicy="strict-origin-when-cross-origin"
  allowfullscreen
></iframe>`;
}
