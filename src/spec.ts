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
  sprocket: { x: -2.72, y: 0.82, r: 0.276 }, // [估算] 后主动轮轮体；加上履带半厚，节圆半径正好是 14 齿 × 137 mm 的 0.306 m

  cg: { x: -0.05, y: 1.02 }, // [估算] 重心（离地高）
  inertia: { roll: 5.2e4, yaw: 1.75e5, pitch: 1.45e5 }, // [估算]

  muGround: 0.8, // [估算] 履带对硬地面
  muHull: 0.22, // [估算] 车体装甲对车体钢板
} as const;

/**
 * 履带外侧的着地筋（履刺）怎么啃车身铁皮。没查到 96A 履带板的公开图纸和这类试验数据，
 * 力的量级按 0.8 mm 低碳钢板被一条窄筋撕开来估：约 350 MPa × 0.8 mm × 20 mm ≈ 5.6 kN。
 */
export const CLEAT = {
  reach: 0.03, // [估算] 离筋这么近的铁皮会被勾到
  press: 350, // [估算] 压到这么重才啃得进去 N
  steel: 5600, // [估算] 一处最多能拉住多大力 N，超过就把铁皮犁开
  plastic: 1500, // [估算] 塑料保险杠
  side: 0.3, // [估算] 往两侧拉时，只剩这么大比例
  out: 0.06, // [估算] 往外拔时几乎没有东西拽着它
  slot: 0.02, // [估算] 犁出这么长的口子就脱钩
} as const;

/** 履带有两种，可以换着装 */
export type TrackKind = 'steel' | 'rubber';
export const TRACKS = {
  /** 1946 年型全钢单销履带，96 系列平时的标配 */
  steel: {
    pitch: 0.137, // [同族] 同型的 OMSh 履带 137 mm
    links: 90, // [同族] 每侧 90 块
    teeth: 14, // [公开] 主动轮齿数
    ring: 0.198, // [估算] 两道齿圈离履带中线多远
    bite: 1, // 着地筋勾铁皮的力，见 CLEAT
    muCar: 0.6, // [估算] 对车身钢板的滑动摩擦
    sparks: 25, // 每多少个刮擦接触点报一次
  },
  /** 双销挂胶履带，阅兵和走公路时换上 */
  rubber: {
    pitch: 0.16, // [估算] 12 齿、节圆直径不变，反推出来的
    links: 77, // [估算] 同样长的一圈
    teeth: 12, // [公开]
    ring: 0.27, // [估算] 齿卡在两端的连接器上
    bite: 0.22, // [估算] 橡胶勾不住铁皮，只剩板边和连接器的棱
    muCar: 0.8, // [估算] 橡胶对钢板
    sparks: 260,
  },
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
