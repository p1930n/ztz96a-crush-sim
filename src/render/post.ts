/**
 * 画面管线。场景先画到高动态范围的缓冲里，再依次算：
 *   环境遮蔽（缝隙、底盘下面、轮子之间该暗的地方暗下去）→ 灯光穿过灰尘的光束 → 强光溢出 → 胶片式调色。
 * 环境遮蔽和倒影都用上一帧的深度和颜色，材质在着色时按位置换算过去取，不用把场景多画一遍。
 */
import * as THREE from 'three';
import { mudLevel } from './paint';

const QUAD_VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
const IGN = 'float ign(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }';

/** 材质里取遮蔽和倒影用的公共代码 */
const SHARED_PARS = /* glsl */ `
#define PP
uniform sampler2D ppAO, ppPrev;
uniform mat4 ppFrom, ppProj;
uniform vec4 ppInfo; // 遮蔽图宽高、遮蔽强度、倒影开关
vec2 ppUv(vec3 q) { vec4 c = ppProj * vec4(q, 1.0); return c.xy / c.w * 0.5 + 0.5; }
float ppOcclusion(vec3 view) {
  if (ppInfo.z <= 0.0) return 1.0;
  vec3 q = (ppFrom * vec4(view, 1.0)).xyz;
  vec2 uv = ppUv(q);
  if (q.z > -0.02 || min(uv.x, uv.y) < 0.0 || max(uv.x, uv.y) > 1.0) return 1.0;
  // 四个像素按深度加权，前后物体的边缘不会串色
  vec2 p = uv * ppInfo.xy - 0.5, i = floor(p), f = p - i;
  float sum = 0.0, all = 0.0, tol = 0.05 - q.z * 0.02;
  for (int k = 0; k < 4; k++) {
    ivec2 o = ivec2(k & 1, k >> 1);
    vec2 t = texelFetch(ppAO, clamp(ivec2(i) + o, ivec2(0), ivec2(ppInfo.xy) - 1), 0).rg;
    float w = (o.x == 0 ? 1.0 - f.x : f.x) * (o.y == 0 ? 1.0 - f.y : f.y) + 1e-3;
    w *= smoothstep(3.0, 1.0, abs(t.y + q.z) / tol);
    sum += t.x * w; all += w;
  }
  return all > 1e-4 ? mix(1.0, sum / max(all, 1e-4), ppInfo.z * min(1.0, all * 40.0)) : 1.0;
}
`;
const SHARED_APPLY = /* glsl */ `
#ifndef USE_AOMAP
{
  float ppA = ppOcclusion(-vViewPosition);
  float ppN = saturate(dot(geometryNormal, geometryViewDir));
  reflectedLight.indirectDiffuse *= computeMultiBounceOcclusion(ppA, material.diffuseContribution);
  reflectedLight.indirectSpecular *= computeMultiBounceOcclusion(computeSpecularOcclusion(ppN, ppA, material.roughness), material.specularColorBlended);
  #ifdef USE_CLEARCOAT
    clearcoatSpecularIndirect *= computeSpecularOcclusion(saturate(dot(geometryClearcoatNormal, geometryViewDir)), ppA, material.clearcoatRoughness);
  #endif
}
#endif
`;
/** 地面着色器用：沿反射方向在上一帧画面里找倒影。返回颜色和可信度 */
export const REFLECT = /* glsl */ `
#ifdef PP
vec4 ppReflect(vec3 view, vec3 n, float rough) {
  if (ppInfo.w <= 0.0) return vec4(0.0);
  vec3 r = reflect(normalize(view), n);
  vec3 a = (ppFrom * vec4(view, 1.0)).xyz, d = mat3(ppFrom) * r;
  float j = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float t0 = 0.0, t = 0.03 + 0.03 * j; vec2 uv = vec2(0.0); bool hit = false;
  for (int i = 0; i < 40; i++) {
    vec3 q = a + d * t;
    if (q.z > -0.05) break;
    uv = ppUv(q);
    if (min(uv.x, uv.y) < 0.0 || max(uv.x, uv.y) > 1.0) break;
    float z = textureLod(ppAO, uv, 0.0).g, over = -q.z - z;
    if (over > 0.0 && over < 0.45 + (t - t0) * 1.6) { hit = true; break; }
    t0 = t; t = t * 1.14 + 0.03;
  }
  if (!hit) return vec4(0.0);
  for (int i = 0; i < 5; i++) {
    float m = 0.5 * (t0 + t); vec3 q = a + d * m; vec2 u = ppUv(q);
    if (-q.z > textureLod(ppAO, u, 0.0).g) { t = m; uv = u; } else t0 = m;
  }
  vec2 e = smoothstep(vec2(0.0), vec2(0.08), uv) * smoothstep(vec2(0.0), vec2(0.08), 1.0 - uv);
  float lod = clamp(log2(1.6 + rough * t * 60.0), 0.0, 5.0);
  return vec4(textureLod(ppPrev, uv, lod).rgb, e.x * e.y * smoothstep(0.65, 0.35, rough));
}
#else
vec4 ppReflect(vec3 view, vec3 n, float rough) { return vec4(0.0); }
#endif
`;

