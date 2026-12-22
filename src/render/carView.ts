/** 轿车的画面模型。几何只建一份，多辆车共用，各自有自己的节点纹理和漆色。 */
import * as THREE from 'three';
import { CAR } from '../spec';
import { carField, carNormal, onSurface, OVERLAYS, type V3 } from '../geometry/carShape';
import { pointAt, triangulate, type P2 } from '../geometry/mesh2d';
import { buildCar, type CarBuild, type PanelBuild, type Tri } from '../sim/car';
import { SoftBuilder } from '../sim/softbody';
import { accumulateNormals, BoundMesh, deformable, nodeTexture, Rest, type NodeTextures } from './deform';

type Slot = 'paint' | 'glass' | 'windshield' | 'black' | 'chrome' | 'lamp' | 'tail' | 'plate' | 'amber' | 'tyre' | 'rim' | 'hub' | 'inner' | 'fabric' | 'metal' | 'liner' | 'mirror';

export interface CarTemplate {
  n: number;
  build: CarBuild;
  geo: Map<Slot, THREE.BufferGeometry>;
  tris: Int32Array;
  rest: Rest;
  /** 每块玻璃的节点编号，碎掉后藏起来 */
  panelRange: [number, number][];
}

/** 把一块粗网格外板细分并投影回真实曲面。 */
function finePanel(out: BoundMesh, r: Rest, p: PanelBuild, sub: number) {
  const { mesh, n0 } = p;
  const edge = new Map<number, (typeof mesh.boundary)[number]>();
  for (const e of mesh.boundary) {
    edge.set(e.a * 65536 + e.b, e);
    edge.set(e.b * 65536 + e.a, e);
  }
  for (const t of mesh.tris) {
    const g: Tri = [t[0] + n0, t[1] + n0, t[2] + n0];
    const q = t.map((i) => mesh.pts[i]);
    const det = (q[1][0] - q[0][0]) * (q[2][1] - q[0][1]) - (q[2][0] - q[0][0]) * (q[1][1] - q[0][1]);
    const side = [edge.get(t[0] * 65536 + t[1]), edge.get(t[1] * 65536 + t[2]), edge.get(t[2] * 65536 + t[0])];
    const id: number[][] = [];
    for (let i = 0; i <= sub; i++) {
      id.push([]);
      for (let j = 0; j <= sub - i; j++) {
        let b: V3 = [1 - (i + j) / sub, i / sub, j / sub];
        // 边界上的点贴回原始曲线，轮拱之类的弧线才圆
        const uv: P2 = [0, 1].map((c) => b[0] * q[0][c] + b[1] * q[1][c] + b[2] * q[2][c]) as P2;
        for (let s = 0; s < 3; s++) {
          const e = side[s];
          if (!e) continue;
          const a = s,
            c = (s + 1) % 3,
            o = (s + 2) % 3;
          const w = 1 - b[o];
          if (w < 1e-6) continue;
          let f = b[c] / w;
          if (e.a !== t[a]) f = 1 - f;
          const A = mesh.pts[e.a],
            B = mesh.pts[e.b];
          const cp = pointAt(e.curve, e.s0 + (e.s1 - e.s0) * f);
          uv[0] += (cp[0] - A[0] - (B[0] - A[0]) * f) * w;
          uv[1] += (cp[1] - A[1] - (B[1] - A[1]) * f) * w;
        }
        const b1 = ((uv[0] - q[0][0]) * (q[2][1] - q[0][1]) - (q[2][0] - q[0][0]) * (uv[1] - q[0][1])) / det;
        const b2 = ((q[1][0] - q[0][0]) * (uv[1] - q[0][1]) - (uv[0] - q[0][0]) * (q[1][1] - q[0][1])) / det;
        b = [1 - b1 - b2, b1, b2];
        const P = [0, 1, 2].map((c) => b[0] * r.pos[3 * g[0] + c] + b1 * r.pos[3 * g[1] + c] + b2 * r.pos[3 * g[2] + c]) as V3;
        const N = [0, 1, 2].map((c) => b[0] * r.nrm[3 * g[0] + c] + b1 * r.nrm[3 * g[1] + c] + b2 * r.nrm[3 * g[2] + c]) as V3;
        const L = Math.hypot(...N) || 1;
        N[0] /= L;
        N[1] /= L;
        N[2] /= L;
        let off = 0;
        for (let k = 0; k < 5; k++) {
          const f = carField(P[0] + N[0] * off, P[1] + N[1] * off, P[2] + N[2] * off);
          off = Math.max(-0.02, Math.min(0.03, off - f));
        }
        const S: V3 = [P[0] + N[0] * off, P[1] + N[1] * off, P[2] + N[2] * off];
        id[i].push(out.vertex(r, g, b1, b2, off, carNormal(...S), S, [uv[0], uv[1]]));
      }
    }
    for (let i = 0; i < sub; i++)
      for (let j = 0; j < sub - i; j++) {
        out.triangle(id[i][j], id[i + 1][j], id[i][j + 1]);
        if (j < sub - i - 1) out.triangle(id[i + 1][j], id[i + 1][j + 1], id[i][j + 1]);
      }
  }
}

