import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Sound, type SoundFrame } from './audio';
import { Night, YARD_BOX, type View } from './night';
import { yardConfig } from './story';
import { carTemplate, CarView, type CarTemplate } from './render/carView';
import { Effects } from './render/effects';
import { setupBake } from './render/bake';
import { Governor } from './render/governor';
import { Post } from './render/post';
import { Stage } from './render/stage';
import { TankView } from './render/tankView';
import { SimClient } from './sim/client';
import { TANK_FLOATS, NODE_STRIDE, type Frame, type FrameStats } from './sim/protocol';
import { Autopilot, type Plan } from './sim/autopilot';
import type { DriveInput } from './sim/tank';
import type { SceneConfig } from './sim/world';
import type { Placement } from './sim/car';
import { CAR, G, TANK, WHEEL_X, type TrackKind } from './spec';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('view');
const coarse = matchMedia('(pointer: coarse)').matches;
/** 手机上用粗一点的车身网格 */
const QUALITY = coarse ? { spacing: 0.105, sub: 2, shadow: 2048, dpr: 1.6 } : { spacing: 0.085, sub: 3, shadow: 4096, dpr: 2 };
/** 夜院多算一堵墙，车身网格统一用粗一档的 */
const YARD_SPACING = 0.105;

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

type Venue = 'range' | 'yard';
const state = {
  venue: 'range' as Venue,
  scene: 'cross' as SceneName,
  slow: 1,
  limit: 10,
  offset: 0,
  paint: 0,
  plan: 'pass' as Plan,
  tracks: 'steel' as TrackKind,
  auto: null as Autopilot | null,
  manual: false,
};

const renderer = (() => {
  try {
    return new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  } catch {
    $('fatal').hidden = false;
    $('fatal').textContent = '这个浏览器没有开启 WebGL2，画面显示不出来。换一个新版浏览器，或打开硬件加速再试。';
    throw new Error('WebGL2 不可用');
  }
})();
renderer.setPixelRatio(Math.min(devicePixelRatio, QUALITY.dpr));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.AgXToneMapping;
renderer.info.autoReset = false;
const post = new Post(renderer, coarse);

setupBake(renderer, coarse ? 512 : 1024);
const stage = new Stage(renderer, QUALITY.shadow, coarse);
const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 1500);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.497;
controls.minDistance = 2.2;
controls.maxDistance = 45;
const tank = new TankView();
const fx = new Effects(post.shared);
stage.scene.add(tank.group, fx.group);
const sound = new Sound();
const sim = new SimClient();
let night: Night | null = null;
const inYard = () => state.venue === 'yard' && !!night;

