/**
 * 96A 坦克动力学：六自由度车体 + 12 个独立悬挂的负重轮 + 两条有自己速度的履带。
 * 履带外轮廓随负重轮起伏，既压地面也压车，反力再传回负重轮和车体，
 * 所以爬上残骸时车体会真的被顶起来、前仰、侧倾。
 *
 * 局部坐标原点：车体中点正下方、静止时的地面高度。
 */
import { CLEAT, G, SUBSTEP, TANK, TRACKS, WHEEL_X, type TrackKind } from '../spec';
import type { Range, SoftBody } from './softbody';

const T = TANK;
const NW = WHEEL_X.length;
const REACH = T.wheelRadius + T.trackThickness;
const TOP_Y = 1.1;
const NODE_R = 0.012;
/** 单个子步最多推出的距离。必须大于骨架节点的弹性恢复量，否则骨架会"站"在装甲里面压不下去。 */
const MAX_PUSH = 0.05;
/** 节点离开接触面的最大速度 (m/s)：钢板撞钢板几乎没有回弹。 */
const REBOUND = 1.2;
const H = SUBSTEP;
/** 履带与地面的摩擦：先像刷毛一样弹性变形，变形到这么多（米）才打滑，所以坦克能真的停住。 */
const STICK = 0.01;
const STICK_DAMP = 0.03;
/** 调速器的积分增益 (N/m)：蠕行爬车时推力要能慢慢补上去 */
const GOVERNOR_I = 1.6e6;

export interface DriveInput {
  /** -1..1，乘以 speedLimit 得到目标速度 */
  throttle: number;
  /** -1..1，正值右转 */
  steer: number;
  brake: boolean;
  speedLimit: number;
  /** 直接指定左右履带的线速度 (m/s)，给了就不看 throttle 和 steer */
  belts?: [number, number];
}

interface Poly {
  /** 适用的横向范围 |z| */
  z0: number;
  z1: number;
  /** 高度范围，用来快速排除 */
  lo: number;
  hi: number;
  x: number[];
  y: number[];
  /** 从这条边往后的边不能作为推出方向（紧贴履带上方，推下去会卡在夹层里） */
  blind: number;
}
/** 车体中段（两条履带之间）与履带上方翼子板的侧面轮廓，凸多边形，逆时针。 */
const HULL: Poly[] = [
  { z0: 0, z1: 1.09, lo: T.clearance, hi: 1.42, x: [2.35, 3.06, 3.1, 1.58, -2.98, -3.06, -2.7], y: [T.clearance, 0.86, 1.0, 1.42, 1.4, 0.74, T.clearance], blind: 9 },
  { z0: 1.09, z1: 1.69, lo: 0.95, hi: 1.46, x: [3.12, 3.16, 1.5, -3.1, -3.1], y: [0.95, 1.12, 1.46, 1.42, 0.95], blind: 4 },
  // 炮塔正面与两侧
  { z0: 0, z1: 1.15, lo: 1.4, hi: 2.1, x: [1.5, 1.88, 1.2, -1.35, -1.35], y: [1.4, 1.75, 2.1, 2.1, 1.4], blind: 4 },
];

/** 板材的中点陷进车体这么深就算被切断。 */
const SHEAR = 0.06;

const MAXSEG = 40;
/** 翼子板下沿：勾着的铁皮转到这么高就被刮下来 */
const SCRAPE = 0.95;
/** 这么多个子步没有压力，没扎穿的铁皮就从齿上松开 */
const LET_GO = 12;
/** 齿尖周围的铁皮每个子步多拉长超限部分的几分之几；太快会碎成渣，拖不起整片 */
const TEAR = 0.02;
/** 钢齿在钢件上滑得比这快（m/s）才算刮擦 */
const GRIND = 0.9;