/** 粗网格直接成面（地板、座椅等看不太清的部件）。每个面独立，撕开时互不牵连。 */
function coarse(out: BoundMesh, r: Rest, tris: Tri[], smooth = true) {
  for (const t of tris) {
    const [a, b, c] = t.map((i) => new THREE.Vector3(...r.p(i)));
    const u = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
    const v = t.map((i, k) => {
      const P = r.p(i);
      return out.vertex(r, t, k === 1 ? 1 : 0, k === 2 ? 1 : 0, 0, smooth ? r.nr(i) : [u.x, u.y, u.z], P, [P[0], P[2]]);
    });
    out.triangle(v[0], v[1], v[2]);
  }
}

/** 轮胎和轮辋的粗三角形（只用于绑定）。 */
function wheelTris(w: CarBuild['wheels'][number]) {
  const strip = (a: number[], b: number[], flip: boolean): Tri[] => {
    // 两个节点数不同的圆环之间的三角带
    const out: Tri[] = [];
    const na = a.length,
      nb = b.length;
    let i = 0,
      j = 0;
    while (i < na || j < nb) {
      const fa = (i + 1) / na,
        fb = (j + 1) / nb;
      if (j >= nb || (i < na && fa <= fb)) {
        out.push([a[i % na], a[(i + 1) % na], b[j % nb]]);
        i++;
      } else {
        out.push([a[i % na], b[(j + 1) % nb], b[j % nb]]);
        j++;
      }
    }
    return flip ? out.map(([p, q, r]) => [p, r, q]) : out;
  };
  const out = w.side > 0;
  const tyre = [...strip(w.ringIn, w.ringOut, !out), ...strip(w.rimOut, w.ringOut, out), ...strip(w.rimIn, w.ringIn, !out)];
  const fan = (h: number, r: number[], flip: boolean): Tri[] =>
    r.map((a, i) => {
      const b = r[(i + 1) % r.length];
      return flip ? [h, b, a] : [h, a, b];
    });
  const disc = [...fan(w.hubOut, w.rimOut, !out), ...fan(w.hubIn, w.rimIn, out)];
  return { tyre, disc };
}

function tyreGeometry(): THREE.BufferGeometry {
  const R = CAR.tyreRadius,
    h = CAR.tyreWidth / 2;
  const pr: P2[] = [
    [0.208, -h * 0.82], [0.216, -h * 0.98], [0.245, -h * 1.08], [0.272, -h * 1.08], [0.296, -h * 1.0], [0.309, -h * 0.84],
    [R, -h * 0.62], [R + 0.001, -h * 0.3], [R + 0.001, 0], [R + 0.001, h * 0.3], [R, h * 0.62],
    [0.309, h * 0.84], [0.296, h * 1.0], [0.272, h * 1.08], [0.245, h * 1.08], [0.216, h * 0.98], [0.208, h * 0.82],
  ];
  const g = new THREE.LatheGeometry(pr.map(([r, z]) => new THREE.Vector2(r, z)), 48);
  return g.rotateX(Math.PI / 2);
}

