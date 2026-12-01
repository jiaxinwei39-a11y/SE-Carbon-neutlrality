/**
 * 在真实浏览器里连真后端走一遍（#11 的第 3 类证据：页面实测）
 *
 * 起同源静态服务 + /api 反代（绕开 CORS）：
 *   set VITE_DATA_SOURCE=api && npm run build:only
 *   node tools/preview-api.mjs 5199 http://10.111.127.178:8082      （后台跑）
 * 再起无头 Chrome：
 *   chrome --headless=new --no-sandbox --remote-debugging-port=9440 --user-data-dir=.probe-ui http://127.0.0.1:5199/#/login
 * 最后：
 *   node verify-ui.mjs 9440 http://127.0.0.1:5199
 */
import fs from 'node:fs'

const PORT = Number(process.argv[2] || 9440)
const APP = (process.argv[3] || 'http://127.0.0.1:5199').replace(/\/$/, '')
const OUT = 'docs/evidence'

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = list.find((t) => t.type === 'page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m)
    pending.delete(m.id)
  }
})
const send = (method, params = {}) =>
  new Promise((r) => {
    const mid = ++id
    pending.set(mid, r)
    ws.send(JSON.stringify({ id: mid, method, params }))
  })
await new Promise((r) => ws.addEventListener('open', r))
await send('Runtime.enable')
await send('Page.enable')

const ev = async (expr) =>
  (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' })
  fs.mkdirSync(OUT, { recursive: true })
  fs.writeFileSync(`${OUT}/${name}`, Buffer.from(r.result.data, 'base64'))
  console.log('   截图 →', `${OUT}/${name}`)
}

const rows = []
const check = (name, ok, detail = '') => {
  rows.push({ name, ok })
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? `  → ${detail}` : ''}`)
}

const fill = `(() => {
  const inputs = [...document.querySelectorAll('input')]
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
  const put = (el, v) => { setter.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })) }
  if (inputs[0] && !inputs[0].value) put(inputs[0], '13800138000')
  if (inputs[1] && !inputs[1].value) put(inputs[1], '123456')
  return inputs.map((i) => i.value).join('|')
})()`

const clickText = (t) =>
  `(() => {
    const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(t)})
    if (!b) return 'NOT_FOUND'
    b.click()
    return 'clicked'
  })()`

console.log('\n=== 真实浏览器 + 真后端 ===')
// 先把上次留下的登录态清掉：否则打开 #/login 会被守卫直接带回 #/app，页面上根本没有登录表单
await send('Page.navigate', { url: APP + '/' })
await wait(2000)
await ev(`localStorage.clear(); sessionStorage.clear(); 'ok'`)
await send('Page.navigate', { url: APP + '/#/login' })
await wait(3000)
console.log('   URL =', await ev('location.href'))
console.log('   表单值 =', await ev(fill))
await wait(200)
check('登录按钮存在', (await ev(clickText('登录'))) === 'clicked')
await wait(4500)

const hash = await ev('location.hash')
check('登录后进入用户端首页', String(hash).startsWith('#/app'), String(hash))

const heroText = String((await ev(`document.querySelector('.hero')?.innerText || ''`)) || '').replace(/\s+/g, ' ')
console.log('   首页余额区 =', heroText)
// 后端：U001 是 42 分 / 3 条行程；mock 会给 837 分 —— 用这个区分"真后端"还是"假数据"
check('页面数据来自真后端（显 42 分、不含 mock 的 837）', /42/.test(heroText) && !/837/.test(heroText), heroText.slice(0, 90))
await shot('ui-home-real-backend.png')

await ev(`location.hash = '#/app/trips'`)
await wait(2500)
const tripRows = await ev(`[...document.querySelectorAll('tbody tr')].map((tr) => tr.innerText.replace(/\\s+/g, ' ').trim())`)
const rowCount = Array.isArray(tripRows) ? tripRows.length : 0
console.log('   行程行数 =', rowCount)
if (rowCount) console.log('   首行 =', String(tripRows[0]).slice(0, 100))
check('行程列表拿到后端数据', rowCount >= 1, `rows=${rowCount}`)
await shot('ui-trips-real-backend.png')

await ev(`location.hash = '#/app/mall'`)
await wait(2500)
const goods = await ev(`[...document.querySelectorAll('.goods')].length`)
console.log('   商品卡片数 =', goods)
check('商城商品来自后端（>=7）', Number(goods) >= 7, `goods=${goods}`)
await shot('ui-mall-real-backend.png')

// 真实 401：塞一个假 token 再刷新 —— 启动时 /auth/me 走真 axios 拿到 401，前端应把人送回登录页
await ev(`window.__carbonDebug.setToken('expired-token-ui-check')`)
await send('Page.navigate', { url: APP + '/#/app/points' })
await ev('location.reload()')
await wait(4500)
const after = String(await ev('location.hash'))
check('token 失效后被弹回登录（真实 401 链路）', after.startsWith('#/login'), after)
await shot('ui-401-redirect.png')

const failed = rows.filter((r) => !r.ok)
console.log(`\n结果：${rows.length - failed.length}/${rows.length} 通过`)
if (failed.length) {
  console.log('失败项：' + failed.map((f) => f.name).join('、'))
  process.exit(1)
}
ws.close()
