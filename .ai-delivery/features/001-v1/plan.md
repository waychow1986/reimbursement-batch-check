# 报销单据批量核对 编码计划（V1）

> 依据：已确认意图第 3 版（AC1–AC19、意图假设 1–9）、规格 `spec.md`（FR-001–FR-059、A-1–A-11、LF-001–LF-012）、已批准原型 `prototype/`（c182dbe，第 2 轮）、项目宪章。
> 项目现状：新项目，仓库中只有 README 与 `.ai-delivery/`，没有 `.ai-delivery/system-current.md`、代码、持续集成或基础设施定义；本计划的全部内容都是新增。
> 本计划同时写出了：`docs/dependencies.json`（依赖声明）、`scripts/probe/db-probe.sh`（探测脚本）、`docs/deployment.json`（部署声明）、`.ai-delivery/features/001-v1/runtime/deployment.json`（开发者命令）。实现中改动这四个文件属于实质变化，须以 `replan` 结束。

## 1. 总体做法

一个 Node.js 服务 `web` + 一个 PostgreSQL 依赖 `db`。

| 机制 | 做法 | 指回 |
|---|---|---|
| 页面 | 服务端按路由直接返回静态 HTML（沿用原型的 `style.css` 与版式），页面脚本用原生 JS 调用 JSON 接口；不引入前端框架与前端构建 | LF-001–LF-012；“最简单架构”（宪章） |
| 接口 | Express 5 + TypeScript，JSON 接口在 `/api/**`，文件下载在 `/downloads/**` | 全部 FR |
| 登录 | 本工具自己的账号；会话 ID 存 HttpOnly Cookie，服务端 `sessions` 表保存其 SHA-256；口令用 Node 内置 `crypto.scrypt` 加盐散列 | FR-001–FR-013；意图“不对接统一登录” |
| 后台处理 | 上传请求只保存文件并入队（`uploads.status='queued'`）后立即返回；同进程内一个 `worker_threads` 线程按上传时间逐份处理；队列与进度都在数据库中，关闭浏览器、退出登录、服务重启都不丢 | FR-019、FR-021、FR-022、FR-023；AC5、AC6 |
| 单一处理者 | worker 先取得 PostgreSQL 会话级 advisory lock（`pg_advisory_lock(727001)`）才开始取队列，多副本时也只有一个在处理，保证“前一份处理完再开始下一份” | FR-022；FR-034“排在本次之后的上传不参与” |
| 表格读写 | `exceljs` 4.4.0 读取第一张工作表、生成模板与标注表格（已在本会话用一次性脚本验证：读 Excel 日期为 `Date`、公式取结果、非 zip 文件抛错、可改表名/删表/加表/加底色，2 万行读取约 0.5 秒） | FR-014、FR-025–FR-029、FR-047–FR-049 |
| 文件存储 | 原上传文件与标注表格都以 `bytea` 存在 PostgreSQL（单个 ≤ 20 MB），不另设对象存储 | FR-047“原文件保持原样”、FR-057“长期保留”；减少依赖 |
| 结果冻结 | 检查完成时在同一事务中写入问题行、发票索引、计数、所用上限快照、标注表格，之后不再改写 | FR-041、FR-053、FR-059；业务不变量 |

不做（指不回需求）：消息队列中间件、对象存储、缓存、邮件通知（规格“建议，未纳入”）、上限修改历史、管理员管理管理员。

## 2. 目录与文件（全部新增）

```
package.json / package-lock.json   依赖：express@5、multer@2、exceljs@4.4.0、pg@8、cookie-parser；开发：typescript、vitest、supertest、@types/*、eslint + typescript-eslint
tsconfig.json  tsconfig.build.json  eslint.config.mjs  vitest.config.ts  vitest.integration.config.ts
Dockerfile  .dockerignore  .gitignore
db/migrations/001_init.sql          第 4 节的全部表
src/
  config.ts          读 AIDH_DEP_DB_*、AIDH_SECRET_*、PORT（默认 8080）；缺必需值时启动失败并记 fatal 日志（不打印值）
  log.ts             JSON 行日志（level、event、msg、time 及安全字段）；禁止记录口令、Cookie、文件名、单元格内容
  db.ts              pg Pool（SSLMODE=require 时 ssl: { rejectUnauthorized: true }）；migrate()：按序执行 db/migrations/*.sql，记录到 schema_migrations
  server.ts          入口：migrate → bootstrapAdmin → 启动 worker 线程 → listen
  app.ts             createApp(deps)：中间件、路由装配（集成测试直接用它）
  auth/password.ts   scrypt 散列与校验、口令规则（FR-009）、临时口令生成
  auth/session.ts    会话建立/校验/续期/销毁；requireLogin、requireRole、mustChangePassword 闸门
  auth/routes.ts     /api/auth/*
  admin/routes.ts    /api/admin/users*
  limits/routes.ts   /api/limits*
  uploads/routes.ts  /api/uploads*、/downloads/uploads/:id/annotated
  template.ts        生成模板 .xlsx（/downloads/template.xlsx）
  pages.ts           页面路由与登录跳转（FR-001）
  worker/worker.ts   worker 线程：advisory lock、恢复、取队列、调 processUpload
  worker/process.ts  processUpload：读表 → 逐行检查 → 历史查重 → 生成标注表格 → 事务落库
  check/readSheet.ts 读取第一张工作表：表头识别（A-2）、空白行（FR-026）、单元格取值
  check/values.ts    parseAmount（A-3）、parseDate（A-4）、normalizeInvoice（FR-035/A-5）、isBlank
  check/rules.ts     纯函数 checkRows(rows, ctx) → 每行问题列表（FR-030–FR-040）
  check/messages.ts  问题类型与说明文字（与原型 result.html 一致）
  annotate/annotate.ts 生成标注表格（FR-047–FR-049）
public/
  style.css（由原型 style.css 去掉 .proto-bar 相关样式）、common.js（导航、fetch 封装、401 跳登录、格式化）
  login.html change-password.html index.html history.html result.html limits.html admin-users.html
  js/login.js js/change-password.js js/upload.js js/history.js js/result.js js/limits.js js/admin-users.js
test/unit/**            vitest 单元测试（纯函数）
test/integration/**     vitest + supertest，对真实 dev PostgreSQL（每次运行独立 schema）
test/fixtures/make.ts   用 exceljs 合成测试表格的工具（单元、集成共用）
e2e/                    独立 package：@playwright/test 1.65.1（与 Pod 预装浏览器版本一致）、exceljs；playwright.config.ts；tests/*.spec.ts；helpers/*.ts
scripts/probe/db-probe.sh  （已写出）
docs/dependencies.json docs/deployment.json  （已写出）
.ai-delivery/features/001-v1/reports/implementation.md  实现报告
```

实现时的文件拆分调整（非实质，编码会话补记）：另有 `src/errors.ts`（统一错误）、`src/util.ts`（时间格式、UUID 校验）、`src/xlsx.ts`（exceljs 读写的类型适配）、`src/downloads.ts`（`/downloads/**` 路由，原计划放在 `uploads/routes.ts`）、`src/auth/bootstrap.ts`（管理员引导，原计划写在 `server.ts`）、`src/uploads/model.ts`（上传记录查询与接口表示）、`src/uploads/months.ts`（核对月份范围）；`public/common.js` 放在 `public/` 下，页面经 `/assets/` 取样式与脚本。接口、数据模型与行为不变。

## 3. 实施顺序（每步先写失败的测试，每条验收标准完成后本地提交一次）

