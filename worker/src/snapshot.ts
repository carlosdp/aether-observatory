import type {
  AuroraGrid,
  CloseApproachEvent,
  EarthquakeEvent,
  FireballEvent,
  GcnEvent,
  GravitationalWaveEvent,
  NaturalEvent,
  ObservatorySnapshot,
  OpticalTransientEvent,
  RocketLaunchEvent,
  ScoutCandidate,
  SpaceWeatherState,
  TimelineEvent,
} from '../../shared/types.ts';
import { type Env, readCached, writeCached } from './env.ts';
import {
  fetchAurora,
  fetchEarthquakes,
  fetchFireballs,
  fetchNaturalEvents,
  fetchSpaceWeather,
} from './sources/earth.ts';
import {
  fetchGcnCirculars,
  fetchGravitationalWaves,
  fetchOpticalTransients,
} from './sources/gcn.ts';
import {
  fetchCloseApproaches,
  fetchScoutCandidates,
  fetchUpcomingLaunches,
} from './sources/space.ts';

export const SNAPSHOT_KV_KEY = 'snapshot:v1';
export const SNAPSHOT_MAX_AGE_MS = 5 * 60 * 1000; // 5 minutes

const EMPTY_AURORA: AuroraGrid = {
  observationTime: new Date(0).toISOString(),
  forecastTime: new Date(0).toISOString(),
  points: [],
  maxProbability: 0,
};

const EMPTY_SPACE_WEATHER: SpaceWeatherState = {
  kpIndex: 0,
  kpStatus: 'Quiet',
  solarWindSpeedKmS: null,
  solarWindDensity: null,
  imfBzNt: null,
  xrayClass: 'A1.0',
  xrayFlux: null,
  flares24h: [],
  activeCmes: [],
  radioBlackoutLevel: 0,
  geomagneticStormLevel: 0,
};

