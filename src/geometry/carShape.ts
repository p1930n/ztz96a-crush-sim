/**
 * 轿车外形。整个车壳是一个隐式曲面 F(x,y,z)=0（F<0 在车内），
 * 车门、引擎盖、玻璃都是在这张曲面上裁出来的，所以接缝天然对齐。
 *
 * 坐标：x 向前，y 向上，z 向右。原点在车辆中心正下方的地面。
 */
import { CAR } from '../spec';
import { arc, curve, line, pointAt, segLength, type Loop, type Outline, type P2, type Segment } from './mesh2d';

export type V3 = [number, number, number];
/** 裁片所在的投影方向。side: (x,y)，top: (x,z)，front/rear: (z,y)。 */
export type Domain = 'left' | 'right' | 'top' | 'front' | 'rear';

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

/** 单调三次插值，保证曲线不会在控制点之间冒出鼓包。 */
function spline(...pts: P2[]): (x: number) => number {
  const n = pts.length;
  const d = pts.slice(1).map((p, i) => (p[1] - pts[i][1]) / (p[0] - pts[i][0]));
  const m = pts.map((_, i) => {
    if (i === 0) return d[0];
    if (i === n - 1) return d[n - 2];
    return d[i - 1] * d[i] <= 0 ? 0 : (2 * d[i - 1] * d[i]) / (d[i - 1] + d[i]);
  });
  return (x) => {
    if (x <= pts[0][0]) return pts[0][1] + m[0] * (x - pts[0][0]);
    if (x >= pts[n - 1][0]) return pts[n - 1][1] + m[n - 1] * (x - pts[n - 1][0]);
    let i = 0;
    while (x > pts[i + 1][0]) i++;
    const h = pts[i + 1][0] - pts[i][0];
    const t = (x - pts[i][0]) / h;
    const t2 = t * t,
      t3 = t2 * t;
    return (
      (2 * t3 - 3 * t2 + 1) * pts[i][1] +
      (t3 - 2 * t2 + t) * h * m[i] +
      (-2 * t3 + 3 * t2) * pts[i + 1][1] +
      (t3 - t2) * h * m[i + 1]
    );
  };
}

const smax = (a: number, b: number, k: number) => {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.max(a, b) + h * h * k * 0.25;
};
const smin = (a: number, b: number, k: number) => -smax(-a, -b, k);

const deckHeight = spline(
  [-2.3, 1.0],
  [-2.05, 1.065],
  [-1.6, 1.1],
  [-0.4, 1.045],
  [0.95, 1.01],
  [1.45, 0.965],
  [1.9, 0.875],
  [2.3, 0.72],
);
const planWidth = spline([-2.3, 0.8], [-1.95, 0.865], [-1.35, 0.9], [0, 0.9], [1.4, 0.895], [1.9, 0.86], [2.3, 0.755]);

const ARCH_R = 0.372;

function lowerBody(x: number, y: number, z: number): number {
  const az = Math.abs(z);
  let w = planWidth(x);
  const dy = y - 0.62;
  w *= dy < 0 ? 1 - 0.05 * (dy / 0.4) ** 2 : 1 - 0.075 * (dy / 0.4) ** 2;
  // 腰线：一条浅浅的折痕
  w += 0.012 * Math.exp(-(((y - 0.8 - 0.02 * x) / 0.06) ** 2)) * clamp((1.95 - Math.abs(x)) / 0.3, 0, 1);
  // 门板下部内凹
  w -= 0.014 * Math.exp(-(((y - 0.42) / 0.09) ** 2)) * clamp((1.0 - Math.abs(x + 0.02)) / 0.2, 0, 1);
  // 轮眉外扩
  for (const ax of [CAR.frontAxle, CAR.rearAxle]) {
    const r = Math.hypot(x - ax, y - CAR.tyreRadius);
    w += 0.016 * Math.exp(-(((r - ARCH_R) / 0.07) ** 2));
  }
  const side = az - w;
  // 引擎盖两条纵向筋
  const rib = x > 0.9 ? 0.012 * Math.exp(-(((az - 0.5 + 0.09 * (x - 1)) / 0.06) ** 2)) : 0;
  const top = y - deckHeight(x) - rib + 0.02 * (az / 0.8) ** 2;
  const yf = y - 0.47;
  const front = x - (2.3 - 0.2 * (az / 0.85) ** 2.6 - (yf > 0 ? 0.55 : 0.5) * yf * yf);
  const yr = y - 0.6;
  const rear = -x - (2.3 - 0.13 * (az / 0.85) ** 2.8 - (yr > 0 ? 0.35 : 0.45) * yr * yr);
  let f = smax(side, top, 0.17);
  f = smax(f, front, 0.13);
  f = smax(f, rear, 0.11);
  return f;
}

