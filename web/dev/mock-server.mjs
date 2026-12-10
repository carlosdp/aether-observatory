#!/usr/bin/env node
/**
 * Aether Observatory — offline mock of the Worker API.
 *
 *   npm run build && npm run dev:mock        → http://localhost:8787
 *   npm run dev:mock  +  npm run dev         → Vite HMR on :5173 proxying /api here
 *
 * Serves the production bundle from ../worker/public (when present) plus
 * synthetic-but-plausible payloads for every endpoint in shared/types.ts,
 * so the UI can be developed and screenshot-tested without network access
 * or a deployed Worker. Failure testing:
 *   /api/mock-mode?set=empty   every endpoint answers with an empty payload
 *   /api/mock-mode?set=fail    every endpoint answers HTTP 503
 * Environment: PORT, MOCK_MODE, and MOCK_ROOT (serve a bundle from another
 * directory, e.g. a scratch `vite build --outDir` while iterating).
 */
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT || 8787);
const ROOT = process.env.MOCK_ROOT
  ? join(resolve(process.env.MOCK_ROOT), '/')
  : fileURLToPath(new URL('../../worker/public/', import.meta.url));
const SRC_PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const DEG = Math.PI / 180;

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const iso = (ms) => new Date(ms).toISOString();
const wrap = (d) => ((d % 360) + 360) % 360;

// ── TLE synthesis ────────────────────────────────────────────────────────
function checksum(line) {
  let s = 0;
  for (const c of line) {
    if (c >= '0' && c <= '9') s += Number(c);
    else if (c === '-') s += 1;
  }
  return s % 10;
}

function tle(norad, name, inc, raan, ecc, argp, ma, mm, epochMs) {
  const d = new Date(epochMs);
  const yy = String(d.getUTCFullYear() % 100).padStart(2, '0');
  const start = Date.UTC(d.getUTCFullYear(), 0, 1);
  const doy = (epochMs - start) / 86400000 + 1;
  const day = doy.toFixed(8).padStart(12, '0');
  const sat = String(norad).padStart(5, '0');
  let l1 = `1 ${sat}U 24001A   ${yy}${day}  .00002000  00000-0  30000-4 0  999`;
  l1 += checksum(l1);
  const f = (v, w, p) => v.toFixed(p).padStart(w, ' ');
  const e = String(Math.round(ecc * 1e7)).padStart(7, '0');
  let l2 = `2 ${sat} ${f(inc, 8, 4)} ${f(wrap(raan), 8, 4)} ${e} ${f(wrap(argp), 8, 4)} ${f(wrap(ma), 8, 4)} ${f(mm, 11, 8)}    1`;
  l2 += checksum(l2);
  return { name, l1, l2 };
}

function buildTle(now) {
  const r = rng(11);
  const sats = [];
  const add = (norad, name, inc, mm, category, hero, ecc = 0.0005) => {
    const t = tle(norad, name, inc, r() * 360, ecc, r() * 360, r() * 360, mm, now - 3600_000 * (2 + r() * 20));
    sats.push({
      OBJECT_NAME: name,
      OBJECT_ID: `2024-${String(norad % 1000).padStart(3, '0')}A`,
      NORAD_CAT_ID: norad,
      EPOCH: iso(now - 3600_000 * 6),
      MEAN_MOTION: mm,
      ECCENTRICITY: ecc,
      INCLINATION: inc,
      RA_OF_ASC_NODE: 0,
      ARG_OF_PERICENTER: 0,
      MEAN_ANOMALY: 0,
      BSTAR: 0.00003,
      MEAN_MOTION_DOT: 0.00002,
      MEAN_MOTION_DDOT: 0,
      tleLine1: t.l1,
      tleLine2: t.l2,
      category,
      hero,
    });
  };
  add(25544, 'ISS (ZARYA)', 51.64, 15.4982, 'station', true);
  add(48274, 'CSS (TIANHE)', 41.47, 15.6021, 'station', true);
  add(20580, 'HST', 28.47, 15.2301, 'telescope', true);
  add(43013, 'NOAA 20', 98.74, 14.1955, 'weather', true);
  add(37849, 'SUOMI NPP', 98.72, 14.1954, 'weather', true);
  add(41866, 'GOES 16', 0.04, 1.00271, 'weather', false, 0.0001);
  add(51850, 'GOES 18', 0.03, 1.0027, 'weather', false, 0.0001);
  add(44713, 'CHEOPS', 98.2, 14.57, 'telescope', false);
  for (let i = 0; i < 46; i++) add(30000 + i, `VISUAL ${i + 1}`, 30 + r() * 70, 13.4 + r() * 2.2, 'visual', false, r() * 0.01);
  for (let i = 0; i < 205; i++) add(55000 + i, `STARLINK-${3000 + i}`, r() < 0.7 ? 53.05 : r() < 0.5 ? 70 : 97.6, 15.06 + (r() - 0.5) * 0.2, 'starlink', false);
  for (let i = 0; i < 31; i++) add(40000 + i, `GPS BIIF-${i + 1}`, 55 + (r() - 0.5) * 2, 2.00565, 'gnss', false, 0.004);
  return { generatedAt: iso(now), count: sats.length, satellites: sats };
}

