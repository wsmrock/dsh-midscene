// evidence：深链接取证——滚进视口、元素截图 + 整屏截图 + DOM 探针 JSON，并判定是否全在视口内。
// 用法：
//   node plugins/dsh-midscene/pipelines/evidence.mjs \
//     --url "https://..." --anchor "功能" --selector ".provider-detail-item.disabled" \
//     --note "技能开关被禁用且无提示" --out issues/MY-XX/logs
// 退出码 0 仅当 probe.all_in_view === true（同项目取证纪律）。
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs, requireFromRunner, fail, WORKSPACE } from './common.mjs';

const { chromium } = requireFromRunner('playwright');
const args = parseArgs();
const url = args.url;
const selector = args.selector;
if (!url || !selector) fail('必须提供 --url 与 --selector');

const outDir = resolve(args.out || '_tmp/midscene_evidence');
mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const baseName = args.name || `evidence-${stamp}`;
const viewport = { width: Number(args.width || 1600), height: Number(args.height || 950) };

const browser = await chromium.launch({ channel: 'chrome', headless: args.headed !== 'true' });
const context = await browser.newContext({ viewport, storageState: args.storageState });
const page = await context.newPage();
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
await page.waitForTimeout(Number(args.settleMs || 1500));

if (args.anchor) {
  const anchor = page.getByText(args.anchor, { exact: false }).first();
  if (await anchor.count()) {
    await anchor.scrollIntoViewIfNeeded().catch(() => {});
    await page.waitForTimeout(400);
  }
}

const probe = await page.evaluate((sel) => {
  const nodes = [...document.querySelectorAll(sel)];
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const items = nodes.map((node, index) => {
    const rect = node.getBoundingClientRect();
    const visible = node.offsetParent !== null || getComputedStyle(node).position === 'fixed';
    return {
      index,
      text: (node.innerText || node.textContent || '').trim().slice(0, 120),
      rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
      visible,
      disabled: node.matches(':disabled') || node.getAttribute('aria-disabled') === 'true' || node.classList.contains('disabled'),
      title: node.getAttribute('title'),
      ariaLabel: node.getAttribute('aria-label'),
      inViewport: visible && rect.top >= 0 && rect.left >= 0 && rect.bottom <= vh && rect.right <= vw,
    };
  });
  return { url: location.href, title: document.title, viewport: { width: vw, height: vh }, count: items.length, items, all_in_view: items.length > 0 && items.every((item) => item.inViewport) };
}, selector);

const files = {};
files.viewport = join(outDir, `${baseName}.png`);
await page.screenshot({ path: files.viewport });
const first = page.locator(selector).first();
if (await first.count()) {
  files.element = join(outDir, `${baseName}-element.png`);
  await first.scrollIntoViewIfNeeded().catch(() => {});
  await first.screenshot({ path: files.element }).catch(() => { files.element = null; });
}
const probeFile = join(outDir, `${baseName}.probe.json`);
writeFileSync(probeFile, JSON.stringify({ ...probe, note: args.note || '', files }, null, 2), 'utf8');
await context.close();
await browser.close();
console.log(JSON.stringify({ ok: probe.all_in_view, all_in_view: probe.all_in_view, count: probe.count, probe: probeFile, files }, null, 2));
process.exitCode = probe.all_in_view ? 0 : 1;