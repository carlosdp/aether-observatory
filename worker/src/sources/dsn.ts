import type { DsnLink, DsnResponse } from '../../../shared/types.ts';
import { fetchText, parseFloatOrNull } from '../env.ts';

interface StationMeta {
  code: string;
  name: string;
  lat: number;
  lon: number;
}

const STATIONS: Record<string, StationMeta> = {
  gdscc: { code: 'gdscc', name: 'Goldstone', lat: 35.4267, lon: -116.89 },
  mdscc: { code: 'mdscc', name: 'Madrid', lat: 40.4314, lon: -4.2481 },
  cdscc: { code: 'cdscc', name: 'Canberra', lat: -35.4014, lon: 148.9817 },
};

const SPACECRAFT_NAMES: Record<string, string> = {
  VGR1: 'VOYAGER 1',
  VGR2: 'VOYAGER 2',
  JWST: 'JWST',
  MRO: 'MARS RECON ORBITER',
  M20: 'PERSEVERANCE',
  MSL: 'CURIOSITY',
  MVN: 'MAVEN',
  M01O: 'MARS ODYSSEY',
  MEX: 'MARS EXPRESS',
  TGO: 'EXOMARS TGO',
  JNO: 'JUNO',
  NHPC: 'NEW HORIZONS',
  PSYC: 'PSYCHE',
  LUCY: 'LUCY',
  ORX: 'OSIRIS-APEX',
  EC: 'EUROPA CLIPPER',
  EURC: 'EUROPA CLIPPER',
  EUCL: 'EUCLID',
  PSP: 'PARKER SOLAR PROBE',
  SOLO: 'SOLAR ORBITER',
  STA: 'STEREO-A',
  SOHO: 'SOHO',
  ACE: 'ACE',
  WIND: 'WIND',
  DSCO: 'DSCOVR',
  LRO: 'LRO',
  TESS: 'TESS',
  CHDR: 'CHANDRA',
  IXPE: 'IXPE',
  CAP: 'CAPSTONE',
  KPLO: 'DANURI',
  EMM: 'HOPE MARS',
  BEPI: 'BEPICOLOMBO',
  JUIC: 'JUICE',
  HERA: 'HERA',
  BIOS: 'BIOSENTINEL',
  MMX: 'MMX',
  SPHX: 'SPHEREX',
  IMAP: 'IMAP',
  ESCAPADE: 'ESCAPADE',
};

function parseXmlAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z_][\w:-]*)\s*=\s*"([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tag)) !== null) {
    attrs[m[1]] = m[2];
  }
  return attrs;
}

function positiveOrNull(raw: string | undefined): number | null {
  const n = parseFloatOrNull(raw);
  if (n === null || n < 0) return null;
  return n;
}

function friendlySpacecraftName(code: string): string {
  const key = code.trim().toUpperCase();
  return SPACECRAFT_NAMES[key] ?? (key || 'UNKNOWN');
}

