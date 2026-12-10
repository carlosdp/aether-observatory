/**
 * SpriteBatch — a THREE.InstancedMesh of camera-facing luminous glyphs.
 *
 * One instanced draw call renders stars, satellites, event beacons and
 * planet markers. Each instance carries position + world radius (instance
 * matrix), colour (instanceColor) and a `iMisc` vec4 (shape, phase, alpha,
 * pulse) so glyph shapes are procedural and resolution independent — no
 * sprite textures to sample or blur.
 */
import * as THREE from 'three';
import { ADDITIVE, shared, type RGB } from './shared';

export const SHAPE = {
  DOT: 0,
  STARBURST: 1,
  SPIRAL: 2,
  PLUME: 3,
  DIAMOND: 4,
  RING: 5,
  EMBER: 6,
  HEX: 7,
  RETICLE: 8,
  /** Solid diamond inside a ring with an outgoing ping (asteroid candidate). */
  BEACON: 9,
  /** Rotating lock-on brackets with a radar ping; hollow so the target shows through. */
  LOCK: 10,
  /** Small solid diamond with a four-point glint (sunlit satellite). */
  GEM: 11,
} as const;

const VERT = /* glsl */ `
attribute vec4 iMisc; // shape, phase, alpha, pulse rate
uniform vec2 uRes;
uniform float uTime;
uniform float uMinPx;
uniform float uMaxPx;
uniform float uPxMode;
uniform float uScale;
uniform float uTwinkle;
varying vec2 vP;
varying vec3 vColor;
varying vec4 vMisc;
varying float vRpx;

void main() {
  vec4 center = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  vec4 clip = projectionMatrix * center;
  float k = uRes.y / 1080.0;
  float size = length(instanceMatrix[0].xyz) * uScale;
  float rpx;
  if (uPxMode > 0.5) {
    rpx = size * k;
  } else {
    float world = size * length(modelMatrix[0].xyz);
    float pxPerUnit = projectionMatrix[1][1] * uRes.y * 0.5 / max(clip.w, 1e-4);
    rpx = clamp(world * pxPerUnit / k, uMinPx, uMaxPx) * k;
  }
  clip.xy += position.xy * rpx * 2.0 / uRes * clip.w;
  gl_Position = clip;
  vP = position.xy;
  vColor = instanceColor;
  vMisc = iMisc;
  vRpx = rpx;
  float tw = 1.0 + uTwinkle * sin(uTime * (0.6 + iMisc.w) + iMisc.y * 6.2831853);
  vMisc.z *= tw;
}
`;

