/** 把坦克和若干辆车放进同一个世界，按固定子步推进，并收集给画面和声音用的事件。 */
import { CAR, CLEAT, SUBSTEP, TRACKS, type TrackKind } from '../spec';
import { buildCar, type CarBuild, type Placement } from './car';
import { BlockContacts, buildWall, type WallBuild, type WallSpec } from './rubble';
import { PAIR_EVERY, SoftBody, SoftBuilder } from './softbody';
import { Cleats, Tank, type DriveInput } from './tank';

export interface SceneConfig {
  cars: Placement[];
  tank: Placement;
  /** 车身网格尺寸（米），越小越细 */
  spacing: number;
  /** 车后面的砖墙；没有就不建 */
  wall?: WallSpec;
  /** 履带对地面的附着系数，不给就按干硬地面 */
  ground?: number;
  /** 装哪种履带，不给就是全钢的 */
  tracks?: TrackKind;
}

export type SimEvent =
  | { type: 'shatter'; car: number; panel: number; pos: number[] }
  | { type: 'crack'; car: number; panel: number }
  | { type: 'burst'; car: number; wheel: number; pos: [number, number, number] }
  | { type: 'wake'; car: number }
  /** 履带齿撕开铁皮（torn）或高速刮过钢件：位置、齿的速度 */
  | { type: 'rip'; torn: boolean; pos: [number, number, number]; vel: [number, number, number] }
  /** 灰缝断裂：位置和断了几处 */
  | { type: 'brick'; pos: [number, number, number]; n: number };

export interface WallState {
  build: WallBuild;
  contacts: BlockContacts;
  awake: boolean;
  still: number;
  /** 上一帧还连着的灰缝 */
  held: Uint8Array;
}

export interface CarState {
  build: CarBuild;
  place: Placement;
  awake: boolean;
  touched: boolean;
  still: number;
  cracked: Set<number>;
  shattered: Set<number>;
  burst: boolean[];
  contacts: number;
  /** 节点最多的那个车身簇，用它的姿态代表整车朝向 */
  frame: number;
}

const BLOCK_REACH = 0.2;

/** 两个水平矩形是否相交（分离轴）。 */
function overlap(a: Placement, al: number, aw: number, b: Placement, bl: number, bw: number): boolean {
  const ax = [Math.cos(a.yaw), -Math.sin(a.yaw)],
    bx = [Math.cos(b.yaw), -Math.sin(b.yaw)];
  const dx = b.x - a.x,
    dz = b.z - a.z;
  for (const [ux, uz] of [ax, [-ax[1], ax[0]], bx, [-bx[1], bx[0]]]) {
    const ra = al * Math.abs(ux * ax[0] + uz * ax[1]) + aw * Math.abs(-ux * ax[1] + uz * ax[0]);
    const rb = bl * Math.abs(ux * bx[0] + uz * bx[1]) + bw * Math.abs(-ux * bx[1] + uz * bx[0]);
    if (Math.abs(dx * ux + dz * uz) > ra + rb) return false;
  }
  return true;
}

export class World {
  readonly body: SoftBody;
  readonly cars: CarState[];
  readonly tank: Tank;
  readonly wall: WallState | null = null;
  readonly events: SimEvent[] = [];
  readonly cleats: Cleats;
  time = 0;
  private tick = 0;
  private hRest0: Float64Array;

  constructor(cfg: SceneConfig) {
    const b = new SoftBuilder();
    this.cars = cfg.cars.map((place) => ({
      build: buildCar(b, cfg.spacing, place),
      place,
      awake: false,
      touched: false,
      still: 0,
      cracked: new Set<number>(),
      shattered: new Set<number>(),
      burst: [false, false, false, false],
      contacts: 0,
      frame: 0,
    }));
    const wall = cfg.wall ? buildWall(b, cfg.wall) : null;
    this.body = new SoftBody(b);
    if (wall) this.wall = { build: wall, contacts: new BlockContacts(wall), awake: false, still: 0, held: new Uint8Array(wall.range.b1 - wall.range.b0).fill(1) };
    for (const c of this.cars) {
      const { c0, c1 } = c.build.range;
      c.frame = c0;
      for (let i = c0; i < c1; i++) if (b.clusters[i].nodes.length > b.clusters[c.frame].nodes.length) c.frame = i;
    }
    this.hRest0 = this.body.hR.slice();
    this.cleats = this.bite(TRACKS[cfg.tracks ?? 'steel'].bite);
    this.tank = new Tank(cfg.tank.x, cfg.tank.z, cfg.tank.yaw);
    if (cfg.ground) this.tank.ground = cfg.ground;
    if (cfg.tracks) this.tank.tracks = cfg.tracks;
    this.settle();
  }

