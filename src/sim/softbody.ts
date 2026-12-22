/**
 * 弹塑性可变形体求解器（XPBD，小步长，每步一次迭代）。
 *
 * 三类约束：
 *   edge  板材面内：几乎不可伸长，应变超过屈服值后静止长度永久改变，再大就撕裂。
 *   bend  板材弯曲：两个相邻三角形的二面角，超过屈服角后留下永久折痕。
 *   beam  离散连接件（悬挂臂、铰链、机爪垫…）：刚度 N/m，屈服力 N，拉过头会断。
 *
 * 整体刚度由 cluster（弹塑性形状匹配）提供：一簇节点作为整体去拟合一个刚体姿态，
 * 每个节点被拉回自己应在的位置，但拉力不超过它的屈服力；超过就地发生塑性流动。
 * 这样一次迭代就能把力传遍整个车身，车站得稳，压上去又会按屈服力溃塌。
 */
import { G, SUBSTEP } from '../spec';

export interface Range {
  n0: number;
  n1: number;
  e0: number;
  e1: number;
  h0: number;
  h1: number;
  b0: number;
  b1: number;
  c0: number;
  c1: number;
}

export interface ClusterDef {
  nodes: number[];
  /** 每个节点能承受的力 (N) */
  cap: number[];
  /** 每个子步向目标靠拢的比例 */
  stiff: number;
  /** 塑性位移达到这个长度后，承载力降到 residual */
  soften: number;
  residual: number;
  /** 每个节点所在板的法线轴（0=x 1=y 2=z，-1 不区分）。薄板沿法线方向只有弯曲抗力，比面内弱得多 */
  axis?: number[];
}
/** 薄板法线方向的承载力相对面内的比例。 */
const OUT_OF_PLANE = 0.35;
/** 板材反复弯折会疲劳断裂：越过软化段后，再累计这么长的塑性位移（米）就几乎不承力。 */
const FATIGUE = 0.9;
const FATIGUE_MIN = 0.05;
const WEAK = 1 / (OUT_OF_PLANE * OUT_OF_PLANE) - 1;

/** 建模阶段用普通数组，方便追加。 */
export class SoftBuilder {
  pos: number[] = [];
  mass: number[] = [];
  edge: number[] = []; // a, b
  edgeP: number[] = []; // yield(m), break(m), stiffness
  bend: number[] = []; // a, b, c, d
  bendP: number[] = []; // stiffness, yieldSin
  beam: number[] = []; // a, b
  beamP: number[] = []; // k(N/m), Fy(N), breakStrain, minRatio
  clusters: ClusterDef[] = [];
  private seen = new Set<number>();

  get n() {
    return this.mass.length;
  }
  node(x: number, y: number, z: number, m: number): number {
    this.pos.push(x, y, z);
    this.mass.push(m);
    return this.mass.length - 1;
  }
  dist(a: number, b: number): number {
    const p = this.pos;
    return Math.hypot(p[3 * a] - p[3 * b], p[3 * a + 1] - p[3 * b + 1], p[3 * a + 2] - p[3 * b + 2]);
  }
  private fresh(a: number, b: number): boolean {
    if (a === b) return false;
    const key = a < b ? a * 65536 + b : b * 65536 + a;
    if (this.seen.has(key)) return false;
    this.seen.add(key);
    return true;
  }
  addEdge(a: number, b: number, yieldM: number, breakM: number, stiff = 1) {
    if (!this.fresh(a, b)) return;
    this.edge.push(a, b);
    this.edgeP.push(yieldM, breakM, stiff);
  }
  addBeam(a: number, b: number, k: number, fy: number, breakStrain: number, minRatio = 0.3) {
    if (!this.fresh(a, b)) return;
    this.beam.push(a, b);
    this.beamP.push(k, fy, breakStrain, minRatio);
  }
  addBend(a: number, b: number, c: number, d: number, stiff: number, yieldSin: number) {
    this.bend.push(a, b, c, d);
    this.bendP.push(stiff, yieldSin);
  }
  mark(): Range {
    const r = { n0: this.n, e0: this.edge.length / 2, h0: this.bend.length / 4, b0: this.beam.length / 2, c0: this.clusters.length };
    return { ...r, n1: r.n0, e1: r.e0, h1: r.h0, b1: r.b0, c1: r.c0 };
  }
  close(r: Range): Range {
    r.n1 = this.n;
    r.e1 = this.edge.length / 2;
    r.h1 = this.bend.length / 4;
    r.b1 = this.beam.length / 2;
    r.c1 = this.clusters.length;
    return r;
  }
}

