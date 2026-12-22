/** 96A 坦克画面模型。尺寸取自 spec，外形按公开照片的特征手工搭建，不是测绘模型。 */
import * as THREE from 'three';
import { TANK as T, TRACKS, WHEEL_X, type TrackKind } from '../spec';
import { at, bar, box, latheZ, loft, merge, prism, rodX, rodY, rodZ, type XY } from './shapes';
import { dress, tankMaterial } from './paint';
import { linkGeometry, mirrorZ, sprocketGeometry } from './tracks';

type G = THREE.BufferGeometry;
const both = (f: (s: 1 | -1) => G | G[]): G[] => ([1, -1] as const).flatMap((s) => f(s));

export interface TankPose {
  pos: [number, number, number];
  quat: [number, number, number, number];
  lift: ArrayLike<number>;
  travel: [number, number];
}

const DECK = 1.4;
const TURRET_X = 0.12;
const GUN_Y = 1.77;
const MUZZLE = 6.95;
/** 炮塔转轴的 x，炮管耳轴的 x */
const RING_X = TURRET_X - 0.1;
const TRUNNION = TURRET_X + 1.05;
/** 大灯位置（车体坐标），z 取正负两个 */
export const HEADLAMP = { x: 2.84, y: 1.27, z: 0.86 };

