/**
 * 车内：仪表台、车门内衬、座椅、方向盘、遮阳板。都绑在对应的物理节点上，压下来时跟着一起瘪。
 * 尺寸按常见中级轿车的比例取的 [估算]，不是某款车的内饰。
 */
import * as THREE from 'three';
import { onSurface, type V3 } from '../geometry/carShape';
import type { CarBuild, Tri } from '../sim/car';
import type { BoundMesh, Rest } from './deform';

type Get = (s: 'dash' | 'door' | 'seat' | 'liner' | 'chrome' | 'black' | 'mirror' | 'lens') => BoundMesh;

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
/** 圆角软垫：棱和角都是圆的 */
export function softBox(sx: number, sy: number, sz: number, r: number, seg = 8): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(sx, sy, sz, seg, seg, seg);
  const p = g.getAttribute('position'),
    n = g.getAttribute('normal');
  const h = [sx / 2, sy / 2, sz / 2];
  // 网格往边上挤一挤，圆角处才够密
  const push = (v: number, k: number) => Math.sign(v) * h[k] * (1 - (1 - Math.min(1, Math.abs(v) / h[k])) ** 1.7);
  for (let i = 0; i < p.count; i++) {
    const q = [push(p.getX(i), 0), push(p.getY(i), 1), push(p.getZ(i), 2)];
    const c = q.map((v, k) => Math.min(h[k] - r, Math.max(r - h[k], v)));
    const d = new THREE.Vector3(q[0] - c[0], q[1] - c[1], q[2] - c[2]);
    if (d.lengthSq() < 1e-12) d.set(n.getX(i), n.getY(i), n.getZ(i));
    d.normalize();
    p.setXYZ(i, c[0] + d.x * r, c[1] + d.y * r, c[2] + d.z * r);
    n.setXYZ(i, d.x, d.y, d.z);
  }
  return g;
}
const warp = (g: THREE.BufferGeometry, f: (v: THREE.Vector3) => void) => {
  const p = g.getAttribute('position'),
    v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    f(v.fromBufferAttribute(p, i));
    p.setXYZ(i, v.x, v.y, v.z);
  }
  return g;
};
/** 一张方格网面 */
function sheet(us: number[], vs: number[], f: (u: number, v: number) => V3, flip = false): THREE.BufferGeometry {
  const pos: number[] = [],
    ix: number[] = [];
  for (const v of vs) for (const u of us) pos.push(...f(u, v));
  const n = us.length;
  for (let j = 0; j + 1 < vs.length; j++)
    for (let i = 0; i + 1 < n; i++) {
      const a = j * n + i;
      if (flip) ix.push(a, a + n, a + 1, a + 1, a + n, a + n + 1);
      else ix.push(a, a + 1, a + n, a + 1, a + n + 1, a + n);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(ix);
  g.computeVertexNormals();
  return g;
}
const span = (a: number, b: number, n: number) => Array.from({ length: n + 1 }, (_, i) => a + ((b - a) * i) / n);

/** 仪表台的侧面轮廓（x 向前、y 向上），从风挡根部翻过来一直到膝盖。前一组是平常处，后一组是仪表罩处 */
const BASE = [[0.985, 1.024], [0.905, 0.978], [0.74, 0.972], [0.62, 0.962], [0.545, 0.945], [0.512, 0.922], [0.506, 0.9], [0.51, 0.88], [0.516, 0.862], [0.526, 0.82], [0.548, 0.71], [0.6, 0.625], [0.72, 0.59]];
const HOOD = [[0.985, 1.024], [0.9, 0.98], [0.78, 1.003], [0.66, 1.02], [0.575, 1.021], [0.538, 1.013], [0.541, 1.0], [0.63, 0.984], [0.612, 0.894], [0.52, 0.868], [0.548, 0.71], [0.6, 0.625], [0.72, 0.59]];
const DRIVER = -0.33;

function dashShell(): THREE.BufferGeometry {
  const curves = [BASE, HOOD].map((c) => new THREE.CatmullRomCurve3(c.map(([x, y]) => new THREE.Vector3(x, y, 0)), false, 'centripetal'));
  const zs = [...new Set([...span(-1, 1, 56), ...span(-0.75, -0.66, 10), ...span(-0.26, -0.17, 10)].map((z) => +z.toFixed(4)))].sort((a, b) => a - b);
  // 按控制点编号取点，两条轮廓才能一一对应
  const at = (k: number, t: number) => curves[k].getPoint(t / (BASE.length - 1));
  return sheet(
    zs,
    span(0, BASE.length - 1, 60),
    (s, t) => {
      const z0 = s * 0.74;
      const w = 1 - smooth(0.15, 0.185, Math.abs(z0 - DRIVER));
      const p = at(0, t).lerp(at(1, t), w);
      const half = onSurface('right', Math.min(p.x, 0.88), Math.min(p.y, 0.92))[2] - 0.05;
      const front = smooth(3, 0, t);
      const mid = Math.exp(-((z0 / 0.15) ** 6)) * smooth(6, 8, t) * 0.022; // 中控台往外鼓一点
      const end = (Math.abs(s) ** 4) * 0.02;
      return [p.x - front * 0.05 * s * s - mid, p.y - front * 0.014 * s * s - end * (1 - w), s * half];
    },
    true,
  );
}

/** 车门内衬：贴着外板往里 5 厘米多，中间鼓出扶手 */
function doorTrim(side: 1 | -1, x0: number, x1: number): THREE.BufferGeometry {
  const d = side > 0 ? 'right' : 'left';
  return sheet(
    span(x0, x1, 30),
    span(0.35, 0.945, 36),
    (x, y) => {
      const s = onSurface(d, x, Math.min(y, 0.93));
      const rim = smooth(0, 0.03, x - x0) * smooth(0, 0.03, x1 - x) * smooth(0.35, 0.38, y);
      const f = (x - x0) / (x1 - x0);
      const arm = smooth(0.1, 0.22, f) * smooth(0.92, 0.75, f) * smooth(0.60, 0.655, y) * smooth(0.705, 0.692, y);
      const hollow = smooth(0.15, 0.25, f) * smooth(0.85, 0.7, f) * smooth(0.705, 0.72, y) * smooth(0.83, 0.80, y);
      const inset = 0.012 + 0.043 * rim + 0.055 * arm - 0.012 * hollow + 0.012 * smooth(0.90, 0.93, y);
      return [x, y, s[2] - side * inset];
    },
    side < 0,
  );
}

function seat(z: number): THREE.BufferGeometry[] {
  const cushion = warp(softBox(0.54, 0.17, 0.5, 0.055, 14), (v) => {
    const side = smooth(0.13, 0.22, Math.abs(v.z));
    if (v.y > 0) v.y += 0.035 * side - 0.012 * (1 - side) + 0.02 * smooth(0, 0.27, v.x);
    v.x += -0.1;
    v.y += 0.435;
    v.z += z;
  });
  const back = warp(softBox(0.13, 0.66, 0.48, 0.05, 14), (v) => {
    const side = smooth(0.12, 0.21, Math.abs(v.z)),
      up = v.y / 0.33;
    if (v.x > 0) v.x += 0.045 * side * smooth(1, 0.4, up) + 0.012 * Math.exp(-(((up + 0.45) / 0.35) ** 2));
    v.z *= 1 - 0.16 * smooth(0.2, 1, up);
    const y = v.y + 0.83;
    v.x += -0.355 - Math.max(0, y - 0.5) * 0.3;
    v.y = y;
    v.z += z;
  });
  const head = warp(softBox(0.1, 0.17, 0.26, 0.045, 8), (v) => {
    v.z *= 1 - 0.12 * smooth(0, 0.085, v.y);
    v.x += -0.59;
    v.y += 1.255;
    v.z += z;
  });
  for (const g of [cushion, back, head]) g.computeVertexNormals();
  return [cushion, back, head];
}

export function addInterior(m: Get, rest: Rest, build: CarBuild) {
  const block = (name: string) => build.blocks.filter((s) => s.name === name).flatMap((s) => s.tris);
  const panel = (name: string) => build.panels.find((p) => p.def.name === name)!.tris;
  const near = (tris: Tri[], c: V3) => {
    const d = (t: Tri) => Math.hypot(...[0, 1, 2].map((k) => (rest.p(t[0])[k] + rest.p(t[1])[k] + rest.p(t[2])[k]) / 3 - c[k]));
    return [tris.reduce((a, t) => (d(t) < d(a) ? t : a))];
  };
  const dash = block('dash');
  m('dash').attach(rest, [...dash, ...panel('windshield')], dashShell(), 'vertex');

  // 方向盘：真皮轮圈、气囊盖、三根辐条
  const on = near(dash, [0.52, 0.8, DRIVER]);
  const wheel = (s: 'liner' | 'chrome', g: THREE.BufferGeometry) => m(s).attach(rest, on, g.rotateY(Math.PI / 2).rotateZ(-0.42).translate(0.36, 0.87, DRIVER), 'whole');
  wheel('liner', warp(new THREE.TorusGeometry(0.184, 0.0165, 14, 72), (v) => {
    // 三点、九点位置稍粗，手握的地方
    const a = Math.abs(Math.atan2(v.y, Math.abs(v.x)) - 0.25);
    v.z *= 1 + 0.18 * smooth(0.3, 0.1, a);
  }));
  wheel('liner', warp(softBox(0.17, 0.125, 0.055, 0.024, 8), (v) => (v.x *= 1 - 0.16 * smooth(0.02, -0.06, v.y))));
  for (const [a, w] of [[0.1, 0.03], [Math.PI - 0.1, 0.03], [-Math.PI / 2, 0.046]]) {
    wheel('liner', softBox(0.13, w, 0.018, 0.008, 4).translate(0.12, 0, -0.004).rotateZ(a));
    wheel('chrome', softBox(0.075, w * 0.36, 0.006, 0.0025, 3).translate(0.125, 0, 0.0075).rotateZ(a));
  }
  wheel('chrome', new THREE.TorusGeometry(0.017, 0.0022, 6, 28).translate(0, 0.004, 0.0275));
  const column = (g: THREE.BufferGeometry) => m('liner').attach(rest, on, g, 'whole');
  column(softBox(0.2, 0.085, 0.1, 0.03, 5).rotateZ(-0.42).translate(0.47, 0.82, DRIVER));
  for (const s of [1, -1]) column(new THREE.CapsuleGeometry(0.0085, 0.12, 4, 10).rotateX(Math.PI / 2 - s * 0.2).translate(0.42, 0.862, DRIVER + s * 0.115));

  for (const [name, side] of [['doorFR', 1], ['doorFL', -1], ['doorRR', 1], ['doorRL', -1]] as const) {
    const front = name[4] === 'F';
    m('door').attach(rest, panel(name), front ? doorTrim(side, -0.085, 0.86) : doorTrim(side, -0.86, -0.13), 'vertex');
    const x = front ? 0.5 : -0.42,
      y = 0.795,
      z = onSurface(side > 0 ? 'right' : 'left', x, y)[2] - side * 0.052;
    m('chrome').attach(rest, near(panel(name), [x, y, z]), softBox(0.1, 0.018, 0.012, 0.005, 4).translate(x, y, z), 'whole');
  }

  // 门槛内侧的护板，盖住地板和外板之间的缝
  const floor = build.sheets.find((p) => p.name === 'floor')!.tris;
  for (const s of [1, -1]) m('liner').attach(rest, floor, softBox(1.86, 0.11, 0.17, 0.03, 12).translate(0.02, 0.325, s * 0.76), 'vertex');

  const seats = block('seat');
  for (const s of [1, -1]) {
    const z = s > 0 ? 0.4 : -0.4;
    const mine = seats.filter((t) => rest.p(t[0])[2] * s > 0);
    const [cushion, back, head] = seat(z);
    for (const g of [cushion, back]) m('seat').attach(rest, mine, g, 'vertex');
    m('seat').attach(rest, near(mine, [-0.52, 1.1, z]), head, 'whole');
    for (const o of [0.055, -0.055]) m('chrome').attach(rest, near(mine, [-0.5, 1.1, z]), new THREE.CylinderGeometry(0.006, 0.006, 0.12, 8).rotateZ(0.29).translate(-0.57, 1.16, z + o), 'whole');
  }

  // 后排长椅
  const bench = block('bench');
  const rear = [
    warp(softBox(0.54, 0.19, 1.24, 0.06, 16), (v) => {
      const dip = Math.cos((Math.min(0.6, Math.abs(v.z)) / 0.6) * Math.PI * 2) * 0.5 - 0.5;
      if (v.y > 0) v.y += 0.012 * dip + 0.025 * smooth(0, 0.27, v.x);
      v.set(v.x - 0.79, v.y + 0.45, v.z);
    }),
    warp(softBox(0.16, 0.54, 1.24, 0.05, 16), (v) => {
      const y = v.y + 0.79;
      v.set(v.x - 1.02 - Math.max(0, y - 0.52) * 0.3, y, v.z);
    }),
  ];
  for (const g of rear) {
    g.computeVertexNormals();
    m('seat').attach(rest, bench, g, 'vertex');
  }

  // 车内后视镜：圆角壳子，一根短杆连到风挡
  const up = near(panel('windshield'), [0.3, 1.37, 0]);
  m('liner').attach(rest, up, softBox(0.036, 0.074, 0.25, 0.017, 8).rotateY(0.24).translate(0.29, 1.3, 0), 'whole');
  m('mirror').attach(rest, up, new THREE.PlaneGeometry(0.232, 0.06).rotateY(-Math.PI / 2 + 0.24).translate(0.2703, 1.3, 0), 'whole');
  m('black').attach(rest, up, new THREE.CylinderGeometry(0.008, 0.011, 0.075, 12).rotateZ(-0.55).translate(0.318, 1.338, 0), 'whole');
  // 遮阳板收在车顶前沿
  const roof = panel('roof');
  for (const s of [1, -1]) m('liner').attach(rest, near(roof, [0.17, 1.4, s * 0.33]), softBox(0.17, 0.02, 0.37, 0.009, 5).rotateZ(-0.33).translate(0.15, 1.378, s * 0.33), 'whole');
  // 顶灯：硬塑料壳加两块乳白罩，车顶弯了它也不弯
  const lampAt = near(roof, [0.02, 1.45, 0]);
  const lampY = onSurface('top', 0.02, 0)[1] - 0.012;
  m('liner').attach(rest, lampAt, softBox(0.096, 0.022, 0.156, 0.009, 6).translate(0.02, lampY, 0), 'whole');
  for (const s of [1, -1]) m('lens').attach(rest, lampAt, softBox(0.07, 0.014, 0.06, 0.006, 6).translate(0.02, lampY - 0.008, s * 0.034), 'whole');
}
