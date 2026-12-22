/** 自动驾驶：直接压过、压住停留、来回碾，或者开到车顶上原地转，最后开下来。 */
import { TANK } from '../spec';
import type { DriveInput } from './tank';

export type Plan = 'pass' | 'stay' | 'rock' | 'spin';

export interface PlanOptions {
  /** 压住停留多少秒 */
  stay: number;
  /** 来回碾几趟，单程算一趟 */
  trips: number;
  /** 原地转几圈，可以是半圈 */
  turns: number;
  /** 1 右转，-1 左转 */
  side: 1 | -1;
  /** 转的时候履带的线速度 (m/s) */
  pivot: number;
  /** 只动一条履带，另一条刹住当支点 */
  single: boolean;
}
export const DEFAULTS: PlanOptions = { stay: 10, trips: 4, turns: 1, side: 1, pivot: TANK.pivotSpeed, single: false };

export interface Pose {
  /** 仿真时间 (s) */
  time: number;
  x: number;
  z: number;
  yaw: number;
  /** 被压的车现在的中心（车会被推着走，要跟着它） */
  carX: number;
  carZ: number;
  /** 坦克和最近一辆车在前后方向上还隔多远 (m)，已经压上去就是负数 */
  gap: number;
  /** 好几辆车时，最外面那辆离中心多远 (m) */
  spread: number;
}

const clamp = (v: number, m: number) => Math.max(-m, Math.min(m, v));
const wrap = (a: number) => a - Math.round(a / (2 * Math.PI)) * 2 * Math.PI;
/** 开到场地两头这么远就停 */
const END = 9.5;
/** 来回碾时车体中心越过车中心多远掉头：最后一个负重轮还压在车上 */
const ROCK = 2.6;
/** 离车还远时至少开这么快 (m/s) */
const CRUISE = 2.2;

export class Autopilot {
  phase: 'approach' | 'hold' | 'rock' | 'spin' | 'settle' | 'leave' = 'approach';
  /** 已经转过的角度（弧度，正值） */
  turned = 0;
  /** 来回碾已经走完几趟 */
  trip = 0;
  /** 停留还剩几秒 */
  remain = 0;
  readonly opt: PlanOptions;
  /** 1 前进，-1 倒车 */
  private dir: 1 | -1;
  /** 车头要对准的方向：0 朝 +x，π 朝 -x */
  private heading: 0 | number;
  private lastYaw = 0;
  private since = 0;
  /** 旋转支点相对车中心的位置 */
  private px = 0;
  private pz = 0;

  constructor(
    dir: 1 | -1,
    readonly plan: Plan,
    opt: Partial<PlanOptions> = {},
    yaw = 0,
  ) {
    this.dir = dir;
    this.opt = { ...DEFAULTS, ...opt };
    this.heading = Math.cos(yaw) < 0 ? Math.PI : 0;
  }

  /** 沿世界 x 轴的行进方向 */
  private get way(): number {
    return this.dir * (this.heading ? -1 : 1);
  }

  /** 返回这一刻的操纵输入；整套动作做完返回 null。 */
  drive(p: Pose, speedLimit: number): DriveInput | null {
    if (this.phase === 'approach' && this.plan === 'pass') this.phase = 'leave';
    if (this.phase === 'approach' && this.plan === 'rock') this.phase = 'rock';
    switch (this.phase) {
      case 'approach': {
        const left = (p.carX - p.x) * this.way;
        if (left < 0.12) return this.enter('hold', p);
        // 快到车顶正上方时收油，免得冲过头
        return this.along(p, Math.min(this.pace(p, speedLimit), 0.7 + 1.1 * Math.max(0, left - 0.3)));
      }
      case 'hold': {
        this.remain = (this.plan === 'stay' ? this.opt.stay : 0.9) - (p.time - this.since);
        if (this.remain > 0) return this.stop();
        if (this.plan === 'stay') {
          this.phase = 'leave';
          return this.along(p, speedLimit);
        }
        const [x, z] = this.pivotAt(p);
        this.px = x - p.carX;
        this.pz = z - p.carZ;
        // 从车的正上方开始转；单边转时支点就留在履带现在压着的地方
        if (!this.opt.single) this.px = 0;
        this.lastYaw = p.yaw;
        this.enter('spin', p);
        return this.spin(p);
      }
      case 'rock': {
        if ((p.x - p.carX) * this.way > ROCK + p.spread) {
          this.trip++;
          if (this.trip >= this.opt.trips) this.phase = 'leave';
          else this.dir = this.dir > 0 ? -1 : 1;
        }
        return this.along(p, this.pace(p, speedLimit));
      }
      case 'spin':
        return this.spin(p);
      case 'settle':
        if (p.time - this.since < 0.8) return this.stop();
        this.phase = 'leave';
        return this.along(p, speedLimit);
      case 'leave':
        return p.x * this.way > END ? null : this.along(p, this.pace(p, speedLimit));
    }
  }

