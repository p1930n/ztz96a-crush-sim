/**
 * 砖墙：一块块砌体，每块是一个刚性簇，块与块之间用会断的灰缝连着。
 * 车和坦克推得动它，倒下来的砖块会互相堆叠，也会压在车上。
 */
import { SUBSTEP } from '../spec';
import type { Range, SoftBody, SoftBuilder } from './softbody';

export interface WallSpec {
  /** 墙的内侧面（朝 -x）所在的 x，和墙中间的 z */
  x: number;
  z: number;
  width: number;
  rows: number;
}
/** 一块砌体：长 0.5 m（两块砖）、高 0.4 m（六皮）、厚 0.24 m */
export const BLOCK = { l: 0.5, h: 0.4, t: 0.24 } as const;
const DENSITY = 1800; // 砖砌体 kg/m³
const GAP = 0.006;
/** 灰缝每个连接点的抗拉力 (N)。墙面被推出去时主要靠它撑着 [估算] */
const MORTAR = 2600;
/** 竖缝砂浆往往不饱满，比横缝弱 [估算] */
const HEAD = 0.45;
/** 每个节点扛多大力就压碎 (N) [估算] */
const CRUMBLE = 7000;
const PER = 12;
const SKIN = 0.012;

export interface BlockBuild {
  n0: number;
  /** 静止中心、半长（x 厚、y 高、z 长） */
  at: [number, number, number];
  half: [number, number, number];
}
export interface WallBuild {
  spec: WallSpec;
  range: Range;
  /** 砌体节点的范围（不含埋在地里的锚点） */
  n1: number;
  blocks: BlockBuild[];
}

/** 节点顺序：x(-,+) → y(-,+) → z(-,0,+)。中间那排让错缝砌的上下两皮能对上。 */
export function buildWall(b: SoftBuilder, spec: WallSpec): WallBuild {
  const range = b.mark();
  const blocks: BlockBuild[] = [];
  const row: BlockBuild[][] = [];
  const x = spec.x + BLOCK.t / 2;
  for (let r = 0; r < spec.rows; r++) {
    row.push([]);
    let z = spec.z - spec.width / 2;
    const end = spec.z + spec.width / 2;
    while (z < end - 0.01) {
      const l = r % 2 && row[r].length === 0 ? BLOCK.l / 2 : Math.min(BLOCK.l, end - z);
      const half: [number, number, number] = [BLOCK.t / 2, BLOCK.h / 2 - GAP / 2, l / 2 - GAP / 2];
      const at: [number, number, number] = [x, GAP + BLOCK.h * (r + 0.5), z + l / 2];
      const n0 = b.n;
      const kg = (DENSITY * BLOCK.t * BLOCK.h * l) / PER;
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 0, 1]) b.node(at[0] + sx * half[0], at[1] + sy * half[1], at[2] + sz * half[2], kg);
      const nodes = Array.from({ length: PER }, (_, i) => n0 + i);
      b.clusters.push({ nodes, cap: nodes.map(() => CRUMBLE), stiff: 1, soften: 0.06, residual: 0.35 });
      const bl = { n0, at, half };
      blocks.push(bl);
      row[r].push(bl);
      z += l;
    }
  }
  const n1 = b.n;
  // 灰缝：左右相邻、上下相邻的节点就近相连
  const link = (p: BlockBuild, q: BlockBuild, k = 1) => {
    for (let i = 0; i < PER; i++)
      for (let j = 0; j < PER; j++) if (b.dist(p.n0 + i, q.n0 + j) < GAP * 2.5) b.addBeam(p.n0 + i, q.n0 + j, 4e7, MORTAR * k, 1.6, 0.2);
  };
  row.forEach((bs, r) =>
    bs.forEach((p, i) => {
      if (bs[i + 1]) link(p, bs[i + 1], HEAD);
      for (const q of row[r + 1] ?? []) if (Math.abs(q.at[2] - p.at[2]) < BLOCK.l) link(p, q);
      // 最下一皮砌在基础上
      if (r === 0)
        for (const k of [0, 1, 2, 6, 7, 8]) {
          const n = p.n0 + k;
          b.addBeam(n, b.node(b.pos[3 * n], -0.006, b.pos[3 * n + 2], 0), 4e7, MORTAR * 1.5, 1.6, 0.2);
        }
    }),
  );
  b.close(range);
  return { spec, range, n1, blocks };
}

