/**
 * 站在车的角度：眼睛的位置、车灯、电瓶电压，都由车身节点现在的位置算出来。
 * 车顶塌多少，眼睛就被压低多少；灯所在的那块铁皮被压坏，灯就灭。车里没有人。
 */
import * as THREE from 'three';
import type { CarTemplate } from './carView';

/** 眼睛在车里的静止位置（车坐标：x 向前、y 向上、z 向右） */
const EYE = new THREE.Vector3(-0.06, 1.15, -0.3);
/** 坦克压到仪表台时，眼睛往后退到后座中间 */
const REAR = new THREE.Vector3(-0.92, 1.2, -0.06);
/** 从前排退到后排，一共能退多少米 */
export const RECOIL = EYE.x - REAR.x;
const LAMP = [new THREE.Vector3(2.17, 0.66, -0.52), new THREE.Vector3(2.17, 0.66, 0.52)];

export class Cabin {
  readonly eye = new THREE.Vector3();
  /** 仪表台上那颗防盗指示灯的位置 */
  readonly led = new THREE.Vector3();
  /** 车头朝向（绕竖轴）、前后倾、左右倾 */
  yaw = 0;
  pitch = 0;
  roll = 0;
  /** 眼睛处车顶到地板的高度，占原来的几分之几 */
  room = 1;
  readonly lamps = LAMP.map((p) => ({ pos: p.clone(), ok: true }));
  /** 发动机舱还剩多高（占原来的几分之几） */
  bay = 1;

  private dash: number[];
  private roof: number[];
  private floor: number[];
  private hood: number[];
  private near: number[][];
  private rest: ArrayLike<number>;
  private r0: { floor: THREE.Vector3; hood: number; spread: number[] };

  constructor(tpl: CarTemplate) {
    const p = (this.rest = tpl.rest.pos);
    const range = (re: RegExp) => tpl.build.panels.filter((q) => re.test(q.def.name)).flatMap((q) => Array.from({ length: q.range.n1 - q.range.n0 }, (_, i) => q.range.n0 + i));
    this.roof = range(/^roof$/);
    this.floor = [...new Set(tpl.build.sheets.filter((s) => s.name === 'floor').flatMap((s) => s.tris.flat()))].filter((i) => Math.abs(p[3 * i]) < 0.9);
    this.dash = [...new Set(tpl.build.blocks.filter((s) => s.name === 'dash').flatMap((s) => s.tris.flat()))].filter((i) => p[3 * i + 1] > 0.85 && Math.abs(p[3 * i + 2]) < 0.16);
    this.hood = range(/^hood$/).filter((i) => p[3 * i] > 1.15 && p[3 * i] < 1.95);
    const nose = range(/^(bumperF|hood|fender)/);
    this.near = LAMP.map((c) => nose.map((i): [number, number] => [Math.hypot(p[3 * i] - c.x, p[3 * i + 1] - c.y, p[3 * i + 2] - c.z), i]).sort((a, b) => a[0] - b[0]).slice(0, 7).map((q) => q[1]));
    this.r0 = {
      floor: this.mean(this.floor, p, 0, 3),
      hood: this.mean(this.hood, p, 0, 3).y,
      spread: this.near.map((n) => this.mean(n, p, 0, 3).distanceTo(this.mean(this.floor, p, 0, 3))),
    };
  }

  private mean(ids: number[], a: ArrayLike<number>, o: number, stride: number) {
    const v = new THREE.Vector3();
    for (const i of ids) v.add(new THREE.Vector3(a[o + stride * i], a[o + stride * i + 1], a[o + stride * i + 2]));
    return v.divideScalar(ids.length);
  }
  /** 偏低的那一批节点有多高（取两成分位，免得被个别碎片带偏） */
  private low(ids: number[], a: ArrayLike<number>, o: number, stride: number) {
    const y = ids.map((i) => a[o + stride * i + 1]).sort((p, q) => p - q);
    return y[Math.floor(y.length * 0.2)];
  }

