# 实现报告：处理卡住、登录和搜索（DLV-20261203-05783EF5FBC3 V1）

依据：已批准的编码计划 `plan.md`（下称“计划”）、规格 `spec.md`、意图第 2 版、原型第 2 轮。

## 进度

- 已完成：
  - W1 故障恢复（S1～S3）：`src/worker/transient.ts`、`src/worker/loop.ts`、`src/worker/process.ts` 检查点式处理与接管、`src/worker/worker.ts`、`src/db.ts` 连接池设置、迁移 `002_resume_and_login.sql`；集成测试 `recovery.test.ts`（T-R0～T-R7、T-R9、T-M1）、`uploads.test.ts` 恢复用例按 FR-002/FR-007 改为新语义（T-R8）。对应 AC-1～AC-4。
  - W2 进度（AC-5 服务端部分）：检查点 ≤ 500 ms 写入（随 W1 实现）；`public/js/history.js`、`public/js/upload.js` 处理中刷新 3 s → 2 s（计划风险 R1）；集成测试 `progress.test.ts`（T-P1～T-P4）。变异检查：把检查点写成 `done + 50` 时 T-P1 失败；把写入间隔改为 1000 ms 时 T-P4 失败（均已还原）。
  - W3 登录（AC-6～AC-10）：`src/auth/phantom.ts`（假散列、用户名散列键）、`src/auth/routes.ts`（一次查询取两边状态；不存在的用户名做同参数 scrypt 与 `login_failures` 单行写，同一锁定规则）、`src/admin/routes.ts`（建号与删除同名失败计次同一事务）；集成测试 T-A1～T-A5。
  - W4/W5 搜索接口（AC-11～AC-13 服务端部分）：`src/uploads/search.ts`（`parseSearch`、`strpos(lower())` 字面包含匹配）；`GET /api/uploads` 增加 `q` 与 `allTotal`、`GET /api/uploads/:id/issues` 增加 `q`（报销人或经 `invoice_entries.invoice_norm` 的发票号码）；`src/contracts.ts` 增加 `UploadList`。单元测试 `search.test.ts`（T-U2），集成测试 `search.test.ts`（T-S1～T-S3）。修改前 T-S1～T-S3 失败（无 `allTotal`、`q` 被忽略）。
  - W6 与页面（AC-2、AC-5、AC-11～AC-13 页面部分；LF-001～LF-009）：`public/history.html`、`public/js/history.js`（文件名搜索框、匹配说明、无匹配提示、“清除搜索”“清除搜索和筛选”、`q` 记在地址中、`allTotal = 0` 时不显示列表）；`public/result.html`、`public/js/result.js`（报销人/发票号码搜索、匹配说明、无匹配、处理时出错文字、处理中取不到进度时保留最后进度并提示）；`public/common.js`（`searchTerm`、`highlight`）；`public/style.css`（搜索框、手机宽度占满一行）。截图见 `reports/screenshots/LF-001.png`～`LF-009.png`。
  - 端到端（S8）：`e2e/helpers/db-fault-sql.ts`、`e2e/helpers/db-fault.ts`、`e2e/helpers/api.ts` 辅助；`e2e/tests/recovery.spec.ts`、`progress.spec.ts`、`login-enum.spec.ts`、`search.spec.ts`（新）；`history.spec.ts` 第 55 行按钮名改为“清除搜索和筛选”（计划 9.1 有意改动）；`e2e/package.json` 加 `pg`、`@types/pg`。
  - 开发者命令与部署声明：`runtime/deployment.json`、`docs/deployment.json`（`fullEndToEndCommands`）、`docs/dependencies.json` 由计划会话写入，本次核对未改；5 条全量命令合计覆盖 `e2e/tests/` 全部 13 个文件，每个只出现一次（脚本核对）。
  - 测试环境退回（2026-12-04，`recovery.spec.ts` 的 AC-1/AC-3/AC-4 与 AC-2 两项）：判定为端到端用例（故障注入辅助）的问题，已改用例，见下方“测试环境退回的处理”。
  - 第二次测试环境退回（2026-12-04，同两项）：新诊断显示测试数据库上的 worker 锁由一个不设连接名的会话持有，也就是另一个应用实例在处理上传；同时发现并修复了产品缺陷“等锁受查询时限约束，每 2 分钟重启并留下一个等锁会话”。另一实例需要平台处理，见下方“第二次测试环境退回的处理”。
