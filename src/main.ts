import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Sound } from './audio';
import { carTemplate, CarView, type CarTemplate } from './render/carView';
import { Effects } from './render/effects';
import { Stage } from './render/stage';
import { TankView } from './render/tankView';
import { SimClient } from './sim/client';
import { TANK_FLOATS, NODE_STRIDE, type Frame, type FrameStats } from './sim/protocol';
import { Autopilot, type Plan } from './sim/autopilot';
import type { DriveInput } from './sim/tank';
import type { SceneConfig } from './sim/world';
import type { Placement } from './sim/car';
import { CAR, G, TANK, WHEEL_X } from './spec';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('view');
const coarse = matchMedia('(pointer: coarse)').matches;
/** 手机上用粗一点的车身网格 */
const QUALITY = coarse ? { spacing: 0.105, sub: 2, shadow: 2048, dpr: 1.6 } : { spacing: 0.085, sub: 3, shadow: 4096, dpr: 2 };

type SceneName = 'cross' | 'along' | 'oblique' | 'row';
const deg = Math.PI / 180;
function placements(name: SceneName, offset: number): Placement[] {
  switch (name) {
    case 'cross':
      return [{ x: 0, z: offset, yaw: 90 * deg }];
    case 'along':
      return [{ x: 0, z: TANK.trackCenter - 0.4 + offset, yaw: 180 * deg }];
    case 'oblique':
      return [{ x: 0, z: offset, yaw: 48 * deg }];
    case 'row':
      return [-2.45, 0, 2.45].map((x, i) => ({ x, z: offset + (i - 1) * 0.12, yaw: (i % 2 ? -90 : 90) * deg }));
  }
}

const PAINTS: [string, number][] = [
  ['银灰', 0x8d9499],
  ['深红', 0x7a0f12],
  ['藏蓝', 0x14284e],
  ['白', 0xd9d9d4],
  ['墨绿', 0x18352b],
];

const state = {
  scene: 'cross' as SceneName,
  slow: 1,
  limit: 10,
  offset: 0,
  paint: 0,
  plan: 'pass' as Plan,
  auto: null as Autopilot | null,
  manual: false,
};

const renderer = (() => {
  try {
    return new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  } catch {
    $('fatal').hidden = false;
    $('fatal').textContent = '这个浏览器没有开启 WebGL2，画面显示不出来。换一个新版浏览器，或打开硬件加速再试。';
    throw new Error('WebGL2 不可用');
  }
})();
renderer.setPixelRatio(Math.min(devicePixelRatio, QUALITY.dpr));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.82;

const stage = new Stage(renderer, QUALITY.shadow);
const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 1500);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.497;
controls.minDistance = 2.2;
controls.maxDistance = 45;
const tank = new TankView();
const fx = new Effects();
stage.scene.add(tank.group, fx.group);
const sound = new Sound();
const sim = new SimClient();

let template: CarTemplate;
let cars: CarView[] = [];
let places: Placement[] = [];
let stats: FrameStats | null = null;
let ready = false;
const tankPos = new THREE.Vector3();
let tankYaw = 0;
const travel: [number, number] = [0, 0];
/** 履带相对车体跑得多快；原地转向时车速接近零，扬尘和声音得看它 */
let groundSpeed = 0;
let lastYaw = 0,
  lastTime = 0;
let exhaustDebt = 0,
  dustDebt = 0;

// ---- 视角 -------------------------------------------------------------
type Cam = 'side' | 'low' | 'chase' | 'top';
let camName: Cam = 'side';
const anchor = new THREE.Vector3();
let camBlend = 0;
const wantPos = new THREE.Vector3(),
  wantTgt = new THREE.Vector3();

