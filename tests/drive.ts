/** 测试共用：让自动驾驶跑完一整套动作，沿途记录关键量。 */
import { CAR } from '../src/spec';
import { Autopilot, poseOf, type Plan, type PlanOptions } from '../src/sim/autopilot';
import type { Placement } from '../src/sim/car';
import { World } from '../src/sim/world';

export function run(cars: Placement[], plan: Plan, opt: Partial<PlanOptions> = {}, kmh = 10, max = 60) {
  const w = new World({ cars, tank: { x: -5.4, z: 0, yaw: 0 }, spacing: 0.105 });
  const pilot = new Autopilot(1, plan, opt);
  const t = w.tank;
  const log = { done: false, drift: 0, engine: 0, phase: {} as Record<string, { t0: number; t1: number; h0: number; h1: number; x0: number; x1: number; y0: number; y1: number; z0: number; z1: number }> };
  for (let f = 0; f < 60 * max; f++) {
    const c = w.cars.map((k) => ({ ...w.center(k), l: CAR.length, w: CAR.width }));
    const p = poseOf(w.time, t, c);
    const input = pilot.drive(p, kmh / 3.6);
    if (!input) {
      log.done = true;
      break;
    }
    const s = (log.phase[pilot.phase] ??= { t0: w.time, t1: 0, h0: w.carHeight(0), h1: 0, x0: t.x, x1: 0, y0: t.y, y1: 0, z0: t.z, z1: 0 });
    w.step(15, input);
    Object.assign(s, { t1: w.time, h1: w.carHeight(0), x1: t.x, y1: t.y, z1: t.z });
    if (pilot.phase === 'spin') log.drift = Math.max(log.drift, Math.hypot(t.x - p.carX, t.z - p.carZ));
    log.engine += (t.driveForce[0] * t.belt[0] + t.driveForce[1] * t.belt[1]) / 60;
    w.events.length = 0;
  }
  for (let i = 0; i < w.body.n; i++) {
    if (w.body.w[i] === 0) continue;
    const [x, y, z] = [0, 1, 2].map((a) => w.body.p[3 * i + a]);
    if (!(y >= 0 && y < 4 && Math.hypot(x, z) < 25)) throw new Error(`节点 ${i} 位置异常：${x}, ${y}, ${z}`);
  }
  return { w, pilot, ...log };
}
