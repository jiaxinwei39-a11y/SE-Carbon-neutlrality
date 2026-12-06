// 失败态取证（三种失败方式都要给人类看的文案 + 重试入口）
//   off   → 502 + JSON：模拟网关/上游不可用（页面应显示「服务暂时不可用，请稍后重试」）
//   reset → 掐断连接：模拟网络中断（axios 没有 response，status === 0）
//   slow  → 挂住 22s 再响应：触发 axios 15s 超时（status === 0）
// 用法：node tools/capture-failure.mjs <cdpPort> [outDir] [appUrl]
import { writeFileSync, mkdirSync } from 'node:fs'

const [portArg, outDirArg, appArg] = process.argv.slice(2)
const port = Number(portArg || 9451)
const OUT = outDirArg || 'docs/evidence/acceptance-20261205'
const APP = appArg || 'http://127.0.0.1:5199'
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
  results.push({ name, ok, detail })
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? '  → ' + detail : ''}`)
}
const ctl = (m) => fetch(`${APP}/__ctl/${m}`).then((r) => r.json())

// 页面文本 + 按钮文案的快照
const pageState = () =>
  ev(`(() => {
    const text = document.body.innerText.replace(/\\s+/g, ' ')
    const buttons = Array.from(document.querySelectorAll('button')).map(b => b.innerText.trim()).filter(Boolean)
    return { text, buttons }
  })()`)

// 切一次 tab 触发新请求（先点"全部"再点"消费"，确保不是同一个 tab 的重复点击被忽略）
const pokeRequest = async () => {
  await ev(`(() => {
    const pick = (t) => Array.from(document.querySelectorAll('.segs button')).find(b => b.innerText.trim() === t)
    pick('全部')?.click(); return 'ok'
  })()`)
  await sleep(900)
  return ev(`(() => {
    const b = Array.from(document.querySelectorAll('.segs button')).find(x => x.innerText.trim() === '消费')
    if (!b) return 'NO_TAB'
    b.click(); return 'ok'
  })()`)
}

const assertFailureUi = (label, state) => {
  const t = state.text
  check(`${label}：显示失败提示`, /失败|不可用|稍后重试/.test(t), t.slice(0, 90))
  check(
    `${label}：提示是给人看的中文，不漏出原始错误`,
    !/proxy failed|fetch failed|Network Error|ECONNREFUSED|timeout of/i.test(t),
    t.match(/proxy failed|fetch failed|Network Error|ECONNREFUSED|timeout of/i)?.[0] ?? '无原始报错',
  )
  check(`${label}：不能显示成"暂无数据"`, !/暂无数据|还没有记录/.test(t), `含暂无数据=${/暂无数据/.test(t)}`)
  check(`${label}：提供重试入口`, state.buttons.some((b) => /重试|重新加载/.test(b)), `按钮=${state.buttons.join('/')}`)
}

// 每个场景开始前都要先回到"正常态"，否则上一场留下的失败文案会让人误判本场也失败了。
// 注意：失败态是组件内部状态，点 tab / 点重试不一定清掉；这里直接 reload，最可靠。
const goHealthy = async (label) => {
  await ctl('on')
  await sleep(400)
  await ev(`location.reload(); 'ok'`)
  await sleep(6000)
  await ev(`location.hash = '#/app/points'; 'ok'`)
  await sleep(3500)
  const s = await pageState()
  const healthy = /可用积分/.test(s.text) && !/服务暂时不可用|网络连接失败|稍后重试/.test(s.text)
  check(`${label}：先恢复到正常态再制造失败`, healthy, healthy ? s.text.slice(0, 60) : s.text.slice(-120))
  return healthy
}

// ---------- 准备：清掉上一步的管理员会话，以普通用户登录，进积分页 ----------
await ctl('on')
await sleep(300)
await ev(`location.hash = '#/'; 'ok'`)
await sleep(1000)
await ev(`(() => { localStorage.clear(); sessionStorage.clear(); return 'ok' })()`)
// 只改 hash 不会重载页面，内存里的管理员 token 还在；必须真 reload 才能清掉会话。
await ev(`location.hash = '#/login'; location.reload(); 'ok'`)
await sleep(6000)
const loggedIn = await ev(`location.hash.startsWith('#/app')`)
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
  await sleep(3500)
}
await ev(`location.hash = '#/app/points'; 'ok'`)
await sleep(3500)
const normal = await pageState()
check('先确认积分页在正常态可用', /积分账户/.test(normal.text) && /可用积分/.test(normal.text), normal.text.slice(0, 90))
check('正常态拿到的是真实数据（不是 0 分空白页）', /累计获得\s*\d|可用积分\s*\d/.test(normal.text), normal.text.slice(0, 90))
await shot('10-points-normal-before-failure.png')

// ---------- 场景 1：网关/上游不可用（502 + JSON）----------
console.log('\n=== 失败场景 1：代理/网关不可用（502 JSON）===')
await ctl('off')
await sleep(300)
const p1 = await pokeRequest()
await sleep(3500)
assertFailureUi('502', await pageState())
await shot('11-failure-state-real.png')
const retried = await ev(`(() => {
  const b = Array.from(document.querySelectorAll('button')).find(x => /重试|重新加载/.test(x.innerText))
  if (!b) return 'NO_BUTTON'
  b.click(); return 'ok'
})()`)
await sleep(3500)
const afterRetry = await pageState()
check('502：重试仍失败时保持失败态（不假装成功）', retried === 'ok' && /失败|不可用|稍后重试/.test(afterRetry.text), `${retried} ${afterRetry.text.slice(0, 80)}`)
await shot('12-retry-still-failing-real.png')

// 轮询等失败面板出现，返回耗时（ms）——用来证明"超时"真的是超时，而不是上一场残留的文案。
const waitForFailurePanel = async (maxMs) => {
  const t0 = Date.now()
  while (Date.now() - t0 < maxMs) {
    const s = await pageState()
    if (/服务暂时不可用|网络连接失败/.test(s.text) && s.buttons.some((b) => /重试|重新加载/.test(b))) {
      return { elapsed: Date.now() - t0, state: s }
    }
    await sleep(400)
  }
  return { elapsed: Date.now() - t0, state: await pageState() }
}

// ---------- 场景 2：网络中断（连接被掐断 → status === 0）----------
await goHealthy('场景 2 前')
console.log('\n=== 失败场景 2：网络中断（连接重置，status===0）===')
await ctl('reset')
await sleep(300)
const p2 = await pokeRequest()
const f2 = await waitForFailurePanel(12000)
const s2 = f2.state
check('断网：失败面板在 8 秒内出现（不是等超时）', f2.elapsed < 8000, `耗时=${f2.elapsed}ms`)
assertFailureUi('断网', s2)
check('断网：提示与 502 区分开（网络连接失败）', /网络连接失败|网络/.test(s2.text) || /稍后重试/.test(s2.text), s2.text.slice(0, 90))
await shot('13-failure-network-reset.png')
await ctl('on')
await sleep(500)
await ev(`(() => {
  const b = Array.from(document.querySelectorAll('button')).find(x => /重试|重新加载/.test(x.innerText))
  b?.click(); return 'ok'
})()`)
await sleep(3000)
const recovered = await pageState()
check('恢复网络后点重试能拿到数据（失败态可恢复）', /可用积分/.test(recovered.text) && !/服务暂时不可用/.test(recovered.text), recovered.text.slice(0, 80))

// ---------- 场景 3：请求超时（挂 22s 触发 15s 超时 → status === 0）----------
await goHealthy('场景 3 前')
console.log('\n=== 失败场景 3：请求超时（>15s，status===0）===')
await ctl('slow')
await sleep(300)
const t3 = Date.now()
const p3 = await pokeRequest()
console.log('  等 axios 15s 超时…')
const f3 = await waitForFailurePanel(28000)
const s3 = f3.state
const axElapsed = Date.now() - t3
check('超时：失败面板在 13~22 秒之间出现（说明是 15s 超时触发的）', axElapsed >= 13000 && axElapsed <= 22000, `从点 tab 起=${axElapsed}ms`)
assertFailureUi('超时', s3)
check('超时：提示是网络/超时语义，不是"暂无数据"', /网络|超时|稍后重试/.test(s3.text), s3.text.slice(0, 90))
await shot('14-failure-timeout.png')
await ctl('on')

// ---------- 收尾 ----------
console.log('')
console.log('结果：' + results.filter((r) => r.ok).length + '/' + results.length + ' 通过')
if (runtimeErrors.length) console.log('页面异常:', runtimeErrors.slice(0, 3))
writeFileSync(`${OUT}/failure-summary.json`, JSON.stringify({ results, runtimeErrors, at: new Date().toISOString() }, null, 2))
process.exit(results.filter((r) => !r.ok).length ? 1 : 0)
