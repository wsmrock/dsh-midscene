#!/usr/bin/env node
/**
 * Midscene runner 常驻桥：与 DSH 插件通过 stdio 上的 JSON Lines 通信。
 * 每一行请求：{"id":1,"cmd":"act","args":{...},"runId":"..."}
 * 每一行响应：{"id":1,"ok":true,"result":{...}} 或 {"id":1,"ok":false,"error":{"class":"...","message":"..."}}
 *
 * 生命周期：插件启动本进程 → 首个 open 时拉起自管 Chrome → close 时销毁 → 进程退出。
 * M0 状态下模型配置缺失时，act/ask/assert 返回 E_MODEL_NOT_CONFIGURED，status/open 仍可用。
 */
import { chromium } from "playwright";
import { PlaywrightPageAgent } from "@midscene/web/playwright";
import { postBlockedReason } from "../lib/policy.mjs";
import { appendFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { clearRecordMeta, orphanRecord, writeRecordMeta } from "./record-meta.mjs";

/** 输入回显打码：显式 sensitive 或提示词命中密码/密钥语义时，一律不回显文本。 */
const SENSITIVE_RE = /密码|口令|passw|pwd|密钥|key|token|secret|验证码|captcha|credential|授权码/i;
function inputSummary(args) {
  const value = String(args?.value ?? "");
  const sensitive = args?.sensitive === true || SENSITIVE_RE.test(String(args?.prompt ?? ""));
  return sensitive ? "已输入：***（敏感内容不回显）" : `已输入：${value.slice(0, 60)}`;
}
import { loadModelEnv, missingModelVars } from "./lib/env.mjs";
import { actNeedsReplan, buildContextHint, classifyActFailure } from "./lib/act-heal.mjs";
import { digestText, failureRows, parseActions, recentActions, redactUrl, summarize } from "../lib/actions.mjs";
import { listRuns, parseRetention, planPrune } from "./lib/retention.mjs";
import { CLOSED_HINT, isBrowserClosed } from "./lib/errors.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
let WORKSPACE = process.env.DSH_MIDSCENE_WORKSPACE
  ? resolve(process.env.DSH_MIDSCENE_WORKSPACE)
  : resolve(__dirname, "..", "..", "..");
const ENV_PATH = process.env.MIDSCENE_MODEL_ENV
  ? resolve(process.env.MIDSCENE_MODEL_ENV)
  : join(homedir(), ".dsh", "secrets", "midscene-model.env");

const BLOCKED = [/\/order\b/, /\/pay\b/, /\/refund\b/, /\/billing\/export\b/];

/** 浏览器子进程不该继承模型/凭据类环境变量（R17：Chrome 曾被塞进 MIDSCENE_MODEL_API_KEY）。 */
const SECRET_ENV = /^(MIDSCENE_|DSH_|ECLOUD_)/i;
function browserEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !SECRET_ENV.test(k)));
}

const state = {
  runId: null,
  runDir: null,
  browser: null,
  context: null,
  agent: null,
  page: null,
  actionsFile: null,
  recordDir: null,
  net: null,
  seq: 0,
  shotSeq: 0,
};

/** 统一收尾：关 agent、按模式关 context/browser、收视频、清 state（close 与 SIGTERM 共用）。 */
async function teardown() {
  const runId = state.runId;
  const recordDir = state.recordDir;
  const cdp = !!state.cdpEndpoint;
  const pending = await captureVideoPath().catch(() => null);
  try { if (state.agent) await state.agent.destroy(); } catch {}
  try { if (state.context) await state.context.close(); } catch {}
  if (!cdp) {
    try { if (state.browser) await state.browser.close(); } catch {}
  }
  const video = finalizeVideo(pending, recordDir, runId);
  if (video) {
    state.videoFile = video;
    logAction({ tool: "record", ok: true, video, stoppedBy: "close" });
  }
  state.agent = null; state.browser = null; state.context = null; state.page = null;
  state.recordDir = null; state.net = null; state.cdpEndpoint = null; state.runId = null;
  return { closed: true, runId, video: video ?? null };
}

/** 每条命令的硬超时（毫秒）：串行链上一条挂死会堵住后续所有命令。 */
const CMD_DEADLINE = { open: 90000, act: 120000, assert: 120000, query: 90000, login: 130000, upload: 120000, record: 60000, default: 30000 };

function nowStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}T${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function ensureRun(runId) {
  if (!runId) {
    if (state.runId) return state.runId;
    runId = `${nowStamp()}-${Math.random().toString(16).slice(2, 6)}`;
  }
  if (state.runId === runId) return runId;
  state.runId = runId;
  state.runDir = join(WORKSPACE, "_tmp", "midscene_run", runId);
  mkdirSync(join(state.runDir, "screenshots"), { recursive: true });
  process.env.MIDSCENE_RUN_DIR = join(state.runDir, "midscene");
  state.actionsFile = join(state.runDir, "actions.jsonl");
  state.seq = 0;
  state.shotSeq = 0;
  state.videoFile = null;
  pruneRuns();
  return runId;
}

/** 按 DSH_MIDSCENE_RUN_RETENTION 收缩运行目录（失败静默，绝不影响本次调用）。 */
function pruneRuns() {
  try {
    const cfg = parseRetention(process.env.DSH_MIDSCENE_RUN_RETENTION);
    const root = join(WORKSPACE, "_tmp", "midscene_run");
    if (!existsSync(root)) return;
    const plan = planPrune(listRuns(root), state.runId, cfg);
    for (const dir of plan.strip) {
      rmSync(join(dir, "midscene"), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      rmSync(join(dir, "screenshots"), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      // network.json 含请求 URL，旧 run 瘦身时一并带走（R17）。
      rmSync(join(dir, "network.json"), { force: true });
    }
    for (const dir of plan.remove) rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    if (plan.strip.length || plan.remove.length) {
      logAction({ tool: "retention", ok: true, stripped: plan.strip.length, removed: plan.remove.length, maxRuns: cfg.maxRuns, maxMB: cfg.maxMB });
    }
  } catch {}
}

function logAction(entry) {
  try {
    appendFileSync(
      state.actionsFile,
      JSON.stringify({ ts: new Date().toISOString(), runId: state.runId, ...entry, seq: ++state.seq }) + "\n",
    );
  } catch {}
}

/** 视频收尾：取 Playwright 暂存路径 → 关闭上下文后重命名成 <runId>.webm。 */
async function captureVideoPath() {
  try {
    if (state.page && state.page.video) {
      const v = state.page.video();
      if (v) return await v.path();
    }
  } catch {}
  return null;
}

function finalizeVideo(pending, dir, runId) {
  try {
    clearRecordMeta(state.runDir);
  } catch {}
  if (!pending || !dir) return pending ?? null;
  const target = join(dir, `${runId}.webm`);
  try {
    if (pending !== target) {
      renameSync(pending, target);
      return target;
    }
  } catch {}
  return pending;
}

/** 读取当前 run 的 actions.jsonl（不存在时返回空数组）。 */
function currentActions() {
  try {
    if (!state.actionsFile || !existsSync(state.actionsFile)) return [];
    return parseActions(readFileSync(state.actionsFile, "utf8"));
  } catch {
    return [];
  }
}

function modelReady() {
  loadModelEnv(ENV_PATH);
  return missingModelVars(process.env).length === 0;
}

async function ensureBrowser(args = {}) {
  let blocked = BLOCKED;
  if (Array.isArray(args.blockedUrlPatterns) && args.blockedUrlPatterns.length > 0) {
    try {
      blocked = args.blockedUrlPatterns.map((p) => new RegExp(p));
    } catch (err) {
      const e = new Error(`blockedUrlPatterns 含非法正则：${String(err?.message || err)}`);
      e.__class = "E_INVALID_INPUT";
      throw e;
    }
  }
  const launchSig = {
    headless: args.headless !== false,
    persistentProfile: args.persistentProfile ?? null,
    storageStatePath: args.storageStatePath ?? null,
    cdpEndpoint: args.cdpEndpoint ?? null,
    viewport: args.viewport ?? null,
  };
  if (state.browser || state.context) {
    const changed = Object.keys(launchSig).some(
      (k) => launchSig[k] !== null && JSON.stringify(launchSig[k]) !== JSON.stringify(state.launch?.[k]),
    );
    if (changed) {
      const e = new Error("浏览器已打开且启动参数不同（headless/storageStatePath/persistentProfile/cdpEndpoint/viewport），请先 ui_close 再重开");
      e.__class = "E_INVALID_STATE";
      throw e;
    }
    return;
  }
  state.launch = launchSig;
  if (!state.runDir) ensureRun();
  const channel = process.env.DSH_MIDSCENE_CHROME_CHANNEL || "chrome";
  // 系统代理会把 ecloud.10086.cn 也劫持到本地代理，导致 ERR_EMPTY_RESPONSE；
  // 浏览器一律直连（与 scripts/ec_session.py 的 --no-proxy-server 对齐）。
  const launchOptions = { channel, headless: args.headless !== false, args: ["--no-proxy-server"], env: browserEnv() };
  const viewport =
    args.viewport && args.viewport.w && args.viewport.h
      ? { width: args.viewport.w, height: args.viewport.h }
      : null;
  if (viewport) launchOptions.viewport = viewport;
  if (state.recordDir) launchOptions.recordVideo = { dir: state.recordDir };
  try {
    if (args.persistentProfile) {
      state.context = await chromium.launchPersistentContext(args.persistentProfile, launchOptions);
      state.browser = null;
    } else if (args.cdpEndpoint) {
      state.browser = await chromium.connectOverCDP(args.cdpEndpoint);
      state.context = state.browser.contexts()[0] || (await state.browser.newContext());
    } else {
      const { viewport: launchViewport, ...browserLaunchOptions } = launchOptions;
      delete browserLaunchOptions.recordVideo;
      state.browser = await chromium.launch(browserLaunchOptions);
      const contextOptions = {
        ...(args.storageStatePath ? { storageState: args.storageStatePath } : {}),
        ...(launchViewport ? { viewport: launchViewport } : {}),
        ...(state.recordDir ? { recordVideo: { dir: state.recordDir } } : {}),
      };
      state.context = await state.browser.newContext(contextOptions);
    }
  } catch (err) {
    const text = String(err && err.message ? err.message : err);
    if (/distribution 'chrome' is not found|Executable doesn't exist|is not found/i.test(text)) {
      const msg =
        channel === "chrome"
          ? "浏览器不可用：未找到 Google Chrome（本插件默认 channel=chrome，不自动下载 Chromium）。装 Chrome，或设置 DSH_MIDSCENE_CHROME_CHANNEL=chromium 后运行 npx playwright install chromium"
          : "浏览器不可用：Chromium 未安装。运行 npx playwright install chromium";
      const e = new Error(msg);
      e.__class = "E_CHROME_MISSING";
      throw e;
    }
    throw err;
  }
  state.blocked = blocked;
  // 不注册 route 拦截：本机 Chrome 159 + Playwright 下，任何 context.route() 都会让主文档导航
  // 直接 net::ERR_FAILED（2026-12-17 实测，全局与逐正则均复现）。改为「事前 guard + 事后 URL 校验」。
  state.page = state.context.pages()[0] || (await state.context.newPage());
  attachNetworkHooks(state.page);
}

/** 事后阻断校验：动作/导航完成后若落在阻断 URL，立即报错并关闭页面，避免继续交互。 */
function assertNotBlocked() {
  const url = state.page?.url?.() ?? "";
  const reason = postBlockedReason(url, state.blocked);
  if (!reason) return;
  const e = new Error(reason);
  e.__class = "E_BLOCKED_URL";
  throw e;
}

async function ensureAgent() {
  if (state.agent) return state.agent;
  if (!modelReady()) {
    const e = new Error("模型配置未就绪：请在 ~/.dsh/secrets/midscene-model.env 填 MIDSCENE_MODEL_BASE_URL / API_KEY / NAME");
    e.__class = "E_MODEL_NOT_CONFIGURED";
    throw e;
  }
  if (!state.page) {
    const e = new Error("no page; call open first");
    e.__class = "E_INVALID_STATE";
    throw e;
  }
  state.agent = new PlaywrightPageAgent(state.page, {
    reportName: `dsh-midscene-${state.runId}`,
    forceSameTabNavigation: true,
  });
  return state.agent;
}

function attachNetworkHooks(page) {
  if (!state.net) state.net = { entries: [], pending: new Map() };
  const net = state.net;
  page.on("request", (req) => {
    net.pending.set(req, { method: req.method(), url: redactUrl(req.url()), t0: Date.now(), type: req.resourceType() });
  });
  const settle = (req) => {
    const p = net.pending.get(req);
    if (!p) return null;
    net.pending.delete(req);
    return p;
  };
  page.on("response", (res) => {
    const p = settle(res.request());
    if (!p) return;
    p.status = res.status();
    p.durMs = Date.now() - p.t0;
    net.entries.push(p);
    if (net.entries.length > 300) net.entries.shift();
  });
  page.on("requestfailed", (req) => {
    const p = settle(req);
    if (!p) return;
    p.failed = true;
    p.failure = req.failure()?.errorText || "failed";
    p.durMs = Date.now() - p.t0;
    net.entries.push(p);
    if (net.entries.length > 300) net.entries.shift();
  });
}

function netSummary() {
  const all = state.net?.entries ?? [];
  const failures = all.filter((e) => e.failed || (e.status && e.status >= 400));
  const slowest = [...all]
    .sort((a, b) => (b.durMs || 0) - (a.durMs || 0))
    .slice(0, 5)
    .map((e) => ({ url: e.url, method: e.method, status: e.status ?? null, durMs: e.durMs ?? null, failed: e.failed === true }));
  return {
    total: all.length,
    failuresCount: failures.length,
    failures: failures.slice(0, 20).map((e) => ({ url: e.url, method: e.method, status: e.status ?? null, failure: e.failure ?? null, durMs: e.durMs ?? null })),
    slowest,
  };
}

function currentActionsFor(file) {
  try {
    return readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => { try { return JSON.parse(line); } catch { return null; } })
      .filter(Boolean);
  } catch {
    return [];
  }
}

function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function aggregateStats(rows) {
  rows = rows.filter((r) => (r.tool || "unknown") !== "retention");
  const calls = rows.length;
  const ok = rows.filter((r) => r.ok === true).length;
  const lat = rows.map((r) => r.latencyMs).filter((n) => Number.isFinite(n));
  const byTool = new Map();
  for (const r of rows) {
    const key = r.tool || "unknown";
    const item = byTool.get(key) || { tool: key, calls: 0, fail: 0, lat: [] };
    item.calls += 1;
    if (r.ok !== true) item.fail += 1;
    if (Number.isFinite(r.latencyMs)) item.lat.push(r.latencyMs);
    byTool.set(key, item);
  }
  const tools = [...byTool.values()].map((t) => ({
    tool: t.tool,
    calls: t.calls,
    fail: t.fail,
    avgMs: t.lat.length ? Math.round(t.lat.reduce((a, b) => a + b, 0) / t.lat.length) : null,
  }));
  return {
    calls,
    ok,
    fail: calls - ok,
    failRate: calls ? Number(((calls - ok) / calls).toFixed(4)) : null,
    p50: percentile(lat, 50),
    p95: percentile(lat, 95),
    byTool: tools.sort((a, b) => b.calls - a.calls).slice(0, 10),
  };
}

async function pageState() {
  try {
    const text = await state.page.evaluate(() => document.body?.innerText?.slice(0, 2000) ?? "");
    return { url: state.page.url(), text };
  } catch {
    return { url: state.page.url(), text: "" };
  }
}

async function shot(tag, fullPage = false) {
  state.shotSeq += 1;
  const file = join(state.runDir, "screenshots", `${tag}-${String(state.shotSeq).padStart(3, "0")}.png`);
  try {
    await state.page.screenshot({ path: file, fullPage });
  } catch (err) {
    const e = new Error(`截图失败：${err?.message || err}`);
    e.__class = "E_SCREENSHOT_FAILED";
    throw e;
  }
  return file;
}

function dirSize(dir) {
  const walk = (p) => {
    let total = 0;
    for (const ent of readdirSync(p, { withFileTypes: true })) {
      const full = join(p, ent.name);
      if (ent.isDirectory()) total += walk(full);
      else {
        try { total += statSync(full).size; } catch {}
      }
    }
    return total;
  };
  try { return walk(dir); } catch { return 0; }
}

function reportPath() {
  const dir = process.env.MIDSCENE_RUN_DIR;
  if (!dir) return null;
  try {
    const rep = join(dir, "report");
    if (!existsSync(rep)) return null;
    const files = readdirSync(rep).filter((f) => f.endsWith(".html"));
    if (files.length === 0) return null;
    files.sort();
    return join(rep, files[files.length - 1]);
  } catch {
    return null;
  }
}

async function rebuildAgent() {
  if (state.agent) {
    try { await state.agent.destroy(); } catch {}
  }
  state.agent = null;
}

async function handle(cmd, args = {}) {
  if (typeof args.workspace === "string" && args.workspace.trim()) {
    const next = resolve(args.workspace.trim());
    if (next !== WORKSPACE) {
      if (state.runDir) {
        const e = new Error(`工作区已锁定为 ${WORKSPACE}，不能切换为 ${next}；先 close 再换工作区`);
        e.__class = "E_WORKSPACE_MISMATCH";
        throw e;
      }
      WORKSPACE = next;
    }
  }
  ensureRun(args.runId);
  switch (cmd) {
    case "status": {
      loadModelEnv(ENV_PATH);
      const rows = currentActions();
      const stats = summarize(rows);
      const runStats = aggregateStats(rows);
      const stale = state.recordDir ? null : orphanRecord(state.runDir, state.runId);
      return {
        runId: state.runId,
        model: {
          ready: modelReady(),
          missing: missingModelVars(process.env),
          name: process.env.MIDSCENE_MODEL_NAME || null,
          family: process.env.MIDSCENE_MODEL_FAMILY || null,
        },
        browser: state.browser || state.context ? "running" : "stopped",
        pageUrl: state.page ? state.page.url() : null,
        runDir: state.runDir,
        stats: { calls: stats.calls, okRate: stats.okRate, p95ms: stats.p95ms, fail: stats.fail },
        runStats,
        recent: recentActions(rows, 5),
        lastVideo: state.videoFile ?? null,
        activeRecording: !!state.recordDir,
        recordOrphan: stale,
      };
    }
    case "report": {
      const dir = state.runDir;
      const keep = Math.min(Math.max(Number(args.keep) || 20, 1), 200);
      let pruned = null;
      if (args.prune) {
        const before = dirSize(dir);
        const shotsDir = join(dir, "screenshots");
        try {
          const files = readdirSync(shotsDir).filter((f) => f.endsWith(".png")).sort();
          for (const f of files.slice(0, Math.max(files.length - keep, 0))) rmSync(join(shotsDir, f), { force: true });
        } catch {}
        try {
          rmSync(join(dir, "midscene"), { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
        } catch {
          // 报告文件可能仍被浏览器/写入句柄占用：本次跳过删除，下次 prune 再清
        }
        pruned = { bytesBefore: before, bytesAfter: dirSize(dir), keptScreenshots: keep };
      }
      let shots = [];
      try {
        shots = readdirSync(join(dir, "screenshots"))
          .filter((f) => f.endsWith(".png"))
          .sort()
          .map((f) => join(dir, "screenshots", f));
      } catch {}
      const rows = currentActions();
      return {
        runId: state.runId,
        runDir: dir,
        reportPath: pruned ? (existsSync(reportPath() ?? "") ? reportPath() : null) : reportPath(),
        screenshots: shots.slice(-40),
        actionsFile: state.actionsFile,
        video: state.videoFile ?? null,
        failures: failureRows(rows).slice(-20),
        ...(pruned ? { pruned } : {}),
      };
    }

    case "open": {
      await ensureBrowser(args);
      if (args.url) {
        const t0 = Date.now();
        try {
          await state.page.goto(args.url, { waitUntil: "domcontentloaded", timeout: 30000 });
          const isFile = String(args.url).startsWith("file:");
          await state.page.waitForLoadState("load", { timeout: 5000 }).catch(() => {});
          if (!isFile) await state.page.waitForLoadState("networkidle", { timeout: 2000 }).catch(() => {});
          await state.page.waitForTimeout(isFile ? 50 : 150);
        } catch (e) {
          const message = String(e?.message || e);
          const err = new Error(`打开页面失败：${message}`);
          err.__class = /net::ERR_/.test(message) ? "E_NAV_FAILED" : "E_OPEN_FAILED";
          logAction({ tool: "open", url: args.url, latencyMs: Date.now() - t0, ok: false, error: { class: err.__class, message: err.message.slice(0, 300) } });
          throw err;
        }
        assertNotBlocked();
        const png = await shot("open");
        logAction({ tool: "open", pageUrl: state.page.url(), latencyMs: Date.now() - t0, ok: true, screenshot: png });
        return { url: state.page.url(), title: await state.page.title(), screenshot: png, runId: state.runId };
      }
      return { url: state.page.url(), title: await state.page.title(), runId: state.runId };
    }
    case "act": {
      if (!args.prompt && !args.back) {
        const e = new Error("act 需要 prompt 或 back 至少其一");
        e.__class = "E_INVALID_INPUT";
        throw e;
      }
      const agent = await ensureAgent();
      const t0 = Date.now();
      let summary;
      let retried = false;
      let failure = null;
      if (args.back) {
        // @midscene 的 Agent 没有 back()，后退要走 Playwright 的 page.goBack()。
        const resp = await state.page.goBack({ waitUntil: "domcontentloaded", timeout: 15000 }).catch(() => null);
        if (!resp) {
          const e = new Error("当前页面没有可后退的历史记录");
          e.__class = "E_ACT_STUCK";
          throw e;
        }
        summary = `已后退到 ${state.page.url()}`;
      }
      else {
        // 用 abortSignal 给 act 加硬超时：尾部 40s+ 的案例会在这里被截断，而不是拖到宿主超时
        const budget = Number(args.timeoutMs)
          ? Math.max(5000, Number(args.timeoutMs) - 10000) // 比宿主超时早 10s 收口，避免外层先断
          : Math.max(5000, Number(args.timeout) || Number(process.env.DSH_MIDSCENE_ACT_TIMEOUT_MS) || 60000);
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), budget);
        const opts = { deepThink: !!args.deepThink, deepLocate: !!args.deepLocate, abortSignal: ctrl.signal };
        try {
          summary = await agent.act(args.prompt, opts);
        } catch (e) {
          failure = e;
        } finally {
          clearTimeout(timer);
        }
        const abortLike = /abort|timed? ?out/i.test(String(failure?.message || failure?.name || ""));
        if (actNeedsReplan(failure, summary) && !abortLike) {
          retried = true;
          try {
            summary = await agent.act(buildContextHint(await pageState(), args.prompt), opts);
            failure = null;
          } catch (e2) {
            failure = e2;
          }
        }
      }
      const png = await shot("act").catch(() => null);
      assertNotBlocked();
      if (failure) {
        const message = String(failure.message || failure);
        const cls = classifyActFailure(failure);
        failure.__class = failure.__class || cls;
        const friendly = cls === "E_ACT_TIMEOUT"
          ? `动作超时已中止（预算 ${Math.max(5, Math.round((Number(args.timeoutMs) ? Number(args.timeoutMs) - 10000 : 60000) / 1000))}s）`
          : message;
        failure.message = `${friendly}（建议改用 ui_tap/ui_input 做单步点击/输入，或把目标拆成更小的步骤）`;
        failure.__logged = true;
      }
      logAction({
        tool: "act",
        prompt: args.prompt || "(back)",
        pageUrl: state.page.url(),
        latencyMs: Date.now() - t0,
        ok: !failure,
        retried,
        error: failure ? { class: failure.__class, message: String(failure.message || failure).slice(0, 300) } : undefined,
        screenshot: png,
      });
      if (failure) throw failure;
      const out = { summary, url: state.page.url(), screenshot: png, reportPath: reportPath() };
      if (retried) out.note = "首次动作未生效，已带页面上下文自动重试一次";
      return out;
    }
    case "tap": {
      if (!args.prompt) {
        const e = new Error("tap 需要 prompt");
        e.__class = "E_INVALID_INPUT";
        throw e;
      }
      const agent = await ensureAgent();
      const t0 = Date.now();
      await agent.tap(args.prompt, { deepLocate: args.deepLocate !== false });
      assertNotBlocked();
      const png = await shot("tap");
      logAction({ tool: "tap", prompt: args.prompt, pageUrl: state.page.url(), latencyMs: Date.now() - t0, ok: true, screenshot: png });
      return { summary: `已点击：${args.prompt}`, url: state.page.url(), screenshot: png, reportPath: reportPath() };
    }
    case "input": {
      if (!args.prompt || typeof args.value !== "string") {
        const e = new Error("input 需要 prompt 与 value");
        e.__class = "E_INVALID_INPUT";
        throw e;
      }
      const agent = await ensureAgent();
      const t0 = Date.now();
      // v1.20 的正式签名是 input(locatePrompt, { value })，两参形式是已弃用重载（会颠倒参数）
      await agent.input(args.prompt, { value: args.value });
      assertNotBlocked();
      const png = await shot("input");
      logAction({ tool: "input", prompt: args.prompt, pageUrl: state.page.url(), latencyMs: Date.now() - t0, ok: true, screenshot: png });
      return { summary: inputSummary(args), url: state.page.url(), screenshot: png, reportPath: reportPath() };
    }
    case "upload": {
      if (!args.prompt || !Array.isArray(args.files) || args.files.length === 0) {
        const e = new Error("upload 需要 prompt 与 files（至少一个文件路径）");
        e.__class = "E_INVALID_INPUT";
        throw e;
      }
      // 目标站点白名单：默认空=禁止上传，避免把本地文件外发给任意站点。
      const allowedHosts = String(process.env.MIDSCENE_UPLOAD_HOSTS || "")
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      let uploadHost = "";
      try {
        uploadHost = new URL(state.page.url()).hostname.toLowerCase();
      } catch {
        uploadHost = "";
      }
      if (allowedHosts.length === 0 || !allowedHosts.includes(uploadHost)) {
        const e = new Error(
          `ui_upload 的目标站点 ${uploadHost || "未知"} 不在白名单内；请在插件设置里把该站点加入 uploadHosts`,
        );
        e.__class = "E_NOT_ALLOWED";
        throw e;
      }
      const agent = await ensureAgent();
      const page = state.page;
      const t0 = Date.now();
      // 先挂 filechooser 监听再点击，避免选择框在点击后才出现时错过
      const chooserPromise = page.waitForEvent("filechooser", { timeout: args.timeout || 15000 });
      await agent.tap(args.prompt, { deepLocate: args.deepLocate !== false });
      let via = "filechooser";
      let chooser = null;
      try {
        chooser = await chooserPromise;
      } catch {
        // 没有弹出文件框（拖拽上传/隐藏 input）：回退到首个 input[type=file]
        via = "input[type=file]";
        const input = page.locator('input[type="file"]').first();
        if ((await input.count()) === 0) {
          const e = new Error("未找到文件选择框，也没有 input[type=file]");
          e.__class = "E_UPLOAD_FAILED";
          throw e;
        }
        await input.setInputFiles(args.files);
      }
      if (chooser) await chooser.setFiles(args.files);
      const png = await shot("upload");
      logAction({ tool: "upload", prompt: args.prompt, pageUrl: state.page.url(), latencyMs: Date.now() - t0, ok: true, screenshot: png });
      return { summary: `已上传 ${args.files.length} 个文件（${via}）：${args.files.join(", ").slice(0, 200)}`, url: state.page.url(), screenshot: png, reportPath: reportPath() };
    }
    case "boolean": {
      if (!args.prompt) {
        const e = new Error("boolean 需要 prompt");
        e.__class = "E_INVALID_INPUT";
        throw e;
      }
      const agent = await ensureAgent();
      const t0 = Date.now();
      const answer = await agent.boolean(args.prompt);
      logAction({ tool: "boolean", prompt: args.prompt, pageUrl: state.page.url(), latencyMs: Date.now() - t0, ok: true });
      return { answer: !!answer, runId: state.runId, reportPath: reportPath() };
    }
    case "ask": {
      const agent = await ensureAgent();
      const t0 = Date.now();
      const answer = await agent.ask(args.prompt);
      logAction({ tool: "ask", prompt: args.prompt, pageUrl: state.page.url(), latencyMs: Date.now() - t0, ok: true });
      return { answer, runId: state.runId, reportPath: reportPath() };
    }
    case "assert": {
      const agent = await ensureAgent();
      const retries = Math.min(3, Math.max(0, Number(args.retries) || 0));
      const interval = Math.min(5000, Math.max(200, Number(args.intervalMs) || 3000));
      const t0 = Date.now();
      let lastErr = null;
      for (let attempt = 0; attempt <= retries; attempt += 1) {
        try {
          const assertion = args.assertion ?? args.prompt;
          const errorMsg = args.errorMsg ?? args.msg ?? undefined;
          if (!assertion) {
            const e = new Error("assert 需要 assertion");
            e.__class = "E_INVALID_INPUT";
            throw e;
          }
          const r = await agent.assert(assertion, errorMsg, args.context ? { context: String(args.context) } : undefined);
          const png = await shot("assert");
          logAction({ tool: "assert", prompt: args.prompt, attempt, latencyMs: Date.now() - t0, ok: true, screenshot: png });
          return { pass: true, message: r?.message ?? null, screenshot: png, reportPath: reportPath() };
        } catch (err) {
          lastErr = err;
          if (attempt < retries) await new Promise((r) => setTimeout(r, interval));
        }
      }
      const png = await shot("assert-fail");
      const message = String(lastErr?.message || lastErr);
      const cls = /timeout|timed out/i.test(message) ? "E_ASSERT_TIMEOUT" : "E_ASSERT_FAILED";
      // 断言失败时附一段页面可见文本，Agent 可据此改写断言而不是盲猜
      const pageText = digestText(
        await state.page.evaluate(() => document.body?.innerText ?? "").catch(() => ""),
        240,
      );
      const detail = pageText ? `${message}\n当前页面可见文本摘要（供改写断言参考）：${pageText}` : message;
      logAction({ tool: "assert", prompt: args.prompt, latencyMs: Date.now() - t0, ok: false, screenshot: png, error: { class: cls, message: detail.slice(0, 400) } });
      const e = new Error(detail);
      e.__class = cls;
      e.__logged = true;
      throw e;
    }
    case "query": {
      const agent = await ensureAgent();
      const t0 = Date.now();
      let data;
      const fn = agent.aiQuery || agent.query;
      if (typeof fn !== "function") {
        const e = new Error("当前 Midscene 版本不支持 query");
        e.__class = "E_NOT_SUPPORTED";
        throw e;
      }
      data = await fn.call(agent, args.demand, {
        domIncluded: !!args.domIncluded,
        screenshotIncluded: args.screenshotIncluded !== false,
      });
      const png = await shot("query");
      logAction({ tool: "query", prompt: args.demand, pageUrl: state.page.url(), latencyMs: Date.now() - t0, ok: true, screenshot: png });
      const empty = Array.isArray(data) && data.length === 0;
      return {
        data,
        screenshot: png,
        reportPath: reportPath(),
        ...(empty ? { warning: "模型未抽取到数据：可能页面无可抽取内容，或 demand 表述不够具体" } : {}),
      };
    }
    case "tabs": {
      if (!state.context) throw new Error("no browser; call open first");
      const pages = state.context.pages();
      const list = [];
      for (let i = 0; i < pages.length; i += 1) {
        list.push({ index: i, url: pages[i].url(), title: await pages[i].title().catch(() => "") });
      }
      if (args.index !== undefined && args.index !== null) {
        const idx = Number(args.index);
        if (!Number.isInteger(idx) || idx < 0 || idx >= pages.length) {
          const e = new Error(`index 越界：${idx}，共 ${pages.length} 个标签页`);
          e.__class = "E_INVALID_INPUT";
          throw e;
        }
        await rebuildAgent();
        state.page = pages[idx];
        await state.page.bringToFront();
        return { url: state.page.url(), title: await state.page.title(), activeIndex: idx };
      }
      const activeIndex = state.page ? pages.indexOf(state.page) : -1;
      return { tabs: list, activeIndex: activeIndex < 0 ? null : activeIndex };
    }
    case "login": {
      const need = ["main", "ramUser", "password"].filter((k) => typeof args[k] !== "string" || !args[k].trim());
      if (need.length) {
        const e = new Error("缺少登录字段：" + need.join(", "));
        e.__class = "E_INVALID_INPUT";
        throw e;
      }
      const loginUrl = args.loginUrl || "https://ecloud.10086.cn/op-login-static/login/ram";
      await ensureBrowser({ headless: args.headless !== false, blockedUrlPatterns: args.blockedUrlPatterns });
      await state.page.goto(loginUrl, { waitUntil: "domcontentloaded", timeout: 45000 });
      await state.page.waitForTimeout(2500);
      if (!state.page.url().includes("login")) {
        const sp = args.storageStatePath ? resolve(WORKSPACE, args.storageStatePath) : null;
        if (sp) {
          mkdirSync(dirname(sp), { recursive: true });
          await state.context.storageState({ path: sp });
        }
        return { stage: "logged_in", url: state.page.url(), storageStatePath: sp, screenshot: await shot("login") };
      }
      const fill = async (ph, value) => state.page.getByPlaceholder(ph, { exact: true }).first().fill(String(value));
      await fill("主账号名", args.main);
      await fill("RAM用户名", args.ramUser);
      await fill("RAM用户密码", args.password);
      await state.page.locator(".el-checkbox__inner").first().click();
      await state.page.waitForTimeout(300);
      await state.page.getByText("登录", { exact: true }).last().click();

      // 等落地结果：离开登录页 / 验证码弹窗 / 明确拒绝 / 风控
      const deadline = Date.now() + 25000;
      let outcome = null;
      let lastBody = "";
      while (Date.now() < deadline) {
        await state.page.waitForTimeout(500);
        lastBody = await state.page.locator("body").innerText().catch(() => "");
        if (lastBody.includes("安全风险")) {
          outcome = { kind: "risk" };
          break;
        }
        if (state.page.url().includes("/login/ram/modify")) {
          outcome = { kind: "reset" };
          break;
        }
        const dlg = state.page.locator(".el-dialog:visible, .el-message-box:visible").first();
        if ((await dlg.count()) > 0 && (await dlg.locator("img").count()) > 0) {
          outcome = { kind: "captcha", dialog: dlg };
          break;
        }
        if (!state.page.url().includes("login")) {
          outcome = { kind: "ok" };
          break;
        }
        if (lastBody.includes("账号或密码") || lastBody.includes("请输入主账号名") || lastBody.includes("请输入RAM")) {
          outcome = { kind: "reject" };
          break;
        }
      }

      if (!outcome) {
        const png = await shot("login-timeout");
        const e = new Error(`登录无响应（25s 内未离开登录页）：${lastBody.replace(/\s+/g, " ").slice(0, 120)}`);
        e.__class = "E_LOGIN_TIMEOUT";
        e.screenshot = png;
        throw e;
      }
      if (outcome.kind === "risk") {
        const e = new Error("登录被风控拦截（页面出现「安全风险」），请稍后再试");
        e.__class = "E_RISK_CONTROL";
        throw e;
      }
      if (outcome.kind === "reset") {
        const e = new Error("账号要求强制修改密码，请先人工处理后再登录");
        e.__class = "E_PASSWORD_RESET_REQUIRED";
        throw e;
      }
      if (outcome.kind === "reject") {
        const png = await shot("login-reject");
        const e = new Error(`登录被拒：${lastBody.replace(/\s+/g, " ").slice(0, 120)}`);
        e.__class = "E_LOGIN_REJECTED";
        e.screenshot = png;
        throw e;
      }
      if (outcome.kind === "captcha") {
        state.shotSeq += 1;
        const captchaImage = join(state.runDir, "screenshots", `captcha-${String(state.shotSeq).padStart(3, "0")}.png`);
        await outcome.dialog.locator("img").first().screenshot({ path: captchaImage });
        const png = await shot("login-captcha");
        logAction({ tool: "login", stage: "captcha", pageUrl: state.page.url(), ok: true, screenshot: png, captchaImage });
        return { stage: "captcha", captchaImage, screenshot: png, url: state.page.url(), reportPath: reportPath() };
      }
      const statePath = args.storageStatePath ? resolve(WORKSPACE, args.storageStatePath) : null;
      if (statePath) {
        mkdirSync(dirname(statePath), { recursive: true });
        await state.context.storageState({ path: statePath });
      }
      const png = await shot("login");
      logAction({ tool: "login", stage: "logged_in", pageUrl: state.page.url(), ok: true, screenshot: png });
      return { stage: "logged_in", url: state.page.url(), storageStatePath: statePath, screenshot: png };
    }

    case "login_code": {
      if (!state.page) {
        const e = new Error("no page; call login first");
        e.__class = "E_INVALID_STATE";
        throw e;
      }
      const dlg = state.page.locator(".el-dialog:visible, .el-message-box:visible").first();
      if ((await dlg.count()) === 0) {
        const e = new Error("当前没有验证码弹窗（可能已登录或已过期）");
        e.__class = "E_INVALID_STATE";
        throw e;
      }
      await dlg.locator("input").first().fill(String(args.code ?? ""));
      await dlg.getByText("确定", { exact: true }).first().click();
      await state.page.waitForTimeout(6000);
      const body = await state.page.locator("body").innerText();
      if (body.includes("安全风险")) {
        const e = new Error("登录被风控拦截（页面出现「安全风险」），请稍后再试");
        e.__class = "E_RISK_CONTROL";
        throw e;
      }
      if (body.includes("验证码") || body.includes("安全保护")) {
        state.shotSeq += 1;
        const captchaImage = join(state.runDir, "screenshots", `captcha-${String(state.shotSeq).padStart(3, "0")}.png`);
        const still = state.page.locator(".el-dialog:visible, .el-message-box:visible").first();
        if ((await still.count()) > 0) {
          await still.locator("img").first().screenshot({ path: captchaImage }).catch(() => {});
        }
        const png = await shot("login-captcha-retry");
        return { stage: "captcha", retry: true, captchaImage, screenshot: png, url: state.page.url() };
      }
      const statePath = args.storageStatePath ? resolve(WORKSPACE, args.storageStatePath) : null;
      if (statePath) {
        mkdirSync(dirname(statePath), { recursive: true });
        await state.context.storageState({ path: statePath });
      }
      const png = await shot("login-code");
      logAction({ tool: "login_code", pageUrl: state.page.url(), ok: true, screenshot: png });
      return { stage: "logged_in", url: state.page.url(), storageStatePath: statePath, screenshot: png };
    }

    case "login_state": {
      if (!state.context) {
        const e = new Error("no browser; call open/login first");
        e.__class = "E_INVALID_STATE";
        throw e;
      }
      const out = args.outPath ? resolve(WORKSPACE, args.outPath) : join(WORKSPACE, "_tmp", "storage-state.json");
      mkdirSync(dirname(out), { recursive: true });
      await state.context.storageState({ path: out });
      return { file: out };
    }

    case "record": {
      if (args.stop) {
        const dir = state.recordDir;
        const runId = state.runId;
        const stopUrl = state.page ? state.page.url() : null;
        const pending = await captureVideoPath();
        await rebuildAgent();
        try { if (state.context) await state.context.close(); } catch {}
        try { if (state.browser) await state.browser.close(); } catch {}
        state.browser = null; state.context = null; state.page = null; state.recordDir = null;
        const video = finalizeVideo(pending, dir, runId);
        state.videoFile = video;
        // 一致性校验：视频真的落盘了吗？停录时的页面是不是预期那一页？
        const expectUrl = typeof args.expectUrl === "string" && args.expectUrl ? args.expectUrl : null;
        let problem = null;
        if (!video) {
          problem = { class: "E_RECORD_MISSING", message: "没有拿到视频文件：record start 必须在 open 之前调用（video 挂在浏览器 context 上）" };
        } else {
          try {
            if (statSync(video).size === 0) problem = { class: "E_RECORD_MISSING", message: `视频文件为 0 字节：${video}` };
          } catch {
            problem = { class: "E_RECORD_MISSING", message: `视频文件不存在：${video}` };
          }
        }
        if (!problem && expectUrl && stopUrl && !stopUrl.startsWith(expectUrl)) {
          problem = {
            class: "E_RECORD_MISMATCH",
            message: `停止录制时页面是 ${stopUrl}，与 expectUrl ${expectUrl} 不符；视频已保存：${video ?? "(未拿到)"}`,
          };
        }
        logAction({
          tool: "record",
          ok: !problem,
          video,
          pageUrl: stopUrl,
          ...(problem ? { error: { class: problem.class, message: problem.message } } : {}),
        });
        if (problem) {
          const e = new Error(problem.message);
          e.__class = problem.class;
          e.__logged = true;
          throw e;
        }
        return { videoFile: video, pageUrl: stopUrl };
      }
      if (state.browser || state.context) {
        const e = new Error("record 必须在 open 之前启动");
        e.__class = "E_INVALID_STATE";
        throw e;
      }
      ensureRun();
      const dir = args.outDir ? resolve(WORKSPACE, String(args.outDir)) : join(state.runDir, "video");
      mkdirSync(dir, { recursive: true });
      writeRecordMeta(state.runDir, { runId: state.runId, dir });
      state.recordDir = dir;
      return { recording: true, dir };
    }

    case "screenshot": {
      if (!state.page) {
        const e = new Error("no page; call open first");
        e.__class = "E_INVALID_STATE";
        throw e;
      }
      const t0 = Date.now();
      const out = typeof args.outPath === "string" && args.outPath ? args.outPath : typeof args.path === "string" && args.path ? args.path : null;
      const fullPage = !!args.fullPage;
      if (out) {
        const file = resolve(WORKSPACE, out);
        mkdirSync(dirname(file), { recursive: true });
        await state.page.screenshot({ path: file, fullPage });
        logAction({ tool: "screenshot", pageUrl: state.page.url(), latencyMs: Date.now() - t0, ok: true, screenshot: file });
        return { file };
      }
      const png = await shot("shot", fullPage);
      logAction({ tool: "screenshot", pageUrl: state.page.url(), latencyMs: Date.now() - t0, ok: true, screenshot: png });
      return { file: png };
    }
    case "probe": {
      if (!state.page) {
        const e = new Error("no page; call open first");
        e.__class = "E_INVALID_STATE";
        throw e;
      }
      if (!args.selector) {
        const e = new Error("probe 需要 selector");
        e.__class = "E_INVALID_INPUT";
        throw e;
      }
      const t0 = Date.now();
      const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 50);
      const base = await state.page.evaluate(
        ({ selector, limit }) => {
          const nodes = [...document.querySelectorAll(selector)].slice(0, limit);
          const items = nodes.map((el) => {
            const r = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            return {
              text: (el.innerText || el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 200),
              tag: el.tagName.toLowerCase(),
              disabled:
                !!el.disabled ||
                el.getAttribute("aria-disabled") === "true" ||
                el.classList.contains("disabled") ||
                el.classList.contains("is-disabled"),
              title: el.getAttribute("title") || "",
              ariaLabel: el.getAttribute("aria-label") || "",
              ariaDisabled: el.getAttribute("aria-disabled") || "",
              visible: !!(el.offsetParent !== null || (cs.position === "fixed" && cs.display !== "none")),
              rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
              cursor: cs.cursor,
              opacity: cs.opacity,
              color: cs.color,
            };
          });
          return { count: nodes.length, items, vw: innerWidth, vh: innerHeight };
        },
        { selector: args.selector, limit },
      );
      // 悬停 tooltip：只对前 5 个可见元素采样，避免 probe 变慢
      const tooltips = [];
      if (args.hoverTooltip !== false) {
        const handles = await state.page.locator(args.selector).elementHandles();
        for (const el of handles.slice(0, 5)) {
          try {
            await el.hover({ timeout: 1500 });
            await state.page.waitForTimeout(300);
          } catch {}
        }
        try {
          tooltips.push(
            ...(await state.page.evaluate(() =>
              [...document.querySelectorAll('[role="tooltip"], [class*="tooltip"], [class*="popper"]')]
                .filter((n) => n.offsetParent !== null || getComputedStyle(n).position === "fixed")
                .map((n) => (n.textContent || "").trim().slice(0, 200))
                .filter(Boolean),
            )),
          );
        } catch {}
      }
      const allInView = base.items.every((i) => i.rect.x >= 0 && i.rect.y >= 0 && i.rect.x + i.rect.w <= base.vw && i.rect.y + i.rect.h <= base.vh);
      const png = await shot("probe").catch(() => null);
      logAction({ tool: "probe", prompt: args.selector, pageUrl: state.page.url(), latencyMs: Date.now() - t0, ok: true, screenshot: png });
      return { ...base, tooltips: [...new Set(tooltips)], allInView, screenshot: png };
    }
    case "net": {
      const base = netSummary();
      let savedPath = null;
      if (args.save === true) {
        savedPath = join(state.runDir, "network.json");
        writeFileSync(
          savedPath,
          JSON.stringify({ runId: state.runId, capturedAt: new Date().toISOString(), ...base, entries: state.net?.entries ?? [] }, null, 2),
          "utf8",
        );
        logAction({ tool: "net", ok: true, savedPath, total: base.total, failures: base.failuresCount });
      }
      return { ...base, savedPath };
    }
    case "stats": {
      const days = Number.isFinite(args.days) ? Math.max(1, Math.min(90, args.days)) : 7;
      const cutoff = Date.now() - days * 86400000;
      const root = join(WORKSPACE, "_tmp", "midscene_run");
      const rows = [];
      const runs = [];
      if (existsSync(root)) {
        for (const name of readdirSync(root)) {
          const file = join(root, name, "actions.jsonl");
          if (!existsSync(file)) continue;
          const st = statSync(file);
          if (st.mtimeMs < cutoff) continue;
          runs.push(name);
          rows.push(...currentActionsFor(file));
        }
      }
      const agg = aggregateStats(rows);
      let savedPath = null;
      if (args.save === true) {
        const dir = join(WORKSPACE, "_analysis", "midscene");
        mkdirSync(dir, { recursive: true });
        savedPath = join(dir, "stats.json");
        writeFileSync(savedPath, JSON.stringify({ generatedAt: new Date().toISOString(), days, runs: runs.length, ...agg }, null, 2), "utf8");
      }
      return { days, runs: runs.length, ...agg, savedPath };
    }
    case "close": {
      return await teardown();
    }
    default: {
      const e = new Error(`unknown cmd: ${cmd}`);
      e.__class = "E_UNKNOWN_CMD";
      throw e;
    }
  }
}

let pending = 0;
const rl = createInterface({ input: process.stdin });

async function handleLine(s) {
  let req;
  try {
    req = JSON.parse(s);
  } catch {
    process.stdout.write(
      JSON.stringify({ id: null, ok: false, error: { class: "E_BAD_JSON", message: "invalid JSON line" } }) + "\n",
    );
    return;
  }
  try {
    const budget = CMD_DEADLINE[req.cmd] ?? CMD_DEADLINE.default;
    let timer = null;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const e = new Error(`命令 ${req.cmd} 超过 ${budget}ms 未完成，已返回超时（底层操作可能仍在收尾）`);
        e.__class = "E_CMD_TIMEOUT";
        reject(e);
      }, budget);
    });
    let result;
    try {
      result = await Promise.race([handle(req.cmd, req.args || {}), timeout]);
    } finally {
      clearTimeout(timer);
    }
    process.stdout.write(JSON.stringify({ id: req.id, ok: true, result }) + "\n");
  } catch (err) {
    let cls = err.__class || err.name || "Error";
    let msg = String(err.message || err).slice(0, 600);
    if (isBrowserClosed(msg)) {
      cls = "E_BROWSER_CLOSED";
      msg += ` | ${CLOSED_HINT}`;
    }
    if (classifyActFailure(err) === "E_ACT_STUCK") {
      cls = "E_ACT_STUCK";
      msg += " | 提示：目标可能是灰置/不可交互元素，或提示词无法落到可操作元素；建议改用 ui_query/ui_screenshot 取证，或直接 ui_open 深链接。";
    }
    if (!err.__logged && req.cmd && req.cmd !== "status" && req.cmd !== "report") {
      logAction({ tool: req.cmd, ok: false, error: { class: cls, message: msg } });
    }
    process.stdout.write(
      JSON.stringify({
        id: req.id,
        ok: false,
        error: { class: cls, message: msg },
      }) + "\n",
    );
  }
}

let chain = Promise.resolve();
rl.on("line", (line) => {
  const s = line.trim();
  if (!s) return;
  pending += 1;
  chain = chain.then(() => handleLine(s)).finally(() => {
    pending -= 1;
  });
});

async function shutdown() {
  try {
    await Promise.race([teardown(), new Promise((resolve) => setTimeout(resolve, 5000))]);
  } catch {}
  process.exit(0);
}
for (const sig of ["SIGTERM", "SIGBREAK", "SIGINT"]) {
  process.on(sig, () => { shutdown().catch(() => process.exit(0)); });
}

rl.on("close", () => {
  const waitIdle = () => (pending > 0 ? setTimeout(waitIdle, 20) : shutdown());
  waitIdle();
});
