import type {
  AuroraGrid,
  CmeEvent,
  EarthquakeEvent,
  FireballEvent,
  NaturalEvent,
  SolarFlareEvent,
  SpaceWeatherState,
} from '../../../shared/types.ts';
import {
  clamp,
  fetchJson,
  normalizeIsoDate,
  parseFloatOrNull,
} from '../env.ts';

interface UsgsGeoJson {
  features?: Array<{
    id?: string;
    properties?: {
      mag?: number | null;
      place?: string | null;
      time?: number | null;
      tsunami?: number | null;
      title?: string | null;
    };
    geometry?: {
      coordinates?: [number, number, number?];
    };
  }>;
}

export async function fetchEarthquakes(): Promise<EarthquakeEvent[]> {
  const data = await fetchJson<UsgsGeoJson>(
    'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson',
    7000,
  );
  const features = data.features ?? [];
  const parsed: EarthquakeEvent[] = [];

  for (const f of features) {
    const coords = f.geometry?.coordinates;
    const props = f.properties;
    if (!coords || coords.length < 2 || !props) continue;
    const lon = Number(coords[0]);
    const lat = Number(coords[1]);
    const depthKm = Number.isFinite(Number(coords[2])) ? Number(coords[2]) : 10;
    const mag = Number(props.mag);
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || !Number.isFinite(mag)) continue;

    parsed.push({
      id: f.id ?? `eq-${props.time ?? parsed.length}`,
      title: props.title ?? `M ${mag.toFixed(1)} - ${props.place ?? 'Unknown'}`,
      place: props.place ?? 'Unknown location',
      mag: Math.round(mag * 100) / 100,
      lat: Math.round(lat * 10000) / 10000,
      lon: Math.round(lon * 10000) / 10000,
      depthKm: Math.round(depthKm * 10) / 10,
      time: normalizeIsoDate(props.time ?? Date.now()),
      tsunami: Boolean(props.tsunami && props.tsunami > 0),
    });
  }

  // Keep all M4.5+ events plus the most recent events up to 80 total
  if (parsed.length <= 80) {
    return parsed.sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
  }
  const major = parsed.filter((q) => q.mag >= 4.5);
  const majorIds = new Set(major.map((q) => q.id));
  const rest = parsed
    .filter((q) => !majorIds.has(q.id))
    .sort((a, b) => Date.parse(b.time) - Date.parse(a.time));

  return [...major, ...rest]
    .slice(0, 80)
    .sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
}

interface EonetResponse {
  events?: Array<{
    id?: string;
    title?: string;
    categories?: Array<{ id?: string; title?: string }>;
    geometry?: Array<{
      date?: string;
      type?: string;
      coordinates?: unknown;
      magnitudeValue?: number | null;
      magnitudeUnit?: string | null;
    }>;
  }>;
}

function mapEonetCategory(
  catId?: string,
): NaturalEvent['category'] {
  switch (catId) {
    case 'wildfires':
      return 'wildfires';
    case 'volcanoes':
      return 'volcanoes';
    case 'severeStorms':
      return 'severeStorms';
    case 'seaLakeIce':
      return 'seaLakeIce';
    default:
      return 'other';
  }
}

function extractLonLat(type: string | undefined, coords: unknown): [number, number] | null {
  if (!Array.isArray(coords) || coords.length === 0) return null;
  if (type === 'Point' && coords.length >= 2) {
    const lon = Number(coords[0]);
    const lat = Number(coords[1]);
    if (Number.isFinite(lon) && Number.isFinite(lat)) return [lon, lat];
  }
  if (type === 'Polygon' && Array.isArray(coords[0])) {
    const ring = coords[0] as unknown[];
    let sumLon = 0;
    let sumLat = 0;
    let count = 0;
    for (const pt of ring) {
      if (Array.isArray(pt) && pt.length >= 2) {
        const lon = Number(pt[0]);
        const lat = Number(pt[1]);
        if (Number.isFinite(lon) && Number.isFinite(lat)) {
          sumLon += lon;
          sumLat += lat;
          count++;
        }
      }
    }
    if (count > 0) return [sumLon / count, sumLat / count];
  }
  return null;
}

