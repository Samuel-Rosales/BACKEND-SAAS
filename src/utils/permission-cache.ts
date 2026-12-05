const CACHE_TTL_MS = 60 * 1000;

type CacheEntry = {
  permissions: string[];
  expiresAt: number;
};

class PermissionCache {
  private cache = new Map<string, CacheEntry>();

  get(key: string): string[] | null {
    const entry = this.cache.get(key);
    if (!entry) return null;

    if (Date.now() > entry.expiresAt) {
      this.cache.delete(key);
      return null;
    }

    return [...entry.permissions];
  }

  set(key: string, permissions: string[]): void {
    this.cache.set(key, {
      permissions: [...permissions],
      expiresAt: Date.now() + CACHE_TTL_MS,
    });
  }

  invalidate(key: string): void {
    this.cache.delete(key);
  }

  invalidateByPrefix(prefix: string): void {
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix)) {
        this.cache.delete(key);
      }
    }
  }

  invalidateAll(): void {
    this.cache.clear();
  }
}

export const permissionCache = new PermissionCache();
