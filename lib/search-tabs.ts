export interface CachedFileInfo {
  id: number;
  name: string;
  size: number;
  short_name: string;
  mimetype: string;
}

export interface CachedTorrentResult {
  name: string;
  size: number;
  hash: string;
  files: CachedFileInfo[];
}

export interface SearchResult {
  infoHash: string;
  name: string;
  sizeBytes: number;
  seeders: number;
  leechers: number;
  numFiles?: number;
  source: string;
  magnet: string;
  added?: number;
  reportsHealth: boolean;
}

export type SearchStatus = "searching" | "results" | "error";
export type CacheStatus = "idle" | "checking" | "cached" | "not-cached";

export interface SearchTabError {
  sourceId: string;
  error: string;
}

export interface SearchTab {
  id: string;
  query: string;
  kind: "search" | "magnet";
  status: SearchStatus;
  results: SearchResult[];
  errors: SearchTabError[];
  completedSources: number;
  totalSources: number;
  cacheStatuses: Record<string, CacheStatus>;
  cacheResults: Record<string, CachedTorrentResult>;
}

export interface SearchTabsState {
  tabs: SearchTab[];
  activeTabId: string | null;
}

/** Create a new tab in its initial searching (or magnet-check) state. */
export function createSearchTab({
  id,
  query,
  totalSources,
  kind = "search",
  initialResults = [],
  initialCacheStatuses = {},
  status = "searching",
}: {
  id: string;
  query: string;
  totalSources: number;
  kind?: "search" | "magnet";
  initialResults?: SearchResult[];
  initialCacheStatuses?: Record<string, CacheStatus>;
  status?: SearchStatus;
}): SearchTab {
  return {
    id,
    query,
    kind,
    status,
    results: initialResults,
    errors: [],
    completedSources: 0,
    totalSources,
    cacheStatuses: initialCacheStatuses,
    cacheResults: {},
  };
}

/** Append a new tab and focus it. */
export function addSearchTab(state: SearchTabsState, tab: SearchTab): SearchTabsState {
  return {
    tabs: [...state.tabs, tab],
    activeTabId: tab.id,
  };
}

/** Update a single tab by id; leaves state unchanged if the tab was closed. */
export function updateSearchTab(
  state: SearchTabsState,
  tabId: string,
  updater: (tab: SearchTab) => SearchTab,
): SearchTabsState {
  let changed = false;
  const nextTabs = state.tabs.map((tab) => {
    if (tab.id !== tabId) return tab;
    changed = true;
    return updater(tab);
  });
  return changed ? { ...state, tabs: nextTabs } : state;
}

/**
 * Merge a single source's results into an existing tab (keeping the highest
 * seeder count per infoHash and sorting descending by seeders) and advance
 * completedSources.
 */
export function applySourceEventToTab(
  tab: SearchTab,
  event: { sourceId: string; results?: SearchResult[]; error?: string | null },
): SearchTab {
  const nextErrors = event.error
    ? [...tab.errors, { sourceId: event.sourceId, error: event.error }]
    : tab.errors;

  let nextResults = tab.results;
  if (!event.error && Array.isArray(event.results) && event.results.length > 0) {
    const byHash = new Map<string, SearchResult>(tab.results.map((r) => [r.infoHash, r]));
    let updated = false;
    for (const item of event.results) {
      const existing = byHash.get(item.infoHash);
      if (!existing || item.seeders > existing.seeders) {
        byHash.set(item.infoHash, item);
        updated = true;
      }
    }
    if (updated) {
      nextResults = Array.from(byHash.values()).sort((a, b) => b.seeders - a.seeders);
    }
  }

  return {
    ...tab,
    results: nextResults,
    errors: nextErrors,
    completedSources: tab.completedSources + 1,
  };
}

/**
 * Close a tab. If it was active, focus the next tab (or the previous one if it
 * was last), or return null when no tabs remain.
 */
export function closeSearchTab(state: SearchTabsState, closingTabId: string): SearchTabsState {
  const index = state.tabs.findIndex((t) => t.id === closingTabId);
  if (index === -1) return state;

  const nextTabs = state.tabs.filter((t) => t.id !== closingTabId);
  let nextActiveTabId = state.activeTabId;

  if (state.activeTabId === closingTabId) {
    nextActiveTabId =
      nextTabs.length === 0 ? null : nextTabs[Math.min(index, nextTabs.length - 1)].id;
  }

  return {
    tabs: nextTabs,
    activeTabId: nextActiveTabId,
  };
}