  /** 外板和车身内部的钢板能被履带齿勾住；发动机勾不住但会刮出火星；玻璃、轮胎都不行 */
  private bite(k: number): Cleats {
    const { body } = this;
    const c = new Cleats(body, k < 1);
    for (const { build } of this.cars) {
      for (const s of build.blocks) if (s.name === 'engine' || s.name === 'gearbox') for (const t of s.tris) for (const i of t) c.hold[i] = -1;
      for (const s of build.sheets) for (const t of s.tris) for (const i of t) c.hold[i] = CLEAT.steel * k;
      for (const { def, range } of build.panels)
        if (def.material === 'paint') c.hold.fill((def.name.startsWith('bumper') ? CLEAT.plastic : CLEAT.steel) * k, range.n0, range.n1);
    }
    return c;
  }

  /** 先让车在自重下沉降到静止，免得第一次被碰到时先抖一下。 */
  private settle() {
    const { body } = this;
    const N = 420;
    for (const c of this.cars) {
      const r = c.build.range;
      for (let i = 0; i < N; i++) {
        if (i % PAIR_EVERY === 0) body.buildPairs([r]);
        body.predict(r, SUBSTEP);
        body.solve(r, i);
        body.solvePairs();
        body.ground(r, CAR.muGround);
        body.finish(r, SUBSTEP);
        const k = i < N * 0.8 ? 0.985 : 0.9;
        for (let j = 3 * r.n0; j < 3 * r.n1; j++) body.v[j] *= k;
      }
      body.v.fill(0, 3 * r.n0, 3 * r.n1);
    }
    body.damage.fill(0);
    body.dissipated = 0;
    body.broken = 0;
  }

  step(n: number, input: DriveInput) {
    const { body, tank, cars, wall } = this;
    for (let s = 0; s < n; s++, this.tick++) {
      if (this.tick % 30 === 0) this.updateSleep();
      const active = cars.filter((c) => c.awake);
      if (this.tick % PAIR_EVERY === 0 && active.length) body.buildPairs(active.map((c) => c.build.range));
      if (this.tick % 12 === 0) for (const c of active) if (c.contacts) tank.shear(body, c.build.range);
      if (this.tick % 45 === 0) for (const c of active) if (c.touched) body.detach(c.build.range);
      tank.step(input);
      let vmax = 0;
      for (const c of active) {
        const r = c.build.range;
        body.predict(r, SUBSTEP);
        body.solve(r, this.tick);
      }
      if (active.length) body.solvePairs();
      if (wall?.awake) {
        const r = wall.build.range;
        if (this.tick % PAIR_EVERY === 0) wall.contacts.broad(body, active.map((c) => c.build.range));
        body.predict(r, SUBSTEP);
        body.solve(r, this.tick);
        wall.contacts.solve(body);
        tank.collide(body, r);
        body.ground(r, 0.7);
        const v = body.finish(r, SUBSTEP);
        wall.still = v < 0.02 ? wall.still + 1 : 0;
      }
      for (const c of active) {
        const r = c.build.range;
        c.contacts = tank.collide(body, r, this.cleats);
        if (c.contacts) c.touched = true;
        body.ground(r, CAR.muGround);
        const v = body.finish(r, SUBSTEP);
        c.still = v < 0.03 && c.contacts === 0 ? c.still + 1 : 0;
        vmax = Math.max(vmax, v);
      }
      this.time += SUBSTEP;
    }
    for (let i = 0; i < cars.length; i++) if (cars[i].awake) this.checkBreakage(i);
    for (const rip of this.cleats.rips.splice(0)) this.events.push({ type: 'rip', ...rip });
    if (wall?.awake) this.checkWall(wall);
  }

  private checkWall(wall: WallState) {
    const { p, bOn, bA } = this.body;
    const { b0, b1 } = wall.build.range;
    let out: SimEvent & { type: 'brick' } = { type: 'brick', pos: [0, 0, 0], n: 0 };
    for (let i = b0; i < b1; i++) {
      if (bOn[i] || !wall.held[i - b0]) continue;
      wall.held[i - b0] = 0;
      const k = 3 * bA[i];
      // 离得远的断裂分开报，灰尘才不会都冒在一处
      if (out.n && Math.hypot(p[k] - out.pos[0], p[k + 1] - out.pos[1], p[k + 2] - out.pos[2]) > 0.5) {
        this.events.push(out);
        out = { type: 'brick', pos: [0, 0, 0], n: 0 };
      }
      if (!out.n) out.pos = [p[k], p[k + 1], p[k + 2]];
      out.n++;
    }
    if (out.n) this.events.push(out);
  }

