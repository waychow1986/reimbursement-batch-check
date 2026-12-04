# 独立测试报告：处理卡住、登录和搜索（DLV-20261203-05783EF5FBC3 V1，第 1 轮核验）

- 测试环境：`AIDH_SERVICE_WEB_URL`（https://cand-05783ef5fbc3.eastus2.cloudapp.azure.com），候选提交 `5487c50b`；测试库 `AIDH_DEP_DB_*`（只用于可测性约定 12 节的故障注入与只读观察）。
- 核验范围：`verificationScope = full`，`recheck.round = 1`，全部条目。
- 方法：Playwright 驱动 Chromium（脚本在仓库外 `/tmp/vt`，用完即弃），桌面 1440 与手机 390 各截图；数据经公开接口准备（admin 建 finance 账号、上传合成的 Excel）。每条用独立账号与以本轮运行编号为前缀的文件名隔离。
- 开始时环境核对：测试库 worker 锁（727001）由本次部署的 `rbc-worker-lock` 持有，库中只有 `rbc-web`/`rbc-worker`/`rbc-worker-lock` 三个应用连接（此前退回所述的旧实例已不在）。证据 `evidence/env/diag.txt`。

## 要判定的条目

| 编号 | 考什么 | 风险 | 结论 |
|---|---|---|---|
| AC-1 | 短暂故障后接着处理完，结果与不中断相同 | 高 | 达标 |
| AC-2 | 3 次尝试仍不成功显示“处理时出错” | 高 | 达标 |
| AC-3 | 恢复后 10 分钟内不再停滞；排队中的照常处理 | 高 | 达标 |
| AC-4 | 恢复后进度不回退 | 高 | 达标 |
| AC-5 | 进度数字准确、各处一致 | 高 | 达标（依赖假设） |
| AC-6 | 登录提示无区别 | 高 | 达标 |
| AC-7 | 登录快慢无区别 | 高 | 达标（依赖假设） |
| AC-8 | 锁定提示无区别 | 高 | 达标 |
| AC-9 | 原有登录行为不变 | 高 | 达标 |
| AC-10 | 正确登录不变慢 | 中 | 无法验证（test-gap） |
| AC-11 | 上传记录按文件名搜索 | 中 | 达标 |
| AC-12 | 结果页按报销人或发票号码搜索 | 中 | 达标 |
| AC-13 | 搜索按字面匹配 | 中 | 达标 |
| LF-001～LF-009 | 规格第 15 节观感检查点 | 中 | 全部达标 |

## 逐条结论

### AC-1 短暂故障后接着处理完 —— 达标（met）

- 预期：处理中断开 worker 的数据库连接后，无需重新上传即变为“已完成”；总行数、问题行数、各类问题行数、全部问题行内容、标注表格与同一文件不中断处理的结果完全相同（意图 AC-1；规格 FR-001）。
- 做法：建 finance 账号与一个上限 500 的类别；先上传一份含 3 个发票号码的“历史”表；再上传 4000 行合成表格（含表内重复、与历史重复、超限、无上限类别、日期不在本月、日期无法识别、必填缺失、金额无法识别）作为基线并等完成；再以“替换基线”方式上传同一文件（使两份查重范围相同，与计划 T-R1 的做法一致），在结果页显示已检查 540 行时按可测性约定 12.1 的语句断开 `rbc-worker` 连接。
- 结果：注入后状态仍为“处理中”，约 2.1 秒后从 540 行接着增长，最终“已完成”，`attempts=1`。基线与中断那份：`totalRows=4000`、`problemRows=1053`、各类问题数相同；1053 个问题行（行号、单元格、问题明细）逐项相同；标注表格“检查结果”表 29,061 个单元格的值与填充逐个相同。边界补测：同一做法中断 2 次（5000 行），第 3 次尝试完成，`attempts=2`，1313 个问题行与 36,321 个标注单元格同样全部相同。
- 证据：`evidence/recovery/ac1-log.json`（ids、注入时刻、比对结果、页面与库采样）、`evidence/recovery/ac1-after-inject1.png`、`evidence/recovery/ac1-resumed1.png`、`evidence/recovery/ac1-completed.png`、`evidence/recovery/ac2b-log.json`（2 次中断边界）。

### AC-2 实在处理不了时明确出错 —— 达标（met）

