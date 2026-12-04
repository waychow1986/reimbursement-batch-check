# 系统现状：reimbursement-batch-check（报销明细核对）

> 本文只记录仓库代码中已有的事实，每条注明出处（仓库相对路径:行号）。
> 依据：交付 DLV-20261203-05783EF5FBC3 V1（处理卡住、进度、登录与搜索）发布后的代码（分支提交 4f4341d）。首次建立于交付 DLV-20261202-65F54F9E61BA V1；本次按该交付相对基线（提交 4317ad0）的改动更新了第 2～8、11～15 节的相应条目，其余保持原样。

## 1. 概览

- 一个内部 Web 工具：财务上传 Excel 报销明细，后台逐行检查并生成标注了问题的新表格；管理员为财务建账号。（`package.json:5`；`src/pages.ts:20-22`）
- 单一服务 `web`：同一 Node.js 进程内提供页面、JSON 接口和下载，并启动一个 worker 线程做后台检查。（`docs/deployment.json:4-10`；`src/server.ts:9-27`）
- 唯一的外部依赖是 PostgreSQL；不对接其他系统，不对接统一登录。（`docs/dependencies.json:3-48`；`src/config.ts:37-51`）
- 启动顺序：读取配置 → 建连接池 → 执行数据库迁移 → 引导第一个管理员 → 启动 worker 线程 → 监听端口。（`src/server.ts:19-27`）

## 2. 技术栈与版本

| 项 | 版本 / 取值 | 出处 |
|---|---|---|
| 运行时 | Node.js ≥ 22；镜像 `node:22-bookworm-slim` | `package.json:7-9`；`Dockerfile:1,9` |
| 语言 | TypeScript ~5.9.3（锁定 5.9.3），`target ES2022`、`module commonjs`、`strict` | `package.json:34`；`tsconfig.json:3-7` |
| Web 框架 | Express ^5.3.0（锁定 5.3.0） | `package.json:20` |
| Cookie 解析 | cookie-parser ^1.4.7 | `package.json:18` |
| 文件上传 | multer ^2.5.0（内存存储） | `package.json:21`；`src/uploads/routes.ts:18` |
| Excel 读写 | exceljs 4.4.0（固定版本） | `package.json:19`；`src/xlsx.ts` |
| 数据库驱动 | pg ^8.23.1 | `package.json:22` |
| 数据库 | PostgreSQL（要求 ≥ 13；平台容器镜像 `postgres:16`） | `docs/dependencies.json:7,27` |
| 单元 / 集成测试 | vitest ^3.2.7，supertest ^7.3.2 | `package.json:33,36` |
| 静态检查 | eslint ^9.39.5 + typescript-eslint ^8.74.0 | `package.json:32,35`；`eslint.config.mjs` |
| 端到端测试 | `@playwright/test` 1.65.1（固定），独立 `e2e/package.json`；另有 `pg` ^8.23.1、`@types/pg` ^8.23.1（故障注入用例直连测试库） | `e2e/package.json:9,11,13`；`e2e/helpers/db-fault.ts:1-3` |
| 前端 | 无框架、无构建：静态 HTML + 原生 JS（`public/`） | `public/*.html`；`public/js/*.js` |

## 3. 目录与模块

| 路径 | 作用 | 出处 |
|---|---|---|
| `src/server.ts` | 进程入口：迁移、管理员引导、启动 worker（异常退出 5 秒后重启，堆上限 1536 MB）、监听 | `src/server.ts:9-27` |
| `src/app.ts` | 组装 Express 应用：安全头、请求日志、`/healthz`、`/assets` 静态资源、会话、CSRF、各路由、统一错误处理 | `src/app.ts:39-93` |
| `src/config.ts` | 从环境变量读取配置 | `src/config.ts:37-70` |
| `src/db.ts` | 连接池（`max: 10`，连接名 `rbc-web`，连接超时 10 秒，`keepAlive`；监听连接池 `error` 事件只记日志）、迁移执行器、事务封装 | `src/db.ts:9-35,44-87` |
| `src/pages.ts` | 页面路由：读取 `public/*.html`，服务端注入导航 | `src/pages.ts:19-60` |
| `src/downloads.ts` | 模板与标注表格下载 | `src/downloads.ts:18-39` |
| `src/template.ts` | 模板列定义与模板生成 | `src/template.ts:5-26` |
| `src/auth/` | 口令散列（`password.ts`）、会话与闸门（`session.ts`）、登录/退出/改密接口（`routes.ts`）、管理员引导（`bootstrap.ts`）、不存在的用户名的假散列与用户名散列键（`phantom.ts`） | `src/auth/*.ts`；`src/auth/phantom.ts:1-17` |
| `src/admin/routes.ts` | 账号管理接口（只管理财务账号） | `src/admin/routes.ts:25-94` |
| `src/limits/routes.ts` | 类别上限接口 | `src/limits/routes.ts:25-75` |
| `src/uploads/` | 上传接口（`routes.ts`）、上传记录查询与接口表示（`model.ts`）、核对月份（`months.ts`）、搜索词解析与字面“包含”匹配（`search.ts`） | `src/uploads/*.ts`；`src/uploads/search.ts:1-22` |
| `src/check/` | 读表（`readSheet.ts`）、单元格取值解析（`values.ts`）、逐行规则（`rules.ts`，纯函数）、问题类型与文字（`messages.ts`） | `src/check/*.ts` |
| `src/worker/` | worker 线程入口（`worker.ts`）、取 worker 锁（`lock.ts`）、主循环与数据库稳定判定（`loop.ts`）、单份上传的检查点式处理与接管（`process.ts`）、短暂故障判定（`transient.ts`） | `src/worker/*.ts` |
| `src/annotate/annotate.ts` | 生成标注表格 | `src/annotate/annotate.ts` |
| `src/contracts.ts` | 接口返回结构的 TypeScript 类型 | `src/contracts.ts` |
| `src/log.ts`、`src/errors.ts`、`src/util.ts`、`src/xlsx.ts` | JSON 行日志、HTTP 错误、UUID 校验与上海时间格式化、exceljs 读写封装 | 各文件 |
| `db/migrations/` | SQL 迁移：`001_init.sql`、`002_resume_and_login.sql` | `db/migrations/*.sql` |
| `public/` | 页面 HTML、`common.js`（公共请求与交互）、`js/*.js`（各页脚本）、`style.css` | `public/` |
| `test/unit/`、`test/integration/` | 单元测试与集成测试 | `vitest.config.ts:5`；`vitest.integration.config.ts:5` |
| `e2e/` | Playwright 端到端测试；`e2e/helpers/db-fault*.ts` 为直连测试库的故障注入与只读观察辅助 | `e2e/playwright.config.ts`；`e2e/helpers/db-fault.ts:1-2` |
| `scripts/probe/db-probe.sh` | 数据库依赖探测脚本 | `docs/dependencies.json:22` |
| `docs/dependencies.json`、`docs/deployment.json` | 依赖声明与部署声明 | 各文件 |

