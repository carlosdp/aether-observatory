/**
 * Live data layer.
 *
 * Polls the same-origin Worker API and keeps the last good payload of every
 * feed. The scene never blocks on this: every consumer tolerates `null`
 * (still loading) and partially-populated payloads, and a failed poll simply
 * keeps the previous data on screen.
 */
import type {
  CloseApproachEvent,
  DsnLink,
  DsnResponse,
  EarthquakeEvent,
  FireballEvent,
  GalleryItem,
  GalleryResponse,
  GcnEvent,
  GravitationalWaveEvent,
  NaturalEvent,
  ObservatorySnapshot,
  OpticalTransientEvent,
  RocketLaunchEvent,
  SatelliteCatalogResponse,
  SatelliteGP,
  ScoutCandidate,
  SpaceWeatherState,
  TimelineEvent,
} from './types';

export type Feed = 'snapshot' | 'tle' | 'dsn' | 'gallery';

interface FeedState {
  ok: boolean;
  loadedAt: number;
  failures: number;
  intervalMs: number;
  url: string;
  timer: number;
  inFlight: boolean;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null;
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown, d = 0): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : d;
};
const numOrNull = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : v === null || v === undefined ? d : String(v));
const hasLatLon = (o: Obj): boolean => Number.isFinite(num(o.lat, NaN)) && Number.isFinite(num(o.lon, NaN));
const hasRaDec = (o: Obj): boolean => Number.isFinite(num(o.raDeg, NaN)) && Number.isFinite(num(o.decDeg, NaN));

const DEFAULT_SPACE_WEATHER: SpaceWeatherState = {
  kpIndex: 0,
  kpStatus: 'Quiet',
  solarWindSpeedKmS: null,
  solarWindDensity: null,
  imfBzNt: null,
  xrayClass: '',
  xrayFlux: null,
  flares24h: [],
  activeCmes: [],
  radioBlackoutLevel: 0,
  geomagneticStormLevel: 0,
};

