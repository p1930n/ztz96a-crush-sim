import { expect, it } from 'vitest';
import { World } from '../src/sim/world';
import { Story, YARD, yardConfig, type Beat } from '../src/story';

const see = (w: World) => ({ time: w.time, x: w.tank.x, z: w.tank.z, yaw: w.tank.yaw, speed: w.tank.speed, contacts: w.cars[0].contacts, height: w.carHeight(0) });

it('从街上拐进院子，炮口停在挡风玻璃前，不碰车也不碰墙', () => {
  const w = new World(yardConfig(0.105));
  const s = new Story();
  while (s.beat !== 'lift' && w.time < 60) {
    w.step(30, s.drive(see(w)).input);
    // 车体四角都在院子里：过了院口就不能蹭到两边的墙
    const { x, z, yaw } = w.tank;
    for (const [a, b] of [[3.4, 1.72], [3.4, -1.72], [-3.2, 1.72], [-3.2, -1.72]]) {
      const px = x + Math.cos(yaw) * a + Math.sin(yaw) * b,
        pz = z - Math.sin(yaw) * a + Math.cos(yaw) * b;
      if (px > YARD.mouth) {
        expect(pz).toBeGreaterThan(YARD.left);
        expect(pz).toBeLessThan(YARD.right);
      }
      expect(px).toBeGreaterThan(YARD.street + 0.2);
    }
  }
  expect(s.beat).toBe('lift');
  expect(w.time).toBeLessThan(35);
  expect(Math.abs(w.tank.x + 8.55)).toBeLessThan(0.15);
  expect(Math.abs(w.tank.yaw)).toBeLessThan(0.08);
  expect(w.cars[0].touched).toBe(false);
  expect(w.wall!.held.every((v) => v === 1)).toBe(true);
}, 60000);

it('压过去再退回来：车扁了，砖墙断开倒下，铁皮被履带齿掀起来，都不穿地也不乱飞', () => {
  const cfg = yardConfig(0.105);
  cfg.tank = { x: -5.7, z: YARD.lane, yaw: 0 };
  const w = new World(cfg);
  const s = new Story();
  s.beat = 'through' as Beat;
  const wall = w.wall!;
  const { p } = w.body;
  let high = 0;
  let bricks = 0;
  while (s.beat !== 'return' && w.time < 20) {
    w.step(30, s.drive(see(w)).input);
    for (const e of w.events.splice(0)) if (e.type === 'brick') bricks += e.n;
    for (const b of wall.build.blocks) high = Math.max(high, p[3 * b.n0 + 1]);
  }
  expect(s.beat).toBe('return');
  expect(w.carHeight(0)).toBeLessThan(1.0);
  expect(bricks).toBeGreaterThan(300);
  const down = wall.build.blocks.filter((b) => b.at[1] > 0.9 && p[3 * b.n0 + 1] < b.at[1] - 0.6).length;
  expect(down).toBeGreaterThan(30);
  // 墙顶 2.4 m，被拱起来可以，飞上天不行
  expect(high).toBeLessThan(3.4);
  // 倒车：齿挂着铁皮往上卷，坦克走了又落回去
  const steel = [...w.cleats.hold.keys()].filter((i) => w.cleats.hold[i] > 0);
  const flat = steel.map((i) => p[3 * i + 1]);
  let lifted = 0;
  while (s.beat !== 'after' && w.time < 40) {
    w.step(30, s.drive(see(w)).input);
    lifted = Math.max(lifted, steel.filter((i, k) => p[3 * i + 1] > flat[k] + 0.3).length);
  }
  console.log(`倒车：最多同时掀起 ${lifted} 个节点，残骸 ${w.carHeight(0).toFixed(2)} m`);
  expect(s.beat).toBe('after');
  expect(lifted).toBeGreaterThan(15);
  expect(w.carHeight(0)).toBeLessThan(1.0);
  for (let i = 0; i < w.body.n; i++) {
    if (w.body.w[i] === 0) continue;
    expect(p[3 * i + 1]).toBeGreaterThan(-0.02);
    expect(p[3 * i + 1]).toBeLessThan(3.4);
    expect(Math.abs(p[3 * i])).toBeLessThan(30);
  }
}, 60000);
