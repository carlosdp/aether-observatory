/**
 * Home Location: a named pin on the globe inside two crisp ground rings, a
 * zenith axis rising from it, and the translucent dome of sky visible from
 * it. The dome's base lies in the local horizon plane, so any low-orbit
 * satellite inside it is genuinely above the viewer's horizon.
 */
import * as THREE from 'three';
import type { HomeLocation } from '../config';
import type { Label, LabelLayer } from '../hud/labels';
import { TAU, escapeHtml, facing, latLonToVec3, tangentFrame } from '../util';
import { GlowLines } from './glowlines';
import { ADDITIVE, PAL, shared } from './shared';
import { SpriteBatch, SHAPE } from './sprites';

/** Dome radius in Earth radii (~2300 km ≈ slant range to an ISS-altitude craft on the horizon). */
export const DOME_RADIUS = 0.36;
/** Height of the pin head above the surface, Earth radii. */
export const PIN_HEIGHT = 0.07;

const RING_SEGS = 40;

const DOME_VERT = /* glsl */ `
varying vec3 vL;
varying vec3 vN;
varying vec3 vW;
void main() {
  vL = normalize(position);
  vN = normalize(mat3(modelMatrix) * normal);
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

const DOME_FRAG = /* glsl */ `
uniform float uOpacity;
uniform float uTime;
varying vec3 vL;
varying vec3 vN;
varying vec3 vW;

float line(float v, float w) {
  return 1.0 - smoothstep(0.0, w, abs(v));
}

