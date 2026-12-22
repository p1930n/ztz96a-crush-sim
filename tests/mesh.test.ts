import { describe, expect, it } from 'vitest';
import { PANELS } from '../src/geometry/carShape';
import { inside, polygon, triangulate, type Loop, type P2 } from '../src/geometry/mesh2d';

const area = (p: P2[]) => Math.abs(p.reduce((s, [x, y], i) => s + x * p[(i + 1) % p.length][1] - p[(i + 1) % p.length][0] * y, 0) / 2);
const flat = (l: Loop) => l.flatMap((s) => s.slice(0, -1));

describe('轮廓剖分', () => {
  it('三角形面积之和等于轮廓面积，且不进孔', () => {
    const hole = polygon([0.4, 0.3], [0.8, 0.3], [0.8, 0.6], [0.4, 0.6]);
    const m = triangulate({ outer: polygon([0, 0], [1.4, 0], [1.2, 0.9], [0, 0.8]), holes: [hole] }, 0.08, 3);
    const sum = m.tris.reduce((s, t) => s + area(t.map((i) => m.pts[i])), 0);
    const want = area([[0, 0], [1.4, 0], [1.2, 0.9], [0, 0.8]]) - 0.12;
    expect(sum).toBeCloseTo(want, 6);
    for (const t of m.tris) {
      const c = [0, 1].map((k) => (m.pts[t[0]][k] + m.pts[t[1]][k] + m.pts[t[2]][k]) / 3);
      expect(inside(flat(hole), c[0], c[1])).toBe(false);
    }
  });

  it('车身每块外板都能剖出完整网格，同一种子结果一致', () => {
    for (const def of PANELS) {
      const a = triangulate(def.outline, 0.085, 11);
      const b = triangulate(def.outline, 0.085, 11);
      expect(a).toEqual(b);
      const used = new Set(a.tris.flat());
      expect(used.size, def.name).toBe(a.pts.length); // 没有落单的点
      const want = area(flat(def.outline.outer)) - (def.outline.holes ?? []).reduce((s, h) => s + area(flat(h)), 0);
      const sum = a.tris.reduce((s, t) => s + area(t.map((i) => a.pts[i])), 0);
      expect(Math.abs(sum / want - 1), def.name).toBeLessThan(0.06); // 曲边用粗折线近似，允许小误差
    }
  });
});
