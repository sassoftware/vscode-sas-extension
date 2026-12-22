// Copyright © 2026, SAS Institute Inc., Cary, NC, USA. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Cache entries expire five minutes after the last successful fetch.
const CACHE_TTL = 5 * 60 * 1000;

export interface AutocompleteItem {
  id: string;
  name: string;
  type: string;
}

type FetchItems = () => Promise<AutocompleteItem[]>;

interface CacheEntry {
  items?: AutocompleteItem[];
  fetchedAt?: number;
  pending?: Promise<AutocompleteItem[]>;
}

class AutocompleteCache {
  // Use null for the library list and uppercase library IDs for dataset lists.
  private cache = new Map<string | null, CacheEntry>();

  // Track session establishment and explicit invalidation separately to allow
  // retries after session establishment, but prevent them after session closure,
  // profile changes, or metadata changes.
  private sessionVersion = 0;
  private invalidationVersion = 0;

  public getLibraries(fetch: FetchItems): Promise<AutocompleteItem[]> {
    return this.getOrFetch(null, fetch);
  }

  public getTables(
    libId: string,
    fetch: FetchItems,
  ): Promise<AutocompleteItem[]> {
    return this.getOrFetch(libId.toUpperCase(), fetch);
  }

  public invalidate(): void {
    this.clear();
  }

  public invalidateTables(libId: string): void {
    this.cache.delete(libId.toUpperCase());
  }

  public clear(): void {
    this.invalidationVersion++;
    this.cache.clear();
  }

  public onSessionEstablishing(): void {
    this.sessionVersion++;
    this.cache.clear();
  }

  private async getOrFetch(
    key: string | null,
    fetch: FetchItems,
    retryOnSessionChange = true,
  ): Promise<AutocompleteItem[]> {
    let entry = this.cache.get(key);

    if (
      entry?.items !== undefined &&
      entry.fetchedAt !== undefined &&
      Date.now() - entry.fetchedAt < CACHE_TTL
    ) {
      return entry.items;
    }

    if (entry?.pending) {
      return entry.pending;
    }

    entry = {};
    this.cache.set(key, entry);

    const currentEntry = entry;
    const sessionVersion = this.sessionVersion;
    const invalidationVersion = this.invalidationVersion;

    currentEntry.pending = Promise.resolve()
      .then(fetch)
      .then((items) => {
        if (this.cache.get(key) !== currentEntry) {
          // After closing a SAS session, the next Ctrl+Space may establish a new
          // session and invalidate its own pending cache entry. Retry once so the
          // user does not have to press Ctrl+Space again. Do not retry if an
          // explicit invalidation occurred during the request.
          if (
            retryOnSessionChange &&
            sessionVersion !== this.sessionVersion &&
            invalidationVersion === this.invalidationVersion
          ) {
            return this.getOrFetch(key, fetch, false);
          }

          return [];
        }

        currentEntry.items = items;
        currentEntry.fetchedAt = Date.now();

        return items;
      })
      .catch((error) => {
        if (this.cache.get(key) === currentEntry) {
          this.cache.delete(key);
        }

        throw error;
      })
      .finally(() => {
        currentEntry.pending = undefined;
      });

    return currentEntry.pending;
  }
}

export const autocompleteCache = new AutocompleteCache();