- 正在做：无。
- 剩余：无（测试环境部署、全量端到端与冒烟由平台执行）。
- 关键决定：
  - 处理一份上传期间独占一个连接（计划 5.2 第 8 点，已在同一提交中更新 `plan.md`）：T-R9 首次运行发现，用连接池逐条借还时 `pg_terminate_backend` 多半只断开空闲连接，处理静默换连接继续，端到端注入不会中断处理。
  - 搜索匹配文字按已批准原型突出显示（计划 D10 原写“不做”，已在同一提交中更新 `plan.md`）。
  - 集成测试 T-S3 的夹具原用文件名 `a\b.xlsx`，上传接口按现状会去掉路径部分（存为 `b.xlsx`），改为断言“搜反斜杠在文件名中不匹配任何记录”，并在 T-S2 用报销人 `A\B` 验证反斜杠的字面匹配（夹具更正，不是放宽）。
  - `progressEveryRows` 保留为仅测试用的可选项（缺省不按行写，只按 ≤ 500 ms 写），现有 5000 行用例继续使用。
  - 现有集成测试 `health.test.ts`“creates all tables”断言精确表清单，按计划第 4 节的数据模型加入 `login_failures`（批准的数据模型变化，不是放宽）。
  - 集成测试 T-R5 用真实 worker 线程入口与数据库级 advisory lock：同一数据库上有别的应用实例（例如本地起的服务）持锁时无法运行，用例开头加了前置检查，给出明确失败原因。本会话第一次全量集成运行时本地服务仍在运行，T-R5 因此失败；停掉本地服务后通过。
- 下一步：无；由平台准备测试环境。

## 复现与修复记录

- T-R0（需求原文第 1 条症状）：修改前在旧主循环上运行——断开 3 秒（使“标为失败”的写库也失败）后恢复，60 秒后仍为 `status=processing processed=500`，用例失败（64.8 s）。修改后同一用例通过（约 12～16 s 内完成）。根因：`processUpload` 吞掉了标记失败的写库错误（旧 `process.ts:129`），而残留“处理中”只在线程启动时重新排队。

- 登录（需求原文第 3 条症状）：修改前 T-A2 失败——“存在的用户名 + 错口令”平均 40.3 ms，不存在的用户名 1.8 ms；T-A3（不存在的用户名第 5 次仍 401）、T-A4 失败；T-A1 修改前已通过（返回体本就相同）。修改后 T-A1～T-A5 通过，T-A2 连续再跑 3 次均通过。

## 测试环境退回的处理（2026-12-04）

**现象**：准备测试环境时 `fullEndToEndCommands[0]` 与 `functionalTests[0]` 中 `recovery.spec.ts` 的 AC-1/AC-3/AC-4、AC-2 两项失败，均为 `interruptOwnUpload` 在 60 秒内没有断开任何连接，那份上传随后正常“已完成”（AC-1：2000/2000；AC-2：3000/3000）。其余 10 项通过。

**判断：用例的问题，不是产品的问题。** 产品在测试环境中照常处理完这两份上传，结果页、进度、搜索与登录用例均通过；失败点在故障注入辅助没能找到并断开“处理这份上传的 worker 连接”，被测的恢复行为根本没有被触发。本会话在本机复现了两种能得到同一报错的情形：