void main() {
  float el = asin(clamp(vL.y, -1.0, 1.0));
  if (el < -0.2) discard;
  float az = atan(vL.z, vL.x);
  vec3 V = normalize(cameraPosition - vW);
  float rim = pow(1.0 - abs(dot(normalize(vN), V)), 2.4);
  // 30° and 60° elevation rings, eight azimuth spokes, and a bright horizon
  float rings = line(el - 0.5236, 0.011) + line(el - 1.0472, 0.011);
  float spoke = line(fract(az / 0.7853982 + 0.5) - 0.5, 0.016) * smoothstep(1.45, 1.2, el);
  float horizon = line(el, 0.017) + line(el, 0.06) * 0.35;
  float sweep = 0.5 + 0.5 * sin(el * 9.0 - uTime * 0.8);
  float a = 0.02 + rim * 0.24 + (rings + spoke) * 0.13 + horizon * 0.62 + sweep * 0.012;
  a *= smoothstep(-0.2, -0.02, el) * uOpacity;
  vec3 col = mix(vec3(0.37, 0.9, 1.0), vec3(0.8, 0.97, 1.0), clamp(horizon, 0.0, 1.0));
  gl_FragColor = vec4(col * a, a);
}
`;

export class HomeMarker {
  /** Unit vector to the home location in the Earth-fixed frame. */
  readonly fixed = new THREE.Vector3();
  /** Same direction in the inertial (root) frame; refreshed each frame. */
  readonly inertial = new THREE.Vector3();

  private readonly pin = new SpriteBatch(2, { minPx: 6, maxPx: 34, renderOrder: 8 });
  /** Two ground rings + the zenith axis and its tick, in one draw call. */
  private readonly lines = new GlowLines(RING_SEGS * 2 + 6, { width: 2.1, soft: 0.18, renderOrder: 8 });
  private readonly domeMat: THREE.ShaderMaterial;
  private readonly dome: THREE.Mesh;
  private readonly yAxis = new THREE.Vector3(0, 1, 0);
  private readonly label: Label;
  private readonly world = new THREE.Vector3();

  constructor(parent: THREE.Object3D, readonly home: HomeLocation, private readonly layer: LabelLayer) {
    latLonToVec3(home.lat, home.lon, 1, this.fixed);
    const p = this.fixed;
    const head = 1 + PIN_HEIGHT;

    // sonar ping on the ground + a crisp pin head
    this.pin.set(0, p.x * 1.008, p.y * 1.008, p.z * 1.008, 0.05, PAL.cyan, SHAPE.RING, 1, 0.1, 0.6);
    this.pin.set(1, p.x * head, p.y * head, p.z * head, 0.015, PAL.white, SHAPE.DOT, 1);
    this.pin.count = 2;
    this.pin.commit();

    // concentric ground rings hugging the surface
    const east = new THREE.Vector3();
    const north = new THREE.Vector3();
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    tangentFrame(p, east, north);
    const ring = (radius: number, alpha: number): void => {
      for (let k = 0; k < RING_SEGS; k++) {
        const a0 = (TAU * k) / RING_SEGS;
        const a1 = (TAU * (k + 1)) / RING_SEGS;
        a.copy(p).addScaledVector(east, Math.cos(a0) * radius).addScaledVector(north, Math.sin(a0) * radius).normalize().multiplyScalar(1.005);
        b.copy(p).addScaledVector(east, Math.cos(a1) * radius).addScaledVector(north, Math.sin(a1) * radius).normalize().multiplyScalar(1.005);
        this.lines.seg(a.x, a.y, a.z, b.x, b.y, b.z, PAL.cyan, alpha, alpha, k / RING_SEGS, (k + 1) / RING_SEGS);
      }
    };
    ring(0.024, 1);
    ring(0.052, 0.55);

    // zenith axis: a bright pin stem, then a faint line up to the top of the sky dome, capped with a tick
    const top = 1 + DOME_RADIUS;
    this.lines.seg(p.x * 1.004, p.y * 1.004, p.z * 1.004, p.x * head, p.y * head, p.z * head, PAL.white, 1, 1, 0, 0.5, PAL.cyan);
    this.lines.seg(p.x * head, p.y * head, p.z * head, p.x * top, p.y * top, p.z * top, PAL.cyan, 0.42, 0.2, 0.5, 1);
    const tick = 0.016;
    a.copy(p).multiplyScalar(top);
    this.lines.seg(a.x - east.x * tick, a.y - east.y * tick, a.z - east.z * tick, a.x + east.x * tick, a.y + east.y * tick, a.z + east.z * tick, PAL.ice, 0.8, 0.8);
    this.lines.seg(a.x - north.x * tick, a.y - north.y * tick, a.z - north.z * tick, a.x + north.x * tick, a.y + north.y * tick, a.z + north.z * tick, PAL.ice, 0.8, 0.8);
    this.lines.commit();
    // a slow highlight circling the rings keeps the marker alive without flicker
    this.lines.setPulse(1, 0.16, 0.62, 2);

    this.domeMat = new THREE.ShaderMaterial({
      vertexShader: DOME_VERT,
      fragmentShader: DOME_FRAG,
      uniforms: { uOpacity: { value: 0 }, uTime: shared.uTime },
      ...ADDITIVE,
      side: THREE.DoubleSide,
    });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(DOME_RADIUS, 64, 24, 0, Math.PI * 2, 0, Math.PI * 0.57), this.domeMat);
    this.dome.position.copy(p);
    this.dome.quaternion.setFromUnitVectors(this.yAxis, p);
    this.dome.renderOrder = 5;
    this.dome.visible = false;

    parent.add(this.dome, this.lines.mesh, this.pin.mesh);

    this.label = layer.create('lbl--home', true);
    this.label.dx = 20;
    this.label.setHtml(`<i class="lbl-dot"></i><span class="lbl-v">${escapeHtml(home.city.toUpperCase())}</span>`);
  }

  update(gmst: number, pinOpacity: number, domeOpacity: number, camera: THREE.Camera, labelAlpha: number, earthScale: number): void {
    this.inertial.copy(this.fixed).applyAxisAngle(this.yAxis, gmst);
    this.pin.opacity = pinOpacity;
    this.lines.opacity = pinOpacity;
    this.domeMat.uniforms.uOpacity.value = domeOpacity;
    this.dome.visible = domeOpacity > 0.004;

    if (labelAlpha > 0.02) {
      this.world.copy(this.inertial).multiplyScalar((1 + PIN_HEIGHT * 0.45) * earthScale);
      if (facing(camera.position, this.world) > 1 / (camera.position.length() / earthScale)) {
        this.layer.place(this.label, this.world, camera, 86, labelAlpha);
      }
    }
  }
}