/** 十辐轮辋，外侧朝 +z。 */
function rimGeometry(): THREE.BufferGeometry[] {
  const h = CAR.tyreWidth / 2;
  const lip = new THREE.LatheGeometry(
    [
      [0.2, -h * 0.85], [0.185, -h * 0.6], [0.178, 0], [0.183, h * 0.5], [0.197, h * 0.78], [0.21, h * 0.9], [0.212, h * 0.96], [0.206, h * 0.98],
    ].map(([a, b]) => new THREE.Vector2(a, b)),
    40,
  ).rotateX(Math.PI / 2);
  const parts: THREE.BufferGeometry[] = [lip];
  for (let i = 0; i < 10; i++) {
    const s = new THREE.BoxGeometry(0.145, i % 2 ? 0.022 : 0.03, 0.022, 3, 1, 1);
    s.translate(0.118, 0, h * 0.62 - 0.01);
    const p = s.getAttribute('position');
    for (let k = 0; k < p.count; k++) p.setZ(k, p.getZ(k) + 0.02 * Math.sin((p.getX(k) / 0.2) * Math.PI * 0.8));
    s.rotateZ((i / 10) * Math.PI * 2);
    s.computeVertexNormals();
    parts.push(s);
  }
  parts.push(new THREE.CylinderGeometry(0.05, 0.058, 0.035, 20).rotateX(Math.PI / 2).translate(0, 0, h * 0.66));
  return parts;
}

function mirrorGeometry(s: 1 | -1): { shell: THREE.BufferGeometry; glass: THREE.BufferGeometry } {
  const g = new THREE.SphereGeometry(1, 18, 12);
  const p = g.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i);
    const y = p.getY(i),
      z = p.getZ(i);
    if (x < -0.15) x = -0.15; // 后面切平装镜片
    const f = (v: number) => Math.sign(v) * Math.abs(v) ** 0.75;
    p.setXYZ(i, 0.76 + x * 0.085, 1.0 + f(y) * 0.058, s * (0.985 + f(z) * 0.1));
  }
  if (s < 0) flip(g);
  g.computeVertexNormals();
  const glass = new THREE.PlaneGeometry(0.17, 0.095).rotateY(-Math.PI / 2).translate(0.745, 1.0, s * 0.985);
  return { shell: g, glass };
}
function flip(g: THREE.BufferGeometry) {
  const ix = g.getIndex()!;
  for (let i = 0; i < ix.count; i += 3) {
    const a = ix.getX(i);
    ix.setX(i, ix.getX(i + 1));
    ix.setX(i + 1, a);
  }
}