const AO_FRAG = /* glsl */ `
precision highp sampler2D;
varying vec2 vUv; uniform sampler2D tDepth; uniform mat4 uInv; uniform vec4 uRes; uniform vec2 uProj; uniform int uSlices, uSteps; uniform float uRadius; ${IGN}
float zAt(vec2 uv){ return texture2D(tDepth, uv).x; }
vec3 posAt(vec2 uv){ vec4 c = uInv * vec4(vec3(uv, zAt(uv)) * 2.0 - 1.0, 1.0); return c.xyz / c.w; }
void main(){
  float z0 = zAt(vUv);
  if (z0 >= 1.0) { gl_FragColor = vec4(1.0, 6e4, 0.0, 1.0); return; }
  vec3 P = posAt(vUv);
  // 法线取左右、上下两侧里更贴近的一边，物体边缘才不会糊
  vec3 l = P - posAt(vUv - vec2(uRes.x, 0.0)), r = posAt(vUv + vec2(uRes.x, 0.0)) - P, b = P - posAt(vUv - vec2(0.0, uRes.y)), t = posAt(vUv + vec2(0.0, uRes.y)) - P;
  vec3 N = normalize(cross(abs(l.z) < abs(r.z) ? l : r, abs(b.z) < abs(t.z) ? b : t));
  vec3 V = normalize(-P);
  float far = -P.z, rad = min(uRadius * uProj.y / far * 0.5, 0.35); // 半径占画面高度的比例
  if (rad < uRes.y * 2.0) { gl_FragColor = vec4(1.0, far, 0.0, 1.0); return; }
  ivec2 c = ivec2(gl_FragCoord.xy) & 3;
  float n0 = (float((c.x * 4 + c.y * 9 + (c.x ^ c.y) * 5) & 15) + 0.5) / 16.0, n1 = fract(n0 * 7.0 + float(c.x + c.y) * 0.25);
  float vis = 0.0;
  for (int s = 0; s < uSlices; s++) {
    float phi = (float(s) + n0) * 3.14159265 / float(uSlices);
    vec2 o = vec2(cos(phi), sin(phi));
    vec3 D = vec3(o, 0.0), A = normalize(cross(D, V)), oD = D - V * dot(D, V), pN = N - A * dot(N, A);
    float len = length(pN), cn = clamp(dot(pN, V) / max(len, 1e-4), 0.0, 1.0), g = sign(dot(oD, pN)) * acos(cn), hs[2];
    for (int k = 0; k < 2; k++) {
      float side = k == 0 ? -1.0 : 1.0, low = cos(g + side * 1.5707963), h = low;
      for (int i = 0; i < uSteps; i++) {
        float f = (float(i) + n1) / float(uSteps); f = f * f + uRes.y * 1.5 / rad;
        vec2 uv = vUv + side * f * rad * o * vec2(uRes.x / uRes.y, 1.0);
        if (min(uv.x, uv.y) < 0.0 || max(uv.x, uv.y) > 1.0) break;
        vec3 q = posAt(uv) - P; float d = length(q);
        float w = clamp(1.0 - (d * d) / (uRadius * uRadius), 0.0, 1.0);
        h = max(h, mix(low, dot(q / d, V), w));
      }
      hs[k] = side * acos(clamp(h, -1.0, 1.0));
    }
    hs[0] = g + max(hs[0] - g, -1.5707963); hs[1] = g + min(hs[1] - g, 1.5707963);
    float sg = sin(g);
    vis += len * 0.25 * ((cn + 2.0 * hs[0] * sg - cos(2.0 * hs[0] - g)) + (cn + 2.0 * hs[1] * sg - cos(2.0 * hs[1] - g)));
  }
  gl_FragColor = vec4(clamp(vis / float(uSlices), 0.0, 1.0), far, 0.0, 1.0);
}`;
/** 4×4 的噪点正好用 4×4 的窗口抹平，隔着深度落差不混 */
const AO_BLUR = /* glsl */ `
varying vec2 vUv; uniform sampler2D tMap;
void main(){ ivec2 p = ivec2(gl_FragCoord.xy), m = textureSize(tMap, 0) - 1; vec2 c = texelFetch(tMap, p, 0).rg; float s = 0.0, w = 0.0;
  for (int y = -2; y < 2; y++) for (int x = -2; x < 2; x++) { vec2 t = texelFetch(tMap, clamp(p + ivec2(x, y), ivec2(0), m), 0).rg; float k = exp(-abs(t.y - c.y) / (0.02 + 0.012 * c.y)); s += t.x * k; w += k; }
  gl_FragColor = vec4(w > 0.0 ? s / w : c.x, c.y, 0.0, 1.0); }`;

