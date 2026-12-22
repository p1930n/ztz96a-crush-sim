import { expect, it } from 'vitest';
import { roofCrush } from '../src/sim/rooftest';
import { CAR, G } from '../src/spec';

it('车顶抗压强度：峰值力不低于 3 倍车重，也不离谱地高', () => {
  // FMVSS 216a 对 2722 kg 以下车辆的要求是 127 mm 行程内达到 3 倍整备质量
  const { peak } = roofCrush(0.085);
  const ratio = peak / (CAR.mass * G);
  console.log(`车顶峰值力 ${(peak / 1000).toFixed(1)} kN = ${ratio.toFixed(2)} 倍车重`);
  expect(ratio).toBeGreaterThan(3);
  expect(ratio).toBeLessThan(5);
});