/** Coerces any (possibly partial or malformed) payload into a safe snapshot. */
export function normalizeSnapshot(raw: unknown): ObservatorySnapshot {
  const r = isObj(raw) ? raw : {};
  const earth = isObj(r.earth) ? r.earth : {};
  const gcn = isObj(r.gcn) ? r.gcn : {};
  const ast = isObj(r.asteroids) ? r.asteroids : {};
  const aurora = isObj(earth.aurora) ? earth.aurora : {};
  const sw = isObj(earth.spaceWeather) ? earth.spaceWeather : {};

  const points: Array<[number, number, number]> = [];
  for (const p of arr(aurora.points)) {
    if (Array.isArray(p) && p.length >= 3) {
      const lon = num(p[0], NaN);
      const lat = num(p[1], NaN);
      const prob = num(p[2], NaN);
      if (Number.isFinite(lon) && Number.isFinite(lat) && Number.isFinite(prob)) points.push([lon, lat, prob]);
    }
  }

  const spaceWeather: SpaceWeatherState = {
    ...DEFAULT_SPACE_WEATHER,
    kpIndex: num(sw.kpIndex, 0),
    kpStatus: (str(sw.kpStatus, 'Quiet') || 'Quiet') as SpaceWeatherState['kpStatus'],
    solarWindSpeedKmS: numOrNull(sw.solarWindSpeedKmS),
    solarWindDensity: numOrNull(sw.solarWindDensity),
    imfBzNt: numOrNull(sw.imfBzNt),
    xrayClass: str(sw.xrayClass, ''),
    xrayFlux: numOrNull(sw.xrayFlux),
    flares24h: arr(sw.flares24h).filter(isObj).map((f) => ({
      id: str(f.id),
      beginTime: str(f.beginTime),
      peakTime: str(f.peakTime || f.beginTime),
      classType: str(f.classType),
      flux: num(f.flux, 0),
      region: f.region === undefined || f.region === null ? undefined : str(f.region),
    })),
    activeCmes: arr(sw.activeCmes).filter(isObj).map((c) => ({
      id: str(c.id),
      startTime: str(c.startTime),
      speedKmS: num(c.speedKmS, 450),
      halfAngleDeg: num(c.halfAngleDeg, 30),
      latitudeDeg: num(c.latitudeDeg, 0),
      longitudeDeg: num(c.longitudeDeg, 0),
      earthDirected: Boolean(c.earthDirected),
      estimatedArrival: c.estimatedArrival ? str(c.estimatedArrival) : undefined,
    })),
    radioBlackoutLevel: Math.max(0, Math.min(5, Math.round(num(sw.radioBlackoutLevel, 0)))) as SpaceWeatherState['radioBlackoutLevel'],
    geomagneticStormLevel: Math.max(0, Math.min(5, Math.round(num(sw.geomagneticStormLevel, 0)))) as SpaceWeatherState['geomagneticStormLevel'],
  };

  return {
    generatedAt: str(r.generatedAt, new Date().toISOString()),
    windowHours: num(r.windowHours, 24) || 24,
    sourceStatus: (isObj(r.sourceStatus) ? r.sourceStatus : {}) as ObservatorySnapshot['sourceStatus'],
    earth: {
      earthquakes: arr(earth.earthquakes).filter(isObj).filter(hasLatLon).map(
        (q): EarthquakeEvent => ({
          id: str(q.id),
          title: str(q.title),
          place: str(q.place),
          mag: num(q.mag, 0),
          lat: num(q.lat),
          lon: num(q.lon),
          depthKm: num(q.depthKm, 0),
          time: str(q.time),
          tsunami: Boolean(q.tsunami),
        }),
      ),
      naturalEvents: arr(earth.naturalEvents).filter(isObj).filter(hasLatLon).map(
        (e): NaturalEvent => ({
          id: str(e.id),
          title: str(e.title),
          category: (str(e.category, 'other') || 'other') as NaturalEvent['category'],
          lat: num(e.lat),
          lon: num(e.lon),
          time: str(e.time),
          magnitudeValue: numOrNull(e.magnitudeValue) ?? undefined,
          magnitudeUnit: e.magnitudeUnit ? str(e.magnitudeUnit) : undefined,
        }),
      ),
      fireballs: arr(earth.fireballs).filter(isObj).filter(hasLatLon).map(
        (f): FireballEvent => ({
          id: str(f.id),
          time: str(f.time),
          lat: num(f.lat),
          lon: num(f.lon),
          altKm: numOrNull(f.altKm),
          velKmS: numOrNull(f.velKmS),
          impactEnergyKt: numOrNull(f.impactEnergyKt),
        }),
      ),
      aurora: {
        observationTime: str(aurora.observationTime),
        forecastTime: str(aurora.forecastTime),
        points,
        maxProbability: num(aurora.maxProbability, points.reduce((m, p) => Math.max(m, p[2]), 0)),
      },
      spaceWeather,
    },
    gcn: {
      events: arr(gcn.events).filter(isObj).map(
        (g): GcnEvent => ({
          id: str(g.id),
          circularId: num(g.circularId, 0),
          eventId: str(g.eventId || g.id),
          kind: (str(g.kind, 'OTHER') || 'OTHER') as GcnEvent['kind'],
          mission: str(g.mission),
          subject: str(g.subject),
          summary: str(g.summary),
          time: str(g.time),
          raDeg: numOrNull(g.raDeg),
          decDeg: numOrNull(g.decDeg),
          errorRadiusDeg: numOrNull(g.errorRadiusDeg),
          coordsEstimated: Boolean(g.coordsEstimated),
        }),
      ),
      gravitationalWaves: arr(gcn.gravitationalWaves).filter(isObj).filter(hasRaDec).map(
        (w): GravitationalWaveEvent => ({
          id: str(w.id),
          time: str(w.time),
          farHz: numOrNull(w.farHz),
          classification: str(w.classification),
          significant: Boolean(w.significant),
          isMock: Boolean(w.isMock),
          raDeg: num(w.raDeg),
          decDeg: num(w.decDeg),
          arcLengthDeg: num(w.arcLengthDeg, 40),
          arcWidthDeg: num(w.arcWidthDeg, 8),
          positionAngleDeg: num(w.positionAngleDeg, 0),
        }),
      ),
      opticalTransients: arr(gcn.opticalTransients).filter(isObj).filter(hasRaDec).map(
        (o): OpticalTransientEvent => ({
          id: str(o.id),
          survey: str(o.survey),
          classification: str(o.classification),
          probability: num(o.probability, 0),
          raDeg: num(o.raDeg),
          decDeg: num(o.decDeg),
          magnitude: numOrNull(o.magnitude),
          time: str(o.time),
          stampUrl: o.stampUrl ? str(o.stampUrl) : undefined,
        }),
      ),
    },
    asteroids: {
      scoutCandidates: arr(ast.scoutCandidates).filter(isObj).map(
        (s): ScoutCandidate => ({
          tdes: str(s.tdes),
          raDeg: num(s.raDeg, 0),
          decDeg: num(s.decDeg, 0),
          neoScore: num(s.neoScore, 0),
          phaScore: num(s.phaScore, 0),
          geocentricScore: num(s.geocentricScore, 0),
          arcHours: num(s.arcHours, 0),
          nObs: num(s.nObs, 0),
          hMag: numOrNull(s.hMag),
          estDiameterMinM: num(s.estDiameterMinM, 0),
          estDiameterMaxM: num(s.estDiameterMaxM, 0),
          caDistLd: numOrNull(s.caDistLd),
          caDistAu: numOrNull(s.caDistAu),
          vInfKmS: numOrNull(s.vInfKmS),
          rating: numOrNull(s.rating),
          lastRun: str(s.lastRun),
          orbitFan: arr(s.orbitFan).filter(isObj).map((o) => ({
            aAu: num(o.aAu, NaN),
            e: num(o.e, NaN),
            iDeg: num(o.iDeg, 0),
            omDeg: num(o.omDeg, 0),
            wDeg: num(o.wDeg, 0),
            maDeg: num(o.maDeg, 0),
          })),
        }),
      ),
      closeApproaches: arr(ast.closeApproaches).filter(isObj).map((c): CloseApproachEvent => {
        const o = isObj(c.orbit) ? c.orbit : {};
        return {
          des: str(c.des),
          fullname: str(c.fullname || c.des),
          closeApproachTime: str(c.closeApproachTime),
          distAu: num(c.distAu, 0),
          distLd: num(c.distLd, 0),
          vRelKmS: num(c.vRelKmS, 0),
          hMag: numOrNull(c.hMag),
          estDiameterM: num(c.estDiameterM, 0),
          orbit: {
            aAu: num(o.aAu, NaN),
            e: num(o.e, NaN),
            iDeg: num(o.iDeg, 0),
            omDeg: num(o.omDeg, 0),
            wDeg: num(o.wDeg, 0),
            maDeg: num(o.maDeg, 0),
          },
        };
      }),
    },
    launches: arr(r.launches).filter(isObj).filter(hasLatLon).map(
      (l): RocketLaunchEvent => ({
        id: str(l.id),
        name: str(l.name),
        provider: str(l.provider),
        vehicle: str(l.vehicle),
        status: str(l.status),
        net: str(l.net),
        padName: str(l.padName),
        locationName: str(l.locationName),
        lat: num(l.lat),
        lon: num(l.lon),
        missionDescription: l.missionDescription ? str(l.missionDescription) : undefined,
      }),
    ),
    timeline24h: arr(r.timeline24h).filter(isObj).filter((t) => Number.isFinite(Date.parse(str(t.time)))).map(
      (t): TimelineEvent => ({
        id: str(t.id),
        time: str(t.time),
        category: (str(t.category, 'natural') || 'natural') as TimelineEvent['category'],
        label: str(t.label),
        detail: str(t.detail),
        severity: Math.max(1, Math.min(3, Math.round(num(t.severity, 1)))) as TimelineEvent['severity'],
        lat: numOrNull(t.lat) ?? undefined,
        lon: numOrNull(t.lon) ?? undefined,
        raDeg: numOrNull(t.raDeg) ?? undefined,
        decDeg: numOrNull(t.decDeg) ?? undefined,
      }),
    ),
  };
}

