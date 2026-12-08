import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import {
  LIBRARY_SEARCH_HISTORY_STORAGE_KEY,
  SEARCH_HISTORY_STORAGE_KEY,
  addSearchHistoryEntry,
  readSearchHistory,
  sanitizeSearchHistory,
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