/** 自碰撞候选对的重建间隔（子步）。 */
export const PAIR_EVERY = 8;
/** 自碰撞时节点的等效厚度。 */
export const CONTACT_D = 0.042;
const MARGIN = 0.03;
/** 板料面内塑性流动的速率（每子步消化超限应变的比例）。太快会像软糖一样断开，拽不动周围结构。 */
const FLOW = 0.025;

export class SoftBody {
  readonly n: number;
  readonly p: Float64Array;
  readonly q: Float64Array; // 上一子步位置
  readonly v: Float64Array;
  readonly m: Float64Array;
  readonly w: Float64Array;
  readonly rest: Float64Array;
  readonly damage: Float32Array;
  readonly dirt: Float32Array;
  /** 已经和车断开、很轻的碎片：不让旁边的重零件把它顶飞 */
  readonly loose: Uint8Array;

  readonly eA: Int32Array;
  readonly eB: Int32Array;
  readonly eL: Float64Array;
  readonly eL0: Float64Array;
  readonly eY: Float64Array;
  readonly eX: Float64Array;
  readonly eS: Float64Array;
  readonly eOn: Uint8Array;

  readonly hN: Int32Array;
  readonly hR: Float64Array; // 静止 sin
  readonly hI: Float64Array; // 1/(边长·两高)
  readonly hS: Float64Array;
  readonly hY: Float64Array;
  readonly hOn: Uint8Array;
  /** 每条边对应的折边约束，-1 表示没有；边撕裂后折边也失效 */
  readonly eH: Int32Array;

  readonly bA: Int32Array;
  readonly bB: Int32Array;
  readonly bL: Float64Array;
  readonly bL0: Float64Array;
  readonly bAl: Float64Array; // 1/(k h²)
  readonly bF: Float64Array; // Fy h²
  readonly bX: Float64Array;
  readonly bMin: Float64Array;
  readonly bLam: Float64Array;
  readonly bOn: Uint8Array;

  readonly clusters: Cluster[];

  /** 塑性变形耗掉的能量（J），以及本帧断裂数量。 */
  dissipated = 0;
  broken = 0;

  private pairs = new Int32Array(1 << 17);
  private pairD = new Float32Array(1 << 16);
  private nPairs = 0;
  private root?: Int32Array;
  private hashHead: Int32Array;
  private hashNext: Int32Array;

  constructor(b: SoftBuilder) {
    const n = (this.n = b.n);
    this.p = Float64Array.from(b.pos);
    this.q = this.p.slice();
    this.rest = this.p.slice();
    this.v = new Float64Array(3 * n);
    this.m = Float64Array.from(b.mass);
    this.w = this.m.map((m) => (m > 0 ? 1 / m : 0));
    this.damage = new Float32Array(n);
    this.dirt = new Float32Array(n);
    this.loose = new Uint8Array(n);

    const ne = b.edge.length / 2;
    this.eA = new Int32Array(ne);
    this.eB = new Int32Array(ne);
    this.eL = new Float64Array(ne);
    this.eY = new Float64Array(ne);
    this.eX = new Float64Array(ne);
    this.eS = new Float64Array(ne);
    this.eOn = new Uint8Array(ne).fill(1);
    for (let i = 0; i < ne; i++) {
      this.eA[i] = b.edge[2 * i];
      this.eB[i] = b.edge[2 * i + 1];
      this.eL[i] = b.dist(this.eA[i], this.eB[i]);
      this.eY[i] = b.edgeP[3 * i];
      this.eX[i] = b.edgeP[3 * i + 1];
      this.eS[i] = b.edgeP[3 * i + 2];
    }
    this.eL0 = this.eL.slice();

    const nh = b.bend.length / 4;
    this.hN = Int32Array.from(b.bend);
    this.hR = new Float64Array(nh);
    this.hI = new Float64Array(nh);
    this.hS = new Float64Array(nh);
    this.hY = new Float64Array(nh);
    this.hOn = new Uint8Array(nh).fill(1);
    for (let i = 0; i < nh; i++) {
      const [a, bb, c, d] = [0, 1, 2, 3].map((k) => this.hN[4 * i + k]);
      const e = b.dist(a, bb);
      const height = (o: number) => {
        const s1 = b.dist(a, o),
          s2 = b.dist(bb, o);
        const s = (e + s1 + s2) / 2;
        return (2 * Math.sqrt(Math.max(1e-12, s * (s - e) * (s - s1) * (s - s2)))) / e;
      };
      this.hI[i] = 1 / (e * height(c) * height(d));
      this.hR[i] = this.volume(a, bb, c, d) * this.hI[i];
      this.hS[i] = b.bendP[2 * i];
      this.hY[i] = b.bendP[2 * i + 1];
    }

    this.eH = new Int32Array(ne).fill(-1);
    const byKey = new Map<number, number>();
    const key = (a: number, c: number) => (a < c ? a * 65536 + c : c * 65536 + a);
    for (let i = 0; i < nh; i++) byKey.set(key(this.hN[4 * i], this.hN[4 * i + 1]), i);
    for (let i = 0; i < ne; i++) this.eH[i] = byKey.get(key(this.eA[i], this.eB[i])) ?? -1;

    const nb = b.beam.length / 2;
    const h2 = SUBSTEP * SUBSTEP;
    this.bA = new Int32Array(nb);
    this.bB = new Int32Array(nb);
    this.bL = new Float64Array(nb);
    this.bAl = new Float64Array(nb);
    this.bF = new Float64Array(nb);
    this.bX = new Float64Array(nb);
    this.bMin = new Float64Array(nb);
    this.bLam = new Float64Array(nb);
    this.bOn = new Uint8Array(nb).fill(1);
    for (let i = 0; i < nb; i++) {
      this.bA[i] = b.beam[2 * i];
      this.bB[i] = b.beam[2 * i + 1];
      this.bL[i] = b.dist(this.bA[i], this.bB[i]);
      this.bAl[i] = 1 / (b.beamP[4 * i] * h2);
      this.bF[i] = b.beamP[4 * i + 1] * h2;
      this.bX[i] = b.beamP[4 * i + 2];
      this.bMin[i] = b.beamP[4 * i + 3];
    }
    this.bL0 = this.bL.slice();

    this.clusters = b.clusters.map((c) => new Cluster(this, c));

    this.hashHead = new Int32Array(1 << 14);
    this.hashNext = new Int32Array(n);
  }