const templates = new Map<number, CarTemplate>();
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
function templateFor(spacing: number): CarTemplate {
  let t = templates.get(spacing);
  if (!t) templates.set(spacing, (t = carTemplate(spacing, QUALITY.sub)));
  return t;
}
/** 换场地：坦克和粒子搬过去，曝光跟着换 */
function moveTo(v: Venue) {
  tank.setTracks(state.tracks);
  fx.setTracks(state.tracks);
  const scene = v === 'yard' ? (night ??= new Night(renderer, QUALITY.shadow, coarse)).yard.scene : stage.scene;
  scene.add(tank.group, fx.group);
  if (v === 'range') {
    night?.yard.rig.removeFromParent();
    tank.lamp.emissiveIntensity = 0;
    tank.turretYaw = tank.gunPitch = 0;
    tank.pose();
    fx.light.uAmb.value = 1;
    for (const c of fx.light.uLC.value) c.setScalar(0);
    tank.tearFlap(0, 0);
  }
  document.body.classList.toggle('yard', v === 'yard');
}
async function rebuildYard(id: number) {
  moveTo('yard');
  template = templateFor(YARD_SPACING);
  places = yardConfig(YARD_SPACING).cars;
  const first = await sim.init({ ...yardConfig(YARD_SPACING), tracks: state.tracks });
  if (id !== building) return;
  clearCars();
  cars = [new CarView(template, 0x10161d)];
  night!.yard.scene.add(cars[0].group);
  fx.reset();
  travel[0] = travel[1] = 0;
  lastTime = 0;
  night!.reset(template, tank, fx);
  setView('auto');
  apply(first, 0);
  night!.update(0, camera, cars[0], tank, fx);
  // 着色器先编译好，开演时才不卡
  post.adopt(night!.yard.scene);
  post.compile(night!.yard.scene, camera);
  post.render(night!.yard.scene, camera, night!.yard.look, 0, night!.yard.beams);
  ready = true;
  playing = false;
  document.body.classList.remove('laying');
  showCard(false);
}
function clearCars() {
  for (const c of cars) {
    c.group.removeFromParent();
    c.dispose();
  }
}
async function rebuild(start: boolean) {
  const id = ++building;
  ready = false;
  $('phase').textContent = '正在搭建车身结构…';
  document.body.classList.toggle('laying', state.venue === 'yard');
  await new Promise((r) => setTimeout(r, 30));
  if (state.venue === 'yard') return rebuildYard(id);
  template = templateFor(QUALITY.spacing);
  places = placements(state.scene, state.offset);
  const lead = state.scene === 'row' ? 8.6 : state.scene === 'cross' ? 6.4 : 7.4;
  const cfg: SceneConfig = { cars: places, tank: { x: -lead, z: 0, yaw: 0 }, spacing: QUALITY.spacing, tracks: state.tracks };
  const first = await sim.init(cfg);
  if (id !== building) return;
  moveTo('range');
  clearCars();
  cars = places.map((_, i) => new CarView(template, PAINTS[(state.paint + i) % PAINTS.length][1]));
  for (const c of cars) stage.scene.add(c.group);
  post.adopt(stage.scene);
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
  if (inYard()) {
    night!.tankPos.copy(tankPos);
    tank.muzzleAt(night!.muzzle);
  }
  const fwd = new THREE.Vector3(1, 0, 0).applyQuaternion(tank.group.quaternion);
  tankYaw = Math.atan2(-fwd.z, fwd.x);
  cars.forEach((c, i) => {
    if (f.dirty[i]) c.update(a, TANK_FLOATS + i * template.n * NODE_STRIDE);
  });

  fx.bites(f.events);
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
    } else if (e.type === 'brick') sound.brick(e.n, slow);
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
  const ground = (inYard() ? night!.yard : stage).ground;
  cars.forEach((_, i) => {
    const [cx, cz, cyaw] = stats!.center[i];
    // 车越扁、越散，车底的暗影越淡
    ground.uCars.value[i].set(cx, cz, cyaw, 0.82 * Math.max(0, Math.min(1, (stats!.height[i] - 0.35) / 0.95)));
    if (stats!.height[i] < 1.0 && f.dirty[i]) {
      fx.leak(i, cx + Math.cos(cyaw) * 1.45, cz - Math.sin(cyaw) * 1.45);
    }
  });
  ground.uTank.value.set(a[0], a[2], fwd.x, -fwd.z);
  if (inYard()) night!.apply(f, a, tank, fx);
}

function emit(dt: number) {
  if (!stats || dt <= 0) return;
  const v = groundSpeed;
  // 夜里地是湿的，扬不起多少尘，只有砖灰
  const dry = inYard() ? 0.25 : 1;
  exhaustDebt += dt * (4 + 16 * stats.engineLoad);
  while (exhaustDebt > 1) {
    exhaustDebt--;
    const p = tank.exhaust.clone().applyMatrix4(tank.group.matrixWorld);
    const side = new THREE.Vector3(-0.2, 0.25, -1).applyQuaternion(tank.group.quaternion);
    const k = 1 + stats.engineLoad * 1.6;
    fx.puff(p.x, p.y, p.z, side.x * k, side.y * k + 0.4, side.z * k, 0.13 + 0.1 * stats.engineLoad, 1.1 + Math.random(), 1);
  }
  dustDebt += dt * dry * Math.min(26, v * 7 + Math.min(1, stats.power / 8e4) * 18);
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
  if (inYard()) return playing && stats ? night!.drive(stats, tankPos.x, tankPos.z, tankYaw) : { throttle: 0, steer: 0, brake: true, speedLimit: 1 };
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
/** 很小的负角度不要显示成 -0.0° */
const degrees = (r: number) => (r / deg).toFixed(1).replace(/^-0\.0$/, '0.0') + '°';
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
  text('g-pitch', degrees(stats.pitch));
  text('g-roll', degrees(stats.roll));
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
/** 两个场景里都能选履带，选了就从头来 */
const trackButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-tracks] button')];
for (const b of trackButtons)
  b.onclick = () => {
    const v = b.dataset.v as TrackKind;
    if (v === state.tracks) return;
    state.tracks = v;
    for (const o of trackButtons) o.setAttribute('aria-pressed', String(o.dataset.v === v));
    void rebuild(false);
  };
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
  if (inYard()) {
    if (e.code === 'KeyR' && !e.repeat) void rebuild(false).then(play);
    return;
  }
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

