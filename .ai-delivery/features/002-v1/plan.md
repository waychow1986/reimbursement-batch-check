# 编码计划：处理卡住、登录和搜索（DLV-20261203-05783EF5FBC3 V1）

> 依据：已接受的意图第 2 版（AC-1～AC-13、假设 1～7）、规格 `spec.md`（FR-001～FR-041、LF-001～LF-009、A-1～A-13）、已批准原型 `prototype/`（第 2 轮）、系统现状 `.ai-delivery/system-current.md`（下称“现状”）、仓库代码。
> 本计划只写本次改什么；现状中已有的约定（技术栈、目录、错误格式、日志字段白名单、闸门、CSRF、迁移方式、测试布局、e2e 造数方式等）一律沿用，不重写。
> 出处写法：`FR-n`、`AC-n`、`LF-n`、`A-n` 指规格与意图；`现状 §n` 指系统现状；`file:line` 指仓库代码。

## 0. 本次要做的事（一句话版）

| 编号 | 改动 | 指回 |
|---|---|---|
| W1 | 后台处理：短暂数据库故障后不再卡住——由 worker 主循环自己发现并接管残留的“处理中”，从检查点接着处理；同一份最多 3 次尝试，用尽或遇到非短暂故障时标为“处理时出错”，标记写库失败时重试直到写上 | FR-001～FR-007、FR-010；AC-1～AC-4 |
| W2 | 进度：检查结果随进度一起按检查点落库，`processed_rows` 恰好等于已落库的已检查行数；写入间隔 ≤ 500 ms；显示进度的页面刷新间隔统一为 2 秒；总行数一经写入不再清空 | FR-011～FR-017；AC-5 |
| W3 | 登录：不存在的用户名也做一次同参数的 scrypt 校验，并按用户名（散列）计失败次数与锁定，与真实账号返回完全相同 | FR-018～FR-023；AC-6～AC-10 |
| W4 | 上传记录接口与页面：`q` 文件名搜索 | FR-024～FR-028、FR-036～FR-041；AC-11、AC-13 |
| W5 | 问题行接口与结果页：`q` 报销人/发票号码搜索 | FR-029～FR-041；AC-12、AC-13 |
| W6 | 结果页：处理时出错文字改为含“处理时出错”；处理中取不到进度时保留最后进度并提示 | FR-008、FR-009；LF-005、LF-007 |

不新增服务、不新增外部依赖、不改 CI、Dockerfile 与基础设施定义。

## 1. 改哪些文件，按什么顺序

按下列顺序实现，每步先写会失败的测试（tdd），每条 AC 完成后本地 `git commit`。

| 步 | 文件 | 改动 | 指回 |
|---|---|---|---|
| S1 | `src/db.ts` | `poolConfig` 增加 `application_name`（参数，缺省 `rbc-web`）、`connectionTimeoutMillis: 10000`、`keepAlive: true`；`createPool` 给连接池挂 `'error'` 监听（记 `warn` `db.client_error`，只记 `errorName`），避免空闲连接断开时未处理的 `error` 事件把主进程或 worker 线程打崩 | FR-004、FR-008 |
| S1 | `src/worker/transient.ts`（新） | `isTransientDbError(e)`：判定“短暂故障”（见 5.4） | FR-001、FR-006 |
| S1 | `test/unit/transient.test.ts`（新） | 分类器单元测试 | FR-006 |
| S2 | `db/migrations/002_resume_and_login.sql`（新） | 见第 4 节：`login_failures` 表；遗留“处理中”一次性重新排队 | FR-002、FR-020 |
| S3 | `src/worker/process.ts` | 检查点式处理（5.2）；`processUpload` 返回结果 `'completed' \| 'failed' \| 'interrupted'`；`markFailed` 写库失败时重试；删除 `recoverInterrupted`，改为 `takeOverInterrupted`（5.3）；`claimNext` 不变 | FR-001～FR-007、FR-012～FR-014 |
| S3 | `src/worker/loop.ts`（新） | `runWorkerLoop(pool, opts, shouldStop?)`：主循环（5.1），从 `worker.ts` 抽出以便在集成测试中于进程内运行 | FR-003～FR-005 |
| S3 | `src/worker/worker.ts` | 只保留：建池（`application_name: 'rbc-worker'`，`query_timeout: 120000`）、取 advisory lock（`src/worker/lock.ts`：在锁连接上每 2 秒 `pg_try_advisory_lock` 再试，不在服务端阻塞等锁——阻塞等待受 `query_timeout` 约束，超时即线程退出重启并在服务端留下等锁会话；实现中的调整，见实现报告“第二次测试环境退回的处理”）、锁连接断开即退出（现状不变）、调用 `runWorkerLoop`；锁连接借出后先执行 `SET application_name = 'rbc-worker-lock'`（该连接永不归还连接池，设置只作用于它），使处理用的连接与锁连接在 `pg_stat_activity` 中可区分（第 12 节故障注入隔离，D13） | FR-004 |
| S3 | `test/integration/pg-proxy.ts`（新）、`test/integration/recovery.test.ts`（新）、`test/integration/progress.test.ts`（新） | 真实 PostgreSQL + 进程内 TCP 断连代理的故障恢复测试；进度不变量测试（第 13 节） | AC-1～AC-5 |
| S3 | `test/integration/uploads.test.ts` | 现有用例“interrupted processing is re-queued … 3rd interruption fails”断言的是旧行为（重新排队、从 0 开始），按 FR-002/FR-007 有意改变：改为断言“仍为处理中、从检查点接着、第 3 次中断失败”。这是规格批准的行为变化，不是为通过测试放宽断言 | FR-002、FR-007 |
| S4 | `src/contracts.ts` | 增加列表返回类型 `UploadList { items, total, page, pageSize, allTotal }`（`src/uploads/model.ts` 不改；`started_at` 在接着处理时保留，估算方式不变 FR-017）。新增日志事件（第 10 节）只用现有白名单字段，`src/log.ts` 不改 | FR-026、FR-017 |
| S4 | `public/js/upload.js`、`public/js/history.js` | 有处理中时的刷新间隔 3 秒 → 2 秒（见风险 R1） | FR-013 |
| S5 | `src/auth/routes.ts`、`src/auth/phantom.ts`（新） | 登录改造（第 7 节） | FR-018～FR-023 |
| S5 | `src/admin/routes.ts` | 新建账号时删除同名的 `login_failures` 行（同一事务） | A-9 |
| S5 | `test/integration/auth.test.ts` | 增加 AC-6～AC-9 用例与 AC-7 计时用例（第 13 节） | AC-6～AC-9 |
| S6 | `src/uploads/routes.ts`、`src/uploads/search.ts`（新） | `GET /api/uploads` 与 `GET /api/uploads/:id/issues` 的 `q` 参数（第 3、8 节） | FR-024～FR-041 |
| S6 | `test/unit/search.test.ts`（新）、`test/integration/search.test.ts`（新） | 搜索词规范化与 SQL 行为 | AC-11～AC-13 |
| S7 | `public/history.html`、`public/js/history.js`、`public/result.html`、`public/js/result.js`、`public/style.css` | 搜索框、匹配说明、无匹配提示、清除搜索；出错文字；取不到进度提示（第 9 节） | LF-001～LF-008 |
| S8 | `e2e/package.json`（加 `pg`、`@types/pg`）、`e2e/helpers/db-fault.ts`（新）、`e2e/helpers/api.ts`（补搜索与等待辅助） | 测试环境故障注入（只断开正在处理本用例那份上传的 worker 连接，12.1）与只读观察（第 12 节） | AC-1～AC-4 |
| S8 | `e2e/tests/recovery.spec.ts`、`progress.spec.ts`、`login-enum.spec.ts`、`search.spec.ts`（均新） | 第 13.3 节 | AC-1～AC-13 |
| S8 | `e2e/tests/history.spec.ts` | 第 55 行按钮名“清除筛选”按已批准原型改为“清除搜索和筛选”（有意改动，见 9.1） | LF-001 |
| S9 | `docs/dependencies.json` | 只在 `db.purpose` 补一句测试对数据库账号的要求（第 11 节）；其余不变 | 宪章测试与质量 |
| S9 | `.ai-delivery/features/002-v1/runtime/deployment.json`（新） | 开发者命令（第 13.4 节） | — |
| S9 | `docs/deployment.json` | 只增加 `fullEndToEndCommands`（5 条，覆盖 `e2e/tests/` 全部 13 个文件，第 11.2、13.4 节）；服务、`testIdentities`、`errorLogRules` 不变。本计划会话已写入，实现会话不改 | 退回意见（全量端到端）；宪章测试与质量 |

## 2. 不变的部分（明确不动）

- 检查规则、读表、标注表格内容、类别上限、替换规则、排队顺序（`uploaded_at, id`）、一次只处理一份、advisory lock 单处理者（现状 §8、§9、§10）。
- 真实账号的登录、锁定、停用、重置口令、会话（现状 §11）。登录成功路径不增加查询以外的工作（见 7.4）。
- 接口错误格式、闸门、CSRF、`Cache-Control`、日志格式与白名单字段（现状 §6.1、§12）。
- 现有告警规则 `operations.errorLogRules`（意图不做的事“不新增运维告警”）。
- 预计剩余时间的算法（FR-017）：仍按 `started_at` 到现在的时间与 `processed_rows` 线性估算；`started_at` 在接着处理时保留第一次开始的时间。