export async function fetchNaturalEvents(): Promise<NaturalEvent[]> {
  const data = await fetchJson<EonetResponse>(
    'https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=35&days=30',
    7000,
  );
  const events: NaturalEvent[] = [];

  for (const ev of data.events ?? []) {
    const geoms = ev.geometry ?? [];
    if (geoms.length === 0) continue;
    const latest = geoms[geoms.length - 1];
    const pt = extractLonLat(latest.type, latest.coordinates);
    if (!pt) continue;

    const item: NaturalEvent = {
      id: ev.id ?? `eonet-${events.length}`,
      title: ev.title ?? 'Natural Event',
      category: mapEonetCategory(ev.categories?.[0]?.id),
      lat: Math.round(pt[1] * 10000) / 10000,
      lon: Math.round(pt[0] * 10000) / 10000,
      time: normalizeIsoDate(latest.date),
    };
    const magVal = parseFloatOrNull(latest.magnitudeValue);
    if (magVal !== null) {
      item.magnitudeValue = magVal;
      if (latest.magnitudeUnit) item.magnitudeUnit = latest.magnitudeUnit;
    }
    events.push(item);
  }

  return events.sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
}

interface JplTableResponse {
  fields?: string[];
  data?: Array<Array<string | number | null>>;
}

export async function fetchFireballs(): Promise<FireballEvent[]> {
  const res = await fetchJson<JplTableResponse>(
    'https://ssd-api.jpl.nasa.gov/fireball.api?limit=12&req-loc=true',
    7000,
  );
  const fields = res.fields ?? [];
  const rows = res.data ?? [];
  const idx = (name: string) => fields.indexOf(name);

  const iDate = idx('date');
  const iImpact = idx('impact-e');
  const iLat = idx('lat');
  const iLatDir = idx('lat-dir');
  const iLon = idx('lon');
  const iLonDir = idx('lon-dir');
  const iAlt = idx('alt');
  const iVel = idx('vel');

  const events: FireballEvent[] = [];
  for (const row of rows) {
    const dateRaw = iDate >= 0 ? row[iDate] : null;
    const latAbs = iLat >= 0 ? parseFloatOrNull(row[iLat]) : null;
    const lonAbs = iLon >= 0 ? parseFloatOrNull(row[iLon]) : null;
    if (latAbs === null || lonAbs === null) continue;

    const latDir = iLatDir >= 0 ? String(row[iLatDir] ?? 'N').toUpperCase() : 'N';
    const lonDir = iLonDir >= 0 ? String(row[iLonDir] ?? 'E').toUpperCase() : 'E';
    const lat = latDir === 'S' ? -Math.abs(latAbs) : Math.abs(latAbs);
    const lon = lonDir === 'W' ? -Math.abs(lonAbs) : Math.abs(lonAbs);
    const iso = normalizeIsoDate(dateRaw ? String(dateRaw) : undefined);

    events.push({
      id: `FB-${iso.replace(/[^0-9]/g, '').slice(0, 14)}`,
      time: iso,
      lat: Math.round(lat * 100) / 100,
      lon: Math.round(lon * 100) / 100,
      altKm: iAlt >= 0 ? parseFloatOrNull(row[iAlt]) : null,
      velKmS: iVel >= 0 ? parseFloatOrNull(row[iVel]) : null,
      impactEnergyKt: iImpact >= 0 ? parseFloatOrNull(row[iImpact]) : null,
    });
  }

  return events.sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
}

interface OvationAuroraJson {
  'Observation Time'?: string;
  'Forecast Time'?: string;
  coordinates?: Array<[number, number, number]>;
}

