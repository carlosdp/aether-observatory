/**
 * NASA Deep Space Network — live telemetry.
 *
 * Each complex (Goldstone, Madrid, Canberra) carries a ground beacon that
 * pulses while it has a spacecraft on the line. Every active dish projects a
 * thin cyan→gold carrier along the antenna's real azimuth/elevation, and
 * radio wavefronts ride that carrier outward: curved crests that leave the
 * dish, widen with distance and fade into space.
 *
 * The wavefronts are one instanced draw call animated entirely in the vertex
 * shader — no per-frame CPU work or buffer uploads.
 */
import * as THREE from 'three';
import type { Label, LabelLayer } from '../hud/labels';
import type { DsnLink } from '../types';
import { DEG, clamp, escapeHtml, fmtRtlt, latLonToVec3, occludedBySphere, tangentFrame } from '../util';
import { GlowLines } from './glowlines';
import { RippleBatch } from './ripples';
import { ADDITIVE, PAL, mixRgb, shared, type RGB } from './shared';
import { SpriteBatch, SHAPE } from './sprites';

const BEAM_SEGS = 12;
const MAX_BEAMS = 14;
const MAX_LABELS = 6;
/** Call-outs on screen at once (the rest are on the far side or wait their turn). */
const VISIBLE_LABELS = 5;
const BEAM_LENGTH = 3.3;
/** Wave crests in flight along each beam at any moment. */
const WAVES_PER_BEAM = 6;
const WAVE_SEGS = 18;
/** How far a crest travels before it has fully faded (Earth radii). */
const WAVE_REACH = 1.9;

const COMPLEXES: ReadonlyArray<{ code: string; name: string; lat: number; lon: number }> = [
  { code: 'gdscc', name: 'Goldstone', lat: 35.4267, lon: -116.89 },
  { code: 'mdscc', name: 'Madrid', lat: 40.4314, lon: -4.248 },
  { code: 'cdscc', name: 'Canberra', lat: -35.4014, lon: 148.9817 },
];

const ARROWS =
  '<svg class="lbl-swap" viewBox="0 0 24 16" aria-hidden="true"><path d="M2 5h17m-4-4 4 4-4 4M22 11H5m4 4-4-4 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const WAVE_VERT = /* glsl */ `
attribute vec3 iOrigin;
attribute vec3 iDir;
attribute vec3 iWave; // phase, gain, spread
uniform vec2 uRes;
uniform float uTime;
uniform float uSpeed;
uniform float uReach;
uniform float uWidth;
varying float vT;
varying float vSide;
varying float vArc;
varying float vGain;

void main() {
  // 0 → 1 as the crest travels from the dish out to the end of its reach
  float t = fract(iWave.x + uTime * uSpeed);
  float sc = length(modelViewMatrix[0].xyz);
  float s = uReach * (0.035 + 0.965 * pow(t, 1.2));
  // the crest widens like a parabola with distance and keeps a constant sweep of arc
  float h = iWave.z * (0.03 + 0.1 * pow(s, 0.72));
  float rc = h * 1.2;
  float ang = position.x * 0.98;

  vec3 o = (modelViewMatrix * vec4(iOrigin, 1.0)).xyz;
  vec3 d = normalize(mat3(modelViewMatrix) * iDir);
  vec3 apex = o + d * s * sc;
  // the crest lies in the plane that contains the beam and faces the viewer
  vec3 n = cross(d, normalize(-apex));
  float nl = length(n);
  n = nl > 1e-3 ? n / nl : vec3(1.0, 0.0, 0.0);

  vec3 radial = cos(ang) * d + sin(ang) * n;
  vec3 p = apex + (radial - d) * rc * sc;
  vec4 clip = projectionMatrix * vec4(p, 1.0);
  vec4 ahead = projectionMatrix * vec4(p + radial * rc * sc * 0.2, 1.0);
  vec2 sd = (ahead.xy / ahead.w - clip.xy / clip.w) * uRes;
  float sl = length(sd);
  sd = sl > 1e-4 ? sd / sl : vec2(0.0, 1.0);
  // constant pixel thickness, a little broader as the crest spreads
  float w = uWidth * uRes.y / 1080.0 * (0.8 + 0.7 * t);
  clip.xy += sd * position.y * w / uRes * clip.w;
  gl_Position = clip;

  vT = t;
  vSide = position.y;
  vArc = position.x;
  // beams aimed almost straight at the lens foreshorten to nothing: let them go quietly,
  // and never draw a crest that is about to cross the near plane
  vGain = iWave.y * smoothstep(0.06, 0.35, nl) * smoothstep(0.12, 0.6, -p.z);
}
`;

const WAVE_FRAG = /* glsl */ `
uniform float uOpacity;
varying float vT;
varying float vSide;
varying float vArc;
varying float vGain;

