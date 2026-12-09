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

/** Return a new history without `query` (matched case-insensitively). */
export function removeSearchHistoryEntry(history: string[], query: string): string[] {
  const key = query.trim().toLowerCase();
  return history.filter((entry) => entry.toLowerCase() !== key);
}

/**
 * History entries to suggest for the current input: everything when the
 * input is empty, otherwise entries containing the query (case-insensitive).
 */
export function filterSearchHistory(history: string[], query: string): string[] {
  const key = query.trim().toLowerCase();
  if (!key) return history;
  return history.filter((entry) => entry.toLowerCase().includes(key));
}

/**
 * Next highlighted suggestion index for ArrowDown (+1) / ArrowUp (-1).
 * -1 means "nothing highlighted" (the input itself); moving past either end
 * returns there, like YouTube's search box.
 */
export function moveSearchHistoryHighlight(current: number, count: number, direction: 1 | -1): number {
  if (count <= 0) return -1;
  const from = current >= 0 && current < count ? current : -1;
  if (direction === 1) return from >= count - 1 ? -1 : from + 1;
  return from === -1 ? count - 1 : from - 1;
}
