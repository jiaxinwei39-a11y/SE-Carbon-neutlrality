# 真实后端验收矩阵（Issue #11 收口证据）

- 执行人：前端（Yeal-cline），代高泽汇总
- 前端固定 SHA：`main@9af529d`
- 后端源码：`main@064302e` 的 `gts-backend/`（本地隔离构建，非公网部署）
- 环境：Windows 10 / JDK 21.0.13.1+2 (Temurin) / Maven 3.9.9 / MySQL **8.0.28**（结构版本 V1–V4）/ Spring Boot `server.port=8082`、`context-path=/api`
- Base URL：`http://127.0.0.1:8082/api`
- 生成时间：2026-12-06T05:12:59.834Z
- 脚本：`tools/acceptance-matrix.mjs`（`node tools/acceptance-matrix.mjs http://127.0.0.1:8082/api docs/evidence/api-acceptance-20261206`）
- 本次账号：`13933979835`（用户 U4FEB9259）；行程 `TR202612061313004931114`；订单 `RO202612061313007405446`
- **结果：18/18 通过，耗时 1014ms**

## 一、请求层矩阵（对应"注册→登录→上报→详情→余额/流水"闭环）

| # | 步骤 | 输入 | 期望 | 实际 | 结果 |
| --- | --- | --- | --- | --- | --- |
| 1 | 会话：未带 token 访问 | `GET /auth/me` | 401 + 40100 | 401 + 40100 | ✅ |
| 2 | 注册 | `POST /auth/register phone=13933979835` | 200 + code 0 + token/user | 200 + 0 | ✅ |
| 3 | 登录（注册密码） | `POST /auth/login account=13933979835` | 200 + code 0 | 200 + 0 | ✅ |
| 4 | 上报行程（幂等键） | `POST /trips 10km 公交 + Idempotency-Key` | 200 + 减排 1.5kg + 15 分 + 服务端 tripId | 200 1.5kg/15分 TR202612061313004931114 | ✅ |
| 5 | 同键同输入重放 | `再次 POST /trips（同 key 同 body）` | 返回同一 tripId | 200 TR202612061313004931114 | ✅ |
| 6 | 同键异输入拒绝 | `同 key + 里程改成 11km` | 409 + 40904 | 409 + 40904 | ✅ |
| 7 | 核算详情（规则快照） | `GET /trips/TR202612061313004931114` | base 0.2 / mode 0.05 / ratio 10 + ruleVersion | base=0.2 mode=0.05 ratio=10 rule=R-2026-11 | ✅ |
| 8 | 账户余额 | `GET /points/account` | balance 15 | balance=15 | ✅ |
| 9 | 流水与行程关联 | `GET /points/flows` | 1 条 EARN + refId=tripId + 金额 15 | total=1 type=EARN amount=15 | ✅ |
| 10 | 跨用户隔离 | `B 账号读 A 的行程` | 404 + 40401 | 404 + 40401 | ✅ |
| 11 | 无效令牌拒绝（接口层） | `无效令牌访问账户` | 401 + 40100 | 401 + 40100 | ✅ |
| 12 | 积分累计 | `再加 4×20km 公交` | balance 135 | balance=135 | ✅ |
| 13 | 兑换 | `POST /mall/orders 有机咖啡券 60 分` | 200 + 订单号 | 200 RO202612061313007405446 | ✅ |
| 14 | 兑换同键重放只扣一次 | `同 key 同 body 再兑换` | 同一订单号 + 余额只扣一次 | order=RO202612061313007405446 balance=75 | ✅ |
| 15 | 兑换同键异输入拒绝 | `同 key + 数量改 2` | 409 + 40904 | 409 + 40904 | ✅ |
| 16 | 管理员取消返还 | `POST /admin/orders/{id}/cancel` | CANCELLED + 余额回到 135 | CANCELLED balance=135 | ✅ |
| 17 | 重复取消不二次返还 | `同订单再取消一次` | 返回原单 + 余额仍 135 | CANCELLED balance=135 | ✅ |
| 18 | 用户无权取消 | `普通用户调管理员取消接口` | 403 + 40301 | 403 + 40301 | ✅ |

要点：
- 幂等键走 `Idempotency-Key` 请求头；**同键同输入**返回同一 `tripId`/`orderId` 且不重复计分，**同键异输入**（改里程 / 改数量）返回 `409 + 40904`。
- 核算在服务端完成：10km 公交按规则表得 `1.5kg / 15 分`，详情带回 `baseFactor=0.2 / modeFactor=0.05 / pointsRatio=10 / ruleVersion` 快照。
- 跨用户隔离：B 账号读 A 的行程 → `404 + 40401`（不是返回别人的数据）。
- 会话失效：无效令牌 → `401 + 40100`（**接口层**结论；"页面跳登录 + 带 redirect"的导航证据见第三节 `ui-401-redirect.png`，两者分开取证、互不代替）。

## 二、数据库层证据（`db-evidence.txt`，原样摘录）