  /** @param back 眼睛退到后座的程度 0..1 */
  update(a: Float32Array, o: number, stride: number, yaw: number, back: number) {
    const at = EYE.clone().lerp(REAR, back);
    const roof = this.roof.filter((i) => Math.hypot(this.rest[3 * i] - at.x, this.rest[3 * i + 2] - at.z) < 0.4);
    const f = this.mean(this.floor, a, o, stride);
    const fwd = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw)),
      right = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    // 地板的倾斜：对节点做一次直线拟合
    let sx = 0,
      sz = 0,
      xx = 0,
      zz = 0;
    for (const i of this.floor) {
      const dx = a[o + stride * i] - f.x,
        dy = a[o + stride * i + 1] - f.y,
        dz = a[o + stride * i + 2] - f.z;
      const u = dx * fwd.x + dz * fwd.z,
        v = dx * right.x + dz * right.z;
      sx += u * dy;
      xx += u * u;
      sz += v * dy;
      zz += v * v;
    }
    this.yaw = yaw;
    this.pitch = Math.atan(sx / xx);
    this.roll = Math.atan(sz / zz);
    const top = this.low(roof, a, o, stride);
    const room = top - f.y;
    const full = this.low(roof, this.rest, 0, 3) - this.r0.floor.y;
    this.room = room / full;
    const k = (at.y - this.r0.floor.y) / full;
    this.eye.copy(f).addScaledVector(fwd, at.x - this.r0.floor.x).addScaledVector(right, at.z - this.r0.floor.z);
    this.eye.y = Math.max(0.17, Math.min(f.y + room * k, top - 0.075));
    this.led.copy(this.mean(this.dash, a, o, stride)).y += 0.104;
    this.bay = this.mean(this.hood, a, o, stride).y / this.r0.hood;
    this.near.forEach((n, s) => {
      const c = this.mean(n, a, o, stride);
      const lamp = this.lamps[s];
      lamp.pos.copy(c).addScaledVector(fwd, 0.06);
      if (Math.abs(c.distanceTo(f) - this.r0.spread[s]) > 0.17 || c.y < 0.45) lamp.ok = false;
    });
  }
}

/** 车的“反应”：碰一下就响警报、打双闪；线路和电瓶坏了，声音走调、灯忽明忽暗，最后没电。 */
export class Nerves {
  /** 警报有没有触发 */
  alarm = false;
  /** 电压 0..1 */
  volt = 1;
  /** 喇叭现在响不响、双闪亮不亮 */
  horn = 0;
  blink = 0;
  private t = 0;
  private since = 0;
  private fault = 0;

  /** @param touched 有没有被碰到；crushed 发动机舱剩余高度；room 车厢剩余高度 */
  update(dt: number, touched: boolean, crushed: number, room: number) {
    this.t += dt;
    if (touched && !this.alarm) {
      this.alarm = true;
      this.since = this.t;
    }
    if (this.alarm) {
      // 发动机舱越扁，漏电越快；车厢塌了基本就断了
      const drain = 0.004 + 0.035 * Math.max(0, 0.9 - crushed) + 0.16 * Math.max(0, 0.62 - room);
      this.volt = Math.max(0, this.volt - drain * dt);
      this.fault = Math.max(0, this.fault - dt);
      if (this.fault === 0 && Math.random() < dt * (1 - this.volt) * 5) this.fault = 0.04 + Math.random() * 0.22 * (1.2 - this.volt);
    }
    const s = (this.t - this.since) % 0.92;
    const on = this.alarm && s < 0.46 && this.volt > 0.03;
    const cut = this.fault > 0 ? 0.12 : 1;
    this.horn = on ? cut : 0;
    this.blink = on ? cut * Math.min(1, this.volt * 1.4) : 0;
  }
  /** 灯丝亮度随电压掉得比电压快 */
  get filament() {
    return this.volt ** 1.7 * (this.fault > 0 ? 0.25 : 1);
  }
}