export function carTemplate(spacing: number, sub: number): CarTemplate {
  const b = new SoftBuilder();
  const build = buildCar(b, spacing, { x: 0, z: 0, yaw: 0 });
  const wt = build.wheels.map(wheelTris);
  const all: Tri[] = [
    ...build.panels.flatMap((p) => p.tris),
    ...build.sheets.flatMap((s) => s.tris),
    ...build.blocks.flatMap((s) => s.tris),
    ...wt.flatMap((w) => [...w.tyre, ...w.disc]),
  ];
  const rest = new Rest(b.pos, b.n, all);
  const slot = new Map<Slot, BoundMesh>();
  const m = (s: Slot) => {
    let g = slot.get(s);
    if (!g) slot.set(s, (g = new BoundMesh()));
    return g;
  };

  for (const p of build.panels) finePanel(m(p.def.material === 'plastic' ? 'paint' : (p.def.material as Slot)), rest, p, sub);

  for (const o of OVERLAYS) {
    const all = o.outline.outer.flat();
    const span = Math.min(...[0, 1].map((k) => Math.max(...all.map((p) => p[k])) - Math.min(...all.map((p) => p[k]))));
    const mesh = triangulate(o.outline, o.name.startsWith('seal') ? 0.04 : Math.max(0.008, Math.min(0.03, span / 3)), 5);
    const pts = mesh.pts.map(([u, v]) => onSurface(o.domain, u, v));
    const c = pts[0];
    const host = build.panels
      .filter((p) => p.def.material !== 'glass' && p.def.material !== 'windshield')
      .filter((p) => p.def.domain === o.domain || !o.name.startsWith('seal'))
      .flatMap((p) => p.tris)
      .filter((t) => {
        const q = rest.p(t[0]);
        return pts.length > 90 || Math.hypot(q[0] - c[0], q[1] - c[1], q[2] - c[2]) < 1.6;
      });
    // 风挡密封条绑在玻璃上，其余绑在外板上
    const glassHost = build.panels.find((p) => (o.name === 'sealWS' ? p.def.name === 'windshield' : o.name === 'sealBL' ? p.def.name === 'backlight' : false));
    const tris = glassHost ? glassHost.tris : host;
    const g = new THREE.BufferGeometry();
    const nr = pts.map((p) => carNormal(...p));
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts.flatMap((p, i) => [p[0] + nr[i][0] * o.lift, p[1] + nr[i][1] * o.lift, p[2] + nr[i][2] * o.lift]), 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nr.flat(), 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(mesh.pts.flat(), 2));
    g.setIndex(
      mesh.tris.flatMap(([a, bb, cc]) => {
        const u = new THREE.Vector3(...pts[bb]).sub(new THREE.Vector3(...pts[a]));
        const v = new THREE.Vector3(...pts[cc]).sub(new THREE.Vector3(...pts[a]));
        return u.cross(v).dot(new THREE.Vector3(...nr[a])) > 0 ? [a, bb, cc] : [a, cc, bb];
      }),
    );
    m(o.material).attach(rest, tris, g);
  }

  for (const s of [1, -1] as const) {
    const door = build.panels.find((p) => p.def.name === (s > 0 ? 'doorFR' : 'doorFL'))!;
    const g = mirrorGeometry(s);
    m('paint').attach(rest, door.tris, g.shell, 'whole');
    m('chrome').attach(rest, door.tris, g.glass, 'whole');
  }

  build.wheels.forEach((w, i) => {
    const x = i < 2 ? CAR.frontAxle : CAR.rearAxle;
    const place = (g: THREE.BufferGeometry) => {
      if (w.side < 0) g.rotateY(Math.PI);
      return g.translate(x, CAR.tyreRadius, w.side * CAR.track);
    };
    for (const k of ['tyre', 'rim', 'hub'] as const) m(k).tough = true;
    m('tyre').attach(rest, wt[i].tyre, place(tyreGeometry()), 'vertex');
    for (const g of rimGeometry()) m('rim').attach(rest, wt[i].disc, place(g), 'vertex');
    m('hub').attach(rest, wt[i].disc, place(new THREE.CircleGeometry(0.18, 24)), 'vertex');
    m('hub').attach(rest, wt[i].disc, place(new THREE.CylinderGeometry(0.14, 0.14, 0.02, 28).rotateX(Math.PI / 2).translate(0, 0, 0.03)), 'vertex');
  });

  for (const s of build.sheets) coarse(m(s.name === 'pillarB' ? 'liner' : 'inner'), rest, s.tris);
  for (const s of build.blocks) coarse(m(s.name === 'seat' || s.name === 'bench' ? 'fabric' : s.name === 'dash' ? 'liner' : 'metal'), rest, s.tris, s.name !== 'radiator');

  // 方向盘、仪表罩绑在仪表台上，后视镜绑在风挡上
  {
    const dash = build.blocks.find((s) => s.name === 'dash')!.tris;
    const near = (tris: Tri[], c: V3) => {
      const d = (t: Tri) => Math.hypot(...[0, 1, 2].map((k) => (rest.p(t[0])[k] + rest.p(t[1])[k] + rest.p(t[2])[k]) / 3 - c[k]));
      return [tris.reduce((a, t) => (d(t) < d(a) ? t : a))];
    };
    const on = near(dash, [0.52, 0.8, -0.33]);
    const wheel = (g: THREE.BufferGeometry) => m('liner').attach(rest, on, g.rotateY(Math.PI / 2).rotateZ(-0.42).translate(0.36, 0.87, -0.33), 'whole');
    wheel(new THREE.TorusGeometry(0.186, 0.0155, 12, 56));
    wheel(new THREE.CylinderGeometry(0.062, 0.075, 0.05, 28).rotateX(Math.PI / 2).translate(0, -0.01, 0));
    for (const a of [0, Math.PI, -Math.PI / 2]) wheel(new THREE.BoxGeometry(0.14, 0.03, 0.014).translate(0.115, 0, 0).rotateZ(a));
    m('liner').attach(rest, on, new THREE.CylinderGeometry(0.03, 0.036, 0.26, 16).rotateZ(Math.PI / 2 - 0.42).translate(0.47, 0.82, -0.33), 'whole');
    const hood = new THREE.SphereGeometry(1, 28, 12, 0, Math.PI * 2, 0, Math.PI / 2).scale(0.12, 0.085, 0.21).translate(0.62, 0.87, -0.33);
    m('liner').attach(rest, near(dash, [0.6, 0.88, -0.33]), hood, 'whole');
    const ws = build.panels.find((p) => p.def.name === 'windshield')!;
    const up = near(ws.tris, [0.3, 1.37, 0]);
    m('liner').attach(rest, up, new THREE.BoxGeometry(0.035, 0.072, 0.25).rotateY(0.24).translate(0.29, 1.3, 0), 'whole');
    m('mirror').attach(rest, up, new THREE.PlaneGeometry(0.235, 0.06).rotateY(-Math.PI / 2 + 0.24).translate(0.271, 1.3, 0.0), 'whole');
  }

  const geo = new Map<Slot, THREE.BufferGeometry>();
  for (const [k, v] of slot) geo.set(k, v.geometry());
  return {
    n: b.n,
    build,
    geo,
    tris: Int32Array.from(all.flat()),
    rest,
    panelRange: build.panels.map((p) => [p.range.n0, p.range.n1]),
  };
}

