/**
 * 所有物理参数集中在这里。单位一律 SI（米、千克、秒、牛）。
 *
 * 标注约定：
 *   [公开]  能在公开资料里查到的数值，出处见 README。
 *   [同族]  96A 本身没查到，用同底盘系列（80/85/88 式）的公开数值代替。
 *   [估算]  没有查到公开数值，按几何关系或常见工程量级取的。
 */

export const G = 9.81;

/** 物理子步长。画面一帧里跑若干个子步。 */
export const SUBSTEP = 1 / 900;

export const TANK = {
  mass: 42800, // [公开] 战斗全重 42.8 t
  hullLength: 6.33, // [公开] 车体长
  width: 3.45, // [公开]
  height: 2.3, // [公开] 至炮塔顶
  enginePower: 800 * 735.5, // [公开] 800 hp；也有资料写 865 hp
  maxSpeed: 65 / 3.6, // [公开] 公路最大速度
  clearance: 0.48, // [同族] 85 式 480 mm
  trackWidth: 0.58, // [同族] 80/88 式 580 mm
  contactLength: 4.064, // [同族] 80/88 式履带接地长

  trackCenter: 1.395, // [估算] 履带中心到车体中线
  trackThickness: 0.06, // [估算]
  driveEfficiency: 0.75, // [估算] 发动机到主动轮
  maxTrackForce: 190e3, // [估算] 单侧履带最大牵引力（低速）
  brakeForce: 170e3, // [估算] 单侧履带最大制动力
  pivotSpeed: 1.4, // [估算] 原地转向时两侧履带反向的线速度 m/s；没查到 96A 转向机构的公开资料
  trackInertia: 2600, // [估算] 单侧履带和传动件折算到直线运动的质量

  wheelRadius: 0.36, // [估算]
  wheelMass: 420, // [估算] 单个负重轮、平衡肘和分摊的履带
  suspensionFreq: 1.35, // [估算] 车体垂向固有频率 Hz
  suspensionDamping: 0.32, // [估算] 阻尼比
  bumpTravel: 0.24, // [估算] 静平衡位置向上行程
  droopTravel: 0.12, // [估算] 静平衡位置向下行程

  idler: { x: 2.78, y: 0.79, r: 0.29 }, // [估算] 前诱导轮
  sprocket: { x: -2.72, y: 0.81, r: 0.31 }, // [估算] 后主动轮

  cg: { x: -0.05, y: 1.02 }, // [估算] 重心（离地高）
  inertia: { roll: 5.2e4, yaw: 1.75e5, pitch: 1.45e5 }, // [估算]

  muGround: 0.8, // [估算] 履带对硬地面
  muCar: 1.2, // [估算] 履带对车体钢板，含履刺啃进钢板的咬合作用
  muHull: 0.22, // [估算] 车体装甲对车体钢板
} as const;

/** 六个负重轮的纵向位置，均匀分布在接地长度内 [估算]。 */
export const WHEEL_X: readonly number[] = Array.from(
  { length: 6 },
  (_, i) => TANK.contactLength / 2 - (TANK.contactLength / 5) * i,
);

/** 被压的车：一辆普通三厢轿车，不对应任何具体品牌型号 [估算]。 */
export const CAR = {
  mass: 1400,
  length: 4.6,
  width: 1.8,
  height: 1.46,
  frontAxle: 1.42,
  rearAxle: -1.25,
  tyreRadius: 0.315,
  tyreWidth: 0.2,
  track: 0.76, // 轮心到中线
  muGround: 0.8, // 轮胎对干燥水泥地
} as const;