const COPY = 'varying vec2 vUv; uniform sampler2D tMap; void main(){ gl_FragColor = vec4(min(texture2D(tMap, vUv).rgb, vec3(60.0)), 1.0); }';
const DOWN = /* glsl */ `
varying vec2 vUv; uniform sampler2D tMap; uniform vec2 uTexel; uniform float uFirst;
vec3 s(float x, float y){ return texture2D(tMap, vUv + vec2(x, y) * uTexel).rgb; }
float k(vec3 c){ return uFirst > 0.5 ? 1.0 / (1.0 + max(c.r, max(c.g, c.b))) : 1.0; }
void main(){
  vec3 a = s(-1.0, -1.0), b = s(1.0, -1.0), c = s(-1.0, 1.0), d = s(1.0, 1.0);
  vec3 e = s(0.0, 0.0), f = (s(-2.0, 0.0) + s(2.0, 0.0) + s(0.0, 2.0) + s(0.0, -2.0)) * 0.25, g = (s(-2.0, -2.0) + s(2.0, 2.0) + s(-2.0, 2.0) + s(2.0, -2.0)) * 0.25;
  float wa = k(a), wb = k(b), wc = k(c), wd = k(d), we = k(e) * 0.5, wf = k(f), wg = k(g) * 0.5;
  gl_FragColor = vec4((a * wa + b * wb + c * wc + d * wd + e * we + f * wf + g * wg) / (wa + wb + wc + wd + we + wf + wg), 1.0);
}`;
const UP = /* glsl */ `
varying vec2 vUv; uniform sampler2D tMap, tAdd; uniform vec2 uTexel; uniform float uK;
vec3 s(float x, float y){ return texture2D(tMap, vUv + vec2(x, y) * uTexel).rgb; }
void main(){ vec3 c = s(0.0, 0.0) * 4.0 + (s(-1.0, 0.0) + s(1.0, 0.0) + s(0.0, -1.0) + s(0.0, 1.0)) * 2.0 + s(-1.0, -1.0) + s(1.0, -1.0) + s(-1.0, 1.0) + s(1.0, 1.0);
  gl_FragColor = vec4(mix(texture2D(tAdd, vUv).rgb, c / 16.0, uK), 1.0); }`;

/** 一共能算几盏灯的光束；前四盏可以带影子 */
const BEAMS = 6,
  SHADED = 4;
