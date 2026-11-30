# 独立 QA 执行脚本

`independent_qa.py` 是 QA-01（Issue #14）的独立验收执行器，与开发者自测脚本互相独立，全部断言在本文件内重新实现。

## 覆盖

- 组件测试（基本路径法）：行程上报、兑换、取消/履约状态机、规则版本化、只读对账的关键路径
- 功能测试（等价类划分法）：核算边界、参数校验、跨用户隔离、权限越权、账户一致性、规则快照
- 并发专项：`threading.Barrier` 同步屏障（20 并发争库存、同账户余额限制、同幂等键并发、取消/履约竞争、并发对账）
- 故障注入：`gts.test.fail-after-trip` / `gts.test.fail-after-redeem-spend`（独立端口实例）
- 差异注入：隔离库 `gts_qa_iso` 直接改库验证只读对账

## 用法

```powershell
python independent_qa.py            # 准备库 + 起实例 + 全量执行
python independent_qa.py --skip-prepare --skip-tests   # 仅看配置（不跑）
```

可配置项（环境变量，均有本机默认值）：

| 变量 | 默认 |
|---|---|
| `GTS_REPO` | 仓库根目录 |
| `GTS_MYSQL` | mysql.exe 路径 |
| `GTS_JAVA` | java.exe 路径 |
| `GTS_DB_PASSWORD` | （运行前必须设置，示例见 `deploy/env.example`） |

## 输出

`docs/03-qa/evidence/qa-run.json`：`{ environment, cases[] }`，每条含 `input/expected/actual/verdict/evidence`（`evidence` 为数据库前后快照或并发结果码）。

## 说明

- 账户/流水表 `t_point_account.user_id` 是数据库内部主键（`t_user.id`），脚本一律经 `t_user` 关联业务编号查询，避免把业务编号当主键。
- 报告 `docs/03-qa/test-report.md` 由该 JSON 生成，请勿手工改动 JSON 后不一致地引用。
