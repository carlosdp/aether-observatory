/**
 * The Living Earth: day/night globe lit by the true subsolar direction,
 * drifting clouds, a physically-shaped Rayleigh limb halo, live OVATION
 * aurora shells, and the Moon.
 *
 * Frames:
 *   root  — Earth-centred inertial; uniformly scaled when the camera pulls
 *           out to the orrery so the Earth–Moon system stays legible.
 *   spin  — Earth-fixed (rotated by Greenwich sidereal time); everything
 *           pinned to geography (pulses, DSN dishes, home pin) lives here.
 */
import * as THREE from 'three';
import { EARTH_ORRERY_SCALE, MOON_ORRERY_DIST, type Ephemeris } from '../astro';
import type { AuroraGrid } from '../types';
import { clamp, damp, lerp } from '../util';
import { ADDITIVE, shared } from './shared';

const EARTH_VERT = /* glsl */ `
varying vec2 vUv;
varying vec3 vN;
varying vec3 vW;
void main() {
  vUv = uv;
  vN = normalize(mat3(modelMatrix) * normal);
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

const EARTH_FRAG = /* glsl */ `
uniform sampler2D uDay;
uniform sampler2D uNight;
uniform sampler2D uTopo;
uniform sampler2D uWater;
uniform sampler2D uClouds;
uniform vec3 uSunDir;
uniform float uCloudShift;
uniform float uTime;
uniform float uIon;
uniform float uFlash;
uniform float uReveal;
uniform float uGrbAmt;
uniform vec3 uGrbDir;
uniform vec3 uGrbCol;
varying vec2 vUv;
varying vec3 vN;
varying vec3 vW;