function hullParts() {
  /** 右前挡泥板单独成件：顶上车以后会被履带扯掉 */
  const flap = { camo: [] as G[], rubber: [] as G[] };
  const camo: G[] = [];
  const dark: G[] = [];
  const rubber: G[] = [];
  const optic: G[] = [];

  // 车体主箱
  camo.push(
    prism(
      [
        [2.35, T.clearance], [3.06, 0.86], [3.1, 1.0], [1.58, DECK], [-2.98, DECK - 0.03], [-3.06, 0.74], [-2.7, T.clearance],
      ],
      -1.08,
      1.08,
      0.015,
    ),
  );
  // 履带上方的翼子板与储物箱
  camo.push(
    ...both((s) => {
      const z = (a: number, b: number): [number, number] => (s > 0 ? [a, b] : [-b, -a]);
      const out: G[] = [prism([[3.12, 1.08], [3.12, 1.11], [2.75, 1.16], [-3.08, 1.16], [-3.08, 1.12], [2.75, 1.12]], ...z(1.06, 1.715), 0.004)];
      // 前翼子板下折
      (s > 0 ? flap.camo : out).push(at(box(0.42, 0.018, 0.64, 0.004), 3.2, 0.96, s * 1.39, 0, 0, -1.0));
      const boxes: [number, number, number][] = s > 0 ? [[1.55, 0.95, 0.24], [0.5, 1.05, 0.26], [-0.7, 1.2, 0.26], [-2.0, 1.25, 0.24]] : [[1.45, 0.8, 0.24], [0.45, 1.05, 0.26], [-0.75, 1.15, 0.26], [-1.75, 0.75, 0.24]];
      for (const [x, l, h] of boxes) {
        out.push(at(box(l - 0.03, h, 0.56, 0.02), x, 1.16 + h / 2, s * 1.39));
        out.push(at(box(l - 0.12, 0.012, 0.44, 0.004), x, 1.166 + h, s * 1.39));
        for (const e of [-0.3, 0.3]) dark.push(at(box(0.05, 0.07, 0.02, 0.004), x + e * l, 1.16 + h * 0.66, s * 1.675));
      }
      return out;
    }),
  );
  // 前上装甲反应装甲块
  const ang = Math.atan2(DECK - 1.0, 3.1 - 1.58);
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 7; c++) {
      const u = 0.34 + r * 0.34;
      const z = (c - 3) * 0.292;
      if (r === 2 && c === 3) continue; // 驾驶员窗前让开
      camo.push(at(box(0.32, 0.07, 0.275, 0.014), 3.1 - Math.cos(ang) * u - Math.sin(ang) * -0.035, 1.0 + Math.sin(ang) * u + 0.045, z, 0, 0, -ang));
      dark.push(at(rodY(0.013, 0.013, 0.012, 8), 3.1 - Math.cos(ang) * (u - 0.1), 1.0 + Math.sin(ang) * (u - 0.1) + 0.088, z + 0.1, 0, 0, -ang));
      dark.push(at(rodY(0.013, 0.013, 0.012, 8), 3.1 - Math.cos(ang) * (u + 0.1), 1.0 + Math.sin(ang) * (u + 0.1) + 0.088, z - 0.1, 0, 0, -ang));
    }
  // 防浪板
  camo.push(at(box(0.03, 0.1, 1.05, 0.006), 1.86, 1.4, 0.55, 0, 0.12, 0.3), at(box(0.03, 0.1, 1.05, 0.006), 1.86, 1.4, -0.55, 0, -0.12, 0.3));
  // 驾驶员舱盖和潜望镜
  camo.push(at(rodY(0.27, 0.29, 0.06, 28), 1.5, DECK + 0.02, -0.02));
  for (const z of [-0.2, 0, 0.2]) {
    dark.push(at(box(0.09, 0.08, 0.16, 0.01), 1.8 - Math.abs(z) * 0.25, DECK + 0.04, z - 0.02, 0, -z * 1.1, 0));
    optic.push(at(box(0.01, 0.045, 0.12, 0.002), 1.848 - Math.abs(z) * 0.25, DECK + 0.045, z - 0.02, 0, -z * 1.1, 0));
  }
  // 大灯与护栏
  camo.push(...both((s) => at(rodX(0.085, 0.07, 0.12, 20), 2.72, 1.27, s * 0.86)));
  const lamps = both((s) => at(rodX(0.074, 0.074, 0.01, 20), 2.785, 1.27, s * 0.86));
  dark.push(
    ...both((s) =>
      [-0.12, 0, 0.12].flatMap((o) => [
        bar([2.88, 1.09, s * 0.86 + o], [2.9, 1.39, s * 0.86 + o], 0.009),
        bar([2.9, 1.39, s * 0.86 + o], [2.6, 1.42, s * 0.86 + o], 0.009),
      ]),
    ),
  );
  // 牵引钩
  dark.push(...both((s) => [at(box(0.12, 0.16, 0.05, 0.01), 3.1, 0.82, s * 0.74), at(plainTorus(0.07, 0.018), 3.18, 0.78, s * 0.74)]));
  dark.push(...both((s) => at(box(0.1, 0.14, 0.05, 0.01), -3.1, 0.82, s * 0.74)));
  // 车首下部加强筋
  camo.push(at(box(0.03, 0.05, 2.0, 0.008), 2.86, 0.72, 0, 0, 0, 0.5));

  // 发动机舱：散热窗与检修盖
  camo.push(at(box(1.05, 0.03, 1.95, 0.008), -1.62, DECK - 0.005, 0));
  camo.push(at(box(0.72, 0.035, 1.95, 0.008), -2.58, DECK - 0.012, 0));
  for (let i = 0; i < 9; i++) dark.push(at(box(0.03, 0.03, 1.7, 0.004), -2.3 - i * 0.07, DECK + 0.012, 0, 0, 0, 0.5));
  for (const z of [-0.5, 0.5]) dark.push(at(box(0.5, 0.012, 0.6, 0.004), -1.55, DECK + 0.014, z));
  // 左后排气口
  dark.push(at(box(0.5, 0.2, 0.1, 0.02), -2.55, 1.3, -1.66));
  for (let i = 0; i < 5; i++) dark.push(at(box(0.012, 0.16, 0.03, 0.002), -2.73 + i * 0.09, 1.3, -1.72));
  // 牵引钢缆：沿翼子板外缘走，两头是环
  for (const s of [1, -1] as const) {
    const pts: [number, number, number][] = [[1.95, 1.2, 1.12], [1.2, 1.185, 1.1], [0.2, 1.19, 1.095], [-0.9, 1.185, 1.1], [-2.0, 1.19, 1.095], [-2.7, 1.2, 1.14]].map(([x, y, z]) => [x, y, s * z]);
    dark.push(...cable(pts, 0.014), at(plainTorus(0.055, 0.016), 2.02, 1.2, s * 1.12, Math.PI / 2, 0, 0), at(plainTorus(0.055, 0.016), -2.77, 1.2, s * 1.14, Math.PI / 2, 0, 0));
    for (const x of [1.3, 0.1, -1.1, -2.2]) dark.push(at(box(0.05, 0.045, 0.06, 0.006), x, 1.19, s * 1.1));
  }
  // 焊缝：首上与侧板、车体与翼子板的交线
  for (const s of [1, -1] as const) camo.push(...weld([3.08, 1.01, s * 1.075], [1.6, 1.4, s * 1.075]), ...weld([1.55, 1.405, s * 1.07], [-2.95, 1.375, s * 1.07]), ...weld([3.05, 0.86, s * 1.07], [2.37, 0.49, s * 1.07]));
  camo.push(...weld([3.1, 1.005, -1.05], [3.1, 1.005, 1.05]));
  // 托带轮：每侧三个，挂在车体侧面托住上支履带
  for (const s of [1, -1] as const)
    for (const x of [1.55, 0.05, -1.45]) {
      camo.push(at(rodZ(0.05, 0.06, 0.3, 14), x, 0.965, s * 1.2));
      rubber.push(at(latheZ([[0.05, -0.05], [0.105, -0.05], [0.112, -0.04], [0.112, 0.04], [0.105, 0.05], [0.05, 0.05]], 24), x, 0.965, s * 1.33));
      camo.push(at(rodZ(0.055, 0.055, 0.03, 12), x, 0.965, s * 1.39));
    }
  // 平衡肘
  for (const s of [1, -1] as const) for (const x of WHEEL_X) camo.push(bar([x, T.wheelRadius + T.trackThickness, s * 1.13], [x + 0.33, 0.6, s * 1.1], 0.05, 10), at(rodZ(0.085, 0.085, 0.09, 16), x + 0.33, 0.6, s * 1.1));
  // 工兵锹、撬棍和备用履带板
  dark.push(bar([1.05, 1.44, -1.18], [-0.1, 1.44, -1.18], 0.013, 8), at(box(0.26, 0.012, 0.2, 0.004), -0.22, 1.44, -1.18));
  // 尾部：自救木与支架
  dark.push(at(rodZ(0.1, 0.1, 2.3, 14), -3.2, 0.98, 0));
  for (const z of [-0.8, 0.8]) dark.push(at(box(0.16, 0.05, 0.05, 0.006), -3.12, 0.92, z));
  // 尾部两个外挂油桶
  camo.push(
    ...both((s) => [
      at(rodZ(0.27, 0.27, 0.82, 28), -3.3, 1.36, s * 0.55),
      at(rodZ(0.28, 0.28, 0.02, 28), -3.3, 1.36, s * 0.55 + 0.2),
      at(rodZ(0.28, 0.28, 0.02, 28), -3.3, 1.36, s * 0.55 - 0.2),
    ]),
  );
  dark.push(...both((s) => [at(box(0.34, 0.03, 0.05, 0.005), -3.16, 1.1, s * 0.55 + 0.28), at(box(0.34, 0.03, 0.05, 0.005), -3.16, 1.1, s * 0.55 - 0.28)]));
  dark.push(...both((s) => at(box(0.04, 0.07, 0.12, 0.008), -3.08, 1.23, s * 1.4)));

  // 侧裙：前段挂反应装甲，后段是橡胶板
  for (const s of [1, -1] as const) {
    for (let i = 0; i < 4; i++) {
      const x = 2.55 - i * 0.62;
      camo.push(at(box(0.6, 0.5, 0.03, 0.006), x, 0.87, s * 1.7));
      for (const [dx, dy] of [[-0.145, 0.115], [0.145, 0.115], [-0.145, -0.115], [0.145, -0.115]]) camo.push(at(box(0.27, 0.215, 0.05, 0.012), x + dx, 0.875 + dy, s * 1.735));
    }
    for (let i = 0; i < 4; i++) {
      const x = 0.05 - i * 0.79;
      rubber.push(at(box(0.775, 0.46, 0.016, 0.004), x - 0.02, 0.89, s * 1.7));
      camo.push(at(box(0.7, 0.05, 0.012, 0.003), x - 0.02, 1.07, s * 1.712));
    }
    // 前挡泥胶皮
    (s > 0 ? flap.rubber : rubber).push(at(box(0.3, 0.012, 0.6, 0.003), 3.33, 0.68, s * 1.39, 0, 0, -1.35));
    rubber.push(at(box(0.34, 0.012, 0.6, 0.003), -3.16, 0.93, s * 1.39, 0, 0, 1.45));
  }
  return { camo, dark, rubber, optic, lamps, flap };
}

