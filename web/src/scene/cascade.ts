/**
 * 24-Hour Cascade Replay.
 *
 * Sweeps a playhead across the last day of `timeline24h` in ~16 seconds.
 * As the head passes each event it fires once — a ripple on the globe for
 * anything with a latitude/longitude, a flash on the celestial sphere for
 * anything with RA/Dec, and an amber wash on the day side for solar flares —
 * then the scene settles back to LIVE.
 */
import * as THREE from 'three';
import { CELESTIAL_R } from '../astro';
import { nowMs } from '../config';
import type { ObservatorySnapshot, TimelineEvent } from '../types';
import { clamp, damp, latLonToVec3, parseTime, raDecToVec3 } from '../util';
import type { EarthSystem } from './earth';
import { RippleBatch } from './ripples';
import { PAL, type RGB } from './shared';

const MAX_GROUND = 220;
const MAX_SKY = 120;

export interface CascadeTick {
  t: number;
  category: TimelineEvent['category'];
  severity: number;
}

export interface CascadeCounts {
  quake: number;
  gcn: number;
  gw: number;
  flare: number;
  fireball: number;
  launch: number;
  asteroid: number;
  natural: number;
}

const CAT_COL: Record<TimelineEvent['category'], RGB> = {
  quake: PAL.amber,
  gcn: PAL.violet,
  gw: PAL.cyan,
  flare: PAL.gold,
  fireball: PAL.white,
  launch: PAL.emerald,
  asteroid: PAL.ember,
  natural: PAL.coral,
};

const zeroCounts = (): CascadeCounts => ({ quake: 0, gcn: 0, gw: 0, flare: 0, fireball: 0, launch: 0, asteroid: 0, natural: 0 });

export class Cascade {
  /** True from start() until the scene has fully settled back to LIVE. */
  active = false;
  /** Playhead, 0..1 across the 24h window. */
  progress = 0;
  /** 0..1 — how strongly live layers should yield to the replay. */
  dim = 0;
  /** Seconds the sweep takes. */
  duration = 16;
  /** Window bounds (epoch ms). */
  startMs = 0;
  endMs = 0;
  ticks: CascadeTick[] = [];
  /** Totals across the window and the running totals behind the playhead. */
  totals: CascadeCounts = zeroCounts();
  running: CascadeCounts = zeroCounts();
  /** Most recent notable event the playhead has passed. */
  current: TimelineEvent | null = null;
  currentAge = 99;
  /** Bumped whenever the tick layout changes so the HUD can rebuild it. */
  version = 0;
  runs = 0;

  private readonly ground: RippleBatch;
  private readonly sky: RippleBatch;
  private events: Array<{ t: number; ev: TimelineEvent }> = [];
  private cursor = 0;
  private phase: 'idle' | 'sweep' | 'hold' | 'settle' = 'idle';
  private phaseTime = 0;
  private fxOpacity = 0;
  private flareTimes: number[] = [];

  constructor(spin: THREE.Object3D, world: THREE.Object3D, private readonly earth: EarthSystem) {
    this.ground = new RippleBatch(MAX_GROUND, 1.008, { renderOrder: 9 });
    this.sky = new RippleBatch(MAX_SKY, CELESTIAL_R * 0.985, { renderOrder: 9 });
    this.ground.setReplay(true, 0, this.duration);
    this.sky.setReplay(true, 0, this.duration);
    this.ground.opacity = 0;
    this.sky.opacity = 0;
    spin.add(this.ground.mesh);
    world.add(this.sky.mesh);
  }

