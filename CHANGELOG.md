# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 与 [语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

## [0.7.7] - 2026-12-18

### 变更

- R16：`ui_input` 的结果摘要改为只报字符数，永不回显输入值（避免密码/密钥经会话记录或 actions.jsonl 泄露）；`lib/actions.mjs` 新增 `inputSummary`，bridge 复用。
- R10：红线匹配（开屏 `blockedUrlReason` 与动作后 `postBlockedReason`）统一做小写与百分号编码归一，`/PAY`、`/%70ay`、`/P%41Y` 不再绕过；query 里出现 order 仍不误伤。
- R12：工作区路径保护扩展到 `ui_login`/`ui_login_code` 的 `storageStatePath` 与 `ui_login_state` 的 `outPath`，任何写盘路径越界一律 `E_INVALID_INPUT`。

### 测试

- 新增 `tests/rel077.test.mjs` 3 例（大小写/编码归一、无法解析地址、输入摘要不回显）；单测 126/126，`npm run ci` 12/12。
- 实机：`ui_open(https://example.com/PAY/x)` → `E_BLOCKED_URL`；`ui_screenshot(outPath=C:\Windows\Temp\…)` → `E_INVALID_INPUT`。

## [0.7.6] - 2026-12-18

### Changed

- **R17 隐私**：浏览器子进程不再继承 `MIDSCENE_*`/`DSH_*`/`ECLOUD_*` 环境变量；`network.json` 与网络摘要里的 `token/sig/key/secret/password` 等 query 参数一律脱敏；旧 run 瘦身时一并删除 `network.json`。
- **R13 指标**：act/assert 失败分类收敛为 `classifyActFailure()`（`E_ACT_STUCK`/`E_ACT_TIMEOUT`/`E_ACT_FAILED`），修正 `planning-cycle-limit` 正则失效导致的指标失真。
- **P1-11 健壮性**：设置页填错 `blockedUrlPatterns` 只跳过坏项并提示，不再让 guard/工具整体抛错；全部非法时回退默认红线。
- **H11 schema**：`compileParameters` 透传 `items/enum/default/minimum/maximum/minLength/maxLength/pattern/additionalProperties`，`ui_query` 的枚举约束不再丢失。
- **H13 超时**：`RunnerBridge.call` 超时后杀掉 runner 并重建，不再把死进程留在管道上。
- **修复 0.7.5 引入的作用域缺陷**：`teardown()`/`CMD_DEADLINE` 原先写在 `case "close"` 代码块内，`ui_open` 会报 `CMD_DEADLINE is not defined`，`close`/SIGTERM 也调不到 teardown；已移到模块顶层（0.7.5 的运行时冒烟没覆盖这条路径）。

Tests: 123/123, ci 12/12.
## [0.7.5] - 2026-12-18

### Changed

- runner 增加**命令级 deadline**：`act/assert` 120s、`query/open` 90s、`login` 130s、其余 30s，超时返回 `E_CMD_TIMEOUT`，不再让一条挂死的命令堵住整条串行链（评审 P1-6）。
- `assert` 的 `retries` 最大 3、`intervalMs` 收敛到 200–5000ms，避免一次断言把调用拖到分钟级（评审 P1-7）。
- `close` 与 `SIGTERM/SIGINT` 统一走 `teardown()`：关 agent、收视频、清 state；CDP 模式只关本插件 context、不再动用户浏览器（评审 P1-9/10）；`close` 后清空 `runId`，下一次 `ui_open` 自动开新 run（评审 P1-13）。

### Docs

- README 修复被控制字符吃掉的 `example.com`、CI 检查项数改为 12；`CONTRIBUTING.md` 的 `bench.mjs --runs` 改为 `--rounds`；`docs/USAGE.md` 的 `--mode local` 改为 `--scenario local-static`；`docs/VALIDATION.md` 增补 v0.7.5 现状（118/118、12/12）。
- 删除已归档的 `docs/code-review/`（评审文档统一放工作区 `_analysis/code-review/`）。

## [0.7.4] - 2026-12-18

### Security

- `ui_login` 的登录页地址改为 host 白名单：默认只允许 `ecloud.10086.cn`，可用设置页「登录 host」或 `DSH_MIDSCENE_LOGIN_HOSTS` 扩展；越界返回 `E_BLOCKED_LOGIN`，不再把账号密码填进任意站点（评审 P1-1）。
- `exec_ps` 参数白名单收紧：拒绝 `rg --pre/--pre-glob`（可执行任意命令）、`git --output=`（可写任意文件），`python -m pytest` 只允许工作区 `tests/` 路径（评审 P1-3/4/5）。
- 私网判定归一：补 `localhost.` 尾点、`::ffff:` 形式的 IPv4-mapped 地址，避免绕过 SSRF 防护（评审 P1-12）。

### Fixed

- `ui_act back=true` 改走 `page.goBack()`（@midscene 的 Agent 没有 `back()`），无历史记录时返回 `E_ACT_STUCK` 而非 TypeError（评审 P1-2）。
- `toErrorPayload` 兜底识别 `err.__class`：此前 runner 抛的 `E_ACT_STUCK`/`E_BLOCKED_URL` 在 Host 侧被吞成 `Error`（评审 H10）。

## [0.7.3] - 2026-12-18

### Fixed

- 设置页首次加载崩溃：`remoteProviderList` 返回时调用未声明的 `setRemoteError`，触发 `ReferenceError` 并中断渲染；补齐状态声明与提示条（`role="alert"`）。
- 模型下拉对自建 provider（如 `ydy-deepseek`）永远空白：`discoverModels` 的首参被写死为 `llm-pi-ai`，现改为取该 provider 的 `settingsNs`（来自 `listConfigurableProviders`）透传；模型列表请求失败时页面显示原因而非静默空白。
- provider 目录请求补 `.catch`：`ctx.remote.llm` 不可用或远端异常时降级为手填并提示，不再产生 unhandled rejection。