/** 一排齿从铁皮里挣脱出来（torn），或者在钢件上高速刮过去：位置、齿的速度 */
export interface Rip {
  torn: boolean;
  pos: [number, number, number];
  vel: [number, number, number];
}
/** 哪些节点能被齿勾住，以及眼下勾着谁。 */
export class Cleats {
  /** 每个节点最多拉得住多大力（N）；0 勾不住；负数是勾不住但会刮出火星的厚钢件 */
  readonly hold: Float32Array;
  /** 0 没勾着，1 左履带，2 右履带 */
  readonly on: Uint8Array;
  /** 勾在履带的哪个位置（沿履带的长度、横向） */
  readonly u: Float64Array;
  readonly z: Float32Array;
  /** 已经犁开多长 */
  readonly slot: Float32Array;
  /** 铁皮在这里已经被扎穿、撕开：没有压力也还挂在齿上 */
  readonly through: Uint8Array;
  /** 多少个子步没受压了 */
  readonly idle: Uint8Array;
  /** 每个节点连着哪些边：link[from[i] .. from[i+1]] */
  private from: Int32Array;
  private link: Int32Array;
  /** 眼下勾着多少处 */
  count = 0;
  rips: Rip[] = [];
  /** 刮擦的接触点很多，隔几个报一个 */
  skip = 0;
  /** @param soft 着地的是胶块：拉不住就滑开，只有铁皮自己被扯断了才算撕开 */
  constructor(
    private b: SoftBody,
    readonly soft = false,
  ) {
    const { n, eA, eB } = b;
    this.hold = new Float32Array(n);
    this.on = new Uint8Array(n);
    this.u = new Float64Array(n);
    this.z = new Float32Array(n);
    this.slot = new Float32Array(n);
    this.through = new Uint8Array(n);
    this.idle = new Uint8Array(n);
    this.from = new Int32Array(n + 2);
    this.link = new Int32Array(2 * eA.length);
    for (let e = 0; e < eA.length; e++) {
      this.from[eA[e] + 2]++;
      this.from[eB[e] + 2]++;
    }
    for (let i = 0; i <= n; i++) this.from[i + 1] += this.from[i];
    for (let e = 0; e < eA.length; e++) {
      this.link[this.from[eA[e] + 1]++] = e;
      this.link[this.from[eB[e] + 1]++] = e;
    }
  }

  /** 齿尖周围应力集中：铁皮就在这里被拉长、撕断，而不是把拉力传到远处 */
  tear(i: number) {
    const { p, eA, eB, eL, eL0, eY, eX, eOn, damage } = this.b;
    for (let k = this.from[i]; k < this.from[i + 1]; k++) {
      const e = this.link[k];
      if (!eOn[e]) continue;
      const a = 3 * eA[e],
        c = 3 * eB[e];
      const over = Math.hypot(p[a] - p[c], p[a + 1] - p[c + 1], p[a + 2] - p[c + 2]) - eL[e];
      if (over < eY[e]) continue;
      eL[e] += over * TEAR;
      damage[i] += (over * TEAR) / (eL0[e] + 0.02);
      if (eL[e] - eL0[e] > eX[e]) {
        this.b.cutEdge(e);
        this.through[i] = 1;
      }
    }
  }
}

export class Tank {
  /** 重心位置、姿态、速度 */
  x = 0;
  y: number = T.cg.y;
  z = 0;
  q = [0, 0, 0, 1];
  vx = 0;
  vy = 0;
  vz = 0;
  wx = 0;
  wy = 0;
  wz = 0;
  /** 旋转矩阵（行优先），列向量是车体 前/上/右 */
  R = [1, 0, 0, 0, 1, 0, 0, 0, 1];

  /** 负重轮中心世界高度和速度；下标 = 侧(0左 1右)*6 + 序号（从前往后） */
  wy_ = new Float64Array(2 * NW);
  wv = new Float64Array(2 * NW);
  load = new Float64Array(2 * NW); // 每个轮子当前受到的支撑力 N
  private preload = new Float64Array(2 * NW);
  /** 履带线速度与累计行程 */
  belt = [0, 0];
  travel = [0, 0];
  driveForce = [0, 0];
  private governor = [0, 0];
  /** 每个负重轮下履带接地段的切向变形（世界坐标 x、z） */
  private stick = new Float64Array(4 * NW);

  private sprung = T.mass - 2 * NW * T.wheelMass;
  private kS: number;
  private cS: number;

  // 上一子步从车辆节点收到的反力
  private fx = 0;
  private fy = 0;
  private fz = 0;
  private tx = 0;
  private ty = 0;
  private tz = 0;
  private beltDrag = [0, 0];

  /** 履带对车的压力（竖向，N），两侧分别累计，用于显示 */
  carForce = [0, 0];
  hullForce = 0;
  contacts = 0;

  // 每侧履带外轮廓的线段（局部坐标，从前上方经底部到后上方）
  private nSeg = 0;
  private sx = new Float64Array(2 * MAXSEG);
  private sy = new Float64Array(2 * MAXSEG);
  private snx = new Float64Array(2 * MAXSEG);
  private sny = new Float64Array(2 * MAXSEG);
  private ex = new Float64Array(2 * MAXSEG);
  /** 每段起点沿履带的长度 */
  private arc = new Float64Array(2 * MAXSEG);
  private iFront = 0; // 前斜段下标
  private iRear = 0; // 后斜段下标

  /** 履带对这块场地的附着系数 */
  ground: number = T.muGround;
  /** 装的哪种履带 */
  tracks: TrackKind = 'steel';

