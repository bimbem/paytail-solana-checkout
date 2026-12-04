// Cache policy: strictly < 24 hours (< 86,400 seconds) per CoinGecko API TOS §6.
export const MAX_CACHE_TTL_SECONDS = 86_399;
export const FX_PRICE_TTL_SECONDS = 30;
export const WALLET_BALANCE_TTL_SECONDS = 30;
export const TOKEN_INFO_TTL_SECONDS = 300;

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
  cachedAt: number;
  ttlSeconds: number;
}

export function assertValidCacheTtlSeconds(ttlSeconds: number): number {
  if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
    throw new Error(`Cache TTL must be positive, got ${ttlSeconds}`);
  }
  if (ttlSeconds >= 86_400) {
    throw new Error(`Cache TTL (${ttlSeconds}s) violates strict <24h (86400s) CoinGecko TOS cap.`);
  }
  return Math.min(Math.floor(ttlSeconds), MAX_CACHE_TTL_SECONDS);
}

export class TtlCache {
  private readonly store = new Map<string, CacheEntry<unknown>>();
  private readonly inflight = new Map<string, Promise<unknown>>();
  private readonly maxEntries: number;
  private hits = 0;
  private misses = 0;
  private coalesced = 0;

  constructor(maxEntries = 500) {
    this.maxEntries = maxEntries;
  }

  get<T>(key: string, now = Date.now()): T | null {
    const entry = this.store.get(key);
    if (!entry) {
      this.misses += 1;
      return null;
    }
    if (now >= entry.expiresAt) {
      this.store.delete(key);
      this.misses += 1;
      return null;
    }
    this.hits += 1;
    return entry.value as T;
  }

  set<T>(key: string, value: T, ttlSeconds: number, now = Date.now()): void {
    const validTtl = assertValidCacheTtlSeconds(ttlSeconds);
    if (this.store.size >= this.maxEntries && !this.store.has(key)) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, {
      value,
      cachedAt: now,
      expiresAt: now + validTtl * 1000,
      ttlSeconds: validTtl,
    });
  }

  async getOrLoad<T>(key: string, ttlSeconds: number, loader: () => Promise<T>): Promise<T> {
    const validTtl = assertValidCacheTtlSeconds(ttlSeconds);
    const cached = this.get<T>(key);
    if (cached !== null) {
      return cached;
    }

    const pending = this.inflight.get(key);
    if (pending) {
      this.coalesced += 1;
      return pending as Promise<T>;
    }

    const promise = (async () => {
      try {
        const result = await loader();
        this.set(key, result, validTtl);
        return result;
      } finally {
        this.inflight.delete(key);
      }
    })();

    this.inflight.set(key, promise);
    return promise;
  }

  getStats(): {
    entries: number;
    hits: number;
    misses: number;
    coalesced: number;
    maxAllowedTtlSeconds: number;
    fxTtlSeconds: number;
    tokenInfoTtlSeconds: number;
  } {
    return {
      entries: this.store.size,
      hits: this.hits,
      misses: this.misses,
      coalesced: this.coalesced,
      maxAllowedTtlSeconds: MAX_CACHE_TTL_SECONDS,
      fxTtlSeconds: FX_PRICE_TTL_SECONDS,
      tokenInfoTtlSeconds: TOKEN_INFO_TTL_SECONDS,
    };
  }

  clear(): void {
    this.store.clear();
    this.inflight.clear();
  }
}
