/**
 * 第二场“夜院”的导演：剧本决定坦克怎么开，物理决定后果，
 * 这里把结果变成镜头、灯光、车的反应和声音。
 */
import * as THREE from 'three';
import type { Ears, SoundFrame } from './audio';
import { WallView } from './render/brick';
import { Cabin, Nerves, RECOIL } from './render/cabin';
import type { CarTemplate, CarView } from './render/carView';
import type { Effects } from './render/effects';
import type { TankView } from './render/tankView';
import { Yard } from './render/yard';
import { NODE_STRIDE, TANK_FLOATS, type Frame } from './sim/protocol';
import { buildWall } from './sim/rubble';
import { SoftBuilder } from './sim/softbody';
import type { DriveInput } from './sim/tank';
import type { TrackKind } from './spec';
import { Story, YARD, yardConfig, type Beat } from './story';

/** auto：先在车里，车厢没了就切到车外；near：自己绕着看 */
export type View = 'auto' | 'near';
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const wrap = (a: number) => a - Math.round(a / (2 * Math.PI)) * 2 * Math.PI;

/** 机位跟着剧情走；只有倒车多切一次 */
type Shot = Beat | 'peel';
/** 车外的机位，都在车自己的高度上：[起点, 终点, 看哪儿, 推多少秒] */
const SHOTS: Partial<Record<Shot, [THREE.Vector3, THREE.Vector3, THREE.Vector3, number]>> = {
  claw: [V(-3.6, 0.5, 2.6), V(-3.2, 0.5, 2.3), V(-1.9, 0.75, 0.2), 9],
  cave: [V(-2.3, 0.72, 3.0), V(-1.9, 0.68, 2.7), V(-0.1, 0.8, 0.1), 14],
  grind: [V(-2.3, 0.72, 3.0), V(-1.7, 0.62, 2.5), V(-0.1, 0.8, 0.1), 14],
  through: [V(9.0, 0.8, 2.5), V(8.3, 0.7, 2.3), V(2.4, 1.15, -0.7), 9],
  return: [V(-1.4, 0.5, 3.5), V(-2.1, 0.5, 3.3), V(0.2, 0.75, 0), 6],
  // 车头退过去以后，站在倒掉的墙那头往前看：履带正对着镜头把铁皮往上卷
  peel: [V(3.7, 1.0, 0.75), V(3.1, 0.92, 0.45), V(-1.5, 0.75, -0.55), 8],
  after: [V(-3.3, 0.5, 2.3), V(-2.7, 0.42, 1.9), V(0.1, 0.55, 0.1), 7],
  again: [V(1.0, 0.62, 2.95), V(0.8, 0.58, 2.75), V(-3.6, 1.0, -0.3), 9],
  stay: [V(2.5, 0.42, 3.95), V(2.0, 0.38, 3.7), V(0.3, 0.55, 0.9), 6],
  leave: [V(0.4, 0.55, 2.5), V(0.7, 0.5, 2.2), V(-4.5, 0.9, -0.6), 9],
};

export class Night {
  readonly yard: Yard;
  view: View = 'auto';
  /** 快进到坦克动手之前 */
  hurry = false;
  /** 画面压黑的程度 0..1 */
  veil = 1;
  story = new Story();
  nerves = new Nerves();
  private wall: WallView | null = null;
  private cabin!: Cabin;
  private wallAt = 0;
  /** 车厢已经塌了，镜头到了车外 */
  private out = false;
  private cut = 0;
  private shot: Shot = 'far';
  private shotAt = 0;
  private clock = 0;
  private open = 0;
  private behind = 0;
  private back: { rt: THREE.WebGLRenderTarget; cam: THREE.PerspectiveCamera; n: number } | null = null;
  private lights = 1;
  private broken = 0;
  private head = { yaw: Math.PI, pitch: 0 };
  private look = { yaw: 0, pitch: 0, held: false, idle: 9 };
  private aim: THREE.Vector3 | null = null;
  private touched = false;
  /** 挡泥板被齿咬住时履带走到了哪儿 */
  private caught: number | null = null;
  private belts: [number, number] = [0, 0];
  private tracks: TrackKind = 'steel';
  private recoil = 0;
  private pinned = false;
  private lastH = 1.4;
  private fell = 0;
  private bricks = 0;
  private stamp = 0;
  private shake = 0;
  private tankFwd = V(1, 0, 0);
  private tankSide = V(0, 0, 1);
  /** 这一刻有没有重击：交给声音和手机震动 */
  thump = 0;