const FRAG = /* glsl */ `
uniform float uOpacity;
uniform float uTime;
varying vec2 vP;
varying vec3 vColor;
varying vec4 vMisc;
varying float vRpx;

// crisp stroke of half-width w centred on d = 0
float band(float d, float w) {
  return 1.0 - smoothstep(w * 0.45, w, abs(d));
}

void main() {
  float shape = vMisc.x;
  float phase = vMisc.y * 6.2831853;
  vec2 p = vP;
  float r = length(p);
  float a = 0.0;
  vec3 col = vColor;
  // one device pixel in glyph units: strokes never thin out below ~1.3 px
  float px = 1.0 / max(vRpx, 1.0);

  if (shape < 0.5) {
    // crisp core + faint halo
    float core = 1.0 - smoothstep(0.26, 0.5, r);
    float halo = pow(max(1.0 - r, 0.0), 2.6);
    a = core * 0.9 + halo * 0.55;
    col = mix(col, vec3(1.0), core * 0.35);
  } else if (shape < 1.5) {
    // starburst: hot core, four long spikes, four short diagonals, breathing halo ring
    float core = 1.0 - smoothstep(0.06, 0.27, r);
    float pulse = 0.75 + 0.25 * sin(uTime * 2.4 + phase);
    float fall = max(1.0 - r, 0.0);
    float s1 = max(1.0 - abs(p.x) * 15.0, 0.0) + max(1.0 - abs(p.y) * 15.0, 0.0);
    vec2 q = vec2(p.x + p.y, p.x - p.y) * 0.7071;
    float s2 = max(1.0 - abs(q.x) * 24.0, 0.0) + max(1.0 - abs(q.y) * 24.0, 0.0);
    float halo = band(r - (0.56 + 0.07 * sin(uTime * 1.7 + phase)), max(0.05, 1.5 * px)) * 0.6 * pulse;
    a = core * 1.4 + s1 * fall * fall * 1.05 * pulse + s2 * pow(fall, 3.0) * 0.7 + pow(fall, 2.6) * 0.42 + halo;
    col = mix(col, vec3(1.0), clamp(core + s1 * fall * 0.5, 0.0, 1.0) * 0.75);
  } else if (shape < 2.5) {
    // rotating spiral (severe storm)
    float ang = atan(p.y, p.x);
    float arms = sin(ang * 2.0 + r * 8.5 - uTime * 1.5 + phase);
    float bandA = smoothstep(0.1, 0.8, arms);
    a = bandA * smoothstep(1.0, 0.5, r) * smoothstep(0.1, 0.22, r) * 1.2;
    a += (1.0 - smoothstep(0.07, 0.16, r)) * 1.1 + pow(max(1.0 - r, 0.0), 3.0) * 0.25;
    col = mix(col, vec3(1.0), bandA * 0.25);
  } else if (shape < 3.5) {
    // rising incandescent plume (volcano)
    vec2 q = vec2(p.x, p.y + 0.72);
    float h = clamp(q.y / 1.6, 0.0, 1.0);
    float w = mix(0.11, 0.48, h) * (1.0 + 0.12 * sin(uTime * 2.2 + phase + h * 7.0));
    float body = (1.0 - smoothstep(w * 0.35, w, abs(q.x + 0.06 * sin(h * 6.0 + uTime * 1.3 + phase)))) * step(0.0, q.y);
    a = body * (1.0 - h) * (1.0 - h) * 1.5;
    a += (1.0 - smoothstep(0.04, 0.22, length(q))) * 1.4 + (1.0 - smoothstep(0.0, 0.5, length(q))) * 0.3;
    col = mix(col, vec3(1.0, 0.86, 0.6), (1.0 - smoothstep(0.0, 0.5, length(q))) * 0.8);
  } else if (shape < 4.5) {
    // outlined diamond beacon with a slow outgoing ping (optical transient, confirmed approach)
    float d = abs(p.x) + abs(p.y);
    float edge = band(d - 0.56, max(0.075, 1.5 * px));
    float core = 1.0 - smoothstep(0.1, 0.25, d);
    float tw = 0.78 + 0.22 * sin(uTime * 3.0 + phase);
    float t = fract(uTime * 0.42 + vMisc.y);
    float ping = band(r - (0.42 + 0.56 * t), max(0.045, 1.2 * px)) * (1.0 - t) * 0.5;
    a = edge * tw + core * 1.25 + ping + pow(max(1.0 - r, 0.0), 3.0) * 0.36;
    col = mix(col, vec3(1.0), core * 0.6);
  } else if (shape < 5.5) {
    // pinpoint with an expanding sonar ring (neutrino, ground station, launch pad)
    float t = fract(uTime * (0.35 + vMisc.w * 0.25) + vMisc.y);
    float ring = band(r - t * 0.95, max(0.065, 1.4 * px)) * (1.0 - t) * (1.0 - t);
    float core = 1.0 - smoothstep(0.06, 0.18, r);
    a = core * 1.35 + ring * 1.05 + pow(max(1.0 - r, 0.0), 4.0) * 0.32;
    col = mix(col, vec3(1.0), core * 0.7);
  } else if (shape < 6.5) {
    // flickering ember (wildfire)
    float fl = 0.76 + 0.24 * sin(uTime * 5.3 + phase) * sin(uTime * 3.1 + phase * 1.7);
    float core = 1.0 - smoothstep(0.12, 0.36, r);
    a = (core * 1.3 + pow(max(1.0 - r, 0.0), 2.2) * 0.75) * fl;
    col = mix(col, vec3(1.0, 0.92, 0.7), core * 0.5);
  } else if (shape < 7.5) {
    // hexagonal mirror glyph (JWST)
    vec2 q = abs(p);
    float hex = max(q.x * 0.866 + q.y * 0.5, q.y);
    float edge = band(hex - 0.58, max(0.085, 1.5 * px));
    float core = 1.0 - smoothstep(0.1, 0.3, hex);
    a = edge * 1.1 + core + pow(max(1.0 - r, 0.0), 3.0) * 0.3;
    col = mix(col, vec3(1.0), core * 0.4);
  } else if (shape < 8.5) {
    // targeting reticle: ring, ticks, breathing
    float br = 0.62 + 0.03 * sin(uTime * 1.6 + phase);
    float ring = 1.0 - smoothstep(0.012, 0.035, abs(r - br));
    float inner = (1.0 - smoothstep(0.008, 0.024, abs(r - 0.2))) * 0.6;
    float ticks = (1.0 - smoothstep(0.012, 0.03, min(abs(p.x), abs(p.y)))) * step(0.72, r) * step(r, 0.98);
    float ang = atan(p.y, p.x) + uTime * 0.35;
    float sweep = step(0.55, fract(ang * 0.6366));
    a = ring * mix(0.45, 1.0, sweep) + inner + ticks * 0.9 + (1.0 - smoothstep(0.02, 0.06, r)) * 1.2;
  } else if (shape < 9.5) {
    // candidate beacon: white-hot solid diamond, standing ring, outgoing ping
    float d = abs(p.x) + abs(p.y);
    float gem = 1.0 - smoothstep(0.3, 0.3 + max(0.05, 1.3 * px), d);
    float hot = 1.0 - smoothstep(0.0, 0.3, d);
    float ring = band(r - 0.6, max(0.045, 1.25 * px)) * 0.85;
    float t = fract(uTime * (0.4 + 0.2 * vMisc.w) + vMisc.y);
    float ping = band(r - (0.6 + 0.38 * t), max(0.045, 1.25 * px)) * (1.0 - t) * (1.0 - t) * 0.85;
    a = gem * 1.3 + ring + ping + pow(max(1.0 - r, 0.0), 2.4) * 0.42;
    col = mix(col, vec3(1.0, 0.97, 0.9), hot * gem * 0.85);
  } else if (shape < 10.5) {
    // lock-on reticle: four rotating brackets, counter-rotating dashes, cardinal ticks, radar ping
    float ang = atan(p.y, p.x);
    float rot = uTime * 0.9 + phase;
    float seg = step(0.42, abs(fract((ang + rot) * 0.6366) - 0.5) * 2.0);
    float outer = band(r - 0.74, max(0.04, 1.4 * px)) * seg;
    float dash = step(0.5, fract((ang - rot * 0.6) * 3.8197));
    float inner = band(r - 0.5, max(0.022, 1.0 * px)) * dash * 0.55;
    float tick = (1.0 - smoothstep(max(0.02, 1.0 * px), max(0.045, 1.9 * px), min(abs(p.x), abs(p.y)))) * step(0.82, r) * step(r, 0.99);
    float t = fract(uTime * 0.55 + vMisc.y);
    float ping = band(r - (0.18 + 0.8 * t), max(0.05, 1.4 * px)) * (1.0 - t) * 0.9;
    a = outer * 1.15 + inner + tick * 0.9 + ping;
    col = mix(col, vec3(1.0), outer * 0.35);
  } else {
    // gem: solid diamond with a four-point glint (sunlit satellite on a night pass)
    float d = abs(p.x) + abs(p.y);
    float gem = 1.0 - smoothstep(0.32, 0.32 + max(0.14, 1.3 * px), d);
    float glint = (max(1.0 - abs(p.x) * 9.0, 0.0) + max(1.0 - abs(p.y) * 9.0, 0.0)) * max(1.0 - r, 0.0);
    float tw = 0.8 + 0.2 * sin(uTime * 2.6 + phase);
    a = gem * 1.2 + glint * 0.6 * tw + pow(max(1.0 - r, 0.0), 3.0) * 0.4;
    col = mix(col, vec3(1.0, 0.98, 0.9), gem * 0.4);
  }

  // keep very small glyphs from aliasing away
  a *= clamp(vRpx * 0.6, 0.35, 1.0);
  a *= vMisc.z * uOpacity;
  if (a < 0.003) discard;
  gl_FragColor = vec4(col * a, a);
}
`;

