# 平台兼容性

> 记录 dsh-midscene 在真实环境里验证过的边界。**没测过的不写成支持**；结论变化时更新本文件并在 CHANGELOG 说明。

## 1. 已验证（2026-12-17）

| 环境 | 结果 | 证据 |
| --- | --- | --- |
| Windows 11 + DSH 0.3.0-rc.3 + Chrome 159.0.8154.59（`channel=chrome`） | 通过 | `node scripts/integration.mjs` local-static/example-com 两场景 PASS；宿主内 `ui_open` 打开 example.com |
| Windows 11 + Edge（`DSH_MIDSCENE_CHROME_CHANNEL=msedge`） | 通过 | `_tmp/edge-smoke.mjs msedge`：status model ready、open 标题 `Example Domain`、screenshot 落盘 |
| Node 22.19 / 24（CI） | 通过 | GitHub Actions CI 9/9（syntax、unit、pack、compat） |
| 无头（headless=true） | 通过 | 所有冒烟默认无头 |

## 2. 未验证 / 不支持

| 项 | 状态 | 说明 |
| --- | --- | --- |
| Firefox / WebKit | 不支持 | `channel` 只接受 Chromium 系；Playwright 的 firefox/webkit 未接入，模型定位与视频录制未验证 |
| macOS / Linux 宿主 | 未验证 | `runner` 里 `taskkill`、`reg query` 等 Windows 专有分支只在 Windows 上验证过 |
| 有头模式 | 部分 | `headless:false` 走 `channel` 启动有头 Chrome；有头 + 录屏组合未做端到端验证 |
| 连 `cdpEndpoint`（接管已有浏览器） | 未验证 | 能用 `chromium.connectOverCDP`，但 `DSH_MIDSCENE_CHROME_CHANNEL` 对它无效；接管场景未做模型回归 |
| 私有化部署 / 内网浏览器代理 | 未验证 | 依赖 `channel` 能找到本机 Chrome/Edge；企业策略禁用系统浏览器时需 `chromium` + `playwright install` |
| DSH 版本 | `>=0.3.0-rc.2 <0.4.0` | 见 `package.json` 的 `engines.dsh`；rc.3 已实测 |

## 3. 依赖与网络

- `@midscene/web@1.20.1`、`playwright@1.55.0`（`runner/dependencies` 固定精确版本）；`runner/node_modules` 不入库，安装见 README「安装」。
- 模型调用走 `MIDSCENE_MODEL_BASE_URL`（默认复用 DSH 模型），**会把页面截图与 DOM 文本发给该端点**——见 `SECURITY.md`「数据外发」。
- 浏览器二进制：`channel=chrome` 用本机 Chrome，不下载 Chromium；`chromium` 通道需 `npx playwright install chromium`（约 150MB）。

## 4. 复发时的处理

1. 先跑 `node scripts/compat-check.mjs` 与 `node scripts/check-pack.mjs`，确认不是发布漏包/引擎声明问题。
2. 再跑 `node scripts/integration.mjs --only local-static`（不需要模型）与 `--only example-com`（需要模型 key）。
3. 宿主内回归：`ui_status` → `ui_open(https://example.com)` → `ui_query`；失败时看 `_tmp/midscene_run/<runId>/actions.jsonl` 与 `DSH_MIDSCENE_DEBUG=1` 的桥日志。