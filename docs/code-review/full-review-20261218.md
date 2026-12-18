# dsh-midscene 全库代码评审（2026-12-18，v0.7.2 / commit `3464cc8`）

> 范围：`plugins/dsh-midscene` 全部源码（`index.js` 2112 行、`runner/bridge.mjs` 1189 行、`client.js` 376 行、`lib/*`、`scripts/*`、`pipelines/*`、`baseline/*`、`tests/*` 27 个文件、`.github/workflows/*`、`cordis.patch.yml`、`package.json`、`locale/*`、`docs/*`）。
> 方法：5 个独立子代理分域冷读 + 主代理逐条复核（改代码前先对原始证据判真假）。只在 Windows/Node 24 实机、只读操作；未改代码。
> 排除：`_tmp/`、`node_modules/`、`docs/code-review/` 历史评审、`runner/package-lock.json`。

## 1. 结论

- **未发现“插件完全不可用”的 P0**；但发现 **13 条 P1**，其中 3 条直接涉及凭据安全（`ui_login` 可把 RAM 密码填进任意公网站点）、2 条让 exec 白名单形同虚设（`rg --pre`、`git --output`）、1 条让插件在用户填错正则时整体加载失败，1 条让 `ui_act back=true` 100% 报错。
- 另有 **P2 约 25 条**（生命周期泄漏、路径守卫缺口、证据失真、错误分类失效）与 **P3/文档约 20 条**（README 控制字符损坏、CI 数字过期、integration 参数名错误、类型声明落后）。
- 测试与发布链：115/115 单测、`npm run ci` 12/12 通过；GitHub CI 四矩阵全绿；但 `release.yml` 不跑 `check-pack`、不校验 tag 与版本、Actions 未锁 SHA。
- **评审结论被推翻 1 条**：子代理判定“`ctx.tools.guard` 死代码（`exec.definition` 不存在）”——主代理插桩实测 `exec` 的键为 `["token","callId","rootCallId","name","signal","agent","toolStep","definition","deferContext","concludeTurn","arguments"]`，`exec.definition.name === "ui_open"`，guard 正常拦截并回 `E_BLOCKED_URL`。该结论不成立，guard 保留。

## 2. P1（修完再发下一版）

| # | 位置 | 问题 | 后果 |
| --- | --- | --- | --- |
| P1-1 | `runner/bridge.mjs:773-775` + `index.js:1121-1150` | `loginUrl` 不限主机：host 先从凭据文件读出账号密码再整体传给 runner，runner `goto(loginUrl)` 后按 placeholder 填三字段；host 预检只拦私网+路径红线 | 提示词注入/模型误用可把 RAM 密码提交到攻击者页面 |
| P1-2 | `runner/bridge.mjs:525` | `ui_act back=true` 调 `agent.back()`，`@midscene/core` 的 `agent.d.ts` 无该方法 | 后退功能 100% 失败，抛 TypeError 且不入任何 E_* 类 |
| P1-3 | `lib/policy.mjs:79-83` + `^rg\s+` | `rg --pre "<命令>"` 放行（token 以 `-` 开头即跳过绝对路径检查） | 任意命令执行，白名单失效 |
| P1-4 | `lib/policy.mjs:27` | `python -m pytest <任意目录>` 放行，绝对路径过滤只对 rg 生效 | pytest 收集 `conftest.py`，工作区外代码执行 |
| P1-5 | `lib/policy.mjs:24` | `git log --output=C:\任意\文件` 放行（实测 exit 0） | 覆盖工作区外文件 |
| P1-6 | `runner/bridge.mjs:524-560` | 除 `act` 外所有模型命令无 deadline/abort；命令串行 | 一次超时的 `ui_tap` 堵死后续 `ui_close`，runner 无法软取消 |
| P1-7 | `runner/bridge.mjs:683-690` | `assert` 的 `retries/intervalMs` 无上限（可为 1e9/1e12） | 单次调用永久占住串行链 |
| P1-8 | `runner/bridge.mjs:1136-1163` | 非对象 JSON 行（`null`）在 catch 里二次抛错，chain 无 `.catch` | 一行脏数据 → unhandledRejection（Node 24 默认终止） |
| P1-9 | `runner/bridge.mjs:1103-1116` | SIGTERM 收尾只 `browser.close()`，persistent 模式下 `browser` 为 null，context/agent/视频不 finalize | 孤儿 Chrome、webm 残留、`record.json` 孤儿误报 |
| P1-10 | `runner/bridge.mjs:196-198,1109-1110` | CDP 接管模式下 `close` 关闭 `contexts()[0]`，那是用户的浏览器上下文 | `ui_close` 会关掉用户正在用的标签/会话 |
| P1-11 | `index.js:1854,1770` | 设置页 `blockedUrlPatterns` 填非法正则 → `patternList` 的 `new RegExp` 在 `settingsNow()` 中抛出 | `apply` 失败，整套工具消失且报错不指向正则 |
| P1-12 | `index.js:1761-1773` | 私网判定漏 `localhost.`（FQDN 尾点）与 `[::ffff:7f00:1]`（IPv4-mapped IPv6），也未覆盖 `http://0/`、十进制 IP | 私网/本机 SSRF 绕过 |
| P1-13 | `runner/bridge.mjs:413-423` | 注释“先 close 再换工作区”，但 close 不清 `runDir`，换工作区永远 `E_WORKSPACE_MISMATCH` | 单进程换工作区不可用，协议承诺失效 |

