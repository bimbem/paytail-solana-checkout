export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAtMs: number;
  retryAfterSeconds: number;
}

interface Bucket {
  count: number;
  resetAtMs: number;
}

export class IpRateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly limit: number;
  private readonly windowMs: number;

  constructor(limit = 60, windowMs = 60_000) {
    this.limit = limit;
    this.windowMs = windowMs;
  }

  check(ipKey: string, now = Date.now()): RateLimitResult {
    const normalized = ipKey.trim() || 'unknown';
    let bucket = this.buckets.get(normalized);

    if (!bucket || now >= bucket.resetAtMs) {
      bucket = {
        count: 0,
        resetAtMs: now + this.windowMs,
      };
      this.buckets.set(normalized, bucket);
    }

    if (this.buckets.size > 2000) {
      for (const [k, b] of this.buckets.entries()) {
        if (now >= b.resetAtMs) {
          this.buckets.delete(k);
        }
      }
    }

    if (bucket.count >= this.limit) {
      const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAtMs - now) / 1000));
      return {
        allowed: false,
        limit: this.limit,
        remaining: 0,
        resetAtMs: bucket.resetAtMs,
        retryAfterSeconds,
      };
    }

    bucket.count += 1;
    return {
      allowed: true,
      limit: this.limit,
      remaining: Math.max(0, this.limit - bucket.count),
      resetAtMs: bucket.resetAtMs,
      retryAfterSeconds: 0,
    };
  }

  headersFor(result: RateLimitResult): Record<string, string> {
    const headers: Record<string, string> = {
      'X-RateLimit-Limit': String(result.limit),
      'X-RateLimit-Remaining': String(result.remaining),
      'X-RateLimit-Reset': String(Math.ceil(result.resetAtMs / 1000)),
    };
    if (!result.allowed) {
      headers['Retry-After'] = String(result.retryAfterSeconds);
    }
    return headers;
  }
}

export function extractClientIp(request: Request): string {
  const cfIp = request.headers.get('cf-connecting-ip');
  if (cfIp) return cfIp.trim();
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0]?.trim() || '127.0.0.1';
  return request.headers.get('x-real-ip')?.trim() || '127.0.0.1';
}