void main() {
  float edge = 1.0 - smoothstep(0.22, 1.0, abs(vSide));
  float tips = 1.0 - smoothstep(0.5, 1.0, abs(vArc));
  float birth = smoothstep(0.0, 0.06, vT);
  float fade = pow(1.0 - vT, 1.15);
  float a = min(edge * tips * birth * fade * vGain * 1.5, 1.0) * uOpacity;
  if (a < 0.003) discard;
  // bright cyan at the dish, warming to gold as the signal heads for deep space
  vec3 col = mix(vec3(0.36, 0.92, 1.0), vec3(1.0, 0.8, 0.42), smoothstep(0.06, 0.8, vT));
  col = mix(col, vec3(1.0), (1.0 - smoothstep(0.0, 0.4, abs(vSide))) * 0.55 * (1.0 - vT));
  gl_FragColor = vec4(col * a, a);
}
`;

/** Propagating RF wavefronts for every active beam: one instanced draw call. */
class RadioWaves {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;
  private readonly data: Float32Array;
  private readonly buffer: THREE.InstancedInterleavedBuffer;
  private readonly geometry: THREE.InstancedBufferGeometry;
  private count = 0;

  constructor(private readonly capacity: number) {
    // a curved ribbon: x = −1…1 along the crest, y = ±1 across its thickness
    const pos: number[] = [];
    const idx: number[] = [];
    for (let i = 0; i <= WAVE_SEGS; i++) {
      const a = (i / WAVE_SEGS) * 2 - 1;
      pos.push(a, -1, 0, a, 1, 0);
      if (i < WAVE_SEGS) {
        const k = i * 2;
        idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
      }
    }
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    this.data = new Float32Array(capacity * 9);
    this.buffer = new THREE.InstancedInterleavedBuffer(this.data, 9, 1);
    geo.setAttribute('iOrigin', new THREE.InterleavedBufferAttribute(this.buffer, 3, 0));
    geo.setAttribute('iDir', new THREE.InterleavedBufferAttribute(this.buffer, 3, 3));
    geo.setAttribute('iWave', new THREE.InterleavedBufferAttribute(this.buffer, 3, 6));
    geo.instanceCount = 0;
    this.geometry = geo;

    this.material = new THREE.ShaderMaterial({
      vertexShader: WAVE_VERT,
      fragmentShader: WAVE_FRAG,
      uniforms: {
        uRes: shared.uRes,
        uTime: shared.uTime,
        uOpacity: { value: 0 },
        uSpeed: { value: 0.105 },
        uReach: { value: WAVE_REACH },
        uWidth: { value: 3.5 },
      },
      ...ADDITIVE,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 7;
    this.mesh.visible = false;
  }

  clear(): void {
    this.count = 0;
  }

  /** Adds the train of crests for one beam. */
  addBeam(origin: THREE.Vector3, dir: THREE.Vector3, phase: number, gain: number, spread: number): void {
    for (let k = 0; k < WAVES_PER_BEAM && this.count < this.capacity; k++) {
      let o = this.count * 9;
      const d = this.data;
      d[o++] = origin.x; d[o++] = origin.y; d[o++] = origin.z;
      d[o++] = dir.x; d[o++] = dir.y; d[o++] = dir.z;
      d[o++] = phase + k / WAVES_PER_BEAM;
      d[o++] = gain;
      d[o] = spread;
      this.count++;
    }
  }

  commit(): void {
    this.geometry.instanceCount = this.count;
    this.buffer.needsUpdate = true;
  }

  set opacity(v: number) {
    this.material.uniforms.uOpacity.value = v;
    this.mesh.visible = v > 0.003 && this.count > 0;
  }
}

interface Beam {
  key: string;
  station: string;
  dish: string;
  targets: string[];
  rtlt: number | null;
  /** Earth-fixed anchor for the label, part-way along the beam. */
  anchor: THREE.Vector3;
  label: Label | null;
}

function dishLabel(d: string): string {
  const m = /^DSS[-\s]?(\d+)$/i.exec(d.trim());
  return m ? `DSS-${m[1]}` : d.toUpperCase();
}

const DISH_ACTIVE: RGB = mixRgb(PAL.cyan, PAL.white, 0.45);

export class DsnBeams {
  readonly beams = new GlowLines(MAX_BEAMS * BEAM_SEGS, { width: 1.9, soft: 0.18, renderOrder: 7 });
  readonly waves = new RadioWaves(MAX_BEAMS * WAVES_PER_BEAM);
  /** Crisp dish dots (2 per complex: core + sonar ping). */
  readonly stations = new SpriteBatch(COMPLEXES.length * 2, { minPx: 5, maxPx: 30, renderOrder: 8 });
  /** Concentric ground rings draped on the surface around each complex. */
  readonly ground = new RippleBatch(COMPLEXES.length, 1.006, { renderOrder: 5, ringGain: 1.25, ringWidth: 0.085, coreGain: 0.35 });
  activeLinks = 0;
  /** Compact summary of the brightest link for the HUD. */
  headline = '';

  private list: Beam[] = [];
  private readonly labels: Label[] = [];
  private readonly world = new THREE.Vector3();
  private readonly sites: THREE.Vector3[] = [];

  constructor(private readonly parent: THREE.Object3D, private readonly layer: LabelLayer) {
    parent.add(this.ground.mesh, this.beams.mesh, this.waves.mesh, this.stations.mesh);
    // fast, fine carrier ticks racing up the beam beneath the slower wavefronts
    this.beams.setPulse(9, 1.9, 0.5, 3);
    for (const c of COMPLEXES) this.sites.push(latLonToVec3(c.lat, c.lon, 1, new THREE.Vector3()));
    this.paintComplexes([0, 0, 0]);
    for (let i = 0; i < MAX_LABELS; i++) {
      const l = layer.create('lbl--dsn', true);
      l.dx = 18;
      this.labels.push(l);
    }
  }

  /** Ground beacons: bright and busy while a complex is talking, a dim slow heartbeat on standby. */
  private paintComplexes(active: readonly number[]): void {
    this.sites.forEach((site, i) => {
      const on = active[i] > 0;
      const ph = i / 3;
      this.ground.set(i, site, on ? 0.105 : 0.055, on ? DISH_ACTIVE : PAL.cyan, on ? 1 : 0.38, ph, on ? 0.42 : 0.14, on ? 3 : 1);
      const r = 1.012;
      this.stations.set(i * 2, site.x * r, site.y * r, site.z * r, on ? 0.02 : 0.013, on ? PAL.white : PAL.cyan, SHAPE.DOT, on ? 1 : 0.55, ph);
      this.stations.set(i * 2 + 1, site.x * r, site.y * r, site.z * r, on ? 0.058 : 0.03, on ? PAL.gold : PAL.cyan, SHAPE.RING, on ? 0.9 : 0.3, ph, on ? 1.4 : 0.1);
    });
    this.ground.count = COMPLEXES.length;
    this.ground.commit();
    this.stations.count = COMPLEXES.length * 2;
    this.stations.commit();
  }

  setLinks(links: DsnLink[]): void {
    const groups = new Map<string, { link: DsnLink; targets: string[]; rtlt: number | null }>();
    let active = 0;
    for (const l of links) {
      if (!l.active) continue;
      active++;
      const key = `${l.stationCode}|${l.dishName}`;
      const g = groups.get(key);
      const t = l.targetName.trim().toUpperCase();
      if (g) {
        if (t && !g.targets.includes(t)) g.targets.push(t);
        if (l.rtltSeconds !== null && (g.rtlt === null || l.rtltSeconds > g.rtlt)) g.rtlt = l.rtltSeconds;
      } else {
        groups.set(key, { link: l, targets: t ? [t] : [], rtlt: l.rtltSeconds });
      }
    }
    this.activeLinks = active;

    // deepest links first: they make the most striking labels
    const sorted = [...groups.entries()].sort((a, b) => (b[1].rtlt ?? 0) - (a[1].rtlt ?? 0)).slice(0, MAX_BEAMS);

    this.beams.clear();
    this.waves.clear();
    const origin = new THREE.Vector3();
    const up = new THREE.Vector3();
    const east = new THREE.Vector3();
    const north = new THREE.Vector3();
    const dir = new THREE.Vector3();
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const next: Beam[] = [];
    const busy = [0, 0, 0];
    const perSite = [0, 0, 0];

    sorted.forEach(([key, g], idx) => {
      const l = g.link;
      latLonToVec3(l.stationLat, l.stationLon, 1, up);
      tangentFrame(up, east, north);
      const el = clamp(l.elevationDeg, 9, 89) * DEG;
      const az = l.azimuthDeg * DEG;
      dir
        .copy(north)
        .multiplyScalar(Math.cos(az) * Math.cos(el))
        .addScaledVector(east, Math.sin(az) * Math.cos(el))
        .addScaledVector(up, Math.sin(el))
        .normalize();
      origin.copy(up).multiplyScalar(1.008);

      // which complex is this dish at? (nearest site, so unknown station codes still light up)
      let site = -1;
      let best = 0.985;
      for (let i = 0; i < this.sites.length; i++) {
        const d = this.sites[i].dot(up);
        if (d > best) {
          best = d;
          site = i;
        }
      }
      const nth = site >= 0 ? perSite[site]++ : idx;
      if (site >= 0) busy[site]++;

      const phase = idx * 0.37;
      for (let k = 0; k < BEAM_SEGS; k++) {
        const t0 = k / BEAM_SEGS;
        const t1 = (k + 1) / BEAM_SEGS;
        // ease distance so the bright root is finely sampled
        a.copy(origin).addScaledVector(dir, BEAM_LENGTH * t0 * t0);
        b.copy(origin).addScaledVector(dir, BEAM_LENGTH * t1 * t1);
        const alpha0 = 1.05 * Math.pow(1 - t0, 1.4);
        const alpha1 = 1.05 * Math.pow(1 - t1, 1.4);
        this.beams.seg(a.x, a.y, a.z, b.x, b.y, b.z, mixRgb(PAL.cyan, PAL.gold, t0), alpha0, alpha1, phase + t0, phase + t1, mixRgb(PAL.cyan, PAL.gold, t1));
      }
      // a quieter second dish at the same complex keeps the sky from flooding
      this.waves.addBeam(origin, dir, (idx * 0.137) % 1, nth === 0 ? 1 : 0.72, 1 - Math.min(nth, 3) * 0.08);

      next.push({
        key,
        station: (l.stationName || l.stationCode).toUpperCase(),
        dish: dishLabel(l.dishName),
        targets: g.targets,
        rtlt: g.rtlt,
        // stagger call-outs from the same complex along their beams
        anchor: origin.clone().addScaledVector(dir, BEAM_LENGTH * (0.13 + 0.055 * Math.min(nth, 4))),
        label: null,
      });
    });
    this.beams.commit();
    this.waves.commit();
    this.paintComplexes(busy);

    // keep label DOM nodes stable for beams that persist between polls
    next.slice(0, MAX_LABELS).forEach((bm, i) => {
      bm.label = this.labels[i];
      const targets = bm.targets.length > 2 ? `${bm.targets.slice(0, 2).join(' · ')} +${bm.targets.length - 2}` : bm.targets.join(' · ');
      const rtlt = fmtRtlt(bm.rtlt);
      bm.label.setHtml(
        `<i class="lbl-dot"></i><span class="lbl-k">${escapeHtml(bm.station)} ${escapeHtml(bm.dish)}</span>${ARROWS}` +
          `<span class="lbl-v">${escapeHtml(targets || 'CARRIER')}</span>` +
          (rtlt ? `<span class="lbl-sep">·</span><span class="lbl-m">${rtlt}</span>` : ''),
      );
    });
    this.list = next;

    const top = next[0];
    this.headline = top ? `${top.station} ${top.dish} · ${top.targets[0] ?? ''}`.trim() : '';
  }

  update(camera: THREE.Camera, opacity: number, labelAlpha: number, earthScale: number): void {
    this.beams.opacity = opacity;
    this.waves.opacity = opacity;
    this.stations.opacity = opacity;
    this.ground.opacity = opacity;
    if (labelAlpha <= 0.02) return;
    this.parent.updateWorldMatrix(true, false);
    // at most a handful of call-outs at once: the globe has to stay readable under them
    let shown = 0;
    for (let i = 0; i < this.list.length && shown < VISIBLE_LABELS; i++) {
      const bm = this.list[i];
      if (!bm.label) continue;
      this.world.copy(bm.anchor).applyMatrix4(this.parent.matrixWorld);
      if (occludedBySphere(camera.position, this.world, earthScale * 1.01)) continue;
      if (this.layer.place(bm.label, this.world, camera, 40 - i, labelAlpha)) shown++;
    }
  }
}
