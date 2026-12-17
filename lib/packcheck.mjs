/**
 * 发布内容自检（npm pack --dry-run 的真实文件清单）。
 *
 * 背景：0.6.5 的 `files` 白名单漏了 `fixtures/`，Release 附件里没有夹具，
 * 但 README 的离线验证命令要用它。这里把「包里该有什么、不该有什么」
 * 固定成清单，CI 每次跑 `node scripts/check-pack.mjs` 自检。
 *
 * 清单用仓库相对路径（即 tar 里的 `package/xxx` 去掉前缀），
 * 这样 dry-run 清单和解包后的路径都能直接比对。
 */

export const REQUIRED_ENTRIES = [
  'package.json',
  'index.js',
  'index.d.ts',
  'client.js',
  'cordis.patch.yml',
  'README.md',
  'LICENSE',
  'NOTICE',
  'CHANGELOG.md',
  'locale/zh.json',
  'lib/policy.mjs',
  'runner/bridge.mjs',
  'runner/package.json',
  'scripts/check-pack.mjs',
  'docs/compatibility.md',
  'fixtures/form.html',
  'fixtures/table.html',
  'fixtures/states.html',
  'fixtures/tabs.html',
];

export const FORBIDDEN_PREFIXES = ['node_modules/', 'runner/node_modules/', '_tmp/', '.git/'];

const strip = (p) => p.replace(/^package[\\/]/, '').replace(/\\/g, '/');

/** @param {string[]} files 归档条目或 dry-run 路径 */
export function missingEntries(files) {
  const set = new Set(files.map(strip));
  return REQUIRED_ENTRIES.filter((p) => !set.has(p));
}

/** @param {string[]} files 归档条目或 dry-run 路径 */
export function forbiddenEntries(files) {
  const normalized = files.map(strip);
  return normalized.filter((p) => FORBIDDEN_PREFIXES.some((prefix) => p.startsWith(prefix)));
}

/** dry-run 的 files 数组 → 路径列表（剔除目录条目）。 */
export function packPaths(files) {
  return files.filter((f) => f && !f.isDirectory).map((f) => strip(f.path));
}