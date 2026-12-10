/**
 * LabelLayer — floating screen-space labels pinned to 3D anchors.
 *
 * Labels are plain DOM (crisp sub-pixel text at 10 feet, no texture
 * atlases). Per frame each owner asks for a label to be shown at a world
 * position; `flush()` then resolves overlaps greedily by priority and only
 * touches the DOM when something actually changed.
 *
 * Call-outs marked `flex` may sit on any side of their anchor: the layer
 * tries the side that worked last frame first, then the others, and never
 * lets a call-out cover another call-out's anchor (the glyph it explains).
 */
import * as THREE from 'three';

const _v = new THREE.Vector3();

/** Sides tried for `flex` labels: x −1 left / 0 centred / +1 right, y −1 above / 0 level / +1 below. */
const SLOTS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, -1],
  [0, 1],
  [1, -1],
  [1, 1],
  [-1, -1],
  [-1, 1],
];

const MAX_OBSTACLES = 64;

/** Screen regions (as fractions of the viewport) labels must stay out of: x0, y0, x1, y1. */
export type KeepOut = readonly [number, number, number, number];

export class Label {
  readonly el: HTMLDivElement;
  w = 0;
  h = 0;
  /** Anchor in CSS pixels. */
  x = 0;
  y = 0;
  want = false;
  priority = 0;
  alpha = 1;
  /** Horizontal alignment relative to the anchor. */
  align: 'right' | 'left' | 'center' = 'right';
  /** Offsets from the anchor in pixels at 1080p (scaled with the viewport). */
  dx = 14;
  dy = 0;
  /** Let the layer move this label to another side of its anchor when the authored side collides. */
  flex = false;
  /** Side used last frame (−1 = authored placement). */
  slot = -1;
  /** Resolved top-left corner for the current frame. */
  rx = 0;
  ry = 0;

  private html = '';
  private shown = false;
  private lastX = -1e9;
  private lastY = -1e9;
  private lastAlpha = -1;
  dirty = true;

  constructor(className: string) {
    this.el = document.createElement('div');
    this.el.className = `lbl ${className}`;
    this.el.style.opacity = '0';
  }

  setHtml(html: string): void {
    if (html === this.html) return;
    this.html = html;
    this.el.innerHTML = html;
    this.dirty = true;
  }

  /** Called by the layer once placement is resolved. */
  apply(visible: boolean): void {
    if (visible) {
      const a = Math.round(this.alpha * 100) / 100;
      if (Math.abs(this.rx - this.lastX) > 0.2 || Math.abs(this.ry - this.lastY) > 0.2) {
        this.el.style.transform = `translate3d(${this.rx.toFixed(1)}px, ${this.ry.toFixed(1)}px, 0)`;
        this.lastX = this.rx;
        this.lastY = this.ry;
      }
      if (!this.shown || a !== this.lastAlpha) {
        this.el.style.opacity = String(a);
        this.lastAlpha = a;
        this.shown = true;
      }
    } else if (this.shown) {
      this.el.style.opacity = '0';
      this.shown = false;
      this.lastAlpha = -1;
    }
  }

  get isShown(): boolean {
    return this.shown;
  }
}

// stable-ish ordering: visible labels get a small bonus to prevent flicker
const byPriority = (a: Label, b: Label): number => b.priority + (b.isShown ? 0.5 : 0) - (a.priority + (a.isShown ? 0.5 : 0));

export class LabelLayer {
  private readonly labels: Label[] = [];
  private readonly order: Label[] = [];
  private readonly placed: Label[] = [];
  private w = window.innerWidth;
  private h = window.innerHeight;
  /** Pixel scale relative to a 1080-line layout. */
  private s = window.innerHeight / 1080;
  private keepOut: readonly KeepOut[] = [];
  /** Glyphs no label may cover this frame: x, y, radius (CSS px). */
  private readonly obs = new Float32Array(MAX_OBSTACLES * 3);
  private obsCount = 0;
  /** Master visibility (HUD toggle). */
  enabled = true;

  constructor(private readonly container: HTMLElement) {}

  create(className: string, flex = false): Label {
    const l = new Label(className);
    l.flex = flex;
    this.container.appendChild(l.el);
    this.labels.push(l);
    this.order.push(l);
    return l;
  }

  resize(): void {
    this.w = window.innerWidth;
    this.h = window.innerHeight;
    this.s = this.h / 1080;
    for (const l of this.labels) l.dirty = true;
  }

  /** Extra regions to keep clear (the Act's own HUD cards). Pass a stable array; it is not copied. */
  setKeepOut(regions: readonly KeepOut[]): void {
    this.keepOut = regions;
  }

  /**
   * Marks a glyph (a beacon, a planet disc) that no label may sit on this
   * frame. `radius` is in pixels at 1080p.
   */
  avoid(world: THREE.Vector3, camera: THREE.Camera, radius: number): void {
    if (this.obsCount >= MAX_OBSTACLES) return;
    _v.copy(world).project(camera);
    if (_v.z > 1 || _v.z < -1) return;
    const o = this.obsCount++ * 3;
    this.obs[o] = (_v.x * 0.5 + 0.5) * this.w;
    this.obs[o + 1] = (-_v.y * 0.5 + 0.5) * this.h;
    this.obs[o + 2] = radius * this.s;
  }

