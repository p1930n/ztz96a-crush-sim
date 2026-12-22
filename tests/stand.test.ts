import { describe, expect, it } from 'vitest';
import { CAR, G, SUBSTEP, TANK } from '../src/spec';
import { buildCar } from '../src/sim/car';
import { PAIR_EVERY, SoftBuilder } from '../src/sim/softbody';
import { World } from '../src/sim/world';

const park = { throttle: 0, steer: 0, brake: true, speedLimit: 0 };

describe('没有接触时', () => {
  it('两次搭建得到同一辆车（物理线程和画面线程各建一份）', () => {
    const [a, b] = [0, 1].map(() => {
      const s = new SoftBuilder();
      buildCar(s, 0.105, { x: 1, z: 2, yaw: 0.3 });
      return s;
    });
    expect(a.pos).toEqual(b.pos);
    expect(a.edge).toEqual(b.edge);
    expect(a.mass.reduce((x, y) => x + y, 0)).toBeCloseTo(CAR.mass, 6);
  });

  it('车能靠自己站住：不断裂、不塌、不漂', () => {
    const w = new World({ cars: [{ x: 0, z: 0, yaw: 0 }], tank: { x: -60, z: 0, yaw: 0 }, spacing: 0.105 });
    const { body } = w;
    const r = w.cars[0].build.range;
    const h0 = w.carHeight(0);
    const p0 = body.p.slice();
    for (let i = 0; i < 900; i++) {
      if (i % PAIR_EVERY === 0) body.buildPairs([r]);
      body.predict(r, SUBSTEP);
      body.solve(r, i);
      body.solvePairs();
      body.ground(r, CAR.muGround);
      body.finish(r, SUBSTEP);
    }
    expect(body.broken).toBe(0);
    expect(Math.abs(w.carHeight(0) - h0)).toBeLessThan(0.02);
    let worst = 0;
    for (let i = 0; i < p0.length; i++) worst = Math.max(worst, Math.abs(body.p[i] - p0[i]));
    expect(worst).toBeLessThan(0.05);
  });

  it('坦克停着时，负重轮支撑力之和等于全重', () => {
    const w = new World({ cars: [], tank: { x: 0, z: 0, yaw: 0 }, spacing: 0.105 });
    const x0 = w.tank.x;
    w.step(1800, park);
    const load = w.tank.load.reduce((a, b) => a + b, 0);
    expect(load / (TANK.mass * G)).toBeCloseTo(1, 2);
    expect(Math.abs(w.tank.pitch)).toBeLessThan(0.01);
    expect(Math.abs(w.tank.x - x0)).toBeLessThan(0.02);
  });

  it('坦克能加速到设定车速，也能刹停', () => {
    const w = new World({ cars: [], tank: { x: 0, z: 0, yaw: 0 }, spacing: 0.105 });
    w.step(900 * 6, { throttle: 1, steer: 0, brake: false, speedLimit: 20 / 3.6 });
    expect(w.tank.speed * 3.6).toBeGreaterThan(18.5);
    expect(w.tank.speed * 3.6).toBeLessThan(20.5);
    w.step(900 * 3, park);
    expect(Math.abs(w.tank.speed)).toBeLessThan(0.05);
  });
});