/** 几个点连成一条稍微下垂的钢缆 */
function cable(pts: [number, number, number][], r: number): G[] {
  const c = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)));
  return [new THREE.TubeGeometry(c, 40, r, 7).toNonIndexed()];
}
/** 焊缝：一串压扁的小鱼鳞 */
function weld(a: [number, number, number], b: [number, number, number]): G[] {
  const n = Math.round(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / 0.05);
  const out: G[] = [];
  for (let i = 0; i < n; i++) {
    const [p, q] = [i / n, (i + 1.12) / n].map((f) => a.map((v, k) => v + (b[k] - v) * f) as [number, number, number]);
    out.push(bar(p, q, i % 2 ? 0.0095 : 0.011, 5));
  }
  return out;
}

function plainTorus(r: number, t: number): G {
  return new THREE.TorusGeometry(r, t, 8, 20).toNonIndexed();
}

function turretParts() {
  const camo: G[] = [];
  const dark: G[] = [];
  const optic: G[] = [];
  const gun = { camo: [] as G[], dark: [] as G[], optic: [] as G[] };
  const X = TURRET_X;
  const sym = (half: XY[]): XY[] => [...half, ...[...half].reverse().map(([x, z]) => [x, -z] as XY)];
  // 主体：前窄后宽再收尾
  const base = sym([[1.12, 0.36], [0.78, 0.98], [0.1, 1.22], [-0.75, 1.22], [-1.45, 0.92], [-1.5, 0.5]]).map(([x, z]) => [x + X, z] as XY);
  const top = sym([[0.86, 0.34], [0.58, 0.8], [0.02, 1.0], [-0.7, 1.0], [-1.36, 0.78], [-1.4, 0.45]]).map(([x, z]) => [x + X, z] as XY);
  const mid = base.map(([x, z], i) => [x * 0.45 + top[i][0] * 0.55 + 0.02, z * 0.55 + top[i][1] * 0.45] as XY);
  camo.push(loft([{ y: DECK + 0.05, p: base }, { y: 1.86, p: mid }, { y: 2.09, p: top }]));
  camo.push(at(rodY(1.06, 1.1, 0.08, 48), X - 0.1, DECK + 0.02, 0));

  // 炮塔正面楔形附加装甲：左右各一组，刃口朝前
  for (const s of [1, -1] as const) {
    const z = (v: number) => s * v;
    const edge: [XY, XY] = [[1.78, 0.33], [1.02, 1.2]]; // 刃口在俯视图里的两端（内、外）
    const wedge = (a: number, b: number) => {
      const e = (f: number): XY => [edge[0][0] + (edge[1][0] - edge[0][0]) * f, edge[0][1] + (edge[1][1] - edge[0][1]) * f];
      const back = (f: number, d: number): XY => {
        const [x, zz] = e(f);
        return [x - 0.62 * d, zz - 0.2 * d];
      };
      const p: [number, number, number][] = [];
      for (const f of [a, b]) {
        const [ex, ez] = e(f);
        const [tx, tz] = back(f, 1);
        const [bx, bz] = back(f, 0.72);
        p.push([ex + X, 1.735, z(ez)], [ex + X, 1.785, z(ez)], [tx + X, 2.075, z(tz)], [bx + X, 1.5, z(bz)]);
      }
      const q = (i: number, j: number, k: number, l: number) => [...p[i], ...p[j], ...p[k], ...p[i], ...p[k], ...p[l]];
      let v = [...q(0, 1, 5, 4), ...q(1, 2, 6, 5), ...q(3, 0, 4, 7), ...q(2, 3, 7, 6), ...q(0, 3, 2, 1), ...q(4, 5, 6, 7)];
      if (s < 0) {
        const f: number[] = [];
        for (let i = 0; i < v.length; i += 9) f.push(...v.slice(i, i + 3), ...v.slice(i + 6, i + 9), ...v.slice(i + 3, i + 6));
        v = f;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
      g.computeVertexNormals();
      return g;
    };
    for (const [a, b] of [[0, 0.325], [0.338, 0.66], [0.673, 1]]) camo.push(wedge(a, b));
    for (const f of [0.08, 0.25, 0.41, 0.58, 0.75, 0.92])
      for (const d of [0.22, 0.8]) {
        const x = edge[0][0] + (edge[1][0] - edge[0][0]) * f - 0.62 * d,
          w = edge[0][1] + (edge[1][1] - edge[0][1]) * f - 0.2 * d;
        dark.push(at(rodY(0.014, 0.014, 0.014, 6), x + X, 1.787 + 0.29 * d, z(w), 0, 0, -0.43));
      }
    // 侧面反应装甲
    for (let i = 0; i < 4; i++)
      for (let j = 0; j < 2; j++) camo.push(at(box(0.3, 0.2, 0.07, 0.014), X + 0.12 - i * 0.315, 1.63 + j * 0.215, z(1.225 - j * 0.085), z(-0.36), 0, 0));
    // 烟幕弹发射器
    for (let i = 0; i < 6; i++) {
      const g = rodY(0.042, 0.042, 0.2, 14);
      dark.push(at(g, X - 1.12 - (i % 3) * 0.105, 1.7 + Math.floor(i / 3) * 0.13, z(1.2 - (i % 3) * 0.035), z(0.95), z(0.25), -0.35));
    }
    dark.push(at(box(0.36, 0.26, 0.03, 0.006), X - 1.2, 1.7, z(1.1), 0, z(0.4), 0));
  }

  // 炮盾
  gun.camo.push(at(box(0.34, 0.44, 0.58, 0.05), X + 1.2, GUN_Y, 0));
  gun.camo.push(at(rodX(0.16, 0.21, 0.36, 28), X + 1.52, GUN_Y, 0));

  // 尾部储物筐
  const bx0 = X - 1.42,
    bx1 = X - 2.02;
  for (const y of [1.55, 1.7, 1.85, 2.0]) {
    dark.push(bar([bx0, y, 0.98], [bx1, y, 0.86], 0.011), bar([bx0, y, -0.98], [bx1, y, -0.86], 0.011), bar([bx1, y, 0.86], [bx1, y, -0.86], 0.011));
  }
  for (let i = 0; i <= 8; i++) dark.push(bar([bx1, 1.55, -0.86 + i * 0.215], [bx1, 2.0, -0.86 + i * 0.215], 0.009));
  for (const s of [1, -1]) for (let i = 1; i < 4; i++) dark.push(bar([bx0 + ((bx1 - bx0) * i) / 4, 1.55, s * (0.98 - 0.03 * i)], [bx0 + ((bx1 - bx0) * i) / 4, 2.0, s * (0.98 - 0.03 * i)], 0.009));
  camo.push(at(box(0.48, 0.3, 0.75, 0.05), X - 1.74, 1.7, 0.38), at(box(0.46, 0.24, 0.7, 0.05), X - 1.74, 1.67, -0.42));
  for (const [y, z, r, l] of [[1.93, 0.36, 0.085, 0.8], [1.86, -0.42, 0.075, 0.7]]) {
    dark.push(at(rodZ(r, r * 0.95, l, 14), X - 1.72, y, z, 0, 0.05, 0));
    for (const o of [-0.28, 0, 0.27]) dark.push(at(rodZ(r + 0.004, r + 0.004, 0.025, 14), X - 1.72, y, z + o * l, 0, 0.05, 0));
  }
  // 潜渡筒
  camo.push(at(rodZ(0.115, 0.115, 1.5, 20), X - 2.15, 1.86, 0));

  // 车长指挥塔（右）与炮长舱盖（左）
  camo.push(at(rodY(0.36, 0.4, 0.14, 32), X - 0.38, 2.14, 0.46), at(rodY(0.29, 0.31, 0.05, 28), X - 0.38, 2.23, 0.46));
  for (let i = 0; i < 7; i++) {
    const a = -1.5 + i * 0.5;
    const cx = X - 0.38 + Math.cos(a) * 0.35,
      cz = 0.46 + Math.sin(a) * 0.35;
    dark.push(at(box(0.07, 0.075, 0.13, 0.008), cx, 2.215, cz, 0, -a, 0));
    optic.push(at(box(0.006, 0.045, 0.1, 0.001), cx + Math.cos(a) * 0.037, 2.22, cz + Math.sin(a) * 0.037, 0, -a, 0));
  }
  camo.push(at(rodY(0.32, 0.34, 0.08, 28), X - 0.36, 2.12, -0.46), at(box(0.08, 0.05, 0.2, 0.01), X - 0.66, 2.15, -0.46));
  // 炮长瞄准镜
  camo.push(at(box(0.42, 0.24, 0.36, 0.025), X + 0.36, 2.2, -0.42));
  dark.push(at(box(0.02, 0.17, 0.28, 0.004), X + 0.572, 2.2, -0.42));
  optic.push(at(box(0.006, 0.12, 0.11, 0.002), X + 0.584, 2.2, -0.35), at(box(0.006, 0.12, 0.09, 0.002), X + 0.584, 2.2, -0.49));
  camo.push(at(box(0.24, 0.2, 0.22, 0.02), X + 0.2, 2.17, 0.5));
  optic.push(at(box(0.006, 0.09, 0.15, 0.002), X + 0.324, 2.19, 0.5));
  // 横风传感器、天线、激光告警
  dark.push(at(rodY(0.018, 0.022, 0.42, 10), X - 1.18, 2.3, 0), at(rodY(0.04, 0.04, 0.07, 12), X - 1.18, 2.54, 0));
  for (const z of [-0.7, 0.72]) dark.push(at(rodY(0.035, 0.045, 0.12, 12), X - 1.15, 2.14, z), bar([X - 1.15, 2.2, z], [X - 1.38, 4.35, z * 1.03], 0.006));
  for (const z of [-0.86, 0.86]) dark.push(at(box(0.1, 0.12, 0.1, 0.012), X + 0.05, 2.13, z));
  // 车长 12.7 毫米机枪
  const mg = X - 0.02;
  dark.push(
    at(rodY(0.03, 0.045, 0.24, 12), mg - 0.02, 2.32, 0.46),
    at(box(0.62, 0.12, 0.09, 0.012), mg, 2.48, 0.46),
    at(rodX(0.02, 0.024, 0.95, 12), mg + 0.76, 2.5, 0.46),
    at(rodX(0.034, 0.034, 0.1, 12), mg + 1.26, 2.5, 0.46),
    at(box(0.2, 0.17, 0.13, 0.012), mg + 0.05, 2.46, 0.58),
    at(box(0.06, 0.16, 0.05, 0.01), mg - 0.35, 2.45, 0.46),
  );
  // 吊环与扶手
  for (const s of [1, -1]) dark.push(bar([X - 0.95, 2.1, s * 0.85], [X - 0.55, 2.13, s * 0.92], 0.012), bar([X + 0.35, 2.12, s * 0.78], [X + 0.05, 2.13, s * 0.86], 0.012));

  // 125 毫米炮管：热护套分段 + 抽气装置
  const x0 = X + 1.68;
  const tube = (a: number, b: number, r: number) => at(rodX(r, r, b - a, 28), (a + b) / 2, GUN_Y, 0);
  const cone = (a: number, b: number, ra: number, rb: number) => at(rodX(rb, ra, b - a, 28), (a + b) / 2, GUN_Y, 0);
  gun.camo.push(tube(x0, 3.05, 0.105), tube(3.08, 4.2, 0.1));
  gun.camo.push(cone(4.2, 4.3, 0.1, 0.152), tube(4.3, 5.02, 0.152), cone(5.02, 5.12, 0.152, 0.094));
  gun.camo.push(tube(5.12, 6.0, 0.094), tube(6.03, MUZZLE - 0.06, 0.088));
  for (const x of [3.065, 3.62, 5.5, 6.015, 6.5]) gun.dark.push(at(rodX(0.11, 0.11, 0.045, 28), x, GUN_Y, 0));
  gun.dark.push(at(rodX(0.084, 0.084, 0.1, 28), MUZZLE - 0.03, GUN_Y, 0));
  gun.dark.push(at(box(0.07, 0.06, 0.05, 0.008), MUZZLE - 0.12, GUN_Y + 0.11, 0));
  gun.optic.push(at(rodX(0.0625, 0.0625, 0.004, 24), MUZZLE + 0.0215, GUN_Y, 0));
  return { camo, dark, optic, gun };
}

/** 单侧负重轮：双轮盘 + 胶圈，轴沿 z，外侧 +z。 */
function roadWheel() {
  const r = T.wheelRadius;
  const camo: G[] = [];
  const rubber: G[] = [];
  const dark: G[] = [];
  for (const z of [0.135, -0.135]) {
    rubber.push(at(latheZ([[r - 0.055, -0.08], [r - 0.008, -0.08], [r, -0.068], [r, 0.068], [r - 0.008, 0.08], [r - 0.055, 0.08]], 40), 0, 0, z));
    const o = z > 0 ? 1 : -1;
    camo.push(at(latheZ([[0, 0.02 * o], [0.1, 0.02 * o], [0.13, -0.035 * o], [0.2, -0.045 * o], [0.27, 0.045 * o], [r - 0.05, 0.07 * o]] as XY[], 36), 0, 0, z));
  }
  camo.push(at(rodZ(0.085, 0.095, 0.09, 24), 0, 0, 0.2));
  dark.push(at(rodZ(0.05, 0.05, 0.03, 6), 0, 0, 0.255));
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    dark.push(at(rodZ(0.012, 0.012, 0.03, 6), Math.cos(a) * 0.115, Math.sin(a) * 0.115, 0.162));
  }
  return { camo: dress(camo), rubber: dress(rubber), dark: dress(dark) };
}

