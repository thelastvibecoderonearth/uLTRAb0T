import { Fragment, useState } from 'react';
import { Check, Copy } from 'lucide-react';

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const tokenRegex =
    /(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`\n]+`|\[[^\]]+\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()]+))/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyCounter = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(<Fragment key={`t-${keyCounter++}`}>{text.slice(lastIndex, match.index)}</Fragment>);
    }

    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={`b-${keyCounter++}`} className="font-semibold text-white">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={`i-${keyCounter++}`} className="italic text-zinc-100">
          {token.slice(1, -1)}
        </em>
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={`c-${keyCounter++}`}
          className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[11px] text-[#34D399]"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('[') && match[2] && isSafeHttpUrl(match[2])) {
      const labelMatch = token.match(/^\[([^\]]+)\]/);
      const label = labelMatch?.[1] || match[2];
      nodes.push(
        <a
          key={`a-${keyCounter++}`}
          href={match[2]}
          target="_blank"
          rel="noopener noreferrer"
          className="text-[#38BDF8] underline decoration-[#38BDF8]/50 underline-offset-2 hover:text-[#34D399]"
        >
          {label}
        </a>
      );
    } else if (isSafeHttpUrl(token)) {
      nodes.push(
        <a
          key={`u-${keyCounter++}`}
          href={token}
          target="_blank"
          rel="noopener noreferrer"
          className="break-all text-[#38BDF8] underline decoration-[#38BDF8]/50 underline-offset-2 hover:text-[#34D399]"
        >
          {token}
        </a>
      );
    } else {
      nodes.push(<Fragment key={`p-${keyCounter++}`}>{token}</Fragment>);
    }

    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(<Fragment key={`e-${keyCounter++}`}>{text.slice(lastIndex)}</Fragment>);
  }

  return nodes;
}

function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // clipboard unavailable
    }
  }

  return (
    <div className="my-2 overflow-hidden rounded-xl border border-white/10 bg-[#050807]">
      <div className="flex items-center justify-between border-b border-white/10 bg-white/[0.03] px-3 py-1.5 text-[10px]">
        <span className="font-mono uppercase tracking-wider text-zinc-400">{lang || 'code'}</span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1 font-medium text-[#34D399] hover:underline"
        >
          {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-[11px] leading-relaxed text-zinc-200">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export default function MarkdownRenderer({
  content,
  className = '',
}: {
  content: string;
  className?: string;
}) {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;
  let blockKey = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    if (line.trim().startsWith('```')) {
      const lang = line.trim().slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      i += 1;
      blocks.push(<CodeBlock key={`cb-${blockKey++}`} code={codeLines.join('\n')} lang={lang} />);
      continue;
    }

    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^---+$/.test(line.trim())) {
      blocks.push(<hr key={`hr-${blockKey++}`} className="my-2 border-white/10" />);
      i += 1;
      continue;
    }

    // Heading
    const hMatch = line.match(/^(#{1,3})\s+(.+)$/);
    if (hMatch) {
      const level = hMatch[1].length;
      const cls =
        level === 1
          ? 'mt-2 font-display text-sm font-semibold text-white'
          : level === 2
            ? 'mt-1.5 font-display text-[13px] font-semibold text-[#34D399]'
            : 'mt-1 text-xs font-semibold text-white';
      blocks.push(
        <p key={`h-${blockKey++}`} className={cls}>
          {renderInlineMarkdown(hMatch[2])}
        </p>
      );
      i += 1;
      continue;
    }

    // Blockquote
    if (line.trim().startsWith('> ')) {
      blocks.push(
        <blockquote
          key={`bq-${blockKey++}`}
          className="my-1.5 border-l-2 border-[#10B981]/60 pl-3 text-zinc-300"
        >
          {renderInlineMarkdown(line.trim().slice(2))}
        </blockquote>
      );
      i += 1;
      continue;
    }

    // Unordered list
    if (/^[-*•]\s+/.test(line.trim())) {
      const items: string[] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*•]\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ul key={`ul-${blockKey++}`} className="my-1 space-y-1 pl-4 text-zinc-200 list-disc">
          {items.map((item, idx) => (
            <li key={idx}>{renderInlineMarkdown(item)}</li>
          ))}
        </ul>
      );
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(line.trim())) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ol key={`ol-${blockKey++}`} className="my-1 space-y-1 pl-4 text-zinc-200 list-decimal">
          {items.map((item, idx) => (
            <li key={idx}>{renderInlineMarkdown(item)}</li>
          ))}
        </ol>
      );
      continue;
    }

    // Regular paragraph
    blocks.push(
      <p key={`p-${blockKey++}`} className="leading-relaxed">
        {renderInlineMarkdown(line)}
      </p>
    );
    i += 1;
  }

  return <div className={`space-y-1.5 break-words ${className}`}>{blocks}</div>;
}