## 4. 命令

| 用途 | 命令 | 内容 | 出处 |
|---|---|---|---|
| 安装 | `npm ci`；`npm ci --prefix e2e` | 安装根目录与 e2e 依赖 | `.ai-delivery/features/002-v1/runtime/deployment.json:2-5` |
| 静态检查 | `npm run lint` | `eslint .` + `tsc --noEmit -p tsconfig.json` + `tsc --noEmit -p e2e/tsconfig.json` | `package.json:13` |
| 构建 | `npm run build` | `tsc -p tsconfig.build.json`，输出 `dist/` | `package.json:11`；`tsconfig.build.json` |
| 启动 | `npm start` | `node dist/server.js` | `package.json:12` |
| 单元测试 | `npm test` | vitest，`test/unit/**/*.test.ts` | `package.json:14`；`vitest.config.ts` |
| 集成测试 | `npm run test:integration` | vitest，`test/integration/**/*.test.ts`，需要真实 PostgreSQL（`AIDH_DEP_DB_*`）；每个测试文件建独立 schema，结束时删除；文件串行，超时 120 秒 | `package.json:15`；`vitest.integration.config.ts`；`test/integration/helpers.ts:14-33` |
| 端到端测试 | `cd e2e && npm ci && npx playwright test` | 对 `AIDH_SERVICE_WEB_URL` 运行 `e2e/tests/**`；缺少该变量时直接报错；`workers: 1`、`retries: 0`、单用例 180 秒；以 `AIDH_SECRET_ADMIN_INITIAL_PASSWORD` 登录 admin 自建测试账号；故障注入用例（`recovery.spec.ts`）另需 `AIDH_DEP_DB_*` 直连被测服务所用的数据库，缺少 `AIDH_DEP_DB_ADDRESS` 时报错 | `e2e/playwright.config.ts:3-22`；`e2e/helpers/api.ts:6,12`；`e2e/helpers/db-fault.ts:6-22` |
| 全量端到端（部署声明） | 5 条 `cd e2e && npm ci && npx playwright test <文件…>`，合计覆盖 `e2e/tests/` 全部 13 个文件 | 第 1 条只跑 `recovery.spec.ts`，其余按文件分组 | `docs/deployment.json:14-20` |

## 5. 依赖、配置与部署

### 5.1 依赖

- `db`：PostgreSQL，本工具唯一的持久化存储（账号、会话、类别上限、上传记录与队列、原文件与标注表格、问题行、发票号码索引）；推荐形态 `container`（`docker.io/library/postgres:16`，UID/GID 999，数据目录 `/var/lib/postgresql/data/pgdata`，20 Gi 持久存储）；dev、test 都用真实实例。（`docs/dependencies.json:5-47`）
- 依赖说明中写明：端到端用例在测试环境以同一数据库账号连接，用 `pg_terminate_backend` 只断开本应用 worker 正在处理该用例自己那份上传的连接，并只读该上传在 `uploads` 中的 `status`、`processed_rows`、`total_rows`、`attempts`；客户提供实例时该账号须能终止同一角色的会话。（`docs/dependencies.json:7`）
- 接入字段（注入为 `AIDH_DEP_DB_*`）：`ADDRESS`（主机:端口）、`DATABASE`、`USER`、`PASSWORD`（机密）、`SSLMODE`（`disable` / `require`）。（`docs/dependencies.json:13-21`）
- 探测脚本 `scripts/probe/db-probe.sh`：用 bash + python3 按 PostgreSQL 协议握手（可选 TLS，支持 SCRAM-SHA-256 / MD5 / 明文认证）并查询服务器版本，结果只写 `reachable`、`authenticated`、`results: []`。（`scripts/probe/db-probe.sh:11-161`）
- 应用机密：`ADMIN_INITIAL_PASSWORD`（dev、test，必需）；`PROCESSING_ROW_DELAY_MS`（只在 test，必需，可测性开关）。（`docs/dependencies.json:49-62`）

### 5.2 环境变量（应用只读取这些）

| 变量 | 说明 | 出处 |
|---|---|---|
| `AIDH_DEP_DB_ADDRESS` | 必需；`主机[:端口]`，端口缺省 5432，支持 `[IPv6]` 写法 | `src/config.ts:31-35,40` |
| `AIDH_DEP_DB_DATABASE`、`AIDH_DEP_DB_USER`、`AIDH_DEP_DB_PASSWORD` | 必需 | `src/config.ts:46-48` |
| `AIDH_DEP_DB_SSLMODE` | 缺省 `disable`；只接受 `disable`、`require`；`require` 时 TLS 且校验服务器证书 | `src/config.ts:41-42,49`；`src/db.ts:15` |
| `AIDH_DEP_DB_AUTH_MODE` | 可缺；有值时只接受 `credential` | `src/config.ts:38-39` |
| `AIDH_SECRET_ADMIN_INITIAL_PASSWORD` | 库中还没有管理员时必需（缺少则启动失败），已有管理员时不使用 | `src/config.ts:67`；`src/auth/bootstrap.ts:8-10` |
| `AIDH_SECRET_PROCESSING_ROW_DELAY_MS` | 可缺；非正数或无法识别按 0；取整，最大 50；后台检查每 20 行额外等待 `值 × 20` 毫秒 | `src/config.ts:53-58,68`；`src/worker/process.ts:229` |
| `PORT` | 可缺，缺省 8080 | `src/config.ts:61-63` |

- 缺少或不合法的配置在启动时抛出 `ConfigError`，日志只记录变量名，进程以 1 退出。（`src/config.ts:18-29`；`src/server.ts:29-33`）

### 5.3 部署