### Docs

- `docs/code-review/full-review-20261218.md` 增补 §7（client.js 评审 C1–C18，含已修/待修状态）。

## [0.7.2] - 2026-12-18

### Fixed

- `runnerPath` 收敛为「排障用高级项」：留空即用插件自带 runner，相对路径按会话工作区解析；设置页保存时只校验 `.mjs/.js` 后缀，路径是否存在、是否为文件在**每次调用前**校验（`checkRunnerFile`），坏值报 `E_RUNNER_PATH_INVALID` 并拒绝启动，不再误报「依赖未安装」。
- runner 意外退出时的报错改为取 stderr **最后一条** `Error:` 行（去 ANSI、压成单行），此前被截成栈尾只剩 `MODULE_NOT_FOUND` 片段；重启后不再残留上一次的错误。
- `ui_status` 新增 `runner: <path> (default|config, ok|原因)` 行；设置页「runner 入口」改为排障项，placeholder 显示插件自带默认路径。

### Changed

- runner 前置检查由「插件加载时算一次」改为「每次调用前重算」：改坏路径后下一次调用即报错，不必重启 DSH。
- 新增专项评估 `docs/code-review/runner-path-review-20261218.md`（缺口 G1–G6 与整改 C1–C6）。

## [0.7.1] - 2026-12-17

### Changed

- GitHub CI 改为直接执行 `scripts/ci.mjs`（9 项：语法、单测、包清单、workflow 静态、打包内容），本地与 CI 共用同一套检查，不再两处漂移。

### Added

- 设置面板纯逻辑单测 `tests/client-model.test.mjs`：正则逐行校验、草稿合并、配置变更 ops（set/unset/未变不下发），Node 内用假 window/React 载入浏览器脚本即可跑，不需要浏览器与模型调用。

## [0.7.0] - 2026-12-17

### 新增

- **站点级回归基线**（`baseline/`）：example.com / iana.org/help/example-domains / playwright.dev 三站点，每站 2 条门禁断言 + 1 条只记录查询；`npm run baseline` 产出 `_analysis/midscene/baseline/<ts>/baseline.json` 与截图。
- `release.mjs` 默认先跑基线，门禁失败中止发布（`--skip-baseline` 仅离线调试）；基线配置有结构单测。

### 修复

- 基线断言与语言无关：example.com 会返回 IANA 多语言说明页，英文标题断言会误报。


## [0.6.13] - 2026-12-17

### 修复

- `ui_status` 的 metrics 行同样过滤 retention 清理事件（0.6.12 只过滤了 stats 行，metrics 仍显示 `1 calls / p50 -ms`）。


## [0.6.12] - 2026-12-17

### 修复

- 统计口径：`retention` 清理事件不再计入 `calls`/成功率/延迟统计（此前 `ui_status` 会显示“1 calls, p95 0ms”这类噪声）。
- 浏览器被回收时报错无专用分类：`Target page, context or browser has been closed` 现在归为 `E_BROWSER_CLOSED`，并附「请 ui_open 重新打开」提示。

## [0.6.11] - 2026-12-17

### 修复

- 失败动作重复记账：handler 记一次、分发层错层再记一次，导致失败率虚高一倍（record/assert/act 均受影响）；现在 `__logged` 标记去重。

### 新增

- `ui_act` 硬超时：用 `abortSignal` 在预算内中止自由动作（预算 = `timeoutMs` − 10s，默认 60s），返回 `E_ACT_TIMEOUT` 并附替选建议；超时/中止不再触发“带上下文重试”。
- `ui_act` 超时消息改为人类可读（`动作超时已中止（预算 10s）`），不再暴露 `AbortError` 堆栈前缀。

## [0.6.10] - 2026-12-17

### 修复

- 失败口径统一：`actions.jsonl` 里缺省 `ok` 的记录（如 `retention` 清理事件）不再被算作失败；失败只认 `ok === false`，保留策略事件改为显式 `ok: true`。
- 错误分类补齐：`ui_act` 失败按原因记为 `E_ACT_STUCK`（规划循环上限）/`E_ACT_TIMEOUT`/`E_ACT_FAILED`，`ui_assert` 失败记为 `E_ASSERT_FAILED`/`E_ASSERT_TIMEOUT`，失败明细的 `error` 统一为 `{ class, message }` 对象（此前 assert 是裸字符串，统计里落成 unknown）。
- `ui_act` 失败消息附带处置建议（改用 `ui_tap`/`ui_input` 或拆小步），避免 Agent 在无法完成的自由动作上反复重试。
- `ui_assert` 失败消息附带「当前页面可见文本摘要」（240 字内，折叠空白），Agent 可据此改写断言措辞而不是盲猜；`digestText` 抽到 `lib/actions.mjs` 并有单测。

### 文档

- 工具引导语按实测延迟给出选型：单步点击/输入用 `ui_tap`/`ui_input`（p50 约 6s），`ui_act` 只用于多步流程（p50 约 9s、p95 约 25s）。
- `CONTRIBUTING.md` 发布前检查加入 `scripts/bench.mjs --runs 3` 性能冒烟。

### 测试

- 单测 100 条（新增 retention 记录口径 2 条、`digestText` 1 条）。

## [0.6.9] - 2026-12-17

### 性能

