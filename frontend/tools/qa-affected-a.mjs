// 复核受影响的既有 QA 用例（一）：地铁因子 0.03 → 17 分；兑换数量小数被拒
// 用法：node tools/qa-affected-a.mjs <base> <outFile>
import { appendFileSync, writeFileSync } from 'node:fs'

const BASE = (process.argv[2] || 'http://127.0.0.1:8082/api').replace(/\/$/, '')
const OUT = process.argv[3] || 'docs/evidence/p10-rule-reason/qa-affected.txt'

const lines = []
const log = (s) => {
  console.log(s)
  lines.push(s)
}
let failures = 0
const check = (name, ok, detail) => {
  if (!ok) failures += 1
  log(`${ok ? '✓' : '✗'} ${name}${detail ? '  → ' + detail : ''}`)
}
const call = async (method, path, body, token, extraHeaders = {}) => {
  const headers = { 'Content-Type': 'application/json', ...extraHeaders }
  if (token) headers.Authorization = `Bearer ${token}`
  const r = await fetch(BASE + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  })
  const text = await r.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    /* ignore */
  }
  return { status: r.status, json, text }
}
const isoSec = (d) => {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

log(`后端地址：${BASE}`)
log(`执行时间：${new Date().toISOString()}`)
log('=== A. 地铁因子 0.03 的边界积分（原 QA 用 Decimal 断言）===')

const adm = (await call('POST', '/auth/login', { account: 'admin', password: '123456' })).json?.data?.token
check('管理员登录', !!adm)

// 地铁新规则：base 0.2, modeFactor 0.03, ratio 10 → 10km 减排 1.7 → 17 分
const soon = isoSec(new Date(Date.now() + 2000))
const rule = await call(
  'POST',
  '/admin/rules',
  { mode: 'SUBWAY', baseFactor: 0.2, modeFactor: 0.03, pointsRatio: 10, effectiveFrom: soon, reason: 'QA 边界：地铁因子 0.03' },
  adm,
)
check('新增地铁规则（0.2/0.03/10，2 秒后生效）', rule.status === 200 && rule.json?.code === 0, `ruleId=${rule.json?.data?.ruleId}`)
await sleep(3200)

const userToken = (await call('POST', '/auth/login', { account: '13800138000', password: '123456' })).json?.data?.token
check('普通用户登录', !!userToken)

const trip = await call(
  'POST',
  '/trips',
  {
    clientTripId: 'QA-AFF-METRO-' + Date.now(),
    mode: 'SUBWAY',
    distanceKm: 10,
    startPlace: '营口道站',
    endPlace: '天津站',
    startTime: isoSec(new Date(Date.now() - 40 * 60 * 1000)),
    endTime: isoSec(new Date(Date.now() - 20 * 60 * 1000)),
  },
  userToken,
  { 'Idempotency-Key': 'qa-aff-metro-' + Date.now() },
)
const t = trip.json?.data || {}
check('地铁 10km 减排 1.7kg', trip.status === 201 || trip.status === 200, `HTTP${trip.status}`)
check('地铁 10km 计 17 分（0.03 因子）', Number(t.awardedPoints) === 17, `reduction=${t.reductionKg} points=${t.awardedPoints}`)
check('快照记录 0.03 与 ratio 10', Number(t.modeFactor) === 0.03 && Number(t.pointsRatio) === 10, `modeFactor=${t.modeFactor} ratio=${t.pointsRatio} ver=${t.ruleVersion}`)

log('')
log('=== B. 兑换数量小数应被拒绝且不新增订单（qa-tc23_quantity_decimal）===')
const products = await call('GET', '/mall/products?page=1&size=50', null, userToken)
const goods = (products.json?.data?.items || []).filter((p) => p.status === 'ON' && Number(p.stock) > 0)
const cheapest = goods.sort((a, b) => Number(a.points) - Number(b.points))[0]
check('取到可兑换商品', !!cheapest, `${cheapest?.productId} ${cheapest?.points} 分`)

const ordersBefore = await call('GET', '/orders?page=1&size=50', null, userToken)
const countBefore = Number(ordersBefore.json?.data?.total ?? -1)

const badQty = await call(
  'POST',
  '/mall/orders',
  { requestId: 'qa-qty-' + Date.now(), productId: cheapest.productId, quantity: 1.5 },
  userToken,
  { 'Idempotency-Key': 'qa-qty-' + Date.now() },
)
check(
  '数量 1.5 被拒绝（4xx，非成功）',
  badQty.status >= 400 && badQty.status < 500,
  `HTTP${badQty.status} code=${badQty.json?.code} msg=${badQty.json?.message}`,
)

const ordersAfter = await call('GET', '/orders?page=1&size=50', null, userToken)
const countAfter = Number(ordersAfter.json?.data?.total ?? -1)
check('失败请求没有新增订单', countBefore === countAfter, `before=${countBefore} after=${countAfter}`)

// 记录当前余额，供对账脚本比对
const acct = await call('GET', '/points/account', null, userToken)
const balance = Number(acct.json?.data?.balance)
writeFileSync(OUT, lines.join('\n') + '\n', 'utf8')
appendFileSync(OUT, `BALANCE_BEFORE=${balance}\n`, 'utf8')
console.log(`\nBALANCE_BEFORE=${balance}`)
console.log(failures === 0 ? '结果 A/B：全部通过' : `结果 A/B：${failures} 项失败`)
process.exit(failures === 0 ? 0 : 1)
