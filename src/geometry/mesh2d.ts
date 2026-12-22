import Delaunator from 'delaunator';

export type P2 = [number, number];

/** 一段平滑曲线，用密集折线表示。段与段的交点就是角点。 */
export type Segment = P2[];
/** 首尾相接的闭合轮廓。 */
export type Loop = Segment[];

export interface Outline {
  outer: Loop;
  holes?: Loop[];
}

/** 粗网格的一条边界边，以及它在原始曲线上对应的弧段，细分时用来贴回曲线。 */
export interface BoundaryEdge {
  a: number;
  b: number;
  curve: Segment;
  s0: number;
  s1: number;
}

export interface Mesh2D {
  pts: P2[];
  tris: [number, number, number][];
  boundary: BoundaryEdge[];
}

const dist = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function line(a: P2, b: P2): Segment {
  return [a, b];
}

export function arc(cx: number, cy: number, r: number, a0: number, a1: number, n = 48): Segment {
  const out: Segment = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n;
    out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return out;
}

/** 对 t∈[0,1] 的函数密采样。 */
export function curve(f: (t: number) => P2, n = 48): Segment {
  return Array.from({ length: n + 1 }, (_, i) => f(i / n));
}

/** 由角点依次连直线组成闭合轮廓。 */
export function polygon(...c: P2[]): Loop {
  return c.map((p, i) => line(p, c[(i + 1) % c.length]));
}

export function rect(x0: number, y0: number, x1: number, y1: number): Loop {
  return polygon([x0, y0], [x1, y0], [x1, y1], [x0, y1]);
}

export function mirrorLoop(l: Loop): Loop {
  return l.map((s) => s.map(([x, y]) => [-x, y] as P2));
}

export function segLength(s: Segment): number {
  let L = 0;
  for (let i = 1; i < s.length; i++) L += dist(s[i - 1], s[i]);
  return L;
}

export function pointAt(s: Segment, target: number): P2 {
  let L = 0;
  for (let i = 1; i < s.length; i++) {
    const d = dist(s[i - 1], s[i]);
    if (L + d >= target && d > 0) {
      const f = Math.max(0, (target - L) / d);
      return [s[i - 1][0] + (s[i][0] - s[i - 1][0]) * f, s[i - 1][1] + (s[i][1] - s[i - 1][1]) * f];
    }
    L += d;
  }
  return s[s.length - 1];
}

const flatten = (l: Loop): P2[] => l.flatMap((s) => s.slice(0, -1));

export function inside(poly: P2[], x: number, y: number): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

export function outlineContains(o: Outline): (x: number, y: number) => boolean {
  const outer = flatten(o.outer);
  const holes = (o.holes ?? []).map(flatten);
  return (x, y) => inside(outer, x, y) && !holes.some((h) => inside(h, x, y));
}

/** 确定性随机数：物理线程和画面线程各自建模，必须得到同一张网格。 */
export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 把带孔轮廓剖分成大小均匀但走向不规则的三角形。
 * 不规则很重要：规则网格压皱后折痕会沿网格线排列，看着很假。
 */
export function triangulate(o: Outline, h: number, seed = 1): Mesh2D {
  const rand = rng(seed);
  const pts: P2[] = [];
  const boundary: BoundaryEdge[] = [];

  for (const loop of [o.outer, ...(o.holes ?? [])]) {
    const first = pts.length;
    for (const seg of loop) {
      const L = segLength(seg);
      const n = Math.max(1, Math.round(L / h));
      for (let i = 0; i < n; i++) {
        pts.push(pointAt(seg, (L * i) / n));
        boundary.push({
          a: pts.length - 1,
          b: pts.length,
          curve: seg,
          s0: (L * i) / n,
          s1: (L * (i + 1)) / n,
        });
      }
    }
    boundary[boundary.length - 1].b = first;
  }

  const isIn = outlineContains(o);
  const nb = pts.length;
  let x0 = Infinity,
    x1 = -Infinity,
    y0 = Infinity,
    y1 = -Infinity;
  for (const [x, y] of pts) {
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  const rowH = h * 0.866;
  const minGap = (0.62 * h) ** 2;
  let row = 0;
  for (let y = y0 + rowH * 0.5; y < y1; y += rowH, row++) {
    for (let x = x0 + (row % 2 ? 0.25 : 0.75) * h; x < x1; x += h) {
      const px = x + (rand() - 0.5) * h * 0.34;
      const py = y + (rand() - 0.5) * h * 0.34;
      if (!isIn(px, py)) continue;
      let ok = true;
      for (let k = 0; k < nb && ok; k++) {
        const e = boundary[k];
        const [ax, ay] = pts[e.a];
        const [bx, by] = pts[e.b];
        const dx = bx - ax,
          dy = by - ay;
        const t = Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
        ok = (ax + t * dx - px) ** 2 + (ay + t * dy - py) ** 2 > minGap;
      }
      if (ok) pts.push([px, py]);
    }
  }

  const d = Delaunator.from(pts);
  const tris: [number, number, number][] = [];
  for (let i = 0; i < d.triangles.length; i += 3) {
    const a = d.triangles[i],
      b = d.triangles[i + 1],
      c = d.triangles[i + 2];
    const [ax, ay] = pts[a];
    const [bx, by] = pts[b];
    const [cx, cy] = pts[c];
    if (!isIn((ax + bx + cx) / 3, (ay + by + cy) / 3)) continue;
    const area = ((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)) / 2;
    if (Math.abs(area) < h * h * 1e-4) continue;
    tris.push(area > 0 ? [a, b, c] : [a, c, b]);
  }
  return { pts, tris, boundary };
}