## 3. 接口契约（只列本次变化；其余见现状 §6）

### 3.1 `GET /api/uploads`（finance）

新增查询参数：

| 参数 | 类型 | 规则 | 错误 |
|---|---|---|---|
| `q` | string | 去掉首尾空白（`trimAll`，与现有空白定义一致，含全角空格与不换行空格）后为空 → 视为没有搜索（FR-038）；否则按 Unicode 字符计数，> 100 → 错误（FR-039）；文件名**包含** `q`（英文字母不区分大小写，其余字符按字面，FR-036、FR-040） | 400 `VALIDATION_FAILED`，`details.fields = { "q": "TOO_LONG" }` |

- 与 `month`、`status`、`uploaderId` 以 AND 组合；排序、`page`、`pageSize` 不变；`total` 为同时满足全部条件的条数（FR-025）。
- 返回增加一个字段：`allTotal: number` —— 全部上传记录条数（不加任何筛选与搜索），供页面写“在全部 N 条上传记录中……”以及判断“还没有任何上传”（FR-026、FR-028）。

```json
{ "items": [UploadSummary], "total": 3, "page": 1, "pageSize": 20, "allTotal": 128 }
```

### 3.2 `GET /api/uploads/:id/issues`（finance）

新增查询参数 `q`，空白、长度与错误规则同 3.1。匹配条件（任一成立即命中，FR-029、FR-036、FR-037、FR-040）：

- 报销人：`row_issues.cells->>'报销人'` 包含 `q`（英文不区分大小写，按字面，不去空白；A-11）。
- 发票号码：`normalizeInvoice(q)`（`src/check/values.ts:46`，与查重相同的去全部空白）非空时，该行在 `invoice_entries` 中的 `invoice_norm` 包含它（英文不区分大小写）。发票号码为空的行没有 `invoice_entries` 行，不会经发票号码命中。

与 `type` 以 AND 组合；按 `row_number` 排序；`total` 为匹配行数；`page`/`pageSize` 不变。返回结构不变 `{items,total,page,pageSize}`。仍只在已完成时可查（409 `NOT_COMPLETED` 不变）。

### 3.3 `POST /api/auth/login`（行为变化，结构不变）

| 情况 | 状态码 | 返回体 |
|---|---|---|
| 用户名不存在且未锁定；或存在、口令错、未达 5 次 | 401 | `{"error":{"code":"INVALID_CREDENTIALS","message":"用户名或密码不正确"}}`（两者逐字节相同，FR-018） |
| 第 5 次连续失败（存在或不存在的用户名）；或锁定期内再试（任何口令） | 423 | `{"error":{"code":"ACCOUNT_LOCKED","message":"连续 5 次密码错误，账号已锁定 15 分钟","details":{"lockedUntil":"<ISO 8601，UTC，toISOString()>"}}}`（两者形式相同，FR-020） |
| 其余（成功 200、缺字段 400、停用 403） | 不变 | 不变（FR-021、FR-023） |

### 3.4 `GET /api/uploads/:id`、`GET /api/uploads`（语义收紧，结构不变）

- `processedRows`：已检查且检查结果已落库的行数；同一份上传中只增不减，从故障中恢复后不回退（FR-002、FR-013）。
- `totalRows`：读完表格后写入一次，之后不再清空或改变，完成时等于 `processedRows`（FR-012、FR-014）。
- `status`：自动重试期间保持 `processing`（FR-007）；尝试用尽或非短暂故障为 `failed` + `failure.code = "PROCESSING_ERROR"`，`failureSummary` 仍为“系统处理时出错，请重新上传”（FR-009、现状不变）。
- 不在接口中暴露尝试次数（FR-007 页面不显示；测试经数据库只读观察，见第 12 节）。

### 3.5 服务之间

只有一个服务 `web`，没有服务之间的接口。

## 4. 数据模型：迁移 `db/migrations/002_resume_and_login.sql`

```sql
-- 不存在的用户名的失败计次与锁定（FR-020、A-4、A-9）
CREATE TABLE login_failures (
  username_hash text PRIMARY KEY,          -- hex(SHA-256(用户名.trim().toLowerCase()))，不存明文（宪章：不记录 secret/客户内容）
  failed_attempts int NOT NULL DEFAULT 0,  -- 与 users.failed_attempts 同义：达到 5 时清 0 并锁定
  locked_until timestamptz NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 升级时：旧版本留下的“处理中”没有检查点（没有逐批落库的问题行），无法接着处理；
-- 一次性按旧的恢复方式重新排队（计一次尝试，满 3 次失败），之后由新逻辑处理。
UPDATE uploads SET
  attempts = attempts + 1,
  status = CASE WHEN attempts + 1 >= 3 THEN 'failed' ELSE 'queued' END,
  failure = CASE WHEN attempts + 1 >= 3 THEN '{"code":"PROCESSING_ERROR"}'::jsonb ELSE NULL END,
  finished_at = CASE WHEN attempts + 1 >= 3 THEN now() ELSE NULL END,
  processed_rows = 0, total_rows = NULL, started_at = NULL, limits_snapshot = NULL
WHERE status = 'processing';
```

- `uploads`、`row_issues`、`invoice_entries` 结构不变；语义变化：`row_issues` 与 `invoice_entries` 在处理中按检查点逐批写入（此前只在完成时一次写入）。两者的读取方都已只看已完成的上传（`/issues` 409 守卫；历史查重 `u.status = 'completed'`，`src/worker/process.ts:102`），因此处理中写入对外不可见。
- `uploads.attempts`：沿用现状语义——“已被中断的次数”；第 1 次处理时为 0，每次中断（短暂故障或进程/线程重启）+1，加到 3 即失败。即最多 3 次尝试（FR-003、A-8）。
- 数据保留不变：`login_failures` 不清理（与 `users.failed_attempts` 不随时间衰减一致；行很小）。见风险 R6。

## 5. 后台处理：从故障中恢复（W1）

### 5.1 主循环 `runWorkerLoop`（`src/worker/loop.ts`）

worker 线程取得 advisory lock 后，循环执行（单处理者前提不变，所以任何时刻表中至多一份 `processing`，且它一定属于本循环）：

```
loop:
  try:
    id = await takeOverInterrupted(pool)            // 5.3：有残留的“处理中”先接管（计一次尝试或判失败）
    if (!id) id = await claimNext(pool)             // 现状不变：取最早的排队中
    if (!id) { sleep 1s; continue }
    outcome = await processUpload(pool, id, opts)   // 'completed' | 'failed' | 'interrupted'
    if (outcome === 'interrupted') await waitDbStable(pool)   // 5.5
  catch (e):                                        // 取队列时数据库不可用
    log error worker.claim_failed（现状事件与级别不变）; await waitDbStable(pool)
```

要点：

- **不依赖重启**（FR-004）：残留的“处理中”在每一轮循环开始时被发现，无论残留来自本循环的中断、线程退出重启（锁连接断开，现状 `worker.ts:14-17` 不变）还是进程重启。
- 接管残留先于取新排队，残留那份本就是最早开始的一份，因此排队顺序不变（FR-005）；排队中的上传在故障期间不被改动（`claimNext` 失败只是重试）。
- 现状启动时调用的 `recoverInterrupted` 删除，由循环第一轮的 `takeOverInterrupted` 取代（同一语义，只是不再把进度清零）。

### 5.2 检查点式处理 `processUpload` / `doProcess`

1. 读上传行；`status <> 'processing'` 直接返回（现状）。
2. `readSheet(original)`；失败 → 标为失败（`UNREADABLE` / `MISSING_COLUMNS`，现状）。读表是确定性的：同一字节得到同样的行。
3. `total_rows` 为 NULL 时写入 `rows.length`；不为 NULL 时不改（FR-012）。
4. `prepareContext(全部行)` 与历史查重 `historyLookup`（现状函数，不改）。接着处理时历史结果与第一次相同：历史只来自已完成、未被替换的上传，而在本份完成前，唯一能让别的上传变为“已完成”或“已被替换”的就是本处理者自己（单处理者），所以比较范围不变（FR-001“历史查重的比较范围与上限快照均与不中断时一致”）。上限使用 `claimNext` 时存下的 `limits_snapshot`，接着处理时**不再清空、不再重取**（现状的恢复会清空，是 AC-1 的隐患）。
5. 起点 `k = processed_rows`（第一次为 0）。逐行检查 `rows[k..]`，把结果放进待写批。
6. **检查点**：距上次写入 ≥ 500 ms（`progressEveryMs`，缺省改为 500）或到最后一行时，在**一个事务**中写入本批的问题行（`row_issues`）、本批的发票号码（`invoice_entries`）与 `processed_rows = done`。因此任何时刻 `processed_rows` = 已检查且结果已落库的行数，中断后从它接着即可，不重复、不缺失（FR-001、FR-002、规格 §8“不会出现重复或缺失的问题行、发票查重记录”）。去掉现状“每 100 行写一次”的条件（只按时间写，避免高速时每秒数十次事务；写入时间上限才是 FR-013 关心的）。
7. 全部行检查完：从 `row_issues` 读回本份全部问题行（`row_number, cells, issues`，按行号）→ 计各类问题行数 → `annotate()` 生成标注表格（输入与现状相同：问题行的 `rowNumber/cells/issues`）→ 一个事务中写标注表格、`status='completed'`、`processed_rows = total_rows`、`problem_rows`、`issue_counts`、替换生效（现状事务的后半段，不变）。
8. **处理一份上传期间独占一个连接**（实现时补充，非实质偏离）：`doProcess` 开始时从连接池借出一个连接，读上传、写检查点与完成事务都用它，结束时归还（出错时销毁）；借出期间挂自己的 `error` 监听。理由：用连接池逐条借还时，`pg_terminate_backend` 多半只断开池中空闲的连接，处理会静默换新连接继续，12.1 的注入就不会中断处理；独占后，该连接被断开即在下一次检查点（≤ 500 ms）报错并按短暂故障中断，与真实故障一致（T-R9 验证）。
9. 测试可选钩子（只在 `ProcessOptions` 中，生产不传）：`onRowChecked(done)`（每检查完一行，供测“实际已检查行数”）、`onProgress(done)` 允许返回 Promise 并被等待（供测试在两个检查点之间暂停，比较同一时刻各接口的数字）。

