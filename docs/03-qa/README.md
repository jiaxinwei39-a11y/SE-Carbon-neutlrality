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

56 个子用例：**通过 54 · 失败 0 · 未执行 2**（P1 未实现项）。P0 关键业务、权限、并发与回滚全部通过。

另复核 PR #31 的「PATCH 小数静默截断」缺陷（TC-21），4 条复测全部通过。

发现 1 个非阻断缺陷：对账差异项 `objectId` 返回数据库内部主键而非契约约定的业务编号 `U001`（详见报告第五节）。

## 复现

```powershell
# 前置：MySQL 已启动；后端已构建出 jar
cd gts-backend && mvn -DskipTests package

# 独立执行（脚本会重建 gts_qa / gts_qa_iso 两个隔离库并自起 4 个实例）
python gts-backend/scripts/qa/independent_qa.py
```

证据 JSON 写入 `docs/03-qa/evidence/qa-run.json`，报告由该 JSON 生成，确保「实际输出」与机器证据一致。
