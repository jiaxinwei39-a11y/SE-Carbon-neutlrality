import { readFileSync, writeFileSync } from 'node:fs'

const DIR = 'docs/evidence/api-acceptance-20261206'
const m = JSON.parse(readFileSync(`${DIR}/matrix.json`, 'utf8'))
const db = readFileSync(`${DIR}/db-evidence.txt`, 'utf8').trim()

const rows = m.rows
  .map((r, i) => `| ${i + 1} | ${r.step} | \`${r.input}\` | ${r.expected} | ${r.actual} | ${r.ok ? '✅' : '❌'} |`)
  .join('\n')

const md = `# 真实后端验收矩阵（Issue #11 收口证据）

- 执行人：前端（Yeal-cline），代高泽汇总
- 前端固定 SHA：\`main@9af529d\`
- 后端源码：\`main@064302e\` 的 \`gts-backend/\`（本地隔离构建，非公网部署）
- 环境：Windows 10 / JDK 21.0.13.1+2 (Temurin) / Maven 3.9.9 / MySQL **8.0.28**（结构版本 V1–V4）/ Spring Boot \`server.port=8082\`、\`context-path=/api\`
- Base URL：\`${m.baseUrl}\`
- 生成时间：${m.generatedAt}
- 脚本：\`tools/acceptance-matrix.mjs\`（\`node tools/acceptance-matrix.mjs ${m.baseUrl} ${DIR}\`）
- 本次账号：\`${m.user.phone}\`（用户 ${m.user.id}）；行程 \`${m.tripId}\`；订单 \`${m.orderId}\`
- **结果：${m.passed}/${m.total} 通过，耗时 ${m.durationMs}ms**

## 一、请求层矩阵（对应"注册→登录→上报→详情→余额/流水"闭环）

| # | 步骤 | 输入 | 期望 | 实际 | 结果 |
| --- | --- | --- | --- | --- | --- |
${rows}

要点：
- 幂等键走 \`Idempotency-Key\` 请求头；**同键同输入**返回同一 \`tripId\`/\`orderId\` 且不重复计分，**同键异输入**（改里程 / 改数量）返回 \`409 + 40904\`。
- 核算在服务端完成：10km 公交按规则表得 \`1.5kg / 15 分\`，详情带回 \`baseFactor=0.2 / modeFactor=0.05 / pointsRatio=10 / ruleVersion\` 快照。
- 跨用户隔离：B 账号读 A 的行程 → \`404 + 40401\`（不是返回别人的数据）。
- 会话失效：无效令牌 → \`401 + 40100\`（**接口层**结论；"页面跳登录 + 带 redirect"的导航证据见第三节 \`ui-401-redirect.png\`，两者分开取证、互不代替）。

## 二、数据库层证据（\`db-evidence.txt\`，原样摘录）

\`\`\`
${db}
\`\`\`

可核对的四点：
1. \`t_trip\` 里 5 行都带 **规则快照**（\`base_factor/mode_factor/points_ratio/rule_version\`），改规则不影响历史；
2. \`t_point_ledger.account_seq\` **1..7 连续无断号**，含 \`EARN×5 → SPEND → REVERSE\`，且 \`balance_after\` 逐笔自洽（15/45/75/105/135/75/135）；
3. \`t_point_account.balance = 135 = SUM(ledger.amount)\`，\`last_seq = 7\`；
4. 唯一约束兜底生效：\`dup_client_trip_id_groups = 0\`、\`dup_request_id_groups = 0\`、\`ledger_break = 0\`（余额与流水合计无差异）。

## 三、页面层证据

| 场景 | 证据 |
| --- | --- |
| 会话失效后跳登录并带 \`redirect\` | \`frontend/docs/evidence/ui-401-redirect.png\`（实测跳 \`#/login?redirect=/app/points\`） |
| 真实后端首页/行程/商城 | \`ui-home-real-backend.png\`、\`ui-trips-real-backend.png\`、\`ui-mall-real-backend.png\`（42 分 / 3 条行程 / 7 件商品） |
| 兑换确认、确认发放、失败态 | \`docs/evidence/acceptance-20261205/\`（01–14 张 + \`failure-summary.json\`，13/13、6/6、7/7、25/25） |

## 四、脱敏说明（PR #52 复审意见）

- \`docs/evidence/\` 下归档日志里的历史会话令牌与 \`Authorization\` 头已统一替换为 \`<REDACTED-TOKEN>\` / \`<REDACTED>\`，**状态码、业务码、用例结果与账号编号照常保留**，可追溯性不受影响；
- 涉及文件：\`smoke-flow-20261130-1530.txt\`（1 处）、\`smoke-flow-20261130-1531.txt\`（2 处），已用 \`frontend/tools/redact-evidence.mjs\` 处理并复核剩余 0 处；
- 被记录的令牌属于 2026-11-30 那台测试后端（\`10.111.127.178:8082\`）。该地址从当前这台机器不可达（ARP 有主机、TCP 无响应），**无法由前端调用其登出接口让会话失效**，已请后端同学作废这批会话或直接重置测试库。

## 五、覆盖与边界

**已覆盖**：注册、登录（用注册密码回登）、上报（幂等键）、核算详情快照、余额/流水、跨用户隔离、会话失效、同键重试、同键异输入拒绝、管理员取消与只返还一次、用户越权 403、失败态（502/断网/15s 超时）与恢复。

**未覆盖（如实说明）**：公网/远程后端（郭浚文的 \`10.111.127.178:8082\` 已不可达，本次用同版本源码本地隔离构建）；DNS 层断网；#14 独立复核。

## 六、复现

\`\`\`powershell
# 1) 起 MySQL（数据目录与工具链见 README 的"本机隔离后端"一节）
# 2) 起后端：java -jar gts-backend-1.0.0.jar --server.port=8082
node tools/acceptance-matrix.mjs http://127.0.0.1:8082/api docs/evidence/api-acceptance-20261206
\`\`\`
`

writeFileSync(`${DIR}/README.md`, md)
console.log('README.md written, rows =', rows.split('\n').length)