  constructor(renderer: THREE.WebGLRenderer, shadow: number, lite: boolean) {
    this.yard = new Yard(renderer, shadow, lite);
    if (!lite) this.back = { rt: new THREE.WebGLRenderTarget(384, 98, { type: THREE.HalfFloatType, samples: 4 }), cam: new THREE.PerspectiveCamera(17, 384 / 98, 0.08, 60), n: 0 };
  }

  /** 重新布置场地 */
  reset(tpl: CarTemplate, tank: TankView, fx: Effects) {
    if (this.wall) {
      this.yard.scene.remove(this.wall.group);
      this.wall.dispose();
    }
    this.wall = new WallView(buildWall(new SoftBuilder(), yardConfig(0.1).wall!).blocks);
    this.yard.scene.add(this.wall.group);
    this.wallAt = TANK_FLOATS + tpl.n * NODE_STRIDE;
    this.cabin = new Cabin(tpl);
    this.story = new Story();
    this.nerves = new Nerves();
    Object.assign(this, { out: false, cut: 0, shot: 'far', shotAt: 0, clock: 0, open: 0, behind: 0, lights: 1, broken: 0, touched: false, recoil: 0, pinned: false, lastH: 1.4, fell: 0, bricks: 0, stamp: 0, shake: 0, thump: 0, hurry: false, veil: 1, aim: null });
    this.head = { yaw: Math.PI, pitch: 0 };
    this.look = { yaw: 0, pitch: 0, held: false, idle: 9 };
    tank.turretYaw = 0;
    tank.gunPitch = 0.12;
    tank.tearFlap(0, 0);
    this.caught = null;
    tank.group.add(this.yard.rig);
    fx.light.uAmb.value = 0.035;
  }

  get beat() {
    return this.story.beat;
  }
  /** 坦克还没碰到车，可以跳过 */
  get waiting() {
    return ['far', 'enter', 'aim', 'stare', 'lift'].includes(this.beat);
  }
  get ended() {
    return this.beat === 'end';
  }
  get inside() {
    return this.view === 'auto' && !this.out;
  }

  drive(f: Frame['stats'], x: number, z: number, yaw: number): DriveInput {
    const o = this.story.drive({ time: f.time, x, z, yaw, speed: f.speed, contacts: f.contacts, height: f.height[0] });
    this.aim = o.aim ? V(...o.aim) : null;
    this.stamp = f.time;
    return o.input;
  }

  /** 每收到一帧仿真结果调用一次 */
  apply(f: Frame, a: Float32Array, tank: TankView, fx: Effects) {
    this.belts = [a[9], a[10]];
    this.tracks = tank.tracks;
    // 挡泥板先被车头压弯，贴上履带就被齿咬住往下扯（这块薄件不参与受力，只跟着车头位置和履带行程动）
    const bend = clamp((this.tankPos.x + 5.62) / 0.4, 0, 1) * 0.42;
    if (this.touched && bend >= 0.42) this.caught ??= a[8];
    tank.tearFlap(this.caught === null ? bend : 0.42, this.caught === null ? 0 : Math.max(0, a[8] - this.caught));
    if (f.dirty[1]) this.open = this.wall!.update(a, this.wallAt, NODE_STRIDE);
    if (f.dirty[0]) {
      // 坦克车头逼到跟前，眼睛就往后座退，始终隔着将近一米看它压过来
      const [cx, cz, yaw] = f.stats.center[0];
      const nose = this.on(this.tankPos, 3.35, 0, 1.2);
      const gap = (nose.x - cx) * Math.cos(yaw) - (nose.z - cz) * Math.sin(yaw);
      const want = clamp((0.95 - gap) / RECOIL, 0, 1);
      this.recoil += clamp(want - this.recoil, -0.02, 0.02);
      this.cabin.update(a, TANK_FLOATS, NODE_STRIDE, yaw, this.recoil);
      // 退无可退，车头已经到眼前
      this.pinned = gap < 0.95 - RECOIL - 0.62;
      const drop = this.lastH - f.stats.height[0];
      this.fell = this.fell * 0.9 + Math.max(0, drop);
      this.lastH = f.stats.height[0];
      if (this.fell > 0.035) {
        this.thump = Math.max(this.thump, Math.min(1, this.fell * 9));
        this.fell = 0;
      }
    }
    if (f.stats.contacts > 0) {
      if (!this.touched) this.thump = Math.max(this.thump, 0.4);
      this.touched = true;
    }
    this.tankFwd.set(1, 0, 0).applyQuaternion(tank.group.quaternion);
    this.tankSide.set(0, 0, 1).applyQuaternion(tank.group.quaternion);
    for (const e of f.events) {
      // 齿每挂住再撕开一次，车身就跟着一顿
      if (e.type === 'rip' && e.torn) this.thump = Math.max(this.thump, Math.min(0.32, 0.1 + 0.1 * Math.hypot(...e.vel)));
      if (e.type === 'shatter' || e.type === 'crack') this.broken++;
      if (e.type === 'brick') {
        fx.crumble(e.pos[0], e.pos[1], e.pos[2], e.n, 1.1);
        this.bricks += e.n;
        if (this.bricks > 90) {
          this.bricks = 0;
          this.thump = Math.max(this.thump, 0.9);
        }
      }
    }
    if (!this.out && (this.pinned || this.cabin.room < 0.62)) {
      this.out = true;
      this.cut = this.view === 'auto' ? 1.7 : 0;
      if (this.cut) this.thump = 1;
      this.shot = this.beat;
      this.shotAt = this.clock;
    }
  }