`processUpload` 的异常处理：

| 异常 | 处理 | 指回 |
|---|---|---|
| `isTransientDbError(e)` | 记 `warn` `upload.processing_interrupted`（`uploadId`、`errorName`），状态保持 `processing`，返回 `'interrupted'`；不计尝试（由下一轮 `takeOverInterrupted` 统一计，避免一处故障被计两次） | FR-001、FR-007 |
| 其他（文件内容触发的程序错误等） | 记 `error` `upload.processing_crashed`（现状事件），`markFailed(PROCESSING_ERROR)`；`markFailed` 本身遇到短暂故障时每 2 秒重试直到写上（这正是现状卡住的根因：`process.ts:129` 吞掉了标记失败的错误）；不重试处理 | FR-006、FR-009 |

### 5.3 `takeOverInterrupted(pool)`

先 `waitDbStable`（5.5），再执行：

```sql
UPDATE uploads SET
  attempts = attempts + 1,
  status      = CASE WHEN attempts + 1 >= 3 THEN 'failed' ELSE 'processing' END,
  failure     = CASE WHEN attempts + 1 >= 3 THEN '{"code":"PROCESSING_ERROR"}'::jsonb ELSE failure END,
  finished_at = CASE WHEN attempts + 1 >= 3 THEN now() ELSE finished_at END
WHERE status = 'processing'
RETURNING id, status, attempts, processed_rows;
```

- 返回 `processing` → 记 `info` `upload.processing_resumed`（`uploadId`、`rows`=接着的起点、`count`=第几次尝试），返回 id 接着处理。
- 返回 `failed` → 记 `error` `upload.processing_failed`（`uploadId`、`count`=3），返回 null（继续取下一份）。失败的上传不参与查重、替换不生效，沿用现状（FR-010）。它在检查点写下的 `row_issues`/`invoice_entries` 留在库中但永不可见（读取方只看已完成），不另行清理。
- `processed_rows`、`total_rows`、`limits_snapshot`、`started_at` 都不动（FR-002、FR-007、FR-012）。

### 5.4 什么算“短暂故障”（`isTransientDbError`）

满足任一即为短暂故障，其余一律按“非短暂”处理（FR-006）：

- Node 网络错误码：`ECONNREFUSED`、`ECONNRESET`、`ETIMEDOUT`、`EPIPE`、`EHOSTUNREACH`、`ENETUNREACH`、`ENOTFOUND`、`EAI_AGAIN`；
- PostgreSQL SQLSTATE：类 `08`（连接异常）、`57P01`（admin_shutdown，含被 `pg_terminate_backend`）、`57P02`、`57P03`（cannot_connect_now，数据库启动中）、`53300`（too_many_connections）；
- `pg` 驱动自身的连接类错误（无 SQLSTATE，按消息识别）：`Connection terminated`（含 `unexpectedly`）、`timeout exceeded when trying to connect`、`Query read timeout`、`Client has encountered a connection error and is not queryable`。

worker 连接池设 `query_timeout: 120000`：半开连接上的查询最多挂 2 分钟即报错并按短暂故障处理，保证 FR-004 的 10 分钟上限不会被一个永不返回的查询吃掉。

### 5.5 `waitDbStable(pool)`：等数据库稳定再计尝试

每 1 秒执行一次 `SELECT 1`，**连续成功 3 次**才返回（失败则重新计数）。理由：数据库“抖动”（短时间内多次断开）若每次都立即接着处理，会在同一次故障中耗尽 3 次尝试，把本可恢复的上传判为失败（违背 FR-001）；3 秒的稳定窗口远小于 FR-004 的 10 分钟。

### 5.6 时限推算（FR-004）

数据库恢复后：发现中断 ≤ 2 分钟（最坏是半开连接上的查询超时；通常立即报错）→ 稳定窗口 3 秒 → 接管并接着检查，下一次检查点 ≤ 500 ms 后 `processed_rows` 增长。若锁连接也断了：线程退出，主线程 5 秒后重启（现状），新线程取锁 → 第一轮循环接管。若平台因 `/healthz` 返回 503 重启了容器：最长等待为 Kubernetes 重启退避上限 5 分钟，加启动后接管，仍在 10 分钟内（见风险 R3）。

## 6. 进度数字（W2）

| 要求 | 做法 |
|---|---|
| X 不大于实际（FR-013） | `processed_rows` 只在本批结果落库的同一事务中写入，且写的是已检查完的行数，永远 ≤ 实际已检查行数 |
| X 落后 ≤ 最近 3 秒检查的行数（FR-013） | 页面显示值的滞后 = 写库间隔（≤ 500 ms）+ 页面刷新间隔（2 s）+ 一次请求耗时。现状上传记录页与上传页“最近上传”为 3 s 刷新，单此一项就可能超过 3 s，故改为 2 s（`history.js:137`、`upload.js:198`；结果页与上传后“共 N 行”已是 2 s）。见风险 R1 |
| X 不减少、恢复后不回退（FR-013、FR-002） | 同一份上传只有一个写入者；接着处理从 `processed_rows` 开始；恢复不再清零 |
| Y 恒等于完成后的总行数，显示后不变（FR-012） | `total_rows` 只在为 NULL 时写一次；恢复不再清空；完成时不改 `total_rows` |
| 完成时 X = Y（FR-014） | 完成事务中 `processed_rows = total_rows`（现状） |
| 各处一致（FR-015） | 结果页、排队中的“正在检查”（`toDetail` 的 `queue.current`）、上传页、上传记录页都读同一列 `uploads.processed_rows/total_rows`，前端不做任何换算（`common.js progressNode`、`result.js renderProgress/renderQueued` 只格式化） |
| 自动化测试守护（FR-016） | 第 13 节 T-P1～T-P4：集成测试按“实际已检查行数”逐时采样验证上面每一条；任何一条被改坏，测试失败 |

## 7. 登录（W3，`src/auth/routes.ts`、`src/auth/phantom.ts`）

### 7.1 一次查询取两边状态

```sql
SELECT u.id, u.username, u.display_name, u.role, u.password_hash, u.must_change_password, u.status,
       u.locked_until, u.locked_until > now() AS locked,
       lf.locked_until AS lf_locked_until, lf.locked_until > now() AS lf_locked
  FROM (SELECT $1::text AS name, $2::text AS key) p
  LEFT JOIN users u ON lower(u.username) = lower(p.name)
  LEFT JOIN login_failures lf ON lf.username_hash = p.key
```

`$2 = sha256hex(username.toLowerCase())`（`username` 已按现状 `trim()`）。两种情况都是一次往返，避免“不存在”多一次查询造成可测的时间差。

### 7.2 流程

| 用户名 | 锁定中 | 处理 |
|---|---|---|
| 存在 | 是 | 423（现状，不做 scrypt） |
| 存在 | 否 | `verifyPassword(password, user.password_hash)`；错 → 现状的 `UPDATE users …`；第 5 次 → 423 并记 `auth.account_locked`（`userId`）；对 → 现状（停用 403 / 成功） |
| 不存在 | 是（`lf_locked`） | 423，`lockedUntil = lf.locked_until`（与真实账号锁定中不做 scrypt 对称） |
| 不存在 | 否 | `verifyPassword(password, DUMMY_HASH)`（结果丢弃）→ `INSERT INTO login_failures … ON CONFLICT (username_hash) DO UPDATE` 用与 `users` 完全相同的 CASE 规则（+1；达到 5 则清 0、锁 15 分钟）`RETURNING locked_until, locked_until > now() AS locked`；锁定 → 423 并记 `auth.account_locked`（不带任何字段，不记用户名）；否则 401 |

