# 浏览器点击联调证据（OPS-01）

- 被测：提交 `9fc59cf`（含 `0d2dd6b` 的后端修复）构建产物，jar SHA-256 `e3dfa0f7…`
- 数据：干净库 `gts_ops`（`schema.sql` + `seed.sql`，U001 初始 43 分）
- 方式：无头 Edge（`--remote-debugging-port`）+ CDP `Runtime.evaluate` 操作真实页面，**不是 mock、不是接口直调**；截图由浏览器 `Page.captureScreenshot` 生成
- 前端：`frontend/.env.local` = `VITE_DATA_SOURCE=api`、`VITE_API_BASE_URL=/api`、`VITE_PROXY_TARGET=http://127.0.0.1:18090`

## 用户端（真实写入）

| 截图 | 步骤 | 结果 |
|---|---|---|
| `e2e-01-login.png` | 登录页 | 渲染正常 |
| `e2e-02-after-login.png` | 点击「登录」（演示账号预填） | 跳 `#/app`，可用积分 **43**、出行 3 次 |
| `e2e-03-trip-filled.png` | 上报页填 12 km、起点/终点 | 表单回显正常 |
| `e2e-04-trip-submitted.png` | 提交 | 跳核算详情：减排 1.8 kg、**18 分**（服务端核算） |
| `e2e-05-points.png` | 积分页 | 余额 **61**、累计获得 61、4 次出行 |
| `e2e-06-mall.png` | 商城页 | 真实商品 7 件（价格/库存来自后端） |

## 管理端（真实取消 + 对账）

预置：用 API 以 U001 兑换 P006（60 分）生成一笔 CREATED 订单，作为管理端操作对象（见 `e2e-admin-log.json` 的 `seed-order`）。

| 截图 | 步骤 | 结果 |
|---|---|---|
| `e2e-10-admin-dashboard.png` | `admin/123456` 登录 | 进入 `#/admin/dashboard` |
| `e2e-11-admin-orders.png` | 订单管理 | 列表含该订单 |
| `e2e-12-cancel-dialog.png` | 打开订单 → 取消订单 → 填原因 | 取消弹窗（原因必填） |
| `e2e-13-after-cancel.png` | 确认取消 | 状态「已取消」，原因「联调验收：管理员取消」 |
| `e2e-14-reconciliation.png` | 积分对账 | 「未发现差异」，核对时间 2026-12-05 15:25 |

## 说明

- 未覆盖：「确认发放」按钮的 UI 点击（接口级 TC-16 已覆盖）。
- 登录页“当前为前端演示版…未连接真实后端”为 `LoginView.vue:83` 静态文案（无 `v-if`），api 模式下也显示，不能作为 mock/api 判断依据。
- 复现脚本为一次性本机工具（未入仓）；人工复走步骤见 `docs/04-ops/DEPLOYMENT.md` 第 9 节。
