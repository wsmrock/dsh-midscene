# 安全策略

## 报告漏洞

请勿在公开 issue 中贴出可利用细节、密钥或客户数据。私下联系维护者（邮件或仓库 Security 面板），说明：复现步骤、影响范围、你使用的版本（`package.json` 的 `version`）与 DSH 版本。

收到后 72 小时内确认，修复版本在 CHANGELOG 中标注。

## 本项目的安全模型

- **命令白名单**：`exec_ps` 只允许项目脚本与只读命令（`python scripts/*.py`、`node scripts/*`、`git status/diff/log/show/rev-parse`、`rg`、`where`、`pytest`），并拒绝 `& | ; < > \` $`、`..` 与删除/下载/关机类命令。
- **接口白名单**：`exec_http` 只发 GET/HEAD，只允许 `ecloud.10086.cn`、`moma.cmecloud.cn`（可用配置扩展），请求头只透传 `accept`、`accept-language`、`cache-control`。
- **页面拦截**：`ui_open` 命中 `blockedUrlPatterns`（默认 `/order`、`/pay`、`/refund`、`/billing/export`）直接拒绝，返回 `E_BLOCKED_URL`。
- **密钥隔离**：模型配置只从 `~/.dsh/secrets/midscene-model.env` 读取，注入到 runner 子进程环境，不写宿主全局环境、不落盘到工作区。
- **可审计**：每次 UI 调用写 `actions.jsonl`，带 `runId`、参数与耗时；截图与报告路径一并返回。

## 数据外发（重要）

这个插件的工作方式是"截图 + 页面文字交给模型看"，因此**每次 UI 调用都会把截图与相关 DOM 文本发送到你在 `~/.dsh/secrets/midscene-model.env` 里配置的模型服务**（`MIDSCENE_MODEL_BASE_URL`）。要点：

- 服务方按其自身条款处理这些数据；请确认你的模型通道允许接收被测页面的内容。
- 不要在含个人信息、密钥或未授权数据的页面上使用；`blockedUrlPatterns` 与 `ctx.tools.guard` 只拦截配置过的高风险 URL，不是通用的脱敏器。
- 截图与报告默认落 `_tmp/midscene_run/<runId>/`（工作区临时区），随 run 回收；需要长期保留的证据请主动移动到 `_analysis/`。
- `exec_ps` / `exec_http` 不经过模型，不产生截图外发。

## 不在范围内

- 该插件不做权限提升、不绕过站点自身的鉴权，也不承诺在多租户环境下隔离不同用户。
- `ui_act` 的自然语言指令由调用方给出，插件只负责执行与留痕，不对业务动作做合规判断。
