/**
 * 坦克用的材质：迷彩漆、裸钢、橡胶、履带钢。
 * 旧化按部位来：棱边掉漆露钢，立面有雨水流痕，朝上的面积灰，靠近地面的地方糊泥，履带的着地面和滚道磨得发亮。
 */
import * as THREE from 'three';
import { TANK as T } from '../spec';
import { PROJECT, surface } from './bake';
import { merge } from './shapes';

type G = THREE.BufferGeometry;

/**
 * 合并零件，顺便给每个顶点记两件事：是不是棱边（倒角、薄板的侧边），以及这个零件自己的随机数。
 * 棱边的判据：平着色的三角形，最短的高小于 3 厘米。
 */
export function dress(parts: G[], seed = 1): G {
  let s = seed * 7919 + 13;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const marks: number[] = [];
  const A = new THREE.Vector3(),
    B = new THREE.Vector3(),
    C = new THREE.Vector3();
  const flatParts = parts.map((g) => (g.index ? g.toNonIndexed() : g));
  for (const g of flatParts) {
    const p = g.attributes.position,
      n = g.attributes.normal;
    const id = rnd();
    for (let i = 0; i < p.count; i += 3) {
      A.fromBufferAttribute(p, i);
      B.fromBufferAttribute(p, i + 1);
      C.fromBufferAttribute(p, i + 2);
      const long = Math.max(A.distanceTo(B), B.distanceTo(C), C.distanceTo(A));
      const area = B.clone().sub(A).cross(C.clone().sub(A)).length();
      const flat = Math.abs(n.getX(i) - n.getX(i + 1)) + Math.abs(n.getY(i) - n.getY(i + 1)) + Math.abs(n.getZ(i) - n.getZ(i + 2)) < 1e-3;
      const e = flat && area / Math.max(long, 1e-6) < 0.03 ? 1 : 0;
      marks.push(e, id, e, id, e, id);
    }
  }
  const o = merge(flatParts);
  o.setAttribute('aWear', new THREE.Float32BufferAttribute(marks, 2));
  return o;
}

const HEAD = /* glsl */ `
varying vec3 vO, vOn; varying vec3 vWear; uniform sampler2D tGa, tGb, tMa, tMb; uniform float uMud;
${PROJECT}
float h31(vec3 p){ p=fract(p*0.1031); p+=dot(p,p.zyx+31.32); return fract((p.x+p.y)*p.z); }
float vnoise(vec3 p){ vec3 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(mix(h31(i),h31(i+vec3(1,0,0)),f.x),mix(h31(i+vec3(0,1,0)),h31(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(h31(i+vec3(0,0,1)),h31(i+vec3(1,0,1)),f.x),mix(h31(i+vec3(0,1,1)),h31(i+vec3(1,1,1)),f.x),f.y),f.z); }
float pR, pM; vec3 pN;
const vec3 DUST = vec3(0.265, 0.215, 0.155);
`;
const CAMO = /* glsl */ `
  vec3 cp = p + vec3(11.3, 4.1, 7.7), q = cp + 0.30 * vec3(vnoise(cp * 1.9), vnoise(cp * 1.9 + 5.0), vnoise(cp * 1.9 + 9.0));
  // 喷枪喷出来的边：两三厘米宽的过渡，带一点飞沫
  float spray = (g1.g - 0.5) * 0.05 + (g1.r - 0.5) * 0.02;
  float ca = vnoise(q * vec3(0.92, 1.2, 1.0)) + spray, cb = vnoise(q * vec3(0.82, 1.25, 0.95) + 31.0) + spray;
  c = mix(mix(vec3(0.060, 0.083, 0.036), vec3(0.200, 0.180, 0.088), smoothstep(0.572, 0.596, ca)), vec3(0.026, 0.026, 0.021), smoothstep(0.632, 0.654, cb));
`;