- 预期：同一份连续 3 次中断（含第一次尝试）→ 状态“无法处理”；结果页显示“这份表格处理时出错，没有产生检查结果。”与“请重新上传；多次出现时请联系管理员。”及“重新上传”入口；上传记录页该行“无法处理 · 系统处理时出错，请重新上传”；不再显示“处理中”、不再自动处理；作为替换时被替换的那份不被替换（FR-003、FR-009、FR-010）。边界：2 次中断时仍能完成（见 AC-1 补测）。
- 结果：7000 行表格以“替换”方式上传，每次等已检查行数重新增长后再断开，共 3 次；第 3 次后约 2 秒变为 `failed`、`failure.code=PROCESSING_ERROR`、`failureSummary=系统处理时出错，请重新上传`，`attempts=3`；15 秒后仍为 failed、已检查行数不变（不再处理）。结果页（1440/390）状态标签“无法处理”、加粗“这份表格处理时出错，没有产生检查结果。”、下一行“请重新上传；多次出现时请联系管理员。”、“重新上传”按钮指向上传页 `/`；上传记录页该行“无法处理”下方“系统处理时出错，请重新上传”。被选中替换的上传仍为“已完成”、未被替换，页面写明“这次无法处理，替换没有生效”。
- 证据：`evidence/recovery/ac2-log.json`、`evidence/recovery/ac2-result-failed-1440.png`、`evidence/recovery/ac2-result-failed-390.png`、`evidence/recovery/ac2-history-1440.png`、`evidence/recovery/ac2-history-390.png`、`evidence/recovery/ac2-after-inject1.png`、`evidence/recovery/ac2-after-inject2.png`。

### AC-3 不再一直挂在“处理中”，排队中的照常处理 —— 达标（met）

- 预期：恢复后 10 分钟内，故障时处理中的那份已检查行数重新增长 / 已完成 / 处理时出错；故障期间排队中的上传恢复后按上传先后处理，不变为失败（FR-004、FR-005）；不依赖重启。
- 结果：(a) 按可测性约定断开处理连接：AC-1 中 2.1 s、AC-2b 中 2.4 s / 2.8 s 后重新增长；注入时排队中的 2 份在中断那份完成后依次完成（`started_at` 先后与上传先后一致，`attempts=0`）。(b) 加测更接近真实数据库故障的情形：处理中同时断开应用全部连接（`rbc-web`、`rbc-worker`、`rbc-worker-lock`，即原缺陷中“标记失败的写库也失败”的情形），8.8 秒后从 540 行接着增长（中断前 360～540，未回 0），25 秒内完成，`attempts=1`；故障时排队的 3 份按上传顺序完成、`attempts=0`；服务 `/healthz` 200，未人工重启。
- 证据：`evidence/recovery/ac1-log.json`（`final` 含排队两份的开始/结束时间）、`evidence/recovery/ac2b-log.json`、`evidence/recovery/ac3-all-connections-log.json`。

### AC-4 恢复后进度不回退 —— 达标（met）

- 预期：恢复后结果页“已检查 X 行”不回到 0，且不小于中断前页面最后显示的值（FR-002）。
- 结果：结果页每 200 ms 读一次显示文字。AC-1：中断前页面最后显示 540，暂停期间保持 540（状态“处理中”），恢复后依次 900、1620…，70 个采样无一次减少。AC-2b（2 次中断）：109 个采样无减少，两次中断前最后显示 360 / 720，恢复后均更大。AC-2 中两次中断后页面同样保持“处理中”与中断时数值。
- 证据：`evidence/recovery/ac1-log.json`（`pageSamples`、`pageDecreases=[]`）、`evidence/recovery/ac2b-log.json`、`evidence/recovery/ac1-after-inject1.png`（中断后仍 540 / 4,000、处理中）、`evidence/recovery/ac1-resumed1.png`（900 / 4,000）。

### AC-6 登录提示无区别 —— 达标（met）

- 预期：不存在的用户名、存在用户名＋错密码：页面同一提示“用户名或密码不正确”，接口同一状态码与返回体（FR-018）。
- 结果：接口两者均 401，返回体逐字节相同 `{"error":{"code":"INVALID_CREDENTIALS","message":"用户名或密码不正确"}}`；计时测试 120 次失败请求的返回只有这一种。登录页（1440/390）两种情况都在同一位置显示“用户名或密码不正确。”。
- 证据：`evidence/login/login-api.json`、`evidence/login/ac6-nonexistent-d.png`、`evidence/login/ac6-wrongpw-d.png`、`evidence/login/ac6-nonexistent-m.png`、`evidence/login/ac6-wrongpw-m.png`、`evidence/login/login-ui-notes.json`。

