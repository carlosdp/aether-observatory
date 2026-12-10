/**
 * 24-hour planetary pulses pinned to the globe:
 *   earthquakes   → a hot epicentre dot inside expanding seismic rings
 *                   (ring size + warmth by magnitude), strongest ones named
 *   natural events→ embers (wildfires), plumes (volcanoes), spirals (storms)
 *   fireballs     → meteor streaks skimming the upper atmosphere, ending in a
 *                   warm terminal flash
 */
import * as THREE from 'three';
import { nowMs } from '../config';
import type { Label, LabelLayer } from '../hud/labels';
import type { ObservatorySnapshot } from '../types';
import { DEG, clamp, escapeHtml, facing, hash01, latLonToVec3, parseTime, smoothstep, tangentFrame } from '../util';
import { GlowLines } from './glowlines';
import { RippleBatch } from './ripples';
import { PAL, mixRgb, shared, type RGB } from './shared';
import { SpriteBatch, SHAPE } from './sprites';

const MAX_QUAKES = 160;
const MAX_EVENTS = 260;
const MAX_FIREBALLS = 6;
const FIREBALL_SEGS = 22;
/** Strongest quakes that may carry a call-out; at most QUAKE_SHOWN are on screen at once. */
const QUAKE_LABELS = 6;
const QUAKE_SHOWN = 3;
const EVENT_LABELS = 6;
const EVENT_SHOWN = 2;

const VOLCANO: RGB = [1.0, 0.36, 0.12];
const FLASH: RGB = [1.0, 0.86, 0.6];

interface Callout {
  label: Label;
  /** Earth-fixed anchor just above the surface. */
  pos: THREE.Vector3;
}

/** "148 km S of Severo-Kuril'sk, Russia" → "SEVERO-KURIL'SK, RUSSIA" */
function quakePlace(place: string): string {
  let s = place
    .replace(/^\s*\d+(\.\d+)?\s*km\s+[NSEW]{1,3}\s+of\s+/i, '')
    .replace(/^(off|near)\s+the\s+(\w+\s+)?coast\s+of\s+/i, '')
    .replace(/\s+region$/i, '')
    .trim()
    .toUpperCase();
  if (s.length > 26 && s.includes(',')) s = s.slice(s.lastIndexOf(',') + 1).trim();
  if (s.length > 26) s = `${s.slice(0, 25).trimEnd()}…`;
  return s;
}

function eventTitle(title: string): string {
  const s = title.replace(/\s+/g, ' ').trim().toUpperCase();
  return s.length > 28 ? `${s.slice(0, 27).trimEnd()}…` : s;
}

export class PlanetaryPulses {
  readonly quakes = new RippleBatch(MAX_QUAKES, 1.004, { renderOrder: 4, ringGain: 1.45, ringWidth: 0.058, coreGain: 0.55 });
  /** Event glyphs, then quake epicentre dots, then fireball terminal flashes. */
  readonly events = new SpriteBatch(MAX_EVENTS + MAX_QUAKES + MAX_FIREBALLS, { minPx: 4.4, maxPx: 46, renderOrder: 6 });
  readonly fireballs = new GlowLines(MAX_FIREBALLS * FIREBALL_SEGS, { width: 3.3, soft: 0.14, renderOrder: 6 });

  quakeCount = 0;
  maxMag = 0;

  private readonly quakeLabels: Label[] = [];
  private readonly eventLabels: Label[] = [];
  private quakeCallouts: Callout[] = [];
  private eventCallouts: Callout[] = [];
  private readonly world = new THREE.Vector3();

  constructor(private readonly parent: THREE.Object3D, private readonly layer: LabelLayer) {
    parent.add(this.quakes.mesh, this.events.mesh, this.fireballs.mesh);
    this.fireballs.setHead(0, 0.42, 0.04);
    for (let i = 0; i < QUAKE_LABELS; i++) this.quakeLabels.push(layer.create('lbl--quake', true));
    for (let i = 0; i < EVENT_LABELS; i++) this.eventLabels.push(layer.create('lbl--event', true));
  }