1. **处理比用例假设的快**（本机行延时设为 0）：3000 行 557 ms 处理完，旧辅助“先读状态、再新建连接判断并断开”的间隔里那份已经处理完，得到与测试环境逐字相同的报错（AC-2）。不过测试环境 `progress.spec.ts` 用时 7.8 s，与本机行延时 3 时的 7.8 s 相同，说明测试环境行延时大约是 3，这一情形不太可能是测试环境的主因，但旧辅助对处理速度确实过于敏感。
2. **处理这份上传的连接不叫 `rbc-worker`**：本机同时运行一个本次改动前版本的服务实例（它的 worker 连接没有设连接名）并让它先拿到 worker 锁，上传由它处理，旧辅助得到与测试环境同样的“超时 + 已完成”。测试环境 AC-2 在约 9 秒的可注入窗口里每 200 ms 判断一次仍一次都没断开，更符合这一类（处理用连接在 `pg_stat_activity` 中不叫 `rbc-worker`：例如同一测试数据库上还有别的应用实例持有 worker 锁，或连接经过不保留连接名的中间层）。会话中读不到测试环境，无法确认是哪一种。

**修改（只改端到端辅助与 recovery 用例，产品代码未改）**：

- `e2e/helpers/db-fault-sql.ts`：注入语句增加参数 `$3`“注入前至少已检查的行数”，并返回同一快照下的状态与 `injectable`（上传是否处于可注入状态）。判断与断开仍在同一条语句中，原有的隔离条件（只断 `rbc-worker`、余量 ≥ 500 行）不变。新增两条只读诊断语句（各连接名的会话数、worker 锁持有者的连接名）。
- `e2e/helpers/db-fault.ts`：`interruptOwnUpload(id, { minProcessed, timeoutMs })` 在同一个连接上每 25 ms 执行一次注入语句，取消“读状态 → 新建连接 → 判断”之间的往返间隔。那份上传已结束时立即失败，不再空等 60 秒。失败信息附诊断：要求的条件、“可注入但没有找到 `rbc-worker` 会话”的次数、各连接名的会话数、worker 锁持有者。上面第 2 种情形在本机的报错示例：`injectable polls without a matching rbc-worker session=288; sessions in this database by application_name: (empty)=2, rbc-worker-lock=1; worker lock holder: (empty)`。
- `e2e/tests/recovery.spec.ts`：① 文件由 2000 行改为 3000 行（基线与中断两份相同）：结果页 2 秒刷新一次，页面显示 ≤ 1200 行时实际进度可能已超过 1500 行（2000 行时余量不足）。注入以页面最后显示的 X 作为 `minProcessed`。③ 不再单独轮询状态，每次注入以“上次注入时的行数 + 100”作为 `minProcessed`。断言没有放宽：AC-1～AC-4 的全部断言不变，其中 AC-4 的“不小于中断前页面最后显示的数值”现在由注入条件保证注入点不早于该值。
- `test/integration/recovery.test.ts`（T-R9）：按新语句补第三个参数 `0`，断言不变。
- `plan.md` 12.1 第 4 点与 13.3 ① 按上述调整同步更新（非实质偏离：证明方式仍是同一种故障注入）。

**若测试环境仍失败**：失败信息里会直接给出原因。“可注入但没有找到 `rbc-worker` 会话”大于 0 且 worker 锁持有者不是 `rbc-worker-lock`，说明测试数据库上另有应用实例在处理上传，需要平台或技术负责人排查测试环境（例如旧版本实例仍连在同一数据库上），这不是本次代码能解决的问题。

## 第二次测试环境退回的处理（2026-12-04）

**现象**：重跑后 `recovery.spec.ts` 的 AC-1/AC-3/AC-4、AC-2 仍失败，上次加的诊断给出：`injectable polls without a matching rbc-worker session=216/285; sessions in this database by application_name: (empty)=3, rbc-web=1, rbc-worker-lock=22; worker lock holder: (empty)`。

