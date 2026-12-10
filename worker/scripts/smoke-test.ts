import worker from '../src/index.ts';
import type { Env } from '../src/env.ts';
import type {
  DsnResponse,
  GalleryResponse,
  ObservatorySnapshot,
  SatelliteCatalogResponse,
} from '../../shared/types.ts';

const mockEnv: Env = {};
const pending: Array<Promise<unknown>> = [];
const mockCtx = {
  waitUntil(p: Promise<unknown>) {
    pending.push(p);
  },
  passThroughOnException() {},
  props: {},
} as unknown as ExecutionContext;

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`);
  }
}

async function run() {
  console.log('=== Aether Observatory Cosmic Relay Live Smoke Test ===\n');

  // 1. CORS Preflight
  const optRes = await worker.fetch(
    new Request('https://aether.local/api/snapshot', { method: 'OPTIONS' }),
    mockEnv,
    mockCtx,
  );
  assert(optRes.status === 204, `OPTIONS expected 204, got ${optRes.status}`);
  assert(optRes.headers.get('Access-Control-Allow-Origin') === '*', 'Missing CORS header on OPTIONS');
  console.log('[OK] OPTIONS /api/snapshot -> 204 + CORS');

  // 2. /api/snapshot
  const t0 = Date.now();
  const snapRes = await worker.fetch(
    new Request('https://aether.local/api/snapshot'),
    mockEnv,
    mockCtx,
  );
  assert(snapRes.status === 200, `/api/snapshot HTTP ${snapRes.status}`);
  assert(snapRes.headers.get('Access-Control-Allow-Origin') === '*', 'Missing CORS on /api/snapshot');
  const snapText = await snapRes.text();
  const snap = JSON.parse(snapText) as ObservatorySnapshot;
  console.log(`\n[OK] GET /api/snapshot (${Date.now() - t0} ms, ${(snapText.length / 1024).toFixed(1)} KB)`);
  console.log('  sourceStatus:', snap.sourceStatus);

  // Validate every snapshot slice
  console.log(`  earthquakes: ${snap.earth.earthquakes.length}`, snap.earth.earthquakes[0]);
  assert(snap.earth.earthquakes.length > 0, 'Expected live earthquakes > 0');

  console.log(`  naturalEvents: ${snap.earth.naturalEvents.length}`, snap.earth.naturalEvents[0]);
  assert(snap.earth.naturalEvents.length > 0, 'Expected live EONET naturalEvents > 0');

  console.log(`  fireballs: ${snap.earth.fireballs.length}`, snap.earth.fireballs[0]);
  assert(snap.earth.fireballs.length > 0, 'Expected live fireballs > 0');
  for (const fb of snap.earth.fireballs) {
    assert(fb.lat >= -90 && fb.lat <= 90 && fb.lon >= -180 && fb.lon <= 180, `Invalid fireball coords: ${JSON.stringify(fb)}`);
  }

  console.log(
    `  aurora: ${snap.earth.aurora.points.length} pts (maxProb=${snap.earth.aurora.maxProbability}, obs=${snap.earth.aurora.observationTime})`,
    'sample:',
    snap.earth.aurora.points[0],
  );
  assert(snap.earth.aurora.points.length <= 900, 'Aurora points must be downsampled <= 900');

  console.log('  spaceWeather:', {
    kpIndex: snap.earth.spaceWeather.kpIndex,
    kpStatus: snap.earth.spaceWeather.kpStatus,
    windKmS: snap.earth.spaceWeather.solarWindSpeedKmS,
    density: snap.earth.spaceWeather.solarWindDensity,
    imfBzNt: snap.earth.spaceWeather.imfBzNt,
    xrayClass: snap.earth.spaceWeather.xrayClass,
    flares24hCount: snap.earth.spaceWeather.flares24h.length,
    latestFlare: snap.earth.spaceWeather.flares24h[0],
    activeCmes: snap.earth.spaceWeather.activeCmes.length,
    R: snap.earth.spaceWeather.radioBlackoutLevel,
    G: snap.earth.spaceWeather.geomagneticStormLevel,
  });

  console.log(`  gcn.events: ${snap.gcn.events.length}`, snap.gcn.events.slice(0, 3).map((e) => ({
    id: e.id,
    eventId: e.eventId,
    kind: e.kind,
    mission: e.mission,
    ra: e.raDeg,
    dec: e.decDeg,
    err: e.errorRadiusDeg,
    est: e.coordsEstimated,
  })));
  assert(snap.gcn.events.length > 0, 'Expected live GCN events > 0');

  console.log(`  gcn.gravitationalWaves: ${snap.gcn.gravitationalWaves.length}`, snap.gcn.gravitationalWaves[0]);
  assert(snap.gcn.gravitationalWaves.length > 0, 'Expected live GraceDB GW events > 0');

  console.log(`  gcn.opticalTransients: ${snap.gcn.opticalTransients.length}`, snap.gcn.opticalTransients[0]);
  assert(snap.gcn.opticalTransients.length > 0, 'Expected live ALeRCE transients > 0');

  console.log(`  asteroids.scoutCandidates: ${snap.asteroids.scoutCandidates.length}`, {
    ...snap.asteroids.scoutCandidates[0],
    orbitFanCount: snap.asteroids.scoutCandidates[0]?.orbitFan.length,
    orbitFan0: snap.asteroids.scoutCandidates[0]?.orbitFan[0],
    orbitFan: undefined,
  });
  assert(snap.asteroids.scoutCandidates.length > 0, 'Expected Scout candidates > 0');
  assert(snap.asteroids.scoutCandidates[0].orbitFan.length === 7, 'Expected 7-sample orbitFan');

  console.log(`  asteroids.closeApproaches: ${snap.asteroids.closeApproaches.length}`, snap.asteroids.closeApproaches[0]);
  assert(snap.asteroids.closeApproaches.length > 0, 'Expected CAD closeApproaches > 0');

  console.log(`  launches: ${snap.launches.length}`, snap.launches[0]);
  assert(snap.launches.length > 0, 'Expected LL2 launches > 0');

  console.log(`  timeline24h: ${snap.timeline24h.length} events`, {
    first: snap.timeline24h[0],
    last: snap.timeline24h[snap.timeline24h.length - 1],
  });
  assert(snap.timeline24h.length > 10, 'Expected rich timeline24h');

  // 3. /api/tle
  const t1 = Date.now();
  const tleRes = await worker.fetch(
    new Request('https://aether.local/api/tle'),
    mockEnv,
    mockCtx,
  );
  assert(tleRes.status === 200, `/api/tle HTTP ${tleRes.status}`);
  const tleText = await tleRes.text();
  const tle = JSON.parse(tleText) as SatelliteCatalogResponse;
  const catCounts: Record<string, number> = {};
  for (const s of tle.satellites) {
    catCounts[s.category] = (catCounts[s.category] ?? 0) + 1;
    assert(s.tleLine1.startsWith('1 ') && s.tleLine2.startsWith('2 '), `Invalid TLE lines on ${s.OBJECT_NAME}`);
    assert(Number.isFinite(s.MEAN_MOTION) && s.MEAN_MOTION > 0, `Invalid MEAN_MOTION on ${s.OBJECT_NAME}`);
  }
  const hasIss = tle.satellites.some((s) => s.NORAD_CAT_ID === 25544 && s.hero);
  const hasHst = tle.satellites.some((s) => s.NORAD_CAT_ID === 20580 && s.hero && s.category === 'telescope');
  console.log(`\n[OK] GET /api/tle (${Date.now() - t1} ms, ${(tleText.length / 1024).toFixed(1)} KB)`);
  console.log('  count:', tle.count, 'categories:', catCounts, { hasIss, hasHst });
  console.log('  sample ISS:', tle.satellites.find((s) => s.NORAD_CAT_ID === 25544));
  assert(tle.count >= 100, `Expected >=100 satellites, got ${tle.count}`);
  assert(hasIss, 'Expected ISS (25544) marked hero');
  if (!catCounts.starlink) {
    console.log('  (note: starlink group was transiently rate-limited/empty on rapid repeat fetch)');
  }

  // 4. /api/dsn
  const t2 = Date.now();
  const dsnRes = await worker.fetch(
    new Request('https://aether.local/api/dsn'),
    mockEnv,
    mockCtx,
  );
  assert(dsnRes.status === 200, `/api/dsn HTTP ${dsnRes.status}`);
  const dsn = (await dsnRes.json()) as DsnResponse;
  const activeDsn = dsn.links.filter((l) => l.active);
  console.log(`\n[OK] GET /api/dsn (${Date.now() - t2} ms) links=${dsn.links.length} active=${activeDsn.length}`);
  console.log('  samples:', dsn.links.slice(0, 4));
  assert(dsn.links.length > 0, 'Expected live DSN links > 0');

  // 5. /api/gallery
  const t3 = Date.now();
  const galRes = await worker.fetch(
    new Request('https://aether.local/api/gallery'),
    mockEnv,
    mockCtx,
  );
  assert(galRes.status === 200, `/api/gallery HTTP ${galRes.status}`);
  const gal = (await galRes.json()) as GalleryResponse;
  const kindCounts: Record<string, number> = {};
  for (const item of gal.items) {
    kindCounts[item.kind] = (kindCounts[item.kind] ?? 0) + 1;
    assert(item.imageUrl.startsWith('/api/proxy-img?url='), `Gallery item not proxied: ${item.imageUrl}`);
  }
  console.log(`\n[OK] GET /api/gallery (${Date.now() - t3} ms) items=${gal.items.length}`, kindCounts);
  console.log('  interleave order (first 10):', gal.items.slice(0, 10).map((i) => `${i.kind}: ${i.title.slice(0, 42)}`));
  assert(gal.items.length >= 12, 'Expected >= 12 gallery items');

  // 6. /api/proxy-img (allowlisted + rejected)
  const sampleProxyPath = gal.items[0].imageUrl;
  const proxyOk = await worker.fetch(
    new Request(`https://aether.local${sampleProxyPath}`),
    mockEnv,
    mockCtx,
  );
  const imgBuf = await proxyOk.arrayBuffer();
  assert(proxyOk.status === 200, `Proxy allowlisted expected 200, got ${proxyOk.status}`);
  assert(proxyOk.headers.get('Access-Control-Allow-Origin') === '*', 'Proxy missing CORS');
  assert(imgBuf.byteLength > 5000, `Proxy image too small: ${imgBuf.byteLength}`);

  const proxyBlockedHost = await worker.fetch(
    new Request('https://aether.local/api/proxy-img?url=' + encodeURIComponent('https://evil.example.com/a.jpg')),
    mockEnv,
    mockCtx,
  );
  assert(proxyBlockedHost.status === 403, `Expected 403 for non-allowlisted host, got ${proxyBlockedHost.status}`);

  const proxyBlockedHttp = await worker.fetch(
    new Request('https://aether.local/api/proxy-img?url=' + encodeURIComponent('http://sdo.gsfc.nasa.gov/assets/img/latest/latest_1024_0171.jpg')),
    mockEnv,
    mockCtx,
  );
  assert(proxyBlockedHttp.status === 403, `Expected 403 for http://, got ${proxyBlockedHttp.status}`);
  console.log(`\n[OK] GET /api/proxy-img -> 200 (${imgBuf.byteLength} bytes, ${proxyOk.headers.get('content-type')}), non-allowlisted -> 403, http -> 403`);

  // Also test proxying live SDO + live GOES + Flickr HD + Mars
  for (const kind of ['live-sun', 'live-earth', 'live-mars', 'hubble', 'jwst'] as const) {
    const it = gal.items.find((x) => x.kind === kind);
    if (!it) continue;
    const r = await worker.fetch(new Request(`https://aether.local${it.imageUrl}`), mockEnv, mockCtx);
    const bytes = (await r.arrayBuffer()).byteLength;
    console.log(`  [OK] proxy ${kind} (${it.observatory}) -> HTTP ${r.status}, ${bytes} bytes`);
    assert(r.status === 200 && bytes > 5000, `Proxy failed for ${kind}: ${it.imageUrl}`);
  }

  // 7. /api/health
  const healthRes = await worker.fetch(
    new Request('https://aether.local/api/health'),
    mockEnv,
    mockCtx,
  );
  assert(healthRes.status === 200, `/api/health HTTP ${healthRes.status}`);
  const health = await healthRes.json();
  console.log('\n[OK] GET /api/health:', JSON.stringify(health, null, 2));

  // 8. Verify cache HIT path on second /api/snapshot call
  const snapHitRes = await worker.fetch(
    new Request('https://aether.local/api/snapshot'),
    mockEnv,
    mockCtx,
  );
  assert(snapHitRes.status === 200, 'Second /api/snapshot failed');
  assert(snapHitRes.headers.get('X-Aether-Cache') === 'HIT', `Expected HIT on second /api/snapshot, got ${snapHitRes.headers.get('X-Aether-Cache')}`);
  console.log('[OK] Second GET /api/snapshot -> X-Aether-Cache: HIT');

  await Promise.allSettled(pending);
  console.log('\n=== ALL LIVE SMOKE TESTS PASSED ===');
}

run().catch((err) => {
  console.error('\nSMOKE TEST FAILED:', err);
  process.exit(1);
});