function anchorNow(out: THREE.Vector3) {
  // 侧面和低机位守着被压的车，坦克开远了再跟过去
  const follow = camName === 'chase' ? 1 : camName === 'top' ? 0.6 : 0.38;
  return out.set(tankPos.x * follow, 0, tankPos.z * (camName === 'chase' ? 1 : 0.3));
}
function cameraPreset(name: Cam): [THREE.Vector3, THREE.Vector3] {
  // 竖屏时退远，并同比抬高机位，免得被近处的隔离墩挡住
  const wide = Math.max(1, (1.35 / camera.aspect) * (Math.tan(18 * deg) / Math.tan((camera.fov / 2) * deg)));
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  switch (name) {
    case 'side':
      return [v(3.6 * wide, 2.35 * wide ** 1.4, 11.2 * wide), v(0.2, 0.95, 0)];
    case 'low':
      return [v(5.6 * wide, 0.62, 4.4 * wide), v(-0.4, 0.9, 0)];
    case 'chase':
      return [v(-9.5 * wide, 4.6 * wide, 5.4 * wide), v(1.6, 0.9, 0)];
    case 'top':
      return [v(-0.6, 14.5 * wide, 3.2), v(0, 0, 0)];
  }
}
function setCamera(name: Cam, jump = false) {
  camName = name;
  document.querySelectorAll<HTMLButtonElement>('[data-cam]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.cam === name)));
  const [p, t] = cameraPreset(name);
  anchorNow(anchor);
  wantPos.copy(p).add(anchor);
  wantTgt.copy(t).add(anchor);
  camBlend = jump ? 0 : 1;
  if (jump) {
    camera.position.copy(wantPos);
    controls.target.copy(wantTgt);
  }
}
controls.addEventListener('start', () => (camBlend = 0));

function moveCamera(dt: number) {
  const a = anchorNow(new THREE.Vector3());
  const d = a.clone().sub(anchor);
  anchor.copy(a);
  camera.position.add(d);
  controls.target.add(d);
  wantPos.add(d);
  wantTgt.add(d);
  if (camBlend > 0) {
    const k = 1 - Math.exp(-dt * 5);
    camera.position.lerp(wantPos, k);
    controls.target.lerp(wantTgt, k);
    if (camera.position.distanceTo(wantPos) < 0.02) camBlend = 0;
  }
  controls.update();
  if (camera.position.y < 0.18) camera.position.y = 0.18;
}

// ---- 场景 -------------------------------------------------------------
let building = 0;
async function rebuild(start: boolean) {
  const id = ++building;
  ready = false;
  $('phase').textContent = '正在搭建车身结构…';
  await new Promise((r) => setTimeout(r, 30));
  template ??= carTemplate(QUALITY.spacing, QUALITY.sub);
  places = placements(state.scene, state.offset);
  const lead = state.scene === 'row' ? 8.6 : state.scene === 'cross' ? 6.4 : 7.4;
  const cfg: SceneConfig = { cars: places, tank: { x: -lead, z: 0, yaw: 0 }, spacing: QUALITY.spacing };
  const first = await sim.init(cfg);
  if (id !== building) return;
  for (const c of cars) {
    stage.scene.remove(c.group);
    c.dispose();
  }
  cars = places.map((_, i) => new CarView(template, PAINTS[(state.paint + i) % PAINTS.length][1]));
  for (const c of cars) stage.scene.add(c.group);
  fx.reset();
  for (let i = 0; i < 3; i++) {
    const p = places[i];
    stage.ground.uCars.value[i].set(p?.x ?? 0, p?.z ?? 0, p?.yaw ?? 0, p ? 0.82 : -1);
  }
  travel[0] = travel[1] = 0;
  lastTime = 0;
  apply(first, 0);
  setCamera(camName, true);
  state.auto = start ? new Autopilot(1, state.plan) : null;
  state.manual = false;
  ready = true;
}

function apply(f: Frame, slow: number) {
  const a = new Float32Array(f.buffer);
  stats = f.stats;
  tank.update({
    pos: [a[0], a[1], a[2]],
    quat: [a[3], a[4], a[5], a[6]],
    lift: a.subarray(16, 28),
    travel: [a[7], a[8]],
  });
  tankPos.set(a[0], a[1], a[2]);
  const fwd = new THREE.Vector3(1, 0, 0).applyQuaternion(tank.group.quaternion);
  tankYaw = Math.atan2(-fwd.z, fwd.x);
  cars.forEach((c, i) => {
    if (f.dirty[i]) c.update(a, TANK_FLOATS + i * template.n * NODE_STRIDE);
  });

  for (const e of f.events) {
    if (e.type === 'shatter') {
      const p = template.build.panels[e.panel];
      cars[e.car].hidePanel(e.panel);
      cars[e.car].update(a, TANK_FLOATS + e.car * template.n * NODE_STRIDE);
      const push = fwd.clone().multiplyScalar(stats.speed * 0.5).setY(0.5);
      fx.shatter(e.pos, p.mesh.tris, push, p.def.name === 'backlight' ? 620 : 300);
      sound.glass(slow);
    } else if (e.type === 'crack') {
      cars[e.car].setCracked();
      sound.glass(slow);
    } else if (e.type === 'burst') {
      for (let k = 0; k < 14; k++) {
        const t = Math.random() * 6.28;
        fx.puff(e.pos[0], 0.12, e.pos[2], Math.cos(t) * 2.6, 0.4 + Math.random(), Math.sin(t) * 2.6, 0.22, 0.9 + Math.random() * 0.6);
      }
      sound.tyre(slow);
    }
  }

  groundSpeed = Math.max(Math.abs(stats.speed), (Math.abs(a[9]) + Math.abs(a[10])) / 2);

  // 履带印与扬尘
  const dt = stats.time - lastTime;
  const turn = tankYaw - lastYaw - Math.round((tankYaw - lastYaw) / (2 * Math.PI)) * 2 * Math.PI;
  const pivot = dt > 0 && Math.abs(turn / dt) * 1.6 > Math.abs(stats.speed);
  lastTime = stats.time;
  lastYaw = tankYaw;
  const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
  for (let s = 0; s < 2; s++) {
    const o = s ? TANK.trackCenter : -TANK.trackCenter;
    const back = -TANK.contactLength / 2 * Math.sign(stats.speed || 1);
    const x = a[0] + fwd.x * back + right.x * o,
      z = a[2] + fwd.z * back + right.z * o;
    const w = 32 + s * 6 + (stats.speed >= 0 ? 5 : 0);
    fx.mark(s, x, z, fwd.x, fwd.z, a[7 + s], !pivot && a[w] > 4000 && a[16 + s * 6 + (stats.speed >= 0 ? 5 : 0)] < 0.12);
  }
  WHEEL_X.forEach((wx, i) => {
    for (const s of [0, 1]) {
      const k = s * 6 + i,
        o = s ? TANK.trackCenter : -TANK.trackCenter;
      fx.scrub(k, a[0] + fwd.x * wx + right.x * o, a[2] + fwd.z * wx + right.z * o, fwd.x, fwd.z, pivot && a[32 + k] > 4000 && a[16 + k] < 0.12);
    }
  });
  cars.forEach((_, i) => {
    const [cx, cz, cyaw] = stats!.center[i];
    // 车越扁、越散，车底的暗影越淡
    stage.ground.uCars.value[i].set(cx, cz, cyaw, 0.82 * Math.max(0, Math.min(1, (stats!.height[i] - 0.35) / 0.95)));
    if (stats!.height[i] < 1.0 && f.dirty[i]) {
      fx.leak(i, cx + Math.cos(cyaw) * 1.45, cz - Math.sin(cyaw) * 1.45);
    }
  });
  stage.ground.uTank.value.set(a[0], a[2], fwd.x, -fwd.z);
}

function emit(dt: number) {
  if (!stats || dt <= 0) return;
  const v = groundSpeed;
  exhaustDebt += dt * (4 + 16 * stats.engineLoad);
  while (exhaustDebt > 1) {
    exhaustDebt--;
    const p = tank.exhaust.clone().applyMatrix4(tank.group.matrixWorld);
    const side = new THREE.Vector3(-0.2, 0.25, -1).applyQuaternion(tank.group.quaternion);
    const k = 1 + stats.engineLoad * 1.6;
    fx.puff(p.x, p.y, p.z, side.x * k, side.y * k + 0.4, side.z * k, 0.13 + 0.1 * stats.engineLoad, 1.1 + Math.random(), true);
  }
  dustDebt += dt * Math.min(26, v * 7 + Math.min(1, stats.power / 8e4) * 18);
  while (dustDebt > 1) {
    dustDebt--;
    const s = Math.random() < 0.5 ? -1 : 1;
    const hit = stats.contacts > 60 && Math.random() < 0.45;
    const p = new THREE.Vector3(hit ? (Math.random() - 0.3) * 3 : -2.6 * Math.sign(stats.speed || 1), 0, s * (TANK.trackCenter + (Math.random() - 0.5) * 0.6)).applyMatrix4(tank.group.matrixWorld);
    fx.puff(p.x, 0.1 + Math.random() * 0.15, p.z, (Math.random() - 0.5) * 0.7, 0.25 + Math.random() * 0.5, s * (0.2 + Math.random() * 0.7), 0.25 + Math.random() * 0.25, 1.4 + Math.random() * 1.5);
  }
}

// ---- 驾驶 -------------------------------------------------------------
const keys = new Set<string>();
const DRIVE = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'];

function drive(): DriveInput {
  const speedLimit = state.limit / 3.6;
  const on = (...k: string[]) => k.some((c) => keys.has(c));
  const f = Number(on('KeyW', 'ArrowUp')) - Number(on('KeyS', 'ArrowDown'));
  const t = Number(on('KeyD', 'ArrowRight')) - Number(on('KeyA', 'ArrowLeft'));
  if (f || t || on('Space')) {
    state.manual = true;
    state.auto = null;
  }
  if (state.manual) return { throttle: f, steer: t, brake: on('Space') || (!f && !t), speedLimit };
  if (state.auto && stats) {
    const c = stats.center;
    const mean = (k: 0 | 1) => c.reduce((s, p) => s + p[k], 0) / c.length;
    const d = state.auto.drive({ time: stats.time, x: tankPos.x, z: tankPos.z, yaw: tankYaw, carX: mean(0), carZ: mean(1) }, speedLimit);
    if (d) return d;
    state.auto = null;
  }
  return { throttle: 0, steer: 0, brake: true, speedLimit };
}

// ---- 界面 -------------------------------------------------------------
function text(id: string, s: string) {
  const e = $(id);
  if (e.textContent !== s) e.textContent = s;
}
let uiClock = 0;
function updateUI(now: number) {
  if (now - uiClock < 80 || !stats) return;
  uiClock = now;
  const t = (n: number) => Math.max(0, n) / G / 1000;
  text('g-speed', Math.abs(stats.speed * 3.6).toFixed(1));
  for (const [k, v] of [
    ['left', t(stats.track[0])],
    ['right', t(stats.track[1])],
    ['hull', t(stats.hull)],
  ] as const) {
    text('g-' + k, v.toFixed(1) + ' t');
    $('b-' + k).style.width = Math.min(100, (v / (TANK.mass / 2000)) * 100).toFixed(1) + '%';
  }
  text('g-pitch', (stats.pitch / deg).toFixed(1) + '°');
  text('g-roll', (stats.roll / deg).toFixed(1) + '°');
  text('g-height', Math.min(CAR.height, Math.min(...stats.height)).toFixed(2) + ' m');
  text('g-energy', Math.round(stats.energy / 1000) + ' kJ');

  const touching = stats.contacts > 0;
  const flat = Math.min(...stats.height) < 1.2;
  let phase = '待命';
  if (!ready) phase = '正在搭建车身结构…';
  else if (state.auto?.phase === 'spin') phase = `原地旋转 ${Math.min(360, Math.round(state.auto.turned / deg))}°`;
  else if (touching && Math.abs(stats.speed) > 0.05) phase = '碾压中';
  else if (touching) phase = '停在车上';
  else if (Math.abs(stats.speed) > 0.1) phase = flat ? '已经压过' : '接近中';
  else if (flat) phase = '已经压过';
  if (ready && state.slow === 1 && sim.rate < 0.85 && Math.abs(stats.speed) > 0.1) phase += ' · 已自动放慢';
  text('phase', phase);
  const again = state.plan === 'spin' ? '再转一圈' : '再压一遍';
  const go = state.auto ? '停车' : tankPos.x > 3 ? '倒车' + again : flat ? '前进' + again : '开始碾压';
  text('go', go);
}

$('go').onclick = () => {
  state.manual = false;
  state.auto = state.auto ? null : new Autopilot(tankPos.x > 3 ? -1 : 1, state.plan);
};
$('reset').onclick = () => void rebuild(false);
$('more').onclick = () => {
  const open = $('panel').classList.toggle('open');
  $('more').setAttribute('aria-expanded', String(open));
};
$('sound').onclick = async () => {
  const on = await sound.toggle();
  $('sound').setAttribute('aria-pressed', String(on));
  $('sound').textContent = on ? '声音 开' : '声音 关';
};
const segment = (id: string, pick: (v: string) => void) => {
  const all = [...$(id).querySelectorAll('button')];
  for (const b of all)
    b.onclick = () => {
      for (const o of all) o.setAttribute('aria-pressed', String(o === b));
      pick(b.dataset.v!);
    };
};
segment('scene', (v) => {
  state.scene = v as SceneName;
  void rebuild(false);
});
segment('plan', (v) => {
  state.plan = v as Plan;
  void rebuild(false);
});
segment('slow', (v) => (state.slow = Number(v)));
$<HTMLInputElement>('limit').oninput = (e) => {
  state.limit = Number((e.target as HTMLInputElement).value);
  text('limit-out', state.limit + ' km/h');
};
$<HTMLInputElement>('offset').oninput = (e) => text('offset-out', Number((e.target as HTMLInputElement).value).toFixed(1) + ' m');
$<HTMLInputElement>('offset').onchange = (e) => {
  state.offset = Number((e.target as HTMLInputElement).value);
  void rebuild(false);
};
PAINTS.forEach(([name, c], i) => {
  const b = document.createElement('button');
  b.style.background = '#' + c.toString(16).padStart(6, '0');
  b.setAttribute('aria-label', name);
  b.title = name;
  b.setAttribute('aria-pressed', String(i === state.paint));
  b.onclick = () => {
    state.paint = i;
    [...$('paint').children].forEach((o, k) => o.setAttribute('aria-pressed', String(k === i)));
    cars.forEach((v, k) => v.setPaint(PAINTS[(i + k) % PAINTS.length][1]));
  };
  $('paint').append(b);
});
document.querySelectorAll<HTMLButtonElement>('[data-cam]').forEach((b) => (b.onclick = () => setCamera(b.dataset.cam as Cam)));
window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (DRIVE.includes(e.code) && !(e.target instanceof HTMLInputElement)) {
    e.preventDefault();
    if (e.code === 'Space' && e.target instanceof HTMLButtonElement) e.target.blur();
    keys.add(e.code);
  } else if (e.code === 'KeyR' && !e.repeat) void rebuild(false);
  else if (/^Digit[1-4]$/.test(e.code)) setCamera((['side', 'low', 'chase', 'top'] as const)[Number(e.code[5]) - 1]);
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => keys.clear());
document.querySelectorAll<HTMLButtonElement>('#pad button').forEach((b) => {
  const k = b.dataset.k!;
  b.onpointerdown = (e) => {
    b.setPointerCapture(e.pointerId);
    keys.add(k);
  };
  b.onpointerup = b.onpointercancel = () => keys.delete(k);
  b.oncontextmenu = (e) => e.preventDefault();
});

