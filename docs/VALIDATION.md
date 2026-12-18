# Validation

本文件记录每个发布版本实际验证过的环境与场景。只写跑过并看到结果的内容。

## v0.7.5（2026-12-18，当前）

- 单元测试 **118/118**（`node --test "tests/*.test.mjs"`）；`node scripts/ci.mjs` **12/12**。
- 0.7.5 起：runner 命令级 deadline、SIGTERM 统一收尾、CDP 只关本插件的 context、close 清 runId。

## v0.3.1（2026-12-16）

本轮把「复用 DSH 已配置模型」真正打通，并核对了空环境路径。

- 根因一：profile 层插件 `ctx.get('config')` 为 `undefined`（app 层服务跨 realm 不可见），硬 `inject: ['config']` 会让整行 pending；改为 `config` 服务优先、`configEditor.configuration()` 兜底。
- 根因二：SyncedConfig 的 `models` 常不带 `input` 字段，之前一律判 `E_MODEL_NOT_VISION` → 必然回退 env 文件；改为「未声明 input 时放行」。
- 验证（本机 `~/.dsh/profiles/desktop`，先把 `~/.dsh/secrets/midscene-model.env` 移走）：`ui_status` → `model: not configured`；`ui_open https://example.com` → 报告 `source: inline`、`model: ydy-deepseek / deepseek-v4.1-flash-1017 / family deepseek`；`ui_query 页面标题` → `"Example Domain"`。env 文件已恢复，两路都可用。
- 单元测试 13 例（`tests/model.test.mjs`），全套 **56/56**；`node scripts/ci.mjs` **8/8**。

> 复核命令：`DSH_MIDSCENE_DEBUG=1` 后调任一 `ui_*`，看 `_tmp/midscene-model-resolve.log` 的 `source` 字段。

## v0.3.0（2026-12-16）

**结论：通过。**（设置页在 GUI 内的目视复核未做，见「未复核」）

| 项 | 结果 | 证据 |
| --- | --- | --- |
| 单元测试 | 42/42 通过 | `node --test "tests/*.test.mjs"`，新增 `tests/config.test.mjs`（3 例） |
| Host Config 投影 | `status=schema`，三个字段带 `x-cordis.volatile: true` | `cordis_inspect(Config.listConfigs, {name:'dsh-midscene'})` |
| client 注册 | `settings.section` occupants 含 `{id:'midscene', order:55, active:true}` | `cordis_inspect(Slots.listSubTree, {root:'settings.section'})` |
| 重载后工具可用 | `ui_status` 正常，runDir 落在工作区 `_tmp/midscene_run/<runId>` | 本会话重载（disable→enable）后调用 |
| 语法 | `node --check index.js`、`node --check client.js` 通过 | 本地 |

**未复核**：本机 GUI（`http://127.0.0.1:5497`）有登录墙，未能目视点开「设置 → Midscene UI」并保存一次；写入链路依据 `ConfigForms` 契约（`mutate(ops, revision)`）与 Host 端 schema 投影，未做 GUI 端到端点击验证。

## v0.2.3（2026-12-15）

### 详情页渲染（G1 收尾）

- 以 asar 源码核实：`dsh-plugin-manager/lib/types/bundle-detail.js` 的 `readBundleDocument` 以 `meta.detail` 作为包根相对路径读文件（缺省回退 README），`detailImage` 按「相对文档路径」解析图片；`dsh-client-ui-plugin-manager/lib/client.js` 的 `BundleDetailSection` 消费 `loadDetail`/`detailImage`。当前 `docs/DETAIL.md`、`docs/DETAIL.zh.md` 与 `docs/assets/preview.svg` 路径符合该规则。
- **未复核项（诚实标注）**：GUI 内详情页实际渲染未目视确认——`http://127.0.0.1:13465` 落在「连接到此 Host」登录墙，无法在浏览器中打开插件详情面板；如需目视复核，用桌面端应用查看「设置 → 插件」中的 dsh-midscene 详情。

### 运行指标（G8）

- `npm run stats` 实测 55 轮 196 次调用：成功率 96.9%，p50 3.0s、p95 12.4s；`ui_assert` 63%，其余工具 100%。

## v0.2.2（2026-12-15）

| 项 | 值 |
| --- | --- |
| DSH | 0.3.0-rc.2（profile `desktop`，Windows 11） |
| Node | v24.16.0 |
| @midscene/web | 1.20.1 |
| Playwright | 1.55.0（`channel=chrome`，本机 Chrome 159.0.8154.59） |
| 模型 | deepseek-v4.1-flash-1017（MoMA 兼容端点，`MIDSCENE_MODEL_FAMILY=deepseek`） |

验证场景：

| 场景 | 结果 |
| --- | --- |
| `node --test "tests/*.test.mjs"` | 35/35 通过 |
| `node scripts/ci.mjs` | 7/7 通过（含静态检查、工具面、集成自检） |
| `node scripts/integration.mjs --mode local` | PASS（actions.jsonl `seq` 1..9 连续） |
| `node scripts/integration.mjs --mode example` | PASS（`headless` 场景，5–8s） |
| 控制台真实站点只读探索（MoMA 模型广场/排行榜/模型日志、费用中心） | 通过；见 `_analysis/midscene/evidence-m4/` |
| 登录链路 `ui_login` → `ui_login_code` → `ui_open(storageStatePath)` | 通过（验证码一次命中，state 4.4KB、13 cookies） |
| 插件详情页元数据 | `meta.detail` → `docs/DETAIL.md` / `docs/DETAIL.zh.md`，文件与图片存在；渲染效果未在 GUI 复核（见下） |
| `npm pack --dry-run` | 文件数、体积见 `_analysis/…`；目标 < 200 文件 / < 5MB |

## v0.3.1（2026-12-16）

模型来源改造（设置页三选：复用 DSH / 自定义 / env 文件）。

| 检查 | 结果 |
| --- | --- |
| `node --check index.js client.js` | PASS |
| `node --test "tests/*.test.mjs"` | 53/53 PASS（新增 `tests/model.test.mjs` 11 例） |
| 复用 DSH 解析 | 覆盖 provider 不存在、anthropic 协议、非视觉模型、密钥缺失四种拒绝路径 |
| 回退行为 | 复用解析失败 → `{source:'env-file'}` 且工具结果带 `note`，工具不中断 |

## v0.3.0（2026-12-16）

设置页 + Host Config 契约。未复核项（诚实记录）：

- Plugin Manager 详情页的**渲染效果**（图片加载、暗色主题、390px 宽度）未在浏览器里逐项检查，仅验证了路径与文件存在。
- GitHub Actions 在 v0.2.2 提交上的运行结果以提交后 `gh run list` 为准。

## v0.2.1（2026-12-15）

单测 35/35、CI 7/7、集成 local PASS、kill switch 注册行为（禁用时 0 个 `ui_*`、保留 2 个 `exec_*`）。

## v0.2.0（2026-12-15）

单测 33/33、CI 7/7、集成 local/example 两场景 PASS；GitHub Actions 4/4。首个公开可安装版本。
