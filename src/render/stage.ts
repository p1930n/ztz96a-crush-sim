/** 试验场：天空、太阳、地面、远山和参照物。 */
import * as THREE from 'three';
import { at, box, merge, rodY } from './shapes';

export const SUN = new THREE.Vector3(-0.42, 0.62, 0.66).normalize();
const HAZE = new THREE.Color(0xb9c3c9);

const NOISE = /* glsl */ `
float h21(vec2 p){ vec3 a=fract(vec3(p.xyx)*.1031); a+=dot(a,a.yzx+33.33); return fract((a.x+a.y)*a.z); }
float n2(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x),f.y); }
float f2(vec2 p){ return .5*n2(p)+.25*n2(p*2.03+3.1)+.125*n2(p*4.1+7.7)+.0625*n2(p*8.3+1.3); }
`;

export interface GroundUniforms {
  uTank: { value: THREE.Vector4 }; // x, z, cos, sin
  uCars: { value: THREE.Vector4[] }; // x, z, yaw, height
}

export class Stage {
  readonly scene = new THREE.Scene();
  readonly sun: THREE.DirectionalLight;
  readonly ground: GroundUniforms = {
    uTank: { value: new THREE.Vector4(0, 0, 1, 0) },
    uCars: { value: [0, 1, 2].map(() => new THREE.Vector4(0, 0, 0, -1)) },
  };