const FOG_FRAG = /* glsl */ `
precision highp sampler2D; precision highp sampler2DShadow;
varying vec2 vUv; uniform sampler2D tDepth; uniform mat4 uInv, uWorld; uniform float uTime, uDust; uniform int uSteps;
uniform vec3 uLP[${BEAMS}], uLD[${BEAMS}], uLC[${BEAMS}]; uniform vec4 uLK[${BEAMS}]; // 外圈余弦、内圈余弦、最远距离、有没有影子
uniform mat4 uSM[${SHADED}]; uniform float uSeed;
${Array.from({ length: SHADED }, (_, i) => `uniform sampler2DShadow uS${i};`).join(' ')}
${IGN}
float h(vec3 p){ p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float n(vec3 p){ vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(h(i), h(i + vec3(1,0,0)), f.x), mix(h(i + vec3(0,1,0)), h(i + vec3(1,1,0)), f.x), f.y), mix(mix(h(i + vec3(0,0,1)), h(i + vec3(1,0,1)), f.x), mix(h(i + vec3(0,1,1)), h(i + vec3(1,1,1)), f.x), f.y), f.z); }
float haze(vec3 p){ vec3 q = p + vec3(uTime * 0.10, -uTime * 0.03, uTime * 0.05); return (0.35 + 1.3 * smoothstep(0.25, 0.8, n(q * 0.8) * 0.65 + n(q * 2.3) * 0.35)) * exp(-max(p.y, 0.0) * 0.22) * uDust; }
bool span(vec3 o, vec3 d, vec3 p, vec3 a, float c, float far, out vec2 t){
  // 视线和光锥相交的那一段
  vec3 co = o - p; float dv = dot(d, a), cv = dot(co, a), c2 = c * c;
  float A = dv * dv - c2, B = 2.0 * (dv * cv - dot(d, co) * c2), C = cv * cv - dot(co, co) * c2, D = B * B - 4.0 * A * C;
  bool in0 = cv > 0.0 && C > 0.0;
  if (D < 0.0) { t = vec2(0.0, far); return in0; }
  float q = sqrt(D), x = (-B - q) / (2.0 * A), y = (-B + q) / (2.0 * A); if (x > y) { float s = x; x = y; y = s; }
  bool ux = cv + x * dv > 0.0, uy = cv + y * dv > 0.0;
  if (in0) { t = vec2(0.0, x > 0.0 && ux ? x : (y > 0.0 && uy ? y : far)); }
  else if (ux && uy) t = vec2(x, y);
  else if (ux) t = vec2(x, far); else if (uy) t = vec2(y, far); else return false;
  t = clamp(t, 0.0, far); return t.y > t.x;
}
void main(){
  vec4 e = uInv * vec4(vec3(vUv, texture2D(tDepth, vUv).x) * 2.0 - 1.0, 1.0); vec3 P = e.xyz / e.w;
  vec3 O = uWorld[3].xyz, D = mat3(uWorld) * normalize(P); float far = min(length(P), 34.0), j = fract(ign(gl_FragCoord.xy) + uSeed);
  vec3 sum = vec3(0.0); vec2 t;
${Array.from(
  { length: BEAMS },
  (_, i) => `  if (uLC[${i}].r + uLC[${i}].b > 0.0 && span(O, D, uLP[${i}], uLD[${i}], uLK[${i}].x, far, t)) {
    float ph = dot(D, uLD[${i}]), g = 0.38; ph = 0.0796 * (1.0 - g * g) / pow(1.0 + g * g + 2.0 * g * ph, 1.5) + 0.02;
    float dt = (t.y - t.x) / float(uSteps), acc = 0.0;
    for (int k = 0; k < uSteps; k++) { vec3 p = O + D * (t.x + (float(k) + j) * dt), r = p - uLP[${i}]; float d = length(r), c = dot(r / d, uLD[${i}]);
      float v = smoothstep(uLK[${i}].x, uLK[${i}].y, c) / max(d * d, 0.09) * pow(clamp(1.0 - pow(d / uLK[${i}].z, 4.0), 0.0, 1.0), 2.0) * smoothstep(0.05, 0.25, d);
${i < SHADED ? `      if (uLK[${i}].w > 0.5 && v > 0.0) { vec4 s = uSM[${i}] * vec4(p, 1.0); s.xyz /= s.w; v *= texture(uS${i}, vec3(s.xy, s.z - 0.002)); }` : ''}
      acc += v * haze(p) * exp(-(t.x + float(k) * dt) * 0.03); }
    sum += uLC[${i}] * acc * dt * ph; }`,
).join('\n')}
  gl_FragColor = vec4(min(sum, vec3(40.0)), length(P));
}`;
const FOG_BLUR = /* glsl */ `
varying vec2 vUv; uniform sampler2D tMap; uniform vec2 uDir;
void main(){ vec4 c = texture2D(tMap, vUv); vec3 s = c.rgb; float w = 1.0;
  for (int i = -4; i <= 4; i++) { if (i == 0) continue; vec4 t = texture2D(tMap, vUv + uDir * float(i)); float k = exp(-float(i * i) / 9.0) * exp(-abs(t.a - c.a) / (0.3 + 0.05 * c.a)); s += t.rgb * k; w += k; }
  gl_FragColor = vec4(s / w, c.a); }`;