// ── snapshot ─────────────────────────────────────────────────────────────
function sunLongitude(now) {
  const n = now / 86400000 + 2440587.5 - 2451545.0;
  const g = (357.528 + 0.9856003 * n) * DEG;
  return wrap(280.46 + 0.9856474 * n + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g));
}

/** Orbit that crosses Earth's current heliocentric position (node at Earth). */
function crossingOrbit(r, earthLon, offsetDeg = 0) {
  const a = 1.15 + r() * 1.5;
  const e = Math.min(0.75, Math.max(0.2, 1 - (0.55 + r() * 0.4) / a));
  const outbound = r() < 0.5 ? 1 : -1;
  const cosNu = Math.max(-1, Math.min(1, ((a * (1 - e * e)) / 0.985 - 1) / e));
  const nu = outbound * Math.acos(cosNu);
  const E = 2 * Math.atan2(Math.sqrt(1 - e) * Math.sin(nu / 2), Math.sqrt(1 + e) * Math.cos(nu / 2));
  const M = E - e * Math.sin(E);
  const om = wrap(earthLon + offsetDeg);
  return { aAu: a, e, iDeg: 2 + r() * 16, omDeg: om, wDeg: wrap((-nu / DEG)), maDeg: wrap(M / DEG) };
}

function hash01(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 100000) / 100000;
}

const clampN = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * Mirrors the Worker's `buildEncounterOrbit`: a plausible heliocentric orbit
 * that meets Earth at `encounterMs`, expressed at `now`. Objects built this
 * way sit a few hundredths of an AU from Earth — i.e. *inside* the magnified
 * globe at true scale, which is exactly the case the orrery's near-Earth lens
 * has to handle.
 */
function encounterOrbit(seed, encounterMs, now, vRelKmS, distAu, fanOffset = 0) {
  const h1 = hash01(`a:${seed}`);
  const h2 = hash01(`e:${seed}`);
  const h3 = hash01(`i:${seed}`);
  const h4 = hash01(`sign:${seed}`);
  const vFactor = clampN((vRelKmS - 5) / 25, 0, 1);
  const a = clampN(0.92 + h1 * 1.35 + fanOffset * 0.045, 0.78, 2.55);
  const minE = Math.abs(1 - 1 / a) + 0.06;
  const e = clampN(Math.max(minE, 0.16 + 0.34 * vFactor + (h2 - 0.5) * 0.18 + fanOffset * 0.018), 0.12, 0.72);
  const iDeg = clampN(2.5 + vFactor * 18 + h3 * 12 + fanOffset * 0.9, 1, 38);
  const q = a * (1 - e);
  const Q = a * (1 + e);
  const rTarget = clampN(1 + (h4 > 0.5 ? distAu : -distAu), q + 0.02, Q - 0.02);
  const cosNu = clampN(((a * (1 - e * e)) / rTarget - 1) / e, -0.99, 0.99);
  const nu = (h4 > 0.5 ? 1 : -1) * Math.acos(cosNu);
  const earthLon = wrap(sunLongitude(encounterMs) + 180);
  const E = 2 * Math.atan2(Math.sqrt(1 - e) * Math.sin(nu / 2), Math.sqrt(1 + e) * Math.cos(nu / 2));
  const maEncounter = (E - e * Math.sin(E)) / DEG;
  const n = 0.9856076686 / Math.pow(a, 1.5);
  return {
    aAu: a, e, iDeg,
    omDeg: wrap(earthLon + fanOffset * 1.4),
    wDeg: wrap(-nu / DEG + fanOffset * 0.8),
    maDeg: wrap(maEncounter + (n * (now - encounterMs)) / 86400000),
  };
}

