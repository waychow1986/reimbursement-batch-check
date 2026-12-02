# 报销明细核对 实现报告（V1）

> 依据：已批准编码计划 `plan.md`、规格 `spec.md`、意图第 3 版、原型 `prototype/`（c182dbe）、项目宪章。

## 进度

- 已完成：计划第 0–9 步全部完成（见下文）；测试环境退回的 `functionalTests[0]` 失败已处理：判定为端到端用例有误，已修正 `e2e/tests/limits.spec.ts`（见“测试环境退回的处理”）。
- 正在做：修正后的全量复验。用例修正已提交；会话中开发库（PostgreSQL）从约 14:13 UTC 起无法连接（直到 14:49 仍连不上，单纯 `select 1` 连接都超时），所以全量复验没有做完。
- 剩余：开发库恢复后重跑 `npm run test:integration`（这次因库不可达 51 项全部跳过，不算通过）与全量端到端。全量端到端这次 20 通过、2 失败（`upload.spec.ts` AC5/AC6 与 AC18），失败时服务端的 Web 请求与后台 worker 在同一时刻同时报数据库错误，与开发库掉线时间吻合；这两项在测试环境中都通过了。另有一个本机复现用的空 schema `e2e_1796220373` 待删除。
- 关键决定：见文末“实现中自定的事项”。
- 下一步：确认开发库可连接 → 删除 schema `e2e_1796220373` → 新建空 schema 起服务（`PGOPTIONS="-c search_path=<schema>"`），跑全量端到端；再预先建一个类别，单独跑 `limits.spec.ts`，覆盖列表上方的“新增类别”入口 → 跑 `npm run test:integration` → 交平台重新准备测试环境。

## 测试环境退回的处理（functionalTests[0]）

- 症状：测试环境中 `limits.spec.ts`“AC16 新增、修改上限后……”等待 `button`「新增类别」超时，其余 21 项通过。
- 根因：用例有误，产品无误。类别上限页在还没有任何类别时显示空状态，入口按钮为“＋ 新增第一个类别”，列表上方的“＋ 新增类别”随列表一起隐藏；这与已批准原型 `prototype/limits.html` 的空状态一致。测试环境是全新数据库、没有任何类别（其他用例都会清理自己建的类别），用例却假定列表已存在。本机原先能通过，是因为开发库里留有类别。
- 复现：在开发库新建一个空 schema 启动服务，修改前单独运行 `limits.spec.ts`，同样在第 31 行等待「新增类别」超时（失败）；修改后同一环境运行通过（3.8 秒）。
- 修改：只改了该用例的入口定位，改为匹配“新增类别”或“新增第一个类别”中当前显示的那个（两者不会同时显示，打开的都是同一个“新增类别”对话框）。用例的其余步骤和断言都没有改，也没有放宽。产品代码未改。

## 实现概要

| 部分 | 位置 | 说明 |
|---|---|---|
| 服务入口 | `src/server.ts` | 迁移 → 管理员引导 → 启动 worker 线程（异常退出 5 秒后重启）→ 监听 8080 |
| 接口与页面 | `src/app.ts`、`src/pages.ts`、`src/**/routes.ts`、`src/downloads.ts` | Express 5；页面为 `public/*.html`，服务端注入导航（姓名已转义）；样式与脚本经 `/assets/` |
| 后台处理 | `src/worker/worker.ts`、`src/worker/process.ts` | advisory lock 727001 保证单一处理者；队列、进度、上限快照、结果都在 PostgreSQL；中断重排最多 3 次 |
| 检查规则 | `src/check/*.ts` | 纯函数，金额用 BigInt（百万分之一元）比较 |
| 标注表格 | `src/annotate/annotate.ts` | exceljs 原样回写 + 结果列 + 底色 + “核对摘要”；回写失败时按值重建（D17） |
| 数据模型 | `db/migrations/001_init.sql` | 与计划第 4 节一致 |
| 契约类型 | `src/contracts.ts` | 与计划第 5 节一一对应 |