function idlerGeo(): G {
  const r = T.idler.r;
  const parts: G[] = [];
  for (const z of [0.12, -0.12]) parts.push(at(latheZ([[0, 0.02], [0.1, 0.02], [0.15, -0.02], [r - 0.05, 0.02], [r - 0.04, 0.07], [r, 0.07], [r, -0.07], [r - 0.04, -0.07]], 32), 0, 0, z));
  parts.push(at(rodZ(0.07, 0.09, 0.12, 20), 0, 0, 0.2));
  return dress(parts);
}

export class TankView {
  readonly group = new THREE.Group();
  private wheels: THREE.InstancedMesh[] = [];
  /** 左右两条履带的板，各有钢和橡胶两部分 */
  private links: THREE.InstancedMesh[][] = [[], []];
  private sprockets!: THREE.InstancedMesh;
  private idlers: THREE.InstancedMesh;
  tracks: TrackKind = 'steel';
  private mats: { steel: THREE.Material; pad: THREE.Material; sprocket: THREE.Material };
  readonly muzzle = new THREE.Vector3(MUZZLE, GUN_Y, 0);
  private turret = new THREE.Group();
  private gun = new THREE.Group();
  private flap = new THREE.Group();
  /** 炮塔方向（左转为正）和炮管仰角，弧度 */
  turretYaw = 0;
  gunPitch = 0;
  readonly lamp: THREE.MeshStandardMaterial;
  readonly exhaust = new THREE.Vector3(-2.6, 1.32, -1.78);

