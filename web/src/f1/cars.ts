import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Entry } from './timing';

type Point = [number, number, number];
// Longitudinal station, half-width, floor, crown, lateral centre. Nose is +Z.
type Section = [number, number, number, number, number?];
const carbon = 0x15151b,
  rubber = 0x1e1e22,
  metal = 0x797e88,
  black = 0x050509;
const paint = -1,
  accent = -2,
  tyre = -3,
  number = -4,
  code = -5;
const vec = (p: Point) => new THREE.Vector3(...p);

/** Cross sections give the nose, undercuts and engine cover independent profiles. */
function shell(rows: Section[]): THREE.BufferGeometry {
  const xyz: number[] = [],
    faces: number[] = [];
  const sides = 16;
  const curve = (x: number) => Math.sign(x) * Math.pow(Math.abs(x), 0.6);
  for (const [z, w, bottom, top, x = 0] of rows) {
    for (let i = 0; i < sides; i++) {
      const a = (2 * Math.PI * i) / sides;
      xyz.push(x + w * curve(Math.cos(a)), bottom + (top - bottom) * (0.5 + 0.5 * curve(Math.sin(a))), z);
    }
  }
  for (let j = 1; j < rows.length; j++) {
    for (let i = 0; i < sides; i++) {
      const a = (j - 1) * sides + i;
      const b = (j - 1) * sides + ((i + 1) % sides);
      faces.push(a, b, a + sides, b, b + sides, a + sides);
    }
  }
  const end = (rows.length - 1) * sides;
  for (let i = 1; i < sides - 1; i++) faces.push(0, i + 1, i, end, end + i, end + i + 1);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
  g.setIndex(faces);
  g.computeVertexNormals();
  return g;
}

/** All surfaces share a mesh. Positive colours are fixed, negative IDs select
 * livery, tyre compound or a decal from the instance's row of the atlas. */
