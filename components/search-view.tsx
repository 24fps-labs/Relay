"use client";

import { useState, useMemo, useEffect, useRef } from "react";
import {
  Search,
  HardDrive,
  Loader2,
  X,
  XCircle,
  CheckCircle2,
  Plus,
  Filter,
  ListOrdered,
  AlertTriangle,
  RotateCcw,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuCheckboxItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { AccountSelectDialog } from "@/components/account-select-dialog";
import { QueueHub } from "@/components/queue-hub";
import { useFileStore } from "@/lib/store";
import { useAddQueueStore } from "@/lib/queue-store";
import { parseInput } from "@/tor_sources/magnet";
import { cn, formatBytes } from "@/lib/utils";
import { SEARCH_HISTORY_STORAGE_KEY } from "@/lib/search-history";
import { SearchHistoryDropdown, useSearchHistoryDropdown } from "@/components/search-history-dropdown";
import {
  addSearchTab,
  applySourceEventToTab,
  closeSearchTab,
  createSearchTab,
  updateSearchTab,
  type CachedFileInfo,
  type SearchResult,
  type SearchTab,
  type SearchTabsState,
} from "@/lib/search-tabs";
import { toast } from "sonner";

// --- Helpers ---

function isMagnetInput(value: string): boolean {
  const s = value.trim();
  if (/^magnet:\?/i.test(s)) return true;
  if (/^[a-f0-9]{40}$/i.test(s)) return true;
  if (/^[a-z2-7]{32}$/i.test(s)) return true;
  return false;
}

// --- Component ---

interface SearchViewProps {
  accounts: any[];
  hasAccounts: boolean;
  availableSources?: { id: string; label: string }[];
}

export function SearchView({ accounts, hasAccounts, availableSources = [] }: SearchViewProps) {
  const { activeAccountId } = useFileStore();
  const { getHashStatus, getAccountStatuses } = useAddQueueStore();

  // Search & tabbed parallel search state
  const [query, setQuery] = useState("");
  const [tabState, setTabState] = useState<SearchTabsState>({ tabs: [], activeTabId: null });
  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const tablistRef = useRef<HTMLDivElement | null>(null);
  const tabSeqRef = useRef(0);

  const nextTabId = () => `tab-${Date.now()}-${++tabSeqRef.current}`;

  const activeTab = useMemo(() => {
    if (tabState.tabs.length === 0) return null;
    return tabState.tabs.find((t) => t.id === tabState.activeTabId) ?? tabState.tabs[tabState.tabs.length - 1];
  }, [tabState]);

  useEffect(() => {
    tablistRef.current
      ?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [tabState.activeTabId, tabState.tabs.length]);

  useEffect(() => {
    const controllers = abortControllersRef.current;
    return () => {
      for (const controller of controllers.values()) {
        controller.abort();
      }
      controllers.clear();
    };
  }, []);

  // Recent searches, shown in a dropdown under the search bar.
  const historyDropdown = useSearchHistoryDropdown({
    storageKey: SEARCH_HISTORY_STORAGE_KEY,
    query,
    onSelect: (q) => {
      setQuery(q);
      handleSearch(q);
    },
  });

  const selectTab = (tabId: string) => {
    setTabState((prev) => (prev.activeTabId === tabId ? prev : { ...prev, activeTabId: tabId }));
  };

  const closeTab = (tabId: string) => {
    const controller = abortControllersRef.current.get(tabId);
    if (controller) {
      controller.abort();
      abortControllersRef.current.delete(tabId);
    }
    setTabState((prev) => closeSearchTab(prev, tabId));
  };

  const handleCancelSearch = async (tabId: string) => {
    const controller = abortControllersRef.current.get(tabId);
    if (controller) {
      controller.abort();
      abortControllersRef.current.delete(tabId);
    }
    setTabState((prev) =>
      updateSearchTab(prev, tabId, (tab) => ({ ...tab, status: "results" }))
    );
    try {
      await fetch("/api/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "search", searchId: tabId }),
      });
    } catch {
      // ignore
    }
  };

  // Source selection
  const [enabledSources, setEnabledSources] = useState<string[]>([]);
  const [sourcesLoaded, setSourcesLoaded] = useState(false);

  useEffect(() => {
    try {
      const saved = localStorage.getItem("enabledSearchSources");
      if (saved) {
        setEnabledSources(JSON.parse(saved));
      } else if (availableSources.length > 0) {
        setEnabledSources(availableSources.map((s) => s.id));
      }
    } catch {
      if (availableSources.length > 0) {
        setEnabledSources(availableSources.map((s) => s.id));
      }
    }
    setSourcesLoaded(true);
  }, [availableSources]);

  const toggleSource = (id: string) => {
    setEnabledSources((prev) => {
      const next = prev.includes(id) ? prev.filter((s) => s !== id) : [...prev, id];
      localStorage.setItem("enabledSearchSources", JSON.stringify(next));
      return next;
    });
  };

  const selectAllSources = () => {
    const all = availableSources.map((s) => s.id);
    setEnabledSources(all);
    localStorage.setItem("enabledSearchSources", JSON.stringify(all));
  };

  const clearAllSources = () => {
    setEnabledSources([]);
    localStorage.setItem("enabledSearchSources", JSON.stringify([]));
  };

  // Magnet detection
  const isMagnet = useMemo(() => isMagnetInput(query), [query]);

  // Account dialog state
  const [accountDialogOpen, setAccountDialogOpen] = useState(false);
  const [pendingMagnet, setPendingMagnet] = useState<{
    hash: string;
    magnet: string;
    name: string;
    sizeBytes: number;
    cachedFiles: CachedFileInfo[];
  } | null>(null);

  // --- Handlers ---

  const handleSearch = async (q: string = query) => {
    const searchQuery = q.trim();
    if (!searchQuery || isMagnetInput(searchQuery)) return;
    historyDropdown.record(searchQuery);
    historyDropdown.close();

    const tabId = nextTabId();
    const total = sourcesLoaded && enabledSources.length > 0 ? enabledSources.length : availableSources.length;
    const newTab = createSearchTab({ id: tabId, query: searchQuery, totalSources: total });

    const controller = new AbortController();
    abortControllersRef.current.set(tabId, controller);
    setTabState((prev) => addSearchTab(prev, newTab));

    try {
      let url = `/api/search?q=${encodeURIComponent(searchQuery)}&searchId=${encodeURIComponent(tabId)}`;
      if (sourcesLoaded) {
        url += `&sources=${enabledSources.join(",")}`;
      }

      const res = await fetch(url, { signal: controller.signal });
      if (res.status === 401) { window.location.href = "/login"; return; }
      if (!res.ok) throw new Error("Search failed");
      if (!res.body) throw new Error("No response body");

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n\n");
        buffer = lines.pop() || "";

        for (const block of lines) {
          if (!block.trim()) continue;

          const eventMatch = block.match(/event: (.*)\n/);
          const dataMatch = block.match(/data: (.*)/);

          if (eventMatch && dataMatch) {
            const eventType = eventMatch[1].trim();
            const dataStr = dataMatch[1].trim();
            const data = JSON.parse(dataStr);

            if (eventType === "source") {
              setTabState((prev) =>
                updateSearchTab(prev, tabId, (tab) => applySourceEventToTab(tab, data))
              );
            }
          }
        }
      }

      setTabState((prev) =>
        updateSearchTab(prev, tabId, (tab) => ({ ...tab, status: "results" }))
      );
    } catch (error: any) {
      if (error.name === "AbortError") {
        return;
      }
      toast.error(error instanceof Error ? error.message : "Search failed");
      setTabState((prev) =>
        updateSearchTab(prev, tabId, (tab) => ({ ...tab, status: "error" }))
      );
    } finally {
      if (abortControllersRef.current.get(tabId) === controller) {
        abortControllersRef.current.delete(tabId);
      }
    }
  };

  const handleCheckMagnet = async () => {
    if (!isMagnet) return;
    historyDropdown.close();
    const parsed = parseInput(query.trim());
    if (!parsed) { toast.error("Invalid magnet link or hash"); return; }

    const { infoHash, magnet } = parsed;
    const tabId = nextTabId();
    const newTab = createSearchTab({
      id: tabId,
      query: parsed.name || infoHash,
      kind: "magnet",
      totalSources: 0,
      status: "results",
      initialResults: [{
        infoHash,
        name: parsed.name,
        sizeBytes: 0,
        seeders: 0,
        leechers: 0,
        source: "manual",
        magnet,
        reportsHealth: false,
      }],
      initialCacheStatuses: { [infoHash]: "checking" },
    });
    setTabState((prev) => addSearchTab(prev, newTab));

    try {
      const params = new URLSearchParams({ hash: infoHash });
      const res = await fetch(`/api/torrent/check-cache?${params}`);
      if (res.status === 401) { window.location.href = "/login"; return; }

      const data = await res.json();
      const cached = data.data?.[infoHash] || null;

      setTabState((prev) =>
        updateSearchTab(prev, tabId, (tab) => ({
          ...tab,
          cacheStatuses: { ...tab.cacheStatuses, [infoHash]: cached ? "cached" : "not-cached" },
          cacheResults: cached ? { ...tab.cacheResults, [infoHash]: cached } : tab.cacheResults,
        }))
      );
    } catch {
      setTabState((prev) =>
        updateSearchTab(prev, tabId, (tab) => ({
          ...tab,
          cacheStatuses: { ...tab.cacheStatuses, [infoHash]: "not-cached" },
        }))
      );
      toast.error("Failed to check cache");
    }
  };

  const handleCheckCache = async (tabId: string, result: SearchResult) => {
    const hash = result.infoHash;
    setTabState((prev) =>
      updateSearchTab(prev, tabId, (tab) => ({
        ...tab,
        cacheStatuses: { ...tab.cacheStatuses, [hash]: "checking" },
      }))
    );

    try {
      const params = new URLSearchParams({ hash });
      const res = await fetch(`/api/torrent/check-cache?${params}`);
      if (res.status === 401) { window.location.href = "/login"; return; }

      const data = await res.json();
      const cached = data.data?.[hash] || null;

      setTabState((prev) =>
        updateSearchTab(prev, tabId, (tab) => ({
          ...tab,
          cacheStatuses: { ...tab.cacheStatuses, [hash]: cached ? "cached" : "not-cached" },
          cacheResults: cached ? { ...tab.cacheResults, [hash]: cached } : tab.cacheResults,
        }))
      );
    } catch {
      setTabState((prev) =>
        updateSearchTab(prev, tabId, (tab) => ({
          ...tab,
          cacheStatuses: { ...tab.cacheStatuses, [hash]: "not-cached" },
        }))
      );
    }
  };

  const handleAddClick = (tab: SearchTab, result: SearchResult) => {
    const cached = tab.cacheResults[result.infoHash];
    if (!cached) return;

    setPendingMagnet({
      hash: result.infoHash,
      magnet: result.magnet,
      name: result.name,
      sizeBytes: result.sizeBytes,
      cachedFiles: cached.files,
    });
    setAccountDialogOpen(true);
  };

  const handleAccountConfirm = async (selectedAccountIds: number[]) => {
    if (!pendingMagnet || selectedAccountIds.length === 0) return;

    const torrentName = pendingMagnet.name || pendingMagnet.hash;

    // Build account email map for display in the queue hub
    const accountEmails: Record<number, string> = {};
    for (const id of selectedAccountIds) {
      const acc = accounts.find((a: any) => a.id === id);
      if (acc) accountEmails[id] = acc.torbox_email;
    }

    const enqueued = useAddQueueStore.getState().enqueue({
      torrentName,
      torrentHash: pendingMagnet.hash,
      sizeBytes: pendingMagnet.sizeBytes,
      magnet: pendingMagnet.magnet,
      cachedFiles: pendingMagnet.cachedFiles,
      accountIds: selectedAccountIds,
      accountEmails,
    });

    if (!enqueued) {
      toast.error("Queue is full (max 10 items). Wait for items to complete.");
      return;
    }

    setAccountDialogOpen(false);
    setPendingMagnet(null);
  };

  const renderResultRow = (tab: SearchTab, result: SearchResult) => {
    const status = tab.cacheStatuses[result.infoHash] ?? "idle";

    return (
      <div
        key={result.infoHash}
        className="flex items-center gap-4 p-4 border-b border-border/30"
      >
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold whitespace-normal break-words leading-snug">
            {result.name}
          </p>
          <div className="flex items-center flex-wrap gap-x-3 gap-y-1 mt-2 text-xs text-muted-foreground">
            <span>{result.source}</span>
            {result.sizeBytes > 0 && (
              <span>{formatBytes(result.sizeBytes)}</span>
            )}
          </div>
        </div>
        <div className="shrink-0">
          {status === "idle" && (
            <Button variant="outline" size="sm" onClick={() => handleCheckCache(tab.id, result)}>
              Check Cache
            </Button>
          )}
          {status === "checking" && (
            <Loader2 size={16} className="animate-spin text-muted-foreground" />
          )}
          {status === "not-cached" && (
            <span className="flex items-center gap-1 text-xs text-red-400">
              <XCircle size={14} /> Not cached
            </span>
          )}
          {status === "cached" && (() => {
            const hashStatus = getHashStatus(result.infoHash);
            if (hashStatus === "queued") {
              return (
                <span className="flex items-center gap-1.5 text-xs font-medium text-primary bg-primary/10 px-2.5 py-1 rounded-full border border-primary/20">
                  <ListOrdered size={13} /> Queued
                </span>
              );
            }
            if (hashStatus === "in-progress") {
              return (
                <span className="flex items-center gap-1.5 text-xs font-medium text-primary bg-primary/10 px-2.5 py-1 rounded-full border border-primary/20">
                  <Loader2 size={13} className="animate-spin" /> Adding...
                </span>
              );
            }
            if (hashStatus === "action-needed") {
              return (
                <div className="flex items-center gap-1.5">
                  <span className="flex items-center gap-1.5 text-xs font-medium text-amber-400 bg-amber-500/10 px-2.5 py-1 rounded-full border border-amber-500/20">
                    <AlertTriangle size={13} /> Action Needed
                  </span>
                </div>
              );
            }
            if (hashStatus === "completed") {
              return (
                <div className="flex items-center gap-1.5">
                  <span className="flex items-center gap-1 text-xs font-medium text-emerald-400 bg-emerald-500/10 px-2.5 py-1 rounded-full border border-emerald-500/20">
                    <CheckCircle2 size={13} /> Added
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => handleAddClick(tab, result)}
                    className="h-7 px-2.5 text-xs gap-1 hover:bg-muted/40"
                    title="Add to another account"
                  >
                    <Plus size={12} /> Add
                  </Button>
                </div>
              );
            }
            if (hashStatus === "partial") {
              return (
                <div className="flex items-center gap-1.5">
                  <span className="flex items-center gap-1 text-xs font-medium text-amber-400 bg-amber-500/10 px-2.5 py-1 rounded-full border border-amber-500/20">
                    <AlertTriangle size={13} /> Partial
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => handleAddClick(tab, result)}
                    className="h-7 px-2.5 text-xs gap-1 hover:bg-muted/40"
                    title="Add to another account"
                  >
                    <Plus size={12} /> Add
                  </Button>
                </div>
              );
            }
            if (hashStatus === "failed") {
              return (
                <div className="flex items-center gap-1.5">
                  <span className="flex items-center gap-1 text-xs font-medium text-red-400 bg-red-500/10 px-2 py-0.5 rounded-full border border-red-500/20">
                    <XCircle size={13} /> Failed
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => handleAddClick(tab, result)}
                    className="h-7 px-2.5 text-xs gap-1 border-red-500/30 text-red-400 hover:bg-red-500/10"
                    title="Retry or add to another account"
                  >
                    <RotateCcw size={12} /> Retry / Add
                  </Button>
                </div>
              );
            }
            return (
              <Button size="sm" onClick={() => handleAddClick(tab, result)} className="gap-1">
                <Plus size={13} /> Add
              </Button>
            );
          })()}
        </div>
      </div>
    );
  };

  return (
    <div className="flex flex-col h-full">
      {/* Search bar */}
      <div className="px-6 pt-6 pb-2">
        <div className="relative max-w-2xl mx-auto flex items-center gap-2">
          <div className="relative flex-1">
            {isMagnet ? (
              <HardDrive size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            ) : (
              <Search size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            )}
            <input
              {...historyDropdown.inputProps}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                if (!historyDropdown.isOpen) historyDropdown.open();
              }}
              onFocus={historyDropdown.open}
              onClick={() => {
                if (!historyDropdown.isOpen) historyDropdown.open();
              }}
              onBlur={historyDropdown.close}
              onKeyDown={(e) => {
                if (historyDropdown.handleKeyDown(e)) return;
                if (e.key === "Enter") {
                  isMagnet ? handleCheckMagnet() : handleSearch();
                }
              }}
              placeholder={isMagnet ? "Magnet link detected — click Check Cache" : "Search torrents or paste a magnet link..."}
              className="w-full pl-10 pr-32 py-3 rounded-xl bg-muted/30 border border-border/50 text-sm placeholder:text-muted-foreground/50 focus:outline-none focus:ring-2 focus:ring-primary/40 focus:border-primary/40 transition-all"
              autoFocus
            />
            <Button
              onClick={isMagnet ? handleCheckMagnet : () => handleSearch()}
              disabled={!query.trim()}
              className="absolute right-2 top-1/2 -translate-y-1/2 gap-1.5"
              size="sm"
            >
              {isMagnet ? (
                <><HardDrive size={16} /> Check Cache</>
              ) : (
                <><Search size={16} /> Search</>
              )}
            </Button>
            <SearchHistoryDropdown dropdown={historyDropdown} />
          </div>
          {availableSources.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="icon" className="shrink-0 h-[46px] w-[46px] rounded-xl border-border/50 bg-muted/30 hover:bg-muted/50">
                  <Filter size={18} className="text-muted-foreground" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56 max-h-[60vh] overflow-y-auto">
                <div className="flex items-center justify-between px-2.5 py-1.5 text-xs border-b border-border/50 mb-1">
                  <span className="font-semibold text-foreground">Sources</span>
                  <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.preventDefault();
                        selectAllSources();
                      }}
                      className="hover:text-primary transition-colors cursor-pointer"
                    >
                      All
                    </button>
                    <span>•</span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.preventDefault();
                        clearAllSources();
                      }}
                      className="hover:text-primary transition-colors cursor-pointer"
                    >
                      None
                    </button>
                  </div>
                </div>
                {availableSources.map((source) => (
                  <DropdownMenuCheckboxItem
                    key={source.id}
                    checked={enabledSources.includes(source.id)}
                    onCheckedChange={() => toggleSource(source.id)}
                  >
                    {source.label}
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>

        {/* Parallel search tabs */}
        {tabState.tabs.length > 0 && (
          <div className="max-w-2xl mx-auto mt-3">
            <div
              ref={tablistRef}
              role="tablist"
              aria-label="Search tabs"
              className="flex items-center gap-1.5 overflow-x-auto pb-1"
            >
              {tabState.tabs.map((tab) => {
                const isActive = tab.id === activeTab?.id;
                return (
                  <div
                    key={tab.id}
                    role="tab"
                    tabIndex={0}
                    aria-selected={isActive}
                    title={tab.query}
                    onClick={() => selectTab(tab.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        selectTab(tab.id);
                      }
                    }}
                    onMouseDown={(e) => {
                      if (e.button === 1) {
                        e.preventDefault();
                      }
                    }}
                    onAuxClick={(e) => {
                      if (e.button === 1) {
                        e.preventDefault();
                        closeTab(tab.id);
                      }
                    }}
                    className={cn(
                      "group flex items-center gap-1.5 h-8 min-w-[96px] max-w-[190px] shrink-0 rounded-lg border px-2.5 text-xs font-medium transition-colors select-none cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
                      isActive
                        ? "bg-muted/80 border-primary/40 text-foreground"
                        : "bg-muted/25 border-border/40 text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                    )}
                  >
                    {tab.status === "searching" && (
                      <Loader2 size={12} className="animate-spin text-primary shrink-0" />
                    )}
                    {tab.status === "error" && (
                      <XCircle size={12} className="text-red-400 shrink-0" />
                    )}
                    <span className="min-w-0 flex-1 overflow-hidden whitespace-nowrap [mask-image:linear-gradient(to_right,black_calc(100%-16px),transparent)]">
                      {tab.query}
                    </span>
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-label={`Close ${tab.query} tab`}
                      title="Close tab"
                      onMouseDown={(e) => e.stopPropagation()}
                      onAuxClick={(e) => {
                        if (e.button === 1) {
                          e.stopPropagation();
                          e.preventDefault();
                          closeTab(tab.id);
                        }
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        closeTab(tab.id);
                      }}
                      className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-background/70 hover:text-foreground transition-colors cursor-pointer"
                    >
                      <X size={13} />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Partial source failure warnings */}
      {activeTab && activeTab.errors.length > 0 && activeTab.status === "results" && (
        <div className="px-6 pb-2">
          <div className="max-w-2xl mx-auto">
            <p className="text-xs text-amber-500/80">
              {activeTab.errors.length} source{activeTab.errors.length > 1 ? "s" : ""} failed:{" "}
              {activeTab.errors.map((e) => e.sourceId).join(", ")}
            </p>
          </div>
        </div>
      )}

      {/* Idle state */}
      {!activeTab && (
        <div className="flex-1 flex items-center justify-center">
          <div className="text-center text-muted-foreground">
            <Search size={48} className="mx-auto mb-4 opacity-20" />
            <p className="text-sm">Search across 10 torrent sources</p>
            <p className="text-xs mt-1">or paste a magnet link to check its cache status</p>
          </div>
        </div>
      )}

      {/* Loading & Streaming state */}
      {activeTab && activeTab.status === "searching" && (
        <div className="flex-1 overflow-y-auto px-6 py-4 flex flex-col">
          <div className="max-w-3xl mx-auto w-full flex items-center justify-between gap-3 bg-muted/30 border border-border/50 rounded-2xl p-4 mb-4">
            <div className="flex items-center gap-3 min-w-0">
              <Loader2 size={20} className="animate-spin text-primary shrink-0" />
              <div className="min-w-0">
                <p className="text-sm font-medium truncate">
                  Searching sources for &ldquo;{activeTab.query}&rdquo;...
                </p>
                <p className="text-xs text-muted-foreground">
                  {activeTab.completedSources} / {activeTab.totalSources} completed
                </p>
              </div>
            </div>
            <Button variant="outline" size="sm" onClick={() => handleCancelSearch(activeTab.id)} className="shrink-0 gap-1.5 border-red-500/20 text-red-500 hover:bg-red-500/10">
              <XCircle size={14} /> Cancel
            </Button>
          </div>

          {/* Show partial results while searching */}
          {activeTab.results.length > 0 && (
            <div className="max-w-3xl mx-auto space-y-4 w-full">
              <div className="text-sm font-medium text-muted-foreground mb-4">
                Found {activeTab.results.length} result{activeTab.results.length !== 1 ? "s" : ""} so far...
              </div>
              {activeTab.results.map((result) => renderResultRow(activeTab, result))}
            </div>
          )}
        </div>
      )}

      {/* Results list */}
      {activeTab && activeTab.status === "results" && (
        <div className="flex-1 overflow-y-auto px-6 py-4">
          {activeTab.results.length === 0 ? (
            <div className="flex items-center justify-center h-full">
              <div className="text-center text-muted-foreground">
                <XCircle size={48} className="mx-auto mb-4 opacity-20" />
                <p className="text-sm">
                  No results found for &ldquo;{activeTab.query}&rdquo;
                </p>
                <p className="text-xs mt-1">Try different search terms</p>
              </div>
            </div>
          ) : (
            <div className="max-w-3xl mx-auto">
              <div className="flex items-center justify-between gap-3 mb-4 pb-2 border-b border-border/30">
                <p className="text-sm font-medium text-foreground truncate">
                  Results for <span className="text-primary">&ldquo;{activeTab.query}&rdquo;</span>
                </p>
                <span className="text-xs text-muted-foreground shrink-0">
                  Found {activeTab.results.length} result{activeTab.results.length !== 1 ? "s" : ""}
                </span>
              </div>
              {activeTab.results.map((result) => renderResultRow(activeTab, result))}
            </div>
          )}
        </div>
      )}

      {/* Error state */}
      {activeTab && activeTab.status === "error" && (
        <div className="flex-1 flex items-center justify-center">
          <div className="text-center text-muted-foreground">
            <XCircle size={48} className="mx-auto mb-4 opacity-20 text-red-400" />
            <p className="text-sm">
              Search failed for &ldquo;{activeTab.query}&rdquo;
            </p>
            <p className="text-xs mt-1">Please try again</p>
          </div>
        </div>
      )}

      {/* Account selection dialog */}
      {hasAccounts && (
        <AccountSelectDialog
          open={accountDialogOpen}
          onOpenChange={setAccountDialogOpen}
          accounts={accounts}
          activeAccountId={activeAccountId}
          torrentName={pendingMagnet ? pendingMagnet.name || pendingMagnet.hash : ""}
          accountStatuses={pendingMagnet ? getAccountStatuses(pendingMagnet.hash) : {}}
          onConfirm={handleAccountConfirm}
        />
      )}

      {/* Queue Hub — floating bottom-right dock */}
      <QueueHub accounts={accounts} />
    </div>
  );
}