const BODY = (camo: boolean) => /* glsl */ `
{
  vec3 p = vO, n = normalize(vOn); vec2 uv; vec3 t, b; bkFace(p, n, uv, t, b);
  vec2 o = vec2(vWear.y * 7.13, vWear.y * 3.71 + vWear.z * 0.37);
  vec4 g1 = texture2D(tGa, uv * 1.15 + o), g2 = texture2D(tGa, uv * 0.37 + o.yx), gn = texture2D(tGb, uv * 1.15 + o), gs = texture2D(tGb, uv * vec2(0.9, 0.55) + o.yx);
  vec4 m1 = texture2D(tMa, uv * 2.3 + o.yx), mn = texture2D(tMb, uv * 2.3 + o.yx);
  vec3 c = diffuseColor.rgb;
  ${camo ? CAMO : ''}
  float side = 1.0 - abs(n.y);
  // 晒褪、每个零件新旧不一
  c *= (0.80 + 0.34 * g2.r + 0.14 * (g1.r - 0.5)) * (0.90 + 0.20 * vWear.y); c = mix(c, vec3(dot(c, vec3(0.33))) * 1.15 + 0.012, 0.16 + 0.16 * g2.r);
  float rough = ${camo ? '0.66' : '0.58'} + 0.16 * g1.g + 0.10 * (g2.r - 0.5), metal = metalness;
  // 棱边磨掉漆，先露暗红底漆和发黑的旧钢，碰得最多的地方才亮
  float rub = vWear.x * smoothstep(0.60, 0.82, 0.34 * g1.r + 0.26 * g2.r + 0.52 * g1.g + 0.10 * n.y), knock = clamp(g1.a * smoothstep(0.55, 0.9, g2.g + 0.35 * g2.r), 0.0, 1.0) * 0.8;
  float chip = clamp(rub + knock, 0.0, 1.0), bright = smoothstep(0.72, 0.95, rub * (0.5 + 0.8 * g2.g));
  c = mix(c, mix(vec3(0.075, 0.056, 0.044), vec3(0.26, 0.25, 0.235), bright), chip * 0.85); metal = mix(metal, 0.85, chip * (0.15 + 0.85 * bright)); rough = mix(rough, 0.46, chip);
  c = mix(c, c * 1.5 + 0.02, g1.b * 0.35 * side);
  // 立面的流痕、朝上的积灰
  c = mix(c, c * 0.52 + 0.004, gs.z * side * 0.50); rough += 0.06 * gs.z * side;
  float dust = smoothstep(0.25, 0.95, n.y) * (0.08 + 0.34 * g2.r) + side * 0.09 * smoothstep(0.3, 0.8, g2.r) + 0.03 * uMud; if (vWear.z > 0.0) dust += 0.16 + 0.3 * g2.r; dust = clamp(dust * (1.0 - 0.55 * rub), 0.0, 0.8);
  // 泥：越靠近地面越厚，边缘是一颗颗泥点
  float low = (vWear.z > 0.0 ? 0.46 : 0.80 * smoothstep(1.12, 0.35, p.y)) * uMud, cover = low * 0.90 + 0.10 * low * vWear.y, mud = smoothstep(1.00 - cover, 1.30 - cover, m1.a + 0.20 * (g2.r - 0.5)) * step(0.02, low);
  dust = clamp(dust + low * smoothstep(0.15, 0.75, m1.a * 0.6 + g2.r * 0.55) * 0.42, 0.0, 0.85); // 泥点之间是溅开的泥水干了留下的灰膜
  c = mix(c, DUST * (0.75 + 0.5 * g1.r), dust); rough = mix(rough, 0.95, dust); metal *= 1.0 - dust;
  c = mix(c, m1.rgb * m1.rgb * (0.56 + 0.3 * vWear.y), mud * (0.55 + 0.35 * low)); rough = mix(rough, 0.95, mud); metal *= 1.0 - mud;
  vec2 nn = (gn.xy * 2.0 - 1.0) * ${camo ? '0.38' : '0.30'} * (1.0 - mud) + (mn.xy * 2.0 - 1.0) * 0.42 * mud; pN = t * nn.x + b * nn.y;
  diffuseColor.rgb = c; pR = clamp(rough, 0.25, 1.0); pM = metal;
}`;