- 部署声明：一个服务 `web`，用仓库根目录的 `Dockerfile` 构建，端口 8080，健康检查 `/healthz`，对外暴露；`testIdentities` 为空；`fullEndToEndCommands` 为 5 条分组的端到端命令（见第 4 节）。（`docs/deployment.json:3-20`）
- `Dockerfile`：两阶段；构建阶段 `npm ci`、`npm run build`、`npm prune --omit=dev`；运行阶段复制 `node_modules`、`dist`、`package.json`、`public`、`db/migrations`，`NODE_ENV=production`，以 `USER 10001` 运行 `node dist/server.js`。（`Dockerfile:1-19`）
- `.dockerignore` 排除 `node_modules`、`dist`、`e2e`、`test`、`.git`、`.ai-delivery`、`docs`、`scripts`、`coverage`。（`.dockerignore:1-9`）
- `/healthz`：执行 `SELECT 1`，成功返回 `{"status":"ok"}`，失败返回 503 `{"status":"unavailable"}`；不需要登录，不写请求日志。（`src/app.ts:32,46-53`）
- 告警规则（`operations.errorLogRules`）：`app-error-log`（`level` 为 `error` / `fatal`，high）；`upload-processing-crashed`（`event` = `upload.processing_crashed`，high）；`login-lockouts`（`event` = `auth.account_locked`，15 分钟 10 次，low）。（`docs/deployment.json:21-48`）
- 数据库迁移：启动时在 advisory lock `727002` 下执行 `db/migrations/*.sql`（按文件名排序），已执行的版本记在 `schema_migrations`，每个文件一个事务。（`src/db.ts:42-72`）
- 迁移 `002_resume_and_login.sql` 执行时，把旧版本残留的 `processing` 一次性按旧方式处理：`attempts + 1`，满 3 次改为 `failed`（`PROCESSING_ERROR`），否则重新排队并清空进度、总行数、开始时间与上限快照。（`db/migrations/002_resume_and_login.sql:11-19`）
- 多副本：worker 线程先取得 advisory lock `727001` 才处理队列，同一时刻只有一个处理者；取锁用一条专用连接（改名 `rbc-worker-lock`，永不归还连接池），每 2 秒执行一次 `pg_try_advisory_lock` 直到取得，不在服务端阻塞等锁；锁连接断开时 worker 退出，由主线程 5 秒后重启。（`src/worker/lock.ts:4,17-34`；`src/worker/worker.ts:13-19`；`src/server.ts:13-16`）
- 数据库连接名：web 连接池 `rbc-web`；worker 处理用连接池 `rbc-worker`（`max: 3`，`query_timeout` 120 秒）；worker 锁连接 `rbc-worker-lock`。（`src/db.ts:19`；`src/worker/worker.ts:13`；`src/worker/lock.ts:27`）

## 6. 接口

### 6.1 通用约定

- 接口路径 `/api/**`，请求与返回为 JSON（请求体上限 100 kB；上传用 multipart）；返回带 `Cache-Control: no-store`。（`src/app.ts:59,63`）
- 错误统一为 `{"error":{"code","message","details?"}}`；JSON 解析失败为 400 `VALIDATION_FAILED`；未捕获的错误为 500 `INTERNAL`，只记录错误类型。非 `/api/` 且浏览器要 HTML 时返回 HTML 错误页。（`src/app.ts:77-93`；`src/errors.ts`）
- 字段校验错误：400 `VALIDATION_FAILED`，`details.fields` 为 `{字段: 错误码}`。（`src/errors.ts:13-15`）
- 时间字段为 ISO 8601、`+08:00` 时区；页面显示 `YYYY-MM-DD HH:mm`（上海时间）。（`src/util.ts:4-16`）
- 未匹配的路径为 404 `NOT_FOUND`。（`src/app.ts:72`）
- CSRF：`/api/**` 的非 GET/HEAD/OPTIONS 请求，有 `Sec-Fetch-Site` 时只放行 `same-origin`、`none`；没有时若带 `Origin`，其 host 须等于 `Host` 或 `X-Forwarded-Host` 第一项；否则 403 `CSRF_REJECTED`。（`src/auth/session.ts:88-103`）
- 接口闸门 `apiGate`：未登录 401 `UNAUTHENTICATED`；临时口令未修改时除 `/api/auth/me`、`/api/auth/password`、`/api/auth/logout` 外 403 `PASSWORD_CHANGE_REQUIRED`；角色不符 403 `FORBIDDEN`。（`src/auth/session.ts:105-118`）
- 页面与下载闸门 `pageGate`：未登录 302 到 `/login?reason=required|expired&next=<原地址>`；临时口令未修改 302 到 `/change-password`；角色不符 302 到角色首页（admin → `/admin/users`，finance → `/`）。（`src/auth/session.ts:120-143`）

### 6.2 页面与下载（浏览器导航）

| 路径 | 角色 | 内容 | 出处 |
|---|---|---|---|
| `GET /login` | 不需要登录（已登录则跳到改密页或角色首页） | 登录页 | `src/pages.ts:41-47` |
| `GET /change-password` | 任意已登录（含临时口令未修改） | 修改密码 | `src/pages.ts:49-51` |
| `GET /` | finance | 上传核对（模板下载、上传、最近 5 次上传） | `src/pages.ts:53`；`public/js/upload.js:177` |
| `GET /history` | finance | 上传记录（按文件名搜索，按核对月份、状态、上传人筛选，分页） | `src/pages.ts:54`；`public/history.html:11-30`；`public/js/history.js` |
| `GET /uploads/:id` | finance | 一次上传的检查结果（问题行可按报销人或发票号码搜索、按问题类型筛选） | `src/pages.ts:55`；`public/result.html:60-79`；`public/js/result.js` |
| `GET /limits` | finance | 类别上限 | `src/pages.ts:56`；`public/js/limits.js` |
| `GET /admin/users` | admin | 账号管理 | `src/pages.ts:57`；`public/js/admin-users.js` |
| `GET /downloads/template.xlsx` | finance | 模板 `报销明细模板.xlsx` | `src/app.ts:69`；`src/downloads.ts:21-24` |
| `GET /downloads/uploads/:id/annotated` | finance | 标注表格，文件名为“原文件名去掉 .xlsx + `_核对结果.xlsx`”；未完成或没有标注表格为 409 `NOT_COMPLETED` | `src/downloads.ts:14-16,26-36` |
| `/assets/*` | 不需要登录 | `public/` 下的样式与脚本（拒绝 `.html`） | `src/app.ts:55-57` |

