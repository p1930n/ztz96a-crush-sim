/**
 * 把精细的画面网格绑在物理节点上，变形在顶点着色器里完成。
 * 每个顶点记录：所在粗三角形的三个节点、重心坐标、沿法线的偏移，以及相对平滑法线的真实法线。
 * 未受损时得到的就是原始光滑曲面；受损后跟着节点起皱。
 */
import * as THREE from 'three';
import type { V3 } from '../geometry/carShape';
import type { Tri } from '../sim/car';
import { SKIN_HEAD, skinUniforms } from './carSkin';

export const TEX_W = 128;

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** 静止状态下的粗网格：节点位置和面积加权法线。 */
export class Rest {
  readonly nrm: Float32Array;
  constructor(
    readonly pos: ArrayLike<number>,
    readonly n: number,
    tris: Tri[],
  ) {
    this.nrm = new Float32Array(3 * n);
    accumulateNormals(pos, Int32Array.from(tris.flat()), this.nrm);
  }
  p(i: number): V3 {
    return [this.pos[3 * i], this.pos[3 * i + 1], this.pos[3 * i + 2]];
  }
  nr(i: number): V3 {
    return [this.nrm[3 * i], this.nrm[3 * i + 1], this.nrm[3 * i + 2]];
  }
}

export function accumulateNormals(pos: ArrayLike<number>, tri: Int32Array, out: Float32Array, stride = 3) {
  out.fill(0);
  for (let t = 0; t < tri.length; t += 3) {
    const a = tri[t] * stride,
      b = tri[t + 1] * stride,
      c = tri[t + 2] * stride;
    const ux = pos[b] - pos[a],
      uy = pos[b + 1] - pos[a + 1],
      uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a],
      vy = pos[c + 1] - pos[a + 1],
      vz = pos[c + 2] - pos[a + 2];
    const nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    for (let k = 0; k < 3; k++) {
      const i = tri[t + k] * 3;
      out[i] += nx;
      out[i + 1] += ny;
      out[i + 2] += nz;
    }
  }
  for (let i = 0; i < out.length; i += 3) {
    const l = Math.hypot(out[i], out[i + 1], out[i + 2]) || 1;
    out[i] /= l;
    out[i + 1] /= l;
    out[i + 2] /= l;
  }
}

/** 往几何体里追加绑定好的顶点和三角形。 */
export class BoundMesh {
  private idx: number[] = [];
  private bary: number[] = [];
  private local: number[] = [];
  private rest: number[] = [];
  private uv: number[] = [];
  private tri: number[] = [];
  /** 为真时不做撕裂判断（轮胎、轮辋允许大变形但不会断开） */
  tough = false;

  get count() {
    return this.idx.length / 4;
  }

  /**
   * @param mode 0：沿插值法线偏移（贴合曲面）；1：跟随所在三角形整体刚性运动（后视镜之类的外挂件）
   */
  vertex(r: Rest, t: Tri, b1: number, b2: number, off: number, normal: V3, rest: V3, uv: [number, number], mode = 0): number {
    const e = unit(sub(r.p(t[1]), r.p(t[0])));
    let N: V3;
    if (mode) N = unit(cross(sub(r.p(t[1]), r.p(t[0])), sub(r.p(t[2]), r.p(t[0]))));
    else {
      const b0 = 1 - b1 - b2;
      const n0 = r.nr(t[0]),
        n1 = r.nr(t[1]),
        n2 = r.nr(t[2]);
      N = unit([b0 * n0[0] + b1 * n1[0] + b2 * n2[0], b0 * n0[1] + b1 * n1[1] + b2 * n2[1], b0 * n0[2] + b1 * n1[2] + b2 * n2[2]]);
    }
    const d = dot(e, N);
    const T = unit([e[0] - N[0] * d, e[1] - N[1] * d, e[2] - N[2] * d]);
    const B = cross(N, T);
    const len = (a: number, b: number) => Math.hypot(...sub(r.p(a), r.p(b)));
    this.idx.push(t[0], t[1], t[2], this.tough ? 9 : Math.max(len(t[0], t[1]), len(t[1], t[2]), len(t[2], t[0])));
    this.bary.push(b1, b2, off, mode);
    this.local.push(dot(normal, T), dot(normal, B), dot(normal, N));
    this.rest.push(...rest);
    this.uv.push(...uv);
    return this.count - 1;
  }
  triangle(a: number, b: number, c: number) {
    this.tri.push(a, b, c);
  }

