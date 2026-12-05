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
# 必设：MySQL 口令（不写进任何文件）
$env:GTS_DB_PASSWORD = "你的口令"

# 可选的工具发现：mysql / java 不在 PATH 时再设
$env:GTS_MYSQL  = "C:\Program Files\MySQL\MySQL Server 8.0\bin\mysql.exe"
$env:JAVA_HOME  = "C:\Program Files\Eclipse Adoptium\jdk-21"
# $env:GTS_JAVA = "<java.exe 完整路径>"      # 不用 JAVA_HOME 时可单独指定
# $env:GTS_REPO = "<仓库根>"                 # 默认按本脚本位置推导，一般不用设

# 前置：先构建出 jar（脚本只负责起服务，不代构建）
cd gts-backend; mvn -DskipTests package; cd ..

python gts-backend/scripts/qa/independent_qa.py
```

| 变量 | 是否必设 | 说明 |
|---|---|---|
| `GTS_DB_PASSWORD` | **必设** | MySQL 口令；未设置时脚本直接报错退出 |
| `GTS_MYSQL` | 视环境 | `mysql` 不在 PATH 时必设 |
| `JAVA_HOME` / `GTS_JAVA` | 视环境 | `java` 不在 PATH 时至少设一个（JDK 21+） |
| `GTS_REPO` | 否 | 默认由 `__file__` 推导仓库根，不依赖任何人的本机路径 |
| `GTS_GIT` | 否 | 仅用于记录提交号；缺失时退化为直接读 `.git/HEAD` |
| `GTS_DB_HOST/PORT/USER` | 否 | 默认 `127.0.0.1:3306` / `root` |

## 输出

`docs/03-qa/evidence/qa-run.json`：`{ environment, cases[] }`，每条含 `input/expected/actual/verdict/evidence`（`evidence` 为数据库前后快照或并发结果码）。

## 说明

- 账户/流水表 `t_point_account.user_id` 是数据库内部主键（`t_user.id`），脚本一律经 `t_user` 关联业务编号查询，避免把业务编号当主键。
- 报告 `docs/03-qa/test-report.md` 由该 JSON 生成，请勿手工改动 JSON 后不一致地引用。