- 页面 HTML 中的 `<!--NAV-->` 由服务端替换为导航；finance 导航为“上传核对 / 上传记录 / 类别上限”，admin 为“账号管理”；临时口令未修改时不显示功能入口；姓名经 HTML 转义。（`src/pages.ts:19-36`）
- 前端轮询：上传页对处理中的上传每 2 秒查询、“最近上传”有处理中时每 2 秒刷新；上传记录页有处理中时每 2 秒刷新；结果页排队中或处理中时每 2 秒刷新。（`public/js/upload.js:123,198`；`public/js/history.js:189`；`public/js/result.js:305`）
- 上传记录页文件名搜索：搜索框（最多 100 字）停止输入 300 ms 或按回车后查询并回到第 1 页，Esc 或“×”清除；搜索文字记在地址 `q` 中，刷新后保留；有搜索时显示“在全部 N 条上传记录中，文件名包含“…”（且符合筛选条件）的有 M 条”；无匹配时显示无匹配提示与“清除搜索”“清除搜索和筛选”按钮；文件名中第一处匹配的文字以 `<mark>` 标出；只采用最后一次请求的结果；`allTotal` 为 0 时显示“还没有任何上传”而不显示列表与搜索框。（`public/history.html:11-16,30,34,43,46-48`；`public/js/history.js:7,39-71,129-170,176`）
- 结果页问题行搜索：一个搜索框（最多 100 字）同时匹配报销人与发票号码，交互同上（300 ms / 回车 / Esc / “×”），不记在地址中；清除搜索时保留问题类型筛选；显示“在这次上传的全部 N 个问题行中（问题类型：…），报销人或发票号码包含“…”的有 M 行”；无匹配时显示无匹配提示与“清除搜索”；问题类型按钮上的数量不随搜索变化；报销人、发票号码中匹配的文字以 `<mark>` 标出（发票号码忽略空白）。（`public/result.html:60-79`；`public/js/result.js:7,127-131,152-207,226-246`；`public/common.js:62-82`）
- 结果页处理出错文字：失败原因为 `PROCESSING_ERROR` 时显示“这份表格处理时出错，没有产生检查结果。请重新上传；多次出现时请联系管理员。”；上传记录页等处的失败摘要为“系统处理时出错，请重新上传”。（`public/js/result.js:118-121`；`src/uploads/model.ts:29-34`）
- 结果页取不到进度：上一次取到的状态为“处理中”而本次请求为网络失败或 5xx 时，保留最后一次的进度，显示“暂时取不到最新进度。系统正在自动重试……”及最后取到的时间（上海时间 HH:mm:ss），进度后显示“暂停中，系统恢复后接着检查”且不显示预计剩余时间，2 秒后再试；其他错误 5 秒后再试。（`public/result.html:11-13`；`public/js/result.js:73-80,248-255,284-299`）
- 登录后跳转：`next` 须为本站路径（单个 `/` 开头，不以 `//`、`/\` 开头，不含反斜杠、空白、控制字符），按本站地址解析后的最终值须再满足同样条件且解析结果不变，否则回到角色首页。（`public/js/login.js:20-63`）
- 宽度 ≤ 720 px 时，数据表格每行竖排为卡片，单元格前显示列名（`common.js` 按表头写入 `data-label`）。宽度 ≤ 720 px 时搜索框占满一行。（`public/style.css:126,168-170`；`public/common.js:140-146`）

### 6.3 登录与本人账号 `/api/auth`

| 接口 | 说明 | 出处 |
|---|---|---|
| `POST /login` `{username,password}` | 用户名不区分大小写；成功写会话 Cookie 并返回 `{user}`；错误：400 缺字段、401 `INVALID_CREDENTIALS`（“用户名或密码不正确”）、423 `ACCOUNT_LOCKED`（“连续 5 次密码错误，账号已锁定 15 分钟”，`details.lockedUntil`）、403 `ACCOUNT_DISABLED`（停用账号在口令正确时才提示）；不存在的用户名与真实账号返回相同的 401 / 423（见 11 节） | `src/auth/routes.ts:10-14,21-86` |
| `POST /logout` | 删除当前会话、清 Cookie，204 | `src/auth/routes.ts:88-92` |
| `GET /me` | 返回当前用户 `{id,username,displayName,role,mustChangePassword}` | `src/auth/routes.ts:94-96`；`src/contracts.ts:7` |
| `POST /password` `{currentPassword,newPassword,confirmPassword}` | 校验当前口令、口令规则、不能与当前相同、两次一致；成功后清除 `must_change_password` 并删除本人其他会话，204 | `src/auth/routes.ts:98-117` |

### 6.4 账号管理 `/api/admin`（admin）

| 接口 | 说明 | 出处 |
|---|---|---|
| `GET /users` | 全部账号（含 admin），按建立时间、用户名排序 | `src/admin/routes.ts:30-33` |
| `POST /users` `{displayName,username}` | 只建 finance 账号；姓名 1–50 字；用户名 `^[A-Za-z0-9._-]{1,32}$`；生成 12 位临时口令随结果返回一次（`temporaryPassword`），账号须首次登录改密；用户名重复 409 `USERNAME_TAKEN`；建号与删除该用户名在 `login_failures` 中的失败计次在同一事务中 | `src/admin/routes.ts:12,35-63` |
| `POST /users/:id/reset-password` | 生成新临时口令、解除锁定、删除该账号全部会话 | `src/admin/routes.ts:73-83` |
| `POST /users/:id/disable`、`/enable` | 停用（同时删除会话）/ 启用 | `src/admin/routes.ts:85-98` |

- 以上带 `:id` 的操作只能针对 finance 账号，否则 409 `NOT_FINANCE_ACCOUNT`；没有删除账号的接口。（`src/admin/routes.ts:65-71`）

### 6.5 类别上限 `/api/limits`（finance）

| 接口 | 说明 | 出处 |
|---|---|---|
| `GET /` | 全部类别，按名称中文排序；每项 `{id,name,limit,updatedBy,updatedAt}` | `src/limits/routes.ts:32-36`；`src/contracts.ts:14` |
| `POST /` `{name,limit}` | 名称去首尾空格、1–50 字、唯一（重复 409 `CATEGORY_EXISTS`）；上限为大于 0 的数，最多 10 位整数、2 位小数，存为两位小数字符串 | `src/limits/routes.ts:7-14,38-56` |
| `PUT /:id` `{limit}` | 只改上限（名称不可改） | `src/limits/routes.ts:58-65` |
| `DELETE /:id` | 删除类别，204 | `src/limits/routes.ts:67-72` |

### 6.6 上传与结果 `/api/uploads`（finance）

| 接口 | 说明 | 出处 |
|---|---|---|
| `POST /`（multipart：`file`、`checkMonth`、`mode`=`new`/`replace`、`replacesUploadId`） | 只收一个文件，上限 20 MB（超出 413 `FILE_TOO_LARGE`）；文件名须以 `.xlsx` 结尾（否则 400 `NOT_XLSX`），去掉路径与控制字符、最长 255 字、latin1 传来的 UTF-8 文件名还原；`checkMonth` 必填且须为本月及之前 23 个月之一（上海时间）；`replace` 时被替换的须为已完成、未被替换、且没有其他非失败上传正在替换它，否则 409 `REPLACE_TARGET_UNAVAILABLE`；成功后状态为 `queued`，201 返回 `{upload: UploadSummary}` | `src/uploads/routes.ts:16-43,57-96`；`src/uploads/months.ts` |
| `GET /?month&status&uploaderId&q&page&pageSize` | 上传记录，按上传时间倒序；`status` 可为 `queued`/`processing`/`completed`/`failed`/`replaced`（`completed` 只含未被替换的）；`q` 为文件名搜索（完整文件名“包含”匹配，见 6.7），与其他条件同时满足；`pageSize` 缺省 20、最大 100；返回 `UploadList` `{items,total,page,pageSize,allTotal}`，`total` 按筛选与搜索后计，`allTotal` 为不加任何筛选与搜索的全部上传记录条数 | `src/uploads/routes.ts:45,98-135`；`src/contracts.ts:34-41` |
| `GET /uploaders` | 有过上传的用户列表（供筛选） | `src/uploads/routes.ts:137-142` |
| `GET /replaceable` | 可被替换的上传（已完成、未被替换、没有进行中的替换），最多 200 条 | `src/uploads/routes.ts:144-152` |
| `GET /:id` | `UploadDetail`：在 `UploadSummary` 之上加排队信息（前面还有几份、正在处理哪份及其进度）、预计剩余秒数、各问题类型行数、上限快照、失败原因 | `src/uploads/routes.ts:154-159`；`src/uploads/model.ts:60-94` |
| `GET /:id/issues?type&q&page&pageSize` | 只在已完成时可查（否则 409 `NOT_COMPLETED`）；按行号排序；`type` 为七类问题之一时筛选；`q` 在这次上传的全部问题行中搜索：报销人显示文字“包含”`q`，或该行规范化发票号码（`invoice_entries.invoice_norm`，去全部空白）“包含”去全部空白后的 `q`，任一匹配即可，可与 `type` 同时使用；`total` 按筛选与搜索后计；`pageSize` 缺省 200、最大 500；每项 `{rowNumber,cells,issues}` | `src/uploads/routes.ts:161-192`；`src/contracts.ts:51-55` |

- `UploadSummary` 字段：`id, fileName, uploader{id,displayName}, uploadedAt, checkMonth, status, replaced, totalRows, processedRows, problemRows（仅已完成）, failureSummary（仅失败）, replaces, replacedBy`。（`src/contracts.ts:18-32`；`src/uploads/model.ts:36-54`）
- 失败原因 `failure`：`UNREADABLE`（不是可读的 Excel）、`MISSING_COLUMNS`（带 `missing`、`actualHeaders`、`expectedHeaders`）、`PROCESSING_ERROR`（处理出错）。（`src/check/readSheet.ts:8-11`；`src/uploads/model.ts:29-34`）
- 任何 finance 账号都能看、下载所有人的上传，接口不按上传人限制访问。（`src/uploads/routes.ts:95-166`；`src/downloads.ts:26-36`）
- 没有删除上传记录的接口。（`src/uploads/routes.ts`）

### 6.7 搜索参数 `q`

- 去掉首尾空白（含全角、不换行空格）后为空时等同于不搜索；中间空白保留；超过 100 个字为 400 `VALIDATION_FAILED`（`q: TOO_LONG`）。（`src/uploads/search.ts:5-14`）
- 匹配用 `strpos(lower(列), lower(参数)) > 0`：按字面“包含”，`%`、`_`、`\`、引号不作通配或转义解释，英文字母不区分大小写；搜索词只作为查询参数，不写入日志。（`src/uploads/search.ts:1,16-22`）

## 7. 数据模型（PostgreSQL，`db/migrations/001_init.sql`、`002_resume_and_login.sql`）

| 表 | 要点 | 出处 |
|---|---|---|
| `users` | `id uuid`、`username`（`lower(username)` 唯一）、`display_name`、`role`（`admin`/`finance`）、`password_hash`、`must_change_password`（缺省 true）、`status`（`active`/`disabled`）、`failed_attempts`、`locked_until`、`created_at`、`last_login_at` | `db/migrations/001_init.sql:2-15` |
| `sessions` | `token_hash`（主键，令牌的 SHA-256）、`user_id`（随用户级联删除）、`created_at`、`last_seen_at`、`expires_at` | `db/migrations/001_init.sql:17-24` |
| `category_limits` | `name` 唯一、`limit_amount numeric(12,2) > 0`、`updated_by`、`updated_at` | `db/migrations/001_init.sql:26-32` |
| `uploads` | `file_name`、`uploader_id`、`uploaded_at`（`clock_timestamp()`）、`check_month char(7)`、`status`（`queued`/`processing`/`completed`/`failed`）、`replaces_upload_id`、`replaced_by_upload_id`、`replaced_at`、`total_rows`、`processed_rows`、`problem_rows`、`issue_counts jsonb`、`limits_snapshot jsonb`、`failure jsonb`、`started_at`、`finished_at`、`attempts`（被中断的次数）；部分唯一索引保证同一份上传最多只有一份非失败的替换 | `db/migrations/001_init.sql:34-58` |
| `upload_files` | 每份上传一行：`original bytea`（原文件）、`annotated bytea`（标注表格） | `db/migrations/001_init.sql:60-64` |
| `row_issues` | 只存有问题的行：`(upload_id,row_number)` 主键、`cells jsonb`（六个必填列的显示文字）、`issues jsonb`、`types text[]`（GIN 索引） | `db/migrations/001_init.sql:66-74` |
| `invoice_entries` | 每份上传中每个非空发票号码（规范化后）及行号，处理中随检查点逐批写入；历史查重只比较已完成的上传；结果页发票号码搜索也用它 | `db/migrations/001_init.sql:76-82`；`src/worker/process.ts:147-154`；`src/uploads/routes.ts:179-184` |
| `login_failures` | 不存在的用户名的失败计次与锁定：`username_hash`（主键，`hex(SHA-256(用户名去首尾空白并小写))`，不存明文）、`failed_attempts`、`locked_until`、`updated_at` | `db/migrations/002_resume_and_login.sql:3-9`；`src/auth/phantom.ts:14-17` |
| `schema_migrations` | 已执行的迁移版本 | `src/db.ts:37` |

- 文件内容（原文件、标注表格）存在数据库中，不使用文件系统或对象存储。（`src/uploads/routes.ts:86`；`src/worker/process.ts:254`）
- 没有自动清理：上传记录、文件、结果长期保留；过期会话只在查询时被过滤，不做删除；`login_failures` 行也不删除（只在新建同名账号时删除）。（`src/auth/session.ts:65-73`；`src/admin/routes.ts:55`；仓库中无清理代码）

## 8. 后台处理

- 队列在 `uploads` 表中：取上传时间最早的一份 `queued`（`FOR UPDATE SKIP LOCKED`），置为 `processing`，清零进度与总行数，并把此刻全部类别上限保存为该次上传的 `limits_snapshot`；一次只处理一份。（`src/worker/process.ts:36-46`）
- 主循环：线程启动（含重启）后先等数据库稳定（每 1 秒 `SELECT 1`，连续成功 3 次），之后每一轮先接管残留的 `processing`，没有才取新排队；没有待处理时每 1 秒再查；处理被短暂故障中断或取队列出错（记 `worker.claim_failed`）后，都先等数据库稳定再继续，不依赖线程或进程重启。（`src/worker/loop.ts:17-50`）
- 处理一份上传期间独占一个数据库连接；该连接出错时不再归还连接池。（`src/worker/process.ts:158-176`）
- 处理步骤：读取第一张工作表 → 失败则标为 `failed` 并写原因 → 总行数只在为空时写一次 → 查历史发票（只比较已完成、未被替换、不是本次、不是本次所替换的那份上传）→ 从 `processed_rows` 处接着逐行检查 → 每个检查点在一个事务中写入这一批的问题行、发票索引与 `processed_rows` → 全部行检查完后读回本份全部问题行，计数并生成标注表格 → 在一个事务中写入标注表格、完成状态（`processed_rows = total_rows`）与各类问题行数，有替换目标时同时把它标为“已被本次替换”。（`src/worker/process.ts:136-156,190-268`）
- 替换在新上传处理完成时才生效；新上传失败时被选中的那份不被替换。（`src/worker/process.ts:260-265`）
- 进度：检查点至少每 500 ms 写一次，最后一行检查完时也写；`processed_rows` 恰为已检查且结果已落库的行数，同一次处理中不减少。（`src/worker/process.ts:14,191,220-237`）
- 预计剩余时间按已用时间与已处理行数线性估算。（`src/uploads/model.ts:76-80`）
- 短暂故障判定：Node 网络错误码（`ECONNREFUSED`、`ECONNRESET`、`ETIMEDOUT`、`EPIPE`、`EHOSTUNREACH`、`ENETUNREACH`、`ENOTFOUND`、`EAI_AGAIN`）、SQLSTATE `08xxx`、`57P01`～`57P03`、`53300`，以及 pg 驱动的连接中断、连接超时、查询读超时等消息；其余异常一律为非短暂。（`src/worker/transient.ts:1-22`）
- 中断恢复：处理中遇到短暂故障时状态保持 `processing`，记 `upload.processing_interrupted`；随后主循环接管时 `attempts + 1`，未满 3 次则保持 `processing`、不动进度、总行数、上限快照与开始时间，从检查点接着处理（记 `upload.processing_resumed`），满 3 次改为 `failed`（`PROCESSING_ERROR`，记 `upload.processing_failed`）。同一份上传最多尝试 3 次（含第一次）。（`src/worker/process.ts:11-12,48-74,124-128`）
- 非短暂异常：标为 `failed`（`PROCESSING_ERROR`）并记 `upload.processing_crashed`，不自动重试；标记失败的写库遇到短暂故障时每 2 秒重试直到写上。（`src/worker/process.ts:76-90,129-132`）
- 历史结果不随上限修改而重算：检查使用上传开始处理时的上限快照（接着处理时不重取），结果页显示该快照。（`src/worker/process.ts:39-41,215-216`；`src/uploads/model.ts:91`）

## 9. 检查规则

### 9.1 读表

- 只读第一张工作表，第一行为列标题；列标题去首尾空白后按名称找列（列顺序不限，重名取第一列，多余列忽略）；缺少七列中任一列则失败 `MISSING_COLUMNS`；无法打开为 `UNREADABLE`。（`src/check/readSheet.ts:17-40`）
- 从第 2 行起，整行所有单元格都为空的行跳过；行号为 Excel 中的原行号。（`src/check/readSheet.ts:42-54`）
- 模板列依次为：部门、报销人、报销日期、类别、发票号码、金额、事由；必填为前六列。（`src/template.ts:5-6`）

### 9.2 问题类型（固定顺序，即一行内的显示顺序）

| 代码 | 显示 | 判定 | 出处 |
|---|---|---|---|
| `DUPLICATE_INVOICE` | 发票号码重复 | 发票号码去掉全部空白后，与本表其他行或历史上传相同；写明本表行号，以及历史上传的文件名、上传时间（分钟）与行号 | `src/check/rules.ts:95-110`；`src/check/values.ts:45-48` |
| `OVER_LIMIT` | 金额超过类别上限 | 金额严格大于该类别上限（等于不算） | `src/check/rules.ts:133-137` |
| `NO_LIMIT` | 类别未设置上限 | 类别去首尾空白后与已设置类别名称不完全一致；有包含关系的相近类别时在说明中列出 | `src/check/rules.ts:124-132` |
| `DATE_NOT_IN_MONTH` | 日期不在本月 | 日期所在年月不等于核对月份 | `src/check/rules.ts:145-147` |
| `DATE_INVALID` | 日期无法识别 | 见 9.3 | `src/check/rules.ts:141-144` |
| `MISSING_REQUIRED` | 必填项缺失 | 六个必填列中去首尾空白后为空的列，全部列出；事由不检查 | `src/check/rules.ts:91-93` |
| `AMOUNT_INVALID` | 金额无法识别 | 见 9.3 | `src/check/rules.ts:112-121` |

- 一行的全部问题都列出；每个问题带 `type, title, message, columns` 及相应的附加字段（`sameFileRows`、`history`、`amount`、`limit`、`category`、`similarCategories`、`missing`、`rawValue`、`checkMonth`）。（`src/check/rules.ts:29-43,150-152`；`src/check/messages.ts:2-22`）
- 空单元格只计入“必填项缺失”，不再做该列的其他检查。（`src/check/rules.ts:96,114,124,141`）

### 9.3 取值解析

- 空白：去掉首尾空白（含全角空格、不换行空格）后为空。（`src/check/values.ts:35-43`）
- 金额：数字单元格，或可读成数字的文字（可带千分位逗号），须大于 0；负数、0、其他文字为无法识别；以百万分之一元的 BigInt 比较，避免浮点误差。（`src/check/values.ts:50-82`）
- 日期：Excel 日期单元格（取 UTC 年月日），或文字 `YYYY-M-D`、`YYYY/M/D`、`YYYY.M.D`、`YYYY年M月D日`；纯数字、缺年份、不存在的日期为无法识别。（`src/check/values.ts:98-118`）
- 公式单元格取计算结果；富文本拼接文字；超链接取文字。（`src/check/values.ts:8-33`）
- 金额按单一币种处理，没有币种换算。（`src/check/values.ts`；`src/check/rules.ts`）

## 10. 标注表格与模板

- 标注表格：在原文件基础上，只保留第一张工作表并改名“检查结果”，在最后一列之后加“检查结果”列（宽 60，自动换行），有问题的行整行浅黄底（`FFFFF2CC`），有问题的单元格红底（`FFFFC7CE`），说明按 ①② 分条写“标题：说明”；另加“核对摘要”工作表（原文件名、上传人、上传时间、核对月份、总行数、问题行数或“全部通过”、各类问题行数）。（`src/annotate/annotate.ts:9-74,96-104`）
- 原样回写失败时，按单元格值新建工作表再标注（不带原格式）。（`src/annotate/annotate.ts:76-94,105-108`）
- 原上传文件保持原样另存，不被修改。（`src/worker/process.ts:164`；`db/migrations/001_init.sql:60-64`）
- 模板：工作表“报销明细”，首行冻结加粗，报销日期列 `yyyy-mm-dd`、金额列 `#,##0.00`、发票号码列为文本格式；进程内缓存。（`src/template.ts:9-26`）