function greenhouse(x: number, y: number, z: number): number {
  const az = Math.abs(z);
  const wrap = (az / 0.7) ** 2;
  const shield = 1.0 + (1.02 - (x + 0.1 * wrap)) * 0.535;
  const roof = 1.46 - 0.07 * ((x + 0.32) / 1.0) ** 2;
  const back = 1.085 + (x - 0.07 * wrap + 1.66) * 0.52;
  const r = smin(smin(shield, back, 0.05), roof, 0.055) - 0.035 * (az / 0.6) ** 2;
  const top = (y - r) * (x > 0.25 || x < -1.0 ? 0.885 : 0.99);
  const dy = y - 0.95;
  const w = 0.838 - 0.4 * dy - 0.16 * dy * dy - 0.03 * ((x + 0.25) / 1.2) ** 2;
  // 座舱只存在于腰线以上，否则会在车身下部冒出来
  return Math.max(smax((az - w) * 0.92, top, 0.11), 0.9 - y);
}

export function carField(x: number, y: number, z: number): number {
  return Math.min(lowerBody(x, y, z), greenhouse(x, y, z));
}

export function carNormal(x: number, y: number, z: number): V3 {
  const e = 1.5e-3;
  const nx = carField(x + e, y, z) - carField(x - e, y, z);
  const ny = carField(x, y + e, z) - carField(x, y - e, z);
  const nz = carField(x, y, z + e) - carField(x, y, z - e);
  const L = Math.hypot(nx, ny, nz) || 1;
  return [nx / L, ny / L, nz / L];
}

/** 沿投影轴从外向内找曲面上的点。 */
export function onSurface(d: Domain, u: number, v: number): V3 {
  const at = (t: number): V3 => {
    switch (d) {
      case 'right':
        return [u, v, t];
      case 'left':
        return [u, v, -t];
      case 'top':
        return [u, t, v];
      case 'front':
        return [t, v, u];
      case 'rear':
        return [-t, v, u];
    }
  };
  const f = (t: number) => carField(...at(t));
  let hi = d === 'top' ? 1.7 : d === 'front' || d === 'rear' ? 2.6 : 1.2;
  const step = 0.02;
  let lo = hi;
  while (lo > 0 && f(lo) > 0) {
    hi = lo;
    lo -= step;
  }
  for (let i = 0; i < 24; i++) {
    const m = (lo + hi) / 2;
    if (f(m) > 0) hi = m;
    else lo = m;
  }
  return at((lo + hi) / 2);
}

export type Material = 'paint' | 'glass' | 'windshield' | 'plastic';

export interface PanelDef {
  name: string;
  domain: Domain;
  outline: Outline;
  material: Material;
  /** 板厚换算的面密度 kg/m² */
  areal: number;
  /** 网格尺寸倍率 */
  scale?: number;
  /** 内加强层：离外板多远；0 表示没有 */
  inner?: number;
}

// ---- 接缝曲线 ----------------------------------------------------------

/** 车顶/风挡/引擎盖/后备箱盖 与侧围的分界线，用 z 表示。 */
const hoodEdge = (x: number) => 0.745 - 0.1 * clamp((x - 1.0) / 1.1, 0, 1) ** 1.6;
const deckEdge = (x: number) => 0.7 - 0.05 * clamp((-1.6 - x) / 0.55, 0, 1);
const roofEdge = spline([-1.7, 0.69], [-1.35, 0.635], [-1.0, 0.565], [-0.4, 0.56], [0.25, 0.575], [0.6, 0.645], [1.0, 0.735]);

