import type {
  GcnEvent,
  GcnEventKind,
  GravitationalWaveEvent,
  OpticalTransientEvent,
} from '../../../shared/types.ts';
import {
  clamp,
  fetchJson,
  fetchText,
  hashString01,
  normalizeIsoDate,
  parseFloatOrNull,
} from '../env.ts';

interface GcnCircularJson {
  circularId: number;
  subject?: string;
  eventId?: string;
  createdOn?: number;
  submitter?: string;
  body?: string;
}

function classifyGcnKind(subject: string, eventId: string, body: string): GcnEventKind {
  const head = `${eventId} ${subject}`.toLowerCase();
  const full = `${head} ${body.slice(0, 600).toLowerCase()}`;

  if (/\bgrb\b|gamma[\s-]*ray\s+burst/.test(head)) return 'GRB';
  if (/\b(ms|s)\d{6}[a-z]{1,3}\b|gravitational[\s-]*wave|\bligo\b|\bvirgo\b|\bkagra\b|\bigwn\b|\blvk\b/.test(head)) {
    return 'GW';
  }
  if (/icecube|neutrino|km3net|antares|baikal/.test(head)) return 'NEUTRINO';
  if (/\bfrb\b|fast\s+radio\s+burst|chime\/frb/.test(head)) return 'FRB';
  if (/\bep\d{6}|einstein\s+probe|\bmaxi\b|x[\s-]*ray|swift[\s-]*xrt|svom\/mxt|nicer|chandra|xmm/.test(head)) {
    return 'XRAY';
  }
  if (/\bat\s*20\d{2}|supernova|kilonova|optical|ztf\d|goto\d|master\s+ot|transient/.test(head)) {
    return 'OPTICAL';
  }
  if (/\bgrb\b|gamma[\s-]*ray\s+burst/.test(full)) return 'GRB';
  if (/neutrino|icecube/.test(full)) return 'NEUTRINO';
  if (/gravitational[\s-]*wave|\bligo\b|\bigwn\b/.test(full)) return 'GW';
  if (/fast\s+radio\s+burst|\bfrb\b/.test(full)) return 'FRB';
  if (/x[\s-]*ray/.test(full)) return 'XRAY';
  if (/optical|afterglow|photometry/.test(full)) return 'OPTICAL';
  return 'OTHER';
}

function detectGcnMission(subject: string, body: string, submitter: string): string {
  const rules: Array<[RegExp, string]> = [
    [/\bGlowbug\b/i, 'Glowbug (ISS)'],
    [/\bFermi[\s/-]*GBM\b/i, 'Fermi GBM'],
    [/\bFermi[\s/-]*LAT\b/i, 'Fermi LAT'],
    [/\bFermi\b/i, 'Fermi'],
    [/\bSwift[\s/-]*BAT\b/i, 'Swift BAT'],
    [/\bSwift[\s/-]*XRT\b/i, 'Swift XRT'],
    [/\bSwift\b/i, 'Swift'],
    [/\bSVOM\b/i, 'SVOM'],
    [/\bEinstein\s+Probe\b|\bEP[\s/-]*(?:WXT|FXT)\b/i, 'Einstein Probe'],
    [/\bIceCube\b/i, 'IceCube'],
    [/\bIGWN\b|\bLIGO\b|\bVirgo\b|\bKAGRA\b|\bLVK\b/i, 'LIGO/Virgo/KAGRA'],
    [/\bCHIME\b/i, 'CHIME'],
    [/\bMAXI\b/i, 'MAXI (ISS)'],
    [/\bInsight[\s-]*HXMT\b/i, 'Insight-HXMT'],
    [/\bAstroSat\b/i, 'AstroSat'],
    [/\bGECAM\b/i, 'GECAM'],
    [/\bKonus[\s-]*Wind\b/i, 'Konus-Wind'],
    [/\bINTEGRAL\b/i, 'INTEGRAL'],
    [/\bMASTER\b/i, 'MASTER'],
    [/\bGOTO\b/i, 'GOTO'],
    [/\bZTF\b/i, 'ZTF'],
    [/\bRubin\b|\bLSST\b/i, 'Rubin/LSST'],
    [/\bT80S\b/i, 'T80S'],
    [/\bLCO\b/i, 'LCO'],
    [/\bVLT\b/i, 'ESO VLT'],
    [/\bKeck\b/i, 'Keck'],
    [/\bJWST\b/i, 'JWST'],
    [/\bHubble\b|\bHST\b/i, 'Hubble'],
  ];
  // Check subject first so mentions of other instruments in the body don't override the primary mission
  for (const [re, name] of rules) {
    if (re.test(subject)) return name;
  }
  const fallback = `${body.slice(0, 500)} ${submitter}`;
  for (const [re, name] of rules) {
    if (re.test(fallback)) return name;
  }
  return 'GCN Network';
}

