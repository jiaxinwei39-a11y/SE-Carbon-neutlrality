// 截取「规则发布变更原因」表单页（真实后端）用于 #13 / P10 证据
// 用法：node tools/capture-rule-reason.mjs <cdpPort> <appUrl> <outDir>
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const PORT = Number(process.argv[2] || 9451)
const APP = (process.argv[3] || 'http://127.0.0.1:5201').replace(/\/$/, '')
const OUT = process.argv[4] || 'docs/evidence/p10-rule-reason'
mkdirSync(OUT, { recursive: true })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = targets.find((t) => t.type === 'page')
if (!page) throw new Error('没有可用的页面目标')

const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((res, rej) => {
  ws.onopen = res
  ws.onerror = rej
})

let seq = 0
const pending = new Map()
ws.onmessage = (e) => {
  const msg = JSON.parse(e.data)
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg)
    pending.delete(msg.id)
  }
}
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = ++seq
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })

const ev = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (r.result?.exceptionDetails) return `EVAL_ERR:${r.result.exceptionDetails.text}`
  return r.result?.result?.value
}

const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(OUT, name), Buffer.from(r.result.data, 'base64'))
  console.log(`  📸 ${name}`)
}

const checks = []
const check = (name, ok, detail = '') => {
  checks.push({ name, ok, detail })
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? `  → ${detail}` : ''}`)
}

await send('Page.enable')
await send('Runtime.enable')

const goto = async (hash) => {
  const target = '#' + String(hash).replace(/^#?\/?/, '/')
  await ev(`location.hash = ${JSON.stringify(target)}; 'ok'`)
  await sleep(1400)
}

// 以管理员登录（真后端）
// 注意：CDP 初始目标可能是 about:blank，必须先导航到应用页，否则清存储后的 reload 会停在空白页。
await send('Page.navigate', { url: `${APP}/#/login` })
await sleep(4000)
await ev(`(() => { localStorage.clear(); sessionStorage.clear(); location.hash = '#/login'; location.reload(); return 'ok' })()`)
await sleep(6000)
await ev(`(() => {
  const set = (el, v) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(el, v)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }
  const inputs = Array.from(document.querySelectorAll('input'))
  const acc = document.querySelector('#account') || inputs[0]
  const pwd = document.querySelector('#password') || inputs[1]
  set(acc, 'admin')
  set(pwd, '123456')
  const btn = Array.from(document.querySelectorAll('button')).find((b) => b.innerText.trim() === '登录')
  if (btn) btn.click()
  return 'ok'
})()`)
await sleep(3200)
const afterLogin = await ev(`location.hash`)
check('管理员登录进入管理端', String(afterLogin).startsWith('#/admin'), String(afterLogin))

await goto('/admin/rules')
await sleep(1200)
const entry = await ev(`(() => { const b = Array.from(document.querySelectorAll('button')).find((x) => (x.innerText || '').includes('新增规则版本')); if (!b) return 'NOT_FOUND'; b.click(); return 'ok' })()`)
check('「新增规则版本」入口可点开', entry === 'ok', String(entry))
await sleep(900)

const formState = await ev(`(() => {
  const modal = document.querySelector('.modal.on')
  if (!modal) return { ok: false }
  const reason = modal.querySelector('#rule-reason')
  const label = reason ? (reason.closest('.field')?.querySelector('label')?.innerText || '') : ''
  const hint = reason ? (reason.closest('.field')?.querySelector('.hint')?.innerText || '') : ''
  return { ok: !!reason, label, hint, placeholder: reason?.placeholder || '', maxlength: reason?.maxLength }
})()`)
check(
  '表单有「变更原因」必填输入',
  formState.ok && /变更原因/.test(formState.label) && /审计/.test(formState.hint) && formState.maxlength === 100,
  `label=${formState.label} hint=${formState.hint} maxlength=${formState.maxlength}`,
)

// 先不填原因点保存，验证前端拦截
await ev(`(() => {
  const modal = document.querySelector('.modal.on')
  const btn = Array.from(modal.querySelectorAll('button')).find((b) => (b.innerText || '').includes('保存'))
  if (btn) btn.click()
  return 'ok'
})()`)
await sleep(700)
const blocked = await ev(`(() => {
  const modal = document.querySelector('.modal.on')
  return { stillOpen: !!modal, err: (modal?.querySelector('.err-msg')?.innerText || '').trim() }
})()`)
check('未填原因时被拦截且弹窗未关闭', blocked.stillOpen === true && /变更原因/.test(blocked.err), `err=${blocked.err}`)

// 填入原因，截图保留"填写好"的状态
await ev(`(() => {
  const el = document.querySelector('.modal.on #rule-reason')
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
  setter.call(el, 'P10 验收：步行方式因子保持 0.01，演示变更原因会写入审计日志（t_audit_log.reason）')
  el.dispatchEvent(new Event('input', { bubbles: true }))
  return 'ok'
})()`)
await sleep(600)
await shot('01-rule-reason-required-real.png')

const filled = await ev(`document.querySelector('.modal.on #rule-reason')?.value || ''`)
check('变更原因可填写', filled.length > 0, filled.slice(0, 30))

// 保存并以表格行的形式留证
await ev(`(() => {
  const modal = document.querySelector('.modal.on')
  const btn = Array.from(modal.querySelectorAll('button')).find((b) => (b.innerText || '').includes('保存'))
  if (btn) btn.click()
  return 'ok'
})()`)
await sleep(2200)
const saved = await ev(`(() => { const toast = document.querySelector('.toast.on')?.innerText || ''; return { toast, modalOpen: !!document.querySelector('.modal.on') } })()`)
check('保存成功并关闭弹窗', /已新增规则版本/.test(saved.toast) && saved.modalOpen === false, saved.toast)
await shot('02-rule-created-real.png')

// 发布后重新查看列表：必须能在页面上读回刚填的原因（评审 P2）
await sleep(1200)
const listState = await ev(`(() => {
  const rows = Array.from(document.querySelectorAll('table tbody tr'))
  const cells = Array.from(document.querySelectorAll('.reason-cell'))
  const texts = cells.map((c) => (c.innerText || '').trim())
  const fromRow = rows.map((tr) => (tr.innerText || '')).find((t) => t.includes('P10 验收：步行方式因子保持 0.01'))
  return { cellCount: cells.length, texts, matchedRow: !!fromRow, rowText: (fromRow || '').slice(0, 120) }
})()`)
check(
  '规则列表页能读回刚填的变更原因',
  listState.cellCount > 0 && listState.texts.some((x) => x.includes('P10 验收：步行方式因子保持 0.01')),
  `cells=${listState.cellCount} sample=${JSON.stringify(listState.texts.slice(0, 3))}`,
)
await shot('03-rule-list-reason-real.png')

const summary = { app: APP, at: new Date().toISOString(), checks }
writeFileSync(join(OUT, 'summary.json'), JSON.stringify(summary, null, 2))
const failed = checks.filter((c) => !c.ok).length
console.log(`\n结果：${checks.length - failed}/${checks.length} 通过`)
ws.close()
process.exit(failed === 0 ? 0 : 1)
