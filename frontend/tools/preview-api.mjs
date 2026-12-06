/**
 * 静态服务 + /api 反代（给"在浏览器里连真后端"取证用）
 *
 *   set VITE_DATA_SOURCE=api && npm run build
 *   node tools/preview-api.mjs 5199 http://10.111.127.178:8082
 *   浏览器打开 http://127.0.0.1:5199/#/login
 *
 * 这样页面和接口同源，不用改后端 CORS，也不依赖 vite dev server。
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'

const PORT = Number(process.argv[2] || 5199)
const API = (process.argv[3] || 'http://10.111.127.178:8082').replace(/\/$/, '')
const ROOT = path.resolve('dist')

// 取证开关的四种状态（缺省 on）：
//   on    → 正常反代
//   off   → 502 + JSON（模拟网关/上游不可用，页面应显示中文提示 + 重试）
//   reset → 直接掐断连接（模拟网络中断，axios 拿不到 response，status===0）
//   slow  → 先把请求挂住 SLOW_MS，再反代（触发 axios 15s 超时，status===0）
let mode = 'on'
let slowMs = 20000

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`)

  // 取证开关：/__ctl/off|reset|slow|on 切换 /api 的失败方式。
  // 页面不需要刷新，已登录的会话仍然有效，正好用来截"请求失败"的界面。
  if (url.pathname.startsWith('/__ctl/')) {
    const next = url.pathname.slice('/__ctl/'.length)
    if (next === 'slow' && url.searchParams.get('ms')) slowMs = Number(url.searchParams.get('ms'))
    if (['on', 'off', 'reset', 'slow'].includes(next)) mode = next
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ ok: true, mode, slowMs }))
    return
  }

  if (url.pathname.startsWith('/api/')) {
    if (mode === 'off') {
      // 故意和"上游连不上"同形状：JSON + code=-1 + 开发者字符串。
      // 前端不能用"有没有 message"判断该不该展示，否则这里就会把原始错误透给用户。
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ code: -1, message: 'proxy failed: connect ECONNREFUSED 127.0.0.1:8082', data: null }))
      return
    }
    if (mode === 'reset') {
      // 网络层直接断：客户端收到 socket hang up，axios 没有 response → status === 0。
      // 注意：销毁 socket 会让 req 的异步迭代抛 "aborted"，必须吞掉，否则整个代理进程会崩。
      req.on('error', () => {})
      req.socket.destroy()
      return
    }
    if (mode === 'slow') {
      await new Promise((r) => setTimeout(r, slowMs))
      if (req.destroyed || res.writableEnded) return
    }
    const target = API + url.pathname + url.search
    const body = []
    try {
      for await (const chunk of req) body.push(chunk)
    } catch {
      // 客户端在读取请求体期间断开（超时/取消），没有可回写的东西
      return
    }
    try {
      const upstream = await fetch(target, {
        method: req.method,
        headers: {
          'Content-Type': req.headers['content-type'] || 'application/json',
          ...(req.headers.authorization ? { Authorization: req.headers.authorization } : {}),
          ...(req.headers['idempotency-key'] ? { 'Idempotency-Key': req.headers['idempotency-key'] } : {}),
        },
        body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(body),
      })
      const text = await upstream.text()
      if (res.writableEnded || res.destroyed) return
      res.writeHead(upstream.status, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(text)
    } catch (e) {
      if (res.writableEnded || res.destroyed) return
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ code: -1, message: 'proxy failed: ' + e.message, data: null }))
    }
    return
  }

  let file = path.join(ROOT, url.pathname)
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    file = path.join(ROOT, 'index.html') // SPA 回退
  }
  const ext = path.extname(file).toLowerCase()
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' })
  fs.createReadStream(file).pipe(res)
})

server.listen(PORT, '127.0.0.1', () => console.log(`preview on http://127.0.0.1:${PORT}  → /api = ${API}`))
