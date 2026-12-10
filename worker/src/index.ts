import type {
  DsnResponse,
  GalleryResponse,
  ObservatorySnapshot,
  SatelliteCatalogResponse,
} from '../../shared/types.ts';
import {
  CORS_HEADERS,
  type Env,
  getDefaultCache,
  jsonResponse,
  readCached,
  writeCached,
} from './env.ts';
import { handleProxyImage } from './proxy.ts';
import {
  refreshSnapshot,
  SNAPSHOT_KV_KEY,
  SNAPSHOT_MAX_AGE_MS,
} from './snapshot.ts';
import { fetchDsn } from './sources/dsn.ts';
import { fetchGallery } from './sources/gallery.ts';
import { fetchSatelliteCatalog } from './sources/tle.ts';

const TLE_KV_KEY = 'tle:v1';
const TLE_MAX_AGE_MS = 2 * 60 * 60 * 1000; // 2 hours
const TLE_CRON_DUE_MS = 110 * 60 * 1000; // 110 minutes

const GALLERY_KV_KEY = 'gallery:v1';
const GALLERY_MAX_AGE_MS = 30 * 60 * 1000; // 30 minutes
const GALLERY_CRON_DUE_MS = 25 * 60 * 1000; // 25 minutes

const DSN_MAX_AGE_MS = 15 * 1000; // 15 seconds

// Per-isolate single-flight guards to prevent thundering herds during SWR refreshes
const inflight = new Map<string, Promise<unknown>>();

function singleFlight<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const existing = inflight.get(key);
  if (existing) return existing as Promise<T>;
  const promise = fn().finally(() => {
    inflight.delete(key);
  });
  inflight.set(key, promise);
  return promise;
}

async function refreshTle(env: Env): Promise<SatelliteCatalogResponse> {
  const prev = await readCached<SatelliteCatalogResponse>(env, TLE_KV_KEY);
  const catalog = await fetchSatelliteCatalog(prev?.data.satellites);
  if (catalog.count > 0) {
    await writeCached(env, TLE_KV_KEY, catalog, 86400);
  }
  return catalog;
}

async function refreshGallery(env: Env): Promise<GalleryResponse> {
  const prev = await readCached<GalleryResponse>(env, GALLERY_KV_KEY);
  const gallery = await fetchGallery(prev?.data.items);
  if (gallery.items.length > 0) {
    await writeCached(env, GALLERY_KV_KEY, gallery, 86400);
  }
  return gallery;
}

let dsnMemoryCache: { updatedAt: number; data: DsnResponse } | null = null;

async function handleSnapshot(env: Env, ctx: ExecutionContext, forceRefresh = false): Promise<Response> {
  const cached = forceRefresh ? null : await readCached<ObservatorySnapshot>(env, SNAPSHOT_KV_KEY);
  const now = Date.now();

  if (cached) {
    const ageMs = now - cached.updatedAt;
    if (ageMs > SNAPSHOT_MAX_AGE_MS) {
      ctx.waitUntil(
        singleFlight(SNAPSHOT_KV_KEY, () => refreshSnapshot(env)).catch(() => {}),
      );
    }
    return jsonResponse(cached.data, {
      maxAge: 60,
      staleWhileRevalidate: 240,
      extraHeaders: {
        'X-Aether-Cache': ageMs > SNAPSHOT_MAX_AGE_MS ? 'STALE' : 'HIT',
      },
    });
  }

  const fresh = await singleFlight(SNAPSHOT_KV_KEY, () => refreshSnapshot(env));
  return jsonResponse(fresh, {
    maxAge: 60,
    staleWhileRevalidate: 240,
    extraHeaders: { 'X-Aether-Cache': 'MISS' },
  });
}

