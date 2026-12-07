// 真后端验证「刷分防护」三条：同路线重复 / 速度不合理 / 未来时间，外加一条合规行程
// 用法：node tools/verify-antifarm.mjs <base>
const BASE = (process.argv[2] || 'http://127.0.0.1:8082/api').replace(/\/$/, '')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const call = async (method, path, body, token, extra = {}) => {
  const headers = { 'Content-Type': 'application/json', ...extra }
  if (token) headers.Authorization = `Bearer ${token}`
  const r = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) })
  const text = await r.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* ignore */ }
  return { status: r.status, code: json?.code, msg: json?.message, data: json?.data }
}

let fail = 0
const check = (name, ok, detail) => {
  if (!ok) fail++
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? '  → ' + detail : ''}`)
}

const login = await call('POST', '/auth/login', { account: '13800138000', password: '123456' })
const token = login.data?.token
check('演示账号登录', !!token, `status=${login.status}`)

const iso = (d) => d.toISOString().slice(0, 19)
const mk = (key, body) => call('POST', '/trips', { clientTripId: key, ...body }, token, { 'Idempotency-Key': key })

const day = 3 * 24 * 60 * 60 * 1000
const base = Date.now() - day
// 每次运行用不同的起终点，避免上一轮留下的行程触发"同路线同时段重复"（脚本要可重复执行）
const tag = String(Date.now()).slice(-6)

// ① 同路线同时段重复
const t1 = await mk('af-1-' + Date.now(), {
  mode: 'BUS', distanceKm: 20, startPlace: `防刷起点-${tag}`, endPlace: `防刷终点-${tag}`,
  startTime: iso(new Date(base - 30 * 60 * 1000)), endTime: iso(new Date(base)),
})
check('第一次合规上报成功', t1.status === 200, `status=${t1.status} trip=${t1.data?.tripId}`)
const t2 = await mk('af-2-' + Date.now(), {
  mode: 'BUS', distanceKm: 20, startPlace: `防刷起点-${tag}`, endPlace: `防刷终点-${tag}`,
  startTime: iso(new Date(base - 30 * 60 * 1000)), endTime: iso(new Date(base)),
})
check('同路线同时间换幂等键再报 → 40911', t2.status === 409 && t2.code === 40911, `status=${t2.status} code=${t2.code} msg=${t2.msg}`)

// ② 速度不合理（步行 20km / 1 分钟）
const fast = await mk('af-fast-' + Date.now(), {
  mode: 'WALK', distanceKm: 20, startPlace: `速度起点-${tag}`, endPlace: `速度终点-${tag}`,
  startTime: iso(new Date(base - 60 * 1000)), endTime: iso(new Date(base)),
})
check('步行 20km / 1 分钟 → 40910', fast.status === 409 && fast.code === 40910, `status=${fast.status} code=${fast.code} msg=${fast.msg}`)

// ③ 未来时间（必须带 Z：不带时区的串后端按 Asia/Shanghai 解释，会被当成过去）
const future = await mk('af-future-' + Date.now(), {
  mode: 'BUS', distanceKm: 10, startPlace: `未来起点-${tag}`, endPlace: `未来终点-${tag}`,
  startTime: new Date(Date.now() + 3600000).toISOString(),
  endTime: new Date(Date.now() + 5400000).toISOString(),
})
check('未来时段上报 → 40011', future.status === 400 && future.code === 40011, `status=${future.status} code=${future.code} msg=${future.msg}`)

// ④ 合规行程仍然能过
const okTrip = await mk('af-ok-' + Date.now(), {
  mode: 'BUS', distanceKm: 20, startPlace: `合规起点-${tag}`, endPlace: `合规终点-${tag}`,
  startTime: iso(new Date(base - 30 * 60 * 1000)), endTime: iso(new Date(base)),
})
check('合规行程仍正常发 30 分', okTrip.status === 200 && Number(okTrip.data?.awardedPoints) === 30, `status=${okTrip.status} points=${okTrip.data?.awardedPoints}`)

await sleep(200)
console.log(fail === 0 ? '结果：全部通过' : `结果：${fail} 项失败`)
process.exit(fail === 0 ? 0 : 1)