  /**
   * 把一个普通几何体绑到最近的粗三角形上。
   * vertex：逐顶点绑定，连续但不能跨撕裂处；face：每个面整体绑到同一个粗三角形；whole：整件绑到一个三角形。
   */
  attach(r: Rest, tris: Tri[], g: THREE.BufferGeometry, how: 'vertex' | 'face' | 'whole' = 'face') {
    const pos = g.getAttribute('position'),
      nrm = g.getAttribute('normal'),
      uv = g.getAttribute('uv');
    const P = (i: number): V3 => [pos.getX(i), pos.getY(i), pos.getZ(i)];
    const put = (i: number, t: Tri, mode = 0) => this.bindPoint(r, t, P(i), [nrm.getX(i), nrm.getY(i), nrm.getZ(i)], uv ? [uv.getX(i), uv.getY(i)] : [0, 0], mode);
    const ix = g.getIndex();
    const n = ix ? ix.count : pos.count;
    const at = (i: number) => (ix ? ix.getX(i) : i);
    if (how === 'face') {
      for (let i = 0; i < n; i += 3) {
        const c = [0, 1, 2].map((k) => P(at(i + k)));
        const t = closest(r, tris, [0, 1, 2].map((k) => (c[0][k] + c[1][k] + c[2][k]) / 3) as V3);
        for (let k = 0; k < 3; k++) this.tri.push(put(at(i + k), t));
      }
      return;
    }
    const base = this.count;
    let fixed: Tri | null = null;
    if (how === 'whole') {
      g.computeBoundingBox();
      const c = g.boundingBox!.getCenter(new THREE.Vector3());
      fixed = closest(r, tris, [c.x, c.y, c.z]);
    }
    for (let i = 0; i < pos.count; i++) put(i, fixed ?? closest(r, tris, P(i)), fixed ? 1 : 0);
    for (let i = 0; i < n; i++) this.tri.push(base + at(i));
  }

  bindPoint(r: Rest, t: Tri, P: V3, n: V3, uv: [number, number], mode = 0): number {
    const a = r.p(t[0]);
    const e1 = sub(r.p(t[1]), a),
      e2 = sub(r.p(t[2]), a),
      d = sub(P, a);
    const N = cross(e1, e2);
    const nn = dot(N, N) || 1;
    let b1 = dot(cross(d, e2), N) / nn,
      b2 = dot(cross(e1, d), N) / nn;
    let off = dot(d, N) / Math.sqrt(nn);
    if (!mode) {
      // 平滑法线不垂直于三角形，迭代修正一次让静止位置准确
      for (let k = 0; k < 3; k++) {
        const b0 = 1 - b1 - b2;
        const m = unit([0, 1, 2].map((c) => b0 * r.nrm[3 * t[0] + c] + b1 * r.nrm[3 * t[1] + c] + b2 * r.nrm[3 * t[2] + c]) as V3);
        const q: V3 = [d[0] - m[0] * off, d[1] - m[1] * off, d[2] - m[2] * off];
        off += dot(q, N) / Math.sqrt(nn);
        b1 = dot(cross(q, e2), N) / nn;
        b2 = dot(cross(e1, q), N) / nn;
      }
      // 点离三角形太远时修正会发散，静止时就对不上；改成跟着三角形整体走
      const m = unit([0, 1, 2].map((c) => (1 - b1 - b2) * r.nrm[3 * t[0] + c] + b1 * r.nrm[3 * t[1] + c] + b2 * r.nrm[3 * t[2] + c]) as V3);
      const miss = Math.hypot(...[0, 1, 2].map((k) => e1[k] * b1 + e2[k] * b2 + m[k] * off - d[k]));
      if (!(miss < 1.5e-3) || Math.min(b1, b2, 1 - b1 - b2) < -0.6) return this.bindPoint(r, t, P, n, uv, 1);
    }
    return this.vertex(r, t, b1, b2, off, n, P, uv, mode);
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.rest, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('aIdx', new THREE.Float32BufferAttribute(this.idx, 4));
    g.setAttribute('aBary', new THREE.Float32BufferAttribute(this.bary, 4));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.local, 3));
    g.setIndex(this.count > 65535 ? new THREE.Uint32BufferAttribute(this.tri, 1) : new THREE.Uint16BufferAttribute(this.tri, 1));
    return g;
  }
}

function closest(r: Rest, tris: Tri[], P: V3): Tri {
  let best = tris[0],
    bd = Infinity;
  for (const t of tris) {
    const a = r.p(t[0]);
    const d = sub(P, a);
    if (dot(d, d) > 0.25 && bd < 0.05) continue;
    const e1 = sub(r.p(t[1]), a),
      e2 = sub(r.p(t[2]), a);
    const N = cross(e1, e2);
    const nn = dot(N, N) || 1;
    let b1 = dot(cross(d, e2), N) / nn,
      b2 = dot(cross(e1, d), N) / nn;
    b1 = Math.max(0, b1);
    b2 = Math.max(0, b2);
    const s = b1 + b2;
    if (s > 1) {
      b1 /= s;
      b2 /= s;
    }
    const q: V3 = [d[0] - e1[0] * b1 - e2[0] * b2, d[1] - e1[1] * b1 - e2[1] * b2, d[2] - e1[2] * b1 - e2[2] * b2];
    const s2 = dot(q, q);
    if (s2 < bd) {
      bd = s2;
      best = t;
    }
  }
  return best;
}

