"use client";

import { useId, useMemo, useState } from "react";
import type { KeyboardEvent } from "react";
import { History, X } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  INITIAL_SEARCH_HISTORY_NAVIGATION,
  type SearchHistoryNavigation,
  addSearchHistoryEntry,
  cancelSearchHistoryPreview,
  filterSearchHistory,
  readSearchHistory,
  reconcileSearchHistoryRemoval,
  removeSearchHistoryEntry,
  resolveSearchHistoryNavigation,
  stepSearchHistoryNavigation,
  writeSearchHistory,
} from "@/lib/search-history";

interface UseSearchHistoryDropdownOptions {
  /** localStorage key the history is kept under. */
  storageKey: string;
  /** Current value of the search input; suggestions are filtered by it. */
  query: string;
  /** Called when moving through history updates the input value. */
  onQueryChange: (query: string) => void;
  /** Called when a suggestion is picked (click or Enter on a highlighted row). */
  onSelect: (query: string) => void;
}

/**
 * State and keyboard handling for a YouTube-style search history dropdown
 * attached to a search input. History lives in localStorage (see
 * lib/search-history.ts) and is only read on the client, when the dropdown
 * opens, so server-rendered markup never depends on it.
 *
 * The input should spread `inputProps`, pass `onChange` through
 * `handleChange`, call `open()` on focus and click, `close()` on blur and
 * after submitting, and pass key presses through `handleKeyDown` first (it
 * returns true when it consumed the key).
 */