function buildSnapshot(now) {
  const r = rng(Math.floor(now / 300000));
  const rs = rng(7); // stable across polls
  const H = 3600_000;
  const earthLon = wrap(sunLongitude(now) + 180);

  const places = [
    ['62 km SSE of Kimbe, Papua New Guinea', -6.0, 150.5], ['Kermadec Islands region', -30.2, -177.8], ['34 km W of Illapel, Chile', -31.6, -71.5],
    ['Off the east coast of Honshu, Japan', 38.1, 142.6], ['14 km NE of Ridgecrest, CA', 35.7, -117.5], ['Southern Alaska', 61.3, -150.1],
    ['Banda Sea', -6.7, 129.9], ['Hindu Kush region, Afghanistan', 36.5, 70.9], ['Central Turkey', 38.3, 37.9], ['South Sandwich Islands', -58.4, -26.3],
    ['Near the coast of Nicaragua', 12.1, -87.4], ['Tonga', -20.5, -174.3], ['Iceland region', 63.9, -22.2], ['Vanuatu', -16.9, 168.1],
  ];
  const earthquakes = [];
  for (let i = 0; i < 52; i++) {
    const p = places[Math.floor(rs() * places.length)];
    const mag = i === 0 ? 6.4 : i < 4 ? 5 + rs() * 0.9 : 2.5 + Math.pow(rs(), 2.2) * 2.6;
    earthquakes.push({
      id: `us${7000 + i}`, title: `M ${mag.toFixed(1)} - ${p[0]}`, place: p[0], mag: Number(mag.toFixed(1)),
      lat: p[1] + (rs() - 0.5) * 9, lon: p[2] + (rs() - 0.5) * 9, depthKm: 5 + rs() * 120,
      time: iso(now - rs() * 23.5 * H), tsunami: i === 0,
    });
  }

  const naturalEvents = [];
  const fires = [[-12, -55], [-8, -62], [38.5, -121], [-33, 150], [61, 105], [5, 20], [-15, 130], [34, -118.5], [40, -8]];
  fires.forEach(([la, lo], i) => {
    for (let k = 0; k < 3; k++) naturalEvents.push({ id: `EONET_F${i}${k}`, title: 'Wildfire', category: 'wildfires', lat: la + (rs() - 0.5) * 5, lon: lo + (rs() - 0.5) * 6, time: iso(now - rs() * 20 * H) });
  });
  [['Kilauea', 19.42, -155.29], ['Etna', 37.75, 15.0], ['Popocatépetl', 19.02, -98.62], ['Semeru', -8.11, 112.92], ['Sakurajima', 31.58, 130.66]].forEach(([n, la, lo], i) =>
    naturalEvents.push({ id: `EONET_V${i}`, title: `${n} Volcano`, category: 'volcanoes', lat: la, lon: lo, time: iso(now - rs() * 20 * H) }),
  );
  [['Tropical Cyclone Dana', 15.5, 132.4], ['Cyclone Idris', -17.2, 62.8], ['Storm Olwen', 48, -28]].forEach(([n, la, lo], i) =>
    naturalEvents.push({ id: `EONET_S${i}`, title: n, category: 'severeStorms', lat: la, lon: lo, time: iso(now - rs() * 12 * H), magnitudeValue: 85, magnitudeUnit: 'kts' }),
  );

  const fireballs = [
    { id: 'fb1', time: iso(now - 7.4 * H), lat: 44.2, lon: -111.6, altKm: 38.5, velKmS: 18.2, impactEnergyKt: 0.34 },
    { id: 'fb2', time: iso(now - 15.1 * H), lat: -22.8, lon: 14.3, altKm: 31.0, velKmS: 22.9, impactEnergyKt: 1.2 },
  ];

  // auroral ovals around the geomagnetic poles
  const points = [];
  const oval = (poleLat, poleLon, sign) => {
    for (let lon = 0; lon < 360; lon += 1) {
      for (let lat = 45; lat <= 89; lat += 1) {
        const la = sign * lat;
        const dLon = (lon - poleLon) * DEG;
        const cosd = Math.sin(la * DEG) * Math.sin(poleLat * DEG) + Math.cos(la * DEG) * Math.cos(poleLat * DEG) * Math.cos(dLon);
        const colat = Math.acos(Math.max(-1, Math.min(1, cosd))) / DEG;
        const centre = 21 + 4 * Math.cos(dLon + 2.2);
        const prob = 86 * Math.exp(-Math.pow((colat - centre) / 3.4, 2)) * (0.55 + 0.45 * Math.sin(lon * 0.09 + 1));
        if (prob >= 8) points.push([lon, la, Math.round(prob)]);
      }
    }
  };
  oval(80.7, -72.7, 1);
  oval(-80.7, 107.3, -1);

  const flares24h = [
    { id: 'FLR-1', beginTime: iso(now - 19.2 * H), peakTime: iso(now - 19.0 * H), classType: 'C6.8', flux: 6.8e-6, region: '4301' },
    { id: 'FLR-2', beginTime: iso(now - 9.6 * H), peakTime: iso(now - 9.4 * H), classType: 'M2.4', flux: 2.4e-5, region: '4305' },
    { id: 'FLR-3', beginTime: iso(now - 2.3 * H), peakTime: iso(now - 2.1 * H), classType: 'M1.1', flux: 1.1e-5, region: '4305' },
  ];
  const spaceWeather = {
    kpIndex: 5.33, kpStatus: 'Minor Storm', solarWindSpeedKmS: 612, solarWindDensity: 8.4, imfBzNt: -7.6,
    xrayClass: 'C3.2', xrayFlux: 3.2e-6, flares24h,
    activeCmes: [
      { id: 'CME-1', startTime: iso(now - 26 * H), speedKmS: 820, halfAngleDeg: 42, latitudeDeg: 6, longitudeDeg: -8, earthDirected: true, estimatedArrival: iso(now + 22 * H) },
      { id: 'CME-2', startTime: iso(now - 9 * H), speedKmS: 540, halfAngleDeg: 26, latitudeDeg: -14, longitudeDeg: 118, earthDirected: false },
    ],
    radioBlackoutLevel: 1, geomagneticStormLevel: 1,
  };

  const gcnDefs = [
    ['GRB 261209A', 'GRB', 'Fermi GBM', 0.6, 4.2], ['EP261209a', 'XRAY', 'Einstein Probe', 1.4, 0.05], ['IceCube-261208A', 'NEUTRINO', 'IceCube', 3.1, 0.9],
    ['GRB 261208C', 'GRB', 'Swift BAT', 5.5, 0.05], ['GRB 261208B', 'GRB', 'SVOM ECLAIRs', 8.2, 0.2], ['FRB 20261208A', 'FRB', 'CHIME', 10.4, 0.3],
    ['EP261208b', 'XRAY', 'Einstein Probe', 13.3, 0.04], ['GRB 261208A', 'GRB', 'Fermi GBM', 16.9, 6.8], ['S261208ab', 'GW', 'LIGO/Virgo/KAGRA', 18.0, null],
    ['GRB 261207D', 'GRB', 'GECAM', 21.2, 2.4], ['SN 2026abc', 'OPTICAL', 'ZTF', 22.5, 0.001],
  ];
  const events = gcnDefs.map(([eventId, kind, mission, ageH, err], i) => ({
    id: `GCN-${46440 - i}`, circularId: 46440 - i, eventId, kind, mission,
    subject: `${eventId}: ${mission} detection`, summary: `${mission} triggered and located ${eventId}.`,
    time: iso(now - ageH * H), raDeg: rs() * 360, decDeg: Math.asin(rs() * 2 - 1) / DEG, errorRadiusDeg: err, coordsEstimated: i === 7,
  }));
  events[8].raDeg = null;
  events[8].decDeg = null;

  const gravitationalWaves = [
    { id: 'S261209f', time: iso(now - 4.4 * H), farHz: 2.1e-9, classification: 'BBH', significant: true, isMock: false, raDeg: 196, decDeg: -24, arcLengthDeg: 62, arcWidthDeg: 9, positionAngleDeg: 34 },
    { id: 'S261208ab', time: iso(now - 18 * H), farHz: 6.0e-8, classification: 'NSBH', significant: false, isMock: false, raDeg: 48, decDeg: 41, arcLengthDeg: 96, arcWidthDeg: 14, positionAngleDeg: 118 },
  ];
  const classes = ['SNIa', 'SNII', 'AGN', 'SLSN', 'TDE'];
  const opticalTransients = Array.from({ length: 26 }, (_, i) => ({
    id: `ZTF26ab${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + ((i * 7) % 26))}xq`, survey: 'ZTF · ALeRCE',
    classification: classes[i % classes.length], probability: 0.45 + rs() * 0.5, raDeg: rs() * 360, decDeg: -30 + rs() * 110,
    magnitude: 17 + rs() * 3, time: iso(now - rs() * 22 * H),
  }));

  // NEOCP names and pass distances in the style of a real Scout night
  const scoutDefs = [
    ['ZTF10ID', 0.1, 96], ['Sar3033', 0.4, 100], ['C0WEP15', 0.9, 88], ['P12xA4b', 1.6, 93], ['A11pL9q', 2.8, 71], ['X87611', 4.2, 64],
    ['CE5Y7R2', 6.5, 82], ['ST26L08', 9.8, 55], ['P22fQ1c', 14, 47], ['ZTF0Qr2', 22, 60], ['A12bM3x', null, 38], ['C45TN71', 31, 33],
  ];
  const scoutCandidates = scoutDefs.map(([tdes, caDistLd, neoScore], i) => {
    const vInf = 6 + rs() * 14;
    const encounterMs = now + (hash01(`enc:${tdes}`) - 0.35) * 14 * 86400000;
    const distAu = clampN((caDistLd ?? 12) * 0.00257, 0.0005, 0.15);
    const dMin = 6 + rs() * 30;
    return {
      tdes, raDeg: rs() * 360, decDeg: -40 + rs() * 80, neoScore, phaScore: Math.round(rs() * 30), geocentricScore: Math.round(rs() * 8),
      arcHours: 1 + rs() * 20, nObs: 4 + Math.round(rs() * 18), hMag: 24 + rs() * 4, estDiameterMinM: Math.round(dMin), estDiameterMaxM: Math.round(dMin * 2.2),
      caDistLd, caDistAu: caDistLd === null ? null : caDistLd * 0.00257, vInfKmS: Number(vInf.toFixed(1)), rating: i === 0 ? 1 : 0, lastRun: iso(now - rs() * 3 * H),
      orbitFan: [-3, -2, -1, 0, 1, 2, 3].map((k) => encounterOrbit(tdes, encounterMs, now, vInf, distAu, k)),
    };
  });
  const closeApproaches = Array.from({ length: 13 }, (_, i) => {
    const distLd = 0.7 + i * 1.45 + rs() * 1.2;
    const des = `2026 X${String.fromCharCode(65 + i)}${1 + Math.round(rs() * 8)}`;
    const vRel = 5 + rs() * 16;
    const when = now + (0.05 + rs() * 0.95) * 14 * 24 * H;
    return {
      des, fullname: `(${des})`, closeApproachTime: iso(when), distAu: distLd * 0.00257, distLd: Number(distLd.toFixed(2)), vRelKmS: vRel, hMag: 23 + rs() * 5,
      estDiameterM: Math.round(6 + rs() * 140), orbit: encounterOrbit(des, when, now, vRel, distLd * 0.00257),
    };
  });

  const launches = [
    { id: 'l1', name: 'Falcon 9 Block 5 | Starlink Group 12-4', provider: 'SpaceX', vehicle: 'Falcon 9', status: 'Go', net: iso(now + 2.24 * H), padName: 'SLC-40', locationName: 'Cape Canaveral SFS, FL, USA', lat: 28.5618, lon: -80.577 },
    { id: 'l2', name: 'Falcon 9 Block 5 | NROL-171', provider: 'SpaceX', vehicle: 'Falcon 9', status: 'Success', net: iso(now - 5.1 * H), padName: 'SLC-4E', locationName: 'Vandenberg SFB, CA, USA', lat: 34.632, lon: -120.611 },
    { id: 'l3', name: 'Long March 2D | Yaogan 44', provider: 'CASC', vehicle: 'Long March 2D', status: 'Success', net: iso(now - 11.8 * H), padName: 'LC-9', locationName: 'Jiuquan, China', lat: 40.958, lon: 100.291 },
    { id: 'l4', name: 'Electron | Owl Stretches the Sky', provider: 'Rocket Lab', vehicle: 'Electron', status: 'TBC', net: iso(now + 19.5 * H), padName: 'LC-1B', locationName: 'Mahia Peninsula, New Zealand', lat: -39.262, lon: 177.865 },
    { id: 'l5', name: 'Ariane 62 | Sentinel-1D', provider: 'Arianespace', vehicle: 'Ariane 62', status: 'Go', net: iso(now + 30 * H), padName: 'ELA-4', locationName: 'Kourou, French Guiana', lat: 5.256, lon: -52.787 },
  ];

  const timeline24h = [];
  earthquakes.filter((q) => q.mag >= 3.2).forEach((q) =>
    timeline24h.push({ id: q.id, time: q.time, category: 'quake', label: `M${q.mag.toFixed(1)}`, detail: q.place, severity: q.mag >= 6 ? 3 : q.mag >= 4.5 ? 2 : 1, lat: q.lat, lon: q.lon }),
  );
  events.forEach((g) =>
    timeline24h.push({ id: g.id, time: g.time, category: g.kind === 'GW' ? 'gw' : 'gcn', label: g.eventId, detail: g.mission, severity: g.kind === 'OPTICAL' ? 1 : 2, raDeg: g.raDeg ?? undefined, decDeg: g.decDeg ?? undefined }),
  );
  gravitationalWaves.forEach((g) => timeline24h.push({ id: g.id, time: g.time, category: 'gw', label: g.id, detail: `${g.classification} merger candidate`, severity: 3, raDeg: g.raDeg, decDeg: g.decDeg }));
  flares24h.forEach((f) => timeline24h.push({ id: f.id, time: f.peakTime, category: 'flare', label: `${f.classType} FLARE`, detail: `Active region ${f.region}`, severity: f.classType.startsWith('M') ? 3 : 1 }));
  fireballs.forEach((f) => timeline24h.push({ id: f.id, time: f.time, category: 'fireball', label: 'FIREBALL', detail: `${f.impactEnergyKt} kt over ${f.lat.toFixed(1)}°, ${f.lon.toFixed(1)}°`, severity: 2, lat: f.lat, lon: f.lon }));
  launches.filter((l) => Date.parse(l.net) < now).forEach((l) => timeline24h.push({ id: l.id, time: l.net, category: 'launch', label: 'LIFTOFF', detail: l.name, severity: 2, lat: l.lat, lon: l.lon }));
  naturalEvents.filter((e) => e.category !== 'wildfires').forEach((e) => timeline24h.push({ id: e.id, time: e.time, category: 'natural', label: e.title.toUpperCase(), detail: e.category, severity: 1, lat: e.lat, lon: e.lon }));
  timeline24h.push({ id: 'ca0', time: iso(now - 6.6 * H), category: 'asteroid', label: closeApproaches[0].des, detail: `${closeApproaches[0].distLd.toFixed(1)} LD close approach`, severity: 2 });
  timeline24h.sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
  void r;

  return {
    generatedAt: iso(now), windowHours: 24,
    sourceStatus: { usgs: 'ok', eonet: 'ok', swpc: 'ok', gcn: 'ok', gracedb: 'ok', alerce: 'stale', scout: 'ok', cad: 'ok', launches: 'ok' },
    earth: { earthquakes, naturalEvents, fireballs, aurora: { observationTime: iso(now - 600000), forecastTime: iso(now + 1800000), points, maxProbability: 86 }, spaceWeather },
    gcn: { events, gravitationalWaves, opticalTransients },
    asteroids: { scoutCandidates, closeApproaches },
    launches, timeline24h,
  };
}