  setSnapshot(s: ObservatorySnapshot): void {
    const now = nowMs();
    const v = new THREE.Vector3();
    let sprite = 0;

    // ── natural events ──
    const rank = (c: string) => (c === 'volcanoes' ? 0 : c === 'severeStorms' ? 1 : c === 'wildfires' ? 2 : 3);
    const events = [...s.earth.naturalEvents]
      .sort((a, b) => rank(a.category) - rank(b.category) || parseTime(b.time, 0) - parseTime(a.time, 0))
      .slice(0, MAX_EVENTS);
    const eventCallouts: Callout[] = [];
    events.forEach((e) => {
      latLonToVec3(e.lat, e.lon, 1.013, v);
      const ph = hash01(e.id || e.title);
      const i = sprite++;
      switch (e.category) {
        case 'wildfires':
          this.events.set(i, v.x, v.y, v.z, 0.018, PAL.ember, SHAPE.EMBER, 1, ph);
          break;
        case 'volcanoes':
          this.events.set(i, v.x, v.y, v.z, 0.054, VOLCANO, SHAPE.PLUME, 1, ph);
          break;
        case 'severeStorms':
          this.events.set(i, v.x, v.y, v.z, 0.062, PAL.cyan, SHAPE.SPIRAL, 1, ph);
          break;
        case 'seaLakeIce':
          this.events.set(i, v.x, v.y, v.z, 0.014, PAL.ice, SHAPE.DOT, 0.8, ph);
          break;
        default:
          this.events.set(i, v.x, v.y, v.z, 0.013, PAL.slate, SHAPE.DOT, 0.7, ph);
      }
      // the sort puts volcanoes and cyclones first: those are the ones worth naming
      if ((e.category === 'volcanoes' || e.category === 'severeStorms') && eventCallouts.length < EVENT_LABELS && e.title) {
        const label = this.eventLabels[eventCallouts.length];
        label.el.classList.toggle('lbl--storm', e.category === 'severeStorms');
        label.setHtml(`<i class="lbl-dot"></i><span class="lbl-v">${escapeHtml(eventTitle(e.title))}</span>`);
        label.dx = 22;
        eventCallouts.push({ label, pos: latLonToVec3(e.lat, e.lon, 1.02, new THREE.Vector3()) });
      }
    });
    this.eventCallouts = eventCallouts;

    // ── earthquakes ──
    const quakes = [...s.earth.earthquakes].sort((a, b) => b.mag - a.mag).slice(0, MAX_QUAKES);
    this.quakeCount = s.earth.earthquakes.length;
    this.maxMag = quakes.length ? quakes[0].mag : 0;
    const quakeCallouts: Callout[] = [];
    quakes.forEach((q, i) => {
      latLonToVec3(q.lat, q.lon, 1, v);
      const mag = clamp(q.mag, 0.5, 9.5);
      const size = clamp(0.04 * Math.pow(1.5, mag - 2.5), 0.024, 0.36);
      const col = mixRgb(PAL.amber, PAL.coral, smoothstep(3.6, 6.4, mag));
      const ageH = clamp((now - parseTime(q.time, now)) / 3600_000, 0, 24);
      const fresh = 1 - ageH / 24;
      const alpha = (0.5 + 0.5 * fresh) * (mag >= 5 ? 1 : 0.9);
      const rings = mag >= 6 ? 3 : mag >= 4 ? 2 : 1;
      const ph = hash01(q.id || `${q.lat},${q.lon}`);
      this.quakes.set(i, v, size, col, alpha, ph, 0.2 + 0.035 * Math.min(mag, 7), rings);
      // epicentre: a crisp glowing dot that survives at any magnitude and zoom
      this.events.set(sprite++, v.x * 1.008, v.y * 1.008, v.z * 1.008, clamp(0.0075 + 0.0034 * mag, 0.011, 0.034), mixRgb(col, PAL.white, 0.35), SHAPE.DOT, 0.75 + 0.25 * fresh, ph);

      if (quakeCallouts.length < QUAKE_LABELS && mag >= 4) {
        const label = this.quakeLabels[quakeCallouts.length];
        const place = quakePlace(q.place || q.title);
        label.setHtml(
          `<i class="lbl-dot"></i><span class="lbl-k">M${q.mag.toFixed(1)}</span>` +
            (place ? `<span class="lbl-sep">·</span><span class="lbl-v">${escapeHtml(place)}</span>` : ''),
        );
        label.dx = 20;
        quakeCallouts.push({ label, pos: latLonToVec3(q.lat, q.lon, 1.012, new THREE.Vector3()) });
      }
    });
    this.quakes.count = quakes.length;
    this.quakes.commit();
    this.quakeCallouts = quakeCallouts;

    // ── fireballs: a descending great-circle streak through each report ──
    this.fireballs.clear();
    const east = new THREE.Vector3();
    const north = new THREE.Vector3();
    const dir = new THREE.Vector3();
    const p = new THREE.Vector3();
    const pts = new Float32Array((FIREBALL_SEGS + 1) * 3);
    s.earth.fireballs.slice(0, MAX_FIREBALLS).forEach((f) => {
      const h = hash01(f.id || f.time);
      latLonToVec3(f.lat, f.lon, 1, v);
      tangentFrame(v, east, north);
      const heading = h * Math.PI * 2;
      dir.copy(east).multiplyScalar(Math.cos(heading)).addScaledVector(north, Math.sin(heading));
      const span = 19 * DEG;
      for (let k = 0; k <= FIREBALL_SEGS; k++) {
        const t = k / FIREBALL_SEGS;
        const ang = (t - 0.75) * span; // terminal flash a quarter-arc past the report point
        p.copy(v).multiplyScalar(Math.cos(ang)).addScaledVector(dir, Math.sin(ang)).normalize();
        const alt = 1.085 - 0.068 * t * t;
        pts[k * 3] = p.x * alt;
        pts[k * 3 + 1] = p.y * alt;
        pts[k * 3 + 2] = p.z * alt;
      }
      const energy = f.impactEnergyKt ?? 0.1;
      const boost = clamp(0.85 + Math.log10(1 + energy * 10) * 0.3, 0.85, 1.5);
      this.fireballs.polyline(pts, FIREBALL_SEGS + 1, PAL.white, (t) => boost * (0.3 + 0.9 * t * t), {
        u0: h,
        u1: h + 0.55,
        c2: PAL.gold,
      });
      // terminal flash where the bolide burned out
      const e = FIREBALL_SEGS * 3;
      this.events.set(sprite++, pts[e], pts[e + 1], pts[e + 2], 0.03 * boost, FLASH, SHAPE.STARBURST, 1, h);
    });
    this.fireballs.commit();

    this.events.count = sprite;
    this.events.commit();
  }