## 3. P2（下个 patch 批次）

**Runner**
- `runner/bridge.mjs:918-940`：record stop 在 `context.close()` 前取 `video.path()`；切 tab 后 `page.video()` 丢失（R9）。
- `runner/bridge.mjs:230-237`：事后阻断只 4 条区分大小写的 path 正则、仅覆盖 4 个命令；`/%70ay`、`/PAY` 不命中；注释写“关闭页面”实际没关（R10）。
- `runner/bridge.mjs:619-657`：upload 先按当前 URL 定 host、再 `tap` 再 `setFiles`，点击后跳域不再校验（TOCTOU）；`timeoutMs` 参数名与 host 不一致（R11）。
- `runner/bridge.mjs:986,912`：`outPath`/`storageStatePath` 用 `resolve(WORKSPACE, …)`，绝对路径原样落盘；host 的 `PATH_ARGS` 只守 3 个参数（R12/H7）。
- `runner/bridge.mjs:557` vs `:1150`：`E_ACT_STUCK` 三份实现，持久化日志用错正则（`planning-cycle-limit`），指标失真（R13）。
- `runner/bridge.mjs:996-1058`：probe 的 `count` 只统计前 limit 个、`allInView` 不看 `visible`（R14）。
- `runner/bridge.mjs:456-482`：report 截图按文件名而非 seq 排序截断 40 张；`keptScreenshots` 是请求值（R15）。
- `runner/bridge.mjs:22-29`：`inputSummary` 只在 prompt 命中敏感词时打码（R16）。
- `runner/bridge.mjs:184-210,1067`：Chrome 继承 `MIDSCENE_MODEL_API_KEY`；`network.json` 落全量 URL（含 token）且不被 retention 清理（R17）。
- `runner/bridge.mjs:528-563`：act 超时提示的预算与实际不一致，重试复用已 `clearTimeout` 的 signal（R18）。
- `runner/bridge.mjs:503-507`: open 失败手动 `logAction` 后又由统一 catch 再记一次（R19）。
- `runner/lib/env.mjs:8-23`：不支持 `export KEY=`（pipelines 支持），同仓两套解析（R20）。

