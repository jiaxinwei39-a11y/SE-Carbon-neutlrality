import { mkdirSync, writeFileSync } from 'node:fs'

const BASE = (process.argv[2] || 'http://127.0.0.1:8082').replace(/\/$/, '')
const OUT = process.argv[3] || 'docs/evidence/api-acceptance-20261206'

const rows = []
const now = new Date()
const stamp = now.toISOString()

const iso = (d) => new Date(d).toISOString().slice(0, 19)
const t0 = Date.now()

async function call(method, path, { token, idem, body } = {}) {
  const headers = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (idem) headers['Idempotency-Key'] = idem
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    /* 非 JSON */
  }
  return { status: res.status, code: json?.code, msg: json?.message, data: json?.data, raw: text.slice(0, 200) }
}

function record(step, input, expected, actual, ok) {
  rows.push({ step, input, expected, actual, ok })
  console.log(`${ok ? '✓' : '✗'} ${step} | ${input} | 期望 ${expected} | 实际 ${actual}`)
}

const phone = '139' + String(Date.now()).slice(-8)
const password = 'Smoke@123456'
const key1 = `mtx-trip-${Date.now()}`
const key2 = `mtx-order-${Date.now()}`
const start = new Date(Date.now() - 3600_000)
const end = new Date(Date.now() - 3000_000)

// 1. 未带 token
const probe = await call('GET', '/auth/me')
record('会话：未带 token 访问', 'GET /auth/me', '401 + 40100', `${probe.status} + ${probe.code}`, probe.status === 401 && probe.code === 40100)

// 2. 注册
const reg = await call('POST', '/auth/register', { body: { phone, password, nickname: '验收矩阵' } })
record('注册', `POST /auth/register phone=${phone}`, '200 + code 0 + token/user', `${reg.status} + ${reg.code}`, reg.status === 200 && reg.code === 0 && !!reg.data?.token)
let token = reg.data?.token
const userId = reg.data?.user?.id

// 3. 登录（用注册时设的密码，验证密码真的生效）
const login = await call('POST', '/auth/login', { body: { account: phone, password } })
record('登录（注册密码）', `POST /auth/login account=${phone}`, '200 + code 0', `${login.status} + ${login.code}`, login.status === 200 && login.code === 0)
token = login.data?.token || token

// 4. 上报 10km 公交（真实规则核算）
const tripBody = {
  clientTripId: key1,
  mode: 'BUS',
  distanceKm: 10,
  startPlace: '津南校区',
  endPlace: '八里台校区',
  startTime: iso(start),
  endTime: iso(end),
}
const trip = await call('POST', '/trips', { token, idem: key1, body: tripBody })
const tripId = trip.data?.tripId
record(
  '上报行程（幂等键）',
  'POST /trips 10km 公交 + Idempotency-Key',
  '200 + 减排 1.5kg + 15 分 + 服务端 tripId',
  `${trip.status} ${trip.data?.reductionKg}kg/${trip.data?.awardedPoints}分 ${tripId}`,
  trip.status === 200 && trip.data?.reductionKg === 1.5 && trip.data?.awardedPoints === 15 && !!tripId,
)

// 5. 同键同输入重放
const replay = await call('POST', '/trips', { token, idem: key1, body: tripBody })
record('同键同输入重放', '再次 POST /trips（同 key 同 body）', '返回同一 tripId', `${replay.status} ${replay.data?.tripId}`, replay.data?.tripId === tripId)

// 6. 同键异输入
const conflict = await call('POST', '/trips', { token, idem: key1, body: { ...tripBody, distanceKm: 11 } })
record('同键异输入拒绝', '同 key + 里程改成 11km', '409 + 40904', `${conflict.status} + ${conflict.code}`, conflict.status === 409 && conflict.code === 40904)

// 7. 核算详情
const detail = await call('GET', `/trips/${tripId}`, { token })
record(
  '核算详情（规则快照）',
  `GET /trips/${tripId}`,
  'base 0.2 / mode 0.05 / ratio 10 + ruleVersion',
  `base=${detail.data?.baseFactor} mode=${detail.data?.modeFactor} ratio=${detail.data?.pointsRatio} rule=${detail.data?.ruleVersion}`,
  detail.data?.baseFactor === 0.2 && detail.data?.modeFactor === 0.05 && detail.data?.pointsRatio === 10 && !!detail.data?.ruleVersion,
)

// 8. 账户
const acc1 = await call('GET', '/points/account', { token })
record('账户余额', 'GET /points/account', 'balance 15', `balance=${acc1.data?.balance}`, acc1.data?.balance === 15)

// 9. 流水
const flows1 = await call('GET', '/points/flows?page=1&size=20', { token })
const f1 = flows1.data?.items?.find((f) => f.refId === tripId)
record(
  '流水与行程关联',
  'GET /points/flows',
  '1 条 EARN + refId=tripId + 金额 15',
  `total=${flows1.data?.total} type=${f1?.type} amount=${f1?.amount}`,
  flows1.data?.total === 1 && f1?.type === 'EARN' && f1?.amount === 15,
)

// 10. 跨用户隔离：用另一个账号读这张行程
const other = await call('POST', '/auth/register', { body: { phone: '138' + String(Date.now()).slice(-8), password, nickname: '隔离测试' } })
const otherToken = other.data?.token
const cross = await call('GET', `/trips/${tripId}`, { token: otherToken })
record('跨用户隔离', 'B 账号读 A 的行程', '404 + 40401', `${cross.status} + ${cross.code}`, cross.status === 404 && cross.code === 40401)

