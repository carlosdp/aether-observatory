/**
 * Act 4 — Inner Solar System Orrery.
 *
 * The Sun sits at its true direction and (schematic) distance from Earth, so
 * the same star that lights the globe in Act 1 becomes the hub of the orrery
 * when the camera pulls out. Planets are placed at their real heliocentric
 * longitudes for the current instant.
 *
 *   Sun            procedural photosphere + live SDO AIA disc, corona billboard
 *   solar wind     Parker-spiral stream particles (speed from live km/s)
 *   CME            golden plasma wavefronts expanding along the launch direction
 *   JPL CAD        confirmed close approaches — cyan diamonds + orbit arcs with comet heads
 *   CNEOS Scout    unconfirmed candidates — amber diamond beacons + fanned uncertainty orbits
 *
 * Near-Earth objects are the point of this Act, and at true heliocentric scale
 * every one of them would sit inside the (hugely magnified) globe. They are
 * therefore plotted in the same magnified geocentric frame as the Moon: bearing
 * from the orbit solution, range from the closest-approach distance on the log
 * scale of `nearEarthRange` (Earth's surface = the globe, 1 LD = the dashed
 * ring). The orbit corridors are bent smoothly so they pass through the beacons.
 */
import * as THREE from 'three';
import {
  AU_KM,
  AU_UNITS,
  EARTH_ORRERY_SCALE,
  LD_PER_AU,
  MOON_ORRERY_DIST,
  ORRERY_VIEW,
  meanToTrueAnomaly,
  nearEarthRange,
  orbitPointWorld,
  orreryViewDir,
  planetElements,
  toSmallBodyOrbit,
  eclipticToWorld,
  type Ephemeris,
  type PlanetElements,
  type PlanetName,
} from '../astro';
import { nowMs } from '../config';
import type { Label, LabelLayer } from '../hud/labels';
import type { CmeEvent, ObservatorySnapshot } from '../types';
import { DEG, TAU, clamp, damp, escapeHtml, fmtAge, fmtLd, hash01, lerp, parseTime, raDecToVec3, rng } from '../util';
import { GlowLines } from './glowlines';
import { ADDITIVE, PAL, shared, type RGB } from './shared';
import { SpriteBatch, SHAPE } from './sprites';

/** The Worker sends at most 15 Scout candidates and a fortnight of close approaches: every one gets a beacon. */
const MAX_APPROACHES = 16;
const MAX_CANDIDATES = 15;
const MAX_BODIES = MAX_CANDIDATES + MAX_APPROACHES;
const MAX_FAN = 8;
const FAN_SEGS = 36;
const FAN_PTS = FAN_SEGS + 1;
const FAN_SPAN = 58 * DEG;
const CA_SEGS = 64;
const CA_PTS = CA_SEGS + 1;
const CA_SPAN = 78 * DEG;
const ORBIT_SEGS = 160;
const LD_SEGS = 96;
const LEADER_SEGS = 4;
const WIND_COUNT = 1400;
const MAX_CME = 3;
/**
 * Name tags (besides the focused body's): a pool of the nearest candidates and
 * passes audition for room among the beacons; at most this many are up at once.
 */
const TAG_POOL_SCOUTS = 8;
const TAG_POOL_PASSES = 4;
const TAG_SCOUTS = 3;
const TAG_PASSES = 1;
const MAX_TAGS = TAG_POOL_SCOUTS + TAG_POOL_PASSES;

/** Schematic radius of the 1 LD ring, scene units. */
const LD_RANGE = MOON_ORRERY_DIST * EARTH_ORRERY_SCALE;
/** JWST at Sun–Earth L2 (1.5 million km ≈ 3.9 LD) on the same near-Earth scale. */
const L2_RANGE = nearEarthRange(3.9);
/** Orbit corridors never cut through the magnified globe. */
const GLOBE_CLEAR = EARTH_ORRERY_SCALE * 1.25;
/** Beacons stay this far (scene units, on screen) from the centre of the globe… */
const BEACON_CLEAR = EARTH_ORRERY_SCALE * 1.7;
/** …for any camera swing of the Act (± this angle around the mean vantage). */
const VIEW_SWING = 16 * DEG;
/** Minimum on-screen separation between two beacons, scene units (≈ 30 px at 1080p). */
const BEACON_SEP = 14;

/** Beacon radii in pixels at 1080p. */
const SCOUT_PX = 18;
const CAD_PX = 13.5;
const FOCUS_GROW = 1.45;

// world-sized glyph slots
const S_JWST = 0;
const S_EARTH = 1;
const S_MOON = 2;
const S_PLANET = 3; // mercury, venus, mars
const S_COUNT = 6;

const HOT_AMBER: RGB = [1.0, 0.8, 0.42];
/** Neutral mirror-white: amber and cyan are reserved for asteroids. */
const JWST_WHITE: RGB = [0.96, 0.95, 0.9];
const fanAlpha = (t: number): number => 0.115 * Math.pow(1 - Math.abs(t - 0.5) * 2, 1.15);
const caAlpha = (t: number): number => 0.62 * Math.pow(1 - Math.abs(t - 0.5) * 2, 0.9);

const SUN_VERT = /* glsl */ `
varying vec3 vNv;
varying vec3 vObj;
void main() {
  vNv = normalize(normalMatrix * normal);
  vObj = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SUN_FRAG = /* glsl */ `
uniform sampler2D uMap;
uniform float uHasMap;
uniform float uTime;
uniform float uFlare;
varying vec3 vNv;
varying vec3 vObj;

float hash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float noise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x), mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x), mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}

