# #13 页面点击取证：商城兑换确认 / 管理员确认发放 / 失败态与重试

> 采集时间：2026-12-05 21:51（A/B 段最终版）、22:59（C 段最终版）
> 目的：补 Issue #13 最后一项「仍缺的商城兑换确认、管理员「确认发放」点击及失败/超时提示等页面证据」。

## 环境（不是 Mock）

| 项 | 值 |
| --- | --- |
| 后端 | 本机隔离 Spring Boot，源码 `main@064302e` 的 `gts-backend/`，`spring-boot-starter-parent 4.1.2` + JDK 21 |
| 数据库 | 本机 MySQL 8.0.28，库 `gts`，结构版本 **V4**（`db/schema.sql` + `db/seed.sql`） |
| 前端 | 同一份前端代码，`VITE_DATA_SOURCE=api` 构建（`dist/`），不是 `file://` 也不是 vite dev |
| 同源代理 | `tools/preview-api.mjs 5199 http://127.0.0.1:8082`（静态资源 + `/api` 反代，避免 CORS 干扰） |
| 数据起点 | `seed.sql` 原样：U001 43 分 / 3 条行程 / 8 件商品（7 上架）/ 4 条生效规则 / 0 笔订单 |

## 复现命令

```bash
# 1) 起后端（另开一个终端，GTS_DB_PASSWORD 按本机实际）
java -jar gts-backend/target/gts-backend-1.0.0.jar --server.port=8082

# 2) 起同源代理（另开一个终端）
node tools/preview-api.mjs 5199 http://127.0.0.1:8082

# 3) 无头 Chrome + 取证脚本
chrome --headless=new --remote-debugging-port=9451 \
       --user-data-dir=.probe-acc --window-size=1440,900 \
       "http://127.0.0.1:5199/#/login"
node tools/capture-acceptance.mjs 9451 http://127.0.0.1:5199 docs/evidence/acceptance-20261205   # 13 项
node tools/capture-failure.mjs   9451 docs/evidence/acceptance-20261205                            # 6 项
node tools/verify-guard.mjs      9451 http://127.0.0.1:5199                                        # 7 项（守护：解析不到本次订单号必须停手）
```

## A. 商城兑换确认（P07/P08）

脚本结果 **13/13**。关键链路与实测值：

1. 登录 `13800138000 / 123456` → `#/app`，首页余额 43 分（真实后端数据，不是 Mock 的 837）。
2. 为了让"数量 2 件"这一手可点，先真实上报 3 次 20km 公交：每次 `reductionKg=3.000000`、`awardedPoints=30`，余额 43 → **133**（走 `POST /api/trips`，带 `Idempotency-Key`）。
3. 积分商城 7 件商品（`01-mall-real.png`）→ 打开最便宜的「有机咖啡券」60 分（`02-product-real.png`）。
4. **兑换数量步进器点 + 到 2 件**：面板显示 `单价 60 分 / 合计 120 分 / 兑换后余额 13 分`，与后端 `maxQty = min(stock, floor(balance/price)) = 2` 一致。
5. 点「立即兑换」→ 确认弹窗显示礼品、数量 2、消耗 120 分、兑换后余额 13 分（`03-redeem-confirm-real.png`）。
6. 点「确认兑换」→ toast `兑换成功，订单 RO…`，脚本从 toast 里**取出订单号**（`04-redeem-success-real.png`）。
7. 「我的订单」**按该订单号定位行**（不是取第一行），该行显示数量 2 / 消耗 120 / 状态 **待发放**（`05-user-orders-real.png`）。

## B. 管理员「确认发放」点击（P12）

1. `admin / 123456` 登录 → `#/admin/dashboard`（管理员能进管理端）。
2. 订单管理列表 1 行（`06-admin-orders-real.png`）。
3. **只点 A 段那张订单的行**（`innerText.includes(orderId)`）→ 右侧抽屉轮询到订单号出现再断言：订单号一致、数量 2、**单价快照 60 分**、合计 120 分、状态待发放（`07-admin-order-drawer-real.png`）。
4. 抽屉底部「确认发放」→ 二次确认弹窗（`08-admin-fulfill-confirm-real.png`），文案明确"发放不会扣积分、也不会再扣库存，只做状态流转；重复提交后端会拒绝（409）"。
5. 确认 → toast `已发放，状态更新为「已完成」`，抽屉轮询到状态变为 **已完成**，且仍是同一订单号、数量 2、合计 120 分（`09-admin-fulfilled-real.png`）。

## C. 失败态与重试（三种真实失败方式，不是同一个文案复用）

代理 `tools/preview-api.mjs` 提供三个开关，分别对应线上真实的三种失败；脚本 `tools/capture-failure.mjs` 结果 **25/25**。每个场景开始前都会**先 reload 回到正常态并断言"可用积分 + 无失败文案"**，避免上一场的残留文案被误判成本场通过。

> 断言按"失败类别"分开，不再用「含稍后重试 / 含网络」这种宽松正则（502 文案里也有"稍后重试"，会把 502 判成断网）：502 必须出现「服务暂时不可用，请稍后重试」**且不出现**「网络连接失败…」；断网与超时必须出现「网络连接失败，请检查网络后重试」**且不出现**「服务暂时不可用…」。

