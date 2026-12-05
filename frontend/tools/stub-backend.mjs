// 本地桩后端：按 #47 合并后的契约实现 smoke-admin.mjs 用到的端点。
// 用途：在没有真实 Spring Boot/MySQL 的机器上做"脚本自身"的运行时回归
// （真实后端取证仍然必须跑真服务，这个桩只能证明断言会执行、不会 ReferenceError）。
import http from 'node:http'

const PORT = Number(process.argv[2] || 8899)
const now = () => Date.now()
const iso = (ms) => new Date(ms).toISOString().slice(0, 19)
const pad = (n, w = 2) => String(n).padStart(w, '0')

let seq = 0
const nextId = (p) => `${p}${new Date().toISOString().slice(0, 10).replace(/-/g, '')}${pad(++seq, 4)}`

const users = {
  admin: { id: 'U999', nickname: '系统管理员', phone: 'admin', role: 'ADMIN', avatarText: '管', points: 0 },
  '13800138000': { id: 'U001', nickname: '演示用户', phone: '13800138000', role: 'USER', avatarText: '演', points: 42 },
}
const tokens = new Map()

const products = [
  { productId: 'G01', name: '定制环保帆布袋', icon: '🎁', points: 600, stock: 24, status: 'ON', desc: '加厚棉布' },
  { productId: 'G02', name: '咖啡券', icon: '☕', points: 60, stock: 58, status: 'ON', desc: '' },
]
const rules = [
  { ruleId: 'R-202601010000', version: 'R-20260101', mode: 'BUS', baseFactor: 0.2, modeFactor: 0.05, pointsRatio: 10, effectiveFrom: '2026-01-01T00:00:00', effectiveTo: null, status: 'ACTIVE' },
  { ruleId: 'R-202601010001', version: 'R-20260101', mode: 'SUBWAY', baseFactor: 0.2, modeFactor: 0.03, pointsRatio: 10, effectiveFrom: '2026-01-01T00:00:00', effectiveTo: null, status: 'ACTIVE' },
  { ruleId: 'R-202601010002', version: 'R-20260101', mode: 'BIKE', baseFactor: 0.2, modeFactor: 0, pointsRatio: 10, effectiveFrom: '2026-01-01T00:00:00', effectiveTo: null, status: 'ACTIVE' },
  { ruleId: 'R-202601010003', version: 'R-20260101', mode: 'WALK', baseFactor: 0.2, modeFactor: 0, pointsRatio: 10, effectiveFrom: '2026-01-01T00:00:00', effectiveTo: null, status: 'ACTIVE' },
]
const trips = new Map()
const orders = new Map()

const result = (data) => ({ code: 0, message: 'ok', data })
const fail = (code, message) => ({ code, message, data: null })

const auth = (req) => {
  const h = req.headers.authorization || ''
  const t = h.replace(/^Bearer\s+/i, '')
  return t ? tokens.get(t) : null
}

const page = (list, size = 20) => ({ items: list, total: list.length, page: 1, size })

// 十进制字面量 → BigInt 定点（与前端 mock 的取整口径一致）
const dec = (v) => {
  const s = String(v)
  const [i, f = ''] = s.split('.')
  return { n: BigInt((i + f).replace('-', '')), scale: 10n ** BigInt(f.length) }
}
const floorPoints = (dKm, base, mode, ratio) => {
  const d = dec(dKm), b = dec(base), m = dec(mode), r = dec(ratio)
  const num = d.n * (b.n * m.scale - m.n * b.scale) * r.n
  const den = d.scale * b.scale * m.scale * r.scale
  const q = num / den
  return q > 0n ? Number(q) : 0
}
const ruleAt = (mode, atIso) => {
  const at = new Date(atIso).getTime()
  const ms = (v) => (v ? new Date(v.includes('T') ? v : v + 'T00:00:00').getTime() : Infinity)
  const hit = rules
    .filter((r) => r.mode === mode && ms(r.effectiveFrom) <= at && at < ms(r.effectiveTo))
    .sort((a, b) => ms(b.effectiveFrom) - ms(a.effectiveFrom))
  return hit[0] || null
}