function buildDsn(now) {
  const st = { gdscc: ['Goldstone', 35.4267, -116.89], mdscc: ['Madrid', 40.4314, -4.248], cdscc: ['Canberra', -35.4014, 148.9817] };
  const mk = (code, dish, az, el, target, rtlt, rate) => ({
    stationCode: code, stationName: st[code][0], stationLat: st[code][1], stationLon: st[code][2], dishName: dish, azimuthDeg: az, elevationDeg: el,
    targetName: target, targetId: target.replace(/\s/g, '').slice(0, 5), rtltSeconds: rtlt, downlinkRateBps: rate, uplinkPowerKw: 18, rangeKm: rtlt * 149896, active: true,
  });
  return {
    generatedAt: iso(now),
    links: [
      mk('gdscc', 'DSS14', 248, 34, 'VOYAGER 1', 83160, 160), mk('gdscc', 'DSS26', 132, 58, 'JWST', 10.2, 28e6), mk('gdscc', 'DSS24', 101, 22, 'PSYCHE', 2710, 2e5),
      mk('mdscc', 'DSS63', 205, 47, 'MRO', 1890, 3e6), mk('mdscc', 'DSS63', 205, 47, 'MAVEN', 1890, 5e5), mk('mdscc', 'DSS56', 78, 31, 'EUROPA CLIPPER', 4020, 8e4),
      mk('cdscc', 'DSS43', 312, 41, 'VOYAGER 2', 69840, 160), mk('cdscc', 'DSS36', 28, 66, 'NEW HORIZONS', 34100, 2000),
    ],
  };
}

