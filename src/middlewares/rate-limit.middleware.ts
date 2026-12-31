import { Request, Response, NextFunction } from 'express';

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  message?: string;
  skipSuccessfulRequests?: boolean;
  keyGenerator?: (req: Request) => string;
}

const MAX_BUCKETS = 10_000;

const getClientIp = (req: Request): string => {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  return String(ip).trim();
};

/**
 * Zero-dependency in-memory fixed-window rate limiter with O(1) overflow
 * eviction and periodic expired-bucket cleanup (never scans O(N) per request).
 */
export const createRateLimiter = (options: RateLimitOptions) => {
  const {
    windowMs,
    max,
    message = 'Demasiadas solicitudes. Intenta nuevamente en unos minutos.',
    skipSuccessfulRequests = false,
    keyGenerator,
  } = options;

  const store = new Map<string, RateLimitEntry>();
  const cleanupIntervalMs = Math.min(windowMs, 60_000);
  let lastCleanup = Date.now();

  const cleanupExpired = (now: number) => {
    for (const [key, entry] of store.entries()) {
      if (entry.resetAt <= now) {
        store.delete(key);
      }
    }
    lastCleanup = now;
  };

  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    if (now - lastCleanup >= cleanupIntervalMs) {
      cleanupExpired(now);
    }

    const rawKey = keyGenerator ? keyGenerator(req) : getClientIp(req);
    const key = rawKey || 'unknown';
    let existing = store.get(key);

    if (!existing || existing.resetAt <= now) {
      // O(1) bounded eviction only when adding a brand new key at capacity
      if (!existing && store.size >= MAX_BUCKETS) {
        const oldestKey = store.keys().next().value;
        if (oldestKey !== undefined) {
          store.delete(oldestKey);
        }
      }
      existing = { count: 1, resetAt: now + windowMs };
      store.set(key, existing);
    } else {
      existing.count += 1;
    }

    const remaining = Math.max(0, max - existing.count);
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(remaining));

    if (existing.count > max) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        ok: false,
        status: 429,
        message,
        data: null,
      });
    }

    if (skipSuccessfulRequests) {
      const entryRef = existing;
      res.on('finish', () => {
        if (res.statusCode < 400) {
          entryRef.count = Math.max(0, entryRef.count - 1);
          if (entryRef.count === 0 && store.get(key) === entryRef) {
            store.delete(key);
          }
        }
      });
    }

    return next();
  };
};

// Preconfigured limiters for sensitive public endpoints
export const loginRateLimiterByAccount = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 15,
  skipSuccessfulRequests: true,
  message: 'Demasiados intentos fallidos de inicio de sesión para esta cuenta. Espera 15 minutos e intenta nuevamente.',
  keyGenerator: (req) => {
    const ip = getClientIp(req);
    const rawCi = typeof req.body?.ci === 'string' ? req.body.ci : '';
    const ci = rawCi.trim().toLowerCase().slice(0, 32);
    return `login:${ip}:${ci || 'empty'}`;
  },
});

export const loginRateLimiterByIp = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 60,
  skipSuccessfulRequests: true,
  message: 'Demasiados intentos fallidos de inicio de sesión desde esta red. Espera 15 minutos e intenta nuevamente.',
  keyGenerator: (req) => `login-ip:${getClientIp(req)}`,
});

export const refreshRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 60,
  message: 'Demasiadas solicitudes de renovación de sesión. Intenta más tarde.',
  keyGenerator: (req) => `refresh:${getClientIp(req)}`,
});

export const signupRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: 'Demasiados registros recientes desde esta red. Intenta nuevamente en unos minutos.',
  keyGenerator: (req) => `signup:${getClientIp(req)}`,
});

export const publicOrderRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: 'Demasiados pedidos enviados recientemente. Espera unos minutos antes de intentar de nuevo.',
  keyGenerator: (req) => `public-order:${getClientIp(req)}`,
});