- `ui_open` 稳定等待重排：`domcontentloaded` → `load`（≤5s）→ `networkidle`（≤2s）→ 150ms 静置；`file://` 跳过 `networkidle` 并把静置降到 50ms。实测热开 `https://example.com` 从 1376ms 降到 730ms（-47%），本地夹具热开从约 750ms 降到约 150ms；`ui_screenshot` p50 47ms。

### 修复

- `ui_open` 失败现在写入 `actions.jsonl`：错误类 `E_NAV_FAILED`（`net::ERR_*`）/`E_OPEN_FAILED`，带 `latencyMs` 与 300 字内消息；此前导航失败静默、无记录。

### 工程

- 新增 `scripts/bench.mjs`：反复 open+screenshot 的可靠性/性能基线，输出 ok 率与 p50/p95，写 `_analysis/midscene/bench-latest.json`（不进 CI）；README「开发」补用法。

## [0.6.8] - 2026-12-17

### 新增

- 运行目录保留策略：`runRetention`（Config，默认 `{ maxRuns: 50, maxMB: 500 }`，可用 `DSH_MIDSCENE_RUN_RETENTION` 覆盖）。超出 `maxRuns` 的旧 run 只瘦身（删 `midscene/`、`screenshots/`、视频，保留 `actions.jsonl`），总体积超 `maxMB` 时从最旧整删；当前 run 永不删。实现见 `runner/lib/retention.mjs`，每次 `ensureRun()` 触发。
- `ui_stats` 增加 `disk` 字段与渲染行：`disk: N runs X MB (retention: 最近 N 个 / ≤M MB)`。
- `ui_record stop` 一致性校验：视频不存在/0 字节返回 `E_RECORD_MISSING`；传 `expectUrl` 且停录页面不匹配返回 `E_RECORD_MISMATCH`（消息内含视频路径，视频保留）。
- 浏览器通道可配：`DSH_MIDSCENE_CHROME_CHANNEL=chrome|msedge|chromium`（2026-12-17 实测 Edge 可用），`channel` 传入 `launch`。

### 文档

- 新增 `docs/compatibility.md`：已验证/未验证矩阵（Chrome/Edge/无头、Firefox/WebKit 不支持、macOS/Linux 未验证、CDP 接管未验证、engines.dsh 范围）与复发排查步骤。
- README 配置表补 `runRetention`、`DSH_MIDSCENE_CHROME_CHANNEL`、`DSH_MIDSCENE_RUN_RETENTION`；「已知限制」补浏览器范围、`ui_record` 顺序与 stop 校验、保留策略行为。

### 测试

- 新增 `tests/retention.test.mjs`（4 例：`parseRetention` 容错与 clamp、`planPrune` 瘦身/整删/保护当前 run、`listRuns` 命名过滤）；单测 97/97。
- 实测：造 5 个 2020 年假 run 后 `maxRuns=2` 时仅保留 `actions.jsonl`（3B）；`record stop` 的 mismatch 消息给出真实视频路径（104046B）；Edge 通道 open+screenshot 通过。

## [0.6.7] - 2026-12-17

### 工程

- CI 增加「发布内容自检」`node scripts/check-pack.mjs`：用 `npm pack --dry-run --json` 的真实清单对照必含清单（含 `fixtures/` 四个夹具、`lib/policy.mjs`、`runner/bridge.mjs` 等 19 项），并拦截 `node_modules/`、`_tmp/`、`.git/` 夹带与空文件；本地 `npm run ci` 同步该步骤（9/9）。
- 针对 0.6.5 漏 `fixtures/` 的事故补了单测（`tests/pack.test.mjs`，4 例）；实证：把 `fixtures` 从 `files` 移除后 `check-pack` 返回 1 并列出 4 个缺失文件。

## [0.6.6] - 2026-12-17

### 修复

- 发布包补齐 `fixtures/`：README 提到用 `node scripts/integration.mjs --only fixtures` 离线验证，但 `files` 白名单漏了该目录，npm 包和 Release 附件里都没有夹具。

## [0.6.5] - 2026-12-17

### Added
- `ui_failures` 工具：读取 `_analysis/midscene/failures.jsonl`，按天窗口（默认 7）返回失败总数、按 `errorClass`/`tool` 分组与最近明细。
- `fixtures/`：4 个自包含静态夹具（表单/表格/状态/标签页），`node scripts/integration.mjs --only fixtures` 覆盖 input/tap/boolean/assert/query 全链路（无外网依赖）。
- 失败台账：所有失败的工具调用（含被 guard 拦截的 ui_open/ui_login）都会追加一行 JSONL；台账写入失败不影响工具结果。

### Changed
- 单测 89/89；工具面 25 = 23 UI + 2 命令。

## [0.6.4] - 2026-12-17

### Added
- `ui_stats` 工具：聚合 `_analysis/midscene/runs/*-` 下最近 N 天（默认 7）的 `actions.jsonl`，返回调用数、失败率、p50/p95 延迟与按工具分布；`save:true` 写 `_analysis/midscene/stats.json`。
- `ui_status` 新增当前 run 的 `metrics` 行（calls / okRate / p50 / p95）。

### Changed
- runner `status` 返回 `runStats` 聚合；`stats` 命令在 runner 内完成（无额外依赖）。

## [0.6.3] - 2026-12-17

### 新增
- **`ui_network`（网络取证）**：记录本次 run 的页面请求（最多 300 条环形缓冲），返回总数、4xx/5xx 与失败请求、最慢 5 条；`save:true` 时把完整列表写成 `<runId>/network.json`，可直接作为问题单证据附件。
- 工具面从 22 扩到 23（21 UI + 2 命令），`docs/compatibility.md` 与 `scripts/compat-check.mjs` 同步。