const DAMAGE_COLOR = /* glsl */ `
#include <color_fragment>
float dmg = clamp(vDamage, 0.0, 1.0);
float grain = fbm(vRest * 21.0);
float fine = vnoise(vRest * vec3(160.0, 90.0, 160.0));
// 刮痕与掉漆：越皱越多，先露底漆，再露钢板
float wear = smoothstep(0.12, 0.95, dmg);
float chip = smoothstep(0.0, 0.05, wear * 0.62 + grain * 0.55 + fine * 0.06 - 0.66);
float bare = smoothstep(0.0, 0.05, wear * 0.60 + grain * 0.55 + fine * 0.10 - 0.80);
diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.45 + vec3(0.07), chip * 0.8);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.33, 0.32, 0.31), bare);
float mud = smoothstep(0.50, 1.05, vDirt * 0.95 + fbm(vRest * 9.0) * 0.6) * smoothstep(0.0, 0.15, vDirt);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.20, 0.165, 0.125), mud * 0.62);
if (!gl_FrontFacing) { diffuseColor.rgb = vec3(0.055, 0.058, 0.062); chip = 1.0; bare = 0.0; }
`;
const DAMAGE_ROUGH = /* glsl */ `
#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.62, max(chip * 0.8, mud));
roughnessFactor = mix(roughnessFactor, 0.5, bare * (1.0 - mud));
`;
const DAMAGE_METAL = /* glsl */ `
#include <metalnessmap_fragment>
metalnessFactor = mix(metalnessFactor, 0.7, bare * (1.0 - mud));
metalnessFactor *= 1.0 - mud * 0.8;
if (!gl_FrontFacing) metalnessFactor = 0.0;
`;
/** 细小皱痕用法线扰动表现。 */
const DAMAGE_NORMAL = /* glsl */ `
#include <normal_fragment_maps>
{
  float k = smoothstep(0.03, 0.7, vDamage);
  if (k > 0.01) {
    float e = 0.006;
    vec3 q = vRest * 1.0;
    float a0 = vnoise(q * 9.0);
    vec3 dN = vec3(vnoise((q + vec3(e,0,0)) * 9.0) - a0, vnoise((q + vec3(0,e,0)) * 9.0) - a0, vnoise((q + vec3(0,0,e)) * 9.0) - a0) / e;
    normal = normalize(normal + (viewMatrix * vec4(dN, 0.0)).xyz * 0.032 * k);
  }
}
`;

