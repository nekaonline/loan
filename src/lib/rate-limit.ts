import { createHash } from "node:crypto";

type Entry = { count: number; resetAt: number };
const buckets = new Map<string, Entry>();
const DEFAULT_WINDOW_MS = 60_000;
const MAX_BUCKETS = 10_000;
const TRUSTABLE_PROXY_HEADERS = new Set(["cf-connecting-ip", "x-real-ip"]);

function normalizeAddress(value: string | null): string | null {
  if (!value || value.length > 128) return null;
  const address = value.trim();
  if (!address || /[,\s]/.test(address) || /^(unknown|undefined|null)$/i.test(address)) return null;
  if (address.includes(":")) {
    try {
      const parsed = new URL(`http://[${address}]/`);
      return parsed.hostname.slice(1, -1).toLowerCase();
    } catch {
      return null;
    }
  }
  const octets = address.split(".");
  if (
    octets.length === 4 &&
    octets.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
  ) {
    return octets.map(Number).join(".");
  }
  return null;
}

/**
 * Use a client IP only when the deployment explicitly names a header that its
 * trusted reverse proxy overwrites. Never trust X-Forwarded-For by default;
 * direct clients can forge it. Without a trusted proxy, use one shared bucket.
 */
export function clientKey(headers: Headers): string {
  const configuredHeader = process.env.TRUSTED_CLIENT_IP_HEADER?.trim().toLowerCase();
  const trustedHeader = configuredHeader && TRUSTABLE_PROXY_HEADERS.has(configuredHeader)
    ? configuredHeader
    : null;
  const address = trustedHeader ? normalizeAddress(headers.get(trustedHeader)) : null;
  const identity = address ? `${trustedHeader}:${address}` : "unidentified-client";
  return createHash("sha256").update(identity).digest("hex");
}

/** In-process fixed-window limiter; use a shared store for multi-instance deployments. */
export function rateLimit(
  key: string,
  maxRequests: number,
  windowMs = DEFAULT_WINDOW_MS
): boolean {
  if (!Number.isSafeInteger(maxRequests) || maxRequests < 1) {
    throw new RangeError("maxRequests must be a positive safe integer");
  }
  if (!Number.isSafeInteger(windowMs) || windowMs < 1) {
    throw new RangeError("windowMs must be a positive safe integer");
  }

  const now = Date.now();
  if (buckets.size >= MAX_BUCKETS) {
    for (const [bucketKey, entry] of buckets) {
      if (entry.resetAt <= now) buckets.delete(bucketKey);
    }
    while (buckets.size >= MAX_BUCKETS && !buckets.has(key)) {
      const oldest = buckets.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      buckets.delete(oldest);
    }
  }

  const entry = buckets.get(key);
  if (!entry || entry.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= maxRequests) return false;
  entry.count += 1;
  return true;
}