export function normalizeTle(raw: unknown): SatelliteCatalogResponse {
  const r = isObj(raw) ? raw : {};
  const satellites = arr(r.satellites)
    .filter(isObj)
    .filter((s) => typeof s.tleLine1 === 'string' && typeof s.tleLine2 === 'string' && (s.tleLine1 as string).length > 60)
    .map((s) => s as unknown as SatelliteGP);
  return { generatedAt: str(r.generatedAt), count: satellites.length, satellites };
}

export function normalizeDsn(raw: unknown): DsnResponse {
  const r = isObj(raw) ? raw : {};
  const links = arr(r.links).filter(isObj).filter((l) => Number.isFinite(num(l.stationLat, NaN)) && Number.isFinite(num(l.stationLon, NaN))).map(
    (l): DsnLink => ({
      stationCode: str(l.stationCode),
      stationName: str(l.stationName),
      stationLat: num(l.stationLat),
      stationLon: num(l.stationLon),
      dishName: str(l.dishName),
      azimuthDeg: num(l.azimuthDeg, 0),
      elevationDeg: num(l.elevationDeg, 45),
      targetName: str(l.targetName),
      targetId: str(l.targetId),
      rtltSeconds: numOrNull(l.rtltSeconds),
      downlinkRateBps: numOrNull(l.downlinkRateBps),
      uplinkPowerKw: numOrNull(l.uplinkPowerKw),
      rangeKm: numOrNull(l.rangeKm),
      active: l.active === undefined ? true : Boolean(l.active),
    }),
  );
  return { generatedAt: str(r.generatedAt), links };
}

