import * as THREE from 'three';
import type { Pose } from '../director';
import type { LabelLayer } from '../hud/labels';
import { GlowLines } from '../scene/glowlines';
import { SHAPE, SpriteBatch } from '../scene/sprites';
import { clamp, facing, latLonToVec3, lerp, smoothstep } from '../util';
import { CarFleet } from './cars';
import { Circuit } from './circuit';
import { RaceHud } from './hud';
import { Entry, progress, races } from './timing';

const up = new THREE.Vector3(0, 1, 0);
const identity = new THREE.Quaternion();
const capacity = Math.max(...races.map((r) => r.grid.length));
const period = 44;

/** One globe approach, circuit survey, tracking shot and classification per race.
 * Keep the metre-scale circuit out of the astronomical depth range. */
export class RaceReplay {
  private index = 0;
  private time = 0;
  private offset = 0;
  private clock = 0;
  private clip = races[0].clips[0];
  private entries: Entry[] = [];
  private hero!: Entry;
  private readonly hud: RaceHud;
  private readonly site = new THREE.Vector3();
  private readonly origin = new THREE.Vector3();
  private readonly direction = new THREE.Vector3();
  private readonly rotation = new THREE.Quaternion();
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(38, 1, 0.5, 20000);
  private circuit?: Circuit;
  private fleet?: CarFleet;
  private flybyAngle = 0;
  private readonly car = new THREE.Object3D();
  private readonly target = new THREE.Vector3();
  private readonly markers = new SpriteBatch(capacity + 1, { pxMode: true, dynamic: true, depthTest: false });
  private readonly trails = new GlowLines(capacity * 8, { width: 7, dynamic: true, depthTest: false });
  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();
  private readonly buffer = new THREE.WebGLRenderTarget(1, 1, { colorSpace: THREE.SRGBColorSpace });
  private readonly overlay = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.MeshBasicMaterial({ map: this.buffer.texture, transparent: true, depthTest: false, depthWrite: false }),
  );
  private readonly ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  coverage = 0;

  constructor(
    root: HTMLElement,
    labels: LabelLayer,
    private readonly demo: boolean,
  ) {
    this.hud = new RaceHud(root, labels, capacity);
    // Use premultiplied alpha over the bright track so the field keeps
    // its team colours instead of blending to white.
    for (const layer of [this.markers, this.trails]) {
      layer.material.blendDst = layer.material.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
    }
    const sun = new THREE.DirectionalLight(0xfff6ea, 2.4);
    sun.position.set(1, 2, -1);
    this.scene.add(sun, new THREE.HemisphereLight(0xfff7f1, 0x665669, 1.7), this.markers.mesh, this.trails.mesh);
  }

  attach(): void {
    this.hud.attach();
  }

  get duration(): number {
    return races.length * (this.demo ? 16 : period);
  }

  get state() {
    return {
      session: races[this.index].session,
      start: this.clip.start,
      seconds: this.clock,
      phase: this.time < 7 ? 'globe' : this.time < 33 ? 'replay' : 'results',
      driver: this.hero.driver.code,
      lap: this.hero.lap,
      cars: this.entries.length,
    };
  }

  begin(): void {
    this.index = 0;
    this.load();
    this.origin.copy(this.site);
  }

  skip(): void {
    this.origin.copy(this.site);
    this.index = (this.index + 1) % races.length;
    this.load();
  }

  private load(): void {
    this.time = 0;
    this.clock = 0;
    const race = races[this.index];
    latLonToVec3(race.lat, race.lon, 1, this.site);
    this.clip = race.clips[Math.floor(Math.random() * race.clips.length)];
    this.offset = Math.random() * 5;
    this.entries = this.clip.cars.map((trace) => new Entry(race, trace));
    for (const entry of this.entries) entry.sample(0);
    this.hero = this.entries.find((e) => e.driver.number === this.clip.hero)!;

    this.hud.load(race, this.clip, this.entries, this.hero);
    if (this.circuit) {
      this.scene.remove(this.circuit);
      this.circuit.dispose();
      this.circuit = undefined;
    }
  }

  advance(dt: number): void {
    this.time += dt * (this.demo ? period / 16 : 1);
    if (this.time >= period) {
      const excess = this.time - period;
      this.skip();
      this.time = excess;
    }
  }

  pose(out: Pose, gmst: number): void {
    const t = this.time;
    const turn = smoothstep(0, 4.3, t);
    this.rotation.setFromUnitVectors(this.site, this.origin).slerp(identity, turn);
    out.dir.copy(this.site).applyQuaternion(this.rotation).applyAxisAngle(up, gmst);
    this.direction.copy(this.site).applyAxisAngle(up, gmst);
    const zoom = smoothstep(4.4, 8.2, t) * (1 - smoothstep(40.5, 44, t));
    out.target.set(0, 0, 0);
    out.dist = lerp(3.65, 1.4, zoom);
    out.fov = lerp(40, 13, zoom);
  }

  update(earthCamera: THREE.PerspectiveCamera, active: boolean, weight: number): void {
    if (!active && !this.coverage) return;
    const t = this.time;
    this.coverage = smoothstep(6.2, 8.3, t) * (1 - smoothstep(41, 43.2, t)) * (active ? 1 : weight);
    this.hud.show(active ? weight * (1 - smoothstep(41, 43.4, t)) : 0);
    if (!this.coverage) {
      if (active && t < 7 && facing(earthCamera.position, this.direction) > 0.08) this.hud.pin(this.direction, earthCamera);
      return;
    }
    if (!this.circuit) {
      this.circuit = new Circuit(races[this.index]);
      if (!this.fleet) {
        this.fleet = new CarFleet(capacity);
        this.scene.add(this.fleet);
      }
      this.fleet.load(this.entries);
      // Frame a three-quarter view at the midpoint. A fixed bearing lets the
      // cars turn through the shot without whipping the camera around bends.
      const mid = progress(this.hero.trace.path, (this.offset + 15) * 1000);
      const tangent = this.circuit.direction(mid, this.a);
      this.flybyAngle = Math.atan2(tangent.x, tangent.z) + 0.99;
      if (this.flybyAngle > Math.PI) this.flybyAngle -= 2 * Math.PI;
      this.scene.add(this.circuit);
      this.hud.map(this.circuit);
    }
    this.clock = this.offset + clamp(t - 7, 0, 35);
    for (const entry of this.entries) entry.sample(this.clock);
    const chase = smoothstep(12, 18, t) * (1 - smoothstep(27, 33, t));
    const results = smoothstep(31, 34, t);
    this.frameCamera(this.circuit, earthCamera.aspect, chase, results);
    this.hud.update(this.clock, this.coverage, results, chase, this.circuit);
    this.drawCars(this.circuit, chase, results);
  }

  private frameCamera(track: Circuit, aspect: number, chase: number, results: number): void {
    const cam = this.camera;
    const t = this.time;
    const az = lerp(0.14 * Math.sin(t * 0.16), this.flybyAngle + 0.094 * (t - 22), chase);
    const pass = smoothstep(17, 21.7, t) * (1 - smoothstep(23, 28, t));
    const el = lerp(1.04, 0.63 - 0.2 * pass, chase);
    const close = lerp(32, 19.5, pass);
    const width = lerp(0.72, 0.39, results);
    const wide = Math.max(track.size.x / (aspect * width), track.size.z * 1.49) * 1.56;
    const dist = wide * Math.pow(close / wide, chase) * (1 + 1.7 * (1 - this.coverage));
    // Move the target early on the way in so the camera never loses the car.
    const focus = (wide - Math.min(dist, wide)) / (wide - close);
    track.point(this.hero.distance, this.target).multiplyScalar(focus);
    this.target.y += 0.48 * chase;
    cam.position
      .set(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el))
      .multiplyScalar(dist)
      .add(this.target);
    // Offset the projection rather than moving the target sideways, so the
    // near side of a tilted circuit stays inside the frame beside the results.
    const pan = lerp(0.076, 0.22, results) * (1 - chase);
    // Omit thin geometry once the rail posts are subpixel.
    track.rails.visible = dist < 410;
    cam.near = dist * 0.025;
    cam.setViewOffset(aspect, 1, -aspect * pan, 0.063 * (1 - chase), aspect, 1);
    cam.lookAt(this.target);
    cam.updateMatrixWorld();
  }

  private drawCars(track: Circuit, chase: number, results: number): void {
    const overview = 1 - smoothstep(0.36, 0.82, chase);
    const fleet = this.fleet!;
    fleet.visible = overview < 1;
    if (fleet.visible) fleet.begin(this.camera);
    this.trails.clear();
    const car = this.car;
    const length = track.curve.getLength();
    const heroIndex = this.entries.indexOf(this.hero);
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      const d = e.distance;
      // OpenF1 reports longitudinal progress, not lateral placement. Separate
      // close pairs visually without shifting either car along the circuit.
      let offset = 0;
      for (let j = 0; j < this.entries.length; j++) {
        if (j === i) continue;
        const diff = d - this.entries[j].distance;
        const gap = Math.abs(diff - Math.round(diff)) * length;
        offset += (i < j ? -1 : 1) * 1.75 * (1 - smoothstep(7, 26, gap));
      }
      track.point(d, car.position);
      track.direction(d, this.a);
      car.position.addScaledVector(this.b.copy(this.a).cross(up), clamp(offset, -4, 4));
      car.lookAt(this.a.add(car.position));
      car.scale.setScalar(1 + 0.22 * chase);
      car.updateMatrix();
      if (fleet.visible) fleet.place(i, car.matrix);
      const { x, y, z } = car.position;
      const color = this.hud.colors[i];
      this.markers.set(i, x, y + 1, z, 22, color, SHAPE.DOT, 0.92);
      if (i === heroIndex) this.markers.set(this.entries.length, x, y + 1, z, 26, [1, 1, 1], SHAPE.RING);
      if (overview > 0) {
        this.a.copy(car.position);
        for (let j = 1; j <= 8; j++) {
          track.point(d - j * 0.0016, this.b);
          this.trails.seg(this.a.x, this.a.y, this.a.z, this.b.x, this.b.y, this.b.z, color, (9 - j) / 8, (8 - j) / 8);
          this.a.copy(this.b);
        }
      }
      this.hud.label(i, car, this.camera, (1 - results) * this.coverage);
    }
    if (fleet.visible) fleet.commit();
    this.markers.count = this.entries.length + 1;
    this.markers.opacity = this.trails.opacity = overview * (1 - results * 0.55);
    this.markers.commit();
    this.trails.commit();
  }

  /** Only allocate an intermediate colour buffer while dissolving between scales. */
  render(renderer: THREE.WebGLRenderer): void {
    if (this.coverage > 0) this.hud.connectTags();
    if (this.coverage === 0 || this.coverage === 1) {
      if (this.buffer.width > 1) this.buffer.setSize(1, 1);
      if (this.coverage === 1) renderer.render(this.scene, this.camera);
      return;
    }
    const { width, height } = renderer.domElement;
    this.buffer.setSize(width, height);
    renderer.setRenderTarget(this.buffer);
    renderer.render(this.scene, this.camera);
    renderer.setRenderTarget(null);
    this.overlay.material.opacity = this.coverage;
    renderer.autoClear = false;
    renderer.render(this.overlay, this.ortho);
    renderer.autoClear = true;
  }
}