| 步 | 内容 | 主要文件 | 完成时可证明 |
|---|---|---|---|
| 0 | 工程骨架：package、tsconfig、lint、vitest 两套配置、Dockerfile、`/healthz`、config、log、db、迁移 001 | 根目录、`src/config.ts` `log.ts` `db.ts` `server.ts` `app.ts`、`db/migrations/001_init.sql` | 四类开发者命令都能跑通；集成测试能连上 dev 库并建表 |
| 1 | 登录、会话、管理员引导、改口令、锁定、停用、账号管理（FR-001–FR-013） | `src/auth/**` `src/admin/**` `src/pages.ts`、`public/login.html` `change-password.html` `admin-users.html` 及脚本、`common.js` | AC1、AC2（账号部分） |
| 2 | 模板下载与上传页静态部分（FR-014、FR-015） | `src/template.ts`、`public/index.html` `js/upload.js` | AC3 |
| 3 | 类别上限（FR-050–FR-053） | `src/limits/**`、`public/limits.html` `js/limits.js` | AC16（设置部分） |
| 4 | 检查规则纯函数（FR-025、FR-026、FR-030–FR-040）——单元测试最密集的一步 | `src/check/**` | AC7、AC9–AC13 的规则层 |
| 5 | 上传接口、入队、worker、进度、无法处理、历史查重、替换（FR-016–FR-029、FR-033、FR-034、FR-041、FR-054–FR-056） | `src/uploads/**` `src/worker/**` | AC4、AC5、AC6、AC8、AC18、AC19 |
| 6 | 标注表格（FR-047–FR-049） | `src/annotate/**` | AC15 |
| 7 | 结果页、上传记录页、最近上传（FR-020、FR-042–FR-046、FR-057–FR-059） | `public/result.html` `history.html` 及脚本 | AC14、AC17 |
| 8 | 端到端用例与视觉核对（Playwright 截图对照原型各状态） | `e2e/**` | 全部 AC 的端到端证据 |
| 9 | 实现报告 | `reports/implementation.md` | — |

拆分建议：不拆分。改动是一个新服务，各步之间顺序依赖；第 0–5 步完成即具备核心价值，会话超时时按实现报告的“进度”续做。

## 4. 数据模型（`db/migrations/001_init.sql`，PostgreSQL ≥ 13）

时间一律 `timestamptz`，页面按 Asia/Shanghai 显示为 `YYYY-MM-DD HH:mm`。ID 一律 `uuid DEFAULT gen_random_uuid()`。

### users
| 字段 | 类型 | 约束 / 含义 | 指回 |
|---|---|---|---|
| id | uuid | PK | |
| username | text | NOT NULL；`UNIQUE (lower(username))`；1–32 位，字母、数字、`._-` | FR-006 |
| display_name | text | NOT NULL，1–50 字 | FR-006、FR-011 |
| role | text | `CHECK (role IN ('admin','finance'))` | FR-012、FR-013 |
| password_hash | text | `scrypt$N$r$p$salt_b64$hash_b64` | 宪章“安全” |
| must_change_password | boolean | NOT NULL DEFAULT true；临时口令时为 true | FR-008 |
| status | text | `CHECK (status IN ('active','disabled'))` DEFAULT 'active' | FR-010 |
| failed_attempts | int | NOT NULL DEFAULT 0；连续失败次数，成功或锁定时清零 | FR-003 |
| locked_until | timestamptz | NULL；不为空且大于当前时间即锁定 | FR-003 |
| created_at | timestamptz | NOT NULL DEFAULT now() | FR-011 |
| last_login_at | timestamptz | NULL | FR-011 |

### sessions
| 字段 | 类型 | 约束 / 含义 |
|---|---|---|
| token_hash | text | PK；Cookie 中随机 32 字节令牌的 SHA-256（库中不存原令牌） |
| user_id | uuid | FK users，`ON DELETE CASCADE`；索引 |
| created_at | timestamptz | NOT NULL |
| last_seen_at | timestamptz | NOT NULL；每次请求（最多每分钟一次）更新 |
| expires_at | timestamptz | NOT NULL；`created_at + 12 小时`（绝对上限） |

空闲失效：`last_seen_at` 超过 2 小时即无效（A-10，时长自定，见第 11 节）。停用账号、重置口令、修改口令时删除该用户的全部会话（修改口令时保留当前会话）。

### category_limits
| 字段 | 类型 | 约束 / 含义 | 指回 |
|---|---|---|---|
| id | uuid | PK | |
| name | text | NOT NULL；保存前去掉首尾空格，1–50 字；`UNIQUE (name)` | FR-051 |
| limit_amount | numeric(12,2) | NOT NULL `CHECK (limit_amount > 0)` | FR-051 |
| updated_by | uuid | FK users | FR-050 |
| updated_at | timestamptz | NOT NULL | FR-050 |

### uploads
| 字段 | 类型 | 约束 / 含义 | 指回 |
|---|---|---|---|
| id | uuid | PK | |
| file_name | text | NOT NULL；原文件名（去掉路径部分） | FR-019、FR-057 |
| uploader_id | uuid | FK users | FR-057 |
| uploaded_at | timestamptz | NOT NULL DEFAULT now()；索引（排序与排队顺序） | FR-022、FR-057 |
| check_month | char(7) | `YYYY-MM`；索引 | FR-017 |
| status | text | `CHECK (status IN ('queued','processing','completed','failed'))`；索引 | FR-024 |
| replaces_upload_id | uuid | NULL；FK uploads；本次声明替换的那次 | FR-018 |
| replaced_by_upload_id | uuid | NULL；FK uploads；替换生效时写入 | FR-054 |
| replaced_at | timestamptz | NULL | FR-054 |
| total_rows | int | NULL；读表后写入（不含标题行与完全空白行） | FR-023、FR-026 |
| processed_rows | int | NOT NULL DEFAULT 0 | FR-023 |
| problem_rows | int | NULL；完成时写入 | FR-043、FR-057 |
| issue_counts | jsonb | NULL；完成时写入：`{"DUPLICATE_INVOICE":n,"OVER_LIMIT":n,"NO_LIMIT":n,"DATE_NOT_IN_MONTH":n,"DATE_INVALID":n,"MISSING_REQUIRED":n,"AMOUNT_INVALID":n}`（按行计） | FR-043 |
| limits_snapshot | jsonb | NULL；开始检查时写入：`[{"name":"差旅费","limit":"3000.00"}]` | FR-041 |
| failure | jsonb | NULL；`status='failed'` 时：`{"code":"UNREADABLE"}` 或 `{"code":"MISSING_COLUMNS","missing":["发票号码"],"actualHeaders":["部门",…],"expectedHeaders":[…七列]}` | FR-027、FR-028 |
| started_at / finished_at | timestamptz | NULL | 进度预计用时 |
| attempts | int | NOT NULL DEFAULT 0；处理中断（进程重启、worker 崩溃）后重新入队的次数，达到 3 次改为无法处理 | FR-021 可靠性、FR-022 队列不被卡死 |

约束：`CREATE UNIQUE INDEX uploads_one_pending_replacement ON uploads(replaces_upload_id) WHERE replaces_upload_id IS NOT NULL AND status <> 'failed'`——一次上传最多被一份（排队中、处理中或已完成的）上传选为替换对象（FR-056、A-6）。

“已被替换”不是单独的 status，而是 `status='completed' AND replaced_by_upload_id IS NOT NULL`（FR-024：“已完成的上传被替换后另外标‘已被替换’”）。

### upload_files（与 uploads 分表，列表查询不带出大字段）
| 字段 | 类型 | 含义 |
|---|---|---|
| upload_id | uuid | PK，FK uploads |
| original | bytea | NOT NULL；原上传文件，写入后不再修改（意图不做的事“不修改原始数据”） |
| annotated | bytea | NULL；完成时写入的标注表格（FR-047） |

### row_issues（只存有问题的行）
| 字段 | 类型 | 含义 |
|---|---|---|
| upload_id | uuid | FK uploads；PK (upload_id, row_number) |
| row_number | int | 原表格行号（第 1 行为标题） |
| cells | jsonb | `{"部门":"…","报销人":"…","报销日期":"…","类别":"…","发票号码":"…","金额":"…"}`（显示用文字，空为 `""`） |
| issues | jsonb | 问题数组，结构见 5.6 `Issue` |
| types | text[] | 本行问题类型集合，GIN 索引，供按类型筛选 |

### invoice_entries（历史查重索引）
| 字段 | 类型 | 含义 |
|---|---|---|
| upload_id | uuid | FK uploads |
| row_number | int | 原表格行号 |
| invoice_norm | text | 去掉全部空白（含全角空格）后的发票号码；索引 `(invoice_norm)` |

只为已完成上传中发票号码不为空的行写入（完成事务中批量写入）。

### schema_migrations
`version text PK, applied_at timestamptz`。

## 5. 接口契约

契约位置：本节为准；实现时在 `src/**/routes.ts` 旁以 TypeScript 类型 `src/contracts.ts` 一一对应，集成测试按本节断言。

### 5.1 通用约定