- `DUMMY_HASH`：模块加载时用 `hashPassword(crypto.randomBytes(32).toString('hex'))` 生成一次并缓存（同 `N/r/p/keylen`，所以校验耗时与真实账号相同）；`authRoutes()` 创建时就开始计算，避免第一次请求多算一次。不加任何固定延时（意图约束）。
- 两条失败路径的工作量：一次相同的查询 + 一次相同参数的 scrypt + 一次单行写（`UPDATE users` / `INSERT … ON CONFLICT`），由此满足 FR-019（AC-7 的 10% 界限）。
- 成功路径不变：同一次查询（多一个主键 LEFT JOIN，可忽略）+ scrypt + 现状两次写，不读写 `login_failures`（FR-022）。
- 锁定解除后从 0 计（与真实账号相同的 CASE 规则天然如此，A-9）；新建同名账号时 `DELETE FROM login_failures WHERE username_hash = $1`（`src/admin/routes.ts` 建号改用 `withTx`，`INSERT users` 与这条 `DELETE` 在同一事务，A-9）。
- 不建立账号、不出现在账号管理中（规格 §8）。
- 日志：不记用户名、不记散列（散列可被字典反推，同样视为用户名）。

### 7.3 为什么存散列而不存用户名

人常把口令误输进用户名框；存明文会把这类输入长期留在库中。宪章“绝不记录 secret 或客户内容”，故只存 SHA-256。按用户名计次只需要等值比较，散列足够。

### 7.4 AC-10 的证据

成功路径没有新增工作，预期无变化。实现会话在改动前后、同一 Pod、同一 dev 数据库，以同一脚本各测正确登录 20 次平均响应时间，写入实现报告（脚本放仓库外临时目录）。“改动前”的基线在测试环境中不可得，独立核验只能对比当前版本内的数值（见风险 R5）。

## 8. 搜索（W4、W5，`src/uploads/search.ts`）

- `parseSearch(raw: unknown): string | null`：取字符串 → `trimAll` → 空则 null → `[...s].length > 100` 抛 400 `q: TOO_LONG` → 返回原样（中间空白保留，FR-038）。
- SQL 只用 `strpos(lower(列), lower($n)) > 0`：`strpos` 不解释 `%`、`_`、`\`、引号，天然按字面匹配，不需要转义（AC-13、FR-040）；参数化，不拼接。`lower()` 对英文字母做大小写折叠（FR-036）。
- 上传记录：`strpos(lower(u.file_name), lower($n)) > 0`（A-10：匹配完整文件名含 `.xlsx`）。`allTotal`：`SELECT count(*) FROM uploads`。
- 问题行：

```sql
FROM row_issues ri
LEFT JOIN invoice_entries ie ON ie.upload_id = ri.upload_id AND ie.row_number = ri.row_number
WHERE ri.upload_id = $1
  [AND $type = ANY(ri.types)]
  [AND (strpos(lower(ri.cells->>'报销人'), lower($q)) > 0
        OR strpos(lower(coalesce(ie.invoice_norm, '')), lower($qInv)) > 0)]   -- $qInv = normalizeInvoice(q)，为空时省略此分支
ORDER BY ri.row_number
```

  发票号码一侧用 `invoice_entries.invoice_norm`（查重用的同一规范化结果，JS 计算），搜索词一侧用同一个 `normalizeInvoice`，两边空白定义完全一致（FR-037）。已上线的旧数据中，已完成上传的每个非空发票号码都已有 `invoice_entries` 行（现状 §7），无需回填。
- 性能：不加索引。上传记录为数千级，单次上传问题行最多数万级，顺序过滤足够；没有获批准的时延要求（规格 §12）。
- 搜索词不进日志：`http.request` 只记路由模板（现状 `app.ts:29-37`），查询串不记录；新代码不得把 `q` 传给 `log()`。

## 9. 页面（沿用现有样式与布局；文字与结构以已批准原型第 2 轮为准）

### 9.1 上传记录页（`public/history.html`、`public/js/history.js`）

- 工具栏在“上传人”之后加搜索框（原型 `history.html:20-24`）：`<label class="sr-only" for="f-q">按文件名搜索</label><input type="search" id="f-q" placeholder="按文件名搜索" maxlength="100" autocomplete="off">`，右侧清除按钮 `aria-label="清除搜索"`（有文字时显示）。可访问名称：搜索框 role `searchbox`、名称“按文件名搜索”；按钮“清除搜索”。
- 现有“清除筛选”两个按钮改名“清除搜索和筛选”（原型 `history.html:39,52`），同时清空搜索与三个筛选。
- 输入后 300 ms 无新输入（或按回车）即查询，回到第 1 页（FR-025）；`q` 记入地址（`syncUrl` 增加 `q`），载入时从地址恢复（FR-027）。只有空白时等同于不搜索（FR-038）。
- 搜索时列表上方显示 `<p class="search-info" id="search-info">`：“在全部 {allTotal} 条上传记录中，文件名包含“{q}”[且符合筛选条件]的有 {total} 条。”（原型 `history.js:109`；LF-001）。
- 无匹配：表格与翻页隐藏，`#nomatch` 显示“没有文件名包含“{q}”[且符合筛选条件]的上传记录。”（只有筛选没有搜索时保留现状文字），带“清除搜索”（有搜索时）与“清除搜索和筛选”按钮（FR-026、LF-002）。
- 还没有任何上传：以 `allTotal === 0` 判断，不显示整个列表卡片与搜索框（FR-028，现状做法）。
- 文字一律以 `textContent` 写入（不用 `innerHTML`），搜索词中的引号、尖括号原样显示。
- 有处理中时 2 秒刷新（第 6 节）；刷新带当前 `q`。
- 宽度 ≤ 720 px：搜索框占满一行（原型 `style.css:166-176` 的 `.search` 规则并入 `public/style.css`，LF-008）。

### 9.2 结果页（`public/result.html`、`public/js/result.js`）

- 问题行卡片工具栏加搜索框（原型 `result.html:90-95`）：`id="q"`、label“搜索报销人或发票号码”、`maxlength="100"`、清除按钮“清除搜索”；只在“已完成且有问题行”时出现（随 `#issues` 一起显示，FR-034）。
- 300 ms 去抖；搜索文字或问题类型变化回到第 1 页（FR-030）；请求 `/issues?type&q&page&pageSize=200`。不写入地址（FR-033）。
- 匹配说明 `#search-info`：“在这次上传的全部 {problemRows} 个问题行中[（问题类型：{类型}）]，报销人或发票号码包含“{q}”的有 {total} 行。”（原型 `result.js:127`，FR-031）。问题类型按钮上的数量仍来自 `issueCounts`，不随搜索变（FR-031）。
- 无匹配：表格与翻页隐藏，`#nomatch` 显示“这次上传的问题行中，没有报销人或发票号码包含“{q}”[且有“{类型}”问题]的行。”与“清除搜索”；清除后保留问题类型筛选（FR-032、LF-004）。只有类型筛选、没有搜索时保留现状“没有“…”问题的行。”。
- 翻页沿用现状 `renderPager`（共 {total} 行，每页 200 行）。
- **处理时出错**（`renderFailed` 的 `PROCESSING_ERROR` 分支）：加粗“这份表格处理时出错，没有产生检查结果。”换行“请重新上传；多次出现时请联系管理员。”；“重新上传”按钮现状已有（`result.js:28-30`）（FR-009、LF-005）。`UNREADABLE`、`MISSING_COLUMNS` 不变。
- **处理中取不到最新进度**（FR-008、LF-007）：`load()` 在上一次成功取到的状态为 `processing`、本次请求失败且不是 401/403/404（网络失败 `status 0` 或 ≥ 500）时：
  - 保留上一次的进度区与数字不重画；在页面顶部（原型 `result.html:31-33` 的位置）显示 `<div class="alert warn" id="outage-alert" role="status">`：加粗“暂时取不到最新进度。”+“系统正在自动重试，通常无需重新上传；若最终处理不了，会提示你重新上传。下面是最后一次取到的进度（HH:mm:ss）。”（时间为上一次成功取到的本地上海时间）；
  - 进度文字后加“ · 暂停中，系统恢复后接着检查”；
  - 2 秒后再试；成功后提示与后缀消失，照常刷新。
  - 排队中或首次加载失败时保持现状（显示错误并 5 秒后重试）。
- 刷新间隔 2 秒不变。

### 9.3 上传页（`public/js/upload.js`）

- “最近上传”有处理中时刷新间隔 3 秒 → 2 秒（第 6 节）。其余不变。

### 9.4 登录页

画面与脚本不变（LF-009）：接口对两种情况返回相同内容，页面自然显示相同提示。

## 10. 日志与运维

新增事件（字段只用现有白名单；不记录文件名、用户名、搜索词、单元格内容）：

| 事件 | 级别 | 字段 | 何时 |
|---|---|---|---|
| `upload.processing_interrupted` | warn | `uploadId`、`errorName` | 处理中遇到短暂故障，等待恢复后接着处理 |
| `upload.processing_resumed` | info | `uploadId`、`rows`（接着的起点）、`count`（第几次尝试） | 接管残留的“处理中”并接着处理 |
| `upload.processing_failed` | error | `uploadId`、`count`（3） | 3 次尝试仍未完成，标为处理时出错 |
| `db.client_error` | warn | `errorName` | 连接池中的空闲连接断开（此前未监听，会使进程崩溃） |

- 现有事件与级别不变（`worker.claim_failed`、`worker.lock_connection_lost`、`worker.exited`、`upload.processing_crashed`、`auth.account_locked` 等）。不存在的用户名触发锁定时也记 `auth.account_locked`，但不带 `userId`。
- `operations.errorLogRules` 不变：`upload.processing_failed` 为 `error` 级，已被现有 `app-error-log` 规则识别；`auth.account_locked` 现有 `login-lockouts` 规则同样识别不存在用户名的锁定。意图不做的事“不新增运维告警”。

