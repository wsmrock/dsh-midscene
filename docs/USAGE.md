# Usage

面向“按目标跑一轮”的用法说明。工具与参数速查见 README「工具面」，本文只讲组合与踩坑。

## 1. 安装与首次配置

```bash
# 1) 安装依赖（一次性，约 200MB：Playwright + Midscene）
node plugins/dsh-midscene/scripts/setup.mjs

# 2) 配模型：设置 → Midscene UI，选「复用 DSH 已配置模型」，下拉选 provider + model 即可
#    （DSH 里没配过、或想用另一个端点时，选「自定义模型」直接填 Base URL / 模型名 / 密钥 / 族别）

# 3) 校验模型（读设置页保存后的同一个模型）
node plugins/dsh-midscene/runner/model-verify.mjs
```

`ui_status` 的 `model.ready` 为 true 即可开始。模型必须支持视觉：复用 DSH 模型时，声明了非视觉 input 的模型与 anthropic/gemini 协议的 provider 会被 Host 直接拒绝（`E_MODEL_NOT_VISION` / `E_MODEL_PROTOCOL`）；没声明 input 的模型放行，由运行时按真实能力报错。

三种模型来源（设置页「模型来源」）：

| 模式 | 用法 | 适用 |
| --- | --- | --- |
| 复用 DSH 已配置模型（默认） | 选 provider + model；地址取 DSH 配置（`config` 服务优先，取不到走 `configEditor`），密钥走 DSH 凭据服务 | 已经在本机 DSH 里配好模型 |
| 自定义模型 | 页面直接填 Base URL、模型名、密钥、族别 | 临时换端点、或没在 DSH 里配 |
| env 文件 | 指向含 `MIDSCENE_MODEL_*` 的文件 | 高级/脚本化场景；复用 DSH 失败时也会自动回退到这里 |

复用 DSH 时解析不到（未选、密钥缺失、协议不支持），本次调用会回退 env 文件并在结果里带 `note` 说明原因，不会让工具中断；`DSH_MIDSCENE_DEBUG=1` 可把解析决策写到 `_tmp/midscene-model-resolve.log`。

## 2. 四条典型工作流

### 2.1 只读页面探索（取证）

```
ui_open { url }
ui_query { demand: "提取左侧导航的每一项名称与是否置灰" }
ui_screenshot { outPath: "issues/<slug>/logs/nav.png" }
ui_report {}          # 拿 actions.jsonl 与 HTML 报告路径
ui_close {}
```

纪律：先 `ui_open` 到深链接；滚动在内的容器里用 `ui_screenshot` 指定元素截图；`ui_query` 返回空数组时看 `data.warning`，不要当成“页面确实没有”。

### 2.2 登录并复用会话

```
ui_login { storageStatePath: "_tmp/storage-state.json" }   # 返回 stage=captcha + 验证码图
# 读图得出算术答案后：
ui_login_code { code: "14", storageStatePath: "_tmp/storage-state.json" }
ui_open { url, storageStatePath: "_tmp/storage-state.json" }
```

- 验证码是算术题，答案是两位以内整数；连续答错会触发风控（`E_RISK_CONTROL`）。
- 需要人工看屏幕时用 `ui_open { headless: false }`，配 `ui_record { start: true }` 录有头操作。

### 2.3 断言回归

```
ui_open { url }
ui_assert { assertion: "页面标题是「模型广场」", retries: 2 }
```

`ui_assert` 失败会附截图并返回 `error.class=E_ASSERT_FAILED`。对灰置/禁用项不要用 `ui_act` 硬点（会跑满规划轮次后 `E_ACT_STUCK`），改用 `exec_ps` 跑 DOM 探针取 `disabled/title/aria-label`。

### 2.4 录屏取证

```
ui_record { start: true, outDir: "_tmp/rec" }
ui_open { url, headless: false }
ui_act { prompt: "点击「登录」" }
ui_record { stop: true }   # 返回 videoFile
```

`ui_record` 必须在 `ui_open` 之前 `start`；`stop` 会顺带关闭浏览器。

## 3. Pipelines（`pipelines/`）

| 模块 | 作用 | 入口 |
| --- | --- | --- |
| `triage.mjs` | 把一轮 UI 失败/异常归成候选问题 | `runTriage({ runDir })` |
| `eval.mjs` | 对候选做可复现性评分（命中轮数/波动） | `runEval({ candidates })` |
| `evidence.mjs` | 汇总截图、actions、报告为证据包 | `runEvidence({ runDir, outDir })` |
| `golden/` | 本地回归黄金场景（离线页面） | `scripts/integration.mjs --scenario local-static` |

pipeline 依赖 runDir（`_tmp/midscene_run/<runId>`），不要跨 run 拼接。

## 4. 证据与日志

- `_tmp/midscene_run/<runId>/screenshots/`：每步截图，文件名带 `shotSeq`。
- `_tmp/midscene_run/<runId>/actions.jsonl`：每步一行，含 `seq`（连续）、`tool`、`ok`、`latencyMs`、`screenshot`。
- `_tmp/midscene_run/<runId>/midscene/report/playwright-*.html`：Midscene 原生报告（体积可达数十 MB，归档前瘦身）。

## 4.5 运行指标

`npm run stats`（或 `node scripts/stats.mjs --dir _tmp/midscene_run/<runId>`）输出调用量、成功率、p50/p95 与失败分布；`--json` 给机器读。

```bash
node scripts/stats.mjs            # 汇总工作区全部 run
node scripts/stats.mjs --json     # 结构化输出
```

`ui_assert` 是失败率最高的工具（重试语义决定），排查时先看它的 `prompt` 与截图，再看 `error` 行。

## 4.6 设置页

设置 → **Midscene UI**（order 55）可直接改三项，保存后立即生效：

| 字段 | 生效时机 |
| --- | --- |
| `envFile` 模型 env 文件 | 下次拉起 runner 时重读（不用重载插件） |
| `blockedUrlPatterns` 只读红线 | 立即：`ui_open`/`ui_login` 前置校验 + `ctx.tools.guard` |
| `runnerPath` runner 入口 | 排障用，一般留空；改动会在下次调用时重启 runner（**浏览器会话丢失**） |

留空＝恢复默认。设置页只写一次、离开即丢弃草稿；改行 id 时要同步改 `cordis.patch.yml` 与 `client.js` 的 `ENTRY_ID`。

## 5. 故障排查

| 现象 | 原因 | 处置 |
| --- | --- | --- |
| `E_RUNNER_DEPS_MISSING` | 未跑 setup 或 `runner/node_modules` 丢失 | `node plugins/dsh-midscene/scripts/setup.mjs` |
| `E_MODEL_NOT_CONFIGURED` | env 文件缺失/字段不全 | `runner/model-verify.mjs` 看缺哪项 |
| `E_BLOCKED_URL` | 命中 `blockedUrlPatterns`（下单/支付/退款/账单导出） | 属红线设计，不要绕过 |
| `E_ACT_STUCK` | 目标灰置或不可交互，act 规划 20 轮仍未落地 | 改 `exec_ps` 探 DOM，或 `ui_tap` 精确点击 |
| `E_INVALID_STATE` | 浏览器已开再改启动参数、或未 open 就操作 | 先 `ui_close` 再 `ui_open` |
| `E_WORKSPACE_MISMATCH` | runner 已绑定工作区后又切换 | 重启插件或先 `ui_close` |