export async function fetchAurora(): Promise<AuroraGrid> {
  const data = await fetchJson<OvationAuroraJson>(
    'https://services.swpc.noaa.gov/json/ovation_aurora_latest.json',
    7000,
  );
  const raw = data.coordinates ?? [];
  const active: Array<[number, number, number]> = [];
  let maxProb = 0;

  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    const prob = entry[2];
    if (prob > maxProb) maxProb = prob;
    if (prob >= 8) {
      const rawLon = entry[0];
      const lon = rawLon > 180 ? rawLon - 360 : rawLon;
      active.push([lon, entry[1], prob]);
    }
  }

  const maxPoints = 900;
  let points = active;
  if (active.length > maxPoints) {
    const stride = active.length / maxPoints;
    const sampled: Array<[number, number, number]> = [];
    for (let i = 0; i < maxPoints; i++) {
      sampled.push(active[Math.floor(i * stride)]);
    }
    points = sampled;
  }

  return {
    observationTime: normalizeIsoDate(data['Observation Time']),
    forecastTime: normalizeIsoDate(data['Forecast Time']),
    points,
    maxProbability: maxProb,
  };
}

interface SwpcKpRow {
  time_tag?: string;
  kp_index?: number;
  estimated_kp?: number;
}

interface SwpcFlareRow {
  time_tag?: string;
  begin_time?: string;
  max_time?: string;
  max_class?: string;
  max_xrlong?: number;
  satellite?: number;
}

interface SwpcWindRow {
  time_tag?: string;
  active?: boolean;
  proton_speed?: number | null;
  proton_density?: number | null;
}

interface SwpcMagRow {
  time_tag?: string;
  active?: boolean;
  bz_gsm?: number | null;
  bz_gse?: number | null;
}

interface SwpcEnlilRow {
  time_tag?: string;
  earth_particles_per_cm3?: number | null;
  v_r?: number | null;
  cloud?: number | null;
}

function kpToStatus(kp: number): SpaceWeatherState['kpStatus'] {
  if (kp < 3) return 'Quiet';
  if (kp < 4) return 'Unsettled';
  if (kp < 5) return 'Active';
  if (kp < 6) return 'Minor Storm';
  if (kp < 7) return 'Moderate Storm';
  if (kp < 8) return 'Strong Storm';
  return 'Severe Storm';
}

function kpToGeomagneticLevel(kp: number): 0 | 1 | 2 | 3 | 4 | 5 {
  if (kp >= 9) return 5;
  if (kp >= 8) return 4;
  if (kp >= 7) return 3;
  if (kp >= 6) return 2;
  if (kp >= 5) return 1;
  return 0;
}

function flareFluxToRadioBlackout(flux: number): 0 | 1 | 2 | 3 | 4 | 5 {
  if (flux >= 2e-3) return 5; // X20+
  if (flux >= 1e-3) return 4; // X10+
  if (flux >= 1e-4) return 3; // X1+
  if (flux >= 5e-5) return 2; // M5+
  if (flux >= 1e-5) return 1; // M1+
  return 0;
}