与计划的非实质偏离（已在同一提交中更新 `plan.md` 第 2 节）：多拆出 `src/errors.ts`、`src/util.ts`、`src/xlsx.ts`、`src/downloads.ts`、`src/auth/bootstrap.ts`、`src/uploads/model.ts`、`src/uploads/months.ts`；接口、数据模型、依赖与部署声明均未改动。

## 验证

| 类别 | 命令 | 结果 |
|---|---|---|
| 静态检查 | `npm run lint`（eslint + 两套 tsc） | 通过 |
| 构建 | `npm run build` | 通过 |
| 单元测试 | `npm test` | 65 项通过（约 1 秒） |
| 集成测试 | `npm run test:integration`（dev PostgreSQL，每个文件独立 schema） | 51 项通过（约 11 秒） |
| 端到端 | `cd e2e && npm ci && npx playwright test`（对本机 `localhost:8080`，`PROCESSING_ROW_DELAY_MS=3`） | 22 项通过（约 45 秒）；在全新克隆、`HOME` 为空目录的条件下再跑一次同样 22 项通过 |

另在全新克隆中按平台顺序执行了 `developerSetupCommands` 与 `developerValidationCommands`（`bash -euo pipefail`，stdin 为 /dev/null），全部通过。未在测试环境中验证（测试环境由后续步骤部署）；Dockerfile 未在本机构建（Pod 内无 Docker 守护进程），按计划的两阶段写法编写，入口与迁移、页面目录路径已按镜像内布局核对。

验收标准与测试的对应：

| AC | 单元 | 集成 | 端到端 |
|---|---|---|---|
| AC1 | — | `auth.test.ts`：未登录访问页面/下载/接口、过期、退出 | `auth.spec.ts` |
| AC2 | `password.test.ts` | `auth.test.ts`：建号、临时口令、改密、锁定、停用、重置、角色隔离、两名财务相同 | `auth.spec.ts` |
| AC3 | `template.test.ts` | — | `template.spec.ts` |
| AC4 | `months.test.ts` | `uploads.test.ts` AC4 | `upload.spec.ts` |
| AC5、AC6 | — | `uploads.test.ts`：5000 行、进度单调、排队、恢复 | `upload.spec.ts`（5000 行，关闭浏览器后回来；进度条；排队） |
| AC7、AC9–AC13 | `rules.test.ts`、`values.test.ts` | `uploads.test.ts` | `rules.spec.ts` |
| AC8、AC19 | `rules.test.ts` | `uploads.test.ts`：历史查重、替换生效时机、失败不生效、并发只成一份 | `history-dup.spec.ts` |
| AC14 | — | `uploads.test.ts`：问题行分页与筛选 | `rules.spec.ts`、`upload.spec.ts`（全部通过） |
| AC15 | `annotate.test.ts` | `uploads.test.ts`（下载并解析） | `annotated.spec.ts` |
| AC16 | — | `limits.test.ts`、`uploads.test.ts`（上限快照） | `limits.spec.ts` |
| AC17 | — | `uploads.test.ts` AC17 | `history.spec.ts` |
| AC18 | `readSheet.test.ts` | `uploads.test.ts` AC18 | `upload.spec.ts` |

## 观感核对

本机按桌面 1366×900 逐页截图，对照原型各页面与状态修改一轮后再截一次；另按手机宽 390 查看了上传、上传记录、检查结果、类别上限页（只查看，未存档）。修改过的问题：带 `hidden` 属性的按钮被 `.btn` 的 `display` 覆盖而仍显示（加 `[hidden]{display:none!important}`）；上传记录中时间列折行（加不换行）；窄屏下表格把文件名列挤得过窄、单选项折行（窄屏表格最小宽 880 px 可横向滚动、单选竖排）。

截图（`reports/screenshots/`，按检查点编号）：LF-001（导航，上传记录页）、LF-002（登录页被拦截提示）、LF-003（上传核对页）、LF-004（选择替换以前的上传）、LF-005（已接收提示）、LF-006（上传记录，含排队中、处理中进度、无法处理、全部通过）、LF-007（结果页顶部信息区与替换说明）、LF-008（问题行表格与筛选）、LF-009（处理中进度）、LF-011（类别上限）、LF-012（账号管理与临时密码提示）。LF-010 是下载的 Excel 文件，没有页面可截，由 `annotate.test.ts` 与 `annotated.spec.ts` 解析文件逐项断言（结果列位置、浅黄整行、红底单元格、①② 分条、“核对摘要”）。