function resize() {
  const w = innerWidth,
    h = innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.fov = w < h ? 50 : 36;
  // 宽屏时控制面板占着右侧，把画面中心往左让一点
  const side = $('panel').getBoundingClientRect();
  if (w > h && h > 480 && side.width < w * 0.5) camera.setViewOffset(w, h, side.width * 0.42, 0, w, h);
  else camera.clearViewOffset();
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', () => {
  resize();
  setCamera(camName, true);
});

function render(dt: number) {
  fx.update(dt, renderer.domElement.height);
  stage.follow(anchor.x * 0.4 + tankPos.x * 0.6, anchor.z);
  renderer.render(stage.scene, camera);
}

let last = performance.now();
function frame(now: number) {
  requestAnimationFrame(frame);
  const real = Math.min(0.1, (now - last) / 1000);
  last = now;
  const dt = real * state.slow;
  if (ready) {
    const f = sim.tick(dt, drive());
    if (f) {
      apply(f, state.slow);
      sound.update(groundSpeed, f.stats.engineLoad, f.stats.power * state.slow, f.stats.broken, state.slow);
      sim.recycle(f);
    }
    emit(dt * Math.min(1, sim.rate));
  }
  moveCamera(real);
  render(ready ? dt : 0);
  updateUI(now);
}

resize();
setCamera('side', true);
if (import.meta.env.DEV) {
  // 供 scripts/shot.mjs 逐帧驱动截图
  Object.assign(window, { __app: { state, rebuild, camera, controls, renderer, stage, fx, tank, sim, apply, emit, render, drive, setCamera, get cars() { return cars; }, updateUI, isReady: () => ready } });
}
if (!(import.meta.env.DEV && location.hash === '#shot')) requestAnimationFrame(frame);
void rebuild(location.hash !== '#shot');
