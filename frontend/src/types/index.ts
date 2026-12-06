/**
 * 全局类型定义
 * 这些类型是"前后端的共同语言"：后端接口返回的字段名必须能落到这里。
 * 改这里 = 改契约，要通知后端。
 */

/** 出行方式（J015：四个全称，不要用 BUS/MET/BIK/WAL 这种缩写） */
export type TripMode = 'BUS' | 'SUBWAY' | 'BIKE' | 'WALK'

/** 行程核算状态 */
export type TripStatus = 'PENDING' | 'POINTED' | 'FAILED'

/** 订单状态 */
export type OrderStatus = 'CREATED' | 'FULFILLED' | 'CANCELLED'

/** 积分流水类型 */
export type PointsFlowType = 'EARN' | 'SPEND' | 'REVERSE'

export interface User {
  id: string
  nickname: string
  phone: string
  role: 'USER' | 'ADMIN'
  avatarText: string
  points: number
}

export interface Trip {
  tripId: string
  mode: TripMode
  distanceKm: number
  /** 减排量，后端原精度（9 位），前端只负责格式化 */
  reductionKg: number
  awardedPoints: number
  status: TripStatus
  startTime: string
  endTime: string
  startPlace: string
  endPlace: string
  createdAt: string
}

/** 核算明细：必须带"当时用的因子"，否则历史数据无法解释（D-03） */
export interface TripDetail extends Trip {
  baseFactor: number
  modeFactor: number
  pointsRatio: number
  calculatedAt: string
  ruleVersion: string
}

export interface PointsAccount {
  balance: number
  totalEarned: number
  totalSpent: number
  tripCount: number
  totalReductionKg: number
}

export interface PointsFlow {
  id: string
  type: PointsFlowType
  title: string
  /** 正数入账、负数出账；冲正为正数 */
  amount: number
  balanceAfter: number
  createdAt: string
  refId?: string
}

export interface Product {
  productId: string
  name: string
  icon: string
  points: number
  stock: number
  status: 'ON' | 'OFF'
  desc?: string
}

export interface Order {
  orderId: string
  productId: string
  productName: string
  productIcon: string
  quantity: number
  /** 下单时的单价快照（商品改价不影响历史订单，D-08） */
  unitPoints: number
  totalPoints: number
  status: OrderStatus
  createdAt: string
  cancelReason?: string
}

export interface ReconcileItem {
  id: string
  /**
   * 差异对象类型：
   * - TRIP    行程级（如"积分应发未发"）
   * - ORDER   订单级（如"库存与订单不一致"）
   * - ACCOUNT 账户级（如"余额与流水合计不符"，此时 objectId 是用户/账户 id）
   * 账户级差异既不是行程也不是订单，硬塞进 ORDER 会让语义错乱，所以放开枚举。
   */
  objectType: 'TRIP' | 'ORDER' | 'ACCOUNT'
  objectId: string
  checkName: string
  /** 期望值与实际值都用 number，保留后端原精度，前端只做展示格式化 */
  expected: number
  actual: number
}

export interface CarbonRule {
  ruleId: string
  version: string
  mode: TripMode
  baseFactor: number
  modeFactor: number
  pointsRatio: number
  /** 生效起点：后端为 ISO 到秒；历史种子数据是纯日期，解析时按当天 00:00 处理 */
  effectiveFrom: string
  /**
   * 生效终点（不含）：被新版本收口时写入，与后端 `effectiveTo` 对齐。
   * 为空表示长期有效。选中规则用「半开区间 [effectiveFrom, effectiveTo)」判断。
   */
  effectiveTo?: string
  status: 'ACTIVE' | 'ARCHIVED'
  /**
   * 变更原因（规格 #13 必填）：后端落 t_audit_log.reason，规则表不存该列，
   * 因此接口返回的 CarbonRuleVo 里通常没有这个字段；前端只在新增成功后用于提示，
   * 读列表时不要依赖它。
   */
  changeReason?: string
}

/** 统一响应体：{ code, message, data } —— code === 0 才算成功 */
export interface ApiResult<T> {
  code: number
  message: string
  data: T
}

/** 统一分页返回：items + total + page + size */
export interface Page<T> {
  items: T[]
  total: number
  page: number
  size: number
}

export interface PageQuery {
  page?: number
  size?: number
}
