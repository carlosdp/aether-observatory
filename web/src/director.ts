/**
 * Director — the six-act choreography and the single continuous camera.
 *
 * Every Act describes its ideal camera as a Pose (look-at target, direction
 * from target to camera, distance, up, field of view, screen pan). The
 * director blends poses with a "powers of ten" rule: distance interpolates
 * logarithmically while the look-at target follows the *actual* distance, so
 * Earth stays framed during the long pull-out to the orrery and back.
 */
import * as THREE from 'three';
import { AU_UNITS, CELESTIAL_R, EARTH_ORRERY_SCALE, ORRERY_VIEW, orreryViewDir, type Ephemeris } from './astro';
import type { RaceReplay } from './f1/replay';
import type { HomeMarker } from './scene/home';
import type { Telescope } from './scene/telescope';
import { DEG, clamp, damp, easeInOutCubic, lerp, saturate, smoothstep, tangentFrame } from './util';

export const ACT_NAMES = ['', 'LIVING EARTH', 'GRAND PRIX', 'ORBITAL SHELL', 'CELESTIAL DOME', 'INNER SOLAR SYSTEM', 'TELESCOPE WINDOW'] as const;
export const ACT_NUMERALS = ['', 'I', 'II', 'III', 'IV', 'V', 'VI'] as const;
export const ACT_COUNT = ACT_NAMES.length - 1;

export class Pose {
  readonly target = new THREE.Vector3();
  /** Unit vector from the target toward the camera. */
  readonly dir = new THREE.Vector3(0, 0, 1);
  dist = 4;
  readonly up = new THREE.Vector3(0, 1, 0);
  fov = 40;
  /** Screen-space pan in scene units (camera right / up). */
  panX = 0;
  panY = 0;

  copy(p: Pose): this {
    this.target.copy(p.target);
    this.dir.copy(p.dir);
    this.dist = p.dist;
    this.up.copy(p.up);
    this.fov = p.fov;
    this.panX = p.panX;
    this.panY = p.panY;
    return this;
  }
}

export interface DirectorDeps {
  camera: THREE.PerspectiveCamera;
  eph: Ephemeris;
  home: HomeMarker;
  replay: RaceReplay;
  telescope: Telescope;
  demo: boolean;
}

export class Director {
  act = 1;
  actTime = 0;
  locked = false;
  /** Smoothed presence of each Act's layers, index 1..6. */
  readonly weights = new Array<number>(ACT_COUNT + 1).fill(0);
  /** 0 near Earth → 1 once the camera has pulled out to the orrery. */
  orreryMix = 0;
  /** True while the camera is gliding between Acts. */
  transitioning = false;
  /** Total seconds since boot (drives slow ambient motion). */
  elapsed = 0;
  onActChange: ((act: number, prev: number) => void) | null = null;

  private readonly camera: THREE.PerspectiveCamera;
  private readonly eph: Ephemeris;
  private readonly replay: RaceReplay;
  private readonly home: HomeMarker;
  private readonly telescope: Telescope;
  private readonly demo: boolean;

  private readonly pose = new Pose();
  private readonly from = new Pose();
  private readonly goal = new Pose();
  private tT = 1;
  private tDur = 1;

  private readonly v1 = new THREE.Vector3();
  private readonly v2 = new THREE.Vector3();
  private readonly v3 = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly camUp = new THREE.Vector3();
  private readonly lookAt = new THREE.Vector3();
  private readonly yAxis = new THREE.Vector3(0, 1, 0);
  private readonly q = new THREE.Quaternion();

  constructor(deps: DirectorDeps) {
    this.camera = deps.camera;
    this.eph = deps.eph;
    this.replay = deps.replay;
    this.home = deps.home;
    this.telescope = deps.telescope;
    this.demo = deps.demo;
  }

  /** Seconds an Act stays on screen in the ambient loop. */
  duration(act: number): number {
    if (act === 2) return this.replay.duration;
    if (act === 6) return this.telescope.duration(this.demo);
    if (this.demo) return 18;
    return [0, 100, 0, 105, 112, 108][act] ?? 100;
  }

  /** Boot: either jump straight into an Act or play the opening approach into Act 1. */
  boot(act: number | null): void {
    this.act = act ?? 1;
    this.actTime = 0;
    if (this.act === 2) this.replay.begin();
    this.evaluate(this.act, this.goal);
    this.pose.copy(this.goal);
    if (act === null) {
      // opening approach: start wide and settle onto the globe
      this.from.copy(this.goal);
      this.from.dist = this.goal.dist * 2.6;
      this.from.dir.applyAxisAngle(this.yAxis, -0.5).normalize();
      this.pose.copy(this.from);
      this.tT = 0;
      this.tDur = this.demo ? 3 : 7;
    } else {
      this.tT = 1;
      this.weights[this.act] = 1;
    }
    if (this.act === 6) this.telescope.begin(this.demo, act !== null);
    this.apply();
  }