async function handleTle(env: Env, ctx: ExecutionContext, forceRefresh = false): Promise<Response> {
  const cached = forceRefresh ? null : await readCached<SatelliteCatalogResponse>(env, TLE_KV_KEY);
  const now = Date.now();

  if (cached && cached.data.count > 0) {
    const ageMs = now - cached.updatedAt;
    if (ageMs > TLE_MAX_AGE_MS) {
      ctx.waitUntil(
        singleFlight(TLE_KV_KEY, () => refreshTle(env)).catch(() => {}),
      );
    }
    return jsonResponse(cached.data, {
      maxAge: 600,
      staleWhileRevalidate: 3600,
      extraHeaders: {
        'X-Aether-Cache': ageMs > TLE_MAX_AGE_MS ? 'STALE' : 'HIT',
      },
    });
  }

  const fresh = await singleFlight(TLE_KV_KEY, () => refreshTle(env));
  return jsonResponse(fresh, {
    maxAge: 600,
    staleWhileRevalidate: 3600,
    extraHeaders: { 'X-Aether-Cache': 'MISS' },
  });
}

async function handleDsn(request: Request, ctx: ExecutionContext): Promise<Response> {
  const now = Date.now();
  if (dsnMemoryCache && now - dsnMemoryCache.updatedAt < DSN_MAX_AGE_MS) {
    return jsonResponse(dsnMemoryCache.data, {
      maxAge: 15,
      staleWhileRevalidate: 30,
      extraHeaders: { 'X-Aether-Cache': 'HIT-MEM' },
    });
  }

  const cache = getDefaultCache();
  const cacheKey = new Request(new URL('/api/dsn', request.url).toString(), {
    method: 'GET',
  });
  if (cache) {
    const edgeHit = await cache.match(cacheKey);
    if (edgeHit) {
      return edgeHit;
    }
  }

  try {
    const fresh = await singleFlight('dsn:v1', () => fetchDsn());
    dsnMemoryCache = { updatedAt: Date.now(), data: fresh };
    const response = jsonResponse(fresh, {
      maxAge: 15,
      staleWhileRevalidate: 30,
      extraHeaders: { 'X-Aether-Cache': 'MISS' },
    });
    if (cache) {
      ctx.waitUntil(cache.put(cacheKey, response.clone()));
    }
    return response;
  } catch (err) {
    if (dsnMemoryCache) {
      return jsonResponse(dsnMemoryCache.data, {
        maxAge: 10,
        extraHeaders: { 'X-Aether-Cache': 'STALE-FALLBACK' },
      });
    }
    return jsonResponse(
      {
        generatedAt: new Date().toISOString(),
        links: [],
        error: (err as Error).message,
      },
      { status: 502, maxAge: 0 },
    );
  }
}

async function handleGallery(env: Env, ctx: ExecutionContext, forceRefresh = false): Promise<Response> {
  const cached = forceRefresh ? null : await readCached<GalleryResponse>(env, GALLERY_KV_KEY);
  const now = Date.now();

  if (cached && cached.data.items.length > 0) {
    const ageMs = now - cached.updatedAt;
    if (ageMs > GALLERY_MAX_AGE_MS) {
      ctx.waitUntil(
        singleFlight(GALLERY_KV_KEY, () => refreshGallery(env)).catch(() => {}),
      );
    }
    return jsonResponse(cached.data, {
      maxAge: 300,
      staleWhileRevalidate: 1500,
      extraHeaders: {
        'X-Aether-Cache': ageMs > GALLERY_MAX_AGE_MS ? 'STALE' : 'HIT',
      },
    });
  }

  const fresh = await singleFlight(GALLERY_KV_KEY, () => refreshGallery(env));
  return jsonResponse(fresh, {
    maxAge: 300,
    staleWhileRevalidate: 1500,
    extraHeaders: { 'X-Aether-Cache': 'MISS' },
  });
}

