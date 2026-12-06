# QA-01 独立测试（李金平 · jipi151）

> 对应任务 [QA-01 执行关键业务、权限、并发与回滚测试](https://github.com/jiaxinwei39-a11y/SE-Carbon-neutlrality/issues/14)

## 交付物

| 文件 | 说明 |
|---|---|
| [test-report.md](test-report.md) | 测试报告（概述 / 组件测试·基本路径法 / 功能测试·等价类划分法 / 测试结论 / 发现问题 / 未覆盖 / AI 使用记录） |
| [evidence/qa-run.json](evidence/qa-run.json) | 全部用例的输入、期望、实际输出、数据库前后快照（机器原始证据） |
| `evidence/backend-*.log` | 四个被测实例的运行日志 |
| `../../gts-backend/scripts/qa/independent_qa.py` | 独立执行脚本（可复现） |

## 结论摘要

67 个子用例：**通过 65 · 失败 0 · 未执行 2**（P1 未实现项）。

- 通过项：核算边界、参数校验、里程上限 200/200.001、幂等、并发（库存/余额/幂等/取消/履约）、故障回滚、只读对账、权限。
- **缺陷已修复并回归通过**：`0d2dd6b`（PR #47，合并 `e7fbfc7`）修好了 POST 小数截断（TC-22 → 40041/40042）与数量小数（TC-23 → 40000）；TC-21 的 PATCH 校验保持通过。
- 另：#45 对账 `objectId` 已在该提交改为业务编号，回归时 `objectId=U001`、expected/actual 正确。

> 本材料只覆盖上述用例，**不构成全系统 P0 验收结论**；#14 可申请关闭（待其他成员评审），#15 待部署基线同步后申请关闭。

## 复现

```powershell
# 必设：MySQL 口令；mysql/java 不在 PATH 时再设 GTS_MYSQL / JAVA_HOME
$env:GTS_DB_PASSWORD = "你的口令"
$env:GTS_MYSQL = "C:\Program Files\MySQL\MySQL Server 8.0\bin\mysql.exe"   # 视环境
$env:JAVA_HOME = "C:\Program Files\Eclipse Adoptium\jdk-21"                 # 视环境

# 前置：先构建出 jar（脚本不代构建）
cd gts-backend; mvn -DskipTests package; cd ..

# 独立执行（会重建 gts_qa / gts_qa_iso 两个隔离库并自起 4 个实例）
python gts-backend/scripts/qa/independent_qa.py
```

脚本不写死任何本机绝对路径：仓库根由脚本自身位置推导，`mysql`/`java` 依次从 `GTS_MYSQL`/`JAVA_HOME`/`PATH` 发现。

证据 JSON 写入 `docs/03-qa/evidence/qa-run.json`，报告由该 JSON 生成，确保「实际输出」与机器证据一致。
