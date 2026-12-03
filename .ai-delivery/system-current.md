# 系统现状：reimbursement-batch-check（报销明细核对）

> 本文只记录仓库代码中已有的事实，每条注明出处（仓库相对路径:行号）。
> 依据：交付 DLV-20261202-65F54F9E61BA V1 发布后的代码（分支提交 7b1f0e2）。本文件为首次建立（新项目，此前没有系统现状）。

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
| 文件上传 | multer ^2.5.0（内存存储） | `package.json:21`；`src/uploads/routes.ts:15` |
| Excel 读写 | exceljs 4.4.0（固定版本） | `package.json:19`；`src/xlsx.ts` |
| 数据库驱动 | pg ^8.23.1 | `package.json:22` |
| 数据库 | PostgreSQL（要求 ≥ 13；平台容器镜像 `postgres:16`） | `docs/dependencies.json:7,27` |
| 单元 / 集成测试 | vitest ^3.2.7，supertest ^7.3.2 | `package.json:33,36` |
| 静态检查 | eslint ^9.39.5 + typescript-eslint ^8.74.0 | `package.json:32,35`；`eslint.config.mjs` |
| 端到端测试 | `@playwright/test` 1.65.1（固定），独立 `e2e/package.json` | `e2e/package.json:7` |
| 前端 | 无框架、无构建：静态 HTML + 原生 JS（`public/`） | `public/*.html`；`public/js/*.js` |

## 3. 目录与模块

| 路径 | 作用 | 出处 |
|---|---|---|
| `src/server.ts` | 进程入口：迁移、管理员引导、启动 worker（异常退出 5 秒后重启，堆上限 1536 MB）、监听 | `src/server.ts:9-27` |
| `src/app.ts` | 组装 Express 应用：安全头、请求日志、`/healthz`、`/assets` 静态资源、会话、CSRF、各路由、统一错误处理 | `src/app.ts:39-93` |
| `src/config.ts` | 从环境变量读取配置 | `src/config.ts:37-70` |
| `src/db.ts` | 连接池（`max: 10`）、迁移执行器、事务封装 | `src/db.ts:8-75` |
| `src/pages.ts` | 页面路由：读取 `public/*.html`，服务端注入导航 | `src/pages.ts:19-60` |
| `src/downloads.ts` | 模板与标注表格下载 | `src/downloads.ts:18-39` |
| `src/template.ts` | 模板列定义与模板生成 | `src/template.ts:5-26` |
| `src/auth/` | 口令散列（`password.ts`）、会话与闸门（`session.ts`）、登录/退出/改密接口（`routes.ts`）、管理员引导（`bootstrap.ts`） | `src/auth/*.ts` |
| `src/admin/routes.ts` | 账号管理接口（只管理财务账号） | `src/admin/routes.ts:25-94` |
| `src/limits/routes.ts` | 类别上限接口 | `src/limits/routes.ts:25-75` |
| `src/uploads/` | 上传接口（`routes.ts`）、上传记录查询与接口表示（`model.ts`）、核对月份（`months.ts`） | `src/uploads/*.ts` |
| `src/check/` | 读表（`readSheet.ts`）、单元格取值解析（`values.ts`）、逐行规则（`rules.ts`，纯函数）、问题类型与文字（`messages.ts`） | `src/check/*.ts` |
| `src/worker/` | worker 线程主循环（`worker.ts`）与单份上传的处理（`process.ts`） | `src/worker/*.ts` |
| `src/annotate/annotate.ts` | 生成标注表格 | `src/annotate/annotate.ts` |
| `src/contracts.ts` | 接口返回结构的 TypeScript 类型 | `src/contracts.ts` |
| `src/log.ts`、`src/errors.ts`、`src/util.ts`、`src/xlsx.ts` | JSON 行日志、HTTP 错误、UUID 校验与上海时间格式化、exceljs 读写封装 | 各文件 |
| `db/migrations/` | SQL 迁移（目前只有 `001_init.sql`） | `db/migrations/001_init.sql` |
| `public/` | 页面 HTML、`common.js`（公共请求与交互）、`js/*.js`（各页脚本）、`style.css` | `public/` |
| `test/unit/`、`test/integration/` | 单元测试与集成测试 | `vitest.config.ts:5`；`vitest.integration.config.ts:5` |
| `e2e/` | Playwright 端到端测试 | `e2e/playwright.config.ts` |
| `scripts/probe/db-probe.sh` | 数据库依赖探测脚本 | `docs/dependencies.json:22` |
| `docs/dependencies.json`、`docs/deployment.json` | 依赖声明与部署声明 | 各文件 |