void main() {
  vec3 q = vObj * 3.4 + vec3(0.0, uTime * 0.035, uTime * 0.02);
  float n = noise(q) * 0.55 + noise(q * 2.3 + 4.0) * 0.3 + noise(q * 5.1 - 2.0) * 0.15;
  float mu = max(vNv.z, 0.0);
  vec3 hot = mix(vec3(1.0, 0.42, 0.07), vec3(1.0, 0.84, 0.42), smoothstep(0.25, 0.8, n));
  hot = mix(hot, vec3(1.0, 0.97, 0.86), pow(n, 3.0) * 0.7);
  vec3 proc = hot * (0.5 + 0.6 * pow(mu, 0.45));
  // live SDO disc, billboard-projected: the solar limb sits at ~0.79 of the frame half-width
  vec3 sdo = texture2D(uMap, vec2(0.5) + vNv.xy * 0.392).rgb;
  vec3 live = sdo * 1.35 + proc * 0.22;
  vec3 col = mix(proc, live, uHasMap * 0.9);
  col += vec3(1.0, 0.8, 0.5) * pow(1.0 - mu, 2.5) * 0.35;
  col *= 1.0 + uFlare * 0.5;
  gl_FragColor = vec4(col, 1.0);
}
`;

const CORONA_VERT = /* glsl */ `
uniform float uSize;
varying vec2 vP;
void main() {
  vec4 c = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  c.xy += position.xy * uSize;
  gl_Position = projectionMatrix * c;
  vP = position.xy;
}
`;

const CORONA_FRAG = /* glsl */ `
uniform float uTime;
uniform float uSpan;   // quad half-size in solar radii
uniform float uGain;
varying vec2 vP;
void main() {
  float r = length(vP) * uSpan;
  if (r > uSpan) discard;
  float ang = atan(vP.y, vP.x);
  float x = max(r - 1.0, 0.0);
  float streams = 0.62 + 0.38 * sin(ang * 7.0 + sin(ang * 3.0 + uTime * 0.11) * 1.6 + uTime * 0.06);
  streams *= 0.78 + 0.22 * sin(ang * 19.0 - uTime * 0.14);
  float inner = exp(-x * 6.5);
  float mid = exp(-x * 1.7) * streams;
  float wide = exp(-x * 0.55) * 0.16;
  float a = (inner * 0.95 + mid * 0.62 + wide) * (1.0 - smoothstep(uSpan * 0.72, uSpan, r)) * uGain;
  vec3 col = mix(vec3(1.0, 0.56, 0.2), vec3(1.0, 0.92, 0.74), inner);
  gl_FragColor = vec4(col * a, a);
}
`;

const PLANET_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform vec3 uLight;
varying vec3 vN;
varying vec3 vW;
varying vec2 vUv;
void main() {
  vec3 N = normalize(vN);
  float ndl = max(dot(N, uLight), 0.0);
  float band = 0.9 + 0.1 * sin(vUv.y * 38.0 + sin(vUv.x * 12.0) * 1.4);
  vec3 V = normalize(cameraPosition - vW);
  float rim = pow(1.0 - max(dot(N, V), 0.0), 2.5);
  // the night side keeps a thin rim so the whole disc reads against the sky
  vec3 col = uColor * band * (0.08 + 1.15 * pow(ndl, 0.8)) + uColor * rim * (0.2 + 0.4 * ndl);
  gl_FragColor = vec4(col, 1.0);
}
`;