  constructor() {
    const camo = tankMaterial('camo');
    const dark = tankMaterial('metal', { color: 0x242520, metalness: 0.35 });
    const rubber = tankMaterial('rubber');
    const optic = new THREE.MeshPhysicalMaterial({ color: 0x0a1518, roughness: 0.08, metalness: 0.2, clearcoat: 1 });
    const steel = tankMaterial('link', { side: THREE.DoubleSide });
    const sprocket = tankMaterial('metal', { color: 0x4a4334, metalness: 0.6, side: THREE.DoubleSide });
    this.lamp = new THREE.MeshStandardMaterial({ color: 0x9aa0a0, roughness: 0.15, metalness: 0.3, emissive: 0xffe3b8, emissiveIntensity: 0 });
    const add = (g: G, m: THREE.Material, to = this.group) => {
      const o = new THREE.Mesh(g, m);
      o.castShadow = o.receiveShadow = true;
      o.frustumCulled = false;
      to.add(o);
      return o;
    };
    const h = hullParts(),
      t = turretParts();
    add(dress(h.camo), camo);
    add(dress(h.dark), dark);
    add(dress(h.rubber), rubber);
    add(merge(h.optic), optic);
    add(merge(h.lamps), this.lamp).castShadow = false;
    for (const [part, to] of [
      [t, this.turret],
      [t.gun, this.gun],
    ] as const) {
      add(dress(part.camo), camo, to);
      add(dress(part.dark), dark, to);
      add(merge(part.optic), optic, to);
      to.matrixAutoUpdate = false;
    }
    add(dress(h.flap.camo), camo, this.flap);
    add(dress(h.flap.rubber), rubber, this.flap);
    this.flap.matrixAutoUpdate = false;
    this.group.add(this.flap);
    this.turret.add(this.gun);
    this.group.add(this.turret);

    const inst = this.inst;
    const rw = roadWheel();
    const disc = tankMaterial('camo', { side: THREE.DoubleSide });
    this.wheels = [inst(rw.camo, disc, 12), inst(rw.rubber, rubber, 12), inst(rw.dark, dark, 12)];
    this.idlers = inst(idlerGeo(), disc, 2);
    this.mats = { steel, pad: rubber, sprocket };
    this.setTracks('steel');
    this.pose();
  }
  private inst = (g: G, m: THREE.Material, n: number) => {
    const o = new THREE.InstancedMesh(g, m, n);
    o.castShadow = o.receiveShadow = true;
    o.frustumCulled = false;
    o.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(o);
    return o;
  };