## 11. 依赖与部署声明

### 11.1 `docs/dependencies.json`

- 依赖仍只有 `db`（PostgreSQL），形态、接入字段、探测脚本 `scripts/probe/db-probe.sh`、`secrets` 都不变（意图“不新增外部系统”）。
- 只在 `db.purpose` 末尾补一句（本计划会话已写入）：“端到端用例在测试环境以同一数据库账号连接，用 `pg_terminate_backend` 只断开 worker 正在处理该用例自己那份上传的连接（不含 web 与 worker 锁连接），并只读该上传在 `uploads` 中的 `status`、`processed_rows`、`total_rows`、`attempts`；客户提供实例时该账号须能终止同一角色的会话（PostgreSQL 默认允许）。”——这是事实说明，不是客户约束，不写成 `constraints`。
- `PROCESSING_ROW_DELAY_MS`（test）沿用；本次端到端用例依赖它为正数（建议值 3，现有说明已写），见假设 H4。

### 11.2 `docs/deployment.json`：只增加 `fullEndToEndCommands`

- 服务仍为一个 `web`，构建、端口、健康检查不变。
- `testIdentities` 仍为空：端到端用例用到的只有应用机密 `ADMIN_INITIAL_PASSWORD` 的 test 值（现状已注入）与依赖 `db` 的 test 实例变量 `AIDH_DEP_DB_*`（平台按依赖声明注入给端到端命令，`runtime/candidate.md`），不需要新的测试身份。
- `errorLogRules` 不变（第 10 节）。
- **增加 `fullEndToEndCommands`**（技术负责人退回意见：在已有系统上迭代，测试环境要用全量端到端确认现有行为没被改坏）。共 5 条，覆盖 `e2e/tests/` 下全部 13 个文件（现有 9 个 + 本次新增 4 个），每个文件只出现在一条命令里；命令内容、分组理由与用时见 13.4.1。本计划会话已写入 `docs/deployment.json`（平台按计划批准时的快照部署）。
- 平台对这 5 条、`functionalTests` 与整组冒烟**同时开始执行**（`runtime/candidate.md`），无法按时间先后错开；故障注入用例因此单独放在第 1 条命令中，并靠“只断开本用例那份上传对应的连接”与其他命令隔离（12.1），不靠其他用例重试或放宽。

## 12. 可测性约定（本次新增；现状已有的沿用）

| 项 | 约定 |
|---|---|
| 接口契约位置 | 本计划第 3 节；类型在 `src/contracts.ts`（`UploadList` 增加 `allTotal`） |
| 关键控件（角色 / 可见名称） | 上传记录页：`searchbox`“按文件名搜索”；`button`“清除搜索”“清除搜索和筛选”；匹配说明 `#search-info`（文字以“在全部”开头）；无匹配 `#nomatch`。结果页：`searchbox`“搜索报销人或发票号码”；`button`“清除搜索”；`group`“按问题类型筛选”（现状）；匹配说明 `#search-info`（以“在这次上传的全部”开头）；取不到进度提示 `role="status"`（`#outage-alert`，以“暂时取不到最新进度。”开头）；进度条 `progressbar`“处理进度”（现状）；“重新上传”链接按钮（现状） |
| 造数与清理 | 沿用现状：经公开接口（admin 建 finance 账号、上传、等待完成；用例结束停用账号）。上传无删除接口，搜索用例以“本次运行编号”前缀的文件名与只属于本次新建上传人的筛选隔离其他数据 |
| 故障注入（只在测试中使用，不加产品端点） | `e2e/helpers/db-fault.ts` 的 `interruptOwnUpload(uploadId)`：用 `AIDH_DEP_DB_*` 连库（`application_name='rbc-e2e'`），用一条语句同时判断“被测上传正在处理”并断开 worker 处理用的连接，**只影响本用例那份上传**，不影响同时运行的其他命令与冒烟。语句、隔离论证与对其他命令的影响见 12.1。应用连接名：web 进程 `rbc-web`，worker 处理用连接池 `rbc-worker`，worker 锁连接 `rbc-worker-lock`（S1、S3） |
| 直接读库（只读） | 只读测试自己创建的那份上传的 `status`、`processed_rows`、`total_rows`、`attempts`（按 id）。不改任何表 |
| 公开观察点 | `GET /api/uploads/:id` 的 `status`（`queued`/`processing`/`completed`/`failed`）、`failure.code`（`PROCESSING_ERROR` 为处理时出错）、`processedRows`、`totalRows`；`GET /api/uploads` 的 `total`、`allTotal`；`GET /api/uploads/:id/issues` 的 `total`；登录接口的状态码与返回体（第 3.3 节） |
| 测试身份 | 不新增（11.2） |
| 端到端运行 | 全量：`docs/deployment.json` 的 5 条 `fullEndToEndCommands`（13.4.1）；单个文件：`cd e2e && npm ci && npx playwright test <文件>`，需 `AIDH_SERVICE_WEB_URL`、`AIDH_SECRET_ADMIN_INITIAL_PASSWORD`、`AIDH_DEP_DB_*`；故障注入用例缺 `AIDH_DEP_DB_ADDRESS` 时直接失败并说明原因（不静默跳过） |
| “处理中取不到进度”（FR-008） | 端到端用例用 Playwright `page.route` 让该页对 `GET /api/uploads/{id}` 的请求返回 503 一段时间，再放行——只验证页面表现；不在测试环境断开 web 的数据库连接（会干扰同时运行的冒烟与其他用例）。服务端“数据库不可用时该接口返回 5xx”由集成测试经断连代理验证 |

### 12.1 故障注入与并行命令的隔离

平台让全部端到端命令（5 条全量 + `functionalTests`）与整组冒烟同时开始、共用同一个测试环境（`runtime/candidate.md`），故障注入无法与其他命令按时间错开。本计划采用“只断开本用例那次上传对应的连接”：

```sql
-- $1 = 本用例自己创建的上传 id；$2 = 余量行数（取 500）
SELECT count(pg_terminate_backend(a.pid)) AS terminated
FROM pg_stat_activity a
WHERE a.datname = current_database()
  AND a.application_name = 'rbc-worker'
  AND EXISTS (SELECT 1 FROM uploads u
              WHERE u.id = $1 AND u.status = 'processing'
                AND u.total_rows IS NOT NULL
                AND u.total_rows - u.processed_rows >= $2)
```

为什么只影响本用例那份上传：

1. **只碰 worker 处理用的连接**：web 进程的连接（`rbc-web`）不在条件内，其他命令与冒烟的页面、登录、上传、查询都不受影响；worker 锁连接改名为 `rbc-worker-lock`（S3）也不在条件内，所以 worker 线程不会因锁连接断开而退出重启（不产生现状的 `worker.lock_connection_lost`/`worker.exited`，也没有约 8 秒的重启）。
2. **此刻这些连接只在为本用例那份上传工作**：单处理者（advisory lock，现状不变）保证任何时刻至多一份 `processing`；同一条语句里先确认 `processing` 的正是本用例的上传，而 worker 处理一份上传期间不会去取下一份（5.1 主循环），所以被断开的连接属于本用例那份的处理。
3. **不会误伤刚刚接手的下一份**：判断与断开在同一条语句内完成（毫秒级）；余量条件要求那份至少还剩 500 行未检查，测试环境 `PROCESSING_ROW_DELAY_MS=3` 下至少还要 1.5 秒才可能完成并轮到下一份，远大于语句耗时。即使测试环境未设置行延时（H4），500 行的检查加写库也远长于一条语句。
4. **条件不满足就不断开**：返回 `terminated = 0` 时 helper 在同一个连接上每 25 ms 重新判断，最多 60 秒（③ 为 10 分钟）；那份上传已结束或超时则立即明确失败，并附诊断：本数据库各连接名的会话数与 worker 锁（727001）持有者的连接名（这是等待条件，不是重跑用例）。语句另带参数 `$3`（注入前至少已检查的行数），① 取页面最后显示的 X、③ 取上次注入时的行数 + 100，使“已从中断处接着检查”的判断与断开同在一条语句中（实现中的调整，见实现报告“测试环境退回的处理”）。

被断开后应用的行为与真实故障相同：正在执行的查询收到 `57P01` → 短暂故障 → `upload.processing_interrupted` → 等数据库稳定 3 秒 → 下一轮 `takeOverInterrupted` 接着处理（第 5 节）。连接池中的空闲连接被断开时只记 `warn` `db.client_error`。

对其他命令的唯一影响是排队时间：被注入期间别人的上传仍是“排队中”，从不被处理、不计尝试、状态不变；每次注入使队列多等约 4 秒（稳定窗口 3 秒 + 重读表与准备）。本次各用例的文件规模按此压小（13.3），使同时运行时任一上传的最长排队远小于现有 `waitFinished` 的 150 秒（估算见 13.4.1），现有用例不需也不得放宽等待或加重跑。

“锁连接也断开、worker 线程退出重启”这条路径（真实数据库重启时会发生）不在端到端注入，由集成测试 T-R5 在真实 PostgreSQL dev 实例上验证；两条故障路径最终都进入同一个 `takeOverInterrupted`。