async function handleHealth(env: Env): Promise<Response> {
  const [snapEnv, tleEnv, galEnv] = await Promise.all([
    readCached<ObservatorySnapshot>(env, SNAPSHOT_KV_KEY),
    readCached<SatelliteCatalogResponse>(env, TLE_KV_KEY),
    readCached<GalleryResponse>(env, GALLERY_KV_KEY),
  ]);

  const snap = snapEnv?.data;
  const generatedAt = snap?.generatedAt ?? new Date().toISOString();
  const counts: Record<string, number> = {
    earthquakes: snap?.earth.earthquakes.length ?? 0,
    naturalEvents: snap?.earth.naturalEvents.length ?? 0,
    fireballs: snap?.earth.fireballs.length ?? 0,
    auroraPoints: snap?.earth.aurora.points.length ?? 0,
    solarFlares: snap?.earth.spaceWeather.flares24h.length ?? 0,
    activeCmes: snap?.earth.spaceWeather.activeCmes.length ?? 0,
    gcnEvents: snap?.gcn.events.length ?? 0,
    gravitationalWaves: snap?.gcn.gravitationalWaves.length ?? 0,
    opticalTransients: snap?.gcn.opticalTransients.length ?? 0,
    scoutCandidates: snap?.asteroids.scoutCandidates.length ?? 0,
    closeApproaches: snap?.asteroids.closeApproaches.length ?? 0,
    launches: snap?.launches.length ?? 0,
    timeline24h: snap?.timeline24h.length ?? 0,
    satellites: tleEnv?.data.count ?? 0,
    galleryItems: galEnv?.data.items.length ?? 0,
    dsnLinks: dsnMemoryCache?.data.links.length ?? 0,
  };

  const sourceStatus = snap?.sourceStatus ?? {};
  const hasAnyError = Object.values(sourceStatus).every((s) => s === 'error') && Object.keys(sourceStatus).length > 0;

  return jsonResponse(
    {
      ok: !hasAnyError,
      updatedAt: generatedAt,
      generatedAt,
      kvBound: Boolean(env.AETHER_KV),
      cacheStatus: {
        snapshotCached: Boolean(snapEnv),
        tleCached: Boolean(tleEnv),
        galleryCached: Boolean(galEnv),
      },
      sourceStatus,
      counts,
    },
    { maxAge: 10 },
  );
}

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname.startsWith('/api/')) {
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return jsonResponse({ error: 'Method Not Allowed' }, { status: 405, maxAge: 0 });
      }

      try {
        const forceRefresh = url.searchParams.get('refresh') === '1';
        switch (pathname) {
          case '/api/snapshot':
            return await handleSnapshot(env, ctx, forceRefresh);
          case '/api/tle':
            return await handleTle(env, ctx, forceRefresh);
          case '/api/dsn':
            return await handleDsn(request, ctx);
          case '/api/gallery':
            return await handleGallery(env, ctx, forceRefresh);
          case '/api/proxy-img':
            return await handleProxyImage(request, ctx);
          case '/api/health':
            return await handleHealth(env);
          default:
            return jsonResponse({ error: 'Not Found' }, { status: 404, maxAge: 0 });
        }
      } catch (err) {
        return jsonResponse(
          { error: (err as Error).message || 'Internal Server Error' },
          { status: 500, maxAge: 0 },
        );
      }
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return jsonResponse(
      {
        service: 'Aether Observatory Cosmic Relay',
        endpoints: [
          '/api/snapshot',
          '/api/tle',
          '/api/dsn',
          '/api/gallery',
          '/api/proxy-img?url=...',
          '/api/health',
        ],
      },
      { status: 200, maxAge: 60 },
    );
  },

  async scheduled(
    _controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    const run = async () => {
      const now = Date.now();
      const [tleEnv, galEnv] = await Promise.all([
        readCached<SatelliteCatalogResponse>(env, TLE_KV_KEY),
        readCached<GalleryResponse>(env, GALLERY_KV_KEY),
      ]);

      const jobs: Array<Promise<unknown>> = [refreshSnapshot(env)];

      if (!tleEnv || now - tleEnv.updatedAt >= TLE_CRON_DUE_MS) {
        jobs.push(refreshTle(env));
      }
      if (!galEnv || now - galEnv.updatedAt >= GALLERY_CRON_DUE_MS) {
        jobs.push(refreshGallery(env));
      }

      await Promise.allSettled(jobs);
    };

    ctx.waitUntil(run());
  },
} satisfies ExportedHandler<Env>;