  /** 换履带：板和主动轮一起换 */
  setTracks(kind: TrackKind) {
    if (this.links[0].length && kind === this.tracks) return;
    this.tracks = kind;
    for (const o of [...this.links.flat(), this.sprockets]) {
      if (!o) continue;
      o.removeFromParent();
      o.geometry.dispose();
      o.dispose();
    }
    const { steel, rubber } = linkGeometry(kind);
    const n = TRACKS[kind].links;
    this.links = [0, 1].map((side) =>
      [[steel, this.mats.steel], [rubber, this.mats.pad]].flatMap(([g, m]) => (g ? [this.inst(side ? (g as G) : mirrorZ(g as G), m as THREE.Material, n)] : [])),
    );
    this.sprockets = this.inst(sprocketGeometry(kind), this.mats.sprocket, 2);
  }

  /** 履带中线的闭合折线（以销轴中心计），从诱导轮顶端开始，经前、底、后，再沿上支回来。 */
  private loop(lift: ArrayLike<number>) {
    const c = T.trackThickness * 0.5;
    const px: number[] = [],
      py: number[] = [];
    const arcTo = (x: number, y: number, r: number, a0: number, a1: number, n: number) => {
      for (let i = 0; i <= n; i++) {
        const a = ((a0 + ((a1 - a0) * i) / n) * Math.PI) / 180;
        px.push(x + Math.cos(a) * r);
        py.push(y + Math.sin(a) * r);
      }
    };
    arcTo(T.idler.x, T.idler.y, T.idler.r + c, 92, -57, 12);
    for (let i = 0; i < WHEEL_X.length; i++) {
      const y = T.wheelRadius + T.trackThickness + lift[i];
      const first = i === 0,
        last = i === WHEEL_X.length - 1;
      arcTo(WHEEL_X[i], y, T.wheelRadius + c, first ? -57 : -84, last ? -123 : -96, first || last ? 5 : 2);
    }
    const wrap = px.length;
    arcTo(T.sprocket.x, T.sprocket.y, T.sprocket.r + c, 237, 88, 24);
    // 上支：三个托带轮之间略微下垂
    const y0 = T.sprocket.y + T.sprocket.r + c,
      y1 = T.idler.y + T.idler.r + c;
    const N = 24;
    for (let i = 1; i < N; i++) {
      const f = i / N;
      px.push(T.sprocket.x + (T.idler.x - T.sprocket.x) * f);
      py.push(y0 + (y1 - y0) * f - 0.022 * Math.abs(Math.sin(f * Math.PI * 4)));
    }
    px.push(px[0]);
    py.push(py[0]);
    const s = [0];
    for (let i = 1; i < px.length; i++) s.push(s[i - 1] + Math.hypot(px[i] - px[i - 1], py[i] - py[i - 1]));
    return { px, py, s, total: s[s.length - 1], sprocket: s[wrap] };
  }

