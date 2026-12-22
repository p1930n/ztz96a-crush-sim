/** 第二场的布景：夜里的窄院子。三面砖墙，一盏旧路灯，院口通着一条街。 */
import * as THREE from 'three';
import nightUrl from '../assets/night.exr?inline';
import { YARD } from '../story';
import { surface } from './bake';
import { brickMaterial } from './brick';
import { PANORAMA, panorama } from './hdri';
import { REFLECT, type Look } from './post';
import { at, box, merge, rodY, bar, rodZ } from './shapes';
import type { GroundUniforms } from './stage';
import { HEADLAMP } from './tankView';
import { plant } from './trees';

const NOISE = /* glsl */ `
float h21(vec2 p){ vec3 a=fract(vec3(p.xyx)*.1031); a+=dot(a,a.yzx+33.33); return fract((a.x+a.y)*a.z); }
float n2(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x),f.y); }
float f2(vec2 p){ return .5*n2(p)+.25*n2(p*2.03+3.1)+.125*n2(p*4.1+7.7)+.0625*n2(p*8.3+1.3); }
`;
const HAZE = new THREE.Color(0.017, 0.019, 0.024);

/** 会照亮灰尘的灯，交给粒子着色器用 */
export interface DustLight {
  pos: THREE.Vector3;
  dir: THREE.Vector3;
  color: THREE.Color;
}

export class Yard {
  readonly scene = new THREE.Scene();
  readonly look: Look = { exposure: 1.55, bloom: 0.06, dust: 0.015, contrast: 1.12, saturation: 1.08, gain: 1.1, grain: 0.018, vignette: 0.32, tint: [0.95, 1, 1.1], reflect: true, mud: 0.6 };
  /** 会在空气里照出光束的灯，带影子的在前 */
  readonly beams: THREE.SpotLight[] = [];
  readonly ground: GroundUniforms = {
    uTank: { value: new THREE.Vector4(0, 0, 1, 0) },
    uCars: { value: [0, 1, 2].map(() => new THREE.Vector4(0, 0, 0, -1)) },
  };
  /** 坦克大灯，挂在坦克上 */
  readonly rig = new THREE.Group();
  private heads: THREE.SpotLight[] = [];
  private flares: THREE.Sprite[] = [];
  /** 防盗指示灯：车里唯一亮着的东西 */
  readonly led = sprite(0xff1408);
  /** 轿车的灯：两只大灯和双闪 */
  readonly carHeads: THREE.SpotLight[] = [];
  readonly blinker = new THREE.PointLight(0xff8a1e, 0, 9, 1.6);
  /** 车内顶灯：警报一响就亮，跟着电压暗下去 */
  readonly dome = new THREE.PointLight(0xffdcae, 0, 4, 1);
  /** 火星照亮的那一小片 */
  readonly spark = new THREE.PointLight(0xffa04a, 0, 5, 1.4);
  private lamp: THREE.SpotLight;
  private bulb: THREE.MeshStandardMaterial;
  private back: THREE.SpotLight;
  readonly dust: DustLight[] = [0, 1, 2].map(() => ({ pos: new THREE.Vector3(), dir: new THREE.Vector3(1, 0, 0), color: new THREE.Color(0) }));