export class CarView {
  readonly group = new THREE.Group();
  readonly tex: NodeTextures;
  private nrm: Float32Array;
  private crack = { value: 0 };
  private hidden: [number, number][] = [];
  private paint: THREE.MeshPhysicalMaterial;
  /** 后视镜里的画面；没有就只是一块暗玻璃 */
  readonly behind = { value: null as THREE.Texture | null };
  /** 灯的亮度：左大灯、右大灯、双闪、尾灯 */
  readonly glow = { value: new THREE.Vector4() };

  constructor(
    readonly tpl: CarTemplate,
    color: THREE.ColorRepresentation,
  ) {
    this.tex = { pos: nodeTexture(tpl.n), nrm: nodeTexture(tpl.n) };
    this.nrm = new Float32Array(3 * tpl.n);
    const t = this.tex;
    const std = (key: string, p: THREE.MeshPhysicalMaterialParameters, patch?: (s: THREE.WebGLProgramParametersWithUniforms) => void) =>
      deformable(new THREE.MeshPhysicalMaterial(p), t, key, patch);
    const damaged = (s: THREE.WebGLProgramParametersWithUniforms) => {
      s.fragmentShader = s.fragmentShader
        .replace('#include <color_fragment>', DAMAGE_COLOR)
        .replace('#include <roughnessmap_fragment>', DAMAGE_ROUGH)
        .replace('#include <metalnessmap_fragment>', DAMAGE_METAL)
        .replace('#include <normal_fragment_maps>', DAMAGE_NORMAL)
        .replace('#include <clearcoat_normal_fragment_maps>', '#include <clearcoat_normal_fragment_maps>\nclearcoatNormal = normalize(mix(clearcoatNormal, normal, clamp(vDamage * 2.0, 0.0, 1.0)));')
        .replace(
          '#include <lights_physical_fragment>',
          '#include <lights_physical_fragment>\nmaterial.clearcoat *= (1.0 - max(chip, mud)) * (gl_FrontFacing ? 1.0 : 0.0);',
        );
    };
    const lit = (front: boolean) => (s: THREE.WebGLProgramParametersWithUniforms) => {
      s.uniforms.uGlow = this.glow;
      s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nuniform vec4 uGlow;').replace(
        '#include <emissivemap_fragment>',
        front
          ? `{ float outer = step(0.588, abs(vRest.z)); float h = vRest.z < 0.0 ? uGlow.x : uGlow.y;
  totalEmissiveRadiance += mix(vec3(1.0, 0.86, 0.62) * h * step(0.5, vRest.y) * 7.0, vec3(1.0, 0.34, 0.02) * uGlow.z * 4.0, outer); }`
          : `{ float outer = step(0.56, abs(vRest.z)); totalEmissiveRadiance += mix(vec3(1.0, 0.03, 0.02) * uGlow.w * 1.6, vec3(1.0, 0.30, 0.02) * uGlow.z * 3.0, outer); }`,
      );
    };
    const mats: Record<Slot, THREE.Material> = {
      paint: std('paint', { color, metalness: 0.45, roughness: 0.38, clearcoat: 1, clearcoatRoughness: 0.05, side: THREE.DoubleSide }, damaged),
      glass: std('glass', { color: 0x0c1412, metalness: 0, roughness: 0.04, transparent: true, opacity: 0.5, side: THREE.DoubleSide, envMapIntensity: 1.25, depthWrite: false }),
      windshield: std(
        'windshield',
        { color: 0x0c1412, metalness: 0, roughness: 0.04, transparent: true, opacity: 0.42, side: THREE.DoubleSide, envMapIntensity: 1.25, depthWrite: false },
        (s) => {
          s.uniforms.uCrack = this.crack;
          s.fragmentShader = s.fragmentShader
            .replace(
              '#include <common>',
              `#include <common>
uniform float uCrack;
vec2 h22(vec2 p){ vec3 a=fract(p.xyx*vec3(.1031,.1030,.0973)); a+=dot(a,a.yzx+33.33); return fract((a.xx+a.yz)*a.zy); }
float cells(vec2 p){ vec2 n=floor(p), f=fract(p); float d1=8., d2=8.;
  for(int j=-1;j<=1;j++) for(int i=-1;i<=1;i++){ vec2 g=vec2(i,j); vec2 r=g+h22(n+g)-f; float d=dot(r,r); if(d<d1){d2=d1;d1=d;} else if(d<d2) d2=d; }
  return sqrt(d2)-sqrt(d1); }`,
            )
            .replace(
              '#include <color_fragment>',
              `#include <color_fragment>
float web = 0.0;
if (uCrack > 0.0) {
  vec2 q = vRest.xz;
  float local = clamp(vDamage * 5.0, 0.0, 1.0);
  web = max(1.0 - smoothstep(0.0, 0.06, cells(q * 9.0)), (1.0 - smoothstep(0.0, 0.10, cells(q * 30.0))) * (0.35 + 0.65 * local));
  web *= uCrack * (0.45 + 0.55 * local);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.78, 0.84, 0.82), web);
  diffuseColor.a = mix(diffuseColor.a + 0.18 * local, 0.92, web);
}`,
            )
            .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.55, web);');
        },
      ),
      black: std('plain', { color: 0x0b0c0d, roughness: 0.55, side: THREE.DoubleSide }),
      chrome: std('plain', { color: 0xc9ced2, metalness: 1, roughness: 0.16, side: THREE.DoubleSide }),
      lamp: std('lamp', { color: 0xa8b2b8, metalness: 0.75, roughness: 0.12, clearcoat: 1, clearcoatRoughness: 0.02, side: THREE.DoubleSide }, lit(true)),
      tail: std('tail', { color: 0x7a0a0c, metalness: 0.1, roughness: 0.16, clearcoat: 1, clearcoatRoughness: 0.03, side: THREE.DoubleSide, emissive: 0x2a0203 }, lit(false)),
      amber: std('plain', { color: 0xc46a10, roughness: 0.25, side: THREE.DoubleSide }),
      plate: std('plain', { color: 0x1c4fa0, roughness: 0.5, side: THREE.DoubleSide }),
      tyre: std('plain', { color: 0x141414, roughness: 0.92, side: THREE.DoubleSide }),
      rim: std('plain', { color: 0xa9adb1, metalness: 0.85, roughness: 0.32, side: THREE.DoubleSide }),
      hub: std('plain', { color: 0x2c2d2e, metalness: 0.6, roughness: 0.6, side: THREE.DoubleSide }),
      inner: std('plain', { color: 0x1b1d1f, roughness: 0.85, metalness: 0.2, side: THREE.DoubleSide }),
      mirror: std('mirror', { color: 0x08090a, roughness: 0.2 }, (s) => {
        s.uniforms.tBehind = this.behind;
        s.fragmentShader = s.fragmentShader
          .replace('#include <common>', '#include <common>\nuniform sampler2D tBehind;')
          .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += texture2D(tBehind, vec2(1.0 - (vRest.z + 0.1175) / 0.235, (vRest.y - 1.27) / 0.06)).rgb * 0.22;');
      }),
      liner: std('plain', { color: 0x17181a, roughness: 0.8, side: THREE.DoubleSide }),
      fabric: std('plain', { color: 0x2b2d31, roughness: 0.95, side: THREE.DoubleSide }),
      metal: std('metal', { color: 0x5d6165, metalness: 0.7, roughness: 0.55, side: THREE.DoubleSide }, (s) => {
        // 发动机、变速箱：铸铁件的油泥、散热筋和螺栓，不然就是个光板方块
        s.fragmentShader = s.fragmentShader.replace(
          '#include <color_fragment>',
          `#include <color_fragment>
{ float rib = smoothstep(0.30, 0.42, abs(fract(vRest.x * 13.0) - 0.5)) * step(0.0, sin(vRest.y * 23.0));
  float grime = fbm(vRest * 9.0), spot = vnoise(vRest * 60.0);
  diffuseColor.rgb *= mix(0.55, 0.16, smoothstep(0.35, 0.65, grime)) * (0.55 + 0.45 * rib) * (0.75 + 0.5 * spot); }`,
        );
      }),
    };
    this.paint = mats.paint as THREE.MeshPhysicalMaterial;
    const depth = deformable(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide }), t, 'depth');
    for (const [slot, g] of tpl.geo) {
      const mesh = new THREE.Mesh(g, mats[slot]);
      mesh.name = slot;
      mesh.frustumCulled = false;
      const clear = slot === 'glass' || slot === 'windshield';
      mesh.castShadow = !clear;
      mesh.receiveShadow = !clear;
      mesh.customDepthMaterial = depth;
      if (clear) mesh.renderOrder = 2;
      this.group.add(mesh);
    }
  }

  setPaint(color: THREE.ColorRepresentation) {
    this.paint.color.set(color);
  }
  setCracked() {
    this.crack.value = 1;
  }
  hidePanel(i: number) {
    this.hidden.push(this.tpl.panelRange[i]);
  }

  /** nodes: 每个节点 xyz+损伤+脏污 共 5 个数 */
  update(nodes: Float32Array, offset: number) {
    const { tpl, tex, nrm } = this;
    const pos = tex.pos.image.data as unknown as Float32Array;
    const nd = tex.nrm.image.data as unknown as Float32Array;
    for (let i = 0; i < tpl.n; i++) {
      const a = offset + 5 * i,
        b = 4 * i;
      pos[b] = nodes[a];
      pos[b + 1] = nodes[a + 1];
      pos[b + 2] = nodes[a + 2];
      pos[b + 3] = nodes[a + 3];
      nd[b + 3] = nodes[a + 4];
    }
    accumulateNormals(pos, tpl.tris, nrm, 4);
    for (let i = 0; i < tpl.n; i++) {
      nd[4 * i] = nrm[3 * i];
      nd[4 * i + 1] = nrm[3 * i + 1];
      nd[4 * i + 2] = nrm[3 * i + 2];
    }
    for (const [n0, n1] of this.hidden)
      for (let i = n0; i < n1; i++) {
        pos[4 * i] = pos[4 * i + 2] = 0;
        pos[4 * i + 1] = -50;
      }
    tex.pos.needsUpdate = true;
    tex.nrm.needsUpdate = true;
  }

  dispose() {
    this.tex.pos.dispose();
    this.tex.nrm.dispose();
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh) (o.material as THREE.Material).dispose();
    });
  }
}