## 11. 账号、会话与安全

- 角色：`admin`（只能使用账号管理）与 `finance`（上传、结果、下载、上限、历史；所有 finance 权限相同）。（`src/app.ts:66-69`；`src/pages.ts:53-57`）
- 第一个管理员：启动时库中没有任何 admin 时，以 `AIDH_SECRET_ADMIN_INITIAL_PASSWORD` 建立用户名 `admin`、姓名“管理员”的账号（不要求首次改密）；口令不符合规则时只记警告，仍会建立。（`src/auth/bootstrap.ts:7-23`）
- 口令：scrypt（N=16384, r=8, p=1, 64 字节，16 字节随机盐），常量时间比较；规则为至少 8 位且同时含字母和数字；临时口令 12 位、去掉易混字符。（`src/auth/password.ts:3-54`）
- 登录锁定：真实账号连续 5 次口令错误锁定 15 分钟（计次在 `users`）。（`src/auth/routes.ts:10-11,62-77`）
- 不存在的用户名：一次查询同时取真实账号与 `login_failures` 的锁定状态；用户名不存在时，若该用户名已锁定直接返回与真实账号相同的 423，否则用模块内只生成一次的同参数假散列做一次 scrypt 校验，再在 `login_failures` 中计一次失败，满 5 次锁定 15 分钟并返回相同的 423，否则返回相同的 401；不加固定延时。按用户名（去首尾空白、小写）的 SHA-256 计次，不存明文。（`src/auth/routes.ts:30-61`；`src/auth/phantom.ts:1-17`）
- 会话：Cookie `rbc_session`（`HttpOnly`、`SameSite=Lax`、HTTPS 时 `Secure`），库中只存令牌的 SHA-256；空闲 2 小时或建立满 12 小时失效；停用账号的会话立即无效；`last_seen_at` 最多每分钟更新一次。（`src/auth/session.ts:6-8,36-86`）
- `trust proxy` 设为 1（按一层反向代理识别 HTTPS）。（`src/app.ts:42`）
- 安全头：`Content-Security-Policy`（`default-src 'self'`，脚本只允许本站，`style-src-attr 'unsafe-inline'`，`frame-ancestors 'none'`、`form-action 'self'`、`base-uri 'none'`）、`X-Content-Type-Options: nosniff`、`Referrer-Policy: same-origin`、`X-Frame-Options: DENY`；不发送 `X-Powered-By`。（`src/app.ts:21-27,41`）
- SQL 全部参数化；分页的 `LIMIT/OFFSET` 为校验过的整数。；搜索用 `strpos` 参数化匹配，不拼接搜索词。（`src/uploads/routes.ts:47-52,118-131,170-190`；`src/uploads/search.ts:16-22`）
- 已登录页面与下载返回 `Cache-Control: no-store`。（`src/auth/session.ts:140`；`src/downloads.ts:23,35`）

