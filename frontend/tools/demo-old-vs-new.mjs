// 对比：旧写法（[^"]*）在转义引号处提前结束 → 留下后缀并破坏 JSON；新写法吃完整字符串
const sample = '{"password":"pa\\"ss\\\\word123","note":"tail"}'
const oldRe = /("password"\s*:\s*")[^"]*(")/g
const newRe = /("password"\s*:\s*")(?!<REDACTED-PASSWORD>)(?:[^"\\]|\\.)+(")/g
const ph = (open, close) => `${open}<REDACTED-PASSWORD>${close}`

const oldOut = sample.replace(oldRe, (m, p1, p2) => ph(p1, p2))
const newOut = sample.replace(newRe, (m, p1, p2) => ph(p1, p2))
const valid = (s) => {
  try {
    JSON.parse(s)
    return true
  } catch {
    return false
  }
}
console.log('input  :', sample)
console.log('old out:', oldOut, '| valid JSON =', valid(oldOut))
console.log('new out:', newOut, '| valid JSON =', valid(newOut))
console.log('old leaves suffix:', /word123/.test(oldOut))
console.log('new leaves suffix:', /word123/.test(newOut))