### AC-7 登录快慢无区别 —— 达标（met，依赖假设）

- 预期：两种情况各 20 次，平均响应时间差 ≤ 较慢一组平均的 10%（意图假设 1）。每个用户名 4 次后换新，保证每次都是 401。
- 结果（从测试 Pod 经公网 HTTPS 计时，交替请求，先各预热 1 次）：第 1 轮 46.31 / 46.95 ms（差 0.64，界限 4.70）；第 2 轮 46.35 / 45.50（差 0.85，界限 4.63）；第 3 轮 45.89 / 45.71（差 0.18，界限 4.59）。三轮均达标。
- 假设：10% 界限取自意图假设 1 / 规格 A-1。
- 证据：`evidence/login/timing-*.json`（3 份，含每次请求的状态、耗时、返回体）。

### AC-5 进度数字准确 —— 达标（met，依赖假设）

- 预期（预先推算）：上传 8000 个数据行＋40 个整行空白行的表格，Y 应为 8000（不含标题与空白行）且一出现就不再变；处理中各处 X ≤ Y、X ≤ 实际已检查行数、X ≥ 3 秒前的实际已检查行数、X 不减；完成时 X = Y = 8000；排队那份结果页的“正在检查”、上传页“共 N 行”与“最近上传”进度、上传记录页总行数与进度与结果页一致（FR-011～FR-015）。
- 做法：在上传页亲手选文件、选核对月份、点“开始核对”；再上传 1 份让它排队；同时开着 4 个页面（大表结果页、排队那份结果页、上传页、按本账号筛选的上传记录页），每 250 ms 读一次 4 个页面的显示文字，并以只读方式读该上传的 `processed_rows`（可测性约定允许的只读观察点）作为“实际已检查行数”的对照；处理到 3000 行左右同一时刻调 3 个接口比对。
- 结果：约 110 次采样，4 个页面显示的 Y 始终为 8000（上传页提示“共 8,000 行”），零违例：X 从未大于 Y、从未大于同一时刻库中的已检查行数、从未小于 3 秒前库中的值、从未减少；最后一次处理中采样 4 处都显示 8,000 / 8,000，完成后 `processedRows=totalRows=8000`，结果页总行数 8,000。同一时刻 `GET /api/uploads/:id`、列表项、排队那份的 `queue.current` 都是 3060 / 8000。截图中排队页“2,700 / 8,000 行”、上传页“2,700 / 8,000 行”、上传记录页“8,000”“2,880 / 8,000 行”分别对应各自刷新时刻。
- 假设：“实际已检查的行数”在公开入口不可直接观察，以库中 `processed_rows`（计划 3.4：已检查且结果已落库的行数）作为对照；“页面 X 不大于后台内存中真正检查完的行数”这一侧只能由开发者测试 T-P1 证明。
- 证据：`evidence/progress/ac5-log.json`（全部采样）、`evidence/progress/ac5-analysis.json`（违例为空）、`evidence/progress/result-processing.png`、`evidence/progress/queued-page.png`、`evidence/progress/upload-page.png`、`evidence/progress/history-page.png`、`evidence/progress/result-completed.png`、`evidence/progress/history-completed.png`、`evidence/progress/upload-page-completed.png`。

### AC-9 原有登录行为不变 —— 达标（met）

- 预期：正确用户名与密码能登录；真实账号连续 5 次密码错误锁定 15 分钟（锁定期间正确密码也提示锁定）；停用账号只在密码正确时提示“该账号已停用”；空密码仍提示“请输入用户名和密码”（FR-021、FR-023）。
- 结果：正确登录 200 并进入“上传核对”页；真实账号第 1～4 次错误 401、第 5 次 423 锁定，锁定期间用正确密码仍 423，`lockedUntil` 为第 5 次失败后 15 分钟；停用账号正确密码 403“该账号已停用，请联系管理员”，错误密码 401“用户名或密码不正确”；空密码 400“请输入用户名和密码”。锁定 15 分钟后自动解除见 AC-8 一节的解锁复查。
- 证据：`evidence/login/login-api.json`、`evidence/login/ac9-ui.json`、`evidence/login/ac9-correct-login.png`、`evidence/login/ac9-disabled-correct-pw.png`、`evidence/login/ac9-disabled-wrong-pw.png`、`evidence/login/ac8-real-locked-d.png`、`evidence/login/unlock-after-15min.json`。