const yOn = (x: number, z: number) => onSurface('top', x, z)[1];
/** 侧围上缘的高度（与车顶、前后风挡的接缝）。 */
const railY = (x: number) => yOn(x, roofEdge(x));

const COWL = 0.985; // 风挡下沿
const HEADER = 0.27; // 风挡上沿
const REAR_HEADER = -1.02;
const DECK = -1.625; // 后风挡下沿
const TAIL = -2.13;
const HOOD_FRONT_Y = 0.735;
const NOSE_Z = 0.6;
const TAIL_Z = 0.65;
const SILL = 0.21;
const BELT = 0.955;
const GAP = 0.0035; // 板件之间的缝隙的一半

const noseX = (z: number, y: number) => onSurface('front', z, y)[0];
const tailX = (z: number, y: number) => onSurface('rear', z, y)[0];

/** 把闭合轮廓整体向内收一点，形成可见的板缝。 */
function shrink(loop: Loop, d: number): Loop {
  const all = loop.flatMap((s) => s.slice(0, -1));
  let area = 0;
  all.forEach((p, i) => {
    const q = all[(i + 1) % all.length];
    area += p[0] * q[1] - q[0] * p[1];
  });
  const sgn = area > 0 ? 1 : -1;
  const n = all.length;
  const off = all.map((p, i): P2 => {
    const a = all[(i + n - 1) % n],
      b = all[(i + 1) % n];
    const e1 = Math.hypot(p[0] - a[0], p[1] - a[1]) || 1;
    const e2 = Math.hypot(b[0] - p[0], b[1] - p[1]) || 1;
    const n1: P2 = [(-(p[1] - a[1]) / e1) * sgn, ((p[0] - a[0]) / e1) * sgn];
    const n2: P2 = [(-(b[1] - p[1]) / e2) * sgn, ((b[0] - p[0]) / e2) * sgn];
    let mx = n1[0] + n2[0],
      my = n1[1] + n2[1];
    const L = Math.hypot(mx, my) || 1;
    mx /= L;
    my /= L;
    const k = d / Math.max(0.35, mx * n1[0] + my * n1[1]);
    return [p[0] + mx * k, p[1] + my * k];
  });
  let i = 0;
  return loop.map((s) => {
    const m = s.length - 1;
    const seg = Array.from({ length: m + 1 }, (_, k) => off[(i + k) % n]);
    i += m;
    return seg;
  });
}


/** 门框上沿：比车顶接缝低一条立柱的宽度。 */
const doorTop = (x: number) => railY(x) - (x > HEADER ? 0.062 : x < -0.75 ? 0.052 + (-0.75 - x) * 0.12 : 0.05);

function archSegment(cx: number, yFrom: number, dir: 1 | -1): Segment {
  // 从前/后某一侧的下端，绕过轮子上方，到另一侧同高处
  const s = Math.asin((yFrom - CAR.tyreRadius) / ARCH_R);
  return dir > 0 ? arc(cx, CAR.tyreRadius, ARCH_R, Math.PI - s, s) : arc(cx, CAR.tyreRadius, ARCH_R, s, Math.PI - s);
}

const FD0 = 0.915; // 前门前缘
const BP = -0.105; // B 柱中线
const DOOR_SILL = 0.3;

const frontDoor: Loop = (() => {
  const xA = 0.80;
  const top = curve((t) => {
    const x = BP + (xA - BP) * t;
    return [x, doorTop(x)];
  });
  const end = top[top.length - 1];
  return [
    line([FD0, DOOR_SILL], [BP, DOOR_SILL]),
    line([BP, DOOR_SILL], [BP, BELT]),
    line([BP, BELT], top[0]),
    top,
    line(end, [FD0, 0.93]),
    line([FD0, 0.93], [FD0, DOOR_SILL]),
  ];
})();

const RD1 = -0.985;
const rearDoor: Loop = (() => {
  const s0 = Math.asin((DOOR_SILL - CAR.tyreRadius) / (ARCH_R + 0.05));
  const a1 = 0.86;
  const wheel = arc(CAR.rearAxle, CAR.tyreRadius, ARCH_R + 0.05, s0, a1);
  const up = wheel[wheel.length - 1];
  const top = curve((t) => {
    const x = RD1 + 0.03 + (BP - RD1 - 0.03) * t;
    return [x, doorTop(x)];
  });
  return [
    line([BP, DOOR_SILL], wheel[0]),
    wheel,
    line(up, [RD1, BELT - 0.02]),
    line([RD1, BELT - 0.02], top[0]),
    top,
    line(top[top.length - 1], [BP, BELT]),
    line([BP, BELT], [BP, DOOR_SILL]),
  ];
})();