  private volume(a: number, b: number, c: number, d: number): number {
    const p = this.p;
    const ax = p[3 * a],
      ay = p[3 * a + 1],
      az = p[3 * a + 2];
    const bx = p[3 * b] - ax,
      by = p[3 * b + 1] - ay,
      bz = p[3 * b + 2] - az;
    const cx = p[3 * c] - ax,
      cy = p[3 * c + 1] - ay,
      cz = p[3 * c + 2] - az;
    const dx = p[3 * d] - ax,
      dy = p[3 * d + 1] - ay,
      dz = p[3 * d + 2] - az;
    return (by * cz - bz * cy) * dx + (bz * cx - bx * cz) * dy + (bx * cy - by * cx) * dz;
  }

  /** 预测位置：重力 + 惯性。 */
  predict(r: Range, h: number) {
    const { p, q, v, w } = this;
    const drag = 1 - 0.25 * h;
    for (let i = r.n0; i < r.n1; i++) {
      const k = 3 * i;
      q[k] = p[k];
      q[k + 1] = p[k + 1];
      q[k + 2] = p[k + 2];
      if (w[i] === 0) continue;
      p[k] += v[k] * drag * h;
      p[k + 1] += (v[k + 1] * drag - G * h) * h;
      p[k + 2] += v[k + 2] * drag * h;
    }
  }

  /** 弯曲约束变化慢，隔一个子步解一次就够，能省下可观的时间。 */
  solve(r: Range, step: number) {
    this.solveEdges(r.e0, r.e1);
    if ((step & 1) === 0) this.solveBends(r.h0, r.h1);
    this.solveBeams(r.b0, r.b1);
    for (let i = r.c0; i < r.c1; i++) this.clusters[i].solve(this);
  }

  private solveBeams(i0: number, i1: number) {
    const { p, w, bA, bB, bL, bL0, bAl, bF, bX, bMin, bLam, bOn } = this;
    const invH2 = 1 / (SUBSTEP * SUBSTEP);
    for (let i = i0; i < i1; i++) {
      if (bOn[i] === 0) continue;
      const ia = bA[i],
        ib = bB[i];
      const a = 3 * ia,
        b = 3 * ib;
      let dx = p[a] - p[b],
        dy = p[a + 1] - p[b + 1],
        dz = p[a + 2] - p[b + 2];
      const L = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (L < 1e-6) continue;
      const W = w[ia] + w[ib];
      const al = bAl[i];
      let lam = (bL[i] - L) / (W + al);
      const L0 = bL0[i];
      const min = bMin[i] * L0;
      // 压到底之后不再屈服
      if (bL[i] > min || lam < 0) {
        const fy = bF[i];
        if (lam > fy || lam < -fy) {
          lam = lam > 0 ? fy : -fy;
          let r = L + (W + al) * lam;
          if (r < min) r = min;
          this.dissipated += fy * Math.abs(r - bL[i]) * invH2;
          bL[i] = r;
          if (r > L0 * (1 + bX[i])) {
            bOn[i] = 0;
            this.broken++;
            continue;
          }
        }
      }
      bLam[i] = lam;
      const s = lam / L;
      dx *= s;
      dy *= s;
      dz *= s;
      const wa = w[ia],
        wb = w[ib];
      p[a] += dx * wa;
      p[a + 1] += dy * wa;
      p[a + 2] += dz * wa;
      p[b] -= dx * wb;
      p[b + 1] -= dy * wb;
      p[b + 2] -= dz * wb;
    }
  }