/** 履带钢。局部坐标 +y 朝负重轮、-y 朝地 */
const LINK = /* glsl */ `
{
  vec3 p = vO, n = normalize(vOn); vec2 uv; vec3 t, b; bkFace(p, n, uv, t, b); vec2 o = vec2(vWear.z * 0.37, vWear.z * 0.71);
  vec4 g1 = texture2D(tGa, uv * 2.6 + o), g2 = texture2D(tGa, uv * 0.9 + o.yx), gn = texture2D(tGb, uv * 2.6 + o), m1 = texture2D(tMa, uv * 2.1 + o), mn = texture2D(tMb, uv * 2.1 + o);
  float ground = smoothstep(${(-T.trackThickness / 2 + 0.0075).toFixed(4)}, ${(-T.trackThickness / 2 + 0.001).toFixed(4)}, p.y);
  float run = smoothstep(${(T.trackThickness / 2 - 0.007).toFixed(4)}, ${(T.trackThickness / 2 - 0.001).toFixed(4)}, p.y) * smoothstep(0.5, 0.9, n.y) * smoothstep(0.235, 0.20, abs(p.z)) * smoothstep(0.045, 0.065, abs(p.z));
  float horn = smoothstep(${(T.trackThickness / 2 + 0.004).toFixed(4)}, ${(T.trackThickness / 2 + 0.02).toFixed(4)}, p.y) * abs(n.z);
  float shine = clamp(max(max(ground, run * 0.8), horn * 0.75) * smoothstep(0.10, 0.45, 0.6 * g1.g + 0.55 * g2.r), 0.0, 1.0) + vWear.x * 0.30 * smoothstep(0.5, 0.8, g1.g + 0.3 * g2.r);
  shine = clamp(shine, 0.0, 1.0);
  // 没磨到的地方：发黑的锰钢，浮一层褐锈，凹处塞着干泥
  vec3 c = mix(vec3(0.040, 0.034, 0.030), vec3(0.105, 0.058, 0.034), smoothstep(0.30, 0.85, g2.r) * 0.75) * (0.7 + 0.6 * g1.g);
  float rough = 0.70 + 0.2 * g1.g, metal = 0.45;
  c = mix(c, vec3(0.42, 0.405, 0.385) * (0.82 + 0.3 * g1.g) * (1.0 - 0.35 * g1.b), shine); rough = mix(rough, 0.30 + 0.16 * g1.r, shine); metal = mix(metal, 1.0, shine);
  float mud = smoothstep(0.42, 0.78, m1.a + 0.32 * smoothstep(0.0, -0.02, p.y) + 0.12 * (g2.r - 0.5)) * (1.0 - shine) * uMud;
  c = mix(c, m1.rgb * m1.rgb * 0.70, mud * 0.85); rough = mix(rough, 0.96, mud); metal *= 1.0 - mud;
  vec2 nn = mix((gn.xy * 2.0 - 1.0) * mix(0.55, 0.18, shine), (mn.xy * 2.0 - 1.0) * 0.8, mud); pN = t * nn.x + b * nn.y;
  diffuseColor.rgb = c; pR = rough; pM = metal;
}`;

