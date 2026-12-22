/** 轿车各种表面的着色：车漆的浮灰和伤痕、大灯和尾灯的内部结构、车牌、轮胎花纹、内饰皮纹。坐标都用车身静止时的位置 vRest。 */
import * as THREE from 'three';
import { CAR } from '../spec';
import { surface } from './bake';

type Shader = THREE.WebGLProgramParametersWithUniforms;

/** 所有车身材质都带上：旧化贴图、按静止坐标扰动法线 */
export const SKIN_HEAD = /* glsl */ `
uniform sampler2D tGa, tGb, tMa;
// 静止坐标里的一个方向，换成当前视空间里的方向：借屏幕导数求，车身压扁了也跟着走
vec3 restDir(vec3 g) { vec3 dx = dFdx(vRest), dy = dFdy(vRest), vx = dFdx(-vViewPosition), vy = dFdy(-vViewPosition);
  float a = dot(dx, dx), b = dot(dx, dy), c = dot(dy, dy), k = a * c - b * b; if (k < 1e-20) return vec3(0.0);
  float u = dot(g, dx), v = dot(g, dy); return (vx * (u * c - v * b) + vy * (v * a - u * b)) / k; }
vec2 restUv(out vec3 t, out vec3 s) { vec3 n = abs(cross(dFdx(vRest), dFdy(vRest)));
  if (n.y > n.x && n.y > n.z) { t = vec3(1., 0., 0.); s = vec3(0., 0., 1.); return vRest.xz; }
  if (n.x > n.z) { t = vec3(0., 0., 1.); s = vec3(0., 1., 0.); return vRest.zy; }
  t = vec3(1., 0., 0.); s = vec3(0., 1., 0.); return vRest.xy; }
`;
export function skinUniforms(s: Shader) {
  const g = surface('grunge');
  Object.assign(s.uniforms, { tGa: { value: g.a }, tGb: { value: g.b }, tMa: { value: surface('mud').a } });
}

const COLOR = '#include <color_fragment>',
  ROUGH = '#include <roughnessmap_fragment>',
  METAL = '#include <metalnessmap_fragment>',
  NORMAL = '#include <normal_fragment_maps>',
  PHYS = '#include <lights_physical_fragment>',
  COAT = '#include <clearcoat_normal_fragment_maps>';
function swap(s: Shader, m: Record<string, string>) {
  for (const [k, v] of Object.entries(m)) s.fragmentShader = s.fragmentShader.replace(k, k + '\n' + v);
}

