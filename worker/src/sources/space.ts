import type {
  CloseApproachEvent,
  OrbitalElementsSample,
  RocketLaunchEvent,
  ScoutCandidate,
} from '../../../shared/types.ts';
import {
  clamp,
  type Env,
  fetchJson,
  hashString01,
  normalizeIsoDate,
  parseFloatOrNull,
  readCached,
  writeCached,
} from '../env.ts';

const LD_PER_AU = 389.17;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

function estimateDiameterMeters(hMag: number | null, albedo: number): number {
  if (hMag === null || !Number.isFinite(hMag)) return 25;
  const km = (1329 / Math.sqrt(albedo)) * Math.pow(10, -hMag / 5);
  return Math.max(1, Math.round(km * 1000 * 10) / 10);
}

function earthEclipticLongitudeDeg(epochMs: number): number {
  const j2000Ms = Date.UTC(2000, 0, 1, 12, 0, 0);
  const days = (epochMs - j2000Ms) / 86_400_000;
  return (((100.464 + 0.9856076686 * days) % 360) + 360) % 360;
}

function normalizeDeg360(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

function trueAnomalyToMeanAnomalyDeg(nuDeg: number, e: number): number {
  const nu = nuDeg * DEG2RAD;
  const halfNu = nu / 2;
  const E = 2 * Math.atan2(Math.sqrt(1 - e) * Math.sin(halfNu), Math.sqrt(1 + e) * Math.cos(halfNu));
  const M = E - e * Math.sin(E);
  return normalizeDeg360(M * RAD2DEG);
}

/**
 * Synthesizes a physically consistent NEO Keplerian orbit whose ascending node
 * passes within `rTargetAu` of Earth's heliocentric longitude on `encounterMs`.
 */
function buildEncounterOrbit(
  seed: string,
  encounterMs: number,
  nowMs: number,
  vRelKmS: number,
  distAu: number,
  fanOffset = 0, // -3..+3 for Scout uncertainty fan
): OrbitalElementsSample {
  const h1 = hashString01(`a:${seed}`);
  const h2 = hashString01(`e:${seed}`);
  const h3 = hashString01(`i:${seed}`);
  const h4 = hashString01(`sign:${seed}`);

  // Faster vRel correlates with higher eccentricity / inclination
  const vFactor = clamp((vRelKmS - 5) / 25, 0, 1);
  const baseA = clamp(0.92 + h1 * 1.35 + fanOffset * 0.045, 0.78, 2.55);
  const minE = Math.abs(1 - 1 / baseA) + 0.06;
  const baseE = clamp(Math.max(minE, 0.16 + 0.34 * vFactor + (h2 - 0.5) * 0.18 + fanOffset * 0.018), 0.12, 0.72);
  const iDeg = Math.round(clamp(2.5 + vFactor * 18 + h3 * 12 + fanOffset * 0.9, 1.0, 38.0) * 100) / 100;

  // Choose r near 1 AU (within perihelion..aphelion bounds)
  const q = baseA * (1 - baseE);
  const Q = baseA * (1 + baseE);
  const rTarget = clamp(1.0 + (h4 > 0.5 ? distAu : -distAu), q + 0.02, Q - 0.02);

  const cosNu = clamp((baseA * (1 - baseE * baseE) / rTarget - 1) / baseE, -0.99, 0.99);
  const nuDeg = (h4 > 0.5 ? 1 : -1) * Math.acos(cosNu) * RAD2DEG;

  const earthLon = earthEclipticLongitudeDeg(encounterMs);
  const omDeg = normalizeDeg360(earthLon + fanOffset * 1.4);
  const wDeg = normalizeDeg360(-nuDeg + fanOffset * 0.8);

  // Mean anomaly at encounter, propagated back to `nowMs`
  const maAtEncounter = trueAnomalyToMeanAnomalyDeg(nuDeg, baseE);
  const meanMotionDegPerDay = 0.9856076686 / Math.pow(baseA, 1.5);
  const deltaDays = (nowMs - encounterMs) / 86_400_000;
  const maNow = normalizeDeg360(maAtEncounter + meanMotionDegPerDay * deltaDays);

  return {
    aAu: Math.round(baseA * 10000) / 10000,
    e: Math.round(baseE * 10000) / 10000,
    iDeg,
    omDeg: Math.round(omDeg * 100) / 100,
    wDeg: Math.round(wDeg * 100) / 100,
    maDeg: Math.round(maNow * 100) / 100,
  };
}

function parseScoutRaDeg(raRaw: string | number | null | undefined): number {
  if (typeof raRaw === 'number' && Number.isFinite(raRaw)) return normalizeDeg360(raRaw);
  const s = String(raRaw ?? '').trim();
  const m = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?$/);
  if (m) {
    const h = Number(m[1]);
    const min = Number(m[2]);
    const sec = Number(m[3] ?? 0);
    return Math.round(((h + min / 60 + sec / 3600) * 15) * 1000) / 1000;
  }
  const num = parseFloatOrNull(s);
  return num !== null ? normalizeDeg360(num) : 0;
}