**Host**
- `index.js:529`：`toErrorPayload` 只认 `dshClass`，而代码大量抛 `__class`（E_BLOCKED_URL/E_WORKSPACE_UNKNOWN/E_INVALID_INPUT 退化成 `Error`）（H10，已复核代码）。
- `index.js:488-499`：`compileParameters` 只拷 type/description/properties，丢 `items/enum/default/minimum`（H11）。
- `index.js:769,2063`：`ui_upload` 相对路径用宿主 `process.cwd()` 解析、门禁却按会话工作区判（H8）。
- `index.js:1917,1658`：`exec_ps` 的 cwd 固定为 apply 时 workspace，不随会话工作区（H12）。
- `index.js:457,480`：超时只 reject 不杀子进程；stop 延迟 800ms 且 unref（H13）。
- `index.js:596`：`allowPrivateNow` 直读 volatile 引用未解包，`ui_pipeline` 的私网开关恒 false（H14）。
- `index.js:1197`：`ui_login_code` 把 RegExp 数组传 runner（JSON 化后成 `/[object Object]/`）（H5）。
- `index.js:567`：`withFailureLedger` 重写 execute 丢掉 `exec` 第二参（H9）。
- `index.js:1617,1121,2125`：`allowedHttpHosts`/`credFile`/`enableExecDb` 未在 Config 声明，只在 patch yml 出现；`enableExecDb` 是死键（H15）。
- `index.js:334-373`：runner 连续崩溃无计数/退避，坏入口每次调用都 spawn（H16）。
- `lib/policy.mjs:70`：`&|;<>` 在 `shell:false` 下无注入语义却被一律拒绝，`rg "a|b"`、`$` 匹配全不可用（L4）。
- `index.js:1587`：Windows `spawn(argv[0])` 走 CreateProcess 搜索顺序，工作区根放 `git.exe` 可劫持白名单命令（L5，推断）。
- `scripts/release.mjs:57-62`：`--version` 未校验 semver 即拼进 `execSync`（L7）；`--prerelease` 只改 tag 不改 `package.json.version`，tag 是轻量 tag，失败无回滚（L8）。
- `.github/workflows/release.yml:14-31`：发布前不跑 `check-pack`、不校验版本、Actions 未锁 SHA（ci.yml 已锁）、无 `concurrency`（L9）。
- `lib/retention.mjs` 未覆盖 `network.json`（R17）；`lib/ledger.mjs:45` 整文件读取无上限（L12）。

**文档 / 证据**
- `README.md:191-197` 混入 `U+0008`/`U+001B` 控制字符：```bash 变成 `` ` ``+退格+`ash`，围栏断裂、`example.com` 显示成 `xample.com`（T1，**优先修**，GitHub 主页与插件详情页都受影响）。
- README 称 "CI 9 项"，实跑 12 项；`CONTRIBUTING.md:20` 的 `--runs 3` 参数 bench 不认（实为 `--rounds`）；`docs/compatibility.md:34` 的 `--only local-static` 不生效（合法值 `local|remote|fixtures|all`）；`docs/USAGE.md:83` 的 `--mode` 参数不存在（T2/T3/T4/T7）。
- `docs/VALIDATION.md` 同一 v0.3.1 两节且 56/56 与 53/53 矛盾，0.4–0.7.2 无记录（T8）。
- `README.en.md` 工具表缺 `ui_probe/ui_upload/ui_pipeline`；`README.md:173`/`ARCHITECTURE.md:45` 证据目录写 `_analysis/`，代码实为 `_tmp/midscene_run`（T9/T10）。
- `cordis.patch.yml:21` 的 `enableExecDb` 未实现（T12）；`index.d.ts:98` 仍写 "20 个 ui_*"，实为 23（H19/T13）；`index.js:5-8` 头注释也写 10/8 个工具（H18）。
- `SECURITY.md` 只描述 env 文件一种密钥来源，未覆盖 "复用 DSH 模型" 与 "自定义 key 落 profile 配置"（T14）。
- 测试：`tests/disable.test.mjs:35` 标题写 20 实断言 23；`bridge.test.mjs:47`/`runner-path.test.mjs:44` 的临时目录不清理（T16/T17）。

## 4. 已核对无问题的点（节选）

- `ctx.effect(() => teardown, 'midscene.tools()')` 用法正确；`ctx.tools.guard` 正常触发（见 §1 复核）。
- JSON-Lines 协议两侧一致；未知命令回 `E_UNKNOWN_CMD`；每次 spawn 清 `stderrTail`；`onGone` 用 `if (this.child !== child) return` 防误杀新进程。
- `exec_http` 的 `redirect:'manual'` + 每跳 `urlAllowed` + 5 跳上限 + `pickHeaders` 只放行 3 个头，正确；`file:`/`data:` 被 `^https?://` 拒。
- `probe` 的 selector 经 `evaluate(fn, {selector})` 作实参传入，无字符串拼接注入；`input` 的值不写 `actions.jsonl`。
- 115/115 单测、12/12 ci、`check-pack` 61 文件 19 条目通过；`planPrune` 豁免当前 run；`.gitignore` 覆盖 `_tmp/_analysis/node_modules/*.log/*.webm/*.mp4/*.tgz`。
- 仓库内无密钥、无 `.env` 历史；`docs/images/demo-local-page.png` 仅为本地夹具页。

## 5. 建议顺序

