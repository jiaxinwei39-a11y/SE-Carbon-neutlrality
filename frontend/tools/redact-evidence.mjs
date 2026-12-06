// 归档证据脱敏：历史会话令牌 / Authorization 头 / 口令 → 占位符；保留状态码、业务码与用例结果
// 复审要求：不同模式使用"明确的替换模板"；JSON 字符串值必须吃掉转义序列（\" \\ 等），
// 否则会在转义引号处提前结束、留下后缀并破坏 JSON。两类口令规则都要纳入自检（精确输出 + 二次运行）。
import { readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = 'docs/evidence'
const TOKEN = '<REDACTED-TOKEN>'
const PASSWORD = '<REDACTED-PASSWORD>'

// JSON 字符串字面量（不含外层引号）：普通字符 或 反斜杠转义对，至少 1 个字符
const JSON_STR = String.raw`(?:[^"\\]|\\.)+`

// 每条规则自带"怎么替换"，避免回调参数随捕获组个数变化而出错
const RULES = [
  {
    name: 'json-token-field',
    re: new RegExp(String.raw`("token"\s*:\s*")(?!${TOKEN})${JSON_STR}(")`, 'g'),
    replace: (m, open, close) => `${open}${TOKEN}${close}`,
  },
  {
    name: 'json-password-field',
    re: new RegExp(String.raw`("password"\s*:\s*")(?!${PASSWORD})${JSON_STR}(")`, 'g'),
    replace: (m, open, close) => `${open}${PASSWORD}${close}`,
  },
  {
    name: 'bearer-header',
    re: /(Bearer\s+)[A-Za-z0-9_\-.=]{10,}/gi,
    replace: (m, prefix) => `${prefix}${TOKEN}`,
  },
  {
    name: 'authorization-header',
    re: /(Authorization['"]?\s*[:=]\s*['"]?)[A-Za-z0-9_\-.=]{10,}/gi,
    replace: (m, prefix) => `${prefix}${TOKEN}`,
  },
  {
    name: 'account-line-password',
    // 形如「本次使用的账号：13900882289 / abc123456（订单 ...）」
    re: /(账号[：:]\s*[0-9]{6,}\s*\/\s*)[A-Za-z0-9@#$%^&*!._-]{6,}/g,
    replace: (m, prefix) => `${prefix}${PASSWORD}`,
  },
  {
    name: 'jwt-literal',
    re: /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g,
    replace: () => TOKEN,
  },
]

const sanitize = (text) => {
  let out = text
  let hits = 0
  for (const rule of RULES) {
    out = out.replace(rule.re, (...args) => {
      hits++
      return rule.replace(...args)
    })
  }
  return { text: out, hits }
}

// 完全虚构的样本（不含任何真实凭据）；expect 是精确期望输出
const SAMPLES = [
  {
    name: 'json-token-field',
    input: '{"code":0,"data":{"token":"FAKE-TOKEN-AAAA1111","user":{"id":"U001"}}}',
    expect: '{"code":0,"data":{"token":"<REDACTED-TOKEN>","user":{"id":"U001"}}}',
    json: true,
  },
  {
    name: 'json-password-field (plain)',
    input: '{"phone":"13900000000","password":"FAKEpass123"}',
    expect: '{"phone":"13900000000","password":"<REDACTED-PASSWORD>"}',
    json: true,
  },
  {
    name: 'json-password-field (escaped quotes + backslash)',
    input: '{"password":"pa\\"ss\\\\word123","note":"tail"}',
    expect: '{"password":"<REDACTED-PASSWORD>","note":"tail"}',
    json: true,
  },
  {
    name: 'account-line-password',
    input: '本次使用的账号：13900882289 / abc123456（订单 RO202612061313007405446）',
    expect: '本次使用的账号：13900882289 / <REDACTED-PASSWORD>（订单 RO202612061313007405446）',
  },
  {
    name: 'bearer-header',
    input: 'Authorization: Bearer FAKEBEARERAAAA1111\nnext line',
    expect: 'Authorization: Bearer <REDACTED-TOKEN>\nnext line',
  },
  {
    name: 'authorization-header',
    input: 'authorization=FAKEAUTHAAAA1111 rest',
    expect: 'authorization=<REDACTED-TOKEN> rest',
  },
  {
    name: 'jwt-literal',
    input: 'jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlIn0.FAKEsignature123 tail',
    expect: 'jwt=<REDACTED-TOKEN> tail',
  },
]

const selfTest = () => {
  let failed = 0
  for (const s of SAMPLES) {
    const once = sanitize(s.input)
    const twice = sanitize(once.text)
    const exact = once.text === s.expect
    const idem = twice.text === once.text && twice.hits === 0
    const noSecret = !/FAKE[A-Za-z0-9-]{4,}/.test(once.text) && !/abc123456/.test(once.text)
    let jsonOk = true
    if (s.json) {
      try {
        JSON.parse(once.text)
      } catch {
        jsonOk = false
      }
    }
    const ok = exact && idem && noSecret && jsonOk
    if (!ok) failed++
    console.log(`${ok ? '✓' : '✗'} ${s.name}: exact=${exact} idempotent=${idem} noSecret=${noSecret} json=${s.json ? jsonOk : 'n/a'}`)
    console.log(`   in    : ${s.input}`)
    console.log(`   out   : ${once.text}`)
    if (!exact) console.log(`   expect: ${s.expect}`)
  }
  if (failed) {
    console.error(`self-test failed: ${failed}`)
    process.exit(1)
  }
  console.log(`self-test passed (${SAMPLES.length}/${SAMPLES.length}, exact + idempotent)`)
}

if (process.argv.includes('--self-test')) {
  selfTest()
  process.exit(0)
}

const walk = (dir) => {
  const out = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...walk(p))
    else if (/\.(txt|json|md)$/i.test(name)) out.push(p)
  }
  return out
}

let changedFiles = 0
let totalHits = 0
for (const file of walk(ROOT)) {
  const before = readFileSync(file, 'utf8')
  const { text: after, hits } = sanitize(before)
  if (after !== before) {
    writeFileSync(file, after)
    changedFiles++
    totalHits += hits
    console.log(`redacted ${file} (${hits})`)
  }
  const again = sanitize(after)
  if (again.text !== after || again.hits !== 0) {
    console.error(`NOT IDEMPOTENT: ${file}`)
    process.exit(1)
  }
}
console.log(`files = ${changedFiles}, hits = ${totalHits} (second pass = 0, verified per file)`)