  private solveEdges(i0: number, i1: number) {
    const { p, w, eA, eB, eL, eL0, eY, eX, eS, eOn, damage } = this;
    for (let i = i0; i < i1; i++) {
      if (eOn[i] === 0) continue;
      const ia = eA[i],
        ib = eB[i];
      const a = 3 * ia,
        b = 3 * ib;
      const dx = p[a] - p[b],
        dy = p[a + 1] - p[b + 1],
        dz = p[a + 2] - p[b + 2];
      const l2 = dx * dx + dy * dy + dz * dz;
      const W = w[ia] + w[ib];
      if (W === 0) continue;
      const R = eL[i];
      // 小应变下 L-R ≈ (L²-R²)/(2R)，省掉开方
      const C = (l2 - R * R) / (R + R);
      const y = eY[i];
      if (C > y || C < -y) {
        const over = C > 0 ? C - y : C + y;
        const L0 = eL0[i];
        const step = over * FLOW;
        let r = R + (step > 0.3 * R ? 0.3 * R : step);
        if (r < 0.55 * L0) r = 0.55 * L0;
        const dr = r - R;
        eL[i] = r;
        const de = Math.abs(dr) / (L0 + 0.02);
        damage[ia] += de;
        damage[ib] += de;
        if (r - L0 > eX[i]) {
          this.cutEdge(i);
          continue;
        }
      }
      const s = ((R * R - l2) * eS[i]) / ((R * R + l2) * W);
      const sa = s * w[ia],
        sb = s * w[ib];
      p[a] += dx * sa;
      p[a + 1] += dy * sa;
      p[a + 2] += dz * sa;
      p[b] -= dx * sb;
      p[b + 1] -= dy * sb;
      p[b + 2] -= dz * sb;
    }
  }

  private solveBends(i0: number, i1: number) {
    const { p, w, hN, hR, hI, hS, hY, hOn, damage } = this;
    for (let i = i0; i < i1; i++) {
      if (hOn[i] === 0) continue;
      const ia = hN[4 * i],
        ib = hN[4 * i + 1],
        ic = hN[4 * i + 2],
        id = hN[4 * i + 3];
      const a = 3 * ia,
        b = 3 * ib,
        c = 3 * ic,
        d = 3 * id;
      const ax = p[a],
        ay = p[a + 1],
        az = p[a + 2];
      const bx = p[b] - ax,
        by = p[b + 1] - ay,
        bz = p[b + 2] - az;
      const cx = p[c] - ax,
        cy = p[c + 1] - ay,
        cz = p[c + 2] - az;
      const dx = p[d] - ax,
        dy = p[d + 1] - ay,
        dz = p[d + 2] - az;
      const gdx = by * cz - bz * cy,
        gdy = bz * cx - bx * cz,
        gdz = bx * cy - by * cx;
      let s = (gdx * dx + gdy * dy + gdz * dz) * hI[i];
      let C = s - hR[i];
      const y = hY[i];
      if (C > y || C < -y) {
        const over = C > 0 ? C - y : C + y;
        hR[i] += over * 0.2;
        const da = Math.abs(over) * 0.025;
        damage[ia] += da;
        damage[ib] += da;
        C -= over * 0.2;
      }
      const gbx = cy * dz - cz * dy,
        gby = cz * dx - cx * dz,
        gbz = cx * dy - cy * dx;
      const gcx = dy * bz - dz * by,
        gcy = dz * bx - dx * bz,
        gcz = dx * by - dy * bx;
      const gax = -gbx - gcx - gdx,
        gay = -gby - gcy - gdy,
        gaz = -gbz - gcz - gdz;
      const wa = w[ia],
        wb = w[ib],
        wc = w[ic],
        wd = w[id];
      const W =
        wa * (gax * gax + gay * gay + gaz * gaz) +
        wb * (gbx * gbx + gby * gby + gbz * gbz) +
        wc * (gcx * gcx + gcy * gcy + gcz * gcz) +
        wd * (gdx * gdx + gdy * gdy + gdz * gdz);
      if (W < 1e-14) continue;
      s = (-C * hS[i]) / (hI[i] * W);
      p[a] += gax * s * wa;
      p[a + 1] += gay * s * wa;
      p[a + 2] += gaz * s * wa;
      p[b] += gbx * s * wb;
      p[b + 1] += gby * s * wb;
      p[b + 2] += gbz * s * wb;
      p[c] += gcx * s * wc;
      p[c + 1] += gcy * s * wc;
      p[c + 2] += gcz * s * wc;
      p[d] += gdx * s * wd;
      p[d + 1] += gdy * s * wd;
      p[d + 2] += gdz * s * wd;
    }
  }

