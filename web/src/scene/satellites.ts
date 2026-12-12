/**
 * Orbital shell — real client-side SGP4 for the whole catalogue.
 *
 * SGP4 runs round-robin (every satellite is re-propagated a little more
 * than once a second) and positions are extrapolated along the velocity
 * vector every frame, so 280+ craft glide smoothly at 60 fps without
 * burning the Fire TV's CPU. Each pass through SGP4 also refreshes:
 *   · Earth-shadow geometry (sunlit vs eclipsed, golden night passes)
 *   · look angles from the Home Location (elevation / azimuth / range)
 */
import * as THREE from 'three';
import { ecfToLookAngles, eciToEcf, eciToGeodetic, propagate, twoline2satrec, type SatRec } from '../sgp4';
import { EARTH_RADIUS_KM, type Ephemeris } from '../astro';
import type { Label, LabelLayer } from '../hud/labels';
import type { SatelliteGP } from '../types';
import { DEG, RAD, clamp, escapeHtml, occludedBySphere } from '../util';
import { GlowLines } from './glowlines';
import { PIN_HEIGHT, type HomeMarker } from './home';
import { PAL, mixRgb, type RGB } from './shared';
import { SpriteBatch, SHAPE } from './sprites';

const MAX_SATS = 640;
const MAX_TRACKS = 8;
const TRACK_SEGS = 120;
const ARC_SEGS = 36;
const MAX_HERO_LABELS = 5;

type Category = SatelliteGP['category'];

interface Sat {
  name: string;
  /** Pre-rendered label markup (heroes only), so no strings are built per frame. */
  tag: string;
  category: Category;
  hero: boolean;
  leo: boolean;
  periodMin: number;
  rec: SatRec;
  ok: boolean;
  ready: boolean;
  // state at the last SGP4 evaluation (scene units, inertial frame)
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  t0: number;
  // current extrapolated position
  cx: number; cy: number; cz: number;
  altKm: number;
  subLat: number;
  subLon: number;
  eclipsed: boolean;
  nightPass: boolean;
  elev: number;
  az: number;
  range: number;
  rangeRate: number;
  track: Float32Array | null;
  rank: number;
}

export interface Spotlight {
  name: string;
  status: 'OVERHEAD' | 'APPROACHING' | 'RECEDING';
  elevDeg: number;
  azDeg: number;
  rangeKm: number;
  altKm: number;
  /** Sub-satellite point, degrees. */
  subLatDeg: number;
  subLonDeg: number;
  sunlit: boolean;
  visible: boolean;
  category: Category;
}

const STYLE: Record<Category, { col: RGB; size: number; alpha: number }> = {
  station: { col: PAL.white, size: 0.026, alpha: 1 },
  telescope: { col: PAL.violet, size: 0.021, alpha: 1 },
  weather: { col: PAL.emerald, size: 0.017, alpha: 0.95 },
  visual: { col: PAL.ice, size: 0.015, alpha: 0.92 },
  starlink: { col: PAL.slate, size: 0.0105, alpha: 0.78 },
  gnss: { col: PAL.amber, size: 0.014, alpha: 0.66 },
};

const TRACK_COL: Record<Category, RGB> = {
  station: PAL.cyan,
  telescope: PAL.violet,
  weather: PAL.emerald,
  visual: PAL.ice,
  starlink: PAL.slate,
  gnss: PAL.amber,
};

function heroRank(name: string, category: Category): number {
  const n = name.toUpperCase();
  if (n.includes('ISS') && (n.includes('ZARYA') || n.trim() === 'ISS')) return 0;
  if (n.includes('TIANGONG') || n.includes('CSS') || n.includes('TIANHE')) return 1;
  if (n.includes('HST') || n.includes('HUBBLE')) return 2;
  if (category === 'station') return 3;
  if (category === 'telescope') return 4;
  if (category === 'weather') return 5;
  return 6;
}