### AC-10 正确登录不变慢 —— 无法验证（unverifiable，test-gap）

- 预期：正确登录 20 次的平均响应时间不比“改动前同一环境下”同样 20 次慢 10% 以上（FR-022；界限为意图假设 1）。
- 看到的：测试环境只部署了本次版本，没有改动前的版本可在同一环境对照（计划 7.4、风险 R5 已说明）。本版本在测试环境中正确登录 20 次平均 49.2 / 47.6 / 47.4 ms（三轮），与两种失败路径（同样一次 scrypt）的 45～47 ms 处于同一量级，没有看到额外的等待。
- 依据：前后对比只能由实现会话在 dev 环境以同一脚本对改动前后构建各测得（实现报告“AC-10 正确登录前后对比”：43.56 → 43.72 ms，+0.4%），公开入口无法取得改动前基线，交人确认。
- 证据：`evidence/login/timing-vt14272.json`、`evidence/login/timing-vt24277.json`、`evidence/login/timing-vt34282.json`（`summary.avgCorrect`）。

### AC-11 上传记录按文件名搜索 —— 达标（met）

- 预期（数据：新建上传人 srch 上传 22 份“{前缀}-销售部-NN”（单号 2026-11、双号 2026-10）、1 份无法读取的“{前缀}-销售部-坏文件”、7 份特殊文件名；另一上传人 srch2 上传 1 份“{前缀}-销售部-他人”）：搜“{前缀}-销售部”在全部 552 条中匹配 24 条，第 1 页 20 条、第 2 页 4 条；加上传人 srch → 23；再加状态“无法处理” → 1；改为月份 2026-10 → 11；地址含 q 并刷新保留；大小写不敏感；只有空白等于不搜；首尾空白忽略；无匹配显示提示与“清除搜索”，清除后恢复（FR-024～FR-028、FR-036、FR-038、FR-039）。
- 结果：全部与预期一致。匹配说明“在全部 552 条上传记录中，文件名包含“vs4787-销售部”的有 24 条。”，翻页“共 24 条，每页 20 条”，第 2 页 4 条；加筛选后说明带“且符合筛选条件”，23 / 1 / 11 条；刷新后地址 `?q=…&month=2026-10&uploader=…` 保留，结果仍 11 条；“sales-REPORT”命中“SALES-Report”；“   ”时不显示匹配说明、回到 32 条；“  vs4787-a_b  ”命中 1 条且说明中为去掉首尾空白后的文字；无匹配时表格与翻页隐藏，显示“没有文件名包含“…”且符合筛选条件的上传记录。”及“清除搜索”“清除搜索和筛选”；点“清除搜索”或框内“×”后恢复只按上传人筛选的 32 条；输入 120 个字符框内只保留 100 个，接口对 101 字返回 400 `q: TOO_LONG`。手机 390 宽度同样可搜，页面宽度 390、无横向滚动。
- 证据：`evidence/search/ac11-ui.json`（每一步的说明文字、行数、翻页、地址）、`evidence/search/ac11-search-1440.png`、`evidence/search/ac11-search-page2-1440.png`、`evidence/search/ac11-uploader-1440.png`、`evidence/search/ac11-status-1440.png`、`evidence/search/ac11-month-1440.png`、`evidence/search/ac11-reload-1440.png`、`evidence/search/ac11-nomatch-1440.png`、`evidence/search/ac11-search-390.png`、`evidence/search/ac11-nomatch-390.png`、`evidence/search/ac13-history-api.json`。

### AC-12 结果页按报销人或发票号码搜索 —— 达标（met）

