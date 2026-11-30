# 实验二设计评审记录（DR-01～DR-12）

状态：**待召开**。本文件只预填核对项、证据路径和核对要点；日期、参与人、结论、问题与复查一律在实际评审后填写，不预填"通过"。

## 1. 会议信息

| 项 | 填写 |
| --- | --- |
| 实际日期时间 | 待填写 |
| 地点 / 方式 | 待填写 |
| 主持人 | 建议魏嘉鑫 |
| 技术主讲 | 郭浚文 |
| 到场人员 | 待填写 |
| 缺席人员及异步意见 | 待填写 |
| 评审文档提交 SHA | 待填写 |
| 教师意见 | 未收到 |

评审输入：[设计评审核对表](design-review.md)、[关键设计方案](../02-design/key-design.md)、[接口契约 v2](../02-design/api-contract.md)、[UML 工程与预览](../02-design/uml/README.md)、[数据字典](../../db/schema-dict.md)、[后端测试报告](../../gts-backend/TEST-REPORT.md)、[页面规格](page-spec.md)。

## 2. 逐项核对

> 结论列由评审人现场填写：`通过` / `附条件通过` / `不通过`。附条件通过必须写明条件和复查人。

| 编号 | 核对项 | 证据 | 核对要点 | 结论 | 问题号 |
| --- | --- | --- | --- | --- | --- |
| DR-01 | 架构比较与选择 | [key-design §2–§3](../02-design/key-design.md)、`previews/ARCH-01.jpg`、`ARCH-02.jpg` | 至少两种架构；说明选择理由、成本、部署单元；同步调用与事务边界、事件语义不含糊 | 待评审 | |
| DR-02 | 正式包图、部署图 | `uml/gts-design.mdj`、`previews/ARCH-01.jpg`（逻辑包图）、`ARCH-02.jpg`（部署图） | 包与依赖和实际分层一致；部署节点、通信路径与实际启动方式一致 | 待评审 | |
| DR-03 | 鲁棒图、序列图、BCE 类清单 | `previews/R-01…R-17.jpg`、`S-01…S-17.jpg`、`CLASS-01.jpg`、[uml/README 覆盖表](../02-design/uml/README.md) | 每对图对应一个用例；先边界/控制/实体识别再落到生命线；覆盖 P0 用例；不是一个示例 | 待评审 | |
| DR-04 | 5 张关键活动图 | `previews/ACT-04/10/13/16/17.jpg` | 上报核算、兑换、取消、规则切换、对账齐全；含判断分支与失败/回滚路径 | 待评审 | |
| DR-05 | 类到表映射与字段字典 | [schema-dict.md](../../db/schema-dict.md)、[schema.sql](../../db/schema.sql)、`previews/DB-01.jpg` | 类型宽度精度、PK/FK、空值、默认、范围、索引齐全；12 表 115 列 11 外键与建表脚本一致 | 待评审 | |
| DR-06 | 幂等与并发约束 | [migrations/V1、V2](../../db/migrations/README.md)、[key-design §3](../02-design/key-design.md)、[TEST-REPORT](../../gts-backend/TEST-REPORT.md) | 行程/兑换唯一键；账户 `account_seq` 顺序；流水业务唯一；并发与死锁处理有设计且有测试证据 | 待评审 | |
| DR-07 | 事务、锁顺序、终态 | [key-design §3](../02-design/key-design.md)、`TripService`/`OrderService`、[TEST-REPORT](../../gts-backend/TEST-REPORT.md) | 发分/兑换/取消同事务；锁顺序 账户→商品→订单；取消恰一次；快照与终态约束 | 待评审 | |
| DR-08 | 规则区间、精度、零积分、对账只读 | `RuleService`、`ReconcileService`、`ACT-16`/`ACT-17`、[TEST-REPORT](../../gts-backend/TEST-REPORT.md) | 区间不重叠、不可追溯；因子精度与 FLOOR；零积分不写流水；对账只读不修复 | 待评审 | |
| DR-09 | API 字段/权限/归属/会话/错误码/时区 | [api-contract v2](../02-design/api-contract.md) | 22 个端点与前端页面一一对应；错误码为数字码且全表可查；时区、大整数序列化明确；会话为每次登录新 token | 待评审 | |
| DR-10 | UI/UX 空态、失败态、越权提示 | [page-spec.md](page-spec.md)、`prototype.html`、`images/prototype-*.png` | 正常/空/失败三态齐全；无越权按钮；显示精度与重试口径一致 | 待评审 | |
| DR-11 | UML 可打开、预览真实、四者一致 | `uml/gts-design.mdj`（38 张图）、`gts-database.mdj`、`previews/` 48 张 | **证据已有**：源文件可编辑、预览为 StarUML 导出；**待评审**：图、类、字段、接口与 US/UC 追踪的一致性确认 | 待评审 | |
| DR-12 | TC 追踪、迁移与部署可执行、版本兼容、凭据 | [migrations/README](../../db/migrations/README.md)、[pom.xml](../../gts-backend/pom.xml)、[acceptance-checklist](acceptance-checklist.md) | 迁移 V1→V4 可在旧库执行且数据保留；依赖版本与 JDK 21 兼容；凭据不入库 | 待评审 | |

## 3. 问题与结论

| 问题编号 | 影响项/证据 | 严重度 | 负责人 | 计划完成 | 实际处理与复查 |
| --- | --- | --- | --- | --- | --- |
| 待填写 | 待填写 | 阻断/一般/建议 | 待填写 | 待填写 | 未复查 |

## 4. 评审结论

- 结论：待评审（通过 / 附条件通过 / 不通过）
- 附条件（如有）：待填写
- 复查人与复查时间：待填写
- 复查结果：未复查

## 5. 现场核对步骤（建议照做并留证）

1. **打开源文件**：StarUML 打开 `gts-design.mdj`，从左侧模型树切换包图、部署图、BCE 类图、5 张活动图、15 对鲁棒/序列图；随机另存一次再重开，确认不是"只能读一次"。
2. **对预览**：任选 3 张 `previews/*.jpg` 与源文件同名图对照，确认是同一张、不是手绘补图。
3. **对接口**：打开 [api-contract v2](../02-design/api-contract.md) 第 2 节 22 个端点，逐个在 `gts-backend` 找到对应 Controller 方法。
4. **对字段**：从 `schema-dict.md` 抽 5 个字段，核对 `schema.sql` 与 `DB-01.jpg` 的类型/宽度。
5. **跑一次迁移**：在 V2 旧库上执行 V3、V4，确认数据保留、`icon` 与 `product_icon` 均变为 `varchar(255)`。
6. **记录**：把上述实际结果写进第 2、3 节；未做的项写"未执行"，不补记。

## 6. 与 Issue #8 的对应

| #8 剩余项 | 本文件对应 |
| --- | --- |
| 逐项完成 DR-01～DR-12，填日期/参与人/问题/结论，处理后复查 | 第 1～4 节 |
| 统一历史草案与当前契约、依赖版本、会话及错误码；DR-11 区分证据与确认 | 已由 `key-design.md` §4/§5 与 `design-review.md` DR-11 完成，评审时确认 |
| 附其他成员实际评审证据后再关闭 | 第 1 节到场人员 + 第 4 节结论；缺一不可 |
| 按指导书覆盖用例，完成 design-review 全部核对项 | 第 2 节 12 行 + [uml/README 覆盖表](../02-design/uml/README.md) |
