import * as THREE from 'three';
import { SpriteBatch, SHAPE } from '../scene/sprites';
import { rng } from '../util';
import type { Race } from './timing';

// Night-time survey model. Local units are metres. Frame the long axis along
// the TV, leaving room for the timing tower on the left of the circuit.
const up = new THREE.Vector3(0, 1, 0);
const steps = 1600;
const wrap = (u: number) => u - Math.floor(u);

function layout(race: Race): THREE.Vector3[] {
  const points = race.track.map(([x, y, z]) => new THREE.Vector3(x, z, -y).multiplyScalar(0.1));
  let angle = 0;
  let best = Infinity;
  for (let i = 0; i < 36; i++) {
    const a = (Math.PI * i) / 36;
    const size = new THREE.Box3()
      .setFromPoints(points.map((p) => p.clone().applyAxisAngle(up, a)))
      .getSize(new THREE.Vector3());
    const cost = Math.max(size.x / 1.65, size.z * 0.78);
    if (cost < best) {
      best = cost;
      angle = a;
    }
  }
  for (const p of points) p.applyAxisAngle(up, angle);
  const bounds = new THREE.Box3().setFromPoints(points);
  const center = bounds.getCenter(new THREE.Vector3());
  center.y = bounds.min.y - 3;
  return points.map((p) => p.sub(center));
}

const vertexShader = /* glsl */ `
  varying vec2 v;
  void main() {
    v = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
  }
`;
const asphalt = /* glsl */ `
  varying vec2 v;
  void main() {
    float x = abs(v.x);
    float lod = smoothstep(0.3, 2.8, fwidth(v.x));
    vec3 red = vec3(.92,.035,.028);
    vec3 white = vec3(.97,.965,.96);
    // Rubber laid down along the racing line, fine aggregate and soft pools
    // of light. Filter out the close detail on the way up to the map.
    vec2 cell = floor(v*42.);
    vec3 h = fract(cell.xyx * vec3(.1031,.103,.0973));
    h += dot(h, h.yzx + 33.33);
    float grain = fract((h.x+h.y)*h.z) - .5;
    float light = .5+.5*cos(v.y*.14);
    float rubber = 1.-smoothstep(.12,.64,abs(x-1.12));
    float seam = 1.-smoothstep(.005,.035,abs(x-3.6));
    vec3 road = vec3(.24,.241,.265) + .062*light*light - .04*rubber - .034*seam;
    road += .011*sin(11.*x)+.007*cos(x*35.)+.005*cos(x*152.);
    if (v.y < 2. && x < 6.45) road = vec3(.1 + .85*mod(floor(v.x*2.)+floor(v.y*2.),2.));
    if (x > 6.45 && x < 6.68) road = white;
    if (x > 6.94) {
      float rib = fract(v.y/5.);
      road = mix(red,white,step(.5,rib)) * (.9+.1*light);
      road *= .73 + .27*smoothstep(.0,.05,fract(rib*2.));
    }
    if (x > 8.4) road = vec3(.115,.117,.14)+.068*step(.52,fract((v.y+1.6*x)/4.));
    if (x > 10.6) {
      // Ribbed safety barrier with panel seams and a bright top rail.
      float panel = fract(v.y / 5.);
      road = mix(red,white,step(.8,fract(v.y/25.))) * (.84+.16*light);
      road *= .68 + .32 * smoothstep(0.,.012,panel);
      if (x > 11.02) road = vec3(.74,.74,.77);
    }
    if (x > 11.49) road = vec3(.115,.11,.135);
    road += .057*grain*step(x,10.6)*(1.-smoothstep(.028,.13,fwidth(v.x)));
    vec3 overview = mix(white,red,smoothstep(3.6,7.,x));
    road = mix(road,overview,lod);
    gl_FragColor = vec4(road, 1.);
  }
`;
const ground = /* glsl */ `
  varying vec2 v;
  float grid(vec2 p) {
    vec2 g = abs(fract(p-.5)-.5)/max(fwidth(p), vec2(.0001));
    return 1.-min(min(g.x, g.y), 1.);
  }
  void main() {
    vec2 p = (v-.5)*20000.;
    float r = length(p);
    float d = length(fwidth(p));
    vec3 col = vec3(.033,.03,.044) + vec3(.064,.059,.068)*exp(-r*.001);
    col += vec3(.106,.099,.115)*(grid(p/100.)*.7 + grid(p/20.)*.42*(1.-smoothstep(2.,9.,d)));
    col += vec3(.21,.038,.035)*(1.-smoothstep(.0,1.5,abs(mod(r+200.,400.)-200.)/d));
    gl_FragColor = vec4(col * (1.-smoothstep(1400.,4600.,r)), 1.);
  }
`;

export class Circuit extends THREE.Group {
  readonly curve: THREE.CatmullRomCurve3;
  readonly size: THREE.Vector3;
  readonly rails = new THREE.Group();
  private readonly tangent = new THREE.Vector3();

  constructor(race: Race) {
    super();
    const points = layout(race);
    this.size = new THREE.Box3().setFromPoints(points).getSize(new THREE.Vector3());
    this.curve = new THREE.CatmullRomCurve3(points, true);
    this.curve.arcLengthDivisions = steps;
    const plane = new THREE.Mesh(
      new THREE.PlaneGeometry(20000, 20000),
      new THREE.ShaderMaterial({ vertexShader, fragmentShader: ground }),
    );
    plane.rotation.x = -Math.PI / 2;
    this.add(plane);
    this.road();
    this.surroundings(race.session);
  }

  point(t: number, out: THREE.Vector3): THREE.Vector3 {
    return this.curve.getPointAt(wrap(t), out);
  }

