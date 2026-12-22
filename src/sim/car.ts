/**
 * 把一辆轿车搭成可计算的结构：外板 + 骨架 + 内饰和动力总成 + 车轮。
 * 物理线程用它做仿真，画面线程用同一份结果把精细网格绑到节点上。
 */
import { CAR } from '../spec';
import { triangulate, type Mesh2D, type Outline, type P2, polygon, rng } from '../geometry/mesh2d';
import { onSurface, PANELS, carNormal, type PanelDef, type V3 } from '../geometry/carShape';
import type { Range, SoftBuilder } from './softbody';

export type Tri = [number, number, number];

export interface PanelBuild {
  def: PanelDef;
  mesh: Mesh2D;
  /** 第一个节点编号；网格点 i 对应节点 n0+i */
  n0: number;
  tris: Tri[];
  range: Range;
}
export interface SheetBuild {
  name: string;
  tris: Tri[];
}
export interface BlockBuild {
  name: 'engine' | 'gearbox' | 'radiator' | 'dash' | 'seat' | 'bench';
  /** 表面四边形拆成的三角形，法线朝外 */
  tris: Tri[];
}
export interface WheelBuild {
  hubIn: number;
  hubOut: number;
  rimIn: number[];
  rimOut: number[];
  ringIn: number[];
  ringOut: number[];
  side: 1 | -1;
  /** 胎侧和胎面杆件的编号范围，爆胎时改它们的参数 */
  spokes: [number, number];
  hoop: [number, number];
}
export interface CarBuild {
  range: Range;
  panels: PanelBuild[];
  sheets: SheetBuild[];
  blocks: BlockBuild[];
  wheels: WheelBuild[];
}

export interface Placement {
  x: number;
  z: number;
  yaw: number;
}

/** 车身屈服力的总系数，用车顶压溃试验标定（见 tests/roof.test.ts）。 */
export const CAR_STRENGTH = { k: 3.4 };
const RIM = 9;
const RIM_R = 0.2;
const RING = 14;

type Attach = { node: number; name: string; boundary: boolean };

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V3) => Math.hypot(...a);

