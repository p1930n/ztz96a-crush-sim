/**
 * 开机时在显卡上烘好的无缝贴图：混凝土、沥青、漆面、锈泥。
 * 每种材质两张：
 *   a  颜色（存的是平方根，取出来要平方），第四个数是积灰/污渍的遮罩
 *   b  法线 x、法线 y、粗糙度、高度
 * 贴图带多级缩小和各向异性过滤，远处不闪、贴近看有细节，比每个像素现算噪声又快又干净。
 */
import * as THREE from 'three';

const LIB = /* glsl */ `
precision highp float;
varying vec2 vUv; uniform float uMode, uTexel;
vec2 h2(vec2 p){ vec3 a = fract(vec3(p.xyx) * vec3(.1031, .1030, .0973)); a += dot(a, a.yzx + 33.33); return fract((a.xx + a.yz) * a.zy); }
float h1(vec2 p){ vec3 a = fract(vec3(p.xyx) * .1031); a += dot(a, a.yzx + 33.33); return fract((a.x + a.y) * a.z); }
// 周期噪声：m 是一张贴图里有几格
float vn(vec2 u, float m, float s){ vec2 p = u * m, i = floor(p), f = fract(p); f = f*f*f*(f*(f*6.-15.)+10.); vec2 j = mod(i + 1., m); i = mod(i, m);
  return mix(mix(h1(i + s), h1(vec2(j.x, i.y) + s), f.x), mix(h1(vec2(i.x, j.y) + s), h1(j + s), f.x), f.y); }
float fb(vec2 u, float m, float s){ float a = .5, r = 0.; for (int i = 0; i < 6; i++) { r += a * vn(u, m, s); m *= 2.; s += 17.3; a *= .5; } return r / .984; }
// 蜂窝：最近距离、次近距离、那一格的随机数
vec3 vo(vec2 u, float m, float s){ vec2 p = u * m, n = floor(p), f = fract(p); float a = 9., b = 9., id = 0.;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 g = vec2(x, y), c = mod(n + g, m); vec2 r = g + h2(c + s) * .9 + .05 - f; float d = dot(r, r); if (d < a) { b = a; a = d; id = h1(c + s + 3.7); } else if (d < b) b = d; }
  return vec3(sqrt(a), sqrt(b), id); }
struct S { vec3 c; float mask; float rough; float h; };
`;
const MAIN = /* glsl */ `
void main(){ S s = surf(vUv);
  if (uMode < .5) gl_FragColor = vec4(sqrt(clamp(s.c, 0., 1.)), clamp(s.mask, 0., 1.));
  else { float hx = surf(vUv + vec2(uTexel, 0.)).h - s.h, hy = surf(vUv + vec2(0., uTexel)).h - s.h; vec3 n = normalize(vec3(-hx, -hy, uTexel * RELIEF));
    gl_FragColor = vec4(n.xy * .5 + .5, clamp(s.rough, 0., 1.), clamp(s.h, 0., 1.)); } }`;

/** 混凝土：抹平的水泥面、露出来的砂子、气孔、水渍和发丝裂缝。一张 3 米 */
const CONCRETE = /* glsl */ `
#define RELIEF 60.
S surf(vec2 u){ S s; vec2 w = u + .035 * vec2(fb(u, 4., 3.), fb(u, 4., 9.));
  float big = fb(w, 3., 1.), mid = fb(u, 14., 5.), fine = vn(u, 420., 7.) * .5 + vn(u, 210., 8.) * .5;
  float trowel = fb(vec2(u.x + .05 * mid, u.y * 6.), 6., 12.);
  vec3 g = vo(u, 150., 2.); float sand = smoothstep(.42, .2, g.x) * step(.55, g.z);
  vec3 q = vo(u, 60., 21.); float pore = smoothstep(.10, .05, q.x) * step(.72, q.z);
  vec2 k = w * 1. + .02 * vec2(mid, vn(u, 30., 4.)); vec3 v = vo(k, 3., 33.); float crack = (1. - smoothstep(.0, .009, v.y - v.x)) * smoothstep(.54, .62, fb(u, 5., 41.));
  float stain = smoothstep(.48, .72, fb(w, 5., 51.));
  s.c = vec3(.40, .385, .355) * (.62 + .50 * big + .22 * (mid - .5) + .18 * (trowel - .5)) * (.86 + .28 * fine);
  s.c = mix(s.c, s.c * mix(.55, 1.35, g.z), sand * .45); s.c *= 1. - .35 * stain; s.c = mix(s.c, vec3(.07, .065, .058), max(pore * .8, crack * .85));
  s.mask = smoothstep(.35, .75, big * .6 + mid * .4);
  s.rough = .80 + .14 * fine - .12 * trowel * (1. - stain) + .1 * crack;
  s.h = .5 + .10 * (trowel - .5) + .05 * (fine - .5) + .05 * sand - .28 * pore - .42 * crack; return s; }`;