## 13. 怎么证明做对

### 13.1 单元测试（`test/unit/`，vitest）

| 编号 | 文件 | 内容 | 指回 |
|---|---|---|---|
| T-U1 | `transient.test.ts` | 5.4 列出的每种错误判为短暂；`TypeError`、SQLSTATE `22P02`、`23505`、exceljs 抛出的错误判为非短暂 | FR-001、FR-006 |
| T-U2 | `search.test.ts` | `parseSearch`：首尾空白（含全角、不换行空格）去掉、中间保留；只有空白 → null；100 个汉字通过、101 个 → `TOO_LONG`；含 `%`、`_`、`\`、引号原样返回；发票搜索词 `normalizeInvoice('0448 12')` = `044812` | FR-037～FR-040 |

### 13.2 集成测试（`test/integration/`，真实 PostgreSQL dev 实例，每文件独立 schema，现状做法）

断连代理 `pg-proxy.ts`：测试进程内的 TCP 转发（`127.0.0.1:随机端口` → `AIDH_DEP_DB_ADDRESS`），`cut()` 立即销毁全部已建连接并拒绝新连接，`restore()` 恢复。被测 worker 的连接池经代理连接真实 PostgreSQL（`SSLMODE=require` 时设置 `ssl.servername` 为真实主机名以通过证书校验）。这是对真实数据库的真实断连，不是 Mock（宪章“测试与质量”）。

| 编号 | 文件 | 场景 | 断言 | 指回 |
|---|---|---|---|---|
| T-R0 | `recovery.test.ts` | **复现原缺陷**：处理中 `cut()`，使标记失败的那次写库也失败，然后 `restore()`，不重启循环 | 旧代码上：60 秒后仍 `processing` 且 `processed_rows` 不变（先确认失败）；新代码上：完成 | 需求原文第 1 条、FR-004 |
| T-R1 | 同上 | 进程内 `runWorkerLoop` 处理 3000 行（含各类问题、同表重复、与历史重复的发票）；处理到中途 `cut()` 5 秒后 `restore()` | 最终 `completed`，`attempts = 1`；`total_rows`、`problem_rows`、`issue_counts`、全部 `row_issues`（行号、cells、issues）、全部 `invoice_entries`、标注表格“检查结果”表每个单元格的值与填充，与同一文件不中断处理的基线完全相同（基线以“替换”方式上传，避免互为历史重复）；另一个连接每 100 ms 采样 `processed_rows`：不减少，恢复后第一次增长前的值 ≥ 中断前最后一次采样值 | AC-1、AC-4、FR-001、FR-002 |
| T-R2 | 同上 | 同一份连续 3 次在处理中 `cut()`/`restore()`（每次等 `processed_rows` 再次增长后再断） | 第 3 次后 `failed`、`failure.code = PROCESSING_ERROR`、`attempts = 3`；接口 `failureSummary` 为“系统处理时出错，请重新上传”；不再被处理 | AC-2、FR-003 |
| T-R3 | 同上 | 故障时有 1 份处理中、2 份排队中；`restore()` 后计时 | 处理中那份在 `restore()` 后 60 秒内 `processed_rows` 增长；之后两份排队中按上传顺序完成，状态从未变为 `failed` | AC-3、FR-004、FR-005 |
| T-R4 | 同上 | 用 `onProgress` 钩子抛出普通 `Error`（模拟文件内容引起的程序错误） | 立即 `failed`/`PROCESSING_ERROR`，`attempts = 0`，不再处理 | FR-006 |
| T-R5 | 同上 | 锁连接（`application_name = 'rbc-worker-lock'`）被 `pg_terminate_backend`（dev 实例，同一角色）断开 | 验证 `worker.ts` 的锁连接 `error` 事件确实触发（假设 H2）；用 worker 线程入口跑一次，断开后线程退出，新线程第一轮接管并接着处理，`attempts = 1` | A-8、FR-004 |
| T-R6 | 同上 | 抖动：在 2 秒内 `cut()`/`restore()` 三次，然后保持可用 | 最终 `completed`，`attempts = 1`（稳定窗口，5.5） | FR-001 |
| T-R7 | 同上 | 经代理连接的 `createApp`：`cut()` 期间 `GET /api/uploads/:id` | 10 秒内返回 5xx（不挂起），`restore()` 后恢复 200；进程未因连接池 `error` 事件崩溃 | FR-008（服务端一侧） |
| T-R8 | `uploads.test.ts`（改） | 现有恢复用例改为新语义 | 中断后仍 `processing`、`processed_rows` 不回 0、结果与不中断相同；第 3 次中断失败 | FR-002、FR-007 |
| T-R9 | `recovery.test.ts` | 端到端注入语句（12.1；SQL 文本放在无依赖的 `e2e/helpers/db-fault-sql.ts`，`db-fault.ts` 与本测试引用同一份）的隔离性：worker 正在处理上传 B 时，以上传 A（排队中）的 id 执行；B 剩余不足 500 行时以 B 的 id 执行；B 处理中以 B 的 id 执行 | 前两种 `terminated = 0`、B 与 A 不受影响；第三种只断开 `rbc-worker` 连接，锁连接与 `rbc-web` 连接的 pid 仍在、worker 线程未重启，B 接着处理完成、A 随后完成且 `attempts = 0` | 12.1；退回意见（隔离） |
| T-R10 | `recovery.test.ts` | 另一会话持有 advisory lock（测试用键 727091，不影响真实 worker 锁）时，用 `query_timeout: 1000` 的连接池调用 `acquireWorkerLock` | 2.5 秒后仍在等待（不因查询时限失败）、服务端没有等锁的会话；对方释放后 3 秒内取得锁，锁连接名为 `rbc-worker-lock` | S3；第二次测试环境退回 |
| T-M1 | `recovery.test.ts` | 迁移 002 对遗留“处理中”的处理 | 先插入 `processing` 行（`attempts` 0 和 2）再执行迁移：前者变 `queued`、`attempts=1`，后者变 `failed` | 第 4 节 |
| T-P1 | `progress.test.ts` | 3000 行、`rowDelayMs: 2`，`onRowChecked` 记录实际已检查行数及时间，另一连接每 50 ms 采样 `processed_rows/total_rows` | 每个采样：X ≤ Y；X ≤ 采样时刻的实际行数；X ≥ 采样时刻前 3 秒的实际行数（滞后 ≤ 最近 3 秒检查量，留出页面刷新的余量后数据库侧实际 ≤ 500 ms）；X 不减；Y 一出现就等于最终总行数；完成时 X = Y | FR-012～FR-014、FR-016 |
| T-P2 | 同上 | `onProgress` 返回一个在测试中控制的 Promise，使 worker 停在两个检查点之间；同时有一份排队中的上传 | 此刻 `GET /api/uploads/:id`、`GET /api/uploads`（列表项）、排队那份的 `queue.current` 三处 `processedRows/totalRows` 相等 | FR-015 |
| T-P3 | 同上 | 含空白行与标题行的文件 | `totalRows` = 非空数据行数，处理中与完成后相同 | FR-012 |
| T-P4 | 同上 | 进度写入间隔 | 相邻两次 `onProgress` 间隔 ≤ 500 ms + 一行的检查与延时（防止以后改大写入间隔而不自知） | FR-013、FR-016 |
| T-A1 | `auth.test.ts` | 不存在的用户名 vs 存在用户名 + 错口令 | 状态码相同（401）、返回体逐字节相同 | AC-6 |
| T-A2 | 同上 | 两种情况交替各 20 次（先各预热 2 次；每个真实账号 4 次后换新账号） | 平均耗时之差 ≤ 较慢一组平均值的 10% | AC-7 |
| T-A3 | 同上 | 不存在的用户名（大小写混写）连续 5 次 | 第 5 次及之后（任意口令）423，返回体除 `lockedUntil` 值外与真实账号锁定逐字段相同，`lockedUntil` 约为 15 分钟后；把 `login_failures.locked_until` 改到过去（测试自己的 schema）后再错 1 次为 401（从 0 计）；`login_failures` 中无明文用户名 | AC-8、A-4、A-9 |
| T-A4 | 同上 | 先让 `ghost1` 失败 3 次，再由管理员建 `ghost1` | 新账号用临时口令能登录；错 1 次后仍为 401（不继承 3 次） | A-9 |
| T-A5 | 同上 | 现有登录用例保持不变并通过；补：停用账号错口令仍 401/423 | AC-9、FR-021 |
| T-S1 | `search.test.ts` | 上传记录：`q` 与 `month/status/uploaderId` 组合；跨页（pageSize 2）；大小写；`q` 只有空白；101 字 400 | `total`、`items`、`allTotal` 正确 | AC-11、FR-024～FR-027 |
| T-S2 | 同上 | 问题行：报销人片段、发票号码含空白的搜索词、与 `type` 组合、跨页、无匹配、发票为空的行只能按报销人命中 | `total` 与 `items` 正确 | AC-12、FR-029～FR-037 |
| T-S3 | 同上 | 字面匹配：`%`、`_`、`\`、`'`、`"`、中间空格 | 只命中真正含这些字符的记录/行，不报错 | AC-13、FR-040 |

### 13.3 端到端用例（`e2e/tests/`，对测试环境）