### 说明
- 请求记录在页面创建时挂接（`request/response/requestfailed`），不额外开网络代理；失败判定 = `requestfailed` 或状态码 ≥400。
- `network.json` 含 `entries`（method/url/status/durMs/type）、`failures`、`slowest` 与 `runId/capturedAt`。

### 测试
- 工具面断言同步：22 → 23 个；`tests/disable.test.mjs` 计数量同步。
- 实测：移动云官网首页一次采集 90 条请求、0 失败，`network.json` 25KB。


## [0.6.2] - 2026-12-17

### 新增
- **`ui_probe`（DOM 探针）**：按 CSS selector 返回元素的 `text/disabled/title/aria-label/aria-disabled/可见性/坐标/颜色/透明度`，并汇总悬停 tooltip 与 `allInView`；用于「灰置/无说明/半截图」类取证，替代 `exec_ps` 手写 JS。
- **`ui_report` 支持体积治理**：`prune:true` 删除本次 run 的 HTML 报告（`midscene/` 目录）并只保留最近 `keep` 张截图（默认 20）；返回 `pruned: {bytesBefore, bytesAfter, keptScreenshots}`。
- **回归入口识别风控**：`scripts/regress/run_all.py` 登录页出现「存在安全风险」时退出码 3（冷却后再来），不再混同为普通失败。

### 修复
- 报告目录清理在 Windows 上遇占用句柄时 `ENOTEMPTY`：改为带重试的删除，失败则跳过并在下一次 `ui_report` 继续清理。
- `prune` 后 `reportPath` 返回 null（避免给出已删除的报告路径）。

### 测试
- `tests/probe.test.mjs`：`normalizeProbeArgs` / `normalizeReportArgs` 边界（limit 1–50、keep 1–200、缺 selector 抛 `E_INVALID_INPUT`）。
- 工具面断言同步：21 → 22 个（20 UI + 2 命令）。

## [0.6.1] - 2026-12-17

### 修复
- **红线拦截不再用 `context.route`**：Chrome 159 + Playwright 1.66 下，任何 `context.route()` 都会让主文档导航 `net::ERR_FAILED`（`ui_open` 全站失败）。改为「事前 guard + 动作后 URL 复检」：`ui_open` 预检目标 URL，`ui_open`/`ui_act`/`ui_tap`/`ui_input` 结束后复检落点，命中返回 `E_BLOCKED_URL` 并停止交互。
- **跨进程传参修正**：`blockedUrlPatterns` 以 regex 源码字符串传给 runner（RegExp 经 JSON 变成 `{}`，会被解释成 `/[object Object]/`）。
- **子进程环境**：保留 `ELECTRON_RUN_AS_NODE=1`（0.6.0 白名单收得过紧会让 runner 起不来），其余仍按白名单透传。

### 变更
- **runner 依赖升级**：`playwright`/`@playwright/test` 1.55.0 → 1.66.0（对齐本机 Chrome 159）；新增 `postBlockedReason()` 到 `lib/policy.mjs`（可单测，URL + path/query 双匹配）。
- 删除 177MB 历史会话报告目录（`_analysis/midscene/20261215T162429-7eec`，报告已固定在 `_tmp` 并受 0.6.x 清理策略约束）。

### 说明
- 本版为 0.6.0 之后的第一个补丁发布（不含新功能，只含稳定性/安全修复）。

## [0.6.0] - 2026-12-17

### 安全
- **宿主→runner 环境白名单**：不再 `...process.env` 全量继承，只透传 PATH/PATHEXT/SystemRoot/TEMP/HOME/APPDATA 等运行必需项与 `MIDSCENE_*`/`DSH_MIDSCENE_*`；宿主云凭据不会被 runner 及其依赖读到。
- **输入打码**：`ui_input` 新增 `sensitive` 参数；提示词命中密码/口令/密钥/验证码等语义时，返回值与 `actions.jsonl` 只记 `***（敏感内容不回显）`。
- **`rg` 收紧**：`exec_ps` 只允许搜索工作区内的相对路径，绝对路径/UNC 返回 `E_NOT_ALLOWED`。
- **私网拦截**：`ui_open`/`ui_login` 默认拒绝 localhost/127.*/10.*/172.16-31.*/192.168.*/169.254.*/::1（`E_BLOCKED_URL`）；新增 `allowPrivateHosts`。
- **上传白名单**：`ui_upload` 默认拒绝，新增 `uploadHosts` 显式放行目标站点。
- **Actions 锁 SHA**：CI 的 checkout/setup-node 固定到 v4.2.2 / v4.0.4 的 commit。

### 测试
- 新增 `tests/security.test.mjs`（私网判定、URL 拦截与放行、`rg` 路径限制、env 白名单）；80 项全绿。

## [0.5.8] - 2026-12-17

### 安全

- 仓库与 git 历史中不再包含真实账号名（主账号/RAM 用户名）与本机用户名：文档/注释/测试改用占位符，凭据路径改为动态解析（\DSH_MIDSCENE_CRED_FILE\ → \~/.dsh/secrets/ecloud-ram-*.txt\），作者信息改写为仓库账号。
- **历史已整体重写，所有 commit SHA 变化**；已有克隆请 \git fetch --force --tags\ 后重置，旧克隆请重新克隆。

## [0.5.7] - 2026-12-16

### 修复

- `ui_record` 的 `outDir` 若是相对路径，视频路径与 `actions.jsonl` 里会记成相对路径（证据不好复核）。现在按工作区解析成绝对路径。

## [0.5.6] - 2026-12-16

### 修复

- `ui_status`/`ui_close` 不再用宿主 profile 目录启动 runner：控制类工具也先按会话工作区 `useWorkspace`；工作区未知且 runner 未启动时 status 直接返回「未启动 runner」（此前会先以 profile 目录起 runner，导致随后的 `ui_open` 报 `E_WORKSPACE_MISMATCH`）。

