# 架构说明（dsh-midscene）

## 三层结构

```
DSH 宿主进程（Electron）
└─ index.js            Host-only 插件，零依赖：工具定义 + RunnerBridge + policy.mjs 安全闸
     └─ runner/bridge.mjs   常驻 Node 子进程，stdio JSON Lines，串行处理命令
          └─ @midscene/web   PlaywrightPageAgent（模型看屏 + 定位）
               └─ Chrome   自管 launch / connectOverCDP / storageState
```

- **宿主层（index.js）**：只做参数校验、路径解析、安全闸（命令/URL/请求头白名单）、统一返回壳；不直接操作浏览器。
- **桥层（runner/bridge.mjs）**：持有 Playwright 的 browser/context/page 与 Midscene agent；负责截图、actions.jsonl、HTML 报告、录屏、登录四态判定；一次会话（`open`→`close`）内 runId 固定。
- **模型层**：环境变量由宿主从 `envFile` 读取后只注入 runner 子进程，宿主进程环境保持干净。

## 会话与 runId

- `open` 建会话：生成 `2026MMDDTHHMMSS-xxxx` 形式的 runId；`close` 释放浏览器与 runner。
- 页面类工具（act/assert/query/screenshot/tabs/upload…）要求会话已打开，否则返回 `E_INVALID_STATE`。
- 同一 runId 的产物：
- 同一 runId 的产物：
  - 截图、actions.jsonl、录屏、Midscene 报告与日志、临时 profile：`_tmp/midscene_run/<runId>/`（报告在 `midscene/report/`，缓存 `MIDSCENE_RUN_DIR` 也指向这里）

## 命令面（runner）

`status` `open` `act` `ask` `assert` `query` `tap` `input` `boolean` `back` `screenshot` `tabs` `upload` `record` `login` `login_code` `login_state` `report` `close`

宿主工具是它的薄封装，命名 `ui_*`；执行类工具 `exec_ps` / `exec_http` 不经 runner，直接在宿主用受控 `spawn`/`fetch` 实现。

## 安全模型

1. `blockedUrlPatterns` 在 context 级 `route` 拦截（默认 `/order`、`/pay`、`/refund`、`/billing/export`）。
2. `exec_ps` 命令白名单 + 元字符闸（`; & | \` $>` 等直接拒绝）+ 超时 kill 树。
3. `exec_http` 只允许 GET/HEAD、域名白名单、重定向逐跳校验、响应截断 8000 字符。
4. 凭据：登录凭据只从 `~/.dsh/secrets/` 读取，不回显、不落日志；模型 key 同理。

## 失败模型

- 桥内抛错统一挂 `__class`（`E_INVALID_STATE`、`E_MODEL_NOT_CONFIGURED`、`E_RISK_CONTROL`、`E_LOGIN_REJECTED`、`E_LOGIN_TIMEOUT`、`E_PASSWORD_RESET_REQUIRED`、`E_REDIRECT_BLOCKED`…）。
- 宿主把异常折成 `{ok:false, error:{class,message}, data:null}`，不抛给模型；模型侧断言失败返回 `ok:false` 且附截图。

## 证据链

每次动作成功后写 `actions.jsonl`（工具名、prompt、页面 URL、截图路径）；Midscene 生成的 HTML 报告落在 `_analysis/midscene/<runId>/report/`；`ui_report` 返回这些路径供归档。