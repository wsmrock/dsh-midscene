# Usage

How to run this plugin end to end. Tool reference: README "Tools"; this file covers workflows and pitfalls.

## 1. Install and first run

```bash
# one-time deps (~200MB: Playwright + Midscene)
node plugins/dsh-midscene/scripts/setup.mjs

# configure the model in Settings -> Midscene UI:
#   "Reuse a DSH model" -> pick provider + model (key/endpoint come from DSH)
#   or "Custom model" -> fill endpoint / model / key / family directly

# verify the model (reads whatever the settings page saved)
node plugins/dsh-midscene/runner/model-verify.mjs
```

Start when `ui_status.model.ready` is true. The model must accept images: when reusing a DSH model, providers on the anthropic/google protocol and non-vision models are rejected up front (`E_MODEL_PROTOCOL` / `E_MODEL_NOT_VISION`).

The settings page offers three model sources: reuse a DSH model (default), custom model (fill the fields in the page), or an env file (advanced; also used as automatic fallback when DSH resolution fails, with a `note` in the result).

## 2. Typical workflows

### 2.1 Read-only exploration (evidence collection)

```
ui_open { url }
ui_query { demand: "list every left-nav item with its disabled state" }
ui_screenshot { outPath: "issues/<slug>/logs/nav.png" }
ui_report {}          # actions.jsonl and HTML report paths
ui_close {}
```

Always open a deep link first. Long pages scroll in an inner container here, so take element screenshots instead of full-page ones. If `ui_query` returns an empty array, read `data.warning` instead of concluding the page is empty.

### 2.2 Log in and reuse the session

```
ui_login { storageStatePath: "_tmp/storage-state.json" }   # returns stage=captcha + captcha image
# after solving the arithmetic captcha:
ui_login_code { code: "14", storageStatePath: "_tmp/storage-state.json" }
ui_open { url, storageStatePath: "_tmp/storage-state.json" }
```

Captchas are arithmetic with a two-digit answer. Repeated wrong answers trigger risk control (`E_RISK_CONTROL`). For watched runs use `ui_open { headless: false }` plus `ui_record { start: true }`.

### 2.3 Assertion regression

```
ui_open { url }
ui_assert { assertion: "the title is 'Model Square'", retries: 2 }
```

Failed assertions attach a screenshot and return `E_ASSERT_FAILED`. For greyed-out or disabled controls do not hammer `ui_act` (it exhausts planning rounds and ends in `E_ACT_STUCK`); probe the DOM with `exec_ps` for `disabled/title/aria-label`.

### 2.4 Video capture

```
ui_record { start: true, outDir: "_tmp/rec" }
ui_open { url, headless: false }
ui_act { prompt: "click the Login button" }
ui_record { stop: true }   # returns videoFile
```

`ui_record start` must precede `ui_open`; `stop` also closes the browser.

## 3. Pipelines (`pipelines/`)

| Module | Purpose | Entry |
| --- | --- | --- |
| `triage.mjs` | Turn UI failures into candidate issues | `runTriage({ runDir })` |
| `eval.mjs` | Score candidates for reproducibility | `runEval({ candidates })` |
| `evidence.mjs` | Bundle screenshots, actions, reports | `runEvidence({ runDir, outDir })` |
| `golden/` | Offline golden scenarios | `scripts/integration.mjs --mode local` |

Pipelines take a runDir (`_tmp/midscene_run/<runId>`); never mix runs.

## 4. Evidence layout

- `_tmp/midscene_run/<runId>/screenshots/` — per-step screenshots (`shotSeq`).
- `_tmp/midscene_run/<runId>/actions.jsonl` — one row per step with continuous `seq`, `tool`, `ok`, `latencyMs`.
- `_tmp/midscene_run/<runId>/midscene/report/playwright-*.html` — native Midscene report (can reach tens of MB).

## 4.5 Run metrics

`npm run stats` (or `node scripts/stats.mjs --dir _tmp/midscene_run/<runId>`) reports call counts, success rate, p50/p95 latency and failure distribution; `--json` for machine use.

## 5. Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `E_RUNNER_DEPS_MISSING` | deps not installed | `node plugins/dsh-midscene/scripts/setup.mjs` |
| `E_MODEL_NOT_CONFIGURED` | env file missing/incomplete | run `runner/model-verify.mjs` |
| `E_BLOCKED_URL` | matched `blockedUrlPatterns` (order/pay/refund/export) | by design; do not bypass |
| `E_ACT_STUCK` | target disabled; act exhausted 20 planning rounds | probe DOM via `exec_ps`, or `ui_tap` |
| `E_INVALID_STATE` | restart args changed while browser open, or act before open | `ui_close` then `ui_open` |
| `E_WORKSPACE_MISMATCH` | runner already bound to another workspace | restart the plugin |