  /** 每隔几个子步重建一次可能相碰的节点对（均匀网格）。 */
  buildPairs(ranges: Range[]) {
    const { p, w, rest, hashNext, pairs, pairD } = this;
    const reach = CONTACT_D + MARGIN;
    const reach2 = reach * reach;
    const inv = 1 / reach;
    let x0 = Infinity,
      y0 = Infinity,
      z0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity,
      z1 = -Infinity;
    for (const r of ranges)
      for (let i = r.n0; i < r.n1; i++) {
        if (w[i] === 0) continue;
        const x = p[3 * i],
          y = p[3 * i + 1],
          z = p[3 * i + 2];
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
        if (z < z0) z0 = z;
        if (z > z1) z1 = z;
      }
    this.nPairs = 0;
    if (!(x1 > x0)) return;
    const ny = Math.floor((y1 - y0) * inv) + 3,
      nz = Math.floor((z1 - z0) * inv) + 3,
      nx = Math.floor((x1 - x0) * inv) + 3;
    const cells = nx * ny * nz;
    if (cells > 4e6) return; // 有碎片飞得极远，这一轮不处理碰撞
    if (this.hashHead.length < cells) this.hashHead = new Int32Array(Math.ceil(cells * 1.3));
    const head = this.hashHead;
    head.fill(-1, 0, cells);
    const cap = pairD.length;
    const sy = nz,
      sx = ny * nz;
    let np = 0;
    for (const r of ranges) {
      for (let i = r.n0; i < r.n1; i++) {
        if (w[i] === 0) continue;
        const k = 3 * i;
        const x = p[k],
          y = p[k + 1],
          z = p[k + 2];
        const c = (((x - x0) * inv + 1) | 0) * sx + (((y - y0) * inv + 1) | 0) * sy + (((z - z0) * inv + 1) | 0);
        for (let gx = -sx; gx <= sx; gx += sx)
          for (let gy = -sy; gy <= sy; gy += sy)
            for (let gz = -1; gz <= 1; gz++) {
              for (let j = head[c + gx + gy + gz]; j >= 0; j = hashNext[j]) {
                const l = 3 * j;
                const dx = p[l] - x,
                  dy = p[l + 1] - y,
                  dz = p[l + 2] - z;
                if (dx * dx + dy * dy + dz * dz > reach2) continue;
                let d = CONTACT_D;
                const rx = rest[l] - rest[k],
                  ry = rest[l + 1] - rest[k + 1],
                  rz = rest[l + 2] - rest[k + 2];
                const r2 = 0.64 * (rx * rx + ry * ry + rz * rz);
                if (r2 < d * d) {
                  // 原本就挨得很近（接缝两侧），不能把它们推开
                  if (r2 < 1.6e-5) continue;
                  d = Math.sqrt(r2);
                }
                if (np < cap) {
                  pairs[2 * np] = i;
                  pairs[2 * np + 1] = j;
                  pairD[np++] = d;
                }
              }
            }
        hashNext[i] = head[c];
        head[c] = i;
      }
    }
    this.nPairs = np;
  }

  solvePairs() {
    const { p, q, w, pairs, pairD } = this;
    for (let k = 0; k < this.nPairs; k++) {
      const i = pairs[2 * k],
        j = pairs[2 * k + 1];
      const a = 3 * i,
        b = 3 * j;
      const dx = p[a] - p[b],
        dy = p[a + 1] - p[b + 1],
        dz = p[a + 2] - p[b + 2];
      const d = pairD[k];
      const l2 = dx * dx + dy * dy + dz * dz;
      if (l2 >= d * d || l2 < 1e-12) continue;
      const W = w[i] + w[j];
      if (W === 0) continue;
      const L = Math.sqrt(l2);
      const s = (0.8 * (d - L)) / (L * W);
      // 板料之间的摩擦：消掉一部分相对位移，压实的残骸才不会散开
      const f = 0.25 / W;
      const rx = (p[a] - q[a] - p[b] + q[b]) * f,
        ry = (p[a + 1] - q[a + 1] - p[b + 1] + q[b + 1]) * f,
        rz = (p[a + 2] - q[a + 2] - p[b + 2] + q[b + 2]) * f;
      const wa = w[i],
        wb = w[j];
      p[a] += (dx * s - rx) * wa;
      p[a + 1] += (dy * s - ry) * wa;
      p[a + 2] += (dz * s - rz) * wa;
      p[b] -= (dx * s - rx) * wb;
      p[b + 1] -= (dy * s - ry) * wb;
      p[b + 2] -= (dz * s - rz) * wb;
    }
  }

