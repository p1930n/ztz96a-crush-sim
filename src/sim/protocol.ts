import type { DriveInput } from './tank';
import type { SceneConfig, SimEvent } from './world';
import { World } from './world';

/** 每个节点传 5 个数：x y z 损伤 脏污 */
export const NODE_STRIDE = 5;
export const TANK_FLOATS = 64;

export interface FrameStats {
  time: number;
  speed: number;
  pitch: number;
  roll: number;
  /** 左右履带压在车上的力、车底压在车上的力（N） */
  track: [number, number];
  hull: number;
  /** 每辆车残骸高度（m） */
  height: number[];
  /** 每辆车现在的 x、z、朝向 */
  center: [number, number, number][];
  /** 这一帧塑性变形功率（W）与断裂数 */
  power: number;
  broken: number;
  energy: number;
  contacts: number;
  engineLoad: number;
  computeMs: number;
}

export interface Frame {
  buffer: ArrayBuffer;
  dirty: boolean[];
  events: SimEvent[];
  stats: FrameStats;
}

export type ToWorker = { t: 'init'; cfg: SceneConfig } | { t: 'step'; n: number; input: DriveInput; buffer?: ArrayBuffer };
export type FromWorker = { t: 'ready'; frame: Frame } | { t: 'frame'; frame: Frame };

/** 仿真核心的薄封装：工作线程和主线程回退共用。 */
export class SimCore {
  private world: World;
  private lastE = 0;
  private lastB = 0;
  private first = true;

  constructor(cfg: SceneConfig) {
    this.world = new World(cfg);
  }

  step(n: number, input: DriveInput, reuse?: ArrayBuffer): Frame {
    const w = this.world;
    const t0 = performance.now();
    if (n > 0) w.step(n, input);
    const { body, tank, cars } = w;
    const size = 4 * (TANK_FLOATS + body.n * NODE_STRIDE);
    const buffer = reuse && reuse.byteLength === size ? reuse : new ArrayBuffer(size);
    const out = new Float32Array(buffer);
    out.set([tank.x, tank.y, tank.z, ...tank.q, tank.travel[0], tank.travel[1], tank.belt[0], tank.belt[1]], 0);
    for (let k = 0; k < 12; k++) {
      out[16 + k] = tank.lift(k);
      out[32 + k] = tank.load[k];
    }
    const dirty = cars.map((c) => c.awake || this.first);
    const was = this.first;
    this.first = false;
    cars.forEach((c, i) => {
      if (!dirty[i]) return;
      for (let k = c.build.range.n0; k < c.build.range.n1; k++) {
        const o = TANK_FLOATS + k * NODE_STRIDE;
        out[o] = body.p[3 * k];
        out[o + 1] = body.p[3 * k + 1];
        out[o + 2] = body.p[3 * k + 2];
        out[o + 3] = Math.min(1, body.damage[k]);
        out[o + 4] = body.dirt[k];
      }
    });
    // 砖墙的节点排在所有车后面，dirty 也多一项
    if (w.wall) {
      const { build } = w.wall;
      dirty.push(w.wall.awake || was);
      if (w.wall.awake || was)
        for (let k = build.range.n0; k < build.n1; k++) {
          const o = TANK_FLOATS + k * NODE_STRIDE;
          for (let a = 0; a < 3; a++) out[o + a] = body.p[3 * k + a];
        }
    }
    const dt = Math.max(1e-4, n / 900);
    const stats: FrameStats = {
      time: w.time,
      speed: tank.speed,
      pitch: tank.pitch,
      roll: tank.roll,
      track: [tank.carForce[0], tank.carForce[1]],
      hull: tank.hullForce,
      height: cars.map((_, i) => w.carHeight(i)),
      center: cars.map((c) => {
        const p = w.center(c);
        return [p.x, p.z, p.yaw];
      }),
      power: (body.dissipated - this.lastE) / dt,
      broken: body.broken - this.lastB,
      energy: body.dissipated,
      contacts: cars.reduce((a, c) => a + (c.awake ? c.contacts : 0), 0),
      engineLoad: Math.min(1, (Math.abs(tank.driveForce[0] * tank.belt[0]) + Math.abs(tank.driveForce[1] * tank.belt[1])) / 3e5),
      computeMs: performance.now() - t0,
    };
    this.lastE = body.dissipated;
    this.lastB = body.broken;
    return { buffer, dirty, events: w.events.splice(0), stats };
  }
}