- JSON 编码 UTF-8；时间为 ISO 8601 带时区（`2026-12-02T10:15:00+08:00`）；金额为两位小数字符串（`"3600.00"`）；核对月份为 `"YYYY-MM"`。
- 错误响应统一：`{"error":{"code":"<错误码>","message":"<给用户看的中文说明>","details":{…可选}}}`；字段级校验错误 `details.fields = {"<字段>":"<字段错误码>"}`。
- 身份：Cookie `rbc_session`（HttpOnly、SameSite=Lax、Path=/；请求经 HTTPS 网关时 `X-Forwarded-Proto: https` 则加 Secure；Express `trust proxy` 设为 1）。
- 跨站防护：`/api/**` 的非 GET 请求若带 `Origin` 头且与请求主机不同，返回 403 `CSRF_REJECTED`。
- 通用错误码：401 `UNAUTHENTICATED`（未登录或会话失效）、403 `FORBIDDEN`（角色不符）、403 `PASSWORD_CHANGE_REQUIRED`（临时口令未修改，只放行 `/api/auth/me`、`/api/auth/password`、`/api/auth/logout`）、404 `NOT_FOUND`、400 `VALIDATION_FAILED`、500 `INTERNAL`（不带内部细节）。
- 角色：`/api/admin/**` 只允许 `admin`；`/api/limits/**`、`/api/uploads/**`、`/downloads/**` 只允许 `finance`（FR-012、FR-013）。

### 5.2 页面与下载路由（浏览器导航）

| 路径 | 角色 | 说明 |
|---|---|---|
| `GET /login` | 任何人 | 已登录时跳到角色首页。`?next=` 只接受以单个 `/` 开头的站内路径（防开放重定向）；`?reason=` 取 `required`（被拦截）、`loggedout`（已退出）、`expired`（会话失效），显示对应提示（LF-002） |
| `GET /change-password` | 已登录 | 临时口令时显示“请先修改密码”说明（FR-008） |
| `GET /` | finance | 上传核对页；`?replace=<uploadId>` 预选“替换以前的某次上传”与该次（FR-046） |
| `GET /history` | finance | 上传记录页；筛选写在查询串 `month`、`status`、`uploader`、`page` |
| `GET /uploads/:id` | finance | 检查结果页 |
| `GET /limits` | finance | 类别上限页 |
| `GET /admin/users` | admin | 账号管理页 |
| `GET /downloads/template.xlsx` | finance | 模板，文件名“报销明细模板.xlsx”（FR-014） |
| `GET /downloads/uploads/:id/annotated` | finance | 标注表格，`Content-Disposition: attachment; filename*=UTF-8''<原文件名去扩展名>_核对结果.xlsx`（FR-047）；未完成或无法处理时 409 页面“该次上传没有标注表格” |
| `GET /healthz` | 任何人 | 200 `{"status":"ok"}`（能执行 `SELECT 1`）；否则 503 |

未登录访问上表中除 `/login`、`/healthz` 外的任何路径（含下载）：302 到 `/login?reason=required&next=<原路径与查询串>`；登录成功后前端跳回 `next`，下载链接因而在登录后直接开始下载（FR-001）。临时口令未修改：302 到 `/change-password`。角色不符：finance 访问 `/admin/**` 跳 `/`，admin 访问 finance 页面或下载跳 `/admin/users`（FR-013）。

### 5.3 登录与本人账号 `/api/auth`

| 方法 路径 | 请求 | 成功响应 | 错误 |
|---|---|---|---|
| `POST /api/auth/login` | `{"username":string,"password":string}` | 200 `{"user":Me}` + Set-Cookie | 401 `INVALID_CREDENTIALS`“用户名或密码不正确”；423 `ACCOUNT_LOCKED`“连续 5 次密码错误，账号已锁定 15 分钟”`details.lockedUntil`；403 `ACCOUNT_DISABLED`“该账号已停用，请联系管理员”；400 `VALIDATION_FAILED`（为空） |
| `POST /api/auth/logout` | — | 204，清 Cookie、删会话 | — |
| `GET /api/auth/me` | — | 200 `{"user":Me}` | 401 |
| `POST /api/auth/password` | `{"currentPassword","newPassword","confirmPassword"}` | 204；`must_change_password=false`；删除本人其他会话 | 400 `VALIDATION_FAILED`，`details.fields`：`currentPassword: CURRENT_PASSWORD_WRONG`；`newPassword: PASSWORD_TOO_SHORT \| PASSWORD_NEEDS_LETTER_AND_DIGIT \| PASSWORD_SAME_AS_CURRENT`；`confirmPassword: PASSWORD_MISMATCH`（全部不满足项一起返回，FR-009） |

`Me = {"id","username","displayName","role":"admin"|"finance","mustChangePassword":boolean}`

登录判定顺序（FR-002–FR-004、A-9）：用户不存在 → 401 `INVALID_CREDENTIALS`；`locked_until > now()` → 423（不论口令对错，不延长锁定）；口令错 → `failed_attempts+1`，达到 5 时置 `locked_until=now()+15min`、清零并返回 423，否则 401；口令对但 `status='disabled'` → 403；口令对 → 清零失败次数、写 `last_login_at`、建会话。

### 5.4 账号管理 `/api/admin/users`（admin）

| 方法 路径 | 请求 | 成功响应 | 错误 |
|---|---|---|---|
| `GET /api/admin/users` | — | 200 `{"users":[AdminUser]}`，按建立时间排序 | — |
| `POST /api/admin/users` | `{"displayName":string,"username":string}` | 201 `{"user":AdminUser,"temporaryPassword":string}`（只此一次返回，FR-006） | 409 `USERNAME_TAKEN`；400 `VALIDATION_FAILED`（`displayName: REQUIRED \| TOO_LONG`；`username: REQUIRED \| INVALID_FORMAT`） |
| `POST /api/admin/users/:id/reset-password` | — | 200 `{"temporaryPassword":string}`；原口令失效、删全部会话、解除锁定（FR-007、A-9） | 404；409 `NOT_FINANCE_ACCOUNT`（A-8） |
| `POST /api/admin/users/:id/disable` | — | 200 `{"user":AdminUser}`；删全部会话 | 404；409 `NOT_FINANCE_ACCOUNT` |
| `POST /api/admin/users/:id/enable` | — | 200 `{"user":AdminUser}` | 404；409 `NOT_FINANCE_ACCOUNT` |

`AdminUser = {"id","username","displayName","role","status":"active"|"disabled","createdAt","lastLoginAt":string|null}`。新建的账号角色固定为 `finance`（FR-013）。临时口令：12 位，取自去掉易混字符的字母与数字，至少各含一个字母与数字（满足 FR-009 规则）。

### 5.5 类别上限 `/api/limits`（finance）

| 方法 路径 | 请求 | 成功响应 | 错误 |
|---|---|---|---|
| `GET /api/limits` | — | 200 `{"limits":[Limit]}`，按名称排序 | — |
| `POST /api/limits` | `{"name":string,"limit":string}` | 201 `{"limit":Limit}` | 400 `VALIDATION_FAILED`（`name: REQUIRED \| TOO_LONG`；`limit: LIMIT_INVALID`）；409 `CATEGORY_EXISTS`（去首尾空格后同名） |
| `PUT /api/limits/:id` | `{"limit":string}` | 200 `{"limit":Limit}` | 400、404 |
| `DELETE /api/limits/:id` | — | 204 | 404 |

`Limit = {"id","name","limit":"3000.00","updatedBy":{"id","displayName"},"updatedAt"}`。`limit` 合法：匹配 `^\d{1,10}(\.\d{1,2})?$` 且大于 0（FR-051）。

### 5.6 上传与结果 `/api/uploads`（finance）