  /** 每个显示帧调用一次，dt 是真实时间 */
  update(dt: number, cam: THREE.PerspectiveCamera, car: CarView, tank: TankView, fx: Effects) {
    this.clock += dt;
    const { nerves, cabin, yard, beat } = this;
    tank.aim(this.aim, dt * (this.hurry ? 6 : 1));

    // 坦克大灯：压完退回去会熄掉，再来的时候突然亮起
    const t = this.story.elapsed(this.stamp);
    const on = beat === 'far' ? 0 : beat === 'after' ? (t < 1.6 ? 1 : 0) : beat === 'end' ? 0 : 1;
    this.lights += (on - this.lights) * Math.min(1, dt * (on ? 16 : 7));
    tank.lamp.emissiveIntensity = 14 * this.lights;

    nerves.update(dt, this.touched, cabin.bay, cabin.room);
    const [l, r] = cabin.lamps;
    const g = nerves.filament * nerves.blink;
    car.glow.value.set(l.ok ? g : 0, r.ok ? g : 0, nerves.blink * (0.25 + 0.75 * nerves.filament), nerves.blink * 0.5);
    const fwd = V(Math.cos(cabin.yaw), 0, -Math.sin(cabin.yaw));
    yard.carHeads.forEach((h, i) => {
      const s = cabin.lamps[i];
      h.position.copy(s.pos).addScaledVector(fwd, 0.12);
      h.target.position.copy(s.pos).addScaledVector(fwd, 8).y = 0.2;
      h.intensity = s.ok ? 60 * g : 0;
    });
    yard.blinker.position.copy(l.pos).add(r.pos).multiplyScalar(0.5).addScaledVector(fwd, -0.45).y = 0.82;
    const flash = nerves.blink * (0.25 + 0.75 * nerves.filament);
    yard.blinker.intensity = 7 * flash;
    yard.blinker.color.set(0xff8a1e);
    if (this.inside && this.recoil > 0.35) {
      // 退到后座以后，看见的是车尾双闪打在身后砖墙上、再反射进来的橙光
      yard.blinker.position.copy(cabin.eye).addScaledVector(fwd, -0.7).y += 0.02;
      yard.blinker.intensity = 6.5 * flash;
      yard.blinker.color.set(0xff9a40); // 蓝分量高一点，内饰的着色器就当它是车里的光，不压暗
    }

    // 防盗灯平时一秒眨一下，警报响了就急促地闪
    const wink = this.clock % (nerves.alarm ? 0.23 : 1.4) < 0.09 ? 1 : 0;
    yard.led.position.copy(cabin.led);
    yard.led.material.opacity = wink * Math.min(1, nerves.volt * 2) * (cabin.room > 0.45 ? 1 : 0);

    yard.dome.position.copy(cabin.eye).addScaledVector(fwd, 0.12 + 0.2 * (1 - this.recoil)).y += 0.1 * cabin.room;
    yard.dome.intensity = this.touched && cabin.room > 0.12 ? 2.4 * nerves.filament : 0;

    yard.spark.position.copy(fx.bite.pos).addScaledVector(fwd, -0.38).y -= 0.08; // 火星在履带朝车这一面
    yard.spark.intensity = fx.bite.scrape > 0.03 ? fx.bite.scrape * (1.6 + 5 * Math.random()) : 0;

    this.thump *= Math.exp(-dt * 6);
    this.shake = Math.max(this.shake * Math.exp(-dt * 5), this.thump, 0.3 * fx.bite.scrape);
    this.place(dt, cam);
    // 墙快撑不住的时候，墙后的光先亮起来
    const past = ['through', 'over', 'return', 'after', 'again', 'stay', 'leave', 'end'].includes(beat);
    this.behind += clamp((past ? 1 : this.open) - this.behind, -dt, dt * 1.2);
    yard.update(cam, this.clock, this.lights, this.behind);
    yard.dust.forEach((d, i) => {
      fx.light.uLP.value[i].copy(d.pos);
      fx.light.uLD.value[i].copy(d.dir);
      fx.light.uLC.value[i].copy(d.color);
    });

    // 压黑：开场淡入、车顶塌下来那一瞬、快进时、结尾
    this.cut = Math.max(0, this.cut - dt);
    const black = this.hurry || this.cut > 0.45 || (this.ended && t > 1.5) ? 1 : 0;
    const rate = this.cut > 0 ? 30 : black ? 1.6 : 1.1;
    this.veil += clamp(black - this.veil, -rate * dt, rate * dt);
  }