function parseScoutDecDeg(decRaw: string | number | null | undefined): number {
  if (typeof decRaw === 'number' && Number.isFinite(decRaw)) return clamp(decRaw, -90, 90);
  const s = String(decRaw ?? '').trim();
  const m = s.match(/^([+-]?)(\d{1,2})(?::(\d{2}))?(?::(\d{2}(?:\.\d+)?))?$/);
  if (m) {
    const sign = m[1] === '-' ? -1 : 1;
    const deg = Number(m[2]);
    const min = Number(m[3] ?? 0);
    const sec = Number(m[4] ?? 0);
    return Math.round(clamp(sign * (deg + min / 60 + sec / 3600), -90, 90) * 1000) / 1000;
  }
  const num = parseFloatOrNull(s);
  return num !== null ? clamp(num, -90, 90) : 0;
}

interface ScoutApiRow {
  objectName?: string;
  ra?: string | number;
  dec?: string | number;
  neoScore?: number | string | null;
  phaScore?: number | string | null;
  geocentricScore?: number | string | null;
  arc?: number | string | null;
  nObs?: number | string | null;
  H?: number | string | null;
  caDist?: number | string | null; // Lunar Distances (LD) in JPL Scout API
  moid?: number | string | null; // AU
  vInf?: number | string | null;
  rating?: number | string | null;
  lastRun?: string | null;
}

interface ScoutApiResponse {
  data?: ScoutApiRow[];
}

export async function fetchScoutCandidates(): Promise<ScoutCandidate[]> {
  const res = await fetchJson<ScoutApiResponse>(
    'https://ssd-api.jpl.nasa.gov/scout.api',
    7000,
  );
  const rows = res.data ?? [];
  const nowMs = Date.now();

  const parsed: Array<{ item: ScoutCandidate; priority: number }> = [];
  for (const r of rows) {
    const tdes = (r.objectName ?? '').trim();
    if (!tdes) continue;

    const neoScore = clamp(Math.round(parseFloatOrNull(r.neoScore) ?? 0), 0, 100);
    const phaScore = clamp(Math.round(parseFloatOrNull(r.phaScore) ?? 0), 0, 100);
    const geocentricScore = clamp(Math.round(parseFloatOrNull(r.geocentricScore) ?? 0), 0, 100);
    const arcHours = Math.round((parseFloatOrNull(r.arc) ?? 0) * 100) / 100;
    const nObs = Math.max(0, Math.round(parseFloatOrNull(r.nObs) ?? 0));
    const hMag = parseFloatOrNull(r.H);

    // JPL Scout API reports caDist in Earth-Moon (Lunar) Distances (LD)
    const caDistLd = parseFloatOrNull(r.caDist);
    const caDistAu = caDistLd !== null ? Math.round((caDistLd / LD_PER_AU) * 100000) / 100000 : null;
    const moidAu = parseFloatOrNull(r.moid);
    const vInfKmS = parseFloatOrNull(r.vInf);
    const rating = parseFloatOrNull(r.rating);

    const estDiameterMinM = hMag !== null ? estimateDiameterMeters(hMag, 0.25) : 12;
    const estDiameterMaxM = hMag !== null ? estimateDiameterMeters(hMag, 0.05) : 28;

    const encounterDistAu = clamp(caDistAu ?? moidAu ?? 0.03, 0.0005, 0.15);
    const encounterOffsetDays = (hashString01(`enc:${tdes}`) - 0.35) * 14;
    const encounterMs = nowMs + encounterOffsetDays * 86_400_000;
    const vRel = vInfKmS ?? 12.5;

    const orbitFan: OrbitalElementsSample[] = [];
    for (let k = -3; k <= 3; k++) {
      orbitFan.push(buildEncounterOrbit(tdes, encounterMs, nowMs, vRel, encounterDistAu, k));
    }

    // Priority: high neoScore, close caDistLd, high phaScore / rating
    let priority = neoScore * 1.2 + phaScore * 1.8 + (rating ?? 0) * 25;
    if (caDistLd !== null) {
      priority += clamp(60 / Math.max(caDistLd, 0.25), 0, 120);
    } else if (moidAu !== null && moidAu < 0.05) {
      priority += 25;
    }

    parsed.push({
      priority,
      item: {
        tdes,
        raDeg: parseScoutRaDeg(r.ra),
        decDeg: parseScoutDecDeg(r.dec),
        neoScore,
        phaScore,
        geocentricScore,
        arcHours,
        nObs,
        hMag,
        estDiameterMinM,
        estDiameterMaxM,
        caDistLd: caDistLd !== null ? Math.round(caDistLd * 100) / 100 : null,
        caDistAu,
        vInfKmS: vInfKmS !== null ? Math.round(vInfKmS * 100) / 100 : null,
        rating: rating !== null ? Math.round(rating) : null,
        lastRun: normalizeIsoDate(r.lastRun),
        orbitFan,
      },
    });
  }

  return parsed
    .sort((a, b) => b.priority - a.priority)
    .slice(0, 15)
    .map((p) => p.item);
}

