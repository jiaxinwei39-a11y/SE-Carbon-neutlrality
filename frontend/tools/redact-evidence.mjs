// 归档证据脱敏：历史会话令牌 / Authorization 头 → 占位符；保留状态码、业务码与用例结果
// 复审要求：不同模式使用"明确的替换模板"（不共用可变参数回调），并用虚构样本自检 + 幂等自检。
import { readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = 'docs/evidence'
const PLACEHOLDER = '<REDACTED-TOKEN>'

// 每条规则自带"怎么替换"，避免回调参数随捕获组个数变化而出错
const RULES = [
  {
    name: 'json-token-field',
    re: /("token"\s*:\s*")(?!<REDACTED-TOKEN>)[^"]{8,}(")/g,
    replace: (m, open, close) => `${open}${PLACEHOLDER}${close}`,
  },
  {
    name: 'bearer-header',
    re: /(Bearer\s+)[A-Za-z0-9_\-.=]{10,}/gi,
    replace: (m, prefix) => `${prefix}${PLACEHOLDER}`,
  },
  {
    name: 'authorization-header',
    re: /(Authorization['"]?\s*[:=]\s*['"]?)[A-Za-z0-9_\-.=]{10,}/gi,
    replace: (m, prefix) => `${prefix}${PLACEHOLDER}`,
  },
  {
    name: 'json-password-field',
    re: /("password"\s*:\s*")[^"]*(")/g,
    replace: (m, open, close) => `${open}<REDACTED-PASSWORD>${close}`,
  },
  {
    name: 'account-line-password',
    // 形如「本次使用的账号：13900882289 / abc123456（订单 ...）」
    re: /(账号[：:]\s*[0-9]{6,}\s*\/\s*)[A-Za-z0-9@#$%^&*!._-]{6,}/g,
    replace: (m, prefix) => `${prefix}<REDACTED-PASSWORD>`,
  },
  {
    name: 'jwt-literal',
    re: /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g,
    replace: () => PLACEHOLDER,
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

// 完全虚构的样本（不含任何真实凭据）
const SAMPLES = [
  { name: 'json-token-field', input: '{"code":0,"data":{"token":"FAKE-TOKEN-AAAA1111","user":{"id":"U001"}}}' },
  { name: 'bearer-header', input: 'Authorization: Bearer FAKEBEARERAAAA1111\nnext line' },
  { name: 'authorization-header', input: 'authorization=FAKEAUTHAAAA1111 rest' },
  { name: 'jwt-literal', input: 'jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlIn0.FAKEsignature123 tail' },
]

const selfTest = () => {
  let failed = 0
  for (const s of SAMPLES) {
    const once = sanitize(s.input)
    const twice = sanitize(once.text)
    const okOnce = once.text.includes(PLACEHOLDER) && !/FAKE[A-Z0-9-]{6,}/i.test(once.text)
    const okIdem = twice.text === once.text && twice.hits === 0
    const noLeak = !/FAKE[A-Z0-9-]{6,}/i.test(once.text)
    console.log(`${okOnce && okIdem && noLeak ? '✓' : '✗'} ${s.name}: hits=${once.hits} idempotent=${okIdem} noLeak=${noLeak}`)
    console.log(`   in : ${s.input}`)
    console.log(`   out: ${once.text}`)
    if (!(okOnce && okIdem && noLeak)) failed++
  }
  if (failed) {
    console.error(`self-test failed: ${failed}`)
    process.exit(1)
  }
  console.log('self-test passed (4/4, idempotent)')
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
  if (again.text !== after) {
    console.error(`NOT IDEMPOTENT: ${file}`)
    process.exit(1)
  }
}
console.log(`files = ${changedFiles}, hits = ${totalHits} (second pass = 0, verified per file)`)
