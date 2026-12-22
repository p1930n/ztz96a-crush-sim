/** 碎玻璃、扬尘、排气、履带印和漏液。只影响画面，不参与受力。 */
import * as THREE from 'three';
import { SUN } from './stage';

const MAX_SHARDS = 3600;
const MAX_PUFFS = 420;
const MARKS = 2600;

export class Effects {
  readonly group = new THREE.Group();

  private shards: THREE.InstancedMesh;
  private sp = new Float32Array(MAX_SHARDS * 3);
  private sv = new Float32Array(MAX_SHARDS * 3);
  private sr = new Float32Array(MAX_SHARDS * 4); // 轴 xyz + 角
  private ss = new Float32Array(MAX_SHARDS);
  private live = new Uint8Array(MAX_SHARDS);
  private nShard = 0;
  private moving = false;

  private puffs: THREE.Points;
  private pPos = new Float32Array(MAX_PUFFS * 3);
  private pVel = new Float32Array(MAX_PUFFS * 3);
  private pLife = new Float32Array(MAX_PUFFS * 4); // 年龄 寿命 初始大小 种类
  private nPuff = 0;

  private marks: THREE.Mesh;
  private mHead = 0;
  private mLast: ([number, number, number, number, number] | null)[] = [null, null];
  /** 每个负重轮上一段搓痕的终点 x z、方向 x z、累计长度 */
  private sLast: ([number, number, number, number, number] | null)[] = Array(12).fill(null);

  private leaks: { mesh: THREE.Mesh; amount: { value: number }; on: boolean }[] = [];