  /**
   * Requests `label` at a world position. Returns false when the anchor is
   * behind the camera or outside the safe area.
   */
  place(label: Label, world: THREE.Vector3, camera: THREE.Camera, priority: number, alpha = 1): boolean {
    _v.copy(world).project(camera);
    if (_v.z > 1 || _v.z < -1) return false;
    const x = (_v.x * 0.5 + 0.5) * this.w;
    const y = (-_v.y * 0.5 + 0.5) * this.h;
    return this.placeScreen(label, x, y, priority, alpha);
  }

  placeScreen(label: Label, x: number, y: number, priority: number, alpha = 1): boolean {
    const m = this.h * 0.04;
    if (x < m || x > this.w - m || y < m || y > this.h - m) return false;
    label.x = x;
    label.y = y;
    label.priority = priority;
    label.alpha = alpha;
    label.want = alpha > 0.02;
    return true;
  }

  /** Writes the top-left corner of `l` for a given side into l.rx / l.ry. */
  private seat(l: Label, slot: number): void {
    const s = this.s;
    if (slot < 0) {
      const dx = l.dx * s;
      l.rx = l.align === 'right' ? l.x + dx : l.align === 'left' ? l.x - dx - l.w : l.x - l.w / 2;
      l.ry = l.y + l.dy * s - l.h / 2;
      return;
    }
    const side = SLOTS[slot];
    const gap = Math.abs(l.dx) * s * (side[0] !== 0 && side[1] !== 0 ? 0.72 : 1);
    l.rx = side[0] > 0 ? l.x + gap : side[0] < 0 ? l.x - gap - l.w : l.x - l.w / 2;
    l.ry = side[1] > 0 ? l.y + gap : side[1] < 0 ? l.y - gap - l.h : l.y - l.h / 2;
  }

  /** True when `l` at its seated rectangle is on screen and clear of HUD furniture and placed labels. */
  private free(l: Label): boolean {
    const lx = l.rx;
    const ly = l.ry;
    const W = this.w;
    const H = this.h;
    if (!(lx > 0 && lx + l.w < W && ly > 0 && ly + l.h < H)) return false;
    // keep clear of the fixed HUD furniture: telemetry band, act title, clock
    if (ly + l.h > H * 0.795) return false;
    if (ly < H * 0.135 && (lx < W * 0.36 || lx + l.w > W * 0.8)) return false;
    for (let i = 0; i < this.keepOut.length; i++) {
      const k = this.keepOut[i];
      if (lx < k[2] * W && lx + l.w > k[0] * W && ly < k[3] * H && ly + l.h > k[1] * H) return false;
    }
    const obs = this.obs;
    for (let i = 0; i < this.obsCount; i++) {
      const o = i * 3;
      const r = obs[o + 2];
      if (obs[o] > lx - r && obs[o] < lx + l.w + r && obs[o + 1] > ly - r && obs[o + 1] < ly + l.h + r) return false;
    }
    const pad = H * 0.008;
    const placed = this.placed;
    for (let i = 0; i < placed.length; i++) {
      const p = placed[i];
      if (lx < p.rx + p.w + pad && lx + l.w + pad > p.rx && ly < p.ry + p.h + pad && ly + l.h + pad > p.ry) return false;
    }
    if (l.flex) {
      // a call-out never hides the glyph another call-out is pointing at
      const order = this.order;
      for (let i = 0; i < order.length; i++) {
        const o = order[i];
        if (o === l || !o.want) continue;
        if (o.x > lx - pad && o.x < lx + l.w + pad && o.y > ly - pad && o.y < ly + l.h + pad) return false;
      }
    }
    return true;
  }

  /** Resolves overlaps and writes styles. Call once per frame after all `place` calls. */
  flush(): void {
    const order = this.order;
    for (const l of order) {
      if (l.dirty && l.want) {
        l.w = l.el.offsetWidth;
        l.h = l.el.offsetHeight;
        l.dirty = false;
      }
    }
    order.sort(byPriority);
    const placed = this.placed;
    placed.length = 0;
    for (const l of order) {
      if (!l.want || !this.enabled) {
        l.apply(false);
        continue;
      }
      let ok = false;
      if (l.flex) {
        // the side that worked last frame first, then the authored one, then the rest
        this.seat(l, l.slot);
        ok = this.free(l);
        for (let s = -1; s < SLOTS.length && !ok; s++) {
          if (s === l.slot) continue;
          this.seat(l, s);
          ok = this.free(l);
          if (ok) l.slot = s;
        }
      } else {
        this.seat(l, -1);
        ok = this.free(l);
      }
      if (ok) placed.push(l);
      l.apply(ok);
    }
    for (const l of order) l.want = false;
    this.obsCount = 0;
  }
}
