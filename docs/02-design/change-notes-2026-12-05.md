# 2026-12-05 后端改动清单（P0 修复）

> 范围：#14 商品积分截断、#45 对账 objectId、#13 商品图文编辑、#6 地铁因子 0.03
> 验证：22 项接口断言，0 失败（见第 5 节）

## 1. 逐项改动

### 1.1 #14 商品积分/库存的 1.5 被截成 1

| 项 | 内容 |
|---|---|
| 现象 | `POST /admin/products` body `{"points":1.5,"stock":2.9}` 返回 200，实际存成 `1` 和 `2` |
| 根因 | DTO 用 `Long points` / `Integer stock` 接收，Jackson 把小数**静默截断**，`@Min` 校验看到的是截断后的值 |
| 改动 | `AdminDto.ProductCreateRequest`、`ProductUpdateRequest` 的 `points`/`stock` 改为 `BigDecimal`；`AdminService.createProduct`/`updateProduct` 用 `requireIntegral()` 严格判定，非法返回 `40041`/`40042` |
| 同类 | `MallDto.RedeemRequest.quantity` 也是 `Integer` → 改 `BigDecimal`，`MallService` 严格校验（`1.5` 件返回 400，不再按 1 件下单） |
| 行为变化 | 小数不再被接受；整数（含 `2.0` 这种整数值字面量）照常通过 |

### 1.2 #45 对账差异项 objectId 返回内部主键

| 项 | 内容 |
|---|---|
| 现象 | `GET /admin/reconciliation` 的 `objectId` 是 `"1"`，契约要求 `U001` / `U001#7` |
| 根因 | `t_point_account.user_id` 是 **BIGINT 外键**（指向 `t_user.id`），SQL 直接选了它 |
| 改动 | `ReconcileService` 的 5 条账户类 SQL 全部 `JOIN t_user u ON u.id = a.user_id`，改选 `u.user_id AS biz_id`：账户余额、last_seq、序号连续、行程数、余额链 |
| 行为变化 | `ACCOUNT` 汇总级 `objectId = U001`，流水级 `U001#7`；TRIP/ORDER 不变 |

### 1.3 #13 商品图文编辑（PATCH 扩展）

| 项 | 内容 |
|---|---|
| 现象 | 前端发 `PATCH {icon, description}` 被当未知字段忽略，图文改不了 |
| 改动 | `ProductPatchRequest` 增加 `name`、`icon`、`description`；`AdminService.patchProduct` 增加三段更新与审计；`AdminRepository` 增加 `updateProductName/Icon/Description` |
| 校验 | name 1–128 字符且非空；icon 1–255 字符；description ≤255、允许空；全部校验通过才落盘（原子） |
| 快照语义 | 订单保存下单时的 `productName/productIcon/unitPoints`，改名只影响之后的兑换；订单用 `productId` 关联，不靠名字 |

### 1.4 #6 地铁因子 0.04 → 0.03

| 项 | 内容 |
|---|---|
| 根因 | `db/seed.sql` 的 `R-2026-11-SUBWAY.mode_factor` 仍是 0.04，与 `decisions.md` 的 0.03 不一致 |
| 改动 | 规则行改 0.03；演示行程快照 `mode_factor 0.03 / reduction 1.36 / awarded 13`；流水 `13/31`、`12/43`；种子自检 `v_balance = 43` |
| 连带 | `db/VERIFICATION.md`、`gts-backend/TEST-REPORT.md` 的 42 → 43、平均减排 4.36 → 4.44 |


### 1.5 审计前后值用 JSON 序列化（评审 P1）

| 项 | 内容 |
|---|---|
| 问题 | 审计的 before/after 由字符串拼接生成；`name/icon/description` 含双引号或反斜杠时拼出的不是合法 JSON，`t_audit_log` 的 JSON 列拒绝写入，导致**整个商品更新事务回滚**。更严重的是既有商品说明一旦含引号，连"只改库存"都会失败 |
| 改动 | 新增 `snapshot(row)` 与 `toJson(map)`，用 Jackson 3（Spring Boot 4 默认，包名 `tools.jackson`）序列化；`null` 保留为 JSON `null` |
| 覆盖 | 新增商品、PUT 编辑、上下架、改库存、PATCH 五处审计全部改为序列化生成 |
| 回归 | 说明含 `"A4"` 与 `C:\tmp\x`：PATCH 成功、`JSON_VALID(before)=1 / JSON_VALID(after)=1`、说明原样保存；随后只改库存也成功 |

### 1.6 `description` 空串表示清空（评审 P2）

