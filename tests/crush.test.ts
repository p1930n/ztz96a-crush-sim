import { describe, expect, it } from 'vitest';
import { TANK } from '../src/spec';
import { World } from '../src/sim/world';

/** 让坦克以 10 km/h 压过一辆车，记录过程。 */
function pass(yaw: number, z: number, seconds = 5.5) {
  const w = new World({ cars: [{ x: 0, z, yaw }], tank: { x: -6.2, z: 0, yaw: 0 }, spacing: 0.105 });
  const events = new Set<string>();
  let pitchUp = 0,
    pitchDown = 0,
    onCar = 0;
  for (let f = 0; f < seconds * 60; f++) {
    w.step(15, { throttle: 1, steer: 0, brake: false, speedLimit: 10 / 3.6 });
    for (const e of w.events.splice(0)) events.add(e.type);
    pitchUp = Math.max(pitchUp, w.tank.pitch);
    pitchDown = Math.min(pitchDown, w.tank.pitch);
    onCar = Math.max(onCar, w.tank.carForce[0] + w.tank.carForce[1]);
  }
  return { w, events, pitchUp: (pitchUp * 180) / Math.PI, pitchDown: (pitchDown * 180) / Math.PI, onCar };
}

function sane(w: World) {
  const { p, n, w: inv } = w.body;
  for (let i = 0; i < n; i++) {
    if (inv[i] === 0) continue;
    for (let a = 0; a < 3; a++) expect(Number.isFinite(p[3 * i + a])).toBe(true);
    if (p[3 * i + 1] < 0 || p[3 * i + 1] > 4) throw new Error(`节点 ${i} 高度异常：${p[3 * i + 1]}`);
  }
}

describe('碾压', () => {
  it('横向：坦克爬上车身再落地，车被压扁', () => {
    const { w, events, pitchUp, pitchDown, onCar } = pass(Math.PI / 2, 0);
    sane(w);
    console.log(`横向：抬头 ${pitchUp.toFixed(1)}°，低头 ${pitchDown.toFixed(1)}°，残骸 ${w.carHeight(0).toFixed(2)} m，吸能 ${(w.body.dissipated / 1000).toFixed(0)} kJ，履带最大压车力 ${(onCar / 1000).toFixed(0)} kN`);
    expect(w.tank.x).toBeGreaterThan(5);
    expect(pitchUp).toBeGreaterThan(4);
    expect(pitchUp).toBeLessThan(18);
    expect(pitchDown).toBeLessThan(-3);
    expect(w.carHeight(0)).toBeLessThan(1.0);
    expect(events.has('shatter')).toBe(true);
    // 吸收的能量不可能超过发动机这段时间做的功加上初始动能的量级
    expect(w.body.dissipated).toBeLessThan(TANK.enginePower * 5.5);
    expect(w.body.dissipated).toBeGreaterThan(2e4);
  });

  it('纵向：一条履带沿车身碾过，坦克侧倾', () => {
    const { w } = pass(Math.PI, TANK.trackCenter - 0.4);
    sane(w);
    console.log(`纵向：残骸 ${w.carHeight(0).toFixed(2)} m`);
    expect(w.tank.x).toBeGreaterThan(5);
    expect(w.carHeight(0)).toBeLessThan(1.05);
  });
});