  direction(t: number, out: THREE.Vector3): THREE.Vector3 {
    this.point(t - 0.0008, this.tangent);
    return this.point(t + 0.0008, out)
      .sub(this.tangent)
      .normalize();
  }

  private road(): void {
    const vertices: number[] = [],
      uv: number[] = [],
      indices: number[] = [];
    const side = new THREE.Vector3();
    const p = new THREE.Vector3();
    const length = this.curve.getLength();
    // Raised ribbon with illuminated rails and vertical retaining walls.
    const profile = [
      [-11.5, -28],
      [-11.5, 0.85],
      [-11, 0.85],
      [-11, 0],
      [11, 0],
      [11, 0.85],
      [11.5, 0.85],
      [11.5, -28],
    ];
    const n = profile.length;
    for (let i = 0; i <= steps; i++) {
      this.point(i / steps, p);
      this.direction(i / steps, side)
        .cross(up)
        .normalize();
      for (let j = 0; j < n; j++) {
        const [width, height] = profile[j];
        vertices.push(p.x + side.x * width, p.y + height, p.z + side.z * width);
        uv.push(width, (i * length) / steps);
        const k = i * n + j;
        if (i && j) indices.push(k - n - 1, k - n, k, k - n - 1, k, k - 1);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(indices);
    this.add(
      new THREE.Mesh(
        geo,
        new THREE.ShaderMaterial({
          vertexShader,
          fragmentShader: asphalt,
          side: THREE.DoubleSide,
        }),
      ),
    );
  }

  private surroundings(seed: number): void {
    const random = rng(seed);
    const boxes = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshLambertMaterial(), 3000);
    const lights = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 3000);
    boxes.count = lights.count = 0;
    const block = new THREE.Object3D();
    const color = new THREE.Color();
    function place(mesh: THREE.InstancedMesh, p: THREE.Vector3, w: number, h: number, l: number, hex: number, angle = 0) {
      block.position.copy(p);
      block.position.y += h / 2;
      block.scale.set(w, h, l);
      block.rotation.y = angle;
      block.updateMatrix();
      mesh.setMatrixAt(mesh.count, block.matrix);
      mesh.setColorAt(mesh.count++, color.setHex(hex));
    }
    const samples = this.curve.getSpacedPoints(400);
    // Low double rails and posts on the outside of both barriers.
    const railCount = Math.ceil(this.curve.getLength() / 8);
    const rails = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshLambertMaterial(), 6 * railCount);
    rails.count = 0;
    const last = new THREE.Vector3(),
      next = new THREE.Vector3(),
      midpoint = new THREE.Vector3();
    const axis = new THREE.Vector3();
    for (const sign of [-1, 1]) {
      for (let j = 0; j <= railCount; j++) {
        this.direction(j / railCount, axis)
          .cross(up)
          .normalize();
        this.point(j / railCount, next).addScaledVector(axis, 11.41 * sign);
        next.y += 0.84;
        if (j) {
          const angle = Math.atan2(next.x - last.x, next.z - last.z);
          place(rails, next, 0.115, 1.07, 0.115, 0x696970, angle);
          midpoint.lerpVectors(last, next, 0.5);
          for (let k = 0; k < 2; k++) {
            midpoint.y += 0.48;
            place(rails, midpoint, 0.08, 0.072, next.distanceTo(last) + 0.08, 0x898990, angle);
          }
        }
        last.copy(next);
      }
    }
    this.rails.add(rails);
    this.add(this.rails);
    const lamps = new SpriteBatch(240, { maxPx: 55, minPx: 2 });
    const side = new THREE.Vector3();
    for (let i = 0; i < 120; i++) {
      const center = this.point(i / 120, new THREE.Vector3());
      this.direction(i / 120, side);
      const angle = Math.atan2(side.x, side.z);
      side.cross(up).normalize();
      for (const sign of [-1, 1]) {
        const p = center.clone().addScaledVector(side, sign * 12.5);
        const height = p.y + 6;
        p.y = 0;
        place(boxes, p, 0.26, height, 0.26, 0x646468);
        p.y = height;
        place(lights, p, 1.6, 0.38, 0.6, 0xfff9f1, angle);
        lamps.set(i * 2 + (sign + 1) / 2, p.x, p.y + 0.45, p.z, 3.2, [1, 0.96, 0.92], SHAPE.STARBURST, 0.65);
        if (i < 5 && sign === 1) {
          p.addScaledVector(side, 15);
          p.y -= 7;
          place(boxes, p, 20, 10, 42, 0x38383d, angle);
          for (let j = 0; j < 3; j++) {
            p.y += 3;
            place(lights, p, 20.3, 0.4, 42, j === 2 ? 0xe10600 : 0xffeee3, angle);
          }
        }
      }
    }
    // Stylised city blocks, kept low and clear of the measured circuit.
    for (let i = 0; i < 1750; i++) {
      const p = new THREE.Vector3(Math.round((random() - 0.5) * 68) * 52, 0, Math.round((random() - 0.5) * 50) * 52);
      if (samples.some((q) => (p.x - q.x) ** 2 + (p.z - q.z) ** 2 < 58 ** 2)) continue;
      const h = 2 + Math.pow(random(), 4) * 34;
      const w = 10 + 28 * random();
      const l = 12 + 26 * random();
      place(boxes, p, w, h, l, random() > 0.5 ? 0x24242b : 0x33333c);
      if (random() > 0.42) {
        p.y = h;
        place(lights, p, w, 0.55, 1.1, random() > 0.86 ? 0xf72a21 : 0x93949e);
      }
    }
    lamps.count = 240;
    lamps.commit();
    this.add(boxes, lights, lamps.mesh);
  }

  override dispose(): void {
    super.dispose();
    this.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        obj.material.dispose();
        if (obj instanceof THREE.InstancedMesh) obj.dispose();
      }
    });
  }
}
