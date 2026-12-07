/**
 * 管理端 + 兑换 联调验证（#11/#13 的第二组证据）
 *
 * 覆盖后端同学列的 ②③④⑤：
 *   ② 浏览商品 → 兑换（带 Idempotency-Key）→ 查订单
 *   ③ 管理员 fulfill → 再次 fulfill（期望 409 / 40903）
 *   ④ 管理员 GET /admin/reconciliation（期望 200、差异为空）
 *   ⑤ 零积分行程（步行 0.1km）→ 行程保存但不写流水、不增 last_seq
 *
 * 用法：
 *   node scripts/smoke-flow.mjs http://10.111.127.178:8082/api
 * ⚠️ 会写测试库：注册 1 个账号、上报若干行程、兑换 1 单、履约该订单。
 */
const BASE = (process.argv[2] || process.env.BASE_API || 'http://localhost:8080/api').replace(/\/$/, '')
const stamp = String(Date.now()).slice(-6)
const phone = String(13900000000 + (Number(stamp) % 8000000))
const password = 'abc123456'

const rows = []
const check = (name, ok, detail = '') => {
  rows.push({ name, ok })
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? `  → ${detail}` : ''}`)
}
const show = (label, v) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v)
  console.log(`    [${label}] ${s.length > 320 ? s.slice(0, 320) + '…' : s}`)
}

async function call(method, path, { body, token, headers = {} } = {}) {
  const h = { 'Content-Type': 'application/json', ...headers }
  if (token) h.Authorization = `Bearer ${token}`
  const res = await fetch(BASE + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await res.text()
  let json
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = { code: -1, message: text.slice(0, 200), data: null }
  }
  show(`${method} ${path} → ${res.status}`, json)
  return { status: res.status, code: json?.code, data: json?.data, message: json?.message }
}

console.log(`\n后端地址：${BASE}\n`)

// 1. 注册一个干净账号
console.log('=== A. 准备账号（注册 → 攒积分）===')
const reg = await call('POST', '/auth/register', { body: { phone, password, nickname: '联调兑换' } })
check('注册成功', reg.code === 0, `phone=${phone}`)
const token = reg.data?.token
if (!token) {
  console.log('\n注册失败，后续步骤跳过。')
  process.exit(1)
}

let balance = reg.data?.user?.points ?? 0
// 20km 公交 = 30 分/次；攒够 5 次 = 150 分。
// 5 次分在 5 个不同日期、每次 30 分钟（40km/h）：同一天同一段路会被
// 「同路线同时段重复」(40911) 与「速度合理性」(40910) 拦下 —— 这正是防刷分要做的。
const DAY = 86400000
for (let i = 0; i < 5; i++) {
  const end = Date.now() - (i + 1) * DAY
  const r = await call('POST', '/trips', {
    token,
    headers: { 'Idempotency-Key': `flow-earn-${stamp}-${i}` },
    body: {
      clientTripId: `flow-earn-${stamp}-${i}`,
      mode: 'BUS',
      distanceKm: 20,
      startPlace: '联调起点',
      endPlace: '联调终点',
      startTime: new Date(end - 1800_000).toISOString(),
      endTime: new Date(end).toISOString(),
    },
  })
  if (r.code !== 0) check(`第 ${i + 1} 次上报成功`, false, JSON.stringify(r.message))
}
const acc1 = await call('GET', '/points/account', { token })
balance = acc1.data?.balance ?? 0
check('攒够积分用于兑换', balance >= 100, `balance=${balance}`)

// 2. 浏览商品 → 兑换（幂等）→ 查订单
console.log('\n=== B. 兑换（② 带 Idempotency-Key，重复提交只生效一次）===')
const mall = await call('GET', '/mall/products?page=1&size=50', { token })
const items = mall.data?.items ?? []
const pick = items
  .filter((p) => p.status === 'ON' && p.stock > 0 && p.points <= balance)
  .sort((a, b) => a.points - b.points)[0]
check('商城里挑到积分够且有余量的商品', !!pick, pick ? `${pick.name} ${pick.points} 分 库存${pick.stock}` : '无可用商品')
if (!pick) process.exit(1)

const reqKey = `flow-redeem-${stamp}`
const order1 = await call('POST', '/mall/orders', {
  token,
  headers: { 'Idempotency-Key': reqKey },
  body: { productId: pick.productId, quantity: 1 },
})
check('兑换成功', order1.code === 0, `orderId=${order1.data?.orderId}`)
const order2 = await call('POST', '/mall/orders', {
  token,
  headers: { 'Idempotency-Key': reqKey },
  body: { productId: pick.productId, quantity: 1 },
})
check('同键重放返回同一订单（不新建、不二次扣分）', order2.data?.orderId === order1.data?.orderId, `${order1.data?.orderId} / ${order2.data?.orderId}`)

const acc2 = await call('GET', '/points/account', { token })
check('余额只扣了一次', acc2.data?.balance === balance - pick.points, `${balance} → ${acc2.data?.balance}（应只扣 ${pick.points}）`)

const orderKeyConflict = await call('POST', '/mall/orders', {
  token,
  headers: { 'Idempotency-Key': reqKey },
  body: { productId: pick.productId, quantity: 2 },
})
check('同键换内容被拒（40904）', orderKeyConflict.code === 40904, `code=${orderKeyConflict.code}`)

const orders = await call('GET', '/orders?page=1&size=10', { token })
check('订单列表能看到这一单', (orders.data?.items ?? []).some((o) => o.orderId === order1.data?.orderId), `total=${orders.data?.total}`)

// 3. 管理员履约 → 再履约 409
console.log('\n=== C. 管理员履约（③ 再次 fulfill 期望 409/40903）===')
const admin = await call('POST', '/auth/login', { body: { account: 'admin', password: '123456' } })
const adminToken = admin.data?.token
check('管理员登录成功', !!adminToken, `role=${admin.data?.user?.role}`)

const adminOrders = await call('GET', '/admin/orders?page=1&size=50', { token: adminToken })
check('管理端能看到这一单', (adminOrders.data?.items ?? []).some((o) => o.orderId === order1.data?.orderId), `total=${adminOrders.data?.total}`)

const f1 = await call('POST', `/admin/orders/${order1.data.orderId}/fulfill`, { token: adminToken })
check('第一次履约成功', f1.code === 0 && f1.data?.status === 'FULFILLED', `status=${f1.data?.status}`)
const f2 = await call('POST', `/admin/orders/${order1.data.orderId}/fulfill`, { token: adminToken })
check('第二次履约被拒（409 / 40903）', f2.code === 40903 && f2.status === 409, `status=${f2.status} code=${f2.code}`)

// 4. 对账
console.log('\n=== D. 积分对账（④ 期望 200 且差异为空）===')
const rec = await call('GET', '/admin/reconciliation', { token: adminToken })
const diffs = Array.isArray(rec.data) ? rec.data : (rec.data?.items ?? [])
check('对账接口返回 200', rec.status === 200, `status=${rec.status}`)
check('当前没有差异项（排除 401 假绿）', rec.status === 200 && diffs.length === 0, `status=${rec.status} items=${diffs.length}`)

// 5. 零积分行程
console.log('\n=== E. 零积分行程（⑤ 行程保存、不写流水、不增 last_seq）===')
const flowsBefore = await call('GET', '/points/flows?page=1&size=50', { token })
const accBefore = await call('GET', '/points/account', { token })
const zero = await call('POST', '/trips', {
  token,
  headers: { 'Idempotency-Key': `flow-zero-${stamp}` },
  body: {
    clientTripId: `flow-zero-${stamp}`,
    mode: 'WALK',
    distanceKm: 0.1,
    startPlace: '宿舍',
    endPlace: '食堂',
    startTime: new Date(Date.now() - 1800_000).toISOString(),
    endTime: new Date(Date.now() - 600_000).toISOString(),
  },
})
check('零积分行程保存成功', zero.code === 0, `reduction=${zero.data?.reductionKg} points=${zero.data?.awardedPoints}`)
check('减排量约为 0.02（步行因子 0）', Math.abs((zero.data?.reductionKg ?? 0) - 0.02) < 0.005, `实际 ${zero.data?.reductionKg}`)
check('本次积分为 0', (zero.data?.awardedPoints ?? -1) === 0, `实际 ${zero.data?.awardedPoints}`)

const flowsAfter = await call('GET', '/points/flows?page=1&size=50', { token })
const accAfter = await call('GET', '/points/account', { token })
check('没有新增流水（0 分不写账）', (flowsAfter.data?.total ?? 0) === (flowsBefore.data?.total ?? 0), `${flowsBefore.data?.total} → ${flowsAfter.data?.total}`)
check('账户余额未变', accAfter.data?.balance === accBefore.data?.balance, `${accBefore.data?.balance} → ${accAfter.data?.balance}`)

const rec2 = await call('GET', '/admin/reconciliation', { token: adminToken })
const diffs2 = Array.isArray(rec2.data) ? rec2.data : (rec2.data?.items ?? [])
check('零积分行程后对账仍然无差异（last_seq 没被推进）', rec2.status === 200 && diffs2.length === 0, `status=${rec2.status} items=${diffs2.length}`)

const failed = rows.filter((r) => !r.ok)
console.log(`\n结果：${rows.length - failed.length}/${rows.length} 通过`)
if (failed.length) {
  console.log('失败项：' + failed.map((f) => f.name).join('、'))
  process.exit(1)
}
console.log(`\n本次使用的账号：${phone} / ${password}（订单 ${order1.data?.orderId}）`)
