/**
 * GlowLines — one draw call of screen-space-width luminous line segments.
 *
 * Every orbit track, telemetry beam, graticule ring, trajectory and
 * uncertainty fan in the universe is a batch of these: instanced quads
 * expanded in clip space to a constant pixel width (crisp at 1080p on a
 * Mali-class GPU, where native GL lines are 1px), with per-endpoint colour
 * and an along-path coordinate `u` that drives dashes, travelling pulses
 * and comet-style heads entirely in the fragment shader.
 */
import * as THREE from 'three';
import { ADDITIVE, shared, type RGB } from './shared';

const STRIDE = 16; // A(3) B(3) colA(4) colB(4) u(2)

const VERT = /* glsl */ `
attribute vec3 iA;
attribute vec3 iB;
attribute vec4 iCA;
attribute vec4 iCB;
attribute vec2 iU;
uniform vec2 uRes;
uniform float uWidth;
varying vec4 vCol;
varying float vU;
varying float vSide;

void main() {
  vec4 a = modelViewMatrix * vec4(iA, 1.0);
  vec4 b = modelViewMatrix * vec4(iB, 1.0);
  vec4 ca = iCA;
  vec4 cb = iCB;
  float ua = iU.x;
  float ub = iU.y;

  // Trim against the near plane so segments passing the camera stay stable.
  float nz = -0.5 * projectionMatrix[3][2] / projectionMatrix[2][2];
  if (a.z > nz && b.z > nz) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vCol = vec4(0.0);
    vU = 0.0;
    vSide = 0.0;
    return;
  }
  if (a.z > nz) {
    float t = (nz - a.z) / (b.z - a.z);
    a = mix(a, b, t);
    ca = mix(iCA, iCB, t);
    ua = mix(iU.x, iU.y, t);
  } else if (b.z > nz) {
    float t = (nz - b.z) / (a.z - b.z);
    b = mix(b, a, t);
    cb = mix(iCB, iCA, t);
    ub = mix(iU.y, iU.x, t);
  }

  vec4 pa = projectionMatrix * a;
  vec4 pb = projectionMatrix * b;
  vec2 dir = (pb.xy / pb.w - pa.xy / pa.w) * uRes;
  float len = length(dir);
  dir = len > 1e-4 ? dir / len : vec2(1.0, 0.0);
  vec2 nrm = vec2(-dir.y, dir.x);

  float end = position.x;
  vec4 p = mix(pa, pb, end);
  float w = uWidth * uRes.y / 1080.0;
  p.xy += nrm * position.y * w / uRes * p.w;
  gl_Position = p;

  vCol = mix(ca, cb, end);
  vU = mix(ua, ub, end);
  vSide = position.y;
}
`;

const FRAG = /* glsl */ `
uniform float uOpacity;
uniform float uTime;
uniform float uSoft;
uniform vec3 uDash;   // frequency, duty, speed
uniform vec4 uPulse;  // frequency, speed, floor, sharpness
uniform vec3 uHead;   // head position, trail length, floor
varying vec4 vCol;
varying float vU;
varying float vSide;

void main() {
  float a = vCol.a * uOpacity * (1.0 - smoothstep(uSoft, 1.0, abs(vSide)));
  if (uDash.x > 0.0) {
    a *= step(fract(vU * uDash.x - uTime * uDash.z), uDash.y);
  }
  if (uPulse.x > 0.0) {
    float p = 0.5 + 0.5 * sin(6.2831853 * (vU * uPulse.x - uTime * uPulse.y));
    a *= uPulse.z + (1.0 - uPulse.z) * pow(p, uPulse.w);
  }
  if (uHead.y > 0.0) {
    float d = fract(uHead.x - vU);
    float k = max(1.0 - d / uHead.y, 0.0);
    a *= uHead.z + (1.0 - uHead.z) * k * k;
  }
  if (a < 0.002) discard;
  gl_FragColor = vec4(vCol.rgb * a, a);
}
`;

export interface GlowLineOptions {
  /** Line width in pixels at 1080p. */
  width?: number;
  /** 0..1 — where the soft edge falloff starts across the line. */
  soft?: number;
  depthTest?: boolean;
  dynamic?: boolean;
  renderOrder?: number;
}

export class GlowLines {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;
  readonly capacity: number;
  count = 0;

  private readonly data: Float32Array;
  private readonly buffer: THREE.InstancedInterleavedBuffer;
  private readonly geometry: THREE.InstancedBufferGeometry;

