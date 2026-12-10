import type { SatelliteCatalogResponse, SatelliteGP } from '../../../shared/types.ts';
import { fetchText } from '../env.ts';

interface RawTleEntry {
  name: string;
  line1: string;
  line2: string;
}

function parseTleExponentField(field: string): number {
  const s = field.trim();
  if (!s) return 0;
  // Format like " 15276-3", "-12345-4", "00000+0", "+12345-5"
  const m = s.match(/^([+-]?)(\d+)([+-]\d+)$/);
  if (!m) {
    const n = Number(s);
    return Number.isFinite(n) ? n : 0;
  }
  const sign = m[1] === '-' ? -1 : 1;
  const mantissa = Number(`0.${m[2]}`);
  const exp = Number(m[3]);
  const val = sign * mantissa * Math.pow(10, exp);
  return Number.isFinite(val) ? val : 0;
}

function parseTleEpochToIso(epochField: string): string {
  const s = epochField.trim();
  const yy = Number(s.slice(0, 2));
  const dayOfYear = Number(s.slice(2));
  if (!Number.isFinite(yy) || !Number.isFinite(dayOfYear)) {
    return new Date().toISOString();
  }
  const fullYear = yy < 57 ? 2000 + yy : 1900 + yy;
  const jan1Ms = Date.UTC(fullYear, 0, 1, 0, 0, 0);
  const ms = jan1Ms + (dayOfYear - 1) * 86_400_000;
  return new Date(ms).toISOString();
}

function formatObjectId(intlDesig: string): string {
  const s = intlDesig.trim();
  if (s.length < 5) return s || 'UNKNOWN';
  const yy = Number(s.slice(0, 2));
  if (!Number.isFinite(yy)) return s;
  const year = yy < 57 ? 2000 + yy : 1900 + yy;
  return `${year}-${s.slice(2)}`;
}

function parseRawTleText(text: string): RawTleEntry[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);

  const entries: RawTleEntry[] = [];
  for (let i = 0; i < lines.length - 2; ) {
    const l0 = lines[i];
    const l1 = lines[i + 1];
    const l2 = lines[i + 2];
    if (l1.startsWith('1 ') && l2.startsWith('2 ') && l1.length >= 68 && l2.length >= 68) {
      entries.push({
        name: l0.trim(),
        line1: l1.trim(),
        line2: l2.trim(),
      });
      i += 3;
    } else {
      i += 1;
    }
  }
  return entries;
}

function toSatelliteGP(
  entry: RawTleEntry,
  category: SatelliteGP['category'],
  hero: boolean,
): SatelliteGP | null {
  const { name, line1, line2 } = entry;
  const norad = Number(line1.slice(2, 7).trim());
  const norad2 = Number(line2.slice(2, 7).trim());
  if (!Number.isFinite(norad) || norad <= 0 || norad !== norad2) return null;

  const inclination = Number(line2.slice(8, 16).trim());
  const raan = Number(line2.slice(17, 25).trim());
  const eccentricity = Number(`0.${line2.slice(26, 33).trim()}`);
  const argPericenter = Number(line2.slice(34, 42).trim());
  const meanAnomaly = Number(line2.slice(43, 51).trim());
  const meanMotion = Number(line2.slice(52, 63).trim());

  if (
    !Number.isFinite(inclination) ||
    !Number.isFinite(raan) ||
    !Number.isFinite(eccentricity) ||
    !Number.isFinite(argPericenter) ||
    !Number.isFinite(meanAnomaly) ||
    !Number.isFinite(meanMotion) ||
    meanMotion <= 0
  ) {
    return null;
  }

  return {
    OBJECT_NAME: name,
    OBJECT_ID: formatObjectId(line1.slice(9, 17)),
    NORAD_CAT_ID: norad,
    EPOCH: parseTleEpochToIso(line1.slice(18, 32)),
    MEAN_MOTION: meanMotion,
    ECCENTRICITY: eccentricity,
    INCLINATION: inclination,
    RA_OF_ASC_NODE: raan,
    ARG_OF_PERICENTER: argPericenter,
    MEAN_ANOMALY: meanAnomaly,
    BSTAR: parseTleExponentField(line1.slice(53, 61)),
    MEAN_MOTION_DOT: Number(line1.slice(33, 43).trim()) || 0,
    MEAN_MOTION_DDOT: parseTleExponentField(line1.slice(44, 52)),
    tleLine1: line1,
    tleLine2: line2,
    category,
    hero,
  };
}

function isTelescopeName(name: string): boolean {
  return /\b(HST|HUBBLE|CHANDRA|FERMI|SWIFT|JWST|JAMES WEBB|XMM|TESS|NUSTAR|XRISM|INTEGRAL|CHEOPS)\b/i.test(
    name,
  );
}

function isHeroVisual(name: string, norad: number): boolean {
  return (
    norad === 20580 || // HST
    norad === 25544 || // ISS
    norad === 48274 || // CSS Tianhe
    isTelescopeName(name)
  );
}

function evenlySample<T>(list: T[], targetCount: number): T[] {
  if (list.length <= targetCount) return list;
  const out: T[] = [];
  const step = list.length / targetCount;
  for (let i = 0; i < targetCount; i++) {
    out.push(list[Math.floor(i * step)]);
  }
  return out;
}

const CELESTRAK_BASE = 'https://celestrak.org/NORAD/elements/gp.php';

