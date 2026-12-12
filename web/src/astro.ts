/**
 * Lightweight real-time ephemerides.
 *
 * Everything the scene needs to be "true to the sky right now" without a
 * heavyweight astronomy library: Greenwich sidereal time, the subsolar
 * direction, the Moon, and heliocentric positions of the inner planets
 * (JPL approximate Keplerian elements, valid 1800–2050).
 *
 * World frame: equatorial inertial (ECI/TEME of date) mapped to three.js as
 * (x, y, z)eci → (x, z, −y), so +Y is the celestial north pole and the
 * vernal equinox is +X. Earth sits at the origin; the Sun is placed at its
 * true direction so lighting, the orrery and the sky all agree.
 */
import * as THREE from 'three';
import { gstime } from './sgp4';
import type { OrbitalElementsSample } from './types';
import { DEG, RAD, TAU, clamp, wrapDeg } from './util';

export const AU_KM = 149597870.7;
export const EARTH_RADIUS_KM = 6378.137;
export const LUNAR_DISTANCE_KM = 384400;

/** Scene units per astronomical unit (Earth radius = 1 unit; orrery is schematic). */
export const AU_UNITS = 240;
/** Radius of the celestial sphere drawn around Earth in Act 4. */
export const CELESTIAL_R = 9;
/** Earth system magnification once the camera has pulled out to the orrery. */
export const EARTH_ORRERY_SCALE = 10;
/** Schematic Moon distance (in scaled Earth radii) used in the orrery. */
export const MOON_ORRERY_DIST = 5;
/** Lunar distances per astronomical unit. */
export const LD_PER_AU = AU_KM / LUNAR_DISTANCE_KM;
/** Earth's radius expressed in lunar distances. */
const EARTH_RADIUS_LD = EARTH_RADIUS_KM / LUNAR_DISTANCE_KM;

/**
 * Near-Earth lens for the orrery.
 *
 * In Act 5 the Earth–Moon system is drawn enormously magnified (the globe is
 * `EARTH_ORRERY_SCALE` units across where it should be a speck, and the Moon's
 * orbit is the dashed 1 LD ring), so anything passing within a few lunar
 * distances would land *inside* the rendered globe if it were plotted at true
 * heliocentric scale. Close passers are therefore plotted in that same
 * magnified geocentric frame, on a logarithmic range scale pinned to the two
 * landmarks the viewer can see: Earth's surface maps to the globe's surface
 * and 1 LD maps to the dashed ring. Beyond the ring the scale keeps
 * compressing until it meets the true heliocentric scale.
 *
 * @returns displayed distance from Earth's centre, in scene units.
 */
export function nearEarthRange(distLd: number): number {
  const re = EARTH_ORRERY_SCALE;
  const rld = MOON_ORRERY_DIST * EARTH_ORRERY_SCALE;
  const d = Math.max(distLd, EARTH_RADIUS_LD);
  const k = Math.log(d / EARTH_RADIUS_LD) / Math.log(1 / EARTH_RADIUS_LD); // 0 at the surface, 1 at the Moon
  const lens = Math.max(re * 1.36, re + (rld - re) * k);
  return Math.max(lens, (d / LD_PER_AU) * AU_UNITS);
}

const J2000 = 2451545.0;
const OBLIQUITY_J2000_DEG = 23.43929;

export const julianDate = (ms: number): number => ms / 86400000 + 2440587.5;

/** Solves Kepler's equation, returning the eccentric anomaly (radians). */
export function solveKepler(M: number, e: number): number {
  let m = M % TAU;
  if (m > Math.PI) m -= TAU;
  if (m < -Math.PI) m += TAU;
  let E = e < 0.8 ? m : Math.PI * Math.sign(m || 1);
  for (let i = 0; i < 14; i++) {
    const f = E - e * Math.sin(E) - m;
    const d = f / (1 - e * Math.cos(E));
    E -= d;
    if (Math.abs(d) < 1e-9) break;
  }
  return E;
}

export function meanToTrueAnomaly(M: number, e: number): number {
  const E = solveKepler(M, e);
  return 2 * Math.atan2(Math.sqrt(1 + e) * Math.sin(E / 2), Math.sqrt(1 - e) * Math.cos(E / 2));
}

const cosEps0 = Math.cos(OBLIQUITY_J2000_DEG * DEG);
const sinEps0 = Math.sin(OBLIQUITY_J2000_DEG * DEG);

/** Ecliptic (x, y, z) → world frame, in place. */
export function eclipticToWorld(v: THREE.Vector3): THREE.Vector3 {
  const xe = v.x;
  const ye = v.y * cosEps0 - v.z * sinEps0;
  const ze = v.y * sinEps0 + v.z * cosEps0;
  return v.set(xe, ze, -ye);
}

/**
 * Position on a Keplerian orbit at true anomaly `nu`, in the world frame (AU).
 * Angles in radians.
 */