  ground(r: Range, mu: number) {
    const { p, q, w } = this;
    for (let i = r.n0; i < r.n1; i++) {
      const k = 3 * i;
      const depth = 0.006 - p[k + 1];
      if (depth <= 0 || w[i] === 0) continue;
      p[k + 1] = 0.006;
      const dx = p[k] - q[k],
        dz = p[k + 2] - q[k + 2];
      const s = Math.sqrt(dx * dx + dz * dz);
      if (s < 1e-12) continue;
      const f = Math.min(1, (mu * depth) / s);
      p[k] -= dx * f;
      p[k + 2] -= dz * f;
    }
  }

  /** 由位移反推速度，返回最大速度的平方，用来判断能否休眠。 */
  finish(r: Range, h: number): number {
    const { p, q, v, w, loose } = this;
    const inv = 1 / h;
    let max = 0;
    for (let i = r.n0; i < r.n1; i++) {
      if (w[i] === 0) continue;
      const k = 3 * i;
      let vx = (p[k] - q[k]) * inv,
        vy = (p[k + 1] - q[k + 1]) * inv,
        vz = (p[k + 2] - q[k + 2]) * inv;
      const s2 = vx * vx + vy * vy + vz * vz;
      if (s2 > max) max = s2;
      const top = loose[i] ? 4 : 20;
      if (s2 > top * top) {
        const c = top / Math.sqrt(s2);
        vx *= c;
        vy *= c;
        vz *= c;
      }
      v[k] = vx;
      v[k + 1] = vy;
      v[k + 2] = vz;
    }
    return max;
  }

  cutEdge(i: number) {
    this.eOn[i] = 0;
    if (this.eH[i] >= 0) this.hOn[this.eH[i]] = 0;
    this.broken++;
  }

  /**
   * 沿着没断的边和杆件找连通块。板材簇里不再和该簇主体相连的碎片退出形状匹配，
   * 否则撕下来的铁皮会被"无形的手"托在半空。
   */
  detach(r: Range) {
    const { eA, eB, eOn, bA, bB, bOn, m, w } = this;
    const root = (this.root ??= new Int32Array(this.n));
    for (let i = r.n0; i < r.n1; i++) root[i] = i;
    const find = (i: number) => {
      while (root[i] !== i) i = root[i] = root[root[i]];
      return i;
    };
    const join = (a: number, b: number) => {
      const x = find(a),
        y = find(b);
      if (x !== y) root[x] = y;
    };
    for (let i = r.e0; i < r.e1; i++) if (eOn[i]) join(eA[i], eB[i]);
    for (let i = r.b0; i < r.b1; i++) if (bOn[i]) join(bA[i], bB[i]);
    for (let c = r.c0; c < r.c1; c++) {
      const { idx, axis } = this.clusters[c];
      if (axis === null) for (let k = 1; k < idx.length; k++) join(idx[0], idx[k]);
    }
    const mass = new Map<number, number>();
    for (let i = r.n0; i < r.n1; i++) mass.set(find(i), (mass.get(find(i)) ?? 0) + m[i]);
    for (let i = r.n0; i < r.n1; i++) this.loose[i] = mass.get(find(i))! < 0.3 ? 1 : 0;
    for (let c = r.c0; c < r.c1; c++) {
      const { idx, axis, on } = this.clusters[c];
      if (axis === null) continue;
      mass.clear();
      let main = -1,
        best = 0;
      for (let k = 0; k < idx.length; k++) {
        if (!on[k] || w[idx[k]] === 0) continue;
        const g = find(idx[k]);
        const s = (mass.get(g) ?? 0) + m[idx[k]];
        mass.set(g, s);
        if (s > best) {
          best = s;
          main = g;
        }
      }
      if (mass.size > 1) for (let k = 0; k < idx.length; k++) if (on[k] && find(idx[k]) !== main) on[k] = 0;
    }
  }

  /** 移除一段节点（钢化玻璃炸碎后整块消失）。 */
  removeNodes(n0: number, n1: number) {
    for (let i = n0; i < n1; i++) this.w[i] = 0;
    const dead = (i: number) => i >= n0 && i < n1;
    for (let i = 0; i < this.eA.length; i++) if (dead(this.eA[i]) || dead(this.eB[i])) this.eOn[i] = 0;
    for (let i = 0; i < this.bA.length; i++) if (dead(this.bA[i]) || dead(this.bB[i])) this.bOn[i] = 0;
    for (let i = 0; i < this.hOn.length; i++) if (dead(this.hN[4 * i])) this.hOn[i] = 0;
  }
}

