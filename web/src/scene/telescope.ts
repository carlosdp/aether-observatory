/**
 * Act 5 — Deep-Space Telescope Window.
 *
 * Two feeds only: the live extreme-ultraviolet Sun (NASA SDO · AIA) and the
 * latest science releases from the Nancy Grace Roman Space Telescope. The
 * camera acquires a targeting reticle — on the real solar disc for an EUV
 * frame, at the release's real RA/Dec on the celestial sphere for Roman —
 * zooms, and the view cross-fades into a slow Ken Burns pan of the frame. Imagery is plain DOM `<img>` on a composited
 * layer: the browser tiles and scales 4K frames far more cheaply than a
 * WebGL texture upload would on a 1.7 GB device, and the pan runs on the
 * compositor thread.
 */
import * as THREE from 'three';
import { AU_UNITS, CELESTIAL_R, type Ephemeris } from '../astro';
import type { GalleryItem } from '../types';
import { clamp, damp, hash01, latLonToVec3, raDecToVec3, vec3ToRaDec } from '../util';
import { PAL, type RGB } from './shared';
import { SpriteBatch, SHAPE } from './sprites';

/** What Act 5 shows, in interleave order: live extreme-UV Sun, then a Roman release. */
const KIND_ORDER: ReadonlyArray<GalleryItem['kind']> = ['live-sun', 'roman'];
const ROMAN_BLUE: RGB = [0.5, 0.62, 1.0];
/** Sub-satellite longitude of GOES-East (GOES-19). */
const GOES_EAST_LON = -75.2;

interface Slot {
  el: HTMLDivElement;
  img: HTMLImageElement;
  opacity: number;
  item: GalleryItem | null;
  ready: boolean;
  failed: boolean;
  anim: Animation | null;
}

type Phase = 'idle' | 'acquire' | 'show' | 'exit';

export interface TelescopeTarget {
  raDeg: number | null;
  decDeg: number | null;
  earthView: boolean;
  /** Short descriptor for targets without catalogue coordinates. */
  note: string;
}

export class Telescope {
  readonly reticle = new SpriteBatch(1, { minPx: 26, maxPx: 150, depthTest: false, dynamic: true, renderOrder: 12 });

  /** Item whose caption should currently be on screen (null while acquiring). */
  current: GalleryItem | null = null;
  target: TelescopeTarget = { raDeg: null, decDeg: null, earthView: false, note: '' };
  /** 0..1 opacity of the image layer; at 1 the 3D scene is fully hidden. */
  coverage = 0;
  /** Smoothed look direction in the world frame. */
  readonly dir = new THREE.Vector3(0.3, 0.2, -0.93).normalize();
  /** Smoothed distance of the aim point along `dir`: the celestial sphere, or the real Sun. */
  aimDist = CELESTIAL_R;
  earthView = false;
  shown = 0;
  /** Bumped every time the visible image changes. */
  version = 0;

  private readonly slots: [Slot, Slot];
  private front = 0;
  private queue: GalleryItem[] = [];
  private pointer = 0;
  private phase: Phase = 'idle';
  private phaseT = 0;
  private planned = 3;
  private dwell = 18;
  private fade = 2.4;
  private acquire = 4.2;
  /** Seconds of reticle lock-on + zoom at the end of the acquire phase. */
  private lockTime = 3.4;
  private attempts = 0;
  private pending: GalleryItem | null = null;
  private reticleKind = '';
  private readonly targetDir = new THREE.Vector3(0.3, 0.2, -0.93).normalize();
  private targetDist = CELESTIAL_R;
  private readonly tmp = new THREE.Vector3();
  private readonly yAxis = new THREE.Vector3(0, 1, 0);

  constructor(container: HTMLElement) {
    const mk = (): Slot => {
      const el = document.createElement('div');
      el.className = 'tele-frame';
      const img = document.createElement('img');
      img.alt = '';
      img.decoding = 'async';
      img.draggable = false;
      el.appendChild(img);
      container.appendChild(el);
      const slot: Slot = { el, img, opacity: 0, item: null, ready: false, failed: false, anim: null };
      img.addEventListener('load', () => {
        if (img.naturalWidth > 0) slot.ready = true;
      });
      img.addEventListener('error', () => {
        if (slot.item) slot.failed = true;
      });
      return slot;
    };
    this.slots = [mk(), mk()];
    this.reticle.set(0, 0, 0, 0, 1.9, PAL.cyan, SHAPE.RETICLE, 0);
    this.reticle.count = 1;
    this.reticle.commit();
  }