  /** 坦克身上的一点，换成世界坐标 */
  private on(tank: { x: number; y: number; z: number }, x: number, y: number, z: number) {
    return V(tank.x, y, tank.z).addScaledVector(this.tankFwd, x).addScaledVector(this.tankSide, z);
  }
  readonly tankPos = V(-20, 1, -17);
  readonly muzzle = V(0, 0, 0);

  /** 在车里时盯着什么：先是院口，再是炮口，再是爬上来的履带 */
  private threat(): THREE.Vector3 {
    const t = this.tankPos;
    switch (this.beat) {
      case 'far':
        return V(-15, 1.5, -3.2);
      case 'enter':
        return t.z < -9 ? V(-15, 1.5, -3.6) : V(t.x, 1.45, t.z).lerp(V(-14, 1.4, -2.4), t.x < -17 ? 0.6 : 0);
      case 'aim':
        return this.muzzle.clone().lerp(this.on(t, 2, 1.2, 0), 0.45);
      case 'stare':
        return this.muzzle.clone();
      case 'lift':
        return this.muzzle.clone().lerp(this.on(t, 3, 1.0, 0.5), 0.6);
      case 'touch':
      case 'bump':
      case 'back':
        return this.on(t, 3.0, 0.95, 0.9);
      default:
        return this.on(t, 3.0, 0.95, 1.2);
    }
  }

  private place(dt: number, cam: THREE.PerspectiveCamera) {
    const { cabin, look } = this;
    const portrait = cam.aspect < 1;
    const near = this.tankPos.distanceTo(cabin.eye);
    const speed = Math.max(Math.abs(this.belts[0]), Math.abs(this.belts[1]));
    // 发动机和履带把地面抖起来，越近越厉害
    const hum = (0.0011 + 0.0022 * Math.min(1.5, speed)) / (1 + (near / 5) ** 2) + 0.012 * this.shake;
    const n = () => (Math.random() - 0.5) * 2 * hum;
    if (this.inside) {
      const eye = cabin.eye;
      const d = this.threat().sub(eye);
      const far = Math.max(1.2, Math.hypot(d.x, d.z));
      const yaw = clamp(wrap(Math.atan2(-d.z, d.x) - cabin.yaw), -0.95, 0.95);
      const pitch = clamp(Math.atan2(d.y, far), -0.32, 0.42);
      const k = 1 - Math.exp(-dt * 1.5);
      this.head.yaw += (cabin.yaw + yaw - this.head.yaw) * k;
      this.head.pitch += (pitch - this.head.pitch) * k;
      look.idle += dt;
      if (!look.held && look.idle > 2.5) {
        const b = Math.exp(-dt * 1.2);
        look.yaw *= b;
        look.pitch *= b;
      }
      cam.position.set(eye.x + n(), eye.y + n(), eye.z + n());
      cam.rotation.set(this.head.pitch + look.pitch + cabin.pitch * 0.6 + n() * 0.5, this.head.yaw + look.yaw - Math.PI / 2, cabin.roll * 0.8 + n() * 0.5, 'YXZ');
      this.lens(cam, portrait ? 74 : 50, 0.03);
      return;
    }
    if (this.view === 'near') {
      this.lens(cam, portrait ? 58 : 42, 0.05);
      return;
    }
    const next: Shot = this.beat === 'return' && this.tankPos.x < -0.2 ? 'peel' : this.beat;
    if (SHOTS[next] && next !== this.shot) {
      this.shot = next;
      this.shotAt = this.clock;
    }
    const [a, b, at, sec] = SHOTS[this.shot] ?? SHOTS.cave!;
    const u = clamp((this.clock - this.shotAt) / sec, 0, 1);
    cam.position.lerpVectors(a, b, u * u * (3 - 2 * u));
    cam.position.x += n();
    cam.position.y += n();
    const to = at.clone();
    if (this.beat === 'leave' || this.beat === 'again') to.lerp(this.on(this.tankPos, 2, 1, 0), 0.45);
    cam.lookAt(to);
    this.lens(cam, portrait ? 66 : 44, 0.05);
  }
  private lens(cam: THREE.PerspectiveCamera, fov: number, near: number) {
    if (cam.fov === fov && cam.near === near) return;
    cam.fov = fov;
    cam.near = near;
    cam.updateProjectionMatrix();
  }