| 方法 路径 | 请求 | 成功响应 | 错误 |
|---|---|---|---|
| `POST /api/uploads` | `multipart/form-data`：`file`（单个文件）、`checkMonth`（`YYYY-MM`）、`mode`（`new` \| `replace`）、`replacesUploadId`（`mode=replace` 时必填） | 201 `{"upload":UploadSummary}`，`status="queued"` | 400 `FILE_REQUIRED`；400 `NOT_XLSX`（扩展名不是 `.xlsx`，不分大小写）；413 `FILE_TOO_LARGE` `details.sizeBytes`、`details.maxBytes=20971520`；400 `VALIDATION_FAILED`（`checkMonth: OUT_OF_RANGE`，范围见第 6.1 节；`replacesUploadId: REQUIRED`）；409 `REPLACE_TARGET_UNAVAILABLE`（目标不存在、未完成、已被替换或已被另一份未失败的上传选中）。以上错误都不产生上传记录（FR-016） |
| `GET /api/uploads` | 查询：`month`、`status`（`queued`\|`processing`\|`completed`\|`failed`\|`replaced`）、`uploaderId`、`page`（默认 1）、`pageSize`（默认 20，最大 100） | 200 `{"items":[UploadSummary],"total":n,"page":n,"pageSize":n}`，按 `uploaded_at` 从新到旧 | 400 |
| `GET /api/uploads/uploaders` | — | 200 `{"uploaders":[{"id","displayName"}]}`（有过上传的账号，含已停用） | — |
| `GET /api/uploads/replaceable` | — | 200 `{"items":[UploadSummary]}`：`completed`、未被替换、未被其他未失败上传选中，从新到旧（FR-018、A-6） | — |
| `GET /api/uploads/:id` | — | 200 `{"upload":UploadDetail}` | 404 |
| `GET /api/uploads/:id/issues` | 查询：`type`（问题类型码，可省略）、`page`（默认 1）、`pageSize`（默认 200，最大 500） | 200 `{"items":[RowIssue],"total":n}`，按行号升序 | 404；409 `NOT_COMPLETED` |

`status` 筛选：`completed` 指已完成且未被替换，`replaced` 指已完成且已被替换（与原型 history.html 的状态筛选一致）。

```
UploadSummary = {
  "id", "fileName", "uploader": {"id","displayName"}, "uploadedAt", "checkMonth": "2026-11",
  "status": "queued" | "processing" | "completed" | "failed",
  "replaced": boolean,                       // 已完成且被替换
  "totalRows": number | null,                // 读表后才有
  "processedRows": number,
  "problemRows": number | null,              // 完成后才有；0 即“全部通过”
  "failureSummary": string | null,           // 例如“缺少列：发票号码”“文件不是可读的 Excel 表格”
  "replaces":   {"id","fileName","uploadedAt"} | null,
  "replacedBy": {"id","fileName","uploadedAt","uploaderName"} | null
}
UploadDetail = UploadSummary + {
  "queue": {"ahead": number, "current": {"fileName","processedRows","totalRows"} | null} | null,  // 仅 queued（FR-022）
  "estimatedSecondsRemaining": number | null,   // 仅 processing，按已用时间与已检查行数估算（原型“预计还需约 N 分钟”）
  "issueCounts": {"<类型码>": n, …} | null,     // 仅 completed
  "limitsSnapshot": [{"name","limit"}] | null,  // 开始检查后才有（FR-041、FR-042）
  "failure": {"code":"UNREADABLE"} | {"code":"MISSING_COLUMNS","missing":[…],"actualHeaders":[…],"expectedHeaders":[…]} | {"code":"PROCESSING_ERROR"} | null
}
RowIssue = {
  "rowNumber": number,
  "cells": {"部门","报销人","报销日期","类别","发票号码","金额"},   // 显示文字，空为 ""（页面显示“（空）”，FR-043）
  "issues": [Issue]                                             // 按下面类型顺序排列
}
Issue = {
  "type": "DUPLICATE_INVOICE" | "OVER_LIMIT" | "NO_LIMIT" | "DATE_NOT_IN_MONTH" | "DATE_INVALID" | "MISSING_REQUIRED" | "AMOUNT_INVALID",
  "title": "发票号码重复" | "金额超过类别上限" | "类别未设置上限" | "日期不在本月" | "日期无法识别" | "必填项缺失" | "金额无法识别",
  "message": string,          // 一句说明，写法见 6.3
  "columns": [string],        // 出问题的列名，标注表格据此给单元格红底
  // 按类型的结构化字段（测试断言用）：
  "sameFileRows"?: [number],                                              // DUPLICATE_INVOICE
  "history"?: [{"uploadId","fileName","uploadedAt","rowNumbers":[number]}],// DUPLICATE_INVOICE
  "amount"?: "3600.00", "limit"?: "2000.00", "category"?: string,          // OVER_LIMIT / NO_LIMIT
  "similarCategories"?: [string],                                         // NO_LIMIT
  "missing"?: [string],                                                   // MISSING_REQUIRED
  "rawValue"?: string, "checkMonth"?: "2026-11"                           // DATE_* / AMOUNT_INVALID
}
```

问题类型的显示顺序（结果页筛选标签、单行内多条问题、标注表格 ①②③）：发票号码重复、金额超过类别上限、类别未设置上限、日期不在本月、日期无法识别、必填项缺失、金额无法识别（与原型 result.html 一致）。

## 6. 上传、后台处理与检查规则

### 6.1 上传请求（`POST /api/uploads`，FR-016–FR-019）

1. `multer` 内存存储，`limits.fileSize = 20971520`（20 MB 按 20×1024×1024 字节）；超限返回 413。前端在选文件时先按扩展名与大小当场提示（原型 index.html“不是 Excel”“文件过大”状态），服务端再校验一次。
2. `checkMonth` 合法范围：上传当天（Asia/Shanghai）所在月份及之前 23 个月，共 24 个选项（FR-017“最近 24 个月至本月”）；页面下拉框默认选中本月，显示为“2026 年 12 月”，值为 `2026-12`。
3. `mode=replace` 时，在同一事务内 `SELECT … FOR UPDATE` 锁住目标行并检查：`status='completed'`、`replaced_by_upload_id IS NULL`；再插入新上传——唯一索引 `uploads_one_pending_replacement` 挡住并发的第二份（冲突即 409）。
4. 同一事务插入 `uploads`（`status='queued'`）与 `upload_files.original`；提交后 201 返回。请求内不解析表格（解析在 worker 线程，避免阻塞 Web 事件循环）。
5. 页面收到 201 后显示“已接收”提示（文件名、核对月份、可以离开本页、“查看处理进度”“继续上传另一份”）；总行数在 worker 读表后即可得到，提示区每 2 秒查询 `GET /api/uploads/:id`，拿到 `totalRows` 后显示“共 N 行”，之前显示“正在读取行数…”（LF-005；理由见第 11 节）。

### 6.2 worker 线程（`src/worker/worker.ts`，FR-021、FR-022、FR-023）

- `server.ts` 用 `new Worker(…, { resourceLimits: { maxOldGenerationSizeMb: 1536 } })` 启动；worker 意外退出时主线程记 `error` 日志并在 5 秒后重启它。worker 内存超限只结束 worker，不拖垮 Web。
- 启动：用一个专用连接执行 `pg_advisory_lock(727001)`（拿不到就等待）；拿到后把 `status='processing'` 的上传改回 `queued`，同时 `attempts = attempts + 1`；`attempts >= 3` 的改为 `failed`，`failure={"code":"PROCESSING_ERROR"}`（防止一份会让进程崩溃的文件卡死队列）（字段 `attempts` 见第 4 节）。
- 循环：取 `status='queued' ORDER BY uploaded_at, id LIMIT 1`；没有就等 1 秒。取到后 `UPDATE … SET status='processing', started_at=now(), processed_rows=0, limits_snapshot=<此刻 category_limits 全部行>`（FR-041“开始检查那一刻”）。
- 处理 `processUpload(id)`：
  1. 读 `upload_files.original` → `exceljs` `xlsx.load`。抛错或没有工作表 → `failed` + `UNREADABLE`（FR-027）。
  2. 第一张工作表第 1 行：各单元格显示文字去首尾空格，按列名找列（A-2，顺序无关，同名取第一个）。七列中缺任何一列 → `failed` + `MISSING_COLUMNS`，`actualHeaders` 为第 1 行全部非空列标题（按列顺序），`expectedHeaders` 为模板七列（FR-028）。只缺“事由”也算缺列（模板七列都要有）。
  3. 第 2 行到最后一行：一行在 1…`columnCount` 的全部单元格都为空白（去空格后为空）即跳过（FR-026）；其余为数据行，记原行号。写 `total_rows`。
  4. 本表查重分组 + 一次性查历史（按 500 个号码一批）：
     ```sql
     SELECT ie.invoice_norm, ie.row_number, u.id, u.file_name, u.uploaded_at
     FROM invoice_entries ie JOIN uploads u ON u.id = ie.upload_id
     WHERE ie.invoice_norm = ANY($1) AND u.status = 'completed'
       AND u.replaced_by_upload_id IS NULL AND u.id <> $2
       AND ($3::uuid IS NULL OR u.id <> $3)        -- $3 = 本次替换的那次（FR-034、FR-055）
     ```
     因为同一时刻只有一份在处理，“已完成”的就是“本次开始检查之前已处理完成”的（FR-034）。
  5. 逐行套用 `checkRows`（6.3）；每 100 行或每 1 秒（先到者）写一次 `processed_rows`。`PROCESSING_ROW_DELAY_MS`（只在 test 环境提供，见第 8 节）大于 0 时每行之后等待该毫秒数（按 20 行一批合并 sleep）。
  6. 生成标注表格（6.4）。
  7. 一个事务内：批量插入 `row_issues`、`invoice_entries`；`upload_files.annotated`；`uploads` 写 `status='completed'`、`processed_rows=total_rows`、`problem_rows`、`issue_counts`、`finished_at`；若有 `replaces_upload_id`：`UPDATE uploads SET replaced_by_upload_id=$self, replaced_at=now() WHERE id=$replaces AND replaced_by_upload_id IS NULL`（A-6：完成时生效；失败的上传不生效）。