/** 一簇节点的弹塑性形状匹配。 */
export class Cluster {
  readonly idx: Int32Array;
  readonly r: Float64Array; // 静止形状（会随塑性流动改变）
  readonly cap: Float64Array; // 屈服力 × h²
  readonly slip: Float64Array; // 累计塑性位移
  readonly stiff: number;
  readonly soften: number;
  readonly residual: number;
  readonly axis: Int8Array | null;
  /** 1 = 还属于这一簇；从主体上撕脱的节点置 0 */
  readonly on: Uint8Array;
  /** 当前姿态四元数 */
  q0 = 0;
  q1 = 0;
  q2 = 0;
  q3 = 1;

  /** 相对初始姿态绕竖轴转过的角度 */
  get turn(): number {
    const { q0, q1, q2, q3 } = this;
    return Math.atan2(2 * (q0 * q2 + q1 * q3), 1 - 2 * (q1 * q1 + q2 * q2));
  }

  constructor(b: SoftBody, d: ClusterDef) {
    this.idx = Int32Array.from(d.nodes);
    this.r = new Float64Array(3 * this.idx.length);
    this.idx.forEach((i, k) => {
      for (let a = 0; a < 3; a++) this.r[3 * k + a] = b.p[3 * i + a];
    });
    this.cap = Float64Array.from(d.cap, (f) => f * SUBSTEP * SUBSTEP);
    this.slip = new Float64Array(this.idx.length);
    this.stiff = d.stiff;
    this.soften = d.soften;
    this.residual = d.residual;
    this.axis = d.axis ? Int8Array.from(d.axis) : null;
    this.on = new Uint8Array(this.idx.length).fill(1);
  }