function buildTimeline24h(params: {
  earthquakes: EarthquakeEvent[];
  naturalEvents: NaturalEvent[];
  fireballs: FireballEvent[];
  spaceWeather: SpaceWeatherState;
  gcnEvents: GcnEvent[];
  gravitationalWaves: GravitationalWaveEvent[];
  closeApproaches: CloseApproachEvent[];
  launches: RocketLaunchEvent[];
}): TimelineEvent[] {
  const events: TimelineEvent[] = [];
  const nowMs = Date.now();
  const minWindowMs = nowMs - 48 * 3600 * 1000;
  const maxWindowMs = nowMs + 48 * 3600 * 1000;
  const inWindow = (iso: string) => {
    const t = Date.parse(iso);
    return Number.isFinite(t) && t >= minWindowMs && t <= maxWindowMs;
  };

  // 1. Earthquakes (prioritize >= M4.0, up to 10)
  const topQuakes = [...params.earthquakes]
    .filter((q) => inWindow(q.time))
    .sort((a, b) => b.mag - a.mag || Date.parse(b.time) - Date.parse(a.time))
    .slice(0, 10);
  for (const q of topQuakes) {
    events.push({
      id: `tl-eq-${q.id}`,
      time: q.time,
      category: 'quake',
      label: `M${q.mag.toFixed(1)} Earthquake`,
      detail: `${q.place} · ${q.depthKm} km depth${q.tsunami ? ' · Tsunami Advisory' : ''}`,
      severity: q.mag >= 5.5 || q.tsunami ? 3 : q.mag >= 4.5 ? 2 : 1,
      lat: q.lat,
      lon: q.lon,
    });
  }

  // 2. GCN Circulars (within window, or top 4 latest if feed is quiet)
  const recentGcn = params.gcnEvents.filter((g) => inWindow(g.time));
  for (const g of (recentGcn.length > 0 ? recentGcn : params.gcnEvents.slice(0, 4)).slice(0, 8)) {
    events.push({
      id: `tl-gcn-${g.id}`,
      time: g.time,
      category: 'gcn',
      label: `${g.kind}: ${g.eventId}`,
      detail: `${g.mission} — ${g.subject}`,
      severity: g.kind === 'GRB' || g.kind === 'GW' || g.kind === 'NEUTRINO' ? 3 : 2,
      raDeg: g.raDeg ?? undefined,
      decDeg: g.decDeg ?? undefined,
    });
  }

  // 3. Gravitational Waves (within window, up to 5)
  for (const gw of params.gravitationalWaves.filter((g) => inWindow(g.time)).slice(0, 5)) {
    events.push({
      id: `tl-gw-${gw.id}`,
      time: gw.time,
      category: 'gw',
      label: `${gw.isMock ? 'MDC ' : ''}GW ${gw.id} (${gw.classification})`,
      detail: gw.farHz !== null ? `FAR ${gw.farHz.toExponential(1)} Hz · Arc ${gw.arcLengthDeg}°` : `Sky arc ${gw.arcLengthDeg}°`,
      severity: !gw.isMock && gw.significant ? 3 : gw.significant ? 2 : 1,
      raDeg: gw.raDeg,
      decDeg: gw.decDeg,
    });
  }

  // 4. Solar Flares (within window, up to 8)
  for (const fl of params.spaceWeather.flares24h.filter((f) => inWindow(f.peakTime)).slice(0, 8)) {
    const cls = fl.classType.toUpperCase();
    events.push({
      id: `tl-flare-${fl.id}`,
      time: fl.peakTime,
      category: 'flare',
      label: `Solar Flare ${fl.classType}`,
      detail: `GOES X-ray peak ${fl.flux.toExponential(1)} W/m²${fl.region ? ` (${fl.region})` : ''}`,
      severity: cls.startsWith('X') ? 3 : cls.startsWith('M') ? 2 : 1,
    });
  }

  // 5. Fireballs (only if within window so historical bolides don't stretch the 24h cascade axis)
  for (const fb of params.fireballs.filter((f) => inWindow(f.time)).slice(0, 4)) {
    const energyTxt =
      fb.impactEnergyKt !== null ? `${fb.impactEnergyKt.toFixed(2)} kt` : 'Bolide impact';
    events.push({
      id: `tl-fb-${fb.id}`,
      time: fb.time,
      category: 'fireball',
      label: `Bolide Fireball · ${energyTxt}`,
      detail: `${fb.lat.toFixed(1)}°, ${fb.lon.toFixed(1)}°${fb.altKm ? ` · alt ${fb.altKm} km` : ''}${fb.velKmS ? ` · ${fb.velKmS} km/s` : ''}`,
      severity: (fb.impactEnergyKt ?? 0) >= 1.0 ? 3 : (fb.impactEnergyKt ?? 0) >= 0.2 ? 2 : 1,
      lat: fb.lat,
      lon: fb.lon,
    });
  }

  // 6. Upcoming Rocket Launches (within 48h window, up to 4)
  for (const l of params.launches.filter((x) => inWindow(x.net)).slice(0, 4)) {
    events.push({
      id: `tl-launch-${l.id}`,
      time: l.net,
      category: 'launch',
      label: `Launch: ${l.vehicle}`,
      detail: `${l.name} · ${l.locationName} (${l.status})`,
      severity: /go|in flight/i.test(l.status) ? 3 : 2,
      lat: l.lat,
      lon: l.lon,
    });
  }

  // 7. Close-Approach Asteroids (within 48h window, up to 5 closest)
  const closestNeos = [...params.closeApproaches]
    .filter((n) => inWindow(n.closeApproachTime))
    .sort((a, b) => a.distLd - b.distLd)
    .slice(0, 5);
  for (const neo of closestNeos) {
    events.push({
      id: `tl-neo-${neo.des.replace(/\s+/g, '')}`,
      time: neo.closeApproachTime,
      category: 'asteroid',
      label: `NEO ${neo.des} · ${neo.distLd.toFixed(1)} LD`,
      detail: `~${Math.round(neo.estDiameterM)} m · ${neo.vRelKmS.toFixed(1)} km/s relative velocity`,
      severity: neo.distLd < 3 ? 3 : neo.distLd < 10 ? 2 : 1,
    });
  }

  // 8. Natural Events (within window, up to 6)
  for (const ne of params.naturalEvents.filter((n) => inWindow(n.time)).slice(0, 6)) {
    events.push({
      id: `tl-nat-${ne.id}`,
      time: ne.time,
      category: 'natural',
      label: ne.title,
      detail: `${ne.category}${ne.magnitudeValue !== undefined ? ` · ${ne.magnitudeValue} ${ne.magnitudeUnit ?? ''}` : ''}`,
      severity: ne.category === 'volcanoes' || ne.category === 'severeStorms' ? 3 : ne.category === 'wildfires' ? 2 : 1,
      lat: ne.lat,
      lon: ne.lon,
    });
  }

  // Chronological ascending order for Act 3 24-Hour Cascade replay sweep
  return events.sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
}

