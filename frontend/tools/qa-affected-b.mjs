// 复核受影响的既有 QA 用例（二）：对账 ACCOUNT 差异的期望值必须按注入前余额推导
// 用法：node tools/qa-affected-b.mjs <base> <outFile> <beforeBalance>
import { appendFileSync } from 'node:fs'

const BASE = (process.argv[2] || 'http://127.0.0.1:8082/api').replace(/\/$/, '')
const OUT = process.argv[3] || 'docs/evidence/p10-rule-reason/qa-affected.txt'
const BEFORE = Number(process.argv[4])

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
const call = async (method, path, body, token) => {
  const headers = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  const r = await fetch(BASE + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(25000),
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

log('')
log('=== C. 对账 ACCOUNT 差异按注入前余额推导（注入 +100 后）===')
const adm = (await call('POST', '/auth/login', { account: 'admin', password: '123456' })).json?.data?.token
check('管理员登录', !!adm)

const rec = await call('GET', '/admin/reconciliation', null, adm)
const items = rec.json?.data?.items || []
const accountDiff = items.find((it) => it.objectType === 'ACCOUNT' && String(it.checkName).includes('余额'))
check('对账返回 200 且报出 ACCOUNT 差异', rec.status === 200 && !!accountDiff, `items=${items.length}`)
check(
  '期望值 = 注入前余额',
  !!accountDiff && Number(accountDiff.expected) === BEFORE,
  `expected=${accountDiff?.expected} before=${BEFORE}`,
)
check(
  '实际值 = 注入前余额 + 100',
  !!accountDiff && Number(accountDiff.actual) === BEFORE + 100,
  `actual=${accountDiff?.actual} expect=${BEFORE + 100}`,
)
check('对象编号是业务编号 U001', String(accountDiff?.objectId) === 'U001', `objectId=${accountDiff?.objectId}`)

appendFileSync(OUT, lines.join('\n') + '\n', 'utf8')
console.log(failures === 0 ? '结果 C：全部通过' : `结果 C：${failures} 项失败`)
process.exit(failures === 0 ? 0 : 1)