| 项 | 内容 |
|---|---|
| 问题 | 原实现按"规范化后的值是否为 null"判断是否更新，而 `requireDescription("")` 也返回 null，导致显式 `{"description":""}` 与"未传字段"无法区分，接口返回成功但旧说明仍在 |
| 改动 | 改为按 **`req.description() != null`** 判断是否提交了字段；空串/全空白规范化为 null 并**真正写库为 NULL**；审计 after 也记录清空 |
| 回归 | 未传 → 保持原值；`""` → 库中 NULL；`"   "` → 清空；显式 `null` → 按未传处理；正常说明 → 保存 |

## 2. 影响面（谁要跟着改）

| 方 | 影响 | 要做的事 |
|---|---|---|
| **前端（高泽）** | 演示数据基线变化 | e2e 断言里的 `42 分` → `43 分`、`4.36 kg` → `4.44 kg`；若写死余额 42 需同步 |
| 前端（高泽） | PATCH 新字段 | 已在 #46 接好，后端合并后跑 `smoke:admin` 复核 |
| 测试（李金平） | 种子基线 | 测试用例里"余额 42"的预期改 43；重建测试库后重新执行 |
| 部署（李金平） | 无结构变更 | 不需要新迁移，V4 不变；只需重新导入 `schema.sql` + `seed.sql` |
| 已有环境 | 历史快照 | 若库里已有 0.04 的规则与行程，**不要改数据**，按 `decisions.md` 用新规则版本切换；本次改的是种子 |

> ⚠️ 没有新增迁移脚本：改的是种子数据与演示基线，结构仍是 V4。

## 3. 改动文件

```
db/seed.sql                                          地铁因子与演示数据
db/VERIFICATION.md                                   基线数字 42→43
gts-backend/TEST-REPORT.md                           基线数字、回归记录
docs/02-design/api-contract.md                       PATCH 字段、D-04/D-08
gts-backend/src/main/java/com/gts/admin/AdminDto.java
gts-backend/src/main/java/com/gts/admin/AdminService.java
gts-backend/src/main/java/com/gts/admin/AdminRepository.java
gts-backend/src/main/java/com/gts/admin/ReconcileService.java
gts-backend/src/main/java/com/gts/mall/MallDto.java
gts-backend/src/main/java/com/gts/mall/MallService.java
```

## 4. 验证步骤（可复现）

```powershell
# 1. 重建演示库
mysql -uroot -p < db/schema.sql
mysql -uroot -p gts < db/seed.sql

# 2. 启动后端（8080 被 NI 服务占用，用 8082）
$env:GTS_DB_PASSWORD="你的密码"
mvn spring-boot:run "-Dspring-boot.run.arguments=--server.port=8082"
```

## 5. 回归结果（2026-12-05，22 项全过）

| 分组 | 断言 | 结果 |
|---|---|---|
| #14 新增商品 | `points=1.5`→40041；`stock=2.9`→40042；`points=0`→40041；合法 20/2→0 且值正确 | 5/5 |
| #13 PATCH | 三字段一起改→0；名称/图标/说明均生效；只改图标时名称与说明不变；空名称→40000；超长说明→40000 | 8/8 |
| #14 兑换 | `quantity=1.5`→40000；`quantity=1`→0 | 2/2 |
| #6 地铁因子 | 上报 8km 地铁→因子 0.03、减排 1.36、积分 13 | 4/4 |
| #45 对账 | 人为制造余额差异→`objectId=U001`，无纯数字 objectId | 3/3 |
| 审计 JSON（评审后补） | 含引号/反斜杠说明可保存、审计前后值 `JSON_VALID=1`、既有特殊字符商品改库存成功 | 7/7 |
| 说明清空语义（评审后补） | 未传保持 / `""` 清空 / 全空白清空 / 显式 null 按未传 / 正常写入 | 6/6 |
| 失败原子性 | 混合非法请求返回 40041 且商品字段一个未改 | 2/2 |
| 订单快照 | 兑换后用旧名、改商品名与图标、历史订单仍显示旧名与旧图标 | 5/5 |

种子自检：`U001 余额 43 / 流水 3 / 减排 4.435 kg`，地铁行程 `0.03 / 1.36 kg / 13 分`。

## 6. 关于 Issue #14

本 PR 只修复其中的**商品积分截断**缺陷；#14 是完整的独立 QA 任务（真实数据库、并发、回滚、取消与对账），
**不能因本 PR 的局部修复而关闭**，验收仍以李金平的独立执行记录为准。

## 7. 未做 / 待确认

- 商品**删除**未实现（需先定"下架 vs 删除"语义，有历史订单不能物理删除）
- `POST /admin/users/{id}/status`（停启用户）属 #17，未实现
- 已有环境里 0.04 的历史数据**不做数据迁移**，按规则版本切换处理
