import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_RUNNER_PATH, PLUGIN_ROOT } from "../index.js";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

test("补丁不含本机绝对路径，runnerPath 不写进补丁", () => {
  const patch = readFileSync(join(root, "cordis.patch.yml"), "utf8");
  assert.doesNotMatch(patch, /[A-Za-z]:[\\/]/, "cordis.patch.yml 不应出现 Windows 绝对路径");
  assert.doesNotMatch(patch, /runnerPath:/, "runnerPath 应来自插件自身目录，不写进补丁");
  assert.doesNotMatch(patch, /envFile:/, "envFile 应使用默认值，不写进补丁");
});

test("runner 默认路径取自插件目录而不是工作区布局", () => {
  assert.equal(DEFAULT_RUNNER_PATH, join(PLUGIN_ROOT, "runner", "bridge.mjs"));
});

test("npm 打包白名单精确覆盖运行文件且不含依赖目录", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  for (const dir of ["pipelines", "scripts", "lib", "docs", "locale", "assets"]) {
    assert.ok(pkg.files.includes(dir), `files 缺少 ${dir}`);
  }
  for (const file of ["index.js", "index.d.ts", "cordis.patch.yml", "runner/bridge.mjs", "runner/model-verify.mjs", "runner/package.json", "README.md", "README.en.md", "LICENSE", "NOTICE"]) {
    assert.ok(pkg.files.includes(file), `files 缺少 ${file}`);
  }
  assert.ok(!pkg.files.some((f) => String(f).includes("node_modules")), "files 不应包含 node_modules");
});
