/**
 * Deep-space backdrop: obsidian sky with a faint baked Milky Way and an
 * instanced starfield. Both are laid out in real equatorial coordinates
 * (the 40 brightest stars sit at their true RA/Dec and the galactic band
 * follows the true galactic plane), so alerts plotted on the celestial
 * sphere land in the right part of the sky.
 */
import * as THREE from 'three';
import { DEG, raDecToVec3, rng } from '../util';
import { SpriteBatch, SHAPE } from './sprites';
import { shared, type RGB } from './shared';

const SKY_RADIUS = 5200;

// name-free bright star list: RA°, Dec°, V magnitude, B−V
const BRIGHT: ReadonlyArray<readonly [number, number, number, number]> = [
  [101.287, -16.716, -1.46, 0.0], [95.988, -52.696, -0.74, 0.15], [219.9, -60.83, -0.27, 0.71],
  [213.915, 19.182, -0.05, 1.23], [279.234, 38.784, 0.03, 0.0], [79.172, 45.998, 0.08, 0.8],
  [78.634, -8.202, 0.13, -0.03], [114.825, 5.225, 0.34, 0.42], [24.429, -57.237, 0.46, -0.16],
  [88.793, 7.407, 0.5, 1.85], [210.956, -60.373, 0.61, -0.23], [297.696, 8.868, 0.77, 0.22],
  [186.65, -63.099, 0.76, -0.24], [68.98, 16.509, 0.85, 1.54], [247.352, -26.432, 0.96, 1.83],
  [201.298, -11.161, 0.97, -0.23], [116.329, 28.026, 1.14, 1.0], [344.413, -29.622, 1.16, 0.09],
  [310.358, 45.28, 1.25, 0.09], [191.93, -59.689, 1.25, -0.23], [152.093, 11.967, 1.35, -0.11],
  [104.656, -28.972, 1.5, -0.21], [113.65, 31.888, 1.57, 0.03], [187.791, -57.113, 1.63, 1.59],
  [263.402, -37.104, 1.63, -0.22], [81.283, 6.35, 1.64, -0.21], [81.573, 28.608, 1.65, -0.13],
  [138.3, -69.717, 1.68, 0.0], [84.053, -1.202, 1.69, -0.18], [332.058, -46.961, 1.74, -0.13],
  [85.19, -1.943, 1.77, -0.21], [193.507, 55.96, 1.77, -0.02], [165.932, 61.751, 1.79, 1.07],
  [51.081, 49.861, 1.79, 0.48], [107.098, -26.393, 1.84, 0.68], [276.043, -34.385, 1.85, -0.03],
  [206.885, 49.313, 1.86, -0.19], [37.954, 89.264, 1.98, 0.6], [83.002, -0.299, 2.23, -0.22],
  [86.939, -9.67, 2.09, -0.18],
];

function starColor(bv: number): RGB {
  // blue-white → white → amber → orange-red
  const t = Math.max(0, Math.min(1, (bv + 0.3) / 2.0));
  if (t < 0.25) return [0.72 + t * 1.0, 0.82 + t * 0.6, 1.0];
  if (t < 0.6) {
    const k = (t - 0.25) / 0.35;
    return [0.97 + 0.03 * k, 0.97 - 0.12 * k, 1.0 - 0.32 * k];
  }
  const k = (t - 0.6) / 0.4;
  return [1.0, 0.85 - 0.2 * k, 0.68 - 0.26 * k];
}

// galactic frame in world coordinates
const NGP = raDecToVec3(192.85948, 27.12825, 1, new THREE.Vector3());
const GC = raDecToVec3(266.405, -28.936, 1, new THREE.Vector3());
const GY = new THREE.Vector3().crossVectors(NGP, GC).normalize();
const GX = new THREE.Vector3().crossVectors(GY, NGP).normalize();

function galacticDensity(d: THREE.Vector3): number {
  const b = Math.asin(Math.max(-1, Math.min(1, d.dot(NGP))));
  const l = Math.atan2(d.dot(GY), d.dot(GX));
  const sigma = (8 + 5 * Math.cos(l)) * DEG;
  const band = Math.exp(-(b * b) / (sigma * sigma)) * (0.55 + 0.45 * Math.cos(l));
  const bulge = Math.exp(-((l * l) / (0.36 * 0.36) + (b * b) / (0.2 * 0.2)));
  return Math.min(1, band * 0.75 + bulge * 0.9);
}

// ── tiny 3D value noise for the bake ────────────────────────────────────
function hash3(x: number, y: number, z: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function vnoise(x: number, y: number, z: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf);
  const l = (a: number, b: number, t: number) => a + (b - a) * t;
  return l(
    l(l(hash3(xi, yi, zi), hash3(xi + 1, yi, zi), u), l(hash3(xi, yi + 1, zi), hash3(xi + 1, yi + 1, zi), u), v),
    l(l(hash3(xi, yi, zi + 1), hash3(xi + 1, yi, zi + 1), u), l(hash3(xi, yi + 1, zi + 1), hash3(xi + 1, yi + 1, zi + 1), u), v),
    w,
  );
}

const fbm = (x: number, y: number, z: number): number =>
  vnoise(x, y, z) * 0.5 + vnoise(x * 2.1, y * 2.1, z * 2.1) * 0.3 + vnoise(x * 4.3, y * 4.3, z * 4.3) * 0.2;