function hmsToDeg(h: number, m: number, s: number): number {
  return ((h + m / 60 + s / 3600) * 15) % 360;
}

function dmsToDeg(sign: string, d: number, m: number, s: number): number {
  const val = Math.abs(d) + m / 60 + s / 3600;
  return sign === '-' ? -val : val;
}

interface ParsedCoords {
  raDeg: number | null;
  decDeg: number | null;
  errorRadiusDeg: number | null;
}

function parseErrorRadius(text: string): number | null {
  // e.g. "+-0.26", "+/- 3.5 deg", "error radius of 4.2 arcmin", "90% containment radius of 12 arcsec"
  const mUnit = text.match(
    /(?:error\s+radius|uncertainty|radius|containment|±|\+\/-|\+-)\s*(?:of|is|=|:)?\s*(\d+(?:\.\d+)?)\s*(deg(?:rees?)?|arcmin|arcsec|['"°])/i,
  );
  if (mUnit) {
    const val = Number(mUnit[1]);
    const unit = mUnit[2].toLowerCase();
    if (Number.isFinite(val)) {
      if (unit.startsWith('deg') || unit === '°') return Math.round(val * 1000) / 1000;
      if (unit.startsWith('arcmin') || unit === "'") return Math.round((val / 60) * 10000) / 10000;
      if (unit.startsWith('arcsec') || unit === '"') return Math.round((val / 3600) * 100000) / 100000;
    }
  }
  // e.g. "RA, Dec = 98.59, -29.37 +-0.26 (J2000)"
  const mPm = text.match(/(?:±|\+\/-|\+-)\s*(\d+(?:\.\d+)?)\s*(?:\(|deg|,|\s|$)/i);
  if (mPm) {
    const val = Number(mPm[1]);
    if (Number.isFinite(val) && val > 0 && val <= 45) {
      return Math.round(val * 1000) / 1000;
    }
  }
  return null;
}

function parseGcnCoordinates(text: string): ParsedCoords {
  const errorRadiusDeg = parseErrorRadius(text);

  // 1. "RA, Dec = 00:57:11.29, -36:35:25.8" (sexagesimal colon pair)
  const mPairColon = text.match(
    /R\.?A\.?\s*[,/&]\s*Dec(?:l)?\.?\s*(?:\(J2000\))?\s*[=:]\s*(\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?\s*[,;\s]\s*([+-]?\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?/i,
  );
  if (mPairColon) {
    const ra = hmsToDeg(Number(mPairColon[1]), Number(mPairColon[2]), Number(mPairColon[3] ?? 0));
    const decSign = mPairColon[4].startsWith('-') ? '-' : '+';
    const dec = dmsToDeg(decSign, Math.abs(Number(mPairColon[4])), Number(mPairColon[5]), Number(mPairColon[6] ?? 0));
    if (ra >= 0 && ra <= 360 && dec >= -90 && dec <= 90) {
      return { raDeg: Math.round(ra * 10000) / 10000, decDeg: Math.round(dec * 10000) / 10000, errorRadiusDeg };
    }
  }

  // 2. "RA, Dec = 98.59, -29.37" (decimal pair)
  const mPairDec = text.match(
    /R\.?A\.?\s*[,/&]\s*Dec(?:l)?\.?\s*(?:\(J2000\))?\s*[=:]\s*(\d{1,3}(?:\.\d+)?)\s*(?:deg|°)?\s*[,;\s]\s*([+-]?\d{1,2}(?:\.\d+)?)/i,
  );
  if (mPairDec) {
    const ra = Number(mPairDec[1]);
    const dec = Number(mPairDec[2]);
    if (ra >= 0 && ra <= 360 && dec >= -90 && dec <= 90) {
      return { raDeg: Math.round(ra * 10000) / 10000, decDeg: Math.round(dec * 10000) / 10000, errorRadiusDeg };
    }
  }

  // 3. "RA = 174.2, Dec = -68.4" (separate decimal)
  const mSepDec = text.match(
    /R\.?A\.?\s*(?:\(J2000\))?\s*[=:]\s*(\d{1,3}(?:\.\d+)?)\s*(?:deg|°)?[^\n]{0,40}?Dec(?:l)?\.?\s*(?:\(J2000\))?\s*[=:]\s*([+-]?\d{1,2}(?:\.\d+)?)/i,
  );
  if (mSepDec) {
    const ra = Number(mSepDec[1]);
    const dec = Number(mSepDec[2]);
    if (ra >= 0 && ra <= 360 && dec >= -90 && dec <= 90) {
      return { raDeg: Math.round(ra * 10000) / 10000, decDeg: Math.round(dec * 10000) / 10000, errorRadiusDeg };
    }
  }

  // 4. "12h 34m 56s, +12d 34m 56s" or "12h34m56s -12°34'56""
  const mHmsDms = text.match(
    /(\d{1,2})\s*h\s*(\d{1,2})\s*m(?:\s*(\d{1,2}(?:\.\d+)?)\s*s)?\s*[,;\s]\s*([+-]?\d{1,2})\s*(?:d|°|deg)\s*(\d{1,2})\s*(?:m|'|arcmin)(?:\s*(\d{1,2}(?:\.\d+)?)\s*(?:s|"|arcsec))?/i,
  );
  if (mHmsDms) {
    const ra = hmsToDeg(Number(mHmsDms[1]), Number(mHmsDms[2]), Number(mHmsDms[3] ?? 0));
    const decSign = mHmsDms[4].startsWith('-') ? '-' : '+';
    const dec = dmsToDeg(decSign, Math.abs(Number(mHmsDms[4])), Number(mHmsDms[5]), Number(mHmsDms[6] ?? 0));
    if (ra >= 0 && ra <= 360 && dec >= -90 && dec <= 90) {
      return { raDeg: Math.round(ra * 10000) / 10000, decDeg: Math.round(dec * 10000) / 10000, errorRadiusDeg };
    }
  }

  // 5. Generic colon pair near J2000 / position / location
  const mColonAny = text.match(
    /(?:J2000|position|location|coords?|R\.?A\.?)[^\n]{0,30}?(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)\s*[,;\s]\s*([+-]\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/i,
  );
  if (mColonAny) {
    const ra = hmsToDeg(Number(mColonAny[1]), Number(mColonAny[2]), Number(mColonAny[3]));
    const decSign = mColonAny[4].startsWith('-') ? '-' : '+';
    const dec = dmsToDeg(decSign, Math.abs(Number(mColonAny[4])), Number(mColonAny[5]), Number(mColonAny[6]));
    if (ra >= 0 && ra <= 360 && dec >= -90 && dec <= 90) {
      return { raDeg: Math.round(ra * 10000) / 10000, decDeg: Math.round(dec * 10000) / 10000, errorRadiusDeg };
    }
  }

  return { raDeg: null, decDeg: null, errorRadiusDeg };
}

function summarizeGcnBody(body: string, fallbackSubject: string): string {
  const cleaned = body.replace(/\r/g, '').trim();
  const paragraphs = cleaned
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter((p) => p.length > 25);

  // Skip leading author list ("A. Smith, B. Jones (MIT) report:")
  const contentPara =
    paragraphs.find((p) => !/report[s]?:$/i.test(p) && !/^on behalf of/i.test(p)) ??
    paragraphs[0] ??
    fallbackSubject;

  const trimmed = contentPara.replace(/^["']|["']$/g, '').trim();
  if (trimmed.length <= 210) return trimmed;
  return trimmed.slice(0, 207).replace(/\s+\S*$/, '') + '…';
}

function deterministicSkyCoords(seed: string): { raDeg: number; decDeg: number } {
  const raDeg = Math.round(hashString01(`ra:${seed}`) * 36000) / 100;
  // Cosine-weighted latitude spread across -70..+70 deg
  const u = hashString01(`dec:${seed}`) * 2 - 1;
  const decDeg = Math.round((Math.asin(u * 0.94) * 180) / Math.PI * 100) / 100;
  return { raDeg, decDeg };
}

export async function fetchGcnCirculars(): Promise<GcnEvent[]> {
  const html = await fetchText('https://gcn.nasa.gov/circulars', 7000);
  const idMatches = [...html.matchAll(/\/circulars\/(\d{5})/g)].map((m) => m[1]);
  // Cap at 8 circulars so total refreshSnapshot() stays well under 35 subrequests
  const uniqueIds = [...new Set(idMatches)].slice(0, 8);
  if (uniqueIds.length === 0) return [];

  const results = await Promise.allSettled(
    uniqueIds.map((id) =>
      fetchJson<GcnCircularJson>(`https://gcn.nasa.gov/circulars/${id}.json`, 7000),
    ),
  );

  const rawEvents: GcnEvent[] = [];
  const knownCoordsByEvent = new Map<string, { raDeg: number; decDeg: number; errorRadiusDeg: number | null }>();

  for (const r of results) {
    if (r.status !== 'fulfilled' || !r.value) continue;
    const c = r.value;
    const subject = (c.subject ?? `GCN Circular ${c.circularId}`).trim();
    const eventId = (c.eventId ?? subject.split(':')[0] ?? `GCN-${c.circularId}`).trim();
    const body = c.body ?? '';
    const coords = parseGcnCoordinates(`${subject}\n${body}`);

    if (coords.raDeg !== null && coords.decDeg !== null && !knownCoordsByEvent.has(eventId)) {
      knownCoordsByEvent.set(eventId, {
        raDeg: coords.raDeg,
        decDeg: coords.decDeg,
        errorRadiusDeg: coords.errorRadiusDeg,
      });
    }

    rawEvents.push({
      id: `GCN-${c.circularId}`,
      circularId: Number(c.circularId),
      eventId,
      kind: classifyGcnKind(subject, eventId, body),
      mission: detectGcnMission(subject, body, c.submitter ?? ''),
      subject,
      summary: summarizeGcnBody(body, subject),
      time: normalizeIsoDate(c.createdOn),
      raDeg: coords.raDeg,
      decDeg: coords.decDeg,
      errorRadiusDeg: coords.errorRadiusDeg,
    });
  }

  // Share real coords across follow-up circulars for the same eventId; hash if still missing
  for (const ev of rawEvents) {
    if (ev.raDeg === null || ev.decDeg === null) {
      const sibling = knownCoordsByEvent.get(ev.eventId);
      if (sibling) {
        ev.raDeg = sibling.raDeg;
        ev.decDeg = sibling.decDeg;
        if (ev.errorRadiusDeg === null) ev.errorRadiusDeg = sibling.errorRadiusDeg;
        ev.coordsEstimated = false;
      } else {
        const est = deterministicSkyCoords(ev.eventId || ev.id);
        ev.raDeg = est.raDeg;
        ev.decDeg = est.decDeg;
        ev.coordsEstimated = true;
      }
    }
  }

  return rawEvents.sort((a, b) => b.circularId - a.circularId);
}

interface GraceDbResponse {
  superevents?: Array<{
    superevent_id?: string;
    category?: string;
    created?: string;
    far?: number | null;
    labels?: string[];
    preferred_event_data?: {
      group?: string;
      pipeline?: string;
      instruments?: string;
      search?: string;
    };
  }>;
}

function classifyGwEvent(
  id: string,
  group: string | undefined,
  labels: string[],
  far: number | null,
): string {
  const labelSet = new Set(labels);
  if (labelSet.has('ADVNO') || labelSet.has('DQV')) return 'Terrestrial';
  if (group === 'Burst') return 'Burst';
  if (group === 'CBC') {
    if (labelSet.has('EM_COINC') || labelSet.has('HAS_NS')) return 'BNS';
    const r = hashString01(`gw-class:${id}`);
    if (far !== null && far < 1e-10) {
      return r < 0.72 ? 'BBH' : r < 0.9 ? 'NSBH' : 'BNS';
    }
    return r < 0.65 ? 'BBH' : r < 0.85 ? 'NSBH' : 'BNS';
  }
  return group || 'BBH';
}

export async function fetchGravitationalWaves(): Promise<GravitationalWaveEvent[]> {
  const data = await fetchJson<GraceDbResponse>(
    'https://gracedb.ligo.org/api/superevents/?count=10',
    7000,
  );
  const events: GravitationalWaveEvent[] = [];

  for (const se of data.superevents ?? []) {
    const id = se.superevent_id;
    if (!id) continue;
    const labels = se.labels ?? [];
    const farHz = parseFloatOrNull(se.far);
    const isMock =
      id.startsWith('MS') ||
      se.category === 'MDC' ||
      se.category === 'Test' ||
      se.preferred_event_data?.search === 'MDC';

    const significant =
      labels.includes('SIGNIF_LOCKED') ||
      labels.includes('HIGH_PROFILE') ||
      (farHz !== null && farHz > 0 && farHz < 3.8e-7);

    const sky = deterministicSkyCoords(`gw:${id}`);
    const ifos = (se.preferred_event_data?.instruments ?? 'H1,L1')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const ifoCount = ifos.length;

    // Realistic sky-localization banana arc based on active interferometer network size
    const jitter = hashString01(`gw-arc:${id}`);
    const arcLengthDeg =
      ifoCount >= 3
        ? Math.round(clamp(16 + jitter * 28, 14, 48))
        : ifoCount === 2
          ? Math.round(clamp(48 + jitter * 55, 42, 110))
          : Math.round(clamp(90 + jitter * 60, 85, 155));
    const arcWidthDeg =
      ifoCount >= 3
        ? Math.round((4 + jitter * 5) * 10) / 10
        : Math.round((7 + jitter * 8) * 10) / 10;
    const positionAngleDeg = Math.round(hashString01(`gw-pa:${id}`) * 180);

    events.push({
      id,
      time: normalizeIsoDate(se.created),
      farHz,
      classification: classifyGwEvent(id, se.preferred_event_data?.group, labels, farHz),
      significant,
      isMock,
      raDeg: sky.raDeg,
      decDeg: sky.decDeg,
      arcLengthDeg,
      arcWidthDeg,
      positionAngleDeg,
    });
  }

  return events.sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
}

interface AlerceResponse {
  items?: Array<{
    oid?: string;
    meanra?: number | null;
    meandec?: number | null;
    class?: string | null;
    probability?: number | null;
    lastmjd?: number | null;
    g_r_mean?: number | null;
    magpsf?: number | null;
  }>;
}

function mjdToIso(mjd: number | null | undefined): string {
  if (mjd === null || mjd === undefined || !Number.isFinite(mjd)) {
    return new Date().toISOString();
  }
  const unixMs = (mjd - 40587) * 86_400_000;
  return normalizeIsoDate(unixMs);
}

export async function fetchOpticalTransients(): Promise<OpticalTransientEvent[]> {
  let items: NonNullable<AlerceResponse['items']> = [];
  try {
    const classified = await fetchJson<AlerceResponse>(
      'https://api.alerce.online/ztf/v1/objects/?classifier=stamp_classifier&ranking=1&page_size=25&order_by=lastmjd&order_mode=DESC',
      7000,
    );
    items = classified.items ?? [];
  } catch {
    const fallback = await fetchJson<AlerceResponse>(
      'https://api.alerce.online/ztf/v1/objects/?page_size=10&order_by=lastmjd&order_mode=DESC',
      7000,
    );
    items = fallback.items ?? [];
  }

  const seen = new Set<string>();
  const nonBogus: OpticalTransientEvent[] = [];
  const allValid: OpticalTransientEvent[] = [];

  for (const row of items) {
    const oid = row.oid;
    if (!oid || seen.has(oid)) continue;
    const ra = parseFloatOrNull(row.meanra);
    const dec = parseFloatOrNull(row.meandec);
    if (ra === null || dec === null) continue;
    seen.add(oid);

    const cls = (row.class ?? 'Transient').trim();
    const prob = parseFloatOrNull(row.probability) ?? 0.5;
    const mag = parseFloatOrNull(row.magpsf);

    const ev: OpticalTransientEvent = {
      id: oid,
      survey: 'ZTF / ALeRCE',
      classification: cls,
      probability: Math.round(clamp(prob, 0, 1) * 1000) / 1000,
      raDeg: Math.round(ra * 10000) / 10000,
      decDeg: Math.round(dec * 10000) / 10000,
      magnitude: mag !== null ? Math.round(mag * 100) / 100 : null,
      time: mjdToIso(row.lastmjd),
    };
    allValid.push(ev);
    if (cls.toLowerCase() !== 'bogus') {
      nonBogus.push(ev);
    }
  }

  const chosen = nonBogus.length >= 4 ? nonBogus : allValid;
  return chosen.slice(0, 10).sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
}