  /** 后视镜：每隔几帧往后看一眼，照出来的正是那堵墙 */
  mirror(renderer: THREE.WebGLRenderer, car: CarView) {
    const b = this.back;
    if (!b || !this.inside || this.cabin.room < 0.7) return;
    car.behind.value = b.rt.texture;
    if (b.n++ % 5) return;
    const yaw = this.cabin.yaw;
    b.cam.position.copy(this.cabin.eye).add(V(Math.cos(yaw) * 0.28 + Math.sin(yaw) * 0.3, 0.13, -Math.sin(yaw) * 0.28 + Math.cos(yaw) * 0.3));
    b.cam.rotation.set(-0.05, yaw + Math.PI / 2, 0, 'YXZ');
    const shadows = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(b.rt);
    renderer.render(this.yard.scene, b.cam);
    renderer.setRenderTarget(null);
    renderer.shadowMap.autoUpdate = shadows;
  }

  /** 拖动画面转头 */
  drag(dx: number, dy: number, held: boolean) {
    const { look } = this;
    look.held = held;
    look.idle = 0;
    look.yaw = clamp(look.yaw + dx * 0.0032, -2.6, 2.6);
    look.pitch = clamp(look.pitch + dy * 0.0026, -0.7, 0.8);
  }

  sound(f: Frame['stats'], ears: Ears, fx: Effects, slow: number): SoundFrame {
    const [cx, cz] = f.center[0];
    const t = this.story.elapsed(this.stamp);
    // 停在面前盯着的时候轰两脚油门
    const roar = (this.beat === 'stare' && ((t > 2.6 && t < 3.3) || (t > 4.1 && t < 5.4))) || (this.beat === 'after' && t > 4.6);
    const work = Math.min(1, Math.max(Math.abs(this.belts[0]), Math.abs(this.belts[1])) * 0.16 + f.engineLoad * 0.7);
    ears.shut = this.inside ? Math.max(0.15, 0.88 - 0.24 * this.broken) : 0;
    let grit = 0;
    if (f.contacts || Math.abs(this.belts[0]) > 0.05)
      for (const s of [-1, 1]) {
        const p = this.on(this.tankPos, 0.2, 0, s * 1.4);
        grit += fx.glass.under(p.x, p.z, this.tankFwd.x, -this.tankFwd.z, 2.3, 0.3) + 0.4 * fx.brick.under(p.x, p.z, this.tankFwd.x, -this.tankFwd.z, 2.3, 0.3);
      }
    return {
      ears,
      tank: this.tankPos,
      fwd: this.tankFwd,
      side: this.tankSide,
      belts: this.belts,
      tracks: this.tracks,
      load: Math.max(f.engineLoad, roar ? 0.8 : 0),
      rev: roar ? 0.95 : work,
      power: f.power * slow,
      broken: f.broken,
      car: V(cx, 0.8, cz),
      bite: fx.bite.pos,
      scrape: fx.bite.scrape,
      rips: fx.bite.rips,
      grit,
      horn: this.nerves.horn,
      volt: this.nerves.volt,
      slow,
      echo: 0.5,
    };
  }
}

/** 坦克离院墙的最近处，镜头别钻到墙里去 */
export const YARD_BOX = new THREE.Box3(V(YARD.mouth + 0.6, 0.18, YARD.left + 0.4), V(YARD.wall + 6, 6, YARD.right - 0.35));
