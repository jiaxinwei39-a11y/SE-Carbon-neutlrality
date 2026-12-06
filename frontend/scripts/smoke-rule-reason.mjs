// 验证「规则发布变更原因」：无 reason → 400；有 reason → 200 且落 t_audit_log.reason
const BASE = process.argv[2] || 'http://127.0.0.1:8082/api'
const call = async (path, { method = 'GET', body, token, headers = {} } = {}) => {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {}
  return { status: res.status, json, text }
}

let failed = 0
const check = (name, ok, detail = '') => {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? `  → ${detail}` : ''}`)
  if (!ok) failed++
}

const login = await call('/auth/login', { method: 'POST', body: { account: 'admin', password: '123456' } })
check('管理员登录', login.status === 200 && login.json?.code === 0, `status=${login.status}`)
const token = login.json?.data?.token

const iso = (mins) => {
  const d = new Date(Date.now() + mins * 60 * 1000)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

const payload = (extra = {}) => ({
  mode: 'WALK',
  baseFactor: 0.2,
  modeFactor: 0.01,
  pointsRatio: 10,
  effectiveFrom: iso(2),
  ...extra,
})

// 1) 不带 reason
const noReason = await call('/admin/rules', { method: 'POST', body: payload(), token })
check(
  '缺变更原因被拒（400/40000）',
  noReason.status === 400 && noReason.json?.code === 40000 && /变更原因/.test(noReason.json?.message || ''),
  `status=${noReason.status} code=${noReason.json?.code} msg=${noReason.json?.message}`,
)

// 2) reason 只有空白
const blankReason = await call('/admin/rules', { method: 'POST', body: payload({ reason: '   ' }), token })
check('空白变更原因被拒', blankReason.status === 400 && /变更原因/.test(blankReason.json?.message || ''), `status=${blankReason.status}`)

// 3) reason 超 100 字
const longReason = await call('/admin/rules', { method: 'POST', body: payload({ reason: '因'.repeat(101) }), token })
check('变更原因超 100 字被拒', longReason.status === 400 && /100/.test(longReason.json?.message || ''), `status=${longReason.status}`)

// 4) 正常带 reason
const reason = `P10 验收：把步行方式因子调到 0.01（${Date.now().toString(36)}）`
const created = await call('/admin/rules', { method: 'POST', body: payload({ reason }), token })
check('带变更原因可发布（200/code 0）', created.status === 200 && created.json?.code === 0, `status=${created.status} code=${created.json?.code} ${created.json?.message || ''}`)
const ruleId = created.json?.data?.ruleId
check('返回服务端生成的 ruleId', !!ruleId, String(ruleId))

// 5) 审计留痕由 SQL 侧核对（t_audit_log.reason），这里只把 ruleId 打出来给下一步用
console.log(`RULE_ID=${ruleId}`)
console.log(`REASON=${reason}`)

console.log(`\n结果：${failed === 0 ? '全部通过' : `${failed} 项失败`}`)
process.exit(failed === 0 ? 0 : 1)
