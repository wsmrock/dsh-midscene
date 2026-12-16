#!/usr/bin/env node
/**
 * M0 模型闸门：在 example.com 上跑 query + assert + act 各一次，
 * 验证当前私有网关 + DeepSeek family 组合可被 Midscene 正常驱动。
 *
 * 用法：node model-verify.mjs [--env-file <path>]
 * 产物：_analysis/midscene/m0/verify-<YYYYMMDD-HHmm>.json
 * 退出码：0 通过；1 失败；2 模型配置缺失（未填 key）
 */
import { chromium } from "playwright";
import { PlaywrightPageAgent } from "@midscene/web/playwright";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadModelEnv, missingModelVars } from "./lib/env.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
function midsceneVersion() {
  try {
    const p = join(__dirname, "node_modules", "@midscene", "web", "package.json");
    return JSON.parse(readFileSync(p, "utf8")).version;
  } catch {
    return null;
  }
}
const WORKSPACE = resolve(__dirname, "..", "..", "..");

const argv = process.argv.slice(2);
const envIdx = argv.indexOf("--env-file");
const envPath =
  envIdx >= 0 && argv[envIdx + 1]
    ? resolve(argv[envIdx + 1])
    : join(homedir(), ".dsh", "secrets", "midscene-model.env");

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

function outPath() {
  const dir = join(WORKSPACE, "_analysis", "midscene", "m0");
  mkdirSync(dir, { recursive: true });
  return join(dir, `verify-${stamp()}.json`);
}

function finish(result, code) {
  const file = outPath();
  writeFileSync(file, JSON.stringify(result, null, 2), "utf8");
  console.log(JSON.stringify({ ...result, file }, null, 2));
  process.exit(code);
}

async function main() {
  // 1) 模型配置：只报变量名，不回显任何值
  const injected = loadModelEnv(envPath);
  const missing = missingModelVars(process.env);
  const base = {
    ts: new Date().toISOString(),
    envPath,
    envInjectedKeys: injected,
    midsceneWebVersion: midsceneVersion(),
    model: {
      baseUrlHost: safeHost(process.env.MIDSCENE_MODEL_BASE_URL),
      name: process.env.MIDSCENE_MODEL_NAME || null,
      family: process.env.MIDSCENE_MODEL_FAMILY || null,
      timeout: process.env.MIDSCENE_MODEL_TIMEOUT || null,
    },
  };
  if (missing.length) {
    finish({ ...base, ok: false, reason: "missing-model-env", missing }, 2);
  }

  // 2) 浏览器 + 三步探针
  const started = Date.now();
  const steps = {};
  let result;
  let browser;
  let agent;
  try {
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const page = await browser.newPage();
    await page.goto("https://example.com", { waitUntil: "domcontentloaded" });

    const runId = `${stamp()}-${Math.random().toString(16).slice(2, 6)}`;
    process.env.MIDSCENE_RUN_DIR = join(WORKSPACE, "_analysis", "midscene", "m0", "runs", runId);
    agent = new PlaywrightPageAgent(page);
    const t0 = Date.now();
    steps.ask = await agent.ask("用一句话说明当前页面主要内容，不超过 20 字");
    steps.askMs = Date.now() - t0;

    const t1 = Date.now();
    await agent.assert('页面说明该域名仅用于文档示例（documentation examples）', "example.com 首页断言失败");
    steps.assert = true;
    steps.assertMs = Date.now() - t1;

    const t2 = Date.now();
    steps.act = await agent.act("在页面上向下滚动一屏，使页面底部可见");
    steps.actMs = Date.now() - t2;
    steps.urlAfterAct = page.url();

    result = {
      ...base,
      ok: true,
      durationMs: Date.now() - started,
      steps,
      errorClass: null,
      error: null,
    };
  } catch (err) {
    result = {
      ...base,
      ok: false,
      durationMs: Date.now() - started,
      steps,
      errorClass: err?.name || "Error",
      error: String(err?.message || err).slice(0, 800),
    };
  } finally {
    try {
      if (agent) await agent.destroy();
    } catch {}
    try {
      if (browser) await browser.close();
    } catch {}
  }

  finish(result, result.ok ? 0 : 1);
}

function safeHost(u) {
  try {
    return u ? new URL(u).host : null;
  } catch {
    return "invalid-url";
  }
}

main().catch((e) => finish({ ok: false, reason: "crash", error: String(e).slice(0, 800) }, 1));