  setGallery(all: GalleryItem[]): void {
    // Only the extreme-UV Sun and Roman belong on this wall. An older Worker may
    // still send other kinds: drop them, unless that would leave nothing to show.
    const wanted = all.filter((it) => KIND_ORDER.includes(it.kind));
    const items = wanted.length ? wanted : all;
    // interleave by kind so every visit alternates the live Sun with a deep-sky release
    const groups = new Map<string, GalleryItem[]>();
    for (const it of items) {
      const g = groups.get(it.kind) ?? [];
      g.push(it);
      groups.set(it.kind, g);
    }
    const kinds = [...KIND_ORDER.filter((k) => groups.has(k)), ...[...groups.keys()].filter((k) => !KIND_ORDER.includes(k as GalleryItem['kind']))];
    const out: GalleryItem[] = [];
    for (let round = 0; out.length < items.length && round < 64; round++) {
      for (const k of kinds) {
        const g = groups.get(k);
        if (g && g[round]) out.push(g[round]);
      }
    }
    const currentId = this.queue[this.pointer % Math.max(this.queue.length, 1)]?.id;
    this.queue = out;
    const keep = out.findIndex((x) => x.id === currentId);
    this.pointer = keep >= 0 ? keep : this.pointer % Math.max(out.length, 1);
  }

  get hasImages(): boolean {
    return this.queue.length > 0;
  }

  /** Total seconds Act 5 should run for this visit. */
  duration(demo: boolean): number {
    if (!this.hasImages) return demo ? 10 : 16;
    const acquire = this.phase === 'idle' ? (demo ? 5 : 9) : this.acquire;
    return demo ? acquire + 2 * 6.6 + 2.2 : acquire + 3 * 18 + 3;
  }

  /**
   * @param travel seconds the camera needs to arrive from the previous Act; the
   *   reticle only locks on and the frame only fades in once it has settled.
   */
  begin(demo: boolean, instant = false, travel = 0): void {
    this.dwell = demo ? 6.6 : 18;
    this.fade = demo ? 1.5 : 2.4;
    this.lockTime = demo ? 1.8 : 3.4;
    this.acquire = instant ? 2.8 : travel + this.lockTime;
    this.planned = demo ? 2 : 3;
    this.shown = 0;
    this.attempts = 0;
    this.phase = 'acquire';
    this.phaseT = 0;
    this.current = null;
    this.queueNext();
  }

  /** Leave the telescope: dissolve the image back into the 3D universe. */
  end(): void {
    if (this.phase === 'idle') return;
    this.phase = 'exit';
    this.phaseT = 0;
    this.current = null;
    this.pending = null;
  }

  /** D-pad Up: skip to the next image now. */
  next(): void {
    if (this.phase === 'show' && this.hasImages) {
      if (!this.pending) this.queueNext();
      this.phaseT = Math.max(this.phaseT, this.dwell - 0.05);
      this.planned = Math.max(this.planned, this.shown + 1);
    }
  }

  get active(): boolean {
    return this.phase !== 'idle';
  }

  /** 0..1 lock-on zoom: ramps over the last seconds of acquisition, holds while frames show. */
  get zoom(): number {
    if (this.phase === 'acquire') return clamp((this.phaseT - (this.acquire - this.lockTime)) / this.lockTime, 0, 1);
    return this.phase === 'show' ? 1 : 0;
  }

  /** True once the planned number of frames has been shown. */
  get finished(): boolean {
    return this.phase === 'show' && this.shown >= this.planned && this.phaseT >= this.dwell;
  }

  private back(): Slot {
    return this.slots[1 - this.front];
  }

  private queueNext(): void {
    if (!this.queue.length) return;
    const item = this.queue[this.pointer % this.queue.length];
    this.pointer = (this.pointer + 1) % this.queue.length;
    const slot = this.back();
    slot.item = item;
    slot.ready = false;
    slot.failed = false;
    slot.anim?.cancel();
    slot.anim = null;
    slot.el.classList.toggle('tele-frame--disc', item.kind === 'live-sun' || item.kind === 'live-earth');
    slot.img.src = item.imageUrl;
    this.pending = item;
  }