const FINAL = /* glsl */ `
precision highp sampler2D;
varying vec2 vUv; uniform sampler2D tMap, tBloom, tFog, tDepth; uniform mat4 uInv; uniform vec2 uTexel; uniform float uBloom, uFog, uTime, uSharp, uGrain, uVig, uAspect; uniform vec3 uTint, uLook;
float h(vec2 p){ vec3 a = fract(vec3(p.xyx) * .1031); a += dot(a, a.yzx + 33.33); return fract((a.x + a.y) * a.z); }
vec3 c1(vec2 o){ vec3 c = texture2D(tMap, vUv + o * uTexel).rgb; return c / (1.0 + max(c.r, max(c.g, c.b))); }
// 光束是缩小了算的，放大时只取和这个像素远近相仿的几格，物体边上不出锯齿
vec3 beam(){ vec4 e = uInv * vec4(vec3(vUv, texture2D(tDepth, vUv).x) * 2.0 - 1.0, 1.0); float d = length(e.xyz / e.w);
  vec2 s = vec2(textureSize(tFog, 0)), p = vUv * s - 0.5, i = floor(p), f = p - i; vec3 sum = vec3(0.0); float all = 0.0;
  for (int y = -1; y <= 2; y++) for (int x = -1; x <= 2; x++) { vec4 t = texelFetch(tFog, clamp(ivec2(i) + ivec2(x, y), ivec2(0), ivec2(s) - 1), 0); vec2 r = vec2(x, y) - f; float w = exp(-dot(r, r) * 1.1) * (exp(-abs(t.a - d) / (0.06 + 0.03 * d)) + 1e-4); sum += t.rgb * w; all += w; }
  return sum / all; }
void main(){
  vec3 m = c1(vec2(0.0)), a = c1(vec2(0.0, 1.0)), b = c1(vec2(0.0, -1.0)), c = c1(vec2(1.0, 0.0)), d = c1(vec2(-1.0, 0.0));
  vec3 lo = min(m, min(min(a, b), min(c, d))), hi = max(m, max(max(a, b), max(c, d)));
  m = clamp(m + (m * 4.0 - a - b - c - d) * uSharp, lo, hi);
  vec3 col = m / max(1e-3, 1.0 - max(m.r, max(m.g, m.b)));
  if (uFog > 0.0) col += beam() * uFog;
  col = mix(col, texture2D(tBloom, vUv).rgb, uBloom);
  vec2 q = (vUv - 0.5) * vec2(uAspect, 1.0); float r = dot(q, q) / (0.25 * (uAspect * uAspect + 1.0));
  col *= uTint * (1.0 - uVig * r * (0.6 + 0.4 * r));
  gl_FragColor = vec4(max(col, 0.0), 1.0);
  #include <tonemapping_fragment>
  // 调色：对比、饱和、暗部抬升
  vec3 o = gl_FragColor.rgb; float l = dot(o, vec3(0.2126, 0.7152, 0.0722));
  o = max(mix(vec3(l), o, uLook.y), 0.0); o = pow(o, vec3(uLook.x)) * uLook.z;
  gl_FragColor.rgb = o;
  #include <colorspace_fragment>
  float g = h(gl_FragCoord.xy + fract(uTime) * 311.0) + h(gl_FragCoord.yx + fract(uTime * 1.7) * 173.0) - 1.0;
  gl_FragColor.rgb += g * (uGrain * (1.0 - 0.6 * gl_FragColor.g) + 0.003);
}`;

export interface Look {
  exposure: number;
  /** 强光溢出占多少 */
  bloom: number;
  /** 空气里的尘雾，0 就不算光束 */
  dust: number;
  contrast: number;
  saturation: number;
  gain: number;
  grain: number;
  vignette: number;
  tint: [number, number, number];
  /** 地面倒影 */
  reflect: boolean;
  /** 坦克身上糊多少泥 */
  mud: number;
}