export async function fetchSatelliteCatalog(
  previousSatellites?: SatelliteGP[],
): Promise<SatelliteCatalogResponse> {
  const groups = [
    { key: 'stations', url: `${CELESTRAK_BASE}?GROUP=stations&FORMAT=tle`, timeoutMs: 8000 },
    { key: 'visual', url: `${CELESTRAK_BASE}?GROUP=visual&FORMAT=tle`, timeoutMs: 8000 },
    { key: 'weather', url: `${CELESTRAK_BASE}?GROUP=weather&FORMAT=tle`, timeoutMs: 8000 },
    { key: 'gps-ops', url: `${CELESTRAK_BASE}?GROUP=gps-ops&FORMAT=tle`, timeoutMs: 8000 },
    { key: 'starlink', url: `${CELESTRAK_BASE}?GROUP=starlink&FORMAT=tle`, timeoutMs: 12000 },
  ] as const;

  // Fetch sequentially with a brief pause so CelesTrak never rate-limits concurrent edge requests
  const settled: PromiseSettledResult<string>[] = [];
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    try {
      const text = await fetchText(g.url, g.timeoutMs);
      settled.push({ status: 'fulfilled', value: text });
    } catch (reason) {
      settled.push({ status: 'rejected', reason });
    }
    if (i < groups.length - 1) {
      await new Promise((r) => setTimeout(r, 140));
    }
  }

  const byNorad = new Map<number, SatelliteGP>();

  const addSat = (sat: SatelliteGP | null) => {
    if (!sat) return;
    if (!byNorad.has(sat.NORAD_CAT_ID)) {
      byNorad.set(sat.NORAD_CAT_ID, sat);
    }
  };

  const fallbackCategory = (cats: SatelliteGP['category'][]) => {
    if (!previousSatellites) return;
    for (const sat of previousSatellites) {
      if (cats.includes(sat.category)) addSat(sat);
    }
  };

  // 1. Stations (all, hero = true)
  if (settled[0].status === 'fulfilled') {
    const entries = parseRawTleText(settled[0].value);
    for (const e of entries) {
      addSat(toSatelliteGP(e, 'station', true));
    }
  } else {
    fallbackCategory(['station']);
  }

  // 2. Visual (top ~65 brightest, promoting telescopes / HST so they're never truncated)
  if (settled[1].status === 'fulfilled') {
    const entries = parseRawTleText(settled[1].value);
    const telescopes = entries.filter((e) => isTelescopeName(e.name));
    const others = entries.filter((e) => !isTelescopeName(e.name));
    const ordered = [...telescopes, ...others].slice(0, 65);
    for (const e of ordered) {
      const norad = Number(e.line1.slice(2, 7).trim());
      const isTel = isTelescopeName(e.name);
      addSat(
        toSatelliteGP(
          e,
          isTel ? 'telescope' : 'visual',
          isHeroVisual(e.name, norad),
        ),
      );
    }
  } else {
    fallbackCategory(['telescope', 'visual']);
  }

  // 3. Weather (top ~35: prioritize GOES / NOAA / METOP / HIMAWARI)
  if (settled[2].status === 'fulfilled') {
    const entries = parseRawTleText(settled[2].value);
    const iconic = entries.filter((e) =>
      /\b(GOES|NOAA|METOP|HIMAWARI|METEOSAT|SUOMI|JPSS)\b/i.test(e.name),
    );
    const rest = entries.filter(
      (e) => !/\b(GOES|NOAA|METOP|HIMAWARI|METEOSAT|SUOMI|JPSS)\b/i.test(e.name),
    );
    const selected = [...iconic, ...rest].slice(0, 35);
    for (const e of selected) {
      addSat(toSatelliteGP(e, 'weather', false));
    }
  } else {
    fallbackCategory(['weather']);
  }

  // 4. GPS Ops (top ~24)
  if (settled[3].status === 'fulfilled') {
    const entries = parseRawTleText(settled[3].value).slice(0, 24);
    for (const e of entries) {
      addSat(toSatelliteGP(e, 'gnss', false));
    }
  } else {
    fallbackCategory(['gnss']);
  }

  // 5. Starlink (evenly sampled ~140 across full constellation shell)
  if (settled[4].status === 'fulfilled') {
    const entries = evenlySample(parseRawTleText(settled[4].value), 140);
    for (const e of entries) {
      addSat(toSatelliteGP(e, 'starlink', false));
    }
  } else {
    fallbackCategory(['starlink']);
  }

  // Guarantee ISS (NORAD 25544) via WhereTheISS.at live TLE if CelesTrak stations was throttled
  if (!byNorad.has(25544)) {
    try {
      const issText = await fetchText(
        'https://api.wheretheiss.at/v1/satellites/25544/tles?format=text',
        6000,
      );
      const issLines = issText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (issLines.length >= 2 && issLines[0].startsWith('1 ') && issLines[1].startsWith('2 ')) {
        addSat(
          toSatelliteGP(
            { name: 'ISS (ZARYA)', line1: issLines[0], line2: issLines[1] },
            'station',
            true,
          ),
        );
      }
    } catch {
      // Keep best-effort catalog
    }
  }

  const satellites = Array.from(byNorad.values());
  return {
    generatedAt: new Date().toISOString(),
    count: satellites.length,
    satellites,
  };
}
