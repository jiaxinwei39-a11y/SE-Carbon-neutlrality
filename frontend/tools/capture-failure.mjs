// 失败态取证：登录 → 积分页正常 → 用代理开关把后端切成"不可用" → 切 tab 触发请求 →
// 断言出现失败提示（且不是"暂无数据"）、有重试入口；点重试仍失败 → 保持失败态。
// 用法：node tools/capture-failure.mjs <cdpPort> <outDir>
import { writeFileSync, mkdirSync } from 'node:fs'

const [portArg, outDir] = process.argv.slice(2)
const port = Number(portArg || 9451)
const OUT = outDir || 'docs/evidence/acceptance-20261205'
const APP = 'http://127.0.0.1:5199'
mkdirSync(OUT, { recursive: true })

const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find((t) => t.type === 'page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r) => (ws.onopen = r))
let id = 0
const pending = new Map()
const runtimeErrors = []
ws.onmessage = (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) {
    const { resolve, reject } = pending.get(m.id)
    pending.delete(m.id)
    if (m.error) reject(new Error(JSON.stringify(m.error)))
    else resolve(m.result)
  }
  if (m.method === 'Runtime.exceptionThrown') runtimeErrors.push(m.params?.exceptionDetails?.exception?.description)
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
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) return 'EVAL_ERR: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text)
  return r.result?.value
}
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

// 1. 确认后端可用（同时确保代理开关是 on）
await fetch(`${APP}/__ctl/on`)
await sleep(300)

// 2. 先清掉上一步（验收脚本结束时是管理员）的登录态，再以普通用户重新登录，
//    否则会停留在管理员会话，积分页显示管理员自己的 0 分，正常态断言就失去意义。
await ev(`location.hash = '#/'; 'ok'`)
await sleep(1200)
await ev(`(() => { localStorage.clear(); sessionStorage.clear(); return 'ok' })()`)
// 注意：只改 hash 不会重载页面，内存里的管理员 token 还在；必须真 reload 才能清掉会话。
await ev(`location.hash = '#/login'; location.reload(); 'ok'`)
await sleep(6000)
let loggedIn = await ev(`location.hash.startsWith('#/app')`)
if (!loggedIn) {
  await ev(`(() => {
    const set = (sel, v) => {
      const el = document.querySelector(sel)
      if (!el) return
      Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value').set.call(el, v)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }
    set('#account', '13800138000'); set('#password', '123456')
    Array.from(document.querySelectorAll('button')).find(b => b.innerText.trim() === '登录')?.click()
    return 'ok'
  })()`)
  await sleep(3000)
}
await ev(`location.hash = '#/app/points'; 'ok'`)
await sleep(3500)
const okBody = await ev(`document.body.innerText.replace(/\\s+/g, ' ').slice(0, 200)`)
check('先确认积分页在正常态可用', /积分账户/.test(okBody) && !/失败|不可用/.test(okBody), okBody.slice(0, 100))
await shot('10-points-normal-before-failure.png')

// 3. 把后端切成不可用，再触发一次请求（切到"消费"筛选）
await fetch(`${APP}/__ctl/off`)
await sleep(300)
const clickedTab = await ev(`(() => {
  const b = Array.from(document.querySelectorAll('.segs button, button')).find(x => x.innerText.trim() === '消费')
  if (!b) return 'NO_TAB'
  b.click(); return 'ok'
})()`)
await sleep(3500)

const fail = await ev(`(() => {
  const text = document.body.innerText.replace(/\\s+/g, ' ')
  const buttons = Array.from(document.querySelectorAll('button')).map(b => b.innerText.trim()).filter(Boolean)
  return { text: text.slice(0, 300), buttons }
})()`)
check('请求失败时显示失败提示', /失败|不可用|稍后重试/.test(fail.text), `${clickedTab} ${fail.text.slice(0, 120)}`)
check('失败提示是给人看的中文，不是原始报错', !/proxy failed|fetch failed|Network Error/i.test(fail.text), fail.text.match(/proxy failed|fetch failed|Network Error/i)?.[0] ?? '无原始报错')
check('失败不能被显示成"暂无数据"', !/暂无数据|还没有记录/.test(fail.text), `含暂无数据=${/暂无数据/.test(fail.text)}`)
check('提供重试入口', fail.buttons.some((t) => /重试|重新加载/.test(t)), `按钮=${fail.buttons.join('/')}`)
await shot('11-failure-state-real.png')

const retried = await ev(`(() => {
  const b = Array.from(document.querySelectorAll('button')).find(x => /重试|重新加载/.test(x.innerText))
  if (!b) return 'NO_BUTTON'
  b.click(); return 'ok'
})()`)
await sleep(3500)
const after = await ev(`document.body.innerText.replace(/\\s+/g, ' ').slice(0, 300)`)
check('重试仍失败时保持失败态（不假装成功）', retried === 'ok' && /失败|不可用|稍后重试/.test(after), `${retried} ${after.slice(0, 100)}`)
await shot('12-retry-still-failing-real.png')

// 4. 复原后端开关，确保环境可继续用
await fetch(`${APP}/__ctl/on`)
console.log(`结果：${results.filter((r) => r.ok).length}/${results.length} 通过`)
if (runtimeErrors.length) console.log('页面异常:', runtimeErrors.slice(0, 3))
process.exit(results.filter((r) => !r.ok).length ? 1 : 0)
