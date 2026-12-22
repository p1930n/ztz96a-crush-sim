/** 砖墙材质：一皮一皮错缝砌的红砖，灰缝凹下去；以及跟着物理走的那堵墙。 */
import * as THREE from 'three';
import { BLOCK, type BlockBuild } from '../sim/rubble';
import { surface } from './bake';
import { merge, at } from './shapes';

const COURSE = BLOCK.h / 6;

/**
 * 砖面用烘好的贴图，2 米见方一张，砖缝和砌体的皮数对得上。
 * 下半截抹过水泥墙裙，年头久了一片片往下掉，露出砖来。
 * @param rest 为真时用实例自带的静止位置定砖缝（会动的砌体），否则用世界坐标（固定的墙）
 */
export function brickMaterial(rest: boolean): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92 });
  const br = surface('brick'),
    co = surface('concrete');
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { tBa: { value: br.a }, tBb: { value: br.b }, tCa: { value: co.a }, tCb: { value: co.b } });
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>\n${rest ? 'attribute vec3 aRest;' : ''}\nvarying vec3 vB; varying vec3 vBn;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${rest ? 'vB = position + aRest;' : 'vB = (modelMatrix * vec4(position, 1.0)).xyz;'}\nvBn = normal;`);
    s.fragmentShader = s.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vB; varying vec3 vBn; uniform sampler2D tBa, tBb, tCa, tCb;
float bh(vec2 p){ vec3 a=fract(vec3(p.xyx)*.1031); a+=dot(a,a.yzx+33.33); return fract((a.x+a.y)*a.z); }
float bn(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f); return mix(mix(bh(i),bh(i+vec2(1,0)),f.x),mix(bh(i+vec2(0,1)),bh(i+vec2(1,1)),f.x),f.y); }
float bf(vec2 p){ return .55*bn(p)+.28*bn(p*2.1+3.)+.17*bn(p*4.3+9.); }
vec3 bN; float bR;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{
  vec3 an = abs(vBn), t, b; vec2 p;
  if (an.y > .7) { p = vec2(vB.z, vB.x * ${(COURSE / 0.12).toFixed(4)}); t = vec3(0., 0., 1.); b = vec3(1., 0., 0.); }
  else if (an.x > an.z) { p = vB.zy; t = vec3(0., 0., 1.); b = vec3(0., 1., 0.); } else { p = vB.xy; t = vec3(1., 0., 0.); b = vec3(0., 1., 0.); }
  vec4 ba = texture2D(tBa, p / 2.), bb = texture2D(tBb, p / 2.); vec3 c = ba.rgb * ba.rgb; vec2 nn = bb.xy * 2. - 1.; bR = bb.z;
  float wide = bf(p * .55 + 3.), mid = bf(p * 2.6);
  c *= .70 + .62 * wide; c = mix(c, vec3(.42, .40, .36), smoothstep(.62, .85, bf(p * 1.3 + 20.) + .25 * (ba.a - .5)) * .38);
  // 水泥墙裙：上沿参差，一片片剥落
  if (${rest ? 'an.x > .7' : 'an.y < .7'}) {
    float top = .92 + .05 * (bn(p * 3.) - .5) + .03 * (bn(p * 17.) - .5), lost = bf(p * vec2(.75, 1.15) + 47.) + .16 * (mid - .5) + .05 * (bn(p * 26.) - .5) + .10 * smoothstep(.35, .95, p.y);
    float on = min(top - p.y, (.545 - lost) * .8), pl = smoothstep(0., .006 + fwidth(p.y), on); vec4 ca = texture2D(tCa, p / 2.6), cb = texture2D(tCb, p / 2.6);
    c *= 1. - .45 * smoothstep(-.035, 0., on) * (1. - pl); c = mix(c, ca.rgb * ca.rgb * (.66 + .4 * wide), pl); nn = mix(nn, cb.xy * 2. - 1., pl); bR = mix(bR, cb.z, pl);
  }
  // 墙根返潮长青苔，墙头流下来的水渍
  float damp = smoothstep(.62, .0, p.y + .55 * (mid - .5)), run = smoothstep(.50, .78, bf(vec2(p.x * 3.1, p.y * .35))) * smoothstep(.6, 2.6, p.y);
  c *= 1. - .55 * damp - .42 * run; c = mix(c, vec3(.045, .060, .022) * (.6 + mid), damp * smoothstep(.45, .70, bf(p * 5. + 9.)) * .75); bR -= .22 * damp;
  diffuseColor.rgb = c; bN = (t * nn.x + b * nn.y) * smoothstep(26., 6., length(vViewPosition));
}`,
      )
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = clamp(bR, .3, 1.);')
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
{ vec3 dx = dFdx(vB), dy = dFdy(vB), vx = dFdx(-vViewPosition), vy = dFdy(-vViewPosition); float a = dot(dx, dx), b = dot(dx, dy), c = dot(dy, dy), k = a * c - b * b;
  if (k > 1e-20) { float u = dot(bN, dx), v = dot(bN, dy); normal = normalize(normal + (vx * (u * c - v * b) + vy * (v * a - u * b)) / k); } }`,
      );
  };
  m.customProgramCacheKey = () => 'brick-' + rest;
  return m;
}

/** 一块砌体的外形：六皮砖，上下皮错开一点，断开后边缘像犬牙。相邻的块错法一样，砌着时严丝合缝。 */
function blockGeometry(l: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (let c = 0; c < 6; c++) parts.push(at(new THREE.BoxGeometry(BLOCK.t, COURSE + 0.001, l), 0, (c - 2.5) * COURSE, c % 2 ? 0.022 : -0.022));
  return merge(parts);
}

/** 会倒的那堵墙：每块由 12 个节点的位置算出仿射变换，压碎变形也跟着变。 */
export class WallView {
  readonly group = new THREE.Group();
  private sets: { mesh: THREE.InstancedMesh; blocks: BlockBuild[] }[] = [];

  constructor(blocks: BlockBuild[]) {
    const mat = brickMaterial(true);
    const kinds = new Map<string, BlockBuild[]>();
    for (const b of blocks) {
      const k = b.half[2].toFixed(3);
      kinds.set(k, [...(kinds.get(k) ?? []), b]);
    }
    for (const [k, list] of kinds) {
      const g = blockGeometry(Number(k) * 2 + 0.006);
      g.setAttribute('aRest', new THREE.InstancedBufferAttribute(new Float32Array(list.flatMap((b) => b.at)), 3));
      const mesh = new THREE.InstancedMesh(g, mat, list.length);
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.group.add(mesh);
      this.sets.push({ mesh, blocks: list });
    }
  }

  /** nodes：整帧缓冲；offset：第 0 号节点在缓冲里的位置。返回塌了多少（0..1） */
  update(nodes: Float32Array, offset: number, stride: number): number {
    const m = new THREE.Matrix4();
    let down = 0,
      all = 0;
    for (const { mesh, blocks } of this.sets) {
      blocks.forEach((b, i) => {
        const c = [0, 0, 0],
          x = [0, 0, 0],
          y = [0, 0, 0],
          z = [0, 0, 0];
        for (let j = 0; j < 12; j++) {
          const o = offset + (b.n0 + j) * stride;
          for (let k = 0; k < 3; k++) {
            const v = nodes[o + k];
            c[k] += v / 12;
            x[k] += (j < 6 ? -v : v) / 12 / b.half[0];
            y[k] += (j % 6 < 3 ? -v : v) / 12 / b.half[1];
            z[k] += (j % 3 === 0 ? -v : j % 3 === 2 ? v : 0) / 8 / b.half[2];
          }
        }
        m.set(x[0], y[0], z[0], c[0], x[1], y[1], z[1], c[1], x[2], y[2], z[2], c[2], 0, 0, 0, 1);
        mesh.setMatrixAt(i, m);
        // 只看上半截的砌体有没有掉下来
        if (b.at[1] > 0.9) {
          all++;
          if (c[1] < b.at[1] - 0.35 || Math.abs(c[0] - b.at[0]) > 0.5) down++;
        }
      });
      mesh.instanceMatrix.needsUpdate = true;
    }
    return down / all;
  }

  dispose() {
    for (const { mesh } of this.sets) {
      mesh.geometry.dispose();
      mesh.dispose();
    }
    (this.sets[0]?.mesh.material as THREE.Material | undefined)?.dispose();
  }
}
