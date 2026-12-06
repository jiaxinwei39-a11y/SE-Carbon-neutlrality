# P10 规则发布「变更原因」证据（2026-12-06）

对应 Issue #13 最后一项：**规则发布变更原因**（验收口径：规则版本发布必须记录变更原因，可事后追溯；
原状态为"缺少 reason 字段，需产品口径：本期补 或 降 P1"）。本轮按**本期补**实现，前端 + 后端 + 落库三层都验过。

## 一、环境

| 项 | 值 |
| --- | --- |
| 前端 | `carbon-app`（Vue3 + TS），api 模式构建 `dist/`，经 `tools/preview-api.mjs` 同源反代 |
| 后端 | 本机隔离 Spring Boot 4.1.2（Java 21），源码 `main@2ff5294` + 本轮 3 个 java 文件改动 |
| 数据库 | MySQL 8.0.28 便携版，库 `gts`，结构版本 V4 |
| 启动 | `mysqld --datadir=local-backend\data --port=3306` → `java -jar target/gts-backend-1.0.0.jar --server.port=8082` → `node tools/preview-api.mjs 5201 http://127.0.0.1:8082` |

## 二、改了什么

**前端**

- `src/views/admin/RulesView.vue`：新增「变更原因」必填输入（`#rule-reason`，`maxlength=100`），
  hint 写明"必填，写入审计日志（t_audit_log.reason）供事后追溯；不超过 100 字"；
  提交前校验非空与长度，payload 带 `reason`。
- `src/api/admin.ts`：`CreateRulePayload` 增 `reason: string`。
- `src/types/index.ts`：`CarbonRule` 增可选 `changeReason?: string`（列表接口不保证返回）。
- `src/api/mock.ts`：`POST /admin/rules` 同样校验 `reason`（空 / 超 100 字 → `40000`），
  并写入 mock 的审计数组，新增只读 `GET /_debug/audit` 供 e2e 断言。

**后端**

- `AdminDto.RuleCreateRequest` 增 `String reason`；`AdminDto.CarbonRuleVo` 增 `String changeReason`（把原因返回给页面）。
- `RuleService.create()`：`reason` 去空白后为空 → `PARAM_INVALID 400/40000`「请填写变更原因（会写入审计日志，供事后追溯）」；
  按 `codePointCount > 100` 拒绝。
- `RuleService.createInTx()`：审计从硬编码「新增规则版本」改为**记录用户填写的原因**；
  收口旧版本那条 `UPDATE` 的 reason 追加「变更原因：…」，使区间收口也有据可查。
- `AdminRepository.insertRule()` 增 `changeReason` 参数，写 `t_carbon_rule.change_reason`（原来硬编码「运营管理员新增规则版本」）；
  `RuleRow`/`RULE_ROW`/三处 `SELECT` 都补 `change_reason`，`RuleService.toVo` 一并返回。

**前端（第二轮补充：发布后可查看）**

- `src/views/admin/RulesView.vue`：生效版本表与历史版本表都新增「变更原因」列（`.reason-cell`，超长省略、`title` 显示全文，空值显示 `—`）。
- `src/styles/components.css`：`.reason-cell { max-width:220px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }`。

## 三、实测结果

### 3.1 接口层（`scripts/smoke-rule-reason.mjs`，原始输出见 `api-smoke.txt`）

| 用例 | 期望 | 实际 |
| --- | --- | --- |
| 管理员登录 | 200 / code 0 | ✅ |
| 缺 `reason` | 400 / 40000，消息含「变更原因」 | ✅ `请填写变更原因（会写入审计日志，供事后追溯）` |
| `reason` 全空白 | 400 | ✅ |
| `reason` 101 字 | 400，提示 100 字上限 | ✅ |
| 带 `reason` 发布 | 200 / code 0，返回服务端生成的 `ruleId` | ✅ `R-20261206152635157-844-BUS` |
| 发布后列表读回原因 | `GET /admin/rules` 中该 `ruleId` 的 `changeReason` 含提交文本 | ✅ `changeReason=P10 验收：把步行方式因子调到 0.01（…）` |