export function orbitPointWorld(
  a: number,
  e: number,
  inc: number,
  node: number,
  argPeri: number,
  nu: number,
  out: THREE.Vector3,
): THREE.Vector3 {
  const r = (a * (1 - e * e)) / (1 + e * Math.cos(nu));
  const u = argPeri + nu;
  const cu = Math.cos(u);
  const su = Math.sin(u);
  const cn = Math.cos(node);
  const sn = Math.sin(node);
  const ci = Math.cos(inc);
  const si = Math.sin(inc);
  out.set(r * (cn * cu - sn * su * ci), r * (sn * cu + cn * su * ci), r * su * si);
  return eclipticToWorld(out);
}

/** General precession in ecliptic longitude since J2000, radians. */
export const precession = (T: number): number => 1.396971 * T * DEG;

// ── JPL approximate planetary elements (Standish, 1800–2050) ────────────
// a (AU), e, I (deg), L (deg), long. perihelion (deg), long. node (deg), then rates per century.
type PlanetRow = readonly [number, number, number, number, number, number, number, number, number, number, number, number];
const PLANETS = {
  mercury: [0.38709927, 0.20563593, 7.00497902, 252.2503235, 77.45779628, 48.33076593, 0.00000037, 0.00001906, -0.00594749, 149472.67411175, 0.16047689, -0.12534081],
  venus: [0.72333566, 0.00677672, 3.39467605, 181.9790995, 131.60246718, 76.67984255, 0.0000039, -0.00004107, -0.0007889, 58517.81538729, 0.00268329, -0.27769418],
  earth: [1.00000261, 0.01671123, -0.00001531, 100.46457166, 102.93768193, 0.0, 0.00000562, -0.00004392, -0.01294668, 35999.37244981, 0.32327364, 0.0],
  mars: [1.52371034, 0.0933941, 1.84969142, -4.55343205, -23.94362959, 49.55953891, 0.00001847, 0.00007882, -0.00813131, 19140.30268499, 0.44441088, -0.29257343],
} as const satisfies Record<string, PlanetRow>;

export type PlanetName = keyof typeof PLANETS;
export const PLANET_NAMES: readonly PlanetName[] = ['mercury', 'venus', 'earth', 'mars'];

export interface PlanetElements {
  a: number;
  e: number;
  inc: number;
  node: number;
  argPeri: number;
  M: number;
}

/** Osculating-ish elements of a planet at T (Julian centuries from J2000), of-date ecliptic. */
export function planetElements(name: PlanetName, T: number, out: PlanetElements): PlanetElements {
  const p = PLANETS[name];
  const a = p[0] + p[6] * T;
  const e = p[1] + p[7] * T;
  const inc = (p[2] + p[8] * T) * DEG;
  const L = (p[3] + p[9] * T) * DEG;
  const lp = (p[4] + p[10] * T) * DEG;
  const node = (p[5] + p[11] * T) * DEG;
  out.a = a;
  out.e = e;
  out.inc = inc;
  out.node = node + precession(T);
  out.argPeri = lp - node;
  out.M = L - lp;
  return out;
}

const _el: PlanetElements = { a: 1, e: 0, inc: 0, node: 0, argPeri: 0, M: 0 };

export function planetPositionWorld(name: PlanetName, T: number, out: THREE.Vector3): THREE.Vector3 {
  planetElements(name, T, _el);
  const nu = meanToTrueAnomaly(_el.M, _el.e);
  return orbitPointWorld(_el.a, _el.e, _el.inc, _el.node, _el.argPeri, nu, out);
}

/** Mean daily motion (radians/day) for a heliocentric orbit of semi-major axis `a` AU. */
export const meanMotion = (aAu: number): number => (0.9856076686 * DEG) / Math.pow(Math.max(aAu, 0.05), 1.5);

export interface SmallBodyOrbit {
  a: number;
  e: number;
  inc: number;
  node: number;
  argPeri: number;
  /** Mean anomaly at `epochMs`, radians. */
  M0: number;
  /** Mean motion, radians per day. */
  n: number;
}

/** Converts an API orbital-elements sample into radians (+ precession to the of-date frame). */
export function toSmallBodyOrbit(s: OrbitalElementsSample, T: number): SmallBodyOrbit | null {
  const a = Number(s.aAu);
  const e = Number(s.e);
  if (!Number.isFinite(a) || !Number.isFinite(e) || a <= 0.05 || e < 0 || e >= 0.985) return null;
  const num = (v: number) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  return {
    a,
    e,
    inc: num(s.iDeg) * DEG,
    node: num(s.omDeg) * DEG + precession(T),
    argPeri: num(s.wDeg) * DEG,
    M0: num(s.maDeg) * DEG,
    n: meanMotion(a),
  };
}

/**
 * Shared ephemeris state, refreshed once per frame (no allocations).
 */