## 实现中自定的事项

计划第 11 节 D1–D18 均按计划实现，不再重复；以下为实现中另外定下或需要说明的：

1. **单行内多个问题的排列顺序**：按计划 5.6 的固定类型顺序（发票号码重复、金额超过类别上限、类别未设置上限、日期不在本月、日期无法识别、必填项缺失、金额无法识别）。原型 result.html 第 1,047 行示例把“必填项缺失”排在最前，与计划的顺序不同；按已批准的计划实现，这是与原型示例的一处差异。
2. **问题类型筛选标签**：只显示数量大于 0 的类型（外加“全部 N 行”）；原型示例中七类都有数量，没有出现为 0 的情况。
3. **与原型不同之处**：
   - 上传记录页没有原型中的“按文件名搜索”框，结果页没有“搜索报销人 / 发票号码”框：已批准的接口契约没有这两个查询参数，而列表与问题行都是服务端分页，前端只能搜当前页，会给出不完整的结果；因此未做。账号管理页的“搜索姓名 / 用户名”在前端对全部账号过滤，已做。
   - “选择要替换的上传”用单选列表而不是原型中的下拉框（计划 8.2 规定为 `radiogroup`），每项文字与原型一致。
   - 账号管理页的“重置密码”加了确认框（原型直接重置）：重置会让原密码与已登录会话立即失效。
   - 改密页在首次登录（临时密码）时，导航中不显示功能入口（只有“修改密码”“退出”），因为改密前其他功能不可用。
4. **辅助显示（按这类内部工具的惯例）**：处理中“预计还需约 N 分钟”（不足 1 分钟显示“预计还需不到 1 分钟”）；“排队中”写明正在检查的那份文件名与进度；结果页的问题行每页 200 行、上传记录每页 20 条，分页显示“上一页 / 页码 / 下一页”；操作成功提示 6 秒后自动收起（类别上限页）；上传页“最近上传”显示最近 5 次；上传页模板说明处显示“当前已设置 N 个类别”。
5. **“处理时出错”（PROCESSING_ERROR）的结果页说明**：“系统处理这份表格时出错，没有产生检查结果。请重新上传；多次出现时请联系管理员。”上传记录中简要原因为“系统处理时出错，请重新上传”。
6. **金额显示**：结果页“金额（元）”列中可识别为数字的金额按两位小数、千分位显示；无法识别的原样显示。消息中的金额超过两位小数时按实际位数显示（例如 1.234567）。
7. **页面安全头**：内容安全策略在计划的 `style-src 'self'` 之外加了 `style-src-attr 'unsafe-inline'`，只放行元素上的 `style` 属性（版式沿用原型，原型大量使用行内 style）；脚本仍只允许本站文件。另加 `form-action 'self'`、`base-uri 'none'`、`X-Frame-Options: DENY`。
8. **跨站请求判断**：计划 5.1 写的是比较 `Origin` 与请求主机。为避免 HTTPS 网关改写 `Host` 后所有页面提交被误拒，实现时优先使用浏览器自带的 `Sec-Fetch-Site`（只放行 `same-origin`/`none`），没有该头时再比较 `Origin` 与 `Host` 或 `X-Forwarded-Host`；跨站请求仍返回 403 `CSRF_REJECTED`。
9. **核对月份参数缺失**：接口除计划的 `OUT_OF_RANGE` 外，缺少 `checkMonth` 时返回字段错误 `REQUIRED`（页面总会提交该字段）。
10. **上传文件名**：去掉路径与控制字符，最长 255 字；multipart 中按 latin1 传来的 UTF-8 文件名还原为中文。

冒烟用例更新：无（新项目，`.ai-delivery/smoke/` 中没有既有用例）。

### 实现中自定的事项（测试环境退回后的修正）

无。本次只修正端到端用例 `e2e/tests/limits.spec.ts` 中“新增”入口的定位：类别上限为空时，入口是原型中的“新增第一个类别”。产品行为没有改动。冒烟用例更新：无。