**分析**：
1. 测试数据库的 worker 锁（727001）由一个**不设连接名**的会话持有。本次版本的锁连接在等锁之前就改名为 `rbc-worker-lock`，处理用连接叫 `rbc-worker`，web 叫 `rbc-web`，所以持锁的不是本次部署的服务。迭代 1 的代码不设连接名，worker 连接池 `max: 3`（与 `(empty)=3` 吻合），锁也是 727001。最可能的情况是：同一个测试数据库上还连着一个改动前版本的实例（例如依赖实例被沿用或复用、旧的测试环境还在运行），所有上传都由它处理。上传照常“已完成”、全程没有 `rbc-worker` 会话，都与此一致。**这是测试环境的问题，不是用例的错，代码也解决不了**：故障注入必须断开处理那份上传的本应用连接，而本应用根本没在处理。会话中读不到测试环境，无法进一步确认，已作为需要决定的事项提出。
2. `rbc-worker-lock=22` 说明本次产品代码有一个**真实缺陷**（已修复）：锁连接从处理用连接池借出，这个连接池设了 `query_timeout: 120000`，所以 `pg_advisory_lock` 被别人占着时，等到 2 分钟就在客户端报错。随后线程写 `worker.failed`（error）退出，5 秒后重启，再写 `worker.exited`（error）。而服务端那次等锁并不会因客户端断开而结束，每重启一次就留下一个等锁的会话（22 个约等于 46 分钟）。长期下去会耗尽数据库连接，并且每 2 分钟按 `app-error-log` 生成问题报告。根因是本次（S3）给 worker 连接池加了 `query_timeout`，等锁也受它约束。

**复现与修复**（先写测试 T-R10，`test/integration/recovery.test.ts`）：
- 先把取锁逻辑原样抽到 `src/worker/lock.ts` 的 `acquireWorkerLock`（行为不变），测试用另一个锁键 727091，与真实 worker 锁互不影响：另一会话持锁，被测连接池设 `query_timeout: 1000`。
- 修改前：T-R10 失败，`expected 'rejected' to be 'pending'`（等锁 1 秒后报错）。把两条断言调换顺序再跑一次：`expected 1 to be +0`（服务端留下 1 个等锁的会话），已还原。
- 修改：锁连接上每 2 秒执行一次 `pg_try_advisory_lock`，取到为止，不在服务端阻塞等锁。连接名、锁连接断开即退出、单处理者都不变。修改后 T-R10 通过（2.7 s）。
- 本机复现测试环境（一个不设连接名的会话持有 727001，服务照常启动）：将近 3 分钟内没有 `worker.failed`、`worker.exited`，等锁会话为 0，锁连接只有 1 个。对方释放后 2 秒内 `worker.started`。

**用例调整**（不放宽断言）：`e2e/helpers/db-fault.ts` 新增 `expectOwnWorkerHoldsLock()`，`recovery.spec.ts` 中两个故障注入用例开头调用：最多等 30 秒，确认 worker 锁由 `rbc-worker-lock` 持有。若由别的连接持有，立即失败并写明“同一测试数据库上另有应用实例在处理上传”，不再等那份上传处理完才报错。本机复现上面的环境时，AC-2 在 30 秒时给出这条信息。FR-008 用例不需要注入，不加这个前置检查。

**预期**：测试数据库上那个旧实例不去掉，这两项在测试环境中仍会失败（失败信息会直接指出原因），需要平台或技术负责人处理（见结果信封的 asks）。

### 运行结果（第二次退回后的修改）

| 命令 | 结果 | 用时 |
|---|---|---|
| `npm run lint` | 通过 | 约 5 s |
| `npm run build` | 通过 | 约 1 s |
| `npm test` | 100/100 通过 | 约 2 s |
| `npm run test:integration`（dev PostgreSQL，含新增 T-R10） | 76/76 通过 | 136 s |
| `npx playwright test tests/recovery.spec.ts`（本机 `localhost:8080`，行延时 3） | 3/3 通过 | 67 s |
| 同上只跑 AC-2，另有不设连接名的会话持有 worker 锁 | 按预期失败，前置条件信息见上 | 32 s |

