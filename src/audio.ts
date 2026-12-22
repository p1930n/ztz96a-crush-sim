/** 全部用 WebAudio 合成，没有音频素材文件。 */
export class Sound {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private engine!: { osc: OscillatorNode[]; filter: BiquadFilterNode; gain: GainNode; noise: GainNode };
  private track!: { gain: GainNode; filter: BiquadFilterNode };
  private crush!: { gain: GainNode; low: GainNode; filter: BiquadFilterNode };
  private noiseBuf!: AudioBuffer;
  private rpm = 0.3;
  private nextCreak = 0;
  enabled = false;

  /** 必须由用户操作触发 */
  async toggle(): Promise<boolean> {
    if (!this.ctx) this.build();
    this.enabled = !this.enabled;
    const c = this.ctx!;
    if (this.enabled) await c.resume();
    this.master.gain.setTargetAtTime(this.enabled ? 0.75 : 0, c.currentTime, 0.08);
    return this.enabled;
  }

  private build() {
    const c = (this.ctx = new AudioContext());
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.ratio.value = 5;
    this.master = c.createGain();
    this.master.gain.value = 0;
    this.master.connect(comp).connect(c.destination);

    const n = c.sampleRate * 3;
    this.noiseBuf = c.createBuffer(1, n, c.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    const noise = () => {
      const s = c.createBufferSource();
      s.buffer = this.noiseBuf;
      s.loop = true;
      s.start(0, Math.random() * 2);
      return s;
    };

    // 柴油机：几条失谐的锯齿波 + 低频噪声
    const filter = c.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 220;
    const gain = c.createGain();
    gain.gain.value = 0.3;
    const osc = [1, 0.5, 1.51, 2.02].map((k, i) => {
      const o = c.createOscillator();
      o.type = i === 1 ? 'square' : 'sawtooth';
      o.frequency.value = 40 * k;
      const g = c.createGain();
      g.gain.value = [0.4, 0.34, 0.16, 0.12][i];
      o.connect(g).connect(filter);
      o.start();
      return o;
    });
    const en = c.createGain();
    en.gain.value = 0.25;
    const ef = c.createBiquadFilter();
    ef.type = 'lowpass';
    ef.frequency.value = 160;
    noise().connect(ef).connect(en).connect(filter);
    filter.connect(gain).connect(this.master);
    this.engine = { osc, filter, gain, noise: en };

    const tf = c.createBiquadFilter();
    tf.type = 'bandpass';
    tf.frequency.value = 900;
    tf.Q.value = 0.8;
    const tg = c.createGain();
    tg.gain.value = 0;
    noise().connect(tf).connect(tg).connect(this.master);
    this.track = { gain: tg, filter: tf };

    const cf = c.createBiquadFilter();
    cf.type = 'bandpass';
    cf.frequency.value = 1500;
    cf.Q.value = 0.55;
    const cg = c.createGain();
    cg.gain.value = 0;
    noise().connect(cf).connect(cg).connect(this.master);
    const lf = c.createBiquadFilter();
    lf.type = 'lowpass';
    lf.frequency.value = 130;
    const lg = c.createGain();
    lg.gain.value = 0;
    noise().connect(lf).connect(lg).connect(this.master);
    this.crush = { gain: cg, low: lg, filter: cf };
  }

  /** @param slow 慢放倍率，声音跟着降调 */
  update(speed: number, load: number, power: number, broken: number, slow: number) {
    const c = this.ctx;
    if (!c || !this.enabled) return;
    const t = c.currentTime;
    const v = Math.abs(speed);
    this.rpm += (Math.min(1, 0.28 + load * 0.55 + v * 0.05) - this.rpm) * 0.06;
    const pitch = Math.max(0.35, slow ** 0.45);
    const f = (26 + 62 * this.rpm) * pitch;
    [1, 0.5, 1.51, 2.02].forEach((k, i) => this.engine.osc[i].frequency.setTargetAtTime(f * k * (1 + Math.random() * 0.012), t, 0.05));
    this.engine.filter.frequency.setTargetAtTime((170 + 520 * this.rpm) * pitch, t, 0.08);
    this.engine.gain.gain.setTargetAtTime(0.22 + 0.24 * this.rpm, t, 0.1);

    const clatter = v * slow > 0.05 ? (0.5 + 0.5 * Math.sin((t * v * slow * 2 * Math.PI) / 0.138)) ** 3 : 0;
    this.track.gain.gain.setTargetAtTime(Math.min(0.16, v * 0.035) * (0.25 + clatter), t, 0.012);
    this.track.filter.frequency.setTargetAtTime((650 + 260 * v) * pitch, t, 0.05);

    // 压溃声跟着塑性变形功率走
    const p = Math.min(1, power / 60e3);
    const flutter = Math.random() < 0.35 ? 1 : 0.35;
    this.crush.gain.gain.setTargetAtTime(0.42 * p ** 0.7 * flutter, t, 0.018);
    this.crush.low.gain.setTargetAtTime(0.8 * p ** 0.8, t, 0.04);
    this.crush.filter.frequency.setTargetAtTime((700 + 1900 * Math.random() * p) * pitch, t, 0.03);
    if (broken > 0 && t > this.nextCreak) {
      this.clank(Math.min(1, 0.25 + broken / 30), pitch);
      this.nextCreak = t + 0.05 + Math.random() * 0.12;
    }
  }

  /** 金属崩断：几个不成谐波关系的衰减正弦 */
  private clank(a: number, pitch: number) {
    const c = this.ctx!;
    const t = c.currentTime;
    const f0 = (260 + Math.random() * 900) * pitch;
    for (const k of [1, 1.47, 2.09, 2.56, 3.9]) {
      const o = c.createOscillator();
      o.frequency.value = f0 * k * (0.98 + Math.random() * 0.04);
      const g = c.createGain();
      g.gain.setValueAtTime((0.075 * a) / k ** 0.6, t);
      g.gain.exponentialRampToValueAtTime(1e-4, t + (0.12 + Math.random() * 0.3) / k ** 0.4);
      o.connect(g).connect(this.master);
      o.start(t);
      o.stop(t + 0.5);
    }
  }

  private burstNoise(type: BiquadFilterType, freq: number, amp: number, dur: number) {
    const c = this.ctx!;
    const t = c.currentTime;
    const s = c.createBufferSource();
    s.buffer = this.noiseBuf;
    const f = c.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    const g = c.createGain();
    g.gain.setValueAtTime(amp, t);
    g.gain.exponentialRampToValueAtTime(1e-4, t + dur);
    s.connect(f).connect(g).connect(this.master);
    s.start(t, Math.random() * 2, dur + 0.05);
  }

  glass(slow: number) {
    if (!this.ctx || !this.enabled) return;
    const pitch = Math.max(0.4, slow ** 0.4);
    this.burstNoise('highpass', 3200 * pitch, 0.5, 0.35 / pitch);
    const t = this.ctx.currentTime;
    for (let i = 0; i < 16; i++) {
      const o = this.ctx.createOscillator();
      o.frequency.value = (2600 + Math.random() * 5200) * pitch;
      const g = this.ctx.createGain();
      const s = t + (Math.random() ** 2 * 0.7) / pitch;
      g.gain.setValueAtTime(0, s);
      g.gain.linearRampToValueAtTime(0.035, s + 0.002);
      g.gain.exponentialRampToValueAtTime(1e-4, s + 0.09);
      o.connect(g).connect(this.master);
      o.start(s);
      o.stop(s + 0.12);
    }
  }
  tyre(slow: number) {
    if (!this.ctx || !this.enabled) return;
    const pitch = Math.max(0.4, slow ** 0.4);
    this.burstNoise('lowpass', 900 * pitch, 1.6, 0.22 / pitch);
    this.burstNoise('bandpass', 2600 * pitch, 0.35, 0.7 / pitch);
  }
}
