// 逐帧推进仿真并截图：node scripts/shot.mjs <输出目录> <场景> <视角> <秒,秒,...> [车速km/h] [宽x高]
// 环境变量：PLAN=spin 车上原地转；OFF=横向错位；BARE=1 隐藏界面；DPR=2 高清
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const bare = process.env.BARE === '1';
const [dir = 'shots', scene = 'cross', cam = 'side', times = '0,2,3,4', kmh = '10', size = '1280x720', custom] = process.argv.slice(2);
const { chromium } = createRequire(import.meta.url)('playwright'); // 需要环境里装有 playwright
mkdirSync(dir, { recursive: true });
const [w, h] = size.split('x').map(Number);
const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const p = await b.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: Number(process.env.DPR ?? 1) });
p.on('console', (m) => ['error', 'warning'].includes(m.type()) && !/GPU stall|swiftshader/i.test(m.text()) && console.log('[' + m.type() + ']', m.text().slice(0, 900)));
p.on('pageerror', (e) => console.log('[pageerror]', e.message));
await p.goto('http://localhost:5173/#shot');
await p.waitForFunction(() => window.__app?.isReady(), null, { timeout: 90000 });
await p.evaluate(async ([scene, cam, kmh, off, plan]) => {
  const a = window.__app;
  a.state.scene = scene; a.state.limit = Number(kmh); a.state.offset = off; a.state.plan = plan;
  a.setCamera(cam, true);
  await a.rebuild(true);
}, [scene, cam, kmh, Number(process.env.OFF ?? 0), process.env.PLAN ?? 'pass']);
if (bare) await p.addStyleTag({ content: 'header,nav,section,#pad{display:none!important}' });
let t = 0;
for (const T of times.split(',').map(Number)) {
  const r = await p.evaluate(async ([from, to, custom]) => {
    const a = window.__app;
    let last;
    const t0 = performance.now();
    for (let s = from; s < to - 1e-6; s += 1 / 60) {
      let f = null;
      a.sim.tick(1 / 60, a.drive());
      while (!(f = a.sim.tick(0, a.drive()))) await new Promise((r) => setTimeout(r, 1));
      a.apply(f, 1); a.sim.recycle(f); a.emit(1 / 60);
      a.fx.update(1 / 60, a.renderer.domElement.height);
      last = f.stats;
    }
    a.setCamera(document.querySelector('[data-cam][aria-pressed=true]').dataset.cam, true);
    if (custom) { const c = custom.split(',').map(Number); a.camera.position.set(c[0], c[1], c[2]); a.controls.target.set(c[3], c[4], c[5]); a.camera.fov = c[6] || 36; a.camera.updateProjectionMatrix(); }
    a.controls.update();
    a.updateUI(performance.now() + 1e5 * (to + 1)); a.render(0);
    return { ms: performance.now() - t0, last, tris: a.renderer.info.render.triangles, calls: a.renderer.info.render.calls };
  }, [t, T, custom]);
  t = T;
  await p.screenshot({ path: `${dir}/${scene}-${cam}-${T}.png` });
  console.log(T, JSON.stringify({ ms: Math.round(r.ms), tris: r.tris, calls: r.calls, h: r.last?.height.map((x) => +x.toFixed(2)), v: r.last?.speed.toFixed(2) }));
}
await b.close();