  /** 炮塔绕座圈转，炮管绕耳轴俯仰；网格顶点仍用车体坐标，迷彩才不会错位。 */
  pose() {
    const about = (o: THREE.Group, x: number, y: number, r: THREE.Matrix4) =>
      o.matrix.makeTranslation(x, y, 0).multiply(r).multiply(new THREE.Matrix4().makeTranslation(-x, -y, 0));
    about(this.turret, RING_X, 0, new THREE.Matrix4().makeRotationY(this.turretYaw));
    about(this.gun, TRUNNION, GUN_Y, new THREE.Matrix4().makeRotationZ(this.gunPitch));
    this.turret.matrixWorldNeedsUpdate = this.gun.matrixWorldNeedsUpdate = true;
  }

  /** 右前挡泥板：被车头压弯多少弧度、被履带往下扯了多少米 */
  tearFlap(bend: number, pulled: number) {
    const { flap } = this;
    flap.visible = pulled < 0.85;
    flap.matrix
      .makeTranslation(3.12 - 0.35 * pulled * pulled, 1.1 - pulled, 0)
      .multiply(new THREE.Matrix4().makeRotationZ(-bend - 0.5 * pulled))
      .multiply(new THREE.Matrix4().makeTranslation(-3.12, -1.1, 0));
    flap.matrixWorldNeedsUpdate = true;
  }

