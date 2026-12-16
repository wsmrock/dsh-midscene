#!/usr/bin/env node
/**
 * 一键安装 runner 依赖并检查浏览器前置。
 *
 *   node scripts/setup.mjs           # 安装（缺依赖时）并检查 Chrome
 *   node scripts/setup.mjs --check   # 只检查，不安装
 *
 * 插件安装在 profile 里（pnpm link）不会自动装 runner 子目录的依赖，
 * 所以首次使用前跑一次本脚本。
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const runner = join(root, "runner");
const depsDir = join(runner, "node_modules", "@midscene", "web");
const checkOnly = process.argv.includes("--check");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

if (checkOnly) {
  console.log(existsSync(depsDir) ? "[setup] runner 依赖：已安装" : "[setup] runner 依赖：缺失（运行 node scripts/setup.mjs）");
} else if (!existsSync(depsDir)) {
  console.log(`[setup] 安装 runner 依赖到 ${runner} ……`);
  const r = spawnSync(npm, ["install", "--no-audit", "--no-fund"], {
    cwd: runner,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (r.status !== 0) {
    console.error("[setup] npm install 失败，请查看上面的输出");
    process.exit(r.status || 1);
  }
  console.log("[setup] runner 依赖安装完成");
} else {
  console.log("[setup] runner 依赖：已安装");
}

const candidates =
  process.platform === "win32"
    ? [
        `${process.env.PROGRAMFILES}\\Google\\Chrome\\Application\\chrome.exe`,
        `${process.env["PROGRAMFILES(X86)"]}\\Google\\Chrome\\Application\\chrome.exe`,
        `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
      ]
    : process.platform === "darwin"
      ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
      : ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/opt/google/chrome/chrome"];

const chrome = candidates.find((p) => p && p !== "undefined" && existsSync(p));
if (chrome) {
  console.log(`[setup] Google Chrome：${chrome}`);
} else if (process.env.DSH_MIDSCENE_CHROME_CHANNEL === "chromium") {
  console.log("[setup] 已配置 DSH_MIDSCENE_CHROME_CHANNEL=chromium：请确保已执行 npx playwright install chromium");
} else {
  console.log(
    "[setup] 未找到 Google Chrome：安装 Chrome，或设置 DSH_MIDSCENE_CHROME_CHANNEL=chromium 后运行 npx playwright install chromium",
  );
}