## 4. 命令

| 用途 | 命令 | 内容 | 出处 |
|---|---|---|---|
| 安装 | `npm ci`；`npm ci --prefix e2e` | 安装根目录与 e2e 依赖 | `.ai-delivery/features/001-v1/runtime/deployment.json:2-5` |
| 静态检查 | `npm run lint` | `eslint .` + `tsc --noEmit -p tsconfig.json` + `tsc --noEmit -p e2e/tsconfig.json` | `package.json:13` |
| 构建 | `npm run build` | `tsc -p tsconfig.build.json`，输出 `dist/` | `package.json:11`；`tsconfig.build.json` |
| 启动 | `npm start` | `node dist/server.js` | `package.json:12` |
| 单元测试 | `npm test` | vitest，`test/unit/**/*.test.ts` | `package.json:14`；`vitest.config.ts` |
| 集成测试 | `npm run test:integration` | vitest，`test/integration/**/*.test.ts`，需要真实 PostgreSQL（`AIDH_DEP_DB_*`）；每个测试文件建独立 schema，结束时删除；文件串行，超时 120 秒 | `package.json:15`；`vitest.integration.config.ts`；`test/integration/helpers.ts:14-33` |
| 端到端测试 | `cd e2e && npm ci && npx playwright test` | 对 `AIDH_SERVICE_WEB_URL` 运行 `e2e/tests/**`；缺少该变量时直接报错；`workers: 1`、`retries: 0`、单用例 180 秒；以 `AIDH_SECRET_ADMIN_INITIAL_PASSWORD` 登录 admin 自建测试账号 | `e2e/playwright.config.ts:3-22`；`e2e/helpers/api.ts:6,12` |

## 5. 依赖、配置与部署

### 5.1 依赖

- `db`：PostgreSQL，本工具唯一的持久化存储（账号、会话、类别上限、上传记录与队列、原文件与标注表格、问题行、发票号码索引）；推荐形态 `container`（`docker.io/library/postgres:16`，UID/GID 999，数据目录 `/var/lib/postgresql/data/pgdata`，20 Gi 持久存储）；dev、test 都用真实实例。（`docs/dependencies.json:5-47`）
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
| `AIDH_SECRET_PROCESSING_ROW_DELAY_MS` | 可缺；非正数或无法识别按 0；取整，最大 50；后台检查每 20 行额外等待 `值 × 20` 毫秒 | `src/config.ts:53-58,68`；`src/worker/process.ts:128` |
| `PORT` | 可缺，缺省 8080 | `src/config.ts:61-63` |

- 缺少或不合法的配置在启动时抛出 `ConfigError`，日志只记录变量名，进程以 1 退出。（`src/config.ts:18-29`；`src/server.ts:29-33`）

### 5.3 部署

