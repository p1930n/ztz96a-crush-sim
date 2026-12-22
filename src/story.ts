/**
 * 第二场“夜院”的剧本：只决定坦克每一刻怎么开、炮指哪儿。
 * 车怎么变形、墙怎么倒，全由物理算出来，这里不安排。
 */
import type { SceneConfig } from './sim/world';
import type { DriveInput } from './sim/tank';

/** 场地布置（米）。车尾顶着墙，车头朝 -x，坦克从 -x 那头开过来。 */
export const YARD = {
  /** 院墙内侧面 */
  wall: 2.42,
  /** 院子两侧墙面、院口所在的 x、街对面的墙 */
  left: -6.2,
  right: 4.4,
  mouth: -14,
  street: -27,
  /** 坦克走的中线：右侧履带正对着车 */
  lane: -1.05,
  height: 2.4,
};
export const yardConfig = (spacing: number): SceneConfig => ({
  cars: [{ x: 0, z: 0, yaw: Math.PI }],
  tank: { x: -20, z: -17, yaw: -Math.PI / 2 },
  spacing,
  wall: { x: YARD.wall, z: -0.5, width: 7, rows: 6 },
  ground: 0.5, // [估算] 夜里地是湿的
});

export type Beat = 'far' | 'enter' | 'aim' | 'stare' | 'lift' | 'touch' | 'bump' | 'back' | 'press' | 'edge' | 'claw' | 'cave' | 'grind' | 'through' | 'over' | 'return' | 'after' | 'again' | 'stay' | 'leave' | 'end';

export interface Seen {
  time: number;
  x: number;
  z: number;
  yaw: number;
  speed: number;
  /** 压着车的接触点数 */
  contacts: number;
  /** 车现在多高 */
  height: number;
}
export interface Order {
  input: DriveInput;
  /** 炮口要对准的世界坐标；null 表示炮塔回正、炮管抬高 */
  aim: [number, number, number] | null;
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
/** 刨三下，每下多久（秒） */
const CLAW = [0.6, 0.6, 1];
const belts = (l: number, r: number): DriveInput => ({ throttle: 0, steer: 0, brake: false, speedLimit: 1, belts: [l, r] });
const wrap = (a: number) => a - Math.round(a / (2 * Math.PI)) * 2 * Math.PI;
/** 进院的路线：沿街开过来，绕半径 7 m 的弯拐进院子 */
const R = 7;
const TURN = { x: -13, z: YARD.lane - R };

export class Story {
  beat: Beat = 'far';
  private since: number | null = null;
  private h0 = 0;
  private from = 0;
  /** 刨了几下、正在做哪一步、这一步从什么时候开始 */
  dug = 0;
  move: 'dig' | 'hold' | 'square' = 'dig';
  private mark = 0;
  /** 眼下沿哪条线走（坦克中心的 z） */
  private line = YARD.lane;

  /** 这一段演了多久 */
  elapsed(t: number) {
    return this.since === null ? 0 : t - this.since;
  }
  private go(b: Beat, s: Seen) {
    this.beat = b;
    this.since = s.time;
    this.from = s.x;
  }

