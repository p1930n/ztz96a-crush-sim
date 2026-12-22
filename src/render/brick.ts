/** 砖墙材质：一皮一皮错缝砌的红砖，灰缝凹下去；以及跟着物理走的那堵墙。 */
import * as THREE from 'three';
import { BLOCK, type BlockBuild } from '../sim/rubble';
import { merge, at } from './shapes';

const LEN = 0.25;
const COURSE = BLOCK.h / 6;

/** @param rest 为真时用实例自带的静止位置定砖缝（会动的砌体），否则用世界坐标（固定的墙） */
export function brickMaterial(rest: boolean): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92 });
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>\n${rest ? 'attribute vec3 aRest;' : ''}\nvarying vec3 vB; varying vec3 vBn;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${rest ? 'vB = position + aRest;' : 'vB = (modelMatrix * vec4(position, 1.0)).xyz;'}\nvBn = normal;`);
    s.fragmentShader = s.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vB; varying vec3 vBn;
float bh(vec2 p){ vec3 a=fract(vec3(p.xyx)*.1031); a+=dot(a,a.yzx+33.33); return fract((a.x+a.y)*a.z); }
float bn(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f); return mix(mix(bh(i),bh(i+vec2(1,0)),f.x),mix(bh(i+vec2(0,1)),bh(i+vec2(1,1)),f.x),f.y); }
float bf(vec2 p){ return .55*bn(p)+.28*bn(p*2.1+3.)+.17*bn(p*4.3+9.); }
vec2 bUV(){ vec3 a = abs(vBn); return a.y > .7 ? vec2(vB.z, vB.x * ${(COURSE / 0.12).toFixed(4)}) : a.x > a.z ? vB.zy : vB.xy; }
// x 砖编号的随机数，y 高度（1 砖面，0 灰缝）
vec2 brick(vec2 p){ float r = floor(p.y / ${COURSE.toFixed(5)}); vec2 c = vec2(p.x / ${LEN.toFixed(3)} + .5 * mod(r, 2.), p.y / ${COURSE.toFixed(5)});
  vec2 id = floor(c), f = fract(c); vec2 e = min(f, 1. - f) * vec2(${LEN.toFixed(3)}, ${COURSE.toFixed(5)});
  float w = .0038 + .003 * bn(p * 60.); float k = smoothstep(w - .002, w + .002 + .6 * max(fwidth(p.x), fwidth(p.y)), min(e.x, e.y)); return vec2(bh(id + 7.), k); }
float gB;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{
  vec2 p = bUV(); vec2 b = brick(p); gB = b.y;
  float g = bf(p * 5.), f = bn(p * 90.);
  vec3 clay = mix(vec3(.20, .062, .038), vec3(.30, .125, .072), b.x) * (.7 + .45 * g) * (.85 + .3 * f);
  clay = mix(clay, vec3(.085, .055, .048), step(.80, b.x) * .75);
  vec3 lime = vec3(.165, .152, .135) * (.6 + .6 * g);
  vec3 c = mix(lime, clay, b.y);
  // 墙根返潮、墙头流下来的水渍
  float wet = smoothstep(.75, .0, vB.y + .5 * (bf(p * 1.7) - .5)) * .55 + smoothstep(.52, .8, bf(vec2(p.x * 3.1, p.y * .35))) * .35;
  c *= 1. - wet * .62;
  float salt = smoothstep(.60, .80, bf(p * 1.3 + 20.)) * .35; c = mix(c, vec3(.34, .32, .29), salt * b.y);
  diffuseColor.rgb = c;
}`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
{
  vec2 p = bUV(); float h0 = gB * .0028 + bn(p * 70.) * .0014;
  vec3 dx = dFdx(-vViewPosition), dy = dFdy(-vViewPosition);
  vec3 r1 = cross(dy, normal), r2 = cross(normal, dx); float det = dot(dx, r1);
  vec3 gr = sign(det) * (dFdx(h0) * r1 + dFdy(h0) * r2);
  normal = normalize(abs(det) * normal - gr * smoothstep(9., 2., length(vViewPosition)));
}`,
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