- `processUpload` 中的意外异常：记 `level=error, event=upload.processing_crashed`（只含上传 ID 与错误类型），该上传改为 `failed` + `PROCESSING_ERROR`。结果页显示“系统处理这份表格时出错，没有产生检查结果，请重新上传”，同样不出现“全部通过”（AC18 的精神；属辅助显示，第 11 节）。
- 前端轮询：结果页在 `queued`/`processing` 时每 2 秒请求一次 `GET /api/uploads/:id`；上传记录页与“最近上传”在当前页有未结束的条目时每 3 秒刷新列表（FR-023“不用手动刷新”）。

### 6.3 逐行检查（`src/check/rules.ts`，纯函数，FR-030–FR-040）

单元格显示文字 `cellText`：文本原样；数字 `String(n)`；Excel 日期 `YYYY-MM-DD`（取 UTC 年月日）；公式取结果；富文本拼接；超链接取文字；错误值取其文字（如 `#N/A`）。“为空”= 去掉首尾空白（含全角空格）后为空。

| 检查 | 前提（FR-031） | 判定 | `message` 写法（与原型 result.html 一致） | `columns` |
|---|---|---|---|---|
| 必填项缺失 MISSING_REQUIRED | — | 部门、报销人、报销日期、类别、发票号码、金额中为空的项（按此顺序列出）；事由不查 | `缺少：报销人、发票号码` | 缺的列 |
| 发票号码重复 DUPLICATE_INVOICE | 发票号码不为空 | `normalizeInvoice` = 去掉全部空白字符后的显示文字（A-5）。本表内同号码的其他行 → `sameFileRows`；历史命中 → `history`（按上传时间从旧到新，每次上传列出全部行号，A-7） | 只本表：`与本表格第 214 行重复`（多行：`第 977 行、第 1,560 行`）；只历史：`与上传「销售部_10月报销.xlsx」（2026-11-02 15:47）第 1,033 行重复`（多次上传以“；”连接）；两者都有：`与本表格第 977 行、第 1,560 行重复；并与上传「…」（…）第 88 行重复` | 发票号码 |
| 金额无法识别 AMOUNT_INVALID | 金额不为空 | 数字单元格取值；文本去空格后匹配 `^\d+(\.\d+)?$` 或千分位 `^\d{1,3}(,\d{3})+(\.\d+)?$`（A-3）；不匹配、或值 ≤ 0 → 问题 | `“abc”不是有效金额，金额须为大于 0 的数字` | 金额 |
| 类别未设置上限 NO_LIMIT | 类别不为空 | 去首尾空格后在本次 `limits_snapshot` 中找完全相同的名称（区分大小写；意图假设 5）；找不到 → 问题。`similarCategories`：已设置名称中与之互相包含的（例如“差旅”与“差旅费”） | 有相近：`“差旅”没有设置上限（已设置的类别中有“差旅费”，名称须完全一致）`；否则 `“培训费”没有设置上限，无法判断金额是否超限` | 类别 |
| 金额超过类别上限 OVER_LIMIT | 金额可识别且类别找到上限 | 金额 **严格大于** 上限（意图假设 1）；金额与上限都换成 6 位小数的 BigInt 比较（避免浮点误差） | `金额 3,600.00 元，业务招待费上限 2,000.00 元` | 金额 |
| 日期无法识别 DATE_INVALID | 报销日期不为空 | Excel 日期单元格为可识别；文本匹配 `YYYY-M-D`、`YYYY/M/D`、`YYYY.M.D`、`YYYY年M月D日` 且为真实存在的日期为可识别（A-4）；纯数字（未设日期格式的序列号）、缺年份、不存在的日期 → 问题 | `“11月31日”不是有效日期` | 报销日期 |
| 日期不在本月 DATE_NOT_IN_MONTH | 日期可识别 | 年月 ≠ 核对月份 | `报销日期 2026-10-28 不在核对月份 2026 年 11 月内` | 报销日期 |

一行的全部问题都列出（AC13）；`problem_rows` = 至少一个问题的行数；`issue_counts[type]` = 有该类问题的行数。

### 6.4 标注表格（`src/annotate/annotate.ts`，FR-047–FR-049）

- 以原文件重新 `load` 得到工作簿：删去第一张以外的工作表，第一张改名“检查结果”；原有全部行（含完全空白的行）与列（含模板以外的列）、值与格式保持不变。
- 结果列 = 原工作表最大列号 + 1，第 1 行写“检查结果”（加粗）。有问题的行：该列写 `① 发票号码重复：与本表格第 214 行重复` 换行 `② …`（自动换行），该行第 1 列到结果列整行底色 `FFFFF2CC`（浅黄），`columns` 指向的单元格底色 `FFFFC7CE`（红）；没有问题的行不加底色、结果列留空。
- 第二张工作表“核对摘要”：两列（项目、内容），依次为原文件名、上传人、上传时间、核对月份、总行数、问题行数（0 时写“全部通过”），随后七行“<问题类型>行数”。
- 文件名：原文件名去掉 `.xlsx` 后加 `_核对结果.xlsx`。

### 6.5 模板（`src/template.ts`，FR-014）

一张工作表“报销明细”，第 1 行依次为 `部门、报销人、报销日期、类别、发票号码、金额、事由`（AC3；页面上的列说明按原型显示“金额（元）”，模板列标题按 AC3 写“金额”），列宽适中，报销日期列设日期格式、金额列设 `#,##0.00`。启动时生成一次缓存在内存。

### 6.6 管理员引导（`server.ts`，意图假设 8、FR-013）

启动时若 `users` 中没有 `role='admin'`，以用户名 `admin`、姓名“管理员”、口令 `AIDH_SECRET_ADMIN_INITIAL_PASSWORD` 建立管理员，`must_change_password=false`（部署时设置的口令不是临时口令）；已有管理员时不读取该值，因此之后在页面上修改的口令不会被覆盖。该机密缺失且库中没有管理员时启动失败并记 `fatal` 日志。

## 7. 安全与隐私（宪章“安全与隐私”；规格“安全、隐私与可访问性行为”）

- 口令：`crypto.scrypt`（N=16384, r=8, p=1, 16 字节盐, 64 字节输出），比较用 `timingSafeEqual`；临时口令只在 201/200 响应中出现一次，不入日志、不入库明文。
- 会话：32 字节随机令牌，库中只存 SHA-256；空闲 2 小时或建立满 12 小时失效；退出、停用、重置口令即删除。
- 权限：所有 `/api/**`、`/downloads/**` 与页面路由先过 `requireLogin`，再过 `requireRole`；管理员拿不到任何上传、结果、上限数据（FR-013）。
- 输入：上传只收单个文件字段，文件名去掉路径部分、限 255 字；所有 SQL 参数化；页面渲染一律 `textContent`/转义（文件名、单元格内容可能含 HTML）。下载文件名用 RFC 5987 编码。
- 响应头：`X-Content-Type-Options: nosniff`、`Content-Security-Policy: default-src 'self'; style-src 'self'; script-src 'self'; frame-ancestors 'none'`、`Referrer-Policy: same-origin`；JSON 与下载 `Cache-Control: no-store`。
- 日志：JSON 行，字段 `time`、`level`（`debug|info|warn|error|fatal`）、`event`、`msg`，以及只含 ID 与计数的字段（`uploadId`、`userId`、`rows`、`durationMs`、`errorName`）。不记录口令、Cookie、临时口令、文件名、表格单元格、用户名与姓名（报销内容与个人信息）。请求日志只记方法、路由模板、状态码、耗时。
- 凭据：数据库连接信息只读 `AIDH_DEP_DB_*`，管理员初始口令只读 `AIDH_SECRET_ADMIN_INITIAL_PASSWORD`；仓库、日志、测试素材中不出现取值。

