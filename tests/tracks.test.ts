import { expect, it } from 'vitest';
import { Governor } from '../src/render/governor';
import { linkGeometry, sprocketGeometry } from '../src/render/tracks';
import { World } from '../src/sim/world';
import { TANK, TRACKS, type TrackKind } from '../src/spec';
import { Story, YARD, yardConfig, type Beat } from '../src/story';

const KINDS: TrackKind[] = ['steel', 'rubber'];

it('两种履带绕一圈一样长，主动轮的齿数和节距对得上', () => {
  const loop = KINDS.map((k) => TRACKS[k].pitch * TRACKS[k].links);
  expect(Math.abs(loop[0] - loop[1])).toBeLessThan(0.05);
  for (const k of KINDS) {
    const pitchRadius = (TRACKS[k].teeth * TRACKS[k].pitch) / (2 * Math.PI);
    expect(Math.abs(pitchRadius - TANK.sprocket.r - TANK.trackThickness / 2)).toBeLessThan(0.005);
  }
});

it('履带板的外形不超出节距和宽度，没有坏顶点', () => {
  for (const k of KINDS) {
    const { steel, rubber } = linkGeometry(k);
    expect(!!rubber).toBe(k === 'rubber'); // 只有挂胶的有胶块
    for (const g of [steel, rubber, sprocketGeometry(k)]) {
      if (!g) continue;
      expect(Array.from(g.getAttribute('position').array).every(Number.isFinite)).toBe(true);
    }
    steel.computeBoundingBox();
    const { min, max } = steel.boundingBox!;
    expect(max.z - min.z).toBeGreaterThan(TANK.trackWidth - 0.03);
    expect(max.z - min.z).toBeLessThan(TANK.trackWidth + 0.03);
    expect(max.x - min.x).toBeLessThan(TRACKS[k].pitch * 1.5); // 销耳互相咬着，可以比节距长一点
  }
});

it('挂胶履带啃车身明显比全钢的轻', () => {
  const [steel, rubber] = KINDS.map((tracks) => {
    const cfg = { ...yardConfig(0.105), tracks };
    cfg.tank = { x: -5.5, z: YARD.lane, yaw: 0 };
    const w = new World(cfg);
    const s = new Story();
    s.beat = 'press' as Beat;
    let n = 0,
      since = Infinity;
    while (w.time < 30 && w.time - since < 2.5) {
      const { tank } = w;
      const { input } = s.drive({ time: w.time, x: tank.x, z: tank.z, yaw: tank.yaw, speed: tank.speed, contacts: w.cars[0].contacts, height: w.carHeight(0) });
      if (s.beat === 'claw') since = Math.min(since, w.time);
      w.step(30, input);
      for (const e of w.events.splice(0)) if (e.type === 'rip' && e.torn && since < Infinity) n++;
    }
    expect(since).toBeLessThan(30);
    return n;
  });
  console.log(`刨 2.5 秒撕开：全钢 ${steel} 处，挂胶 ${rubber} 处`);
  expect(steel).toBeGreaterThan(8);
  expect(rubber).toBeLessThan(steel * 0.6);
}, 60000);

it('画不动时降分辨率；降了也没用就恢复原样', () => {
  const run = (g: Governor, cost: (scale: number) => number, frames: number) => {
    for (let i = 0; i < frames; i++) g.push(cost(g.scale));
    return g.scale;
  };
  expect(run(new Governor(), () => 16.7, 2000)).toBe(1);
  const heavy = run(new Governor(), (s) => 4 + 40 * s * s, 2000);
  expect(heavy).toBeLessThan(0.85);
  expect(4 + 40 * heavy * heavy).toBeLessThan(24);
  expect(run(new Governor(), () => 33.3, 2000)).toBe(1);
});