  setAct(act: number, opts: { manual?: boolean; instant?: boolean } = {}): void {
    const next = ((Math.round(act) - 1 + ACT_COUNT * 10) % ACT_COUNT) + 1;
    if (next === 2) this.replay.begin();
    if (next === this.act && !opts.instant) {
      this.actTime = 0;
      return;
    }
    const prev = this.act;
    this.act = next;
    this.actTime = 0;
    if (prev === 6 && next !== 6) this.telescope.end();

    if (opts.instant) {
      if (next === 6) this.telescope.begin(this.demo, true);
      this.evaluate(next, this.goal);
      this.pose.copy(this.goal);
      this.tT = 1;
      for (let i = 1; i <= ACT_COUNT; i++) this.weights[i] = i === next ? 1 : 0;
    } else {
      this.from.copy(this.pose);
      this.tT = 0;
      const far = prev === 5 || next === 5;
      let dur = far ? 7.5 : 5.2;
      if (this.demo) dur = far ? 3.4 : 2.6;
      if (opts.manual) dur *= 0.62;
      this.tDur = dur;
      if (next === 6) this.telescope.begin(this.demo, false, dur);
    }
    this.onActChange?.(next, prev);
  }

  next(manual = true): void {
    this.setAct(this.act + 1, { manual });
  }

  prev(): void {
    this.setAct(this.act - 1, { manual: true });
  }

  toggleLock(): boolean {
    this.locked = !this.locked;
    return this.locked;
  }

