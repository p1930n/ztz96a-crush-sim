/** 碎玻璃、扬尘、排气、履带印和漏液。只影响画面，不参与受力。 */
import * as THREE from 'three';
import type { SimEvent } from '../sim/world';
import { TRACKS, type TrackKind } from '../spec';
import { SUN } from './stage';

const MAX_SHARDS = 3600;
const MAX_PUFFS = 420;
const MARKS = 2600;

/** 一堆会飞、会落地弹两下的小颗粒：碎玻璃、砖渣。 */
class Grains {
  readonly mesh: THREE.InstancedMesh;
  private p: Float32Array;
  private v: Float32Array;
  private r: Float32Array; // 轴 xyz + 角
  private s: Float32Array;
  private live: Uint8Array;
  private n = 0;
  private moving = false;

  constructor(g: THREE.BufferGeometry, m: THREE.Material, readonly max: number, private thick: number) {
    this.mesh = new THREE.InstancedMesh(g, m, max);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = true;
    this.mesh.count = 0;
    this.p = new Float32Array(max * 3);
    this.v = new Float32Array(max * 3);
    this.r = new Float32Array(max * 4);
    this.s = new Float32Array(max);
    this.live = new Uint8Array(max);
  }
  reset() {
    this.n = this.mesh.count = 0;
    this.live.fill(0);
  }
  add(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number) {
    const i = this.n++ % this.max;
    this.p.set([x, y, z], 3 * i);
    this.v.set([vx, vy, vz], 3 * i);
    const a = new THREE.Vector3().randomDirection();
    this.r.set([a.x, a.y, a.z, Math.random() * 6], 4 * i);
    this.s[i] = size;
    this.live[i] = 1;
    this.mesh.count = Math.min(this.n, this.max);
    this.moving = true;
  }
  /** 落在地上、处在这个矩形里的颗粒有多少（中心 x z，前向 c s，半长半宽） */
  under(x: number, z: number, c: number, s: number, l: number, w: number): number {
    let k = 0;
    for (let i = 0; i < this.mesh.count; i += 5) {
      const dx = this.p[3 * i] - x,
        dz = this.p[3 * i + 2] - z;
      if (this.p[3 * i + 1] < 0.12 && Math.abs(dx * c - dz * s) < l && Math.abs(dx * s + dz * c) < w) k += 5;
    }
    return k;
  }
  update(dt: number) {
    if (!this.moving) return;
    const m = new THREE.Matrix4(),
      q = new THREE.Quaternion(),
      ax = new THREE.Vector3(),
      o = new THREE.Vector3(),
      sc = new THREE.Vector3();
    const { p, v, r } = this;
    let any = false;
    for (let i = 0; i < this.mesh.count; i++) {
      if (!this.live[i]) continue;
      const k = 3 * i;
      any = true;
      v[k + 1] -= 9.81 * dt;
      for (let c = 0; c < 3; c++) p[k + c] += v[k + c] * dt;
      const h = this.s[i] * this.thick;
      if (p[k + 1] < h) {
        p[k + 1] = h;
        if (Math.abs(v[k + 1]) < 0.5) {
          this.live[i] = 0;
          r.set([0, 1, 0, r[4 * i + 3]], 4 * i);
        } else {
          v[k + 1] *= -0.28 - Math.random() * 0.15;
          v[k] *= 0.6;
          v[k + 2] *= 0.6;
        }
      } else r[4 * i + 3] += dt * 14;
      q.setFromAxisAngle(ax.set(r[4 * i], r[4 * i + 1], r[4 * i + 2]), r[4 * i + 3]);
      m.compose(o.set(p[k], p[k + 1], p[k + 2]), q, sc.setScalar(this.s[i]));
      this.mesh.setMatrixAt(i, m);
    }
    this.moving = any;
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

const MAX_SPARKS = 700;
/** 火星：钢齿刮钢板时飞出来的亮点，拖一道短尾巴，落地弹一下就灭 */
class Sparks {
  readonly mesh: THREE.Mesh;
  private p = new Float32Array(MAX_SPARKS * 3);
  private v = new Float32Array(MAX_SPARKS * 3);
  /** 年龄、寿命、粗细 */
  private l = new Float32Array(MAX_SPARKS * 3);
  private n = 0;
  private live = 0;
  readonly height = { value: 800 };

  constructor() {
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([0, -1, 0, 0, 1, 0, 1, -1, 0, 1, 1, 0], 3));
    g.setIndex([0, 2, 1, 2, 3, 1]);
    for (const [k, a] of [['aP', this.p], ['aV', this.v], ['aL', this.l]] as const) g.setAttribute(k, new THREE.InstancedBufferAttribute(a, 3).setUsage(THREE.DynamicDrawUsage));
    g.instanceCount = MAX_SPARKS;
    this.mesh = new THREE.Mesh(
      g,
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        uniforms: { uH: this.height },
        vertexShader: `attribute vec3 aP, aV, aL; uniform float uH; varying float vT; varying float vU; varying float vS;
void main(){ float t = aL.x / aL.y; vT = t; vU = position.x; vS = position.y;
  if (t >= 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec4 a = projectionMatrix * modelViewMatrix * vec4(aP, 1.0), b = projectionMatrix * modelViewMatrix * vec4(aP - aV * 0.016, 1.0);
  if (a.w < 0.05 || b.w < 0.05) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float asp = projectionMatrix[1][1] / projectionMatrix[0][0];
  vec2 d = (a.xy / a.w - b.xy / b.w) * vec2(asp, 1.0); d = length(d) > 1e-5 ? normalize(d) : vec2(1.0, 0.0);
  float w = max(1.1 / uH, aL.z * projectionMatrix[1][1] / a.w);
  vec4 p = mix(b, a, position.x); p.xy += (vec2(-d.y, d.x) * position.y + d * (position.x * 2.0 - 1.0) * 0.8) * w * vec2(1.0 / asp, 1.0) * p.w; gl_Position = p; }`,
        fragmentShader: `varying float vT; varying float vU; varying float vS;
void main(){ float e = (1.0 - abs(vS)) * mix(0.15, 1.0, vU * vU);
  vec3 c = mix(vec3(6.0, 4.2, 2.2), vec3(3.0, 0.9, 0.12), smoothstep(0.0, 0.8, vT));
  gl_FragColor = vec4(c * e * (1.0 - vT * vT), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 6;
    this.reset();
  }
  reset() {
    for (let i = 0; i < MAX_SPARKS; i++) this.l.set([9, 1, 0], 3 * i);
    this.live = 0.01;
  }
  add(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size: number) {
    const i = this.n++ % MAX_SPARKS;
    this.p.set([x, y, z], 3 * i);
    this.v.set([vx, vy, vz], 3 * i);
    this.l.set([0, life, size], 3 * i);
    this.live = Math.max(this.live, life);
  }
  update(dt: number) {
    this.mesh.visible = this.live > 0;
    if (this.live <= 0) return;
    this.live -= dt;
    const { p, v, l } = this;
    const drag = Math.exp(-dt * 1.4);
    for (let i = 0; i < 3 * MAX_SPARKS; i += 3) {
      if (l[i] >= l[i + 1]) continue;
      l[i] += dt;
      v[i + 1] -= 9.81 * dt;
      for (let c = 0; c < 3; c++) p[i + c] += (v[i + c] *= drag) * dt;
      if (p[i + 1] < 0.01 && v[i + 1] < 0) {
        p[i + 1] = 0.01;
        v[i + 1] *= -0.35;
        v[i] *= 0.7;
        v[i + 2] *= 0.7;
      }
    }
    for (const k of ['aP', 'aV', 'aL']) this.mesh.geometry.getAttribute(k).needsUpdate = true;
  }
}

export class Effects {
  readonly sparks = new Sparks();
  /** 履带齿这一帧在哪儿刮车身、多猛（0..1）、撕开几处 */
  readonly bite = { pos: new THREE.Vector3(0, 0.6, 0), scrape: 0, rips: 0 };
  readonly group = new THREE.Group();
  readonly glass = new Grains(
    new THREE.BoxGeometry(1, 0.62, 0.8),
    new THREE.MeshPhysicalMaterial({ color: 0x9fbdb2, roughness: 0.06, metalness: 0, transparent: true, opacity: 0.55, envMapIntensity: 1.6, clearcoat: 1 }),
    MAX_SHARDS,
    0.31,
  );
  readonly brick = new Grains(new THREE.DodecahedronGeometry(0.6, 0), new THREE.MeshStandardMaterial({ color: 0x5a2c1e, roughness: 0.95, flatShading: true }), 900, 0.35);
  /** 粒子受光：环境亮度，加上几盏灯的位置、方向、颜色 */
  readonly light = {
    uAmb: { value: 1 },
    uLP: { value: [0, 1, 2].map(() => new THREE.Vector3()) },
    uLD: { value: [0, 1, 2].map(() => new THREE.Vector3(1, 0, 0)) },
    uLC: { value: [0, 1, 2].map(() => new THREE.Color(0, 0, 0)) },
  };

  private puffs: THREE.Points;
  private pPos = new Float32Array(MAX_PUFFS * 3);
  private pVel = new Float32Array(MAX_PUFFS * 3);
  private pLife = new Float32Array(MAX_PUFFS * 4); // 年龄 寿命 初始大小 种类
  private nPuff = 0;

  private marks: THREE.Mesh;
  /** 印子的花纹：节距、是不是胶块 */
  private readonly tread = { uPitch: { value: 0.137 }, uPad: { value: 0 } };
  private mHead = 0;
  private mLast: ([number, number, number, number, number] | null)[] = [null, null];
  /** 每个负重轮上一段搓痕的终点 x z、方向 x z、累计长度 */
  private sLast: ([number, number, number, number, number] | null)[] = Array(12).fill(null);

  private leaks: { mesh: THREE.Mesh; amount: { value: number }; on: boolean }[] = [];

  /** @param depth 后期管线里上一帧的深度，让扬尘和物体柔和地相接 */
  constructor(depth: Record<string, THREE.IUniform>) {
    this.group.add(this.glass.mesh, this.brick.mesh, this.sparks.mesh);

    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(this.pPos, 3).setUsage(THREE.DynamicDrawUsage));
    pg.setAttribute('life', new THREE.BufferAttribute(this.pLife, 4).setUsage(THREE.DynamicDrawUsage));
    this.pLife.fill(1);
    for (let i = 0; i < MAX_PUFFS; i++) this.pLife[4 * i] = 9;
    this.puffs = new THREE.Points(
      pg,
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: { uH: { value: 800 }, uSun: { value: SUN }, ...this.light, ...depth },
        vertexShader: `attribute vec4 life; uniform float uH, uAmb; uniform vec3 uSun, uLP[3], uLD[3], uLC[3]; varying vec4 vL; varying float vSeed; varying vec3 vI, vP, vS; varying float vR;
void main(){ vL = life; vI = vec3(0.0); vS = (viewMatrix * vec4(uSun, 0.0)).xyz;
  for (int i = 0; i < 3; i++) { vec3 r = position - uLP[i]; float d = length(r); vI += uLC[i] * smoothstep(0.90, 0.97, dot(r / d, uLD[i])) / (1.0 + 0.16 * d * d); } vSeed = fract(life.y * 7.3 + life.z * 13.7); float t = life.x / life.y;
  vec4 p = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * p; vP = p.xyz;
  float s = life.z * (1.0 + 3.6 * sqrt(clamp(t, 0.0, 1.0))); vR = s * 0.5;
  gl_PointSize = t < 1.0 ? min(700.0, s * uH * projectionMatrix[1][1] / max(0.4, -p.z)) : 0.0; if (t >= 1.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }`,
        fragmentShader: `varying vec4 vL; varying float vSeed; varying vec3 vI, vP, vS; varying float vR; uniform float uAmb; uniform sampler2D ppAO; uniform mat4 ppFrom, ppProj; uniform vec4 ppInfo;
float h(vec2 p){ vec3 a=fract(vec3(p.xyx)*.1031); a+=dot(a,a.yzx+33.33); return fract((a.x+a.y)*a.z); }
float n(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y); }
float puff(vec2 q, float t){ vec2 o = vec2(vSeed * 47.0, vSeed * 91.0 + t * 0.7); vec2 w = q + 0.45 * vec2(n(q * 1.7 + o), n(q * 1.7 + o + 7.0)) - 0.22; return n(w * 2.0 + o) * 0.50 + n(w * 4.3 + o) * 0.28 + n(w * 9.0 + o) * 0.14 + n(w * 19.0 + o) * 0.08; }
void main(){ vec2 q = gl_PointCoord * 2.0 - 1.0; float r = length(q); if (r > 1.0) discard;
  float t = vL.x / vL.y, k = puff(q, t);
  // 边缘一丝丝化开；越老越稀
  float a = smoothstep(0.10 + 0.25 * t, 0.62 + 0.20 * t, (1.0 - r * r) * 0.62 + (k - 0.5) * 1.15) * pow(1.0 - t, 1.3) * smoothstep(0.0, 0.10, t);
  // 碰到车身和地面处淡出，不切出一条硬边
  if (ppInfo.z > 0.0) { vec3 v = (ppFrom * vec4(vP + vec3(q.x, -q.y, 0.0) * vR, 1.0)).xyz; vec4 c = ppProj * vec4(v, 1.0); vec2 uv = c.xy / c.w * 0.5 + 0.5;
    if (min(uv.x, uv.y) > 0.0 && max(uv.x, uv.y) < 1.0) a *= smoothstep(-0.05, 0.25 + 0.7 * vR, textureLod(ppAO, uv, 0.0).g + v.z); }
  a *= smoothstep(0.3, 1.6, -vP.z);
  // 鼓起来的一团一团：借噪声的坡度当朝向，朝太阳的一面亮
  float e = 0.06; vec3 N = normalize(vec3(q.x, -q.y, 0.0) * 0.9 + vec3(k - puff(q + vec2(e, 0.0), t), puff(q + vec2(0.0, e), t) - k, 0.0) * 9.0 + vec3(0.0, 0.0, 0.9)); float lit = 0.62 + 0.55 * dot(N, vS);
  vec3 dust = vec3(0.50, 0.425, 0.335), smoke = vec3(0.085, 0.085, 0.092);
  vec3 c = vL.w > 1.5 ? vec3(0.46, 0.35, 0.29) : mix(dust, smoke, step(0.5, vL.w));
  c *= uAmb * lit + vI * (0.65 + 0.6 * k);
  gl_FragColor = vec4(c, a * (vL.w > 1.5 ? 0.42 : mix(0.30, 0.42, step(0.5, vL.w))));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
      }),
    );
    this.puffs.frustumCulled = false;
    this.puffs.renderOrder = 5;
    this.group.add(this.puffs);

    const mg = new THREE.BufferGeometry();
    mg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MARKS * 12), 3).setUsage(THREE.DynamicDrawUsage));
    mg.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(MARKS * 8), 2).setUsage(THREE.DynamicDrawUsage));
    const ix: number[] = [];
    for (let i = 0; i < MARKS; i++) ix.push(4 * i, 4 * i + 1, 4 * i + 2, 4 * i + 1, 4 * i + 3, 4 * i + 2);
    mg.setIndex(ix);
    this.marks = new THREE.Mesh(
      mg,
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
        uniforms: this.tread,
        vertexShader: 'varying vec2 u; void main(){ u = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }',
        fragmentShader: `varying vec2 u; uniform float uPitch, uPad;
float h(vec2 p){ vec3 a=fract(vec3(p.xyx)*.1031); a+=dot(a,a.yzx+33.33); return fract((a.x+a.y)*a.z); }
float n(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y); }
void main(){ if (u.x > 1.5) { // 横向搓痕：没有履带齿纹，浓淡不匀
    float e = smoothstep(1.0, 0.2, abs(u.x * 2.0 - 5.0));
    float s = n(vec2(u.x * 26.0, u.y * 0.7)) * 0.65 + n(vec2(u.x * 7.0, u.y * 0.35 + 9.0)) * 0.6;
    gl_FragColor = vec4(vec3(0.0), e * 0.40 * smoothstep(0.25, 0.95, s));
    #include <colorspace_fragment>
    return; }
  float x = abs(u.x * 2.0 - 1.0); float y = fract(u.y / uPitch) - 0.5;
  // 全钢：一道粗筋、一道细筋，中间几条短筋；挂胶：左右两块方胶，中间和块与块之间空着
  float k = abs(fract((u.x - 0.5) * 5.2 + 0.5) - 0.5);
  float steel = max(max(smoothstep(0.11, 0.07, abs(y - 0.2)), 0.7 * smoothstep(0.08, 0.05, abs(y + 0.25))), 0.6 * smoothstep(0.05, 0.03, k) * step(-0.25, y) * step(y, 0.2));
  float block = smoothstep(0.38, 0.33, abs(y)) * smoothstep(0.045, 0.07, x) * smoothstep(0.86, 0.83, x);
  float bar = mix(steel, block, uPad);
  float pad = smoothstep(1.0, 0.94, x);
  bar = mix(bar, mix(0.4, 0.55, uPad), smoothstep(0.012, 0.05, fwidth(u.y)));
  float a = pad * (0.16 + 0.34 * bar) * (0.45 + 0.75 * n(vec2(u.x * 5.0, u.y * 3.0)));
  gl_FragColor = vec4(vec3(0.0), a * 0.72); // 只压暗，不带自己的颜色，白天夜里都对
  #include <colorspace_fragment>
}`,
      }),
    );
    this.marks.frustumCulled = false;
    this.marks.renderOrder = 1;
    this.group.add(this.marks);
  }

  setTracks(k: TrackKind) {
    this.tread.uPitch.value = TRACKS[k].pitch;
    this.tread.uPad.value = k === 'rubber' ? 1 : 0;
  }

  reset() {
    this.glass.reset();
    this.brick.reset();
    this.sparks.reset();
    this.bite.scrape = this.bite.rips = 0;
    for (let i = 0; i < MAX_PUFFS; i++) this.pLife[4 * i] = 9;
    (this.marks.geometry.getAttribute('position').array as Float32Array).fill(0);
    this.marks.geometry.getAttribute('position').needsUpdate = true;
    this.mLast = [null, null];
    this.sLast.fill(null);
    for (const l of this.leaks) {
      this.group.remove(l.mesh);
      l.mesh.geometry.dispose();
    }
    this.leaks = [];
  }

  /** 钢化玻璃炸成颗粒。pos 是整块玻璃的节点，tris 是节点间的三角形。 */
  shatter(pos: number[], tris: [number, number, number][], push: THREE.Vector3, amount: number) {
    for (let k = 0; k < amount; k++) {
      const t = tris[Math.floor(Math.random() * tris.length)];
      let a = Math.random(),
        b = Math.random();
      if (a + b > 1) {
        a = 1 - a;
        b = 1 - b;
      }
      const p = [0, 1, 2].map((c) => pos[3 * t[0] + c] * (1 - a - b) + pos[3 * t[1] + c] * a + pos[3 * t[2] + c] * b);
      const v = [0, 1, 2].map((c) => push.getComponent(c) * (0.2 + Math.random()) + (Math.random() - 0.5) * 1.3);
      this.glass.add(p[0], p[1], p[2], v[0], v[1], v[2], 0.0045 + Math.random() ** 2 * 0.0085);
    }
  }

  /** 每收到一帧仿真结果调用一次 */
  bites(events: SimEvent[]) {
    const { bite } = this;
    let hot = 0;
    bite.rips = 0;
    for (const e of events) {
      if (e.type !== 'rip') continue;
      if (Math.hypot(...e.vel) > 0.8) hot++;
      if (e.torn) bite.rips++;
      bite.pos.lerp(new THREE.Vector3(...e.pos), e.torn ? 0.3 : 0.1);
      this.scrape(e.pos, e.vel, e.torn);
    }
    bite.scrape += (Math.min(1, hot / 9) - bite.scrape) * (hot ? 0.6 : 0.18);
  }
  /** 钢齿刮过钢板。vel 是齿的速度；低于 0.8 m/s 只撕不冒火星 [估算] */
  private scrape(pos: [number, number, number], vel: [number, number, number], torn: boolean) {
    const s = Math.hypot(...vel);
    if (s < 0.8) return;
    const n = Math.min(9, (torn ? 3 : 1.2) * s * (0.4 + Math.random()));
    for (let k = 0; k < n; k++) {
      const f = 0.5 + Math.random() ** 2 * 1.9;
      const e = 0.35 + 0.45 * s;
      this.sparks.add(
        pos[0] + (Math.random() - 0.5) * 0.06, Math.max(0.02, pos[1]), pos[2] + (Math.random() - 0.5) * 0.06,
        vel[0] * f + (Math.random() - 0.5) * e * 2, vel[1] * f + (Math.random() - 0.2) * e * 2, vel[2] * f + (Math.random() - 0.5) * e * 2.4,
        0.16 + Math.random() ** 2 * 0.75, 0.0013 + Math.random() * 0.0016,
      );
    }
  }

  /** 灰缝崩开：掉砖渣，冒砖灰 */
  crumble(x: number, y: number, z: number, n: number, push: number) {
    for (let k = 0; k < Math.min(14, 2 + n); k++)
      this.brick.add(x + (Math.random() - 0.5) * 0.3, y + (Math.random() - 0.5) * 0.3, z + (Math.random() - 0.5) * 0.5, push * Math.random() + (Math.random() - 0.5) * 1.2, Math.random() * 1.2, (Math.random() - 0.5) * 1.6, 0.012 + Math.random() ** 3 * 0.06);
    for (let k = 0; k < Math.min(6, 1 + n / 2); k++) this.puff(x, y, z, (Math.random() - 0.5) * 1.4 + push * 0.4, 0.2 + Math.random() * 0.5, (Math.random() - 0.5) * 1.4, 0.45 + Math.random() * 0.6, 4 + Math.random() * 6, 2);
  }

  puff(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, life: number, kind: 0 | 1 | 2 = 0) {
    const i = this.nPuff++ % MAX_PUFFS;
    this.pPos.set([x, y, z], 3 * i);
    this.pVel.set([vx, vy, vz], 3 * i);
    this.pLife.set([0, life, size, kind], 4 * i);
  }

  /** 履带离开地面处留一段印子 */
  mark(side: number, x: number, z: number, dx: number, dz: number, travel: number, on: boolean) {
    const last = this.mLast[side];
    if (!on) {
      this.mLast[side] = null;
      return;
    }
    if (!last) {
      this.mLast[side] = [x, z, dx, dz, travel];
      return;
    }
    if (Math.hypot(x - last[0], z - last[1]) < 0.22) return;
    this.strip([last[0], last[1]], [last[2], last[3]], [x, z], [dx, dz], 0.27, 0, last[4], travel);
    this.mLast[side] = [x, z, dx, dz, travel];
  }

  /** 原地转向时，每个负重轮下的履带横着搓过地面留下的弧形黑印。dx、dz 是车体前向 */
  scrub(wheel: number, x: number, z: number, dx: number, dz: number, on: boolean) {
    const last = this.sLast[wheel];
    if (!on || !last) {
      this.sLast[wheel] = on ? [x, z, 0, 0, wheel * 23] : null;
      return;
    }
    const mx = x - last[0],
      mz = z - last[1];
    const d = Math.hypot(mx, mz);
    if (d < 0.2) return;
    const ux = mx / d,
      uz = mz / d,
      v = last[4] + d;
    this.sLast[wheel] = [x, z, ux, uz, v];
    // 主要沿车体前后方向滚动时不算搓地
    if (Math.abs(mx * dx + mz * dz) > 0.8 * d) return;
    const from: [number, number] = last[2] || last[3] ? [last[2], last[3]] : [ux, uz];
    this.strip([last[0], last[1]], from, [x, z], [ux, uz], 0.34, 2, last[4], v);
  }

  /** 贴地画一段带子；shift = 2 时着色器按搓痕画 */
  private strip(a: [number, number], da: [number, number], b: [number, number], db: [number, number], w: number, shift: number, v0: number, v1: number) {
    const i = this.mHead++ % MARKS;
    const p = this.marks.geometry.getAttribute('position') as THREE.BufferAttribute;
    const u = this.marks.geometry.getAttribute('uv') as THREE.BufferAttribute;
    const e = (k: number, c: [number, number], d: [number, number], s: number, v: number) => {
      p.setXYZ(4 * i + k, c[0] - d[1] * w * s, 0.004, c[1] + d[0] * w * s);
      u.setXY(4 * i + k, shift + (s + 1) / 2, v);
    };
    e(0, a, da, -1, v0);
    e(1, a, da, 1, v0);
    e(2, b, db, -1, v1);
    e(3, b, db, 1, v1);
    p.needsUpdate = u.needsUpdate = true;
  }

  /** 发动机舱被压坏后，地上慢慢漫开一滩油液 */
  leak(id: number, x: number, z: number) {
    if (this.leaks.some((l) => l.mesh.userData.id === id)) return;
    const amount = { value: 0 };
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(3.4, 3.4).rotateX(-Math.PI / 2),
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
        uniforms: { uA: amount, uSeed: { value: id * 5.3 + x } },
        vertexShader: 'varying vec2 u; void main(){ u = uv * 2. - 1.; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }',
        fragmentShader: `varying vec2 u; uniform float uA, uSeed;
float h(vec2 p){ vec3 a=fract(vec3(p.xyx)*.1031); a+=dot(a,a.yzx+33.33); return fract((a.x+a.y)*a.z); }
float n(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y); }
void main(){ float r = length(u) + (n(u * 2.6 + uSeed) - 0.5) * 0.55 + (n(u * 8.0 + uSeed) - 0.5) * 0.12;
  float a = 1.0 - smoothstep(uA - 0.05, uA, r); gl_FragColor = vec4(vec3(0.012, 0.011, 0.010), a * 0.82);
  #include <colorspace_fragment>
}`,
      }),
    );
    mesh.position.set(x, 0.002, z);
    mesh.userData.id = id;
    this.group.add(mesh);
    this.leaks.push({ mesh, amount, on: true });
  }

  update(dt: number, viewH: number) {
    (this.puffs.material as THREE.ShaderMaterial).uniforms.uH.value = viewH / 2;
    this.sparks.height.value = viewH / 2;
    for (const l of this.leaks) l.amount.value += (0.62 - l.amount.value) * (1 - Math.exp(-dt * 0.22));
    if (dt <= 0) return;

    this.glass.update(dt);
    this.brick.update(dt);
    this.sparks.update(dt);

    const drag = Math.exp(-dt * 1.7);
    for (let i = 0; i < MAX_PUFFS; i++) {
      if (this.pLife[4 * i] >= this.pLife[4 * i + 1]) continue;
      this.pLife[4 * i] += dt;
      for (let c = 0; c < 3; c++) {
        this.pVel[3 * i + c] *= drag;
        this.pPos[3 * i + c] += this.pVel[3 * i + c] * dt;
      }
      this.pPos[3 * i] += 0.25 * dt;
    }
    this.puffs.geometry.getAttribute('position').needsUpdate = true;
    this.puffs.geometry.getAttribute('life').needsUpdate = true;
  }
}
