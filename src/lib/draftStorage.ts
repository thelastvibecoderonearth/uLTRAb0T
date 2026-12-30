export interface StoredDraft<T> {
  data: T;
  updatedAt: number;
}

export function readLocalDraft<T>(key: string): StoredDraft<T> | null {
  try {
    if (typeof window === 'undefined') return null;
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredDraft<T> | T;
    if (parsed && typeof parsed === 'object' && 'data' in parsed && 'updatedAt' in parsed) {
      return parsed as StoredDraft<T>;
    }
    return { data: parsed as T, updatedAt: Date.now() };
  } catch {
    return null;
  }
}

export function writeLocalDraft<T>(key: string, data: T | null, wrap = true): void {
  try {
    if (typeof window === 'undefined') return;
    if (data === null || data === undefined) {
      window.localStorage.removeItem(key);
      return;
    }
    const payload = wrap ? { data, updatedAt: Date.now() } : { data, updatedAt: Date.now() };
    window.localStorage.setItem(key, JSON.stringify(payload));
  } catch {
    // ignore storage errors
  }
}
