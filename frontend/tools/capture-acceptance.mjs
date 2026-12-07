// 通过 CDP 在真实后端（本机隔离 Spring Boot + MySQL）上点击页面，
// 产出 #13 最后一项验收缺的三组证据：商城兑换确认 / 管理员确认发放 / 失败态重试。
// 用法：node tools/capture-acceptance.mjs <cdpPort> <appUrl> <outDir>
import { writeFileSync, mkdirSync } from 'node:fs'

const [portArg, appUrl, outDir] = process.argv.slice(2)
const port = Number(portArg || 9451)
const APP = appUrl || 'http://127.0.0.1:5199'
const OUT = outDir || 'docs/evidence/acceptance-20261205'
mkdirSync(OUT, { recursive: true })

const list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(8000) })).json()
const page = list.find((t) => t.type === 'page')
if (!page) throw new Error('no page target')
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r, j) => {
  ws.onopen = r
  ws.onerror = j
})
let id = 0
const pending = new Map()
const runtimeErrors = []
ws.onmessage = (e) => {
  const msg = JSON.parse(e.data)
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id)
    pending.delete(msg.id)
    if (msg.error) reject(new Error(JSON.stringify(msg.error)))
    else resolve(msg.result)
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    runtimeErrors.push(msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text)
  }
}
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const mid = ++id
    pending.set(mid, { resolve, reject })
    ws.send(JSON.stringify({ id: mid, method, params }))
  })

await send('Page.enable')
await send('Runtime.enable')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const evaluate = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) {
    const d = r.exceptionDetails
    throw new Error('EVAL_ERR: ' + (d.exception?.description || d.text))
  }
  return r.result?.value
}

// 页面内小工具：按文本点、按选择器点、读文本
const HELPERS = `
window.__t = {
  txt: (sel) => (document.querySelector(sel)?.innerText || '').trim(),
  all: (sel) => Array.from(document.querySelectorAll(sel)),
  click: (label, scope) => {
    const root = scope ? document.querySelector(scope) : document
    if (!root) return 'NO_SCOPE:' + scope
    const el = Array.from(root.querySelectorAll('button, a, .btn')).find((n) => (n.innerText || '').trim().includes(label))
    if (!el) return 'NOT_FOUND:' + label
    el.click(); return 'ok'
  },
  fill: (sel, v) => {
    const el = document.querySelector(sel)
    if (!el) return 'NOT_FOUND:' + sel
    const setter = Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value').set
    setter.call(el, v)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    return 'ok'
  },
  scrollBottom: () => { window.scrollTo(0, document.body.scrollHeight); return 'ok' },
}
'ready'
`

const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })
  writeFileSync(`${OUT}/${name}`, Buffer.from(r.data, 'base64'))
  console.log('  📸', name)
}