interface JplCadResponse {
  fields?: string[];
  data?: Array<Array<string | number | null>>;
}

function parseCadDate(cd: string): string {
  // Format: "2026-Dec-09 02:57"
  const months: Record<string, string> = {
    Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06',
    Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12',
  };
  const m = cd.trim().match(/^(\d{4})-([A-Za-z]{3})-(\d{2})\s+(\d{2}):(\d{2})(?::(\d{2}))?/);
  if (m) {
    const mon = months[m[2]] ?? '01';
    const sec = m[6] ?? '00';
    return `${m[1]}-${mon}-${m[3]}T${m[4]}:${m[5]}:${sec}Z`;
  }
  return normalizeIsoDate(cd);
}

export async function fetchCloseApproaches(): Promise<CloseApproachEvent[]> {
  const res = await fetchJson<JplCadResponse>(
    'https://ssd-api.jpl.nasa.gov/cad.api?dist-max=0.05&date-min=now&date-max=%2B14',
    7000,
  );
  const fields = res.fields ?? [];
  const rows = res.data ?? [];
  const idx = (name: string) => fields.indexOf(name);

  const iDes = idx('des');
  const iFull = idx('fullname');
  const iCd = idx('cd');
  const iDist = idx('dist');
  const iVRel = idx('v_rel');
  const iH = idx('h');

  const nowMs = Date.now();
  const events: CloseApproachEvent[] = [];

  for (const row of rows) {
    const des = iDes >= 0 ? String(row[iDes] ?? '').trim() : '';
    const cdRaw = iCd >= 0 ? String(row[iCd] ?? '').trim() : '';
    const distAu = iDist >= 0 ? parseFloatOrNull(row[iDist]) : null;
    if (!des || distAu === null) continue;

    const fullname =
      iFull >= 0 && row[iFull] ? String(row[iFull]).trim() : `(${des})`;
    const closeApproachTime = parseCadDate(cdRaw);
    const vRelKmS = (iVRel >= 0 ? parseFloatOrNull(row[iVRel]) : null) ?? 12.0;
    const hMag = iH >= 0 ? parseFloatOrNull(row[iH]) : null;
    const distLd = Math.round(distAu * LD_PER_AU * 100) / 100;
    const estDiameterM = estimateDiameterMeters(hMag, 0.14);

    const encounterMs = Date.parse(closeApproachTime) || nowMs;
    const orbit = buildEncounterOrbit(des, encounterMs, nowMs, vRelKmS, distAu, 0);

    events.push({
      des,
      fullname,
      closeApproachTime,
      distAu: Math.round(distAu * 100000) / 100000,
      distLd,
      vRelKmS: Math.round(vRelKmS * 100) / 100,
      hMag: hMag !== null ? Math.round(hMag * 100) / 100 : null,
      estDiameterM,
      orbit,
    });
  }

  return events.sort((a, b) => Date.parse(a.closeApproachTime) - Date.parse(b.closeApproachTime));
}

interface Ll2Response {
  results?: Array<{
    id?: string;
    name?: string;
    net?: string;
    status?: { abbrev?: string; name?: string };
    launch_service_provider?: { name?: string };
    rocket?: { configuration?: { full_name?: string; name?: string } };
    mission?: { description?: string };
    pad?: {
      name?: string;
      latitude?: string | number | null;
      longitude?: string | number | null;
      location?: { name?: string };
    };
  }>;
}

const LAUNCHES_KV_KEY = 'launches:v1';
const LAUNCHES_TTL_MS = 60 * 60 * 1000; // 60 minutes (well under LL2's 15 req/hr limit)