export function chassis(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  function add(g: THREE.BufferGeometry, color: number, gloss = 0.45) {
    const count = g.attributes.position.count;
    const finish = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      finish[i * 3] = color;
      finish[i * 3 + 1] = gloss;
      finish[i * 3 + 2] = THREE.MathUtils.clamp(0.64 + g.attributes.position.getY(i) * 0.8, 0.65, 1);
    }
    g.setAttribute('finish', new THREE.BufferAttribute(finish, 3));
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
    parts.push(g);
  }
  function box(p: Point, dims: Point, color: number, pitch = 0) {
    add(new THREE.BoxGeometry(...dims).rotateX(pitch).translate(...p), color);
  }
  function rod(a: Point, b: Point, radius: number, color = carbon) {
    const axis = vec(b).sub(vec(a));
    const tube = new THREE.CylinderGeometry(radius, radius, axis.length(), 6);
    tube.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis.normalize()));
    add(tube.translate(...vec(a).lerp(vec(b), 0.5).toArray()), color);
  }
  function pipe(path: Point[], radius: number, color: number) {
    add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(path.map(vec)), path.length * 3, radius, 6), color);
  }
  function oval(p: Point, scale: Point, color: number, gloss = 0.55) {
    add(new THREE.SphereGeometry(1, 16, 10).scale(...scale).translate(...p), color, gloss);
  }

  // Carbon floor and raised survival cell tapering to a narrow nose.
  add(
    shell([
      [-2.02, 0.46, 0.11, 0.25],
      [-1.48, 0.47, 0.055, 0.14],
      [-1.18, 0.76, 0.055, 0.105],
      [0.6, 0.77, 0.055, 0.105],
      [0.93, 0.58, 0.09, 0.15],
    ]),
    carbon,
  );
  add(
    shell([
      [-1.95, 0.14, 0.15, 0.37],
      [-1.12, 0.28, 0.1, 0.48],
      [-0.42, 0.36, 0.1, 0.62],
      [0.1, 0.37, 0.12, 0.65],
      [0.65, 0.33, 0.15, 0.61],
      [0.95, 0.28, 0.23, 0.59],
      [1.62, 0.16, 0.29, 0.49],
      [2.16, 0.115, 0.2, 0.34],
      [2.54, 0.09, 0.12, 0.225],
      [2.59, 0.055, 0.13, 0.2],
    ]),
    paint,
    0.95,
  );
  add(
    shell([
      [1.98, 0.124, 0.25, 0.4],
      [2.12, 0.12, 0.23, 0.367],
      [2.14, 0.12, 0.225, 0.36],
    ]),
    accent,
  );
  add(
    new THREE.PlaneGeometry(0.38, 0.54)
      .rotateX(-Math.PI / 2)
      .rotateX(0.15)
      .translate(0, 0.553, 1.26),
    number,
  );

  // High intake, roll hoop, shark fin and the coke-bottle taper into the gearbox.
  add(
    shell([
      [-1.93, 0.085, 0.27, 0.54],
      [-1.45, 0.13, 0.25, 0.68],
      [-0.94, 0.19, 0.23, 0.84],
      [-0.41, 0.235, 0.25, 1.01],
      [-0.16, 0.21, 0.38, 1.065],
      [-0.095, 0.155, 0.55, 1.055],
    ]),
    paint,
    0.85,
  );
  add(
    shell([
      [-1.68, 0.012, 0.55, 0.78],
      [-0.37, 0.021, 0.79, 1.035],
    ]),
    accent,
  );
  oval([0, 0.924, -0.09], [0.128, 0.113, 0.033], black, 0.08);
  box([0, 1.088, -0.24], [0.044, 0.083, 0.06], carbon);
  box([0, 1.13, -0.24], [0.29, 0.046, 0.085], accent);
  oval([0, 0.616, 0.269], [0.287, 0.093, 0.405], black, 0.04);
  oval([0, 0.755, 0.208], [0.164, 0.18, 0.187], accent, 0.9);
  oval([0, 0.777, 0.278], [0.165, 0.082, 0.144], 0x101621, 1);
  oval([0, 0.9, 0.209], [0.11, 0.041, 0.129], 0xf5f6fd);
  pipe(
    [
      [-0.305, 0.67, -0.06],
      [-0.296, 0.872, 0.18],
      [-0.221, 0.91, 0.47],
      [0, 0.89, 0.635],
      [0.221, 0.91, 0.47],
      [0.296, 0.872, 0.18],
      [0.305, 0.67, -0.06],
    ],
    0.031,
    carbon,
  );
  rod([0, 0.89, 0.635], [0, 0.58, 0.734], 0.026);
  // Slotted wing planes with a contrasting upper lip and separate endplates.
  box([0, 0.108, 2.455], [1.86, 0.047, 0.275], carbon, 0.09);
  box([0, 0.174, 2.315], [1.81, 0.036, 0.17], paint, 0.29);
  box([0, 0.253, 2.211], [1.73, 0.039, 0.128], carbon, 0.42);
  box([0, 0.284, 2.158], [1.74, 0.019, 0.037], accent, 0.42);
  box([0, 0.765, -2.055], [1.23, 0.065, 0.345], carbon, 0.19);
  box([0, 0.911, -2.217], [1.235, 0.05, 0.272], paint, 0.84);
  box([0, 1.015, -2.306], [1.27, 0.025, 0.05], accent);
  add(new THREE.PlaneGeometry(1.12, 0.24).rotateX(0.84 - Math.PI / 2).translate(0, 0.933, -2.193), code);
  box([0, 0.307, -2.104], [0.87, 0.059, 0.27], carbon, 0.19);
  box([0, 0.31, -2.253], [0.105, 0.17, 0.036], 0xff170d, 0);
  for (let i = -3; i <= 3; i++) box([i * 0.128, 0.174, -1.969], [0.021, 0.178, 0.534], carbon, 0.07);

  for (const s of [-1, 1]) {
    // Undercut sidepods, cooling inlets, swept stripes and floor fences.
    add(
      shell([
        [-1.54, 0.09, 0.18, 0.34, s * 0.241],
        [-1.1, 0.173, 0.16, 0.39, s * 0.386],
        [-0.66, 0.219, 0.16, 0.462, s * 0.457],
        [-0.18, 0.262, 0.208, 0.535, s * 0.486],
        [0.342, 0.249, 0.278, 0.577, s * 0.515],
        [0.471, 0.195, 0.358, 0.564, s * 0.51],
      ]),
      paint,
      0.9,
    );
    add(new THREE.PlaneGeometry(0.4, 0.21).rotateY(s * 1.603).translate(s * 0.764, 0.393, 0.035), number);
    add(
      shell([
        [0.455, 0.181, 0.385, 0.54, s * 0.519],
        [0.486, 0.163, 0.394, 0.525, s * 0.519],
      ]),
      black,
      0.04,
    );
    pipe(
      [
        [s * 0.676, 0.532, 0.436],
        [s * 0.724, 0.48, 0.02],
        [s * 0.638, 0.394, -0.596],
        [s * 0.504, 0.317, -1.079],
      ],
      0.025,
      accent,
    );
    for (let j = 0; j < 5; j++) {
      const z = -0.08 - 0.093 * j;
      rod([s * 0.35, 0.55 - 0.015 * j, z], [s * 0.535, 0.542 - 0.014 * j, z - 0.071], 0.014);
    }
    box([s * 0.736, 0.136, -0.14], [0.039, 0.067, 1.89], carbon);
    box([s * 0.75, 0.172, 0.086], [0.015, 0.016, 1.304], paint);
    rod([s * 0.263, 0.58, 0.55], [s * 0.517, 0.699, 0.541], 0.017);
    box([s * 0.53, 0.709, 0.54], [0.185, 0.073, 0.092], paint);
    box([s * 0.53, 0.71, 0.49], [0.149, 0.047, 0.012], metal);
    box([s * 0.907, 0.207, 2.359], [0.044, 0.239, 0.461], paint, 0.05);
    box([s * 0.613, 0.812, -2.069], [0.041, 0.405, 0.456], carbon, 0.15);
    box([s * 0.639, 0.827, -2.072], [0.014, 0.096, 0.46], accent, 0.15);
    rod([s * 0.095, 0.361, -1.945], [s * 0.107, 0.755, -2.103], 0.033);
    box([s * 0.606, 0.743, -2.306], [0.038, 0.144, 0.022], 0xff2916);

    for (const z of [-1.7, 1.7]) {
      const front = z > 0;
      const w = front ? 0.142 : 0.18;
      const x = s * (0.951 - w);
      // Upper and lower wishbones, pushrod and steering link / driveshaft.
      for (const y of [0.212, 0.441]) {
        for (const dz of [-0.312, 0.312]) rod([s * 0.145, y + 0.047, z + dz], [s * 0.688, y, z], 0.022);
      }
      rod([s * 0.205, 0.503, z - 0.15], [s * 0.688, 0.21, z], 0.026);
      rod([0, 0.345, z], [x, 0.345, z], 0.033, metal);
      // Rounded slick shoulders, stepped hollow rims and tyre compound rings.
      const cross = [
        [0.209, -w],
        [0.31, -w],
        [0.348, -w + 0.02],
        [0.357, -w + 0.05],
        [0.357, w - 0.05],
        [0.348, w - 0.02],
        [0.31, w],
        [0.209, w],
        [0.209, -w],
      ];
      const wheel = new THREE.LatheGeometry(
        cross.map(([r, h]) => new THREE.Vector2(r, h)),
        24,
      );
      add(wheel.rotateZ(-Math.PI / 2).translate(x, 0.357, z), rubber, 0.13);
      add(new THREE.CylinderGeometry(0.215, 0.215, w * 2, 20).rotateZ(Math.PI / 2).translate(x, 0.357, z), black, 0.16);
      const edge = s * 0.953;
      for (const [r, tint] of [
        [0.299, tyre],
        [0.21, metal],
        [0.102, carbon],
      ]) {
        add(new THREE.TorusGeometry(r, 0.012, 4, 22).rotateY(Math.PI / 2).translate(edge, 0.357, z), tint, 0.25);
      }
      add(new THREE.CylinderGeometry(0.073, 0.073, 0.022, 10).rotateZ(Math.PI / 2).translate(edge, 0.357, z), metal);
    }
  }
  return mergeGeometries(parts);
}