export function useSearchHistoryDropdown({
  storageKey,
  query,
  onQueryChange,
  onSelect,
}: UseSearchHistoryDropdownOptions) {
  const listboxId = useId();
  const [history, setHistory] = useState<string[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [highlight, setHighlight] = useState<SearchHistoryNavigation>(INITIAL_SEARCH_HISTORY_NAVIGATION);

  const resolved = resolveSearchHistoryNavigation(highlight, query);
  const suggestions = useMemo(() => {
    const activeFilter = isOpen ? resolveSearchHistoryNavigation(highlight, query).filterQuery : query;
    return filterSearchHistory(history, activeFilter);
  }, [history, isOpen, highlight, query]);
  const isVisible = isOpen && suggestions.length > 0;
  const highlightedIndex =
    isVisible && resolved.highlightedIndex >= 0 && resolved.highlightedIndex < suggestions.length
      ? resolved.highlightedIndex
      : -1;

  const getOptionId = (index: number) => `${listboxId}-option-${index}`;

  const open = () => {
    setHistory(readSearchHistory(storageKey));
    setIsOpen(true);
    setHighlight({ filterQuery: query, previewQuery: null, index: -1 });
  };

  const close = () => {
    setIsOpen(false);
    setHighlight(INITIAL_SEARCH_HISTORY_NAVIGATION);
  };

  const cancelPreview = (): string => {
    const { navigation, nextQuery, wasPreview } = cancelSearchHistoryPreview(highlight, query);
    if (wasPreview) {
      if (nextQuery !== query) onQueryChange(nextQuery);
      setHighlight(navigation);
    }
    return nextQuery;
  };

  const handleChange = (nextQuery: string) => {
    onQueryChange(nextQuery);
    if (!isOpen) {
      setHistory(readSearchHistory(storageKey));
      setIsOpen(true);
    }
    setHighlight({ filterQuery: nextQuery, previewQuery: null, index: -1 });
  };

  const record = (q: string) => {
    if (!q.trim()) return;
    // Re-read storage so searches made in other tabs aren't overwritten.
    const next = addSearchHistoryEntry(readSearchHistory(storageKey), q);
    writeSearchHistory(next, storageKey);
    setHistory(next);
  };

  const remove = (q: string) => {
    const next = removeSearchHistoryEntry(readSearchHistory(storageKey), q);
    writeSearchHistory(next, storageKey);
    setHistory(next);
    const { navigation, nextQuery } = reconcileSearchHistoryRemoval(highlight, query, next, q);
    setHighlight(navigation);
    if (nextQuery !== query) onQueryChange(nextQuery);
  };

  const select = (q: string) => {
    close();
    onSelect(q);
  };

  const moveHighlight = (direction: 1 | -1) => {
    const { navigation, nextQuery } = stepSearchHistoryNavigation(highlight, query, suggestions, direction);
    setHighlight(navigation);
    if (nextQuery !== query) onQueryChange(nextQuery);
    // Keep the highlighted row in view when the list scrolls.
    if (navigation.index >= 0) {
      document.getElementById(getOptionId(navigation.index))?.scrollIntoView({ block: "nearest" });
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>): boolean => {
    if (e.nativeEvent.isComposing) return false;

    switch (e.key) {
      case "ArrowDown":
        if (!isOpen) {
          e.preventDefault();
          open();
          return true;
        }
        if (!isVisible) return false;
        e.preventDefault();
        moveHighlight(1);
        return true;
      case "ArrowUp":
        if (!isVisible) return false;
        e.preventDefault();
        moveHighlight(-1);
        return true;
      case "Enter":
        if (highlightedIndex < 0) return false;
        e.preventDefault();
        select(suggestions[highlightedIndex]);
        return true;
      case "Escape":
        if (!isVisible) return false;
        e.preventDefault();
        cancelPreview();
        close();
        return true;
      default:
        return false;
    }
  };

  const inputProps = {
    autoComplete: "off",
    role: "combobox",
    "aria-autocomplete": "list",
    "aria-expanded": isVisible,
    "aria-controls": isVisible ? listboxId : undefined,
    "aria-activedescendant": highlightedIndex >= 0 ? getOptionId(highlightedIndex) : undefined,
  } as const;

  return {
    listboxId,
    suggestions,
    isOpen,
    isVisible,
    highlightedIndex,
    inputProps,
    open,
    close,
    cancelPreview,
    handleChange,
    record,
    remove,
    select,
    getOptionId,
    handleKeyDown,
  };
}

export type SearchHistoryDropdownController = ReturnType<typeof useSearchHistoryDropdown>;

interface SearchHistoryDropdownProps {
  dropdown: SearchHistoryDropdownController;
  className?: string;
}

/**
 * The dropdown itself. Render it inside the search input's `relative` wrapper
 * so it sits directly underneath the input.
 */
export function SearchHistoryDropdown({ dropdown, className }: SearchHistoryDropdownProps) {
  const { listboxId, suggestions, isVisible, highlightedIndex, getOptionId } = dropdown;

  if (!isVisible) return null;

  return (
    <div
      id={listboxId}
      role="listbox"
      aria-label="Recent searches"
      // Keep focus in the input while interacting with the dropdown, so the
      // input's blur only fires for clicks outside the search bar.
      onMouseDown={(e) => e.preventDefault()}
      className={cn(
        "absolute left-0 right-0 top-full z-50 mt-1.5 max-h-80 overflow-y-auto rounded-xl border border-border/50 bg-popover p-1 text-sm text-popover-foreground shadow-lg",
        className
      )}
    >
      {suggestions.map((entry, index) => {
        const isHighlighted = index === highlightedIndex;
        return (
          <div
            key={entry}
            id={getOptionId(index)}
            role="option"
            aria-selected={isHighlighted}
            onClick={() => dropdown.select(entry)}
            className={cn(
              "flex cursor-pointer select-none items-center gap-2.5 rounded-lg px-2.5 py-2 transition-colors",
              isHighlighted ? "bg-accent text-accent-foreground" : "hover:bg-accent/60"
            )}
          >
            <History size={14} className="shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">{entry}</span>
            <button
              type="button"
              tabIndex={-1}
              aria-label={`Remove "${entry}" from search history`}
              title="Remove"
              onClick={(e) => {
                e.stopPropagation();
                dropdown.remove(entry);
              }}
              className="shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground cursor-pointer"
            >
              <X size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