export class SatelliteShell {
  readonly motes = new SpriteBatch(MAX_SATS, { minPx: 3, maxPx: 17, dynamic: true, renderOrder: 7 });
  /** Hero orbit ribbons. */
  readonly tracks = new GlowLines(MAX_TRACKS * TRACK_SEGS, { width: 2.1, soft: 0.28, dynamic: true, renderOrder: 6 });
  /** The spotlight craft's own ribbon: wider and hotter than every other track. */
  readonly spotTrack = new GlowLines(TRACK_SEGS, { width: 3.4, soft: 0.2, dynamic: true, renderOrder: 6 });
  /** Bold tracking beam from Home up to the spotlight craft. */
  readonly arc = new GlowLines(ARC_SEGS, { width: 4, soft: 0.16, dynamic: true, renderOrder: 8 });
  /** Lock-on reticle + halo around the spotlight craft (pixel-sized so it reads at any zoom). */
  readonly lock = new SpriteBatch(2, { pxMode: true, dynamic: true, renderOrder: 9 });

  spotlight: Spotlight | null = null;
  tracked = 0;
  aboveHorizon = 0;
  sunlitPasses = 0;
  homeIsDark = false;

  private sats: Sat[] = [];
  private heroes: Sat[] = [];
  /** Craft that currently carry an orbit ribbon: the heroes plus a non-hero spotlight. */
  private trackSats: Sat[] = [];
  private cursor = 0;
  private trackCursor = 0;
  private trackTimer = 0;
  private pickTimer = 0;
  private spot: Sat | null = null;
  private manualIndex = -1;
  private manualUntil = 0;
  private readonly date = new Date();
  private readonly observer: { longitude: number; latitude: number; height: number };
  private readonly spotLabel: Label;
  private readonly heroLabels: Label[] = [];
  private readonly tmp = new THREE.Vector3();
  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();
  private readonly c = new THREE.Vector3();
  private stateDirty = false;

  constructor(
    root: THREE.Object3D,
    private readonly home: HomeMarker,
    private readonly layer: LabelLayer,
  ) {
    root.add(this.tracks.mesh, this.spotTrack.mesh, this.arc.mesh, this.motes.mesh, this.lock.mesh);
    this.arc.setPulse(3, 0.8, 0.55, 3);
    this.spotTrack.setPulse(6, 0.35, 0.72, 2);
    this.lock.set(0, 0, 0, 0, 30, PAL.gold, SHAPE.LOCK, 1, 0.2);
    this.lock.set(1, 0, 0, 0, 50, PAL.gold, SHAPE.DOT, 0.13);
    this.lock.count = 2;
    this.lock.commit();
    this.observer = { longitude: home.home.lon * DEG, latitude: home.home.lat * DEG, height: 0.02 };
    this.spotLabel = layer.create('lbl--spot', true);
    this.spotLabel.dx = 40;
    for (let i = 0; i < MAX_HERO_LABELS; i++) {
      const l = layer.create('lbl--sat', true);
      l.dx = 16;
      this.heroLabels.push(l);
    }
  }