/** 砖块（按长方体算）与其他节点的接触：车的节点、别的砖块的角。 */
export class BlockContacts {
  private list: Int32Array[];
  private n: Int32Array;
  // 每块的中心、三条轴、半长
  private c: Float64Array;
  private a: Float64Array;
  private h: Float64Array;
  private w = new Float64Array(PER);

  constructor(readonly wall: WallBuild) {
    const n = wall.blocks.length;
    this.list = Array.from({ length: n }, () => new Int32Array(1400));
    this.n = new Int32Array(n);
    this.c = new Float64Array(3 * n);
    this.a = new Float64Array(9 * n);
    this.h = new Float64Array(3 * n);
  }

  /** 由 12 个节点求这一块现在的位置和姿态 */
  private frame(b: SoftBody, i: number) {
    const { p } = b;
    const { c, a, h } = this;
    const n0 = this.wall.blocks[i].n0;
    for (let k = 0; k < 3; k++) {
      let s = 0,
        x = 0,
        y = 0,
        z = 0;
      for (let j = 0; j < PER; j++) {
        const v = p[3 * (n0 + j) + k];
        s += v;
        x += j < 6 ? -v : v;
        y += j % 6 < 3 ? -v : v;
        z += j % 3 === 0 ? -v : j % 3 === 2 ? v : 0;
      }
      c[3 * i + k] = s / PER;
      a[9 * i + k] = x / PER;
      a[9 * i + 3 + k] = y / PER;
      a[9 * i + 6 + k] = z / 8;
    }
    for (let k = 0; k < 3; k++) {
      const o = 9 * i + 3 * k;
      const l = Math.hypot(a[o], a[o + 1], a[o + 2]) || 1e-6;
      h[3 * i + k] = l;
      a[o] /= l;
      a[o + 1] /= l;
      a[o + 2] /= l;
    }
  }

  /** 找出每块附近的节点，隔几个子步做一次 */
  broad(b: SoftBody, cars: Range[]) {
    const { p, w } = b;
    const { blocks } = this.wall;
    const { c } = this;
    let x0 = Infinity,
      y1 = 0;
    for (let i = 0; i < blocks.length; i++) {
      this.frame(b, i);
      this.n[i] = 0;
      x0 = Math.min(x0, c[3 * i]);
      y1 = Math.max(y1, c[3 * i + 1]);
    }
    const reach = 0.42,
      r2 = reach * reach;
    const put = (i: number, j: number) => {
      if (this.n[i] < 1400) this.list[i][this.n[i]++] = j;
    };
    for (const r of cars)
      for (let j = r.n0; j < r.n1; j++) {
        if (w[j] === 0 || p[3 * j] < x0 - reach) continue;
        for (let i = 0; i < blocks.length; i++) {
          const dx = p[3 * j] - c[3 * i],
            dy = p[3 * j + 1] - c[3 * i + 1],
            dz = p[3 * j + 2] - c[3 * i + 2];
          if (dx * dx + dy * dy + dz * dz < r2) put(i, j);
        }
      }
    for (let i = 0; i < blocks.length; i++)
      for (let k = 0; k < blocks.length; k++) {
        if (i === k) continue;
        const d = Math.hypot(c[3 * i] - c[3 * k], c[3 * i + 1] - c[3 * k + 1], c[3 * i + 2] - c[3 * k + 2]);
        if (d < 0.72) for (let j = 0; j < PER; j++) put(i, blocks[k].n0 + j);
      }
  }