  /** 让炮口对准世界坐标里的一点（null 则回正抬高）。每秒最多转 rate 弧度，返回还差多少。 */
  aim(at: THREE.Vector3 | null, dt: number, rate = 0.42, up = 0.22): number {
    let yaw = 0,
      pitch = up;
    if (at) {
      const l = this.group.worldToLocal(at.clone());
      yaw = Math.atan2(-l.z, l.x - RING_X);
      const d = Math.hypot(l.x - RING_X, l.z) - (TRUNNION - RING_X);
      pitch = Math.max(-0.1, Math.min(0.24, Math.atan2(l.y - GUN_Y, d)));
    }
    const near = (a: number, b: number, m: number) => a + Math.max(-m, Math.min(m, b - a));
    this.turretYaw = near(this.turretYaw, yaw, rate * dt);
    this.gunPitch = near(this.gunPitch, pitch, rate * 0.35 * dt);
    this.pose();
    return Math.abs(yaw - this.turretYaw) + Math.abs(pitch - this.gunPitch);
  }

  /** 炮口现在的世界坐标 */
  muzzleAt(out: THREE.Vector3): THREE.Vector3 {
    this.group.updateMatrixWorld();
    return out.copy(this.muzzle).applyMatrix4(this.gun.matrixWorld);
  }

  update(p: TankPose) {
    const g = this.group;
    g.quaternion.set(...p.quat);
    const off = new THREE.Vector3(-T.cg.x, -T.cg.y, 0).applyQuaternion(g.quaternion);
    g.position.set(p.pos[0] + off.x, p.pos[1] + off.y, p.pos[2] + off.z);

    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion(),
      v = new THREE.Vector3(),
      one = new THREE.Vector3(1, 1, 1);
    const Z = new THREE.Vector3(0, 0, 1),
      Y = new THREE.Vector3(0, 1, 0);
    const turn = new THREE.Quaternion().setFromAxisAngle(Y, Math.PI);
    const { links: n, teeth } = TRACKS[this.tracks];
    for (let s = 0; s < 2; s++) {
      const zc = s ? T.trackCenter : -T.trackCenter;
      const lift: number[] = [];
      for (let i = 0; i < 6; i++) lift.push(p.lift[s * 6 + i]);
      const place = (o: THREE.InstancedMesh[], k: number, x: number, y: number, r: number, z = zc) => {
        // 车向前走时轮子绕 -z 转
        q.setFromAxisAngle(Z, -p.travel[s] / r);
        if (!s) q.multiply(turn);
        m.compose(v.set(x, y, z), q, one);
        for (const w of o) w.setMatrixAt(k, m);
      };
      for (let i = 0; i < 6; i++) place(this.wheels, s * 6 + i, WHEEL_X[i], T.wheelRadius + T.trackThickness + lift[i], T.wheelRadius + 0.06);
      place([this.idlers], s, T.idler.x, T.idler.y, T.idler.r + 0.03);

      const L = this.loop(lift);
      const step = L.total / n;
      let ph = p.travel[s] % step;
      if (ph < 0) ph += step;
      // 主动轮跟着板走：齿总是落在两块板的接缝里
      q.setFromAxisAngle(Z, (237 * Math.PI) / 180 - Math.PI / 2 - (((ph + step / 2 - L.sprocket) / step) * 2 * Math.PI) / teeth);
      if (!s) q.multiply(turn);
      this.sprockets.setMatrixAt(s, m.compose(v.set(T.sprocket.x, T.sprocket.y, zc), q, one));
      let seg = 0;
      for (let i = 0; i < n; i++) {
        const d = ph + i * step;
        while (seg < L.s.length - 2 && L.s[seg + 1] < d) seg++;
        const f = (d - L.s[seg]) / (L.s[seg + 1] - L.s[seg] || 1);
        const dx = L.px[seg + 1] - L.px[seg],
          dy = L.py[seg + 1] - L.py[seg];
        // 链节局部 -y 朝外：行进方向为局部 -x
        q.setFromAxisAngle(Z, Math.atan2(-dy, -dx));
        m.compose(v.set(L.px[seg] + dx * f, L.py[seg] + dy * f, zc), q, one);
        for (const o of this.links[s]) o.setMatrixAt(i, m);
      }
    }
    for (const w of [...this.wheels, ...this.links.flat(), this.sprockets, this.idlers]) w.instanceMatrix.needsUpdate = true;
  }
}