export function buildCar(b: SoftBuilder, spacing: number, at: Placement): CarBuild {
  const range = b.mark();
  const P = (i: number): V3 => [b.pos[3 * i], b.pos[3 * i + 1], b.pos[3 * i + 2]];
  const skin: Attach[] = [];
  const panels: PanelBuild[] = [];

  // ---- 板材 ----------------------------------------------------------
  function sheet(pts: V3[], tris: Tri[], areal: number, steel: { y: number; x: number; bend: number; bendY: number }): number {
    const n0 = b.n;
    const area = new Float64Array(pts.length);
    for (const t of tris) {
      const s = len(cross(sub(pts[t[1]], pts[t[0]]), sub(pts[t[2]], pts[t[0]]))) / 6;
      for (const i of t) area[i] += s;
    }
    pts.forEach((p, i) => b.node(p[0], p[1], p[2], Math.max(0.02, area[i] * areal)));
    const opposite = new Map<number, number>();
    for (const [i, j, k] of tris) {
      for (const [a, c, o] of [
        [i, j, k],
        [j, k, i],
        [k, i, j],
      ]) {
        const L = len(sub(pts[a], pts[c]));
        b.addEdge(n0 + a, n0 + c, steel.y * L, steel.x * L);
        const back = opposite.get(c * 65536 + a);
        if (back !== undefined) b.addBend(n0 + a, n0 + c, n0 + o, n0 + back, steel.bend, steel.bendY);
        else opposite.set(a * 65536 + c, o);
      }
    }
    return n0;
  }

  const STEEL = { y: 0.006, x: 0.34, bend: 0.55, bendY: 0.07 };
  const PLASTIC = { y: 0.012, x: 0.12, bend: 0.35, bendY: 0.14 };
  const GLASS = { y: 0.004, x: 0.5, bend: 0.8, bendY: 0.03 };

  PANELS.forEach((def, pi) => {
    const mesh = triangulate(def.outline, spacing * (def.scale ?? 1), 11 + pi);
    const pts = mesh.pts.map(([u, v]) => onSurface(def.domain, u, v));
    // 统一让法线朝车外
    const tris = mesh.tris.map((t): Tri => {
      const n = cross(sub(pts[t[1]], pts[t[0]]), sub(pts[t[2]], pts[t[0]]));
      const g = carNormal(...pts[t[0]]);
      return n[0] * g[0] + n[1] * g[1] + n[2] * g[2] > 0 ? t : [t[0], t[2], t[1]];
    });
    mesh.tris = tris;
    const r = b.mark();
    const steel = def.material === 'paint' ? (def.name.startsWith('bumper') ? PLASTIC : STEEL) : GLASS;
    const n0 = sheet(pts, tris, def.areal, steel);
    // A/C 柱、车顶边梁和门槛是多层板焊成的箱形梁
    if (def.name.startsWith('side')) pts.forEach((p, i) => (p[1] > 0.97 || p[1] < 0.3) && (b.mass[n0 + i] *= 3));
    b.close(r);
    const edge = new Set(mesh.boundary.flatMap((e) => [e.a, e.b]));
    pts.forEach((_, i) => skin.push({ node: n0 + i, name: def.name, boundary: edge.has(i) }));
    panels.push({ def, mesh, n0, tris: tris.map((t) => t.map((i) => i + n0) as Tri), range: r });
  });

  // ---- 接缝 ----------------------------------------------------------
  const isWindow = (n: string) => n.startsWith('window') || n === 'windshield' || n === 'backlight';
  const isOpening = (n: string) => n.startsWith('door') || n === 'hood' || n === 'trunk';
  const rim = skin.filter((s) => s.boundary);
  for (let i = 0; i < rim.length; i++) {
    const cand: [number, Attach][] = [];
    for (let j = 0; j < rim.length; j++) {
      if (rim[j].name === rim[i].name) continue;
      const d = b.dist(rim[i].node, rim[j].node);
      if (d < spacing * 0.75) cand.push([d, rim[j]]);
    }
    cand.sort((p, q) => p[0] - q[0]);
    for (const [, o] of cand.slice(0, 2)) {
      const glass = isWindow(rim[i].name) || isWindow(o.name);
      const loose = isOpening(rim[i].name) || isOpening(o.name);
      if (glass) b.addEdge(rim[i].node, o.node, 0.004, 0.03, 0.8);
      else if (loose) b.addEdge(rim[i].node, o.node, 0.003, 0.014, 0.5);
      else b.addEdge(rim[i].node, o.node, 0.003, 0.05, 0.9);
    }
  }

  // ---- 车身内部的板：地板、防火墙、轮罩、B 柱 ------------------------------
  const sheets: SheetBuild[] = [];
  const plates: Attach[] = [];
  function plate(name: string, outline: Outline, map: (p: P2) => V3, areal: number, h = 0.12) {
    const mesh = triangulate(outline, Math.max(h, spacing * 1.2), 101 + sheets.length);
    const pts = mesh.pts.map(map);
    const n0 = sheet(pts, mesh.tris, areal, STEEL);
    pts.forEach((_, i) => plates.push({ node: n0 + i, name, boundary: true }));
    sheets.push({ name, tris: mesh.tris.map((t) => t.map((i) => i + n0) as Tri) });
  }
  const w = 0.74,
    wi = 0.52;
  plate(
    'floor',
    {
      outer: polygon(
        [2.0, wi], [1.0, wi], [0.92, w], [-0.82, w], [-0.88, wi], [-1.66, wi], [-1.72, 0.62], [-2.12, 0.62],
        [-2.12, -0.62], [-1.72, -0.62], [-1.66, -wi], [-0.88, -wi], [-0.82, -w], [0.92, -w], [1.0, -wi], [2.0, -wi],
      ),
    },
    ([x, z]) => [x, (x < -1.0 ? 0.32 : x > 0.95 ? 0.24 : 0.22) + 0.07 * Math.exp(-((z / 0.12) ** 2)) * (Math.abs(x) < 0.95 ? 1 : 0), z],
    9,
  );
  plate('firewall', { outer: polygon([-0.7, 0.27], [0.7, 0.27], [0.7, 0.9], [-0.7, 0.9]) }, ([z, y]) => [0.96, y, z], 8);
  plate('bulkhead', { outer: polygon([-0.64, 0.34], [0.64, 0.34], [0.64, 0.97], [-0.64, 0.97]) }, ([z, y]) => [-1.24 - (y - 0.34) * 0.28, y, z], 6);
  for (const s of [1, -1] as const) {
    plate('apron', { outer: polygon([0.98, 0.26], [1.98, 0.26], [1.94, 0.68], [1.7, 0.78], [0.98, 0.84]) }, ([x, y]) => [x, y, s * (0.53 + 0.1 * Math.max(0, y - 0.55))], 9);
    plate('wheelhouse', { outer: polygon([-1.72, 0.32], [-0.86, 0.3], [-0.86, 0.6], [-1.0, 0.76], [-1.5, 0.8], [-1.72, 0.66]) }, ([x, y]) => [x, y, s * (0.55 + 0.1 * Math.max(0, y - 0.55))], 9);
    plate(
      'pillarB',
      { outer: polygon([-0.155, 0.27], [-0.055, 0.27], [-0.065, 1.36], [-0.145, 1.36]) },
      ([x, y]) => {
        const q = onSurface(s > 0 ? 'right' : 'left', x, y);
        return [x, y, q[2] - s * (y < 0.95 ? 0.07 : 0.035)];
      },
      12,
      0.09,
    );
  }

  /** 把 from 里的节点就近接到 to 上。 */
  function weld(from: Attach[], to: Attach[], reach: number, count: number, fy: number, brk: number) {
    for (const s of from) {
      const near = to
        .filter((t) => t.name !== s.name)
        .map((t): [number, number] => [b.dist(s.node, t.node), t.node])
        .filter(([d]) => d < reach)
        .sort((x, y) => x[0] - y[0])
        .slice(0, count);
      for (const [, f] of near) b.addBeam(s.node, f, 5e6, fy, brk, 0.3);
    }
  }
  const named = (re: RegExp) => skin.filter((s) => re.test(s.name));
  weld(plates, plates, 0.13, 2, 4000, 0.6);
  weld(plates, named(/^(side|fender|roof)/), 0.13, 2, 2500, 0.6);
  weld(named(/^bumper/).filter((s) => s.boundary), [...plates, ...named(/^(fender|side)/)], 0.16, 1, 700, 0.5);

  // 铰链和锁扣
  const bodyNodes = [...plates, ...named(/^(side|fender|roof|windshield|backlight)/)];
  const pin = (name: string, x: number, y: number, z: number, fy: number) => {
    const d = (i: number) => len(sub(P(i), [x, y, z]));
    const pickNear = (c: Attach[]) => c.map((s) => s.node).sort((p, q) => d(p) - d(q)).slice(0, 3);
    const mine = pickNear(skin.filter((s) => s.name === name));
    const theirs = pickNear(bodyNodes);
    for (const i of mine) for (const j of theirs) b.addBeam(i, j, 5e6, fy, 0.35, 0.4);
  };
  for (const s of [1, -1] as const) {
    const t = s > 0 ? 'R' : 'L';
    pin('doorF' + t, 0.9, 0.42, s * 0.86, 5e3);
    pin('doorF' + t, 0.9, 0.8, s * 0.86, 5e3);
    pin('doorF' + t, -0.09, 0.75, s * 0.84, 3.5e3);
    pin('doorR' + t, -0.12, 0.42, s * 0.84, 5e3);
    pin('doorR' + t, -0.12, 0.8, s * 0.84, 5e3);
    pin('doorR' + t, -0.98, 0.8, s * 0.86, 3.5e3);
    pin('hood', 0.98, 0.98, s * 0.66, 3e3);
    pin('trunk', -1.63, 1.07, s * 0.62, 2.5e3);
  }
  pin('hood', 2.1, 0.74, 0, 2.5e3);
  pin('tail', -2.2, 0.66, 0, 2.5e3);

  // ---- 体积件：发动机、座椅等。只在表面布点，内部由形状匹配簇撑住 ----------
  const blocks: BlockBuild[] = [];
  const cluster = (nodes: number[], cap: (i: number) => number, stiff: number, soften = 0.35, residual = 0.3, axis?: (i: number) => number) =>
    b.clusters.push({ nodes, cap: nodes.map(cap), stiff, soften, residual, axis: axis && nodes.map(axis) });
  function block(name: BlockBuild['name'], lo: V3, hi: V3, cells: V3, kg: number, cap: number | ((p: V3) => number), shape: (p: V3) => V3 = (p) => p): Attach[] {
    const [nx, ny, nz] = cells;
    const map = new Map<number, number>();
    const key = (i: number, j: number, l: number) => (i * 100 + j) * 100 + l;
    const total = (nx + 1) * (ny + 1) * (nz + 1) - Math.max(0, nx - 1) * Math.max(0, ny - 1) * Math.max(0, nz - 1);
    for (let i = 0; i <= nx; i++)
      for (let j = 0; j <= ny; j++)
        for (let l = 0; l <= nz; l++) {
          if (i > 0 && i < nx && j > 0 && j < ny && l > 0 && l < nz) continue;
          const p = shape([lo[0] + ((hi[0] - lo[0]) * i) / nx, lo[1] + ((hi[1] - lo[1]) * j) / ny, lo[2] + ((hi[2] - lo[2]) * l) / nz]);
          map.set(key(i, j, l), b.node(p[0], p[1], p[2], kg / total));
        }
    const id = (i: number, j: number, l: number) => map.get(key(i, j, l))!;
    const tris: Tri[] = [];
    const face = (p: number, q: number, r: number, s: number) => tris.push([p, q, r], [p, r, s]);
    for (let j = 0; j < ny; j++)
      for (let l = 0; l < nz; l++) {
        face(id(nx, j, l), id(nx, j + 1, l), id(nx, j + 1, l + 1), id(nx, j, l + 1));
        face(id(0, j, l), id(0, j, l + 1), id(0, j + 1, l + 1), id(0, j + 1, l));
      }
    for (let i = 0; i < nx; i++)
      for (let l = 0; l < nz; l++) {
        face(id(i, ny, l), id(i, ny, l + 1), id(i + 1, ny, l + 1), id(i + 1, ny, l));
        face(id(i, 0, l), id(i + 1, 0, l), id(i + 1, 0, l + 1), id(i, 0, l + 1));
      }
    for (let i = 0; i < nx; i++)
      for (let j = 0; j < ny; j++) {
        face(id(i, j, nz), id(i + 1, j, nz), id(i + 1, j + 1, nz), id(i, j + 1, nz));
        face(id(i, j, 0), id(i, j + 1, 0), id(i + 1, j + 1, 0), id(i + 1, j, 0));
      }
    blocks.push({ name, tris });
    const nodes = [...map.values()];
    cluster(nodes, (i) => (typeof cap === 'number' ? cap : cap(P(i))), cap === RIGID ? 1 : 0.6, 1, 1);
    return nodes.map((node) => ({ node, name, boundary: false }));
  }
  const mount = (ns: Attach[], to: Attach[], reach: number, links: number, fy: number) => {
    const c: [number, number, number][] = [];
    for (const s of ns) for (const t of to) {
      const d = b.dist(s.node, t.node);
      if (d < reach) c.push([d, s.node, t.node]);
    }
    c.sort((x, y) => x[0] - y[0]);
    const used = new Map<number, number>();
    let k = 0;
    for (const [, i, j] of c) {
      if (k >= links) break;
      if ((used.get(i) ?? 0) > 1 || (used.get(j) ?? 0) > 1) continue;
      used.set(i, (used.get(i) ?? 0) + 1);
      used.set(j, (used.get(j) ?? 0) + 1);
      b.addBeam(i, j, 5e6, fy, 0.5, 0.3);
      k++;
    }
  };
  const RIGID = 1e6;
  mount(block('engine', [1.14, 0.3, -0.33], [1.64, 0.8, 0.2], [5, 5, 5], 150, RIGID), plates, 0.3, 18, 6e3);
  mount(block('gearbox', [1.2, 0.27, 0.23], [1.52, 0.55, 0.43], [3, 3, 2], 50, RIGID), plates, 0.25, 12, 6e3);
  mount(block('radiator', [1.9, 0.3, -0.36], [1.95, 0.66, 0.36], [1, 4, 8], 12, 60), plates, 0.25, 10, 2e3);
  mount(block('dash', [0.52, 0.62, -0.64], [0.82, 0.88, 0.64], [3, 3, 11], 32, 180, ([x, y, z]) => [x + (y > 0.7 ? 0 : 0.08), y, z]), bodyNodes, 0.26, 30, 2e3);
  /** 座椅底部是钢骨架和滑轨，上面只有泡沫和蛇形簧 */
  const pan = (soft: number, y0: number) => ([, y]: V3) => (y < y0 ? 320 : soft);
  const lean = (y0: number) => (p: V3): V3 => [p[0] - Math.max(0, p[1] - y0) * 0.3, p[1], p[2]];
  for (const s of [1, -1] as const) {
    const z = s > 0 ? 0.16 : -0.64;
    const cushion = block('seat', [-0.36, 0.27, z], [0.14, 0.5, z + 0.48], [4, 2, 4], 12, pan(45, 0.3));
    mount(cushion, plates, 0.26, 24, 2e3);
    const back = block('seat', [-0.44, 0.52, z], [-0.31, 1.12, z + 0.48], [1, 5, 4], 9, 40, lean(0.5));
    mount(back, cushion, 0.26, 24, 1500);
    // 调角器：从靠背下半截斜拉到坐垫，否则底边一排杆件只相当于一根铰链
    mount(back.filter((n) => P(n.node)[1] > 0.6 && P(n.node)[1] < 0.8), cushion, 0.45, 16, 1500);
  }
  const bench = block('bench', [-1.04, 0.34, -0.62], [-0.56, 0.52, 0.62], [4, 2, 10], 14, pan(40, 0.37));
  mount(bench, plates, 0.26, 30, 1500);
  mount(block('bench', [-1.13, 0.54, -0.62], [-0.98, 1.0, 0.62], [1, 4, 10], 13, 40, lean(0.52)), [...bench, ...plates], 0.26, 36, 1500);

  // ---- 形状匹配簇：每个节点的屈服力按它所在部位的结构强弱给 ----------------
  const name = new Map<number, string>();
  for (const s of [...skin, ...plates]) name.set(s.node, s.name);
  const bodyCap = (i: number): number => {
    const [x, y, z] = P(i);
    const n = name.get(i)!;
    const az = Math.abs(z);
    if (n === 'floor') return az > 0.36 && az < 0.6 ? 1500 : 500;
    if (n === 'firewall') return 260;
    if (n === 'bulkhead') return 140;
    if (n === 'apron' || n === 'wheelhouse') return Math.min(Math.abs(x - CAR.frontAxle), Math.abs(x - CAR.rearAxle)) < 0.25 ? 1600 : y < 0.45 ? 1200 : 550;
    if (n === 'pillarB') return 700;
    if (n === 'windshield') return 45;
    if (n === 'backlight') return 25;
    if (n === 'roof') return 26 + 90 * Math.max(0, (az - 0.4) / 0.16) + (x > 0.16 || x < -0.92 ? 60 : 0);
    if (n.startsWith('fender')) return y < 0.35 || x < 1.05 ? 110 : 55;
    // 侧围
    if (y > 0.97) return 420;
    if (y < 0.3) return 900;
    return x > 0.8 ? 700 : 110;
  };
  /** 板的法线大致沿哪个轴 */
  const normalAxis = (i: number): number => {
    const n = name.get(i)!;
    if (/^(side|door|window|pillarB|apron|wheelhouse|fender)/.test(n)) return P(i)[1] > 0.9 && n.startsWith('fender') ? 1 : 2;
    if (n === 'firewall' || n === 'bulkhead' || n === 'tail') return 0;
    if (/^(roof|hood|trunk|floor)/.test(n)) return 1;
    return -1;
  };
  const strength = CAR_STRENGTH.k;
  const overlap = 0.62; // 每个节点大约落在两个簇里
  for (const [x0, x1] of [
    [0.75, 2.4],
    [-0.1, 1.5],
    [-0.95, 0.75],
    [-1.75, -0.1],
    [-2.4, -0.95],
  ]) {
    const ns = bodyNodes.map((s) => s.node).filter((i) => b.pos[3 * i] >= x0 && b.pos[3 * i] <= x1);
    cluster(ns, (i) => bodyCap(i) * overlap * strength, 0.55, 0.45, 0.35, normalAxis);
  }
  const part = (re: RegExp, cap: (p: V3) => number, stiff = 0.6) => {
    const ns = named(re).map((s) => s.node);
    cluster(ns, (i) => cap(P(i)) * strength, stiff, 0.4, 0.4, normalAxis);
  };
  for (const t of ['L', 'R']) {
    part(new RegExp(`^(doorF|windowF)${t}$`), ([, y]) => (y > 0.95 ? 70 : Math.abs(y - 0.5) < 0.09 ? 170 : 60));
    part(new RegExp(`^(doorR|windowR)${t}$`), ([, y]) => (y > 0.95 ? 70 : Math.abs(y - 0.5) < 0.09 ? 170 : 60));
  }
  part(/^hood$/, () => 48);
  part(/^(trunk|tail)$/, () => 55);
  part(/^bumperF/, () => 40);
  part(/^bumperR/, () => 40);

  // ---- 车轮：轮辋是一个刚性簇，轮胎用径向杆件充气 --------------------------
  const wheels: WheelBuild[] = [];
  for (const ax of [CAR.frontAxle, CAR.rearAxle])
    for (const s of [1, -1] as const) {
      const c: V3 = [ax, CAR.tyreRadius, s * CAR.track];
      const half = CAR.tyreWidth / 2;
      const hubIn = b.node(c[0], c[1], c[2] - s * half * 0.8, 4);
      const hubOut = b.node(c[0], c[1], c[2] + s * half * 0.8, 4);
      const circle = (n: number, r: number, z: number, m: number) =>
        Array.from({ length: n }, (_, i) => {
          const a = (2 * Math.PI * (i + 0.5)) / n;
          return b.node(c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r, z, m);
        });
      const rimIn = circle(RIM, RIM_R, c[2] - s * half * 0.9, 0.4);
      const rimOut = circle(RIM, RIM_R, c[2] + s * half * 0.9, 0.4);
      const ringIn = circle(RING, CAR.tyreRadius - 0.006, c[2] - s * half, 0.36);
      const ringOut = circle(RING, CAR.tyreRadius - 0.006, c[2] + s * half, 0.36);
      cluster([hubIn, hubOut, ...rimIn, ...rimOut], () => 9000, 0.9, 0.3, 0.6);
      const s0 = b.beam.length / 2;
      for (let i = 0; i < RING; i++) {
        const near = (rim: number[], t: number, k: number) =>
          [...rim].sort((p, q) => b.dist(p, t) - b.dist(q, t)).slice(0, k).forEach((r) => b.addBeam(t, r, 1.1e5, 5e4, 9, 0.15));
        near(rimIn, ringIn[i], 2);
        near(rimOut, ringOut[i], 2);
        near(rimOut, ringIn[i], 1);
        near(rimIn, ringOut[i], 1);
      }
      const s1 = b.beam.length / 2;
      for (let i = 0; i < RING; i++) {
        const j = (i + 1) % RING;
        b.addBeam(ringOut[i], ringOut[j], 4e5, 4e4, 9, 0.2);
        b.addBeam(ringIn[i], ringIn[j], 4e5, 4e4, 9, 0.2);
        b.addBeam(ringIn[i], ringOut[i], 2e5, 4e4, 9, 0.2);
        b.addBeam(ringIn[i], ringOut[j], 2e5, 4e4, 9, 0.2);
        b.addBeam(ringIn[j], ringOut[i], 2e5, 4e4, 9, 0.2);
      }
      const s2 = b.beam.length / 2;
      wheels.push({ hubIn, hubOut, rimIn, rimOut, ringIn, ringOut, side: s, spokes: [s0, s1], hoop: [s1, s2] });
      // 悬挂：把轮毂连到轮罩和纵梁上分散的若干点
      const near = plates
        .filter((t) => /apron|wheelhouse|floor/.test(t.name))
        .map((t): [number, number] => [b.dist(t.node, hubIn), t.node])
        .filter(([d]) => d < 0.42)
        .sort((x, y) => x[0] - y[0]);
      const st = Math.max(1, Math.floor(near.length / 9));
      for (let i = 0; i < near.length; i += st) for (const h of [hubIn, hubOut]) b.addBeam(h, near[i][1], 5e6, 24e3, 0.9, 0.6);
      // 停放状态：前轮由变速箱 P 挡、后轮由手刹锁住，轮辋不能相对车身转动
      const top = [...near].slice(0, 24);
      for (const h of rimIn) {
        top.sort((x, y) => b.dist(x[1], h) - b.dist(y[1], h));
        for (const [, t] of top.slice(0, 2)) b.addBeam(h, t, 5e6, 8e3, 0.7, 0.45);
      }
    }

  // ---- 质量配平 ---------------------------------------------------------
  let sum = 0;
  for (let i = range.n0; i < b.n; i++) sum += b.mass[i];
  const low = plates.filter((p) => /floor|apron|wheelhouse/.test(p.name)).map((p) => p.node);
  const extra = (CAR.mass - sum) / low.length;
  if (extra < 0) throw new Error(`车体质量超出 ${sum.toFixed(0)} kg`);
  for (const i of low) b.mass[i] += extra;

  // ---- 摆放 -------------------------------------------------------------
  b.close(range);
  // 每辆车加一点点随机微扰，让左右屈曲不至于完全镜像
  const jitter = rng(Math.round(at.x * 100) * 31 + Math.round(at.z * 100) + 7);
  const cy = Math.cos(at.yaw),
    sy = Math.sin(at.yaw);
  for (let i = range.n0; i < range.n1; i++) {
    const x = b.pos[3 * i] + (jitter() - 0.5) * 4e-4,
      z = b.pos[3 * i + 2] + (jitter() - 0.5) * 4e-4;
    b.pos[3 * i] = at.x + x * cy + z * sy;
    b.pos[3 * i + 2] = at.z - x * sy + z * cy;
  }
  return { range, panels, sheets, blocks, wheels };
}
