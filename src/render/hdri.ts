/** 实拍的全景天空（CC0），给反射和环境光用。太阳那一点单独由平行光来算，这里削掉，免得算两遍。 */
import * as THREE from 'three';
import { EXRLoader } from 'three/examples/jsm/loaders/EXRLoader.js';

export function panorama(dataUrl: string, top: number): THREE.DataTexture {
  const bin = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  const { data, width, height } = new EXRLoader().parse(bytes.buffer) as unknown as { data: Uint16Array; width: number; height: number };
  const cap = THREE.DataUtils.toHalfFloat(top);
  for (let i = 0; i < data.length; i++) if (i % 4 < 3 && data[i] > cap) data[i] = cap;
  const t = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.HalfFloatType);
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.wrapS = THREE.RepeatWrapping;
  t.needsUpdate = true;
  return t;
}

/** 从全景图取某个方向的颜色；turn 是绕竖轴转多少圈。四次双线性拼成三次插值，放大了也不见格子 */
export const PANORAMA = /* glsl */ `
vec3 pano(sampler2D t, vec3 v, float turn) {
  vec2 s = vec2(textureSize(t, 0)), p = vec2(atan(v.z, v.x) * 0.15915494 + 0.5 + turn, asin(clamp(v.y, -1.0, 1.0)) * 0.31830989 + 0.5) * s - 0.5;
  vec2 i = floor(p), f = p - i, f2 = f * f, f3 = f2 * f;
  vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0, w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0, w3 = f3 / 6.0, w2 = 1.0 - w0 - w1 - w3;
  vec2 g0 = w0 + w1, g1 = w2 + w3, a = (i - 0.5 + w1 / g0) / s, b = (i + 1.5 + w3 / g1) / s;
  return (textureLod(t, vec2(a.x, a.y), 0.0).rgb * g0.x + textureLod(t, vec2(b.x, a.y), 0.0).rgb * g1.x) * g0.y + (textureLod(t, vec2(a.x, b.y), 0.0).rgb * g0.x + textureLod(t, vec2(b.x, b.y), 0.0).rgb * g1.x) * g1.y;
}
`;