- 部署声明：一个服务 `web`，用仓库根目录的 `Dockerfile` 构建，端口 8080，健康检查 `/healthz`，对外暴露；`testIdentities` 为空。（`docs/deployment.json:3-13`）
- `Dockerfile`：两阶段；构建阶段 `npm ci`、`npm run build`、`npm prune --omit=dev`；运行阶段复制 `node_modules`、`dist`、`package.json`、`public`、`db/migrations`，`NODE_ENV=production`，以 `USER 10001` 运行 `node dist/server.js`。（`Dockerfile:1-19`）
- `.dockerignore` 排除 `node_modules`、`dist`、`e2e`、`test`、`.git`、`.ai-delivery`、`docs`、`scripts`、`coverage`。（`.dockerignore:1-9`）
- `/healthz`：执行 `SELECT 1`，成功返回 `{"status":"ok"}`，失败返回 503 `{"status":"unavailable"}`；不需要登录，不写请求日志。（`src/app.ts:32,46-53`）
- 告警规则（`operations.errorLogRules`）：`app-error-log`（`level` 为 `error` / `fatal`，high）；`upload-processing-crashed`（`event` = `upload.processing_crashed`，high）；`login-lockouts`（`event` = `auth.account_locked`，15 分钟 10 次，low）。（`docs/deployment.json:14-41`）
- 数据库迁移：启动时在 advisory lock `727002` 下执行 `db/migrations/*.sql`（按文件名排序），已执行的版本记在 `schema_migrations`，每个文件一个事务。（`src/db.ts:25-60`）
- 多副本：worker 线程先取得 advisory lock `727001` 才处理队列，同一时刻只有一个处理者；锁连接断开时 worker 退出，由主线程 5 秒后重启。（`src/worker/worker.ts:7-20`；`src/server.ts:13-16`）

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
| `GET /history` | finance | 上传记录（按核对月份、状态、上传人筛选，分页） | `src/pages.ts:54`；`public/js/history.js` |
| `GET /uploads/:id` | finance | 一次上传的检查结果 | `src/pages.ts:55`；`public/js/result.js` |
| `GET /limits` | finance | 类别上限 | `src/pages.ts:56`；`public/js/limits.js` |
| `GET /admin/users` | admin | 账号管理 | `src/pages.ts:57`；`public/js/admin-users.js` |
| `GET /downloads/template.xlsx` | finance | 模板 `报销明细模板.xlsx` | `src/app.ts:69`；`src/downloads.ts:21-24` |
| `GET /downloads/uploads/:id/annotated` | finance | 标注表格，文件名为“原文件名去掉 .xlsx + `_核对结果.xlsx`”；未完成或没有标注表格为 409 `NOT_COMPLETED` | `src/downloads.ts:14-16,26-36` |
| `/assets/*` | 不需要登录 | `public/` 下的样式与脚本（拒绝 `.html`） | `src/app.ts:55-57` |