function detectEnlilCmes(rows: SwpcEnlilRow[]): CmeEvent[] {
  const now = Date.now();
  const minMs = now - 48 * 3600 * 1000;
  const maxMs = now + 72 * 3600 * 1000;

  // Enlil is newest-first; sort ascending for contiguous spike detection
  const windowed: Array<{ ms: number; iso: string; speed: number; density: number; cloud: number }> = [];
  for (const r of rows) {
    if (!r.time_tag) continue;
    const iso = normalizeIsoDate(r.time_tag);
    const ms = Date.parse(iso);
    if (ms < minMs || ms > maxMs) continue;
    const speed = parseFloatOrNull(r.v_r) ?? 0;
    const density = parseFloatOrNull(r.earth_particles_per_cm3) ?? 0;
    const cloud = parseFloatOrNull(r.cloud) ?? 0;
    windowed.push({ ms, iso, speed, density, cloud });
  }
  windowed.sort((a, b) => a.ms - b.ms);

  const cmes: CmeEvent[] = [];
  let current: {
    startMs: number;
    peakMs: number;
    maxSpeed: number;
    maxDensity: number;
  } | null = null;

  const flush = () => {
    if (!current) return;
    // Estimate launch time ~1 AU / maxSpeed prior to arrival
    const transitHours = clamp(149_597_870 / Math.max(current.maxSpeed, 400) / 3600, 18, 96);
    const startIso = new Date(current.startMs - transitHours * 3600 * 1000).toISOString();
    const arrivalIso = new Date(current.peakMs).toISOString();
    cmes.push({
      id: `CME-${arrivalIso.replace(/[^0-9]/g, '').slice(0, 12)}`,
      startTime: startIso,
      speedKmS: Math.round(current.maxSpeed),
      halfAngleDeg: current.maxSpeed > 800 ? 45 : 32,
      latitudeDeg: 0,
      longitudeDeg: 0,
      earthDirected: true,
      estimatedArrival: arrivalIso,
    });
    current = null;
  };

  for (const pt of windowed) {
    const isShock = pt.speed > 520 || pt.density > 18 || pt.cloud > 0.05;
    if (isShock) {
      if (!current) {
        current = {
          startMs: pt.ms,
          peakMs: pt.ms,
          maxSpeed: pt.speed,
          maxDensity: pt.density,
        };
      } else {
        if (pt.speed > current.maxSpeed) {
          current.maxSpeed = pt.speed;
          current.peakMs = pt.ms;
        }
        if (pt.density > current.maxDensity) {
          current.maxDensity = pt.density;
        }
      }
    } else if (current && pt.ms - current.peakMs > 6 * 3600 * 1000) {
      flush();
    }
  }
  flush();

  return cmes.slice(0, 5);
}

export interface SpaceWeatherFetchResult {
  state: SpaceWeatherState;
  ok: boolean;
}