## 12. 日志

- 一行一个 JSON：`time, level, event, msg` 加白名单字段 `uploadId, userId, rows, durationMs, errorName, method, route, status, count`；不记录口令、Cookie、文件名、单元格内容、用户名与姓名。（`src/log.ts:1-26`）
- `auth.account_locked` 在不存在的用户名被锁定时也会记录，此时不带 `userId`。（`src/auth/routes.ts:57`）
- 搜索词（文件名、报销人、发票号码）与登录输入的用户名不写入日志（日志字段为白名单，相关代码不传入这些值）。（`src/log.ts:1-26`；`src/uploads/search.ts:1`；`src/auth/routes.ts:57,73`）
- 每个请求（`/healthz` 除外）记 `http.request`（方法、路由模板、状态码、耗时）。（`src/app.ts:29-37`）
- 主要事件：`server.started`、`server.start_failed`、`worker.started`、`worker.crashed`、`worker.exited`、`worker.claim_failed`、`worker.lock_connection_lost`、`worker.failed`、`db.client_error`（warn，连接池空闲连接断开）、`upload.received`、`upload.processed`、`upload.processing_interrupted`（warn）、`upload.processing_resumed`（info）、`upload.processing_failed`（error，满 3 次尝试）、`upload.processing_crashed`、`annotate.fallback`、`auth.login`、`auth.account_locked`、`auth.password_changed`、`auth.admin_bootstrapped`、`auth.admin_initial_password_weak`、`admin.user_created`、`admin.password_reset`、`admin.user_disabled`、`admin.user_enabled`、`http.unhandled_error`。（`src/server.ts`；`src/worker/*.ts`；`src/db.ts:33`；`src/uploads/routes.ts:93`；`src/annotate/annotate.ts:106`；`src/auth/*.ts`；`src/admin/routes.ts`；`src/app.ts:83`）