export class Post {
  /** 机器不支持浮点缓冲时直接画到屏幕，少了这些效果但照样能看 */
  readonly ok: boolean;
  private hdr!: THREE.WebGLRenderTarget;
  private ao!: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private prev!: THREE.WebGLRenderTarget;
  private down: THREE.WebGLRenderTarget[] = [];
  private up: THREE.WebGLRenderTarget[] = [];
  private fog!: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  private flat = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private pass: Record<'ao' | 'aoBlur' | 'copy' | 'down' | 'up' | 'fog' | 'fogBlur' | 'final', THREE.ShaderMaterial>;
  /** 各材质共用的这几个量 */
  readonly shared = {
    ppAO: { value: null as THREE.Texture | null },
    ppPrev: { value: null as THREE.Texture | null },
    ppFrom: { value: new THREE.Matrix4() },
    ppProj: { value: new THREE.Matrix4() },
    ppInfo: { value: new THREE.Vector4(1, 1, 0, 0) },
  };
  private seen = new WeakSet<THREE.Material>();
  private lastView = new THREE.Matrix4();
  private lastProj = new THREE.Matrix4();
  private lastScene: THREE.Scene | null = null;
  private time = 0;
  private size = new THREE.Vector2(1, 1);

  constructor(
    private renderer: THREE.WebGLRenderer,
    private lite: boolean,
  ) {
    const gl = renderer.getContext();
    this.ok = !!gl.getExtension('EXT_color_buffer_float') || !!gl.getExtension('EXT_color_buffer_half_float');
    const mat = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>) =>
      new THREE.ShaderMaterial({ vertexShader: QUAD_VERT, fragmentShader, uniforms, depthTest: false, depthWrite: false });
    const v = <T>(value: T) => ({ value });
    const V3 = (n: number) => v(Array.from({ length: n }, () => new THREE.Vector3()));
    this.pass = {
      ao: mat(AO_FRAG, { tDepth: v(null), uInv: v(new THREE.Matrix4()), uRes: v(new THREE.Vector4()), uProj: v(new THREE.Vector2()), uSlices: v(lite ? 1 : 2), uSteps: v(lite ? 4 : 6), uRadius: v(0.8) }),
      aoBlur: mat(AO_BLUR, { tMap: v(null) }),
      copy: mat(COPY, { tMap: v(null) }),
      down: mat(DOWN, { tMap: v(null), uTexel: v(new THREE.Vector2()), uFirst: v(0) }),
      up: mat(UP, { tMap: v(null), tAdd: v(null), uTexel: v(new THREE.Vector2()), uK: v(0.5) }),
      fog: mat(FOG_FRAG, {
        tDepth: v(null), uInv: v(new THREE.Matrix4()), uWorld: v(new THREE.Matrix4()), uTime: v(0), uDust: v(0), uSeed: v(0), uSteps: v(lite ? 7 : 14),
        uLP: V3(BEAMS), uLD: V3(BEAMS), uLC: V3(BEAMS), uLK: v(Array.from({ length: BEAMS }, () => new THREE.Vector4())),
        uSM: v(Array.from({ length: SHADED }, () => new THREE.Matrix4())),
        ...Object.fromEntries(Array.from({ length: SHADED }, (_, i) => ['uS' + i, v(null)])),
      }),
      fogBlur: mat(FOG_BLUR, { tMap: v(null), uDir: v(new THREE.Vector2()) }),
      final: mat(FINAL, {
        tMap: v(null), tBloom: v(null), tFog: v(null), tDepth: v(null), uInv: v(new THREE.Matrix4()), uTexel: v(new THREE.Vector2()), uBloom: v(0), uFog: v(0), uTime: v(0), uSharp: v(lite ? 0.08 : 0.12), uGrain: v(0), uVig: v(0), uAspect: v(1),
        uTint: v(new THREE.Vector3(1, 1, 1)), uLook: v(new THREE.Vector3(1, 1, 1)),
      }),
    };
    this.pass.final.toneMapped = true;
    this.quad.frustumCulled = false;
    if (this.ok) this.build();
  }

  private build() {
    const half = (o: THREE.RenderTargetOptions = {}) => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false, ...o });
    const depth = new THREE.DepthTexture(1, 1, THREE.UnsignedIntType);
    this.hdr = half({ depthBuffer: true, samples: 4, depthTexture: depth });
    const near = { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter } as const;
    this.ao = [half(near), half(near)];
    this.prev = half({ generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
    this.down = Array.from({ length: this.lite ? 5 : 6 }, () => half());
    this.up = this.down.slice(1).map(() => half());
    this.fog = [half(), half()];
  }

  setSize(w: number, h: number) {
    this.size.set(w, h);
    if (!this.ok) return;
    const at = (t: THREE.WebGLRenderTarget, k: number) => t.setSize(Math.max(1, Math.ceil(w / k)), Math.max(1, Math.ceil(h / k)));
    at(this.hdr, 1);
    for (const t of this.ao) at(t, 2);
    at(this.prev, 2);
    this.down.forEach((t, i) => at(t, 4 << i));
    this.up.forEach((t, i) => at(t, 4 << i));
    for (const t of this.fog) at(t, this.lite ? 4 : 2);
    this.lastScene = null;
  }

  /** 让这棵场景树里的受光材质都接上遮蔽。新建的物体要再调一次。 */
  adopt(root: THREE.Object3D) {
    if (!this.ok) return;
    root.traverse((o) => {
      const m = (o as THREE.Mesh).material;
      if (!m) return;
      for (const x of Array.isArray(m) ? m : [m]) this.wire(x);
    });
  }
  private wire(m: THREE.Material) {
    if (!(m instanceof THREE.MeshStandardMaterial) || this.seen.has(m)) return;
    this.seen.add(m);
    const inner = m.onBeforeCompile;
    const key = Object.hasOwn(m, 'customProgramCacheKey') ? m.customProgramCacheKey() : inner.toString();
    m.onBeforeCompile = (s, r) => {
      Object.assign(s.uniforms, this.shared);
      s.fragmentShader = s.fragmentShader.replace('#include <common>', SHARED_PARS + '\n#include <common>').replace('#include <aomap_fragment>', '#include <aomap_fragment>\n' + SHARED_APPLY);
      inner.call(m, s, r);
    };
    m.customProgramCacheKey = () => 'pp|' + key;
    m.needsUpdate = true;
  }

  private blit(m: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget | null) {
    this.quad.material = m;
    this.renderer.setRenderTarget(to);
    this.renderer.render(this.quad, this.flat);
  }

  /** 场景里没接上遮蔽的一次性渲染（后视镜）前后各调一次 */
  suspend(off: boolean) {
    this.shared.ppInfo.value.z = off ? 0 : 1;
    if (off) this.shared.ppInfo.value.w = 0;
  }

  compile(scene: THREE.Scene, cam: THREE.Camera) {
    this.renderer.setRenderTarget(this.ok ? this.hdr : null);
    this.renderer.compile(scene, cam);
    this.renderer.setRenderTarget(null);
  }

  /** @param beams 会照亮空气的灯，带影子的排在前面 */
  render(scene: THREE.Scene, cam: THREE.PerspectiveCamera, look: Look, dt: number, beams: THREE.SpotLight[] = []) {
    const { renderer: r, shared, pass } = this;
    r.toneMappingExposure = look.exposure;
    mudLevel.value = look.mud;
    if (!this.ok) return void r.render(scene, cam);
    this.time += dt || 1 / 60;
    cam.updateMatrixWorld();
    // 切镜头、换场景时上一帧用不上，先不带遮蔽画一遍垫底
    const jump = scene !== this.lastScene || this.moved(cam);
    if (jump) {
      this.suspend(true);
      this.scene(scene, cam);
      this.occlude(cam);
      this.remember(cam);
    }
    shared.ppFrom.value.multiplyMatrices(this.lastView, cam.matrixWorld);
    shared.ppProj.value.copy(this.lastProj);
    shared.ppInfo.value.set(this.ao[1].width, this.ao[1].height, 1, look.reflect ? 1 : 0);
    this.scene(scene, cam);
    this.occlude(cam);
    this.remember(cam);
    this.lastScene = scene;

    // 强光溢出：一级级缩小再放大叠回来
    let src = this.prev;
    this.down.forEach((t, i) => {
      const u = pass.down.uniforms;
      u.tMap.value = src.texture;
      u.uTexel.value.set(1 / src.width, 1 / src.height);
      u.uFirst.value = i ? 0 : 1;
      this.blit(pass.down, t);
      src = t;
    });
    for (let i = this.up.length - 1; i >= 0; i--) {
      const u = pass.up.uniforms;
      u.tMap.value = src.texture;
      u.tAdd.value = this.down[i].texture;
      u.uTexel.value.set(1 / src.width, 1 / src.height);
      u.uK.value = 0.62;
      this.blit(pass.up, this.up[i]);
      src = this.up[i];
    }

    const lit = beams.filter((b) => b.intensity > 0);
    const foggy = look.dust > 0 && lit.length > 0;
    if (foggy) this.scatter(cam, beams, look.dust);

    const u = pass.final.uniforms;
    u.tMap.value = this.hdr.texture;
    u.tBloom.value = src.texture;
    u.tFog.value = this.fog[1].texture;
    u.tDepth.value = this.hdr.depthTexture;
    u.uInv.value.copy(cam.projectionMatrixInverse);
    u.uFog.value = foggy ? 1 : 0;
    u.uTexel.value.set(1 / this.hdr.width, 1 / this.hdr.height);
    u.uBloom.value = look.bloom;
    u.uTime.value = this.time;
    u.uGrain.value = look.grain;
    u.uVig.value = look.vignette;
    u.uAspect.value = this.size.x / this.size.y;
    u.uTint.value.set(...look.tint);
    u.uLook.value.set(look.contrast, look.saturation, look.gain);
    this.blit(pass.final, null);
  }

  private scene(scene: THREE.Scene, cam: THREE.Camera) {
    this.renderer.setRenderTarget(this.hdr);
    this.renderer.render(scene, cam);
  }
  private moved(cam: THREE.PerspectiveCamera) {
    const a = this.lastView.clone().multiply(cam.matrixWorld).elements;
    return Math.hypot(a[12], a[13], a[14]) > 0.6 || a[0] + a[5] + a[10] < 2.94 || Math.abs(this.lastProj.elements[5] - cam.projectionMatrix.elements[5]) > 0.05;
  }
  private remember(cam: THREE.PerspectiveCamera) {
    this.lastView.copy(cam.matrixWorld).invert();
    this.lastProj.copy(cam.projectionMatrix);
    this.shared.ppAO.value = this.ao[1].texture;
    this.shared.ppPrev.value = this.prev.texture;
  }
  /** 由这一帧的深度算遮蔽，并留一份缩小的画面 */
  private occlude(cam: THREE.PerspectiveCamera) {
    const { ao, aoBlur, copy } = this.pass;
    ao.uniforms.tDepth.value = this.hdr.depthTexture;
    ao.uniforms.uInv.value.copy(cam.projectionMatrixInverse);
    ao.uniforms.uRes.value.set(1 / this.hdr.width, 1 / this.hdr.height, 0, 0);
    ao.uniforms.uProj.value.set(cam.projectionMatrix.elements[0], cam.projectionMatrix.elements[5]);
    this.blit(ao, this.ao[0]);
    aoBlur.uniforms.tMap.value = this.ao[0].texture;
    this.blit(aoBlur, this.ao[1]);
    copy.uniforms.tMap.value = this.hdr.texture;
    this.blit(copy, this.prev);
  }
  private scatter(cam: THREE.PerspectiveCamera, beams: THREE.SpotLight[], dust: number) {
    const { fog, fogBlur } = this.pass;
    const u = fog.uniforms;
    u.tDepth.value = this.hdr.depthTexture;
    u.uInv.value.copy(cam.projectionMatrixInverse);
    u.uWorld.value.copy(cam.matrixWorld);
    u.uTime.value = this.time;
    u.uSeed.value = (this.time * 60 * 0.618) % 1;
    u.uDust.value = dust;
    const p = new THREE.Vector3(),
      q = new THREE.Vector3();
    for (let i = 0; i < BEAMS; i++) {
      const l = beams[i];
      if (!l || l.intensity <= 0) {
        u.uLC.value[i].set(0, 0, 0);
        continue;
      }
      l.getWorldPosition(p);
      l.target.getWorldPosition(q);
      u.uLP.value[i].copy(p);
      u.uLD.value[i].copy(q.sub(p).normalize());
      u.uLC.value[i].set(l.color.r, l.color.g, l.color.b).multiplyScalar(l.intensity);
      const map = i < SHADED && l.castShadow ? (l.shadow.map?.depthTexture ?? null) : null;
      u.uLK.value[i].set(Math.cos(l.angle), Math.cos(l.angle * (1 - l.penumbra)), l.distance || 60, map ? 1 : 0);
      if (i < SHADED) {
        u['uS' + i].value = map;
        u.uSM.value[i].copy(l.shadow.matrix);
      }
    }
    this.blit(fog, this.fog[0]);
    const [a, b] = this.fog;
    for (const [from, to, x, y] of [[a, b, 1 / a.width, 0], [b, a, 0, 1 / a.height], [a, b, 1.6 / a.width, 1.6 / a.height]] as const) {
      fogBlur.uniforms.tMap.value = from.texture;
      fogBlur.uniforms.uDir.value.set(x, y);
      this.blit(fogBlur, to);
    }
  }
}