const readBody = (req) =>
  new Promise((resolve) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {})
      } catch {
        resolve({})
      }
    })
  })

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost')
  const path = url.pathname.replace(/^\/api/, '')
  const method = req.method || 'GET'
  const body = ['POST', 'PATCH', 'PUT'].includes(method) ? await readBody(req) : {}
  const send = (status, payload) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(payload))
  }

  if (path === '/auth/login' && method === 'POST') {
    const u = users[body.account]
    if (!u || body.password !== '123456') return send(200, fail(40101, '账号或密码错误'))
    const token = `stub-${++seq}-${now()}`
    tokens.set(token, u)
    return send(200, result({ token, user: u }))
  }

  const me = auth(req)
  const needAuth = () => {
    if (!me) {
      send(401, fail(40100, '登录已过期，请重新登录'))
      return false
    }
    return true
  }
  const needAdmin = () => {
    if (me.role !== 'ADMIN') {
      send(403, fail(40301, '无权限执行该操作'))
      return false
    }
    return true
  }

  if (path === '/admin/rules' && method === 'GET') {
    if (!needAuth() || !needAdmin()) return
    return send(200, result(rules.map((r) => ({ ...r }))))
  }

  if (path === '/admin/rules' && method === 'POST') {
    if (!needAuth() || !needAdmin()) return
    const { mode, baseFactor, modeFactor, pointsRatio, effectiveFrom } = body
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?$/.test(String(effectiveFrom || ''))) {
      return send(400, fail(40011, `时间格式不正确：${effectiveFrom}`))
    }
    const fromMs = new Date(effectiveFrom).getTime()
    if (!(fromMs > now())) return send(409, fail(40909, '规则不能追溯生效'))
    const sameMode = rules.filter((r) => r.mode === mode && r.status === 'ACTIVE')
    for (const r of sameMode) {
      const start = new Date(r.effectiveFrom).getTime()
      const end = r.effectiveTo ? new Date(r.effectiveTo).getTime() : Infinity
      if (fromMs < end && start >= fromMs) {
        return send(409, fail(40907, `该出行方式已有更晚生效的规则版本（${r.effectiveFrom}），新区间会覆盖未来版本，生效区间不能重叠`))
      }
    }
    for (const r of sameMode) {
      const start = new Date(r.effectiveFrom).getTime()
      const end = r.effectiveTo ? new Date(r.effectiveTo).getTime() : Infinity
      if (fromMs < end && start < fromMs) {
        r.effectiveTo = effectiveFrom
        r.status = 'ARCHIVED'
      }
    }
    const rule = {
      ruleId: `R-${effectiveFrom.replace(/[-:T]/g, '').slice(0, 14)}-${mode}`,
      version: `R-${effectiveFrom.slice(0, 10).replace(/-/g, '')}`,
      mode,
      baseFactor: Number(baseFactor),
      modeFactor: Number(modeFactor),
      pointsRatio: Number(pointsRatio),
      effectiveFrom,
      effectiveTo: null,
      status: 'ACTIVE',
    }
    rules.unshift(rule)
    return send(200, result(rule))
  }

  if (path === '/admin/products' && method === 'POST') {
    if (!needAuth() || !needAdmin()) return
    const { name, icon, points, stock, description } = body
    if (!name) return send(400, fail(40000, '请填写商品名称'))
    if (!Number.isInteger(Number(points)) || Number(points) < 1) return send(400, fail(40041, '商品积分单价须为正整数'))
    if (!Number.isInteger(Number(stock)) || Number(stock) < 0) return send(400, fail(40042, '库存须为不小于 0 的整数'))
    const p = {
      productId: nextId('P'),
      name,
      icon: icon || '🎁',
      points: Number(points),
      stock: Number(stock),
      status: 'ON',
      desc: (description ?? '').trim() || null,
    }
    products.unshift(p)
    return send(200, result(p))
  }

  const prodM = path.match(/^\/admin\/products\/([^/]+)$/)
  if (prodM && method === 'PATCH') {
    if (!needAuth() || !needAdmin()) return
    const p = products.find((x) => x.productId === prodM[1])
    if (!p) return send(404, fail(40402, '商品不存在'))
    const next = {}
    if (body.name !== undefined) {
      const n = String(body.name).trim()
      if (!n) return send(400, fail(40000, '请填写商品名称'))
      next.name = n
    }
    if (body.icon !== undefined) {
      const ic = String(body.icon).trim()
      if (!ic) return send(400, fail(40000, '请填写商品图标'))
      next.icon = ic
    }
    if (body.points !== undefined) {
      if (!Number.isInteger(Number(body.points)) || Number(body.points) < 1) return send(400, fail(40041, '商品积分单价须为正整数'))
      next.points = Number(body.points)
    }
    if (body.stock !== undefined) {
      if (!Number.isInteger(Number(body.stock)) || Number(body.stock) < 0) return send(400, fail(40042, '库存须为不小于 0 的整数'))
      next.stock = Number(body.stock)
    }
    if (body.description !== undefined) {
      const d = String(body.description).trim()
      if ([...d].length > 200) return send(400, fail(40000, '商品说明最长 200 个字'))
      next.desc = d || null
    }
    Object.assign(p, next)
    return send(200, result({ ...p }))
  }

  if (path === '/mall/products' && method === 'GET') {
    if (!needAuth()) return
    const kw = (url.searchParams.get('keyword') || '').trim()
    const list = products.filter((p) => p.status === 'ON' && (!kw || p.name.includes(kw)))
    return send(200, result(page(list)))
  }

  if (path === '/mall/orders' && method === 'POST') {
    if (!needAuth()) return
    const key = req.headers['idempotency-key']
    if (!key) return send(400, fail(40002, '缺少幂等键，请刷新页面重试'))
    const p = products.find((x) => x.productId === body.productId)
    if (!p || p.status !== 'ON') return send(404, fail(40402, '商品不存在或已下架'))
    const qty = Number(body.quantity || 1)
    if (p.stock < qty) return send(409, fail(40901, '库存不足'))
    const total = p.points * qty
    if (me.points < total) return send(400, fail(40030, '积分不足'))
    me.points -= total
    p.stock -= qty
    const o = {
      orderId: nextId('O'),
      productId: p.productId,
      productName: p.name,
      productIcon: p.icon,
      quantity: qty,
      unitPoints: p.points,
      totalPoints: total,
      status: 'CREATED',
      createdAt: iso(now()),
    }
    orders.set(o.orderId, { owner: me.id, order: o })
    return send(200, result(o))
  }

  const orderM = path.match(/^\/orders\/([^/]+)$/)
  if (orderM && method === 'GET') {
    if (!needAuth()) return
    const rec = orders.get(orderM[1])
    if (!rec) return send(404, fail(40403, '订单不存在'))
    return send(200, result({ ...rec.order }))
  }

  if (path === '/trips' && method === 'POST') {
    if (!needAuth()) return
    const key = req.headers['idempotency-key']
    if (!key) return send(400, fail(40002, '缺少幂等键'))
    const rule = ruleAt(body.mode, body.endTime)
    if (!rule) return send(409, fail(40905, '该时间没有可用的碳核算规则'))
    const reduction = Number((Number(body.distanceKm) * (rule.baseFactor - rule.modeFactor)).toFixed(9))
    const points = floorPoints(body.distanceKm, rule.baseFactor, rule.modeFactor, rule.pointsRatio)
    me.points += points
    const trip = {
      tripId: `TR${new Date().toISOString().slice(0, 10).replace(/-/g, '')}${pad(++seq, 4)}`,
      mode: body.mode,
      distanceKm: Number(body.distanceKm),
      reductionKg: reduction,
      awardedPoints: points,
      baseFactor: rule.baseFactor,
      modeFactor: rule.modeFactor,
      pointsRatio: rule.pointsRatio,
      ruleVersion: rule.version,
      status: 'POINTED',
      startPlace: body.startPlace,
      endPlace: body.endPlace,
      startTime: body.startTime,
      endTime: body.endTime,
    }
    trips.set(trip.tripId, trip)
    return send(200, result(trip))
  }

  send(404, fail(40400, `桩后端未实现 ${method} ${path}`))
})

server.listen(PORT, () => console.log(`stub backend on http://127.0.0.1:${PORT}/api`))