- 页面 HTML 中的 `<!--NAV-->` 由服务端替换为导航；finance 导航为“上传核对 / 上传记录 / 类别上限”，admin 为“账号管理”；临时口令未修改时不显示功能入口；姓名经 HTML 转义。（`src/pages.ts:19-36`）
- 前端轮询：上传页对处理中的上传每 2 秒查询、“最近上传”有处理中时每 3 秒刷新；上传记录页有处理中时每 3 秒刷新；结果页排队中或处理中时每 2 秒刷新。（`public/js/upload.js:123,198`；`public/js/history.js:137`；`public/js/result.js:226`）
- 登录后跳转：`next` 须为本站路径（单个 `/` 开头，不以 `//`、`/\` 开头，不含反斜杠、空白、控制字符），按本站地址解析后的最终值须再满足同样条件且解析结果不变，否则回到角色首页。（`public/js/login.js:20-63`）
- 宽度 ≤ 720 px 时，数据表格每行竖排为卡片，单元格前显示列名（`common.js` 按表头写入 `data-label`）。（`public/style.css:126`；`public/common.js:118-124`）

### 6.3 登录与本人账号 `/api/auth`

| 接口 | 说明 | 出处 |
|---|---|---|
| `POST /login` `{username,password}` | 用户名不区分大小写；成功写会话 Cookie 并返回 `{user}`；错误：400 缺字段、401 `INVALID_CREDENTIALS`、423 `ACCOUNT_LOCKED`（`details.lockedUntil`）、403 `ACCOUNT_DISABLED`（停用账号在口令正确时才提示） | `src/auth/routes.ts:15-59` |
| `POST /logout` | 删除当前会话、清 Cookie，204 | `src/auth/routes.ts:61-65` |
| `GET /me` | 返回当前用户 `{id,username,displayName,role,mustChangePassword}` | `src/auth/routes.ts:67-69`；`src/contracts.ts:7` |
| `POST /password` `{currentPassword,newPassword,confirmPassword}` | 校验当前口令、口令规则、不能与当前相同、两次一致；成功后清除 `must_change_password` 并删除本人其他会话，204 | `src/auth/routes.ts:71-90` |

### 6.4 账号管理 `/api/admin`（admin）

| 接口 | 说明 | 出处 |
|---|---|---|
| `GET /users` | 全部账号（含 admin），按建立时间、用户名排序 | `src/admin/routes.ts:28-31` |
| `POST /users` `{displayName,username}` | 只建 finance 账号；姓名 1–50 字；用户名 `^[A-Za-z0-9._-]{1,32}$`；生成 12 位临时口令随结果返回一次（`temporaryPassword`），账号须首次登录改密；用户名重复 409 `USERNAME_TAKEN` | `src/admin/routes.ts:10,33-56` |
| `POST /users/:id/reset-password` | 生成新临时口令、解除锁定、删除该账号全部会话 | `src/admin/routes.ts:66-76` |
| `POST /users/:id/disable`、`/enable` | 停用（同时删除会话）/ 启用 | `src/admin/routes.ts:78-91` |

- 以上带 `:id` 的操作只能针对 finance 账号，否则 409 `NOT_FINANCE_ACCOUNT`；没有删除账号的接口。（`src/admin/routes.ts:58-64`）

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
| `POST /`（multipart：`file`、`checkMonth`、`mode`=`new`/`replace`、`replacesUploadId`） | 只收一个文件，上限 20 MB（超出 413 `FILE_TOO_LARGE`）；文件名须以 `.xlsx` 结尾（否则 400 `NOT_XLSX`），去掉路径与控制字符、最长 255 字、latin1 传来的 UTF-8 文件名还原；`checkMonth` 必填且须为本月及之前 23 个月之一（上海时间）；`replace` 时被替换的须为已完成、未被替换、且没有其他非失败上传正在替换它，否则 409 `REPLACE_TARGET_UNAVAILABLE`；成功后状态为 `queued`，201 返回 `{upload: UploadSummary}` | `src/uploads/routes.ts:13-40,54-93`；`src/uploads/months.ts` |
| `GET /?month&status&uploaderId&page&pageSize` | 上传记录，按上传时间倒序；`status` 可为 `queued`/`processing`/`completed`/`failed`/`replaced`（`completed` 只含未被替换的）；`pageSize` 缺省 20、最大 100；返回 `{items,total,page,pageSize}` | `src/uploads/routes.ts:42,95-123` |
| `GET /uploaders` | 有过上传的用户列表（供筛选） | `src/uploads/routes.ts:125-130` |
| `GET /replaceable` | 可被替换的上传（已完成、未被替换、没有进行中的替换），最多 200 条 | `src/uploads/routes.ts:132-140` |
| `GET /:id` | `UploadDetail`：在 `UploadSummary` 之上加排队信息（前面还有几份、正在处理哪份及其进度）、预计剩余秒数、各问题类型行数、上限快照、失败原因 | `src/uploads/routes.ts:142-147`；`src/uploads/model.ts:60-94` |
| `GET /:id/issues?type&page&pageSize` | 只在已完成时可查（否则 409 `NOT_COMPLETED`）；按行号排序；`type` 为七类问题之一时筛选；`pageSize` 缺省 200、最大 500；每项 `{rowNumber,cells,issues}` | `src/uploads/routes.ts:149-166`；`src/contracts.ts:42-46` |

- `UploadSummary` 字段：`id, fileName, uploader{id,displayName}, uploadedAt, checkMonth, status, replaced, totalRows, processedRows, problemRows（仅已完成）, failureSummary（仅失败）, replaces, replacedBy`。（`src/contracts.ts:18-32`；`src/uploads/model.ts:36-54`）
- 失败原因 `failure`：`UNREADABLE`（不是可读的 Excel）、`MISSING_COLUMNS`（带 `missing`、`actualHeaders`、`expectedHeaders`）、`PROCESSING_ERROR`（处理出错）。（`src/check/readSheet.ts:8-11`；`src/uploads/model.ts:29-34`）
- 任何 finance 账号都能看、下载所有人的上传，接口不按上传人限制访问。（`src/uploads/routes.ts:95-166`；`src/downloads.ts:26-36`）
- 没有删除上传记录的接口。（`src/uploads/routes.ts`）

## 7. 数据模型（PostgreSQL，`db/migrations/001_init.sql`）

| 表 | 要点 | 出处 |
|---|---|---|
| `users` | `id uuid`、`username`（`lower(username)` 唯一）、`display_name`、`role`（`admin`/`finance`）、`password_hash`、`must_change_password`（缺省 true）、`status`（`active`/`disabled`）、`failed_attempts`、`locked_until`、`created_at`、`last_login_at` | `db/migrations/001_init.sql:2-15` |
| `sessions` | `token_hash`（主键，令牌的 SHA-256）、`user_id`（随用户级联删除）、`created_at`、`last_seen_at`、`expires_at` | `db/migrations/001_init.sql:17-24` |
| `category_limits` | `name` 唯一、`limit_amount numeric(12,2) > 0`、`updated_by`、`updated_at` | `db/migrations/001_init.sql:26-32` |
| `uploads` | `file_name`、`uploader_id`、`uploaded_at`（`clock_timestamp()`）、`check_month char(7)`、`status`（`queued`/`processing`/`completed`/`failed`）、`replaces_upload_id`、`replaced_by_upload_id`、`replaced_at`、`total_rows`、`processed_rows`、`problem_rows`、`issue_counts jsonb`、`limits_snapshot jsonb`、`failure jsonb`、`started_at`、`finished_at`、`attempts`；部分唯一索引保证同一份上传最多只有一份非失败的替换 | `db/migrations/001_init.sql:34-58` |
| `upload_files` | 每份上传一行：`original bytea`（原文件）、`annotated bytea`（标注表格） | `db/migrations/001_init.sql:60-64` |
| `row_issues` | 只存有问题的行：`(upload_id,row_number)` 主键、`cells jsonb`（六个必填列的显示文字）、`issues jsonb`、`types text[]`（GIN 索引） | `db/migrations/001_init.sql:66-74` |
| `invoice_entries` | 已完成上传中每个非空发票号码（规范化后）及行号，供历史查重 | `db/migrations/001_init.sql:76-82` |
| `schema_migrations` | 已执行的迁移版本 | `src/db.ts:37` |

- 文件内容（原文件、标注表格）存在数据库中，不使用文件系统或对象存储。（`src/uploads/routes.ts:83`；`src/worker/process.ts:164`）
- 没有自动清理：上传记录、文件、结果长期保留；过期会话只在查询时被过滤，不做删除。（`src/auth/session.ts:65-73`；仓库中无清理代码）

## 8. 后台处理

- 队列在 `uploads` 表中：worker 每次取上传时间最早的一份 `queued`（`FOR UPDATE SKIP LOCKED`），置为 `processing`，并把此刻全部类别上限保存为该次上传的 `limits_snapshot`；没有待处理时每 1 秒再查；一次只处理一份。（`src/worker/process.ts:23-33`；`src/worker/worker.ts:21-32`）
- 处理步骤：读取第一张工作表 → 失败则标为 `failed` 并写原因 → 写入总行数 → 查历史发票（只比较已完成、未被替换、不是本次、不是本次所替换的那份上传）→ 逐行检查 → 生成标注表格 → 在一个事务中写入问题行、发票索引、标注表格、完成状态与各类问题行数，有替换目标时同时把它标为“已被本次替换”。（`src/worker/process.ts:95-178`）
- 替换在新上传处理完成时才生效；新上传失败时被选中的那份不被替换。（`src/worker/process.ts:170-175`）
- 进度：每 100 行或每 1 秒写一次 `processed_rows`。（`src/worker/process.ts:96-97,129-134`）
- 预计剩余时间按已用时间与已处理行数线性估算。（`src/uploads/model.ts:76-80`）
- 中断恢复：worker 启动时把残留的 `processing` 重新排队，累计第 3 次中断改为 `failed`（`PROCESSING_ERROR`）。处理中抛出异常时标为 `failed`（`PROCESSING_ERROR`）并记 `upload.processing_crashed`。（`src/worker/process.ts:11,35-48,84-93`）
- 历史结果不随上限修改而重算：检查使用上传开始处理时的上限快照，结果页显示该快照。（`src/worker/process.ts:26-28,118`；`src/uploads/model.ts:91`）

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
- 登录锁定：连续 5 次口令错误锁定 15 分钟。（`src/auth/routes.ts:9-10,37-49`）
- 会话：Cookie `rbc_session`（`HttpOnly`、`SameSite=Lax`、HTTPS 时 `Secure`），库中只存令牌的 SHA-256；空闲 2 小时或建立满 12 小时失效；停用账号的会话立即无效；`last_seen_at` 最多每分钟更新一次。（`src/auth/session.ts:6-8,36-86`）
- `trust proxy` 设为 1（按一层反向代理识别 HTTPS）。（`src/app.ts:42`）
- 安全头：`Content-Security-Policy`（`default-src 'self'`，脚本只允许本站，`style-src-attr 'unsafe-inline'`，`frame-ancestors 'none'`、`form-action 'self'`、`base-uri 'none'`）、`X-Content-Type-Options: nosniff`、`Referrer-Policy: same-origin`、`X-Frame-Options: DENY`；不发送 `X-Powered-By`。（`src/app.ts:21-27,41`）
- SQL 全部参数化；分页的 `LIMIT/OFFSET` 为校验过的整数。（`src/uploads/routes.ts:44-49,115-121,156-164`）
- 已登录页面与下载返回 `Cache-Control: no-store`。（`src/auth/session.ts:140`；`src/downloads.ts:23,35`）

## 12. 日志

- 一行一个 JSON：`time, level, event, msg` 加白名单字段 `uploadId, userId, rows, durationMs, errorName, method, route, status, count`；不记录口令、Cookie、文件名、单元格内容、用户名与姓名。（`src/log.ts:1-26`）
- 每个请求（`/healthz` 除外）记 `http.request`（方法、路由模板、状态码、耗时）。（`src/app.ts:29-37`）
- 主要事件：`server.started`、`server.start_failed`、`worker.started`、`worker.crashed`、`worker.exited`、`worker.claim_failed`、`worker.lock_connection_lost`、`worker.failed`、`upload.received`、`upload.processed`、`upload.processing_crashed`、`annotate.fallback`、`auth.login`、`auth.account_locked`、`auth.password_changed`、`auth.admin_bootstrapped`、`auth.admin_initial_password_weak`、`admin.user_created`、`admin.password_reset`、`admin.user_disabled`、`admin.user_enabled`、`http.unhandled_error`。（`src/server.ts`；`src/worker/*.ts`；`src/uploads/routes.ts:90`；`src/annotate/annotate.ts:106`；`src/auth/*.ts`；`src/admin/routes.ts`；`src/app.ts:83`）

## 13. 测试

| 层 | 位置 | 内容 | 出处 |
|---|---|---|---|
| 单元 | `test/unit/` | 规则、取值解析、读表、月份、标注表格、模板、口令、配置 | `test/unit/*.test.ts` |
| 集成 | `test/integration/` | 用 supertest 调 `createApp`，对真实 PostgreSQL 的独立 schema；登录与账号、上限、上传与后台处理（直接调用 `processUpload` 与恢复函数）、健康检查 | `test/integration/*.ts` |
| 端到端 | `e2e/tests/` | 登录与权限、模板、上传与进度、规则、历史查重与替换、标注表格、上限、上传记录、手机宽度布局；造数经公开接口，用例自建自清账号 | `e2e/tests/*.spec.ts`；`e2e/helpers/api.ts` |

- 冒烟集：仓库中尚无 `.ai-delivery/smoke/`。（仓库目录）

## 14. 约定

- 金额：内部以百万分之一元 BigInt 计算；接口字段为不带千分位的字符串（至少两位小数），显示文字带千分位。（`src/check/values.ts:84-91`）
- 时区：核对月份、上传时间显示与“本月”判断都按 Asia/Shanghai（固定 +8 小时）。（`src/uploads/months.ts:1-4`；`src/util.ts:4-16`）
- 接口错误码用大写下划线；字段错误码如 `REQUIRED`、`TOO_LONG`、`INVALID_FORMAT`、`LIMIT_INVALID`、`OUT_OF_RANGE`。（`src/errors.ts`；各 `routes.ts`）
- 接口返回结构集中定义在 `src/contracts.ts`。（`src/contracts.ts`）
- 新的数据库变更以新增 `db/migrations/NNN_*.sql` 文件的方式进行，启动时自动执行。（`src/db.ts:32-60`）
- 页面不做前端构建：页面 HTML 只经页面路由返回（服务端注入导航），脚本与样式经 `/assets/`。（`src/app.ts:55-57`；`src/pages.ts`）

## 15. 值得注意的现状

- 管理员初始口令不符合口令规则时仍会建立 admin，只记一条警告日志；而 `docs/dependencies.json` 的说明写的是“须至少 8 位且同时包含字母和数字”。（`src/auth/bootstrap.ts:11-13`；`docs/dependencies.json:52`）
- 没有过期会话的清理任务，`sessions` 表中过期行会一直保留。（`src/auth/session.ts:65-73`；仓库中无清理代码）
- 上传文件、标注表格以 `bytea` 存在 PostgreSQL 中且不清理，库容量随上传量增长。（`db/migrations/001_init.sql:60-64`；`docs/dependencies.json:7`）
- 后台处理为单一处理者、串行处理；多副本部署时只有拿到 advisory lock 的一个副本处理队列。（`src/worker/worker.ts:18`）
- 标注表格只保留原文件的第一张工作表，其余工作表被删除。（`src/annotate/annotate.ts:99-100`）
- `README.md` 只有项目名与一句简介，没有运行说明。（`README.md:1-2`）
