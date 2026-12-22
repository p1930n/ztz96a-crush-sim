/**
 * 两种履带的外形。
 *   steel  1946 年型全钢单销履带：相邻两块板的销耳像合页一样交错，中间穿一根销子，14 齿主动轮。
 *   rubber 双销挂胶履带：每块板两根销，板与板靠两端的连接器串起来，着地面是两块橡胶，12 齿主动轮。
 * 宽度、节距、板数来自公开资料；销耳怎么分、筋怎么排、胶块多大是按常见照片搭的，不是图纸。
 * 局部坐标：x 沿履带，+y 朝负重轮，-y 朝地面，z 横向（+z 朝车外）。
 */
import * as THREE from 'three';
import { TANK as T, TRACKS, type TrackKind } from '../spec';
import { dress } from './paint';
import { at, box, brick, plain, prism, rodY, rodZ, type XY } from './shapes';

type G = THREE.BufferGeometry;
/** 着地面和负重轮滚过的面，离履带中线的高度 */
const GROUND = -T.trackThickness / 2;
const TREAD = T.trackThickness / 2;

/** z 方向镜像，左右两条履带的外侧才都朝外 */
export function mirrorZ(g: G): G {
  const o = g.clone().scale(1, 1, -1);
  const n = o.attributes.position.count;
  for (const a of Object.values(o.attributes) as THREE.BufferAttribute[])
    for (let i = 0; i < n; i += 3)
      for (let k = 0; k < a.itemSize; k++) {
        const v = a.getComponent(i + 1, k);
        a.setComponent(i + 1, k, a.getComponent(i + 2, k));
        a.setComponent(i + 2, k, v);
      }
  return o;
}
const span = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, c = 0) =>
  at(c ? box(x1 - x0, y1 - y0, z1 - z0, c) : brick(x1 - x0, y1 - y0, z1 - z0), (x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
const mirrored = (f: (s: 1 | -1) => G[]) => ([1, -1] as const).flatMap(f);
/** 上窄下宽的筋：截面在 x-y 平面里，沿 z 拉伸 */
const rib = (x: number, base: number, tip: number, y0: number, y1: number, z0: number, z1: number) =>
  prism([[x - base / 2, y0], [x - tip / 2, y1], [x + tip / 2, y1], [x + base / 2, y0]].reverse() as XY[], z0, z1, 0.0015);

function horn(half: number, top: number, y0: number, y1: number, z0: number, z1: number): G {
  return prism([[-half, y0], [half, y0], [half * 0.86, y0 + (y1 - y0) * 0.45], [top, y1 - 0.004], [top - 0.005, y1], [-top + 0.005, y1], [-top, y1 - 0.004], [-half * 0.86, y0 + (y1 - y0) * 0.45]], z0, z1, 0.004);
}

function steelLink(): { steel: G; rubber: G | null } {
  const p = TRACKS.steel.pitch,
    h = p / 2;
  const g: G[] = [];
  // 板身：靠负重轮的一面是平的
  g.push(span(-0.046, 0.046, -0.006, TREAD - 0.004, -0.288, 0.288, 0.004));
  g.push(...mirrored((s) => [at(brick(0.088, 0.008, 0.158), 0, TREAD - 0.004, s * 0.135)]));
  // 销耳：一头 5 个，另一头 4 个，和相邻的板咬在一起；两侧各留一个口给主动轮的齿
  const lug = (x: number, z0: number, z1: number) => {
    const s = Math.sign(x);
    g.push(at(rodZ(0.0195, 0.0195, z1 - z0, 9), x, 0.002, (z0 + z1) / 2));
    g.push(at(brick(0.034, 0.029, z1 - z0), x - s * 0.017, 0.004, (z0 + z1) / 2));
  };
  for (const [a, b] of [[0.252, 0.289], [0.106, 0.166]]) lug(h, a, b), lug(h, -b, -a);
  lug(h, -0.032, 0.032);
  for (const [a, b] of [[0.225, 0.249], [0.036, 0.102]]) lug(-h, a, b), lug(-h, -b, -a);
  // 销子两头露出来
  g.push(at(rodZ(0.0108, 0.0108, T.trackWidth, 6), h, 0.002, 0), at(rodZ(0.0165, 0.0165, 0.007, 8), h, 0.002, -T.trackWidth / 2));
  // 着地面：一道通长的主筋、一道矮筋，纵向短筋把它们连成一格一格的
  g.push(rib(0.028, 0.026, 0.013, -0.004, GROUND, -0.284, 0.284));
  g.push(rib(-0.034, 0.02, 0.011, -0.004, GROUND + 0.009, -0.284, 0.284));
  for (const z of [-0.279, -0.168, -0.056, 0.056, 0.168, 0.279]) g.push(span(-0.034, 0.03, GROUND + 0.009, -0.004, z - 0.0065, z + 0.0065));
  // 外端的环
  const loop = new THREE.TorusGeometry(0.017, 0.0055, 4, 7, Math.PI).rotateZ(-Math.PI / 2).rotateX(Math.PI / 2);
  g.push(at(plain(loop.rotateY(-Math.PI / 2)), -0.012, 0.004, 0.286));
  // 诱导齿：一块中空的高鳍
  g.push(horn(0.036, 0.017, TREAD - 0.006, TREAD + 0.08, -0.021, -0.007), horn(0.036, 0.017, TREAD - 0.006, TREAD + 0.08, 0.007, 0.021));
  g.push(at(brick(0.026, 0.05, 0.02), 0, TREAD + 0.018, 0));
  return { steel: dress(g), rubber: null };
}

/** 端部连接器的侧面轮廓：两头圆的小方块，套住相邻两块板的销 */
function capsule(len: number, r: number, depth: number): G {
  const s = new THREE.Shape();
  s.absarc(len / 2, 0, r, -Math.PI / 2, Math.PI / 2, false);
  s.absarc(-len / 2, 0, r, Math.PI / 2, (Math.PI * 3) / 2, false);
  return plain(new THREE.ExtrudeGeometry(s, { depth: depth - 0.008, bevelEnabled: true, bevelSize: 0.004, bevelThickness: 0.004, bevelOffset: -0.004, bevelSegments: 1, curveSegments: 5 }).translate(0, 0, -depth / 2 + 0.004));
}

function rubberLink(): { steel: G; rubber: G | null } {
  const p = TRACKS.rubber.pitch;
  const PIN = 0.054;
  const g: G[] = [],
    r: G[] = [];
  // 锻钢板身和两根销管
  g.push(span(-0.05, 0.05, -0.013, 0.017, -0.246, 0.246, 0.005));
  for (const s of [1, -1]) g.push(at(rodZ(0.0205, 0.0205, 0.492, 9), s * PIN, 0.001, 0), at(rodZ(0.012, 0.012, 0.585, 6), s * PIN, 0.001, 0));
  // 端部连接器：跨在这一块和下一块之间，主动轮的齿就卡在它们中间
  g.push(
    ...mirrored((s) => [
      at(capsule(p - 2 * PIN, 0.0245, 0.036), p / 2, 0.001, s * 0.27),
      at(rodY(0.009, 0.009, 0.012, 6), p / 2, -0.026, s * 0.27),
      at(box(0.03, 0.02, 0.01, 0.003), p / 2, 0.001, s * 0.289),
    ]),
  );
  // 诱导齿：两片鳍夹一道槽，顶上封口
  g.push(horn(0.041, 0.02, 0.012, TREAD + 0.082, -0.024, -0.009), horn(0.041, 0.02, 0.012, TREAD + 0.082, 0.009, 0.024), at(box(0.034, 0.012, 0.024, 0.003), 0, TREAD + 0.073, 0));
  // 着地胶块：左右各一块，用螺栓固定，磨旧了换掉
  r.push(
    ...mirrored((s) => [
      prism([[-0.056, -0.011], [0.056, -0.011], [0.05, GROUND], [-0.05, GROUND]].reverse() as XY[], Math.min(s * 0.016, s * 0.242), Math.max(s * 0.016, s * 0.242), 0.005),
      at(box(0.09, 0.007, 0.165, 0.003), 0, 0.02, s * 0.135),
    ]),
  );
  g.push(...mirrored((s) => [0.075, 0.183].map((z) => at(rodY(0.0085, 0.0085, 0.004, 6), 0, GROUND + 0.001, s * z))));
  return { steel: dress(g), rubber: dress(r) };
}

export const linkGeometry = (k: TrackKind) => (k === 'steel' ? steelLink() : rubberLink());

/** 主动轮。有一个齿正朝上（+y），转角要按它来对。 */
export function sprocketGeometry(k: TrackKind): G {
  const { teeth: n, pitch, ring } = TRACKS[k];
  const R = (pitch * n) / (2 * Math.PI);
  const parts: G[] = [];
  const s = new THREE.Shape();
  const step = (2 * Math.PI) / n;
  const P = (a: number, r: number) => [Math.cos(a) * r, Math.sin(a) * r] as const;
  for (let i = 0; i < n; i++) {
    const a = Math.PI / 2 + i * step;
    // 齿根圆弧、斜齿面、平齿顶
    const pts = [P(a - step * 0.5, R - 0.034), P(a - step * 0.3, R - 0.028), P(a - step * 0.17, R + 0.004), P(a - step * 0.09, R + 0.026), P(a + step * 0.09, R + 0.026), P(a + step * 0.17, R + 0.004), P(a + step * 0.3, R - 0.028)];
    pts.forEach(([x, y], j) => (i || j ? s.lineTo(x, y) : s.moveTo(x, y)));
  }
  s.closePath();
  const hole = new THREE.Path();
  hole.absarc(0, 0, R - 0.085, 0, Math.PI * 2, true);
  s.holes.push(hole);
  for (const z of [ring, -ring]) {
    const g = new THREE.ExtrudeGeometry(s, { depth: 0.026, bevelEnabled: true, bevelSize: 0.004, bevelThickness: 0.004, bevelOffset: -0.004, bevelSegments: 1, curveSegments: 10 });
    parts.push(at(plain(g), 0, 0, z - 0.013));
    // 齿圈螺栓
    for (let i = 0; i < n; i++) {
      const a = (i + 0.5) * step;
      parts.push(at(rodZ(0.0105, 0.0105, 0.05, 6), Math.cos(a) * (R - 0.06), Math.sin(a) * (R - 0.06), z));
    }
  }
  // 轮毂：外侧一张带减重孔的碟形盘
  const disc = new THREE.Shape();
  disc.absarc(0, 0, R - 0.08, 0, Math.PI * 2, false);
  for (let i = 0; i < 6; i++) {
    const h = new THREE.Path(),
      a = ((i + 0.5) * Math.PI) / 3;
    h.absarc(Math.cos(a) * 0.15, Math.sin(a) * 0.15, 0.03, 0, Math.PI * 2, true);
    disc.holes.push(h);
  }
  const z = Math.min(ring, 0.215);
  parts.push(at(plain(new THREE.ExtrudeGeometry(disc, { depth: 0.02, bevelEnabled: false, curveSegments: 18 })), 0, 0, z - 0.03));
  parts.push(rodZ(R - 0.095, R - 0.095, 2 * ring - 0.02, 32));
  parts.push(at(rodZ(0.085, 0.105, 0.08, 24), 0, 0, z + 0.02), at(rodZ(0.05, 0.06, 0.03, 18), 0, 0, z + 0.07));
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    parts.push(at(rodZ(0.01, 0.01, 0.02, 6), Math.cos(a) * 0.075, Math.sin(a) * 0.075, z + 0.064));
  }
  return dress(parts);
}