- 预期（数据：500 行全部为问题行；报销人“陈%静”230 行（其中 23 行日期不在本月）、“陈静”30、“Amy Wang”10、“A_B”5、“AXB”5、“O'Neil”5、“张 三”5、“张三”5、“王五”5（发票号码“0448 12…”含空格）、“赵六”200）：搜“陈%静”→230 行，每页 200 行共 2 页（第 2 页 30 行，含原不在第 1 页的行）；与“日期不在本月”组合→23；“陈静”+日期不在本月→无匹配；“陈静”→30；“amy”/“AMY wang”→10；“044812”“0448 12”→5（忽略空白）；发票号码片段“{前缀}X10”→11（X10、X100～X109）；问题类型按钮数量不随搜索变化；刷新后搜索清空；全部通过的上传不显示搜索框（FR-029～FR-035、FR-036～FR-039）。
- 结果：全部与预期一致。说明文字如“在这次上传的全部 500 个问题行中（问题类型：日期不在本月），报销人或发票号码包含“陈%静”的有 23 行。”；按钮始终“全部 500 行 … 日期不在本月 23 …”；无匹配提示“这次上传的问题行中，没有报销人或发票号码包含“陈静”且有“日期不在本月”问题的行。”，点“清除搜索”后保留“日期不在本月”筛选、恢复 23 行；“  张三  ”只命中“张三”5 行（不含“张 三”）；“   ”等于不搜（500 行 3 页）；刷新后搜索框为空、列表恢复；输入 130 字符只保留 100；全部通过的上传页没有搜索框。
- 证据：`evidence/search/ac12-ui.json`、`evidence/search/ac12-initial-1440.png`、`evidence/search/ac12-many-1440.png`、`evidence/search/ac12-combo-1440.png`、`evidence/search/ac12-nomatch-type-1440.png`、`evidence/search/ac12-nomatch-1440.png`、`evidence/search/ac12-pass-1440.png`、`evidence/search/ac12-many-390.png`、`evidence/search/ac12-nomatch-390.png`、`evidence/search/ac12-pass-390.png`。

### AC-13 搜索按字面匹配 —— 达标（met）

