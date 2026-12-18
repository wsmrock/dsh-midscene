# 专项评估：「runner 入口」配置项

- 日期：2026-12-18
- 版本：v0.7.1
- 范围：设置 → Midscene UI → 高级 → `runner 入口`（Config 键 `runnerPath`）
- 结论：**保留，收敛为「排障用高级项」**（改名 + 补说明 + 保存校验 + 状态可见），不合并、不移除。

## 1. 现状说明

### 1.1 实际作用

插件在 Host 进程里起一个常驻 Node 子进程（runner），由它驱动 Playwright 浏览器并调用视觉模型。`runnerPath` 只决定**这个子进程的入口脚本**：

```js
// index.js:334
spawn(process.execPath, [this.runnerPath], { cwd: this.workspace, env, ... })
```

它不影响：模型选择、env 文件、浏览器参数、证据目录、工具面。

### 1.2 读取路径（全部命中点）

| 位置 | 作用 |
| --- | --- |
| `index.js:74` `runnerPath: schema.string().volatile()` | Config 声明（volatile，改完即时生效，不需重载插件） |
| `index.js:1826` `settingsNow()` | 每次工具调用都取一次；空值回落 `DEFAULT_RUNNER_PATH` |
| `index.js:1892-1900` | 插件加载时检查文件是否存在，只 `logger.warn`，不阻断注册 |
| `index.js:1944` `runnerReady` 门禁 | 加载时算一次 `existsSync(runnerPath) && existsSync(RUNNER_DEPS_DIR)`，为 false 则所有 UI 工具抛 `E_RUNNER_DEPS_MISSING` |
| `index.js:290/334` `RunnerBridge` | spawn 时用；`cwd` 固定为会话工作区 |
| `index.js:395-400` `useSettings()` | 路径变化且子进程在跑 → `stop()`，下次调用用新入口重启 |
| `cordis.patch.yml:5-6` | **刻意不写进补丁**：避免把本机绝对路径固化进配置层 |

### 1.3 默认行为

`DEFAULT_RUNNER_PATH = <插件根>/runner/bridge.mjs`（`index.js:251`）。留空即默认，常规安装下用户不需要填。

### 1.4 修改后的影响范围

- **立即**：当前 runner 子进程被停（`stop()`），进行中的调用被拒绝。
- **浏览器**：runner 退出即失去 `--remote-debugging-port` 连接，**当前页面与登录态（会话内）丢失**；`storageState` 文件不受影响。
- **下次调用**：用新入口重启；模型/env/证据目录/白名单等配置沿用。
- **不受影响**：`exec_ps` / `exec_http`（Host 直执行，不经 runner）。

### 1.5 现状缺口（实测）

| # | 缺口 | 证据 |
| --- | --- | --- |
| G1 | 无任何校验：目录、非 `.js` 文件、空文件都能保存 | 设置页只对「只读红线」做正则校验，`runnerPath` 原样提交 |
| G2 | 相对路径按**宿主进程 cwd** 解析，不是工作区 | `index.js:396` `resolve(settings.runnerPath)` |
| G3 | 改坏路径后错误信息不可读：`slice(-3)` 取 stderr 尾部 400 字符，真正原因行被截掉 | 模拟输出：`midscene runner 意外退出：orCJSWithHooks (node:internal/modules/cjs/loader:1116:12) ... code: 'MODULE_NOT_FOUND' ... Node.js v24.16.0` |
| G4 | 错误码误导：加载时缺文件 → `E_RUNNER_DEPS_MISSING` + "请先运行 setup"，实际依赖装好了、是路径错 | `index.js:1944-1948` |
| G5 | `runnerReady` 只在插件加载时算一次；运行中改成坏路径不会命中该门禁，走 G3 的栈尾报错 | 同上 |
| G6 | `ui_status` 不显示生效路径与来源（默认/覆盖），排障时无据可查 | `ui_status` 的 data 只有 model/browser/page/runId/runDir |

## 2. 价值判断

**合法场景**（真实存在、但不是日常）：

1. 开发改 runner 后免重装：指向工作区另一份 `bridge.mjs` 副本快速验证。
2. 排障/对照：临时指向保留旧版 runner 的副本，对比行为差异。
3. 非常规安装：插件 root 与 runner 分离部署（罕见，正常 tgz/link 安装二者绑定）。

**常规用户场景**：零需求，且这是"高破坏力旋钮"——填错一次，25 个 UI 工具里 23 个不可用，报错还读不懂。

**选项对比**：

| 选项 | 收益 | 风险/代价 | 判断 |
| --- | --- | --- | --- |
| 保留（现状） | 改代码免重装 | 术语内部化、错误不可读、破坏面大 | 不满足"自解释" |
| 合并到其他项 | 界面更短 | 无自然归属项，合并后语义更模糊 | 否 |
| 改名/加说明 | 成本近零 | 无 | 必做 |
| 直接移除 | 界面最干净 | 失去唯一"指向另一份 runner"的入口；高级用户仍可写配置文件，但无发现性 | 否（除非确定永不做 runner 级排障） |

