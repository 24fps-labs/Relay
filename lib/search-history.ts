export const SEARCH_HISTORY_STORAGE_KEY = "relay-search-history";
export const LIBRARY_SEARCH_HISTORY_STORAGE_KEY = "relay-library-search-history";
export const SEARCH_HISTORY_LIMIT = 20;

/**
 * Coerce an untrusted value (e.g. parsed from localStorage) into a clean
 * history list: trimmed, non-empty strings, de-duplicated case-insensitively
 * (first occurrence wins), capped at `limit` entries.
 */
export function sanitizeSearchHistory(value: unknown, limit = SEARCH_HISTORY_LIMIT): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const history: string[] = [];
  for (const item of value) {
    if (history.length >= limit) break;
    if (typeof item !== "string") continue;
    const query = item.trim();
    if (!query) continue;
    const key = query.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    history.push(query);
  }
  return history;
}

/** Return a new history with `query` moved to (or inserted at) the front. */
export function addSearchHistoryEntry(
  history: string[],
  query: string,
  limit = SEARCH_HISTORY_LIMIT,
): string[] {
  if (!query.trim()) return history;
  return sanitizeSearchHistory([query, ...history], limit);
}

export function readSearchHistory(key = SEARCH_HISTORY_STORAGE_KEY): string[] {
  if (typeof window === "undefined") return [];
  try {
    const stored = localStorage.getItem(key);
    return stored ? sanitizeSearchHistory(JSON.parse(stored)) : [];
  } catch {
    return [];
  }
}

export function writeSearchHistory(history: string[], key = SEARCH_HISTORY_STORAGE_KEY): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(key, JSON.stringify(history));
  } catch {
    // ignore storage errors
  }
}