- 预期：含 %、_、空格、引号、反斜杠的搜索文字按字面匹配、不报错、不匹配全部（FR-040）。
- 结果：上传记录页（限定上传人 srch）：“%”→只有“100%完成”1 条；“_”→只有“a_b”1 条（不含“axb”）；“季度 汇总”→1 条（不含“季度汇总”）；“'”、“"”→只有 `O'Brien"报销"` 1 条；“%%”“\”“' OR '1'='1”“.xlsx%”→0 条并显示无匹配提示；均无报错。接口在全部 552 条中：“%”9 条、“_”58 条、“'”9 条，返回的每一条文件名都按字面包含该文字；“%%”“\”“' OR '1'='1”0 条。结果页：“%”→230 行（只有“陈%静”），“_”→5 行（只有“A_B”，不含“AXB”），“'”→5 行，“%%”“\”→无匹配提示。
- 证据：`evidence/search/ac11-ui.json`、`evidence/search/ac11-literal-percent-1440.png`、`evidence/search/ac13-history-api.json`、`evidence/search/ac12-ui.json`。

### AC-8 锁定提示无区别 —— 达标（met）

- 预期：不存在的用户名连续 5 次失败后，与真实账号连续 5 次密码错误后一样显示“连续 5 次密码错误，账号已锁定 15 分钟”；15 分钟内再试（任何密码）同样提示锁定；页面提示、状态码与返回内容（含解锁时间的形式）相同；按用户名计、不区分大小写；15 分钟后自动解除并从 0 计（FR-020、A-4、A-9）。
- 结果：不存在的用户名以大小写交替输入 5 次：第 1～4 次 401，第 5 次 423 `{"error":{"code":"ACCOUNT_LOCKED","message":"连续 5 次密码错误，账号已锁定 15 分钟","details":{"lockedUntil":"2026-12-04T06:19:22.904Z"}}}`，第 6 次换密码仍 423（同一 `lockedUntil`）。真实账号同样第 5 次起 423，返回体除 `lockedUntil` 数值（06:19:23.142Z）外逐字相同，形式同为 UTC ISO 8601。登录页（1440/390）两者在同一位置显示“连续 5 次密码错误，账号已锁定 15 分钟。”。06:19:32 复查（锁定到期后）：该不存在的用户名再错 1 次为 401（从 0 计，未立即再锁），真实账号用正确密码 200 登录成功。
- 证据：`evidence/login/login-api.json`、`evidence/login/unlock-after-15min.json`、`evidence/login/ac8-nonexistent-locked-d.png`、`evidence/login/ac8-real-locked-d.png`、`evidence/login/ac8-nonexistent-locked-m.png`、`evidence/login/ac8-real-locked-m.png`、`evidence/login/login-ui-notes.json`。

### 观感检查点（规格第 15 节；对照已批准原型第 2 轮，原型截图在 `evidence/prototype/`）

| 编号 | 考什么 | 结论 | 看到的 | 证据 |
|---|---|---|---|---|
| LF-001 | 上传记录页筛选区内的“按文件名搜索”框，与三个筛选并列；搜索时列表上方一行匹配条数说明 | 达标 | 搜索框（占位文字“按文件名搜索”，带 🔍 与 ×）位于核对月份、处理状态、上传人之前同一行，右侧“清除搜索和筛选”“＋上传新表格”；列表上方“在全部 552 条上传记录中，文件名包含“…”且符合筛选条件的有 23 条。”；匹配文字黄色底标出，与原型 `history-combo` 一致 | `evidence/search/ac11-uploader-1440.png`、`evidence/search/ac11-search-1440.png`、`evidence/prototype/history-combo.png` |
| LF-002 | 上传记录页无匹配：列表位置提示＋“清除搜索”，不显示空表格与翻页 | 达标 | 表格与翻页隐藏，居中 🔍 与“没有文件名包含“…”且符合筛选条件的上传记录。”及“清除搜索”“清除搜索和筛选”，与原型一致 | `evidence/search/ac11-nomatch-1440.png`、`evidence/search/ac11-nomatch-390.png`、`evidence/prototype/history-nomatch.png` |
| LF-003 | 结果页问题类型按钮附近的“搜索报销人或发票号码”框，下方匹配行数说明，类型按钮仍在 | 达标 | “有问题的行”标题右侧搜索框，类型按钮一行在下，说明“在这次上传的全部 500 个问题行中（问题类型：日期不在本月），报销人或发票号码包含“陈%静”的有 23 行。”，类型数量不变，与原型 `result-combo` 一致 | `evidence/search/ac12-combo-1440.png`、`evidence/prototype/result-combo.png` |
| LF-004 | 结果页无匹配：提示＋“清除搜索”，不显示空表格与翻页；全部通过不显示搜索框 | 达标 | 无匹配时表格与翻页隐藏，显示提示与“清除搜索”；全部通过的上传只显示“全部通过”框、无搜索框 | `evidence/search/ac12-nomatch-1440.png`、`evidence/search/ac12-nomatch-type-1440.png`、`evidence/search/ac12-pass-1440.png`、`evidence/prototype/result-nomatch.png`、`evidence/prototype/result-pass.png` |
| LF-005 | 结果页处理时出错：标签“无法处理”，加粗第一句，下一行“请重新上传；多次出现时请联系管理员。”，有“重新上传”按钮 | 达标 | 与原型 `result-failed` 一致（1440 与 390） | `evidence/recovery/ac2-result-failed-1440.png`、`evidence/recovery/ac2-result-failed-390.png`、`evidence/prototype/result-failed.png` |
| LF-006 | 上传记录页处理时出错那行：“无法处理”下方“系统处理时出错，请重新上传” | 达标 | 该行状态“无法处理”，下方红字“系统处理时出错，请重新上传”，操作“查看原因” | `evidence/recovery/ac2-history-1440.png`、`evidence/prototype/history-failed.png` |
| LF-007 | 结果页处理中取不到进度：上方提示（加粗“暂时取不到最新进度。”＋说明＋最后取到的时间），下面仍是最后的 X / Y 与进度条，注明暂停中 | 达标 | 按可测性约定以浏览器拦截让该页的进度请求返回 503 约 5 秒：顶部黄色提示“**暂时取不到最新进度。**系统正在自动重试，通常无需重新上传；若最终处理不了，会提示你重新上传。下面是最后一次取到的进度（14:12:10）。”；进度区保留“已检查 360 / 12,000 行 · 暂停中，系统恢复后接着检查”与进度条，没有出现“系统出错了”；放行后 4.5 秒内提示消失、进度继续增长（1440：360→3,560；390：3,560→6,800）。与原型 `result-outage` 一致 | `evidence/ui/lf7-outage-1440.png`、`evidence/ui/lf7-outage-390.png`、`evidence/ui/lf7-recovered-1440.png`、`evidence/ui/lf7-recovered-390.png`、`evidence/ui/lf7-notes.json`、`evidence/prototype/result-outage.png` |
| LF-008 | 手机宽度两处搜索框各占满一行，表格竖排为卡片 | 达标 | 390 宽度下两处搜索框均为 x=27、宽 336（占满卡片内宽）；上传记录与问题行都按卡片竖排、单元格前有列名；页面 scrollWidth = 390，无横向滚动 | `evidence/ui/lf8-history-cards-390.png`、`evidence/ui/lf8-result-cards-390.png`、`evidence/search/ac11-search-390.png` |
| LF-009 | 登录页画面不变；两种失败同一提示、锁定同一提示，位置与样式相同 | 达标 | 登录页与原型 `login.html` 画面一致；两种失败与两种锁定的提示都在标题下方同一红色提示框中，文字相同 | `evidence/login/ac6-nonexistent-d.png`、`evidence/login/ac6-wrongpw-d.png`、`evidence/login/ac8-nonexistent-locked-d.png`、`evidence/login/ac8-real-locked-d.png`、`evidence/prototype/login.png` |

## 桌面与手机宽度检查（影响使用的问题）

上传页、上传记录页（含搜索、无匹配、出错行）、结果页（处理中、取不到进度、处理时出错、有问题行＋搜索、全部通过）、登录页均在 1440 与 390 截图查看：内容完整可读、按钮可点，390 下 `scrollWidth` 均等于 390（无横向滚动），没有报错或调试信息，显示数字与接口/库中状态一致。不该让当前用户看到的信息：登录接口两种失败的返回体逐字节相同、不含任何能区分用户名是否存在的字段；锁定返回只含解锁时间。

## 未申报的自定事项

无。看到的搜索框“×”清除、匹配文字黄色底标出、无匹配时说明行显示“…的有 0 条/行”、“暂时取不到最新进度”期间不显示预计剩余时间，均已在实现报告“实现中自定的事项”中列出。

## 观察（不判定）

- 规格 FR-028“还没有任何上传记录时不显示搜索框”：测试环境已有 552 条上传记录、且没有删除接口，无法回到“没有任何上传”的状态，未观察；不属于 AC-1～AC-13 与 LF 条目的判定内容。
- AC-3 的补测中，我在处理中同时断开了应用的全部数据库连接（含 web 与 worker 锁连接），这超出可测性约定 12.1 的注入范围；当时平台的端到端与冒烟已执行完毕，测试环境上没有其他并行用例，服务随后 `/healthz` 200、其他功能正常。
- 测试中为造数建立的 3 个“核验…”类别上限已在结束时删除；建立的 finance 测试账号与上传记录按现状无法删除，名称都带本轮运行编号前缀（vl/vt/vu/vr/vb/vf/vc/vp/vo/vs/v9）。

## 冒烟的挑选与确认

- 候选（取自本次 `functionalTests` 的文件，覆盖本次主路径、单独运行用时短、不做故障注入）：
  1. 上传记录与结果页搜索：`cd e2e && npm ci && npx playwright test tests/search.spec.ts`
  2. 处理进度数字：`cd e2e && npm ci && npx playwright test tests/progress.spec.ts`
- 未选 `recovery.spec.ts`：需要连测试库做故障注入、单独运行约 3 分钟，且与冒烟并行时需要隔离，不适合作为冒烟。
- 冒烟用例更新：实现报告没有提出“冒烟用例更新”；本次对 `history.spec.ts` 按钮名的改动不涉及现有冒烟用例 SMK-001（rules）、SMK-002（annotated）。无更新、无删除。

## 汇总

| 结论 | 条目 |
|---|---|
| 达标（met） | AC-1、AC-2、AC-3、AC-4、AC-5（依赖假设）、AC-6、AC-7（依赖假设）、AC-8、AC-9、AC-11、AC-12、AC-13、LF-001～LF-009 |
| 不达标（not-met） | 无 |
| 无法验证（unverifiable） | AC-10（test-gap：测试环境没有改动前版本，无法取得同一环境的改动前基线） |

## 进度

- 已验：AC-1～AC-13、LF-001～LF-009（全部 22 条）。
- 剩余：无。
- 下一步：无；提交结果信封。