export async function fetchSpaceWeather(): Promise<SpaceWeatherFetchResult> {
  const [kpRes, flaresRes, windRes, magRes, enlilRes] = await Promise.allSettled([
    fetchJson<SwpcKpRow[]>('https://services.swpc.noaa.gov/json/planetary_k_index_1m.json', 7000),
    fetchJson<SwpcFlareRow[]>('https://services.swpc.noaa.gov/json/goes/primary/xray-flares-7-day.json', 7000),
    fetchJson<SwpcWindRow[]>('https://services.swpc.noaa.gov/json/rtsw/rtsw_wind_1m.json', 7000),
    fetchJson<SwpcMagRow[]>('https://services.swpc.noaa.gov/json/rtsw/rtsw_mag_1m.json', 7000),
    fetchJson<SwpcEnlilRow[]>('https://services.swpc.noaa.gov/json/enlil_time_series.json', 4000),
  ]);

  let kpIndex = 0;
  if (kpRes.status === 'fulfilled' && Array.isArray(kpRes.value)) {
    for (let i = kpRes.value.length - 1; i >= 0; i--) {
      const row = kpRes.value[i];
      const val = parseFloatOrNull(row.estimated_kp ?? row.kp_index);
      if (val !== null) {
        kpIndex = Math.round(clamp(val, 0, 9) * 100) / 100;
        break;
      }
    }
  }

  let solarWindSpeedKmS: number | null = null;
  let solarWindDensity: number | null = null;
  if (windRes.status === 'fulfilled' && Array.isArray(windRes.value)) {
    // rtsw_wind_1m is newest-first; prefer active satellite row
    let fallback: SwpcWindRow | null = null;
    for (const row of windRes.value) {
      const spd = parseFloatOrNull(row.proton_speed);
      const dens = parseFloatOrNull(row.proton_density);
      if (spd === null && dens === null) continue;
      if (row.active) {
        solarWindSpeedKmS = spd !== null ? Math.round(spd * 10) / 10 : null;
        solarWindDensity = dens !== null ? Math.round(dens * 100) / 100 : null;
        break;
      }
      if (!fallback) fallback = row;
    }
    if (solarWindSpeedKmS === null && fallback) {
      const spd = parseFloatOrNull(fallback.proton_speed);
      const dens = parseFloatOrNull(fallback.proton_density);
      solarWindSpeedKmS = spd !== null ? Math.round(spd * 10) / 10 : null;
      solarWindDensity = dens !== null ? Math.round(dens * 100) / 100 : null;
    }
  }

  let imfBzNt: number | null = null;
  if (magRes.status === 'fulfilled' && Array.isArray(magRes.value)) {
    let fallbackBz: number | null = null;
    for (const row of magRes.value) {
      const bz = parseFloatOrNull(row.bz_gsm ?? row.bz_gse);
      if (bz === null) continue;
      if (row.active) {
        imfBzNt = Math.round(bz * 100) / 100;
        break;
      }
      if (fallbackBz === null) fallbackBz = Math.round(bz * 100) / 100;
    }
    if (imfBzNt === null) imfBzNt = fallbackBz;
  }

  const now = Date.now();
  const cutoff48h = now - 48 * 3600 * 1000;
  const cutoff24h = now - 24 * 3600 * 1000;
  const flares24h: SolarFlareEvent[] = [];
  let maxFlux24h = 0;
  let latestClass = 'B1.0';
  let latestFlux: number | null = null;

  if (flaresRes.status === 'fulfilled' && Array.isArray(flaresRes.value)) {
    const allFlares = flaresRes.value;
    if (allFlares.length > 0) {
      const last = allFlares[allFlares.length - 1];
      if (last.max_class) latestClass = last.max_class;
      latestFlux = parseFloatOrNull(last.max_xrlong);
    }

    for (const f of allFlares) {
      const peakIso = normalizeIsoDate(f.max_time ?? f.begin_time ?? f.time_tag);
      const peakMs = Date.parse(peakIso);
      if (peakMs < cutoff48h) continue;
      const flux = parseFloatOrNull(f.max_xrlong) ?? 0;
      const classType = (f.max_class ?? 'B1.0').trim();
      if (peakMs >= cutoff24h && flux > maxFlux24h) {
        maxFlux24h = flux;
      }
      flares24h.push({
        id: `FLARE-${peakIso.replace(/[^0-9]/g, '').slice(0, 12)}-${classType}`,
        beginTime: normalizeIsoDate(f.begin_time ?? f.time_tag),
        peakTime: peakIso,
        classType,
        flux,
        region: f.satellite ? `GOES-${f.satellite}` : undefined,
      });
    }
    flares24h.sort((a, b) => Date.parse(b.peakTime) - Date.parse(a.peakTime));
    if (flares24h.length > 0) {
      latestClass = flares24h[0].classType;
      latestFlux = flares24h[0].flux;
    }
  }

  const activeCmes =
    enlilRes.status === 'fulfilled' && Array.isArray(enlilRes.value)
      ? detectEnlilCmes(enlilRes.value)
      : [];

  const succeededCore = [kpRes, flaresRes, windRes, magRes].filter(
    (r) => r.status === 'fulfilled',
  ).length;

  return {
    ok: succeededCore >= 2,
    state: {
      kpIndex,
      kpStatus: kpToStatus(kpIndex),
      solarWindSpeedKmS,
      solarWindDensity,
      imfBzNt,
      xrayClass: latestClass,
      xrayFlux: latestFlux,
      flares24h: flares24h.slice(0, 24),
      activeCmes,
      radioBlackoutLevel: flareFluxToRadioBlackout(maxFlux24h),
      geomagneticStormLevel: kpToGeomagneticLevel(kpIndex),
    },
  };
}
