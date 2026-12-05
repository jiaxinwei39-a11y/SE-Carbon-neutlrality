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

let backendUp = true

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

  // 取证开关：/__ctl/off 让后续 /api 一律 502（模拟后端/网关不可用），/__ctl/on 恢复。
  // 页面不需要刷新，已登录的会话仍然有效，正好用来截"请求失败"的界面。
  if (url.pathname === '/__ctl/off') {
    backendUp = false
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ ok: true, backendUp }))
    return
  }
  if (url.pathname === '/__ctl/on') {
    backendUp = true
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ ok: true, backendUp }))
    return
  }

  if (url.pathname.startsWith('/api/')) {
    if (!backendUp) {
      // 故意和"上游连不上"同形状：JSON + code=-1 + 开发者字符串。
      // 前端不能用"有没有 message"判断该不该展示，否则这里就会把原始错误透给用户。
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ code: -1, message: 'proxy failed: connect ECONNREFUSED 127.0.0.1:8082', data: null }))
      return
    }
    const target = API + url.pathname + url.search
    const body = []
    for await (const chunk of req) body.push(chunk)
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
      res.writeHead(upstream.status, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(text)
    } catch (e) {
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
