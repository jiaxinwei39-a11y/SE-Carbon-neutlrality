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

## C. 失败态与重试（代理真实连不上上游的分支）

用代理的开关 `/__ctl/off` 把后端切成不可用，**返回体与真实断连完全同形状**：`502` + `{"code":-1,"message":"proxy failed: connect ECONNREFUSED 127.0.0.1:8082","data":null}`（JSON，不是纯文本），覆盖的正是"上游连不上、代理透传开发者字符串"这条分支；**不刷新页面**、保留已登录会话，再切「消费」筛选触发一次真实请求。脚本结果 **6/6**：

| 断言 | 实测 |
| --- | --- |
| 先确认正常态可用 | `可用积分 13分 累计获得 133 · 累计消费 120`（`10-points-normal-before-failure.png`） |
| 请求失败显示失败提示 | `服务暂时不可用，请稍后重试` |
| 失败提示是中文、不是原始报错 | 页面不含 `proxy failed` / `fetch failed` / `Network Error` |
| 失败不能显示成"暂无数据" | 页面不含「暂无数据」 |
| 提供重试入口 | 按钮「重新加载」 |
| 重试仍失败时保持失败态 | 仍为「服务暂时不可用，请稍后重试」，不会假装成功 |

截图：`11-failure-state-real.png`、`12-retry-still-failing-real.png`。

### 同时修掉的一个真实问题

第一次采集时页面把代理的原始响应透传成 `proxy failed: fetch failed` —— 后端/网关返回 5xx 且响应体带 `message` 时，旧逻辑只要 `message` 非空就原样展示，用户会看到开发者字符串。已在 `src/api/http.ts` 改成按**状态码**判断：502/503/504（或 5xx 且 `code === -1`）→「服务暂时不可用，请稍后重试」；其余 5xx 且无 message →「服务器开小差了（码），请稍后重试」；原始信息只留 `console.error`。改完 mock 回归 **144/144** 通过，单文件包 322.91 kB / gzip 108.13 kB。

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

- **真实网络超时的界面**：前端 `timeout: 15000` 存在，但本次没有构造"连上后不回包"的环境，所以只验了"请求失败"，没有单独截 15s 超时的图。
- 断网（DNS/网线）场景：只验了 5xx，没有单独复现 `status === 0` 的「网络连接失败，请检查网络后重试」。
- 本次未在公网环境验证；后端为本机隔离实例，数据为 `seed.sql` 原样导入。
