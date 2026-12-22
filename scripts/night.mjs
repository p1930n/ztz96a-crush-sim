// 夜院逐帧推进并截图：node scripts/night.mjs <输出目录> <秒,秒,...> [auto|near] [宽x高]
// 环境变量：BARE=1 隐藏界面；DPR=2 高清；CAM=x,y,z,tx,ty,tz,fov 自定机位（多个用分号隔开）
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const [dir = 'shots', times = '1,12,22', view = 'auto', size = '1280x720'] = process.argv.slice(2);
const { chromium } = createRequire(import.meta.url)('playwright'); // 需要环境里装有 playwright
mkdirSync(dir, { recursive: true });
const [w, h] = size.split('x').map(Number);
const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const p = await b.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: Number(process.env.DPR ?? 1) });
p.on('console', (m) => ['error', 'warning'].includes(m.type()) && !/GPU stall|swiftshader/i.test(m.text()) && console.log('[' + m.type() + ']', m.text().slice(0, 1500)));
p.on('pageerror', (e) => console.log('[pageerror]', e.message, e.stack?.slice(0, 400)));
await p.goto(`http://localhost:${process.env.PORT ?? 5173}/#shot`);
await p.waitForFunction(() => window.__app?.isReady(), null, { timeout: 90000 });
await p.evaluate(() => window.__app.visit('yard'));
await p.waitForFunction(() => window.__app.night && window.__app.isReady(), null, { timeout: 90000 });
await p.evaluate((v) => { window.__app.setView(v); window.__app.play(); }, view);
if (process.env.BARE === '1') await p.addStyleTag({ content: 'nav,#card{display:none!important}' });
let t = 0;
for (const T of times.split(',').map(Number)) {
  const r = await p.evaluate(async ([from, to, cam]) => {
    const a = window.__app;
    const t0 = performance.now();
    let last;
    for (let s = from; s < to - 1e-6; s += 1 / 30) {
      let f = null;
      a.sim.tick(1 / 30, a.drive());
      while (!(f = a.sim.tick(0, a.drive()))) await new Promise((r) => setTimeout(r, 0));
      a.apply(f, 1); a.sim.recycle(f); a.emit(1 / 30);
      a.nightFrame(1 / 30);
      a.fx.update(1 / 30, a.renderer.domElement.height);
      last = f.stats;
    }
    const ms = performance.now() - t0;
    if (!cam) a.render(0);
    return { ms, h: last?.height[0], beat: a.night.beat, room: a.night.cabin.room, bay: a.night.cabin.bay, volt: a.night.nerves.volt, open: a.night.open, veil: a.night.veil, eye: a.camera.position.toArray().map((x) => +x.toFixed(2)), calls: a.renderer.info.render.calls, tris: a.renderer.info.render.triangles };
  }, [t, T, process.env.CAM]);
  t = T;
  const cams = process.env.CAM?.split(';') ?? [];
  if (!cams.length) await p.screenshot({ path: `${dir}/night-${view}-${T}.png` });
  for (const [i, cam] of cams.entries()) {
    await p.evaluate((c) => {
      const a = window.__app;
      a.camera.position.set(c[0], c[1], c[2]);
      a.camera.fov = c[6] || 40;
      a.camera.updateProjectionMatrix();
      a.camera.lookAt(c[3], c[4], c[5]);
      a.render(0);
    }, cam.split(',').map(Number));
    await p.screenshot({ path: `${dir}/night-${view}-${T}${cams.length > 1 ? '-c' + i : ''}.png` });
  }
  console.log(T, JSON.stringify(r, (k, v) => (typeof v === 'number' ? +v.toFixed(2) : v)));
}
await b.close();
