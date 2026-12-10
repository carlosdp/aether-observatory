import * as THREE from 'three';

export const DEG = Math.PI / 180;
export const RAD = 180 / Math.PI;
export const TAU = Math.PI * 2;

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
export const saturate = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export function smoothstep(e0: number, e1: number, x: number): number {
  const t = saturate((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

/** Frame-rate independent exponential approach. */
export function damp(current: number, target: number, lambda: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

export const easeInOutCubic = (t: number): number =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

export const easeInOutSine = (t: number): number => -(Math.cos(Math.PI * t) - 1) / 2;

export const wrapDeg = (d: number): number => ((d % 360) + 360) % 360;

/** Deterministic PRNG (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Stable 0..1 hash of a string. */
export function hash01(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 100000) / 100000;
}

/**
 * Earth-fixed geographic position in the globe's local frame.
 * Matches THREE.SphereGeometry's equirectangular UV layout
 * (lon 0 → +X, lon 90°E → −Z, north pole → +Y).
 */
export function latLonToVec3(latDeg: number, lonDeg: number, r: number, out: THREE.Vector3): THREE.Vector3 {
  const la = latDeg * DEG;
  const lo = lonDeg * DEG;
  const c = Math.cos(la);
  return out.set(c * Math.cos(lo) * r, Math.sin(la) * r, -c * Math.sin(lo) * r);
}

/**
 * Celestial (equatorial) direction in the inertial world frame.
 * World = ECI with (x, y, z)eci → (x, z, −y)three, so +Y is the celestial pole.
 */
export function raDecToVec3(raDeg: number, decDeg: number, r: number, out: THREE.Vector3): THREE.Vector3 {
  const a = raDeg * DEG;
  const d = decDeg * DEG;
  const c = Math.cos(d);
  return out.set(c * Math.cos(a) * r, Math.sin(d) * r, -c * Math.sin(a) * r);
}

export function vec3ToRaDec(v: THREE.Vector3): { raDeg: number; decDeg: number } {
  const len = v.length() || 1;
  return {
    raDeg: wrapDeg(Math.atan2(-v.z, v.x) * RAD),
    decDeg: Math.asin(clamp(v.y / len, -1, 1)) * RAD,
  };
}

/** Builds an orthonormal tangent frame (east, north) for a unit direction. */
export function tangentFrame(n: THREE.Vector3, east: THREE.Vector3, north: THREE.Vector3): void {
  east.set(n.z, 0, -n.x); // Y × n → direction of increasing longitude / RA
  if (east.lengthSq() < 1e-10) east.set(1, 0, 0);
  east.normalize();
  north.crossVectors(n, east).normalize();
}

/** True when the segment from `eye` to `p` is blocked by a sphere at the origin. */
export function occludedBySphere(eye: THREE.Vector3, p: THREE.Vector3, radius: number): boolean {
  const dx = p.x - eye.x;
  const dy = p.y - eye.y;
  const dz = p.z - eye.z;
  const len2 = dx * dx + dy * dy + dz * dz;
  if (len2 < 1e-12) return false;
  const t = -(eye.x * dx + eye.y * dy + eye.z * dz) / len2;
  if (t <= 0 || t >= 1) return false;
  const cx = eye.x + dx * t;
  const cy = eye.y + dy * t;
  const cz = eye.z + dz * t;
  return cx * cx + cy * cy + cz * cz < radius * radius;
}

/**
 * Cosine of the angle between an Earth-centred point and the eye, as seen from
 * Earth's centre: 1 = facing the camera, 0 = on the limb, negative = far side.
 */
export function facing(eye: THREE.Vector3, p: THREE.Vector3): number {
  const le = eye.length();
  const lp = p.length();
  if (le < 1e-9 || lp < 1e-9) return 0;
  return (eye.x * p.x + eye.y * p.y + eye.z * p.z) / (le * lp);
}

// ── formatting helpers (10-foot telemetry) ──────────────────────────────

export function fmtAge(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  if (s < 90) return `${Math.round(s)}s ago`;
  const m = s / 60;
  if (m < 90) return `${Math.round(m)}m ago`;
  const h = m / 60;
  if (h < 36) return `${h < 10 ? h.toFixed(1) : Math.round(h)}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

export function fmtCountdown(ms: number): string {
  const neg = ms < 0;
  let s = Math.floor(Math.abs(ms) / 1000);
  const d = Math.floor(s / 86400);
  s -= d * 86400;
  const h = Math.floor(s / 3600);
  s -= h * 3600;
  const m = Math.floor(s / 60);
  s -= m * 60;
  const p = (n: number) => String(n).padStart(2, '0');
  const body = d > 0 ? `${d}d ${p(h)}h` : `${p(h)}:${p(m)}:${p(s)}`;
  return `T${neg ? '+' : '−'}${body}`;
}

export function fmtRtlt(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec) || sec <= 0) return '';
  if (sec < 90) return `${sec.toFixed(1)}s RTLT`;
  if (sec < 5400) return `${(sec / 60).toFixed(1)}m RTLT`;
  return `${(sec / 3600).toFixed(1)}h RTLT`;
}

export function fmtRa(raDeg: number): string {
  const h = wrapDeg(raDeg) / 15;
  const hh = Math.floor(h);
  const mm = Math.floor((h - hh) * 60);
  return `${String(hh).padStart(2, '0')}h ${String(mm).padStart(2, '0')}m`;
}

export function fmtDec(decDeg: number): string {
  const sign = decDeg < 0 ? '−' : '+';
  return `${sign}${Math.abs(decDeg).toFixed(1)}°`;
}

export function fmtLatLon(lat: number, lon: number): string {
  return `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? 'E' : 'W'}`;
}

/** Distance in lunar distances, e.g. "0.1 LD", "3.2 LD", "27 LD". */
export function fmtLd(ld: number): string {
  return `${ld < 10 ? ld.toFixed(1) : Math.round(ld)} LD`;
}

export const fmtInt = (n: number): string => Math.round(n).toLocaleString('en-US');

export function fmtMeters(m: number): string {
  if (m >= 1000) return `${(m / 1000).toFixed(1)} km`;
  if (m >= 10) return `${Math.round(m)} m`;
  return `${m.toFixed(1)} m`;
}

/** Parses an ISO timestamp, returning NaN-safe epoch ms (or fallback). */
export function parseTime(iso: string | undefined | null, fallback = NaN): number {
  if (!iso) return fallback;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : fallback;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;',
  );
}
