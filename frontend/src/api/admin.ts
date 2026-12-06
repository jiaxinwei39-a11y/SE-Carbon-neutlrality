import { request } from './http'
import type { CarbonRule, Order, Page, Product, ReconcileItem, TripMode, User } from '@/types'

export interface DashboardData {
  userCount: number
  tripCount: number
  totalReductionKg: number
  totalPointsIssued: number
  modeDistribution: Array<{ mode: TripMode; count: number }>
  dailyTrend: Array<{ date: string; count: number }>
}

export function getDashboard(): Promise<DashboardData> {
  return request<DashboardData>({ url: '/admin/dashboard' })
}

export function listRules(): Promise<CarbonRule[]> {
  return request<CarbonRule[]>({ url: '/admin/rules' })
}

export function listAdminProducts(query: { page?: number; size?: number }): Promise<Page<Product>> {
  return request<Page<Product>>({ url: '/admin/products', query: { ...query } })
}

export function listAdminOrders(query: { page?: number; size?: number }): Promise<Page<Order>> {
  return request<Page<Order>>({ url: '/admin/orders', query: { ...query } })
}

export function listUsers(query: { page?: number; size?: number }): Promise<Page<User>> {
  return request<Page<User>>({ url: '/admin/users', query: { ...query } })
}

export interface ReconcileResult {
  checkedAt: string
  items: ReconcileItem[]
}

/* ---------------- 管理端写操作 ---------------- */

/**
 * 订单履约（发放）。
 * 只允许 CREATED → FULFILLED；重复调用后端必须返 409，避免重复发货。
 */
export function fulfillOrder(orderId: string): Promise<Order> {
  return request<Order>({ url: `/admin/orders/${orderId}/fulfill`, method: 'POST' })
}

/**
 * 取消订单（管理员专用）。
 * #23 之后用户端不再提供取消入口，取消由运营在管理端发起，原因必填（J051）。
 * 重复取消按 BR-06 幂等：返回原结果，不再二次返还积分/库存。
 */
export function cancelOrder(orderId: string, reason: string): Promise<Order> {
  return request<Order, { reason: string }>({
    url: `/admin/orders/${orderId}/cancel`,
    method: 'POST',
    body: { reason },
  })
}

export interface UpdateProductPayload {
  /** 商品名称，最长 30 字；订单里存的是下单时的名字快照，改名不追溯 */
  name?: string
  /** 图标，1~2 个字符（建议单个 emoji），库表 VARCHAR(255) */
  icon?: string
  /** 说明文字，最长 200 字 */
  desc?: string
  /** 积分单价，必须是大于 0 的整数 */
  points?: number
  /** 库存，必须是不小于 0 的整数 */
  stock?: number
  /** ON 上架 / OFF 下架 */
  status?: 'ON' | 'OFF'
}

/**
 * 商品维护：改名称/图标/说明、上下架、改积分单价与库存（只发要改的字段，未传的字段后端不动）。
 * 后端约定了 icon/description 都用 PATCH 这一个接口（PUT 为 deprecated 兼容入口）。
 */
export function updateProduct(productId: string, payload: UpdateProductPayload): Promise<Product> {
  const { desc, ...rest } = payload
  return request<Product, Record<string, unknown>>({
    url: `/admin/products/${productId}`,
    method: 'PATCH',
    body: { ...rest, ...(desc !== undefined ? { description: desc } : {}) },
  })
}

export interface CreateProductPayload {
  /** 商品名称，必填，最长 30 字 */
  name: string
  /** 图标，建议单个 emoji */
  icon?: string
  /** 积分单价，正整数 */
  points: number
  /** 库存，非负整数 */
  stock: number
  /** 说明文字；发给后端时字段名是 description（这里保留 desc 是给 UI 用的习惯叫法） */
  desc?: string
  /** 默认 ON */
  status?: 'ON' | 'OFF'
}

/**
 * 新增商品（#13 的 P0 缺口：后端 POST /admin/products 早已实现，前端原来只有改价/上下架）。
 * 新商品默认上架；下架的商品用户端立刻看不到（40402）。
 */
export function createProduct(payload: CreateProductPayload): Promise<Product> {
  const { desc, ...rest } = payload
  return request<Product, Record<string, unknown>>({
    url: '/admin/products',
    method: 'POST',
    body: { ...rest, description: desc },
  })
}

export interface CreateRulePayload {
  mode: TripMode
  /** 基准排放因子（kgCO₂e/km） */
  baseFactor: number
  /** 该方式的排放因子（kgCO₂e/km），必须小于基准因子 */
  modeFactor: number
  /** 积分比例：每 kg 减排给多少分，正整数 */
  pointsRatio: number
  /**
   * 生效时间，ISO 到秒：YYYY-MM-DDTHH:mm:ss。
   * 后端 TimeUtil.parseIso() 只认带时刻的格式，纯日期会被判 40011；
   * 且必须严格晚于服务端当前时间，否则 40909（规则不可追溯）。
   */
  effectiveFrom: string
  /**
   * 变更原因（必填，≤100 字）。规格 #13 要求"规则发布必须能查到为什么改"，
   * 后端落到 t_audit_log.reason；AdminDto.RuleCreateRequest 需同步补该字段
   * （当前 064302e 上还没有，后端忽略未知字段，前端先行接入不报错）。
   */
  reason: string
  // 注意：后端 RuleCreateRequest 只有 mode/baseFactor/modeFactor/pointsRatio/effectiveFrom/effectiveTo，
  // 没有 version；版本号由服务端生成，前端不要传自定义版本（传了也会被忽略，别把它当契约）。
}

/**
 * 新增规则版本（#13 的 P0 缺口）。
 * 规则只能「新增版本」不能改历史：新版本生效后，同方式的旧版本自动归档；
 * 历史行程里存的是当时的因子快照，不会被重算。
 * 冲突：同方式同一天生效 → 40907；生效日期早于今天 → 40909。
 */
export function createRule(payload: CreateRulePayload): Promise<CarbonRule> {
  return request<CarbonRule, CreateRulePayload>({
    url: '/admin/rules',
    method: 'POST',
    body: payload,
  })
}

/**
 * 只读对账。三态由调用方区分：无差异（items 为空）/ 有差异 / 读取失败（抛错）。
 * 注意：读取失败绝不能被渲染成"无差异"（J069–J075），页面必须显式处理 catch。
 */
export function getReconciliation(diff?: '1' | 'error'): Promise<ReconcileResult> {
  return request<ReconcileResult>({ url: '/admin/reconciliation', query: { diff } })
}