const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok })
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? '  → ' + detail : ''}`)
}

/** hash 路由：#/app/mall 这种形式，带不带前导 / 都归一成 #/xxx */
const goto = async (hash, wait = 1200) => {
  const target = '#' + String(hash).replace(/^#?\/?/, '/')
  await evaluate(`location.hash = ${JSON.stringify(target)}; 'ok'`)
  await sleep(wait)
  await evaluate(HELPERS)
  return evaluate('location.hash')
}

const clearSession = async () => {
  await evaluate(`(async () => { localStorage.clear(); sessionStorage.clear(); return 'ok' })()`)
  await evaluate(`location.hash = '#/login'; location.reload(); 'ok'`)
  await sleep(1800)
  await evaluate(HELPERS)
}

const login = async (account, password) => {
  await clearSession()
  const okAcc = await evaluate(`__t.fill('#account', ${JSON.stringify(account)})`)
  const okPw = await evaluate(`__t.fill('#password', ${JSON.stringify(password)})`)
  if (okAcc !== 'ok' || okPw !== 'ok') return `fill-failed ${okAcc}/${okPw}`
  const clicked = await evaluate(`__t.click('登录')`)
  await sleep(2200)
  return clicked === 'ok' ? (await evaluate('location.hash')) : clicked
}

console.log('=== A. 商城兑换确认（真实后端）===')
await goto('#/login')
const hashAfterUser = await login('13800138000', '123456')
check('普通用户登录进入首页', String(hashAfterUser).startsWith('#/app'), String(hashAfterUser))

// 演示账号只有 43 分，最便宜礼品 60 分；先真实上报 3 次 20km 公交（每次 +30 分）攒到可兑换两件
const seededTrips = await evaluate(`(async () => {
  const iso = (min) => new Date(Date.now() - min * 60000).toISOString().slice(0, 19)
  const out = []
  // 3 次 20km 公交分在 3 个不同日期、各 30 分钟（40km/h）：
  // 同一天同一段路会被「同路线同时段重复」和「速度合理性」拦下。
  for (let i = 0; i < 3; i++) {
    const key = 'acc-' + Date.now() + '-' + i
    const dayAgo = 1440 * (i + 1)
    const r = await window.__carbonDebug.call({
      url: '/trips',
      method: 'POST',
      headers: { 'Idempotency-Key': key },
      body: { clientTripId: key, mode: 'BUS', distanceKm: 20, startPlace: '津南校区', endPlace: '八里台校区',
              startTime: iso(dayAgo + 30), endTime: iso(dayAgo) },
    })
    out.push(r?.awardedPoints ?? null)
  }
  const acc = await window.__carbonDebug.call({ url: '/points/account' })
  return { awarded: out, balance: acc?.balance ?? null }
})()`)
check('上报后积分足够兑换', seededTrips.awarded.every((x) => x === 30) && seededTrips.balance >= 120, `每次=${seededTrips.awarded.join(',')} 余额=${seededTrips.balance}`)

await goto('#/app/mall', 1800)
const goods = await evaluate(`(() => {
  const cards = __t.all('.goods')
  return { count: cards.length, names: cards.slice(0, 4).map(c => c.innerText.split('\\n')[0]) }
})()`)
check('商城展示真实商品', goods.count >= 6, `count=${goods.count} 首件=${goods.names[0] || '-'}`)
await shot('01-mall-real.png')

// 选最便宜的可兑换商品（价格 ≤ 余额的一半，保证能加到 2 件）
const opened = await evaluate(`(() => {
  const cards = __t.all('.goods').filter(c => !c.classList.contains('disabled') && !/售罄/.test(c.innerText))
  const price = (c) => Number((c.innerText.match(/(\\d[\\d,]*)\\s*分/) || [])[1]?.replace(/,/g, '') || 0)
  const card = cards.sort((a, b) => price(a) - price(b))[0]
  if (!card) return 'NO_CARD'
  const p = price(card)
  card.click()
  return 'ok:' + p
})()`)
await sleep(1600)
check('打开商品详情', String(opened).startsWith('ok') && String(await evaluate('location.hash')).startsWith('#/app/mall/'), `${opened} ${await evaluate('location.hash')}`)

// 数量 +1 到 2（验证步进器与总积分联动；步进器用的是全角 ＋）
const plus = await evaluate(`(() => {
  const btn = Array.from(document.querySelectorAll('.stepper button')).pop()
  if (!btn) return 'NO_BUTTON'
  if (btn.disabled) return 'DISABLED'
  btn.click(); return 'ok'
})()`)
await sleep(500)
const stepperState = await evaluate(`(() => {
  const qty = document.querySelector('.stepper input')?.value ?? ''
  const grid = document.querySelector('.factor-grid')?.innerText || ''
  return { qty, has120: /120\\s*分/.test(grid), grid: grid.replace(/\\s+/g, ' ') }
})()`)
check(
  '数量步进器可用且总积分联动',
  plus === 'ok' && stepperState.qty === '2' && stepperState.has120,
  `click=${plus} 数量=${stepperState.qty} 面板=${stepperState.grid.slice(0, 60)}`,
)
await shot('02-product-real.png')

// 打开兑换确认弹窗
const openModal = await evaluate(`__t.click('立即兑换')`)
await sleep(700)
const modalText = await evaluate(`__t.txt('.modal.on')`)
check('兑换确认弹窗出现', modalText.includes('确认兑换') && modalText.includes('兑换后余额'), modalText.split('\\n').slice(0, 4).join(' / '))
await shot('03-redeem-confirm-real.png')

const confirm = await evaluate(`__t.click('确认兑换', '.modal.on')`)
await sleep(2500)
// 只认"本次兑换"的 toast；绝不用整页正文兜底——正文里可能残留历史订单号。
// FORCE_NO_TOAST=1 是给"订单号不可解析时是否停手"这条守护做故障注入用的。
const toastText = process.env.FORCE_NO_TOAST === '1' ? '' : await evaluate(`__t.txt('.toast')`)
const orderId = /(RO\d{12,})/.exec(toastText)?.[1] ?? ''
check('确认后兑换成功并给出订单号', /兑换成功/.test(toastText) && /^RO\d{12,}$/.test(orderId), `${toastText} | orderId=${orderId || '(空)'}`)
await shot('04-redeem-success-real.png')
if (!/^RO\d{12,}$/.test(orderId)) {
  // 没有本次订单号就无法保证"操作的是同一单"：直接停手，不做任何后续写操作。
  console.log('  ⛔ 未能从本次兑换结果解析订单号，停止后续取证（不点发放、不改任何订单）')
  writeFileSync(`${OUT}/guard.json`, JSON.stringify({ guard: 'missing-order-id', toastText, aborted: true }, null, 2))
  const failedEarly = results.filter((r) => !r.ok).length
  console.log(`结果：${results.length - failedEarly}/${results.length} 通过（已中止）`)
  ws.close()
  process.exit(1)
}

// 我的订单里能看到"这一笔"（按订单号精确匹配，不拿第一行凑数）
await goto('#/app/orders', 1800)
const userRow = await evaluate(`(() => {
  const row = __t.all('tbody tr').find(r => r.innerText.includes(${JSON.stringify(orderId)}))
  return row ? row.innerText.replace(/\\s+/g, ' ') : 'NOT_FOUND'
})()`)
check(
  '我的订单能按订单号找到这一笔（数量 2 / 120 分 / 待发放）',
  userRow !== 'NOT_FOUND' && /\b2\b/.test(userRow) && /120/.test(userRow) && /待发放/.test(userRow),
  userRow.slice(0, 100),
)
await shot('05-user-orders-real.png')

console.log('=== B. 管理员「确认发放」点击（真实后端）===')
const hashAdmin = await login('admin', '123456')
check('管理员登录进入管理端', String(hashAdmin).startsWith('#/admin'), String(hashAdmin))
await goto('#/admin/orders', 1800)
const adminRows = await evaluate(`__t.all('tbody tr').length`)
check('订单管理列表有数据', adminRows >= 1, `rows=${adminRows}`)
await shot('06-admin-orders-real.png')

// 只点"本次生成的这一单"，并核对抽屉里的订单号/数量/单价快照/合计
const openedDrawer = await evaluate(`(() => {
  const row = __t.all('tbody tr').find(r => r.innerText.includes(${JSON.stringify(orderId)}))
  if (!row) return 'NOT_FOUND'
  row.click()
  return 'ok'
})()`)
await sleep(600)
// 抽屉内容是异步取的：等到出现订单号再断言，避免截到空壳
let drawerText = ''
for (let i = 0; i < 16; i++) {
  await sleep(400)
  drawerText = await evaluate(`__t.txt('.drawer.on')`)
  if (drawerText.includes(orderId) && drawerText.length > 30) break
}
const drawerFlat = drawerText.replace(/\\s+/g, ' ')
const drawerOk =
  openedDrawer === 'ok' &&
  drawerText.includes(orderId) &&
  /数量\s*2/.test(drawerFlat) &&
  /单价快照\s*60\s*分/.test(drawerFlat) &&
  /合计积分\s*120\s*分/.test(drawerFlat)
check('抽屉打开的是同一张订单，且数量/单价快照/合计一致', drawerOk, drawerFlat.slice(0, 160))
await shot('07-admin-order-drawer-real.png')
if (!drawerOk) {
  // 抽屉不是本次这一单（或关键字段不符）就绝不点发放，避免发错单仍被判通过。
  console.log('  ⛔ 抽屉身份/关键字段校验未通过，停止后续取证（不点发放）')
  writeFileSync(`${OUT}/guard.json`, JSON.stringify({ guard: 'drawer-mismatch', orderId, openedDrawer, drawerText }, null, 2))
  const failedEarly = results.filter((r) => !r.ok).length
  console.log(`结果：${results.length - failedEarly}/${results.length} 通过（已中止）`)
  ws.close()
  process.exit(1)
}

const clickFulfill = await evaluate(`__t.click('确认发放', '.drawer.on')`)
await sleep(700)
const confirmText = await evaluate(`__t.txt('.modal.on')`)
check('二次确认弹窗出现', clickFulfill === 'ok' && /发放/.test(confirmText), confirmText.split('\\n').slice(0, 3).join(' / '))
await shot('08-admin-fulfill-confirm-real.png')

const doFulfill = await evaluate(`__t.click('确认发放', '.modal.on')`)
await sleep(2200)
const afterToast = await evaluate(`__t.txt('.toast')`)
let afterDrawer = ''
for (let i = 0; i < 10; i++) {
  afterDrawer = await evaluate(`__t.txt('.drawer.on')`)
  if (/已完成/.test(afterDrawer)) break
  await sleep(400)
}
const afterFlat = afterDrawer.replace(/\\s+/g, ' ')
check(
  '点击发放后同一张订单状态变为已完成（订单号/数量/合计未变）',
  /已发放/.test(afterToast) &&
    afterDrawer.includes(orderId) &&
    /已完成/.test(afterFlat) &&
    /数量\s*2/.test(afterFlat) &&
    /合计积分\s*120\s*分/.test(afterFlat),
  `${afterToast} | 已完成=${/已完成/.test(afterFlat)} 订单号一致=${afterDrawer.includes(orderId)}`,
)
await shot('09-admin-fulfilled-real.png')

console.log('=== 结果 ===')
for (const r of results) if (!r.ok) console.log('FAILED:', r.name)
const failed = results.filter((r) => !r.ok).length
console.log(`结果：${results.length - failed}/${results.length} 通过`)
if (runtimeErrors.length) console.log('页面异常:', runtimeErrors.slice(0, 3))
writeFileSync(`${OUT}/summary.json`, JSON.stringify({ orderId, results, runtimeErrors }, null, 2))
ws.close()
process.exit(failed ? 1 : 0)
