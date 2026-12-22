/** 坦克建模用的几何小工具：全部输出不带索引、只有 position/normal 的几何体，方便合并。 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export type XY = [number, number];

export function plain(g: THREE.BufferGeometry, flat = false): THREE.BufferGeometry {
  const o = g.index ? g.toNonIndexed() : g;
  for (const k of Object.keys(o.attributes)) if (k !== 'position' && k !== 'normal') o.deleteAttribute(k);
  if (flat || !o.attributes.normal) o.computeVertexNormals();
  o.morphAttributes = {};
  return o;
}

export const merge = (gs: THREE.BufferGeometry[]) => mergeGeometries(gs.map((g) => plain(g)), false)!;

/** 倒角方块。倒角边能接住高光，装甲板才不像积木。 */
export function box(sx: number, sy: number, sz: number, c = 0.012): THREE.BufferGeometry {
  const hx = sx / 2,
    hy = sy / 2,
    hz = sz / 2;
  c = Math.min(c, hx * 0.9, hy * 0.9, hz * 0.9);
  const v: number[] = [];
  const quad = (a: number[], b: number[], d: number[], e: number[]) => v.push(...a, ...b, ...d, ...a, ...d, ...e);
  const pt = (ax: number, s: number[], full: number) => {
    const p = [s[0] * hx, s[1] * hy, s[2] * hz];
    for (let i = 0; i < 3; i++) if (i !== full) p[i] -= s[i] * c;
    void ax;
    return p;
  };
  for (let ax = 0; ax < 3; ax++)
    for (const s of [1, -1]) {
      const u = (ax + 1) % 3,
        w = (ax + 2) % 3;
      const corner = (a: number, b: number) => {
        const q = [0, 0, 0];
        q[ax] = s;
        q[u] = a;
        q[w] = b;
        return pt(ax, q, ax);
      };
      const f = [corner(1, 1), corner(-1, 1), corner(-1, -1), corner(1, -1)];
      if (s > 0) quad(f[0], f[1], f[2], f[3]);
      else quad(f[0], f[3], f[2], f[1]);
    }
  for (let ax = 0; ax < 3; ax++) {
    const u = (ax + 1) % 3,
      w = (ax + 2) % 3;
    for (const a of [1, -1])
      for (const b of [1, -1]) {
        const mk = (e: number, full: number) => {
          const q = [0, 0, 0];
          q[ax] = e;
          q[u] = a;
          q[w] = b;
          return pt(0, q, full);
        };
        const p = [mk(-1, u), mk(1, u), mk(1, w), mk(-1, w)];
        if (a * b > 0) quad(p[0], p[1], p[2], p[3]);
        else quad(p[0], p[3], p[2], p[1]);
      }
  }
  for (const a of [1, -1])
    for (const b of [1, -1])
      for (const d of [1, -1]) {
        const q = [a, b, d];
        const t = [pt(0, q, 0), pt(0, q, 1), pt(0, q, 2)];
        v.push(...(a * b * d > 0 ? [...t[0], ...t[1], ...t[2]] : [...t[0], ...t[2], ...t[1]]));
      }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  return g;
}

/** 不倒角的方块（12 个三角形）：数量多、又小得看不出棱边的地方用 */
export const brick = (sx: number, sy: number, sz: number) => plain(new THREE.BoxGeometry(sx, sy, sz));

export const at = (g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
  const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')).setPosition(x, y, z);
  return g.applyMatrix4(m);
};

/** 侧面轮廓沿 z 拉伸，带小倒角。 */
export function prism(profile: XY[], z0: number, z1: number, bevel = 0.01): THREE.BufferGeometry {
  const s = new THREE.Shape(profile.map(([x, y]) => new THREE.Vector2(x, y)));
  const g = new THREE.ExtrudeGeometry(s, {
    depth: z1 - z0 - 2 * bevel,
    bevelEnabled: bevel > 0,
    bevelSize: bevel,
    bevelThickness: bevel,
    bevelOffset: -bevel,
    bevelSegments: 1,
    steps: 1,
  });
  return plain(g.translate(0, 0, z0 + bevel), true);
}

/** 若干层水平轮廓放样。每层顶点数相同，(x,z) 逆时针。 */
export function loft(layers: { y: number | number[]; p: XY[] }[], capBottom = true): THREE.BufferGeometry {
  const v: number[] = [];
  const P = (l: { y: number | number[]; p: XY[] }, i: number) => {
    const k = i % l.p.length;
    return [l.p[k][0], typeof l.y === 'number' ? l.y : l.y[k], l.p[k][1]];
  };
  for (let a = 0; a + 1 < layers.length; a++)
    for (let i = 0; i < layers[a].p.length; i++) {
      const b0 = P(layers[a], i),
        b1 = P(layers[a], i + 1),
        t0 = P(layers[a + 1], i),
        t1 = P(layers[a + 1], i + 1);
      v.push(...b0, ...t0, ...t1, ...b0, ...t1, ...b1);
    }
  const cap = (l: { y: number | number[]; p: XY[] }, up: boolean) => {
    const tri = THREE.ShapeUtils.triangulateShape(
      l.p.map(([x, z]) => new THREE.Vector2(x, z)),
      [],
    );
    for (const [a, b, c] of tri) v.push(...P(l, a), ...(up ? [...P(l, c), ...P(l, b)] : [...P(l, b), ...P(l, c)]));
  };
  cap(layers[layers.length - 1], true);
  if (capBottom) cap(layers[0], false);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  return g;
}

/** 沿 x 轴的圆柱 */
export const rodX = (r0: number, r1: number, len: number, seg = 24) => plain(new THREE.CylinderGeometry(r0, r1, len, seg).rotateZ(-Math.PI / 2));
/** 沿 z 轴的圆柱 */
export const rodZ = (r0: number, r1: number, len: number, seg = 24) => plain(new THREE.CylinderGeometry(r0, r1, len, seg).rotateX(Math.PI / 2));
export const rodY = (r0: number, r1: number, len: number, seg = 24) => plain(new THREE.CylinderGeometry(r0, r1, len, seg));

/** 两点之间的细杆 */
export function bar(a: [number, number, number], b: [number, number, number], r: number, seg = 6): THREE.BufferGeometry {
  const A = new THREE.Vector3(...a),
    B = new THREE.Vector3(...b);
  const d = B.clone().sub(A);
  const g = plain(new THREE.CylinderGeometry(r, r, d.length(), seg));
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize()));
  return g.translate(...A.add(B).multiplyScalar(0.5).toArray());
}

/** 旋转体，轴沿 z。profile: [半径, z] */
export function latheZ(profile: XY[], seg = 36, flat = false): THREE.BufferGeometry {
  return plain(new THREE.LatheGeometry(profile.map(([r, z]) => new THREE.Vector2(r, z)), seg).rotateX(Math.PI / 2), flat);
}
