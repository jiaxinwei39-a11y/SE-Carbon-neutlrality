# OPS-01 部署方案（李金平 · jipi151）

> 对应任务 [OPS-01 完成可重复部署与演示环境](https://github.com/jiaxinwei39-a11y/SE-Carbon-neutlrality/issues/15)

## 交付物

| 文件 | 说明 |
|---|---|
| [DEPLOYMENT.md](DEPLOYMENT.md) | 部署方案（拓扑/依赖锁定/凭据/首次部署/连通验证/日志排错/真实部署重启记录/AI 使用记录） |
| `evidence/build.log` | 在提交 `2f0d646` 上 `mvn clean package -DskipTests` 的完整构建日志（BUILD SUCCESS） |
| `evidence/build-provenance.txt` | 构建溯源：commit / 构建时间 / Maven 与 JDK / jar SHA-256 |
| `evidence/verify-deployment.log` | 一键验证脚本输出（17/17 通过，含脚本内 `mvn package` 非跳过） |
| `evidence/smoke-api.log` | 前端对真实后端联调冒烟（31/31 通过） |
| `evidence/restart.log` | 重启后状态持久化证据（余额 57 → 57） |
| `evidence/frontend-build.log` | 前端生产构建成功 |
| `evidence/dependency-tree.txt` | 后端依赖树（版本锁定依据） |
| `evidence/build-regression.log`、`build-provenance-regression.txt` | 在修复提交 `9fc59cf` 上的 `mvn clean package` 证据（jar SHA-256 `e3dfa0f7…`） |
| `evidence/clean-clone.log` | **干净克隆复现**：clone `9fc59cf` → 按 lockfile 装依赖 → 克隆内 verify 17/17 + 冒烟 31/31 |
| `evidence/upgrade-path.log` | **升级路径实测**：V1→V2→种子→V3→V4，数据 3/3/43 保留，重复执行被拒 |
| `evidence/machine-env.txt` | **机器环境记录**：OS/CPU/内存/时区/磁盘/JDK/Maven/MySQL/Node/Git |
| `evidence/frontend-connectivity.log` | **前端 dev server + 代理连通**：经 `:5173/api` 登录/商品/账户均 code=0 |
| `evidence/frontend-login.png` | 无头浏览器登录页截图 |
| `evidence/e2e/` | **浏览器点击联调**：用户端登录/上报/积分/商城 + 管理端取消/对账，11 张截图 + 日志 + README |
| [`../../deploy/env.example`](../../deploy/env.example) | 环境变量示例（只含占位符） |
| [`../../deploy/verify-deployment.ps1`](../../deploy/verify-deployment.ps1) | 一键部署验证脚本 |

> 状态：#15 保持开放，本目录材料为阶段验证记录，不构成最终验收。
>
> 必设环境：`GTS_DB_PASSWORD`；`mysql`/`mvn` 不在 PATH 时设 `GTS_MYSQL`，`java` 不在 PATH 时设 `JAVA_HOME`。

## 一键验证

```powershell
$env:GTS_DB_PASSWORD = "你的口令"
$env:GTS_MYSQL = "C:\Program Files\MySQL\MySQL Server 8.0\bin\mysql.exe"   # 视环境
$env:JAVA_HOME = "C:\Program Files\Eclipse Adoptium\jdk-21"                 # 视环境
pwsh -File deploy/verify-deployment.ps1 -DbName gts_ops -Port 18090 -InitDb -Start -RecreateDb
```

## 剩余人工步骤

浏览器内逐页点击联调（登录→上报→积分→兑换→管理员取消→对账）并截图，步骤见 [DEPLOYMENT.md 第 9 节](DEPLOYMENT.md)。自动化已完成到"前端 dev server → `/api` 代理 → 后端 → MySQL"与登录页渲染截图。
