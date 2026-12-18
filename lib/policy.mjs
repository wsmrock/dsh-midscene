/**
 * dsh-midscene 的纯安全闸：命令白名单、禁用字符、URL 主机白名单、请求头白名单。
 *
 * 抽成无副作用的纯函数，index.js 只负责 I/O 与统一返回壳；
 * 这样 `node --test tests/` 不启动浏览器、不调模型也能覆盖全部判定分支。
 *
 * @module dsh-midscene/lib/policy
 */

/** open/connect 时默认拦掉的路径片段（金额/交易类页面）。 */
export const DEFAULT_BLOCKED_URL_PATTERNS = ['/order', '/pay', '/refund', '/billing/export'];

/** exec_http 默认允许的主机。 */
export const DEFAULT_HTTP_HOSTS = ['ecloud.10086.cn', 'moma.cmecloud.cn'];

/** exec_http 允许透传的请求头（避免把 Cookie/Authorization 带进本地记录）。 */
export const SAFE_HEADERS = new Set(['accept', 'accept-language', 'cache-control']);

/** exec_ps 白名单：只允许项目脚本与只读工具。 */
export const PS_ALLOW = [
  /^python\s+scripts[\/\\][\w\-\.]+\.py(\s|$)/,
  /^node\s+scripts[\/\\][\w\-\.]+\.(js|mjs|cjs)(\s|$)/,
  /^node\s+plugins[\/\\][\w\-\.\/\\]+\.(js|mjs|cjs)(\s|$)/,
  /^git\s+(status|diff|log|show|rev-parse)(\s|$)/,
  /^rg\s+/,
  /^where\s+[\w\-\.]+$/,
  /^python\s+-m\s+pytest(\s|$)/,
];

/** exec_ps 禁止规则：删除/下载/关机类。 */
export const PS_FORBID = [
  /\brm\s+-rf\b/i,
  /\bdel\s+\/[sf]/i,
  /\bformat\s+[a-z]:/i,
  /curl\s.*\|\s*(sh|bash|iex)/i,
  /powershell\s.*(downloadstring|invoke-webrequest\s.*-outfile)/i,
  /\bRemove-Item\s.*-Recurse/i,
  /(^|\s)(shutdown|reboot|taskkill\s+\/f\s+\/im\s+explorer)/i,
];

/** 按空白切分命令，保留引号内的空格（exec_ps 用 argv 数组执行，不经过 shell）。 */
export function tokenize(command) {
  const out = [];
  let cur = '';
  let quote = null;
  for (const ch of command) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) out.push(cur), (cur = '');
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * 校验一条 exec_ps 命令。
 * @param {string} command
 * @returns {null | { class: 'E_INVALID_INPUT'|'E_BLOCKED_COMMAND'|'E_NOT_ALLOWED', message: string }} null 表示放行
 */
export function checkCommand(command) {
  const cmd = typeof command === 'string' ? command.trim() : '';
  if (!cmd) return { class: 'E_INVALID_INPUT', message: 'command 必填' };
  if (/[&|;<>`$\x00-\x1f]/.test(cmd) || cmd.includes('..')) {
    return { class: 'E_BLOCKED_COMMAND', message: '拒绝含 & | ; < > ` $ 或 .. 的命令：' + cmd.slice(0, 120) };
  }
  if (PS_FORBID.some((re) => re.test(cmd))) {
    return { class: 'E_BLOCKED_COMMAND', message: '命中禁止规则（删除/下载/关机类），拒绝执行：' + cmd.slice(0, 120) };
  }
  if (/\s(--pre|--pre-glob)(\s|=|$)/.test(cmd)) {
    return { class: 'E_BLOCKED_COMMAND', message: 'rg --pre 可执行任意命令，拒绝：' + cmd.slice(0, 120) };
  }
  if (/^git\s/.test(cmd) && /(^|\s)(-o|--output)(\s|=|$)/.test(cmd)) {
    return { class: 'E_BLOCKED_COMMAND', message: 'git --output 可写任意文件，拒绝：' + cmd.slice(0, 120) };
  }
  if (/^python\s+-m\s+pytest(\s|$)/.test(cmd)) {
    const bad = cmd.split(/\s+/).slice(3).find((t) => /[\/\\]/.test(t) && !/^tests([\/\\]|$)/.test(t) && !t.startsWith('-'));
    if (bad) return { class: 'E_NOT_ALLOWED', message: 'pytest 只允许工作区内 tests/ 路径，拒绝：' + bad };
  }
  // rg 只允许搜工作区内的相对路径：绝对路径/UNC 等于放开任意读。
  if (/^rg(\s|$)/.test(cmd)) {
    const absolute = cmd
      .split(/\s+/)
      .slice(1)
      .filter((t) => !t.startsWith('-'))
      .find((t) => /^[A-Za-z]:[\\/]/.test(t) || /^[\\/]/.test(t));
    if (absolute) return { class: 'E_NOT_ALLOWED', message: 'rg 只允许搜索工作区内的相对路径：' + absolute };
  }
  if (!PS_ALLOW.some((re) => re.test(cmd))) {
    return { class: 'E_NOT_ALLOWED', message: '只允许项目脚本与只读命令；如需新增请改插件白名单：' + cmd.slice(0, 120) };
  }
  return null;
}

/** 只保留安全请求头，其余丢弃。 */
export function pickHeaders(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw)) {
    if (SAFE_HEADERS.has(k.toLowerCase()) && typeof v === 'string') out[k] = v;
  }
  return out;
}

/** 主机是否在允许列表。 */
export function urlAllowed(host, allowHosts = DEFAULT_HTTP_HOSTS) {
  return Array.isArray(allowHosts) && allowHosts.includes(host);
}

/**
 * 动作后红线复检（导航拦截已移除：Chrome 159 + Playwright 下任何 context.route 都会 ERR_FAILED）。
 * 命中返回中文原因，未命中返回 null；同时匹配整条 URL 与 path+search，避免 query 里带 "order" 误伤。
 */
export function postBlockedReason(url, patterns) {
  const u = typeof url === 'string' ? url : '';
  if (!u) return null;
  // R10：大小写与百分号编码归一后再匹配——/PAY、/%70ay 也要拦住（浏览器与网关对大小写/编码的宽容度不一致）。
  const lower = u.toLowerCase();
  let decoded = lower;
  try {
    decoded = decodeURIComponent(lower).toLowerCase();
  } catch {
    // 非法百分号编码按原文比对
  }
  const variants = new Set([u, lower, decoded]);
  try {
    const parsed = new URL(lower);
    variants.add(parsed.pathname + parsed.search);
  } catch {
    // about:blank / data: 等无法解析的 URL 只按原文匹配
  }
  for (const raw of patterns || []) {
    const re = raw instanceof RegExp ? raw : new RegExp(String(raw));
    for (const variant of variants) {
      if (re.test(variant)) return `导航落点命中阻断规则 ${String(re)}：${u}`;
    }
  }
  return null;
}