1. **0.7.3 安全包**：P1-1（loginUrl 白名单）、P1-3/4/5（policy 参数白名单）、P1-11（正则兜底）、P1-12（私网归一）、P1-2（back 改 `page.goBack()`）、P1-8（脏行兜底）、H10（`__class` 兜底）——改动小、收益最大。
2. **0.7.4 runner 生命周期**：P1-3/4/6/7（超时与取消）、P1-9/10（收尾与 CDP 语义）、P1-13（runDir 清理）、R9/R12/R15。
3. **文档批次**：T1（控制字符）、T2/T3/T4/T7（命令与数字）、T8/T9/T10/T14、H18/H19/T13/T16，一并进同一 PR。
4. P2 其余按域分批，建议每批 ≤6 条、附单测。

## 6. 未覆盖

- 真实浏览器/模型链路（未启动 Chrome、未花 token）；`record` 全链路、persistent/CDP 模式、`renameSync` 锁文件均为静态推断。
- `client.js` 的 React 渲染态与 DSH 设置页端到端（子代理 rv-client 报告未回，后续单独补）。
- `pipelines/*` 全量、`golden/scenarios.json` 语义、`scripts/setup.mjs` 安装边界。
- 跨平台（Linux/macOS）、多工作区并发、DSH 升级后的兼容性回归。
## 7. 客户端（client.js）补充评审（rv-client，2026-12-18 09:12）

| ID | 级别 | 位置 | 问题 | 处置 |
| --- | --- | --- | --- | --- |
| C1 | 高 | client.js 设置页 | `setRemoteError` 未声明 → provider 列表返回时 `ReferenceError`，降级提示永不显示 | **已修**：补 `useState('')` 并在“模型来源”下方渲染 |
| C2 | 高 | provider effect | 请求无 `.catch`，`remote.llm` 缺失时无错误提示且产生 unhandled rejection | **已修**：补 catch → `setProviders(null)` + 提示 |
| C3 | 高 | `discoverModels('llm-pi-ai', …)` | 首参应是 provider 的 `settingsNs`，写死导致自建 provider（ydy-deepseek）永远发现失败、模型下拉空白 | **已修**：`remoteProviderList` 保留 `settingsNs`，`remoteModelList(ctx, id, ns)` 透传 |
| C4 | 中 | catalog 分支 `inputModalities` | `ModelCatalogModel` 无该字段 → 视觉支持标注永不出现 | 待修：删推断或改用 discover 字段 |
| C5 | 中 | 默认红线文案 | 写 `/bill`，实际默认 `/billing/export`；且“命中即拒绝”与“事后审计”矛盾 | 待修（文档/文案） |
| C6 | 中 | 表单标签 | input/select 无 `id`/`aria-label`，错误无 `role=alert` | 待修（a11y） |
| C7 | 中 | 全文硬编码中文 | 未用 `ctx.locale` | 待修（i18n，与文档批次合并） |
| C8 | 低 | radio `name` 常量 | 同页多实例会互相取消勾选 | 待修 |
| C9 | 低 | unset 条件 | `before !== ''` 对 undefined 成立 → 冗余 unset，`ops.length === 0` 失效 | 待修 |
| C10 | 低 | 空白行 trim | 纯空白保存被静默清空 | 待修 |
| C11 | 低 | loading/降级三态 | `undefined` 与 `null` 同渲染 | 待修：三态建模 |
| C12 | 低 | 保存失败文案 | `ok === false` 一律当 revision 冲突 | 待修 |
| C13 | 低 | `files` 不含 tests | 安装后 `npm test` 失败 | 待修（与 T 批次合并） |
| C14 | 低 | `dsh.client.inject` | 缺 `dsh-api-remotes`/`dsh-client-locale` | 待修 |
| C15 | 低 | 无 peerDependencies | 装到不兼容 DSH 无警告 | 待修 |
| C16 | 低 | README 设置页章节 | 写“0.3.1”、未提 catalog 首选路径 | 待修（文档批次） |
| C17 | 低 | loading 兜底 | Host schema 与存量不符时永久“正在读取” | 观察（上游缺陷，另提单） |
| C18 | 低 | 测试钩子 | `window.__midsceneClientTest` 卸载不清 | 待修 |

> C1/C2/C3 为本次评审直接暴露的用户可见故障（设置页首次加载即报错、模型下拉空白），已随 0.7.3 修复；C4 起按 §5 顺序处理。
