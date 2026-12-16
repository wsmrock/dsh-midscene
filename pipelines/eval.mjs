// eval：确定性场景回归（不调模型），跑场景集并输出逐场景 JSON 结果。
// 用法：
//   node plugins/dsh-midscene/pipelines/eval.mjs --scenario plugins/dsh-midscene/pipelines/golden/scenarios.json --out _analysis/midscene/golden-<日期>.json
// 场景文件格式见 golden/scenarios.json 的 comment 字段。
import { fileURLToPath } from 'node:url';
import { readJson, writeJson, parseArgs, requireFromRunner, fail } from './common.mjs';

const { chromium } = requireFromRunner('playwright');
const args = parseArgs();
const scenarioFile = args.scenario || fileURLToPath(new URL('./golden/scenarios.json', import.meta.url));
const out = args.out || `_analysis/midscene/golden-${Date.now()}.json`;
const headless = args.headed !== 'true';
const scenarios = readJson(scenarioFile).scenarios || [];

async function runScenario(browser, scenario) {
  const started = Date.now();
  const context = await browser.newContext({ viewport: scenario.viewport || { width: 1440, height: 900 }, storageState: scenario.storageState });
  const page = await context.newPage();
  const consoleErrors = [];
  const httpErrors = [];
  page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 300)); });
  page.on('requestfailed', (req) => httpErrors.push({ url: req.url().slice(0, 200), failure: req.failure()?.errorText }));
  page.on('response', (res) => { if (res.status() >= 500) httpErrors.push({ url: res.url().slice(0, 200), status: res.status() }); });
  const steps = [];
  let pass = true;
  try {
    for (const step of scenario.steps || []) {
      const stepStart = Date.now();
      let detail = null;
      try {
        if (step.op === 'goto') { await page.goto(step.url || scenario.url, { waitUntil: 'domcontentloaded', timeout: step.timeoutMs || 30000 }); }
        else if (step.op === 'wait') { await page.waitForTimeout(step.ms || 1000); }
        else if (step.op === 'waitForText') { await page.getByText(step.text, { exact: step.exact === true }).first().waitFor({ timeout: step.timeoutMs || 15000 }); }
        else if (step.op === 'expectVisible') { detail = { visible: await page.getByText(step.text, { exact: step.exact === true }).first().isVisible({ timeout: step.timeoutMs || 5000 }).catch(() => false) }; }
        else if (step.op === 'expectPlaceholder') { detail = { found: await page.locator(`input[placeholder="${step.placeholder}"]`).count() }; }
        else if (step.op === 'expectSelectorCount') { detail = { count: await page.locator(step.selector).count() }; }
        else if (step.op === 'fill') { await page.locator(step.selector).first().fill(step.value || ''); }
        else if (step.op === 'click') { await page.locator(step.selector).first().click({ timeout: step.timeoutMs || 10000 }); }
        else if (step.op === 'screenshot') { detail = { file: await page.screenshot({ path: step.path, fullPage: false }) && step.path }; }
        else throw new Error(`未知 op: ${step.op}`);
        const ok = check(step, detail);
        steps.push({ op: step.op, ok, detail, durationMs: Date.now() - stepStart });
        if (!ok) pass = false;
      } catch (error) {
        steps.push({ op: step.op, ok: false, error: String(error.message || error), durationMs: Date.now() - stepStart });
        pass = false;
      }
    }
    if (scenario.consoleClean !== false) {
      const consoleOk = consoleErrors.length === 0;
      steps.push({ op: 'consoleClean', ok: consoleOk, detail: { count: consoleErrors.length } });
      if (!consoleOk && scenario.strictConsole === true) pass = false;
    }
    steps.push({ op: 'http5xxClean', ok: httpErrors.filter((e) => e.status).length === 0, detail: { errors: httpErrors } });
  } finally {
    await context.close();
  }
  return {
    name: scenario.name,
    url: scenario.url,
    pass,
    durationMs: Date.now() - started,
    steps,
    consoleErrors,
    httpErrors,
  };
}

function check(step, detail) {
  if (step.op === 'expectVisible') return detail.visible === true;
  if (step.op === 'expectPlaceholder') return detail.found > 0;
  if (step.op === 'expectSelectorCount') return step.min === undefined ? detail.count > 0 : detail.count >= step.min;
  return true;
}

const browser = await chromium.launch({ channel: 'chrome', headless });
const results = [];
for (const scenario of scenarios) {
  process.stderr.write(`[eval] ${scenario.name} ...\n`);
  results.push(await runScenario(browser, scenario));
}
await browser.close();
const summary = {
  ok: results.every((r) => r.pass),
  generatedAt: new Date().toISOString(),
  scenarioFile,
  passed: results.filter((r) => r.pass).length,
  total: results.length,
  results,
};
writeJson(out, summary);
console.log(JSON.stringify({ ok: summary.ok, passed: summary.passed, total: summary.total, out }, null, 2));
process.exitCode = summary.ok ? 0 : 1;