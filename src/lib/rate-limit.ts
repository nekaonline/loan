interface Entry {
  count: number;
  resetAt: number;
}

const attempts = new Map<string, Entry>();

/** Lightweight in-memory limiter for public endpoints. */
export function rateLimit(key: string, limit = 10, windowMs = 10 * 60 * 1000): boolean {
  const now = Date.now();
  const entry = attempts.get(key);
  if (!entry || entry.resetAt <= now) {
    attempts.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= limit) return false;
  entry.count++;
  return true;
}

export function clientKey(headers: Headers): string {
  // Use the LAST hop: proxies append the real client IP at the end, while
  // everything before it is client-supplied and can be spoofed.
  const forwardedFor = headers.get("x-forwarded-for");
  const hops = forwardedFor?.split(",").map((part) => part.trim()).filter(Boolean);
  return hops?.[hops.length - 1] || "unknown";
}
