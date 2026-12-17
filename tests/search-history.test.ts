import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import {
  INITIAL_SEARCH_HISTORY_NAVIGATION,
  LIBRARY_SEARCH_HISTORY_STORAGE_KEY,
  SEARCH_HISTORY_STORAGE_KEY,
  addSearchHistoryEntry,
  cancelSearchHistoryPreview,
  filterSearchHistory,
  moveSearchHistoryHighlight,
  readSearchHistory,
  reconcileSearchHistoryRemoval,
  removeSearchHistoryEntry,
  resolveSearchHistoryNavigation,
  sanitizeSearchHistory,
  stepSearchHistoryNavigation,
  writeSearchHistory,
} from "../lib/search-history";

describe("sanitizeSearchHistory", () => {
  test("returns an empty list for non-array input", () => {
    expect(sanitizeSearchHistory(null)).toEqual([]);
    expect(sanitizeSearchHistory("dune")).toEqual([]);
    expect(sanitizeSearchHistory({ 0: "dune" })).toEqual([]);
  });

  test("drops non-strings and blanks, trims, and de-duplicates case-insensitively", () => {
    expect(sanitizeSearchHistory([" Dune ", 42, "", "   ", "dune", null, "Arrival"])).toEqual([
      "Dune",
      "Arrival",
    ]);
  });

  test("caps the list at the given limit", () => {
    expect(sanitizeSearchHistory(["a", "b", "c", "d"], 2)).toEqual(["a", "b"]);
  });
});

describe("addSearchHistoryEntry", () => {
  test("prepends a new query", () => {
    expect(addSearchHistoryEntry(["Arrival"], "Dune")).toEqual(["Dune", "Arrival"]);
  });

  test("moves an existing query to the front using the latest casing", () => {
    expect(addSearchHistoryEntry(["Arrival", "dune", "Heat"], "  Dune ")).toEqual([
      "Dune",
      "Arrival",
      "Heat",
    ]);
  });

  test("keeps registering new searches once the limit is reached", () => {
    const full = ["c", "b", "a"];
    expect(addSearchHistoryEntry(full, "d", 3)).toEqual(["d", "c", "b"]);
  });

  test("ignores blank queries", () => {
    const history = ["Dune"];
    expect(addSearchHistoryEntry(history, "   ")).toBe(history);
  });
});

describe("read/writeSearchHistory", () => {
  const g = globalThis as Record<string, unknown>;
  const original = { window: g.window, localStorage: g.localStorage };

  beforeEach(() => {
    const store = new Map<string, string>();
    g.window = {};
    g.localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
  });

  afterEach(() => {
    g.window = original.window;
    g.localStorage = original.localStorage;
  });

  test("round-trips history under the default (torrent search) key", () => {
    writeSearchHistory(["Dune"]);
    expect(readSearchHistory()).toEqual(["Dune"]);
    expect(readSearchHistory(SEARCH_HISTORY_STORAGE_KEY)).toEqual(["Dune"]);
  });

  test("keeps library and torrent search histories separate", () => {
    writeSearchHistory(["Dune 2021 1080p"]);
    writeSearchHistory(["Arrival"], LIBRARY_SEARCH_HISTORY_STORAGE_KEY);
    expect(readSearchHistory()).toEqual(["Dune 2021 1080p"]);
    expect(readSearchHistory(LIBRARY_SEARCH_HISTORY_STORAGE_KEY)).toEqual(["Arrival"]);
  });

  test("returns an empty list for corrupt stored data", () => {
    (g.localStorage as Storage).setItem(LIBRARY_SEARCH_HISTORY_STORAGE_KEY, "{not json");
    expect(readSearchHistory(LIBRARY_SEARCH_HISTORY_STORAGE_KEY)).toEqual([]);
  });
});

describe("removeSearchHistoryEntry", () => {
  test("removes the matching entry case-insensitively and keeps the order", () => {
    expect(removeSearchHistoryEntry(["Heat", "Dune", "Arrival"], " dune ")).toEqual(["Heat", "Arrival"]);
  });

  test("leaves the history unchanged when nothing matches", () => {
    expect(removeSearchHistoryEntry(["Heat", "Dune"], "Arrival")).toEqual(["Heat", "Dune"]);
  });
});

describe("filterSearchHistory", () => {
  const history = ["Dune Part Two", "Arrival", "dune", "Heat"];

  test("returns every entry, most recent first, for an empty or blank query", () => {
    expect(filterSearchHistory(history, "")).toEqual(history);
    expect(filterSearchHistory(history, "   ")).toEqual(history);
  });

  test("keeps entries containing the query, case-insensitively, in history order", () => {
    expect(filterSearchHistory(history, "DUNE")).toEqual(["Dune Part Two", "dune"]);
    expect(filterSearchHistory(history, " rri ")).toEqual(["Arrival"]);
  });

  test("returns nothing when no entry matches", () => {
    expect(filterSearchHistory(history, "Alien")).toEqual([]);
  });
});