## 8. 可测性约定

### 8.1 接口契约位置
第 5 节（本文件）；实现中的类型定义 `src/contracts.ts`。

### 8.2 关键控件的无障碍角色与可见名称（Playwright `getByRole` 用）

| 页面 | 控件（角色 · 可见名称） |
|---|---|
| 公共导航（LF-001） | `navigation`「主导航」；其中 `link`「上传核对」「上传记录」「类别上限」（finance）或「账号管理」（admin），当前页带 `aria-current="page"`；`link`「修改密码」；`button`「退出」 |
| 登录（LF-002） | `textbox`「用户名」；`textbox`「密码」（`input[type=password]`，以 `getByLabel('密码')` 取）；`button`「登录」；提示为 `alert` |
| 修改密码 | `getByLabel`「当前密码」「新密码」「确认新密码」；`button`「保存」；字段错误以 `aria-describedby` 关联、文字可见 |
| 上传核对（LF-003–LF-005） | 文件输入 `getByLabel`「表格文件」；`combobox`「核对月份」（选项文字“2026 年 12 月”，值 `2026-12`）；`radiogroup`「这次上传是」含 `radio`「新的一份表格」「替换以前的某次上传（例如部门改正后重交）」；`radiogroup`「选择要替换的上传」，每个 `radio` 名称为“文件名 · 上传人 · 上传时间 · 核对月份 2026-11 · 37 行有问题/全部通过”；`button`「开始核对」；选文件错误为 `alert`；已接收提示为 `status`（含文件名与核对月份），其中 `link`「查看处理进度」、`button`「继续上传另一份」；`link`「下载模板」；`table`「表格模板」；`table`「最近上传」；`link`「全部上传记录 →」 |
| 上传记录（LF-006） | `combobox`「核对月份」「处理状态」「上传人」；`button`「清除筛选」；`link`「上传新表格」；`table`「上传记录」，每行文件名为 `link`（进入结果页）；进度条为 `progressbar`（`aria-valuenow`=已检查行数，`aria-valuemax`=总行数）；分页 `navigation`「分页」 |
| 检查结果（LF-007–LF-009） | `heading` level 1 = 文件名；状态标签文字为 排队中/处理中/已完成/无法处理/已被替换，元素带 `data-status` 属性（取值见 8.5）；`link`「下载标注表格」；`link`「重新上传并替换这次」或「重新上传」；`button`「查看当时的上限」（展开 `table`「检查时使用的类别上限」）；`progressbar`「处理进度」；统计区三项文字“总行数”“有问题的行”“通过的行”；问题类型筛选为一组 `button`（`aria-pressed`），名称“全部 37 行”“发票号码重复 9”等；`table`「有问题的行」，列头 行号、部门、报销人、报销日期、类别、发票号码、金额（元）、问题；全部通过与无法处理说明为 `status`/`alert` |
| 类别上限（LF-011） | `button`「新增类别」→ `dialog`「新增类别」，`textbox`「类别名称」「单笔上限（元）」，`button`「保存」「取消」；`table`「类别上限」；每行 `button`「修改」「删除」（`aria-label`=“修改 差旅费”“删除 差旅费”）；行内修改 `textbox`「单笔上限（元）」+`button`「保存」「取消」；删除确认 `dialog`「删除类别」含 `button`「确认删除」；保存成功提示为 `status` |
| 账号管理（LF-012） | `button`「新建财务账号」→ `dialog`「新建财务账号」，`textbox`「姓名」「用户名」，`button`「建立」；`table`「账号」；每行 `button`「重置密码」「停用」/「启用」（`aria-label` 带用户名）；停用确认 `dialog`「停用账号」含 `button`「确认停用」；临时口令提示为 `status`，口令在其中的 `code` 元素内 |

### 8.3 造数与清理入口（全部用应用的公开接口）

- 测试账号：用管理员（`admin` + `AIDH_SECRET_ADMIN_INITIAL_PASSWORD`）登录后 `POST /api/admin/users` 建财务账号（用户名带运行编号，如 `e2e-<runId>-a`），用返回的临时口令登录并 `POST /api/auth/password` 改口令。清理：`POST /api/admin/users/:id/disable`（账号不能删除，FR-010）。
- 类别上限：`POST /api/limits`，类别名带运行编号（如 `差旅费-<runId>`），避免与其他数据冲突；清理：`DELETE /api/limits/:id`。
- 上传：`POST /api/uploads`，表格由 `e2e/helpers/xlsx.ts`（exceljs）在测试内合成；发票号码带运行编号前缀，保证只与本次运行的数据发生重复。上传记录不能删除（FR-057），测试环境中会累积，测试断言只针对本次运行创建的记录（按 ID）。
- 不需要直接改库。没有“只在测试环境开放的造数入口”，唯一的测试环境开关是 8.4 的处理延时。

### 8.4 只在测试环境开放的状态控制
`AIDH_SECRET_PROCESSING_ROW_DELAY_MS`（依赖声明 `secrets`，只有 test 环境，建议值 3）：后台每检查一行额外等待的毫秒数（上限 50，超出按 50）。理由：本会话实测 2 万行读取约 0.5 秒，5000 行的检查不到 1 秒就结束，“处理中”与进度（AC6、FR-023）、“排队中”（FR-022）、“离开后回来仍在处理”（AC5）都无法稳定观察；值为 3 时 5000 行约 15 秒。它只改变耗时，不改变任何检查结果。生产与 dev 不提供（未提供即 0）。

### 8.5 公开观察点
- 上传处理状态：`GET /api/uploads/:id` 的 `upload.status`（`queued`、`processing`、`completed`、`failed`）与 `upload.replaced`（true/false）；进度为 `processedRows`/`totalRows`；排队为 `queue.ahead`。页面上：结果页状态标签 `data-status` 取 `queued|processing|completed|failed|replaced`。
- 无法处理的原因：`upload.failure.code`（`UNREADABLE`、`MISSING_COLUMNS`、`PROCESSING_ERROR`）。
- 账号锁定：`POST /api/auth/login` 返回 423 `ACCOUNT_LOCKED` 与 `details.lockedUntil`；停用为 403 `ACCOUNT_DISABLED`。
- 替换：`upload.replaces`、`upload.replacedBy`。

### 8.6 端到端用例怎么运行
- 位置 `e2e/`（独立 `package.json`，`@playwright/test` 固定 1.65.1 以匹配 Pod 预装的浏览器，不执行 `playwright install`）；`playwright.config.ts` 中 `baseURL = process.env.AIDH_SERVICE_WEB_URL`（缺失时直接报错），`workers: 1`（后台队列是全局串行的，并行只会互相排队），`retries: 0`（平台会整体重跑一次），单个用例超时 180 秒。
- 每个 spec 在 `beforeAll` 用 8.3 的接口自造账号、上限，`afterAll` 清理；用例之间不依赖执行顺序，可重复执行。
- 本地：`AIDH_SERVICE_WEB_URL=http://localhost:8080 npx playwright test`（`cd e2e`），应用用 `npm run build && npm start` 启动并连 dev 库。

## 9. 依赖与部署声明

### 9.1 依赖（`docs/dependencies.json`，已写出）

| 依赖 | 推荐形态 | 接入字段（注入为 `AIDH_DEP_DB_*`） | 探测 |
|---|---|---|---|
| `db`（PostgreSQL 16，`docker.io/library/postgres:16`，以 UID/GID 999 运行，数据目录 `/var/lib/postgresql/data/pgdata`，20 Gi 持久存储） | `container`：新项目，系统现状中没有客户对数据库的偏好；需要托管数据库时可改为客户提供，`SSLMODE=require` | `ADDRESS`（目标，主机:端口）、`DATABASE`、`USER`、`PASSWORD`（机密，平台按 `generatedSecrets: DB_PASSWORD` 生成）、`SSLMODE`（`disable`/`require`） | `scripts/probe/db-probe.sh`：纯 bash + python3 实现 PostgreSQL 协议握手（SSLRequest、SCRAM-SHA-256/MD5/明文认证）与 `SELECT`；结果只含 `reachable`、`authenticated`、`results: []`（无具名约束：客户没有提出硬性要求） |