/** Mirrors the Worker: live SDO extreme-UV channels interleaved with the latest Roman releases, nothing else. */
function buildGallery(now) {
  const sun = (code, title, subtitle) => ({
    id: `live-sdo-aia-${code}`, title, subtitle, observatory: `NASA SDO · AIA ${Number(code)} Å EUV`, kind: 'live-sun',
    imageUrl: `/api/mock-img/sun.svg?c=${code}`, capturedAt: iso(now), credit: 'NASA/SDO & the AIA, EVE, and HMI science teams',
    raDeg: null, decDeg: null, distanceLabel: '1 AU · 8.3 light-min',
  });
  const roman = (id, title, subtitle, hue, date, raDeg, decDeg, distanceLabel, observatory = 'Nancy Grace Roman · WFI') => ({
    id: `roman-release-${id}`, title, subtitle, observatory, kind: 'roman', imageUrl: `/api/mock-img/nebula.svg?h=${hue}`,
    capturedAt: date, credit: 'NASA, STScI, Roman Science Team', raDeg, decDeg, distanceLabel,
  });
  const euv = [
    sun('171', 'Quiet Corona · Extreme UV 171 Å', 'Live Fe IX emission tracing million-degree coronal loops along the Sun’s magnetic field.'),
    sun('193', 'Coronal Holes · Extreme UV 193 Å', 'Live Fe XII emission: dark coronal holes are the source of the fast solar wind.'),
    sun('304', 'Chromosphere & Prominences · Extreme UV 304 Å', 'Live He II emission showing filaments and prominences at 50,000 K.'),
    sun('211', 'Active Magnetic Regions · Extreme UV 211 Å', 'Live Fe XIV emission isolating hotter, magnetically active regions at 2,000,000 K.'),
  ];
  const releases = [
    roman('carina', 'Carina Nebula Complex', 'Billion-pixel infrared mosaic revealing star-forming pillars and the Gum 31 bubble.', 24, '2026-12-07T00:00:00Z', 161.26, -59.68, '7,500 light-years'),
    roman('galcen', 'Galactic Center · 300 Million Stars', 'Wide-field infrared mosaic across the dense core of our Milky Way galaxy.', 38, '2026-12-08T00:00:00Z', 266.42, -29.01, '26,000 light-years'),
    roman('abell3128', 'Abell 3128 Galaxy Cluster', 'Deep wide-field survey revealing gravitationally lensed galaxies and dark matter structure.', 215, '2026-12-04T00:00:00Z', 52.5, -52.6, '800 million light-years'),
    roman('untargeted', 'First Coronagraph Light', 'Starlight suppression test of the Coronagraph Instrument technology demonstration.', 280, '2026-12-03T00:00:00Z', null, null, 'Sun–Earth L2 · 1.5M km', 'Nancy Grace Roman · CGI Coronagraph'),
  ];
  const items = [];
  for (let i = 0; i < Math.max(euv.length, releases.length); i++) {
    if (i < euv.length) items.push(euv[i]);
    if (i < releases.length) items.push(releases[i]);
  }
  return { generatedAt: iso(now), items };
}

