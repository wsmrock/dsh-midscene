// actions.jsonl 的解析与聚合（纯函数，无副作用；runner 与 stats 脚本共用）。

/**
 * 把页面文本压成一段摘要，用于断言失败时让 Agent 看到“页面上到底有什么”。
 * 折叠空白、去掉行首尾空格，按 max 截断（默认 240 字）。
 */
export function digestText(text, max = 240) {
  const flat = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!flat) return "";
  const limit = Math.max(1, Number(max) || 240);
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
}

/** 解析 actions.jsonl 文本，坏行（半截写入）直接跳过。 */
export function parseActions(text) {
  const rows = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      // 半截写入的行跳过
    }
  }
  return rows;
}

export function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export function emptyTool(tool) {
  return { tool, calls: 0, ok: 0, fail: 0, latencies: [] };
}

/** 汇总一组 actions 记录（保留原始延迟数组，便于跨轮合并）。 */
export function summarize(rows) {
  // retention 是运行目录清理的记账事件，不是一次工具调用：不进 calls/成功率/延迟
  const metricRows = rows.filter((row) => (row.tool ?? 'unknown') !== 'retention');
  const byToolMap = new Map();
  const errorClasses = {};
  const allLatencies = [];
  let ok = 0;
  for (const row of metricRows) {
    const tool = row.tool ?? 'unknown';
    const entry = byToolMap.get(tool) ?? emptyTool(tool);
    entry.calls += 1;
    if (row.ok === false) {
      entry.fail += 1;
      const cls = row.error?.class;
      if (cls) errorClasses[cls] = (errorClasses[cls] ?? 0) + 1;
    } else {
      // 缺省 ok 的记录（如 retention 的清理事件）不是失败，按成功计
      entry.ok += 1;
      ok += 1;
    }
    const ms = Number.isFinite(row.latencyMs) ? row.latencyMs : row.durationMs;
    if (Number.isFinite(ms)) {
      entry.latencies.push(ms);
      allLatencies.push(ms);
    }
    byToolMap.set(tool, entry);
  }
  return {
    calls: metricRows.length,
    ok,
    fail: metricRows.length - ok,
    okRate: metricRows.length === 0 ? 0 : Math.round((ok / metricRows.length) * 1000) / 1000,
    p50ms: percentile(allLatencies, 50),
    p95ms: percentile(allLatencies, 95),
    errorClasses,
    tools: [...byToolMap.values()].sort((a, b) => b.calls - a.calls),
  };
}

/** 最近 N 条动作的摘要（status 用；不含截图等大字段）。 */
export function recentActions(rows, limit = 5) {
  return rows
    .filter((row) => (row.tool ?? 'unknown') !== 'retention')
    .slice(-Math.max(1, limit))
    .reverse()
    .map((row) => ({
      seq: row.seq ?? null,
      tool: row.tool ?? 'unknown',
      ok: row.ok === true,
      latencyMs: Number.isFinite(row.latencyMs) ? row.latencyMs : null,
      errorClass: row.error?.class ?? null,
      pageUrl: row.pageUrl ?? null,
      ts: row.ts ?? null,
    }));
}

/** 失败动作明细（report 用）。 */
export function failureRows(rows) {
  return rows
    .filter((row) => row.ok === false)
    .map((row) => {
      const err = row.error;
      const errorClass = typeof err === 'object' && err !== null ? (err.class ?? null) : null;
      const raw = typeof err === 'string' ? err : err?.message ?? '';
      return {
        seq: row.seq ?? null,
        tool: row.tool ?? 'unknown',
        latencyMs: Number.isFinite(row.latencyMs) ? row.latencyMs : null,
        errorClass,
        message: String(raw).slice(0, 300) || null,
        pageUrl: row.pageUrl ?? null,
        ts: row.ts ?? null,
      };
    });
}

/** 网络记录脱敏：把 query 里 token/sig/key/secret 类参数的值替换成 ***（R17）。 */
const SENSITIVE_PARAM = /^(token|access_token|refresh_token|id_token|sig|signature|sign|key|api_key|apikey|secret|client_secret|password|passwd|pwd|session|sessionid|cookie|auth|code)$/i;
export function redactUrl(raw) {
  const url = String(raw ?? "");
  try {
    const u = new URL(url);
    let changed = false;
    for (const k of [...u.searchParams.keys()]) {
      if (SENSITIVE_PARAM.test(k)) { u.searchParams.set(k, "***"); changed = true; }
    }
    return changed ? u.toString() : url;
  } catch {
    return url.replace(/([?&](?:token|sig|signature|key|api_key|secret|password|session|code)=)[^&#]*/gi, "$1***");
  }
}

/** R16：输入回显只报长度，永不回显文本；显式 sensitive 只影响措辞。 */
const SENSITIVE_RE = /密码|口令|passw|pwd|密钥|key|token|secret|验证码|captcha|credential|授权码/i;
export function inputSummary(args) {
  const value = String(args?.value ?? "");
  const sensitive = args?.sensitive === true || SENSITIVE_RE.test(String(args?.prompt ?? ""));
  return sensitive
    ? "已输入敏感内容（值不回显）"
    : `已输入 ${value.length} 个字符（值不回显）`;
}