  private placeCallouts(list: Callout[], max: number, priority: number, camera: THREE.Camera, alpha: number, earthScale: number): void {
    let shown = 0;
    for (let i = 0; i < list.length && shown < max; i++) {
      const c = list[i];
      this.world.copy(c.pos).applyMatrix4(this.parent.matrixWorld);
      // front hemisphere only, and not so close to the limb that the text hangs off the planet
      if (facing(camera.position, this.world) < 1 / (camera.position.length() / earthScale) + 0.1) continue;
      if (this.layer.place(c.label, this.world, camera, priority - i, alpha)) shown++;
    }
  }

  update(camera: THREE.Camera, opacity: number, labelAlpha: number, earthScale: number): void {
    this.quakes.opacity = opacity;
    this.events.opacity = opacity;
    this.fireballs.opacity = opacity;
    // one streak roughly every 5.5 s
    this.fireballs.setHead((shared.uTime.value * 0.18) % 1, 0.4, 0.05);
    if (labelAlpha <= 0.02) return;
    this.parent.updateWorldMatrix(true, false);
    this.placeCallouts(this.quakeCallouts, QUAKE_SHOWN, 36, camera, labelAlpha, earthScale);
    this.placeCallouts(this.eventCallouts, EVENT_SHOWN, 28, camera, labelAlpha * 0.92, earthScale);
  }
}