// ── procedural stand-in imagery (SVG) ────────────────────────────────────
function svgSun() {
  const r = rng(3);
  let loops = '';
  for (let i = 0; i < 70; i++) {
    const a = r() * Math.PI * 2;
    const d = 300 + r() * 500;
    const x = 1024 + Math.cos(a) * d;
    const y = 1024 + Math.sin(a) * d;
    loops += `<ellipse cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" rx="${(30 + r() * 120).toFixed(0)}" ry="${(14 + r() * 60).toFixed(0)}" transform="rotate(${(r() * 180).toFixed(0)} ${x.toFixed(0)} ${y.toFixed(0)})" fill="none" stroke="#ffe9a8" stroke-opacity="${(0.15 + r() * 0.5).toFixed(2)}" stroke-width="${(3 + r() * 9).toFixed(1)}"/>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="2048" height="2048" viewBox="0 0 2048 2048"><defs><radialGradient id="g" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#f6c65a"/><stop offset="0.7" stop-color="#c8801c"/><stop offset="0.79" stop-color="#8a4a0a"/><stop offset="0.8" stop-color="#3a1c04"/><stop offset="1" stop-color="#000"/></radialGradient><filter id="b"><feGaussianBlur stdDeviation="5"/></filter></defs><rect width="2048" height="2048" fill="#000"/><circle cx="1024" cy="1024" r="1024" fill="url(#g)"/><g filter="url(#b)">${loops}</g></svg>`;
}

function svgEarth() {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="2048" height="2048" viewBox="0 0 2048 2048"><defs><radialGradient id="g" cx="42%" cy="40%" r="62%"><stop offset="0" stop-color="#6fb4e8"/><stop offset="0.6" stop-color="#1c4f8f"/><stop offset="1" stop-color="#04112a"/></radialGradient><filter id="b"><feGaussianBlur stdDeviation="14"/></filter></defs><rect width="2048" height="2048" fill="#000"/><circle cx="1024" cy="1024" r="1000" fill="url(#g)"/><g filter="url(#b)" fill="#fff" fill-opacity="0.75"><ellipse cx="760" cy="620" rx="330" ry="90" transform="rotate(-18 760 620)"/><ellipse cx="1260" cy="900" rx="420" ry="80" transform="rotate(12 1260 900)"/><ellipse cx="900" cy="1380" rx="380" ry="110" transform="rotate(-8 900 1380)"/><ellipse cx="1380" cy="1500" rx="240" ry="70" transform="rotate(24 1380 1500)"/></g><g fill="#3d7a4a" fill-opacity="0.8" filter="url(#b)"><ellipse cx="820" cy="900" rx="170" ry="260" transform="rotate(14 820 900)"/><ellipse cx="1050" cy="1500" rx="150" ry="250" transform="rotate(-10 1050 1500)"/></g></svg>`;
}

function svgNebula(hue) {
  const r = rng(hue + 1);
  let blobs = '';
  let stars = '';
  for (let i = 0; i < 26; i++) {
    blobs += `<ellipse cx="${(r() * 3840).toFixed(0)}" cy="${(r() * 2160).toFixed(0)}" rx="${(300 + r() * 900).toFixed(0)}" ry="${(200 + r() * 600).toFixed(0)}" fill="hsl(${(hue + (r() - 0.5) * 70).toFixed(0)} ${(60 + r() * 30).toFixed(0)}% ${(22 + r() * 34).toFixed(0)}%)" fill-opacity="${(0.25 + r() * 0.4).toFixed(2)}"/>`;
  }
  for (let i = 0; i < 420; i++) {
    stars += `<circle cx="${(r() * 3840).toFixed(0)}" cy="${(r() * 2160).toFixed(0)}" r="${(0.8 + Math.pow(r(), 4) * 7).toFixed(1)}" fill="#fff" fill-opacity="${(0.4 + r() * 0.6).toFixed(2)}"/>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="3840" height="2160" viewBox="0 0 3840 2160"><defs><filter id="b" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="110"/></filter></defs><rect width="3840" height="2160" fill="#03050d"/><g filter="url(#b)">${blobs}</g>${stars}</svg>`;
}

// ── HTTP ─────────────────────────────────────────────────────────────────
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ico': 'image/x-icon',
};

const EMPTY = {
  '/api/snapshot': { generatedAt: new Date().toISOString(), windowHours: 24, sourceStatus: {} },
  '/api/tle': { generatedAt: '', count: 0, satellites: [] },
  '/api/dsn': { generatedAt: '', links: [] },
  '/api/gallery': { generatedAt: '', items: [] },
};

let mode = process.env.MOCK_MODE || 'ok'; // ok | empty | fail

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
  const path = url.pathname;
  const send = (code, body, type = 'application/json') => {
    res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
    res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };
  try {
    if (path === '/api/mock-mode') {
      mode = url.searchParams.get('set') || mode;
      return send(200, { mode });
    }
    if (path.startsWith('/api/mock-img/')) {
      const name = path.slice('/api/mock-img/'.length);
      const svg = name === 'sun.svg' ? svgSun() : name === 'earth.svg' ? svgEarth() : svgNebula(Number(url.searchParams.get('h') || 260));
      return send(200, svg, 'image/svg+xml');
    }
    if (path.startsWith('/api/')) {
      if (mode === 'fail') return send(503, { error: 'mock outage' });
      if (mode === 'empty') return send(200, EMPTY[path] ?? {});
      const now = Date.now();
      if (path === '/api/snapshot') return send(200, buildSnapshot(now));
      if (path === '/api/tle') return send(200, buildTle(now));
      if (path === '/api/dsn') return send(200, buildDsn(now));
      if (path === '/api/gallery') return send(200, buildGallery(now));
      if (path === '/api/health') return send(200, { ok: true, updatedAt: iso(now), counts: {} });
      return send(404, { error: 'not found' });
    }
    // static: built bundle first, then web/public for textures during development
    const rel = normalize(path === '/' ? '/index.html' : path).replace(/^(\.\.[/\\])+/, '');
    for (const base of [ROOT, SRC_PUBLIC]) {
      const file = join(base, rel);
      if (!file.startsWith(base)) continue;
      try {
        const s = await stat(file);
        if (s.isFile()) return send(200, await readFile(file), MIME[extname(file)] ?? 'application/octet-stream');
      } catch {
        /* try next root */
      }
    }
    send(404, 'not found', 'text/plain');
  } catch (err) {
    send(500, { error: String(err) });
  }
});

server.listen(PORT, () => {
  console.log(`[aether mock] http://localhost:${PORT}  (mode: ${mode}; static from ${ROOT})`);
});