export function normalizeGallery(raw: unknown): GalleryResponse {
  const r = isObj(raw) ? raw : {};
  const items = arr(r.items).filter(isObj).filter((g) => typeof g.imageUrl === 'string' && (g.imageUrl as string).length > 0).map(
    (g): GalleryItem => ({
      id: str(g.id),
      title: str(g.title),
      subtitle: str(g.subtitle),
      observatory: str(g.observatory),
      kind: (str(g.kind, 'apod') || 'apod') as GalleryItem['kind'],
      imageUrl: str(g.imageUrl),
      capturedAt: str(g.capturedAt),
      credit: str(g.credit),
      raDeg: numOrNull(g.raDeg),
      decDeg: numOrNull(g.decDeg),
      distanceLabel: g.distanceLabel ? str(g.distanceLabel) : undefined,
    }),
  );
  return { generatedAt: str(r.generatedAt), items };
}

export class DataStore {
  snapshot: ObservatorySnapshot | null = null;
  tle: SatelliteCatalogResponse | null = null;
  dsn: DsnResponse | null = null;
  gallery: GalleryResponse | null = null;

  private readonly feeds: Record<Feed, FeedState> = {
    snapshot: mk('/api/snapshot', 5 * 60_000),
    tle: mk('/api/tle', 2 * 3600_000),
    dsn: mk('/api/dsn', 15_000),
    gallery: mk('/api/gallery', 15 * 60_000),
  };
  private readonly listeners: Record<Feed, Array<() => void>> = { snapshot: [], tle: [], dsn: [], gallery: [] };

  on(feed: Feed, cb: () => void): void {
    this.listeners[feed].push(cb);
  }

  start(): void {
    (Object.keys(this.feeds) as Feed[]).forEach((f) => void this.poll(f));
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      (Object.keys(this.feeds) as Feed[]).forEach((f) => {
        const s = this.feeds[f];
        if (now - s.loadedAt > s.intervalMs) void this.poll(f);
      });
    });
  }

  status(): Record<Feed, { ok: boolean; ageSec: number | null; failures: number }> {
    const out = {} as Record<Feed, { ok: boolean; ageSec: number | null; failures: number }>;
    (Object.keys(this.feeds) as Feed[]).forEach((f) => {
      const s = this.feeds[f];
      out[f] = { ok: s.ok, ageSec: s.loadedAt ? Math.round((Date.now() - s.loadedAt) / 1000) : null, failures: s.failures };
    });
    return out;
  }

  private async poll(feed: Feed): Promise<void> {
    const s = this.feeds[feed];
    if (s.inFlight) return;
    window.clearTimeout(s.timer);
    s.inFlight = true;
    let ok = false;
    const ctrl = new AbortController();
    const kill = window.setTimeout(() => ctrl.abort(), 20_000);
    try {
      const res = await fetch(s.url, { signal: ctrl.signal, headers: { accept: 'application/json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json: unknown = await res.json();
      this.accept(feed, json);
      ok = true;
    } catch {
      // Keep the last good payload; the scene keeps running on what it has.
    } finally {
      window.clearTimeout(kill);
      s.inFlight = false;
    }
    if (ok) {
      s.ok = true;
      s.failures = 0;
      s.loadedAt = Date.now();
    } else {
      s.ok = false;
      s.failures++;
    }
    const delay = ok ? s.intervalMs : Math.min(s.intervalMs, 8000 * Math.pow(2, Math.min(s.failures - 1, 5)));
    s.timer = window.setTimeout(() => {
      if (document.visibilityState === 'hidden') {
        // Paused while the screensaver is not on screen; resumes on visibilitychange.
        s.timer = window.setTimeout(() => void this.poll(feed), s.intervalMs);
        return;
      }
      void this.poll(feed);
    }, delay);
  }

  private accept(feed: Feed, json: unknown): void {
    switch (feed) {
      case 'snapshot':
        this.snapshot = normalizeSnapshot(json);
        break;
      case 'tle': {
        const next = normalizeTle(json);
        // An empty catalogue from a degraded upstream must not wipe a good one.
        if (next.satellites.length === 0 && this.tle && this.tle.satellites.length > 0) return;
        this.tle = next;
        break;
      }
      case 'dsn':
        this.dsn = normalizeDsn(json);
        break;
      case 'gallery': {
        const next = normalizeGallery(json);
        if (next.items.length === 0 && this.gallery && this.gallery.items.length > 0) return;
        this.gallery = next;
        break;
      }
    }
    for (const cb of this.listeners[feed]) {
      try {
        cb();
      } catch (err) {
        console.warn(`[aether] ${feed} consumer failed`, err);
      }
    }
  }
}

function mk(url: string, intervalMs: number): FeedState {
  return { ok: false, loadedAt: 0, failures: 0, intervalMs, url, timer: 0, inFlight: false };
}