export interface SpriteOptions {
  /** Interpret instance size as a pixel radius (stars) rather than world radius. */
  pxMode?: boolean;
  minPx?: number;
  maxPx?: number;
  twinkle?: number;
  depthTest?: boolean;
  renderOrder?: number;
  dynamic?: boolean;
}

export class SpriteBatch {
  readonly mesh: THREE.InstancedMesh;
  readonly material: THREE.ShaderMaterial;
  readonly capacity: number;

  private readonly m: Float32Array;
  private readonly c: Float32Array;
  private readonly misc: Float32Array;
  private readonly miscAttr: THREE.InstancedBufferAttribute;
  private _count = 0;

  constructor(capacity: number, opts: SpriteOptions = {}) {
    this.capacity = capacity;
    const geo = new THREE.PlaneGeometry(2, 2);
    this.misc = new Float32Array(capacity * 4);
    this.miscAttr = new THREE.InstancedBufferAttribute(this.misc, 4);
    this.miscAttr.setUsage(opts.dynamic ? THREE.DynamicDrawUsage : THREE.StaticDrawUsage);
    geo.setAttribute('iMisc', this.miscAttr);

    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        uRes: shared.uRes,
        uTime: shared.uTime,
        uOpacity: { value: 1 },
        uMinPx: { value: opts.minPx ?? 1.5 },
        uMaxPx: { value: opts.maxPx ?? 400 },
        uPxMode: { value: opts.pxMode ? 1 : 0 },
        uScale: { value: 1 },
        uTwinkle: { value: opts.twinkle ?? 0 },
      },
      ...ADDITIVE,
      depthTest: opts.depthTest ?? true,
    });

    this.mesh = new THREE.InstancedMesh(geo, this.material, capacity);
    this.mesh.instanceMatrix.setUsage(opts.dynamic ? THREE.DynamicDrawUsage : THREE.StaticDrawUsage);
    this.mesh.setColorAt(0, new THREE.Color(1, 1, 1)); // allocates instanceColor
    (this.mesh.instanceColor as THREE.InstancedBufferAttribute).setUsage(
      opts.dynamic ? THREE.DynamicDrawUsage : THREE.StaticDrawUsage,
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = opts.renderOrder ?? 6;
    this.mesh.count = 0;
    this.mesh.visible = false;

    this.m = this.mesh.instanceMatrix.array as Float32Array;
    this.c = (this.mesh.instanceColor as THREE.InstancedBufferAttribute).array as Float32Array;
    // identity rotation for every instance; only scale + translation change
    for (let i = 0; i < capacity; i++) {
      const o = i * 16;
      this.m[o] = 1;
      this.m[o + 5] = 1;
      this.m[o + 10] = 1;
      this.m[o + 15] = 1;
    }
  }

  get count(): number {
    return this._count;
  }

  set count(n: number) {
    this._count = Math.min(n, this.capacity);
    this.mesh.count = this._count;
    this.mesh.visible = this._count > 0 && this.opacity > 0.003;
  }

  get opacity(): number {
    return this.material.uniforms.uOpacity.value as number;
  }

  set opacity(v: number) {
    this.material.uniforms.uOpacity.value = v;
    this.mesh.visible = v > 0.003 && this._count > 0;
  }

  set scale(v: number) {
    this.material.uniforms.uScale.value = v;
  }

  set(i: number, x: number, y: number, z: number, size: number, col: RGB, shape: number, alpha = 1, phase = 0, rate = 0): void {
    this.setPos(i, x, y, z);
    this.setSize(i, size);
    this.setColor(i, col[0], col[1], col[2]);
    const o = i * 4;
    this.misc[o] = shape;
    this.misc[o + 1] = phase;
    this.misc[o + 2] = alpha;
    this.misc[o + 3] = rate;
  }

  setPos(i: number, x: number, y: number, z: number): void {
    const o = i * 16;
    this.m[o + 12] = x;
    this.m[o + 13] = y;
    this.m[o + 14] = z;
  }

  setSize(i: number, size: number): void {
    const o = i * 16;
    this.m[o] = size;
    this.m[o + 5] = size;
    this.m[o + 10] = size;
  }

  setColor(i: number, r: number, g: number, b: number): void {
    const o = i * 3;
    this.c[o] = r;
    this.c[o + 1] = g;
    this.c[o + 2] = b;
  }

  setAlpha(i: number, a: number): void {
    this.misc[i * 4 + 2] = a;
  }

  setShape(i: number, shape: number): void {
    this.misc[i * 4] = shape;
  }

  commit(matrix = true, color = true, misc = true): void {
    if (matrix) this.mesh.instanceMatrix.needsUpdate = true;
    if (color && this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    if (misc) this.miscAttr.needsUpdate = true;
  }
}
