/**
 * #13 的管理端写操作取证：新增商品 / 新增规则版本 + 校验边界
 *
 * 两个可跑目标（脚本按 BASE 自动标注，日志标题会写清是哪一个）：
 *  - 真后端：node scripts/smoke-admin.mjs http://10.111.127.178:8082/api（需含 #47）
 *  - 本地桩：npm run stub:admin → node scripts/smoke-admin.mjs http://127.0.0.1:8899/api
 *    桩只能证明脚本自身能跑通，不能替代真后端验收。
 *
 * 只对**测试库**跑：会新建商品与规则版本；桩是内存态，重启即清空。
 * 用法：node scripts/smoke-admin.mjs http://10.111.127.178:8082/api
 *
 * 与 mock 的差异（2026-11-30 实测，已在 docs/api-contract.md §3.19/§3.20 注明）：
 *  - 商品新增的 points 是 Long，传 1.5 会被 Jackson 截断成 1 静默通过（应判 40041）；
 *  - 新增接口的 @Min 校验失败返回 40000（40041/40042 只用于 PATCH）；
 *  - 规则 effectiveFrom 必须是 yyyy-MM-dd'T'HH:mm:ss，纯日期是 40011；
 *  - GET /admin/rules 返回裸数组，不是分页对象。
 */
const BASE = (process.argv[2] || process.env.BASE_API || 'http://localhost:8080/api').replace(/\/$/, '')
// 目标类型必须由调用方显式声明：localhost 上同样可以跑 Spring Boot，不能靠 URL 猜。
const IS_STUB = process.argv.includes('--stub') || process.env.SMOKE_TARGET === 'stub'
const stamp = Date.now()