function bakeMilkyWay(): THREE.DataTexture {
  const W = 512;
  const H = 256;
  const data = new Uint8Array(W * H * 4);
  const d = new THREE.Vector3();
  const rand = rng(77);
  for (let j = 0; j < H; j++) {
    const theta = (1 - (j + 0.5) / H) * Math.PI;
    const st = Math.sin(theta);
    const ct = Math.cos(theta);
    for (let i = 0; i < W; i++) {
      const phi = ((i + 0.5) / W) * Math.PI * 2;
      d.set(-Math.cos(phi) * st, ct, Math.sin(phi) * st);
      const dens = galacticDensity(d);
      let v = 0;
      let warm = 0;
      if (dens > 0.004) {
        const n = fbm(d.x * 5 + 11, d.y * 5 + 3, d.z * 5 + 7);
        const lanes = fbm(d.x * 13 + 2, d.y * 13 + 9, d.z * 13 + 5);
        const b = Math.asin(Math.max(-1, Math.min(1, d.dot(NGP))));
        const dust = 1 - 0.75 * Math.exp(-(b * b) / (0.05 * 0.05)) * Math.min(1, lanes * 1.8);
        v = dens * (0.35 + 0.95 * n) * dust;
        warm = Math.exp(-(Math.pow(Math.atan2(d.dot(GY), d.dot(GX)), 2) / 0.3 + (b * b) / 0.05));
      }
      // peak ≈ 0.16; dither kills 8-bit banding on OLED blacks
      const lum = Math.min(1, v) * 0.165;
      const o = (j * W + i) * 4;
      const dz = (rand() - 0.5) * 1.2;
      data[o] = Math.max(0, Math.min(255, lum * (0.62 + 0.4 * warm) * 255 + dz));
      data[o + 1] = Math.max(0, Math.min(255, lum * (0.68 + 0.18 * warm) * 255 + dz));
      data[o + 2] = Math.max(0, Math.min(255, lum * (0.96 - 0.22 * warm) * 255 + dz));
      data[o + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

export class Starfield {
  readonly group = new THREE.Group();
  readonly stars: SpriteBatch;
  private readonly sky: THREE.Mesh;
  private readonly skyMat: THREE.ShaderMaterial;
  private glow = 0;
  private glowTarget = 0;

  constructor() {
    // sky dome: base obsidian + baked galaxy + per-pixel dither
    this.skyMat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: null },
        uGlow: { value: 0 },
        uTime: shared.uTime,
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        uniform float uGlow;
        varying vec2 vUv;
        float hash(vec2 p) {
          vec3 p3 = fract(vec3(p.xyx) * 0.1031);
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.x + p3.y) * p3.z);
        }
        void main() {
          vec3 base = vec3(0.0078, 0.0157, 0.0353); // #020409
          vec3 mw = uGlow > 0.0 ? texture2D(uMap, vUv).rgb * uGlow : vec3(0.0);
          float d = (hash(gl_FragCoord.xy) - 0.5) / 255.0;
          gl_FragColor = vec4(base + mw + d, 1.0);
        }
      `,
      side: THREE.BackSide,
      depthTest: false,
      depthWrite: false,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(SKY_RADIUS, 48, 24), this.skyMat);
    this.sky.renderOrder = -20;
    this.sky.frustumCulled = false;
    this.group.add(this.sky);

    // instanced stars
    const N_RANDOM = 2500;
    const N_GALACTIC = 1700;
    const total = BRIGHT.length + N_RANDOM + N_GALACTIC;
    this.stars = new SpriteBatch(total, { pxMode: true, twinkle: 0.16, depthTest: true, renderOrder: -19 });
    const rand = rng(20261209);
    const v = new THREE.Vector3();
    let n = 0;

    for (const [ra, dec, mag, bv] of BRIGHT) {
      raDecToVec3(ra, dec, SKY_RADIUS * 0.96, v);
      const size = 6.6 - Math.max(-1.5, mag) * 1.25; // Sirius ≈ 8.4 px, mag 2 ≈ 4.1 px
      this.stars.set(n++, v.x, v.y, v.z, size, starColor(bv), SHAPE.DOT, 1, rand(), rand() * 1.8);
    }

    const place = (galactic: boolean) => {
      // uniform direction, optionally rejection-sampled toward the galactic plane
      for (let tries = 0; tries < 40; tries++) {
        const y = rand() * 2 - 1;
        const a = rand() * Math.PI * 2;
        const s = Math.sqrt(1 - y * y);
        v.set(Math.cos(a) * s, y, Math.sin(a) * s);
        if (!galactic || rand() < galacticDensity(v) * 1.15 + 0.02) break;
      }
    };

    for (let i = 0; i < N_RANDOM + N_GALACTIC; i++) {
      const galactic = i >= N_RANDOM;
      place(galactic);
      v.multiplyScalar(SKY_RADIUS * 0.96);
      // steep magnitude distribution: many faint, few bright
      const m = Math.pow(rand(), galactic ? 3.2 : 2.4);
      const size = galactic ? 1.25 + m * 1.6 : 1.45 + m * 3.0;
      const alpha = galactic ? 0.22 + m * 0.55 : 0.34 + m * 0.66;
      const bv = rand() < 0.16 ? 0.9 + rand() * 0.9 : -0.2 + rand() * 0.8;
      this.stars.set(n++, v.x, v.y, v.z, size, starColor(bv), SHAPE.DOT, alpha, rand(), rand() * 1.8);
    }
    this.stars.count = n;
    this.stars.commit();
    this.group.add(this.stars.mesh);

    // Bake the galaxy off the critical path so the first frame is instant.
    window.setTimeout(() => {
      this.skyMat.uniforms.uMap.value = bakeMilkyWay();
      this.glowTarget = 1;
    }, 600);
  }

  update(camera: THREE.Camera, dt: number, starOpacity: number): void {
    this.group.position.copy(camera.position);
    if (this.glow !== this.glowTarget) {
      this.glow = Math.min(this.glowTarget, this.glow + dt * 0.5);
      this.skyMat.uniforms.uGlow.value = this.glow;
    }
    this.stars.opacity = starOpacity;
  }
}