  constructor(x: number, z: number, yaw: number) {
    const w = 2 * Math.PI * T.suspensionFreq;
    const kTot = this.sprung * w * w;
    this.kS = kTot / (2 * NW);
    this.cS = (2 * T.suspensionDamping * Math.sqrt(kTot * this.sprung)) / (2 * NW);
    // 预紧力按重心位置线性分配，静止时车体水平
    const mean = (this.sprung * G) / (2 * NW);
    const sxx = WHEEL_X.reduce((a, c) => a + c * c, 0) * 2;
    for (let s = 0; s < 2; s++)
      for (let i = 0; i < NW; i++) this.preload[s * NW + i] = mean + (this.sprung * G * T.cg.x * WHEEL_X[i]) / sxx;
    this.q = [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
    this.updateR();
    const R = this.R;
    this.x = x + R[0] * T.cg.x;
    this.z = z + R[6] * T.cg.x;
    this.wy_.fill(REACH);
    this.outline();
  }

  /** 局部点 → 世界 */
  toWorld(lx: number, ly: number, lz: number): [number, number, number] {
    const R = this.R;
    const a = lx - T.cg.x,
      b = ly - T.cg.y;
    return [this.x + R[0] * a + R[1] * b + R[2] * lz, this.y + R[3] * a + R[4] * b + R[5] * lz, this.z + R[6] * a + R[7] * b + R[8] * lz];
  }
  get speed() {
    return this.vx * this.R[0] + this.vy * this.R[3] + this.vz * this.R[6];
  }
  get yaw() {
    return Math.atan2(-this.R[6], this.R[0]);
  }
  /** 俯仰（抬头为正）和侧倾（右侧高为正），弧度 */
  get pitch() {
    return Math.asin(Math.max(-1, Math.min(1, this.R[3])));
  }
  get roll() {
    return Math.asin(Math.max(-1, Math.min(1, this.R[5])));
  }

  private updateR() {
    const [a, b, c, d] = this.q;
    const R = this.R;
    R[0] = 1 - 2 * (b * b + c * c);
    R[1] = 2 * (a * b - c * d);
    R[2] = 2 * (a * c + b * d);
    R[3] = 2 * (a * b + c * d);
    R[4] = 1 - 2 * (a * a + c * c);
    R[5] = 2 * (b * c - a * d);
    R[6] = 2 * (a * c - b * d);
    R[7] = 2 * (b * c + a * d);
    R[8] = 1 - 2 * (a * a + b * b);
  }

  /** 负重轮相对车体静止位置的向上位移（局部） */
  lift(k: number): number {
    const i = k % NW;
    const s = k < NW ? -1 : 1;
    const [, wy] = this.toWorld(WHEEL_X[i], REACH, s * T.trackCenter);
    return (this.wy_[k] - wy) / Math.max(0.5, this.R[4]);
  }

  /** 根据当前悬挂位置重算两侧履带外轮廓。 */
  private outline() {
    const { sx, sy, ex, snx, sny, arc } = this;
    const t = T.trackThickness;
    for (let s = 0; s < 2; s++) {
      const px: number[] = [];
      const py: number[] = [];
      const I = T.idler,
        S = T.sprocket;
      for (const deg of [90, 62, 34, 6, -22, -50]) {
        const a = (deg * Math.PI) / 180;
        px.push(I.x + Math.cos(a) * (I.r + t));
        py.push(I.y + Math.sin(a) * (I.r + t));
      }
      this.iFront = px.length - 1;
      for (let i = 0; i < NW; i++) {
        const y = REACH + this.lift(s * NW + i) - T.wheelRadius - t;
        px.push(WHEEL_X[i] + 0.11, WHEEL_X[i] - 0.11);
        py.push(y, y);
      }
      this.iRear = px.length - 1;
      for (const deg of [230, 202, 174, 146, 118, 90]) {
        const a = (deg * Math.PI) / 180;
        px.push(S.x + Math.cos(a) * (S.r + t));
        py.push(S.y + Math.sin(a) * (S.r + t));
      }
      this.nSeg = px.length - 1;
      const o = s * MAXSEG;
      arc[o] = 0;
      for (let i = 0; i < this.nSeg; i++) {
        const dx = px[i + 1] - px[i],
          dy = py[i + 1] - py[i];
        const L = Math.hypot(dx, dy) || 1;
        sx[o + i] = px[i];
        sy[o + i] = py[i];
        ex[o + i] = px[i + 1];
        arc[o + i + 1] = arc[o + i] + L;
        // 行进方向 (dx,dy) 顺时针转 -90° 指向外侧
        snx[o + i] = -dy / L;
        sny[o + i] = dx / L;
      }
    }
  }

  private addForce(fx: number, fy: number, fz: number, px: number, py: number, pz: number) {
    this.fx += fx;
    this.fy += fy;
    this.fz += fz;
    const rx = px - this.x,
      ry = py - this.y,
      rz = pz - this.z;
    this.tx += ry * fz - rz * fy;
    this.ty += rz * fx - rx * fz;
    this.tz += rx * fy - ry * fx;
  }

  /** 推进一个子步（不含与车辆节点的接触）。 */
  step(input: DriveInput) {
    const R = this.R;
    this.addForce(0, -this.sprung * G, 0, this.x, this.y, this.z);

    // 水平面内的前向与右向
    const fl = Math.hypot(R[0], R[6]) || 1;
    const fX = R[0] / fl,
      fZ = R[6] / fl;
    const rX = -fZ,
      rZ = fX;
    const drag = this.beltDrag;

    for (let k = 0; k < 2 * NW; k++) {
      const i = k % NW;
      const side = k < NW ? 0 : 1;
      const lz = side ? T.trackCenter : -T.trackCenter;
      const [px, py, pz] = this.toWorld(WHEEL_X[i], REACH, lz);
      const rx = px - this.x,
        rz = pz - this.z;
      const hv = this.vy + this.wz * rx - this.wx * rz;
      const q = this.wy_[k] - py;
      const qd = this.wv[k] - hv;
      let f = this.preload[k] + this.kS * q + this.cS * qd;
      if (q > T.bumpTravel) f += 3e6 * (q - T.bumpTravel) + 3e4 * Math.max(0, qd);
      if (q < -T.droopTravel) f += 2e6 * (q + T.droopTravel) + 1.5e4 * Math.min(0, qd);
      this.addForce(0, f, 0, px, py, pz);
      let fw = -f - T.wheelMass * G;

      const pen = REACH - this.wy_[k];
      let N = 0;
      if (pen > 0) {
        N = Math.max(0, 8e6 * pen - 5e4 * this.wv[k]);
        fw += N;
        // 履带与地面的摩擦：纵向滑移 = 车速 - 履带速度
        const cy = 0;
        const vx = this.vx + this.wy * rz - this.wz * (cy - this.y);
        const vz = this.vz + this.wx * (cy - this.y) - this.wy * rx;
        const sx = vx - this.belt[side] * fX,
          sz = vz - this.belt[side] * fZ;
        let bx = this.stick[2 * k] + sx * H,
          bz = this.stick[2 * k + 1] + sz * H;
        const stretch = Math.hypot(bx, bz) / STICK;
        if (stretch > 1) {
          bx /= stretch;
          bz /= stretch;
        }
        this.stick[2 * k] = bx;
        this.stick[2 * k + 1] = bz;
        let ux = bx + STICK_DAMP * sx,
          uz = bz + STICK_DAMP * sz;
        const over = Math.hypot(ux, uz) / STICK;
        if (over > 1) {
          ux /= over;
          uz /= over;
        }
        const mu = (this.ground * N) / STICK;
        const Fl = -mu * (ux * fX + uz * fZ),
          Ft = -mu * (ux * rX + uz * rZ);
        this.addForce(Fl * fX + Ft * rX, 0, Fl * fZ + Ft * rZ, px, cy, pz);
        drag[side] += Fl;
      } else this.stick[2 * k] = this.stick[2 * k + 1] = 0;
      this.load[k] += (N - this.load[k]) * 0.05;
      this.wv[k] += (fw / T.wheelMass) * H;
    }

    // 诱导轮、主动轮、车底触地
    for (const lz of [-T.trackCenter, T.trackCenter])
      for (const [lx, ly] of [
        [T.idler.x, T.idler.y - T.idler.r - T.trackThickness],
        [T.sprocket.x, T.sprocket.y - T.sprocket.r - T.trackThickness],
      ]) {
        const [px, py, pz] = this.toWorld(lx, ly, lz);
        if (py < 0) {
          const v = this.vy + this.wz * (px - this.x) - this.wx * (pz - this.z);
          this.addForce(0, Math.max(0, -4e6 * py - 1.5e5 * v), 0, px, py, pz);
        }
      }

    // 动力与制动
    for (let s = 0; s < 2; s++) {
      const u = this.belt[s];
      const dir = s ? -1 : 1;
      let target = input.throttle * input.speedLimit + dir * input.steer * Math.max(T.pivotSpeed, 0.42 * Math.abs(input.throttle) * input.speedLimit);
      if (input.belts) target = input.belts[s];
      if (input.brake) target = 0;
      const pow = (T.enginePower * T.driveEfficiency) / 2 / Math.max(0.3, Math.abs(u));
      const accel = (target - u) * u >= 0 && target !== 0;
      const max = accel ? Math.min(T.maxTrackForce, pow) : T.brakeForce;
      const want = (target - u) * 5e5 + this.governor[s];
      const F = Math.max(-max, Math.min(max, want));
      // 推力到顶时不再累积，免得一松劲就往前窜
      if (F === want) this.governor[s] += (target - u) * GOVERNOR_I * H;
      else this.governor[s] *= 0.995;
      this.driveForce[s] = F;
      this.belt[s] = u + ((F - drag[s]) / T.trackInertia) * H;
      this.travel[s] += this.belt[s] * H;
      drag[s] = 0;
    }

    // 车体积分
    const im = H / this.sprung;
    this.vx += this.fx * im;
    this.vy += this.fy * im;
    this.vz += this.fz * im;
    const I = T.inertia;
    const lx = R[0] * this.tx + R[3] * this.ty + R[6] * this.tz;
    const ly = R[1] * this.tx + R[4] * this.ty + R[7] * this.tz;
    const lz = R[2] * this.tx + R[5] * this.ty + R[8] * this.tz;
    const ax = (lx / I.roll) * H,
      ay = (ly / I.yaw) * H,
      az = (lz / I.pitch) * H;
    this.wx += R[0] * ax + R[1] * ay + R[2] * az;
    this.wy += R[3] * ax + R[4] * ay + R[5] * az;
    this.wz += R[6] * ax + R[7] * ay + R[8] * az;
    this.fx = this.fy = this.fz = this.tx = this.ty = this.tz = 0;

    this.x += this.vx * H;
    this.y += this.vy * H;
    this.z += this.vz * H;
    const [a, b, c, d] = this.q;
    const hx = this.wx * H * 0.5,
      hy = this.wy * H * 0.5,
      hz = this.wz * H * 0.5;
    const n = [a + hx * d + hy * c - hz * b, b + hy * d + hz * a - hx * c, c + hz * d + hx * b - hy * a, d - hx * a - hy * b - hz * c];
    const l = 1 / Math.hypot(n[0], n[1], n[2], n[3]);
    this.q = [n[0] * l, n[1] * l, n[2] * l, n[3] * l];
    for (let k = 0; k < 2 * NW; k++) this.wy_[k] += this.wv[k] * H;
    this.updateR();
    this.outline();
    this.carForce[0] *= 0.97;
    this.carForce[1] *= 0.97;
    this.hullForce *= 0.97;
  }

  /**
   * 剪断横穿车体内部的板材：节点一头在车顶上方、一头在车底时，中间那段在现实里
   * 会被车首和翼子板切断，而接触只在节点上计算，得单独处理。
   */
  shear(b: SoftBody, r: Range) {
    const { p, eA, eB, eOn, bA, bB, bOn } = b;
    const { R } = this;
    const inside = (i: number, j: number) => {
      const ax = (p[3 * i] + p[3 * j]) / 2 - this.x,
        ay = (p[3 * i + 1] + p[3 * j + 1]) / 2 - this.y,
        az = (p[3 * i + 2] + p[3 * j + 2]) / 2 - this.z;
      const lz = Math.abs(R[2] * ax + R[5] * ay + R[8] * az);
      if (lz > 1.6) return false;
      const lx = R[0] * ax + R[3] * ay + R[6] * az + T.cg.x,
        ly = R[1] * ax + R[4] * ay + R[7] * az + T.cg.y;
      if (lx > 3 || lx < -3 || ly < 0.5 || ly > 1.5) return false;
      for (const h of HULL) {
        if (lz < h.z0 || lz > h.z1 - 0.06) continue;
        let min = Infinity;
        for (let j = 0; j < h.x.length; j++) {
          const k = (j + 1) % h.x.length;
          const dx = h.x[k] - h.x[j],
            dy = h.y[k] - h.y[j];
          min = Math.min(min, ((ly - h.y[j]) * dx - (lx - h.x[j]) * dy) / Math.hypot(dx, dy));
        }
        if (min > SHEAR) return true;
      }
      return false;
    };
    for (let i = r.e0; i < r.e1; i++) if (eOn[i] && inside(eA[i], eB[i])) b.cutEdge(i);
    for (let i = r.b0; i < r.b1; i++)
      if (bOn[i] && inside(bA[i], bB[i])) {
        bOn[i] = 0;
        b.broken++;
      }
  }

  /**
   * 勾着铁皮的齿：把节点往它在履带上的位置拉，拉不动就犁过去，犁够长就脱钩。
   * 返回是否还勾着。
   */
  private drag(b: SoftBody, c: Cleats, i: number): boolean {
    const { p, q, m, damage } = b;
    const { R, sx, sy, snx, sny, arc, nSeg } = this;
    const side = c.on[i] - 1;
    const o = side * MAXSEG;
    const a = c.u[i] + this.travel[side];
    let done = b.w[i] === 0 || a < 0 || a >= arc[o + nSeg] || (++c.idle[i] > LET_GO && !c.through[i]);
    if (c.idle[i] > LET_GO) c.idle[i] = LET_GO;
    const k = 3 * i;
    if (!done) {
      let j = 0;
      while (a >= arc[o + j + 1]) j++;
      const tx = sny[o + j],
        ty = -snx[o + j];
      const along = a - arc[o + j];
      if (sy[o + j] + ty * along > SCRAPE) done = true;
      const ax = p[k] - this.x,
        ay = p[k + 1] - this.y,
        az = p[k + 2] - this.z;
      const ex = sx[o + j] + tx * along + snx[o + j] * NODE_R - (R[0] * ax + R[3] * ay + R[6] * az + T.cg.x),
        ey = sy[o + j] + ty * along + sny[o + j] * NODE_R - (R[1] * ax + R[4] * ay + R[7] * az + T.cg.y),
        ez = c.z[i] - (R[2] * ax + R[5] * ay + R[8] * az);
      const et = ex * tx + ey * ty;
      const en = Math.min(0, ex * snx[o + j] + ey * sny[o + j]); // 只往里拉，往外推归接触管
      const cap = (c.hold[i] * H * H) / m[i];
      const wide = cap * CLEAT.side;
      const ct = Math.max(-cap, Math.min(cap, et)),
        cn = Math.max(-cap * CLEAT.out, en),
        cz = Math.max(-wide, Math.min(wide, ez));
      const rest = Math.abs(et - ct);
      const u = this.belt[side];
      const vel: Rip['vel'] = [
        this.vx + this.wy * az - this.wz * ay + (R[0] * tx + R[1] * ty) * u,
        this.vy + this.wz * ax - this.wx * az + (R[3] * tx + R[4] * ty) * u,
        this.vz + this.wx * ay - this.wy * ax + (R[6] * tx + R[7] * ty) * u,
      ];
      c.slot[i] += rest;
      c.u[i] -= et - ct;
      if (c.slot[i] > CLEAT.slot || Math.abs(et) > CLEAT.slot || en < -CLEAT.slot || Math.abs(ez) > CLEAT.slot * 1.6) {
        done = true;
        const torn = !c.soft || c.through[i] === 1;
        if (torn && c.rips.length < 24) c.rips.push({ torn, pos: [p[k], p[k + 1], p[k + 2]], vel });
        damage[i] += torn ? 0.35 : 0.04;
      } else if (!done) {
        const lx = tx * ct + snx[o + j] * cn,
          ly = ty * ct + sny[o + j] * cn;
        const cx = R[0] * lx + R[1] * ly + R[2] * cz,
          cy = R[3] * lx + R[4] * ly + R[5] * cz,
          cz_ = R[6] * lx + R[7] * ly + R[8] * cz;
        p[k] += cx;
        p[k + 1] += cy;
        p[k + 2] += cz_;
        const g = m[i] / (H * H);
        this.beltDrag[side] += ct * g;
        this.addForce(-cx * g, -cy * g, -cz_ * g, p[k], p[k + 1], p[k + 2]);
        // 勾住之后和履带同速，不会被弹出去
        for (let n = 0; n < 3; n++) q[k + n] = p[k + n] - vel[n] * H;
        if (rest > 0) damage[i] += rest * (c.soft ? 0.6 : 4);
        c.tear(i);
      }
    }
    if (done) {
      c.on[i] = 0;
      c.count--;
    }
    return !done;
  }

  /** 与一辆车的全部节点求接触。返回接触节点数。 */
  collide(b: SoftBody, r: Range, cleats?: Cleats): number {
    const { muCar, pitch, sparks } = TRACKS[this.tracks];
    const { p, q, w, m, damage, dirt } = b;
    const { R, sx, sy, ex, snx, sny, nSeg, iFront, iRear } = this;
    const half = T.trackWidth / 2 + NODE_R;
    const invH = 1 / H;
    const X0 = this.x,
      Y0 = this.y,
      Z0 = this.z;
    let hits = 0;
    for (let i = r.n0; i < r.n1; i++) {
      const hooked = cleats !== undefined && cleats.on[i] > 0 && this.drag(b, cleats, i);
      if (w[i] === 0) continue;
      const k = 3 * i;
      const ax = p[k] - X0,
        ay = p[k + 1] - Y0,
        az = p[k + 2] - Z0;
      if (ax * ax + az * az > 13.5) continue;
      const lx = R[0] * ax + R[3] * ay + R[6] * az + T.cg.x;
      if (lx > 3.3 || lx < -3.3) continue;
      const lz = R[2] * ax + R[5] * ay + R[8] * az;
      if (lz > 1.75 || lz < -1.75) continue;
      const ly = R[1] * ax + R[4] * ay + R[7] * az + T.cg.y;
      if (ly > 2.1) continue;

      let d = 0,
        nx = 0,
        ny = 0,
        nz = 0; // 局部推出方向
      let tx = 0,
        ty = 0; // 履带表面运动方向
      let seg = -1;
      const side = lz > 0 ? 1 : 0;
      const zc = side ? T.trackCenter : -T.trackCenter;
      const dl = half - Math.abs(lz - zc);
      if (dl > 0 && ly < TOP_Y) {
        const o = side * MAXSEG;
        let best = Infinity;
        if (lx <= sx[o + iFront + 1] && lx >= ex[o + iRear - 1]) {
          for (let j = iFront + 1; j < iRear; j++) {
            if (lx < ex[o + j]) continue;
            best = NODE_R - ((lx - sx[o + j]) * snx[o + j] + (ly - sy[o + j]) * sny[o + j]);
            seg = j;
            break;
          }
        } else {
          const front = lx > 0;
          const j0 = front ? 0 : iRear,
            j1 = front ? iFront + 1 : nSeg;
          for (let j = j0; j < j1; j++) {
            const e = NODE_R - ((lx - sx[o + j]) * snx[o + j] + (ly - sy[o + j]) * sny[o + j]);
            if (e < best) {
              best = e;
              seg = j;
            }
          }
        }
        if (best > 0 && best < Infinity) {
          if (dl < 0.09 && dl < best * 0.6) {
            d = dl;
            nz = lz > zc ? 1 : -1;
          } else {
            d = best;
            nx = snx[o + seg];
            ny = sny[o + seg];
          }
          tx = sny[o + seg];
          ty = -snx[o + seg];
        } else seg = -1;
      }
      let onHull = false;
      if (d === 0) {
        if (ly < T.clearance - NODE_R) continue; // 在车底下方，碰不到装甲
        const zz = Math.abs(lz);
        for (const h of HULL) {
          const dz = h.z1 + NODE_R - zz;
          if (dz <= 0 || zz < h.z0 || ly < h.lo - NODE_R || ly > h.hi + NODE_R) continue;
          let best = Infinity,
            bx = 0,
            by = 0,
            out = false;
          const n = h.x.length;
          for (let j = 0; j < n; j++) {
            const j2 = j + 1 === n ? 0 : j + 1;
            const ex_ = h.x[j2] - h.x[j],
              ey_ = h.y[j2] - h.y[j];
            const L = Math.sqrt(ex_ * ex_ + ey_ * ey_);
            const e = NODE_R - ((lx - h.x[j]) * ey_ - (ly - h.y[j]) * ex_) / L;
            if (e <= 0) {
              out = true;
              break;
            }
            if (e < best && j < h.blind) {
              best = e;
              bx = ey_ / L;
              by = -ex_ / L;
            }
          }
          if (out) continue;
          if (h.z0 > 0 && dz < best) {
            d = dz;
            nz = lz > 0 ? 1 : -1;
          } else {
            d = best;
            nx = bx;
            ny = by;
          }
          onHull = true;
          break;
        }
        if (!onHull) continue;
      }
      hits++;
      if (d > MAX_PUSH) d = MAX_PUSH;

      // 世界系法线
      const wnx = R[0] * nx + R[1] * ny + R[2] * nz,
        wny = R[3] * nx + R[4] * ny + R[5] * nz,
        wnz = R[6] * nx + R[7] * ny + R[8] * nz;
      p[k] += wnx * d;
      p[k + 1] += wny * d;
      p[k + 2] += wnz * d;

      // 接触面速度：车体点速度 + 履带绕行速度
      const rx = p[k] - X0,
        ry = p[k + 1] - Y0,
        rz = p[k + 2] - Z0;
      let svx = this.vx + this.wy * rz - this.wz * ry,
        svy = this.vy + this.wz * rx - this.wx * rz,
        svz = this.vz + this.wx * ry - this.wy * rx;
      if (!onHull) {
        const u = this.belt[side];
        svx += (R[0] * tx + R[1] * ty) * u;
        svy += (R[3] * tx + R[4] * ty) * u;
        svz += (R[6] * tx + R[7] * ty) * u;
      }
      let dx = p[k] - q[k] - svx * H,
        dy = p[k + 1] - q[k + 1] - svy * H,
        dz = p[k + 2] - q[k + 2] - svz * H;
      const dn = dx * wnx + dy * wny + dz * wnz;
      if (dn > REBOUND * H) {
        const e = dn - REBOUND * H;
        q[k] += wnx * e;
        q[k + 1] += wny * e;
        q[k + 2] += wnz * e;
      }
      dx -= dn * wnx;
      dy -= dn * wny;
      dz -= dn * wnz;
      const s = Math.sqrt(dx * dx + dy * dy + dz * dz);
      let cx = 0,
        cy = 0,
        cz = 0;
      if (s > 1e-9 && !hooked) {
        const e = Math.min(1, ((onHull ? T.muHull : muCar) * d) / s);
        cx = -dx * e;
        cy = -dy * e;
        cz = -dz * e;
        p[k] += cx;
        p[k + 1] += cy;
        p[k + 2] += cz;
      }

      // 反力（N）= 质量 × 位置修正 / h²
      const g = m[i] * invH * invH;
      const Fx = -(wnx * d + cx) * g,
        Fy = -(wny * d + cy) * g,
        Fz = -(wnz * d + cz) * g;
      damage[i] += onHull ? 0.0004 : 0.0012;
      if (onHull || nz !== 0) {
        this.addForce(Fx, Fy, Fz, p[k], p[k + 1], p[k + 2]);
        this.hullForce += Fy * 0.03;
        continue;
      }
      if (cleats && cleats.hold[i] !== 0 && s > GRIND * H && svx * svx + svy * svy + svz * svz > GRIND * GRIND && d * g > CLEAT.press && ++cleats.skip % sparks === 0 && cleats.rips.length < 24)
        cleats.rips.push({ torn: false, pos: [p[k], p[k + 1], p[k + 2]], vel: [svx, svy, svz] });
      if (hooked) cleats!.idle[i] = 0;
      else if (cleats && cleats.hold[i] > 0 && d * g > CLEAT.press) {
        // 离最近一排齿够近就勾住
        const o = side * MAXSEG;
        const a = this.arc[o + seg] + (lx - sx[o + seg]) * tx + (ly - sy[o + seg]) * ty;
        const u = a - this.travel[side];
        if (Math.abs(u - Math.round(u / pitch) * pitch) < CLEAT.reach) {
          cleats.on[i] = side + 1;
          cleats.u[i] = u;
          cleats.z[i] = lz;
          cleats.slot[i] = cleats.idle[i] = cleats.through[i] = 0;
          cleats.count++;
        }
      }
      if (dirt[i] < 1) dirt[i] = Math.min(1, dirt[i] + 0.012);
      this.carForce[side] += Fy * 0.03;
      this.beltDrag[side] += (cx * (R[0] * tx + R[1] * ty) + cy * (R[3] * tx + R[4] * ty) + cz * (R[6] * tx + R[7] * ty)) * g;
      // 竖向力按杠杆分给相邻负重轮；斜段的一部分直接由诱导轮/主动轮传给车体
      let share = 0;
      let a = -1,
        c = -1,
        fa = 0;
      if (lx >= WHEEL_X[0]) {
        a = 0;
        const span = T.idler.x - WHEEL_X[0];
        fa = Math.max(0, 1 - (lx - WHEEL_X[0]) / span);
      } else if (lx <= WHEEL_X[NW - 1]) {
        a = NW - 1;
        const span = WHEEL_X[NW - 1] - T.sprocket.x;
        fa = Math.max(0, 1 - (WHEEL_X[NW - 1] - lx) / span);
      } else {
        const pitch = WHEEL_X[0] - WHEEL_X[1];
        const f = (WHEEL_X[0] - lx) / pitch;
        a = Math.min(NW - 2, Math.floor(f));
        c = a + 1;
        fa = 1 - (f - a);
        share = 1 - fa;
      }
      const o = side * NW;
      const dv = (Fy * H) / T.wheelMass;
      this.wv[o + a] += dv * fa;
      this.load[o + a] += Fy * fa * 0.05;
      if (c >= 0) {
        this.wv[o + c] += dv * share;
        this.load[o + c] += Fy * share * 0.05;
      }
      const rest = c >= 0 ? 0 : 1 - fa;
      this.addForce(Fx, Fy * rest, Fz, p[k], p[k + 1], p[k + 2]);
    }
    this.contacts = hits;
    return hits;
  }
}
