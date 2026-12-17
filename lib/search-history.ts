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

export interface SearchHistoryNavigation {
  filterQuery: string;
  previewQuery: string | null;
  index: number;
}

export const INITIAL_SEARCH_HISTORY_NAVIGATION: SearchHistoryNavigation = {
  filterQuery: "",
  previewQuery: null,
  index: -1,
};

/** Resolve active filter query and highlight index for the current input value. */
export function resolveSearchHistoryNavigation(
  navigation: SearchHistoryNavigation,
  query: string,
): { isActive: boolean; filterQuery: string; highlightedIndex: number } {
  const isActive =
    navigation.previewQuery !== null
      ? navigation.previewQuery === query
      : navigation.filterQuery === query;
  return {
    isActive,
    filterQuery: isActive ? navigation.filterQuery : query,
    highlightedIndex: isActive ? navigation.index : -1,
  };
}

/** Advance arrow-key navigation and return the next navigation state and input text. */
export function stepSearchHistoryNavigation(
  navigation: SearchHistoryNavigation,
  query: string,
  suggestions: string[],
  direction: 1 | -1,
): { navigation: SearchHistoryNavigation; nextQuery: string } {
  const { filterQuery, highlightedIndex } = resolveSearchHistoryNavigation(navigation, query);
  const nextIndex = moveSearchHistoryHighlight(highlightedIndex, suggestions.length, direction);
  if (nextIndex >= 0) {
    const nextQuery = suggestions[nextIndex];
    return {
      navigation: { filterQuery, previewQuery: nextQuery, index: nextIndex },
      nextQuery,
    };
  }
  return {
    navigation: { filterQuery, previewQuery: null, index: -1 },
    nextQuery: filterQuery,
  };
}

/** Restore the original typed query when cancelling an active preview. */
export function cancelSearchHistoryPreview(
  navigation: SearchHistoryNavigation,
  query: string,
): { navigation: SearchHistoryNavigation; nextQuery: string; wasPreview: boolean } {
  const { isActive, filterQuery } = resolveSearchHistoryNavigation(navigation, query);
  if (isActive && navigation.previewQuery !== null) {
    return {
      navigation: { filterQuery, previewQuery: null, index: -1 },
      nextQuery: filterQuery,
      wasPreview: true,
    };
  }
  return {
    navigation,
    nextQuery: query,
    wasPreview: false,
  };
}

/** Update navigation state after removing an entry, restoring typed text if it was previewed. */
export function reconcileSearchHistoryRemoval(
  navigation: SearchHistoryNavigation,
  query: string,
  nextHistory: string[],
  removedQuery: string,
): { navigation: SearchHistoryNavigation; nextQuery: string } {
  const { isActive, filterQuery } = resolveSearchHistoryNavigation(navigation, query);
  if (!isActive || navigation.previewQuery === null) {
    return {
      navigation: { filterQuery: query, previewQuery: null, index: -1 },
      nextQuery: query,
    };
  }
  const removedKey = removedQuery.trim().toLowerCase();
  if (navigation.previewQuery.trim().toLowerCase() === removedKey) {
    return {
      navigation: { filterQuery, previewQuery: null, index: -1 },
      nextQuery: filterQuery,
    };
  }
  const nextSuggestions = filterSearchHistory(nextHistory, filterQuery);
  const nextIndex = nextSuggestions.indexOf(navigation.previewQuery);
  if (nextIndex >= 0) {
    return {
      navigation: { filterQuery, previewQuery: navigation.previewQuery, index: nextIndex },
      nextQuery: query,
    };
  }
  return {
    navigation: { filterQuery, previewQuery: null, index: -1 },
    nextQuery: filterQuery,
  };
}
