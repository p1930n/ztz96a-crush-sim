import { expect, it } from 'vitest';
import { World } from '../src/sim/world';
import { Story, YARD, yardConfig, type Beat } from '../src/story';

it('顶着墙刨：履带打滑撕开引擎盖、刮出火星，坦克基本不动，车被齿拽着晃', () => {
  const cfg = yardConfig(0.105);
  cfg.tank = { x: -5.5, z: YARD.lane, yaw: 0 };
  const w = new World(cfg);
  const s = new Story();
  s.beat = 'press' as Beat;
  const { tank } = w;
  let x0 = 0,
    far = 0,
    ran = 0,
    torn = 0,
    hot = 0,
    near = Infinity,
    away = -Infinity;
  while (s.beat !== 'cave' && w.time < 40) {
    const was = s.beat;
    const { input } = s.drive({ time: w.time, x: tank.x, z: tank.z, yaw: tank.yaw, speed: tank.speed, contacts: w.cars[0].contacts, height: w.carHeight(0) });
    if (s.beat === 'claw' && was !== 'claw') x0 = tank.x;
    w.step(30, input);
    const events = w.events.splice(0);
    if (s.beat !== 'claw') continue;
    far = Math.max(far, Math.abs(tank.x - x0));
    ran += Math.max(0, tank.belt[1] - tank.speed) / 30;
    for (const e of events) {
      if (e.type !== 'rip') continue;
      if (e.torn) torn++;
      if (Math.hypot(...e.vel) > 0.8) hot++;
    }
    const { x } = w.center(w.cars[0]);
    near = Math.min(near, x);
    away = Math.max(away, x);
  }
  console.log(`刨：履带空转 ${ran.toFixed(1)} m，坦克最多挪 ${far.toFixed(2)} m，撕开 ${torn} 处，火星 ${hot} 次，车被拽动 ${(away - near).toFixed(2)} m`);
  expect(s.beat).toBe('cave');
  expect(ran).toBeGreaterThan(3);
  expect(far).toBeLessThan(0.7);
  expect(torn).toBeGreaterThan(15);
  expect(hot).toBeGreaterThan(150);
  expect(away - near).toBeGreaterThan(0.05);
  expect(away - near).toBeLessThan(0.8);
  expect(Math.abs(tank.yaw)).toBeLessThan(0.2); // 刨完要摆正，不然后面就压不到车厢了
}, 60000);