  setCatalog(list: SatelliteGP[]): void {
    const sats: Sat[] = [];
    for (const gp of list) {
      if (sats.length >= MAX_SATS) break;
      let rec: SatRec;
      try {
        rec = twoline2satrec(gp.tleLine1, gp.tleLine2);
      } catch {
        continue;
      }
      if (!rec || (rec as { error?: number }).error) continue;
      const mm = Number(gp.MEAN_MOTION) || 15;
      const category: Category = STYLE[gp.category] ? gp.category : 'visual';
      const name = String(gp.OBJECT_NAME || `NORAD ${gp.NORAD_CAT_ID}`).trim();
      sats.push({
        name,
        tag: gp.hero ? `<i class="lbl-dot"></i><span class="lbl-m">${escapeHtml(name.toUpperCase())}</span>` : '',
        category,
        hero: Boolean(gp.hero),
        leo: mm > 6,
        periodMin: 1440 / mm,
        rec,
        ok: false,
        ready: false,
        x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, t0: 0,
        cx: 0, cy: 0, cz: 0,
        altKm: 0,
        subLat: 0,
        subLon: 0,
        eclipsed: false,
        nightPass: false,
        elev: -90,
        az: 0,
        range: 1e9,
        rangeRate: 0,
        track: null,
        rank: heroRank(name, category),
      });
    }
    this.sats = sats;
    this.cursor = 0;
    this.tracked = sats.length;
    this.heroes = sats.filter((s) => s.hero).sort((a, b) => Number(b.leo) - Number(a.leo) || a.rank - b.rank);
    this.trackCursor = 0;
    this.trackTimer = 0;
    this.spot = null;
    this.spotlight = null;
    this.refreshTrackList();
    this.motes.count = sats.length;
    for (let i = 0; i < sats.length; i++) {
      const st = STYLE[sats[i].category];
      this.motes.set(i, 0, 0, 0, st.size, st.col, SHAPE.DOT, 0, (i * 0.137) % 1, 0);
    }
    this.motes.commit();
    this.tracks.clear().commit();
    this.spotTrack.clear().commit();
  }

  /** D-pad Up in Act 3: step the spotlight through the hero craft. */
  cycleSpotlight(): void {
    const pool = this.pool();
    if (!pool.length) return;
    const cur = this.spot ? pool.indexOf(this.spot) : -1;
    this.manualIndex = (cur + 1) % pool.length;
    this.manualUntil = performance.now() + 45_000;
    this.pickTimer = 0;
  }

  private pool(): Sat[] {
    const heroes = this.heroes.filter((s) => s.ok);
    const leo = heroes.filter((s) => s.leo);
    if (leo.length) return leo;
    if (heroes.length) return heroes;
    return this.sats.filter((s) => s.ok && s.leo && s.category !== 'starlink' && s.category !== 'gnss').slice(0, 24);
  }

  private propagateOne(i: number, eph: Ephemeris): void {
    const s = this.sats[i];
    this.date.setTime(eph.ms);
    let pv: ReturnType<typeof propagate> = null;
    try {
      pv = propagate(s.rec, this.date);
    } catch {
      pv = null;
    }
    const p = pv?.position;
    const v = pv?.velocity;
    if (!p || !v || !Number.isFinite(p.x) || !Number.isFinite(v.x)) {
      if (s.ok) this.motes.setAlpha(i, 0);
      s.ok = false;
      this.stateDirty = true;
      return;
    }
    const k = 1 / EARTH_RADIUS_KM;
    const prevT = s.t0;
    s.x = p.x * k; s.y = p.z * k; s.z = -p.y * k;
    s.vx = v.x * k; s.vy = v.z * k; s.vz = -v.y * k;
    s.t0 = eph.ms;
    const r = Math.sqrt(s.x * s.x + s.y * s.y + s.z * s.z);
    if (r < 1.0 || r > 80) {
      if (s.ok) this.motes.setAlpha(i, 0);
      s.ok = false;
      this.stateDirty = true;
      return;
    }
    s.altKm = (r - 1) * EARTH_RADIUS_KM;
    if (s.hero || s === this.spot) {
      // true geodetic height and ground track for the craft people look up
      const gd = eciToGeodetic(p, eph.gmst);
      if (Number.isFinite(gd.height)) {
        s.altKm = gd.height;
        s.subLat = gd.latitude * RAD;
        s.subLon = gd.longitude * RAD;
      }
    }

    // cylindrical Earth-shadow test against the true Sun direction
    const sun = eph.sunDir;
    const d = s.x * sun.x + s.y * sun.y + s.z * sun.z;
    s.eclipsed = d < 0 && r * r - d * d < 1.0;
    s.nightPass = !s.eclipsed && d / r < -0.07;

    // look angles from Home
    const ecf = eciToEcf(p, eph.gmst);
    const la = ecfToLookAngles(this.observer, ecf);
    const range = la.rangeSat;
    if (s.ready && eph.ms > prevT) {
      s.rangeRate = (range - s.range) / Math.max(0.05, (eph.ms - prevT) / 1000);
    }
    s.range = range;
    s.elev = la.elevation * RAD;
    s.az = la.azimuth * RAD;

    // appearance
    const st = STYLE[s.category];
    let col: RGB = st.col;
    let size = st.size;
    let alpha = st.alpha;
    let shape: number = SHAPE.DOT;
    if (s.nightPass) {
      // sunlit against a dark sky: the passes you could actually see glint as warm gold diamonds
      col = PAL.gold;
      shape = SHAPE.GEM;
      size *= 2.1;
      alpha = 1;
    } else if (s.eclipsed) {
      alpha *= 0.42;
    }
    if (s.hero) size *= 1.4;
    this.motes.setShape(i, shape);
    this.motes.setColor(i, col[0], col[1], col[2]);
    this.motes.setSize(i, size);
    this.motes.setAlpha(i, alpha);
    s.ok = true;
    s.ready = true;
    this.stateDirty = true;
  }