| 文件 | 用例 | 指回 |
|---|---|---|
| `recovery.spec.ts`（单独一条全量命令，12.1） | 故障注入一律用 `interruptOwnUpload(本用例上传 id)`（12.1），只断开处理本用例那份上传的 worker 连接。① 基线：上传含多类问题的 3000 行文件并等完成；以“替换”方式再上传同一文件，结果页显示 300～1200 行之间时记下“已检查 X 行”，并在已检查不少于 X 行、至少还剩 500 行时注入一次（实现中由 2000 行改为 3000 行，见实现报告“测试环境退回的处理”）；每 500 ms 读页面 X：从不小于中断前的值，10 分钟内（实际预期 10 秒内）重新增长，最终“已完成”；总行数、问题行数、各类数量、全部问题行（接口逐页）、标注表格“检查结果”表与基线相同；`attempts = 1`。② 注入时本用例另有一份排队中的小文件上传：恢复后照常完成、`attempts = 0`。③ 3000 行文件，注入 3 次（每次等 `processedRows` 比上次注入时再增长至少 100 行后再注入）：变“无法处理”；结果页出现“这份表格处理时出错，没有产生检查结果。”与“重新上传”；上传记录页该行“无法处理”“系统处理时出错，请重新上传”；不再显示“处理中”。④ FR-008：2000 行文件处理中让结果页对详情接口的请求返回 503 约 5 秒（只拦截本页浏览器请求，不碰数据库）：出现“暂时取不到最新进度。”提示与“暂停中”，进度数字不变；放行后提示消失、数字继续增长。①③ 的 AC-3 等待上限为 10 分钟，因此本文件内用 `test.setTimeout(12 * 60_000)`（只用于本文件，不改全局配置与其他用例） | AC-1～AC-4、FR-008、LF-005～LF-007 |
| `progress.spec.ts` | 2000 行文件：上传页显示“共 N 行”；结果页每 500 ms 采样“已检查 X / 共 Y 行”：X ≤ Y、X 不减、Y 恒定且等于完成后的总行数、完成后已检查 = 总行数；每个采样 X ≥ 3 秒前接口返回的 `processedRows`；同时打开一份排队中的结果页，其“正在检查”的 X/Y 与同一刻接口值之差不超过一次刷新；上传记录页总行数与结果页相同 | AC-5 |
| `login-enum.spec.ts` | 页面：两种失败显示同一提示（同一 `role=alert` 位置）；接口：状态码与返回体相同；不存在的用户名第 5 次及之后显示锁定提示，与真实账号相同；各 20 次计时比较（AC-7 界限）；正确登录、真实账号锁定、停用账号行为不变；正确登录 20 次平均时间写入测试输出（AC-10 的数值，见 R5） | AC-6～AC-10、LF-009 |
| `search.spec.ts` | 上传记录页：新建上传人，上传 23 份本次运行前缀的小文件（含 `%`、`_`、空格、引号的文件名），按文件名搜第 2 页才有的那份、与上传人/状态筛选组合、匹配说明、地址含 `q` 且刷新后保留、无匹配提示与“清除搜索”“清除搜索和筛选”、搜 `%` 只命中含 `%` 的；结果页：上传 230 个问题行的文件，按报销人片段、带空格的发票号码搜索，命中原第 2 页的行、显示匹配行数、多于 200 行时翻页、与问题类型组合（按钮数量不变）、无匹配与清除、刷新后搜索清空、全部通过的上传无搜索框；390 px 宽度下两处搜索框占满一行、表格竖排为卡片 | AC-11～AC-13、LF-001～LF-004、LF-008 |
| `history.spec.ts`（改） | 按钮名“清除筛选”→“清除搜索和筛选” | LF-001 |

### 13.4 开发者命令（`.ai-delivery/features/002-v1/runtime/deployment.json`）

| 类别 | 命令 | 全量一次大致用时 |
|---|---|---|
| `developerSetupCommands` | `npm ci`；`npm ci --prefix e2e` | 约 1 分钟 |
| `staticAnalysis` | `npm run lint` | 约 40 秒 |
| `build` | `npm run build` | 约 15 秒 |
| `developerTests` | `npm test` | 约 15 秒 |
| `integrationTests` | `npm run test:integration` | 约 5 分钟（恢复用例含等待与稳定窗口，计时用例含 80 次 scrypt 登录） |
| `functionalTests` | `cd e2e && npm ci && npx playwright test tests/recovery.spec.ts tests/progress.spec.ts tests/login-enum.spec.ts tests/search.spec.ts tests/history.spec.ts` | 约 8 分钟（以测试环境 `PROCESSING_ROW_DELAY_MS=3` 估算；恢复用例约 3 分钟）；与全量命令同时执行，见 13.4.1 |

#### 13.4.1 全量端到端命令（`docs/deployment.json` 的 `fullEndToEndCommands`）

每条都在全新检出上自备依赖（`npm ci`，约 40 秒，已计入用时）；Playwright 配置不变（`workers: 1`、`retries: 0`、单用例 180 秒，现状），所以每条命令内的文件串行执行，各命令之间由平台并行。

| # | 命令 | 覆盖文件 | 全量一次大致用时 | 分组理由 |
|---|---|---|---|---|
| 1 | `cd e2e && npm ci && npx playwright test tests/recovery.spec.ts` | recovery | 约 3 分钟（AC-3 上限内最长可到 12 分钟/用例，只在缺陷时出现） | 故障注入单独一条（退回意见）；隔离方式见 12.1 |
| 2 | `cd e2e && npm ci && npx playwright test tests/progress.spec.ts tests/login-enum.spec.ts` | progress、login-enum | 约 3 分钟 | 本次新增、不注入故障；登录计时用例约 80 次 scrypt 登录 |
| 3 | `cd e2e && npm ci && npx playwright test tests/search.spec.ts tests/history.spec.ts tests/history-dup.spec.ts` | search、history、history-dup | 约 3 分钟 | 上传记录相关 |
| 4 | `cd e2e && npm ci && npx playwright test tests/auth.spec.ts tests/upload.spec.ts tests/template.spec.ts` | auth、upload、template | 约 3 分钟 | 登录权限与上传 |
| 5 | `cd e2e && npm ci && npx playwright test tests/rules.spec.ts tests/layout.spec.ts tests/annotated.spec.ts tests/limits.spec.ts` | rules、layout、annotated、limits | 约 3 分钟 | 检查规则、标注与版式 |

- 覆盖核对：5 条合计 13 个文件，等于 `e2e/tests/` 全部文件，每个只出现一次。实现会话若新增端到端文件，须同时加入其中一条（静态检查不负责此项，实现报告中列出核对结果）。
- 全量一次墙钟约 3～4 分钟（并行）；串行合计约 15 分钟。
- `functionalTests`（13.4）与全量同时执行，因此 recovery、progress、login-enum、search、history 会有两份同时运行。两份互不干扰：账号、文件名、发票号码都带各自的运行编号（现状做法）；故障注入只在“本用例自己那份上传正在处理”时生效（12.1），两份 recovery 的注入互不误伤。
- 共享队列的排队估算（单处理者，测试环境 `PROCESSING_ROW_DELAY_MS=3`）：每条命令同一时刻至多有一个用例的一批上传在排队。各命令单批最大处理时间约为：recovery ① 约 16 秒（含一次注入的约 4 秒）×2 份、search 约 8 秒 ×2 份、progress 约 6 秒 ×2 份、现有用例每批 ≤ 3 秒 ×3 条、冒烟数秒；最坏时全部同时排在前面合计约 75 秒，小于现有 `waitFinished` 的 150 秒。recovery ③ 的上传在第 3 次注入后即判失败，不会处理完 3000 行。
- 登录计时（AC-7）与其他命令同时运行：两组交替执行、先预热（T-A2 同法），并行负载对两组对称（见 R7）。

### 13.5 AC 覆盖

| AC | 单元 | 集成 | 端到端 |
|---|---|---|---|
| AC-1 | T-U1 | T-R1、T-R5、T-R6、T-R8 | recovery ① |
| AC-2 | — | T-R2、T-R4 | recovery ③ |
| AC-3 | — | T-R0、T-R3 | recovery ①② |
| AC-4 | — | T-R1 | recovery ① |
| AC-5 | — | T-P1～T-P4 | progress |
| AC-6 | — | T-A1 | login-enum |
| AC-7 | — | T-A2 | login-enum |
| AC-8 | — | T-A3、T-A4 | login-enum |
| AC-9 | — | T-A5 | login-enum |
| AC-10 | — | — | login-enum（只记数值）；实现报告前后对比（7.4） |
| AC-11 | T-U2 | T-S1 | search |
| AC-12 | T-U2 | T-S2 | search |
| AC-13 | T-U2 | T-S3 | search |

冒烟：本次没有有意改动冒烟用例 SMK-001、SMK-002 覆盖的行为（规则与标注表格不变），无需更新冒烟。

## 14. 风险（含规格问题，供批准时决定）