/** 车漆。损伤越重，先划伤、再露底漆、再露钢板；平时有一层薄灰，门槛和轮拱后面是溅上去的泥水 */
export function paintSkin(s: Shader) {
  swap(s, {
    [COLOR]: /* glsl */ `
float dmg = clamp(vDamage, 0.0, 1.0); vec3 st, ss; vec2 ru = restUv(st, ss);
vec4 g1 = texture2D(tGa, ru * 1.7), g2 = texture2D(tGa, ru * 0.55 + 0.31), gb = texture2D(tGb, ru * 0.9); vec4 md = texture2D(tMa, ru * 3.1);
float grain = fbm(vRest * 21.0), wear = smoothstep(0.10, 0.90, dmg);
float gouge = g1.b * smoothstep(0.03, 0.30, dmg);
float chip = max(smoothstep(0.0, 0.05, wear * 0.62 + grain * 0.50 + g1.g * 0.10 - 0.66), gouge * 0.9);
float bare = max(smoothstep(0.0, 0.05, wear * 0.60 + grain * 0.50 + g1.g * 0.14 - 0.80), gouge * smoothstep(0.25, 0.6, dmg));
diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.40 + vec3(0.075, 0.074, 0.070), chip * 0.85);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.36, 0.35, 0.335) * (0.7 + 0.5 * g1.g), bare);
// 浮灰、下半截溅的泥水
float low = smoothstep(0.62, 0.20, vRest.y), arch = exp(-pow(min(abs(vRest.x - 0.95), abs(vRest.x + 1.72)) / 0.16, 2.0)) * smoothstep(0.85, 0.3, vRest.y);
float film = 0.05 * g2.r + 0.24 * low * (0.3 + 0.8 * g2.r) + 0.20 * arch * g2.r; film *= mix(1.0, 0.6 + 0.8 * gb.z, 0.5);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.24, 0.205, 0.16), clamp(film, 0.0, 0.7));
float mud = smoothstep(0.50, 0.95, vDirt * 0.95 + 0.62 * md.a) * smoothstep(0.0, 0.15, vDirt); mud = max(mud, smoothstep(0.80, 0.95, md.a + 0.42 * low * g2.r - 0.20) * 0.55);
diffuseColor.rgb = mix(diffuseColor.rgb, md.rgb * md.rgb * 0.8, mud * 0.8);
if (!gl_FrontFacing) { diffuseColor.rgb = vec3(0.050, 0.052, 0.056) * (0.6 + 0.6 * g1.r); chip = 1.0; bare = 0.0; film = 1.0; }`,
    [ROUGH]: 'roughnessFactor = mix(mix(roughnessFactor, 0.62, max(chip * 0.8, mud)), 0.42, bare * (1.0 - mud));',
    [METAL]: 'metalnessFactor = mix(metalnessFactor, 0.85, bare * (1.0 - mud)) * (1.0 - mud * 0.8) * (1.0 - film * 0.6); if (!gl_FrontFacing) metalnessFactor = 0.0;',
    [NORMAL]: /* glsl */ `
{ float k = smoothstep(0.03, 0.7, vDamage);
  // 金属漆里的铝片：每一小片朝向略有不同，太阳底下发闪
  vec3 fl = vec3(h31(floor(vRest * 1500.0)), h31(floor(vRest * 1500.0) + 7.0), h31(floor(vRest * 1500.0) + 13.0)) - 0.5; float lod = smoothstep(5.0, 1.2, length(vViewPosition));
  normal = normalize(normal + fl * 0.045 * lod * (1.0 - chip));
  if (k > 0.01) { float e = 0.006, a0 = vnoise(vRest * 9.0), b0 = vnoise(vRest * 27.0 + 4.0);
    vec3 dN = vec3(vnoise((vRest + vec3(e,0,0)) * 9.0) - a0, vnoise((vRest + vec3(0,e,0)) * 9.0) - a0, vnoise((vRest + vec3(0,0,e)) * 9.0) - a0) / e;
    vec3 dM = vec3(vnoise((vRest + vec3(e,0,0)) * 27.0 + 4.0) - b0, vnoise((vRest + vec3(0,e,0)) * 27.0 + 4.0) - b0, vnoise((vRest + vec3(0,0,e)) * 27.0 + 4.0) - b0) / e;
    normal = normalize(normal + (viewMatrix * vec4(dN * 0.032 + dM * 0.008, 0.0)).xyz * k); } }`,
    [COAT]: /* glsl */ `
{ vec2 o = (texture2D(tGb, ru * 2.6).xy * 2.0 - 1.0) * 0.012 * smoothstep(9.0, 2.0, length(vViewPosition)); clearcoatNormal = normalize(clearcoatNormal + restDir(st * o.x + ss * o.y)); }
clearcoatNormal = normalize(mix(clearcoatNormal, normal, clamp(vDamage * 2.0, 0.0, 1.0)));`,
    [PHYS]: 'material.clearcoat *= (1.0 - max(chip, mud)) * (gl_FrontFacing ? 1.0 - 0.6 * film : 0.0); material.clearcoatRoughness = clamp(material.clearcoatRoughness + 0.35 * film + 0.12 * g1.b, 0.03, 1.0);',
  });
}