export async function fetchDsn(): Promise<DsnResponse> {
  const xml = await fetchText('https://eyes.nasa.gov/dsn/data/dsn.xml', 7000);
  const links: DsnLink[] = [];

  let currentStation: StationMeta = STATIONS.gdscc;
  const tokenRe = /<station\b[^>]*\/?>|<dish\b[^>]*>[\s\S]*?<\/dish>/gi;
  let tokenMatch: RegExpExecArray | null;

  while ((tokenMatch = tokenRe.exec(xml)) !== null) {
    const chunk = tokenMatch[0];

    if (chunk.toLowerCase().startsWith('<station')) {
      const attrs = parseXmlAttributes(chunk);
      const code = (attrs.name ?? '').toLowerCase();
      if (STATIONS[code]) {
        currentStation = STATIONS[code];
      } else if (code) {
        currentStation = {
          code,
          name: attrs.friendlyName || code.toUpperCase(),
          lat: 0,
          lon: 0,
        };
      }
      continue;
    }

    // Parse <dish ...>...</dish>
    const openEnd = chunk.indexOf('>');
    if (openEnd === -1) continue;
    const dishAttrs = parseXmlAttributes(chunk.slice(0, openEnd + 1));
    const inner = chunk.slice(openEnd + 1);

    const dishName = dishAttrs.name ?? 'DSS';
    const azimuthDeg = parseFloatOrNull(dishAttrs.azimuthAngle) ?? 0;
    const elevationDeg = parseFloatOrNull(dishAttrs.elevationAngle) ?? 0;

    const upSignals = [...inner.matchAll(/<upSignal\b[^>]*\/?>/gi)].map((m) =>
      parseXmlAttributes(m[0]),
    );
    const downSignals = [...inner.matchAll(/<downSignal\b[^>]*\/?>/gi)].map((m) =>
      parseXmlAttributes(m[0]),
    );
    const targets = [...inner.matchAll(/<target\b[^>]*\/?>/gi)].map((m) =>
      parseXmlAttributes(m[0]),
    );

    for (const target of targets) {
      const rawTargetName = (target.name ?? '').trim();
      const targetId = (target.id ?? '').trim();
      const upRange = positiveOrNull(target.uplegRange);
      const downRange = positiveOrNull(target.downlegRange);
      const rangeKm = downRange ?? upRange;
      const rtltSeconds = positiveOrNull(target.rtlt);

      // Match upSignal/downSignal for this target (or fall back to first signal on dish)
      const matchedDown =
        downSignals.find(
          (s) => (s.spacecraft ?? '').toUpperCase() === rawTargetName.toUpperCase(),
        ) ?? downSignals[0];
      const matchedUp =
        upSignals.find(
          (s) => (s.spacecraft ?? '').toUpperCase() === rawTargetName.toUpperCase(),
        ) ?? upSignals[0];

      const downActive =
        matchedDown?.active === 'true' &&
        (matchedDown.signalType ?? 'none').toLowerCase() !== 'none';
      const upActive =
        matchedUp?.active === 'true' &&
        (matchedUp.signalType ?? 'none').toLowerCase() !== 'none';
      const active = downActive || upActive;

      // Filter out dummy maintenance targets (e.g. target="DSN" id="99" with no link/range)
      if (
        (!rawTargetName || rawTargetName.toUpperCase() === 'DSN') &&
        !active &&
        rangeKm === null
      ) {
        continue;
      }

      const downlinkRateBps = matchedDown
        ? positiveOrNull(matchedDown.dataRate)
        : null;
      const uplinkPowerKw = matchedUp ? positiveOrNull(matchedUp.power) : null;

      links.push({
        stationCode: currentStation.code,
        stationName: currentStation.name,
        stationLat: currentStation.lat,
        stationLon: currentStation.lon,
        dishName,
        azimuthDeg: Math.round(azimuthDeg * 100) / 100,
        elevationDeg: Math.round(elevationDeg * 100) / 100,
        targetName: friendlySpacecraftName(rawTargetName),
        targetId: targetId || rawTargetName,
        rtltSeconds: rtltSeconds !== null ? Math.round(rtltSeconds * 100) / 100 : null,
        downlinkRateBps:
          downlinkRateBps !== null && downlinkRateBps > 0
            ? Math.round(downlinkRateBps)
            : null,
        uplinkPowerKw:
          uplinkPowerKw !== null && uplinkPowerKw > 0
            ? Math.round(uplinkPowerKw * 100) / 100
            : null,
        rangeKm: rangeKm !== null ? Math.round(rangeKm) : null,
        active,
      });
    }
  }

  // Sort active links first, then by greatest range (Voyager / deep space prominence)
  links.sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    return (b.rangeKm ?? 0) - (a.rangeKm ?? 0);
  });

  return {
    generatedAt: new Date().toISOString(),
    links,
  };
}
