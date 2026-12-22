import { SimCore, type FromWorker, type ToWorker } from './protocol';

let core: SimCore | null = null;
const idle = { throttle: 0, steer: 0, brake: true, speedLimit: 0 };
const send = (m: FromWorker) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m, [m.frame.buffer]);

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  if (m.t === 'init') {
    core = new SimCore(m.cfg);
    send({ t: 'ready', frame: core.step(0, idle) });
  } else if (core) {
    send({ t: 'frame', frame: core.step(m.n, m.input, m.buffer) });
  }
};