const RUBBER = /* glsl */ `
{
  vec3 p = vO, n = normalize(vOn); vec2 uv; vec3 t, b; bkFace(p, n, uv, t, b); vec2 o = vec2(vWear.y * 7.13 + vWear.z * 0.37, vWear.y * 3.71);
  vec4 g1 = texture2D(tGa, uv * 2.2 + o), g2 = texture2D(tGa, uv * 0.6 + o.yx), gn = texture2D(tGb, uv * 2.2 + o), m1 = texture2D(tMa, uv * 1.6 + o), mn = texture2D(tMb, uv * 1.6 + o);
  vec3 c = vec3(0.021, 0.0205, 0.020) * (0.8 + 0.5 * g1.g); c = mix(c, vec3(0.075, 0.072, 0.068), vWear.x * 0.35 * g1.r);
  float dust = 0.12 + 0.42 * smoothstep(0.25, 0.85, g2.r), mud = smoothstep(0.62, 0.86, m1.a + 0.15 * (g2.r - 0.5)) * uMud;
  c = mix(c, DUST * vec3(0.50, 0.53, 0.58), dust * 0.42); c = mix(c, m1.rgb * m1.rgb * 0.72, mud * 0.55);
  vec2 nn = (gn.xy * 2.0 - 1.0) * 0.5 * (1.0 - mud) + (mn.xy * 2.0 - 1.0) * 0.7 * mud; pN = t * nn.x + b * nn.y;
  diffuseColor.rgb = c; pR = mix(0.78 + 0.12 * g1.g, 0.96, max(dust * 0.7, mud)); pM = 0.0;
}`;

type Kind = 'camo' | 'metal' | 'link' | 'rubber';
/** 场地决定糊多少泥：靶场是干泥，夜院是湿水泥地，少一些 */
export const mudLevel = { value: 1 };

export function tankMaterial(kind: Kind, p: THREE.MeshStandardMaterialParameters = {}): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8, metalness: 0, ...p });
  const g = surface('grunge'),
    d = surface('mud');
  const body = kind === 'link' ? LINK : kind === 'rubber' ? RUBBER : BODY(kind === 'camo');
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { tGa: { value: g.a }, tGb: { value: g.b }, tMa: { value: d.a }, tMb: { value: d.b }, uMud: mudLevel });
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 aWear; varying vec3 vO, vOn; varying vec3 vWear;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvO = position; vOn = normal; vWear = vec3(aWear, 0.0);\n#ifdef USE_INSTANCING\nvWear.z = 1.0 + float(gl_InstanceID % 61);\n#endif');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\n' + HEAD)
      .replace('#include <color_fragment>', '#include <color_fragment>\n' + body)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = pR;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = pM;')
      // 车底下的地面照不到太阳，朝下的面别按空地的反光算；全景图里是红土地，这里是灰水泥地，反光的颜色也要改过来
      .replace('#include <aomap_fragment>', '#include <aomap_fragment>\n{ float k = 1.0 - (vWear.z > 0.0 ? 0.25 : (0.30 + 0.45 * max(0.0, -normalize(vOn).y)) * smoothstep(1.25, 0.55, vO.y)); reflectedLight.indirectDiffuse *= k; reflectedLight.indirectSpecular *= k; float dn = 0.75 * smoothstep(0.0, 0.6, -normalize(vOn).y); vec3 lw = vec3(0.2126, 0.7152, 0.0722), gc = vec3(1.02, 1.0, 0.96); reflectedLight.indirectDiffuse = mix(reflectedLight.indirectDiffuse, dot(irradiance, lw) * RECIPROCAL_PI * k * material.diffuseContribution * gc, dn); reflectedLight.indirectSpecular = mix(reflectedLight.indirectSpecular, dot(reflectedLight.indirectSpecular, lw) * gc, dn); }')
      // 小坑小点的法线是按物体坐标算的，借顶点法线和它的插值把方向带到视空间
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
{ vec3 dx = dFdx(vO), dy = dFdy(vO), vx = dFdx(-vViewPosition), vy = dFdy(-vViewPosition); float a = dot(dx, dx), b = dot(dx, dy), c = dot(dy, dy), k = a * c - b * b;
  if (k > 1e-20) { float u = dot(pN, dx), v = dot(pN, dy); normal = normalize(normal + (vx * (u * c - v * b) + vy * (v * a - u * b)) / k); } }`,
      );
  };
  m.customProgramCacheKey = () => 'tank-' + kind;
  return m;
}