dev、test 都用真实实例（`realInstance` 均为 true），不需要模拟服务。

应用机密（`secrets`）：
- `ADMIN_INITIAL_PASSWORD`（dev、test，必需）：第一个管理员 `admin` 的初始口令（意图假设 8）。test 值在平台执行 `functionalTests` 时同样注入，端到端用例用它以管理员身份造财务测试账号（8.3）。
- `PROCESSING_ROW_DELAY_MS`（仅 test，必需）：可测性开关，见 8.4。

### 9.2 部署声明（`docs/deployment.json`，已写出）

- 一个服务 `web`：构建 `Dockerfile`（上下文为仓库根目录），端口 8080，`healthPath=/healthz`，对外。
- `Dockerfile`：两阶段，`node:22-bookworm-slim`；构建阶段 `npm ci && npm run build && npm prune --omit=dev`；运行阶段只复制 `dist/`、`public/`、`db/migrations/`、`node_modules/`、`package.json`，`USER 10001`，`CMD ["node","dist/server.js"]`。
- `testIdentities`：空数组。端到端用例唯一需要的身份是第一个管理员，其口令就是应用机密 `ADMIN_INITIAL_PASSWORD` 的 test 值（服务启动引导管理员必须用它），平台执行 `functionalTests` 时已注入；其余测试账号由用例经公开接口自建（8.3）。若技术负责人希望单列测试身份，可改为声明 `E2E_ADMIN_PASSWORD` 并约定与该值相同——不推荐，两个值容易不一致。
- `operations.errorLogRules`（按第 7 节的日志写法）：
  - `app-error-log`：`structured`，`level` ∈ {`error`,`fatal`}，`messageField=msg`，high。
  - `upload-processing-crashed`：`structured`，`event` = `upload.processing_crashed`，high（与上一条同一行时会同时命中，便于单独统计）。
  - `login-lockouts`：`structured`，`event` = `auth.account_locked`（锁定时以 `warn` 记录），15 分钟内 10 次才报告，low（可能的口令猜测）。

### 9.3 环境变量（只读这些）
`AIDH_DEP_DB_ADDRESS`、`AIDH_DEP_DB_DATABASE`、`AIDH_DEP_DB_USER`、`AIDH_DEP_DB_PASSWORD`、`AIDH_DEP_DB_SSLMODE`、`AIDH_DEP_DB_AUTH_MODE`（只支持 `credential`，其他值启动失败）、`AIDH_SECRET_ADMIN_INITIAL_PASSWORD`、`AIDH_SECRET_PROCESSING_ROW_DELAY_MS`（可缺）、`PORT`（可缺，默认 8080）。

## 10. 怎么证明做对

### 10.1 开发者命令（`.ai-delivery/features/001-v1/runtime/deployment.json`，已写出）

| 类别 | 命令 | 内容 | 全量一次大致用时 |
|---|---|---|---|
| setup | `npm ci`；`npm ci --prefix e2e` | 安装依赖（e2e 的依赖只为类型检查） | 约 60 秒 |
| staticAnalysis | `npm run lint` | `eslint .` + `tsc --noEmit`（根）+ `tsc --noEmit -p e2e` | 约 30 秒 |
| build | `npm run build` | `tsc -p tsconfig.build.json` 输出 `dist/` | 约 15 秒 |
| developerTests | `npm test` | `vitest run --config vitest.config.ts`：`test/unit/**`（规则、取值解析、表头、消息、标注表格生成、口令规则、临时口令） | 约 20 秒 |
| integrationTests | `npm run test:integration` | `vitest run --config vitest.integration.config.ts`：`test/integration/**`，对 dev PostgreSQL（`AIDH_DEP_DB_*`），每个测试文件建独立 schema（`search_path`），结束时 `DROP SCHEMA … CASCADE`；HTTP 用 supertest 调 `createApp`，后台处理直接调用 `processUpload` 与 worker 恢复函数 | 约 2 分钟 |
| functionalTests | `cd e2e && npm ci && npx playwright test` | 对测试环境 `AIDH_SERVICE_WEB_URL` 运行 `e2e/tests/**`（8.6） | 约 8 分钟（含 npm ci 约 30 秒；`PROCESSING_ROW_DELAY_MS=3`） |

### 10.2 验收标准 → 测试

| AC | 单元 | 集成（真实 PostgreSQL） | 端到端（测试环境） |
|---|---|---|---|
| AC1 | — | 未登录访问每个页面、下载、接口 → 302/401；会话过期 | `auth.spec`：未登录打开 `/history`、`/uploads/<id>`、`/downloads/template.xlsx` 都到登录页并提示“请先登录”；登录后回到原页面/开始下载；退出后再访问被拦截 |
| AC2 | 口令规则、临时口令格式 | 建账号、临时口令强制改口令（403 `PASSWORD_CHANGE_REQUIRED`）、锁定 5 次/15 分钟（时间注入）、停用、重置解除锁定、两名财务账号对全部 finance 接口结果相同、admin 访问 finance 接口 403 | `auth.spec`：管理员在页面上建账号→临时口令登录→改口令→访问四个功能；第二个账号同样；管理员看不到上传记录；停用后登录提示停用；连续 5 次错误提示锁定 |
| AC3 | 模板列顺序 | 下载模板解析表头 | `template.spec`：页面点“下载模板”，解析第一行七列 |
| AC4 | 月份范围计算 | 上传 201、月份校验、非 xlsx/超大不产生记录 | `upload.spec`：核对月份默认本月；上传后出现已接收提示与上传记录中的核对月份 |
| AC5 | — | 5000 行处理完成且结果完整；worker 恢复（processing→queued）后重新处理得到同样结果 | `upload.spec`：上传 5000 行后关闭浏览器上下文，新上下文登录，记录为处理中或已完成，最终完成且总行数 5000 |
| AC6 | 进度节流 | `processed_rows` 单调递增至总数；排队 `queue.ahead` | `upload.spec`：结果页出现 `progressbar` 且“已检查 X / 5000 行”，随后显示已完成；第二份显示排队中 |
| AC7 | 本表分组与消息 | — | `rules.spec`：三行同号码（含空格写法）都标出并列出其他行号；唯一号码不标 |
| AC8 | 消息格式 | 与历史完成上传重复、不与 failed/被替换/排在之后的比较 | `history-dup.spec`：两次上传，第二次写明第一次的文件名、上传时间与行号 |
| AC19 | — | 替换生效时机（完成时）、失败不生效、不能重复替换（409）、并发选中同一目标只有一份成功 | `history-dup.spec`：替换后旧记录显示“已被替换”与替换者、仍可下载；新上传同号码不标重复；第三份上传也不与旧的比较 |
| AC9 | 大于/等于/小于上限、小数精度 | 按开始检查时的快照 | `rules.spec`：金额 = 上限不标，> 上限标出并显示金额与上限 |
| AC10 | 未设置、首尾空格、相近名称提示 | — | `rules.spec`：“差旅-<runId>”与已设“差旅费-<runId>”提示名称须完全一致 |
| AC11 | 日期格式、跨月、Excel 日期 | — | `rules.spec` |
| AC12 | 六项逐一为空、只有空格、事由为空不算 | — | `rules.spec`：“缺少：报销人、发票号码” |
| AC13 | 一行多问题全部列出及顺序 | — | `rules.spec`：一行同时缺部门、超上限、日期不在本月，三条都显示 |
| AC14 | — | issues 分页与按类型筛选、计数 | `rules.spec`：行号与原表一致（含空白行跳过时的行号），按类型筛选；`upload.spec`：无问题上传显示全部通过 |
| AC15 | 标注表格：列数+1、底色、红底单元格、摘要表、文件名 | 完成后存储的标注表格与问题一致 | `annotated.spec`：下载并用 exceljs 解析：全部行列（含空白行与额外列）原样、结果列内容、浅黄/红底、无问题行无底色、“核对摘要” |
| AC16 | — | 上限增删改校验（409、400）；修改后新上传用新上限、旧结果不变 | `limits.spec`：页面新增、行内修改、删除确认；随后上传按新上限检查 |
| AC17 | — | 列表字段、筛选、分页、已停用上传人姓名照常显示 | `history.spec`：列表字段齐全，按月份/状态/上传人筛选，打开旧记录并再次下载 |
| AC18 | 表头识别 | 不可读（随机字节、加密 OLE 文件、改扩展名的 PDF）、缺列（列出实际与要求列标题）→ failed，无问题列表、无下载（409） | `upload.spec`：两种无法处理页面说明原因，无“全部通过”、无下载按钮 |