  drive(s: Seen): Order {
    this.since ??= s.time;
    if (!this.h0) this.h0 = s.height;
    const t = this.elapsed(s.time);
    const glass: [number, number, number] = [-0.6, 1.16, 0];
    const stop: Order = { input: { throttle: 0, steer: 0, brake: true, speedLimit: 1 }, aim: null };
    const roll = (v: number, aim: Order['aim'] = null): Order => ({ input: this.lane(s, v), aim });
    switch (this.beat) {
      case 'far':
        // 先只听见声音
        if (t < 4) return stop;
        this.go('enter', s);
        return this.arrive(s);
      case 'enter':
        if (s.x > -12.5 && Math.abs(wrap(s.yaw)) < 0.12) this.go('aim', s);
        return this.arrive(s);
      case 'aim': {
        // 开到炮口离挡风玻璃一米左右停下
        const left = -8.55 - s.x;
        if (left < 0.03) {
          this.go('stare', s);
          return { ...stop, aim: glass };
        }
        return roll(Math.min(1.5, 0.18 + left * 0.8), glass);
      }
      case 'stare':
        if (t > 6.5) this.go('lift', s);
        return { ...stop, aim: glass };
      case 'lift':
        if (t > 3.2) this.go('touch', s);
        return stop;
      case 'touch':
        if (s.contacts > 0) {
          this.go('bump', s);
          return stop;
        }
        return roll(clamp((-5.6 - s.x) * 0.5, 0.2, 0.7));
      case 'bump':
        if (t > 3) this.go('back', s);
        return stop;
      case 'back':
        if (s.x < this.from - 0.35 || t > 4) {
          if (t > 4.2) this.go('press', s);
          return stop;
        }
        return roll(-0.25);
      case 'press':
        // 履带爬上引擎盖、顶到车顶；车顶刚开始塌就停住
        if (s.height < this.h0 - 0.05 && s.x > -3.4) this.go('edge', s);
        return roll(0.22);
      case 'edge':
        if (t > 3) {
          this.go('claw', s);
          this.mark = s.time;
        }
        return stop;
      case 'claw': {
        // 车顶着墙退不动：一条履带拖住，靠车这条猛转，齿就在引擎盖上刨。
        // 单边使劲会把车头甩偏，所以每刨一下都要倒转履带摆正，铁皮跟着被往上掀。
        const u = s.time - this.mark;
        const next = (m: typeof this.move) => {
          this.move = m;
          this.mark = s.time;
        };
        const left = this.from + 0.05 * (this.dug + 1) - s.x;
        const off = wrap(s.yaw - clamp((s.z - this.line) * 0.5, -0.2, 0.2));
        if (this.move === 'dig') {
          if (u > CLAW[this.dug]) next('hold');
          return { input: belts(clamp(left * 5, -0.9, 0.7), 2.4), aim: null };
        }
        if (this.move === 'hold') {
          if (u > 0.7) next('square');
          return stop;
        }
        if ((Math.abs(off) < 0.03 && u > 0.6) || u > 2.4) {
          next('dig');
          if (++this.dug === CLAW.length) this.go('cave', s);
          return stop;
        }
        const v = clamp(off * 5, -0.8, 0.8);
        const hold = clamp(left * 1.2, -0.25, 0.25);
        return { input: belts(hold + v, hold - v), aim: null };
      }
      case 'cave':
        if (s.x > -1.35) this.go('grind', s);
        return { input: this.lane(s, 0.16, 0.8), aim: null };
      case 'grind': {
        // 压在车厢上左右拧：车头在正前方两侧来回摆，每一下拧到位就停一停
        const n = Math.floor(t / 2.1);
        if (n >= 5) {
          this.go('through', s);
          return stop;
        }
        const to = n === 4 ? 0 : (n % 2 ? 1 : -1) * 0.13;
        const v = clamp(wrap(s.yaw - to) * 5, -0.55, 0.55);
        const hold = clamp((this.from - s.x) * 1.5, -0.25, 0.25);
        if (Math.abs(v) < 0.08 && Math.abs(hold) < 0.05) return stop;
        return { input: belts(hold + v, hold - v), aim: null };
      }
      case 'through':
        if (s.x > 2.6) this.go('over', s);
        return roll(clamp(t * 0.5, 0.2, 1.1));
      case 'over':
        if (t > 4) this.go('return', s);
        return stop;
      case 'return':
        if (s.x < -6.4) this.go('after', s);
        return roll(-0.7);
      case 'after':
        // 安静一会儿，以为结束了
        if (t > 6) this.go('again', s);
        return stop;
      case 'again':
        // 又回来了，这次换一条线，压刚才没压到的那一侧
        this.line = -0.45;
        if (s.x > -0.6) this.go('stay', s);
        return roll(clamp(0.4 + t * 0.35, 0.4, 1.3));
      case 'stay':
        if (t > 5) {
          this.line = YARD.lane;
          this.go('leave', s);
        }
        return stop;
      case 'leave':
        if (s.x < -19.5) this.go('end', s);
        return roll(-2.2);
      case 'end':
        return stop;
    }
  }

  /** 沿院子中线走，v 为负是倒车；firm 越大纠偏越有劲 */
  private lane(s: Seen, v: number, firm = 0.35): DriveInput {
    const way = Math.sign(v);
    const k = clamp(wrap(s.yaw) * 2.2 - (s.z - this.line) * 0.9 * way, -0.5, 0.5) * Math.max(firm, Math.abs(v));
    return belts(v + k, v - k);
  }

  /** 从街上拐进来 */
  private arrive(s: Seen): Order {
    // 前方一段距离处的目标点
    const ahead = 2.6;
    let goal: [number, number];
    if (s.z < TURN.z - ahead) goal = [TURN.x - R, s.z + ahead];
    else if (s.x < TURN.x - 0.2) {
      const a = Math.atan2(s.z - TURN.z, s.x - TURN.x) - ahead / R; // 绕弯心转
      const c = Math.max(Math.PI / 2, a > 0 ? a : a + 2 * Math.PI);
      goal = c > Math.PI / 2 ? [TURN.x + Math.cos(c) * R, TURN.z + Math.sin(c) * R] : [s.x + ahead, YARD.lane];
    } else goal = [s.x + ahead, YARD.lane];
    const want = Math.atan2(-(goal[1] - s.z), goal[0] - s.x);
    const err = wrap(want - s.yaw); // 正值要左转
    const v = (s.z < TURN.z - ahead ? 2.4 : 1.8) - Math.min(0.6, Math.abs(err) * 1.6);
    const k = clamp(err * 2.4, -0.9, 0.9);
    const near = Math.abs(wrap(s.yaw)) < 0.8;
    return { input: belts(v - k, v + k), aim: near ? [-0.6, 1.16, 0] : null };
  }
}