## [0.5.5] - 2026-12-16

### 修复

- runner 退出事件的竞态：旧子进程晚到的 `exit` 会误杀新进程的 pending 请求（表现为紧接 `ui_close` 的 `ui_open` 偶发「midscene runner 意外退出」）。现在只有当前子进程的退出才清状态、拒请求。

## [0.5.4] - 2026-12-16

### 新增

- `ui_pipeline` 支持 `dryRun`：只返回将要执行的命令与产物路径，不调用模型/浏览器、不落盘（triage 的一次 LLM 调用不再被误触发）。
- `ui_record` 跨进程可靠性：录制元数据落 `runDir/record.json`，正常 stop/close 删除；runner 重启后 `ui_status` 用 `recordOrphan` 提示「上次录制未收尾、视频可能已丢失」。
- 录屏产物统一命名 `<runId>.webm`（stop/close 时重命名），`ui_status` 新增 `activeRecording`。
- 测试：`tests/record.test.mjs`（跨进程 record.json 识别/清理；元数据逻辑抽成 `runner/record-meta.mjs`，避免 CI 拉起 runner），单测 75/75。

### 修复

- 录屏目录此前用 `join(ensureRun(), "video")` 拼成相对路径，会被写到 runner 工作目录而不是 `_tmp/midscene_run/<runId>/video`。

## [0.5.3] - 2026-12-16

### 新增

