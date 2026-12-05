# 部署方案（OPS-01 / Issue #15）

> 主责：李金平（jipi151） · 优先级 P0 · 对应任务 [OPS-01 完成可重复部署与演示环境](https://github.com/jiaxinwei39-a11y/SE-Carbon-neutlrality/issues/15)

本文给出从干净环境到核心业务闭环的可重复部署步骤，并附本机真实部署/重启/连通验证记录。

## 1. 部署拓扑与端口

| 组件 | 技术 | 默认端口 | 说明 |
|---|---|---|---|
| 数据库 | MySQL 8.0+（InnoDB） | 3306 | 库名 `gts`，字符集 `utf8mb4` |
| 后端 | Spring Boot 4.1.2（JDK 21+，编译目标 21） | 8080 | context-path `/api` |
| 前端 | Vue 3 + Vite 6（Node ≥ 18） | 5173（dev）/ 静态托管 | dev 代理 `/api` → 后端 |

## 2. 依赖版本锁定

| 项 | 锁定方式 | 关键版本 |
|---|---|---|
| 后端 | `gts-backend/pom.xml`：`spring-boot-starter-parent` 4.1.2 锁定 BOM；`java.version=21` | Spring Boot 4.1.2 / Spring 7.0.10 / Tomcat 11.0.27 / mysql-connector-j（由 BOM 管） |
| 前端 | `frontend/package-lock.json` 锁定精确版本 | vue 3.5 / vite 6 / pinia 3 / vue-router 4 / typescript 5 |
| 运行环境 | 本机实测 | JDK 25.0.1（编译目标 21）、Maven 3.9.11、MySQL 8.0.45、Node 24.21 |

> 完整后端依赖树见 `docs/04-ops/evidence/dependency-tree.txt`。

## 3. 凭据与配置（真实密码不进 Git）

- 后端数据库口令通过环境变量 `GTS_DB_PASSWORD` 注入，`application.properties` 只留空占位。
- 部署示例见 [`deploy/env.example`](../../deploy/env.example)（只含占位符）。
- 前端变量见 `frontend/.env.example`（`VITE_` 前缀会被打包进产物，只能放地址，不放密钥）。

## 4. 首次部署（干净环境）

### 4.1 初始化数据库

```bash
# 空库初始化（schema.sql 带安装闸门：检测到已有结构会中止，防止假升级）
mysql -uroot -p < db/schema.sql
# 演示种子（只插入不覆盖；含 U001~U004 演示账号、规则、商品）
mysql -uroot -p gts < db/seed.sql
```

> 已有库升级必须走 `db/migrations/` 的 V1→V2→V3→V4，不要重跑 schema.sql（见 `db/migrations/README.md`）。

### 4.2 构建并启动后端

```powershell
$env:GTS_DB_PASSWORD="你的MySQL口令"        # 口令只进环境变量
cd gts-backend
mvn -DskipTests package                      # 产出 target/gts-backend-1.0.0.jar
java -jar target/gts-backend-1.0.0.jar       # 默认 8080；被占用加 --server.port=8082
```

### 4.3 启动前端

```powershell
cd frontend
npm install          # 或 pnpm install --frozen-lockfile
# 复制 .env.example → .env.local，设 VITE_DATA_SOURCE=api、VITE_PROXY_TARGET=http://localhost:8080
npm run dev          # http://localhost:5173，/api 代理到后端
# 生产构建
npm run build        # 多文件 dist/（nginx 托管）；npm run build:single 为单文件桌面版
```

### 4.4 演示账号（由 seed.sql 创建）

| 角色 | 账号 | 口令 |
|---|---|---|
| 普通用户 | 13800138000 | 123456 |
| 普通用户 | 13900139000 | 123456 |
| 普通用户 | 13700137000 | 123456 |
| 管理员 | admin | 123456 |

## 5. 连通性与核心闭环验证

一键脚本 [`deploy/verify-deployment.ps1`](../../deploy/verify-deployment.ps1) 会完成：前置检查 → 初始化库 → 构建 → 启动 → 核心闭环（登录 → 查账户 → 上报行程 → 幂等重放 → 对账 → 概览）。

```powershell
pwsh -File deploy/verify-deployment.ps1 -DbName gts_ops -Port 18090 -InitDb -Start -RecreateDb
```

前端对真实后端的联调冒烟（不经过浏览器，走与前端一致的链路）：

```bash
node frontend/scripts/smoke-api.mjs http://localhost:8080/api
```

## 6. 日志与排错

| 现象 | 排查 | 解决 |
|---|---|---|
| 启动报 `Port 8080 was already in use` | `netstat -ano | findstr 8080` | 换 `--server.port=8082`，并把前端 `VITE_PROXY_TARGET` 改到 8082 |
| `Access denied for user 'root'` | 口令是否通过 `GTS_DB_PASSWORD` 注入 | 设置环境变量后重启终端/服务 |
| schema.sql 报“检测到已有结构” | 旧库上跑 schema 被安装闸门拦截 | 改走 `db/migrations/` V1→V2→V3→V4 |
| 中文乱码 | 连接串/客户端字符集 | 连接串带 `characterEncoding=utf8`；mysql 客户端加 `--default-character-set=utf8mb4` |
| 后端日志 | 默认 DEBUG 打印 SQL | `gts-backend` 启动日志（`--logging.level.com.gts=DEBUG` 已在配置中） |

## 7. 本机真实部署/重启记录（证据）

被测代码提交：`9fc59cf`（`9fc59cfa9a13c38ee3680510f51e35e7675cbf64`，含 `0d2dd6b` 的后端修复）；后端产物：`target/gts-backend-1.0.0.jar`，SHA-256 `e3dfa0f712be9f1444ad775fc6414c722d175d4f76ba39091e00fa77bb2c6d51`；执行时间：2026-12-05；执行人：李金平（jipi151）。

> 构建不是“复用旧 jar”：先在该提交上执行 `mvn clean package -DskipTests`（日志与产物哈希见 `evidence/build-regression.log`、`evidence/build-provenance-regression.txt`），随后验证脚本自身又执行了一次 `mvn package`（`verify-deployment.log` 第 3 步记录 `mvn package ok` 与同一 jar 哈希），再用该 jar 启动。

| 步骤 | 结果 | 证据 |
|---|---|---|
| 前置检查（Java/Maven/MySQL 可达） | 通过 | `docs/04-ops/evidence/verify-deployment.log` |
| 干净库 `gts_ops` 初始化（schema+seed） | 通过，结构版本 V1-V4 | 同上 |
| 从源码构建（`mvn clean package -DskipTests`，提交 `9fc59cf`） | BUILD SUCCESS，jar SHA-256 `e3dfa0f7…` | `evidence/build-regression.log`、`build-provenance-regression.txt` |
| 验证脚本内构建（`mvn package`） | 通过（非跳过），jar 哈希与上表一致 | `verify-deployment.log` 第 3 步 |
| 后端启动 + 登录 | 通过 | 同上 |
| 核心闭环（登录→账户43→上报+15→幂等重放→对账0差异→概览） | 17/17 通过 | 同上 |
| 前端联调冒烟（注册/登录/上报/幂等/越权） | 31/31 通过 | `docs/04-ops/evidence/smoke-api.log` |
| 重启后状态持久化 | U001 余额 58 重启后仍 58（存 MySQL） | `docs/04-ops/evidence/restart.log` |
| 前端生产构建 | `vite build` 成功 | `docs/04-ops/evidence/frontend-build.log` |
| **干净克隆复现**（clone `9fc59cf` → 按 `package-lock` 装依赖 → 跑克隆内的 `deploy/verify-deployment.ps1`） | 17/17 + 冒烟 31/31 | `docs/04-ops/evidence/clean-clone.log` |
| **升级路径实测**（V1→V2→灌种子→V3→V4） | 结构 V1-V4；数据 3/3/43 保留；重复执行 V4 被拒；升级库可正常登录（余额 43） | `docs/04-ops/evidence/upgrade-path.log` |
| **机器环境记录** | OS/CPU/内存/时区/磁盘/JDK/Maven/MySQL/Node/Git | `docs/04-ops/evidence/machine-env.txt` |
| **前端 dev server + 代理连通** | `vite` 就绪；经 `:5173/api` 登录 U001、商品 total=7、余额 43；登录页截图 | `docs/04-ops/evidence/frontend-connectivity.log`、`frontend-login.png` |
| **浏览器点击联调（自动化）** | 登录（43 分）→上报 12km（+18）→积分 61→商城 7 件；管理员取消订单→对账“未发现差异” | `docs/04-ops/evidence/e2e/`（11 张截图 + 日志 + README） |

> 说明：jar 不是逐字节可复现（打包时间戳进入归档），因此每次构建各自记录 SHA-256；关联依据是 `build-regression.log` 与 `build-provenance-regression.txt` 中的 commit + 产物哈希。干净克隆中的构建得到 `febdbfdd…`，与本机构建 `e3dfa0f7…` 不同，属正常现象。
>
> 浏览器点击联调已用无头 Edge + CDP 自动完成（真实页面、真实后端、真实写库），见 `docs/04-ops/evidence/e2e/README.md`；未覆盖“确认发放”按钮的 UI 点击（接口级 TC-16 已覆盖）。

## 8. AI 使用记录（本环节）

- 工具：DeepSeek 编程助手（本机 DSH）。
- 使用环节：部署文档与验证脚本编写。
- 做了什么：生成部署方案初稿与 `verify-deployment.ps1` 验证脚本骨架。
- 人工修改与验证：验证脚本针对本机 Windows PowerShell 5.1 做了多处修正（原生命令 stderr 干扰、`$checks` 作用域、JSON 请求体被 curl 参数引用截断改为 `Invoke-WebRequest` 等）；部署/重启/连通全部在本机真实执行，日志未改写。
- 经验：Windows PowerShell 5.1 传参给原生命令时会破坏含引号的 JSON，改用 `Invoke-WebRequest` 更稳；含中文注释的 `.ps1` 在无 BOM 时会被 5.1 按 GBK 误读，脚本正文保持 ASCII。

## 9. 浏览器点击联调（已自动完成）

用无头 Edge（`--remote-debugging-port`）+ CDP `Runtime.evaluate` 操作真实页面完成，**不是 mock、不是接口直调**；截图由浏览器 `Page.captureScreenshot` 生成。

覆盖：登录（43 分）→ 上报 12 km（服务端核算 **+18 分**）→ 积分页 61 分 → 商城 7 件商品 → 管理员登录 → 订单取消（状态变「已取消」）→ 对账「未发现差异」。

证据：`docs/04-ops/evidence/e2e/`（14 张截图 + `e2e-log.json` + `e2e-admin-log.json` + README）。

如需人工复核，按下列步骤重走一遍即可（结果应与上表一致）：

1. 后端：`$env:GTS_DB_PASSWORD=...; java -jar gts-backend/target/gts-backend-1.0.0.jar --server.port=8080`
2. 前端：`frontend/.env.local` 设 `VITE_DATA_SOURCE=api`、`VITE_API_BASE_URL=/api`、`VITE_PROXY_TARGET=http://127.0.0.1:8080`，然后 `npm run dev`
3. 打开 `http://localhost:5173`：登录(13800138000/123456) → 上报行程 → 积分/流水 → 商城 → 用 `admin/123456` 登录 → 订单管理取消 → 积分对账

> 注意：登录页底部“当前为前端演示版…未连接真实后端”是 `LoginView.vue:83` 的**静态文案**（无 `v-if`），api 模式下也会显示，不能作为 mock/api 判断依据；建议前端按 `isMock` 条件渲染。