const frame = 0.036;
const frontWindow: Loop = (() => {
  const x0 = BP - -frame + 0.012,
    x1 = 0.73;
  const top = curve((t) => {
    const x = x0 + (x1 - x0) * t;
    return [x, doorTop(x) - frame];
  });
  return [line(top[top.length - 1], [x1 + 0.03, BELT]), line([x1 + 0.03, BELT], [x0, BELT]), line([x0, BELT], top[0]), top];
})();
const rearWindow: Loop = (() => {
  const x0 = RD1 + 0.075,
    x1 = BP - frame - 0.012;
  const top = curve((t) => {
    const x = x0 + (x1 - x0) * t;
    return [x, doorTop(x) - frame];
  });
  return [line(top[top.length - 1], [x1, BELT]), line([x1, BELT], [x0 - 0.02, BELT]), line([x0 - 0.02, BELT], top[0]), top];
})();

/** 侧围：A 柱、车顶边梁、C 柱、后翼子板、门槛一体冲压，门洞是孔。 */
const bodySide: Loop = (() => {
  const wheel = archSegment(CAR.rearAxle, 0.24, 1).slice().reverse();
  const wheelFront = wheel[0],
    wheelRear = wheel[wheel.length - 1];
  const tailTop: P2 = [TAIL, yOn(TAIL, deckEdge(TAIL))];
  const deckSeam = curve((t) => {
    const x = TAIL + (DECK - TAIL) * t;
    return [x, yOn(x, deckEdge(x))];
  }, 24);
  const pillarSeam = curve((t) => {
    const x = DECK + (COWL - DECK) * t;
    return [x, railY(x)];
  }, 120);
  const tailEdge = curve((t) => {
    const y = tailTop[1] + (0.64 - tailTop[1]) * (1 - t);
    return [Math.max(tailX(TAIL_Z, y) + 0.0, TAIL - 0.12), y];
  }, 12);
  return [
    line([FD0 + 0.02, SILL], wheelFront),
    wheel,
    line(wheelRear, [-1.8, 0.24]),
    line([-1.8, 0.24], [-1.82, 0.6]),
    line([-1.82, 0.6], tailEdge[0]),
    tailEdge,
    line(tailEdge[tailEdge.length - 1], deckSeam[0]),
    deckSeam,
    line(deckSeam[deckSeam.length - 1], pillarSeam[0]),
    pillarSeam,
    line(pillarSeam[pillarSeam.length - 1], [FD0 + 0.02, 0.945]),
    line([FD0 + 0.02, 0.945], [FD0 + 0.02, SILL]),
  ].filter((s) => segLength(s) > 1e-4);
})();

/** 两个门洞合成一个孔。 */
const doorHole: Loop = [
  frontDoor[0],
  ...rearDoor.slice(0, 5),
  line(rearDoor[4][rearDoor[4].length - 1], frontDoor[3][0]),
  frontDoor[3],
  frontDoor[4],
  frontDoor[5],
].filter((s) => segLength(s) > 1e-4);

const fender: Loop = (() => {
  const wheel = archSegment(CAR.frontAxle, 0.24, 1).slice().reverse();
  const hoodSeam = curve((t) => {
    const x = 2.0 + (COWL - 2.0) * t;
    return [x, yOn(x, hoodEdge(x))];
  });
  const e = wheel[wheel.length - 1];
  const s = wheel[0];
  return [
    line([1.8, 0.24], s),
    wheel,
    line(e, [FD0 + 0.02, 0.24]),
    line([FD0 + 0.02, 0.24], [FD0 + 0.02, 0.945]),
    line([FD0 + 0.02, 0.945], hoodSeam[hoodSeam.length - 1]),
    [...hoodSeam].reverse(),
    line(hoodSeam[0], [2.0, 0.66]),
    line([2.0, 0.66], [1.83, 0.62]),
    line([1.83, 0.62], [1.8, 0.24]),
  ];
})();