## 13. 测试

| 层 | 位置 | 内容 | 出处 |
|---|---|---|---|
| 单元 | `test/unit/` | 规则、取值解析、读表、月份、标注表格、模板、口令、配置、搜索词、短暂故障判定 | `test/unit/*.test.ts` |
| 集成 | `test/integration/` | 用 supertest 调 `createApp`，对真实 PostgreSQL 的独立 schema；登录与账号（含不存在的用户名的提示、锁定与响应时间）、上限、上传与后台处理（直接调用 `processUpload` 与接管函数）、短暂故障恢复（`pg-proxy.ts` 代理断连、真实 worker 线程与 advisory lock）、进度检查点、搜索、健康检查 | `test/integration/*.ts` |
| 端到端 | `e2e/tests/` | 登录与权限、模板、上传与进度、规则、历史查重与替换、标注表格、上限、上传记录、手机宽度布局、数据库短暂故障恢复（`recovery.spec.ts`，用 `pg_terminate_backend` 只断开处理本用例上传的 `rbc-worker` 连接）、进度数字（`progress.spec.ts`）、登录不暴露用户名（`login-enum.spec.ts`）、搜索（`search.spec.ts`）；造数经公开接口，用例自建自清账号 | `e2e/tests/*.spec.ts`；`e2e/helpers/api.ts`；`e2e/helpers/db-fault.ts` |