  private enter(phase: Autopilot['phase'], p: Pose): DriveInput {
    this.phase = phase;
    this.since = p.time;
    return this.stop();
  }

  private stop(): DriveInput {
    return { throttle: 0, steer: 0, brake: true, speedLimit: 1 };
  }

  /** 还没挨着车时不用慢慢磨：先快点开到跟前，再降到设定车速 */
  private pace(p: Pose, limit: number): number {
    return Math.max(limit, Math.min(CRUISE, limit + 1.1 * Math.max(0, p.gap - 0.4)));
  }

  /** 把车头摆正、压着中线走 */
  private along(p: Pose, speedLimit: number): DriveInput {
    return { throttle: this.dir, steer: clamp(wrap(p.yaw - this.heading) * 1.6 - p.z * 0.35 * this.way, 0.5), brake: false, speedLimit };
  }

  /** 旋转支点：两条履带反转时是车体中心，单边转时是被刹住的那条履带的中心 */
  private pivotAt(p: Pose): [number, number] {
    const lz = this.opt.single ? this.opt.side * TANK.trackCenter : 0;
    return [p.x + Math.sin(p.yaw) * lz, p.z + Math.cos(p.yaw) * lz];
  }

  /** 转的同时轻微前后找位置，不让坦克从车上滑下来 */
  private spin(p: Pose): DriveInput {
    const { turns, side, pivot, single } = this.opt;
    this.turned += Math.abs(wrap(p.yaw - this.lastYaw));
    this.lastYaw = p.yaw;
    const goal = this.heading + (turns % 1 ? Math.PI : 0);
    const all = turns * 2 * Math.PI;
    if ((this.turned > all - 0.12 && Math.abs(wrap(p.yaw - goal)) < 0.2) || this.turned > all + Math.PI) {
      if (turns % 1) this.heading = this.heading ? 0 : Math.PI;
      return this.enter('settle', p);
    }
    const [x, z] = this.pivotAt(p);
    const ex = p.carX + this.px - x,
      ez = p.carZ + this.pz - z;
    const fix = clamp((ex * Math.cos(p.yaw) - ez * Math.sin(p.yaw)) * 1.2, Math.min(0.7, 0.7 * pivot));
    const inner = single ? 0 : -pivot;
    return { throttle: 0, steer: side, brake: false, speedLimit: 1, belts: side > 0 ? [pivot + fix, inner + fix] : [inner + fix, pivot + fix] };
  }
}

/** 由坦克和各辆车的位置算出自动驾驶要看的量。l、w 是车长和车宽。 */
export function poseOf(time: number, t: { x: number; z: number; yaw: number }, cars: { x: number; z: number; yaw: number; l: number; w: number }[]): Pose {
  const n = Math.max(1, cars.length);
  const carX = cars.reduce((s, c) => s + c.x, 0) / n,
    carZ = cars.reduce((s, c) => s + c.z, 0) / n;
  let gap = Infinity,
    spread = 0;
  for (const c of cars) {
    const half = (Math.abs(Math.cos(c.yaw)) * c.l + Math.abs(Math.sin(c.yaw)) * c.w) / 2;
    gap = Math.min(gap, Math.abs(c.x - t.x) - TANK.hullLength / 2 - half);
    spread = Math.max(spread, Math.abs(c.x - carX));
  }
  return { time, x: t.x, z: t.z, yaw: t.yaw, carX, carZ, gap: cars.length ? gap : 0, spread };
}
