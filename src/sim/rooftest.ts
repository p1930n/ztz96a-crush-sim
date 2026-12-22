/**
 * 准静态车顶压溃试验（参照 FMVSS 216a 的平板压顶）。
 * 平板 1829×762 mm，向外侧倾 25°，压在车顶一侧前部，记录 127 mm 行程内的峰值力。
 */
import { SUBSTEP } from '../spec';
import { PAIR_EVERY } from './softbody';
import { World } from './world';

export function roofCrush(spacing: number, speed = 0.3, stroke = 0.127): { peak: number; curve: [number, number][] } {
  const w = new World({ cars: [{ x: 0, z: 0, yaw: 0 }], tank: { x: -60, z: 0, yaw: 0 }, spacing });
  const { body } = w;
  const car = w.cars[0];
  const r = car.build.range;
  const roll = (25 * Math.PI) / 180;
  // 板的法线（朝下、朝车内）
  const n = [0, -Math.cos(roll), -Math.sin(roll)];
  const cx = 0.27 - 1.829 / 2 + 0.25;
  // 试验时车固定在底座上：锁住地板
  for (const i of new Set(car.build.sheets[0].tris.flat())) body.w[i] = 0;
  const depth = (i: number, d0: number) => {
    const x = body.p[3 * i],
      y = body.p[3 * i + 1],
      z = body.p[3 * i + 2];
    if (Math.abs(x - cx) > 0.915) return -1;
    // 板内坐标
    const t = z * Math.cos(roll) - (y - 1.35) * Math.sin(roll);
    if (t < 0.55 - 0.45 || t > 0.55 + 0.35) return -1;
    return d0 - (y * n[1] + z * n[2]);
  };
  let d0 = -Infinity;
  for (let i = r.n0; i < r.n1; i++) {
    const v = -depth(i, 0);
    if (depth(i, 0) !== -1) d0 = Math.max(d0, -v);
  }
  // d0：第一次碰到车顶时板的位置
  let start = Infinity;
  for (let i = r.n0; i < r.n1; i++) if (depth(i, 0) !== -1) start = Math.min(start, -depth(i, 0));
  const steps = Math.round(stroke / speed / SUBSTEP);
  const curve: [number, number][] = [];
  let peak = 0,
    F = 0;
  for (let s = 0; s < steps; s++) {
    if (s % PAIR_EVERY === 0) body.buildPairs([r]);
    body.predict(r, SUBSTEP);
    body.solve(r, s);
    body.solvePairs();
    const at = start + s * SUBSTEP * speed;
    let f = 0;
    for (let i = r.n0; i < r.n1; i++) {
      if (body.w[i] === 0) continue;
      const g = depth(i, at);
      if (g <= 0) continue;
      body.p[3 * i + 1] += n[1] * g;
      body.p[3 * i + 2] += n[2] * g;
      f += (body.m[i] * g) / (SUBSTEP * SUBSTEP);
    }
    body.ground(r, 0.7);
    body.finish(r, SUBSTEP);
    F += (f - F) * 0.02;
    if (s > 60) peak = Math.max(peak, F);
    if (s % 30 === 0) curve.push([s * SUBSTEP * speed * 1000, F / 1000]);
  }
  return { peak, curve };
}