- 冒烟集：`.ai-delivery/smoke/index.json` 登记 2 个用例：`SMK-001` 规则与结果页（`rules.spec.ts`）、`SMK-002` 下载标注表格（`annotated.spec.ts`）。（`.ai-delivery/smoke/index.json`）

## 14. 约定

- 金额：内部以百万分之一元 BigInt 计算；接口字段为不带千分位的字符串（至少两位小数），显示文字带千分位。（`src/check/values.ts:84-91`）
- 时区：核对月份、上传时间显示与“本月”判断都按 Asia/Shanghai（固定 +8 小时）。（`src/uploads/months.ts:1-4`；`src/util.ts:4-16`）
- 接口错误码用大写下划线；字段错误码如 `REQUIRED`、`TOO_LONG`、`INVALID_FORMAT`、`LIMIT_INVALID`、`OUT_OF_RANGE`。（`src/errors.ts`；各 `routes.ts`）
- 接口返回结构集中定义在 `src/contracts.ts`。（`src/contracts.ts`）
- 新的数据库变更以新增 `db/migrations/NNN_*.sql` 文件的方式进行，启动时自动执行。（`src/db.ts:32-60`）
- 搜索：去首尾空白后为空即不搜索、最多 100 字、字面“包含”匹配且英文不区分大小写，前后端一致；发票号码与查重同样去全部空白后比较。（`src/uploads/search.ts`；`public/common.js:62-63`；`src/uploads/routes.ts:176-184`）
- 页面不做前端构建：页面 HTML 只经页面路由返回（服务端注入导航），脚本与样式经 `/assets/`。（`src/app.ts:55-57`；`src/pages.ts`）

## 15. 值得注意的现状

- 管理员初始口令不符合口令规则时仍会建立 admin，只记一条警告日志；而 `docs/dependencies.json` 的说明写的是“须至少 8 位且同时包含字母和数字”。（`src/auth/bootstrap.ts:11-13`；`docs/dependencies.json:52`）
- 没有过期会话的清理任务，`sessions` 表中过期行会一直保留。（`src/auth/session.ts:65-73`；仓库中无清理代码）
- 上传文件、标注表格以 `bytea` 存在 PostgreSQL 中且不清理，库容量随上传量增长。（`db/migrations/001_init.sql:60-64`；`docs/dependencies.json:7`）
- 后台处理为单一处理者、串行处理；多副本部署时只有拿到 advisory lock 的一个副本处理队列，锁被占用时每 2 秒再试。（`src/worker/lock.ts:17-34`）
- 主循环把表中的 `processing` 都视为本处理者被中断的残留并接管；同一数据库上若还连着另一个持有 worker 锁的实例（例如旧版本实例），上传由它处理。（`src/worker/loop.ts:38-40`）
- 满 3 次尝试的失败记 `upload.processing_failed`（error），按现有告警规则只命中 `app-error-log`，不命中 `upload-processing-crashed`。（`src/worker/process.ts:70`；`docs/deployment.json:23-38`）
- 不存在的用户名被锁定也记 `auth.account_locked`，计入 `login-lockouts` 告警（15 分钟 10 次）。（`src/auth/routes.ts:57`；`docs/deployment.json:39-47`）
- 预计剩余时间按 `started_at` 起的已用时间估算，中断后接着处理时 `started_at` 不变，中断期间的时间也计入。（`src/uploads/model.ts:76-80`；`src/worker/process.ts:48-60`）
- 标注表格只保留原文件的第一张工作表，其余工作表被删除。（`src/annotate/annotate.ts:99-100`）
- `README.md` 只有项目名与一句简介，没有运行说明。（`README.md:1-2`）