未运行：`functionalTests` 中其余文件与既有端到端用例、冒烟集（本次未改动，由平台执行）；未在测试环境验证。

## AC-10 正确登录前后对比（计划 7.4）

同一 Pod、同一 dev 数据库、同一脚本（仓库外 `/tmp/ac10/bench.js`：临时 schema，预热 3 次后正确登录 20 次取平均），改动前的构建产物另存一份，与改动后交替各跑 3 轮：

| 轮次 | 改动前平均（ms） | 改动后平均（ms） |
|---|---|---|
| 1 | 42.90 | 43.07 |
| 2 | 43.61 | 44.57 |
| 3 | 44.18 | 43.51 |
| 合计平均 | 43.56 | 43.72（+0.4%） |

结论：改动后不慢于改动前 10%（AC-10）。测试环境只有新版本，独立核验无法取得改动前基线（计划风险 R5）。

## 计划假设的验证（dev 实例）

- H1：同一角色可 `pg_terminate_backend` 本应用会话并读 `application_name`——T-R5、T-R9 通过。
- H2：借出的空闲锁连接被终止时触发 `error` 事件——T-R5 通过（线程以退出码 1 退出，新线程接管，`attempts = 1`）。
- H5：`pg` 驱动的连接类错误被分类器识别——T-R0～T-R7 均按短暂故障处理（未出现误判为非短暂而直接失败）。

## 本会话运行的测试

见文末“运行结果”（最后一次全量运行后填写）。既有端到端用例（auth、upload、template、rules、layout、annotated、limits、history-dup）按规则未在会话中运行，由平台在准备测试环境时执行全量端到端命令与冒烟集。

## 测试环境中预期出现的日志（计划风险 R2）

- `recovery.spec.ts`“AC-2”每运行一次：`upload.processing_failed`（error）1 条——按现有 `app-error-log` 规则会生成问题报告；`functionalTests` 与全量命令各运行一次，共 2 条。另有 `worker.claim_failed`（error）可能在注入后的一次取队列时出现（注入只断开处理用连接，通常不会）。
- 每次注入（recovery 用例共 4 次 × 2 份）：`upload.processing_interrupted`（warn）、`upload.processing_resumed`（info）各 1 条，可能有 `db.client_error`（warn）。不会出现 `worker.lock_connection_lost`、`worker.exited`（锁连接不受注入影响，T-R9 验证）。
- `login-enum.spec.ts` 每运行一次产生 3 条 `auth.account_locked`（warn；其中 1 条为不存在的用户名，不带 `userId`），2 份共 6 条，低于 `login-lockouts` 规则 15 分钟 10 条的阈值；与同时运行的 `auth.spec.ts` 合计可能接近阈值。

## 实现中自定的事项

- 搜索框交互（按这类产品的惯例）：停止输入 300 ms 后自动查询，按回车立即查询，按 Esc 清除搜索；有文字时框内显示“×”清除按钮。
- 匹配文字突出显示（按已批准原型）：上传记录页文件名、结果页报销人与发票号码中第一处匹配的文字以黄色底标出；发票号码按忽略空白的方式标出，与搜索规则一致。
- 搜索无匹配时，匹配说明行照常显示“……的有 0 行/条。”，下方显示无匹配提示（与原型相同）。
- 结果页“暂时取不到最新进度”只在上一次取到的状态为“处理中”且本次请求为网络失败或 5xx 时出现；提示期间不显示“预计还需……”（暂停中无法估算），恢复后照常显示。时间按上海时间 HH:mm:ss 显示。
- 上传记录页、结果页输入较快时，只采用最后一次请求的结果（避免旧结果覆盖新结果）。
- 后台处理线程启动（含重启）后先等数据库连续 3 秒可用，再接管上次留下的“处理中”，因此服务启动后约 2 秒才开始处理排队中的上传（与计划 5.3、5.5 一致的实现方式）。
- 处理一份上传期间独占一个数据库连接（见“关键决定”）；不改变任何结果与显示。
- 不得不偏离原型之处：无（原型中的黄色“已定”标记与说明条为原型专用，不属于产品界面）。