/** 引擎盖侧边：前段收窄到与前脸同宽。 */
const hoodSide = (() => {
  const xf = noseX(NOSE_Z, HOOD_FRONT_Y);
  return (x: number) => (x > 2.0 ? hoodEdge(2.0) + ((NOSE_Z - hoodEdge(2.0)) * (x - 2.0)) / Math.max(0.02, xf - 2.0) : hoodEdge(x));
})();

const bumperSideF: Loop = (() => {
  const nose = curve((t) => {
    const y = 0.2 + (HOOD_FRONT_Y - 0.2) * t;
    return [noseX(NOSE_Z, y), y];
  }, 24);
  const end = nose[nose.length - 1];
  const topEdge = curve((t) => {
    const x = end[0] + (2.0 - end[0]) * t;
    return t === 0 ? end : [x, yOn(x, hoodSide(x))];
  }, 16);
  const topBack = topEdge[topEdge.length - 1];
  return [
    line([1.8, 0.24], [1.84, 0.2]),
    line([1.84, 0.2], nose[0]),
    nose,
    topEdge,
    line(topBack, [2.0, 0.66]),
    line([2.0, 0.66], [1.83, 0.62]),
    line([1.83, 0.62], [1.8, 0.24]),
  ];
})();

const bumperSideR: Loop = (() => {
  const tail = curve((t) => {
    const y = 0.23 + (0.64 - 0.23) * t;
    return [tailX(TAIL_Z, y), y];
  }, 24);
  return [
    line([-1.8, 0.24], [-1.84, 0.22]),
    line([-1.84, 0.22], tail[0]),
    tail,
    line(tail[tail.length - 1], [-1.82, 0.6]),
    line([-1.82, 0.6], [-1.8, 0.24]),
  ];
})();

/** 左右对称的 top 域裁片：给出两条横边和侧边函数。 */
function topStrip(front: (z: number) => number, rear: (z: number) => number, edge: (x: number) => number, zf: number, zr: number): Loop {
  const f0 = front(zf),
    r0 = rear(zr);
  const side = (s: 1 | -1) =>
    curve((t) => {
      const x = f0 + (r0 - f0) * t;
      return [x, s * edge(x)];
    });
  const right = side(1),
    left = side(-1);
  return [
    curve((t) => {
      const z = -zf + 2 * zf * t;
      return [front(z), z];
    }),
    right,
    curve((t) => {
      const z = zr - 2 * zr * t;
      return [rear(z), z];
    }),
    [...left].reverse(),
  ];
}

const hood = topStrip((z) => noseX(z, HOOD_FRONT_Y), (z) => COWL - 0.05 * (z / 0.7) ** 2, hoodSide, NOSE_Z, hoodEdge(COWL));

const bow = (x: number, k: number, w: number) => (z: number) => x - k * (z / w) ** 2;
const windshield = topStrip(bow(COWL, 0.05, 0.7), bow(HEADER, 0.05, 0.57), roofEdge, roofEdge(COWL), roofEdge(HEADER));
const roof = topStrip(bow(HEADER, 0.05, 0.57), bow(REAR_HEADER, -0.03, 0.57), roofEdge, roofEdge(HEADER), roofEdge(REAR_HEADER));
const backlight = topStrip(bow(REAR_HEADER, -0.03, 0.57), bow(DECK, -0.03, 0.69), roofEdge, roofEdge(REAR_HEADER), roofEdge(DECK));
const trunk = topStrip(bow(DECK, -0.03, 0.69), (_z) => TAIL, deckEdge, deckEdge(DECK), deckEdge(TAIL));