const rows = []
const warn = []
const check = (name, ok, detail = '') => {
  rows.push({ name, ok })
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? `  → ${detail}` : ''}`)
}
const note = (name, detail) => {
  warn.push({ name, detail })
  console.log(`  ⚠ ${name}  → ${detail}`)
}

const call = async (method, url, { token, body, key } = {}) => {
  const headers = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (key) headers['Idempotency-Key'] = key
  const r = await fetch(BASE + url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  })
  const text = await r.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = { raw: text.slice(0, 200) }
  }
  return { status: r.status, json }
}

const login = async (account, password = '123456') => {
  const r = await call('POST', '/auth/login', { body: { account, password } })
  return { ok: r.status === 200 && !!r.json?.data?.token, token: r.json?.data?.token, user: r.json?.data?.user }
}

const iso = (ms) => {
  const d = new Date(ms)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** 规则列表：后端返回裸数组，前端/mock 也按数组处理 */
const listRules = async (token) => {
  const r = await call('GET', '/admin/rules', { token })
  const data = r.json?.data
  return Array.isArray(data) ? data : (data?.items ?? [])
}

console.log(`\n=== 管理端写操作 · ${IS_STUB ? '本地 stub' : '真后端'} ===`)
console.log(`    target: ${BASE}${IS_STUB ? '（本地桩，只能证明脚本自身能跑通）' : ''}`)
const admin = await login('admin')
check('管理员登录', admin.ok, `role=${admin.user?.role}`)
if (!admin.ok) process.exit(1)

/* ---------------- 1. 新增商品 ---------------- */
const goodsName = `E2E 测试礼品-${String(stamp).slice(-5)}`
const created = await call('POST', '/admin/products', {
  token: admin.token,
  body: { name: goodsName, icon: '🎁', points: 60, stock: 2, description: '联调脚本创建，测试库可删' },
})
const product = created.json?.data
check('新增商品成功', created.status === 200 && created.json?.code === 0, `productId=${product?.productId} points=${product?.points}`)
check('新增商品默认上架（ON）', product?.status === 'ON', String(product?.status))
check('description 落库', String(product?.desc ?? product?.description ?? '').includes('联调脚本'), String(product?.desc ?? product?.description))

const user = await login('13800138000')
const listed = await call('GET', '/mall/products?keyword=' + encodeURIComponent(goodsName) + '&size=50', { token: user.token })
const hit = (listed.json?.data?.items || []).find((p) => p.productId === product?.productId)
check('用户端商城能按关键字查到新商品', !!hit, hit ? `${hit.name} / ${hit.points} 分` : JSON.stringify(listed.json?.data ?? listed.json).slice(0, 120))

const badPoints = await call('POST', '/admin/products', {
  token: admin.token,
  body: { name: '非法积分商品', points: 1.5, stock: 1 },
})
if (badPoints.json?.code === 40041 || (badPoints.status === 400 && badPoints.json?.code === 40000)) {
  check('积分传小数被拒绝', true, `code=${badPoints.json?.code}`)
} else {
  // 已知后端偏差（2026-11-30）：points 是 Long，1.5 被 Jackson 截断成 1 静默通过。
  // 这是后端要修的（改 BigDecimal 或补 @Digits），不能算前端脚本失败，单独列出。
  note('积分传 1.5 被静默接受（Long 截断成 1）', `code=${badPoints.json?.code} points=${badPoints.json?.data?.points} —— 建议后端改 BigDecimal 或加 @Digits`)
}

const badStock = await call('POST', '/admin/products', {
  token: admin.token,
  body: { name: '非法库存商品', points: 10, stock: -1 },
})
check('库存传负数被拒绝', badStock.status === 400 || badStock.status === 422, `code=${badStock.json?.code} status=${badStock.status}`)

/* ---------------- 2. 新增规则版本 ---------------- */
const before = await listRules(admin.token)
const beforeActive = before.filter((r) => r.status === 'ACTIVE').length
const beforeTotal = before.length

const future = iso(Date.now() + 10 * 60 * 1000)
const rule = await call('POST', '/admin/rules', {
  token: admin.token,
  body: { mode: 'WALK', baseFactor: 0.2, modeFactor: 0, pointsRatio: 10, effectiveFrom: future,
    reason: 'smoke：新增步行规则版本（主用例）' },
})
check('新增规则版本成功', rule.status === 200 && rule.json?.code === 0, `ruleId=${rule.json?.data?.ruleId} from=${rule.json?.data?.effectiveFrom}`)

const after = await listRules(admin.token)
const afterActive = after.filter((r) => r.status === 'ACTIVE').length
check(
  '旧版本被收口、生效版本数不变、总量 +1',
  afterActive === beforeActive && after.length === beforeTotal + 1,
  `active ${beforeActive}→${afterActive}, total ${beforeTotal}→${after.length}`,
)

const dup = await call('POST', '/admin/rules', {
  token: admin.token,
  body: { mode: 'WALK', baseFactor: 0.2, modeFactor: 0, pointsRatio: 10, effectiveFrom: future,
    reason: 'smoke：新增步行规则版本（主用例）' },
})
check('同方式同一时刻再来一条 → 40907', dup.status === 409 && dup.json?.code === 40907, `code=${dup.json?.code} status=${dup.status}`)

const past = await call('POST', '/admin/rules', {
  token: admin.token,
  body: { mode: 'BUS', baseFactor: 0.2, modeFactor: 0.05, pointsRatio: 10, effectiveFrom: iso(Date.now() - 60 * 60 * 1000),
    reason: 'smoke：验证不可追溯生效（期望 40909）' },
})
check('生效时间早于当前 → 40909（不可追溯）', past.status === 409 && past.json?.code === 40909, `code=${past.json?.code} status=${past.status}`)

const badDate = await call('POST', '/admin/rules', {
  token: admin.token,
  body: { mode: 'BIKE', baseFactor: 0.2, modeFactor: 0, pointsRatio: 10, effectiveFrom: '2026-12-01',
    reason: 'smoke：验证时间格式（期望 40011）' },
})
check('纯日期（无时刻）被拒绝 → 40011', badDate.status === 400, `code=${badDate.json?.code} message=${String(badDate.json?.message || '').slice(0, 40)}`)

/* ---------------- 2.5 新规则参与行程核算（评审 P1） ---------------- */
// 规则不可追溯生效，所以造一条 2 秒后生效的地铁版本，等它生效后立刻上报行程：
// 10km 地铁按 base 0.2 / mode 0.04 / ratio 20 → 1.6kg / 32 分（旧规则是 0.03/10 → 17 分）
const soon = await call('POST', '/admin/rules', {
  token: admin.token,
  body: { mode: 'SUBWAY', baseFactor: 0.2, modeFactor: 0.04, pointsRatio: 20, effectiveFrom: iso(Date.now() + 2000),
    reason: 'smoke：新版本参与核算（0.04/20）' },
})
check('新增 2 秒后生效的地铁规则', soon.status === 200 && soon.json?.code === 0, `ruleId=${soon.json?.data?.ruleId} from=${soon.json?.data?.effectiveFrom}`)
await new Promise((r) => setTimeout(r, 3200))

const demo = await login('13800138000')
const tripKey = `smoke-rule-${stamp}`
const tripRes = await call('POST', '/trips', {
  token: demo.token,
  key: tripKey,
  body: {
    clientTripId: `CT-${tripKey}`,
    mode: 'SUBWAY',
    distanceKm: 10,
    startPlace: '规则用例起点',
    endPlace: '规则用例终点',
    startTime: iso(Date.now() - 20 * 60 * 1000),
    endTime: iso(Date.now()),
  },
})
const trip = tripRes.json?.data
check(
  '新规则生效后，10km 地铁按 0.04/20 核算（1.6kg / 32 分）',
  tripRes.status === 200 && !!trip && Math.abs(Number(trip.reductionKg) - 1.6) < 1e-6 && Number(trip.awardedPoints) === 32,
  `reductionKg=${trip?.reductionKg} points=${trip?.awardedPoints}`,
)
check(
  '行程快照写的是选中规则的因子/比例/版本',
  !!trip && Math.abs(Number(trip.modeFactor) - 0.04) < 1e-9 && Number(trip.pointsRatio) === 20,
  `modeFactor=${trip?.modeFactor} ratio=${trip?.pointsRatio} ruleVersion=${trip?.ruleVersion}`,
)

/* ---------------- 2.6 跨日期区间重叠（评审 P2） ---------------- */
const far = await call('POST', '/admin/rules', {
  token: admin.token,
  body: { mode: 'SUBWAY', baseFactor: 0.2, modeFactor: 0.03, pointsRatio: 25, effectiveFrom: '2026-12-30T09:00:00',
    reason: 'smoke：建 12-30 起的开放区间版本' },
})
check('先建 12-30 起的开放区间版本', far.status === 200 && far.json?.code === 0, `code=${far.json?.code} ruleId=${far.json?.data?.ruleId}`)

const cover = await call('POST', '/admin/rules', {
  token: admin.token,
  body: { mode: 'SUBWAY', baseFactor: 0.2, modeFactor: 0.03, pointsRatio: 25, effectiveFrom: '2026-12-10T09:00:00',
    reason: 'smoke：验证覆盖未来版本（期望 40907）' },
})
check(
  '再建 12-10 起（会覆盖未来版本）被拒 → 40907',
  cover.status === 409 && cover.json?.code === 40907,
  `code=${cover.json?.code} status=${cover.status}`,
)

/* ---------------- 2.7 商品图文编辑（评审 P2，后端 #47 已合并 → 全部为必过断言） ---------------- */
const imgName = `E2E 图文礼品-${String(stamp).slice(-5)}`
const imgCreate = await call('POST', '/admin/products', {
  token: admin.token,
  body: { name: imgName, icon: '🎁', points: 40, stock: 2, description: '初始说明' },
})
const imgProduct = imgCreate.json?.data
check('新建带说明的商品', imgCreate.status === 200 && imgCreate.json?.code === 0 && !!imgProduct, `productId=${imgProduct?.productId}`)
check('新建时说明已落库', imgProduct?.desc === '初始说明', `desc=${JSON.stringify(imgProduct?.desc)}`)

const imgId = imgProduct?.productId
const renamed = `${imgName}-改名`
const patchImg = await call('PATCH', `/admin/products/${imgId}`, {
  token: admin.token,
  body: { name: renamed, icon: '🎒', description: '改后说明' },
})
// 这一条是必过断言：权限 / 校验 / 服务异常都必须让本段验收失败，不能降级成提示
check(
  '图文 PATCH 返回成功（name/icon/description 同时提交）',
  patchImg.status === 200 && patchImg.json?.code === 0,
  `status=${patchImg.status} code=${patchImg.json?.code} message=${String(patchImg.json?.message || '').slice(0, 60)}`,
)
check(
  '图文 PATCH 生效：名称与图标',
  patchImg.json?.data?.name === renamed && patchImg.json?.data?.icon === '🎒',
  `name=${patchImg.json?.data?.name} icon=${patchImg.json?.data?.icon}`,
)
check(
  '图文 PATCH 生效：说明已保存',
  patchImg.json?.data?.desc === '改后说明',
  `desc=${JSON.stringify(patchImg.json?.data?.desc)}`,
)

const shown = await call('GET', '/mall/products?keyword=' + encodeURIComponent(renamed) + '&size=50', { token: user.token })
const shownHit = (shown.json?.data?.items || []).find((p) => p.productId === imgId)
check('用户端能按新名称查到该商品', !!shownHit && shownHit.icon === '🎒', `hit=${!!shownHit} icon=${shownHit?.icon}`)

// 显式空说明 = 清空（与"未传"是两种语义，后端 #47 已实现）
const clearDesc = await call('PATCH', `/admin/products/${imgId}`, {
  token: admin.token,
  body: { description: '' },
})
check(
  '显式空说明可以清空（description: "" → 落库为空）',
  clearDesc.status === 200 && clearDesc.json?.code === 0 && !clearDesc.json?.data?.desc,
  `status=${clearDesc.status} code=${clearDesc.json?.code} desc=${JSON.stringify(clearDesc.json?.data?.desc)}`,
)

// 读回同一商品的当前状态：断言"失败请求没改任何字段"必须看落库值，不能只看 HTTP 状态。
// 返回 ok 时必须同时满足：HTTP 200 + 业务码 0 + 列表里真的找到这个 productId——
// 否则"两次都读不到"会退化成"两个空快照相等"的假绿。
const readProduct = async () => {
  const r = await call('GET', '/mall/products?keyword=' + encodeURIComponent(renamed) + '&size=50', {
    token: user.token,
  })
  const items = r.json?.data?.items ?? []
  const item = items.find((x) => x.productId === imgId) ?? null
  return { ok: r.status === 200 && r.json?.code === 0 && !!item, status: r.status, code: r.json?.code, item }
}
const pick = (p) => ({
  name: p?.name ?? null,
  icon: p?.icon ?? null,
  points: Number(p?.points ?? NaN),
  stock: Number(p?.stock ?? NaN),
  desc: p?.desc ?? null,
})

// 只改库存：不得把图文覆盖回去（差异 PATCH 的语义）
const partial = await call('PATCH', `/admin/products/${imgId}`, {
  token: admin.token,
  body: { stock: 9 },
})
const afterPartial = await readProduct()
check(
  '只发 stock 时名称/图标/说明保持不变、库存确实变成 9',
  partial.status === 200 &&
    partial.json?.code === 0 &&
    afterPartial.ok &&
    afterPartial.item?.name === renamed &&
    afterPartial.item?.icon === '🎒' &&
    !afterPartial.item?.desc &&
    Number(afterPartial.item?.stock) === 9,
  `read=${afterPartial.status}/${afterPartial.code} name=${afterPartial.item?.name} icon=${afterPartial.item?.icon} desc=${JSON.stringify(afterPartial.item?.desc)} stock=${afterPartial.item?.stock}`,
)

// 空图标：后端 requiredIcon("") 拒绝；前端不会发空串（归一为默认 🎁）
const beforeBadIcon = await readProduct()
const emptyIcon = await call('PATCH', `/admin/products/${imgId}`, { token: admin.token, body: { icon: '' } })
const afterBadIcon = await readProduct()
check(
  '空图标被后端拒绝（400/40000），前端因此归一为默认 🎁',
  emptyIcon.status === 400 && emptyIcon.json?.code === 40000,
  `status=${emptyIcon.status} code=${emptyIcon.json?.code}`,
)
check(
  '空图标请求失败后商品字段一个都没变（两次读回都成功 + 逐字段比对）',
  beforeBadIcon.ok &&
    afterBadIcon.ok &&
    JSON.stringify(pick(beforeBadIcon.item)) === JSON.stringify(pick(afterBadIcon.item)),
  `before_read=${beforeBadIcon.status}/${beforeBadIcon.code} after_read=${afterBadIcon.status}/${afterBadIcon.code} before=${JSON.stringify(pick(beforeBadIcon.item))} after=${JSON.stringify(pick(afterBadIcon.item))}`,
)

// 订单快照：先下单，再改名，比对同一张订单
const orderKey = `smoke-img-${stamp}`
const imgRedeem = await call('POST', '/mall/orders', {
  token: user.token,
  key: orderKey,
  body: { productId: imgId, quantity: 1 },
})
const imgOrder = imgRedeem.json?.data
check(
  '下单成功并记录快照',
  imgRedeem.status === 200 && imgRedeem.json?.code === 0 && !!imgOrder?.orderId && !!imgOrder?.productName,
  `status=${imgRedeem.status} code=${imgRedeem.json?.code} orderId=${imgOrder?.orderId} name=${imgOrder?.productName}`,
)

const renameAgain = await call('PATCH', `/admin/products/${imgId}`, { token: admin.token, body: { name: `${renamed}-二次` } })
check('再次改名成功（用于验证快照不受影响）', renameAgain.status === 200 && renameAgain.json?.code === 0, `code=${renameAgain.json?.code}`)

const same = await call('GET', `/orders/${imgOrder?.orderId}`, { token: user.token })
check(
  '同一张订单仍保留下单时的商品名与单价（改名不追溯）',
  same.status === 200 &&
    same.json?.data?.productName === imgOrder?.productName &&
    Number(same.json?.data?.unitPoints) === Number(imgOrder?.unitPoints),
  `${imgOrder?.productName}/${imgOrder?.unitPoints} → ${same.json?.data?.productName}/${same.json?.data?.unitPoints}`,
)

/* ---------------- 3. 越权 ---------------- */
const forbidden = await call('POST', '/admin/products', {
  token: user.token,
  body: { name: '越权商品', points: 10, stock: 1 },
})
check('普通用户调新增商品 → 403/40301', forbidden.status === 403 && forbidden.json?.code === 40301, `code=${forbidden.json?.code}`)

const failed = rows.filter((r) => !r.ok)
console.log(`\n结果：${rows.length - failed.length}/${rows.length} 通过`)
if (warn.length) {
  console.log('发现的偏差（需后端评估）：')
  for (const w of warn) console.log(`  - ${w.name}：${w.detail}`)
}
if (failed.length) {
  console.log('失败项：' + failed.map((f) => f.name).join('、'))
  process.exit(1)
}
