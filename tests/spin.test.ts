import { expect, it } from 'vitest';
import { Autopilot } from '../src/sim/autopilot';
import { World } from '../src/sim/world';

it('开到车顶原地转一圈：不滑下车、不发散，车比直接压过更扁，最后能开走', () => {
  const w = new World({ cars: [{ x: 0, z: 0, yaw: Math.PI / 2 }], tank: { x: -5.4, z: 0, yaw: 0 }, spacing: 0.105 });
  const pilot = new Autopilot(1, 'spin');
  const t = w.tank;
  let drift = 0,
    before = 0,
    spinTime = 0,
    engine = 0,
    done = false;
  for (let f = 0; f < 60 * 45 && !done; f++) {
    const c = w.center(w.cars[0]);
    const was = pilot.phase;
    const input = pilot.drive({ time: w.time, x: t.x, z: t.z, yaw: t.yaw, carX: c.x, carZ: c.z }, 10 / 3.6);
    if (!input) {
      done = true;
      break;
    }
    if (pilot.phase === 'spin') {
      if (was !== 'spin') before = w.carHeight(0);
      spinTime += 1 / 60;
      drift = Math.max(drift, Math.hypot(t.x - c.x, t.z - c.z));
    }
    w.step(15, input);
    engine += (t.driveForce[0] * t.belt[0] + t.driveForce[1] * t.belt[1]) / 60;
    w.events.length = 0;
  }
  const after = w.carHeight(0);
  console.log(`原地转：${spinTime.toFixed(1)} s 转 ${((pilot.turned * 180) / Math.PI).toFixed(0)}°，离车中心最远 ${drift.toFixed(2)} m，残骸 ${before.toFixed(2)} → ${after.toFixed(2)} m，吸能 ${(w.body.dissipated / 1000).toFixed(0)} kJ，发动机做功 ${(engine / 1000).toFixed(0)} kJ`);
  expect(done).toBe(true);
  expect(t.x).toBeGreaterThan(9);
  expect(pilot.turned).toBeGreaterThan(2 * Math.PI - 0.2);
  expect(drift).toBeLessThan(1.6);
  expect(after).toBeLessThan(0.7);
  expect(w.body.dissipated).toBeLessThan(engine); // 车吸收的能量只能来自坦克
  for (let i = 0; i < w.body.n; i++) {
    if (w.body.w[i] === 0) continue;
    const [x, y, z] = [0, 1, 2].map((a) => w.body.p[3 * i + a]);
    if (!(y >= 0 && y < 3 && Math.hypot(x, z) < 25)) throw new Error(`节点 ${i} 位置异常：${x}, ${y}, ${z}`);
  }
});
