// 归档证据脱敏：历史会话令牌 / Authorization 头 → 占位符；保留状态码、业务码与用例结果
import { readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = 'docs/evidence'
const PLACEHOLDER = '<REDACTED-TOKEN>'
const patterns = [
  /("token"\s*:\s*")[^"]{8,}(")/g,
  /(Bearer\s+)[A-Za-z0-9_\-.=]{10,}/g,
  /(Authorization['"]?\s*[:=]\s*['"]?)[A-Za-z0-9_\-.=]{10,}/g,
  /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g,
]

const walk = (dir) => {
  const out = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) out.push(...walk(p))
    else if (/\.(txt|json|md)$/i.test(name)) out.push(p)
  }
  return out
}

let changedFiles = 0
let totalHits = 0
for (const file of walk(ROOT)) {
  const before = readFileSync(file, 'utf8')
  let after = before
  let hits = 0
  for (const re of patterns) {
    after = after.replace(re, (m, p1, p2) => {
      hits++
      if (p2 === undefined) return PLACEHOLDER
      if (p1 !== undefined && p2 !== undefined) return `${p1}${PLACEHOLDER}${p2}`
      return `${p1}${PLACEHOLDER}`
    })
  }
  if (after !== before) {
    writeFileSync(file, after)
    changedFiles++
    totalHits += hits
    console.log(`redacted ${file} (${hits})`)
  }
}
console.log(`files = ${changedFiles}, hits = ${totalHits}`)
