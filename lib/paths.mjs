// runner 入口路径的解析与校验（纯函数 + 一次文件系统探测），Host 与单测共用。
import { existsSync, statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

/** 允许的 runner 入口后缀。 */
export const RUNNER_EXTS = ['.mjs', '.js'];

/**
 * 解析 runner 入口：空值回落 fallback；相对路径按工作区解析（与 outPath 语义一致）。
 * 返回绝对路径字符串；fallback 与 value 都为空时返回 ''。
 */
export function resolveRunnerPath(value, workspace, fallback = '') {
  const raw = typeof value === 'string' ? value.trim() : '';
  const chosen = raw !== '' ? raw : (typeof fallback === 'string' ? fallback.trim() : '');
  if (chosen === '') return '';
  return isAbsolute(chosen) ? resolve(chosen) : resolve(workspace || process.cwd(), chosen);
}

/** 后缀校验：返回错误说明或 null。 */
export function extensionProblem(filePath) {
  const lower = String(filePath || '').toLowerCase();
  return RUNNER_EXTS.some((ext) => lower.endsWith(ext)) ? null : `runner 入口需为 .mjs/.js：${filePath}`;
}

/**
 * 探测 runner 入口是否可用：返回 { ok, code, message }。
 * code 用于工具错误分类（E_RUNNER_PATH_INVALID）。
 */
export function checkRunnerFile(filePath) {
  if (!filePath) {
    return { ok: false, code: 'E_RUNNER_PATH_INVALID', message: 'runner 入口为空（留空 = 用插件自带 runner）' };
  }
  if (!existsSync(filePath)) {
    return { ok: false, code: 'E_RUNNER_PATH_INVALID', message: `runner 入口不存在：${filePath}（留空 = 用插件自带 runner）` };
  }
  try {
    if (!statSync(filePath).isFile()) {
      return { ok: false, code: 'E_RUNNER_PATH_INVALID', message: `runner 入口不是文件：${filePath}` };
    }
  } catch (err) {
    return { ok: false, code: 'E_RUNNER_PATH_INVALID', message: `runner 入口不可读：${filePath}（${err?.message || err}）` };
  }
  const ext = extensionProblem(filePath);
  if (ext) return { ok: false, code: 'E_RUNNER_PATH_INVALID', message: ext };
  return { ok: true, code: null, message: '' };
}

/**
 * 从 runner 的 stderr 里挑出真正的原因行：取**最后**一条 `Error: ...`（最近一次崩溃），
 * 其次 `code: 'MODULE_NOT_FOUND'` 这类提示；都没有则截尾部。结果压成单行并去 ANSI。
 */
export function firstErrorLine(stderr, limit = 300) {
  const text = String(stderr || '').replace(/\u001b\[[0-9;]*m/g, '');
  const matches = [...text.matchAll(/^\s*(?:Uncaught\s+)?(\w*Error):\s+.+$/gm)];
  if (matches.length > 0) {
    return matches[matches.length - 1][0].replace(/\s+/g, ' ').trim().slice(0, limit);
  }
  const code = [...text.matchAll(/code:\s*'([A-Z_]+)'/g)];
  if (code.length > 0) return `Node 退出码 ${code[code.length - 1][1]}`;
  const tail = text.replace(/\s+/g, ' ').trim();
  return tail === '' ? '(无 stderr 输出)' : tail.slice(-limit);
}