| 开关 | 模拟的真实情况 | 前端拿到的 | 页面表现 |
| --- | --- | --- | --- |
| `/__ctl/off` | 网关/上游不可用 | HTTP 502 + `{"code":-1,...}` | 「服务暂时不可用，请稍后重试」+「重新加载」 |
| `/__ctl/reset` | 网络中断（连接被掐断） | 无 response，`status === 0` | 「网络连接失败，请检查网络后重试」+「重新加载」 |
| `/__ctl/slow` | 连上但不回包 | 15s 后 axios 超时，`status === 0` | 同上，且**实测 15.1s 才出现**，证明是超时而不是别的错误 |

断言与实测（每场景都检查：本类文案必须出现 / 另一类文案必须不出现 / 不漏 `proxy failed`、`ECONNREFUSED`、`Network Error` / 不显示成「暂无数据」/ 有重试入口）：

| 场景 | 关键实测 |
| --- | --- |
| 正常态（前置） | `可用积分 13分 累计获得 133 · 累计消费 120`（`10-points-normal-before-failure.png`） |
| 502 | 面板「服务暂时不可用，请稍后重试」，重试后仍保持网关失败态、不假装成功（`11`、`12`） |
| 断网 | 失败面板 **403ms** 出现，文案「网络连接失败，请检查网络后重试」（`13-failure-network-reset.png`） |
| 超时 | 从点 tab 起 **15121ms** 才出现失败面板（`14-failure-timeout.png`） |
| 恢复 | 切回 `on` → **点「重新加载」= 命中按钮并点击（`ok`，不是没找到按钮）** → 失败面板 **418ms 消失** → 切回「全部」后流水表格渲染出 **3 行**，证明请求真的成功了；只查"页面还有余额"会被原画面蒙过，所以不这么判 |

`failure-summary.json` 里存了每一项断言的 `ok` 与实测细节。

> 注：`13-failure-network-reset.png` 与 `14-failure-timeout.png` 的画面**完全一样**（两者都是 `status === 0`，前端文案相同，像素级一致是正常的）。区别只在触发耗时：断网 403ms、超时 15130ms，由脚本的时间断言与 `failure-summary.json` 记录，不能只看图。

### 同时修掉的一个真实问题

第一次采集时页面把代理的原始响应透传成 `proxy failed: fetch failed` —— 后端/网关返回 5xx 且响应体带 `message` 时，旧逻辑只要 `message` 非空就原样展示，用户会看到开发者字符串。已在 `src/api/http.ts` 改成按**状态码**判断：502/503/504（或 5xx 且 `code === -1`）→「服务暂时不可用，请稍后重试」；其余 5xx 且无 message →「服务器开小差了（码），请稍后重试」；原始信息只留 `console.error`。

### 又修掉一个：失败后点「重新加载」看起来没反应

按"重试必须真的恢复"这条更严的断言复跑时，`积分账户` 页在恢复网络后点「重新加载」**面板一直不消失**。定位到 `src/views/user/PointsView.vue`：`loadAccount()` / `loadFlows()` 失败时写 `err.value`，但重试时**从来没有清空它**，`v-else-if="err"` 就一直命中，请求其实成功了（页面上表格不渲染）——属于"失败态无法恢复"的真实缺陷，其他页面（Mall/Orders/TripList/TripDetail/Product 与全部管理端页面）复查过都已在 `load()` 开头清 `err`，只有这页漏了。已在两处入口补 `err.value = ''`。

改完复跑：`typecheck` 通过、`build:single` 322.92 kB / gzip 108.13 kB、mock 回归 **144/144**、失败态取证 **25/25**。


## D. 守护：拿不到本次订单号就停手（`tools/verify-guard.mjs`，7/7）

取证脚本不再有"从整页正文兜底取订单号"的分支——那可能取到历史订单号，而 `includes('')` 又会匹配任意行。现在：

- 订单号**只来自本次兑换成功的 toast**，正则 `/(RO\d{12,})/`；
- 取不到（或格式不对）→ 立刻打印 `⛔ 未能从本次兑换结果解析订单号，停止后续取证`、写 `guard/guard.json`、**以退出码 1 结束**，不点任何发放按钮；
- 抽屉校验不通过（订单号不一致 / 数量 / 单价快照 / 合计不符）→ 同样写 `guard.json` 并中止，**不会**继续点「确认发放」。

守护验证脚本先造一张"旧的待发放订单"（模拟库里已有历史单），再用故障注入 `FORCE_NO_TOAST=1` 跑取证脚本，结果：

| 断言 | 实测 |
| --- | --- |
| 订单号不可解析时脚本以非零码退出 | `exit=1`，日志含「停止后续取证」 |
| 退出原因记为缺少本次订单号 | `guard.json` = `{"guard":"missing-order-id","toastText":"","aborted":true}` |
| 没有点过发放 | 日志中未出现「已发放」 |
| 旧订单仍是待发放 | `GET /orders/<旧单号>` → `CREATED` |
| 管理端列表里这张旧单仍是「待发放」 | `found=true status=CREATED` |

## 未覆盖（如实说明）

- **DNS 层断网**（把网线拔掉/断网）：用「连接被掐断（`status === 0`）」代替；两者在前端表现相同（都走 `status === 0` 分支），但没有单独复现 DNS 解析失败。
- **公网/远程后端**：本次后端是本机隔离实例（`main@064302e` 的 `gts-backend`），不是远程地址，也不代表完整部署验收。