// Team timing colours are chosen for small text. Use deeper shades on the
// bodywork and a second colour for the helmet, fins, nose and sidepod piping.
const liveries: Record<string, [number, number]> = {
  'Red Bull Racing': [0x17296a, 0xffcb18],
  McLaren: [0xff7800, 0x161720],
  Mercedes: [0x24c3b4, 0xe2eeee],
  Ferrari: [0xe31023, 0xffdc34],
  Williams: [0x1554db, 0xf4f7ff],
  'Aston Martin': [0x047659, 0xccfc4c],
  Audi: [0xc6c6ca, 0xff1c0c],
  Alpine: [0x0788dc, 0xff93c1],
  Cadillac: [0x36363b, 0xffffff],
  'Haas F1 Team': [0xeeeeec, 0xd01420],
  'Racing Bulls': [0xe8edf8, 0x213ed5],
};

const vertexShader = /* glsl */ `
  attribute vec3 finish;
  attribute vec4 scheme; // body, trim, compound, atlas row
  varying vec3 tint, normalW, eye;
  varying float gloss, shade;
  varying vec2 decal;
  varying vec3 panel;
  vec3 rgb(float hex) {
    return mod(floor(hex / vec3(65536.,256.,1.)),256.)/255.;
  }
  void main() {
    float id = finish.x;
    tint = rgb(id == -1. ? scheme.x : id == -2. ? scheme.y : id == -3. ? scheme.z : id);
    // Local coordinates for the diagonal livery sweeps on painted panels.
    panel = id == -1. ? vec3(position.yz, scheme.x == ${liveries['Red Bull Racing'][0]}. ? 2. : 1.) : vec3(0.,0.,-1.);
    decal = vec2(-1.);
    if(id <= -4.) decal = vec2(uv.x * .47 + (id == -5. ? .515 : .015), scheme.w + (.965-.93*uv.y)/32.);
    gloss = finish.y;
    shade = finish.z;
    vec4 p = instanceMatrix * vec4(position,1.);
    eye = cameraPosition - p.xyz;
    normalW = mat3(instanceMatrix) * normal;
    gl_Position = projectionMatrix * viewMatrix * p;
  }
`;

