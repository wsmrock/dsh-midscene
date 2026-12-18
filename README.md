# dsh-midscene

[![CI](https://github.com/wsmrock/dsh-midscene/actions/workflows/ci.yml/badge.svg)](https://github.com/wsmrock/dsh-midscene/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![node](https://img.shields.io/badge/node-%5E22.19.0%20%7C%7C%20%3E%3D24-brightgreen)
![dsh](https://img.shields.io/badge/DSH-%3E%3D0.3.0--rc.2-blueviolet)

把 [Midscene.js](https://midscenejs.com) 封装成 DeepSeek Harness 的本地插件：用自然语言让 agent「看屏、点、输、断言、取数」，并把每一步的截图、报告、动作日志留在本地，便于复核。

它不是另一个浏览器自动化框架——浏览器与模型都由你自己提供：插件只负责把 Midscene 接到 DSH 的工具面上，外加命令白名单与接口白名单两道安全闸。

## 特性

- **自然语言操作**：`ui_act`、`ui_assert`、`ui_query` 直接吃中文指令，不需要写选择器。
- **语义 + 确定性**：`ui_act` 跑复杂流程，`ui_assert` 判真假，`ui_query` 取结构化字段，`ui_tabs` 带下标直接切页。
- **证据优先**：每次调用返回 `runId`、截图路径、报告路径；完整动作落 `_tmp/midscene_run/<runId>/actions.jsonl`。
- **安全闸**：`exec_ps` 只放行项目脚本与只读命令；`exec_http` 只发 GET/HEAD 且限两个域名；`ui_open` 默认拦截金额类路径。
- **密钥隔离**：模型地址与密钥在调用时解析（复用 DSH 模型走凭据服务，或设置页自定义字段），只注入 runner 子进程，不写宿主环境。
- **零运行时依赖**：DSH 侧不依赖任何 npm 包；`@midscene/web` 与 Playwright 只在 runner 目录按需安装。

## 演示

一次典型的「点一下、断言、留证」调用（对本地静态页，`node scripts/integration.mjs --only local` 的真实产物）：

```text
ui_open  { url: "http://127.0.0.1:xxxx/" }        → title: 插件集成测试页
ui_tap   { prompt: "点我按钮" }                    → 页面出现「已点击」
ui_assert{ assertion: "页面中可见文字「已点击」" }  → pass
ui_screenshot { outPath: "_analysis/midscene/itest/local-page.png" }
```

![本地静态页实测截图](docs/images/demo-local-page.png)

注意：`ui_act` 是否真正点中，取决于模型；弱模型可能只"描述"不点击并返回成功。关键流程请用 `ui_tap`/`ui_input` 做确定性操作，再用 `ui_assert` 复核——上面的用例就是这么写的。

## 安装

前置：Node 22.19+（或 24+）、本机 Google Chrome、一个支持视觉的模型 key。

```bash
# 1) 装 runner 依赖（@midscene/web + Playwright），顺带检查 Chrome
node scripts/setup.mjs            # 只想检查不安装：node scripts/setup.mjs --check

# 2) 写模型配置（见下一节）

# 3) 在 DSH 会话里安装插件（日常用 Release .tgz；目录 link 仅开发用）
plugin_manager install_bundle <本目录绝对路径>
```

> 日常使用请装 GitHub Release 里的 `dsh-midscene-<版本>.tgz`；`link:` 指向开发目录，仓库移动/重命名/换机即失效。

> **工作区隔离提醒**：以 `link:` 方式开发时，插件目录就位于工作区内（如 `plugins/dsh-midscene/`）。`link:` 安装**不会**自动把它写进你项目的 `.gitignore`——提交前确认 `<workspace>/.gitignore` 含 `plugins/` 或 `plugins/dsh-midscene/`，避免把插件仓库混进业务仓库；换工作区调用 UI 工具会被 `E_WORKSPACE_MISMATCH` 拒绝（先 `.gitignore` 对齐、再 `ui_close()` 重开）。

插件是标准的 DSH bundle 包（`package.json` 的 `dsh.bundle.patch` 指向 `cordis.patch.yml`）：安装后在「设置 → 插件」里能看到 `midscene`，工具面自动出现 25 个工具（23 个 UI 工具 + 2 个执行工具）。配置里不需要写任何本机绝对路径——`workspace` 取会话工作目录、`runnerPath` 由插件自身目录推导。

> `workspace` 解析顺序：会话 header 的 `cwd` → `ctx.workingDirectory.get(session)` → 配置里的 `workspace` → 宿主 cwd；证据默认落 `<workspace>/_tmp/midscene_run/<runId>/`。

### 升级（自用场景，无 npm）

本插件**不发布 npm**，升级走 GitHub Release：

1. 下载最新 `dsh-midscene-<版本>.tgz`（或直接拉本目录）。
2. 「设置 → 插件」停用旧版 → 卸载 → 用新包 `plugin_manager install_bundle` 安装 → 刷新页面（F5）。
3. 跑一次 `ui_status`，核对 `version` 与工具数；DSH 版本变化时按 [docs/compatibility.md](docs/compatibility.md) §4 冒烟。

> 没装 Chrome 时 `ui_open` 会报 `E_CHROME_MISSING`：装 Google Chrome，或设置 `DSH_MIDSCENE_CHROME_CHANNEL=chromium` 后执行 `npx playwright install chromium`。

## 本地验证（CI 等价 + 集成测试）

- 发布内容自检：`node scripts/check-pack.mjs`（CI 同款；校验 `files` 白名单、夹带项与空文件，0.6.5 的 fixtures 漏包事故就是它要防的）。

```bash
npm run ci                # 与 GitHub Actions 同款检查（12 项）：语法 + 单测 + 清单 + workflow / 发布流程静态检查 + 打包内容 + 兼容性
npm run test:integration  # 真开浏览器跑两步：本地静态页（离线可用）+ example.com（需联网）
```

- `npm run ci` 逐项输出 PASS/FAIL，全绿退出码 0；装了 `actionlint` 时额外校验 workflow 语法（没装则跳过并提示）。GitHub CI 直接执行同一个 `scripts/ci.mjs`，本地与 CI 不再各写一套。
- 单测包含设置面板的纯逻辑（`tests/client-model.test.mjs`：正则校验、草稿合并、变更 ops 的 set/unset），不需要浏览器或模型调用。
- 集成测试要求：模型已配置（设置页选好 provider/model，或 env 文件存在）、本机 Chrome（或 `DSH_MIDSCENE_CHROME_CHANNEL=chromium` + `npx playwright install chromium`）。每次跑消耗少量模型调用，结果落 `_analysis/midscene/itest/itest-<时间戳>.json`。
- GitHub Actions 只有仓库有远端后才会真正执行；本地这组命令覆盖了它的全部检查项，并额外跑一个真浏览器集成场景（CI 的 integration job 未配 secrets 时自动跳过）。

## 配置模型

在 **设置 → Midscene UI → 模型来源** 里三选一（默认「复用 DSH 已配置模型」）：

| 模式 | 怎么填 |
| --- | --- |
| 复用 DSH 已配置模型 | provider / model 两个下拉；地址取自 DSH 的模型配置（优先 `config` 服务，取不到时经 `configEditor` 读同一份配置），密钥经 DSH 凭据服务解析 |
| 自定义模型 | 在页面直接填 Base URL、模型名、密钥、族别（自动推断，可手选） |
| env 文件 | 指向含 `MIDSCENE_MODEL_*` 的文件（高级通道） |

模型必须支持视觉：复用 DSH 时，声明了非视觉 input 的模型、anthropic/google 协议的 provider 会被直接拒绝（`E_MODEL_NOT_VISION` / `E_MODEL_PROTOCOL`；未声明 input 时放行，交给运行时按真实能力报错）。复用解析失败会自动回退 env 文件，结果里带 `note` 说明；设 `DSH_MIDSCENE_DEBUG=1` 时解析决策写 `_tmp/midscene-model-resolve.log`。`ui_status` 的 `model.ready` 为 true 即可用。

env 文件里放的是明文密钥：Windows 上建议执行一次 `npm run secure:env`（用 `icacls` 关闭继承、只保留当前用户），POSIX 上插件加载时会自动 `chmod 600`。

## 工具面

| 工具 | 作用 | 关键参数 |
| --- | --- | --- |
| `ui_open` | 启动/接管浏览器并可选导航 | `url`、`headless`、`storageStatePath`、`persistentProfile`、`cdpEndpoint`、`viewport` |
| `ui_act` | 自然语言动作 | `prompt`、`deepThink`、`back`、`timeoutMs`（5–100s） |
| `ui_tap` | 即时点击（不规划，比 act 快） | `prompt`、`deepLocate` |
| `ui_input` | 即时输入文本 | `prompt`（目标输入框）、`value`、`sensitive`（密码/密钥置 true，回显与日志打码） |
| `ui_upload` | 上传文件（先等文件框再点，无框回退 `input[type=file]`） | `prompt`（上传入口）、`files`（绝对路径数组）、`timeoutMs` |
| `ui_boolean` | 判定是/否，返回 true/false | `prompt` |
| `ui_assert` | 断言页面满足描述，失败附截图 | `assertion`、`retries` |
| `ui_query` | 按字段抽取结构化数据 | `demand`、`domIncluded` |
| `ui_status` | 会话与模型状态：`model.ready/missing`、浏览器、当前页、runId、`runner`（生效路径 / 来源 default·config / 校验结果）；`stats`（调用数/成功率/p95）、`recent`（最近 5 条动作）、`lastVideo`；`activeRecording`，以及 `recordOrphan`（上次录制没收尾时提示视频可能已丢失） | — |
| `ui_report` | 取本次会话 HTML 报告、截图清单、actions.jsonl 路径；`failures`（失败动作明细）、`video`（录屏文件）；`prune:true` 清理（删 HTML 报告、截图只留 `keep` 张，默认 20） | `prune`、`keep` |
| `ui_probe` | DOM 探针：按 selector 返回 text/disabled/title/aria-label/可见性/坐标/颜色 + 悬停 tooltip + `allInView`，替代手写 JS 取证 | `selector`、`limit`、`hoverTooltip` |
| `ui_network` | 网络取证：汇总本次 run 的请求数、4xx/5xx 与失败请求、最慢 5 条；`save:true` 时把完整列表写到 `<runId>/network.json` | `save` |
| `ui_failures` | 失败台账：读 `_analysis/midscene/failures.jsonl`，按天窗口（默认 7）返回失败总数、按 errorClass / 工具分组与最近明细 | `days`、`limit` |
| `ui_stats` | 运行统计：聚合最近 N 天（默认 7）actions.jsonl，返回调用数、失败率、p50/p95 与按工具分布；`save:true` 写 `_analysis/midscene/stats.json` | `days`、`save` |
| `ui_pipeline` | 跑内置流水线：triage 诊断 / eval golden 评估 / evidence 截图取证 | `pipeline`、`url`、`problem`、`out` 等 |
| `ui_screenshot` | 截图到指定目录 | `outPath`、`fullPage` |
| `ui_tabs` | 列出标签页；传下标则切换 | `index` |
| `ui_switch_tab` | 切到指定标签页并作为后续操作页 | `index` |
| `ui_record` | 录屏开关（open 前 start）；stop 或 close 时把视频重命名成 `<runId>.webm`，元数据落 `record.json`（正常收尾即删除） | `start` / `stop`、`outDir` |
| `ui_login` | 登录移动云 RAM 账号（默认读凭据文件），返回 `stage=captcha` + 验证码图 | `main`、`ramUser`、`password`、`storageStatePath`、`headless` |
| `ui_login_code` | 提交验证码答案；失败返回新验证码图 | `code`、`storageStatePath` |
| `ui_login_state` | 导出登录态 JSON，供 `ui_open({storageStatePath})` 免登录复用 | `outPath` |
| `ui_close` | 关闭浏览器与 runner（未打开时返回 `E_INVALID_STATE`）；`data` 为 `{closed:true,runId}` | — |
| `exec_ps` | 白名单命令 | `command`、`timeoutMs` |
| `exec_http` | 只读接口核对；`data.requestMethod` 为最终请求方法（含 302 后） | `url`、`method`（默认 GET）、`headers` |

所有工具返回统一壳：`{ ok, runId, durationMs, summary, screenshot?, reportPath?, error?, data }`。失败不抛异常，渲染时自动追加 `error: <class>: <message>` 行；`error.class` 取值如 `E_INVALID_STATE`、`E_INVALID_INPUT`、`E_BLOCKED_COMMAND`、`E_BLOCKED_URL`、`E_BLOCKED_URL_AFTER_ACTION`（act/tap/input 执行后页面进入红线地址）、`E_MODEL_NOT_CONFIGURED`、`E_ACT_STUCK`（act 跑满 20 轮规划仍未落地，目标多为灰置/不可交互项）；登录链路另见 `E_RISK_CONTROL`、`E_LOGIN_REJECTED`、`E_LOGIN_TIMEOUT`、`E_PASSWORD_RESET_REQUIRED`。

## 配置项

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `envFile` | `~/.dsh/secrets/midscene-model.env` | 模型配置来源；也可配 `env()` 引用。进程环境里已有的 `MIDSCENE_MODEL_*` 优先于文件 |
| `credFile` | `~/.dsh/secrets/ecloud-ram-<账号>.txt` | `ui_login` 默认凭据来源：优先 `DSH_MIDSCENE_CRED_FILE`，否则取 secrets 目录下首个 `ecloud-ram-*.txt` |
| `blockedUrlPatterns` | `['/order','/pay','/refund','/billing/export']` | 打开/登录前由 `ctx.tools.guard` 校验；`ui_act`/`ui_tap`/`ui_input` 执行后再复核一次 `page.url()`，命中返回 `E_BLOCKED_URL_AFTER_ACTION` |
| `loginHosts` | `[]` | `ui_login` 允许填凭据的登录页 host，默认 `ecloud.10086.cn`；越界报 `E_BLOCKED_LOGIN` |
| `allowPrivateHosts` | `false` | 默认拒绝 `localhost`/`127.*`/`10.*`/`172.16-31.*`/`192.168.*`/`169.254.*`/`::1`；确需访问本机页面时设为 `true`（防 SSRF 式内网探测） |
| `uploadHosts` | `[]` | `ui_upload` 只允许上传到这些站点（host 精确匹配）；默认空=一律拒绝，避免把本地文件外发给任意站点 |
| `allowedHttpHosts` | `['ecloud.10086.cn','moma.cmecloud.cn']` | `exec_http` 域名白名单 |
| `timeoutMs` | `100000` | 单次 UI 调用上限；执行工具固定 120000 |
| `runRetention` | `{ maxRuns: 50, maxMB: 500 }` | 运行目录保留策略：超出 `maxRuns` 的旧 run 只删 `midscene/`、`screenshots/`、视频（保留 `actions.jsonl` 供统计）；总体积超过 `maxMB` 时从最旧整删；当前 run 永不删 |
| 环境变量 `DSH_MIDSCENE_DISABLE` | 未设置 | 设为 `1` 时不注册任何 `ui_*` 工具（应急熔断），`exec_ps`/`exec_http` 保留 |
| 环境变量 `DSH_MIDSCENE_CHROME_CHANNEL` | `chrome` | 浏览器通道：`chrome` / `msedge` / `chromium`（仅 Chromium 系；Edge 于 2026-12-17 实测可用） |
| 环境变量 `DSH_MIDSCENE_RUN_RETENTION` | 同上 | 以 JSON 覆盖 `runRetention`，如 `{"maxRuns":20,"maxMB":300}` |

### 设置页（0.3.1）

插件自带一个 client 半身（`client.js`），在 **设置 → Midscene UI** 注册一个设置页，可直接改：

| 字段 | 说明 |
| --- | --- |
| `modelMode` | 模型来源：`dsh`（复用 DSH 模型，默认）/ `custom`（页面直填）/ `envFile` |
| `dshProvider` / `dshModel` | 复用 DSH 时的 provider 与模型 id；留空=跟随当前默认模型 |
| `customBaseUrl` / `customModel` / `customApiKey` / `customFamily` | 自定义模式的四项，页面直接填写 |
| `runnerPath` | 排障用高级项，**一般留空**：留空=插件自带 `runner/bridge.mjs`；相对路径按会话工作区解析；必须是 `.mjs/.js` 文件，坏值报 `E_RUNNER_PATH_INVALID`。改动会在下次调用时重启 runner（浏览器会话丢失） |
| `envFile` | 模型 env 文件路径；下次拉起 runner 时重读，无需重启 |
| `blockedUrlPatterns` | 独立「安全：只读红线」区块，每行一个正则源码；逐行校验，非法行阻止保存；保存后下一次工具调用生效（守护层实时读取，无需重载） |

复用 DSH 模型的 provider/model 下拉来自 `ctx.remote.llm.listProviders()` / `discoverModels()`；远端不可用时自动降级为文本输入。

保存走 `ctx.configForms`（Host 端 SettingsForms 的 revision-fenced 通道）：写一次、离开页面即丢弃草稿，与官方插件设置页同一约定。字段在 Host 端声明为 `.volatile()`，因此改完无需重载插件。

> 说明：以「目录 link」方式安装时，Host 端 Schemastery 会退回 `~/.dsh/profiles/*/node_modules` 下的副本加载；若 profile 里没有该包，设置页显示「配置未暴露」，但工具照常可用。

## 架构

```
DSH 宿主进程
 └─ index.js（Host-only 插件，零依赖）
├─ 25 个工具（23 UI + 2 执行）
     └─ RunnerBridge（stdio JSON Lines，串行，单 runner）
          └─ runner/bridge.mjs（子进程，cwd=会话工作区，经 DSH_MIDSCENE_WORKSPACE 传入）
               ├─ @midscene/web 的 PlaywrightPageAgent
               ├─ 自管 Chrome / connectOverCDP / storageState
               └─ 证据：_analysis/midscene/<runId>/{Screenshots,Report}
```

- 子进程环境只带从 `envFile` 读到的 `MIDSCENE_MODEL_*`，宿主环境保持干净。
- 一个插件进程只跑一个 runner；`open` 建会话，`close` 销毁，跨调用 `runId` 不变，避免误接错页面。
- `ui_act` 的 `timeoutMs` 收敛到 5–100s，未传取配置；`ui_close` 未打开会话时返回 `E_INVALID_STATE`。
- client 半身（`client.js`）只做设置页：经 `ctx.configForms` 读写本行 volatile 配置，不接触浏览器与模型。

## 安全模型

细节见 [SECURITY.md](SECURITY.md)：命令白名单、接口白名单、金额页拦截、密钥隔离、动作日志。红线在宿主侧由 `ctx.tools.guard` 执行（`ui_open`/`ui_login` 的 URL 仅 http(s)、不命中红线、默认拒绝本机/私网地址），浏览器与 runner 都不会触达被拒地址；runner 内的同名校验作为第二道防线保留。

0.6.0 起另有三条最小权限约束：**子进程环境白名单**（只透传 PATH/TEMP 等运行必需项与 `MIDSCENE_*`，不再继承宿主全部 env）、**输入打码**（`ui_input` 命中密码/密钥语义或 `sensitive:true` 时不回显明文）、**上传白名单**（`ui_upload` 默认禁止，`uploadHosts` 显式放行目标站点）。

## 站点级回归基线（发布门禁）

基线是「发布前必须全绿」的三站点断言集：example.com（IANA 多语言说明页）、iana.org/help/example-domains、playwright.dev。每个站点有 2 条门禁检查（assert/boolean）+ 1 条只记录的 query。

```bash
npm run baseline          # 约 30s，报告落 _analysis/midscene/baseline/<时间戳>/baseline.json
node baseline/run.mjs --headed   # 看屏幕调试
```

- 门禁失败退出码 1；scripts/release.mjs 默认先跑基线，失败直接中止发布（--skip-baseline 仅供离线调试）。
- 断言必须与语言/版权年份无关：example.com 会按语言返回 IANA 多语言页，不要断言英文标题。

## 开发

```bash
node --check index.js
node --check lib/policy.mjs
node --check runner/lib/env.mjs
node --check runner/bridge.mjs
node --test "tests/*.test.mjs"
```

- `npm test` 与最后一条等价；CI 在 Ubuntu/Windows × Node 22.19/24 上跑同样检查。
- 可靠性/性能基线：`node scripts/bench.mjs [--rounds 8] [--only fixture|external]` 反复 open+screenshot，输出 ok 率与 p50/p95，并写 `_analysis/midscene/bench-latest.json` 供前后对比（不进 CI，避免外网抖动误报）。
- 跑 golden 需要先 `npm install`（拉 `@midscene/web`、Playwright 与 Chromium）。
- 贡献流程见 [CONTRIBUTING.md](CONTRIBUTING.md)，版本记录见 [CHANGELOG.md](CHANGELOG.md)。
- 不装 DSH 也能用：`node scripts/midscene-cli.mjs <open|act|assert|ask|shot|tabs|record|login|login-code|status|report|close>`，把 runner 当常驻子进程，单次会话内可连续下命令（`--url/--prompt/--out/--code` 等参数）；底层协议与文档见 [runner/README.md](runner/README.md)。

## 目录结构

```
.
├─ index.js              # DSH 工具注册 + RunnerBridge
├─ lib/policy.mjs        # 纯函数安全闸（可单测）
├─ runner/               # 子进程：bridge.mjs、env.mjs、golden.mjs
├─ pipelines/            # 流水线模板（evidence / triage / eval）
├─ locale/               # 中英文显示名与描述
├─ assets/icon.svg       # 插件图标
├─ tests/                # node:test 单测
└─ .github/workflows/    # CI
```

## 夹具与失败台账

- `fixtures/*.html` 是自包含静态夹具（表单/表格/状态/标签页），`node scripts/integration.mjs --only fixtures` 可在不依赖外网的情况下跑通 input/tap/boolean/assert/query 全链路（实测 18.0s）。
- 每次工具失败会追加一行到 `<workspace>/_analysis/midscene/failures.jsonl`（含 tool/runId/errorClass/message/durationMs），用 `ui_failures` 按窗口查看与分组；被 guard 拦截的 `ui_open`/`ui_login` 也会记账。

## 运行指标

`npm run stats` 从 `actions.jsonl` 汇总调用量、成功率、p50/p95 延迟与失败分布，`--json` 输出机器可读结果；`--dir <runDir>` 只看单轮。实测 55 轮 196 次调用，成功率 96.9%，p50 3.0s / p95 12.4s（`ui_assert` 63%，其余 100%）。

类型面：包内附 `index.d.ts`，声明 `apply`、`RunnerBridge`、`buildUiTools`、`buildExecTools`、`blockedUrlReason` 等导出。

## 已知限制

- 只支持 Playwright 浏览器（Chrome/Chromium），不支持系统级桌面操作。
- 浏览器默认用本机 Google Chrome（`channel=chrome`），不自动下载 Chromium；无 Chrome 时设 `DSH_MIDSCENE_CHROME_CHANNEL=chromium` 并 `npx playwright install chromium`（约 150MB，离线预置 `PW_BROWSERS_PATH`）。
- 模型必须支持视觉；纯文本模型会报 `E_MODEL_NOT_CONFIGURED`。
- `ui_act` 尚无取消协议：调用超时后桥内可能仍执行完该步（结果不回传），以截图/报告为准。
- `exec_ps` 白名单只放行项目脚本与只读命令（`node scripts/*`、`git` 只读子命令、`rg`、`where`、`pytest`），`Get-Process`/`powershell -Command` 一类会被 `E_BLOCKED_COMMAND` 拒绝——需要进程快照时用宿主自带的 `pwsh` 工具。
- `ui_query` 由模型抽取，页面无内容或 `demand` 含糊时可能返回空数组；此时 `data.warning` 会提示，不要当成"页面确实没有数据"。
- `ui_tap` / `ui_input` / `ui_boolean` 是即时操作，不做多步规划；连续多步仍用 `ui_act`。
- 浏览器只覆盖 Chromium 系（Chrome 默认、Edge 经 `DSH_MIDSCENE_CHROME_CHANNEL=msedge` 实测可用），Firefox/WebKit 未验证也不承诺；`DSH_MIDSCENE_CHROME_CHANNEL` 只影响 `launch`，连 `cdpEndpoint` 时以外部浏览器为准。
- `ui_record` 必须 `start` 在 `ui_open` 之前（视频挂在浏览器 context 上）；`stop` 会校验视频是否真实落盘、`expectUrl` 是否与停录页面一致，不一致返回 `E_RECORD_MISSING`/`E_RECORD_MISMATCH`，但视频仍保留在 `outDir`。
- 运行目录默认只保留最近 50 个 run / 总计 500MB：瘦身时保留 `actions.jsonl`，因此 `ui_stats` 的历史统计不会因清理而断档；需要完整历史请调大 `runRetention` 或另存 `_analysis/`。
- `ui_open` 传 `headless:false` 即“有头运行”（与 `ui_record` 组合可录有头操作）；浏览器已打开时改这些启动参数会报 `E_INVALID_STATE`，需先 `ui_close`。
- 工具依赖会话工作区：Host 按 `workingDirectory.ensure(agent)` → 会话投影字段解析，解析不到时非控制类工具返回 `E_WORKSPACE_UNKNOWN`（不会退到宿主 profile 目录）；`ui_close` / `ui_status` 不受此限。

## 许可证

[MIT](LICENSE)
