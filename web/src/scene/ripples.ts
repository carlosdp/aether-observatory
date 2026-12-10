/**
 * RippleBatch — instanced concentric pulse rings draped on a sphere.
 *
 * Used for seismic ripples on the globe, gravitational-wave ripples on the
 * celestial sphere and the one-shot flashes of the 24h cascade replay.
 * Each instance is a small grid patch whose vertices are re-projected onto
 * the sphere, so large ripples hug the curvature instead of floating on a
 * tangent plane.
 */
import * as THREE from 'three';
import { ADDITIVE, shared, type RGB } from './shared';

const VERT = /* glsl */ `
attribute vec4 iMisc; // phase | eventT, speed, alpha, rings
uniform float uRadius;
varying vec2 vP;
varying vec3 vColor;
varying vec4 vMisc;

void main() {
  vec4 local = instanceMatrix * vec4(position.xy, 0.0, 1.0);
  local.xyz = normalize(local.xyz) * uRadius;
  gl_Position = projectionMatrix * modelViewMatrix * local;
  vP = position.xy;
  vColor = instanceColor;
  vMisc = iMisc;
}
`;

const FRAG = /* glsl */ `
uniform float uOpacity;
uniform float uTime;
uniform float uMode;     // 0 = looping, 1 = one-shot replay
uniform float uReplayT;  // 0..1 position of the replay head
uniform float uSweep;    // replay duration in seconds
uniform vec3 uLook;      // looping mode: ring gain, ring width, core gain
varying vec2 vP;
varying vec3 vColor;
varying vec4 vMisc;

float ring(float r, float t, float w) {
  return (1.0 - smoothstep(w * 0.4, w, abs(r - t))) * (1.0 - t) * (1.0 - t);
}

void main() {
  float r = length(vP);
  if (r > 1.0) discard;
  float a = 0.0;
  float core = 1.0 - smoothstep(0.03, 0.11, r);
  if (uMode < 0.5) {
    float t = fract(uTime * vMisc.y + vMisc.x);
    a = ring(r, t, uLook.y);
    if (vMisc.w > 1.5) a += ring(r, fract(t + 0.5), uLook.y);
    if (vMisc.w > 2.5) a += ring(r, fract(t + 0.25), uLook.y * 0.72) * 0.6;
    a = a * 0.95 * uLook.x + core * uLook.z;
  } else {
    float dt = (uReplayT - vMisc.x) * uSweep;
    if (dt < 0.0) discard;
    float t = clamp(dt / 2.2, 0.0, 1.0);
    float flash = exp(-dt * 2.6);
    a = ring(r, t, 0.09) * 1.5 + ring(r, clamp(t * 1.7, 0.0, 1.0), 0.06) * 0.8;
    a += core * (0.45 + 1.6 * flash);
    a += (1.0 - smoothstep(0.0, 0.55, r)) * flash * 0.5;
  }
  a *= vMisc.z * uOpacity;
  if (a < 0.003) discard;
  vec3 col = mix(vColor, vec3(1.0), core * 0.55);
  gl_FragColor = vec4(col * a, a);
}
`;

const _m = new THREE.Matrix4();
const _x = new THREE.Vector3();
const _y = new THREE.Vector3();
const _z = new THREE.Vector3();

export class RippleBatch {
  readonly mesh: THREE.InstancedMesh;
  readonly material: THREE.ShaderMaterial;
  readonly capacity: number;
  private readonly misc: Float32Array;
  private readonly miscAttr: THREE.InstancedBufferAttribute;
  private readonly col = new THREE.Color();
  private _count = 0;

  constructor(
    capacity: number,
    sphereRadius: number,
    opts: {
      depthTest?: boolean;
      renderOrder?: number;
      side?: THREE.Side;
      /** Looping-mode look: ring brightness, ring width (fraction of the ripple radius), centre glow. */
      ringGain?: number;
      ringWidth?: number;
      coreGain?: number;
    } = {},
  ) {
    this.capacity = capacity;
    const geo = new THREE.PlaneGeometry(2, 2, 6, 6);
    this.misc = new Float32Array(capacity * 4);
    this.miscAttr = new THREE.InstancedBufferAttribute(this.misc, 4);
    geo.setAttribute('iMisc', this.miscAttr);

    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        uTime: shared.uTime,
        uOpacity: { value: 1 },
        uRadius: { value: sphereRadius },
        uMode: { value: 0 },
        uReplayT: { value: 0 },
        uSweep: { value: 16 },
        uLook: { value: new THREE.Vector3(opts.ringGain ?? 1, opts.ringWidth ?? 0.07, opts.coreGain ?? 0.9) },
      },
      ...ADDITIVE,
      depthTest: opts.depthTest ?? true,
      side: opts.side ?? THREE.DoubleSide,
    });

    this.mesh = new THREE.InstancedMesh(geo, this.material, capacity);
    this.mesh.setColorAt(0, this.col.setRGB(1, 1, 1));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = opts.renderOrder ?? 4;
    this.mesh.count = 0;
    this.mesh.visible = false;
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

  /** One-shot replay mode: each ripple fires when the head passes its `phase` (0..1). */
  setReplay(on: boolean, t = 0, sweepSeconds = 16): void {
    this.material.uniforms.uMode.value = on ? 1 : 0;
    this.material.uniforms.uReplayT.value = t;
    this.material.uniforms.uSweep.value = sweepSeconds;
  }

  /**
   * Places ripple `i` centred on unit direction `dir`.
   * `size` is the ripple radius in the same units as the sphere radius.
   */
  set(i: number, dir: THREE.Vector3, size: number, col: RGB, alpha: number, phase: number, speed = 0.35, rings = 2): void {
    const r = this.material.uniforms.uRadius.value as number;
    _z.copy(dir).normalize();
    _x.set(_z.z, 0, -_z.x);
    if (_x.lengthSq() < 1e-8) _x.set(1, 0, 0);
    _x.normalize();
    _y.crossVectors(_z, _x);
    _m.makeBasis(_x, _y, _z);
    _m.scale(_x.set(size, size, 1));
    _m.setPosition(_z.x * r, _z.y * r, _z.z * r);
    this.mesh.setMatrixAt(i, _m);
    this.mesh.setColorAt(i, this.col.setRGB(col[0], col[1], col[2]));
    const o = i * 4;
    this.misc[o] = phase;
    this.misc[o + 1] = speed;
    this.misc[o + 2] = alpha;
    this.misc[o + 3] = rings;
  }

  commit(): void {
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.miscAttr.needsUpdate = true;
  }
}