const frontFace: Loop = [
  line([-NOSE_Z, 0.2], [NOSE_Z, 0.2]),
  line([NOSE_Z, 0.2], [NOSE_Z, HOOD_FRONT_Y]),
  line([NOSE_Z, HOOD_FRONT_Y], [-NOSE_Z, HOOD_FRONT_Y]),
  line([-NOSE_Z, HOOD_FRONT_Y], [-NOSE_Z, 0.2]),
];
const rearFace: Loop = [
  line([-TAIL_Z, 0.23], [TAIL_Z, 0.23]),
  line([TAIL_Z, 0.23], [TAIL_Z, 0.64]),
  line([TAIL_Z, 0.64], [-TAIL_Z, 0.64]),
  line([-TAIL_Z, 0.64], [-TAIL_Z, 0.23]),
];
/** 后备箱盖的竖直面。上沿是一条贴着曲面的线。 */
const tailPanel: Loop = (() => {
  const top = curve((t) => {
    const z = TAIL_Z - 2 * TAIL_Z * t;
    return [z, yOn(TAIL, z)];
  });
  return [
    line([-TAIL_Z, 0.64], [TAIL_Z, 0.64]),
    line([TAIL_Z, 0.64], top[0]),
    top,
    line(top[top.length - 1], [-TAIL_Z, 0.64]),
  ];
})();

const STEEL = 6.3; // 0.8 mm 钢板

export const PANELS: PanelDef[] = (() => {
  const out: PanelDef[] = [];
  const add = (name: string, domain: Domain, outer: Loop, holes: Loop[], material: Material, areal: number, extra: Partial<PanelDef> = {}) =>
    out.push({
      name,
      domain,
      material,
      areal,
      outline: { outer: name.startsWith('bumper') ? outer : shrink(outer, GAP), holes: holes.map((h) => shrink(h, -GAP)) },
      ...extra,
    });
  add('hood', 'top', hood, [], 'paint', STEEL, { inner: 0.03 });
  add('windshield', 'top', windshield, [], 'windshield', 11);
  add('roof', 'top', roof, [], 'paint', STEEL);
  add('backlight', 'top', backlight, [], 'glass', 9);
  add('trunk', 'top', trunk, [], 'paint', STEEL, { inner: 0.03 });
  add('tail', 'rear', tailPanel, [], 'paint', STEEL, { inner: 0.03 });
  add('bumperF', 'front', frontFace, [], 'paint', 4);
  add('bumperR', 'rear', rearFace, [], 'paint', 4);
  for (const s of ['left', 'right'] as const) {
    const t = s === 'left' ? 'L' : 'R';
    add('side' + t, s, bodySide, [doorHole], 'paint', STEEL);
    add('fender' + t, s, fender, [], 'paint', STEEL);
    add('bumperF' + t, s, bumperSideF, [], 'paint', 4);
    add('bumperR' + t, s, bumperSideR, [], 'paint', 4);
    add('doorF' + t, s, frontDoor, [frontWindow], 'paint', STEEL, { inner: 0.06 });
    add('doorR' + t, s, rearDoor, [rearWindow], 'paint', STEEL, { inner: 0.06 });
    add('windowF' + t, s, frontWindow, [], 'glass', 9);
    add('windowR' + t, s, rearWindow, [], 'glass', 9);
  }
  return out;
})();

/** 贴在外板上的小件（车灯、格栅、门把手…），只影响画面。 */
export interface OverlayDef {
  name: string;
  domain: Domain;
  outline: Outline;
  material: 'lamp' | 'tail' | 'black' | 'chrome' | 'plate' | 'amber';
  lift: number;
}

function roundRect(x0: number, y0: number, x1: number, y1: number, r: number): Loop {
  return [
    line([x0 + r, y0], [x1 - r, y0]),
    arc(x1 - r, y0 + r, r, -Math.PI / 2, 0, 6),
    line([x1, y0 + r], [x1, y1 - r]),
    arc(x1 - r, y1 - r, r, 0, Math.PI / 2, 6),
    line([x1 - r, y1], [x0 + r, y1]),
    arc(x0 + r, y1 - r, r, Math.PI / 2, Math.PI, 6),
    line([x0, y1 - r], [x0, y0 + r]),
    arc(x0 + r, y0 + r, r, Math.PI, Math.PI * 1.5, 6),
  ];
}
const quad = (...p: P2[]): Loop => p.map((a, i) => line(a, p[(i + 1) % p.length]));

/** 沿闭合轮廓的一圈窄条，用作窗框密封条。 */
function ring(l: Loop, inner: number, outer: number): Outline {
  return { outer: shrink(l, -outer), holes: [shrink(l, inner)] };
}