  solve(b: SoftBody) {
    const { idx, r, cap, slip, stiff, soften, residual, axis, on } = this;
    const { p, m, w, damage } = b;
    const n = idx.length;
    let M = 0,
      cx = 0,
      cy = 0,
      cz = 0,
      ox = 0,
      oy = 0,
      oz = 0;
    for (let k = 0; k < n; k++) {
      const i = idx[k];
      if (w[i] === 0 || on[k] === 0) continue;
      const mi = m[i];
      const a = 3 * i,
        c = 3 * k;
      M += mi;
      cx += mi * p[a];
      cy += mi * p[a + 1];
      cz += mi * p[a + 2];
      ox += mi * r[c];
      oy += mi * r[c + 1];
      oz += mi * r[c + 2];
    }
    if (M === 0) return;
    const iM = 1 / M;
    cx *= iM;
    cy *= iM;
    cz *= iM;
    ox *= iM;
    oy *= iM;
    oz *= iM;
    let a00 = 0,
      a01 = 0,
      a02 = 0,
      a10 = 0,
      a11 = 0,
      a12 = 0,
      a20 = 0,
      a21 = 0,
      a22 = 0;
    for (let k = 0; k < n; k++) {
      const i = idx[k];
      if (w[i] === 0 || on[k] === 0) continue;
      const mi = m[i];
      const a = 3 * i,
        c = 3 * k;
      const px = (p[a] - cx) * mi,
        py = (p[a + 1] - cy) * mi,
        pz = (p[a + 2] - cz) * mi;
      const rx = r[c] - ox,
        ry = r[c + 1] - oy,
        rz = r[c + 2] - oz;
      a00 += px * rx;
      a01 += px * ry;
      a02 += px * rz;
      a10 += py * rx;
      a11 += py * ry;
      a12 += py * rz;
      a20 += pz * rx;
      a21 += pz * ry;
      a22 += pz * rz;
    }
    // 由上一步的姿态出发迭代提取旋转（Müller 2016）
    let { q0, q1, q2, q3 } = this;
    let R00 = 1,
      R01 = 0,
      R02 = 0,
      R10 = 0,
      R11 = 1,
      R12 = 0,
      R20 = 0,
      R21 = 0,
      R22 = 1;
    for (let it = 0; it < 3; it++) {
      R00 = 1 - 2 * (q1 * q1 + q2 * q2);
      R01 = 2 * (q0 * q1 - q2 * q3);
      R02 = 2 * (q0 * q2 + q1 * q3);
      R10 = 2 * (q0 * q1 + q2 * q3);
      R11 = 1 - 2 * (q0 * q0 + q2 * q2);
      R12 = 2 * (q1 * q2 - q0 * q3);
      R20 = 2 * (q0 * q2 - q1 * q3);
      R21 = 2 * (q1 * q2 + q0 * q3);
      R22 = 1 - 2 * (q0 * q0 + q1 * q1);
      if (it === 2) break;
      const wx = R10 * a20 - R20 * a10 + R11 * a21 - R21 * a11 + R12 * a22 - R22 * a12;
      const wy = R20 * a00 - R00 * a20 + R21 * a01 - R01 * a21 + R22 * a02 - R02 * a22;
      const wz = R00 * a10 - R10 * a00 + R01 * a11 - R11 * a01 + R02 * a12 - R12 * a02;
      const den = Math.abs(R00 * a00 + R10 * a10 + R20 * a20 + R01 * a01 + R11 * a11 + R21 * a21 + R02 * a02 + R12 * a12 + R22 * a22) + 1e-9;
      const hx = (0.5 * wx) / den,
        hy = (0.5 * wy) / den,
        hz = (0.5 * wz) / den;
      const n0 = q0 + hx * q3 + hy * q2 - hz * q1;
      const n1 = q1 + hy * q3 + hz * q0 - hx * q2;
      const n2 = q2 + hz * q3 + hx * q1 - hy * q0;
      const n3 = q3 - hx * q0 - hy * q1 - hz * q2;
      const inv = 1 / Math.sqrt(n0 * n0 + n1 * n1 + n2 * n2 + n3 * n3);
      q0 = n0 * inv;
      q1 = n1 * inv;
      q2 = n2 * inv;
      q3 = n3 * inv;
    }
    this.q0 = q0;
    this.q1 = q1;
    this.q2 = q2;
    this.q3 = q3;

    let sx = 0,
      sy = 0,
      sz = 0;
    let work = 0;
    let yielded = false;
    for (let k = 0; k < n; k++) {
      const i = idx[k];
      if (w[i] === 0 || on[k] === 0) continue;
      const a = 3 * i,
        c = 3 * k;
      const rx = r[c] - ox,
        ry = r[c + 1] - oy,
        rz = r[c + 2] - oz;
      let dx = cx + R00 * rx + R01 * ry + R02 * rz - p[a],
        dy = cy + R10 * rx + R11 * ry + R12 * rz - p[a + 1],
        dz = cz + R20 * rx + R21 * ry + R22 * rz - p[a + 2];
      let d2 = dx * dx + dy * dy + dz * dz;
      const ax = axis === null ? -1 : axis[k];
      if (ax >= 0) {
        // 把法线分量按强度比放大后再和屈服力比较
        const t = ax === 0 ? R00 * dx + R10 * dy + R20 * dz : ax === 1 ? R01 * dx + R11 * dy + R21 * dz : R02 * dx + R12 * dy + R22 * dz;
        d2 += t * t * WEAK;
      }
      const u = slip[k];
      let hold = u < soften ? 1 - ((1 - residual) * u) / soften : residual;
      if (axis !== null && u > soften) hold *= Math.max(FATIGUE_MIN, 1 - (u - soften) / FATIGUE);
      const f = cap[k] * hold;
      const lim = (f * w[i]) / stiff; // 允许的弹性偏离
      if (d2 > lim * lim) {
        yielded = true;
        const d = Math.sqrt(d2);
        const over = d - lim;
        const e = over / d;
        // 静止形状跟着流动：转回簇的局部坐标
        const fx = -dx * e,
          fy = -dy * e,
          fz = -dz * e;
        r[c] += R00 * fx + R10 * fy + R20 * fz;
        r[c + 1] += R01 * fx + R11 * fy + R21 * fz;
        r[c + 2] += R02 * fx + R12 * fy + R22 * fz;
        const flow = Math.sqrt(fx * fx + fy * fy + fz * fz);
        slip[k] = u + flow;
        work += f * flow;
        damage[i] += flow * 0.6;
        dx += fx;
        dy += fy;
        dz += fz;
      }
      dx *= stiff;
      dy *= stiff;
      dz *= stiff;
      p[a] += dx;
      p[a + 1] += dy;
      p[a + 2] += dz;
      sx += m[i] * dx;
      sy += m[i] * dy;
      sz += m[i] * dz;
    }
    if (!yielded) return; // 没有屈服时合力自然为零
    b.dissipated += work / (SUBSTEP * SUBSTEP);
    // 屈服截断会让合力不为零，补回去以保持动量守恒
    sx *= iM;
    sy *= iM;
    sz *= iM;
    for (let k = 0; k < n; k++) {
      const i = idx[k];
      if (w[i] === 0 || on[k] === 0) continue;
      const a = 3 * i;
      p[a] -= sx;
      p[a + 1] -= sy;
      p[a + 2] -= sz;
    }
  }
}
