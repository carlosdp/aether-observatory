/**
 * Rocket launches — a pinging ring beacon on each pad, a luminous gravity-turn
 * trajectory rising from it with a comet head climbing the arc, and a mission
 * label with its countdown.
 */
import * as THREE from 'three';
import { nowMs } from '../config';
import type { Label, LabelLayer } from '../hud/labels';
import type { RocketLaunchEvent } from '../types';
import { DEG, escapeHtml, fmtAge, fmtCountdown, hash01, latLonToVec3, occludedBySphere, parseTime, tangentFrame } from '../util';
import { GlowLines } from './glowlines';
import { PAL, shared, type RGB } from './shared';
import { SpriteBatch, SHAPE } from './sprites';

const MAX_LAUNCHES = 6;
const SEGS = 40;
const MAX_LABELS = 4;

interface Arc {
  launch: RocketLaunchEvent;
  netMs: number;
  anchor: THREE.Vector3;
  label: Label | null;
  title: string;
}

/** "Falcon 9 Block 5 | NROL-53" → "FALCON 9 · NROL-53" */
function shortName(l: RocketLaunchEvent): string {
  const raw = (l.name || l.vehicle || 'Launch')
    .replace(/\s+Block\s+\d+\w*/i, '')
    .replace(/\s*\|\s*/g, ' · ')
    .replace(/\s+/g, ' ')
    .trim();
  const s = raw.length > 40 ? `${raw.slice(0, 39).trimEnd()}…` : raw;
  return s.toUpperCase();
}

export class LaunchArcs {
  readonly lines = new GlowLines(MAX_LAUNCHES * SEGS, { width: 3.2, soft: 0.16, renderOrder: 7 });
  /** Two glyphs per pad: an outgoing ring beacon and a crisp diamond on the pad itself. */
  readonly pads = new SpriteBatch(MAX_LAUNCHES * 2, { minPx: 5.5, maxPx: 30, renderOrder: 7 });
  count = 0;

  private arcs: Arc[] = [];
  private readonly labels: Label[] = [];
  private readonly world = new THREE.Vector3();
  private textTimer = 0;

  constructor(private readonly parent: THREE.Object3D, private readonly layer: LabelLayer) {
    parent.add(this.lines.mesh, this.pads.mesh);
    for (let i = 0; i < MAX_LABELS; i++) {
      const l = layer.create('lbl--launch', true);
      l.dx = 18;
      this.labels.push(l);
    }
  }

  setLaunches(launches: RocketLaunchEvent[]): void {
    const now = nowMs();
    const picked = launches
      .map((l) => ({ l, net: parseTime(l.net, NaN) }))
      .filter((x) => Number.isFinite(x.net))
      .sort((a, b) => Math.abs(a.net - now) - Math.abs(b.net - now))
      .slice(0, MAX_LAUNCHES);

    this.lines.clear();
    const up = new THREE.Vector3();
    const east = new THREE.Vector3();
    const north = new THREE.Vector3();
    const dir = new THREE.Vector3();
    const p = new THREE.Vector3();
    const pts = new Float32Array((SEGS + 1) * 3);
    const arcs: Arc[] = [];
    const seenPads: string[] = [];

    picked.forEach(({ l, net }, i) => {
      latLonToVec3(l.lat, l.lon, 1, up);
      tangentFrame(up, east, north);
      const h = hash01(l.id || l.name);
      // launch azimuth: prograde east by default; polar/SSO from high-latitude and west-coast pads
      let az = (90 + (h - 0.5) * 36) * DEG;
      if (Math.abs(l.lat) > 55) az = (h > 0.5 ? 12 : 348) * DEG;
      else if (l.lon < -115 && l.lon > -125 && l.lat > 30 && l.lat < 40) az = (186 + h * 14) * DEG;
      dir.copy(north).multiplyScalar(Math.cos(az)).addScaledVector(east, Math.sin(az)).normalize();

      let ax = 0, ay = 0, az2 = 0;
      for (let k = 0; k <= SEGS; k++) {
        const s = k / SEGS;
        const theta = Math.pow(s, 1.35) * 27 * DEG;
        const alt = 1.003 + 0.115 * (1 - Math.pow(1 - s, 2.4));
        p.copy(up).multiplyScalar(Math.cos(theta)).addScaledVector(dir, Math.sin(theta)).normalize().multiplyScalar(alt);
        pts[k * 3] = p.x;
        pts[k * 3 + 1] = p.y;
        pts[k * 3 + 2] = p.z;
        if (k === Math.round(SEGS * 0.5)) {
          ax = p.x; ay = p.y; az2 = p.z;
        }
      }
      const flown = net <= now;
      const c1: RGB = flown ? PAL.white : PAL.amber;
      const c2: RGB = flown ? PAL.cyan : PAL.gold;
      const phase = (i * 0.29) % 1;
      this.lines.polyline(pts, SEGS + 1, c1, (t) => 1.15 * (1 - 0.5 * t), { u0: phase, u1: phase + 0.62, c2 });

      latLonToVec3(l.lat, l.lon, 1.008, p);
      this.pads.set(i * 2, p.x, p.y, p.z, 0.055, c1, SHAPE.RING, 1, h, flown ? 0.4 : 1.3);
      this.pads.set(i * 2 + 1, p.x, p.y, p.z, 0.017, c2, SHAPE.GEM, 1, h);

      const padKey = `${Math.round(l.lat / 1.5)}|${Math.round(l.lon / 1.5)}`;
      const dupe = seenPads.includes(padKey);
      if (!dupe) seenPads.push(padKey);
      arcs.push({ launch: l, netMs: net, anchor: new THREE.Vector3(ax, ay, az2), label: null, title: shortName(l) });
      if (dupe) arcs[arcs.length - 1].title = '';
    });
    this.lines.commit();
    this.pads.count = picked.length * 2;
    this.pads.commit();

    let li = 0;
    for (const a of arcs) {
      if (a.title && li < MAX_LABELS) a.label = this.labels[li++];
    }
    this.arcs = arcs;
    this.count = arcs.length;
    this.textTimer = 0;
  }

  private refreshText(): void {
    const now = nowMs();
    for (const a of this.arcs) {
      if (!a.label) continue;
      const d = a.netMs - now;
      const when = d > 0 ? fmtCountdown(d) : `LIFTOFF ${fmtAge(-d).toUpperCase()}`;
      a.label.setHtml(
        `<i class="lbl-dot"></i><span class="lbl-v">${escapeHtml(a.title)}</span><span class="lbl-sep">·</span><span class="lbl-m">${when}</span>`,
      );
    }
  }

  update(camera: THREE.Camera, dt: number, opacity: number, labelAlpha: number, earthScale: number): void {
    this.lines.opacity = opacity;
    this.pads.opacity = opacity;
    // the head climbs each arc about every 6 s
    this.lines.setHead((shared.uTime.value * 0.165) % 1, 0.5, 0.24);
    if (labelAlpha <= 0.02 || !this.arcs.length) return;

    this.textTimer -= dt;
    if (this.textTimer <= 0) {
      this.refreshText();
      this.textTimer = 1;
    }
    this.parent.updateWorldMatrix(true, false);
    for (let i = 0; i < this.arcs.length; i++) {
      const a = this.arcs[i];
      if (!a.label) continue;
      this.world.copy(a.anchor).applyMatrix4(this.parent.matrixWorld);
      if (occludedBySphere(camera.position, this.world, earthScale * 1.0)) continue;
      this.layer.place(a.label, this.world, camera, 50 - i, labelAlpha);
    }
  }
}