- feat: 设置页只读红线独立区块 + 正则校验 + 守护层实时读规则 (#23)


### 修复

- 只读红线改为**调用时实时读取**：此前 `buildUiTools` 在 apply 时把 `blockedUrlPatterns` 快照成常量，设置页改完不重载插件不生效，与「立即生效」的说明不符。

### 新增

- 设置页把「只读红线」提为独立区块（原折叠在「高级」里）：逐行正则校验（非法行即时报错并阻止保存）、规则条数与默认值提示、`ui_open`/`ui_login` 的拦截口径说明。
- `tests/rules.test.mjs`：`patternList` 默认回落、字符串转 RegExp、自定义规则覆盖默认（72 单测）。

## [0.5.2] - 2026-12-16

### 修复

- fix: 工作区内相对 outPath 被误拒（withinRoot 按宿主 cwd 解析） (#21)


## [0.5.1] - 2026-12-16

### 新增

- feat: ui_status 摘要与 ui_report 取证字段（failures/video） (#19)

### 修复

- fix: release.mjs 在 squash 合并后对齐 main（不再 ff-only） (#18)


### Added

- `ui_status` 增加 `stats`（calls/okRate/p95/fail）、`recent`（最近 5 条动作摘要）与 `lastVideo`；解析与聚合逻辑抽到 `lib/actions.mjs`，`scripts/stats.mjs` 复用同一实现。
- `ui_report` 增加 `failures`（actions.jsonl 里 ok=false 的明细，最多 20 条）与 `video`（`ui_record stop` 产出的录屏路径）。
- `ui_record stop` 把视频路径写入 actions.jsonl 与状态，close 之后 `ui_report` 仍能找回。

### Changed

- `scripts/stats.mjs` 改为从 `lib/actions.mjs` 导入 `parseActions`/`percentile`/`summarize`（行为不变，`emptyTool` 一并导出给跨轮合并用）。

## [0.5.0] - 2026-12-16

### 新增

- feat: ui_pipeline 工具（triage/eval/evidence） (#16)


### Added

- **`ui_pipeline` 工具**：把 `pipelines/` 的三个脚本接进工具面——`triage`（按问题描述分类诊断 + 探查计划）、`eval`（跑 golden 场景）、`evidence`（按选择器截图 + 探针 JSON），产物默认落 `_analysis/midscene/pipelines/`，复用当前会话的模型配置（内联/ env 文件），`out` 与目标地址受工作区红线约束。工具面 19 UI + 2 命令 = 21。
- `RunnerBridge.childEnv()`：runner 与 pipeline 子进程共用同一套环境构造，避免两处漂移。

### Fixed

- `pipelines/eval.mjs` 在 Windows 上把 `new URL(...).pathname` 当路径用，`readFileSync` 报 `D:\D:\...\%E5%...`（ENOENT）；改用 `fileURLToPath`。
- `ui_pipeline` 对 `triage/evidence` 的 `url` 复用只读红线校验；`evidence` 明确要求 `selector`（`anchor` 只负责滚动定位）。

## [0.4.4] - 2026-12-16

### 修复

- fix: launch browser with --no-proxy-server (system proxy broke ecloud) (#14)


### Fixed

- **浏览器启动加 `--no-proxy-server`**：系统代理会把 ecloud.10086.cn 路由到本地代理，`ui_open` 报 `net::ERR_EMPTY_RESPONSE`（与 `scripts/ec_session.py` 的同类修复对齐）。

## [0.4.3] - 2026-12-16

### Fixed

- **会话工作区解析补上 `workingDirectory.ensure(agent)`**（官方 fs/subprocess 工具同款路径）：此前只读 `session.header.cwd` + `workingDirectory.get`，在未注册 projection 的会话里解析不到，runner 会静默落宿主 `process.cwd()`（profile 目录），证据与记录悄悄写到 `~/.dsh/profiles/…/_tmp/`。现在优先 `ensure(agent)`，其次会话投影字段。
- 解析不到工作区时不再兜底：非控制类工具返回 `E_WORKSPACE_UNKNOWN` 并说明原因，避免"不报错但落错目录"。
- `ui_close` 结束会话后先停 runner 再重绑工作区（此前进程仍在，下一次调用被 `E_WORKSPACE_MISMATCH` 拦住，必须先杀进程）。

### Added

- `npm run secure:env`：收紧模型凭据文件权限（Windows 用 `icacls` 关闭继承、只保留当前用户；POSIX `chmod 600`）。`loadModelEnv` 在非 Windows 上也会尽力自动收紧。
- `tests/tools.test.mjs`：断言工具面 18 UI + 2 命令 = 20，防止工具名/数量漂移。

### Docs

- README 补「工作区要求」与 `secure:env` 用法；`docs/compatibility.md` 增加 0.4.3 行与两项冒烟检查。

## [0.4.2] - 2026-12-16

### Fixed

- **跨工作区死锁**：`ui_close` / `ui_status` 不再经过工作区门禁与模型解析，切到别的工作区后可先用 `ui_close` 解锁再重开（此前两者都被门禁拦住，只能杀进程）。
- `ui_status` 在跨工作区时不再抛错，改为返回 `workspace` / `sessionWorkspace` / `mismatch` 供调用方决策。

### Security

- `ui_act` / `ui_tap` / `ui_input` 执行后复核 `page.url()`，进入红线地址（金额/订单/退款/导出类）时返回 `E_BLOCKED_URL_AFTER_ACTION`，不再静默放行。
- `ui_upload.files`、`ui_screenshot.outPath`、`ui_record.outDir` 限定在当前工作区内，越界返回 `E_INVALID_INPUT`。
- `engines.dsh` 收紧为 `>=0.3.0-rc.2 <0.4.0`：DSH 升级后不再静默加载，需按 `docs/compatibility.md` §4 冒烟后再放宽。
- 说明：`MIDSCENE_MODEL_*` 环境变量本身即可直读（作业进程继承），无需 env 文件；env 文件仅作兜底。

### Docs

- `docs/compatibility.md` 工具面数量 19 → 20。


## [0.4.1] - 2026-12-16

### 修复

- `ui_act` 首次动作抛错、或结果明确声明零动作时，自动带「当前 URL + 可见文本摘要」重试一次；成功返回带 `note`，最终失败仍抛原始错误。
- 失败动作也写入 `actions.jsonl`（`ok:false`、`retried`、`error`、截图），会话审计不再漏失败步骤。
- 纯逻辑抽到 `runner/lib/act-heal.mjs`，单测 +6（总数 63）。

## [0.4.0] - 2026-12-16

### 新增

- 新增 `ui_upload` 工具：向页面上传文件（`prompt` + `files[]` 绝对路径）。先挂 `filechooser` 监听再点击上传入口，避免错过选择框；无文件框时回退首个 `input[type=file]` 的 `setInputFiles`；本地校验文件存在，缺失直接 `E_INVALID_INPUT`。工具面 19 → 20（18 UI + 2 执行）。

### 工程

- `scripts/release.mjs` 生成 `## [X.Y.Z]` 段落时兼容 CRLF 检出（此前 Windows 上插入失配，导致 `compat-check` 报 `FAIL version in CHANGELOG`）。
- `docs/compatibility.md`、`scripts/compat-check.mjs`、`.github/release_template.md`、发行策略（同日同主题合并、不发 npm）并入本版说明。

## [0.3.3] - 2026-12-16

### 修复

- 设置页「DSH 已配置模型」的模型下拉在自定义 provider 下显示空白：改为优先 `remote.models.catalog()`（与模型选择器同源），失败再退 `discoverModels`，2 秒无结果降级为手填；`inject` 补 `remote.models`。

### 工程

- `scripts/release.mjs` 适配受保护 `main`：改走 `release/vX.Y.Z` 分支 + PR + 轮询 `statusCheckRollup` + squash 合并。
- 新增 `docs/compatibility.md`（DSH 兼容矩阵）与 `scripts/compat-check.mjs`（CI 可跑的插件侧契约检查）。

## [0.3.2] - 2026-12-16

### Fixed

- 设置页「复用 DSH 已配置模型」的 provider 下拉为空：官方模型页把 `llm/listProviders`（运行态已注册）与 `llm/listConfigurableProviders`（配置里声明的，`ydy-deepseek` 这类自建 provider 只在这里）拼起来用，插件此前只读前者。
- client 半身的 `inject` 补 `remote`（只有 `remote.llm` 时拿不到 `ctx.remote`），并在取不到目录时在页面显示原因，不再静默降级成手填。
- 模型目录为空时也回退成文本输入，避免出现选项为空的死下拉。

## [0.3.1] - 2026-12-16

### Added

- 设置页「模型来源」三选：**复用 DSH 已配置模型**（provider/model 下拉）、**自定义模型**（页面直填 Base URL/模型名/密钥/族别）、**env 文件**（高级）。
- Host 端 `modelEnvFrom()` / `inferFamily()`：把设置解析成 `MIDSCENE_MODEL_*` 内联注入 runner；anthropic/google 协议与非视觉模型在调用前拒绝（`E_MODEL_PROTOCOL` / `E_MODEL_NOT_VISION`）；复用失败自动回退 env 文件并在结果里带 `note`。
- `tests/model.test.mjs`（13 个用例：族别推断、三模式、协议/视觉拒绝、未声明 input 放行、configEditor 行挑选与合并）。

### Changed

- 复用 DSH 模型改为两级读取：先 `config` 服务（`resolveConfigByPackage`），拿不到时用 `configEditor.configuration()` 读同一份 provider 配置——profile 层插件拿不到 app 层的 `config` 服务（实测 `ctx.get('config')` 为 undefined，硬 inject 会让插件 pending），这样无需 env 文件也能复用。
- 「未声明 input 的模型」不再误判为非视觉（SyncedConfig 的 models 常不带 input）。
- 解析失败的 `note` 现在同时拼进 `summary`，调用方一眼能看到「这次走的是 env 文件」。

- 用户不再需要理解或编辑 env 文件：默认在页面里选 DSH 里已配好的 provider+model 即可。
## [0.3.0] - 2026-12-16

### Added

- 设置页（`client.js` + `settings.section`，id=`midscene`）：可直接编辑 `runnerPath`、`envFile`、`blockedUrlPatterns`；写入走 `ctx.configForms`（revision-fenced，保存一次、离开即丢弃草稿）。
- Host Config 契约（Schemastery，三个字段 `.volatile()`）：改动立即生效——guard/`ui_open` 用最新红线正则，env 文件下次拉起 runner 时重读，runner 入口变化会重启 runner。
- `configValue()`/`patternList()` 导出与 `tests/config.test.mjs`（42 个单测）。

### Changed

- `apply()` 每次 UI 调用前调用 `bridge.useSettings(...)`，读取 volatile 配置的当前值。
- Schemastery 改为「裸导入 → profile 副本」的降级加载：以目录 link 安装时不再因解析失败而无法加载；两者都不可用时 Config 为 undefined，工具照常工作、设置页提示不可用。

## [0.2.3] - 2026-12-15

### Added

- `scripts/stats.mjs`（`npm run stats`）：从 `actions.jsonl` 汇总调用量、成功率、p50/p95 延迟与失败分布，`--json` 输出机器可读结果；`tests/stats.test.mjs` 覆盖解析、分位、汇总与跨轮合并。
- `index.d.ts` 声明文件：导出 `apply`、`RunnerBridge`、`buildUiTools`、`buildExecTools`、`blockedUrlReason` 等，`package.json` 增 `types` 与 `files` 项。
- 运行指标段（README「运行指标」、USAGE 4.5）。

### Changed

- 详情渲染核实结论记入 `docs/VALIDATION.md`：以 asar 源码为准，`meta.detail` 为相对包根的路径、图片按文档相对路径解析；GUI 内实际渲染因登录墙未能目视复核，已标注未复核项。

## [0.2.2] - 2026-12-15

### Changed

- `meta.detail` 修正为真实文件路径（`docs/DETAIL.md` / `docs/DETAIL.zh.md`），此前写的是散文，插件详情区块会把它当文件名而报错。
- `locale` 的 `meta.description` 收敛为「能力 + 用法 + 数据外发」三句，长文移入 DETAIL。
- npm 包 `files` 字段改为精确白名单：排除 `runner/node_modules`（`npm pack` 从 12,851 文件/36MB 降到 200 文件以内）。

### Added

- `docs/DETAIL.md`、`docs/DETAIL.zh.md`：详情页正文（严格单行图片，符合 DSH 详情文档规范）。
- `docs/preview.svg`：640×300 无文字预览图。
- `docs/USAGE.md`、`docs/USAGE.en.md`：安装、四条工作流、pipelines、证据目录、故障排查。
- `docs/VALIDATION.md`：按版本记录验证环境与场景。
- `README.en.md`：英文入口。

## [0.2.1] - 2026-12-15

### Added

- `DSH_MIDSCENE_DISABLE=1` 熔断：设为 `1` 时不注册任何 `ui_*` 工具（`exec_ps`/`exec_http` 保留），用于模型额度异常或页面突发风险时快速止血。
- `actions.jsonl` 每条记录带自增 `seq`，跨 open/close 同一 runDir 内连续；截图计数独立为 `shotSeq`，不再与动作序号共用。

### Changed

- README 补充：`ui_open` 的 `headless:false` 即“有头运行”，与 `ui_record` 可组合完成有头录屏。

## [0.2.0] - 2026-12-15

首个「可交付内网分发」版本：在 0.1.0 之上补齐确定性操作工具、分发元数据与合规声明。

### Added

- 4 个即时操作工具：`ui_tap`（直接点击）、`ui_input`（直接输入）、`ui_boolean`（是/否判定）、`ui_switch_tab`（切标签页并接管后续操作）；工具面从 13 个 UI 工具增至 17 个，合计 19 个工具。
- `NOTICE`（Playwright Apache-2.0 等第三方归属）、`SECURITY.md` 增加「数据外发」说明、`author` 字段。

### Fixed

- `ui_input` 调用的 `agent.input()` 签名：v1.20 正式形式是 `input(locatePrompt, { value })`，两参旧重载会颠倒参数导致输入落空。

## [Unreleased]

## [0.7.3] - 2026-12-18

### Fixed

- 设置页首次加载崩溃：`remoteProviderList` 返回时调用未声明的 `setRemoteError`，触发 `ReferenceError` 并中断渲染；补齐状态声明与提示条（`role="alert"`）。
- 模型下拉对自建 provider（如 `ydy-deepseek`）永远空白：`discoverModels` 的首参被写死为 `llm-pi-ai`，现改为取该 provider 的 `settingsNs`（来自 `listConfigurableProviders`）透传；模型列表请求失败时页面显示原因而非静默空白。
- provider 目录请求补 `.catch`：`ctx.remote.llm` 不可用或远端异常时降级为手填并提示，不再产生 unhandled rejection。

### Docs

- `docs/code-review/full-review-20261218.md` 增补 §7（client.js 评审 C1–C18，含已修/待修状态）。

### Changed

- `scripts/integration.mjs` 本地用例改为 `act → tap → assert`：`act` 的“成功”只是模型自述，弱模型可能只描述不点击；用 `tap` 做确定性点击后再断言，避免 CI 因模型波动误报。
- README 增加「演示」段与实测截图，并写明 `ui_act` 的这一可靠性边界。

### Added

- `tests/` 单测（策略闸、工具面、env 解析），接入 GitHub Actions。
- 安全闸抽到 `lib/policy.mjs`，`index.js` 只做 I/O。
- 3 个登录工具：`ui_login`（填三框 → 真实点击协议 → 点登录 → 四态判定）、`ui_login_code`（验证码重试）、`ui_login_state`（导出 storageState 免登录复用）。
- `ui_status`（会话/模型/浏览器状态）与 `ui_report`（HTML 报告、截图清单、actions.jsonl 路径）；UI 工具共 13 个。
- CLI 备用入口 `scripts/midscene-cli.mjs`（12 子命令，复用同一 runner，JSONL 协议）。
- 文档与技能：`ARCHITECTURE.md`（三层结构/runId/安全/失败模型）、用户级技能 `~/.dsh/skills/midscene-ui/SKILL.md`（四档用法）。
- 框架适配（P1）：工作区改由会话上下文驱动（`ctx.workingDirectory` → `DSH_MIDSCENE_WORKSPACE`，runner 首次命令锁定，变更报 `E_WORKSPACE_MISMATCH`）；`ui_open` 增加 `guidance` 系统提示片段（`TOOL_COMPUTER_USE` 槽位）；只读红线迁到宿主侧 `ctx.tools.guard`（非 http(s)、命中红线在触达浏览器前拒绝），新增 `blockedUrlReason` 与 8 条单测。
- 开放分发整改（B1–B4）：新增 `scripts/setup.mjs`（runner 依赖安装 + Chrome 探测，`--check` 只查）与 `E_RUNNER_DEPS_MISSING` 预检；`cordis.patch.yml` 移除全部本机绝对路径；`runnerPath` 改由插件自身目录推导；`workspace` 解析优先会话 header `cwd`；Chrome 缺失映射 `E_CHROME_MISSING`；`npm run setup` 入口；`tests/packaging.test.mjs`。
- 本地 CI 等价脚本 `scripts/ci.mjs`（`npm run ci`：语法 + 单测 + 清单 + workflow 静态检查，可选 actionlint）与集成测试 `scripts/integration.mjs`（`npm run test:integration`：本地静态页 + example.com，结果落 `_analysis/midscene/itest/`）。
- GitHub Actions 增加 `integration` job：配置 `MIDSCENE_MODEL_*` secrets 时在 ubuntu 上跑本地静态页场景（`chromium` channel），未配置则跳过。
### Fixed

- 重载后证据目录落到 profile 目录：`workspaceOf` 优先读会话 header `cwd`（`ctx.workingDirectory.get` 在未注册 projection 时返回宿主默认目录）。

- 每轮评审 P1/P2 修复：子进程 stdin 监听 `error`（P1-1）、`stop()` 拒绝全部在途调用并优雅退出（P1-2/P2-5）、`blockedUrlPatterns` 启动前预校验（P2-1）、`status` 在 `persistentProfile` 下正确报 `running`（P2-2）。
- runner 收到 SIGTERM/SIGBREAK/SIGINT 时关闭浏览器，避免 Chrome 孤儿进程。

- `ui_act.timeoutMs` 真正生效（host 侧 5–100s）；`exec_http` 重定向前释放响应体；`ui_open` 参数变化时报 `E_INVALID_STATE` 不再静默忽略；`ui_open` 首帧截图空白（goto 后等 networkidle + 800ms）。
- `ui_close` 现在会真正关闭浏览器/runner（未打开返回 `E_INVALID_STATE`）；`ui_act.timeoutMs` 收敛 5–100s 并透传；`exec_http` 去掉 body-cancel 表达、`data.requestMethod` 反映 302 后方法；删除 `ui_act` 重复定义；`apply()` 形参改名避免与工具配置同名。
- `exec_http` 的 `method` 改为可选（默认 GET），`data.requestMethod` 返回最终请求方法（303 后降为 GET；不再依赖 Node fetch 不存在的 `resp.request()`）。
- `ui_close` 在 `chromium.launch()` 路径上同样关闭 browser（修 5 个残留 headless chrome）；未 open 时 `ui_act` / `ui_screenshot` 抛 `E_INVALID_STATE` 而不是裸 `Error`。
- 每条命令重建的报告文件增长到 128MB 且堆在 `_analysis/`：`MIDSCENE_RUN_DIR` 改指向 `_tmp/midscene_run/<runId>/midscene/`，报告、日志、缓存全部随 run 回收（单条失败命令约 24.5MB）。
- 失败无原因：`textRenderer` 统一在渲染尾部追加 `error: <class>: <message>` 行；`ui_act` 失败 summary 带原始异常前 160 字。
- `act` 点灰置项时跑满 20 轮规划周期才报错：桥把该错误归类为 `E_ACT_STUCK` 并附“目标可能是灰置/不可交互元素”的提示。

## [0.1.0] - 2026-12-15

### Added

- 11 个 UI 工具：`ui_open`、`ui_act`、`ui_assert`、`ui_query`、`ui_screenshot`、`ui_tabs`、`ui_record`、`ui_login`、`ui_login_code`、`ui_login_state`、`ui_close`。
- 2 个执行工具：`exec_ps`（命令白名单）、`exec_http`（GET/HEAD + 主机白名单）。
- 桥接层 `runner/bridge.mjs`（stdio JSON Lines），模型配置走 `~/.dsh/secrets/midscene-model.env`，不污染宿主环境。
- 金额类 URL 拦截（`/order`、`/pay`、`/refund`、`/billing/export`）。
- 每次调用落 `actions.jsonl`、截图与报告路径，便于复核。
- `ui_act`/`ui_assert` 按单次会话使用 runner，严格区分 `runId`，防止跨会话误用。
