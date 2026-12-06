# 2026-12-06 后端改动清单（#17 个人资料 / 用户停启 / 运营统计）

> 范围：Issue #17（P1-01）
> 验证：28 项接口断言，0 失败（第 5 节）
> 说明：本 PR 只做后端；前端页面（个人资料编辑、用户停启按钮、统计图表）由高泽按本契约接入

## 1. 接口

### 1.1 修改本人资料 `PATCH /api/auth/me`

请求：`{ "nickname": "新昵称" }`（1–20 字符，去首尾空白）

- 只改昵称与头像文字（取昵称首字），**账号 / 手机号 / 角色不可由本人修改**
- 响应 `UserVo` 增加 `status` 字段（ENABLED / DISABLED），与原有字段并列
- 空/超长返回 `40000`；未登录 `40100`

### 1.2 启用/停用用户 `POST /api/admin/users/{userId}/status`

请求：`{ "status": "ENABLED" | "DISABLED", "reason": "变更原因（必填，≤255）" }`

| 规则 | 行为 |
|---|---|
| 停用后旧会话 | **立即失效**：`SessionRepository.findValid` 已带 `u.status='ENABLED'` 过滤，旧 token 下一次请求即 40100（不需要删会话行） |
| 停用后登录 | `40100`「账户已停用，请联系运营管理员」 |
| 管理员账户 | `40301`，不允许停用 |
| 停用自己 | `40000` |
| 用户不存在 | `40404` |
| 审计 | 写 `t_audit_log`，action=UPDATE，reason=填写的变更原因 |

### 1.3 运营统计 `GET /api/admin/stats?from=&to=`

- `from` / `to` 可省略，默认**最近 30 天**；支持 `yyyy-MM-dd`（`to` 含当天）或 ISO 时间，区间左闭右开
- 返回：用户数（总/启用/停用）、区间内行程数与减排量、发放积分、订单三态计数、消耗/冲正积分、**已履约订单的商品 Top5**
- `notImplemented` 明确标注未实现项：

```
现金结算未实现：商户汇总只按积分口径统计已履约订单，不产生结算单
商户分账与报表导出未实现
```

## 2. 验收条件对照（Issue #17）

| 验收条件 | 落实 |
|---|---|
| 个人资料仅本人可改且不修改角色用户名 | `PATCH /auth/me` 只接受 nickname，按 token 定位本人；角色/账号/手机号无入口 |
| 停用后旧会话也不能执行受保护操作 | `findValid` 的 `status='ENABLED'` 过滤 + 登录拦截；实测旧 token 立即 40100 |
| 商户汇总只含指定期间已履约订单，不形成现金结算；未实现如实标注 | `topFulfilledProducts` 仅 `status='FULFILLED'` 且按区间；`notImplemented` 写明未做现金结算与分账 |

## 3. 改动文件

```
gts-backend/src/main/java/com/gts/common/Api.java              新增 40404 USER_NOT_FOUND
gts-backend/src/main/java/com/gts/auth/AuthDto.java           UserVo.status；ProfileUpdateRequest
gts-backend/src/main/java/com/gts/auth/AuthController.java    PATCH /auth/me
gts-backend/src/main/java/com/gts/auth/AuthService.java       updateProfile；toVo 带 status
gts-backend/src/main/java/com/gts/auth/UserRepository.java    updateProfile
gts-backend/src/main/java/com/gts/admin/AdminDto.java         UserStatusRequest / AdminStatsVo / ProductStatVo
gts-backend/src/main/java/com/gts/admin/AdminController.java  POST /admin/users/{id}/status；GET /admin/stats
gts-backend/src/main/java/com/gts/admin/AdminService.java     updateUserStatus；stats
gts-backend/src/main/java/com/gts/admin/AdminRepository.java  用户启停与区间聚合查询
```

**没有数据库迁移**：`t_user.status` 字段原本就存在（默认 ENABLED）。

## 4. 影响面

| 方 | 影响 |
|---|---|
| 前端（高泽） | 三处新接口；`User` 类型加 `status`；个人资料页接 PATCH；用户列表加停启按钮（需原因）；统计页接 `/admin/stats` |
| 测试（李金平） | 新增用例口径：改昵称不改角色、停用旧会话失效、统计区间与"仅已履约"口径 |
| 兼容性 | `UserVo` 只增字段，旧调用不受影响；现有 `/admin/dashboard` 保留不变 |

## 5. 回归结果（2026-12-06，28 项）

| 分组 | 断言 | 结果 |
|---|---|---|
| 个人资料 | 改昵称成功、库已更新、头像取首字、手机号/角色未变、空/超长/未登录 | 9/9 |
| 用户停启 | 停用管理员 403、不存在 404、缺原因 400、停用成功、库里 DISABLED、旧 token 401、登录被拒、审计原因、恢复后可登录 | 10/10 |
| 运营统计 | 默认区间返回、用户数、未实现说明、带区间参数、非法区间 400、非管理员 403 | 6/6 |
| 合计 | | **28/28，0 失败** |

环境：Java 21 / Spring Boot 4.1.2 / MySQL 8.4 / 8082。

## 6. 未做 / 边界

- 商户**现金结算 / 分账 / 报表导出**未实现，已在响应 `notImplemented` 中标注
- 用户**删除**未实现（只做启停）
- 修改密码、换绑手机号不在本期范围
- 统计只读，不缓存；数据量大时可后续加索引或物化