/** 大灯：黑色灯腔里一个透镜近光、一个反光碗远光、外侧琥珀色转向灯，外面一层透明罩 */
export const LAMP_FRONT = {
  [COLOR]: /* glsl */ `
float side = sign(vRest.z), az = abs(vRest.z), fog = step(vRest.y, 0.45);
float ls = az < 0.6025 ? az : 0.603 + (2.205 - vRest.x) * 0.95; vec3 lt = az < 0.6025 ? vec3(0., 0., side) : vec3(-1., 0., 0.);
vec2 c0 = vec2(0.537, 0.657), c1 = vec2(0.655, 0.672), c2 = vec2(0.55, 0.33), q = vec2(ls, vRest.y);
vec2 r0 = q - (fog > 0.5 ? c2 : c0), r1 = q - c1; float d0 = length(r0) / (fog > 0.5 ? 0.024 : 0.038), d1 = length(r1) / 0.044;
float amber = step(0.735, ls) * (1.0 - fog), lens = smoothstep(1.02, 0.98, d0), ring = smoothstep(1.02, 1.06, d0) * smoothstep(1.32, 1.26, d0), bowl = smoothstep(1.02, 0.98, d1) * (1.0 - fog), rim1 = smoothstep(1.02, 1.05, d1) * smoothstep(1.16, 1.12, d1) * (1.0 - fog);
float guide = smoothstep(0.006, 0.003, abs(vRest.y - 0.612 - 0.09 * max(0.0, ls - 0.62))) * (1.0 - fog) * (1.0 - amber), fin = smoothstep(0.2, 0.4, abs(fract(vRest.y * 90.0) - 0.5));
vec3 lb = vec3(0.0); float lm = 0.0, lr = 0.35;
diffuseColor.rgb = vec3(0.020, 0.021, 0.022) * (0.6 + 0.8 * fin);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.78), max(ring, rim1)); lm = max(ring, rim1); lr = mix(lr, 0.10, lm);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.88), bowl); lm = max(lm, bowl); lr = mix(lr, 0.07, bowl);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.05, 0.065, 0.085), lens); lr = mix(lr, 0.03, lens); lm *= 1.0 - lens;
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.64, 0.66), guide); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.75, 0.30, 0.04) * (0.5 + 0.5 * fin), amber); lm = mix(lm, 0.55, amber); lr = mix(lr, 0.18, amber);
if (lens > 0.0) lb = (lt * r0.x + vec3(0., 1., 0.) * r0.y) / 0.038 * 0.75 * lens;
if (bowl > 0.0) lb = -(lt * r1.x + vec3(0., 1., 0.) * r1.y) / 0.044 * (0.9 - 1.5 * smoothstep(0.24, 0.20, d1)) * bowl;
lb += vec3(0., 1., 0.) * (fract(vRest.y * 90.0) - 0.5) * 0.5 * (1.0 - max(max(lens, bowl), ring));`,
  [ROUGH]: 'roughnessFactor = lr;',
  [METAL]: 'metalnessFactor = lm;',
  [NORMAL]: 'normal = normalize(normal + restDir(lb));',
};
/** 尾灯：深红罩子底下是三条横灯带和密密的棱镜格，靠里一格是白色倒车灯 */
export const LAMP_REAR = {
  [COLOR]: /* glsl */ `
float side = sign(vRest.z), az = abs(vRest.z), refl = step(vRest.y, 0.5);
float ls = az < 0.653 ? az : 0.655 + (vRest.x + 2.231); vec3 lt = az < 0.653 ? vec3(0., 0., side) : vec3(1., 0., 0.);
float bar = smoothstep(0.30, 0.36, abs(fract((vRest.y - 0.70) / 0.0667) - 0.5)); vec2 cell = vec2(ls, vRest.y) / 0.0085, cf = fract(cell) - 0.5; float white = smoothstep(0.372, 0.376, ls) * smoothstep(0.482, 0.478, ls) * smoothstep(0.712, 0.716, vRest.y) * smoothstep(0.768, 0.764, vRest.y) * (1.0 - refl);
float far = smoothstep(5.0, 2.0, length(vViewPosition)); float gem = mix(0.5, h31(vec3(floor(cell), 3.0)), far), lens = 1.0 - bar;
vec3 lb = (lt * cf.x + vec3(0., 1., 0.) * cf.y) * 0.9 * far * (1.0 - bar);
diffuseColor.rgb = mix(vec3(0.20, 0.002, 0.004) * (0.25 + 1.0 * gem), vec3(0.05, 0.001, 0.0015), bar * (1.0 - refl)); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.55, 0.56, 0.57) * (0.6 + 0.5 * gem), white);`,
  [ROUGH]: 'roughnessFactor = 0.24;',
  [METAL]: 'metalnessFactor = 0.55 * (1.0 - white);',
  [NORMAL]: 'normal = normalize(normal + restDir(lb));',
};
export const applySkin = swap;