  private updateSleep() {
    const t = this.tank;
    const tp: Placement = { x: t.x, z: t.z, yaw: t.yaw };
    const { wall } = this;
    if (wall?.awake) {
      if (wall.still > 700) wall.awake = false;
    } else if (wall) {
      const { p } = this.body;
      const face = wall.build.spec.x - 0.03;
      const moving = Math.abs(t.speed) > 0.02;
      let hit = moving && Math.abs(t.x - face) < 3.4 + BLOCK_REACH && Math.abs(t.z - wall.build.spec.z) < 6;
      for (const c of this.cars) if (c.awake && !hit) for (let i = c.build.range.n0; i < c.build.range.n1 && !hit; i += 3) hit = this.body.w[i] > 0 && p[3 * i] > face;
      if (hit) {
        wall.awake = true;
        wall.still = 0;
      }
    }
    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      if (c.awake) {
        if (c.still > 700) {
          c.awake = false;
          const r = c.build.range;
          this.body.v.fill(0, 3 * r.n0, 3 * r.n1);
        }
        continue;
      }
      const at = c.touched ? this.center(c) : c.place;
      const m = c.touched ? 0.7 : 0.2;
      let hit = overlap(tp, 3.2 + m, 1.72 + m, at, CAR.length / 2, CAR.width / 2);
      for (const o of this.cars) if (o !== c && o.awake && !hit) hit = overlap(this.center(o), CAR.length / 2 + 0.15, CAR.width / 2 + 0.15, at, CAR.length / 2, CAR.width / 2);
      if (hit && (Math.abs(t.speed) > 0.02 || !c.touched)) {
        c.awake = true;
        c.still = 0;
        this.events.push({ type: 'wake', car: i });
      }
    }
  }

  /** 车现在的中心和朝向（被推走、拧转之后也跟得上） */
  center(c: CarState): Placement {
    const { n0, n1 } = c.build.range;
    let x = 0,
      z = 0;
    for (let i = n0; i < n1; i += 7) {
      x += this.body.p[3 * i];
      z += this.body.p[3 * i + 2];
    }
    const k = Math.ceil((n1 - n0) / 7);
    return { x: x / k, z: z / k, yaw: c.place.yaw + this.body.clusters[c.frame].turn };
  }

  private checkBreakage(ci: number) {
    const { body } = this;
    const c = this.cars[ci];
    c.build.panels.forEach((p, pi) => {
      const mat = p.def.material;
      if (mat !== 'glass' && mat !== 'windshield') return;
      if (c.shattered.has(pi) || c.cracked.has(pi)) return;
      const r = p.range;
      let bad = 0;
      for (let i = r.e0; i < r.e1; i++) if (Math.abs(body.eL[i] / body.eL0[i] - 1) > 0.008) bad++;
      for (let i = r.h0; i < r.h1; i++) if (Math.abs(body.hR[i] - this.hRest0[i]) > 0.05) bad++;
      if (bad < 3) return;
      if (mat === 'glass') {
        // 钢化玻璃：整块碎成小颗粒
        c.shattered.add(pi);
        const pos: number[] = [];
        for (let i = r.n0; i < r.n1; i++) pos.push(body.p[3 * i], body.p[3 * i + 1], body.p[3 * i + 2]);
        body.removeNodes(r.n0, r.n1);
        this.events.push({ type: 'shatter', car: ci, panel: pi, pos });
      } else {
        // 夹层玻璃：开裂后由胶片连着，变软但不散
        c.cracked.add(pi);
        for (let i = r.h0; i < r.h1; i++) body.hS[i] = 0.06;
        for (let i = r.e0; i < r.e1; i++) body.eY[i] *= 3;
        this.events.push({ type: 'crack', car: ci, panel: pi });
      }
    });
    c.build.wheels.forEach((w, wi) => {
      if (c.burst[wi]) return;
      const at = (i: number, a: number) => body.p[3 * i + a];
      let low = 0;
      for (const [ring, rim] of [
        [w.ringIn, w.rimIn],
        [w.ringOut, w.rimOut],
      ])
        for (const t of ring) {
          let near = Infinity;
          for (const q of rim) near = Math.min(near, Math.hypot(at(t, 0) - at(q, 0), at(t, 1) - at(q, 1), at(t, 2) - at(q, 2)));
          if (near < 0.062) low++;
        }
      if (low < 2) return;
      c.burst[wi] = true;
      for (let i = w.spokes[0]; i < w.spokes[1]; i++) {
        body.bAl[i] *= 60;
        body.bF[i] *= 0.004;
        body.bMin[i] = 0.1;
      }
      for (let i = w.hoop[0]; i < w.hoop[1]; i++) {
        body.bF[i] *= 0.02;
        body.bMin[i] = 0.55;
      }
      this.events.push({ type: 'burst', car: ci, wheel: wi, pos: [at(w.hubOut, 0), at(w.hubOut, 1), at(w.hubOut, 2)] });
    });
  }

  /** 车身残骸高度：外板节点高度的 92 分位。被履带卷走、离开车身的铁皮不算。 */
  carHeight(ci: number): number {
    const { p, w } = this.body;
    const on: number[] = [];
    for (const { range } of this.cars[ci].build.panels) for (let i = range.n0; i < range.n1; i++) if (w[i] > 0) on.push(i);
    const mid = (k: number) => on.map((i) => p[3 * i + k]).sort((x, y) => x - y)[on.length >> 1];
    const x = mid(0),
      z = mid(2);
    const ys = on
      .filter((i) => Math.hypot(p[3 * i] - x, p[3 * i + 2] - z) < 0.5 * CAR.length)
      .map((i) => p[3 * i + 1])
      .sort((x, y) => x - y);
    return ys[Math.floor(ys.length * 0.92)] ?? 0;
  }
}