void main() {
  vec3 N = normalize(vN);
  vec3 V = normalize(cameraPosition - vW);
  vec3 L = uSunDir;

  // relief: finite-difference bump from the elevation map
  float h0 = texture2D(uTopo, vUv).r;
  float hx = texture2D(uTopo, vUv + vec2(0.0009, 0.0)).r;
  float hy = texture2D(uTopo, vUv + vec2(0.0, 0.0018)).r;
  vec3 E = normalize(vec3(N.z, 0.0, -N.x) + vec3(1e-5, 0.0, 0.0));
  vec3 Nn = cross(N, E);
  vec3 Nb = normalize(N - 8.0 * ((hx - h0) * E + (hy - h0) * Nn));

  float ndl = dot(N, L);
  float ndlB = mix(ndl, dot(Nb, L), 0.85);
  float dayMix = smoothstep(-0.11, 0.2, ndl);

  vec3 dayCol = texture2D(uDay, vUv).rgb;
  float water = texture2D(uWater, vUv).r;
  float cloud = texture2D(uClouds, vec2(vUv.x + uCloudShift, vUv.y)).a;

  float diff = pow(clamp(ndlB * 1.12 + 0.06, 0.0, 1.0), 0.82);
  vec3 lit = dayCol * (0.02 + diff * 1.2);
  lit = mix(lit, lit * vec3(0.8, 0.96, 1.2), water * 0.35);
  lit *= 1.0 - 0.3 * cloud;

  // ocean glint
  vec3 H = normalize(L + V);
  float spec = pow(max(dot(Nb, H), 0.0), 70.0) * 0.7 + pow(max(dot(N, H), 0.0), 9.0) * 0.1;
  lit += vec3(1.0, 0.92, 0.78) * spec * water * (1.0 - cloud * 0.85);

  // city lights
  // The night map carries moonlit blue terrain plus warm city lights: isolate the
  // lights by their warmth so ice sheets and deserts stay dark.
  vec3 nt = texture2D(uNight, vUv).rgb;
  float warm = max(nt.r - nt.b * 0.86, 0.0);
  vec3 lights = vec3(1.0, 0.72, 0.4) * pow(min(warm * 2.6, 1.5), 1.2) * 2.3;
  vec3 night = lights * (1.0 - cloud * 0.7) + nt * vec3(0.1, 0.2, 0.34) + dayCol * vec3(0.004, 0.008, 0.016);

  vec3 col = mix(night, lit, dayMix);

  // golden-amber twilight terminator
  float tw = smoothstep(-0.15, 0.0, ndl) * (1.0 - smoothstep(0.0, 0.19, ndl));
  float lum = dot(dayCol, vec3(0.3, 0.5, 0.2));
  col += vec3(1.0, 0.5, 0.17) * tw * (0.06 + 0.24 * lum + 0.16 * cloud);

  // in-scattered air light toward the limb
  float fres = pow(1.0 - max(dot(N, V), 0.0), 3.0);
  float sunSide = smoothstep(-0.2, 0.4, ndl);
  col += vec3(0.22, 0.5, 1.0) * fres * (0.06 + 0.8 * sunSide);
  col += vec3(1.0, 0.45, 0.16) * fres * tw * 0.3;

  // flare-driven ionospheric shimmer around the subsolar point
  if (uIon > 0.001) {
    float sub = pow(max(ndl, 0.0), 5.0);
    float sh = 0.55 + 0.45 * sin(vUv.x * 240.0 + uTime * 2.3 + sin(vUv.y * 130.0 - uTime * 1.1) * 2.5);
    col += vec3(1.0, 0.66, 0.22) * sub * sh * uIon * 0.34;
  }
  col += vec3(1.0, 0.72, 0.3) * uFlash * pow(max(ndl, 0.0), 1.5) * 0.4;

  // light of a gamma-ray burst falling on the facing hemisphere
  if (uGrbAmt > 0.001) {
    float g = max(dot(N, uGrbDir), 0.0);
    col += uGrbCol * pow(g, 1.4) * uGrbAmt * (0.2 + 0.5 * fres);
    // the arrival point itself: a tight luminous footprint inside a thin shock ring
    float spot = pow(g, 44.0);
    float halo = (1.0 - smoothstep(0.0, 0.014, abs(g - 0.95))) * (0.7 + 0.3 * sin(uTime * 2.6));
    col += mix(uGrbCol, vec3(1.0), 0.5) * (spot * 1.5 + halo * 0.45) * uGrbAmt;
  }

  gl_FragColor = vec4(col * uReveal, 1.0);
}
`;

const CLOUD_FRAG = /* glsl */ `
uniform sampler2D uClouds;
uniform vec3 uSunDir;
uniform float uCloudShift;
uniform float uReveal;
varying vec2 vUv;
varying vec3 vN;
varying vec3 vW;
void main() {
  float c = texture2D(uClouds, vec2(vUv.x + uCloudShift, vUv.y)).a;
  if (c < 0.01) discard;
  vec3 N = normalize(vN);
  float ndl = dot(N, uSunDir);
  float day = smoothstep(-0.12, 0.25, ndl);
  float tw = smoothstep(-0.15, 0.0, ndl) * (1.0 - smoothstep(0.0, 0.2, ndl));
  vec3 col = mix(vec3(0.035, 0.05, 0.085), vec3(1.0), day * (0.4 + 0.6 * clamp(ndl * 1.3 + 0.1, 0.0, 1.0)));
  col = mix(col, vec3(1.0, 0.6, 0.34), tw * 0.42);
  float alpha = c * mix(0.16, 0.92, day) * uReveal;
  gl_FragColor = vec4(col, alpha);
}
`;

const ATMO_VERT = /* glsl */ `
varying vec3 vLocal;
void main() {
  vLocal = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

// Analytic limb glow: density falls off exponentially with the view ray's
// closest-approach altitude, tinted blue in sunlight and amber at twilight.
const ATMO_FRAG = /* glsl */ `
uniform vec3 uCamLocal;
uniform vec3 uSunDir;
uniform float uStrength;
varying vec3 vLocal;
void main() {
  vec3 rd = normalize(vLocal - uCamLocal);
  float tc = -dot(uCamLocal, rd);
  vec3 pc = uCamLocal + rd * tc;
  float b = length(pc);
  float h = max(b - 1.0, 0.0);
  float dens = exp(-h / 0.03) * 0.8 + exp(-h / 0.0075) * 0.75;
  dens *= 1.0 - smoothstep(0.1, 0.17, h);
  vec3 pn = pc / max(b, 1e-4);
  float sun = dot(pn, uSunDir);
  float lit = smoothstep(-0.34, 0.2, sun);
  float twf = smoothstep(-0.36, -0.1, sun) * (1.0 - smoothstep(-0.1, 0.22, sun));
  vec3 col = mix(vec3(0.27, 0.56, 1.0), vec3(1.0, 0.52, 0.22), twf * 0.85);
  // forward-scatter boost when looking toward the sun across the limb
  float fwd = pow(max(dot(rd, uSunDir), 0.0), 6.0);
  float a = dens * (0.035 + 0.965 * lit) * (1.0 + 0.9 * fwd) * uStrength;
  gl_FragColor = vec4(col * a, a);
}
`;

const AURORA_FRAG = /* glsl */ `
uniform sampler2D uProb;
uniform vec3 uSunDir;
uniform float uTime;
uniform float uKp;
uniform float uLayer;
uniform float uOpacity;
varying vec2 vUv;
varying vec3 vN;
varying vec3 vW;
void main() {
  float p = texture2D(uProb, vUv).r;
  if (p < 0.012) discard;
  float lon = vUv.x * 6.2831853;
  float curtain = 0.5 + 0.5 * sin(lon * 58.0 + uTime * 0.7 + 3.0 * sin(vUv.y * 46.0 + uTime * 0.23 + uLayer * 2.0));
  float fine = 0.5 + 0.5 * sin(lon * 171.0 - uTime * 1.3 + uLayer * 4.0);
  float shimmer = 0.74 + 0.26 * sin(uTime * 1.9 + lon * 9.0 + uLayer * 3.0);
  // a soft body of light so a quiet oval still reads as a ring, with curtains rippling through it
  float e = pow(p, 0.62) * (0.5 + 0.5 * curtain * (0.6 + 0.4 * fine)) * shimmer;
  // emerald at the base → teal → violet at altitude
  vec3 col = uLayer < 0.5
    ? mix(vec3(0.2, 1.0, 0.56), vec3(0.16, 0.94, 0.86), uLayer * 2.0)
    : mix(vec3(0.16, 0.94, 0.86), vec3(0.66, 0.38, 1.0), uLayer * 2.0 - 1.0);
  col = mix(col, vec3(0.8, 1.0, 0.9), p * p * 0.18 * (1.0 - uLayer));
  float night = 1.0 - 0.5 * smoothstep(-0.1, 0.3, dot(normalize(vN), uSunDir));
  // quiet skies already glow; storms flare dramatically
  float kp = 0.92 + 0.2 * uKp + 0.016 * uKp * uKp;
  float pulse = 1.0 + 0.2 * sin(uTime * (0.5 + 0.12 * uKp)) * min(uKp / 4.0, 1.5);
  float a = e * night * kp * pulse * mix(0.6, 0.36, uLayer);
  // soft shoulder: a storm brightens and widens the curtains without bleaching them white
  a = a / (1.0 + 0.75 * a) * uOpacity;
  gl_FragColor = vec4(col * a, a);
}
`;

const MOON_FRAG = /* glsl */ `
uniform sampler2D uMap;
uniform vec3 uSunDir;
uniform float uReveal;
varying vec2 vUv;
varying vec3 vN;
varying vec3 vW;
void main() {
  vec3 N = normalize(vN);
  float ndl = dot(N, uSunDir);
  float lit = pow(clamp(ndl * 1.1 + 0.02, 0.0, 1.0), 0.75);
  vec3 tex = texture2D(uMap, vUv).rgb;
  // faint blue earthshine keeps a new Moon readable as a Moon rather than a hole in the stars
  vec3 col = tex * (vec3(0.05, 0.066, 0.092) + 1.25 * lit);
  gl_FragColor = vec4(col * uReveal, 1.0);
}
`;

function pixel(r: number, g: number, b: number, a = 255): THREE.DataTexture {
  const t = new THREE.DataTexture(new Uint8Array([r, g, b, a]), 1, 1, THREE.RGBAFormat);
  t.needsUpdate = true;
  return t;
}

const AURORA_W = 360;
const AURORA_H = 181;

export class EarthSystem {
  readonly root = new THREE.Group();
  readonly spin = new THREE.Group();
  readonly moon: THREE.Mesh;

  /** 0..1 strength of the flare-driven ionospheric shimmer. */
  ionTarget = 0;
  /** Transient amber flash used by the cascade replay for solar flares. */
  flash = 0;
  kp = 0;
  auroraVisibility = 1;

  private readonly earthMat: THREE.ShaderMaterial;
  private readonly cloudMat: THREE.ShaderMaterial;
  private readonly atmoMat: THREE.ShaderMaterial;
  private readonly moonMat: THREE.ShaderMaterial;
  private readonly auroraMats: THREE.ShaderMaterial[] = [];
  private readonly auroraMeshes: THREE.Mesh[] = [];
  private readonly auroraData = new Uint8Array(AURORA_W * AURORA_H);
  private readonly auroraTex: THREE.DataTexture;
  private hasAurora = false;
  private auroraFade = 0;
  private reveal = 0;
  private dayReady = false;
  private cloudShift = 0;
  private ion = 0;
  private readonly camLocal = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly xAxis = new THREE.Vector3(1, 0, 0);
  private readonly tmp = new THREE.Vector3();

  /** Direction + colour of the gamma-ray burst currently lighting the globe. */
  readonly grbDir = new THREE.Vector3(0, 1, 0);
  readonly grbCol = new THREE.Vector3(0.7, 0.55, 1.0);
  grbAmount = 0;

  constructor(renderer: THREE.WebGLRenderer, eph: Ephemeris) {
    const aniso = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    const loader = new THREE.TextureLoader();

    const load = (url: string, onReady: (t: THREE.Texture) => void, opts: { aniso?: boolean; repeat?: boolean } = {}) => {
      loader.load(
        url,
        (t) => {
          t.colorSpace = THREE.NoColorSpace;
          t.wrapS = opts.repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
          t.wrapT = THREE.ClampToEdgeWrapping;
          t.minFilter = THREE.LinearMipmapLinearFilter;
          t.magFilter = THREE.LinearFilter;
          t.anisotropy = opts.aniso ? aniso : 1;
          onReady(t);
        },
        undefined,
        () => console.warn(`[aether] texture unavailable: ${url}`),
      );
    };

    // ── globe ──
    this.earthMat = new THREE.ShaderMaterial({
      vertexShader: EARTH_VERT,
      fragmentShader: EARTH_FRAG,
      uniforms: {
        uDay: { value: pixel(14, 34, 66) },
        uNight: { value: pixel(0, 0, 0) },
        uTopo: { value: pixel(128, 128, 128) },
        uWater: { value: pixel(255, 255, 255) },
        uClouds: { value: pixel(0, 0, 0, 0) },
        uSunDir: { value: eph.sunDir },
        uCloudShift: { value: 0 },
        uTime: shared.uTime,
        uIon: { value: 0 },
        uFlash: { value: 0 },
        uReveal: { value: 0 },
        uGrbAmt: { value: 0 },
        uGrbDir: { value: this.grbDir },
        uGrbCol: { value: this.grbCol },
      },
    });
    const globe = new THREE.Mesh(new THREE.SphereGeometry(1, 128, 64), this.earthMat);
    globe.renderOrder = 0;
    this.spin.add(globe);

    // ── clouds ──
    this.cloudMat = new THREE.ShaderMaterial({
      vertexShader: EARTH_VERT,
      fragmentShader: CLOUD_FRAG,
      uniforms: {
        uClouds: this.earthMat.uniforms.uClouds,
        uSunDir: { value: eph.sunDir },
        uCloudShift: this.earthMat.uniforms.uCloudShift,
        uReveal: this.earthMat.uniforms.uReveal,
      },
      transparent: true,
      depthWrite: false,
    });
    const clouds = new THREE.Mesh(new THREE.SphereGeometry(1.007, 96, 48), this.cloudMat);
    clouds.renderOrder = 1;
    this.spin.add(clouds);

    load('/textures/earth_day.jpg', (t) => {
      this.earthMat.uniforms.uDay.value = t;
      this.dayReady = true;
    }, { aniso: true, repeat: true });
    load('/textures/earth_night.jpg', (t) => (this.earthMat.uniforms.uNight.value = t), { repeat: true });
    load('/textures/earth_topology.png', (t) => (this.earthMat.uniforms.uTopo.value = t), { repeat: true });
    load('/textures/earth_water.png', (t) => (this.earthMat.uniforms.uWater.value = t), { repeat: true });
    load('/textures/earth_clouds.png', (t) => (this.earthMat.uniforms.uClouds.value = t), { repeat: true });

    // ── atmosphere limb halo (inertial frame, back faces) ──
    this.atmoMat = new THREE.ShaderMaterial({
      vertexShader: ATMO_VERT,
      fragmentShader: ATMO_FRAG,
      uniforms: {
        uCamLocal: { value: this.camLocal },
        uSunDir: { value: eph.sunDir },
        uStrength: { value: 1 },
      },
      ...ADDITIVE,
      side: THREE.BackSide,
    });
    const atmo = new THREE.Mesh(new THREE.SphereGeometry(1.18, 64, 32), this.atmoMat);
    atmo.renderOrder = 2;
    this.root.add(atmo);

    // ── aurora: three nested emission shells driven by the OVATION grid ──
    this.auroraTex = new THREE.DataTexture(this.auroraData, AURORA_W, AURORA_H, THREE.RedFormat, THREE.UnsignedByteType);
    this.auroraTex.wrapS = THREE.RepeatWrapping;
    this.auroraTex.wrapT = THREE.ClampToEdgeWrapping;
    this.auroraTex.magFilter = THREE.LinearFilter;
    this.auroraTex.minFilter = THREE.LinearFilter;
    this.auroraTex.generateMipmaps = false;
    this.auroraTex.unpackAlignment = 1;
    this.auroraTex.needsUpdate = true;
    const shellGeo = new THREE.SphereGeometry(1, 96, 48);
    const radii = [1.014, 1.027, 1.044];
    radii.forEach((r, i) => {
      const mat = new THREE.ShaderMaterial({
        vertexShader: EARTH_VERT,
        fragmentShader: AURORA_FRAG,
        uniforms: {
          uProb: { value: this.auroraTex },
          uSunDir: { value: eph.sunDir },
          uTime: shared.uTime,
          uKp: { value: 0 },
          uLayer: { value: i / (radii.length - 1) },
          uOpacity: { value: 0 },
        },
        ...ADDITIVE,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(shellGeo, mat);
      mesh.scale.setScalar(r);
      mesh.renderOrder = 3;
      mesh.visible = false;
      this.auroraMats.push(mat);
      this.auroraMeshes.push(mesh);
      this.spin.add(mesh);
    });

    this.root.add(this.spin);

    // ── Moon ──
    this.moonMat = new THREE.ShaderMaterial({
      vertexShader: EARTH_VERT,
      fragmentShader: MOON_FRAG,
      uniforms: {
        uMap: { value: pixel(120, 120, 124) },
        uSunDir: { value: eph.sunDir },
        uReveal: { value: 1 },
      },
    });
    this.moon = new THREE.Mesh(new THREE.SphereGeometry(1, 40, 20), this.moonMat);
    load('/textures/moon.jpg', (t) => (this.moonMat.uniforms.uMap.value = t));
  }

  /** Rebuilds the aurora probability texture from NOAA OVATION points. */
  setAurora(grid: AuroraGrid | null): void {
    const d = this.auroraData;
    d.fill(0);
    let any = false;
    if (grid) {
      // On a quiet night OVATION peaks at only 10–30 %: stretch the map so the oval's
      // crest always reaches a readable brightness (Kp then scales the whole display).
      let peak = 0;
      for (const pt of grid.points) if (pt[2] > peak) peak = pt[2];
      const gain = clamp(62 / Math.max(peak, 1), 1.35, 4.5);
      for (const [lon, lat, prob] of grid.points) {
        const x = Math.round((((lon + 180) % 360) + 360) % 360) % AURORA_W;
        const y = clamp(Math.round(lat + 90), 0, AURORA_H - 1);
        const v = clamp(Math.round(prob * 2.55 * gain), 0, 255);
        const o = y * AURORA_W + x;
        if (v > d[o]) d[o] = v;
        any = any || v > 0;
      }
      if (any) boxBlur(d, AURORA_W, AURORA_H);
    }
    this.hasAurora = any;
    this.auroraTex.needsUpdate = true;
  }

  /** World-space Moon distance (scene units) for the current orrery mix. */
  moonDistance(eph: Ephemeris, orreryMix: number): number {
    return lerp(eph.moonDistEr, MOON_ORRERY_DIST * EARTH_ORRERY_SCALE, orreryMix);
  }

  update(eph: Ephemeris, camera: THREE.Camera, dt: number, orreryMix: number): void {
    const scale = lerp(1, EARTH_ORRERY_SCALE, orreryMix);
    this.root.scale.setScalar(scale);
    this.spin.rotation.y = eph.gmst;

    if (this.dayReady && this.reveal < 1) {
      this.reveal = Math.min(1, this.reveal + dt / 1.6);
      this.earthMat.uniforms.uReveal.value = this.reveal * this.reveal * (3 - 2 * this.reveal);
    }

    // clouds drift a full turn roughly every 55 minutes
    this.cloudShift = (this.cloudShift + dt * 0.0003) % 1;
    this.earthMat.uniforms.uCloudShift.value = this.cloudShift;

    this.ion = damp(this.ion, this.ionTarget, 1.2, dt);
    this.earthMat.uniforms.uIon.value = this.ion;
    this.earthMat.uniforms.uFlash.value = this.flash;
    this.earthMat.uniforms.uGrbAmt.value = this.grbAmount;

    this.camLocal.copy(camera.position).divideScalar(scale);
    // keep the halo readable as a soft blue bead when Earth is tiny in the orrery
    this.atmoMat.uniforms.uStrength.value = 1 + orreryMix * 0.6;

    this.auroraFade = damp(this.auroraFade, this.hasAurora ? this.auroraVisibility : 0, 1.5, dt);
    const show = this.auroraFade > 0.004;
    for (let i = 0; i < this.auroraMats.length; i++) {
      this.auroraMeshes[i].visible = show;
      this.auroraMats[i].uniforms.uOpacity.value = this.auroraFade;
      this.auroraMats[i].uniforms.uKp.value = this.kp;
    }

    // Moon: true direction; real distance near Earth, schematic in the orrery
    const dist = this.moonDistance(eph, orreryMix);
    this.moon.position.copy(eph.moonDir).multiplyScalar(dist);
    this.moon.scale.setScalar(lerp(0.2727, 0.2727 * EARTH_ORRERY_SCALE * 1.7, orreryMix));
    this.tmp.copy(eph.moonDir).multiplyScalar(-1);
    this.q.setFromUnitVectors(this.xAxis, this.tmp);
    this.moon.quaternion.copy(this.q);
  }
}

function boxBlur(d: Uint8Array, w: number, h: number): void {
  const src = d.slice();
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - 1);
    const y1 = Math.min(h - 1, y + 1);
    for (let x = 0; x < w; x++) {
      const x0 = (x + w - 1) % w;
      const x1 = (x + 1) % w;
      const s =
        src[y0 * w + x0] + src[y0 * w + x] + src[y0 * w + x1] +
        src[y * w + x0] + src[y * w + x] * 2 + src[y * w + x1] +
        src[y1 * w + x0] + src[y1 * w + x] + src[y1 * w + x1];
      d[y * w + x] = s / 10;
    }
  }
}