/** 车牌：不是真号牌，“测”不是任何省份的简称 */
let plateTex: THREE.CanvasTexture | null = null;
function plate() {
  if (plateTex) return plateTex;
  const c = document.createElement('canvas');
  c.width = 880;
  c.height = 280;
  const g = c.getContext('2d')!;
  g.fillStyle = '#0b3f98';
  g.fillRect(0, 0, 880, 280);
  g.strokeStyle = g.fillStyle = '#eef1f2';
  g.lineWidth = 7;
  g.beginPath();
  g.roundRect(16, 16, 848, 248, 22);
  g.stroke();
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = '600 168px "Noto Sans CJK SC","PingFang SC","Microsoft YaHei",sans-serif';
  g.fillText('测', 112, 146);
  g.font = '600 196px "DIN Alternate","Bahnschrift","Arial Narrow",Arial,sans-serif';
  [...'A00000'].forEach((t, i) => g.fillText(t, i ? 340 + (i - 1) * 114 : 228, 152, 100));
  g.beginPath();
  g.arc(284, 140, 10, 0, 7);
  for (const x of [190, 690]) for (const y of [34, 246]) {
    g.moveTo(x + 9, y);
    g.arc(x, y, 9, 0, 7);
  }
  g.fill();
  plateTex = new THREE.CanvasTexture(c);
  plateTex.colorSpace = THREE.SRGBColorSpace;
  plateTex.anisotropy = 8;
  return plateTex;
}
export function plateSkin(s: Shader) {
  s.uniforms.tPlate = { value: plate() };
  s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D tPlate;');
  swap(s, {
    [COLOR]: /* glsl */ `
vec2 pu = vRest.x > 0.0 ? vec2(0.5 - vRest.z / 0.44, (vRest.y - 0.405) / 0.14) : vec2(0.5 + vRest.z / 0.44, (vRest.y - 0.70) / 0.14);
vec4 pt = texture2D(tPlate, pu), pg = texture2D(tGa, vRest.zy * 2.1); float ph = dot(pt.rgb, vec3(0.33)); diffuseColor.rgb = mix(pt.rgb * (0.75 + 0.3 * pg.r), vec3(0.22, 0.19, 0.15), 0.10 + 0.18 * pg.r);`,
    [NORMAL]: '{ vec2 px = 1.0 / vec2(880.0, 280.0) * 3.0; float hx = dot(texture2D(tPlate, pu + vec2(px.x, 0.0)).rgb, vec3(0.33)) - ph, hy = dot(texture2D(tPlate, pu + vec2(0.0, px.y)).rgb, vec3(0.33)) - ph; normal = normalize(normal - restDir(vec3(0., 0., vRest.x > 0.0 ? -1. : 1.) * hx + vec3(0., 1., 0.) * hy) * 0.6); }',
  });
}

/** 轮胎：纵沟、横纹，胎侧几圈凸棱 */
export function tyreSkin(s: Shader) {
  swap(s, {
    [COLOR]: /* glsl */ `
float cx = vRest.x > 0.0 ? ${CAR.frontAxle.toFixed(3)} : ${CAR.rearAxle.toFixed(3)}; vec2 wr = vRest.xy - vec2(cx, ${CAR.tyreRadius.toFixed(3)}); float tr = length(wr), ang = atan(wr.y, wr.x), tw = abs(vRest.z) - ${CAR.track.toFixed(3)}; vec3 rad = vec3(wr / max(tr, 1e-4), 0.0), tan3 = vec3(-rad.y, rad.x, 0.0);
float tread = smoothstep(0.300, 0.309, tr), px = fwidth(tw) + fwidth(tr); float grooves = smoothstep(0.006 + px, 0.003, abs(abs(tw) - 0.022)) + smoothstep(0.006 + px, 0.003, abs(abs(tw) - 0.056));
float lug = fract(ang * 11.14 + tw * 5.0 * sign(tw)), cut = smoothstep(0.10, 0.05, abs(lug - 0.5)) * step(0.030, abs(tw)); cut *= smoothstep(0.02, 0.004, px);
float deep = clamp(grooves + cut, 0.0, 1.0) * tread, ringh = sin(tr * 520.0) * smoothstep(0.225, 0.235, tr) * smoothstep(0.292, 0.285, tr);
vec4 tg = texture2D(tGa, vec2(ang * 0.6, tr * 2.0 + tw * 2.0)); diffuseColor.rgb = vec3(0.020, 0.0195, 0.019) * (0.75 + 0.5 * tg.g) * (1.0 - 0.75 * deep); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.16, 0.14, 0.11), (0.10 + 0.35 * tg.r) * mix(0.55, 0.9, tread) * (1.0 - deep));`,
    [NORMAL]: 'normal = normalize(normal + restDir(rad * ringh * 0.25 + tan3 * (lug - 0.5) * cut * 4.0 * tread));',
  });
}
/** 塑料和织物的细纹；scale 越大纹越细 */
export const grainSkin = (scale: number, bump: number, dust: number) => (s: Shader) =>
  swap(s, {
    [COLOR]: `vec3 st, ss; vec2 ru = restUv(st, ss); vec4 g1 = texture2D(tGa, ru * 1.4), gb = texture2D(tGb, ru * ${scale.toFixed(1)}); diffuseColor.rgb *= 0.72 + 0.5 * g1.r; diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.20, 0.17, 0.135), ${dust.toFixed(2)} * g1.r);`,
    [ROUGH]: 'roughnessFactor = clamp(roughnessFactor + 0.2 * (g1.g - 0.5), 0.05, 1.0);',
    [NORMAL]: `{ vec2 o = (gb.xy * 2.0 - 1.0) * ${bump.toFixed(2)}; normal = normalize(normal + restDir(st * o.x + ss * o.y)); }`,
  });