// Broad overhead reflection and two banks of strip lights. No environment
// map, shadow-map pass or per-car lights needed on mobile GPUs.
const fragmentShader = /* glsl */ `
  varying vec3 tint, normalW, eye;
  varying float gloss, shade;
  varying vec2 decal;
  varying vec3 panel;
  uniform sampler2D atlas;
  void main() {
    if (decal.x >= 0.) {
      vec4 ink = texture2D(atlas,decal);
      if(ink.a < .45) discard;
      gl_FragColor = vec4(ink.rgb,1.);
      return;
    }
    vec3 n = normalize(normalW) * (gl_FrontFacing ? 1. : -1.);
    vec3 v = normalize(eye);
    vec3 r = reflect(-v,n);
    float light = .64 + .32 * max(n.y,0.) + .22 * max(dot(n,vec3(-.6,.5,.62)),0.);
    float sky = smoothstep(-.1,1.,r.y);
    float rim = pow(1.-clamp(dot(n,v),0.,1.),3.);
    float strip = pow(abs(dot(r,normalize(vec3(.42,.74,.53)))),36.)
      + .7 * pow(abs(dot(r,normalize(vec3(-.45,.32,.83)))),60.);
    vec3 sheen = vec3(.86,.92,1.) * gloss * (.17*sky + .38*rim + .72*strip);
    vec3 base = tint;
    if (panel.z > 0.) {
      float sweep = panel.y - panel.x * 1.48;
      float mask = smoothstep(-1.81,-1.78,sweep) * (1.-smoothstep(-1.37,-1.34,sweep));
      bool navy = panel.z > 1.5;
      vec3 band = navy ? vec3(.99,.045,.075) : vec3(.08,.075,.095);
      base = mix(base, band, mask);
      if (sweep < -1.83 && sweep > -1.89) base = vec3(.95);
      if (navy && panel.y > 2.14) base = vec3(1.,.18,.04);
    }
    gl_FragColor = vec4((base*light + sheen)*shade,1.);
  }
`;