/** 沥青：一颗颗石子嵌在黑油里，压得有高有低。一张 1.6 米 */
const ASPHALT = /* glsl */ `
#define RELIEF 34.
S surf(vec2 u){ S s; vec3 a = vo(u, 110., 1.), b = vo(u + .31, 190., 6.); float big = fb(u, 4., 2.), mid = fb(u, 16., 4.), fine = vn(u, 480., 9.);
  float sa = smoothstep(.0, .22, a.y - a.x) * step(.30, a.z), sb = smoothstep(.0, .25, b.y - b.x) * step(.42, b.z), st = max(sa, sb * .75);
  vec3 stone = mix(vec3(.085, .083, .080), vec3(.21, .20, .185), fract(a.z * 7.3)); stone = mix(stone, vec3(.16, .13, .105), step(.86, fract(a.z * 13.1)));
  float worn = smoothstep(.35, .7, big + .2 * (mid - .5));
  s.c = mix(vec3(.022, .021, .021), stone * (.75 + .4 * fine), st * mix(.45, .9, worn)); s.c *= .75 + .5 * mid;
  s.mask = big; s.rough = mix(.80, .92, st) - .1 * (1. - worn) + .06 * fine; s.h = .35 + .30 * st * (.6 + .4 * a.z) + .06 * fine + .10 * mid; return s; }`;

/**
 * 漆面和铁件通用的“脏旧”贴图，四个通道各管一样：
 *   a: 大块斑驳、细颗粒、划痕、磕碰点      b: 法线（轧钢板的细麻面）、流痕、泥点
 */
const GRUNGE = /* glsl */ `
#define RELIEF 90.
float scr(vec2 u, float m, float s){ float r = 0.; for (int k = 0; k < 4; k++) { float a = float(k) * .8 + s; vec2 d = k < 2 ? vec2(1., float(k) * 2. - 1.) : vec2(float(k) - 2., 3.); // 斜率取整数，边上才接得住
    vec2 q = vec2(dot(u, d), dot(u, vec2(-d.y, d.x))); float c = vn(vec2(q.x * .12, q.y), m, a); float l = vn(q, 6., a + 5.); r = max(r, smoothstep(.80, .90, c) * smoothstep(.45, .7, l)); } return r; }
S surf(vec2 u){ S s; float big = fb(u, 4., 1.), mid = fb(u, 11., 2.), fine = vn(u, 300., 3.) * .5 + vn(u, 160., 4.) * .5;
  vec3 v = vo(u + .02 * mid, 26., 5.), w = vo(u + .01 * mid, 60., 8.);
  float chip = max(smoothstep(.34, .22, v.x + .25 * (mid - .5)) * step(.80, v.z), smoothstep(.36, .22, w.x) * step(.86, w.z));
  s.c = vec3(smoothstep(.28, .72, big), fine, scr(u, 90., 11.)); s.c *= s.c; s.mask = chip;
  float run = fb(vec2(u.x, u.y * .125), 24., 6.) * .6 + fb(vec2(u.x, u.y * .25), 60., 9.) * .4;
  s.rough = smoothstep(.36, .70, run); vec3 m = vo(u + .015 * mid, 40., 15.), n = vo(u, 100., 25.);
  s.h = .5 + .16 * (mid - .5) + .05 * (fine - .5); s.h += 0. * (m.x + n.x); return s; }`;

/** 泥点子和干裂的泥：颜色、厚度 */
const MUD = /* glsl */ `
#define RELIEF 30.
S surf(vec2 u){ S s; float big = fb(u, 3., 1.), mid = fb(u, 12., 2.), fine = vn(u, 260., 3.); vec3 v = vo(u + .03 * mid, 22., 4.), w = vo(u + .015 * mid, 70., 6.), k = vo(u + .02 * vec2(mid, big), 16., 8.);
  // 泥点大小不一、边缘不圆，还要成片地聚着
  float clump = smoothstep(.38, .62, fb(u, 5., 31.)), jag = .30 * (vn(u, 120., 12.) - .5) + .22 * (vn(u, 60., 13.) - .5); vec3 y = vo(u + .01 * mid, 130., 19.);
  float ra = .06 + .42 * v.z * v.z * v.z, rb = .05 + .44 * w.z * w.z, rc = .05 + .4 * y.z * y.z;
  float splat = max(max(smoothstep(ra, ra * .6, v.x + jag) * step(.3, v.z), smoothstep(rb, rb * .6, w.x + jag) * step(.55, w.z) * .85), smoothstep(rc, rc * .6, y.x + jag) * step(.7, y.z) * .7) * (.35 + .65 * clump);
  float crack = smoothstep(.0, .09, k.y - k.x);
  s.c = mix(vec3(.205, .155, .105), vec3(.30, .245, .18), big) * (.7 + .5 * mid) * (.85 + .3 * fine) * mix(.55, 1., crack);
  s.mask = clamp(splat * .62 + .62 * mid * (.6 + .5 * clump), 0., 1.); s.rough = .93; s.h = .3 + .25 * splat + .2 * mid + .12 * crack + .05 * fine; return s; }`;

