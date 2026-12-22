/**
 * 全部用 WebAudio 合成，没有音频素材文件。
 * 思路：开头先把一批短声音（履带板落地、铁皮皱折、金属呻吟、玻璃、砖块…）算成小样本，
 * 再由仿真数据决定什么时候、在哪里、用多大力气触发。每个声源按位置做左右、远近和隔音。
 */
import type { Vector3 } from 'three';
import { TRACKS, type TrackKind } from './spec';

export interface Ears {
  pos: Vector3;
  right: Vector3;
  /** 0 在外面，1 关在车厢里（玻璃碎了会降下来） */
  shut: number;
}
export interface SoundFrame {
  ears: Ears;
  tank: Vector3;
  /** 坦克前向与右向 */
  fwd: Vector3;
  side: Vector3;
  belts: [number, number];
  tracks: TrackKind;
  load: number;
  /** 发动机转速 0 怠速 .. 1 最高 */
  rev: number;
  /** 塑性变形功率 W，断裂数 */
  power: number;
  broken: number;
  car: Vector3;
  /** 履带齿刮车身：在哪儿、多猛 0..1、这一帧撕开几处 */
  bite: Vector3;
  scrape: number;
  rips: number;
  /** 履带下压着多少玻璃渣 */
  grit: number;
  /** 喇叭：响度、电压 */
  horn: number;
  volt: number;
  slow: number;
  /** 场地混响 0..1 */
  echo: number;
}

type Bank = AudioBuffer[];
const rnd = (a: number, b: number) => a + Math.random() * (b - a);

/** 一个声源：低通（距离与隔音）→ 左右 → 总线 */
class Source {
  readonly in: GainNode;
  private lp: BiquadFilterNode;
  private pan: StereoPannerNode;
  constructor(
    private c: BaseAudioContext,
    out: AudioNode,
    wet: AudioNode,
    /** 多远（米）开始明显变小 */
    private ref: number,
    /** 关在车里时低通降到多少 Hz */
    private muffled: number,
  ) {
    this.in = c.createGain();
    this.in.gain.value = 0;
    this.lp = c.createBiquadFilter();
    this.lp.type = 'lowpass';
    this.pan = c.createStereoPanner();
    this.in.connect(this.lp).connect(this.pan).connect(out);
    this.pan.connect(wet);
  }
  place(e: Ears, x: number, y: number, z: number) {
    const t = this.c.currentTime;
    const dx = x - e.pos.x,
      dy = y - e.pos.y,
      dz = z - e.pos.z;
    const d = Math.hypot(dx, dy, dz);
    const side = (dx * e.right.x + dy * e.right.y + dz * e.right.z) / Math.max(0.6, d);
    const g = 1 / (1 + (d / this.ref) ** 1.35);
    this.in.gain.setTargetAtTime(g * (1 - 0.35 * e.shut), t, 0.05);
    const air = 16000 / (1 + (d / 14) ** 1.5);
    this.lp.frequency.setTargetAtTime(air * (1 - e.shut) + Math.min(air, this.muffled) * e.shut, t, 0.05);
    this.pan.pan.setTargetAtTime(side * 0.8, t, 0.05);
  }
}

export class Sound {
  private ctx: AudioContext | null = null;
  private c!: BaseAudioContext;
  private master!: GainNode;
  private src!: Record<'engine' | 'left' | 'right' | 'car' | 'bite' | 'horn' | 'wall', Source>;
  private bank!: Record<'link' | 'pad' | 'scuff' | 'squeak' | 'groan' | 'crumple' | 'boom' | 'glass' | 'grit' | 'brick' | 'tick' | 'tyre' | 'rip' | 'claw', Bank>;
  private engine!: { beat: AudioBufferSourceNode; knock: AudioBufferSourceNode; low: BiquadFilterNode; body: GainNode; clack: GainNode; whine: OscillatorNode; air: GainNode };
  private tone!: { osc: OscillatorNode[]; gain: GainNode; drive: BiquadFilterNode };
  private rumble!: GainNode;
  private wet!: GainNode;
  private hush!: GainNode;
  private way = [0, 0];
  private debt = { squeak: 0, crumple: 0, grit: 0, tick: 0, claw: 0 };
  private nextGroan = 0;
  private heat = 0;
  private revs = 0;
  enabled = false;