describe("moveSearchHistoryHighlight", () => {
  test("ArrowDown walks the list and wraps back to the input", () => {
    expect(moveSearchHistoryHighlight(-1, 3, 1)).toBe(0);
    expect(moveSearchHistoryHighlight(0, 3, 1)).toBe(1);
    expect(moveSearchHistoryHighlight(2, 3, 1)).toBe(-1);
  });

  test("ArrowUp goes from the input to the last entry and back up", () => {
    expect(moveSearchHistoryHighlight(-1, 3, -1)).toBe(2);
    expect(moveSearchHistoryHighlight(1, 3, -1)).toBe(0);
    expect(moveSearchHistoryHighlight(0, 3, -1)).toBe(-1);
  });

  test("treats an out-of-range highlight (e.g. after a removal) as none", () => {
    expect(moveSearchHistoryHighlight(5, 3, 1)).toBe(0);
    expect(moveSearchHistoryHighlight(5, 3, -1)).toBe(2);
  });

  test("never highlights anything when there are no suggestions", () => {
    expect(moveSearchHistoryHighlight(-1, 0, 1)).toBe(-1);
    expect(moveSearchHistoryHighlight(0, 0, -1)).toBe(-1);
  });
});

describe("stepSearchHistoryNavigation", () => {
  const suggestions = ["abc", "xyz"];

  test("fills input with each suggestion while keeping the original filter query", () => {
    const first = stepSearchHistoryNavigation(INITIAL_SEARCH_HISTORY_NAVIGATION, "", suggestions, 1);
    expect(first.nextQuery).toBe("abc");
    expect(first.navigation).toEqual({ filterQuery: "", previewQuery: "abc", index: 0 });
    expect(resolveSearchHistoryNavigation(first.navigation, "abc")).toEqual({
      isActive: true,
      filterQuery: "",
      highlightedIndex: 0,
    });

    const second = stepSearchHistoryNavigation(first.navigation, first.nextQuery, suggestions, 1);
    expect(second.nextQuery).toBe("xyz");
    expect(second.navigation).toEqual({ filterQuery: "", previewQuery: "xyz", index: 1 });
  });

  test("restores the typed query when moving past the start or end", () => {
    const first = stepSearchHistoryNavigation(
      { filterQuery: "ab", previewQuery: null, index: -1 },
      "ab",
      ["abc", "abcd 99"],
      1,
    );
    expect(first.nextQuery).toBe("abc");

    const back = stepSearchHistoryNavigation(first.navigation, first.nextQuery, ["abc", "abcd 99"], -1);
    expect(back.nextQuery).toBe("ab");
    expect(back.navigation).toEqual({ filterQuery: "ab", previewQuery: null, index: -1 });
  });

  test("drops preview highlight once the user edits the filled input", () => {
    const first = stepSearchHistoryNavigation(INITIAL_SEARCH_HISTORY_NAVIGATION, "", suggestions, 1);
    expect(resolveSearchHistoryNavigation(first.navigation, "abcd 12")).toEqual({
      isActive: false,
      filterQuery: "abcd 12",
      highlightedIndex: -1,
    });
  });

  test("restores typed text when cancelling an active preview", () => {
    const stepped = stepSearchHistoryNavigation(
      { filterQuery: "ab", previewQuery: null, index: -1 },
      "ab",
      ["abc", "abcd 99"],
      1,
    );
    const second = stepSearchHistoryNavigation(stepped.navigation, stepped.nextQuery, ["abc", "abcd 99"], 1);
    expect(second.nextQuery).toBe("abcd 99");

    const cancelled = cancelSearchHistoryPreview(second.navigation, second.nextQuery);
    expect(cancelled).toEqual({
      navigation: { filterQuery: "ab", previewQuery: null, index: -1 },
      nextQuery: "ab",
      wasPreview: true,
    });

    const edited = cancelSearchHistoryPreview(second.navigation, "abcd 12");
    expect(edited).toEqual({
      navigation: second.navigation,
      nextQuery: "abcd 12",
      wasPreview: false,
    });
  });

  test("restores typed text when removing the previewed entry and shifts index for others", () => {
    const list = ["abcd 99", "abc"];
    const first = stepSearchHistoryNavigation(
      { filterQuery: "ab", previewQuery: null, index: -1 },
      "ab",
      list,
      1,
    );
    const second = stepSearchHistoryNavigation(first.navigation, first.nextQuery, list, 1);
    expect(second.nextQuery).toBe("abc");

    const removedOther = reconcileSearchHistoryRemoval(second.navigation, second.nextQuery, ["abc"], "abcd 99");
    expect(removedOther).toEqual({
      navigation: { filterQuery: "ab", previewQuery: "abc", index: 0 },
      nextQuery: "abc",
    });

    const removedCurrent = reconcileSearchHistoryRemoval(
      removedOther.navigation,
      removedOther.nextQuery,
      [],
      "abc",
    );
    expect(removedCurrent).toEqual({
      navigation: { filterQuery: "ab", previewQuery: null, index: -1 },
      nextQuery: "ab",
    });
  });
});
