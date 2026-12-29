import { useEffect, useState } from 'react';
import { Type } from 'lucide-react';
import {
  readUiTextScale,
  setUiTextScale,
  subscribeUiTextScale,
  TEXT_SCALE_OPTIONS,
  UiTextScale,
} from '../lib/textScale';

export default function TextSizeControl({ compact = false }: { compact?: boolean }) {
  const [scale, setScale] = useState<UiTextScale>(() => readUiTextScale());

  useEffect(() => {
    return subscribeUiTextScale((next) => setScale(next));
  }, []);

  function cycleNext() {
    const idx = TEXT_SCALE_OPTIONS.findIndex((o) => o.key === scale);
    const next = TEXT_SCALE_OPTIONS[(idx + 1) % TEXT_SCALE_OPTIONS.length];
    setUiTextScale(next.key);
  }

  if (compact) {
    const active = TEXT_SCALE_OPTIONS.find((o) => o.key === scale) ?? TEXT_SCALE_OPTIONS[0];
    return (
      <button
        type="button"
        onClick={cycleNext}
        title={`UI Text Size: ${active.label} (tap to adjust)`}
        aria-label={`Adjust UI text size (currently ${active.label})`}
        className="inline-flex h-9 shrink-0 touch-manipulation items-center gap-1 rounded-xl border border-slate-400/20 bg-[#10151D] px-2.5 text-xs font-semibold text-[#E2E8F0] transition-colors hover:border-emerald-500/50 hover:text-[#34D399]"
      >
        <Type className="h-3.5 w-3.5 text-[#34D399]" />
        <span className="font-mono">{active.shortLabel}</span>
      </button>
    );
  }

  return (
    <div
      role="group"
      aria-label="Adjust UI Text Size"
      className="inline-flex shrink-0 items-center gap-0.5 rounded-xl border border-slate-400/20 bg-[#0D121A] p-1"
    >
      <span className="hidden items-center gap-1 px-2 text-xs text-[#94A3B8] sm:inline-flex">
        <Type className="h-3.5 w-3.5 text-[#34D399]" /> Text
      </span>
      {TEXT_SCALE_OPTIONS.map((opt) => {
        const active = opt.key === scale;
        return (
          <button
            key={opt.key}
            type="button"
            onClick={() => setUiTextScale(opt.key)}
            title={`Switch text size to ${opt.label}`}
            className={`touch-manipulation rounded-lg px-2.5 py-1 font-mono text-xs font-semibold transition-colors ${
              active
                ? 'bg-[#10B981] text-[#04120B]'
                : 'text-[#94A3B8] hover:bg-white/[0.05] hover:text-white'
            }`}
          >
            {opt.shortLabel}
          </button>
        );
      })}
    </div>
  );
}