  /** Where an item sits on the sky right now (unit vector into `out`). */
  private locate(it: GalleryItem, eph: Ephemeris, out: THREE.Vector3): TelescopeTarget {
    let earthView = false;
    let note = '';
    if (it.kind === 'live-earth') {
      earthView = true;
      latLonToVec3(0, GOES_EAST_LON, 1, out).applyAxisAngle(this.yAxis, eph.gmst);
      note = `GEOSTATIONARY · ${Math.abs(GOES_EAST_LON).toFixed(1)}°W`;
    } else if (it.kind === 'live-sun') {
      out.copy(eph.sunDir);
      note = 'THE SUN · 8.3 LIGHT-MINUTES';
    } else if (it.kind === 'roman' && (it.raDeg === null || it.decDeg === null)) {
      // a release with no catalogued field: look toward the observatory itself,
      // which keeps station at Sun–Earth L2 on the anti-Sun line
      out.copy(eph.sunDir).multiplyScalar(-1);
      note = 'ROMAN · SUN–EARTH L2';
    } else if (it.kind === 'live-mars') {
      out.copy(eph.helio.mars).sub(eph.helio.earth).normalize();
      note = 'MARS';
    } else if (it.raDeg !== null && it.decDeg !== null) {
      raDecToVec3(it.raDeg, it.decDeg, 1, out);
    } else {
      // no catalogue position: a stable pseudo-direction so the reticle still travels
      raDecToVec3(hash01(it.id) * 360, (hash01(`${it.id}:d`) - 0.5) * 120, 1, out);
    }
    const hasSky = !earthView && (it.kind === 'live-sun' || it.kind === 'live-mars' || (it.raDeg !== null && it.decDeg !== null));
    const rd = hasSky ? vec3ToRaDec(out) : null;
    return { raDeg: rd ? rd.raDeg : null, decDeg: rd ? rd.decDeg : null, earthView, note };
  }

  private startKenBurns(slot: Slot): void {
    const item = slot.item;
    if (!item) return;
    const h = hash01(item.id);
    const sx = h > 0.5 ? 1 : -1;
    const sy = hash01(`${item.id}:y`) > 0.5 ? 1 : -1;
    const disc = item.kind === 'live-sun' || item.kind === 'live-earth';
    const from = disc ? `scale(1.0) translate3d(0, 0, 0)` : `scale(1.05) translate3d(${-1.3 * sx}%, ${0.9 * sy}%, 0)`;
    const to = disc ? `scale(1.36) translate3d(${2.6 * sx}%, ${-2.0 * sy}%, 0)` : `scale(1.18) translate3d(${1.3 * sx}%, ${-0.9 * sy}%, 0)`;
    const frames = h > 0.72 && !disc ? [{ transform: to }, { transform: from }] : [{ transform: from }, { transform: to }];
    try {
      slot.anim?.cancel();
      slot.anim = slot.img.animate(frames, {
        duration: (this.dwell + this.fade * 2 + 2) * 1000,
        easing: 'cubic-bezier(0.37, 0, 0.63, 1)',
        fill: 'both',
      });
    } catch {
      slot.img.style.transform = from;
    }
  }

  private swap(): void {
    const next = this.back();
    const prev = this.slots[this.front];
    this.front = 1 - this.front;
    next.el.style.zIndex = '2';
    prev.el.style.zIndex = '1';
    this.startKenBurns(next);
    this.current = next.item;
    this.pending = null;
    this.shown++;
    this.version++;
    this.phase = 'show';
    this.phaseT = 0;
    this.attempts = 0;
  }