const governor = new Governor();
function resize() {
  const w = innerWidth,
    h = innerHeight;
  renderer.setPixelRatio(Math.min(devicePixelRatio, QUALITY.dpr) * governor.scale);
  renderer.setSize(w, h, false);
  post.setSize(canvas.width, canvas.height);
  camera.aspect = w / h;
  if (!inYard()) {
    camera.fov = w < h ? 50 : 36;
    camera.near = 0.1;
  }
  // 宽屏时控制面板占着右侧，把画面中心往左让一点
  const side = $('panel').getBoundingClientRect();
  if (!inYard() && w > h && h > 480 && side.width < w * 0.5) camera.setViewOffset(w, h, side.width * 0.42, 0, w, h);
  else camera.clearViewOffset();
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', () => {
  resize();
  if (!inYard()) setCamera(camName, true);
});

function render(dt: number) {
  renderer.info.reset();
  fx.update(dt, renderer.domElement.height);
  if (inYard()) {
    if (!ready) return; // 院子还没搭好，幕布盖着
    post.suspend(true);
    night!.mirror(renderer, cars[0]);
    return post.render(night!.yard.scene, camera, night!.yard.look, dt, night!.yard.beams);
  }
  stage.follow(anchor.x * 0.4 + tankPos.x * 0.6, anchor.z);
  post.render(stage.scene, camera, stage.look, dt);
}

// ---- 夜院 -------------------------------------------------------------
let playing = false;
function setView(v: View) {
  const n = night!;
  if (v === 'near' && n.view !== 'near') {
    // 从车里出来时先站到车旁边；本来就在车外就原地接手
    if (n.inside) camera.position.set(-3.1, 1.25, 3.1);
    controls.target.set(0, 0.75, 0.1);
  }
  n.view = v;
  controls.enabled = v === 'near';
  controls.minDistance = v === 'near' ? 1.2 : 2.2;
  controls.maxDistance = v === 'near' ? 9 : 45;
  document.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === v)));
}
function showCard(end: boolean) {
  $('card').hidden = false;
  $('card').classList.toggle('end', end);
  text('play', end ? '再来一次' : '开始');
}
function play() {
  if (!ready || !inYard()) return;
  $('card').hidden = true;
  playing = true;
  wake();
}
/** 看的时候界面自己收起来，动一下才出来 */
let idleTimer = 0;
function wake() {
  document.body.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = window.setTimeout(() => document.body.classList.add('idle'), 2600);
}
async function setSound(on: boolean) {
  await sound.toggle(on);
  for (const id of ['sound', 'n-sound']) {
    $(id).setAttribute('aria-pressed', String(on));
    $(id).textContent = on ? '声音 开' : '声音 关';
  }
}
function visit(v: Venue) {
  if (v === state.venue) return;
  state.venue = v;
  document.querySelectorAll<HTMLButtonElement>('[data-venue]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.venue === v)));
  try {
    history.replaceState(null, '', v === 'yard' ? '#night' : location.pathname);
  } catch {
    // 嵌在别的页面里时可能不让改网址，不影响使用
  }
  $('card').hidden = true;
  playing = false;
  clearTimeout(idleTimer);
  if (v === 'range') {
    controls.enabled = true;
    controls.minDistance = 2.2;
    controls.maxDistance = 45;
    document.body.classList.remove('idle', 'yard');
    $('veil').style.opacity = '0';
  } else $('veil').style.opacity = '1';
  void rebuild(false).then(resize);
}
document.querySelectorAll<HTMLButtonElement>('[data-venue]').forEach((b) => (b.onclick = () => visit(b.dataset.venue as Venue)));
document.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((b) => (b.onclick = () => setView(b.dataset.view as View)));
$('play').onclick = async () => {
  await setSound(true);
  if (night?.ended) await rebuild(false);
  play();
};
$('n-again').onclick = () => void rebuild(false).then(play);
$('n-skip').onclick = () => (night!.hurry = true);
$('n-sound').onclick = () => void setSound(!sound.enabled);
$('sound').onclick = () => void setSound(!sound.enabled);
{
  let from: [number, number] | null = null;
  canvas.addEventListener('pointerdown', (e) => {
    if (!inYard()) return;
    wake();
    // 车外的自动镜头里一拖，就换成自己转
    if (night!.view === 'auto' && !night!.inside) setView('near');
    else if (night!.inside) from = [e.clientX, e.clientY];
  }, true);
  window.addEventListener('pointermove', (e) => {
    if (!inYard()) return;
    if (e.pointerType === 'mouse') wake();
    if (!from) return;
    night!.drag(e.clientX - from[0], e.clientY - from[1], true);
    from = [e.clientX, e.clientY];
  });
  const up = () => {
    if (from) night!.drag(0, 0, false);
    from = null;
  };
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
}

let felt = 0;
/** 第二场的一帧：dt 是真实时间 */
function nightFrame(dt: number) {
  const n = night!;
  if (n.view === 'near') {
    controls.update();
    YARD_BOX.clampPoint(camera.position, camera.position);
    camera.lookAt(controls.target);
  }
  // 重击：低频一声，手机跟着震一下
  if (n.thump > 0.35 && performance.now() - felt > 260) {
    felt = performance.now();
    sound.boom(n.thump);
    if (sound.enabled) navigator.vibrate?.(Math.round(40 + 160 * n.thump));
  }
  n.update(dt, camera, cars[0], tank, fx);
  if (n.hurry && !n.waiting) n.hurry = false;
  $('veil').style.opacity = playing ? n.veil.toFixed(3) : n.ended ? '1' : '0.35';
  $('n-skip').hidden = !playing || !n.waiting || n.hurry;
  if (playing && n.ended && n.veil > 0.99) {
    playing = false;
    showCard(true);
  }
}
function rangeSound(f: Frame): SoundFrame {
  const s = f.stats;
  const a = new Float32Array(f.buffer);
  const q = tank.group.quaternion;
  const [cx, cz] = s.center[0];
  return {
    ears: { pos: camera.position, right: new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion), shut: 0 },
    tank: tankPos,
    fwd: new THREE.Vector3(1, 0, 0).applyQuaternion(q),
    side: new THREE.Vector3(0, 0, 1).applyQuaternion(q),
    belts: [a[9], a[10]],
    tracks: tank.tracks,
    load: s.engineLoad,
    rev: Math.min(1, groundSpeed * 0.1 + s.engineLoad * 0.6),
    power: s.power * state.slow,
    broken: s.broken,
    car: new THREE.Vector3(cx, 0.8, cz),
    bite: fx.bite.pos,
    scrape: fx.bite.scrape,
    rips: fx.bite.rips,
    grit: 0,
    horn: 0,
    volt: 1,
    slow: state.slow,
    echo: 0.06,
  };
}