  constructor(capacity: number, opts: GlowLineOptions = {}) {
    this.capacity = capacity;
    this.data = new Float32Array(capacity * STRIDE);

    const geo = new THREE.InstancedBufferGeometry();
    // Unit quad: x = 0/1 along the segment, y = ±1 across it.
    geo.setAttribute('position', new THREE.Float32BufferAttribute([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0], 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    this.buffer = new THREE.InstancedInterleavedBuffer(this.data, STRIDE, 1);
    this.buffer.setUsage(opts.dynamic ? THREE.DynamicDrawUsage : THREE.StaticDrawUsage);
    geo.setAttribute('iA', new THREE.InterleavedBufferAttribute(this.buffer, 3, 0));
    geo.setAttribute('iB', new THREE.InterleavedBufferAttribute(this.buffer, 3, 3));
    geo.setAttribute('iCA', new THREE.InterleavedBufferAttribute(this.buffer, 4, 6));
    geo.setAttribute('iCB', new THREE.InterleavedBufferAttribute(this.buffer, 4, 10));
    geo.setAttribute('iU', new THREE.InterleavedBufferAttribute(this.buffer, 2, 14));
    geo.instanceCount = 0;
    this.geometry = geo;

    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        uRes: shared.uRes,
        uTime: shared.uTime,
        uWidth: { value: opts.width ?? 1.6 },
        uSoft: { value: opts.soft ?? 0.35 },
        uOpacity: { value: 1 },
        uDash: { value: new THREE.Vector3(0, 0.5, 0) },
        uPulse: { value: new THREE.Vector4(0, 0, 0, 1) },
        uHead: { value: new THREE.Vector3(0, 0, 0) },
      },
      ...ADDITIVE,
      depthTest: opts.depthTest ?? true,
      side: THREE.DoubleSide,
    });

    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = opts.renderOrder ?? 5;
    this.mesh.visible = false;
  }

  get opacity(): number {
    return this.material.uniforms.uOpacity.value as number;
  }

  /** Sets layer opacity and hides the draw call entirely when invisible. */
  set opacity(v: number) {
    this.material.uniforms.uOpacity.value = v;
    this.mesh.visible = v > 0.003 && this.count > 0;
  }

  setDash(frequency: number, duty = 0.5, speed = 0): this {
    (this.material.uniforms.uDash.value as THREE.Vector3).set(frequency, duty, speed);
    return this;
  }

  setPulse(frequency: number, speed: number, floor = 0.3, sharpness = 4): this {
    (this.material.uniforms.uPulse.value as THREE.Vector4).set(frequency, speed, floor, sharpness);
    return this;
  }

  /** Comet head at `pos` (0..1 along u) with a fading trail behind it. */
  setHead(pos: number, trail: number, floor = 0.12): this {
    (this.material.uniforms.uHead.value as THREE.Vector3).set(pos, trail, floor);
    return this;
  }

  clear(): this {
    this.count = 0;
    return this;
  }

  /** Appends one segment. Returns false when the batch is full. */
  seg(
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    c: RGB, alphaA: number, alphaB: number,
    uA = 0, uB = 1,
    c2: RGB = c,
  ): boolean {
    if (this.count >= this.capacity) return false;
    const d = this.data;
    let o = this.count * STRIDE;
    d[o++] = ax; d[o++] = ay; d[o++] = az;
    d[o++] = bx; d[o++] = by; d[o++] = bz;
    d[o++] = c[0]; d[o++] = c[1]; d[o++] = c[2]; d[o++] = alphaA;
    d[o++] = c2[0]; d[o++] = c2[1]; d[o++] = c2[2]; d[o++] = alphaB;
    d[o++] = uA; d[o] = uB;
    this.count++;
    return true;
  }

  /**
   * Appends a polyline from a packed xyz array.
   * `alphaAt(t)` and `u` are evaluated along normalized arc index t ∈ [0, 1].
   */
  polyline(
    pts: ArrayLike<number>,
    n: number,
    c: RGB,
    alphaAt: (t: number) => number,
    opts: { closed?: boolean; u0?: number; u1?: number; c2?: RGB } = {},
  ): this {
    const closed = opts.closed ?? false;
    const u0 = opts.u0 ?? 0;
    const u1 = opts.u1 ?? 1;
    const c2 = opts.c2;
    const segs = closed ? n : n - 1;
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % n;
      const t0 = i / segs;
      const t1 = (i + 1) / segs;
      let ca: RGB = c;
      let cb: RGB = c;
      if (c2) {
        ca = [c[0] + (c2[0] - c[0]) * t0, c[1] + (c2[1] - c[1]) * t0, c[2] + (c2[2] - c[2]) * t0];
        cb = [c[0] + (c2[0] - c[0]) * t1, c[1] + (c2[1] - c[1]) * t1, c[2] + (c2[2] - c[2]) * t1];
      }
      if (
        !this.seg(
          pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2],
          pts[j * 3], pts[j * 3 + 1], pts[j * 3 + 2],
          ca, alphaAt(t0), alphaAt(t1),
          u0 + (u1 - u0) * t0, u0 + (u1 - u0) * t1,
          cb,
        )
      ) {
        break;
      }
    }
    return this;
  }

  /** Uploads the current contents. */
  commit(): this {
    this.geometry.instanceCount = this.count;
    this.buffer.needsUpdate = true;
    this.mesh.visible = this.opacity > 0.003 && this.count > 0;
    return this;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}