  /** 必须由用户操作触发 */
  async toggle(on = !this.enabled): Promise<boolean> {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.build(this.ctx);
    }
    this.enabled = on;
    if (on) await this.ctx.resume();
    this.master.gain.setTargetAtTime(on ? 0.9 : 0, this.ctx.currentTime, 0.08);
    return on;
  }
  /** 录像时把声音也录进去 */
  stream(): MediaStream | null {
    if (!this.ctx || !this.enabled) return null;
    const d = this.ctx.createMediaStreamDestination();
    this.master.connect(d);
    return d.stream;
  }

  build(c: BaseAudioContext) {
    this.c = c;
    this.master = c.createGain();
    this.master.gain.value = 0;
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.ratio.value = 5;
    comp.attack.value = 0.004;
    comp.release.value = 0.22;
    const limit = c.createWaveShaper();
    limit.curve = Float32Array.from({ length: 1025 }, (_, i) => Math.tanh(((i - 512) / 512) * 1.25) * 0.92);
    this.master.connect(comp).connect(limit).connect(c.destination);

    const room = c.createConvolver();
    room.buffer = this.make(1.1, (d, sr) => {
      let y = 0;
      for (let i = 0; i < d.length; i++) {
        const t = i / sr;
        y += (rnd(-1, 1) - y) * 0.35;
        d[i] = y * Math.exp(-t * 5.2) * (t < 0.012 ? 0 : 1);
      }
      // 砖墙之间的几次明显回声
      for (const [t, a] of [[0.021, 0.9], [0.037, 0.7], [0.058, 0.5], [0.083, 0.35]]) d[Math.floor(t * sr)] += a;
    });
    this.wet = c.createGain();
    this.wet.gain.value = 0;
    room.connect(this.wet).connect(this.master);

    this.src = {
      engine: new Source(c, this.master, room, 10, 1100),
      left: new Source(c, this.master, room, 5, 2200),
      right: new Source(c, this.master, room, 5, 2200),
      car: new Source(c, this.master, room, 3.5, 7000),
      bite: new Source(c, this.master, room, 3.5, 8000),
      horn: new Source(c, this.master, room, 4, 1500),
      wall: new Source(c, this.master, room, 5, 1600),
    };
    this.bank = this.synth();
    this.startLoops();
  }

  private make(sec: number, f: (d: Float32Array<ArrayBuffer>, sr: number) => void, peak = 0): AudioBuffer {
    const sr = this.c.sampleRate;
    const b = this.c.createBuffer(1, Math.max(1, Math.floor(sec * sr)), sr);
    const d = b.getChannelData(0);
    f(d, sr);
    if (peak) {
      let m = 1e-9;
      for (const v of d) m = Math.max(m, Math.abs(v));
      for (let i = 0; i < d.length; i++) d[i] *= peak / m;
    }
    return b;
  }

  /** 一组共振：给每个激励脉冲叠加若干衰减正弦 */
  private ring(d: Float32Array, sr: number, at: number, modes: [number, number, number][], amp: number) {
    const i0 = Math.floor(at * sr);
    for (const [f, a, tau] of modes) {
      const n = Math.min(d.length - i0, Math.floor(tau * 6 * sr));
      const w = (2 * Math.PI * f) / sr,
        k = Math.exp(-1 / (tau * sr));
      let e = a * amp;
      const ph = rnd(0, 0.6);
      for (let i = 0; i < n; i++, e *= k) d[i0 + i] += Math.sin(w * i + ph) * e;
    }
  }
  private hiss(d: Float32Array, sr: number, at: number, len: number, amp: number, soft: number) {
    const i0 = Math.floor(at * sr),
      n = Math.min(d.length - i0, Math.floor(len * 5 * sr));
    let y = 0;
    for (let i = 0; i < n; i++) {
      y += (rnd(-1, 1) - y) * soft;
      d[i0 + i] += y * amp * Math.exp(-i / (len * sr));
    }
  }

  private synth(): typeof this.bank {
    const many = (n: number, f: () => AudioBuffer) => Array.from({ length: n }, f);
    return {
      // 一块履带板落地：钢板闷响，加上销子的脆响
      link: many(7, () =>
        this.make(0.26, (d, sr) => {
          const base = rnd(150, 210);
          this.ring(d, sr, 0, [[base, 1, 0.022], [base * 2.31, 0.7, 0.018], [base * 4.1, 0.5, 0.016], [rnd(1500, 1900), 0.34, 0.026], [rnd(2600, 3400), 0.24, 0.03], [rnd(4300, 5600), 0.12, 0.018]], 1);
          this.hiss(d, sr, 0, 0.006, 1.2, 0.8);
          this.ring(d, sr, rnd(0.018, 0.04), [[rnd(2100, 2700), 0.25, 0.022], [rnd(3500, 4200), 0.15, 0.02]], 0.8);
        }, 0.9),
      ),
      // 挂胶的板落地：胶块闷闷一下，只剩连接器轻轻一碰
      pad: many(7, () =>
        this.make(0.2, (d, sr) => {
          this.ring(d, sr, 0, [[rnd(68, 98), 1.2, 0.022], [rnd(150, 210), 0.5, 0.012], [rnd(380, 520), 0.16, 0.008]], 1);
          this.hiss(d, sr, 0, 0.012, 0.22, 0.12);
          this.ring(d, sr, rnd(0.006, 0.03), [[rnd(1200, 1700), 0.05, 0.012], [rnd(2300, 3100), 0.03, 0.01]], 0.8);
        }, 0.8),
      ),
      // 干涩的销子吱一声
      squeak: many(8, () =>
        this.make(rnd(0.22, 0.6), (d, sr) => {
          const f0 = rnd(620, 1500),
            bend = rnd(-0.22, 0.3),
            wob = rnd(17, 38);
          let ph = 0;
          for (let i = 0; i < d.length; i++) {
            const u = i / d.length;
            ph += (2 * Math.PI * f0 * (1 + bend * u + 0.012 * Math.sin((i / sr) * wob * 6.28) + rnd(-0.01, 0.01))) / sr;
            const env = Math.min(1, u * 14) * (1 - u) ** 1.2 * (0.7 + 0.3 * Math.sin((i / sr) * wob * 9));
            d[i] = env * (Math.sin(ph) + 0.55 * Math.sin(2 * ph + 0.4) + 0.4 * Math.sin(3 * ph) + 0.22 * Math.sin(5 * ph));
          }
        }, 0.6),
      ),
      // 铁皮和骨架受力时的呻吟：粘住、滑开、再粘住
      groan: many(8, () =>
        this.make(rnd(1.1, 2.6), (d, sr) => {
          const modes: [number, number, number][] = Array.from({ length: 7 }, (_, k) => [rnd(70, 130) * (1 + k * rnd(0.75, 1.15)), 1 / (1 + k * 0.4), rnd(0.02, 0.06)]);
          let t = 0.01,
            rate = rnd(16, 34);
          const drift = rnd(-0.5, 1.4),
            T = d.length / sr;
          while (t < T - 0.05) {
            const u = t / T;
            this.ring(d, sr, t, modes, Math.sin(Math.PI * u) ** 0.8 * rnd(0.4, 1));
            rate = Math.max(9, rate * (1 + drift * 0.012 + rnd(-0.12, 0.12)));
            t += 1 / rate;
          }
        }, 0.8),
      ),
      // 铁皮一下子折过去：一小串密集的爆裂
      crumple: many(12, () =>
        this.make(rnd(0.1, 0.32), (d, sr) => {
          const T = d.length / sr;
          for (let k = 0; k < 16; k++) {
            const t = rnd(0, 1) ** 1.8 * T * 0.8;
            this.ring(d, sr, t, [[rnd(280, 900), 0.8, rnd(0.004, 0.014)], [rnd(900, 2600), 0.7, rnd(0.003, 0.01)], [rnd(2600, 6200), 0.4, rnd(0.002, 0.006)]], rnd(0.2, 1) * (1 - t / T));
            this.hiss(d, sr, t, 0.003, rnd(0.2, 0.7), 0.7);
          }
        }, 0.85),
      ),
      // 大块结构塌下去
      boom: many(4, () =>
        this.make(1.3, (d, sr) => {
          this.ring(d, sr, 0, [[rnd(38, 50), 1.5, 0.2], [rnd(74, 96), 1, 0.12], [rnd(150, 210), 0.6, 0.07], [rnd(330, 460), 0.35, 0.05]], 1);
          this.hiss(d, sr, 0, 0.05, 0.8, 0.12);
          for (let k = 0; k < 26; k++) this.ring(d, sr, rnd(0, 1) ** 2 * 0.7, [[rnd(200, 2400), 0.3, rnd(0.004, 0.03)]], rnd(0.2, 1));
        }, 0.95),
      ),
      // 整块玻璃炸开，再哗啦啦落一地
      glass: many(4, () =>
        this.make(1.5, (d, sr) => {
          this.hiss(d, sr, 0, 0.018, 1.3, 0.95);
          for (let k = 0; k < 150; k++) {
            const t = 0.004 + rnd(0, 1) ** 2.2 * 1.25;
            this.ring(d, sr, t, [[rnd(2600, 9500), 1, rnd(0.004, 0.022)]], rnd(0.05, 0.4) * (1.1 - t / 1.4));
          }
        }, 0.8),
      ),
      // 履带把玻璃渣和碎石碾进地里
      grit: many(10, () =>
        this.make(rnd(0.03, 0.09), (d, sr) => {
          const T = d.length / sr;
          for (let k = 0; k < 7; k++) this.ring(d, sr, rnd(0, 0.7) * T, [[rnd(1900, 7600), 1, rnd(0.001, 0.005)]], rnd(0.2, 1));
          this.hiss(d, sr, 0, 0.006, 0.5, 0.9);
        }, 0.6),
      ),
      // 一道齿把铁皮撕开：咔地一下咬进去，接着越撕越尖的一串裂响
      rip: many(8, () =>
        this.make(rnd(0.16, 0.36), (d, sr) => {
          const T = d.length / sr;
          this.ring(d, sr, 0, [[rnd(140, 230), 1.2, 0.02], [rnd(420, 700), 0.8, 0.014]], 1);
          const f = rnd(900, 1500);
          for (let t = 0.006; t < T * 0.85; t += rnd(0.0025, 0.0075)) {
            const u = t / T;
            this.ring(d, sr, t, [[f * (1 + 0.7 * u) * rnd(0.85, 1.2), 0.8, 0.0035], [rnd(2800, 5200), 0.5, 0.002]], rnd(0.3, 1) * (1 - u) ** 0.7);
            this.hiss(d, sr, t, 0.0014, rnd(0.2, 0.6), 0.85);
          }
        }, 0.85),
      ),
      // 一块履带板的齿从钢板上刨过去：粗重的一下，带着金属尖叫的尾巴
      claw: many(9, () =>
        this.make(rnd(0.11, 0.2), (d, sr) => {
          const T = d.length / sr;
          const f = rnd(520, 860),
            w = rnd(60, 110);
          let ph = 0,
            y = 0;
          this.ring(d, sr, 0, [[rnd(110, 170), 1.4, 0.022], [rnd(300, 460), 0.9, 0.014], [rnd(1800, 2600), 0.35, 0.01]], 1);
          for (let i = 0; i < d.length; i++) {
            const u = i / d.length,
              t = i / sr;
            ph += (2 * Math.PI * f * (1 + 0.25 * u + rnd(-0.05, 0.05))) / sr;
            y += (rnd(-1, 1) - y) * 0.55;
            const chatter = 0.45 + 0.55 * Math.abs(Math.sin(Math.PI * w * t));
            const saw = Math.sin(ph) + 0.7 * Math.sin(2 * ph + 1) + 0.6 * Math.sin(3 * ph) + 0.45 * Math.sin(5 * ph + 2) + 0.3 * Math.sin(7 * ph);
            d[i] += (0.34 * saw + 0.9 * y) * chatter * Math.min(1, u * 9) * (1 - u) ** 0.8 * (T > 0 ? 0.8 : 0);
          }
        }, 0.85),
      ),
      // 胶块在铁皮上打滑：发闷的搓擦，带一点橡胶的吱扭
      scuff: many(7, () =>
        this.make(rnd(0.16, 0.3), (d, sr) => {
          const f = rnd(210, 360);
          let ph = 0,
            y = 0,
            z = 0;
          this.ring(d, sr, 0, [[rnd(80, 120), 1.0, 0.03], [rnd(210, 320), 0.4, 0.016]], 1);
          for (let i = 0; i < d.length; i++) {
            const u = i / d.length;
            ph += (2 * Math.PI * f * (1 + 0.18 * Math.sin(u * 5) + rnd(-0.03, 0.03))) / sr;
            y += (rnd(-1, 1) - y) * 0.2;
            z += (y - z) * 0.3;
            d[i] += (1.5 * z + 0.16 * Math.sin(ph) + 0.08 * Math.sin(2 * ph)) * Math.min(1, u * 7) * (1 - u);
          }
        }, 0.7),
      ),
      brick: many(6, () =>
        this.make(rnd(0.3, 0.7), (d, sr) => {
          this.ring(d, sr, 0, [[rnd(85, 140), 1.2, 0.035], [rnd(240, 420), 0.7, 0.018], [rnd(700, 1200), 0.35, 0.01]], 1);
          this.hiss(d, sr, 0, 0.02, 0.7, 0.3);
          for (let k = 0; k < 14; k++) this.hiss(d, sr, rnd(0.02, 0.4) * (d.length / sr), 0.003, rnd(0.1, 0.5), 0.55);
        }, 0.85),
      ),
      // 压完以后，金属慢慢松劲的滴答声
      tick: many(8, () => this.make(0.12, (d, sr) => this.ring(d, sr, 0, [[rnd(1500, 4200), 1, rnd(0.006, 0.02)], [rnd(4200, 7400), 0.5, 0.005]], 1), 0.5)),
      tyre: many(2, () =>
        this.make(1.4, (d, sr) => {
          this.ring(d, sr, 0, [[62, 1.6, 0.05], [130, 0.9, 0.03]], 1);
          this.hiss(d, sr, 0, 0.02, 1.6, 0.5);
          this.hiss(d, sr, 0.02, 0.26, 0.5, 0.8);
        }, 0.95),
      ),
    };
  }

  private startLoops() {
    const c = this.c;
    // 十二缸柴油机：八个工作循环，每缸轻重不一，循环之间也略有差别
    const cyl = Array.from({ length: 12 }, () => rnd(0.65, 1.15));
    const cycle = 2 / (900 / 60);
    const pulses = (f: (d: Float32Array, sr: number, t: number, a: number) => void) =>
      this.make(cycle * 8, (d, sr) => {
        // 首尾要接得上，多算一截再叠回开头
        const x = new Float32Array(d.length + Math.floor(0.2 * sr));
        for (let k = 0; k < 96; k++) f(x, sr, (k / 96) * cycle * 8 + rnd(0, 0.0006), cyl[(k * 5) % 12] * rnd(0.9, 1.1));
        for (let i = 0; i < x.length; i++) d[i % d.length] += x[i];
      }, 0.8);
    const beatBuf = pulses((d, sr, t, a) => {
      this.ring(d, sr, t, [[62, 0.8, 0.016], [104, 0.9, 0.012], [188, 0.8, 0.009], [335, 0.5, 0.006]], a);
      this.hiss(d, sr, t, 0.006, 1.5 * a, 0.3);
    });
    const knockBuf = pulses((d, sr, t, a) => this.ring(d, sr, t, [[rnd(1100, 1500), 0.6, 0.003], [rnd(2300, 3100), 0.6, 0.0022], [rnd(560, 700), 0.6, 0.004]], a * rnd(0.6, 1)));
    const loop = (b: AudioBuffer) => {
      const s = c.createBufferSource();
      s.buffer = b;
      s.loop = true;
      s.start();
      return s;
    };
    const beat = loop(beatBuf),
      knock = loop(knockBuf);
    const low = c.createBiquadFilter();
    low.type = 'lowpass';
    low.frequency.value = 300;
    const body = c.createGain(),
      clack = c.createGain(),
      air = c.createGain();
    body.gain.value = clack.gain.value = air.gain.value = 0;
    const whine = c.createOscillator();
    whine.frequency.value = 1600;
    whine.start();
    beat.connect(low).connect(body).connect(this.src.engine.in);
    knock.connect(clack).connect(this.src.engine.in);
    whine.connect(air).connect(this.src.engine.in);
    this.engine = { beat, knock, low, body, clack, whine, air };

    // 喇叭：两个音，过一个中频共振，听着才像车喇叭
    const osc = [418, 527].map((f) => {
      const o = c.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f;
      o.start();
      return o;
    });
    const drive = c.createBiquadFilter();
    drive.type = 'peaking';
    drive.frequency.value = 1900;
    drive.Q.value = 1.1;
    drive.gain.value = 11;
    const cut = c.createBiquadFilter();
    cut.type = 'highpass';
    cut.frequency.value = 330;
    const gain = c.createGain();
    gain.gain.value = 0;
    for (const o of osc) o.connect(drive);
    drive.connect(cut).connect(gain).connect(this.src.horn.in);
    this.tone = { osc, gain, drive };

    // 地面震动：只有低频，坦克越近越重
    const noise = this.make(3, (d) => {
      let y = 0;
      for (let i = 0; i < d.length; i++) d[i] = y = y * 0.996 + rnd(-1, 1) * 0.03;
      for (let i = 0; i < 4000; i++) d[i] = (d[i] * i + d[d.length - 4000 + i] * (4000 - i)) / 4000;
    }, 0.9);
    const rl = c.createBiquadFilter();
    rl.type = 'lowpass';
    rl.frequency.value = 62;
    this.rumble = c.createGain();
    this.rumble.gain.value = 0;
    loop(noise).connect(rl).connect(this.rumble).connect(this.master);
    // 夜里的底噪
    const hl = c.createBiquadFilter();
    hl.type = 'bandpass';
    hl.frequency.value = 340;
    hl.Q.value = 0.4;
    this.hush = c.createGain();
    this.hush.gain.value = 0;
    loop(noise).connect(hl).connect(this.hush).connect(this.master);
  }

  private hit(b: Bank, to: Source, gain: number, rate = 1, late = 0) {
    const s = this.c.createBufferSource();
    s.buffer = b[Math.floor(Math.random() * b.length)];
    s.playbackRate.value = rate;
    const g = this.c.createGain();
    g.gain.value = gain;
    s.connect(g).connect(to.in);
    s.start(this.c.currentTime + late);
  }

  /** 每个显示帧调用一次；dt 是真实时间 */
  update(f: SoundFrame, dt: number) {
    if (!this.c || (this.ctx && !this.enabled)) return;
    const { c, bank, src, engine } = this;
    const t = c.currentTime;
    const { ears, tank, fwd, side } = f;
    const pitch = Math.max(0.35, f.slow ** 0.4);
    const at = (s: Source, x: number, z: number, y = 0.6) => s.place(ears, tank.x + fwd.x * x + side.x * z, y, tank.z + fwd.z * x + side.z * z);
    at(src.engine, -2.4, -0.9, 1.2);
    // 履带声从离耳朵最近的那一段传来
    const near = (dx: number) => Math.max(-2.6, Math.min(2.9, dx));
    const ex = (ears.pos.x - tank.x) * fwd.x + (ears.pos.z - tank.z) * fwd.z;
    at(src.left, near(ex), -1.4, 0.3);
    at(src.right, near(ex), 1.4, 0.3);
    src.car.place(ears, f.car.x, 0.8, f.car.z);
    src.horn.place(ears, f.car.x - 1.5, 0.6, f.car.z);
    src.wall.place(ears, 2.5, 1.2, f.car.z);
    this.wet.gain.setTargetAtTime(f.echo * (1 - 0.6 * ears.shut), t, 0.1);

    // 发动机
    this.revs += (f.rev - this.revs) * Math.min(1, dt * 2.4);
    const rpm = (0.72 + 1.35 * this.revs) * pitch;
    engine.beat.playbackRate.setTargetAtTime(rpm * (1 + rnd(-0.006, 0.006)), t, 0.05);
    engine.knock.playbackRate.setTargetAtTime(rpm, t, 0.05);
    engine.low.frequency.setTargetAtTime(520 + 1500 * f.load + 900 * this.revs, t, 0.08);
    engine.body.gain.setTargetAtTime(0.75 + 0.6 * f.load, t, 0.08);
    engine.clack.gain.setTargetAtTime(0.34 + 0.3 * f.load + 0.2 * this.revs, t, 0.08);
    engine.whine.frequency.setTargetAtTime((1300 + 3600 * this.revs) * pitch, t, 0.2);
    engine.air.gain.setTargetAtTime(0.002 + 0.012 * this.revs * f.load, t, 0.2);

    // 履带：走过一块板的距离就响一下
    const rubber = f.tracks === 'rubber';
    const { pitch: step } = TRACKS[f.tracks];
    f.belts.forEach((v, i) => {
      const s = i ? src.right : src.left;
      const u = Math.abs(v) * f.slow;
      this.way[i] += (u * dt) / step;
      let n = 0;
      while (this.way[i] > 1) {
        this.way[i] -= 1;
        if (n++ > 3) continue;
        // 慢的时候每一块都听得清，快了连成一片，单个要轻一点
        this.hit(rubber ? bank.pad : bank.link, s, rnd(0.5, 1.05) / (1 + 0.22 * Math.abs(v)), rnd(0.92, 1.08) * pitch, rnd(0, 0.012));
      }
    });
    const [a, b] = f.belts;
    const twist = Math.abs(a - b) * 0.5;
    this.debt.squeak += dt * f.slow * (Math.min(3, Math.abs(a) + Math.abs(b)) * 0.8 + twist * 5.5) * (rubber ? 0.3 : 1);
    while (this.debt.squeak > 1) {
      this.debt.squeak -= rnd(0.7, 1.5);
      this.hit(bank.squeak, Math.random() < 0.5 ? src.left : src.right, rnd(0.03, 0.12) * (1 + 1.6 * Math.min(1, twist)), rnd(0.75, 1.25) * pitch);
    }

    // 车身被压
    const p = Math.min(1, f.power / 9e4);
    this.debt.crumple += dt * (p ** 0.55 * 24 + Math.min(20, f.broken));
    let k = 0;
    while (this.debt.crumple > 1) {
      this.debt.crumple -= 1;
      if (k++ < 4) this.hit(bank.crumple, src.car, rnd(0.25, 1) * (0.45 + 0.9 * p), rnd(0.7, 1.35) * pitch, rnd(0, 0.03));
    }
    if (p > 0.004 && t > this.nextGroan) {
      this.hit(bank.groan, src.car, 0.45 + 0.8 * Math.min(1, p * 2.5) ** 0.6, rnd(0.6, 1.15) * pitch);
      this.nextGroan = t + rnd(0.35, 1.5) / (0.6 + 2 * p);
    }
    this.heat = Math.max(p > 0.01 ? 1 : 0, this.heat - dt / 14);
    if (p < 0.01) this.debt.tick += dt * this.heat * 3.2;
    if (this.debt.tick > 1) {
      this.debt.tick = rnd(-0.6, 0.6);
      this.hit(bank.tick, src.car, rnd(0.05, 0.22), rnd(0.7, 1.4));
    }
    // 履带齿刨车身：打滑时每过一块板就刨一下，撕开的地方再加一声裂响
    src.bite.place(ears, f.bite.x, f.bite.y, f.bite.z);
    if (f.scrape > 0.02) {
      this.debt.claw += (dt * f.slow * Math.max(Math.abs(a), Math.abs(b))) / step;
      while (this.debt.claw > 1) {
        this.debt.claw -= 1;
        this.hit(rubber ? bank.scuff : bank.claw, src.bite, rnd(0.6, 1.1) * (0.35 + 0.95 * f.scrape), rnd(0.8, 1.2) * pitch, rnd(0, 0.012));
      }
    }
    for (let i = 0; i < Math.min(2, f.rips); i++) this.hit(bank.rip, src.bite, rnd(0.45, 0.95), rnd(0.7, 1.2) * pitch, rnd(0, 0.025));
    // 履带碾过玻璃渣
    this.debt.grit += dt * f.slow * Math.min(40, f.grit * 0.25) * Math.min(1, (Math.abs(a) + Math.abs(b)) * 1.5);
    k = 0;
    while (this.debt.grit > 1) {
      this.debt.grit -= 1;
      if (k++ < 3) this.hit(bank.grit, src.car, rnd(0.06, 0.3), rnd(0.8, 1.3) * pitch, rnd(0, 0.02));
    }

    // 喇叭：电压掉下来先走调，再发抖
    const sag = 1 - f.volt;
    this.tone.osc.forEach((o, i) => o.frequency.setTargetAtTime([418, 527][i] * pitch * (1 - 0.42 * sag ** 1.3) * (1 + rnd(-1, 1) * 0.05 * sag), t, 0.02));
    this.tone.gain.gain.setTargetAtTime(f.horn * 0.2 * Math.min(1, f.volt * 2.2) * (1 - rnd(0, 0.6) * sag), t, 0.008);

    const d = Math.hypot(ears.pos.x - tank.x, ears.pos.z - tank.z);
    this.rumble.gain.setTargetAtTime(((0.5 + 0.9 * f.load + 0.35 * Math.min(2, Math.abs(a) + Math.abs(b))) * 0.42) / (1 + (d / 6) ** 1.6), t, 0.1);
    this.hush.gain.setTargetAtTime(0.12 * f.echo * (1 - 0.7 * ears.shut), t, 0.3);
  }

  private get live() {
    return !!this.c && (this.enabled || !this.ctx);
  }
  glass(slow: number) {
    if (this.live) this.hit(this.bank.glass, this.src.car, 0.9, rnd(0.9, 1.1) * Math.max(0.4, slow ** 0.4));
  }
  tyre(slow: number) {
    if (this.live) this.hit(this.bank.tyre, this.src.car, 1, rnd(0.9, 1.1) * Math.max(0.4, slow ** 0.4));
  }
  /** 大块塌陷，a 是轻重 0..1 */
  boom(a: number, slow = 1) {
    if (this.live) this.hit(this.bank.boom, this.src.car, 0.3 + 0.9 * a, rnd(0.85, 1.1) * Math.max(0.4, slow ** 0.4));
  }
  brick(n: number, slow = 1) {
    if (this.live) for (let i = 0; i < Math.min(3, 1 + n / 6); i++) this.hit(this.bank.brick, this.src.wall, rnd(0.25, 0.8), rnd(0.75, 1.25) * Math.max(0.4, slow ** 0.4), rnd(0, 0.09));
  }
}
