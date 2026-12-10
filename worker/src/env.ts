export interface Env {
  AETHER_KV?: KVNamespace;
  ASSETS?: Fetcher;
}

export const USER_AGENT = 'AetherObservatory/1.0 (+https://aether-observatory.workers.dev)';

export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, If-None-Match',
};

export function jsonResponse(
  body: unknown,
  options?: { status?: number; maxAge?: number; staleWhileRevalidate?: number; extraHeaders?: Record<string, string> },
): Response {
  const status = options?.status ?? 200;
  const maxAge = options?.maxAge ?? 60;
  const swr = options?.staleWhileRevalidate;
  const cacheControl =
    maxAge <= 0
      ? 'no-store'
      : swr && swr > 0
        ? `public, max-age=${maxAge}, stale-while-revalidate=${swr}`
        : `public, max-age=${maxAge}`;

  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cacheControl,
      ...CORS_HEADERS,
      ...(options?.extraHeaders ?? {}),
    },
  });
}

export async function fetchWithTimeout(
  url: string,
  timeoutMs = 7000,
  init?: RequestInit,
): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (!headers.has('User-Agent')) {
    headers.set('User-Agent', USER_AGENT);
  }
  const response = await fetch(url, {
    ...init,
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from ${url}`);
  }
  return response;
}

export async function fetchJson<T>(url: string, timeoutMs = 7000): Promise<T> {
  const res = await fetchWithTimeout(url, timeoutMs, {
    headers: { Accept: 'application/json' },
  });
  return (await res.json()) as T;
}

export async function fetchText(url: string, timeoutMs = 7000): Promise<string> {
  const res = await fetchWithTimeout(url, timeoutMs);
  return await res.text();
}

export interface CacheEnvelope<T> {
  updatedAt: number; // Unix epoch ms
  data: T;
}

const memoryStore = new Map<string, CacheEnvelope<unknown>>();

export async function readCached<T>(
  env: Env,
  key: string,
): Promise<CacheEnvelope<T> | null> {
  if (env.AETHER_KV) {
    try {
      const raw = await env.AETHER_KV.get(key, 'json');
      if (raw && typeof raw === 'object' && 'updatedAt' in raw && 'data' in raw) {
        const envelope = raw as CacheEnvelope<T>;
        memoryStore.set(key, envelope);
        return envelope;
      }
    } catch {
      // Fall through to in-memory cache if KV read fails
    }
  }
  const mem = memoryStore.get(key);
  return mem ? (mem as CacheEnvelope<T>) : null;
}

export async function writeCached<T>(
  env: Env,
  key: string,
  data: T,
  kvExpirationTtlSeconds?: number,
): Promise<CacheEnvelope<T>> {
  const envelope: CacheEnvelope<T> = {
    updatedAt: Date.now(),
    data,
  };
  memoryStore.set(key, envelope);
  if (env.AETHER_KV) {
    try {
      await env.AETHER_KV.put(
        key,
        JSON.stringify(envelope),
        kvExpirationTtlSeconds
          ? { expirationTtl: Math.max(60, kvExpirationTtlSeconds) }
          : undefined,
      );
    } catch {
      // Best-effort KV persistence; memory store remains valid for isolate lifetime
    }
  }
  return envelope;
}

export function getDefaultCache(): Cache | null {
  try {
    if (typeof caches !== 'undefined' && 'default' in caches) {
      return (caches as unknown as { default: Cache }).default;
    }
  } catch {
    // Ignore outside Workers runtime
  }
  return null;
}

/** Deterministic FNV-1a 32-bit hash returning [0, 1) */
export function hashString01(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) / 0x100000000;
}

export function parseFloatOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).trim());
  return Number.isFinite(n) ? n : null;
}

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function normalizeIsoDate(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined || raw === '') {
    return new Date().toISOString();
  }
  if (typeof raw === 'number') {
    const ms = raw > 1e12 ? raw : raw * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
  }
  const s = raw.trim();
  // Convert "2026-12-09 05:48:02 UTC" or "2026-12-09 05:11" -> ISO
  let normalized = s.replace(/\s+UTC$/i, 'Z');
  if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(normalized)) {
    normalized = normalized.replace(' ', 'T') + 'Z';
  } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(normalized)) {
    normalized = normalized + 'Z';
  }
  const d = new Date(normalized);
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}