视觉核对：实现阶段在本地按原型逐页截图对照（LF-001–LF-012），截图放仓库外临时目录。

## 11. 本计划自定的技术做法（不改变已确认的产品行为）

| # | 事项 | 决定 | 理由 |
|---|---|---|---|
| D1 | 技术栈 | Node.js 22 + TypeScript + Express 5，原生 JS 页面，PostgreSQL | Pod 与镜像都有 Node；Excel 读写有成熟库 exceljs；页面简单，无需前端构建（宪章“最简单架构”） |
| D2 | 后台处理方式 | 同进程 worker 线程 + 数据库队列 + advisory lock | 满足 FR-021/FR-022 且只部署一个服务；不引入队列中间件 |
| D3 | 文件存 PostgreSQL bytea | 原文件与标注表格都存库 | 单文件 ≤ 20 MB，长期保留；少一个依赖，备份一处 |
| D4 | 20 MB | 20×1024×1024 字节 | 原型规则 1 未说明换算 |
| D5 | 核对月份选项 | 本月及之前 23 个月，共 24 项 | FR-017“最近 24 个月至本月（含本月）” |
| D6 | 会话时长（A-10） | 空闲 2 小时、最长 12 小时 | 内部工具惯例，覆盖一个工作日 |
| D7 | 已接收提示中的总行数 | 读表后显示，之前显示“正在读取行数…” | 请求内解析 20 MB 文件会阻塞 Web；LF-005 的内容仍完整出现 |
| D8 | 处理时意外出错 | `failed` + `PROCESSING_ERROR`，提示重新上传；中断重排最多 3 次 | 规格未写；保证队列不被卡死、不产生看似通过的结果（AC18 精神） |
| D9 | 新口令不能与当前口令相同 | 加入 FR-009 的校验项 | 否则 FR-008“必须先修改密码”可被原样提交绕过 |
| D10 | “相近类别” | 名称互相包含（去首尾空格后） | 覆盖规格示例“差旅/差旅费”，规则简单可预期 |
| D11 | 日期取值 | 只认 Excel 日期与四种文字格式；未设日期格式的纯数字算“日期无法识别” | A-4 的字面范围 |
| D12 | 停用账号的提示时机 | 口令正确时才提示“已停用”，否则提示用户名或密码不正确 | 不向不知道口令的人暴露账号状态 |
| D13 | 用户名格式 | 1–32 位字母、数字、`._-`，不区分大小写唯一 | 规格未写；避免“Zhang”与“zhang”两个账号 |
| D14 | 列表分页 | 上传记录每页 20 条；结果页问题行每页 200 行（带分页） | 规格“辅助显示由编码自定”；几千个问题行一次渲染过慢 |
| D15 | 页面时间 | 按 Asia/Shanghai 显示 `YYYY-MM-DD HH:mm` | 用户在国内，原型同格式 |
| D16 | 管理员引导口令不强制修改 | `must_change_password=false` | 它是部署时设置的口令而不是临时口令（FR-008 只针对临时口令）；且端到端用例依赖它 |
| D17 | 标注表格写出失败时的后备 | exceljs 原样回写失败时，改为按单元格值新建工作表（行列与值相同，不带原格式），仍满足 FR-048 | 见风险 R1 |
| D18 | 预计剩余时间 | 结果页处理中显示“预计还需约 N 分钟”（按已用时间与已检查行数估算） | 原型 result.html 处理中状态有此文字 |

以上均写进实现报告“实现中自定的事项”。

## 12. 风险

### 12.1 规格本身的问题（请技术负责人在批准时决定是否退回规格）

- **S1 只有标题行、没有数据行的表格**：规格未定义。按规格字面会成为“已完成、0 行、全部通过”，与 AC18“不产生一份看似全部通过的结果”的精神有冲突。本计划按字面实现（结果页显示“全部通过：0 行均未发现问题”），不自行新增第三种“无法处理”原因。若产品负责人希望改为“无法处理：表格中没有数据行”，属于规格修订，改动只在 `processUpload` 第 3 步与结果页说明。
- **S2 “事由”列缺失**：FR-028 写“缺少模板的任一列”即无法处理，而事由不是必填。本计划按 FR-028 字面（缺事由列也无法处理），与“事由为空不算缺失”（AC12）不矛盾，但可能让只缺事由列的表格被拒；提请确认。
- **S3 列名“金额”与“金额（元）”**：AC3 规定模板列为“金额”，原型上传页的列说明显示“金额（元）”。本计划：模板与识别都用“金额”，页面说明沿用原型的“金额（元）”。若部门按页面说明把列标题写成“金额（元）”，会被判缺列——提请确认是否需要同时认“金额（元）”（改变识别规则，属规格）。

### 12.2 技术风险

- **R1 exceljs 回写保真**：原表格中的图片、图表、条件格式、数据验证等，exceljs 可能丢失或回写失败；行、列、值与常规格式保留。FR-048 只要求行列与内容不变，因此影响有限；回写失败时按 D17 后备。实现时用 Excel 与 WPS 生成的样本各验证一次。
- **R2 内存**：20 MB 的 xlsx 解压后可能需要 1 GB 以上内存。worker 限 1.5 GB 老生代，超限只结束 worker，该上传最多重试 3 次后显示“无法处理”。规格只要求 5000 行（约 0.2 MB），常见文件远低于上限。部署声明没有内存字段，测试环境的配额若低于约 2 GB，超大文件会更早失败。
- **R3 测试环境数据累积**：账号不能删除、上传不能删除（产品规则），每次端到端运行会留下停用的测试账号与若干上传记录；用例按 ID 断言，不受影响。
- **R4 管理员口令被改**：若核验在测试环境中修改了 `admin` 的口令，之后的 `functionalTests` 将无法登录造数。请核验用自建的财务账号验证“修改密码”，不要修改 `admin` 的口令。
- **R5 Playwright 版本**：`e2e` 固定 `@playwright/test@1.65.1` 以匹配当前 Pod 预装浏览器（`chromium-1255`）；平台镜像升级后须同步改版本号。
- **R6 Node 版本差异**：当前 Pod 实测为 Node 26（参考资料写 Node 22），镜像用 Node 22；代码只用两个版本都稳定的 API，CI 命令在 Pod 中跑，镜像构建在 ACR 中跑，两者都会暴露不兼容。
- **R7 字符串比较**：类别名与表头区分全角/半角与大小写（规格“完全一致”）；部门手填全角空格等差异会被判“类别未设置上限”，这是规格的预期行为。

## 13. 待验证假设

| # | 假设 | 何时验证 | 验证失败时 |
|---|---|---|---|
| H1 | `db-probe.sh` 的协议握手能通过真实 PostgreSQL 16（SCRAM-SHA-256）。本会话已用 RFC 7677 测试向量验证 SCRAM 计算、用拒绝连接验证不可达分支；没有可用的真实实例 | 第 6 步平台探测 | 修正探测脚本（属编码计划文件，以 `replan` 结束） |
| H2 | 依赖声明 `secrets` 的 test 值会注入测试环境中的服务容器（`dependency-declaration.md` 写“注入为 AIDH_SECRET_{NAME}”，并特意说明测试身份“不注入服务”，据此推断应用机密会注入） | 第 8 步部署 | 管理员引导失败会让健康检查失败，立即暴露；延时开关缺失则 AC6 端到端用例改为只断言“已完成”与集成测试中的进度单调递增，并在核验中把 AC6 的“处理中”观察标为测试缺口——此时需技术负责人决定 |
| H3 | `functionalTests` 的执行环境能访问 npm 仓库（`HOME` 为空也能 `npm ci`） | 第 8 步 | 改为把 e2e 依赖改用 Pod 全局安装的 Playwright（`NODE_PATH`），需改开发者命令（replan） |
| H4 | 部门实际使用的 xlsx（Excel、WPS 生成）exceljs 都能读取 | 第 7 步用合成样本；验收时用真实样本 | 读取失败的文件显示“无法处理（不可读）”，不会产生错误结果；必要时换用其他解析库 |

## 14. 需要决定的事项

无阻塞事项。第 12.1 节 S1–S3 与第 13 节 H2 的后备做法请技术负责人在批准本计划时一并决定；不决定则按本计划所写实现。
