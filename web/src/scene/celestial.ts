/**
 * Act 4 — the Celestial Dome.
 *
 * A translucent celestial sphere (RA/Dec graticule + ecliptic) fixed in the
 * inertial frame while Earth turns beneath it at the sidereal rate, carrying
 * live multimessenger alerts at their true sky positions:
 *   GRB / X-ray   large violet-white starburst with a breathing halo, a crisp
 *                 error circle, and an arrival beam ending in a glowing
 *                 footprint on the side of Earth that faces the burst
 *   neutrino      bold ice-blue track piercing straight through the planet,
 *                 ringed where it enters and leaves
 *   grav. wave    cyan probability banana draped on the sphere + ripples
 *   optical       magenta diamond beacons with slow outgoing pings
 * The freshest alert of each kind carries a floating name tag.
 */
import * as THREE from 'three';
import { CELESTIAL_R, eclipticToWorld } from '../astro';
import { nowMs } from '../config';
import type { Label, LabelLayer } from '../hud/labels';
import type { GcnEventKind, ObservatorySnapshot } from '../types';
import { DEG, TAU, clamp, damp, escapeHtml, facing, hash01, occludedBySphere, parseTime, raDecToVec3, tangentFrame } from '../util';
import type { EarthSystem } from './earth';
import { GlowLines } from './glowlines';
import { RippleBatch } from './ripples';
import { ADDITIVE, PAL, mixRgb, shared, type RGB } from './shared';
import { SpriteBatch, SHAPE } from './sprites';

const R = CELESTIAL_R;
/** Glyph size unit: marker radii below are authored for a sphere of radius 24. */
const U = R / 24;
const MAX_EVENTS = 28;
const MAX_GW = 8;
const MAX_OPTICAL = 60;
const MAX_TRACKS = 8;
const CIRCLE_SEGS = 40;
const PORTAL_SEGS = 28;
const BEAM_SEGS = 10;
const TRACK_SEGS = 18;
/** Optical transients that can take the focus (and so carry a name tag). */
const OPTICAL_FOCUSABLE = 2;
/** Floating name tags: 3 bursts + 1 neutrino + 1 gravitational wave + 1 optical transient. */
const MAX_CALLOUTS = 6;
const GW_NU = 44;
const GW_NV = 6;

export type AlertKind = GcnEventKind;

export interface AlertEntry {
  key: string;
  eventId: string;
  mission: string;
  kind: AlertKind;
  timeMs: number;
  raDeg: number | null;
  decDeg: number | null;
  estimated: boolean;
  note: string;
}

interface Plotted {
  entry: AlertEntry;
  dir: THREE.Vector3;
  sprite: number;
  baseSize: number;
  col: RGB;
  /** True for alerts that arrive as a beam of light (everything but neutrinos and optical transients). */
  beam: boolean;
}

interface Callout {
  label: Label;
  plot: Plotted;
  /** Anchor on the celestial sphere (world frame). */
  pos: THREE.Vector3;
}

const calloutHtml = (e: AlertEntry, note: string): string =>
  `<i class="lbl-dot"></i><span class="lbl-v">${escapeHtml(e.eventId)}</span>` +
  (note ? `<span class="lbl-sep">·</span><span class="lbl-m">${escapeHtml(note.toUpperCase())}</span>` : '');

const KIND_COL: Record<AlertKind, RGB> = {
  GRB: [0.8, 0.68, 1.0],
  XRAY: [0.7, 0.72, 1.0],
  FRB: [0.6, 0.95, 1.0],
  NEUTRINO: [0.55, 0.88, 1.0],
  GW: PAL.cyan,
  OPTICAL: PAL.magenta,
  OTHER: [0.78, 0.74, 0.96],
};

const GW_VERT = /* glsl */ `
attribute vec3 aUv; // u along (−1..1), v across (−1..1), phase
varying vec3 vUv3;
void main() {
  vUv3 = aUv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const GW_FRAG = /* glsl */ `