  private buildTrack(s: Sat, eph: Ephemeris): void {
    const pts = s.track ?? new Float32Array((TRACK_SEGS + 1) * 3);
    const periodMs = s.periodMin * 60_000;
    const k = 1 / EARTH_RADIUS_KM;
    let good = true;
    for (let j = 0; j <= TRACK_SEGS; j++) {
      this.date.setTime(eph.ms + (j / TRACK_SEGS - 0.5) * periodMs);
      let pv: ReturnType<typeof propagate> = null;
      try {
        pv = propagate(s.rec, this.date);
      } catch {
        pv = null;
      }
      const p = pv?.position;
      if (!p || !Number.isFinite(p.x)) {
        good = false;
        break;
      }
      pts[j * 3] = p.x * k;
      pts[j * 3 + 1] = p.z * k;
      pts[j * 3 + 2] = -p.y * k;
    }
    s.track = good ? pts : null;
  }

  private refreshTrackList(): void {
    const list = this.trackSats;
    list.length = 0;
    const spot = this.spot;
    const extra = spot && !spot.hero ? 1 : 0;
    for (let i = 0; i < this.heroes.length && list.length < MAX_TRACKS - extra; i++) list.push(this.heroes[i]);
    if (spot && extra) list.push(spot);
  }

  private rebuildTracks(): void {
    this.tracks.clear();
    this.spotTrack.clear();
    const n = this.trackSats.length;
    for (let h = 0; h < n; h++) {
      const s = this.trackSats[h];
      if (!s.track || !s.ok) continue;
      const spot = s === this.spot;
      const gain = spot ? 1.35 : s.leo ? 1.05 : 0.5;
      // −0.5 … +0.5 orbits around the craft: a bright wake behind, a fainter path ahead
      const alphaAt = (t: number): number => {
        const tau = t - 0.5;
        return tau <= 0 ? gain * 0.95 * Math.pow(1 + tau / 0.5, 1.5) : gain * 0.42 * Math.pow(1 - tau / 0.5, 1.3);
      };
      if (spot) {
        this.spotTrack.polyline(s.track, TRACK_SEGS + 1, mixRgb(TRACK_COL[s.category], PAL.white, 0.55), alphaAt, { c2: PAL.white, u0: 0, u1: 1 });
      } else {
        this.tracks.polyline(s.track, TRACK_SEGS + 1, TRACK_COL[s.category], alphaAt, { c2: mixRgb(TRACK_COL[s.category], PAL.white, 0.3) });
      }
    }
    this.tracks.commit();
    this.spotTrack.commit();
  }

