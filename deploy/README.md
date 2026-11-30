# deploy/ 部署目录（OPS-01 / Issue #15）

| 文件 | 说明 |
|---|---|
| [env.example](env.example) | 环境变量示例（只含占位符，真实密码不进 Git） |
| [verify-deployment.ps1](verify-deployment.ps1) | 部署验证脚本：前置检查 → 初始化库 → 构建 → 启动 → 核心闭环 → 报告 |
| 完整部署方案 | 见 [../docs/04-ops/DEPLOYMENT.md](../docs/04-ops/DEPLOYMENT.md) |

## 快速验证

```powershell
# 1) 从零开始：重建 gts_ops 库 + 构建 + 启动 + 核心闭环
pwsh -File deploy/verify-deployment.ps1 -DbName gts_ops -Port 18090 -InitDb -Start -RecreateDb

# 2) 只测已运行的后端
pwsh -File deploy/verify-deployment.ps1 -BaseUrl http://127.0.0.1:8080/api
```