## 运行结果（本会话最后一次全量运行，2026-12-04）

| 命令 | 结果 | 用时 |
|---|---|---|
| `npm run lint`（eslint + 两处 tsc） | 通过 | 约 5 s |
| `npm run build` | 通过 | 约 1 s |
| `npm test`（单元，10 个文件） | 100/100 通过 | 约 2 s |
| `npm run test:integration`（真实 PostgreSQL dev 实例，7 个文件） | 75/75 通过 | 134 s |
| `functionalTests`：`cd e2e && npm ci && npx playwright test tests/recovery.spec.ts tests/progress.spec.ts tests/login-enum.spec.ts tests/search.spec.ts tests/history.spec.ts`（对本机 `http://localhost:8080`，dev 数据库，`PROCESSING_ROW_DELAY_MS=3`） | 12/12 通过 | 89 s（含 npm ci） |

- 本机端到端输出：AC-7 两组平均 41.3 ms / 41.6 ms；AC-10 正确登录 20 次平均 43.5 ms。
- 未运行：既有端到端用例（auth、upload、template、rules、layout、annotated、limits、history-dup）与冒烟集，按规则由平台在测试环境执行；未在测试环境验证（H3、H4 需在准备测试环境时确认）。

## 运行结果（测试环境退回后的修改，2026-12-04）

| 命令 | 结果 | 用时 |
|---|---|---|
| `npm run lint` | 通过 | 约 5 s |
| `npm run build` | 通过 | 约 1 s |
| `npm test` | 100/100 通过 | 约 2 s |
| `npm run test:integration`（dev PostgreSQL） | 75/75 通过 | 133 s |
| `functionalTests` 命令全文（本机 `localhost:8080`，行延时 3） | 12/12 通过 | 96 s（含 npm ci） |
| `recovery.spec.ts` 两份同时运行（模拟全量命令与 functionalTests 并行，行延时 3） | 各 3/3 通过 | 1.5 min / 1.9 min |
| 修改前辅助、行延时 0（复现情形 1） | AC-1、AC-2 失败（AC-2 报错与测试环境相同） | — |
| 修改后辅助、另有一个改动前版本的实例持有 worker 锁（复现情形 2） | AC-2 按预期失败，诊断显示锁持有者为 `(empty)`，未找到 `rbc-worker` 会话 | 10.6 s |

未运行：既有端到端用例与冒烟集（由平台执行）；未在测试环境验证。

### 实现中自定的事项（测试环境退回后的修改）

无（只改端到端辅助与用例，不涉及产品行为）。

### 实现中自定的事项（第二次退回后的修改）

- worker 锁被别的实例持有时，每 2 秒再试一次（多副本时接替处理最多晚约 2 秒；原来是对方释放后立即接替）。不影响结果与显示。

## 第三次测试环境退回的处理（2026-12-04）

- 退回原因：recovery.spec.ts 的 AC-1/AC-3/AC-4、AC-2 仍失败，诊断与上次相同（worker 锁由不设连接名的旧实例持有，没有 `rbc-worker` 会话）。
- 判断：是测试环境的问题，不是产品或用例的问题。维护者已决定并处理：第 8 步期间暂停了共用 test 库的旧版本报销运行环境，要求不改代码和用例，重新准备测试环境。
- 本次处理：不改代码、不改用例，只在这里补记录。复核：`npm run lint` 通过，`npm run build` 通过，`npm test` 100/100 通过（约 1.4 s）。代码与上次相同，所以没有重跑集成测试和端到端测试；上次结果为 76/76，本机 recovery.spec.ts 3/3。

### 实现中自定的事项（第三次退回后的处理）

无。