  solve(b: SoftBody) {
    const { p, q, w } = b;
    const { blocks } = this.wall;
    const { c, a, h, w: wt } = this;
    const l = [0, 0, 0];
    for (let i = 0; i < blocks.length; i++) {
      const n = this.n[i];
      if (!n) continue;
      this.frame(b, i);
      const n0 = blocks[i].n0;
      const o = 9 * i;
      for (let s = 0; s < n; s++) {
        const j = 3 * this.list[i][s];
        const dx = p[j] - c[3 * i],
          dy = p[j + 1] - c[3 * i + 1],
          dz = p[j + 2] - c[3 * i + 2];
        let best = Infinity,
          ax = 0;
        let out = false;
        for (let k = 0; k < 3; k++) {
          l[k] = dx * a[o + 3 * k] + dy * a[o + 3 * k + 1] + dz * a[o + 3 * k + 2];
          const e = h[3 * i + k] + SKIN - Math.abs(l[k]);
          if (e <= 0) {
            out = true;
            break;
          }
          if (e < best) {
            best = e;
            ax = k;
          }
        }
        if (out) continue;
        const sg = l[ax] > 0 ? 1 : -1;
        const nx = a[o + 3 * ax] * sg,
          ny = a[o + 3 * ax + 1] * sg,
          nz = a[o + 3 * ax + 2] * sg;
        // 接触点落在 12 个节点之间，按位置分摊
        const u = Math.max(-1, Math.min(1, l[0] / h[3 * i])),
          v = Math.max(-1, Math.min(1, l[1] / h[3 * i + 1])),
          t = Math.max(-1, Math.min(1, l[2] / h[3 * i + 2]));
        let W = w[j / 3];
        let rx = p[j] - q[j],
          ry = p[j + 1] - q[j + 1],
          rz = p[j + 2] - q[j + 2];
        for (let k = 0; k < PER; k++) {
          const f = (k < 6 ? 1 - u : 1 + u) * (k % 6 < 3 ? 1 - v : 1 + v) * 0.25 * (k % 3 === 0 ? Math.max(0, -t) : k % 3 === 2 ? Math.max(0, t) : 1 - Math.abs(t));
          wt[k] = f;
          const m = 3 * (n0 + k);
          W += f * f * w[n0 + k];
          rx -= f * (p[m] - q[m]);
          ry -= f * (p[m + 1] - q[m + 1]);
          rz -= f * (p[m + 2] - q[m + 2]);
        }
        const d = Math.min(best, 0.02);
        const lam = d / W;
        let vn = rx * nx + ry * ny + rz * nz;
        rx -= vn * nx;
        ry -= vn * ny;
        rz -= vn * nz;
        const slip = Math.hypot(rx, ry, rz);
        const fr = slip > 1e-9 ? Math.min(1, (0.6 * d) / slip) / W : 0;
        const ix = nx * lam - rx * fr,
          iy = ny * lam - ry * fr,
          iz = nz * lam - rz * fr;
        const wj = w[j / 3];
        p[j] += ix * wj;
        p[j + 1] += iy * wj;
        p[j + 2] += iz * wj;
        // 几乎不回弹：分离速度过大的部分从上一步位置里扣掉
        vn = Math.max(0, vn + d - 0.4 * SUBSTEP);
        q[j] += nx * vn * wj / W;
        q[j + 1] += ny * vn * wj / W;
        q[j + 2] += nz * vn * wj / W;
        for (let k = 0; k < PER; k++) {
          const g = wt[k] * w[n0 + k];
          if (g === 0) continue;
          const m = 3 * (n0 + k);
          p[m] -= ix * g;
          p[m + 1] -= iy * g;
          p[m + 2] -= iz * g;
          q[m] -= (nx * vn * g) / W;
          q[m + 1] -= (ny * vn * g) / W;
          q[m + 2] -= (nz * vn * g) / W;
        }
      }
    }
  }
}
