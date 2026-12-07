// 守护验证：库里已经有"旧的待发放订单"时，如果本次兑换的订单号解析不出来，
// 取证脚本必须立刻停手——不允许退回"整页正文取第一个订单号"，更不允许继续点发放。
// 判据：子进程退出码 = 1、guard.json 记录 missing-order-id、旧订单状态仍是 CREATED。
//
// 用法：node tools/verify-guard.mjs <cdpPort> <appUrl>
import { readFileSync, existsSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const [portArg, appArg] = process.argv.slice(2)
const PORT = Number(portArg || 9451)
const APP = appArg || 'http://127.0.0.1:5199'
const API = APP + '/api'
const OUT = 'docs/evidence/acceptance-20261205/guard'

const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok })
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? '  → ' + detail : ''}`)
}

const call = async (method, path, { token, body, headers, tries = 3 } = {}) => {
  const h = { 'Content-Type': 'application/json', ...(headers || {}) }
  if (token) h.Authorization = `Bearer ${token}`
  let lastErr = null
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(API + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) })
      let json = null
      try {
        json = await r.json()
      } catch {}
      return { status: r.status, json }
    } catch (e) {
      lastErr = e
      await new Promise((r2) => setTimeout(r2, 600 * (i + 1)))
    }
  }
  return { status: 0, json: null, error: String(lastErr) }
}

const iso = (minutesAgo) => new Date(Date.now() - minutesAgo * 60000).toISOString().slice(0, 19)

// 1) 先造一张"旧的待发放订单"（模拟库里已有历史单）
const login = await call('POST', '/auth/login', { body: { account: '13800138000', password: '123456' } })
const token = login.json?.data?.token
check('演示用户登录（造旧单前置）', login.status === 200 && !!token, `status=${login.status} code=${login.json?.code}`)

const before = await call('GET', '/points/account', { token })
const bal0 = Number(before.json?.data?.balance ?? NaN)

for (let i = 0; i < 3; i++) {
  const key = `guard-topup-${Date.now()}-${i}`
  const dayAgo = 1440 * (i + 1)
  await call('POST', '/trips', {
    token,
    headers: { 'Idempotency-Key': key },
    body: { clientTripId: key, mode: 'BUS', distanceKm: 20, startPlace: '津南校区', endPlace: '八里台校区', startTime: iso(dayAgo + 30), endTime: iso(dayAgo) },
  })
}
const products = await call('GET', '/mall/products?size=50', { token })
const cheapest = (products.json?.data?.items ?? [])
  .filter((p) => p.status === 'ON' && p.stock > 0)
  .sort((a, b) => a.points - b.points)[0]

const oldKey = `guard-old-${Date.now()}`
const oldOrder = await call('POST', '/mall/orders', {
  token,
  headers: { 'Idempotency-Key': oldKey },
  body: { requestId: oldKey, productId: cheapest.productId, quantity: 1 },
})
const oldOrderId = oldOrder.json?.data?.orderId
check('已造出一张旧的待发放订单', oldOrder.status === 200 && !!oldOrderId && oldOrder.json?.data?.status === 'CREATED', `${oldOrderId} status=${oldOrder.json?.data?.status}`)

// 2) 用 FORCE_NO_TOAST=1 跑取证脚本：模拟"本次兑换的订单号解析不出来"
if (existsSync(`${OUT}/guard.json`)) rmSync(`${OUT}/guard.json`)
const run = spawnSync(process.execPath, ['tools/capture-acceptance.mjs', String(PORT), APP, OUT], {
  encoding: 'utf8',
  env: { ...process.env, FORCE_NO_TOAST: '1' },
})
const tail = String(run.stdout || '').split('\n').filter((l) => l.trim()).slice(-6).join(' | ')
check('订单号不可解析时脚本以非零码退出', run.status === 1, `exit=${run.status} ${tail.slice(0, 160)}`)

const guard = existsSync(`${OUT}/guard.json`) ? JSON.parse(readFileSync(`${OUT}/guard.json`, 'utf8')) : null
check('退出原因记为"缺少本次订单号"', guard?.guard === 'missing-order-id' && guard?.aborted === true, JSON.stringify(guard?.guard))
check('没有点过发放（守卫在兑换后就停手）', !/已发放|确认发放/.test(String(run.stdout || '')), /已发放/.test(String(run.stdout || '')) ? '出现发放动作' : '未出现')

// 3) 旧订单必须保持不变
const afterOld = await call('GET', `/orders/${oldOrderId}`, { token })
check('旧订单仍是待发放（未被误发放）', afterOld.json?.data?.status === 'CREATED', `status=${afterOld.json?.data?.status}`)

const adminLogin = await call('POST', '/auth/login', { body: { account: 'admin', password: '123456' } })
const adminToken = adminLogin.json?.data?.token
const adminOrders = await call('GET', '/admin/orders?page=1&size=50', { token: adminToken })
const row = (adminOrders.json?.data?.items ?? []).find((o) => o.orderId === oldOrderId)
check('管理端列表里这张旧单仍是「待发放」', row?.status === 'CREATED', `found=${!!row} status=${row?.status}`)

const failed = results.filter((r) => !r.ok).length
console.log(`结果：${results.length - failed}/${results.length} 通过`)
process.exit(failed ? 1 : 0)
