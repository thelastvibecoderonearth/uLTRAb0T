export type UiTextScale = 'sm' | 'md' | 'lg';

export const TEXT_SCALE_OPTIONS: Array<{
  key: UiTextScale;
  label: string;
  shortLabel: string;
  px: string;
}> = [
  { key: 'md', label: 'Default', shortLabel: 'A', px: '16px' },
  { key: 'lg', label: 'Large', shortLabel: 'A+', px: '17.5px' },
  { key: 'sm', label: 'Compact', shortLabel: 'A-', px: '14.5px' },
];

const SCALE_KEY = 'ub_text_scale';
const listeners = new Set<(scale: UiTextScale) => void>();

export function readUiTextScale(): UiTextScale {
  try {
    if (typeof window === 'undefined') return 'md';
    const v = window.localStorage.getItem(SCALE_KEY);
    if (v === 'sm' || v === 'md' || v === 'lg') return v;
  } catch {
    // ignore
  }
  return 'md';
}

function applyScaleToDom(scale: UiTextScale) {
  if (typeof document === 'undefined') return;
  const opt = TEXT_SCALE_OPTIONS.find((o) => o.key === scale) ?? TEXT_SCALE_OPTIONS[0];
  document.documentElement.style.fontSize = opt.px;
}

export function setUiTextScale(scale: UiTextScale): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(SCALE_KEY, scale);
    }
  } catch {
    // ignore
  }
  applyScaleToDom(scale);
  for (const fn of listeners) fn(scale);
}

export function subscribeUiTextScale(cb: (scale: UiTextScale) => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function initUiTextScale(): void {
  applyScaleToDom(readUiTextScale());
}