let last = performance.now();
function frame(now: number) {
  requestAnimationFrame(frame);
  const gap = now - last,
    real = Math.min(0.1, gap / 1000);
  last = now;
  const yard = inYard();
  const slow = yard ? 1 : state.slow;
  const dt = real * slow;
  if (ready && (!yard || playing)) {
    const fast = yard && night!.hurry && night!.veil > 0.99;
    const f = sim.tick(fast ? 0.15 : dt, drive(), fast ? 135 : undefined);
    if (f) {
      apply(f, slow);
      const ears = { pos: camera.position, right: new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion), shut: 0 };
      if (!fast) sound.update(yard ? night!.sound(f.stats, ears, fx, slow) : rangeSound(f), real);
      sim.recycle(f);
    }
    emit(dt * Math.min(1, sim.rate));
  }
  if (yard) {
    if (ready) nightFrame(real);
  } else {
    moveCamera(real);
    updateUI(now);
  }
  // 黑屏快进的时候不画，省下来的时间全给仿真
  if (yard && night!.hurry && night!.veil > 0.99) return governor.settle();
  if (!ready) governor.settle();
  else if (governor.push(gap)) resize();
  render(ready ? dt : 0);
}

resize();
setCamera('side', true);
if (import.meta.env.DEV) {
  // 供 scripts/shot.mjs 逐帧驱动截图
  Object.assign(window, { __app: { state, sound, rebuild, camera, controls, renderer, stage, fx, tank, sim, apply, emit, render, drive, setCamera, get cars() { return cars; }, get night() { return night; }, visit, play, setView, nightFrame, updateUI, isReady: () => ready } });
}
if (!(import.meta.env.DEV && location.hash === '#shot')) requestAnimationFrame(frame);
if (location.hash === '#night') visit('yard');
else void rebuild(location.hash !== '#shot');