  /** Ideal camera for an Act at the current instant. */
  private evaluate(act: number, out: Pose): void {
    const T = this.elapsed;
    const eph = this.eph;
    out.fov = 40;
    out.panX = 0;
    out.panY = 0;
    out.up.set(0, 1, 0);

    switch (act) {
      case 1: {
        // Drift across the terminator so both the day side and the city lights are in view.
        const az = (58 + 36 * Math.sin(T * 0.011)) * DEG;
        const el = (16 + 9 * Math.sin(T * 0.017 + 1.3)) * DEG;
        this.v1.set(eph.sunDir.x, 0, eph.sunDir.z);
        if (this.v1.lengthSq() < 1e-6) this.v1.set(1, 0, 0);
        this.v1.normalize().applyAxisAngle(this.yAxis, az);
        out.dir.set(this.v1.x * Math.cos(el), Math.sin(el), this.v1.z * Math.cos(el)).normalize();
        out.target.set(0, 0, 0);
        out.dist = 3.75 + 0.2 * Math.sin(T * 0.023);
        out.panX = -0.34;
        out.panY = -0.1;
        break;
      }
      case 2:
        this.replay.pose(out, eph.gmst);
        break;
      case 3: {
        // Close oblique orbit around Home with the horizon dome rising toward the top of frame.
        const h = this.home.inertial;
        tangentFrame(h, this.v1, this.v2);
        const psi = 2.2 + T * 0.0105;
        this.v3.copy(this.v1).multiplyScalar(Math.cos(psi)).addScaledVector(this.v2, Math.sin(psi));
        const tilt = (57 + 5 * Math.sin(T * 0.019)) * DEG;
        out.dir.copy(h).multiplyScalar(Math.cos(tilt)).addScaledVector(this.v3, Math.sin(tilt)).normalize();
        out.target.copy(h).multiplyScalar(1.04);
        out.dist = 1.86 + 0.1 * Math.sin(T * 0.027);
        out.up.copy(h);
        out.panX = -0.1;
        out.panY = 0.05;
        break;
      }
      case 4: {
        // Pull back until the whole celestial sphere floats in frame.
        const az = T * 0.012 + 0.6;
        const el = (20 + 6 * Math.sin(T * 0.014)) * DEG;
        out.dir.set(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el)).normalize();
        out.target.set(0, 0, 0);
        out.dist = CELESTIAL_R * 3.4;
        out.panX = -0.115 * out.dist;
        out.panY = -0.035 * out.dist;
        break;
      }
      case 5: {
        // Over the ecliptic, abeam of the Sun–Earth line: Earth shows its terminator
        // in the foreground while the Sun and inner planets fill the middle distance.
        orreryViewDir(eph, ORRERY_VIEW.psiDeg + 13 * Math.sin(T * 0.016), ORRERY_VIEW.elDeg + 4 * Math.sin(T * 0.021), out.dir);
        out.target.copy(eph.sunPos).multiplyScalar(ORRERY_VIEW.target);
        out.dist = AU_UNITS * ORRERY_VIEW.dist;
        out.up.copy(eph.eclipticNorth);
        out.panX = 46;
        out.panY = -6;
        break;
      }
      default: {
        const d = this.telescope.dir;
        const zoom = easeInOutCubic(this.telescope.zoom);
        if (this.telescope.earthView) {
          // the GOES vantage: full disc from geostationary longitude
          out.target.set(0, 0, 0);
          out.dir.copy(d);
          out.dist = 6.3;
          out.fov = lerp(38, 27, zoom);
        } else {
          // sit behind Earth and look past its limb at the target on the sky
          this.v1.crossVectors(d, this.yAxis);
          if (this.v1.lengthSq() < 1e-4) this.v1.set(1, 0, 0);
          this.v1.normalize();
          this.v2.crossVectors(this.v1, d).normalize();
          this.v3.copy(d).multiplyScalar(-4.4).addScaledVector(this.v1, 2.5).addScaledVector(this.v2, 1.5);
          out.target.copy(d).multiplyScalar(this.telescope.aimDist);
          out.dir.copy(this.v3).sub(out.target);
          out.dist = out.dir.length();
          out.dir.multiplyScalar(1 / out.dist);
          out.up.copy(this.v2);
          out.fov = lerp(38, 25, zoom);
        }
      }
    }
  }

  update(dt: number): void {
    this.elapsed += dt;
    this.actTime += dt;

    if (this.act === 2) this.replay.advance(dt);

    // ambient cycling
    if (!this.locked) {
      if (this.act === 6) {
        if (this.telescope.finished || this.actTime > this.duration(6) + 25 || (!this.telescope.hasImages && this.actTime > this.duration(6))) {
          this.next(false);
        }
      } else if (this.actTime > this.duration(this.act)) {
        this.next(false);
      }
    }

    this.evaluate(this.act, this.goal);

    if (this.tT < 1) {
      this.tT = Math.min(1, this.tT + dt / this.tDur);
      const s = easeInOutCubic(this.tT);
      const a = this.from;
      const b = this.goal;
      const p = this.pose;

      // distance: logarithmic, so scale changes feel uniform
      const la = Math.log(Math.max(a.dist, 1e-3));
      const lb = Math.log(Math.max(b.dist, 1e-3));
      p.dist = Math.exp(lerp(la, lb, s));

      // target: tracks real distance during big scale changes ("powers of ten")
      const k = saturate((Math.abs(lb - la) - 0.3) / 0.7);
      const wDist = Math.abs(b.dist - a.dist) > 1e-6 ? (p.dist - a.dist) / (b.dist - a.dist) : s;
      const w = lerp(s, clamp(wDist, 0, 1), k);
      p.target.lerpVectors(a.target, b.target, w);
      p.panX = lerp(a.panX, b.panX, w);
      p.panY = lerp(a.panY, b.panY, w);

      // direction and up: spherical interpolation
      this.q.setFromUnitVectors(a.dir, b.dir);
      const ang = 2 * Math.acos(clamp(this.q.w, -1, 1));
      if (ang > 1e-5) {
        this.v1.set(this.q.x, this.q.y, this.q.z).normalize();
        p.dir.copy(a.dir).applyAxisAngle(this.v1, ang * s).normalize();
      } else {
        p.dir.copy(b.dir);
      }
      p.up.copy(a.up).lerp(b.up, s).normalize();
      p.fov = lerp(a.fov, b.fov, s);
      this.transitioning = this.tT < 1;
    } else {
      this.pose.copy(this.goal);
      this.transitioning = false;
    }

    // layer weights
    const lambda = this.demo ? 3.2 : 1.9;
    for (let i = 1; i <= ACT_COUNT; i++) {
      this.weights[i] = damp(this.weights[i], i === this.act ? 1 : 0, lambda, dt);
      if (this.weights[i] < 0.002 && i !== this.act) this.weights[i] = 0;
    }

    this.apply();
  }

  private apply(): void {
    const p = this.pose;
    const cam = this.camera;
    cam.position.copy(p.target).addScaledVector(p.dir, p.dist);
    this.lookAt.copy(p.target);

    // screen-space pan keeps the subject clear of the telemetry cards
    this.v1.copy(p.dir).multiplyScalar(-1); // forward
    this.right.crossVectors(this.v1, p.up);
    if (this.right.lengthSq() < 1e-8) this.right.set(1, 0, 0);
    this.right.normalize();
    this.camUp.crossVectors(this.right, this.v1).normalize();
    cam.position.addScaledVector(this.right, p.panX).addScaledVector(this.camUp, p.panY);
    this.lookAt.addScaledVector(this.right, p.panX).addScaledVector(this.camUp, p.panY);

    const camDist = cam.position.length();
    this.orreryMix = smoothstep(95, 430, camDist);

    // never clip the (possibly magnified) globe
    const minR = 1.38 * lerp(1, EARTH_ORRERY_SCALE, this.orreryMix);
    if (camDist < minR) cam.position.multiplyScalar(minR / Math.max(camDist, 1e-4));

    cam.up.copy(this.camUp);
    cam.lookAt(this.lookAt);
    if (Math.abs(cam.fov - p.fov) > 0.01) {
      cam.fov = p.fov;
      cam.updateProjectionMatrix();
    }
    // depth range follows the scale of the shot
    const near = clamp(camDist * 0.02, 0.05, 6);
    if (Math.abs(cam.near - near) / near > 0.08) {
      cam.near = near;
      cam.updateProjectionMatrix();
    }
    cam.updateMatrixWorld();
  }
}