  constructor(renderer: THREE.WebGLRenderer, shadow: number, lite: boolean) {
    const { scene } = this;
    scene.fog = new THREE.FogExp2(HAZE, 0.016);
    const sky = new THREE.Mesh(
      new THREE.SphereGeometry(400, 32, 16),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
        vertexShader: 'varying vec3 d; void main(){ d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }',
        uniforms: { tSky: { value: panorama(nightUrl, 1.5) } },
        fragmentShader: `varying vec3 d; uniform sampler2D tSky; ${NOISE} ${PANORAMA}
void main(){ vec3 v = normalize(d); float h = max(v.y, 0.); vec2 q = v.xz / (h + .16);
  // 实拍的黄昏后天空压暗当底，上面几层被城市灯光映亮的云
  vec3 c = pano(tSky, normalize(vec3(v.x, max(v.y, .16), v.z)), .1) * vec3(.20, .21, .25);
  float k = f2(q * 1.1 + f2(q * 2.3) * .6), m = smoothstep(.36, .72, k) * smoothstep(1., .1, h);
  c = mix(c, vec3(.050, .044, .041) * (.45 + .9 * k), m * .7);
  c += vec3(.055, .038, .024) * exp(-h * 7.) * (.6 + .5 * k);
  gl_FragColor = vec4(c, 1.);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
      }),
    );
    sky.renderOrder = -10;
    scene.add(sky);

    // 院子里的旧路灯，在车的侧后方，把车和地面照出个轮廓
    this.lamp = new THREE.SpotLight(0xffd6ab, 46, 18, 1.05, 0.8, 1.7);
    this.lamp.position.set(-1.6, 3.7, YARD.right - 0.75);
    this.lamp.target.position.set(-3.6, 0, 0.2);
    if (!lite) this.cast(this.lamp, shadow / 2, 12);
    scene.add(this.lamp, this.lamp.target);
    this.bulb = new THREE.MeshStandardMaterial({ color: 0x302010, emissive: 0xffc078, emissiveIntensity: 9 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x17191a, roughness: 0.6, metalness: 0.6 });
    const lx = this.lamp.position.x,
      lz = this.lamp.position.z;
    const post = new THREE.Mesh(
      merge([bar([lx, 3.0, YARD.right], [lx, 3.86, lz + 0.1], 0.02), at(rodY(0.05, 0.2, 0.16, 20), lx, 3.84, lz), at(box(0.12, 0.2, 0.04), lx, 3.0, YARD.right - 0.02)]),
      dark,
    );
    const glass = new THREE.Mesh(at(rodY(0.075, 0.06, 0.05, 16), lx, 3.75, lz), this.bulb);
    scene.add(post, glass);

    // 墙后空地上的冷光灯：墙一倒，光就从豁口里透进来
    this.back = new THREE.SpotLight(0xa9c4ff, 0, 40, 0.5, 0.5, 1.1);
    this.back.position.set(17, 6.2, -3.4);
    this.back.target.position.set(0, 0, -0.4);
    if (!lite) this.cast(this.back, shadow / 2, 30);
    scene.add(this.back, this.back.target);
    // 夜空的冷光从上面罩下来，朝上的面才看得出轮廓
    scene.add(new THREE.HemisphereLight(0x8fa6cc, 0x2a2420, 0.55));
    // 街上远处的光，只够看出院口
    const street = new THREE.PointLight(0x7f9ccc, 26, 26, 1.5);
    street.position.set(-22, 4.6, 13);
    scene.add(street);

    // 坦克大灯
    for (const s of [-1, 1]) {
      const l = new THREE.SpotLight(0xfff0dc, 0, 60, 0.36, 0.7, 1.25);
      l.position.set(HEADLAMP.x + 0.1, HEADLAMP.y, s * HEADLAMP.z);
      l.target.position.set(HEADLAMP.x + 10, 0.55, s * HEADLAMP.z);
      this.cast(l, shadow / 2, 30, 0.35);
      const flare = sprite(0xffe6c0);
      flare.position.copy(l.position).x += 0.06;
      flare.renderOrder = 6;
      this.heads.push(l);
      this.flares.push(flare);
      this.rig.add(l, l.target, flare);
    }
    for (let i = 0; i < 2; i++) {
      const l = new THREE.SpotLight(0xfff0d2, 0, 34, 0.42, 0.7, 1.35);
      this.carHeads.push(l);
      scene.add(l, l.target);
    }
    this.beams.push(...this.heads, this.back, this.lamp, ...this.carHeads);
    this.led.scale.setScalar(0.05);
    scene.add(this.blinker, this.dome, this.led, this.spark);

    this.addGround();
    this.addWalls(dark);
    this.addBlocks();
    this.addLitter(lite);
    const rnd = random(11);
    plant(scene, [[7.6, -0.1, -5.4, 0.78], [-5.2, -0.1, -10.6, 0.95], [9.5, -0.1, 7.8, 0.9]], lite ? 2 : 3, lite ? 90 : 230, rnd);

    // 环境光就从院子当中往四周拍一圈：被路灯照亮的砖墙、地面、天空都算在里面
    const pm = new THREE.PMREMGenerator(renderer);
    const shadows = renderer.shadowMap.enabled;
    renderer.shadowMap.enabled = false;
    scene.environment = pm.fromScene(scene, 0, 0.1, 1000, { size: 256, position: new THREE.Vector3(-3.4, 1.3, -1.6) }).texture;
    renderer.shadowMap.enabled = shadows;
    pm.dispose();
    scene.environmentIntensity = 2.6;
  }

  private cast(l: THREE.SpotLight, size: number, far: number, near = 0.2) {
    l.castShadow = true;
    l.shadow.mapSize.set(size, size);
    l.shadow.camera.near = near;
    l.shadow.camera.far = far;
    l.shadow.bias = -0.002;
    l.shadow.normalBias = 0.05;
    l.shadow.radius = 2.5;
  }

  follow() {}

  /**
   * @param power 坦克大灯亮度 0..1
   * @param open 墙后的光有多亮 0..1
   */
  update(cam: THREE.Camera, time: number, power: number, open: number) {
    // 旧灯泡接触不良
    const f = Math.sin(time * 1.3) + Math.sin(time * 3.7 + 1) > 1.72 ? 0.35 + 0.5 * Math.random() : 1;
    this.lamp.intensity = 46 * f;
    this.bulb.emissiveIntensity = 9 * f;
    this.back.intensity = 62 * open;
    this.back.shadow.autoUpdate = open > 0;
    const p = new THREE.Vector3(),
      q = new THREE.Vector3(),
      c = cam.getWorldPosition(new THREE.Vector3());
    this.rig.updateWorldMatrix(true, true);
    const flick = power > 0 ? 1 - 0.04 * Math.random() : 0;
    this.heads.forEach((l, i) => {
      l.intensity = 165 * power * flick;
      l.getWorldPosition(p);
      l.target.getWorldPosition(q);
      const d = this.dust[i];
      d.pos.copy(p);
      d.dir.copy(q).sub(p).normalize();
      d.color.set(0xfff0dc).multiplyScalar(power * 5);
      // 正对着灯看才刺眼
      const to = c.clone().sub(p);
      const dist = to.length();
      const face = Math.max(0, to.normalize().dot(d.dir));
      const s = power * (0.35 + 5.2 * face ** 8) * Math.min(1, 0.25 + dist / 10);
      this.flares[i].scale.setScalar(Math.max(0.001, s));
      this.flares[i].material.opacity = Math.min(1, 0.35 + face ** 6);
    });
    const d = this.dust[2];
    // 墙塌以后，灰尘主要是被墙后的光照亮的
    const by = open > 0.3 ? this.back : this.lamp;
    d.pos.copy(by.position);
    d.dir.copy(by.target.position).sub(d.pos).normalize();
    if (by === this.back) d.color.set(0xa9c4ff).multiplyScalar(11 * open);
    else d.color.set(0xffd6ab).multiplyScalar(1.1 * f);
  }

  private addGround() {
    const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 });
    const as = surface('asphalt'),
      mu = surface('mud'),
      co = surface('concrete');
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, this.ground, { tAa: { value: as.a }, tAb: { value: as.b }, tMa: { value: mu.a }, tMb: { value: mu.b }, tCa: { value: co.a }, tCb: { value: co.b } });
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vW;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = (modelMatrix * vec4(position,1.)).xz;');
      s.fragmentShader = s.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
varying vec2 vW; uniform vec4 uTank; uniform vec4 uCars[3]; uniform sampler2D tAa, tAb, tMa, tMb, tCa, tCb; ${NOISE}
float boxAO(vec2 p, vec2 h, float s){ vec2 d = abs(p) - h; float o = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0); return 1.0 - smoothstep(-s * 0.7, s, o); }
vec2 gN; float gR; ${REFLECT}`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
{
  vec2 p = vW; float px = fwidth(p.x) + fwidth(p.y);
  float big = f2(p * .42), mid = f2(p * 2.3 + 4.), low = f2(p * .33 + 11.);
  // 两张不同角度、不同大小的沥青叠着用，看不出重复
  vec2 q = mat2(.8, .6, -.6, .8) * p; vec4 a = texture2D(tAa, p / 1.6), a2 = texture2D(tAa, q / 2.35), b = texture2D(tAb, p / 1.6), b2 = texture2D(tAb, q / 2.35);
  float w = smoothstep(.42, .58, f2(p * 1.1 + 3.)); vec3 c = mix(a.rgb * a.rgb, a2.rgb * a2.rgb, w) * (.75 + .75 * big); vec2 nn = mix(b.xy, b2.xy, w) * 2. - 1.; float rough = mix(b.z, b2.z, w), hgt = mix(b.w, b2.w, w);
  // 后补的一块颜色更深更平；龟裂和长裂缝
  vec2 pd = abs(p - vec2(-6.3, -3.2)) - vec2(1.55, .95) + .10 * (n2(p * 3.) - .5); float patchy = smoothstep(.02, -.02, max(pd.x, pd.y)), seam = smoothstep(.05, .0, abs(max(pd.x, pd.y)));
  c = mix(c, c * .50 + .004, patchy); nn *= 1. - .5 * patchy; c *= 1. - .6 * seam;
  vec2 g = p * .27 + .35 * vec2(n2(p * .7), n2(p * .7 + 9.)); float cr = abs(n2(g * 3.1) - .5), crack = (1. - smoothstep(.0, .010 + px * .4, cr)) * (1. - patchy) * smoothstep(.35, .5, n2(p * .6 + 40.)); c *= 1. - .8 * crack; hgt -= .5 * crack;
  // 墙根一圈水泥散水
  float strip = min(min(p.y - (${YARD.left.toFixed(2)}), ${YARD.right.toFixed(2)} - p.y), ${YARD.wall.toFixed(2)} - p.x); float inside = step(${YARD.mouth.toFixed(1)}, p.x) * step(p.x, ${(YARD.wall + 0.3).toFixed(2)});
  float con = smoothstep(.012, -.012, strip - .52 + .05 * (n2(p * 5.) - .5)) * inside; vec4 ca = texture2D(tCa, p / 2.4), cb = texture2D(tCb, p / 2.4);
  c = mix(c, ca.rgb * ca.rgb * .62, con); nn = mix(nn, cb.xy * 2. - 1., con); rough = mix(rough, cb.z, con); hgt = mix(hgt, .8, con); c *= 1. - .55 * smoothstep(.03, .0, abs(strip - .53)) * inside;
  // 踩进来的干泥
  vec4 d = texture2D(tMa, p / 1.9), db = texture2D(tMb, p / 1.9); float dirt = smoothstep(.42, .90, f2(p * .9 + 31.) + .55 * (d.a - .4) + .25 * smoothstep(.9, .3, strip) * inside); c = mix(c, d.rgb * d.rgb * .55, dirt * .7); nn = mix(nn, db.xy * 2. - 1., dirt * .7); rough = mix(rough, .92, dirt);
  // 积水：低洼处先湿，再连成水面；石子尖露在水外
  float level = low + .10 * (mid - .5) - .10 * con; float damp = smoothstep(.36, .54, level), wet = smoothstep(.500, .535, level - .05 * (hgt - .4));
  c *= mix(1., .42, damp); rough = mix(rough, .42 - .10 * mid, damp * .85); nn *= mix(1., .55, damp);
  gR = mix(rough, .035, wet); gN = nn * (1. - wet) * smoothstep(24., 5., length(vViewPosition)); c = mix(c, c * .55 + vec3(.0012, .0011, .0009), wet);
  diffuseColor.rgb = c;
}`,
        )
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = gR;')
        .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal = normalize(normal + (viewMatrix * vec4(gN.x, 0., gN.y, 0.)).xyz * .8);')
        .replace('#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n{ vec4 rf = ppReflect(-vViewPosition, geometryNormal, material.roughness); radiance = mix(radiance, rf.rgb, rf.a); }')
        .replace(
          '#include <aomap_fragment>',
          `{
  vec2 d = vW - uTank.xy; vec2 q = vec2(d.x * uTank.z - d.y * uTank.w, d.x * uTank.w + d.y * uTank.z);
  float ao = 1.0 - 0.9 * boxAO(q, vec2(2.9, 1.6), 0.55);
  for (int i = 0; i < 3; i++) if (uCars[i].w > 0.0) { vec2 g = vW - uCars[i].xy; float cs = cos(uCars[i].z), sn = sin(uCars[i].z);
    ao = min(ao, 1.0 - uCars[i].w * boxAO(vec2(g.x * cs - g.y * sn, g.x * sn + g.y * cs), vec2(2.1, 0.8), 0.45)); }
  reflectedLight.indirectDiffuse *= ao; reflectedLight.indirectSpecular *= ao;
}`,
        );
    };
    const g = new THREE.Mesh(new THREE.PlaneGeometry(120, 120).rotateX(-Math.PI / 2), m);
    g.receiveShadow = true;
    this.scene.add(g);
  }

  private addWalls(dark: THREE.Material) {
    const { wall, left, right, mouth, street, height: H } = YARD;
    const t = 0.24;
    const walls: THREE.BufferGeometry[] = [],
      caps: THREE.BufferGeometry[] = [];
    // 沿 x 或 z 方向的一段墙：中心线两端和厚度
    const run = (x0: number, z0: number, x1: number, z1: number, h = H) => {
      const lx = Math.abs(x1 - x0) + (z0 === z1 ? 0 : t),
        lz = Math.abs(z1 - z0) + (x0 === x1 ? 0 : t);
      walls.push(at(new THREE.BoxGeometry(lx, h, lz), (x0 + x1) / 2, h / 2, (z0 + z1) / 2));
      caps.push(at(box(lx + 0.08, 0.07, lz + 0.08, 0.01), (x0 + x1) / 2, h + 0.03, (z0 + z1) / 2));
    };
    const L = left - t / 2,
      Rr = right + t / 2,
      W = wall + t / 2;
    run(mouth, L, wall, L, H + 0.6);
    run(mouth, Rr, wall, Rr, H + 0.6);
    // 尽头那堵墙，中间会倒的部分由物理算，这里只砌两边
    run(W, left, W, -4.02);
    run(W, 3.02, W, right);
    for (const z of [-4.2, 3.2]) {
      walls.push(at(new THREE.BoxGeometry(0.42, H + 0.12, 0.4), W, (H + 0.12) / 2, z));
      caps.push(at(box(0.52, 0.08, 0.5, 0.01), W, H + 0.16, z));
    }
    // 院口两侧沿街的墙，和街对面
    run(mouth, left, mouth, -40, H + 0.6);
    run(mouth, right, mouth, 40, H + 0.6);
    run(street, -40, street, 40, 4.2);
    const w = new THREE.Mesh(merge(walls), brickMaterial(false));
    const c = new THREE.Mesh(merge(caps), new THREE.MeshStandardMaterial({ color: 0x4a4843, roughness: 0.95 }));
    w.castShadow = w.receiveShadow = c.castShadow = c.receiveShadow = true;
    this.scene.add(w, c);

    // 落水管、电表箱、墙根的杂物
    const junk = [
      at(rodY(0.045, 0.045, 2.9, 12), -7.4, 1.5, right - 0.06),
      at(box(0.42, 0.6, 0.18), -5.4, 1.5, right - 0.1),
      at(rodY(0.02, 0.02, 1.2, 8), -5.4, 2.4, right - 0.05),
      at(rodZ(0.04, 0.04, 0.12, 10), -7.4, 2.6, right - 0.06),
    ];
    const rust = new THREE.MeshStandardMaterial({ color: 0x3a2a20, roughness: 0.8, metalness: 0.4 });
    const bins = new THREE.Mesh(
      merge([
        at(rodY(0.29, 0.29, 0.88, 28), -8.6, 0.44, left + 0.42),
        at(rodY(0.3, 0.3, 0.03, 28), -8.6, 0.3, left + 0.42),
        at(rodY(0.3, 0.3, 0.03, 28), -8.6, 0.6, left + 0.42),
        at(rodY(0.29, 0.29, 0.88, 28), -9.35, 0.44, left + 0.5),
        at(rodY(0.3, 0.3, 0.03, 28), -9.35, 0.6, left + 0.5),
      ]),
      rust,
    );
    const j = new THREE.Mesh(merge(junk), dark);
    bins.castShadow = bins.receiveShadow = j.castShadow = j.receiveShadow = true;
    this.scene.add(j, bins);
  }

  /** 墙外的居民楼：六七层的老楼，一格格窗户，零星亮着几盏灯 */
  private addBlocks() {
    const rnd = random(5);
    const P: number[] = [],
      F: number[] = [];
    const face = (a: [number, number], b: [number, number], h: number, id: number) => {
      const w = Math.hypot(b[0] - a[0], b[1] - a[1]);
      for (const [s, t] of [[0, 0], [1, 0], [1, 1], [0, 0], [1, 1], [0, 1]]) {
        P.push(a[0] + (b[0] - a[0]) * s, t * h, a[1] + (b[1] - a[1]) * s);
        F.push(s * w, t * h, id, h);
      }
    };
    for (let i = 0; i < 26; i++) {
      const a = (i / 26) * Math.PI * 2 + rnd() * 0.08,
        far = i % 2;
      const r = (far ? 74 : 46) + rnd() * 9,
        h = 2.9 * (far ? 7 + Math.floor(rnd() * 9) : 5 + Math.floor(rnd() * 2)) + 1.1,
        w = 3.3 * (3 + Math.floor(rnd() * 4)),
        d = 5.5,
        id = i + 1;
      // 楼大体朝着院子，各自歪一点
      const yaw = -a + (rnd() - 0.5) * 0.5,
        c = Math.cos(yaw),
        s = Math.sin(yaw);
      const at2 = (u: number, v: number): [number, number] => [Math.cos(a) * r + u * c + v * s, Math.sin(a) * r - u * s + v * c];
      const q = [at2(-d, -w), at2(-d, w), at2(d, w), at2(d, -w)];
      for (let k = 0; k < 4; k++) face(q[k], q[(k + 1) % 4], h, id + k * 0.13);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    g.setAttribute('aF', new THREE.Float32BufferAttribute(F, 4));
    const m = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      uniforms: { uHaze: { value: HAZE } },
      vertexShader: 'attribute vec4 aF; flat varying vec4 vI; varying vec4 vF; varying float vD; void main(){ vF = vI = aF; vec4 p = modelViewMatrix * vec4(position, 1.); vD = length(p.xyz); gl_Position = projectionMatrix * p; }',
      fragmentShader: `flat varying vec4 vI; varying vec4 vF; varying float vD; uniform vec3 uHaze; ${NOISE}
float bx(vec2 p, vec2 h, float s){ vec2 d = abs(p) - h; return smoothstep(s, -s, max(d.x, d.y)); }
void main(){
  vec2 q = vF.xy, cell = vec2(3.3, 2.9), c = q / cell, i = floor(c), f = (fract(c) - .5) * cell; float id = vI.z, s = fwidth(q.x) + fwidth(q.y), H = vI.w;
  float r = h21(i + id * 17.3), r2 = h21(i + id * 5.1 + 40.), r3 = h21(vec2(i.x, id) + 9.), body = step(q.y, H - 1.1);
  vec3 wall = mix(vec3(.30, .265, .225), vec3(.25, .185, .150), step(.5, fract(id * 3.7))) * (.62 + .6 * f2(q * vec2(.5, .25) + id)); wall *= 1. - .35 * smoothstep(.45, .7, f2(vec2(q.x * 1.7, q.y * .12) + id * 3.));
  // 天光从上面来，街灯从下面往上照
  vec3 light = vec3(.045, .050, .066) + vec3(.16, .105, .055) * exp(-q.y * .16) * (.4 + .9 * n2(vec2(q.x * .09 + id, 3.)));
  float slab = smoothstep(.10 + s, .10 - s, abs(f.y + cell.y * .5 - .06)), bal = step(.55, r3) * body; vec3 col = wall * light * (1. + .35 * slab);
  vec2 wp = f - vec2(0., .12), wh = mix(vec2(.80, .72), vec2(1.45, .82), bal); float win = bx(wp, wh, s) * body, fr = win - bx(wp, wh - .06, s) * body; float mull = smoothstep(.035 + s, .035 - s, abs(abs(wp.x) - wh.x * .34)) * win;
  col *= 1. - .5 * bx(wp - vec2(0., -wh.y - .16), vec2(wh.x, .16), .12) * body; // 窗台下的水渍
  vec3 glass = vec3(.010, .013, .019) * (.6 + r) + vec3(.02, .018, .016) * smoothstep(-.2, .7, wp.y) * r2;
  float on = step(.80, r) * (1. - .7 * step(.5, fract(id * 9.1)) * step(.9, r)); vec3 hue = r2 < .5 ? vec3(1., .70, .40) : r2 < .85 ? vec3(1., .88, .68) : vec3(.62, .80, 1.);
  float fold = .75 + .25 * sin(wp.x * 38. + r * 9.), cur = step(abs(wp.x) - wh.x * (.25 + .6 * fract(r * 37.)), 0.); float room = mix(.30 + .55 * smoothstep(-.8, .8, wp.y), 1.15 * fold, 1. - cur);
  glass = mix(glass, hue * room * (.28 + .5 * fract(r2 * 13.)), on);
  col = mix(col, glass, win); col = mix(col, vec3(.16, .16, .165) * light, clamp(fr + mull, 0., 1.) * .8);
  float ac = bx(f - vec2(1.22, -.85), vec2(.36, .26), s) * step(.52, fract(r * 71.)) * body * (1. - bal); col = mix(col, vec3(.30, .30, .29) * light * (.8 + .4 * smoothstep(-.3, .3, f.y + .85)), ac);
  col = mix(uHaze * vec3(1.25, 1.1, 1.), col, exp(-vD * .0085)); gl_FragColor = vec4(col, 1.);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
    });
    this.scene.add(new THREE.Mesh(g, m));
    // 横过院子上空的几根电线
    const wire: THREE.BufferGeometry[] = [];
    for (const [z0, z1, sag, y] of [[-15, 12, 0.9, 5.6], [-14.6, 12.4, 1.1, 5.4], [-15, 11, 0.7, 5.9]]) {
      const pts = Array.from({ length: 9 }, (_, k) => new THREE.Vector3(-1.5 + k * 0.9 + (y - 5.6) * 2, y - sag * (1 - ((k - 4) / 4) ** 2), z0 + ((z1 - z0) * k) / 8));
      wire.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 40, 0.012, 4).toNonIndexed());
    }
    this.scene.add(new THREE.Mesh(merge(wire), new THREE.MeshStandardMaterial({ color: 0x0a0a0b, roughness: 0.7 })));
  }

  /** 地上的零碎：落叶、碎砖渣、小石子，多半被风归拢到墙根 */
  private addLitter(lite: boolean) {
    const rnd = random(23),
      n = lite ? 160 : 420;
    const leafG = new THREE.BufferGeometry();
    leafG.setAttribute('position', new THREE.Float32BufferAttribute([-0.035, 0.004, 0, 0, 0.012, -0.018, 0, 0.002, 0, -0.035, 0.004, 0, 0, 0.002, 0, 0, 0.012, 0.018, 0, 0.012, -0.018, 0.04, 0.010, 0, 0, 0.002, 0, 0, 0.002, 0, 0.04, 0.010, 0, 0, 0.012, 0.018], 3));
    leafG.computeVertexNormals();
    const stoneG = new THREE.IcosahedronGeometry(0.014, 0);
    const m = new THREE.Matrix4(),
      q = new THREE.Quaternion(),
      col = new THREE.Color();
    const lay = (g: THREE.BufferGeometry, count: number, mat: THREE.Material, paint: () => void, size: () => THREE.Vector3) => {
      const o = new THREE.InstancedMesh(g, mat, count);
      for (let i = 0; i < count; i++) {
        const x = YARD.mouth + rnd() * (YARD.wall - YARD.mouth);
        const near = 0.06 + 1.5 * rnd() ** 3;
        const z = rnd() < 0.72 ? (rnd() < 0.5 ? YARD.left + near : YARD.right - near) : YARD.left + rnd() * (YARD.right - YARD.left);
        q.setFromEuler(new THREE.Euler((rnd() - 0.5) * 0.4, rnd() * 6.28, (rnd() - 0.5) * 0.4));
        o.setMatrixAt(i, m.compose(new THREE.Vector3(x, 0.004, z), q, size()));
        paint();
        o.setColorAt(i, col);
      }
      o.receiveShadow = true;
      this.scene.add(o);
    };
    lay(leafG, n, new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.7 }), () => col.setRGB(0.10 + rnd() * 0.12, 0.055 + rnd() * 0.07, 0.018 + rnd() * 0.02), () => new THREE.Vector3().setScalar(0.7 + rnd() * 0.8));
    lay(stoneG, n, new THREE.MeshStandardMaterial({ roughness: 0.95 }), () => (rnd() < 0.35 ? col.setRGB(0.22, 0.09, 0.055) : col.setScalar(0.08 + rnd() * 0.12)), () => new THREE.Vector3(0.6 + rnd(), 0.5 + rnd() * 0.6, 0.6 + rnd()).multiplyScalar(0.5 + rnd() * 0.9));
  }
}

const random = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const sprite = (color: number) => new THREE.Sprite(new THREE.SpriteMaterial({ map: glow(), color, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false }));

let glowTex: THREE.CanvasTexture | null = null;
function glow() {
  if (glowTex) return glowTex;
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  const r = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  for (const [o, a] of [[0, 1], [0.035, 1], [0.07, 0.5], [0.16, 0.2], [0.36, 0.07], [0.65, 0.02], [1, 0]]) r.addColorStop(o, `rgba(255,255,255,${a})`);
  g.fillStyle = r;
  g.fillRect(0, 0, 256, 256);
  glowTex = new THREE.CanvasTexture(c);
  glowTex.colorSpace = THREE.SRGBColorSpace;
  return glowTex;
}