const PLANET_VERT = /* glsl */ `
varying vec2 vUv;
varying vec3 vN;
varying vec3 vW;
void main() {
  vUv = uv;
  vN = normalize(mat3(modelMatrix) * normal);
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

const WIND_VERT = /* glsl */ `
attribute vec4 aSeed; // angle, latitude, phase, speed
uniform float uTime;
uniform float uSpeed;
uniform float uRmax;
uniform float uR0;
uniform vec3 uEx;
uniform vec3 uEy;
uniform vec3 uEz;
uniform vec2 uRes;
varying float vA;
void main() {
  float t = fract(aSeed.z + uTime * uSpeed * (0.55 + 0.9 * aSeed.w));
  float r = mix(uR0, uRmax, t);
  float ang = aSeed.x - r * 0.0042; // Parker spiral lag
  vec3 p = (cos(ang) * uEx + sin(ang) * uEy) * r + uEz * aSeed.y * r * 0.11;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  vA = pow(sin(t * 3.14159), 0.7) * (1.0 - 0.6 * t);
  gl_PointSize = (1.5 + 1.7 * aSeed.w) * uRes.y / 1080.0;
}
`;

const WIND_FRAG = /* glsl */ `
uniform float uOpacity;
varying float vA;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float d = dot(p, p);
  if (d > 1.0) discard;
  float a = (1.0 - d) * vA * uOpacity;
  gl_FragColor = vec4(vec3(1.0, 0.84, 0.55) * a, a);
}
`;

const CME_VERT = /* glsl */ `
varying vec2 vUv;
varying vec3 vN;
varying vec3 vW;
void main() {
  vUv = uv;
  vN = normalize(mat3(modelMatrix) * normal);
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

const CME_FRAG = /* glsl */ `
uniform float uOpacity;
uniform float uTime;
varying vec2 vUv;
varying vec3 vN;
varying vec3 vW;
void main() {
  vec3 V = normalize(cameraPosition - vW);
  // a thin shock front: almost invisible face-on, bright where it turns edge-on
  float rim = pow(1.0 - abs(dot(normalize(vN), V)), 3.0);
  float edge = smoothstep(0.0, 0.35, vUv.y);
  float lip = 1.0 - smoothstep(0.0, 0.06, abs(vUv.y - 0.05));
  float fil = 0.8 + 0.2 * sin(vUv.x * 150.0 + 2.0 * sin(vUv.y * 13.0 + uTime * 0.35));
  float a = ((0.012 + 0.38 * rim) * edge * fil + lip * 0.12) * uOpacity;
  vec3 col = mix(vec3(1.0, 0.5, 0.15), vec3(1.0, 0.84, 0.5), rim);
  gl_FragColor = vec4(col * a, a);
}
`;

export interface OrreryEntry {
  kind: 'scout' | 'approach';
  id: string;
  headline: string;
  facts: string[];
  sub: string;
  /** Closest-approach distance, lunar distances (drives the near-Earth range lens). */
  distLd: number;
  /** False when the distance is only a guess from a first-night orbit. */
  distKnown: boolean;
  /** Where the beacon is drawn: orrery-local scene units (heliocentric frame). */
  pos: THREE.Vector3;
  /** Unit bearing from Earth to the beacon, and its displayed range in scene units. */
  bearing: THREE.Vector3;
  range: number;
  /** Beacon slot. */
  sprite: number;
  /** First curve of this body in its point cache, and how many it has (the uncertainty fan). */
  curve: number;
  curves: number;
  phase: number;
}

interface Front {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  radius: number;
  ghost: number; // 0 = standing front, else loop phase offset
}

const PLANET_STYLE: Record<Exclude<PlanetName, 'earth'>, { col: RGB; r: number }> = {
  mercury: { col: [0.72, 0.68, 0.64], r: 3.4 },
  venus: { col: [0.97, 0.86, 0.6], r: 5.4 },
  mars: { col: [0.96, 0.46, 0.27], r: 4.4 },
};

const ORBIT_STYLE: Record<PlanetName, { col: RGB; a: number }> = {
  mercury: { col: [0.62, 0.64, 0.7], a: 0.42 },
  venus: { col: [0.92, 0.8, 0.58], a: 0.42 },
  earth: { col: [0.3, 0.66, 1.0], a: 0.85 },
  mars: { col: [0.95, 0.5, 0.34], a: 0.44 },
};

const INNER = ['mercury', 'venus', 'mars'] as const;

function fmtSize(minM: number, maxM: number): string {
  const f = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(1)}km` : m >= 10 ? `${Math.round(m)}` : m.toFixed(1));
  if (maxM <= 0) return '';
  if (minM > 0 && Math.abs(maxM - minM) / maxM > 0.08) {
    return maxM >= 1000 ? `${f(minM)}–${f(maxM)}` : `${f(minM)}–${f(maxM)} m`;
  }
  return maxM >= 1000 ? f(maxM) : `${f(maxM)} m`;
}

/** `◆ ZTF10ID · 0.1 LD` — the diamond is drawn in CSS so it matches the beacon. */
function tagHtml(e: OrreryEntry): string {
  const dist = e.distKnown ? fmtLd(e.distLd) : 'ORBIT PENDING';
  return `<i class="lbl-gem"></i><span class="lbl-v">${escapeHtml(e.id)}</span><span class="lbl-sep">·</span><span class="lbl-m">${dist}</span>`;
}

/**
 * Bends one cached curve so its midpoint lands `d` away from where the orbit
 * really is (full shift at the middle, none at the ends), then eases it
 * around the magnified globe centred on `e`.
 */
function bendCurve(buf: Float32Array, o: number, n: number, dx: number, dy: number, dz: number, e: THREE.Vector3): void {
  const c4 = GLOBE_CLEAR * GLOBE_CLEAR * GLOBE_CLEAR * GLOBE_CLEAR;
  for (let k = 0; k < n; k++, o += 3) {
    const s = Math.sin((Math.PI * k) / (n - 1));
    const w = s * s;
    const rx = buf[o] + dx * w - e.x;
    const ry = buf[o + 1] + dy * w - e.y;
    const rz = buf[o + 2] + dz * w - e.z;
    const r2 = rx * rx + ry * ry + rz * rz;
    // smooth floor on the geocentric radius: ≈ r far out, GLOBE_CLEAR at the centre
    const f = r2 > 1e-8 ? Math.pow(r2 * r2 + c4, 0.25) / Math.sqrt(r2) : 1;
    buf[o] = e.x + rx * f;
    buf[o + 1] = e.y + ry * f;
    buf[o + 2] = e.z + rz * f;
  }
}

export class Orrery {
  /** Heliocentric frame: origin at the Sun, world axes. */
  readonly group = new THREE.Group();

  entries: OrreryEntry[] = [];
  focusIndex = 0;
  cmeSummary = '';
  cmeCount = 0;
  solarWindKmS = 450;
  /** Radius of the solar disc in scene units (animated with the orrery mix). */
  sunRadius = 3.4;

  private readonly sunMat: THREE.ShaderMaterial;
  private readonly sun: THREE.Mesh;
  private readonly coronaMat: THREE.ShaderMaterial;
  private readonly corona: THREE.Mesh;
  private readonly orbits = new GlowLines(4 * ORBIT_SEGS, { width: 1.9, soft: 0.3, renderOrder: 3 });
  private readonly ld = new GlowLines(LD_SEGS, { width: 2.1, soft: 0.3, dynamic: true, renderOrder: 4 });
  private readonly caLines = new GlowLines(MAX_APPROACHES * CA_SEGS, { width: 1.8, soft: 0.3, dynamic: true, renderOrder: 5 });
  private readonly fanLines = new GlowLines(MAX_CANDIDATES * MAX_FAN * FAN_SEGS, { width: 1.5, soft: 0.25, dynamic: true, renderOrder: 5 });
  /** The focused body's corridor, redrawn hot and thick over the quiet ones. */
  private readonly focusFan = new GlowLines(MAX_FAN * FAN_SEGS, { width: 3.3, soft: 0.3, dynamic: true, renderOrder: 6 });
  /** Dashed range line from Earth out to the focused beacon. */
  private readonly leader = new GlowLines(LEADER_SEGS, { width: 3, soft: 0.3, dynamic: true, renderOrder: 8 });
  /** World-sized glyphs: JWST, and soft halos behind Earth, the Moon and the planets. */
  private readonly marks = new SpriteBatch(S_COUNT, { minPx: 6, maxPx: 90, dynamic: true, renderOrder: 7 });
  /** Pixel-sized asteroid beacons — never smaller than a couch can read, never hidden. Slot 0 is the lock-on reticle. */
  private readonly beacons = new SpriteBatch(1 + MAX_BODIES, { pxMode: true, depthTest: false, dynamic: true, renderOrder: 9 });
  private readonly planets: Record<Exclude<PlanetName, 'earth'>, THREE.Mesh>;
  private readonly planetLight: Record<Exclude<PlanetName, 'earth'>, THREE.Vector3>;
  private readonly windMat: THREE.ShaderMaterial;
  private readonly wind: THREE.Points;
  private readonly cmeMat: THREE.ShaderMaterial;
  private fronts: Front[] = [];
  private cmeGeos: THREE.BufferGeometry[] = [];

  /** Orbit points as drawn (bent through the beacons), kept so a focus change is a cheap re-ink. */
  private readonly fanCache = new Float32Array(MAX_CANDIDATES * MAX_FAN * FAN_PTS * 3);
  private readonly caCache = new Float32Array(MAX_APPROACHES * CA_PTS * 3);
  private snap: ObservatorySnapshot | null = null;
  /** Earth's heliocentric position (scene units) when the beacons were laid out. */
  private readonly layoutEarth = new THREE.Vector3(1e9, 0, 0);
  private tagged: OrreryEntry[] = [];
  private tagProbe = 0;
  private tagClock = 0;
  private focusTimer = 0;
  private ldDist = 0;
  private flare = 0;
  flareTarget = 0;

  private readonly labels: Record<string, Label> = {};
  private readonly focusLabel: Label;
  private readonly tags: Label[] = [];
  private readonly tmp = new THREE.Vector3();
  private readonly tmp2 = new THREE.Vector3();
  private readonly axis = new THREE.Vector3();
  private readonly sx = new THREE.Vector3();
  private readonly sy = new THREE.Vector3();
  private readonly origin = new THREE.Vector3();
  private readonly c0: [number, number, number] = [0, 0, 0];
  private readonly c1: [number, number, number] = [0, 0, 0];
  private readonly ex = eclipticToWorld(new THREE.Vector3(1, 0, 0));
  private readonly ey = eclipticToWorld(new THREE.Vector3(0, 1, 0));
  private readonly ez = eclipticToWorld(new THREE.Vector3(0, 0, 1));
  private readonly yAxis = new THREE.Vector3(0, 1, 0);

  constructor(private readonly layer: LabelLayer, eph: Ephemeris) {
    // ── Sun ──
    this.sunMat = new THREE.ShaderMaterial({
      vertexShader: SUN_VERT,
      fragmentShader: SUN_FRAG,
      uniforms: { uMap: { value: null }, uHasMap: { value: 0 }, uTime: shared.uTime, uFlare: { value: 0 } },
    });
    this.sun = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), this.sunMat);
    this.sun.renderOrder = 0;

    this.coronaMat = new THREE.ShaderMaterial({
      vertexShader: CORONA_VERT,
      fragmentShader: CORONA_FRAG,
      uniforms: { uTime: shared.uTime, uSize: { value: 1 }, uSpan: { value: 5.2 }, uGain: { value: 1 } },
      ...ADDITIVE,
    });
    this.corona = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.coronaMat);
    this.corona.frustumCulled = false;
    this.corona.renderOrder = 2;

    // ── planetary orbits (static over a session) ──
    const el: PlanetElements = { a: 1, e: 0, inc: 0, node: 0, argPeri: 0, M: 0 };
    const pts = new Float32Array(ORBIT_SEGS * 3);
    const v = new THREE.Vector3();
    (Object.keys(ORBIT_STYLE) as PlanetName[]).forEach((name) => {
      planetElements(name, eph.T, el);
      for (let k = 0; k < ORBIT_SEGS; k++) {
        orbitPointWorld(el.a, el.e, el.inc, el.node, el.argPeri, (TAU * k) / ORBIT_SEGS, v).multiplyScalar(AU_UNITS);
        pts[k * 3] = v.x; pts[k * 3 + 1] = v.y; pts[k * 3 + 2] = v.z;
      }
      const st = ORBIT_STYLE[name];
      this.orbits.polyline(pts, ORBIT_SEGS, st.col, () => st.a, { closed: true });
    });
    this.orbits.commit();

    // ── planets ──
    const sphere = new THREE.SphereGeometry(1, 28, 14);
    const mk = (name: Exclude<PlanetName, 'earth'>) => {
      const light = new THREE.Vector3(1, 0, 0);
      const mat = new THREE.ShaderMaterial({
        vertexShader: PLANET_VERT,
        fragmentShader: PLANET_FRAG,
        uniforms: { uColor: { value: new THREE.Vector3(...PLANET_STYLE[name].col) }, uLight: { value: light } },
      });
      const mesh = new THREE.Mesh(sphere, mat);
      mesh.visible = false;
      return { mesh, light };
    };
    const me = mk('mercury');
    const ve = mk('venus');
    const ma = mk('mars');
    this.planets = { mercury: me.mesh, venus: ve.mesh, mars: ma.mesh };
    this.planetLight = { mercury: me.light, venus: ve.light, mars: ma.light };

    // ── solar wind ──
    const rand = rng(4242);
    const seeds = new Float32Array(WIND_COUNT * 4);
    for (let i = 0; i < WIND_COUNT; i++) {
      seeds[i * 4] = rand() * TAU;
      seeds[i * 4 + 1] = (rand() - 0.5) * 2 * (rand() < 0.7 ? 0.5 : 1);
      seeds[i * 4 + 2] = rand();
      seeds[i * 4 + 3] = rand();
    }
    const windGeo = new THREE.BufferGeometry();
    windGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(WIND_COUNT * 3), 3));
    windGeo.setAttribute('aSeed', new THREE.Float32BufferAttribute(seeds, 4));
    this.windMat = new THREE.ShaderMaterial({
      vertexShader: WIND_VERT,
      fragmentShader: WIND_FRAG,
      uniforms: {
        uTime: shared.uTime,
        uRes: shared.uRes,
        uSpeed: { value: 0.045 },
        uRmax: { value: 1.75 * AU_UNITS },
        uR0: { value: 16 },
        uEx: { value: this.ex },
        uEy: { value: this.ey },
        uEz: { value: this.ez },
        uOpacity: { value: 0 },
      },
      ...ADDITIVE,
    });
    this.wind = new THREE.Points(windGeo, this.windMat);
    this.wind.frustumCulled = false;
    this.wind.renderOrder = 4;
    this.wind.visible = false;

    this.cmeMat = new THREE.ShaderMaterial({
      vertexShader: CME_VERT,
      fragmentShader: CME_FRAG,
      uniforms: { uOpacity: { value: 0 }, uTime: shared.uTime },
      ...ADDITIVE,
      side: THREE.DoubleSide,
    });

    this.ld.setDash(48, 0.56, 0.012);
    this.fanLines.setPulse(2.6, 0.22, 0.5, 2);
    this.focusFan.setPulse(3, 0.5, 0.55, 2);
    this.leader.setDash(1, 0.58, 1.1);

    this.group.add(
      this.sun,
      this.corona,
      this.orbits.mesh,
      this.wind,
      this.caLines.mesh,
      this.fanLines.mesh,
      this.focusFan.mesh,
      this.planets.mercury,
      this.planets.venus,
      this.planets.mars,
      this.marks.mesh,
      this.leader.mesh,
      this.beacons.mesh,
    );

    // persistent glyphs: JWST's mirror, and a soft glow behind every lit body
    this.marks.set(S_JWST, 0, 0, 0, 4.6, JWST_WHITE, SHAPE.HEX, 1);
    this.marks.set(S_EARTH, 0, 0, 0, EARTH_ORRERY_SCALE * 2.4, [0.3, 0.62, 1.0], SHAPE.DOT, 0.42);
    this.marks.set(S_MOON, 0, 0, 0, 12, PAL.ice, SHAPE.DOT, 0.3);
    INNER.forEach((name, i) => {
      const st = PLANET_STYLE[name];
      this.marks.set(S_PLANET + i, 0, 0, 0, st.r * 3, st.col, SHAPE.DOT, 0.34);
    });
    this.marks.count = S_COUNT;
    this.marks.commit();
    this.beacons.set(0, 0, 0, 0, 40, PAL.white, SHAPE.LOCK, 0);

    for (const [key, text] of [
      ['mercury', 'MERCURY'],
      ['venus', 'VENUS'],
      ['earth', 'EARTH'],
      ['mars', 'MARS'],
      ['jwst', 'JWST · L2'],
      ['ld', 'MOON · 1 LD'],
      ['sun', 'SUN'],
    ] as const) {
      const minor = key === 'ld' || key === 'jwst';
      const l = layer.create(key === 'earth' ? 'lbl--planet lbl--earth' : minor ? 'lbl--grid lbl--near' : 'lbl--planet', minor || key === 'earth');
      l.setHtml(text);
      l.dx = minor ? 20 : 22;
      this.labels[key] = l;
    }
    // EARTH hangs beneath the globe; if a beacon is there it moves to another side
    this.labels.earth.align = 'center';
    this.labels.earth.dx = 44;
    this.labels.earth.dy = 46;
    this.labels.sun.align = 'center';
    this.labels.sun.dy = -14;
    this.labels.jwst.align = 'left'; // L2 is on the anti-Sun side: its tag leads away from Earth
    this.focusLabel = layer.create('lbl--neo lbl--neo-focus', true);
    this.focusLabel.dx = 50;
    for (let i = 0; i < MAX_TAGS; i++) {
      const l = layer.create('lbl--neo', true);
      l.dx = 26;
      this.tags.push(l);
    }
  }

  /** World-space line group for the 1 LD ring (kept out of the heliocentric frame). */
  get ldMesh(): THREE.Mesh {
    return this.ld.mesh;
  }

  /** Blends the live SDO image onto the solar disc; silently keeps the procedural Sun on failure. */
  setSunTexture(url: string): void {
    const loader = new THREE.TextureLoader();
    loader.setCrossOrigin('anonymous');
    loader.load(
      url,
      (tex) => {
        try {
          const img = tex.image as HTMLImageElement;
          const size = Math.min(1024, Math.max(img.naturalWidth || img.width, 64));
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('no 2d context');
          ctx.drawImage(img, 0, 0, size, size);
          ctx.getImageData(0, 0, 1, 1); // throws if the image tainted the canvas
          const small = new THREE.CanvasTexture(canvas);
          small.colorSpace = THREE.NoColorSpace;
          small.minFilter = THREE.LinearMipmapLinearFilter;
          small.magFilter = THREE.LinearFilter;
          const prev = this.sunMat.uniforms.uMap.value as THREE.Texture | null;
          this.sunMat.uniforms.uMap.value = small;
          this.hasSunMap = true;
          prev?.dispose();
        } catch {
          // CORS-tainted or undecodable: the procedural photosphere stays
        } finally {
          tex.dispose();
        }
      },
      undefined,
      () => undefined,
    );
  }

  private hasSunMap = false;
  private sunMapMix = 0;

  setSnapshot(s: ObservatorySnapshot, eph: Ephemeris): void {
    const sw = s.earth.spaceWeather;
    this.solarWindKmS = sw.solarWindSpeedKmS ?? 450;
    this.flareTarget = sw.radioBlackoutLevel >= 1 || sw.flares24h.some((f) => /^[MX]/i.test(f.classType)) ? 1 : 0;
    this.snap = s;
    this.layout(s, eph);
    this.buildCmes(sw.activeCmes, eph);
  }

  /** Any direction in the ecliptic plane, stable per object — for bodies with no usable bearing. */
  private anyBearing(id: string, out: THREE.Vector3): THREE.Vector3 {
    const a = TAU * hash01(id);
    return out.copy(this.ex).multiplyScalar(Math.cos(a)).addScaledVector(this.ey, Math.sin(a));
  }

  /**
   * Places every near-Earth object: true orbit → bearing, closest approach →
   * range, then the beacons are nudged clear of the globe and of each other
   * and the orbit corridors are bent through them.
   */
  private layout(s: ObservatorySnapshot, eph: Ephemeris): void {
    const now = nowMs();
    const days = (now - parseTime(s.generatedAt, now)) / 86400_000;
    const E = this.layoutEarth.copy(eph.helio.earth).multiplyScalar(AU_UNITS);
    const v = new THREE.Vector3();
    const fan = this.fanCache;
    const arc = this.caCache;
    const entries: OrreryEntry[] = [];
    let sprite = 1;

    // ── Scout candidates: fanned uncertainty orbits ──
    const cands = [...s.asteroids.scoutCandidates]
      .sort((a, b) => b.neoScore - a.neoScore || (a.caDistLd ?? 1e9) - (b.caDistLd ?? 1e9))
      .slice(0, MAX_CANDIDATES);
    cands.forEach((c, ci) => {
      // where the orbit solutions say it is right now (mean of the fan)
      const mean = new THREE.Vector3();
      let used = 0;
      for (const sample of c.orbitFan) {
        if (used >= MAX_FAN) break;
        const o = toSmallBodyOrbit(sample, eph.T);
        if (!o) continue;
        const nu0 = meanToTrueAnomaly(o.M0 + o.n * days, o.e);
        let w = (ci * MAX_FAN + used) * FAN_PTS * 3;
        for (let k = 0; k <= FAN_SEGS; k++) {
          const nu = nu0 + ((k / FAN_SEGS) * 2 - 1) * FAN_SPAN;
          orbitPointWorld(o.a, o.e, o.inc, o.node, o.argPeri, nu, v).multiplyScalar(AU_UNITS);
          fan[w++] = v.x; fan[w++] = v.y; fan[w++] = v.z;
          if (k === FAN_SEGS / 2) mean.add(v);
        }
        used++;
      }
      const bearing = new THREE.Vector3();
      if (used) bearing.copy(mean.multiplyScalar(1 / used)).sub(E);
      if (bearing.lengthSq() < 1e-6) {
        // no orbit solution yet: along its discovery line of sight
        if (Number.isFinite(c.raDeg) && Number.isFinite(c.decDeg)) raDecToVec3(c.raDeg, c.decDeg, 1, bearing);
        else this.anyBearing(c.tdes, bearing);
        if (!used) mean.copy(E).addScaledVector(bearing, 0.05 * AU_UNITS);
      }
      bearing.normalize();
      const known = c.caDistLd !== null && c.caDistLd > 0;
      const distLd = known ? (c.caDistLd as number) : Math.max((mean.distanceTo(E) / AU_UNITS) * LD_PER_AU, 0.5);

      const facts: string[] = [`NEO ${Math.round(clamp(c.neoScore, 0, 100))}%`];
      if (c.caDistLd !== null) facts.push(`~${c.caDistLd < 10 ? c.caDistLd.toFixed(1) : Math.round(c.caDistLd)} LD`);
      const size = fmtSize(c.estDiameterMinM, c.estDiameterMaxM);
      if (size) facts.push(size);
      // one line on a narrow card: most telling facts first, three at most
      const sub: string[] = [];
      if (c.rating !== null && c.rating > 0) sub.push(`IMPACT RATING ${c.rating}`);
      if (c.nObs) sub.push(`${c.nObs} obs`);
      if (c.arcHours) sub.push(`${c.arcHours < 10 ? c.arcHours.toFixed(1) : Math.round(c.arcHours)} h arc`);
      if (c.vInfKmS !== null) sub.push(`${c.vInfKmS.toFixed(1)} km/s`);
      if (c.phaScore >= 1) sub.push(`PHA ${Math.round(c.phaScore)}%`);
      sub.length = Math.min(sub.length, 3);
      entries.push({
        kind: 'scout',
        id: c.tdes,
        headline: 'NEW CANDIDATE',
        facts,
        sub: sub.join(' · '),
        distLd,
        distKnown: known,
        pos: mean, // true position for now; moved onto the beacon below
        bearing,
        range: nearEarthRange(distLd),
        sprite: sprite++,
        curve: ci * MAX_FAN,
        curves: used,
        phase: hash01(c.tdes),
      });
    });

    // ── Confirmed close approaches ──
    const cas = [...s.asteroids.closeApproaches].sort((a, b) => a.distLd - b.distLd).slice(0, MAX_APPROACHES);
    cas.forEach((c, ai) => {
      const o = toSmallBodyOrbit(c.orbit, eph.T);
      const facts = [`${c.distLd < 10 ? c.distLd.toFixed(1) : Math.round(c.distLd)} LD`];
      if (c.estDiameterM > 0) facts.push(fmtSize(c.estDiameterM, c.estDiameterM));
      if (c.vRelKmS > 0) facts.push(`${c.vRelKmS.toFixed(1)} km/s`);
      const caMs = parseTime(c.closeApproachTime, NaN);
      const when = Number.isFinite(caMs)
        ? caMs > now
          ? `CLOSEST IN ${fmtAge(caMs - now).replace(' ago', '').toUpperCase()}`
          : `CLOSEST ${fmtAge(now - caMs).toUpperCase()}`
        : '';
      const pos = new THREE.Vector3();
      const bearing = new THREE.Vector3();
      const id = c.des || c.fullname;
      if (o) {
        const nu0 = meanToTrueAnomaly(o.M0 + o.n * days, o.e);
        let w = ai * CA_PTS * 3;
        for (let k = 0; k <= CA_SEGS; k++) {
          const nu = nu0 + ((k / CA_SEGS) * 2 - 1) * CA_SPAN;
          orbitPointWorld(o.a, o.e, o.inc, o.node, o.argPeri, nu, v).multiplyScalar(AU_UNITS);
          arc[w++] = v.x; arc[w++] = v.y; arc[w++] = v.z;
          if (k === CA_SEGS / 2) pos.copy(v);
        }
        bearing.copy(pos).sub(E);
      }
      if (bearing.lengthSq() < 1e-6) {
        this.anyBearing(id, bearing);
        if (!o) pos.copy(E).addScaledVector(bearing, 0.05 * AU_UNITS);
      }
      bearing.normalize();
      const known = Number.isFinite(c.distLd) && c.distLd > 0;
      const distLd = known ? c.distLd : 1;
      entries.push({
        kind: 'approach',
        id,
        headline: 'CLOSE APPROACH',
        facts,
        sub: when,
        distLd,
        distKnown: known,
        pos,
        bearing,
        range: nearEarthRange(distLd),
        sprite: sprite++,
        curve: ai,
        curves: o ? 1 : 0,
        phase: hash01(id),
      });
    });

    this.spread(entries, eph);

    // ── beacons, and the corridors bent through them ──
    this.fanLines.clear();
    this.caLines.clear();
    for (const e of entries) {
      const scout = e.kind === 'scout';
      const bx = E.x + e.bearing.x * e.range;
      const by = E.y + e.bearing.y * e.range;
      const bz = E.z + e.bearing.z * e.range;
      const dx = bx - e.pos.x;
      const dy = by - e.pos.y;
      const dz = bz - e.pos.z;
      e.pos.set(bx, by, bz);
      const buf = scout ? fan : arc;
      const n = scout ? FAN_PTS : CA_PTS;
      for (let c = 0; c < e.curves; c++) {
        const o = (e.curve + c) * n * 3;
        bendCurve(buf, o, n, dx, dy, dz, E);
        const pts = buf.subarray(o, o + n * 3);
        if (scout) {
          const ph = e.phase + c * 0.137;
          this.fanLines.polyline(pts, n, c % 2 === 0 ? PAL.amber : PAL.ember, fanAlpha, { u0: ph, u1: ph + 1 });
        } else {
          this.caLines.polyline(pts, n, PAL.cyan, caAlpha, { u0: e.phase, u1: e.phase + 1, c2: PAL.white });
        }
      }
      if (scout) this.beacons.set(e.sprite, bx, by, bz, SCOUT_PX, PAL.amber, SHAPE.BEACON, 1, e.phase, 0.6);
      else this.beacons.set(e.sprite, bx, by, bz, CAD_PX, PAL.cyan, SHAPE.DIAMOND, 1, e.phase);
    }
    this.fanLines.commit();
    this.caLines.commit();
    this.beacons.count = 1 + entries.length;

    // name-tag pool: nearest candidates first, then the closest confirmed passes
    const byRange = (a: OrreryEntry, b: OrreryEntry): number => a.distLd - b.distLd;
    const tagged = [
      ...entries.filter((e) => e.kind === 'scout').sort(byRange).slice(0, TAG_POOL_SCOUTS),
      ...entries.filter((e) => e.kind === 'approach').sort(byRange).slice(0, TAG_POOL_PASSES),
    ];
    tagged.forEach((e, i) => {
      this.tags[i].el.className = `lbl lbl--neo lbl--${e.kind}`;
      this.tags[i].setHtml(tagHtml(e));
    });
    this.tagged = tagged;

    const prev = this.entries[this.focusIndex]?.id;
    this.entries = entries;
    const keep = entries.findIndex((e) => e.id === prev);
    this.focusIndex = keep >= 0 ? keep : 0;
    this.applyFocus();
  }

  /**
   * Keeps every beacon off the globe as seen from the Act 4 vantage (in front
   * of it or behind it) and off its neighbours. Ranges are never touched —
   * only bearings — so a beacon's distance from Earth still reads true against
   * the 1 LD ring.
   */
  private spread(entries: OrreryEntry[], eph: Ephemeris): void {
    // mean Earth → camera direction (Earth is the world origin)
    const axis = orreryViewDir(eph, ORRERY_VIEW.psiDeg, ORRERY_VIEW.elDeg, this.axis)
      .multiplyScalar(AU_UNITS * ORRERY_VIEW.dist)
      .addScaledVector(eph.sunPos, ORRERY_VIEW.target)
      .normalize();
    const a = this.sx.crossVectors(eph.eclipticNorth, axis).normalize(); // screen right
    const b = this.sy.crossVectors(axis, a).normalize(); // screen up
    const t = this.tmp;

    const clear = (e: OrreryEntry): void => {
      const u = e.bearing;
      const need = Math.min(Math.asin(Math.min(1, BEACON_CLEAR / e.range)) + VIEW_SWING, Math.PI / 2);
      const c = u.dot(axis);
      if (Math.abs(c) <= Math.cos(need)) return;
      t.copy(u).addScaledVector(axis, -c);
      if (t.lengthSq() < 1e-6) {
        const h = TAU * e.phase;
        t.copy(a).multiplyScalar(Math.cos(h)).addScaledVector(b, Math.sin(h));
      }
      t.normalize();
      u.copy(axis).multiplyScalar((c < 0 ? -1 : 1) * Math.cos(need)).addScaledVector(t, Math.sin(need));
    };
    const nudge = (e: OrreryEntry, x: number, y: number): void => {
      e.bearing.multiplyScalar(e.range).addScaledVector(a, x).addScaledVector(b, y).normalize();
    };

    for (const e of entries) clear(e);
    for (let pass = 0; pass < 10; pass++) {
      let moved = false;
      for (let i = 0; i < entries.length; i++) {
        for (let j = i + 1; j < entries.length; j++) {
          const p = entries[i];
          const q = entries[j];
          let dx = p.bearing.dot(a) * p.range - q.bearing.dot(a) * q.range;
          let dy = p.bearing.dot(b) * p.range - q.bearing.dot(b) * q.range;
          const d = Math.hypot(dx, dy);
          if (d >= BEACON_SEP) continue;
          if (d > 1e-3) {
            dx /= d;
            dy /= d;
          } else {
            const h = TAU * hash01(p.id + q.id);
            dx = Math.cos(h);
            dy = Math.sin(h);
          }
          const push = (BEACON_SEP - d) * 0.55;
          nudge(p, dx * push, dy * push);
          nudge(q, -dx * push, -dy * push);
          moved = true;
        }
      }
      for (const e of entries) clear(e);
      if (!moved) break;
    }
  }

  private buildCmes(cmes: CmeEvent[], eph: Ephemeris): void {
    for (const f of this.fronts) {
      this.group.remove(f.mesh);
      f.mat.dispose();
    }
    for (const g of this.cmeGeos) g.dispose();
    this.fronts = [];
    this.cmeGeos = [];
    const now = nowMs();

    const live = cmes
      .map((c) => {
        const elapsed = (now - parseTime(c.startTime, now)) / 1000;
        return { c, rAu: (Math.max(c.speedKmS, 150) * Math.max(elapsed, 0)) / AU_KM };
      })
      .filter((x) => x.rAu < 1.9)
      .sort((a, b) => Number(b.c.earthDirected) - Number(a.c.earthDirected) || b.c.speedKmS - a.c.speedKmS)
      .slice(0, MAX_CME);
    this.cmeCount = live.length;

    const e = this.tmp.copy(eph.helio.earth).normalize().clone();
    const n = this.ez;
    const w = new THREE.Vector3().crossVectors(n, e).normalize();
    const dir = new THREE.Vector3();
    live.forEach(({ c, rAu }) => {
      const lon = c.longitudeDeg * DEG;
      const lat = clamp(c.latitudeDeg, -60, 60) * DEG;
      dir
        .copy(e)
        .multiplyScalar(Math.cos(lat) * Math.cos(lon))
        .addScaledVector(w, Math.cos(lat) * Math.sin(lon))
        .addScaledVector(n, Math.sin(lat))
        .normalize();
      const half = clamp(c.halfAngleDeg, 14, 75) * DEG;
      const geo = new THREE.SphereGeometry(1, 44, 14, 0, TAU, 0, half);
      this.cmeGeos.push(geo);
      const radius = clamp(rAu, 0.16, 1.7) * AU_UNITS;
      for (const ghost of [0, 0.01, 0.51]) {
        const mat = this.cmeMat.clone();
        mat.uniforms.uTime = shared.uTime;
        const mesh = new THREE.Mesh(geo, mat);
        mesh.quaternion.setFromUnitVectors(this.yAxis, dir);
        mesh.renderOrder = 5;
        mesh.visible = false;
        this.group.add(mesh);
        this.fronts.push({ mesh, mat, radius, ghost });
      }
    });

    const top = live[0];
    if (top) {
      const bits = [`CME`, `${Math.round(top.c.speedKmS)} km/s`];
      if (top.c.earthDirected) {
        bits.push('EARTH-DIRECTED');
        const eta = parseTime(top.c.estimatedArrival, NaN);
        if (Number.isFinite(eta) && eta > now) bits.push(`ARRIVAL IN ${fmtAge(eta - now).replace(' ago', '').toUpperCase()}`);
      }
      this.cmeSummary = bits.join(' · ');
    } else {
      this.cmeSummary = '';
    }
  }

  get focus(): OrreryEntry | null {
    return this.entries[this.focusIndex] ?? null;
  }

  /** D-pad Up in Act 4: next asteroid. */
  cycleFocus(): void {
    if (!this.entries.length) return;
    this.focusIndex = (this.focusIndex + 1) % this.entries.length;
    this.focusTimer = 0;
    this.applyFocus();
  }

  /** Lock-on reticle, hot corridor, range line and call-out for the focused body. */
  private applyFocus(): void {
    const f = this.focus;
    const b = this.beacons;
    for (const e of this.entries) b.setSize(e.sprite, (e.kind === 'scout' ? SCOUT_PX : CAD_PX) * (e === f ? FOCUS_GROW : 1));
    this.focusFan.clear();
    this.leader.clear();
    if (!f) {
      b.setAlpha(0, 0);
      b.commit();
      this.focusFan.commit();
      this.leader.commit();
      return;
    }
    const scout = f.kind === 'scout';
    const col: RGB = scout ? PAL.amber : PAL.cyan;
    const hot: RGB = scout ? HOT_AMBER : PAL.ice;
    b.set(0, f.pos.x, f.pos.y, f.pos.z, scout ? 41 : 34, hot, SHAPE.LOCK, 1, f.phase);
    b.commit();

    // the focused corridor, re-inked from the cached curves: white-hot at the beacon
    const buf = scout ? this.fanCache : this.caCache;
    const n = scout ? FAN_PTS : CA_PTS;
    const peak = scout ? 0.66 : 1;
    const c0 = this.c0;
    const c1 = this.c1;
    for (let c = 0; c < f.curves; c++) {
      let o = (f.curve + c) * n * 3;
      const ph = f.phase + c * 0.137;
      for (let k = 0; k < n - 1; k++, o += 3) {
        const t0 = k / (n - 1);
        const t1 = (k + 1) / (n - 1);
        const w0 = 1 - Math.abs(t0 - 0.5) * 2;
        const w1 = 1 - Math.abs(t1 - 0.5) * 2;
        const h0 = w0 * w0 * w0 * 0.75;
        const h1 = w1 * w1 * w1 * 0.75;
        for (let i = 0; i < 3; i++) {
          c0[i] = hot[i] + (1 - hot[i]) * h0;
          c1[i] = hot[i] + (1 - hot[i]) * h1;
        }
        this.focusFan.seg(buf[o], buf[o + 1], buf[o + 2], buf[o + 3], buf[o + 4], buf[o + 5], c0, peak * Math.pow(w0, 0.8), peak * Math.pow(w1, 0.8), ph + t0, ph + t1, c1);
      }
    }
    this.focusFan.commit();

    // range line: from the globe's surface out to the beacon, dashes running outward
    const E = this.layoutEarth;
    const u = f.bearing;
    const r0 = EARTH_ORRERY_SCALE * 1.03;
    const r1 = Math.max(f.range - 1.2, r0 + 0.5);
    for (let k = 0; k < LEADER_SEGS; k++) {
      const ra = lerp(r0, r1, k / LEADER_SEGS);
      const rb = lerp(r0, r1, (k + 1) / LEADER_SEGS);
      const ha = 1 - k / LEADER_SEGS;
      const hb = 1 - (k + 1) / LEADER_SEGS;
      for (let i = 0; i < 3; i++) {
        // leaves Earth white, arrives in the beacon's own colour
        c0[i] = col[i] + (1 - col[i]) * ha * 0.7;
        c1[i] = col[i] + (1 - col[i]) * hb * 0.7;
      }
      this.leader.seg(
        E.x + u.x * ra, E.y + u.y * ra, E.z + u.z * ra,
        E.x + u.x * rb, E.y + u.y * rb, E.z + u.z * rb,
        c0, 1, 1, ra / 4.4, rb / 4.4, c1,
      );
    }
    this.leader.commit();

    this.focusLabel.el.className = `lbl lbl--neo lbl--neo-focus lbl--${f.kind}`;
    this.focusLabel.setHtml(tagHtml(f));
  }

  update(eph: Ephemeris, camera: THREE.Camera, dt: number, mix: number, labelAlpha: number, moonDist: number, autoCycle: boolean): void {
    this.group.position.copy(eph.sunPos);

    // ── Sun: small true-direction disc near Earth, hub-sized in the orrery ──
    this.sunRadius = lerp(3.4, 17, mix);
    this.sun.scale.setScalar(this.sunRadius);
    const span = lerp(5.2, 4.4, mix);
    this.coronaMat.uniforms.uSpan.value = span;
    this.coronaMat.uniforms.uSize.value = this.sunRadius * span;
    this.coronaMat.uniforms.uGain.value = 1 + this.flare * 0.35;
    this.flare = damp(this.flare, this.flareTarget, 0.8, dt);
    this.sunMat.uniforms.uFlare.value = this.flare * (0.6 + 0.4 * Math.sin(shared.uTime.value * 1.3));
    this.sunMapMix = damp(this.sunMapMix, this.hasSunMap ? 1 : 0, 0.8, dt);
    this.sunMat.uniforms.uHasMap.value = this.sunMapMix;

    const on = mix > 0.004;
    // near-Earth furniture only makes sense once the globe is at orrery scale
    const late = mix * mix;
    this.orbits.opacity = mix;
    this.caLines.opacity = late;
    this.fanLines.opacity = late;
    this.focusFan.opacity = late;
    this.leader.opacity = late;
    this.marks.opacity = mix;
    this.beacons.opacity = late;
    this.ld.opacity = mix * 0.95;
    this.wind.visible = on;
    this.windMat.uniforms.uOpacity.value = mix * 0.7;
    this.windMat.uniforms.uSpeed.value = 0.045 * clamp(this.solarWindKmS / 450, 0.5, 2.4);
    this.windMat.uniforms.uR0.value = this.sunRadius * 1.25;

    // ── planets at their true heliocentric positions ──
    for (let i = 0; i < INNER.length; i++) {
      const name = INNER[i];
      const m = this.planets[name];
      m.visible = on;
      if (!on) continue;
      m.position.copy(eph.helio[name]).multiplyScalar(AU_UNITS);
      m.scale.setScalar(PLANET_STYLE[name].r * (0.35 + 0.65 * mix));
      this.planetLight[name].copy(eph.helio[name]).normalize().multiplyScalar(-1);
      this.marks.setPos(S_PLANET + i, m.position.x, m.position.y, m.position.z);
    }

    // ── CME wavefronts ──
    const t = shared.uTime.value;
    for (const f of this.fronts) {
      f.mesh.visible = on;
      if (!on) continue;
      if (f.ghost === 0) {
        f.mesh.scale.setScalar(f.radius * (1 + 0.012 * Math.sin(t * 0.9)));
        f.mat.uniforms.uOpacity.value = mix * (0.8 + 0.2 * Math.sin(t * 1.1));
      } else {
        const u = (t * 0.085 + f.ghost) % 1;
        f.mesh.scale.setScalar(Math.max(f.radius * (0.06 + 0.94 * u), this.sunRadius * 1.1));
        f.mat.uniforms.uOpacity.value = mix * 0.42 * Math.sin(u * Math.PI);
      }
    }

    if (!on) return;

    const g = this.group.position;
    const earthLocal = this.tmp2.copy(eph.helio.earth).multiplyScalar(AU_UNITS);
    // Earth has moved on since the beacons were laid out around it: lay them out again
    if (this.snap && earthLocal.distanceToSquared(this.layoutEarth) > 0.16) this.layout(this.snap, eph);

    // ── JWST at Sun–Earth L2, the Moon's glow, Earth's glow ──
    const l2 = moonDist * (L2_RANGE / LD_RANGE);
    this.tmp.copy(eph.sunDir).multiplyScalar(-l2).add(earthLocal);
    this.marks.setPos(S_JWST, this.tmp.x, this.tmp.y, this.tmp.z);
    this.marks.setPos(S_EARTH, earthLocal.x, earthLocal.y, earthLocal.z);
    this.tmp.copy(eph.moonDir).multiplyScalar(moonDist).sub(g);
    this.marks.setPos(S_MOON, this.tmp.x, this.tmp.y, this.tmp.z);
    this.marks.commit(true, false, false);

    // ── comet heads run along the confirmed passes, in the direction of travel ──
    this.caLines.setHead((t * 0.055) % 1, 0.3, 0.36);

    // ── focus cycling ──
    if (autoCycle && this.entries.length > 1) {
      this.focusTimer += dt;
      if (this.focusTimer > 6.5) this.cycleFocus();
    }
    const f = this.focus;

    // ── dashed 1 LD ring in the Moon's orbital plane (world frame, around Earth) ──
    if (Math.abs(moonDist - this.ldDist) > 0.02) {
      this.ldDist = moonDist;
      const a = eph.moonDir;
      const b = this.tmp.crossVectors(this.ez, a).normalize();
      this.ld.clear();
      let px = a.x * moonDist, py = a.y * moonDist, pz = a.z * moonDist;
      for (let k = 1; k <= LD_SEGS; k++) {
        const ang = (TAU * k) / LD_SEGS;
        const c = Math.cos(ang) * moonDist;
        const s = Math.sin(ang) * moonDist;
        const x = a.x * c + b.x * s;
        const y = a.y * c + b.y * s;
        const z = a.z * c + b.z * s;
        this.ld.seg(px, py, pz, x, y, z, PAL.ice, 0.9, 0.9, (k - 1) / LD_SEGS, k / LD_SEGS);
        px = x; py = y; pz = z;
      }
      this.ld.commit();
    }

    // ── labels ──
    if (labelAlpha > 0.02) {
      const L = this.layer;
      const p = this.tmp;
      // glyphs no label may sit on: the globe, the Sun, every beacon
      L.avoid(this.origin, camera, 31);
      L.avoid(g, camera, 44);
      for (let i = 0; i < this.entries.length; i++) {
        const e = this.entries[i];
        L.avoid(p.copy(e.pos).add(g), camera, e === f ? 32 : e.kind === 'scout' ? 15 : 11);
      }

      for (const name of INNER) {
        p.copy(this.planets[name].position).add(g);
        L.avoid(p, camera, 15);
        L.place(this.labels[name], p, camera, 94, labelAlpha * 0.95);
      }
      L.place(this.labels.earth, this.origin, camera, 96, labelAlpha);
      p.copy(g).addScaledVector(this.ez, this.sunRadius * 1.5);
      L.place(this.labels.sun, p, camera, 93, labelAlpha * 0.8);

      if (f) L.place(this.focusLabel, p.copy(f.pos).add(g), camera, 90, labelAlpha);

      // Name tags keep their place once they have found room among the beacons; while
      // fewer than the quota are up, the next body in the pool auditions for a spot.
      const tagged = this.tagged;
      let scouts = 0;
      let passes = 0;
      for (let i = 0; i < tagged.length; i++) {
        if (tagged[i] === f || !this.tags[i].isShown) continue;
        if (tagged[i].kind === 'scout') scouts++;
        else passes++;
      }
      this.tagClock += dt;
      if (this.tagClock > 0.5) {
        this.tagClock = 0;
        this.tagProbe = (this.tagProbe + 1) % Math.max(tagged.length, 1);
      }
      for (let i = 0; i < tagged.length; i++) {
        const e = tagged[i];
        if (e === f) continue;
        const l = this.tags[i];
        const room = e.kind === 'scout' ? scouts < TAG_SCOUTS : passes < TAG_PASSES;
        if (l.isShown) L.place(l, p.copy(e.pos).add(g), camera, 66 - i * 0.1, labelAlpha * 0.92);
        else if (room && i === this.tagProbe) L.place(l, p.copy(e.pos).add(g), camera, 60 - i * 0.1, labelAlpha * 0.92);
      }

      // fixed landmarks outrank the roaming name tags
      p.copy(eph.moonDir).multiplyScalar(moonDist);
      L.avoid(p, camera, 13);
      L.place(this.labels.ld, p, camera, 72, labelAlpha * 0.9);
      p.copy(eph.sunDir).multiplyScalar(-l2);
      L.avoid(p, camera, 12);
      L.place(this.labels.jwst, p, camera, 71, labelAlpha * 0.9);
    }
  }
}
