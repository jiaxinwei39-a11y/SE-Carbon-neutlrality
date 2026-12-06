// 复核独立 QA 脚本的 TC-17.2 / TC-17.3（补 reason 后）
// 用法：node tools/qa-tc17-check.mjs <base> <outFile>
import { writeFileSync } from 'node:fs'

const BASE = (process.argv[2] || 'http://127.0.0.1:8082/api').replace(/\/$/, '')
const OUT = process.argv[3] || 'docs/evidence/p10-rule-reason/qa-tc17.txt'
const lines = []
const log = (s) => {
  console.log(s)
  lines.push(s)
}

const call = async (method, path, body, token) => {
  const headers = { 'Content-Type': 'application/json' }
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
    /* 非 JSON */
  }
  return { status: r.status, json, text }
}

const isoLocal = (d) => {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

let failures = 0
const check = (name, ok, detail) => {
  if (!ok) failures += 1
  log(`${ok ? '✓' : '✗'} ${name}${detail ? '  → ' + detail : ''}`)
}

log(`后端地址：${BASE}`)
log(`执行时间：${new Date().toISOString()}`)
log('')

// 1) 管理员登录
const login = await call('POST', '/auth/login', { account: 'admin', password: '123456' })
const adm = login.json?.data?.token
check('管理员登录', login.status === 200 && login.json?.code === 0 && !!adm, `status=${login.status}`)

// 2) 反例：不传 reason → 40000（证明未补 reason 的旧脚本会在这一步失败）
const noReason = await call(
  'POST',
  '/admin/rules',
  { mode: 'BUS', baseFactor: 0.2, modeFactor: 0.05, pointsRatio: 20, effectiveFrom: '2026-11-01T00:00:00' },
  adm,
)
check(
  '不传 reason 先被 40000 拦下（旧脚本的行为）',
  noReason.status === 400 && noReason.json?.code === 40000,
  `HTTP${noReason.status} code=${noReason.json?.code} msg=${noReason.json?.message}`,
)

// 3) QA-TC17.2：过去时间 + 合法 reason → 40909
const past = await call(
  'POST',
  '/admin/rules',
  {
    mode: 'BUS',
    baseFactor: 0.2,
    modeFactor: 0.05,
    pointsRatio: 20,
    effectiveFrom: '2026-11-01T00:00:00',
    reason: 'QA-TC17.2：验证规则禁止追溯生效',
  },
  adm,
)
check(
  'QA-TC17.2 规则禁止追溯生效 → 40909',
  past.status === 409 && past.json?.code === 40909,
  `HTTP${past.status} code=${past.json?.code} msg=${past.json?.message}`,
)

// 4) QA-TC17.3：未来版本 + 合法 reason → 200，旧行程快照不变
const fut = isoLocal(new Date(Date.now() + 300 * 1000))
const future = await call(
  'POST',
  '/admin/rules',
  {
    mode: 'BUS',
    baseFactor: 0.2,
    modeFactor: 0.05,
    pointsRatio: 20,
    effectiveFrom: fut,
    reason: 'QA-TC17.3：新增未来生效版本验证旧快照不变',
  },
  adm,
)
const newRuleId = future.json?.data?.ruleId
check(
  'QA-TC17.3 新建未来生效 BUS 规则 → 200/code 0',
  future.status === 200 && future.json?.code === 0 && !!newRuleId,
  `HTTP${future.status} ruleId=${newRuleId} from=${fut}`,
)

const userLogin = await call('POST', '/auth/login', { account: '13800138000', password: '123456' })
const userToken = userLogin.json?.data?.token
const oldTrip = await call('GET', '/trips/TR202611080001', null, userToken)
const snap = oldTrip.json?.data || {}
check(
  '旧行程快照仍是 ratio10 / ver=R-2026-11',
  oldTrip.status === 200 && Number(snap.pointsRatio) === 10 && snap.ruleVersion === 'R-2026-11',
  `HTTP${oldTrip.status} ratio=${snap.pointsRatio} ver=${snap.ruleVersion} modeFactor=${snap.modeFactor}`,
)

// 5) 列表读回：新规则带 changeReason
const list = await call('GET', '/admin/rules', null, adm)
const rows = Array.isArray(list.json?.data) ? list.json.data : []
const created = rows.find((r) => r.ruleId === newRuleId)
check(
  '规则列表读回本次变更原因',
  !!created && String(created.changeReason || '').includes('QA-TC17.3'),
  `changeReason=${created?.changeReason}`,
)

log('')
log(failures === 0 ? '结果：全部通过' : `结果：${failures} 项失败`)
writeFileSync(OUT, lines.join('\n') + '\n', 'utf8')
process.exit(failures === 0 ? 0 : 1)
