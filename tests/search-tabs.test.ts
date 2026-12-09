import { describe, test, expect } from "bun:test";
import {
  addSearchTab,
  applySourceEventToTab,
  closeSearchTab,
  createSearchTab,
  updateSearchTab,
  type SearchResult,
  type SearchTabsState,
} from "../lib/search-tabs";
import { abortLock, abortLocksWithPrefix, acquireLock, isLocked, releaseLock } from "../lib/in-flight";

function makeResult(overrides: Partial<SearchResult> & { infoHash: string; name: string }): SearchResult {
  return {
    sizeBytes: 1_000_000,
    seeders: 10,
    leechers: 2,
    source: "1337x",
    magnet: `magnet:?xt=urn:btih:${overrides.infoHash}`,
    reportsHealth: true,
    ...overrides,
  };
}

describe("search tabs state helpers", () => {
  test("addSearchTab appends tabs and focuses the newest one", () => {
    let state: SearchTabsState = { tabs: [], activeTabId: null };
    const t1 = createSearchTab({ id: "t1", query: "dune", totalSources: 5 });
    const t2 = createSearchTab({ id: "t2", query: "arrival", totalSources: 5 });

    state = addSearchTab(state, t1);
    expect(state.tabs.map((t) => t.id)).toEqual(["t1"]);
    expect(state.activeTabId).toBe("t1");

    state = addSearchTab(state, t2);
    expect(state.tabs.map((t) => t.id)).toEqual(["t1", "t2"]);
    expect(state.activeTabId).toBe("t2");
  });

  test("applySourceEventToTab deduplicates by infoHash keeping max seeders, sorts, and tracks errors", () => {
    let tab = createSearchTab({ id: "t1", query: "dune", totalSources: 3 });

    tab = applySourceEventToTab(tab, {
      sourceId: "srcA",
      results: [
        makeResult({ infoHash: "h1", name: "Dune 1080p", seeders: 25, source: "srcA" }),
        makeResult({ infoHash: "h2", name: "Dune 720p", seeders: 40, source: "srcA" }),
      ],
    });
    expect(tab.completedSources).toBe(1);
    expect(tab.results.map((r) => r.infoHash)).toEqual(["h2", "h1"]);

    tab = applySourceEventToTab(tab, {
      sourceId: "srcB",
      results: [
        makeResult({ infoHash: "h1", name: "Dune 1080p", seeders: 100, source: "srcB" }),
      ],
    });
    expect(tab.completedSources).toBe(2);
    expect(tab.results.map((r) => [r.infoHash, r.seeders])).toEqual([
      ["h1", 100],
      ["h2", 40],
    ]);

    tab = applySourceEventToTab(tab, {
      sourceId: "srcC",
      results: [],
      error: "timeout",
    });
    expect(tab.completedSources).toBe(3);
    expect(tab.errors).toEqual([{ sourceId: "srcC", error: "timeout" }]);
  });

  test("updateSearchTab isolates parallel tabs and ignores closed tabs", () => {
    let state: SearchTabsState = { tabs: [], activeTabId: null };
    state = addSearchTab(state, createSearchTab({ id: "t1", query: "dune", totalSources: 2 }));
    state = addSearchTab(state, createSearchTab({ id: "t2", query: "heat", totalSources: 2 }));

    state = updateSearchTab(state, "t1", (tab) =>
      applySourceEventToTab(tab, {
        sourceId: "srcA",
        results: [makeResult({ infoHash: "d1", name: "Dune", seeders: 50 })],
      }),
    );

    expect(state.tabs[0].results).toHaveLength(1);
    expect(state.tabs[0].completedSources).toBe(1);
    expect(state.tabs[1].results).toHaveLength(0);
    expect(state.tabs[1].completedSources).toBe(0);

    const unchanged = updateSearchTab(state, "closed-id", (tab) => ({ ...tab, status: "error" }));
    expect(unchanged).toBe(state);
  });

  test("closeSearchTab picks adjacent tab when closing active, preserves active when closing inactive", () => {
    let state: SearchTabsState = { tabs: [], activeTabId: null };
    state = addSearchTab(state, createSearchTab({ id: "t1", query: "one", totalSources: 1 }));
    state = addSearchTab(state, createSearchTab({ id: "t2", query: "two", totalSources: 1 }));
    state = addSearchTab(state, createSearchTab({ id: "t3", query: "three", totalSources: 1 }));
    // Active is t3; close inactive t1 -> active remains t3
    state = closeSearchTab(state, "t1");
    expect(state.tabs.map((t) => t.id)).toEqual(["t2", "t3"]);
    expect(state.activeTabId).toBe("t3");

    // Close active last tab t3 -> active becomes previous (t2)
    state = closeSearchTab(state, "t3");
    expect(state.tabs.map((t) => t.id)).toEqual(["t2"]);
    expect(state.activeTabId).toBe("t2");

    // Add t4 and t5, focus t2 (first), close t2 -> active becomes next (t4)
    state = addSearchTab(state, createSearchTab({ id: "t4", query: "four", totalSources: 1 }));
    state = addSearchTab(state, createSearchTab({ id: "t5", query: "five", totalSources: 1 }));
    state = { ...state, activeTabId: "t2" };
    state = closeSearchTab(state, "t2");
    expect(state.tabs.map((t) => t.id)).toEqual(["t4", "t5"]);
    expect(state.activeTabId).toBe("t4");

    // Close remaining tabs -> activeTabId becomes null
    state = closeSearchTab(state, "t4");
    state = closeSearchTab(state, "t5");
    expect(state.tabs).toEqual([]);
    expect(state.activeTabId).toBeNull();
  });
});

describe("parallel search locks in lib/in-flight", () => {
  test("scoped search locks run in parallel and abort independently", () => {
    const k1 = "test-user:search:tab-1";
    const k2 = "test-user:search:tab-2";
    const otherUser = "other-user:search:tab-1";
    const syncKey = "test-user:sync";

    const c1 = acquireLock(k1);
    const c2 = acquireLock(k2);
    const cOther = acquireLock(otherUser);
    const cSync = acquireLock(syncKey);

    expect(c1).not.toBeNull();
    expect(c2).not.toBeNull();
    expect(cOther).not.toBeNull();
    expect(cSync).not.toBeNull();

    // Cancelling tab-1 only aborts tab-1
    expect(abortLock(k1)).toBe(true);
    expect(c1!.signal.aborted).toBe(true);
    expect(c2!.signal.aborted).toBe(false);
    expect(isLocked(k2)).toBe(true);

    // Prefix abort clears remaining test-user search locks without affecting other users or sync
    expect(abortLocksWithPrefix("test-user:search:")).toBe(1);
    expect(c2!.signal.aborted).toBe(true);
    expect(cOther!.signal.aborted).toBe(false);
    expect(cSync!.signal.aborted).toBe(false);

    releaseLock(otherUser, cOther!);
    releaseLock(syncKey, cSync!);
  });
});