  private pick(nowPerf: number): void {
    const pool = this.pool();
    if (!pool.length) {
      this.spot = null;
      this.spotlight = null;
      return;
    }
    let best: Sat | null = null;
    if (this.manualIndex >= 0 && nowPerf < this.manualUntil) {
      best = pool[this.manualIndex % pool.length];
    } else {
      this.manualIndex = -1;
      // 1 · a hero craft above Home's horizon
      let topElev = 0;
      for (const s of pool) if (s.elev > topElev) { topElev = s.elev; best = s; }
      // 2 · otherwise whichever catalogued craft rides highest in Home's sky
      if (!best) {
        topElev = 14;
        for (const s of this.sats) if (s.ok && s.leo && s.elev > topElev) { topElev = s.elev; best = s; }
      }
      // 3 · otherwise the nearest hero on its way in, or simply the nearest
      if (!best) {
        let near = Infinity;
        for (const s of pool) if (s.rangeRate < 0 && s.range < near) { near = s.range; best = s; }
      }
      if (!best) {
        let near = Infinity;
        for (const s of pool) if (s.range < near) { near = s.range; best = s; }
      }
      // hysteresis: don't flip between two similar candidates
      const cur = this.spot;
      if (cur && best && cur !== best && cur.ok) {
        const curUp = cur.elev > (cur.hero ? 0 : 8);
        const bestUp = best.elev > 0;
        const upgrade = best.hero && !cur.hero;
        if (curUp && bestUp && !upgrade && best.elev < cur.elev + 8) best = cur;
        else if (!curUp && !bestUp && cur.hero && cur.rangeRate < 0 && best.range > cur.range * 0.8) best = cur;
      }
    }
    if (best !== this.spot) {
      this.spot = best;
      this.refreshTrackList();
      this.rebuildTracks();
      this.trackTimer = 0; // draw the new spotlight's ribbon right away
    }
    const s = this.spot;
    if (!s) {
      this.spotlight = null;
      return;
    }
    const up = s.elev > 0;
    this.spotlight = {
      name: s.name.toUpperCase(),
      status: up ? 'OVERHEAD' : s.rangeRate < 0 ? 'APPROACHING' : 'RECEDING',
      elevDeg: s.elev,
      azDeg: s.az,
      rangeKm: s.range,
      altKm: s.altKm,
      subLatDeg: s.subLat,
      subLonDeg: s.subLon,
      sunlit: !s.eclipsed,
      visible: up && s.elev > 10 && s.nightPass && this.homeIsDark,
      category: s.category,
    };
    this.spotLabel.setHtml(`<i class="lbl-dot"></i><span class="lbl-v">${escapeHtml(this.spotlight.name)}</span>`);
  }

