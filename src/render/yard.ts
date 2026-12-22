/** 第二场的布景：夜里的窄院子。三面砖墙，一盏旧路灯，院口通着一条街。 */
import * as THREE from 'three';
import { YARD } from '../story';
import { brickMaterial } from './brick';
import { at, box, merge, rodY, bar, rodZ } from './shapes';
import type { GroundUniforms } from './stage';
import { HEADLAMP } from './tankView';

const NOISE = /* glsl */ `
float h21(vec2 p){ vec3 a=fract(vec3(p.xyx)*.1031); a+=dot(a,a.yzx+33.33); return fract((a.x+a.y)*a.z); }
float n2(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x),f.y); }
float f2(vec2 p){ return .5*n2(p)+.25*n2(p*2.03+3.1)+.125*n2(p*4.1+7.7)+.0625*n2(p*8.3+1.3); }
`;
const HAZE = new THREE.Color(0.012, 0.014, 0.019);

/** 会照亮灰尘的灯，交给粒子着色器用 */
export interface DustLight {
  pos: THREE.Vector3;
  dir: THREE.Vector3;
  color: THREE.Color;
}

export class Yard {
  readonly scene = new THREE.Scene();
  readonly exposure = 1.3;
  readonly ground: GroundUniforms = {
    uTank: { value: new THREE.Vector4(0, 0, 1, 0) },
    uCars: { value: [0, 1, 2].map(() => new THREE.Vector4(0, 0, 0, -1)) },
  };
  /** 坦克大灯，挂在坦克上 */
  readonly rig = new THREE.Group();
  private heads: THREE.SpotLight[] = [];
  private beams: THREE.Mesh[] = [];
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
        fragmentShader: `varying vec3 d; ${NOISE}
void main(){ vec3 v = normalize(d); float h = max(v.y, 0.); vec2 q = v.xz / (h + .16);
  float k = f2(q * 1.1 + f2(q * 2.3) * .6);
  // 远处城市把云底映成一点暗橙
  vec3 c = mix(vec3(.030, .024, .020), vec3(.007, .010, .018), smoothstep(.0, .5, h));
  c += vec3(.020, .017, .016) * smoothstep(.42, .75, k) * smoothstep(1., .1, h);
  gl_FragColor = vec4(c, 1.);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
      }),
    );
    sky.renderOrder = -10;
    scene.add(sky);
    const env = new THREE.Scene();
    env.add(new THREE.Mesh(sky.geometry, sky.material));
    const pm = new THREE.PMREMGenerator(renderer);
    scene.environment = pm.fromScene(env, 0.02, 0.1, 1000).texture;
    pm.dispose();
    scene.environmentIntensity = 1.5;
    scene.add(new THREE.HemisphereLight(0x5a6c8c, 0x1a1512, 0.2));

    // 院子里的旧路灯，在车的侧后方，把车和地面照出个轮廓
    this.lamp = new THREE.SpotLight(0xffb46a, 30, 16, 0.95, 0.75, 1.7);
    this.lamp.position.set(-1.6, 3.7, YARD.right - 0.75);
    this.lamp.target.position.set(-3.6, 0, 0.2);
    if (!lite) this.cast(this.lamp, shadow / 2, 12);
    scene.add(this.lamp, this.lamp.target);
    this.bulb = new THREE.MeshStandardMaterial({ color: 0x302010, emissive: 0xffb060, emissiveIntensity: 9 });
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
    // 街上远处的光，只够看出院口
    const street = new THREE.PointLight(0x7f9ccc, 26, 26, 1.5);
    street.position.set(-22, 4.6, 13);
    scene.add(street);

    // 坦克大灯
    for (const s of [-1, 1]) {
      const l = new THREE.SpotLight(0xffe0ae, 0, 60, 0.36, 0.55, 1.25);
      l.position.set(HEADLAMP.x + 0.1, HEADLAMP.y, s * HEADLAMP.z);
      l.target.position.set(HEADLAMP.x + 10, 0.55, s * HEADLAMP.z);
      this.cast(l, shadow / 2, 30, 0.35);
      const beam = new THREE.Mesh(new THREE.ConeGeometry(3.0, 9, 40, 1, true).translate(0, -4.5, 0).rotateZ(Math.PI / 2), beamMaterial(0xffe0ae));
      beam.position.copy(l.position);
      beam.rotation.z = -0.07;
      beam.renderOrder = 4;
      const flare = sprite(0xffe6c0);
      flare.position.copy(l.position).x += 0.06;
      flare.renderOrder = 6;
      this.heads.push(l);
      this.beams.push(beam);
      this.flares.push(flare);
      this.rig.add(l, l.target, beam, flare);
    }
    for (let i = 0; i < 2; i++) {
      const l = new THREE.SpotLight(0xfff0d2, 0, 34, 0.42, 0.7, 1.35);
      this.carHeads.push(l);
      scene.add(l, l.target);
    }
    this.led.scale.setScalar(0.05);
    scene.add(this.blinker, this.dome, this.led, this.spark);

    this.addGround();
    this.addWalls(dark);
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
    this.lamp.intensity = 30 * f;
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
      d.color.set(0xffe0ae).multiplyScalar(power * 5);
      // 正对着灯看才刺眼
      const to = c.clone().sub(p);
      const dist = to.length();
      const face = Math.max(0, to.normalize().dot(d.dir));
      const s = power * (0.35 + 5.2 * face ** 8) * Math.min(1, 0.25 + dist / 10);
      this.flares[i].scale.setScalar(Math.max(0.001, s));
      this.flares[i].material.opacity = Math.min(1, 0.35 + face ** 6);
      const u = (this.beams[i].material as THREE.ShaderMaterial).uniforms;
      u.uK.value = power * 0.04 * (1 - 0.75 * face ** 24);
      u.uT.value = time;
    });
    const d = this.dust[2];
    // 墙塌以后，灰尘主要是被墙后的光照亮的
    const by = open > 0.3 ? this.back : this.lamp;
    d.pos.copy(by.position);
    d.dir.copy(by.target.position).sub(d.pos).normalize();
    if (by === this.back) d.color.set(0xa9c4ff).multiplyScalar(11 * open);
    else d.color.set(0xffa552).multiplyScalar(1.1 * f);
  }

  private addGround() {
    const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 });
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, this.ground);
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vW;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = (modelMatrix * vec4(position,1.)).xz;');
      s.fragmentShader = s.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
varying vec2 vW; uniform vec4 uTank; uniform vec4 uCars[3]; ${NOISE}
float boxAO(vec2 p, vec2 h, float s){ vec2 d = abs(p) - h; float o = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0); return 1.0 - smoothstep(-s * 0.7, s, o); }
float gWet, gH;
float hgt(vec2 p){ return n2(p * 24.) * .5 + n2(p * 61.) * .5; }`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
{
  vec2 p = vW; float px = fwidth(p.x) + fwidth(p.y);
  float big = f2(p * .42), mid = f2(p * 2.3 + 4.), fine = mix(n2(p * 70.), .5, smoothstep(.01, .06, px));
  vec3 c = vec3(.075, .072, .068) * (.65 + .55 * big + .3 * mid) * (.8 + .4 * fine);
  // 补过的沥青和裂缝
  vec2 g = p * .27 + .35 * vec2(n2(p * .7), n2(p * .7 + 9.)); float cr = abs(n2(g * 3.1) - .5);
  c *= 1. - .55 * (1. - smoothstep(.0, .012 + px * .4, cr));
  c = mix(c, vec3(.045, .040, .034), smoothstep(.55, .75, f2(p * .9 + 31.)) * .6);
  gWet = smoothstep(.50, .545, f2(p * .33 + 11.) + .10 * (mid - .5));
  float damp = smoothstep(.40, .56, f2(p * .33 + 11.) + .12 * (mid - .5));
  c *= mix(1., .48, damp);
  gH = fine;
  diffuseColor.rgb = c;
}`,
        )
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(.82 - .12 * gH, .045, gWet);')
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
{ float e = .012; float a0 = hgt(vW); vec3 dN = vec3(hgt(vW + vec2(e, 0.)) - a0, 0., hgt(vW + vec2(0., e)) - a0) / e * .012 * (1. - gWet) * smoothstep(14., 3., length(vViewPosition));
  normal = normalize(normal - (viewMatrix * vec4(dN, 0.)).xyz); }`,
        )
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

    // 墙外楼房的黑影，零星几扇亮着的窗
    const black = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.006, 0.007, 0.009), fog: false });
    const lit = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.30, 0.20, 0.09), fog: false });
    const b: THREE.BufferGeometry[] = [],
      win: THREE.BufferGeometry[] = [];
    let seed = 5;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 30; i++) {
      const a = (i / 30) * Math.PI * 2 + rnd() * 0.1,
        r = 62 + rnd() * 24,
        h = 11 + rnd() * 17,
        w0 = 11 + rnd() * 9;
      const x = Math.cos(a) * r,
        z = Math.sin(a) * r;
      b.push(at(new THREE.BoxGeometry(w0, h, w0), x, h / 2, z, 0, -a, 0));
      for (let k = 0; k < 7; k++)
        if (rnd() < 0.2) win.push(at(new THREE.PlaneGeometry(0.9, 1.1), Math.cos(a) * (r - w0 / 2 - 0.1) - Math.sin(a) * (k - 3) * 1.6, h * (0.35 + rnd() * 0.5), Math.sin(a) * (r - w0 / 2 - 0.1) + Math.cos(a) * (k - 3) * 1.6, 0, -a - Math.PI / 2, 0));
    }
    this.scene.add(new THREE.Mesh(merge(b), black), new THREE.Mesh(merge(win), lit));
  }
}

const sprite = (color: number) => new THREE.Sprite(new THREE.SpriteMaterial({ map: glow(), color, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false }));

function beamMaterial(color: number) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: { uC: { value: new THREE.Color(color) }, uK: { value: 0 }, uT: { value: 0 } },
    vertexShader: `varying vec3 vP, vN, vV; varying float vL;
void main(){ vL = position.x / 9.0; vec4 w = modelMatrix * vec4(position, 1.); vP = w.xyz; vN = normalize(mat3(modelMatrix) * normal); vV = normalize(cameraPosition - w.xyz); gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: `uniform vec3 uC; uniform float uK, uT; varying vec3 vP, vN, vV; varying float vL; ${NOISE}
void main(){ float e = pow(abs(dot(normalize(vN), normalize(vV))), 3.2); float n = .55 + .9 * f2(vP.xz * 1.1 + vec2(uT * .16, vP.y * 1.7 - uT * .05));
  float a = uK * e * n * pow(1. - clamp(vL, 0., 1.), 1.6) * smoothstep(0., .02, vL) / (.12 + vL * 1.6);
  gl_FragColor = vec4(uC * a, 1.);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  });
}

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
