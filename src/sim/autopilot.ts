/** 自动驾驶：直接压过去，或者开到车顶上停稳、原地转一圈再开下来。 */
import type { DriveInput } from './tank';

export type Plan = 'pass' | 'spin';

export interface Pose {
  /** 仿真时间 (s) */
  time: number;
  x: number;
  z: number;
  yaw: number;
  /** 被压的车现在的中心（车会被推着走，要跟着它） */
  carX: number;
  carZ: number;
}

const clamp = (v: number, m: number) => Math.max(-m, Math.min(m, v));
const wrap = (a: number) => a - Math.round(a / (2 * Math.PI)) * 2 * Math.PI;
/** 开到场地两头这么远就停 */
const END = 9.5;

export class Autopilot {
  phase: 'approach' | 'hold' | 'spin' | 'settle' | 'leave' = 'approach';
  /** 已经转过的角度（弧度，正值） */
  turned = 0;
  private lastYaw = 0;
  private since = 0;
  private dz = 0;

  /** dir：1 朝 +x 开，-1 倒车 */
  constructor(
    readonly dir: 1 | -1,
    readonly plan: Plan,
  ) {}

  /** 返回这一刻的操纵输入；整套动作做完返回 null。 */
  drive(p: Pose, speedLimit: number): DriveInput | null {
    if (this.phase === 'approach' && this.plan === 'pass') this.phase = 'leave';
    switch (this.phase) {
      case 'approach': {
        const left = (p.carX - p.x) * this.dir;
        if (left < 0.12) return this.enter('hold', p);
        // 快到车顶正上方时收油，免得冲过头
        return this.along(p, Math.min(speedLimit, 0.7 + 1.1 * Math.max(0, left - 0.3)));
      }
      case 'hold':
        if (p.time - this.since < 0.9) return this.stop();
        this.dz = p.z - p.carZ;
        this.lastYaw = p.yaw;
        this.enter('spin', p);
        return this.spin(p);
      case 'spin':
        return this.spin(p);
      case 'settle':
        if (p.time - this.since < 0.8) return this.stop();
        this.phase = 'leave';
        return this.along(p, speedLimit);
      case 'leave':
        return p.x * this.dir > END ? null : this.along(p, speedLimit);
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

  /** 把车头摆正、压着中线走 */
  private along(p: Pose, speedLimit: number): DriveInput {
    return { throttle: this.dir, steer: clamp(wrap(p.yaw) * 1.6 - p.z * 0.35 * this.dir, 0.5), brake: false, speedLimit };
  }

  /** 两条履带反转；转的同时轻微前后找位置，不让坦克从车上滑下来 */
  private spin(p: Pose): DriveInput {
    this.turned += Math.abs(wrap(p.yaw - this.lastYaw));
    this.lastYaw = p.yaw;
    const full = this.turned > 2 * Math.PI - 0.12;
    if ((full && Math.abs(wrap(p.yaw)) < 0.2) || this.turned > 3 * Math.PI) return this.enter('settle', p);
    const ex = p.carX - p.x,
      ez = p.carZ + this.dz - p.z;
    const ahead = ex * Math.cos(p.yaw) - ez * Math.sin(p.yaw);
    return { throttle: clamp(ahead * 1.2, 0.7), steer: this.dir, brake: false, speedLimit: 1 };
  }
}