uniform float uOpacity;
uniform float uTime;
varying vec3 vUv3;
void main() {
  float du = abs(vUv3.x);
  float dv = abs(vUv3.y);
  float tip = 1.0 - smoothstep(0.7, 1.0, du);
  float body = exp(-dv * dv * 2.4) * tip;
  float c50 = (1.0 - smoothstep(0.0, 0.085, abs(dv - 0.42))) * tip;
  float c90 = 1.0 - smoothstep(0.0, 0.06, abs(dv - 0.9));
  float shimmer = 0.78 + 0.22 * sin(vUv3.x * 15.0 - uTime * 1.1 + vUv3.z * 6.2831853);
  float a = (body * 0.3 + c50 * 0.5 + c90 * 0.42) * shimmer * uOpacity;
  vec3 col = mix(vec3(0.3, 0.86, 1.0), vec3(0.75, 0.98, 1.0), body);
  gl_FragColor = vec4(col * a, a);
}
`;

const SHELL_VERT = /* glsl */ `
varying vec3 vN;
varying vec3 vW;
void main() {
  vN = normalize(mat3(modelMatrix) * normal);
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

const SHELL_FRAG = /* glsl */ `
uniform float uOpacity;
varying vec3 vN;
varying vec3 vW;
void main() {
  vec3 V = normalize(cameraPosition - vW);
  float rim = pow(1.0 - abs(dot(normalize(vN), V)), 3.4);
  float a = (0.01 + rim * 0.22) * uOpacity;
  gl_FragColor = vec4(vec3(0.38, 0.6, 1.0) * a, a);
}
`;

export class CelestialDome {
  readonly group = new THREE.Group();

  /** Newest detections for the HUD feed. */
  feed: AlertEntry[] = [];
  /** Key of the alert currently in focus (also highlighted in the feed). */
  focusKey = '';
  counts = { gcn: 0, gw: 0, optical: 0 };

  private readonly grid = new GlowLines(1400, { width: 1.5, soft: 0.3, renderOrder: 3 });
  private readonly ecliptic = new GlowLines(120, { width: 1.9, soft: 0.3, renderOrder: 3 });
  /** Localisation error circles + the entry/exit portals of neutrino tracks. */
  private readonly circles = new GlowLines(MAX_EVENTS * CIRCLE_SEGS + MAX_TRACKS * 2 * PORTAL_SEGS, { width: 2.3, soft: 0.22, renderOrder: 5 });
  private readonly beams = new GlowLines(8 * BEAM_SEGS, { width: 2.8, soft: 0.1, renderOrder: 5 });
  private readonly focusBeam = new GlowLines(BEAM_SEGS, { width: 8.5, soft: 0.02, dynamic: true, renderOrder: 5 });
  private readonly tracks = new GlowLines(MAX_TRACKS * TRACK_SEGS, { width: 3.8, soft: 0.12, renderOrder: 5 });
  /** Slot 0 is the arrival ping on Earth; then alerts, GW centroids, optical transients and neutrino portal glows. */
  private readonly markers = new SpriteBatch(1 + MAX_EVENTS + MAX_GW + MAX_OPTICAL + MAX_TRACKS * 2, { minPx: 7, maxPx: 110, dynamic: true, renderOrder: 7 });
  private readonly gwRipples = new RippleBatch(MAX_GW, R * 0.992, { renderOrder: 4 });
  private readonly gwMat: THREE.ShaderMaterial;
  private readonly gwMesh: THREE.Mesh;
  private readonly shellMat: THREE.ShaderMaterial;
  private readonly shell: THREE.Mesh;

  private plotted: Plotted[] = [];
  private focusIndex = 0;
  private focusTimer = 0;
  private focusPulse = 0;
  private readonly focusLabel: Label;
  private readonly calloutLabels: Label[] = [];
  private callouts: Callout[] = [];
  private readonly hourLabels: Array<{ label: Label; pos: THREE.Vector3 }> = [];
  private readonly tmp = new THREE.Vector3();

  constructor(private readonly layer: LabelLayer) {
    this.buildGrid();
    this.ecliptic.setDash(46, 0.55, 0.012);
    this.beams.setPulse(4, 0.9, 0.4, 4);
    this.focusBeam.setPulse(5, 1.3, 0.42, 3);
    this.tracks.setPulse(5, 1.7, 0.45, 6);
    this.markers.set(0, 0, 0, 0, 0.3, PAL.white, SHAPE.RING, 0, 0, 2.2);

    this.shellMat = new THREE.ShaderMaterial({
      vertexShader: SHELL_VERT,
      fragmentShader: SHELL_FRAG,
      uniforms: { uOpacity: { value: 0 } },
      ...ADDITIVE,
      side: THREE.BackSide,
    });
    this.shell = new THREE.Mesh(new THREE.SphereGeometry(R * 1.002, 64, 32), this.shellMat);
    this.shell.renderOrder = 2;
    this.shell.visible = false;

    this.gwMat = new THREE.ShaderMaterial({
      vertexShader: GW_VERT,
      fragmentShader: GW_FRAG,
      uniforms: { uOpacity: { value: 0 }, uTime: shared.uTime },
      ...ADDITIVE,
      side: THREE.DoubleSide,
    });
    this.gwMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.gwMat);
    this.gwMesh.frustumCulled = false;
    this.gwMesh.renderOrder = 4;
    this.gwMesh.visible = false;

    this.group.add(
      this.shell,
      this.grid.mesh,
      this.ecliptic.mesh,
      this.gwMesh,
      this.gwRipples.mesh,
      this.circles.mesh,
      this.beams.mesh,
      this.focusBeam.mesh,
      this.tracks.mesh,
      this.markers.mesh,
    );

    this.focusLabel = layer.create('lbl--alert', true);
    this.focusLabel.dx = 34;
    for (let i = 0; i < MAX_CALLOUTS; i++) {
      const l = layer.create('lbl--gcn', true);
      l.dx = 26;
      this.calloutLabels.push(l);
    }
    for (const h of [0, 6, 12, 18]) {
      const label = layer.create('lbl--grid');
      label.setHtml(`${h}h`);
      label.align = 'center';
      label.dy = -16;
      this.hourLabels.push({ label, pos: raDecToVec3(h * 15, 0, R * 1.01, new THREE.Vector3()) });
    }
    const ecl = layer.create('lbl--grid lbl--ecl');
    ecl.setHtml('ECLIPTIC');
    ecl.align = 'center';
    ecl.dy = -16;
    this.hourLabels.push({
      label: ecl,
      pos: eclipticToWorld(new THREE.Vector3(Math.cos(40 * DEG), Math.sin(40 * DEG), 0)).multiplyScalar(R * 1.01),
    });
  }

  private buildGrid(): void {
    const v = new THREE.Vector3();
    const N = 64;
    const pts = new Float32Array((N + 1) * 3);
    const gridCol: RGB = [0.46, 0.64, 0.98];
    // meridians of right ascension every 2h
    for (let ra = 0; ra < 360; ra += 30) {
      for (let k = 0; k <= N; k++) {
        raDecToVec3(ra, -86 + (172 * k) / N, R, v);
        pts[k * 3] = v.x; pts[k * 3 + 1] = v.y; pts[k * 3 + 2] = v.z;
      }
      this.grid.polyline(pts, N + 1, gridCol, () => (ra % 90 === 0 ? 0.42 : 0.24));
    }
    // parallels of declination; the celestial equator reads brighter
    for (const dec of [-60, -30, 0, 30, 60]) {
      for (let k = 0; k < N; k++) {
        raDecToVec3((360 * k) / N, dec, R, v);
        pts[k * 3] = v.x; pts[k * 3 + 1] = v.y; pts[k * 3 + 2] = v.z;
      }
      this.grid.polyline(pts, N, dec === 0 ? PAL.cyan : gridCol, () => (dec === 0 ? 0.62 : 0.24), { closed: true });
    }
    this.grid.commit();

    const M = 96;
    const e = new Float32Array(M * 3);
    for (let k = 0; k < M; k++) {
      const l = (TAU * k) / M;
      eclipticToWorld(v.set(Math.cos(l), Math.sin(l), 0)).multiplyScalar(R);
      e[k * 3] = v.x; e[k * 3 + 1] = v.y; e[k * 3 + 2] = v.z;
    }
    this.ecliptic.polyline(e, M, PAL.amber, () => 0.8, { closed: true });
    this.ecliptic.commit();
  }

  setSnapshot(s: ObservatorySnapshot): void {
    const now = nowMs();
    const plotted: Plotted[] = [];
    const v = new THREE.Vector3();
    const east = new THREE.Vector3();
    const north = new THREE.Vector3();
    const p = new THREE.Vector3();

    this.circles.clear();
    this.beams.clear();
    this.tracks.clear();
    let sprite = 1; // slot 0 is the arrival ping
    let beamCount = 0;
    let trackCount = 0;
    let plottedEvents = 0;

    /** Appends a small circle of angular radius `rad` around `axis` on a sphere of radius `r`. */
    const circle = (axis: THREE.Vector3, rad: number, r: number, segs: number, col: RGB, alpha: number): void => {
      tangentFrame(axis, east, north);
      const pts = new Float32Array(segs * 3);
      for (let k = 0; k < segs; k++) {
        const a = (TAU * k) / segs;
        p.copy(axis).multiplyScalar(Math.cos(rad)).addScaledVector(east, Math.sin(rad) * Math.cos(a)).addScaledVector(north, Math.sin(rad) * Math.sin(a));
        pts[k * 3] = p.x * r; pts[k * 3 + 1] = p.y * r; pts[k * 3 + 2] = p.z * r;
      }
      this.circles.polyline(pts, segs, col, () => alpha, { closed: true });
    };

    const gwIds = new Set(s.gcn.gravitationalWaves.map((g) => g.id));
    const events = [...s.gcn.events].sort((a, b) => parseTime(b.time, 0) - parseTime(a.time, 0));
    const feed: AlertEntry[] = [];

    // ── GCN circulars ──
    for (const g of events) {
      const entry: AlertEntry = {
        key: `gcn:${g.id || g.eventId}`,
        eventId: g.eventId || g.id,
        mission: g.mission,
        kind: KIND_COL[g.kind] ? g.kind : 'OTHER',
        timeMs: parseTime(g.time, now),
        raDeg: g.raDeg,
        decDeg: g.decDeg,
        estimated: Boolean(g.coordsEstimated),
        note: g.subject,
      };
      feed.push(entry);
      if (g.raDeg === null || g.decDeg === null || plottedEvents >= MAX_EVENTS) continue;
      if (entry.kind === 'GW' && gwIds.has(g.eventId)) continue; // drawn as a banana below

      const dir = raDecToVec3(g.raDeg, g.decDeg, 1, new THREE.Vector3());
      const col = KIND_COL[entry.kind];
      const ph = hash01(entry.key);
      let size = 2.0 * U;
      let beam = true;
      if (entry.kind === 'NEUTRINO') {
        size = 1.5 * U;
        beam = false;
        this.markers.set(sprite, dir.x * R, dir.y * R, dir.z * R, size, col, SHAPE.RING, 1, ph, 1.2);
        if (trackCount < MAX_TRACKS) {
          // straight through the planet and out the far side
          for (let k = 0; k < TRACK_SEGS; k++) {
            const t0 = k / TRACK_SEGS;
            const t1 = (k + 1) / TRACK_SEGS;
            const r0 = R * (1 - 1.6 * t0);
            const r1 = R * (1 - 1.6 * t1);
            const a0 = 1.1 * (1 - 0.6 * t0);
            const a1 = 1.1 * (1 - 0.6 * t1);
            this.tracks.seg(dir.x * r0, dir.y * r0, dir.z * r0, dir.x * r1, dir.y * r1, dir.z * r1, col, a0, a1, ph + t0, ph + t1, PAL.white);
          }
          // glowing portals where the track enters and leaves the planet
          circle(dir, 13 * DEG, 1.02, PORTAL_SEGS, PAL.ice, 1);
          circle(v.copy(dir).multiplyScalar(-1), 13 * DEG, 1.02, PORTAL_SEGS, col, 0.8);
          const g0 = 1 + MAX_EVENTS + MAX_GW + MAX_OPTICAL + trackCount * 2;
          this.markers.set(g0, dir.x * 1.03, dir.y * 1.03, dir.z * 1.03, 0.2, PAL.white, SHAPE.RING, 1, ph, 2.4);
          this.markers.set(g0 + 1, -dir.x * 1.03, -dir.y * 1.03, -dir.z * 1.03, 0.2, PAL.ice, SHAPE.RING, 0.85, ph + 0.5, 2.4);
          trackCount++;
        }
      } else if (entry.kind === 'OPTICAL') {
        size = 1.05 * U;
        beam = false;
        this.markers.set(sprite, dir.x * R, dir.y * R, dir.z * R, size, col, SHAPE.DIAMOND, 1, ph);
      } else if (entry.kind === 'GW') {
        size = 1.3 * U;
        this.markers.set(sprite, dir.x * R, dir.y * R, dir.z * R, size, col, SHAPE.RING, 1, ph, 0.4);
      } else {
        this.markers.set(sprite, dir.x * R, dir.y * R, dir.z * R, size, col, SHAPE.STARBURST, 1, ph);
        // localisation error circle
        circle(dir, clamp(g.errorRadiusDeg ?? 3, 1.6, 26) * DEG, R, CIRCLE_SEGS, col, entry.estimated ? 0.5 : 0.92);
        // standing arrival beam for the freshest few
        if (beamCount < 8) {
          for (let k = 0; k < BEAM_SEGS; k++) {
            const t0 = k / BEAM_SEGS;
            const t1 = (k + 1) / BEAM_SEGS;
            const r0 = R + (1.03 - R) * t0;
            const r1 = R + (1.03 - R) * t1;
            this.beams.seg(dir.x * r0, dir.y * r0, dir.z * r0, dir.x * r1, dir.y * r1, dir.z * r1, col, 0.42, 0.42, ph + t0 * 2, ph + t1 * 2);
          }
          beamCount++;
        }
      }
      plotted.push({ entry, dir, sprite, baseSize: size, col, beam });
      sprite++;
      plottedEvents++;
    }
    // unused portal glows stay dark
    for (let k = trackCount * 2; k < MAX_TRACKS * 2; k++) this.markers.setAlpha(1 + MAX_EVENTS + MAX_GW + MAX_OPTICAL + k, 0);

    // ── gravitational-wave superevents: probability bananas ──
    const gws = [...s.gcn.gravitationalWaves].sort((a, b) => parseTime(b.time, 0) - parseTime(a.time, 0)).slice(0, MAX_GW);
    const pos: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    const q = new THREE.Vector3();
    const e1 = new THREE.Vector3();
    const e2 = new THREE.Vector3();
    const t = new THREE.Vector3();
    gws.forEach((g, gi) => {
      const dir = raDecToVec3(g.raDeg, g.decDeg, 1, new THREE.Vector3());
      const entry: AlertEntry = {
        key: `gw:${g.id}`,
        eventId: g.id,
        mission: 'LIGO · Virgo · KAGRA',
        kind: 'GW',
        timeMs: parseTime(g.time, now),
        raDeg: g.raDeg,
        decDeg: g.decDeg,
        estimated: false,
        note: `${g.classification || 'CBC'}${g.significant ? ' · SIGNIFICANT' : ''}${g.isMock ? ' · MOCK' : ''}`,
      };
      feed.push(entry);

      // banana: a tapered band along a small circle through the centroid
      tangentFrame(dir, east, north);
      const pa = g.positionAngleDeg * DEG;
      t.copy(north).multiplyScalar(Math.cos(pa)).addScaledVector(east, Math.sin(pa));
      const rho = 62 * DEG;
      const perp = new THREE.Vector3().crossVectors(dir, t).normalize();
      q.copy(dir).multiplyScalar(Math.cos(rho)).addScaledVector(perp, Math.sin(rho)).normalize();
      e1.copy(dir).addScaledVector(q, -dir.dot(q)).normalize();
      e2.crossVectors(q, e1);
      const len = clamp(g.arcLengthDeg, 6, 150) * DEG;
      const wid = clamp(g.arcWidthDeg, 2.5, 40) * DEG;
      const phiMax = len / 2 / Math.sin(rho);
      const base = pos.length / 3;
      const ph = hash01(entry.key);
      for (let iu = 0; iu <= GW_NU; iu++) {
        const u = (iu / GW_NU) * 2 - 1;
        const phi = u * phiMax;
        const hw = (wid / 2) * Math.pow(Math.max(1 - u * u, 0), 0.42);
        for (let iv = 0; iv <= GW_NV; iv++) {
          const vv = (iv / GW_NV) * 2 - 1;
          const ang = rho + vv * hw;
          p.copy(q)
            .multiplyScalar(Math.cos(ang))
            .addScaledVector(e1, Math.sin(ang) * Math.cos(phi))
            .addScaledVector(e2, Math.sin(ang) * Math.sin(phi))
            .multiplyScalar(R * 0.996);
          pos.push(p.x, p.y, p.z);
          uv.push(u, vv, ph);
        }
      }
      for (let iu = 0; iu < GW_NU; iu++) {
        for (let iv = 0; iv < GW_NV; iv++) {
          const a = base + iu * (GW_NV + 1) + iv;
          const b = a + GW_NV + 1;
          idx.push(a, b, a + 1, a + 1, b, b + 1);
        }
      }
      this.gwRipples.set(gi, dir, R * Math.tan(clamp(len * 0.45, 0.16, 0.5)), PAL.cyan, 0.55, ph, 0.13, 3);

      const s2 = sprite++;
      this.markers.set(s2, dir.x * R, dir.y * R, dir.z * R, 0.7 * U, PAL.cyan, SHAPE.DOT, 0.95, ph);
      plotted.push({ entry, dir, sprite: s2, baseSize: 0.7 * U, col: PAL.cyan, beam: true });
    });
    this.gwRipples.count = gws.length;
    this.gwRipples.commit();
    const geo = new THREE.BufferGeometry();
    if (pos.length) {
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('aUv', new THREE.Float32BufferAttribute(uv, 3));
      geo.setIndex(idx);
    }
    this.gwMesh.geometry.dispose();
    this.gwMesh.geometry = geo;
    this.hasGw = pos.length > 0;

    // ── optical transients: magenta diamond beacons; the newest can take the focus ──
    const opt = [...s.gcn.opticalTransients].sort((a, b) => parseTime(b.time, 0) - parseTime(a.time, 0));
    const optFeed: AlertEntry[] = [];
    opt.slice(0, MAX_OPTICAL).forEach((o, oi) => {
      raDecToVec3(o.raDeg, o.decDeg, R, v);
      const strength = clamp(o.probability, 0.2, 1);
      const size = (0.78 + 0.34 * strength) * U;
      const slot = sprite++;
      this.markers.set(slot, v.x, v.y, v.z, size, PAL.magenta, SHAPE.DIAMOND, 0.72 + 0.28 * strength, hash01(o.id));
      if (oi < OPTICAL_FOCUSABLE) {
        const entry: AlertEntry = {
          key: `opt:${o.id}`,
          eventId: o.id,
          mission: o.survey || 'ALeRCE',
          kind: 'OPTICAL',
          timeMs: parseTime(o.time, now),
          raDeg: o.raDeg,
          decDeg: o.decDeg,
          estimated: false,
          note: `${o.classification || 'Transient'}${o.magnitude !== null ? ` · mag ${o.magnitude.toFixed(1)}` : ''}`,
        };
        optFeed.push(entry);
        plotted.push({ entry, dir: v.clone().normalize(), sprite: slot, baseSize: size, col: PAL.magenta, beam: false });
      }
    });

    this.markers.count = 1 + MAX_EVENTS + MAX_GW + MAX_OPTICAL + trackCount * 2;
    // slots between the last live marker and the portal glows must not draw
    for (let k = sprite; k < 1 + MAX_EVENTS + MAX_GW + MAX_OPTICAL; k++) this.markers.setAlpha(k, 0);
    this.markers.commit();
    this.circles.commit();
    this.beams.commit();
    this.tracks.commit();

    // feed: newest high-energy alerts first, with one optical transient kept in view
    feed.sort((a, b) => b.timeMs - a.timeMs);
    const top = feed.slice(0, optFeed.length ? 3 : 4);
    this.feed = [...top, ...optFeed.slice(0, 4 - top.length)].sort((a, b) => b.timeMs - a.timeMs);

    plotted.sort((a, b) => b.entry.timeMs - a.entry.timeMs);
    const prevKey = this.focusKey;
    this.plotted = plotted;
    this.buildCallouts();
    const keep = plotted.findIndex((x) => x.entry.key === prevKey);
    this.focusIndex = keep >= 0 ? keep : 0;
    this.applyFocus();

    this.counts = { gcn: s.gcn.events.length, gw: s.gcn.gravitationalWaves.length, optical: s.gcn.opticalTransients.length };
  }

  private hasGw = false;

  /** Name tags for the freshest alert of each kind (plotted is newest-first). */
  private buildCallouts(): void {
    const out: Callout[] = [];
    let bursts = 0;
    let nu = 0;
    let gw = 0;
    let optical = 0;
    for (const pl of this.plotted) {
      if (out.length >= MAX_CALLOUTS) break;
      const e = pl.entry;
      const banana = e.key.startsWith('gw:');
      let note = e.mission;
      if (e.kind === 'NEUTRINO') {
        if (nu++ >= 1) continue;
      } else if (e.kind === 'OPTICAL') {
        if (optical++ >= 1) continue;
        // classification is the interesting part of a transient: "SN IA", "TDE", …
        note = e.note.split('·')[0].trim() || 'TRANSIENT';
      } else if (e.kind === 'GW') {
        if (!banana || gw++ >= 1) continue;
        note = 'LIGO-VIRGO-KAGRA';
      } else if (bursts++ >= 3) {
        continue;
      }
      const label = this.calloutLabels[out.length];
      label.el.className = `lbl lbl--gcn lbl--k-${e.kind}`;
      label.setHtml(calloutHtml(e, note));
      // a banana is wide and bright: stand its tag well clear of the core
      label.dx = banana ? 44 : pl.beam ? 30 : 22;
      out.push({ label, plot: pl, pos: pl.dir.clone().multiplyScalar(R) });
    }
    this.callouts = out;
  }

  /** D-pad Up in Act 4: jump to the next alert. */
  cycleFocus(): void {
    if (!this.plotted.length) return;
    this.focusIndex = (this.focusIndex + 1) % this.plotted.length;
    this.focusTimer = 0;
    this.applyFocus();
  }

  private applyFocus(): void {
    const f = this.plotted[this.focusIndex];
    this.focusBeam.clear();
    if (!f) {
      this.focusKey = '';
      this.focusBeam.commit();
      this.markers.setAlpha(0, 0);
      this.markers.commit(false, false, true);
      return;
    }
    this.focusKey = f.entry.key;
    for (const pl of this.plotted) this.markers.setSize(pl.sprite, pl === f ? pl.baseSize * 1.5 : pl.baseSize);

    if (f.beam) {
      const d = f.dir;
      for (let k = 0; k < BEAM_SEGS; k++) {
        const t0 = k / BEAM_SEGS;
        const t1 = (k + 1) / BEAM_SEGS;
        const r0 = R + (1.03 - R) * t0;
        const r1 = R + (1.03 - R) * t1;
        this.focusBeam.seg(d.x * r0, d.y * r0, d.z * r0, d.x * r1, d.y * r1, d.z * r1, f.col, 0.55 + 0.3 * t0, 0.55 + 0.3 * t1, t0 * 2.5, t1 * 2.5, PAL.white);
      }
      // the ping where the beam lands on the facing side of Earth
      const c = mixRgb(f.col, PAL.white, 0.5);
      this.markers.setPos(0, d.x * 1.035, d.y * 1.035, d.z * 1.035);
      this.markers.setColor(0, c[0], c[1], c[2]);
      this.markers.setAlpha(0, 1);
    } else {
      this.markers.setAlpha(0, 0);
    }
    this.markers.commit();
    this.focusBeam.commit();
    this.focusPulse = 1;

    const e = f.entry;
    this.focusLabel.el.className = `lbl lbl--alert lbl--k-${e.kind}`;
    this.focusLabel.setHtml(calloutHtml(e, e.kind === 'OPTICAL' ? e.note.split('·')[0].trim() || e.mission : e.mission));
    this.focusLabel.dx = e.key.startsWith('gw:') ? 48 : 36;
  }

  update(camera: THREE.Camera, dt: number, opacity: number, labelAlpha: number, earth: EarthSystem, autoCycle: boolean): void {
    const on = opacity > 0.004;
    this.grid.opacity = opacity;
    this.ecliptic.opacity = opacity * 0.95;
    this.circles.opacity = opacity;
    this.beams.opacity = opacity * 0.85;
    this.tracks.opacity = opacity;
    this.markers.opacity = opacity;
    this.gwRipples.opacity = opacity * 0.8;
    this.shellMat.uniforms.uOpacity.value = opacity;
    this.shell.visible = on;
    this.gwMat.uniforms.uOpacity.value = opacity;
    this.gwMesh.visible = on && this.hasGw;

    this.focusPulse = damp(this.focusPulse, 0, 0.9, dt);
    const f = this.plotted[this.focusIndex];
    this.focusBeam.opacity = opacity * (0.7 + 0.3 * this.focusPulse);

    if (on && autoCycle && this.plotted.length > 1) {
      this.focusTimer += dt;
      if (this.focusTimer > 7.5) this.cycleFocus();
    }

    // the focused burst lights the hemisphere of Earth that faces it
    if (f && on) {
      const k = f.entry.kind;
      const gain = k === 'NEUTRINO' || k === 'OPTICAL' ? 0.25 : k === 'GW' ? 0.4 : 1;
      earth.grbDir.copy(f.dir);
      earth.grbCol.set(f.col[0], f.col[1], f.col[2]);
      earth.grbAmount = opacity * gain * (0.5 + 0.7 * this.focusPulse);
    } else {
      earth.grbAmount = 0;
    }

    if (labelAlpha > 0.02) {
      const eye = camera.position;
      if (f) {
        this.tmp.copy(f.dir).multiplyScalar(R);
        this.layer.place(this.focusLabel, this.tmp, camera, 80, labelAlpha);
      }
      for (let i = 0; i < this.callouts.length; i++) {
        const c = this.callouts[i];
        if (c.plot === f || occludedBySphere(eye, c.pos, 1.05)) continue;
        // tags on the far wall of the sphere stay, a step quieter than the near ones
        const far = facing(eye, c.pos) < 0;
        this.layer.place(c.label, c.pos, camera, (far ? 52 : 62) - i, labelAlpha * (far ? 0.72 : 0.95));
      }
      for (const h of this.hourLabels) this.layer.place(h.label, h.pos, camera, 4, labelAlpha * 0.95);
    }
  }
}