function shadowMesh(capacity: number) {
  const plane = new THREE.PlaneGeometry(3.6, 6.8).rotateX(-Math.PI / 2).translate(0.07, 0.056, 0.048);
  return new THREE.InstancedMesh(
    plane,
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      vertexShader: `varying vec2 v;
      void main() {
        v = position.xz;
        gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position,1.);
      }`,
      fragmentShader: `varying vec2 v;
      void main() {
        vec2 q = abs(v);
        float body = length(max(q - vec2(.49,1.57),0.));
        float wheels = length(vec2(q.x-.74, q.y-1.7));
        float a = 1. - smoothstep(.21,.74,min(body,wheels));
        float soft = 1. - smoothstep(.1,1.25,body);
        gl_FragColor = vec4(.006,.003,.012,.6*a+.28*soft);
      }`,
    }),
    capacity,
  );
}

/** Only upload cars in the tracking camera's frustum. Instance indices can
 * change per frame, so keep the decal row and colours with each transform. */
export class CarFleet extends THREE.Group {
  private readonly atlas: THREE.CanvasTexture;
  private readonly body: THREE.InstancedMesh;
  private readonly shadow: THREE.InstancedMesh;
  private readonly scheme: THREE.InstancedBufferAttribute;
  private readonly styles: number[][] = [];
  private readonly frustum = new THREE.Frustum();
  private readonly projection = new THREE.Matrix4();
  private readonly bounds = new THREE.Sphere(new THREE.Vector3(), 4);

  constructor(capacity: number) {
    super();
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 2048;
    this.atlas = new THREE.CanvasTexture(canvas);
    this.atlas.flipY = false;
    this.atlas.anisotropy = 4;
    const geometry = chassis();
    this.scheme = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
    geometry.setAttribute('scheme', this.scheme);
    this.body = new THREE.InstancedMesh(
      geometry,
      new THREE.ShaderMaterial({
        vertexShader,
        fragmentShader,
        side: THREE.DoubleSide,
        uniforms: { atlas: { value: this.atlas } },
      }),
      capacity,
    );
    this.shadow = shadowMesh(capacity);
    this.body.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.shadow.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.scheme.setUsage(THREE.DynamicDrawUsage);
    this.body.frustumCulled = this.shadow.frustumCulled = false;
    this.add(this.body, this.shadow);
  }

  load(entries: Entry[]): void {
    const ctx = this.atlas.image.getContext('2d')!;
    ctx.clearRect(0, 0, 256, 2048);
    ctx.textAlign = 'center';
    ctx.lineWidth = 5;
    ctx.strokeStyle = '#15151e';
    ctx.fillStyle = '#fff';
    entries.forEach(({ driver, trace }, i) => {
      const [body, trim] = liveries[driver.team] ?? [parseInt(driver.color.slice(1), 16), 0xffffff];
      const band = trace.tyre === 'SOFT' ? 0xff2727 : trace.tyre === 'MEDIUM' ? 0xffdc31 : 0xf7f7f7;
      this.styles[i] = [body, trim, band, i / 32];
      for (const [index, text] of [String(driver.number), driver.code].entries()) {
        ctx.font = 'italic 900 56px sans-serif';
        ctx.strokeText(text, index * 128 + 64, i * 64 + 52, 113);
        ctx.fillText(text, index * 128 + 64, i * 64 + 52, 113);
      }
    });
    this.atlas.needsUpdate = true;
  }

  begin(camera: THREE.Camera): void {
    this.frustum.setFromProjectionMatrix(
      this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    );
    this.body.count = this.shadow.count = 0;
  }

  place(i: number, transform: THREE.Matrix4): void {
    this.bounds.center.setFromMatrixPosition(transform);
    if (!this.frustum.intersectsSphere(this.bounds)) return;
    const index = this.body.count++;
    this.body.setMatrixAt(index, transform);
    this.shadow.setMatrixAt(this.shadow.count++, transform);
    this.scheme.set(this.styles[i], index * 4);
  }

  commit(): void {
    this.body.instanceMatrix.needsUpdate = this.shadow.instanceMatrix.needsUpdate = this.scheme.needsUpdate = true;
  }
}