const VERT_HEAD = /* glsl */ `
attribute vec4 aIdx; // 三个节点编号 + 静止时最长边
attribute vec4 aBary;
uniform sampler2D tNodePos;
uniform sampler2D tNodeNrm;
varying float vDamage;
varying float vDirt;
varying vec3 vRest;
ivec2 nodeAt(float i) { int k = int(i + 0.5); return ivec2(k % ${TEX_W}, k / ${TEX_W}); }
void deform(out vec3 P, out vec3 N) {
  vec4 p0 = texelFetch(tNodePos, nodeAt(aIdx.x), 0);
  vec4 p1 = texelFetch(tNodePos, nodeAt(aIdx.y), 0);
  vec4 p2 = texelFetch(tNodePos, nodeAt(aIdx.z), 0);
  float b1 = aBary.x, b2 = aBary.y, b0 = 1.0 - b1 - b2;
  vec3 e1 = p1.xyz - p0.xyz, e2 = p2.xyz - p0.xyz;
  vec3 F = cross(e1, e2);
  F /= max(length(F), 1e-9);
  vec4 n0 = texelFetch(tNodeNrm, nodeAt(aIdx.x), 0);
  vec4 n1 = texelFetch(tNodeNrm, nodeAt(aIdx.y), 0);
  vec4 n2 = texelFetch(tNodeNrm, nodeAt(aIdx.z), 0);
  vec3 c = clamp(vec3(b0, b1, b2), 0.0, 1.0);
  vDamage = dot(c, vec3(p0.w, p1.w, p2.w));
  vDirt = dot(c, vec3(n0.w, n1.w, n2.w));
  vec3 S = n0.xyz * b0 + n1.xyz * b1 + n2.xyz * b2;
  S = aBary.w > 0.5 ? F : S / max(length(S), 1e-6);
  // 起皱处让折面更硬朗
  vec3 M = normalize(mix(S, F, aBary.w > 0.5 ? 0.0 : clamp(vDamage * 1.4, 0.0, 0.35)));
  vec3 T = normalize(e1 - M * dot(e1, M));
  vec3 B = cross(M, T);
  P = p0.xyz * b0 + p1.xyz * b1 + p2.xyz * b2 + S * aBary.z;
  N = normalize(T * normal.x + B * normal.y + M * normal.z);
  vRest = position;
  // 被撕开的三角形不再画，否则会拉成长条
  float far = max(max(dot(e1, e1), dot(e2, e2)), dot(e2 - e1, e2 - e1));
  float lim = aIdx.w * 1.55 + 0.01;
  if (far > lim * lim) P = p0.xyz;
}
`;

export interface NodeTextures {
  pos: THREE.DataTexture;
  nrm: THREE.DataTexture;
}

/** 给内置材质接上节点变形；frag 可以追加自定义的片元代码。 */
export function deformable<M extends THREE.Material>(mat: M, tex: NodeTextures, key: string, patch?: (s: THREE.WebGLProgramParametersWithUniforms) => void): M {
  mat.onBeforeCompile = (s) => {
    s.uniforms.tNodePos = { value: tex.pos };
    s.uniforms.tNodeNrm = { value: tex.nrm };
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\n' + VERT_HEAD)
      .replace('#include <beginnormal_vertex>', 'vec3 defP; vec3 objectNormal; deform(defP, objectNormal);')
      .replace('#include <begin_vertex>', s.vertexShader.includes('#include <beginnormal_vertex>') && !(mat instanceof THREE.MeshDepthMaterial) ? 'vec3 transformed = defP;' : 'vec3 transformed; { vec3 nn; deform(transformed, nn); }');
    s.fragmentShader = s.fragmentShader.replace(
      '#include <common>',
      `#include <common>
varying float vDamage;
varying float vDirt;
varying vec3 vRest;
float h31(vec3 p){ p=fract(p*0.1031); p+=dot(p,p.zyx+31.32); return fract((p.x+p.y)*p.z); }
float vnoise(vec3 p){ vec3 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(mix(h31(i),h31(i+vec3(1,0,0)),f.x),mix(h31(i+vec3(0,1,0)),h31(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(h31(i+vec3(0,0,1)),h31(i+vec3(1,0,1)),f.x),mix(h31(i+vec3(0,1,1)),h31(i+vec3(1,1,1)),f.x),f.y),f.z); }
float fbm(vec3 p){ return 0.55*vnoise(p)+0.28*vnoise(p*2.1+7.)+0.17*vnoise(p*4.3+13.); }
${mat instanceof THREE.MeshDepthMaterial ? '' : SKIN_HEAD}`,
    );
    if (!(mat instanceof THREE.MeshDepthMaterial)) skinUniforms(s);
    patch?.(s);
  };
  mat.customProgramCacheKey = () => 'deform-' + key;
  return mat;
}

export function nodeTexture(n: number): THREE.DataTexture {
  const h = Math.ceil(n / TEX_W);
  const t = new THREE.DataTexture(new Float32Array(TEX_W * h * 4), TEX_W, h, THREE.RGBAFormat, THREE.FloatType);
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}