  update(dt: number, eph: Ephemeris, weight: number): void {
    this.phaseT += dt;

    // The camera aims at the frame being acquired; the caption describes the frame on screen.
    const aim = this.pending ?? this.current;
    if (aim) {
      const t = this.locate(aim, eph, this.targetDir);
      this.earthView = t.earthView;
      // the Sun is a real body in the scene: lock onto the disc itself, not its sky position
      this.targetDist = aim.kind === 'live-sun' ? eph.sunDistAu * AU_UNITS : CELESTIAL_R;
      if (aim.kind !== this.reticleKind) {
        this.reticleKind = aim.kind;
        const c = aim.kind === 'live-sun' ? PAL.gold : aim.kind === 'roman' ? ROMAN_BLUE : PAL.cyan;
        this.reticle.setColor(0, c[0], c[1], c[2]);
        this.reticle.commit(false, true, false);
      }
      this.target = this.current && this.current !== aim ? this.locate(this.current, eph, this.tmp) : t;
    }

    // while the picture fully covers the scene the camera retargets unseen
    const lambda = this.coverage > 0.98 ? 12 : this.phase === 'acquire' ? 2.6 : 1.7;
    this.dir.x = damp(this.dir.x, this.targetDir.x, lambda, dt);
    this.dir.y = damp(this.dir.y, this.targetDir.y, lambda, dt);
    this.dir.z = damp(this.dir.z, this.targetDir.z, lambda, dt);
    this.dir.normalize();
    this.aimDist = Math.exp(damp(Math.log(this.aimDist), Math.log(this.targetDist), lambda, dt));

    const back = this.back();

    if (this.phase === 'acquire') {
      if (!this.pending) {
        // Act 5 was entered before the gallery feed arrived (e.g. ?act=5 on boot):
        // start acquiring as soon as there is something to point at.
        if (this.queue.length) {
          this.queueNext();
          this.phaseT = Math.min(this.phaseT, this.acquire - 2.6);
        }
      } else if (back.failed && this.attempts < 4) {
        this.attempts++;
        this.queueNext();
      } else if (back.ready && this.phaseT >= this.acquire) {
        this.swap();
      }
    } else if (this.phase === 'show') {
      // pre-load the following frame a few seconds ahead
      if (!this.pending && this.shown < this.planned && this.phaseT > this.dwell - 7) this.queueNext();
      if (this.pending && back.failed && this.attempts < 4) {
        this.attempts++;
        this.queueNext();
      }
      if (this.pending && back.ready && this.phaseT >= this.dwell && this.shown < this.planned) this.swap();
    } else if (this.phase === 'exit') {
      if (this.phaseT > this.fade + 0.2) {
        this.phase = 'idle';
        for (const s of this.slots) {
          s.anim?.cancel();
          s.anim = null;
          s.item = null;
          s.ready = false;
          s.img.removeAttribute('src'); // release decoded frames
        }
      }
    }

    // Opacity: the incoming frame fades in on top while the outgoing one stays
    // opaque beneath it, so the 3D scene never bleeds through a cross-fade.
    const fNow = this.slots[this.front];
    const bNow = this.back();
    const rate = dt / this.fade;
    if (this.phase === 'show') {
      fNow.opacity = clamp(fNow.opacity + rate, 0, 1);
      if (fNow.opacity >= 1) bNow.opacity = 0;
    } else {
      fNow.opacity = clamp(fNow.opacity - rate, 0, 1);
      bNow.opacity = clamp(bNow.opacity - rate, 0, 1);
    }
    for (const s of this.slots) {
      const o = s.opacity * s.opacity * (3 - 2 * s.opacity);
      const str = o.toFixed(3);
      if (s.el.dataset.o !== str) {
        s.el.dataset.o = str;
        s.el.style.opacity = str;
        s.el.style.visibility = o > 0.001 ? 'visible' : 'hidden';
      }
    }
    this.coverage = Math.max(fNow.opacity, bNow.opacity);

    // reticle: on the celestial sphere, or ringing Earth for the GOES view
    // no reticle without something to acquire (gallery feed empty or unreachable)
    const show = weight * (1 - this.coverage) * (this.phase === 'idle' || !aim ? 0 : 1);
    this.reticle.opacity = show;
    if (show > 0.003) {
      if (this.earthView) {
        this.reticle.setPos(0, 0, 0, 0);
        this.reticle.setSize(0, 1.42);
      } else {
        const r = this.targetDist;
        this.reticle.setPos(0, this.targetDir.x * r, this.targetDir.y * r, this.targetDir.z * r);
        this.reticle.setSize(0, (1.9 * r) / CELESTIAL_R);
      }
      this.reticle.setAlpha(0, 1);
      this.reticle.commit(true, false, true);
    }
  }
}
