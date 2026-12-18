# dsh-midscene

Natural-language browser automation for DeepSeek Harness (DSH), built on [Midscene.js](https://midscenejs.com).

Describe what you want in plain language — "click Login", "assert every model card has a category tag", "extract the quota row" — and the plugin drives a real Chrome page, returns screenshots/JSON, and writes an evidence trail you can keep.

中文说明见 [README.md](README.md)；完整用法见 [USAGE](docs/USAGE.md)。

## Requirements

| Item | Requirement |
| --- | --- |
| DSH | 0.3.0-rc.2 or newer |
| Node | ≥ 22.19 (bundled with DSH) |
| Chrome | System Chrome (channel `chrome`), 120+ |
| Model | A vision-capable endpoint; OpenAI-compatible chat API |

## Install

```bash
# 1. install bundle from a local directory (one-time)
#    plugin_manager install_bundle target = <abs path to this folder>
# 2. install runner dependencies (~200MB, incl. Chromium)
node plugins/dsh-midscene/scripts/setup.mjs
# 3. write model config
#    ~/.dsh/secrets/midscene-model.env
#    MIDSCENE_MODEL_BASE_URL=https://<endpoint>/v1
#    MIDSCENE_MODEL_API_KEY=<key>
#    MIDSCENE_MODEL_NAME=<vision model>
#    MIDSCENE_MODEL_FAMILY=<family>
# 4. verify
node plugins/dsh-midscene/runner/model-verify.mjs
```

## Fixtures & failure ledger

- `fixtures/*.html` are self-contained static pages (form/table/states/tabs); `node scripts/integration.mjs --only fixtures` exercises input/tap/boolean/assert/query without network (≈18s).
- Every failed tool call appends one line to `<workspace>/_analysis/midscene/failures.jsonl`; read it with `ui_failures` (window/grouping). Guard rejections of `ui_open`/`ui_login` are recorded too.

## Tools

| Tool | Purpose |
| --- | --- |
| `ui_open` | launch/attach a browser; optional navigation |
| `ui_act` | free-form action in natural language (`deepThink` for hard targets) |
| `ui_tap` / `ui_input` / `ui_boolean` / `ui_assert` / `ui_query` | instant click / input / yes-no / assert / structured extract |
| `ui_screenshot` / `ui_network` / `ui_stats` / `ui_failures` / `ui_report` / `ui_tabs` / `ui_switch_tab` / `ui_status` / `ui_close` | evidence and session control |
| `ui_record` | video capture (`start` before `ui_open`) |
| `ui_login` / `ui_login_code` / `ui_login_state` | cloud console login with arithmetic captcha + storage state reuse |
| `exec_ps` / `exec_http` | allowlisted shell command / read-only HTTP check |

All tools return `{ ok, runId, durationMs, summary, screenshot?, reportPath?, error?, data }`. Failures never throw; `error.class` tells what happened (`E_INVALID_STATE`, `E_BLOCKED_URL`, `E_ACT_STUCK`, `E_MODEL_NOT_CONFIGURED`, …).

## Settings page

Since 0.3.0 the plugin ships a client half (`client.js`) that registers **Settings → Midscene UI** (`settings.section`, id `midscene`, order 55). It edits three volatile config fields through `ctx.configForms` (revision-fenced, save once, drafts dropped on leave):

| Field | Takes effect |
| --- | --- |
| `envFile` | next runner spawn (no reload needed) |
| `blockedUrlPatterns` | immediately (pre-check on `ui_open`/`ui_login` + `ctx.tools.guard`) |
| `runnerPath` | troubleshooting only, normally leave empty: empty = the plugin's own `runner/bridge.mjs`; relative paths resolve against the session workspace; must be `.mjs/.js` (bad value → `E_RUNNER_PATH_INVALID`). Changing it restarts the runner on the next call (browser session is lost) |

Empty means "use the default". If the plugin is installed as a directory link, Schemastery loads from `~/.dsh/profiles/*/node_modules`; when absent, the settings page reports "not exposed" while the tools keep working.

## Safety model

- Browser runs locally with your own Chrome; Midscene screenshots are sent to the configured model endpoint on every step. Do not use it on pages you may not share with that endpoint.
- `blockedUrlPatterns` (order / pay / refund / export) are refused with `E_BLOCKED_URL` at `ui_open` and `ui_login`.
- `exec_ps` is allowlisted (`python scripts/*.py`, `node scripts/*`, read-only `git`, `rg`, `where`, `pytest`); `exec_http` is GET/HEAD only, restricted to whitelisted hosts.
- `DSH_MIDSCENE_DISABLE=1` removes every `ui_*` tool at registration time.

## Evidence

Each run writes `_tmp/midscene_run/<runId>/screenshots/`, `actions.jsonl` (continuous `seq`), and the native Midscene HTML report. See [VALIDATION](docs/VALIDATION.md) for verified environments.

## License

MIT — see [LICENSE](LICENSE) and [NOTICE](NOTICE).
