import type { UniversalSearchResult } from "@hum/domain";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type HumApiClient, defaultApiClient } from "../api/client";
import { useDebouncedValue } from "./use-debounced-value";

export const RECENT_SEARCHES_STORAGE_KEY = "hum.universal-search.recent.v1";
export const MAX_RECENT_SEARCHES = 8;

export function readRecentSearches(storage?: Storage): readonly string[] {
  const target = storage ?? (typeof window !== "undefined" ? window.localStorage : undefined);
  if (!target) {
    return [];
  }
  try {
    const raw = target.getItem(RECENT_SEARCHES_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const cleaned: string[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (typeof item !== "string") {
        continue;
      }
      const trimmed = item.trim();
      const key = trimmed.toLowerCase();
      if (trimmed.length === 0 || seen.has(key)) {
        continue;
      }
      seen.add(key);
      cleaned.push(trimmed);
      if (cleaned.length >= MAX_RECENT_SEARCHES) {
        break;
      }
    }
    return cleaned;
  } catch {
    return [];
  }
}

export function writeRecentSearches(entries: readonly string[], storage?: Storage): void {
  const target = storage ?? (typeof window !== "undefined" ? window.localStorage : undefined);
  if (!target) {
    return;
  }
  try {
    if (entries.length === 0) {
      target.removeItem(RECENT_SEARCHES_STORAGE_KEY);
    } else {
      target.setItem(RECENT_SEARCHES_STORAGE_KEY, JSON.stringify(entries));
    }
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

export function appendRecentSearch(
  existing: readonly string[],
  rawQuery: string,
): readonly string[] {
  const trimmed = rawQuery.trim();
  if (trimmed.length === 0) {
    return existing;
  }
  const key = trimmed.toLowerCase();
  const deduped = existing.filter((entry) => entry.toLowerCase() !== key);
  return [trimmed, ...deduped].slice(0, MAX_RECENT_SEARCHES);
}

export interface UseUniversalSearchOptions {
  readonly open: boolean;
  readonly isAuthenticated: boolean;
  readonly isOnline: boolean;
  readonly apiClient?: HumApiClient | undefined;
}

export interface UniversalSearchController {
  readonly query: string;
  readonly debouncedQuery: string;
  readonly result: UniversalSearchResult | null;
  readonly isLoading: boolean;
  readonly errorMessage: string | null;
  readonly recentSearches: readonly string[];
  readonly setQuery: (value: string) => void;
  readonly clearQuery: () => void;
  readonly recordRecentSearch: (value: string) => void;
  readonly removeRecentSearch: (value: string) => void;
  readonly clearRecentSearches: () => void;
}

export function useUniversalSearch({
  open,
  isAuthenticated,
  isOnline,
  apiClient = defaultApiClient,
}: UseUniversalSearchOptions): UniversalSearchController {
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<UniversalSearchResult | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [recentSearches, setRecentSearches] = useState<readonly string[]>(() =>
    readRecentSearches(),
  );
  const recentSearchesRef = useRef(recentSearches);
  recentSearchesRef.current = recentSearches;

  const debouncedQuery = useDebouncedValue(query, 160);
  const requestIdRef = useRef(0);

  // Reset search state whenever the modal closes so stale queries never leak across navigation.
  useEffect(() => {
    if (!open) {
      setQuery("");
      setResult(null);
      setErrorMessage(null);
      setIsLoading(false);
    }
  }, [open]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const trimmed = debouncedQuery.trim();
    if (trimmed.length === 0) {
      setResult(null);
      setErrorMessage(null);
      setIsLoading(false);
      return;
    }
    if (!isAuthenticated || !isOnline) {
      setResult(null);
      setIsLoading(false);
      setErrorMessage("Universal Search requires an online connection.");
      return;
    }

    const controller = new AbortController();
    const reqId = requestIdRef.current + 1;
    requestIdRef.current = reqId;
    setIsLoading(true);
    setErrorMessage(null);

    void apiClient
      .search({ q: trimmed, limit: 8 }, controller.signal)
      .then((data) => {
        if (requestIdRef.current !== reqId) {
          return;
        }
        setResult(data);
        setIsLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || requestIdRef.current !== reqId) {
          return;
        }
        setErrorMessage(err instanceof Error ? err.message : "Search failed");
        setIsLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [apiClient, debouncedQuery, isAuthenticated, isOnline, open]);

  const clearQuery = useCallback((): void => {
    setQuery("");
    setResult(null);
    setErrorMessage(null);
    setIsLoading(false);
  }, []);

  const recordRecentSearch = useCallback((value: string): void => {
    const next = appendRecentSearch(recentSearchesRef.current, value);
    recentSearchesRef.current = next;
    writeRecentSearches(next);
    setRecentSearches(next);
  }, []);

  const removeRecentSearch = useCallback((value: string): void => {
    const key = value.trim().toLowerCase();
    const next = recentSearchesRef.current.filter((item) => item.toLowerCase() !== key);
    recentSearchesRef.current = next;
    writeRecentSearches(next);
    setRecentSearches(next);
  }, []);

  const clearRecentSearches = useCallback((): void => {
    recentSearchesRef.current = [];
    writeRecentSearches([]);
    setRecentSearches([]);
  }, []);

  return useMemo(
    (): UniversalSearchController => ({
      query,
      debouncedQuery,
      result,
      isLoading,
      errorMessage,
      recentSearches,
      setQuery,
      clearQuery,
      recordRecentSearch,
      removeRecentSearch,
      clearRecentSearches,
    }),
    [
      clearQuery,
      clearRecentSearches,
      debouncedQuery,
      errorMessage,
      isLoading,
      query,
      recentSearches,
      recordRecentSearch,
      removeRecentSearch,
      result,
    ],
  );
}