### 3.2 数据库留痕（`db-audit.txt`）

```text
biz_type: CARBON_RULE    biz_id: R-20261206144114059-599-WALK    action: CREATE
reason:   P10 验收：把步行方式因子调到 0.01（mxbh3jnl）
created_at: 2026-12-06 14:41:14.060

biz_type: CARBON_RULE    biz_id: R-20261206143803451-761-WALK    action: UPDATE
reason:   新版本生效，结束旧区间（变更原因：P10 验收：把步行方式因子调到 0.01（mxbh3jnl））
```

即：新版本发布记 `CREATE`，旧版本收口记 `UPDATE`，两条都带同一条变更原因，可与 `t_carbon_rule` 的
`effective_to` 相互印证。

### 3.3 页面层（`tools/capture-rule-reason.mjs`，7/7 通过）

| 断言 | 实测 |
| --- | --- |
| 管理员进入管理端 | `#/admin/dashboard` |
| 「新增规则版本」入口可点开 | ✅ |
| 表单有「变更原因」必填输入 | `label=变更原因*`、`hint=必填，写入审计日志（t_audit_log.reason）…`、`maxlength=100` |
| 未填原因时被拦截且弹窗不关闭 | `err=请填写变更原因（会写入审计日志，供事后追溯）` |
| 填写原因后保存成功 | `已新增规则版本 R-20261206152635157-844-BUS，旧版本自动归档` |
| **发布后再看列表能读回原因** | `.reason-cell` 共 9 个，首条即本次填写文本 |

截图：`01-rule-reason-required-real.png`（必填校验）、`02-rule-created-real.png`（发布成功 + 生效区间收口）、
`03-rule-list-reason-real.png`（列表「变更原因」列读回刚填的原因）。

### 3.4 回归

- `npm run typecheck` 通过。
- `npm run build:single` → `324.46 kB / gzip 108.65 kB`。
- Mock 链路 `node e2e.mjs` → **147/147**（新增 3 条：原因必填拦截、原因写入审计可查、列表读回原因）。
- 真后端管理端回归 `scripts/smoke-admin.mjs` → **31/31**（所有规则用例已补 `reason`，原 `40907` / `40909` / `40011` 分支仍命中，原始输出见 `smoke-admin-regression.txt`）。

### 3.5 独立 QA 脚本复核（`gts-backend/scripts/qa/independent_qa.py`，`qa-tc17.txt`）

`independent_qa.py` 是李金平（#14）的独立验收脚本，不在前端仓库里，本轮一并把它的两处规则调用补上 `reason`：
`L933`（QA-TC17.2 追溯拒绝）与 `L941`（QA-TC17.3 未来版本）。

在补丁后的后端上按脚本同样口径复核（`node tools/qa-tc17-check.mjs`）：

| 用例 | 期望 | 实测 |
| --- | --- | --- |
| 不传 `reason`（旧脚本的行为） | 400 / 40000 | ✅ `请填写变更原因（会写入审计日志，供事后追溯）` |
| QA-TC17.2 过去时间 + reason | 409 / 40909 | ✅ `规则不能追溯生效：生效时间必须不早于当前时间` |
| QA-TC17.3 未来版本 + reason | 200 / code 0 | ✅ `ruleId=R-20261206154047044-199-BUS` |
| 旧行程 `TR202611080001` 快照 | ratio 10 / `R-2026-11` | ✅ `ratio=10 ver=R-2026-11 modeFactor=0.05` |
| 列表读回本次原因 | 含 `QA-TC17.3` 文本 | ✅ |

**契约调用方顺查**（`/admin/rules` 的 POST 处）：`frontend/scripts/smoke-admin.mjs`（7 处，已补）、
`frontend/e2e.mjs`（5 处，已补）、`gts-backend/scripts/qa/independent_qa.py`（2 处，本轮补）；
其余命中均为 `GET /admin/rules` 或文档示例，无需改动。

### 3.6 基于 main 版本打补丁（不再回退既有用例，`qa-affected.txt`）

