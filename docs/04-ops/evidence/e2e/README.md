# 浏览器点击联调证据（OPS-01）

被测：提交 `2f0d646` 的构建产物（jar SHA-256 `b1093dfa…`）+ 干净库 `gts_ops`。
方式：无头 Edge（`--remote-debugging-port`）+ CDP `Runtime.evaluate` 操作真实页面，**不是** mock、不是接口直调；截图由浏览器 `Page.captureScreenshot` 生成。
前端：`frontend/.env.local` 设 `VITE_DATA_SOURCE=api`、`VITE_API_BASE_URL=/api`、`VITE_PROXY_TARGET=http://127.0.0.1:18090`，`vite` dev server（5173）把 `/api` 代理到后端。

## 用户端（真实写入）

| 截图 | 步骤 | 结果 |
|---|---|---|
| `e2e-01-login.png` | 登录页 | 渲染正常 |
| `e2e-02-after-login.png` | 点击「登录」（演示账号已预填） | 跳转 `#/app`，显示 张 · 可用积分 57 |
| `e2e-03-trip-filled.png` | 上报页填 12 km、起点/终点 | 表单回显正常 |
| `e2e-04-trip-submitted.png` | 提交 | 跳 `#/app/trips/TR202612051426525898385`，减排 1.8 kg、**18 分**（服务端核算） |
| `e2e-05-points.png` | 积分页 | 余额 75、累计获得 75、5 次出行 |
| `e2e-06-mall.png` | 商城页 | 显示真实商品 7 件（库存/价格来自后端） |

## 管理端（真实取消 + 对账）

预置：用 API 以 U001 兑换 P006（60 分）得到一笔 CREATED 订单，作为管理端操作对象（`e2e-admin-log.json` 的 `seed-order`）。

| 截图 | 步骤 | 结果 |
|---|---|---|
| `e2e-10-admin-dashboard.png` | `admin/123456` 登录 | 进入 `#/admin/dashboard` |
| `e2e-11-admin-orders.png` | 订单管理 | 列表含该订单 |
| `e2e-12-cancel-dialog.png` | 打开订单 → 取消订单 → 填原因 | 取消弹窗（原因必填） |
| `e2e-13-after-cancel.png` | 确认取消 | 状态变「已取消」，取消原因「联调验收：管理员取消」 |
| `e2e-14-reconciliation.png` | 积分对账 | 「未发现差异」，核对时间 2026-12-05 14:27 |

## 说明

- `e2e-07/08/09.png` 是第一次尝试的产物：管理员登录未生效（仍以 U001 访问 `/admin/*`），页面落到 `#/403`。已由 `e2e-10~14` 重做成功，这三个文件保留仅为过程完整。
- 未覆盖：履约（确认发放）按钮的 UI 点击；该路径已由 QA 的 TC-16 接口级用例覆盖。
- 复现脚本为本机一次性工具（未入仓），步骤见 `docs/04-ops/DEPLOYMENT.md` 第 9 节。
