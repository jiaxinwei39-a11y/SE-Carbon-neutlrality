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

- `AdminDto.RuleCreateRequest` 增 `String reason`。
- `RuleService.create()`：`reason` 去空白后为空 → `PARAM_INVALID 400/40000`「请填写变更原因（会写入审计日志，供事后追溯）」；
  按 `codePointCount > 100` 拒绝。
- `RuleService.createInTx()`：审计从硬编码「新增规则版本」改为**记录用户填写的原因**；
  收口旧版本那条 `UPDATE` 的 reason 追加「变更原因：…」，使区间收口也有据可查。

## 三、实测结果

### 3.1 接口层（`scripts/smoke-rule-reason.mjs`，原始输出见 `api-smoke.txt`）

| 用例 | 期望 | 实际 |
| --- | --- | --- |
| 管理员登录 | 200 / code 0 | ✅ |
| 缺 `reason` | 400 / 40000，消息含「变更原因」 | ✅ `请填写变更原因（会写入审计日志，供事后追溯）` |
| `reason` 全空白 | 400 | ✅ |
| `reason` 101 字 | 400，提示 100 字上限 | ✅ |
| 带 `reason` 发布 | 200 / code 0，返回服务端生成的 `ruleId` | ✅ `R-20261206144114059-599-WALK` |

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

### 3.3 页面层（`tools/capture-rule-reason.mjs`，6/6 通过）

| 断言 | 实测 |
| --- | --- |
| 管理员进入管理端 | `#/admin/dashboard` |
| 「新增规则版本」入口可点开 | ✅ |
| 表单有「变更原因」必填输入 | `label=变更原因*`、`hint=必填，写入审计日志（t_audit_log.reason）…`、`maxlength=100` |
| 未填原因时被拦截且弹窗不关闭 | `err=请填写变更原因（会写入审计日志，供事后追溯）` |
| 填写原因后保存成功 | `已新增规则版本 R-20261206144101786-366-BUS，旧版本自动归档` |

截图：`01-rule-reason-required-real.png`（必填校验）、`02-rule-created-real.png`（发布成功 + 生效区间收口）。

### 3.4 回归

- `npm run typecheck` 通过。
- `npm run build:single` → `324.06 kB / gzip 108.56 kB`。
- Mock 链路 `node e2e.mjs` → **146/146**（新增 2 条：原因必填拦截、原因写入审计可查）。

## 四、覆盖与边界

- 覆盖：必填校验（前端 + 服务端各一层）、长度上限、发布成功、审计 `CREATE` 与区间收口 `UPDATE` 两条留痕、页面交互与截图。
- 边界：本机隔离环境，非公网部署；未做规则审计的**查询页面**（当前证据是数据库直查）；
  用户启停、商品图片上传仍按既有范围属 P1。

## 五、复现

```bash
# 1) 起依赖（MySQL → 后端 → 同源代理）
node scripts/smoke-rule-reason.mjs http://127.0.0.1:8082/api
mysql -h127.0.0.1 -P3306 -uroot gts -e "SELECT biz_type, biz_id, action, reason FROM t_audit_log ORDER BY id DESC LIMIT 3\G"

# 2) 页面截图（需先起无头 Chrome）
node tools/capture-rule-reason.mjs 9461 http://127.0.0.1:5201 docs/evidence/p10-rule-reason
```