```
mysql_version
8.0.28
version
V1
V2
V3
V4
id	user_id	phone	nickname
5	U4FEB9259	13933979835	验收矩阵
id	user_id	client_trip_id	mode	distance_km	reduction_kg	awarded_points	base_factor	mode_factor	points_ratio	rule_version
4	5	mtx-trip-1796533979835	BUS	10.000000000	1.500000000	15	0.200000000	0.050000000	10.000000000	R-2026-11
5	5	mtx-trip-1796533979835-fill-0	BUS	20.000000000	3.000000000	30	0.200000000	0.050000000	10.000000000	R-2026-11
6	5	mtx-trip-1796533979835-fill-1	BUS	20.000000000	3.000000000	30	0.200000000	0.050000000	10.000000000	R-2026-11
7	5	mtx-trip-1796533979835-fill-2	BUS	20.000000000	3.000000000	30	0.200000000	0.050000000	10.000000000	R-2026-11
8	5	mtx-trip-1796533979835-fill-3	BUS	20.000000000	3.000000000	30	0.200000000	0.050000000	10.000000000	R-2026-11
user_id	balance	total_earned	total_spent	trip_count	total_reduction_kg	last_seq
5	135	135	0	5	13.500000000	7
id	user_id	account_seq	type	amount	balance_after	ref_type	ref_id
4	5	1	EARN	15	15	TRIP	TR202612061313004931114
5	5	2	EARN	30	45	TRIP	TR202612061313006222812
6	5	3	EARN	30	75	TRIP	TR202612061313006371557
7	5	4	EARN	30	105	TRIP	TR202612061313006533552
8	5	5	EARN	30	135	TRIP	TR202612061313006723535
9	5	6	SPEND	-60	75	ORDER	RO202612061313007405446
10	5	7	REVERSE	60	135	ORDER	RO202612061313007405446
id	order_id	user_id	product_name	quantity	unit_points	total_points	status	cancel_reason	request_id
1	RO202612061313007405446	5	有机咖啡券	1	60	60	CANCELLED	验收矩阵：取消并返还	mtx-order-1796533979835
dup_client_trip_id_groups
0
dup_request_id_groups
0
ledger_break
0
```

可核对的四点：
1. `t_trip` 里 5 行都带 **规则快照**（`base_factor/mode_factor/points_ratio/rule_version`），改规则不影响历史；
2. `t_point_ledger.account_seq` **1..7 连续无断号**，含 `EARN×5 → SPEND → REVERSE`，且 `balance_after` 逐笔自洽（15/45/75/105/135/75/135）；
3. `t_point_account.balance = 135 = SUM(ledger.amount)`，`last_seq = 7`；
4. 唯一约束兜底生效：`dup_client_trip_id_groups = 0`、`dup_request_id_groups = 0`、`ledger_break = 0`（余额与流水合计无差异）。

## 三、页面层证据

| 场景 | 证据 |
| --- | --- |
| 会话失效后跳登录并带 `redirect` | `frontend/docs/evidence/ui-401-redirect.png`（实测跳 `#/login?redirect=/app/points`） |
| 真实后端首页/行程/商城 | `ui-home-real-backend.png`、`ui-trips-real-backend.png`、`ui-mall-real-backend.png`（42 分 / 3 条行程 / 7 件商品） |
| 兑换确认、确认发放、失败态 | `docs/evidence/acceptance-20261205/`（01–14 张 + `failure-summary.json`，13/13、6/6、7/7、25/25） |

## 四、脱敏说明（PR #52 复审意见）

- `docs/evidence/` 下归档日志里的历史会话令牌与 `Authorization` 头已统一替换为 `<REDACTED-TOKEN>` / `<REDACTED>`，**状态码、业务码、用例结果与账号编号照常保留**，可追溯性不受影响；
- 涉及文件：`smoke-flow-20261130-1530.txt`（1 处）、`smoke-flow-20261130-1531.txt`（2 处），已用 `frontend/tools/redact-evidence.mjs` 处理并复核剩余 0 处；
- 被记录的令牌属于 2026-11-30 那台测试后端（`10.111.127.178:8082`）。该地址从当前这台机器不可达（ARP 有主机、TCP 无响应），**无法由前端调用其登出接口让会话失效**，已请后端同学作废这批会话或直接重置测试库。

## 五、覆盖与边界

**已覆盖**：注册、登录（用注册密码回登）、上报（幂等键）、核算详情快照、余额/流水、跨用户隔离、会话失效、同键重试、同键异输入拒绝、管理员取消与只返还一次、用户越权 403、失败态（502/断网/15s 超时）与恢复。

**未覆盖（如实说明）**：公网/远程后端（郭浚文的 `10.111.127.178:8082` 已不可达，本次用同版本源码本地隔离构建）；DNS 层断网；#14 独立复核。

## 六、复现

```powershell
# 1) 起 MySQL（数据目录与工具链见 README 的"本机隔离后端"一节）
# 2) 起后端：java -jar gts-backend-1.0.0.jar --server.port=8082
node tools/acceptance-matrix.mjs http://127.0.0.1:8082/api docs/evidence/api-acceptance-20261206
```