  constructor(renderer: THREE.WebGLRenderer, shadowSize: number) {
    const { scene } = this;
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(700, 32, 16),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
        uniforms: { uSun: { value: SUN }, uHaze: { value: HAZE } },
        vertexShader: 'varying vec3 d; void main(){ d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }',
        fragmentShader: `uniform vec3 uSun, uHaze; varying vec3 d; ${NOISE}
void main(){ vec3 v = normalize(d); float h = max(v.y, 0.0);
  vec3 top = vec3(0.10, 0.23, 0.46), low = uHaze * 1.02;
  vec3 c = mix(low, top, pow(smoothstep(0.0, 0.75, h), 0.55));
  float s = max(dot(v, uSun), 0.0);
  c += vec3(1.0, 0.82, 0.58) * (0.16 * pow(s, 6.0) + 0.5 * pow(s, 90.0)) + vec3(6.0,5.4,4.4) * smoothstep(0.99955, 0.9998, s);
  if (v.y > 0.015) { vec2 q = v.xz / (v.y + 0.11) * 0.85; float k = f2(q * 1.4 + f2(q * 3.0) * 0.5);
    float m = smoothstep(0.42, 0.72, k) * smoothstep(0.015, 0.2, v.y);
    c = mix(c, vec3(0.93, 0.93, 0.92) * (0.82 + 0.25 * n2(q * 6.0)), m * 0.72); }
  gl_FragColor = vec4(c, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
      }),
    );
    dome.renderOrder = -10;
    scene.add(dome);

    // 环境光照：同一片天空 + 一块浅色地面，烘成预过滤环境图
    const envScene = new THREE.Scene();
    envScene.add(new THREE.Mesh(dome.geometry, dome.material));
    const floor = new THREE.Mesh(new THREE.CircleGeometry(600, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.24, 0.225, 0.2) }));
    floor.position.y = -8;
    envScene.add(floor);
    const pm = new THREE.PMREMGenerator(renderer);
    scene.environment = pm.fromScene(envScene, 0.01, 0.1, 1000).texture;
    pm.dispose();
    scene.environmentIntensity = 1.3;
    scene.fog = new THREE.Fog(HAZE, 60, 420);

    const sun = (this.sun = new THREE.DirectionalLight(0xfff0d8, 3.6));
    sun.castShadow = true;
    sun.shadow.mapSize.set(shadowSize, shadowSize);
    const c = sun.shadow.camera;
    c.left = -9;
    c.right = 9;
    c.top = 9;
    c.bottom = -9;
    c.near = 5;
    c.far = 50;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.018;
    sun.shadow.radius = 2.2;
    scene.add(sun, sun.target);
    scene.add(new THREE.HemisphereLight(0xbfd0de, 0x6d6355, 0.35));

    this.addGround();
    this.addHorizon();
    this.addProps();
  }

  follow(x: number, z: number) {
    // 对齐到阴影贴图的像素格，移动时阴影边缘不闪
    const s = 18 / this.sun.shadow.mapSize.x;
    const X = Math.round(x / s) * s,
      Z = Math.round(z / s) * s;
    this.sun.target.position.set(X, 0, Z);
    this.sun.position.set(X + SUN.x * 25, SUN.y * 25, Z + SUN.z * 25);
  }

  private addGround() {
    const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.94 });
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, this.ground);
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vW;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = (modelMatrix * vec4(position,1.)).xz;');
      s.fragmentShader = s.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
varying vec2 vW; uniform vec4 uTank; uniform vec4 uCars[3]; ${NOISE}
float boxAO(vec2 p, vec2 h, float s){ vec2 d = abs(p) - h; float o = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0); return 1.0 - smoothstep(-s * 0.7, s, o); }
float slab; float joint; float grit;`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
{
  vec2 p = vW;
  float pad = smoothstep(0.6, -0.6, abs(p.y) - 9.0 + (f2(p * 0.8) - 0.5) * 1.2);
  vec2 c = p / vec2(5.0, 4.5) + vec2(0.5, 0.5);
  vec2 id = floor(c), f = (fract(c) - 0.5) * vec2(5.0, 4.5);
  vec2 e = vec2(2.5, 2.25) - abs(f);
  float px = fwidth(p.x) + fwidth(p.y);
  joint = (1.0 - smoothstep(0.010, 0.016 + px, min(e.x, e.y))) * pad;
  float big = f2(p * 0.35 + h21(id) * 9.0), mid = f2(p * 2.4), fine = n2(p * 38.0) * 0.5 + n2(p * 90.0) * 0.5;
  fine = mix(fine, 0.5, smoothstep(0.02, 0.09, px));
  vec3 conc = vec3(0.37, 0.355, 0.33) * (0.80 + 0.12 * h21(id + 3.7) + 0.34 * big) * (0.90 + 0.2 * mid) * (0.90 + 0.2 * fine);
  float stain = smoothstep(0.55, 0.78, f2(p * 0.9 + 17.0));
  conc *= 1.0 - 0.22 * stain;
  vec3 dirt = vec3(0.30, 0.235, 0.16) * (0.62 + 0.55 * f2(p * 1.7) + 0.35 * fine);
  float grass = smoothstep(0.42, 0.62, f2(p * 0.16 + 5.0) + 0.18 * mid) * smoothstep(11.0, 17.0, abs(p.y));
  dirt = mix(dirt, vec3(0.155, 0.165, 0.065) * (0.65 + 0.8 * f2(p * 3.7)), grass * 0.85);
  float dust = smoothstep(0.50, 0.74, f2(p * 0.5 + 40.0) + 0.10 * mid) * 0.55;
  vec3 col = mix(dirt, mix(conc, dirt * 1.1, dust * 0.6), pad);
  col *= 1.0 - joint * 0.72;
  grit = mid;
  diffuseColor.rgb = col;
}`,
        )
        .replace(
          '#include <aomap_fragment>',
          `{
  vec2 d = vW - uTank.xy; vec2 q = vec2(d.x * uTank.z - d.y * uTank.w, d.x * uTank.w + d.y * uTank.z);
  float ao = 1.0 - 0.88 * boxAO(q, vec2(2.9, 1.6), 0.55);
  for (int i = 0; i < 3; i++) if (uCars[i].w > 0.0) { vec2 g = vW - uCars[i].xy; float cs = cos(uCars[i].z), sn = sin(uCars[i].z);
    ao = min(ao, 1.0 - uCars[i].w * boxAO(vec2(g.x * cs - g.y * sn, g.x * sn + g.y * cs), vec2(2.1, 0.8), 0.45)); }
  reflectedLight.indirectDiffuse *= ao; reflectedLight.indirectSpecular *= ao;
}`,
        );
    };
    const g = new THREE.Mesh(new THREE.PlaneGeometry(900, 900, 1, 1).rotateX(-Math.PI / 2), m);
    g.receiveShadow = true;
    this.scene.add(g);
  }

  private addHorizon() {
    // 两层远山加一圈树线，用高度噪声勾轮廓
    const ridge = (r: number, base: number, amp: number, freq: number, color: THREE.Color, seed: number) => {
      const n = 220;
      const v: number[] = [],
        ix: number[] = [];
      const h = (a: number) => {
        let s = 0;
        for (let k = 1; k < 6; k++) s += Math.sin(a * Math.round(freq * k * 1.7) + seed * k * 2.3) / k;
        return base + amp * (0.5 + 0.28 * s);
      };
      for (let i = 0; i <= n; i++) {
        const a = (i / n) * Math.PI * 2;
        v.push(Math.cos(a) * r, -3, Math.sin(a) * r, Math.cos(a) * r, Math.max(0.5, h(a)), Math.sin(a) * r);
        if (i < n) ix.push(2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
      g.setIndex(ix);
      this.scene.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, fog: false })));
    };
    ridge(420, 20, 46, 3, new THREE.Color(0x9aa9b3), 1.7);
    ridge(330, 9, 26, 5, new THREE.Color(0x84939a), 4.1);

    const c = document.createElement('canvas');
    c.width = 2048;
    c.height = 128;
    const g = c.getContext('2d')!;
    let s = 7;
    const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 900; i++) {
      const x = rnd() * 2048,
        r = 9 + rnd() * 20,
        y = 128 - r * (0.5 + rnd() * 1.7);
      const k = 60 + rnd() * 34;
      g.fillStyle = `rgb(${k * 0.98},${k * 1.12},${k * 0.88})`;
      g.beginPath();
      g.ellipse(x, y, r, r * (0.8 + rnd() * 0.5), 0, 0, 7);
      g.fill();
      g.fillRect(x - r * 0.7, y, r * 1.4, 128);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.repeat.x = 6;
    const trees = new THREE.Mesh(
      new THREE.CylinderGeometry(190, 190, 13, 96, 1, true).translate(0, 5.6, 0),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, side: THREE.BackSide, alphaTest: 0.35 }),
    );
    this.scene.add(trees);
  }

  private addProps() {
    const conc = new THREE.MeshStandardMaterial({ color: 0x9a958b, roughness: 0.92 });
    const barrier = [];
    for (let i = 0; i < 9; i++) for (const s of [1, -1]) {
      const x = -20 + i * 5;
      if (s > 0 && (i === 3 || i === 6)) continue;
      barrier.push(at(box(2.9, 0.26, 0.56, 0.03), x, 0.13, s * 8.1), at(box(2.9, 0.55, 0.26, 0.04), x, 0.53, s * 8.1));
    }
    const b = new THREE.Mesh(merge(barrier), conc);
    b.castShadow = b.receiveShadow = true;
    this.scene.add(b);

    const orange = new THREE.MeshStandardMaterial({ color: 0xc8410f, roughness: 0.6 }),
      white = new THREE.MeshStandardMaterial({ color: 0xd8d6cf, roughness: 0.6 });
    const co = [],
      cw = [];
    for (const [x, z] of [[-3.2, 4.3], [0, 4.6], [3.2, 4.3], [-3.2, -4.3], [0, -4.6], [3.2, -4.3], [8, 4.4], [8, -4.4], [-9, 4.4], [-9, -4.4]]) {
      co.push(at(box(0.36, 0.035, 0.36, 0.01), x, 0.018, z), at(rodY(0.03, 0.13, 0.62, 20), x, 0.34, z));
      cw.push(at(rodY(0.0725, 0.0935, 0.13, 20), x, 0.36, z));
    }
    const mo = new THREE.Mesh(merge(co), orange),
      mw = new THREE.Mesh(merge(cw), white);
    mo.castShadow = mo.receiveShadow = true;
    this.scene.add(mo, mw);
  }
}
