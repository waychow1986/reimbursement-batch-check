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