/** 清水红砖墙：一张 2 米见方，横 8 块、竖 30 皮，错缝 */
const BRICK = /* glsl */ `
#define RELIEF 46.
S surf(vec2 u){ S s; float row = floor(u.y * 30.); vec2 c = vec2(u.x * 8. + .5 * mod(row, 2.), u.y * 30.), id = floor(c), f = fract(c) - .5; id.x = mod(id.x, 8.);
  vec2 r0 = h2(id + 3.), r1 = h2(id + 51.); float fine = vn(u, 420., 7.), mid = fb(u, 40., 5.), big = fb(u, 6., 2.);
  vec2 q = f * vec2(.25, .066667) + (r0 - .5) * vec2(.005, .003); q.y += q.x * (r1.y - .5) * .02;
  vec2 e = abs(q) - vec2(.119, .0277) + .005; float d = length(max(e, 0.)) + min(max(e.x, e.y), 0.) - .005;
  d += (vn(u, 90., 3.) - .5) * .0045 + (mid - .5) * .005 + smoothstep(.60, .85, vn(u, 44., 9.)) * .010 * step(.45, r1.y);
  float k = smoothstep(.0012, -.0016, d); vec3 v = vo(u, 170., 21.); float pit = smoothstep(.34, .16, v.x) * step(.72, v.z);
  vec3 clay = mix(vec3(.215, .070, .042), vec3(.335, .150, .088), r0.x) * (.60 + .55 * mid + .16 * big) * (.84 + .32 * fine); clay = mix(clay, vec3(.105, .066, .055), step(.86, r1.x) * .8); clay = mix(clay, vec3(.36, .235, .165), step(.93, r0.y) * .5);
  clay *= 1. - .45 * pit; float smear = smoothstep(.58, .80, fb(u, 18., 14.)) * .55; vec3 lime = vec3(.275, .255, .225) * (.55 + .6 * mid) * (.8 + .4 * fine);
  s.c = mix(lime, mix(clay, lime, smear), k); s.mask = smoothstep(.50, .78, fb(u, 7., 30.)); s.rough = mix(.96, .84 + .1 * fine, k);
  s.h = mix(.26 + .12 * mid + .06 * fine, .62 + .14 * (r1.x - .5) + .10 * (mid - .5) + .05 * (fine - .5) - .12 * pit + .04 * smear, k); return s; }`;

export interface Surface {
  a: THREE.Texture;
  b: THREE.Texture;
}
export type SurfaceName = 'concrete' | 'asphalt' | 'grunge' | 'mud' | 'brick';
const SRC: Record<SurfaceName, string> = { concrete: CONCRETE, asphalt: ASPHALT, grunge: GRUNGE, mud: MUD, brick: BRICK };

const done = new Map<SurfaceName, Surface>();
let gl: THREE.WebGLRenderer | null = null;
let size = 1024;
/** 开机时先告诉它用哪个渲染器、贴图多大 */
export function setupBake(renderer: THREE.WebGLRenderer, resolution: number) {
  gl = renderer;
  size = resolution;
}

export function surface(name: SurfaceName): Surface {
  const old = done.get(name);
  if (old) return old;
  const r = gl!;
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const mat = new THREE.ShaderMaterial({
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
    fragmentShader: LIB + SRC[name] + MAIN,
    uniforms: { uMode: { value: 0 }, uTexel: { value: 1 / size } },
    depthTest: false,
    depthWrite: false,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  quad.frustumCulled = false;
  const was = r.getRenderTarget();
  const [a, b] = [0, 1].map((mode) => {
    const t = new THREE.WebGLRenderTarget(size, size, {
      depthBuffer: false,
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.RepeatWrapping,
      wrapT: THREE.RepeatWrapping,
      anisotropy: Math.min(8, r.capabilities.getMaxAnisotropy()),
    });
    mat.uniforms.uMode.value = mode;
    r.setRenderTarget(t);
    r.render(quad, cam);
    return t.texture;
  });
  r.setRenderTarget(was);
  mat.dispose();
  quad.geometry.dispose();
  const s = { a, b };
  done.set(name, s);
  return s;
}

/** 着色器里按物体坐标贴图：挑法线最朝向的那个面投影，返回贴图坐标和这个面的两条边 */
export const PROJECT = /* glsl */ `
void bkFace(vec3 p, vec3 n, out vec2 uv, out vec3 t, out vec3 b) { vec3 a = abs(n);
  if (a.y > a.x && a.y > a.z) { uv = p.xz; t = vec3(1., 0., 0.); b = vec3(0., 0., 1.); }
  else if (a.x > a.z) { uv = vec2(p.z, p.y); t = vec3(0., 0., 1.); b = vec3(0., 1., 0.); }
  else { uv = vec2(p.x, p.y); t = vec3(1., 0., 0.); b = vec3(0., 1., 0.); } }
`;