export async function fetchUpcomingLaunches(env?: Env): Promise<RocketLaunchEvent[]> {
  if (env) {
    const cached = await readCached<RocketLaunchEvent[]>(env, LAUNCHES_KV_KEY);
    if (cached && Date.now() - cached.updatedAt < LAUNCHES_TTL_MS && cached.data.length > 0) {
      return cached.data;
    }
  }

  let res: Ll2Response | null = null;
  try {
    res = await fetchJson<Ll2Response>(
      'https://ll.thespacedevs.com/2.2.0/launch/upcoming/?limit=8',
      6000,
    );
  } catch {
    try {
      res = await fetchJson<Ll2Response>(
        'https://lldev.thespacedevs.com/2.2.0/launch/upcoming/?limit=8',
        6000,
      );
    } catch {
      res = null;
    }
  }
  const launches: RocketLaunchEvent[] = [];

  for (const r of res?.results ?? []) {
    const lat = parseFloatOrNull(r.pad?.latitude);
    const lon = parseFloatOrNull(r.pad?.longitude);
    if (lat === null || lon === null) continue;

    launches.push({
      id: r.id ?? `ll2-${launches.length}`,
      name: (r.name ?? 'Upcoming Launch').trim(),
      provider: r.launch_service_provider?.name ?? 'Spaceflight Provider',
      vehicle: r.rocket?.configuration?.full_name ?? r.rocket?.configuration?.name ?? 'Orbital Rocket',
      status: r.status?.abbrev ?? r.status?.name ?? 'TBD',
      net: normalizeIsoDate(r.net),
      padName: r.pad?.name ?? 'Launch Pad',
      locationName: r.pad?.location?.name ?? 'Spaceport',
      lat: Math.round(lat * 10000) / 10000,
      lon: Math.round(lon * 10000) / 10000,
      missionDescription: r.mission?.description
        ? r.mission.description.slice(0, 260)
        : undefined,
    });
  }

  // Secondary fallback: RocketLaunch.Live keyless JSON if both LL2 endpoints were throttled
  if (launches.length === 0) {
    try {
      const rll = await fetchJson<{
        result?: Array<{
          id?: number;
          name?: string;
          t0?: string | null;
          win_open?: string | null;
          sort_date?: string | null;
          provider?: { name?: string };
          vehicle?: { name?: string };
          pad?: { name?: string; location?: { name?: string; state?: string; country?: string } };
          launch_description?: string;
        }>;
      }>('https://fdo.rocketlaunch.live/json/launches/next/5', 6000);
      const padCoords: Array<[RegExp, number, number]> = [
        [/cape canaveral|kennedy|slc-40|lc-39/i, 28.5623, -80.5774],
        [/vandenberg|slc-4e/i, 34.6321, -120.6106],
        [/starbase|boca chica/i, 25.9972, -97.1561],
        [/wallops|mars/i, 37.8337, -75.4881],
        [/mahia|rocket lab/i, -39.2615, 177.8649],
        [/kourou|guiana/i, 5.2322, -52.7693],
        [/baikonur/i, 45.9646, 63.3052],
        [/jiuquan/i, 40.9606, 100.2983],
        [/wenchang/i, 19.6145, 110.951],
        [/xichang/i, 28.246, 102.0266],
        [/taiyuan/i, 38.8491, 111.608],
        [/tanegashima/i, 30.4009, 130.9777],
        [/sriharikota|satish dhawan/i, 13.7199, 80.2304],
      ];
      for (const item of rll.result ?? []) {
        const loc = `${item.pad?.name ?? ''} ${item.pad?.location?.name ?? ''}`;
        const matched = padCoords.find(([re]) => re.test(loc));
        const lat = matched ? matched[1] : 28.5623;
        const lon = matched ? matched[2] : -80.5774;
        const net = item.t0 ?? item.win_open ?? (item.sort_date ? new Date(Number(item.sort_date) * 1000).toISOString() : new Date(Date.now() + 86_400_000).toISOString());
        launches.push({
          id: `rll-${item.id ?? launches.length}`,
          name: (item.name ?? 'Upcoming Launch').trim(),
          provider: item.provider?.name ?? 'Spaceflight Provider',
          vehicle: item.vehicle?.name ?? 'Orbital Rocket',
          status: 'Go',
          net: normalizeIsoDate(net),
          padName: item.pad?.name ?? 'Launch Pad',
          locationName: item.pad?.location?.name ?? 'Spaceport',
          lat,
          lon,
          missionDescription: item.launch_description?.slice(0, 260),
        });
      }
    } catch {
      // ignore fallback failure
    }
  }

  if (env && launches.length > 0) {
    await writeCached(env, LAUNCHES_KV_KEY, launches, 7200);
  }

  return launches;
}