  setTimeline(s: ObservatorySnapshot): void {
    if (this.phase !== 'idle') return; // never re-seat events mid-sweep
    const end = parseTime(s.generatedAt, nowMs());
    const span = (s.windowHours || 24) * 3600_000;
    const start = end - span;
    this.startMs = start;
    this.endMs = end;

    const list = s.timeline24h
      .map((ev) => ({ t: (parseTime(ev.time, NaN) - start) / span, ev }))
      .filter((x) => Number.isFinite(x.t) && x.t >= -0.02 && x.t <= 1.02)
      .map((x) => ({ t: clamp(x.t, 0, 1), ev: x.ev }))
      .sort((a, b) => a.t - b.t);
    this.events = list;

    const totals = zeroCounts();
    const v = new THREE.Vector3();
    let g = 0;
    let k = 0;
    this.flareTimes = [];
    this.ticks = [];
    for (const { t, ev } of list) {
      if (totals[ev.category] !== undefined) totals[ev.category]++;
      this.ticks.push({ t, category: ev.category, severity: ev.severity });
      const col = CAT_COL[ev.category] ?? PAL.white;
      if (ev.category === 'flare') this.flareTimes.push(t);
      if (ev.lat !== undefined && ev.lon !== undefined && g < MAX_GROUND) {
        latLonToVec3(ev.lat, ev.lon, 1, v);
        const size = ev.severity === 3 ? 0.24 : ev.severity === 2 ? 0.15 : 0.09;
        const c = ev.category === 'quake' && ev.severity === 3 ? PAL.coral : col;
        this.ground.set(g++, v, size, c, ev.severity === 1 ? 0.75 : 1, t);
      } else if (ev.raDeg !== undefined && ev.decDeg !== undefined && k < MAX_SKY) {
        raDecToVec3(ev.raDeg, ev.decDeg, 1, v);
        const size = CELESTIAL_R * (ev.severity === 3 ? 0.2 : ev.severity === 2 ? 0.14 : 0.095);
        this.sky.set(k++, v, size, col, 1, t);
      }
    }
    this.ground.count = g;
    this.sky.count = k;
    this.ground.commit();
    this.sky.commit();
    this.totals = totals;
    this.version++;
  }

  get hasEvents(): boolean {
    return this.events.length > 0;
  }

  /** Epoch ms under the playhead. */
  get headMs(): number {
    return this.startMs + (this.endMs - this.startMs) * this.progress;
  }

  get sweeping(): boolean {
    return this.phase === 'sweep';
  }

  start(durationSec = 16): void {
    this.duration = durationSec;
    this.phase = 'sweep';
    this.phaseTime = 0;
    this.progress = 0;
    this.cursor = 0;
    this.running = zeroCounts();
    this.current = null;
    this.currentAge = 99;
    this.active = true;
    this.runs++;
  }

  stop(): void {
    if (this.phase === 'idle') return;
    this.phase = 'settle';
    this.phaseTime = 0;
  }

  update(dt: number): void {
    const sweeping = this.phase === 'sweep' || this.phase === 'hold';
    this.dim = damp(this.dim, sweeping ? 1 : 0, sweeping ? 3.5 : 1.6, dt);
    this.fxOpacity = damp(this.fxOpacity, sweeping ? 1 : 0, sweeping ? 6 : 1.4, dt);
    this.ground.opacity = this.fxOpacity;
    this.sky.opacity = this.fxOpacity;
    this.currentAge += dt;

    if (this.phase === 'idle') {
      this.earth.flash = 0;
      return;
    }
    this.phaseTime += dt;

    if (this.phase === 'sweep') {
      // ease the head in and out so the sweep reads as one gesture
      const u = clamp(this.phaseTime / this.duration, 0, 1);
      this.progress = u < 0.06 ? (u * u) / 0.12 : u > 0.94 ? 1 - ((1 - u) * (1 - u)) / 0.12 : u;
      while (this.cursor < this.events.length && this.events[this.cursor].t <= this.progress) {
        const { ev } = this.events[this.cursor++];
        if (this.running[ev.category] !== undefined) this.running[ev.category]++;
        if (ev.severity >= 2 || !this.current || this.currentAge > 1.4) {
          if (!this.current || ev.severity >= this.current.severity || this.currentAge > 1.1) {
            this.current = ev;
            this.currentAge = 0;
          }
        }
      }
      if (u >= 1) {
        this.phase = 'hold';
        this.phaseTime = 0;
        this.progress = 1;
        this.running = { ...this.totals };
      }
    } else if (this.phase === 'hold') {
      if (this.phaseTime > 1.6) {
        this.phase = 'settle';
        this.phaseTime = 0;
      }
    } else if (this.phase === 'settle') {
      if (this.phaseTime > 2.2) {
        this.phase = 'idle';
        this.active = false;
        this.current = null;
      }
    }

    this.ground.setReplay(true, this.progress, this.duration);
    this.sky.setReplay(true, this.progress, this.duration);

    // solar flares: an amber wash over the day side as the head crosses each one
    let flash = 0;
    for (const ft of this.flareTimes) {
      const d = (this.progress - ft) * this.duration;
      if (d >= 0) flash = Math.max(flash, Math.exp(-d * 1.7));
    }
    this.earth.flash = flash * this.fxOpacity;
  }
}