export async function refreshSnapshot(env: Env): Promise<ObservatorySnapshot> {
  const prevEnvelope = await readCached<ObservatorySnapshot>(env, SNAPSHOT_KV_KEY);
  const prev = prevEnvelope?.data;

  const [
    quakesRes,
    eonetRes,
    fireballsRes,
    auroraRes,
    swpcRes,
    gcnRes,
    gwRes,
    alerceRes,
    scoutRes,
    cadRes,
    launchesRes,
  ] = await Promise.allSettled([
    fetchEarthquakes(),
    fetchNaturalEvents(),
    fetchFireballs(),
    fetchAurora(),
    fetchSpaceWeather(),
    fetchGcnCirculars(),
    fetchGravitationalWaves(),
    fetchOpticalTransients(),
    fetchScoutCandidates(),
    fetchCloseApproaches(),
    fetchUpcomingLaunches(env),
  ]);

  const sourceStatus: Record<string, 'ok' | 'stale' | 'error'> = {};

  function resolveSlice<T>(
    key: string,
    settled: PromiseSettledResult<T>,
    fallbackPrev: T | undefined,
    emptyDefault: T,
  ): T {
    if (settled.status === 'fulfilled') {
      sourceStatus[key] = 'ok';
      return settled.value;
    }
    if (fallbackPrev !== undefined) {
      sourceStatus[key] = 'stale';
      return fallbackPrev;
    }
    sourceStatus[key] = 'error';
    return emptyDefault;
  }

  const earthquakes = resolveSlice<EarthquakeEvent[]>(
    'usgs_earthquakes',
    quakesRes,
    prev?.earth.earthquakes,
    [],
  );
  const naturalEvents = resolveSlice<NaturalEvent[]>(
    'nasa_eonet',
    eonetRes,
    prev?.earth.naturalEvents,
    [],
  );
  const fireballs = resolveSlice<FireballEvent[]>(
    'jpl_fireballs',
    fireballsRes,
    prev?.earth.fireballs,
    [],
  );
  const aurora = resolveSlice<AuroraGrid>(
    'noaa_aurora',
    auroraRes,
    prev?.earth.aurora,
    EMPTY_AURORA,
  );

  let spaceWeather: SpaceWeatherState;
  if (swpcRes.status === 'fulfilled' && swpcRes.value.ok) {
    sourceStatus['noaa_swpc'] = 'ok';
    spaceWeather = swpcRes.value.state;
  } else if (swpcRes.status === 'fulfilled') {
    sourceStatus['noaa_swpc'] = 'stale';
    spaceWeather = swpcRes.value.state;
  } else if (prev?.earth.spaceWeather) {
    sourceStatus['noaa_swpc'] = 'stale';
    spaceWeather = prev.earth.spaceWeather;
  } else {
    sourceStatus['noaa_swpc'] = 'error';
    spaceWeather = EMPTY_SPACE_WEATHER;
  }

  const gcnEvents = resolveSlice<GcnEvent[]>(
    'nasa_gcn',
    gcnRes,
    prev?.gcn.events,
    [],
  );
  const gravitationalWaves = resolveSlice<GravitationalWaveEvent[]>(
    'igwn_gracedb',
    gwRes,
    prev?.gcn.gravitationalWaves,
    [],
  );
  const opticalTransients = resolveSlice<OpticalTransientEvent[]>(
    'alerce_ztf',
    alerceRes,
    prev?.gcn.opticalTransients,
    [],
  );
  const scoutCandidates = resolveSlice<ScoutCandidate[]>(
    'jpl_scout',
    scoutRes,
    prev?.asteroids.scoutCandidates,
    [],
  );
  const closeApproaches = resolveSlice<CloseApproachEvent[]>(
    'jpl_cad',
    cadRes,
    prev?.asteroids.closeApproaches,
    [],
  );
  const launches = resolveSlice<RocketLaunchEvent[]>(
    'll2_launches',
    launchesRes,
    prev?.launches,
    [],
  );

  const timeline24h = buildTimeline24h({
    earthquakes,
    naturalEvents,
    fireballs,
    spaceWeather,
    gcnEvents,
    gravitationalWaves,
    closeApproaches,
    launches,
  });

  const snapshot: ObservatorySnapshot = {
    generatedAt: new Date().toISOString(),
    windowHours: 24,
    sourceStatus,
    earth: {
      earthquakes,
      naturalEvents,
      fireballs,
      aurora,
      spaceWeather,
    },
    gcn: {
      events: gcnEvents,
      gravitationalWaves,
      opticalTransients,
    },
    asteroids: {
      scoutCandidates,
      closeApproaches,
    },
    launches,
    timeline24h,
  };

  await writeCached(env, SNAPSHOT_KV_KEY, snapshot, 86400);
  return snapshot;
}