  constructor() {
    const g = new THREE.BoxGeometry(1, 0.62, 0.8);
    this.shards = new THREE.InstancedMesh(
      g,
      new THREE.MeshPhysicalMaterial({ color: 0xbfd6cf, roughness: 0.08, metalness: 0, transparent: true, opacity: 0.72, envMapIntensity: 2.2, clearcoat: 1 }),
      MAX_SHARDS,
    );
    this.shards.frustumCulled = false;
    this.shards.castShadow = false;
    this.shards.receiveShadow = true;
    this.shards.count = 0;
    this.group.add(this.shards);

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
        uniforms: { uH: { value: 800 }, uSun: { value: SUN } },
        vertexShader: `attribute vec4 life; uniform float uH; varying vec4 vL; varying float vSeed;
void main(){ vL = life; vSeed = fract(position.x * 3.17 + life.y * 7.3 + life.z * 13.7); float t = life.x / life.y;
  vec4 p = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * p;
  float s = life.z * (1.0 + 3.2 * sqrt(clamp(t, 0.0, 1.0)));
  gl_PointSize = t < 1.0 ? min(700.0, s * uH * projectionMatrix[1][1] / max(0.4, -p.z)) : 0.0; if (t >= 1.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }`,
        fragmentShader: `varying vec4 vL; varying float vSeed;
float h(vec2 p){ vec3 a=fract(vec3(p.xyx)*.1031); a+=dot(a,a.yzx+33.33); return fract((a.x+a.y)*a.z); }
float n(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y); }
void main(){ vec2 q = gl_PointCoord * 2.0 - 1.0; float r = length(q); if (r > 1.0) discard;
  float t = vL.x / vL.y; float k = n(q * 2.2 + vSeed * 40.0) * 0.6 + n(q * 5.0 + vSeed * 90.0) * 0.4;
  float a = smoothstep(1.0, 0.15, r + (k - 0.5) * 0.7) * (1.0 - t) * smoothstep(0.0, 0.08, t);
  vec3 dust = vec3(0.56, 0.47, 0.36), smoke = vec3(0.10, 0.10, 0.11);
  vec3 c = mix(dust, smoke, step(0.5, vL.w)) * (0.78 + 0.35 * k + 0.18 * -q.y);
  gl_FragColor = vec4(c, a * mix(0.23, 0.30, step(0.5, vL.w)));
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
        vertexShader: 'varying vec2 u; void main(){ u = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }',
        fragmentShader: `varying vec2 u;
float h(vec2 p){ vec3 a=fract(vec3(p.xyx)*.1031); a+=dot(a,a.yzx+33.33); return fract((a.x+a.y)*a.z); }
float n(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y); }
void main(){ if (u.x > 1.5) { // 横向搓痕：没有履带齿纹，浓淡不匀
    float e = smoothstep(1.0, 0.2, abs(u.x * 2.0 - 5.0));
    float s = n(vec2(u.x * 26.0, u.y * 0.7)) * 0.65 + n(vec2(u.x * 7.0, u.y * 0.35 + 9.0)) * 0.6;
    gl_FragColor = vec4(vec3(0.035, 0.030, 0.026), e * 0.34 * smoothstep(0.25, 0.95, s));
    #include <colorspace_fragment>
    return; }
  float x = abs(u.x * 2.0 - 1.0); float y = fract(u.y / 0.138);
  float bar = smoothstep(0.08, 0.16, y) * smoothstep(0.62, 0.5, y);
  float pad = smoothstep(1.0, 0.94, x);
  bar = mix(bar, 0.45, smoothstep(0.012, 0.05, fwidth(u.y)));
  float a = pad * (0.36 + 0.07 * bar) * (0.45 + 0.75 * n(vec2(u.x * 5.0, u.y * 3.0)));
  gl_FragColor = vec4(vec3(0.035, 0.030, 0.026), a * 0.75);
  #include <colorspace_fragment>
}`,
      }),
    );
    this.marks.frustumCulled = false;
    this.marks.renderOrder = 1;
    this.group.add(this.marks);
  }

  reset() {
    this.nShard = 0;
    this.shards.count = 0;
    this.live.fill(0);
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
    const n = Math.min(amount, MAX_SHARDS);
    for (let k = 0; k < n; k++) {
      const i = this.nShard++ % MAX_SHARDS;
      const t = tris[Math.floor(Math.random() * tris.length)];
      let a = Math.random(),
        b = Math.random();
      if (a + b > 1) {
        a = 1 - a;
        b = 1 - b;
      }
      for (let c = 0; c < 3; c++) {
        const p = pos[3 * t[0] + c] * (1 - a - b) + pos[3 * t[1] + c] * a + pos[3 * t[2] + c] * b;
        this.sp[3 * i + c] = p;
        this.sv[3 * i + c] = push.getComponent(c) * (0.2 + Math.random()) + (Math.random() - 0.5) * 1.3;
      }
      const v = new THREE.Vector3().randomDirection();
      this.sr.set([v.x, v.y, v.z, Math.random() * 6], 4 * i);
      this.ss[i] = 0.006 + Math.random() ** 2 * 0.012;
      this.live[i] = 1;
    }
    this.shards.count = Math.min(this.nShard, MAX_SHARDS);
    this.moving = true;
  }

  puff(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, life: number, smoke = false) {
    const i = this.nPuff++ % MAX_PUFFS;
    this.pPos.set([x, y, z], 3 * i);
    this.pVel.set([vx, vy, vz], 3 * i);
    this.pLife.set([0, life, size, smoke ? 1 : 0], 4 * i);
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
    for (const l of this.leaks) l.amount.value += (0.62 - l.amount.value) * (1 - Math.exp(-dt * 0.22));
    if (dt <= 0) return;

    if (this.moving) {
      const m = new THREE.Matrix4(),
        q = new THREE.Quaternion(),
        ax = new THREE.Vector3(),
        p = new THREE.Vector3(),
        s = new THREE.Vector3();
      let any = false;
      for (let i = 0; i < this.shards.count; i++) {
        if (!this.live[i]) continue;
        const k = 3 * i;
        any = true;
        this.sv[k + 1] -= 9.81 * dt;
        for (let c = 0; c < 3; c++) this.sp[k + c] += this.sv[k + c] * dt;
        const h = this.ss[i] * 0.31;
        if (this.sp[k + 1] < h) {
          this.sp[k + 1] = h;
          if (Math.abs(this.sv[k + 1]) < 0.5) {
            this.live[i] = 0;
            this.sr.set([0, 1, 0, this.sr[4 * i + 3]], 4 * i);
          } else {
            this.sv[k + 1] *= -0.28 - Math.random() * 0.15;
            this.sv[k] *= 0.6;
            this.sv[k + 2] *= 0.6;
          }
        } else this.sr[4 * i + 3] += dt * 14;
        q.setFromAxisAngle(ax.set(this.sr[4 * i], this.sr[4 * i + 1], this.sr[4 * i + 2]), this.sr[4 * i + 3]);
        m.compose(p.set(this.sp[k], this.sp[k + 1], this.sp[k + 2]), q, s.setScalar(this.ss[i]));
        this.shards.setMatrixAt(i, m);
      }
      this.moving = any;
      this.shards.instanceMatrix.needsUpdate = true;
    }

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
