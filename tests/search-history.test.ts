import { describe, test, expect } from "bun:test";
import { addSearchHistoryEntry, sanitizeSearchHistory } from "../lib/search-history";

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