**结论**：价值真实但低频 → 保留在「高级」折叠区，按"排障开关"定位，补校验与错误语义。

## 3. 可理解性

### 3.1 现有文案

- 标签：`runner 入口`
- 说明：`bridge.mjs 绝对路径；留空用默认（plugins/dsh-midscene/runner/bridge.mjs）`

### 3.2 问题

1. "runner/入口/bridge.mjs"是内部实现词，使用者不知道 runner 是什么、为什么存在。
2. 没写**后果**：改了会重启子进程、当前浏览器页面会关。
3. 默认值以文字写死相对路径，与实际安装根可能不一致（tgz、其他盘符），属文档漂移源。
4. 没写"什么时候才需要动它"——这恰恰是高级项最该回答的问题。

### 3.3 建议文案

- 标签：`runner 入口（排障用）`
- 说明：`插件用一个子进程驱动浏览器，这里指定它的启动脚本。留空用插件自带的 runner/bridge.mjs；只有调试或指向另一份 runner 时才需要改。修改会在下次调用时重启子进程，当前浏览器页面会关闭。`
- 默认值：不写死路径，改为输入框 `placeholder` 动态取 `DEFAULT_RUNNER_PATH`；留空=默认，旁注"当前生效：<路径>（来源：默认/已覆盖）"。

## 4. 可配置性

- **合法值**：绝对路径，指向存在的 `.mjs`/`.js` 文件；该文件所在目录需能解析到 `@midscene/web`（通常就是插件自带的 `runner/`，或其完整副本）。
- **示例**：
  - 默认：`<插件根>\runner\bridge.mjs`
  - 副本：`E:\midscene-runner\bridge.mjs`（拷贝整个 `runner/` 且装过依赖）
- **错误配置的表现（现状）**：

| 错误 | 现在的表现 |
| --- | --- |
| 路径不存在（加载前保存） | 全部 UI 工具报 `E_RUNNER_DEPS_MISSING：请先运行 node scripts/setup.mjs`（误导） |
| 路径不存在（运行中保存） | `midscene runner 意外退出：<栈尾 400 字符>`（不可读） |
| 目录 / 非 JS 文件 | `EISDIR` / `SyntaxError` 的栈尾，同样不可读 |
| 相对路径 | 按宿主 cwd 解析，悄悄指错 |

- **需要校验**：保存前 `existsSync` + `statSync().isFile()` + 后缀白名单（`.mjs`/`.js`）；相对路径按**会话工作区**解析（与 `outPath` 一致）；错误信息区分"路径不存在 / 不是文件 / 后缀不对"。
- **建议错误文案**：`runner 入口不存在：<path>（留空 = 用插件自带 runner）`。

## 5. 结论与改动清单

**结论：保留并完善说明，收敛为高级选项。**

| # | 改动 | 位置 | 影响面 | 优先级 |
| --- | --- | --- | --- | --- |
| C1 | 标签改「runner 入口（排障用）」，说明按 §3.3 重写 | `client.js` ADVANCED_FIELDS | 纯文案 | P2（先做） |
| C2 | 默认值从文案移入 placeholder，动态取 `DEFAULT_RUNNER_PATH`（由 Host 通过 `ui_status` 或 Config 投影提供） | `client.js` + `index.js` | 需暴露默认路径 | P2 |
| C3 | 保存校验：存在 + 是文件 + 后缀；相对路径按工作区解析 | `client.js`（即时校验）/ `index.js`（最终兜底） | 校验逻辑 | P2 |
| C4 | 错误语义：`E_RUNNER_PATH_INVALID`；spawn 失败时从 stderr 抓首个 `Error:` 行而非尾部 400 字符 | `index.js:195+`、`RunnerBridge` | 报错可读性 | P2 |
| C5 | `runnerReady` 改为每次调用时重算（或启动前 `existsSync` 即时判定），消除"加载后改坏路径"的盲区 | `index.js:1944` | 行为小改 | P3 |
| C6 | `ui_status` 增 `runner: { path, source, exists }` | `index.js` status | 可观测性 | P3 |

**验证方式**

1. 单测：`runnerPath` 校验函数 4 例（不存在/是目录/后缀错/合法），相对路径按工作区解析 1 例；`stderr` 提取函数 1 例（含 MODULE_NOT_FOUND 栈）。
2. 手工：设置页填 `D:\不存在\x.mjs` → 保存被拒且提示明确；填目录 → 提示"不是文件"；留空 → placeholder 显示默认路径且 `ui_status` 显示来源=默认。
3. 回归：`npm run ci` 9/9；`npm run test:integration` 本地静态页通过（改默认 runner 路径后仍能 open/close）。
4. 冒烟：改路径为插件自带 bridge 的副本 → 首次调用重启 runner，`ui_status` 页面 URL 正常。

**风险**：C3 若严格阻断，"先填路径、后放文件"的调试流会被挡住——可接受（错误信息已说明留空即默认）；C5 每次调用多一次 `existsSync`，开销可忽略。

**优先级**：整组 P2，C1+C4 约 0.5 小时、C2+C3 约 1 小时、C5+C6 约 0.5 小时。