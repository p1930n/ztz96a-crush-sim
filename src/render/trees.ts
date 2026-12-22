/** 树：叶片贴图是现画的一簇簇小叶子，树冠由很多片插在一起。 */
import * as THREE from 'three';
import { at, bar, merge, rodY } from './shapes';

/** x、地面高、z、大小 */
export type Spot = [number, number, number, number];

export function plant(scene: THREE.Scene, spots: Spot[], kinds: number, leaves: number, rnd: () => number) {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const x = c.getContext('2d')!;
  x.translate(128, 128);
  for (let i = 0; i < 330; i++) {
    const a = rnd() * 6.283,
      r = 118 * rnd() ** 0.62,
      l = 5 + rnd() * 7,
      k = 62 + rnd() * 120;
    x.save();
    x.translate(Math.cos(a) * r, Math.sin(a) * r);
    x.rotate(rnd() * 6.283);
    x.fillStyle = `rgb(${k * 0.86},${k},${k * 0.52})`;
    x.beginPath();
    x.ellipse(0, 0, l, l * 0.42, 0, 0, 7);
    x.fill();
    x.restore();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const bark = new THREE.MeshStandardMaterial({ color: 0x4a3f33, roughness: 0.95 });
  const leaf = new THREE.MeshStandardMaterial({ map: tex, alphaTest: 0.4, alphaToCoverage: true, vertexColors: true, side: THREE.DoubleSide, roughness: 0.8, color: 0x8f9468 });
  leaf.onBeforeCompile = (s) => {
    // 正反两面都按树冠的朝向受光，再透一点光
    s.fragmentShader = s.fragmentShader
      .replace('#include <normal_fragment_begin>', 'vec3 normal = normalize(vNormal); vec3 nonPerturbedNormal = normal;')
      .replace('#include <map_fragment>', '#include <map_fragment>\ndiffuseColor.a *= 1.0 + max(0.0, 0.25 * log2(max(1.0, 256.0 * max(length(dFdx(vMapUv)), length(dFdy(vMapUv))))));');
  };
  for (let k = 0; k < kinds; k++) {
    const tall = 7.5 + 2.5 * k,
      wide = [2.7, 3.4, 2.0][k];
    const p: number[] = [],
      n: number[] = [],
      u: number[] = [],
      c: number[] = [];
    const A = new THREE.Vector3(),
      B = new THREE.Vector3(),
      N = new THREE.Vector3();
    for (let i = 0; i < leaves; i++) {
      N.randomDirection().set(rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1).normalize();
      const rr = 0.45 + 0.55 * Math.cbrt(rnd());
      const lump = 1 + 0.25 * Math.sin(N.x * 5 + k * 9) * Math.sin(N.z * 5 + N.y * 4 + 2);
      const o = [N.x * wide * rr * lump, tall * 0.62 + N.y * tall * 0.36 * rr * lump, N.z * wide * rr * lump];
      A.set(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize();
      B.set(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).cross(A).normalize();
      const w = 0.42 + rnd() * 0.46;
      // 树冠里头暗、外头亮，每簇深浅不一
      const deep = Math.max(0, (rr - 0.45) / 0.55),
        shade = (0.22 + 0.78 * deep ** 1.5) * (0.75 + 0.5 * rnd()) * (0.8 + 0.2 * N.y),
        hue = rnd() * 0.25;
      N.y = N.y * 0.8 + 0.35;
      N.normalize();
      for (const [s, t] of [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]]) {
        p.push(o[0] + (A.x * s + B.x * t) * w, o[1] + (A.y * s + B.y * t) * w, o[2] + (A.z * s + B.z * t) * w);
        n.push(N.x + (A.x * s + B.x * t) * 0.45, N.y + (A.y * s + B.y * t) * 0.45, N.z + (A.z * s + B.z * t) * 0.45);
        c.push(shade * (1 + hue), shade, shade * (1 - hue));
        u.push((s + 1) / 2, (t + 1) / 2);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(u, 2));
    const trunk = merge([at(rodY(0.1, 0.2, tall * 0.7, 6), 0, tall * 0.35, 0), bar([0, tall * 0.4, 0], [wide * 0.4, tall * 0.62, 0.3], 0.07, 5), bar([0, tall * 0.45, 0], [-wide * 0.35, tall * 0.7, -0.4], 0.07, 5)]);
    const mine = spots.filter((_, i) => i % kinds === k);
    const a = new THREE.InstancedMesh(g, leaf, mine.length),
      b = new THREE.InstancedMesh(trunk, bark, mine.length);
    const m = new THREE.Matrix4(),
      q = new THREE.Quaternion(),
      col = new THREE.Color();
    mine.forEach(([px, py, pz, s], i) => {
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd() * 6.283);
      m.compose(new THREE.Vector3(px, py, pz), q, new THREE.Vector3(s, s * (0.9 + rnd() * 0.25), s));
      a.setMatrixAt(i, m);
      b.setMatrixAt(i, m);
      a.setColorAt(i, col.setRGB(0.75 + rnd() * 0.45, 0.8 + rnd() * 0.3, 0.7 + rnd() * 0.4));
    });
    scene.add(a, b);
  }
}
