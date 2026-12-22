/** 试验场：傍晚前的太阳、实拍天空、水泥场坪、土坡、草、树和远山。 */
import * as THREE from 'three';
import parkUrl from '../assets/park.exr?inline';
import { surface } from './bake';
import { PANORAMA, panorama } from './hdri';
import type { Look } from './post';
import { at, bar, box, merge, prism, rodY, type XY } from './shapes';
import { plant, type Spot } from './trees';

const deg = Math.PI / 180;
/** 太阳：高度角 31°，从侧前方斜着照过来，装甲板的棱和坑才立得起来 */
const ELEV = 31 * deg,
  AZIM = 116 * deg;
export const SUN = new THREE.Vector3(Math.cos(AZIM) * Math.cos(ELEV), Math.sin(ELEV), Math.sin(AZIM) * Math.cos(ELEV));
/** 全景图里太阳在 36° 方位，转到和平行光同一侧 */
const TURN = (36 * deg - AZIM) / (2 * Math.PI);
const HAZE = new THREE.Color(0.44, 0.50, 0.57);
/** 场坪半宽 */
const PAD = 9.4;

const NOISE = /* glsl */ `
float h21(vec2 p){ vec3 a=fract(vec3(p.xyx)*.1031); a+=dot(a,a.yzx+33.33); return fract((a.x+a.y)*a.z); }
float n2(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x),f.y); }
float f2(vec2 p){ return .5*n2(p)+.25*n2(p*2.03+3.1)+.125*n2(p*4.1+7.7)+.0625*n2(p*8.3+1.3); }
`;

export interface GroundUniforms {
  uTank: { value: THREE.Vector4 }; // x, z, cos, sin
  uCars: { value: THREE.Vector4[] }; // x, z, yaw, height
}

let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const h1 = (x: number, z: number) => {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return s - Math.floor(s);
};
const noise = (x: number, z: number) => {
  const i = Math.floor(x),
    j = Math.floor(z);
  let u = x - i,
    v = z - j;
  u = u * u * (3 - 2 * u);
  v = v * v * (3 - 2 * v);
  return (h1(i, j) * (1 - u) + h1(i + 1, j) * u) * (1 - v) + (h1(i, j + 1) * (1 - u) + h1(i + 1, j + 1) * u) * v;
};
/** 场地四周一圈挡弹土坡，再往外缓缓起伏 */
const land = (x: number, z: number) => {
  const r = Math.hypot(x * 0.72, z);
  const b = Math.min(1, Math.max(0, (r - 34) / 13)),
    e = Math.min(1, Math.max(0, (r - 56) / 22));
  const rise = b * b * (3 - 2 * b) * (1 - 0.72 * e * e * (3 - 2 * e));
  return rise * (4.6 + 1.6 * noise(x * 0.05, z * 0.05)) + (r > 34 ? (noise(x * 0.12, z * 0.12) - 0.5) * 1.1 * b : 0);
};

export class Stage {
  readonly scene = new THREE.Scene();
  readonly sun: THREE.DirectionalLight;
  readonly look: Look = { exposure: 1.02, bloom: 0.03, dust: 0, contrast: 1.22, saturation: 1.12, gain: 1.10, grain: 0.014, vignette: 0.26, tint: [1.02, 1, 0.97], reflect: false, mud: 1 };
  readonly ground: GroundUniforms = {
    uTank: { value: new THREE.Vector4(0, 0, 1, 0) },
    uCars: { value: [0, 1, 2].map(() => new THREE.Vector4(0, 0, 0, -1)) },
  };

