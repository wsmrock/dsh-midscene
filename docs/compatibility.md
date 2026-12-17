# DSH 兼容性矩阵

> 单一事实来源：本文件记录 `dsh-midscene` 与 DeepSeek Harness（DSH）各版本的兼容状态、依赖点与升级验证清单。
> 任何「用到 DSH 私有 API」的改动，都必须同步更新本文件。

## 1. 当前支持状态

| DSH 版本 | 状态 | 验证日期 | 验证方式 | 备注 |
| --- | --- | --- | --- | --- |
| 0.3.0-rc.2 | ✅ 已验证 | 2026-12-15/16 | 会话内实跑（20 工具、设置页、ui_login、ui_upload 端到端） | 本机当前版本 |
| 0.3.0-rc.2（0.4.3 起） | ✅ 已验证 | 2026-12-16 | 会话内实跑：工作区解析走 `workingDirectory.ensure(agent)`（runDir 落在项目 `_tmp/`）、`ui_close` 后重绑、`secure:env` 生效 | 0.4.3 新增 |
| < 0.3.0-rc.2 | ⚠️ 未验证 | — | — | `engines.dsh` 下限之外，不承诺 |
| > 0.3.0-rc.2 | ⚠️ 未验证 | — | — | 升级后按 §4 清单冒烟 |

DSH 升级后第一件事：把本表加一行新版本，状态改为「⚠️ 待验证」，按 §4 跑完再改 ✅。

## 2. 依赖的 DSH 集成面（共 9 点）

Host 侧（`index.js`）：

| # | 集成点 | 用法 | 失败表现 | 验证命令/动作 |
| --- | --- | --- | --- | --- |
| 1 | `ctx.tools.register` | 注册 25 个工具 | 工具不出现 | 会话里看工具列表 |
| 2 | `ctx.tools.guard` | `ui_open.url` / `ui_login.loginUrl` 红线校验 | 拦截失效（安全） | `./_tmp/bridge-call.mjs open --url file:///x` 被拒 |
| 3 | 工具 `guidance` | 系统提示注入用法 | 提示缺失 | 新会话看系统提示 |
| 4 | `ctx.effect` | 退出回收 runner | 进程残留 | `/ps` 查 node 挂父进程 |
| 5 | `ctx.get('config')` + `configEditor.client` | 读取 DSH 模型清单 | 无法复用 DSH 模型（回退手填） | 设置页 provider 下拉有项 |
| 6 | `ctx.get('credentials')` | 解析 provider 的 API key | `E_MODEL_NOT_CONFIGURED` | `ui_status` 显示 model source inline |
| 7 | `ctx.get('agentDefaultModel')` | 「跟随默认」兜底 | 同上 | 同上 |
| 8 | `ctx.get('workingDirectory')` | 会话工作目录 | runDir 落到 profile 下 | `ui_status` 的 runDir 在会话 cwd |

Client 侧（`client.js`）：

| # | 集成点 | 用法 | 失败表现 | 验证 |
| --- | --- | --- | --- | --- |
| 9 | slot `settings.section` + `configForms` | 设置页「Midscene UI」 | 设置页无此节 | F5 后设置左栏可见 |

远程命名空间（客户端）：`remote.llm`（provider/model 目录）、`remote.models`（模型目录回退）、`remote`（依赖容器）。

## 3. 已知的版本敏感行为

- **`ctx.config` 跨 realm 不可用**：直接 `inject: ['config']` 会让整行 `pending (waiting for service: config)`；必须 `inject: ['tools']` + `ctx.get('config')`。
- **`ui_open({ viewport })` 语义**：0.3.x 为「浏览器级视口，最大生效」；若未来改为 `newContext` 隔离，需同步 `ui_open` 文档与测试。
- **工具名冲突**：若 DSH 未来内置 `ui_*` 或 `exec_*` 同名工具，插件加载会失败（`duplicate tool`）——升级后先看启动日志。
- **`section.order`/`label` 必填**：slot 注册缺字段会被拒（已按 0.3.x 契约实现）。

## 4. 升级 DSH 后的 5 分钟冒烟清单

```bash
# 0) 静态门（插件侧契约）
npm run compat

# 1) 工具面（25 个 = 23 UI + 2 命令，含 ui_login/ui_record/ui_upload/ui_pipeline/ui_probe/ui_network/ui_stats/ui_failures/exec_ps/exec_http）
#    在会话里调 ui_status，应显示 version 0.5.x、tools 21、model ready，且带 stats/recent 摘要

# 2) 浏览器链路
./_tmp/bridge-call.mjs open --url https://example.com --viewport 1600x900
#    ui_screenshot → 截图应 1600x900（非 1280x720）

# 3) 红线拦截
./_tmp/bridge-call.mjs open --url file:///C:/Windows/win.ini   # 必须 E_BLOCKED_URL

# 3b) 跨工作区解锁（0.4.2 起）
#     在 A 工作区起 runner → 切 B 工作区：ui_status 返回 mismatch 不抛错，ui_close 能成功关闭

# 3c) 工作区解析与凭据权限（0.4.3 起）
#     ui_status 的 runDir 必须位于当前会话工作区（不是 ~/.dsh/profiles/…）
#     无会话工作区时应返回 E_WORKSPACE_UNKNOWN，而不是静默落到 profile 目录
#     npm run secure:env && icacls <env 文件>  # 只应有当前用户一条显式 ACE

# 4) 设置页
#    设置 → Midscene UI → provider 下拉应有项、模型可选、保存无报错

# 5) DSH 模型复用
#    provider 选 DSH 已配置项 → ui_status 显示 model source inline

# 6) 取证闭环（0.5.1 起）
#    ui_record start → ui_open → ui_record stop 应返回 .webm 路径
#    ui_status 的 lastVideo 与 ui_report 的 video 指向同一文件
#    制造一次失败（如关浏览器后 ui_assert）→ ui_report 的 failures 应出现该条
```

全部通过 → 把 §1 表中对应行改 ✅；任一失败 → 在本文件 §5 记「不兼容点」，并把 DSH 上限临时写进 `engines.dsh`（如 `>=0.3.0-rc.2 <0.4.0`）。

## 5. 记录

| 日期 | DSH 版本 | 结论 | 详情 |
| --- | --- | --- | --- |
| 2026-12-15 | 0.3.0-rc.2 | 通过；`ctx.config` 跨 realm 坑（已绕过） | 见 `docs/dsh-框架适配审计-20261215.md` §5 |
| 2026-12-16 | 0.3.0-rc.2 | 通过；`remote.models` 回退链可用（0.3.3 起） | 台账 12-16 |