上一轮提交的 `independent_qa.py` 取自较早快照，误把 main 上已合入的三处改进回退了。本轮改为：
**以 `main` 的当前版本为基线**（`sha bba1b22`，1207 行 / 63,953 字节），只插入两行 `reason`，
其余保持不变。行级 diff 见 `qa-diff.txt`：**删除 2 行、新增 4 行，全部落在 TC17.2 / TC17.3 两个
`POST /admin/rules` 的请求体里**（把原来一行收尾拆成"参数行 + reason 行 + 收尾"），
其余 1205 行逐行相同，没有删除任何既有用例或其运行入口。

```diff
--- main
+++ branch
-                        "effectiveFrom": "2026-11-01T00:00:00"}, token=adm)
+                        "effectiveFrom": "2026-11-01T00:00:00",
+                        "reason": "QA-TC17.2：验证规则禁止追溯生效"}, token=adm)
-                        "modeFactor": 0.05, "pointsRatio": 20, "effectiveFrom": fut}, token=adm)
+                        "modeFactor": 0.05, "pointsRatio": 20, "effectiveFrom": fut,
+                        "reason": "QA-TC17.3：新增未来生效版本验证旧快照不变"}, token=adm)
```

被回退、现已恢复并实测的三处（`node tools/qa-affected-a.mjs` / `qa-affected-b.mjs`）：

| 受影响用例 | main 上的写法 | 本轮实测 |
| --- | --- | --- |
| 地铁因子边界（0.03） | `Decimal(str(...rules.mode_factor))` 推导期望 | 10km 地铁 → `reduction=1.7`、`points=17`，快照 `modeFactor=0.03 / ratio=10` ✅ |
| `qa-tc23_quantity_decimal` | 运行入口保留 | 兑换 `quantity: 1.5` → `HTTP400 code=40000 兑换数量须为正整数`，失败前后订单数 `0 → 0` ✅ |
| 对账 ACCOUNT 期望值 | 按注入前余额 `before_bal` 推导 | 注入 `+100` 后：`expected=60`（注入前余额）、`actual=160`、`objectId=U001` ✅（随后已把余额恢复成 60，`balance == ledger_sum`） |

## 四、覆盖与边界

- 覆盖：必填校验（前端 + 服务端各一层）、长度上限、发布成功、原因落 `t_carbon_rule.change_reason`、
  发布后在规则列表**读回原因**（同一 `ruleId`，页面与接口各验一次）、审计 `CREATE` 与区间收口 `UPDATE` 两条留痕、页面交互与截图。
- 历史数据：本次改动前的旧规则 `change_reason` 仍是历史固定文案（如「课程模拟初版参数」「运营管理员新增规则版本」），
  按验收口径**允许历史规则没有原因**，不做回填。
- 边界：本机隔离环境，非公网部署；未做规则审计的**查询页面**（当前证据是数据库直查 + 规则列表读回）；
  用户启停、商品图片上传仍按既有范围属 P1。

## 五、复现

```bash
# 1) 起依赖（MySQL → 后端 → 同源代理）
node tools/preview-api.mjs 5203 http://127.0.0.1:8082

# 2) 接口层（7 项，含列表读回原因）
node scripts/smoke-rule-reason.mjs http://127.0.0.1:8082/api

# 3) 管理端回归（31 项，验证补 reason 后 40907/40909/40011 仍命中）
node scripts/smoke-admin.mjs http://127.0.0.1:8082/api

# 4) 数据库留痕
mysql -h127.0.0.1 -P3306 -uroot gts -e "SELECT rule_id, mode, status, change_reason FROM t_carbon_rule ORDER BY id DESC LIMIT 5\G"
mysql -h127.0.0.1 -P3306 -uroot gts -e "SELECT biz_type, biz_id, action, reason FROM t_audit_log ORDER BY id DESC LIMIT 4\G"

# 5) 页面截图（需先起无头 Chrome）
node tools/capture-rule-reason.mjs 9463 http://127.0.0.1:5203 docs/evidence/p10-rule-reason
```