  constructor(
    renderer: THREE.WebGLRenderer,
    shadowSize: number,
    private lite: boolean,
  ) {
    const { scene } = this;
    const pano = panorama(parkUrl, 3.2);
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(900, 48, 24),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
        uniforms: { uSun: { value: SUN }, uHaze: { value: HAZE }, tSky: { value: pano }, uTurn: { value: TURN } },
        vertexShader: 'varying vec3 d; void main(){ d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }',
        fragmentShader: `uniform vec3 uSun, uHaze; uniform sampler2D tSky; uniform float uTurn; varying vec3 d; ${NOISE} ${PANORAMA}
void main(){ vec3 v = normalize(d); float h = max(v.y, 0.0);
  // 全景图低处有树和人造物，只取高处干净的天空，往下拉到地平线
  vec3 c = pano(tSky, normalize(vec3(v.x, h + 0.30 * exp(-h * 3.2), v.z)), uTurn) * 1.55;
  float s = max(dot(v, uSun), 0.0);
  c = mix(c, uHaze * (1.0 + 0.5 * pow(s, 4.0)), exp(-h * 9.0) * 0.75);
  // 几缕高云
  vec2 q = v.xz / (v.y + 0.12); float k = f2(vec2(q.x * 0.7 + q.y * 0.25, q.y * 2.1) * 1.3 + 0.8 * f2(q * 1.1)), m = smoothstep(0.46, 0.80, k) * smoothstep(0.05, 0.25, v.y);
  c = mix(c, vec3(1.02, 0.98, 0.93) * (0.8 + 0.5 * pow(s, 3.0)), m * 0.42);
  c += vec3(1.0, 0.86, 0.66) * (0.22 * pow(s, 24.0) + 1.4 * pow(s, 700.0)) + vec3(60.0, 50.0, 38.0) * smoothstep(0.99993, 0.99997, s);
  gl_FragColor = vec4(c, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
      }),
    );
    dome.renderOrder = -10;
    dome.frustumCulled = false;
    scene.add(dome);
    scene.fog = new THREE.FogExp2(HAZE, 0.0021);

    const sun = (this.sun = new THREE.DirectionalLight(0xffdfb8, 5.2));
    sun.castShadow = true;
    sun.shadow.mapSize.set(shadowSize, shadowSize);
    const c = sun.shadow.camera;
    c.left = -9;
    c.right = 9;
    c.top = 9;
    c.bottom = -9;
    c.near = 5;
    c.far = 60;
    sun.shadow.bias = -0.0003;
    sun.shadow.normalBias = 0.022;
    sun.shadow.radius = 2.6;
    scene.add(sun, sun.target);
    this.follow(0, 0);

    this.addGround();
    this.addLand();
    this.addTrees();
    if (!lite) this.addGrass();
    this.addProps();

    // 环境反射就从场地中间往四周拍一圈：天、树线、土坡、隔离墩都在里面，车漆才有东西可映
    const pm = new THREE.PMREMGenerator(renderer);
    const shadows = renderer.shadowMap.enabled;
    renderer.shadowMap.enabled = false;
    scene.environment = pm.fromScene(scene, 0, 0.3, 1200, { size: lite ? 256 : 512, position: new THREE.Vector3(0, 1.1, 0) }).texture;
    renderer.shadowMap.enabled = shadows;
    pm.dispose();
    scene.environmentIntensity = 1;
  }

  follow(x: number, z: number) {
    // 对齐到阴影贴图的像素格，移动时阴影边缘不闪
    const s = 18 / this.sun.shadow.mapSize.x;
    const X = Math.round(x / s) * s,
      Z = Math.round(z / s) * s;
    this.sun.target.position.set(X, 0, Z);
    this.sun.position.set(X + SUN.x * 30, SUN.y * 30, Z + SUN.z * 30);
  }

  private addGround() {
    const conc = surface('concrete'),
      mud = surface('mud');
    const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1 });
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, this.ground, { tCa: { value: conc.a }, tCb: { value: conc.b }, tMa: { value: mud.a }, tMb: { value: mud.b } });
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vW;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = (modelMatrix * vec4(position,1.)).xz;');
      s.fragmentShader = s.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
varying vec2 vW; uniform vec4 uTank; uniform vec4 uCars[3]; uniform sampler2D tCa, tCb, tMa, tMb; ${NOISE}
float boxAO(vec2 p, vec2 h, float s){ vec2 d = abs(p) - h; float o = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0); return 1.0 - smoothstep(-s * 0.7, s, o); }
vec2 gN; float gR;`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
{
  vec2 p = vW; float px = fwidth(p.x) + fwidth(p.y);
  // 5 × 4.5 米一块的水泥板，每块的底色、贴图位置都错开，看不出重复
  vec2 c = p / vec2(5.0, 4.5) + 0.5, id = floor(c), f = (fract(c) - 0.5) * vec2(5.0, 4.5), e = vec2(2.5, 2.25) - abs(f);
  vec2 o = vec2(h21(id), h21(id + 9.1)); float turn = step(0.5, h21(id + 4.0));
  vec2 u = mix(p, p.yx, turn) / 3.0 + o, u2 = p / 7.3 + 0.37;
  vec4 a = texture2D(tCa, u), b = texture2D(tCb, u), a2 = texture2D(tCa, u2);
  vec3 conc = a.rgb * a.rgb * mix(0.8, 1.25, a2.a) * (0.86 + 0.24 * h21(id + 3.7));
  vec2 nn = b.xy * 2.0 - 1.0; nn = mix(nn, nn.yx, turn);
  // 板缝：崩掉的边、嵌进去的土、缝里长的草
  float wob = 0.006 * (n2(p * 9.0) - 0.5) + 0.010 * smoothstep(0.62, 0.8, n2(p * 3.1 + 7.0)); float gap = min(e.x, e.y) + wob;
  float joint = 1.0 - smoothstep(0.010, 0.017 + px, gap), rim = 1.0 - smoothstep(0.0, 0.09, gap);
  conc *= 1.0 - 0.28 * rim * a2.a;
  conc = mix(conc, vec3(0.050, 0.042, 0.032), joint * 0.9);
  conc = mix(conc, vec3(0.05, 0.065, 0.022), joint * smoothstep(0.55, 0.7, n2(p * 1.9)) * 0.8);
  // 履带碾出来的土、油渍、旧车辙
  float lane = exp(-pow((abs(p.y) - 1.4) / 0.42, 2.0)), oil = smoothstep(0.66, 0.80, f2(p * 0.55 + 13.0) + 0.1 * a.a);
  vec4 d = texture2D(tMa, p / 2.1), db = texture2D(tMb, p / 2.1); vec3 dirt = d.rgb * d.rgb;
  conc *= 1.0 - 0.16 * lane * a2.a - 0.40 * oil;
  float dust = smoothstep(0.50, 0.95, f2(p * 0.45 + 40.0) + 0.42 * d.a + 0.22 * lane + 0.7 * smoothstep(${(PAD - 2.2).toFixed(1)}, ${PAD.toFixed(1)}, abs(p.y)));
  float edge = smoothstep(-0.05, 0.05, ${PAD.toFixed(1)} + (f2(p * 0.8) - 0.5) * 1.4 + (d.a - 0.5) * 0.35 - abs(p.y));
  // 场坪外：压实的土和草
  float g = smoothstep(0.35, 0.62, f2(p * 0.22 + 5.0) + 0.25 * (d.a - 0.5)) * smoothstep(${(PAD + 0.4).toFixed(1)}, ${(PAD + 5).toFixed(1)}, abs(p.y));
  vec3 soil = dirt * (0.62 + 0.6 * f2(p * 0.7)), grass = mix(vec3(0.075, 0.082, 0.026), vec3(0.17, 0.145, 0.060), f2(p * 1.3 + 21.0)) * (0.55 + 0.9 * f2(p * 7.0));
  soil = mix(soil, grass, g);
  vec3 col = mix(soil, mix(conc, dirt * 1.05, dust * 0.55), edge);
  float near = smoothstep(22.0, 4.0, length(vViewPosition));
  gN = mix(db.xy * 2.0 - 1.0, mix(nn, db.xy * 2.0 - 1.0, dust * 0.5), edge) * mix(0.25, 1.0, near); gN += edge * joint * 0.35 * (e.x < e.y ? vec2(sign(f.x), 0.0) : vec2(0.0, sign(f.y)));
  gR = mix(0.96, mix(b.z, 0.94, dust * 0.7) - 0.30 * oil * (1.0 - dust), edge);
  diffuseColor.rgb = col;
}`,
        )
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = gR;')
        .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal = normalize(normal + (viewMatrix * vec4(gN.x, 0.0, gN.y, 0.0)).xyz * 0.55);')
        .replace(
          '#include <aomap_fragment>',
          `{
  // 屏幕里看不见的底盘下面，遮蔽按盒子估
  vec2 d = vW - uTank.xy; vec2 q = vec2(d.x * uTank.z - d.y * uTank.w, d.x * uTank.w + d.y * uTank.z);
  float ao = 1.0 - 0.80 * boxAO(q, vec2(2.9, 1.6), 0.8);
  for (int i = 0; i < 3; i++) if (uCars[i].w > 0.0) { vec2 g = vW - uCars[i].xy; float cs = cos(uCars[i].z), sn = sin(uCars[i].z);
    ao = min(ao, 1.0 - 0.9 * uCars[i].w * boxAO(vec2(g.x * cs - g.y * sn, g.x * sn + g.y * cs), vec2(2.1, 0.8), 0.6)); }
  reflectedLight.indirectDiffuse *= ao; reflectedLight.indirectSpecular *= ao;
}`,
        );
    };
    const g = new THREE.Mesh(new THREE.PlaneGeometry(96, 68, 1, 1).rotateX(-Math.PI / 2), m);
    g.receiveShadow = true;
    this.scene.add(g);
  }

  /** 场坪外的地形，一直铺到远山 */
  private addLand() {
    const N = this.lite ? 144 : 420,
      R = this.lite ? 36 : 64;
    const v: number[] = [],
      ix: number[] = [];
    for (let j = 0; j <= R; j++)
      for (let i = 0; i < N; i++) {
        const a = (i / N) * Math.PI * 2;
        const f = j / R;
        const r = 33 + 60 * f + 760 * f ** 4;
        const x = (Math.cos(a) * r) / 0.72,
          z = Math.sin(a) * r;
        let y = land(x, z);
        // 三百米开外起山
        const m = Math.max(0, (r - 260) / 420);
        if (m > 0) {
          const s = x * 0.0052 + 0.5 * noise(x * 0.009, z * 0.009 + 4),
            t = z * 0.0052 + 0.5 * noise(x * 0.009 + 7, z * 0.009);
          const ridge = 1 - Math.abs(2 * noise(s + 3, t + 8) - 1);
          y += Math.min(1, m * 1.5) * (ridge ** 1.5 * 74 + noise(s * 2.3 + 9, t * 2.3) * 44 + noise(s * 5.1, t * 5.1) * 17 + noise(s * 12, t * 12) * 6 + noise(s * 31, t * 31) * 2.5 - 16);
        }
        v.push(x, y - 0.03, z);
      }
    for (let j = 0; j < R; j++)
      for (let i = 0; i < N; i++) {
        const a = j * N + i,
          b = j * N + ((i + 1) % N),
          c = a + N,
          d = b + N;
        ix.push(a, b, c, b, d, c);
      }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
    g.setIndex(ix);
    g.computeVertexNormals();
    const mud = surface('mud');
    const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.98 });
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, { tMa: { value: mud.a } });
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vW; varying float vUp;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = position; vUp = normal.y;');
      s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vW; varying float vUp; uniform sampler2D tMa; ${NOISE}`).replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{ vec2 p = vW.xz; vec4 d = texture2D(tMa, p / 3.7), e = texture2D(tMa, p / 23.0); float k = f2(p * 0.09 + 3.0), far = smoothstep(120.0, 300.0, length(p));
  vec3 grass = mix(vec3(0.070, 0.080, 0.024), vec3(0.185, 0.155, 0.066), smoothstep(0.25, 0.7, k + 0.3 * (e.a - 0.5))) * (0.55 + 0.7 * d.a) * (0.8 + 0.5 * f2(p * 1.9));
  vec3 soil = d.rgb * d.rgb * 0.95; float bare = smoothstep(0.90, 0.78, vUp + 0.22 * (e.a - 0.5)) * (1.0 - far);
  vec3 wood = mix(vec3(0.030, 0.042, 0.018), vec3(0.070, 0.078, 0.032), f2(p * 0.05) * (0.5 + n2(p * 0.21)));
  diffuseColor.rgb = mix(mix(grass, soil, bare), wood, far * smoothstep(0.25, 0.45, f2(p * 0.012) + 0.2)); }`,
      );
    };
    const o = new THREE.Mesh(g, m);
    this.scene.add(o);
  }

  /** 树：每棵一百来片叶簇，叶簇是画出来的一小枝叶子 */
  private addTrees() {
    const spots: Spot[] = [];
    for (let i = 0; i < (this.lite ? 170 : 330); i++) {
      const a = rnd() * 6.283;
      const r = 60 + 110 * rnd() ** 1.6;
      const px = (Math.cos(a) * r) / 0.72,
        pz = Math.sin(a) * r;
      if (noise(px * 0.03 + 5, pz * 0.03) < 0.36) continue;
      spots.push([px, land(px, pz) - 0.2, pz, 0.75 + rnd() * 0.65]);
    }
    plant(this.scene, spots, this.lite ? 2 : 3, this.lite ? 90 : 230, rnd);
  }

  /** 场坪边上的草：一丛五根，真有厚度，不用贴图 */
  private addGrass() {
    const p: number[] = [],
      n: number[] = [];
    for (let i = 0; i < 6; i++) {
      const a = rnd() * 6.283,
        r = 0.05 * rnd(),
        h = 0.14 + rnd() * 0.24,
        w = 0.006 + rnd() * 0.005,
        lean = 0.04 + rnd() * 0.12;
      const [c, s] = [Math.cos(a), Math.sin(a)];
      const X = c * r,
        Z = s * r;
      const mid = [X + c * lean * 0.35, h * 0.6, Z + s * lean * 0.35];
      p.push(X - s * w, 0, Z + c * w, X + s * w, 0, Z - c * w, mid[0] + s * w * 0.8, mid[1], mid[2] - c * w * 0.8);
      p.push(X - s * w, 0, Z + c * w, mid[0] + s * w * 0.8, mid[1], mid[2] - c * w * 0.8, mid[0] - s * w * 0.8, mid[1], mid[2] + c * w * 0.8);
      p.push(mid[0] - s * w * 0.8, mid[1], mid[2] + c * w * 0.8, mid[0] + s * w * 0.8, mid[1], mid[2] - c * w * 0.8, X + c * lean, h, Z + s * lean);
      for (let k = 0; k < 9; k++) n.push(c * 0.3, 0.95, s * 0.3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3));
    const m = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.85 });
    m.onBeforeCompile = (s) => {
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying float vH;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvH = position.y;');
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vH;')
        .replace('#include <normal_fragment_begin>', 'vec3 normal = normalize(vNormal); vec3 nonPerturbedNormal = normal;')
        .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= 0.35 + 2.4 * vH;');
    };
    const spots: [number, number][] = [];
    for (let i = 0; i < 60000 && spots.length < 9000; i++) {
      const z = (PAD + 0.2 + 15 * rnd() ** 1.7) * (rnd() < 0.62 ? -1 : 1),
        x = (rnd() - 0.5) * 60;
      if (noise(x * 0.35 + 9, z * 0.35) + 0.35 * noise(x * 1.7, z * 1.7) < 0.62) continue;
      spots.push([x, z]);
    }
    const o = new THREE.InstancedMesh(g, m, spots.length);
    const M = new THREE.Matrix4(),
      q = new THREE.Quaternion(),
      col = new THREE.Color();
    spots.forEach(([x, z], i) => {
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd() * 6.283);
      const s = 0.7 + rnd() * 0.9;
      M.compose(new THREE.Vector3(x, 0, z), q, new THREE.Vector3(s, s, s));
      o.setMatrixAt(i, M);
      const dry = noise(x * 0.4, z * 0.4 + 30);
      o.setColorAt(i, col.setRGB(0.10 + 0.22 * dry, 0.135 + 0.10 * dry, 0.035 + 0.05 * dry));
    });
    o.receiveShadow = true;
    this.scene.add(o);
  }

  private addProps() {
    const { a, b } = surface('concrete');
    const conc = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92 });
    conc.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, { tCa: { value: a }, tCb: { value: b } });
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vP, vPn;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvP = position; vPn = normal;');
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vP, vPn; uniform sampler2D tCa, tCb;')
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
vec2 pu = abs(vPn.y) > 0.7 ? vP.xz : abs(vPn.x) > 0.7 ? vP.zy : vP.xy; pu /= 1.7;
{ vec4 c = texture2D(tCa, pu), d = texture2D(tCa, vec2(pu.x * 2.3, pu.y * 0.22)); diffuseColor.rgb = c.rgb * c.rgb * 1.05 * mix(0.62, 1.1, d.a);
  // 底下溅的泥、顶上的水渍
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.17, 0.13, 0.09), smoothstep(0.34, 0.0, vP.y + 0.25 * (c.a - 0.5)) * 0.7); }`,
        )
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = texture2D(tCb, pu).z;');
    };
    // 隔离墩：下宽上窄的标准断面，两头留叉车孔
    const section: XY[] = [[-0.3, 0], [0.3, 0], [0.3, 0.08], [0.13, 0.3], [0.09, 0.81], [-0.09, 0.81], [-0.13, 0.3], [-0.3, 0.08]];
    const barrier: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 9; i++)
      for (const s of [1, -1]) {
        const x = -20 + i * 5;
        if (s > 0 && (i === 3 || i === 6)) continue;
        barrier.push(at(prism(section, -1.45, 1.45, 0.02), x + (rnd() - 0.5) * 0.1, 0, s * 8.1 + (rnd() - 0.5) * 0.08, 0, Math.PI / 2 + (rnd() - 0.5) * 0.03, 0));
      }
    const o = new THREE.Mesh(merge(barrier), conc);
    o.castShadow = o.receiveShadow = true;
    this.scene.add(o);

    const grime = surface('grunge').a;
    const worn = (color: number, rough: number) => {
      const m = new THREE.MeshStandardMaterial({ color, roughness: rough });
      m.onBeforeCompile = (s) => {
        s.uniforms.tG = { value: grime };
        s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vP;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvP = position;');
        s.fragmentShader = s.fragmentShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vP; uniform sampler2D tG;')
          .replace('#include <color_fragment>', '#include <color_fragment>\nvec4 gg = texture2D(tG, vec2(vP.x + vP.z, vP.y) * 1.3);\ndiffuseColor.rgb *= mix(0.55, 1.08, gg.r); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.05), gg.a * 0.8);');
      };
      return m;
    };
    const co: THREE.BufferGeometry[] = [],
      cw: THREE.BufferGeometry[] = [];
    for (const [x, z] of [[-3.2, 4.3], [0, 4.6], [3.2, 4.3], [-3.2, -4.3], [0, -4.6], [3.2, -4.3], [8, 4.4], [8, -4.4], [-9, 4.4], [-9, -4.4]]) {
      co.push(at(box(0.38, 0.03, 0.38, 0.01), x, 0.015, z), at(rodY(0.026, 0.135, 0.66, 28), x, 0.36, z));
      for (const [y, h] of [[0.29, 0.1], [0.45, 0.08]]) {
        const r = (v: number) => 0.137 - (v - 0.03) * 0.1652;
        cw.push(at(rodY(r(y + h / 2) + 0.001, r(y - h / 2) + 0.001, h, 28), x, y, z));
      }
    }
    const mo = new THREE.Mesh(merge(co), worn(0xd0400c, 0.5)),
      mw = new THREE.Mesh(merge(cw), worn(0xe4e2da, 0.42));
    mo.castShadow = mo.receiveShadow = mw.receiveShadow = true;
    this.scene.add(mo, mw);

    // 远处一排电线杆
    const poles: THREE.BufferGeometry[] = [];
    let last: [number, number, number][] | null = null;
    for (let i = 0; i < 9; i++) {
      const x = -108 + i * 27,
        z = -47,
        y = land(x, z);
      poles.push(at(rodY(0.1, 0.15, 9, 8), x, y + 4.5, z), at(box(1.9, 0.1, 0.1), x, y + 8.4, z, 0, Math.PI / 2, 0));
      const tips = [-0.85, 0, 0.85].map((d) => [x, y + 8.6, z + d] as [number, number, number]);
      for (const t of tips) poles.push(at(rodY(0.04, 0.05, 0.18, 6), ...t));
      if (last)
        tips.forEach((t, k) => {
          for (let j = 0; j < 8; j++) {
            const q = (f: number): [number, number, number] => [last![k][0] + (t[0] - last![k][0]) * f, last![k][1] + (t[1] - last![k][1]) * f - 1.1 * 4 * f * (1 - f), t[2]];
            poles.push(bar(q(j / 8), q((j + 1) / 8), 0.012, 3));
          }
        });
      last = tips;
    }
    this.scene.add(new THREE.Mesh(merge(poles), new THREE.MeshStandardMaterial({ color: 0x57544e, roughness: 0.9 })));
  }
}