| 编号 | 风险 / 问题 | 证据 | 本计划的处理 | 需要技术负责人决定的 |
|---|---|---|---|---|
| R1 | **规格内部不一致**：规格 §6 的表格写“现有自动刷新节奏不变，现状 §6.2”，而 FR-013 要求任何时刻页面显示的 X 落后实际不超过最近 3 秒的检查量。上传记录页与上传页“最近上传”现状 3 秒刷新一次，仅刷新间隔就可能使显示滞后超过 3 秒，两条不能同时满足 | `public/js/history.js:137`、`public/js/upload.js:198`（3000 ms）；规格 §6、FR-013 | 以 FR-013（来自人的答案 Q4）为准，把这两处改为 2 秒（结果页与上传后“共 N 行”现状已是 2 秒）。对用户只是刷新稍快，不改变任何显示内容 | 接受此改动，或退回规格明确两者孰先 |
| R2 | 故障注入端到端用例会在测试环境产生 `error` 级日志：recovery ③ 尝试用尽时各有一次 `upload.processing_failed`（全量与 `functionalTests` 各跑一份，共 2 次）；每次注入另有 `warn` 级 `upload.processing_interrupted`、可能有 `db.client_error`（不触发规则）。因只断开处理用连接（12.1），不再产生 `worker.lock_connection_lost`、`worker.exited`。平台按 `app-error-log` 规则会据此生成问题报告 | `docs/deployment.json` `app-error-log`；12.1 注入方式 | 这正是真实数据库故障时的日志，不为测试降级日志或改告警规则（意图不做的事）。在实现报告中列出这些预期日志、条数与对应用例 | 接受这些预期的问题报告（退回意见已确认） |
| R3 | 数据库不可用期间 `/healthz` 返回 503（现状）；若平台据此重启容器，而重启时数据库仍不可用，启动会失败（现状 `server.ts` 迁移失败即退出），进入重启退避（最长 5 分钟） | 现状 §5.3；`src/server.ts:29-33` | 不改健康检查与启动语义（现状）。最坏情况为数据库恢复后 ≤ 5 分钟退避 + 秒级接管，仍在 FR-004 的 10 分钟内 | 无（知悉） |
| R4 | 测试环境中 5 条全量命令、`functionalTests` 与冒烟同时执行且共用一个处理队列，故障注入若波及别人的上传或连接，会打断其他命令 | `runtime/candidate.md`“多条命令同时执行、共用同一个执行环境与测试环境”“每条端到端命令与整组冒烟同时执行” | 故障注入单独一条命令，并按 12.1 只断开正在处理本用例那份上传的 worker 连接：web 连接与锁连接不动，worker 不重启，别人的上传不计尝试、状态不变，只多排队约 4 秒/次；用例文件规模压小，最坏排队约 75 秒 < 现有 150 秒等待（13.4.1）。不靠其他用例重试或放宽 | 无（知悉） |
| R5 | AC-10 要与“改动前”比较，测试环境只有新版本，独立核验无法取得基线 | AC-10 原文 | 实现会话在 dev 上改动前后各测 20 次写入实现报告；端到端只记录数值 | 验收时按测试缺口处理是否接受 |
| R6 | `login_failures` 不清理，大量随机用户名的尝试会让表增长 | 规格 §8“本次不新增删除或清理” | 每行约 100 字节；不加清理（规格未批准） | 无（如需清理另提需求） |
| R7 | AC-7 计时在共享环境中可能受抖动影响 | — | 两组交替执行、先预热；两条路径工作量对称（7.2） | 无 |
| R8 | 升级瞬间若有旧版本正在处理的上传，迁移 002 把它重新排队，从 0 重新处理一次（旧版本没有检查点） | 第 4 节 | 只在升级时发生一次；计一次尝试，与现状重启语义相同 | 无 |
| R9 | 因“处理时出错”而失败的上传，其检查点写下的 `row_issues`/`invoice_entries` 留在库中（对外不可见，不参与查重） | 5.3 | 不清理（规格不新增清理）；占用很小 | 无 |

## 15. 待验证假设（本 Pod 没有数据库实例，未能实验）

| 编号 | 假设 | 何时验证 | 验证失败时的后备 |
|---|---|---|---|
| H1 | 测试环境数据库账号能对本应用的会话执行 `pg_terminate_backend` 并读 `pg_stat_activity` 中同一角色会话的 `application_name`（同一角色；平台容器 `POSTGRES_USER` 本身是超级用户） | 实现：T-R5 在 dev 实例上验证同一机制；准备测试环境时由 recovery 用例验证 | 若被拒绝（客户提供实例且角色不同），AC-1～AC-4 的功能证据只剩 dev 上的集成测试；届时以 `asks` 交技术负责人决定是否为测试账号授予 `pg_signal_backend` |
| H2 | `pg` 已借出的空闲锁连接在后端被终止时触发 `error` 事件（现状 `worker.ts:14-17` 依赖于此） | T-R5 | 锁连接每 5 秒 `SELECT 1` 心跳，失败即按现状退出 |
| H3 | 端到端命令的执行环境网络可以到达测试数据库（平台向其注入 `AIDH_DEP_DB_*`） | 准备测试环境时 | 同 H1 的后备 |
| H4 | 测试环境 `PROCESSING_ROW_DELAY_MS` 为正数（建议 3，现有依赖声明已说明） | 准备测试环境时 | 用例在处理过快、来不及注入时以明确信息失败；由技术负责人在“项目设置 · 机密”中设置 |
| H5 | 5.4 中按消息识别的 `pg` 驱动错误文字与 pg ^8.23 实际一致 | T-R1～T-R7 收集实际错误，T-U1 用实际形状断言 | 按实际错误补充分类器 |
| H6 | scrypt（N=16384）耗时远大于一次单行写，使两条失败路径平均耗时差 < 10% | T-A2、login-enum | 若写入耗时差异明显（如锁等待），把两条路径的写都改为同一种 `INSERT … ON CONFLICT`（真实账号的计数仍写在 `users`，不改规则） |

## 16. 自定的技术做法与理由（不改变已确认的产品行为）

| 编号 | 决定 | 理由 |
|---|---|---|
| D1 | 恢复逻辑放在 worker 主循环，每轮先接管残留的“处理中” | 现状只在线程启动时恢复，正是卡住的原因；单处理者前提下残留必属于本循环，最简单且不依赖重启（FR-004） |
| D2 | 检查结果按检查点与 `processed_rows` 同一事务落库 | 使“已检查行数”恰为可恢复的进度，接着处理不重复不缺失（FR-001、FR-002、FR-013）；不需要新表 |
| D3 | 只在 `takeOverInterrupted` 计尝试；并要求数据库连续 3 秒可用 | 一处故障只计一次；抖动不耗尽尝试（FR-003 与 FR-001 的平衡） |
| D4 | 写进度只按时间（≤ 500 ms） | FR-013 关心滞后时间；去掉按 100 行写可减少高速时的事务数 |
| D5 | `markFailed` 写库失败时重试 | 现状吞掉此错误导致永远“处理中” |
| D6 | 不存在的用户名用假散列做一次 scrypt，失败计次存用户名散列 | 不靠固定延时拉平时间（意图约束）；不存明文（宪章） |
| D7 | 搜索用 `strpos(lower())` | 天然字面匹配，无需转义（AC-13）；参数化 |
| D8 | 发票号码搜索经 `invoice_entries.invoice_norm` | 与查重同一规范化，避免 SQL 与 JS 空白定义不一致（FR-037） |
| D9 | 列表接口加 `allTotal` | 原型的匹配说明“在全部 N 条上传记录中”与“还没有任何上传”的判断都需要它 |
| D10 | 搜索输入 300 ms 去抖；匹配文字按已批准原型突出显示（实现时改：原写“不做”，原型第 2 轮各画面均有突出显示，按原型做；只影响显示，`<mark>` 以文本节点构造）；清除按钮按原型，另加 Esc 清除 | 规格 5.7 交由编码按惯例自定；在实现报告“实现中自定的事项”列出 |
| D11 | 连接池 `connectionTimeoutMillis 10 s`、`keepAlive`、`error` 监听；worker `query_timeout 120 s` | 故障期间请求快速失败（FR-008 页面才能及时提示），进程不因空闲连接断开而崩溃，挂起查询有上限（FR-004） |
| D12 | FR-008 的端到端以拦截浏览器请求模拟 | 断开 web 的数据库连接会干扰同时运行的其他用例；服务端一侧由 T-R7 对真实数据库验证 |
| D13 | worker 锁连接设 `application_name = 'rbc-worker-lock'`，故障注入只断开 `rbc-worker` 且以“本用例上传正在处理、余量 ≥ 500 行”为同一语句的条件（12.1） | 全量端到端各命令与冒烟同时执行，无法按时间错开；这样注入只影响本用例那份上传（退回意见）。改名只影响 `pg_stat_activity` 中的标签，不改变任何产品行为；锁连接断开路径由 T-R5 覆盖 |
| D14 | 全量端到端拆成 5 条命令，故障注入单独一条 | 退回意见；每条约 3 分钟，墙钟最短；拆得更细会增加并发排队而不缩短最长一条 |

## 17. 拆分建议

不拆分。四项改动相互独立、规模中等（服务端约 8 个文件、页面 5 个文件、1 个迁移），按第 1 节顺序在一次实现中完成；若实现时间不足，可按 W1+W2+W6（P1，故障、进度与出错显示）→ W3（P1，登录）→ W4+W5（P2，搜索）的顺序分批提交，每批独立可验。