  update(eph: Ephemeris, camera: THREE.Camera, dt: number, opacity: number, focus: number, earthScale: number): void {
    const sats = this.sats;
    const n = sats.length;
    this.motes.opacity = opacity;
    this.tracks.opacity = opacity * (0.6 + 0.4 * focus);
    this.spotTrack.opacity = opacity * (0.45 + 0.55 * focus);
    if (n === 0) {
      this.arc.opacity = 0;
      this.lock.opacity = 0;
      return;
    }

    // ── SGP4 round-robin ──
    const budget = sats[this.cursor % n].ready ? Math.max(4, Math.ceil(n / 70)) : 48;
    for (let k = 0; k < budget; k++) {
      this.propagateOne(this.cursor % n, eph);
      this.cursor = (this.cursor + 1) % n;
    }

    // ── per-frame extrapolation ──
    let above = 0;
    let gold = 0;
    for (let i = 0; i < n; i++) {
      const s = sats[i];
      if (!s.ok) continue;
      const e = (eph.ms - s.t0) / 1000;
      s.cx = s.x + s.vx * e;
      s.cy = s.y + s.vy * e;
      s.cz = s.z + s.vz * e;
      this.motes.setPos(i, s.cx, s.cy, s.cz);
      if (s.elev > 0) above++;
      if (s.nightPass) gold++;
    }
    this.aboveHorizon = above;
    this.sunlitPasses = gold;
    this.motes.commit(true, this.stateDirty, this.stateDirty);
    this.stateDirty = false;

    // Sun more than 6° below Home's horizon → naked-eye passes are possible
    this.homeIsDark = this.home.inertial.dot(eph.sunDir) < -0.105;

    // ── hero orbit ribbons, one refreshed per tick ──
    this.trackTimer -= dt;
    const list = this.trackSats;
    if (this.trackTimer <= 0 && list.length) {
      let s: Sat | null = null;
      for (let i = 0; i < list.length; i++) {
        if (list[i].ok && !list[i].track) { s = list[i]; break; }
      }
      const fresh = s !== null;
      if (!s) {
        s = list[this.trackCursor % list.length];
        this.trackCursor++;
      }
      if (s.ok) {
        this.buildTrack(s, eph);
        this.rebuildTracks();
      }
      this.trackTimer = fresh ? 0.12 : 1.6;
    }

    // ── spotlight selection (2 Hz) ──
    this.pickTimer -= dt;
    if (this.pickTimer <= 0) {
      this.pick(performance.now());
      this.pickTimer = 0.5;
    }

    // ── tracking arc + labels (Act 3) ──
    const s = this.spot;
    if (focus > 0.01 && s && s.ok) {
      const h = this.home.inertial;
      const pin = 1 + PIN_HEIGHT;
      this.a.set(h.x * pin, h.y * pin, h.z * pin);
      this.b.set(s.cx, s.cy, s.cz);
      const dist = this.a.distanceTo(this.b);
      this.c.copy(this.a).add(this.b).multiplyScalar(0.5);
      const lift = Math.max(this.b.length(), pin) + clamp(dist * 0.22, 0.03, 0.9);
      this.c.normalize().multiplyScalar(lift);
      this.arc.clear();
      let px = this.a.x, py = this.a.y, pz = this.a.z;
      const up = s.elev > 0;
      const col = up ? PAL.gold : PAL.cyan;
      for (let k = 1; k <= ARC_SEGS; k++) {
        const t = k / ARC_SEGS;
        const u = 1 - t;
        const x = u * u * this.a.x + 2 * u * t * this.c.x + t * t * this.b.x;
        const y = u * u * this.a.y + 2 * u * t * this.c.y + t * t * this.b.y;
        const z = u * u * this.a.z + 2 * u * t * this.c.z + t * t * this.b.z;
        const t0 = (k - 1) / ARC_SEGS;
        this.arc.seg(px, py, pz, x, y, z, PAL.white, 0.7 + 0.45 * t0, 0.7 + 0.45 * t, t0, t, col);
        px = x; py = y; pz = z;
      }
      this.arc.commit();
      this.arc.opacity = focus * (up ? 1 : 0.7);

      // lock-on reticle + halo ride on the craft itself
      this.lock.setPos(0, s.cx, s.cy, s.cz);
      this.lock.setPos(1, s.cx, s.cy, s.cz);
      this.lock.setColor(0, col[0], col[1], col[2]);
      this.lock.setColor(1, col[0], col[1], col[2]);
      this.lock.commit(true, true, false);
      this.lock.opacity = focus;

      this.tmp.set(s.cx, s.cy, s.cz).multiplyScalar(earthScale);
      if (!occludedBySphere(camera.position, this.tmp, earthScale)) {
        this.layer.place(this.spotLabel, this.tmp, camera, 90, focus);
      }
      let li = 0;
      const count = Math.min(this.heroes.length, MAX_TRACKS);
      for (let i = 0; i < count && li < MAX_HERO_LABELS; i++) {
        const hs = this.heroes[i];
        if (hs === s || !hs.ok) continue;
        const label = this.heroLabels[li++];
        label.setHtml(hs.tag);
        this.tmp.set(hs.cx, hs.cy, hs.cz).multiplyScalar(earthScale);
        if (!occludedBySphere(camera.position, this.tmp, earthScale)) {
          this.layer.place(label, this.tmp, camera, 30 - i, focus * 0.95);
        }
      }
    } else {
      this.arc.opacity = 0;
      this.lock.opacity = 0;
    }
  }
}
