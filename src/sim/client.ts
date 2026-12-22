/** 画面线程这一侧：优先用工作线程算，起不来就在主线程算。 */
import SimWorker from './worker?worker&inline';
import { SimCore, type Frame, type FromWorker, type ToWorker } from './protocol';
import type { DriveInput } from './tank';
import type { SceneConfig } from './world';
import { SUBSTEP } from '../spec';

const MAX_STEPS = 30;

export class SimClient {
  private worker: Worker | null = null;
  private core: SimCore | null = null;
  private busy = false;
  private debt = 0;
  private spare: ArrayBuffer | undefined;
  private pending: Frame | null = null;
  /** 实际推进速度 / 期望速度，低于 1 说明机器跟不上 */
  rate = 1;

  /** 建立场景。返回第一帧。 */
  init(cfg: SceneConfig): Promise<Frame> {
    this.dispose();
    return new Promise((resolve) => {
      const local = () => {
        this.worker = null;
        this.core = new SimCore(cfg);
        resolve(this.core.step(0, { throttle: 0, steer: 0, brake: true, speedLimit: 0 }));
      };
      try {
        const w = new SimWorker();
        this.worker = w;
        w.onerror = (e) => {
          e.preventDefault();
          if (this.worker === w && !this.core) local();
        };
        w.onmessage = (e: MessageEvent<FromWorker>) => {
          if (this.worker !== w) return;
          if (e.data.t === 'ready') resolve(e.data.frame);
          else {
            this.busy = false;
            // 上一帧还没被取走时，事件要并进来，不能丢
            if (this.pending) e.data.frame.events.unshift(...this.pending.events);
            if (this.pending) e.data.frame.dirty = e.data.frame.dirty.map((d, i) => d || this.pending!.dirty[i]);
            this.pending = e.data.frame;
          }
        };
        w.postMessage({ t: 'init', cfg } satisfies ToWorker);
      } catch {
        local();
      }
    });
  }

  /** 每个显示帧调用一次。dt 是要推进的仿真时间，steps 是一次最多算几个子步。返回最新算好的一帧（可能为空）。 */
  tick(dt: number, input: DriveInput, steps = MAX_STEPS): Frame | null {
    this.debt += dt;
    const max = steps * SUBSTEP;
    if (this.debt > 2 * max) {
      this.rate += (0.5 - this.rate) * 0.05;
      this.debt = max;
    } else this.rate += (1 - this.rate) * 0.05;
    const n = Math.min(steps, Math.floor(this.debt / SUBSTEP));
    if (this.core) {
      if (n === 0) return null;
      this.debt -= n * SUBSTEP;
      return this.core.step(n, input);
    }
    const out = this.pending;
    this.pending = null;
    if (!this.busy && n > 0 && this.worker) {
      this.busy = true;
      this.debt -= n * SUBSTEP;
      const m: ToWorker = { t: 'step', n, input, buffer: this.spare };
      this.worker.postMessage(m, this.spare ? [this.spare] : []);
      this.spare = undefined;
    }
    return out;
  }
  /** 用完的缓冲区还回来，避免每帧分配。 */
  recycle(f: Frame) {
    if (this.worker) this.spare = f.buffer;
  }

  dispose() {
    this.worker?.terminate();
    this.worker = null;
    this.core = null;
    this.busy = false;
    this.debt = 0;
    this.pending = null;
    this.spare = undefined;
  }
}