export const OVERLAYS: OverlayDef[] = (() => {
  const o: OverlayDef[] = [];
  const add = (name: string, domain: Domain, outer: Loop, material: OverlayDef['material'], lift = 0.003) =>
    o.push({ name, domain, outline: { outer }, material, lift });
  add('grille', 'front', roundRect(-0.4, 0.56, 0.4, 0.69, 0.03), 'black');
  add('intake', 'front', roundRect(-0.5, 0.25, 0.5, 0.4, 0.04), 'black');
  for (const y of [0.592, 0.625, 0.658]) add('slat', 'front', roundRect(-0.375, y - 0.005, 0.375, y + 0.005, 0.004), 'chrome', 0.007);
  add('plateF', 'front', roundRect(-0.22, 0.405, 0.22, 0.545, 0.01), 'plate', 0.008);
  add('plateR', 'rear', roundRect(-0.22, 0.7, 0.22, 0.84, 0.01), 'plate', 0.006);
  add('trimR', 'rear', roundRect(-0.42, 0.845, 0.42, 0.86, 0.006), 'chrome', 0.006);
  add('diffuser', 'rear', roundRect(-0.56, 0.245, 0.56, 0.34, 0.03), 'black');
  for (const m of [1, -1] as const) {
    const side = m > 0 ? 'right' : 'left';
    const q = (...p: P2[]) => quad(...p.map(([z, y]) => [m * z, y] as P2));
    add('lampF', 'front', q([0.44, 0.6], [0.6, 0.6], [0.6, 0.72], [0.47, 0.7]), 'lamp', 0.004);
    add('lampFs', side, quad([noseX(NOSE_Z, 0.6) - 0.002, 0.6], [noseX(NOSE_Z, 0.72) - 0.002, 0.72], [1.93, 0.77], [1.99, 0.665]), 'lamp', 0.004);
    add('fog', 'front', m > 0 ? roundRect(0.52, 0.3, 0.58, 0.36, 0.028) : roundRect(-0.58, 0.3, -0.52, 0.36, 0.028), 'lamp', 0.005);
    add('tailR', 'rear', q([0.36, 0.72], [0.645, 0.7], [0.645, 0.9], [0.38, 0.86]), 'tail', 0.005);
    add('tailS', side, quad([tailX(TAIL_Z, 0.7) + 0.004, 0.7], [tailX(TAIL_Z, 0.9) + 0.004, 0.9], [-1.99, 0.885], [-1.95, 0.78]), 'tail', 0.004);
    add('reflR', 'rear', m > 0 ? roundRect(0.5, 0.4, 0.62, 0.43, 0.01) : roundRect(-0.62, 0.4, -0.5, 0.43, 0.01), 'tail', 0.004);
    add('sillTrim', side, quad([0.92, 0.215], [-0.84, 0.215], [-0.84, 0.262], [0.92, 0.262]), 'black', 0.004);
    add('handleF', side, roundRect(0.0, 0.83, 0.17, 0.857, 0.012), 'chrome', 0.022);
    add('handleR', side, roundRect(-0.86, 0.835, -0.69, 0.862, 0.012), 'chrome', 0.022);
    o.push({ name: 'sealF', domain: side, outline: ring(frontWindow, 0.002, 0.014), material: 'black', lift: 0.004 });
    o.push({ name: 'sealR', domain: side, outline: ring(rearWindow, 0.002, 0.014), material: 'black', lift: 0.004 });
    add('pillarB', side, quad([BP - frame - 0.008, BELT + 0.01], [BP + frame + 0.008, BELT + 0.01], [BP + frame + 0.008, doorTop(BP) - 0.02], [BP - frame - 0.008, doorTop(BP) - 0.02]), 'black', 0.005);
    add('repeater', side, roundRect(1.0, 0.72, 1.06, 0.74, 0.008), 'amber', 0.005);
  }
  o.push({ name: 'sealWS', domain: 'top', outline: { outer: shrink(windshield, 0.004), holes: [shrink(windshield, 0.034)] }, material: 'black', lift: 0.003 });
  o.push({ name: 'sealBL', domain: 'top', outline: { outer: shrink(backlight, 0.004), holes: [shrink(backlight, 0.034)] }, material: 'black', lift: 0.003 });
  return o;
})();

export { pointAt };