export class Ephemeris {
  ms = 0;
  jd = J2000;
  /** Julian centuries since J2000. */
  T = 0;
  /** Greenwich mean sidereal time, radians. */
  gmst = 0;

  /** Unit vector Earth → Sun (world). */
  readonly sunDir = new THREE.Vector3(1, 0, 0);
  /** Earth–Sun distance, AU. */
  sunDistAu = 1;
  /** Sun position in scene units (world, Earth at origin). */
  readonly sunPos = new THREE.Vector3(AU_UNITS, 0, 0);

  /** Heliocentric positions, AU, world axes. */
  readonly helio: Record<PlanetName, THREE.Vector3> = {
    mercury: new THREE.Vector3(),
    venus: new THREE.Vector3(),
    earth: new THREE.Vector3(),
    mars: new THREE.Vector3(),
  };

  /** Unit vector Earth → Moon (world) and distance in Earth radii. */
  readonly moonDir = new THREE.Vector3(0, 0, 1);
  moonDistEr = 60.3;

  /** North pole of the ecliptic (world). */
  readonly eclipticNorth = eclipticToWorld(new THREE.Vector3(0, 0, 1));

  sunRaDeg = 0;
  sunDecDeg = 0;

  private readonly date = new Date();

  update(ms: number): void {
    this.ms = ms;
    this.jd = julianDate(ms);
    this.T = (this.jd - J2000) / 36525;
    this.date.setTime(ms);
    this.gmst = gstime(this.date);

    for (const name of PLANET_NAMES) planetPositionWorld(name, this.T, this.helio[name]);

    const e = this.helio.earth;
    this.sunDistAu = e.length();
    this.sunDir.copy(e).multiplyScalar(-1 / this.sunDistAu);
    this.sunPos.copy(this.sunDir).multiplyScalar(this.sunDistAu * AU_UNITS);
    this.sunRaDeg = wrapDeg(Math.atan2(-this.sunDir.z, this.sunDir.x) * RAD);
    this.sunDecDeg = Math.asin(clamp(this.sunDir.y, -1, 1)) * RAD;

    this.updateMoon();
  }

  /** Low-precision lunar position (Astronomical Almanac), good to ~0.3°. */
  private updateMoon(): void {
    const T = this.T;
    const s = (d: number) => Math.sin(d * DEG);
    const c = (d: number) => Math.cos(d * DEG);
    const lon =
      218.32 +
      481267.881 * T +
      6.29 * s(135.0 + 477198.87 * T) -
      1.27 * s(259.3 - 413335.36 * T) +
      0.66 * s(235.7 + 890534.22 * T) +
      0.21 * s(269.9 + 954397.74 * T) -
      0.19 * s(357.5 + 35999.05 * T) -
      0.11 * s(186.5 + 966404.03 * T);
    const lat =
      5.13 * s(93.3 + 483202.02 * T) +
      0.28 * s(228.2 + 960400.89 * T) -
      0.28 * s(318.3 + 6003.15 * T) -
      0.17 * s(217.6 - 407332.21 * T);
    const parallax =
      0.9508 +
      0.0518 * c(135.0 + 477198.87 * T) +
      0.0095 * c(259.3 - 413335.36 * T) +
      0.0078 * c(235.7 + 890534.22 * T) +
      0.0028 * c(269.9 + 954397.74 * T);
    this.moonDistEr = 1 / Math.sin(parallax * DEG);
    const cl = Math.cos(lat * DEG);
    this.moonDir.set(cl * Math.cos(lon * DEG), cl * Math.sin(lon * DEG), Math.sin(lat * DEG));
    eclipticToWorld(this.moonDir).normalize();
  }
}

/** Human-readable distance helper for close approaches. */
export const auToLd = (au: number): number => (au * AU_KM) / LUNAR_DISTANCE_KM;

/** Act 5 vantage, shared by the camera and by the orrery's near-Earth beacon layout. */
export const ORRERY_VIEW = { psiDeg: 74, elDeg: 34, target: 0.42, dist: 2.3 } as const;

const _viewQ = new THREE.Quaternion();

/**
 * Unit vector from the Act 5 look-at point toward the camera: `psiDeg` around
 * the ecliptic pole from the Sun→Earth line, `elDeg` above the ecliptic.
 */
export function orreryViewDir(eph: Ephemeris, psiDeg: number, elDeg: number, out: THREE.Vector3): THREE.Vector3 {
  const n = eph.eclipticNorth;
  out.copy(eph.sunDir).multiplyScalar(-1);
  out.addScaledVector(n, -out.dot(n)).normalize();
  out.applyQuaternion(_viewQ.setFromAxisAngle(n, psiDeg * DEG));
  const el = elDeg * DEG;
  return out.multiplyScalar(Math.cos(el)).addScaledVector(n, Math.sin(el)).normalize();
}