// 11. 无效令牌拒绝（与"页面跳登录"的导航证据分开取证）
const bad = await call('GET', '/points/account', { token: 'expired-token-for-acceptance' })
record('无效令牌拒绝（接口层）', '无效令牌访问账户', '401 + 40100', `${bad.status} + ${bad.code}`, bad.status === 401 && bad.code === 40100)

// 12. 攒够积分（4×20km = 120 分，总计 135）
for (let i = 0; i < 4; i++) {
  const k = `${key1}-fill-${i}`
  const r = await call('POST', '/trips', {
    token,
    idem: k,
    body: {
      clientTripId: k,
      mode: 'BUS',
      distanceKm: 20,
      startPlace: '津南校区',
      endPlace: '八里台校区',
      startTime: iso(new Date(Date.now() - (10 - i) * 3600_000)),
      endTime: iso(new Date(Date.now() - (10 - i) * 3600_000 + 1800_000)),
    },
  })
  if (r.status !== 200) console.log('  填充行程失败', r.status, r.raw)
}
const acc2 = await call('GET', '/points/account', { token })
record('积分累计', '再加 4×20km 公交', 'balance 135', `balance=${acc2.data?.balance}`, acc2.data?.balance === 135)

// 13. 兑换 + 同键重放 + 异输入
const goods = await call('GET', '/mall/products?page=1&size=50', { token })
const pick = (goods.data?.items || []).filter((p) => p.status === 'ON' && p.stock > 0 && p.points <= 135).sort((a, b) => a.points - b.points)[0]
const orderBody = { requestId: key2, productId: pick.productId, quantity: 1 }
const order = await call('POST', '/mall/orders', { token, idem: key2, body: orderBody })
const orderId = order.data?.orderId
record('兑换', `POST /mall/orders ${pick.name} ${pick.points} 分`, '200 + 订单号', `${order.status} ${orderId}`, order.status === 200 && !!orderId)

const orderReplay = await call('POST', '/mall/orders', { token, idem: key2, body: orderBody })
const acc3 = await call('GET', '/points/account', { token })
record(
  '兑换同键重放只扣一次',
  '同 key 同 body 再兑换',
  '同一订单号 + 余额只扣一次',
  `order=${orderReplay.data?.orderId} balance=${acc3.data?.balance}`,
  orderReplay.data?.orderId === orderId && acc3.data?.balance === 135 - pick.points,
)

const orderConflict = await call('POST', '/mall/orders', { token, idem: key2, body: { ...orderBody, quantity: 2 } })
record('兑换同键异输入拒绝', '同 key + 数量改 2', '409 + 40904', `${orderConflict.status} + ${orderConflict.code}`, orderConflict.status === 409 && orderConflict.code === 40904)

// 14. 管理员取消 + 重复取消
const admin = await call('POST', '/auth/login', { body: { account: 'admin', password: '123456' } })
const adminToken = admin.data?.token
const cancel = await call('POST', `/admin/orders/${orderId}/cancel`, { token: adminToken, body: { reason: '验收矩阵：取消并返还' } })
const acc4 = await call('GET', '/points/account', { token })
record('管理员取消返还', 'POST /admin/orders/{id}/cancel', 'CANCELLED + 余额回到 135', `${cancel.data?.status} balance=${acc4.data?.balance}`, cancel.data?.status === 'CANCELLED' && acc4.data?.balance === 135)

const cancel2 = await call('POST', `/admin/orders/${orderId}/cancel`, { token: adminToken, body: { reason: '验收矩阵：重复取消' } })
const acc5 = await call('GET', '/points/account', { token })
record('重复取消不二次返还', '同订单再取消一次', '返回原单 + 余额仍 135', `${cancel2.data?.status} balance=${acc5.data?.balance}`, cancel2.status === 200 && acc5.data?.balance === 135)

// 15. 用户无权取消（权限）
const forbidden = await call('POST', `/admin/orders/${orderId}/cancel`, { token, body: { reason: '用户尝试取消' } })
record('用户无权取消', '普通用户调管理员取消接口', '403 + 40301', `${forbidden.status} + ${forbidden.code}`, forbidden.status === 403 && forbidden.code === 40301)

const ok = rows.filter((r) => r.ok).length
mkdirSync(OUT, { recursive: true })
const payload = {
  generatedAt: stamp,
  baseUrl: BASE,
  user: { id: userId, phone },
  tripId,
  orderId,
  passed: ok,
  total: rows.length,
  durationMs: Date.now() - t0,
  rows,
}
writeFileSync(`${OUT}/matrix.json`, JSON.stringify(payload, null, 2))

const md = [
  `# 真实后端验收矩阵（生成于 ${stamp}）`,
  '',
  `- Base URL: \`${BASE}\``,
  `- 账号: \`${phone}\`（用户 ${userId}）`,
  `- 行程: \`${tripId}\` / 订单: \`${orderId}\``,
  `- 结果: **${ok}/${rows.length}**，耗时 ${Date.now() - t0}ms`,
  '',
  '| # | 步骤 | 输入 | 期望 | 实际 | 结果 |',
  '| --- | --- | --- | --- | --- | --- |',
  ...rows.map((r, i) => `| ${i + 1} | ${r.step} | ${r.input} | ${r.expected} | ${r.actual} | ${r.ok ? '✅' : '❌'} |`),
  '',
].join('\n')
writeFileSync(`${OUT}/matrix.md`, md)

console.log(`\n结果：${ok}/${rows.length} 通过`)
if (ok !== rows.length) process.exitCode = 1
