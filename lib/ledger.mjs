// 失败台账：把每一次失败的工具调用落盘成 JSONL，便于事后排查与周报。
// 记录粒度：一次工具调用一行；同一 run 内多次失败各记一行（保留真实频率）。
// 位置：<workspace>/_analysis/midscene/failures.jsonl（随工作区走，不进仓库）。
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const LEDGER_REL = join('_analysis', 'midscene', 'failures.jsonl');

export function ledgerPath(workspace) {
  return join(workspace, LEDGER_REL);
}

/** 组装一条台账记录；字段名保持稳定，供 ui_failures / 外部脚本消费。 */
export function failureRecord({ tool, runId, error, durationMs, summary, at = new Date().toISOString() }) {
  return {
    at,
    tool: String(tool || 'unknown'),
    runId: runId ? String(runId) : null,
    errorClass: String(error?.class || error?.dshClass || error?.name || 'Error'),
    message: String(error?.message || summary || '').slice(0, 600),
    durationMs: Number.isFinite(durationMs) ? durationMs : null,
  };
}

/** 追加一行；任何 IO 失败都不得影响工具本身，静默吞掉。 */
export function appendFailure(workspace, record) {
  try {
    if (!workspace) return null;
    const dir = join(workspace, '_analysis', 'midscene');
    mkdirSync(dir, { recursive: true });
    const file = ledgerPath(workspace);
    appendFileSync(file, JSON.stringify(record) + '\n', 'utf8');
    return file;
  } catch {
    return null;
  }
}

/** 读取台账：按天窗口过滤，最多 limit 条（返回新的在前）。 */
export function readFailures(workspace, { days = 7, limit = 100 } = {}) {
  const file = ledgerPath(workspace);
  if (!existsSync(file)) return [];
  const since = Date.now() - Math.max(1, Number(days) || 7) * 86_400_000;
  const out = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const s = line.trim();
    if (!s) continue;
    let row;
    try {
      row = JSON.parse(s);
    } catch {
      continue;
    }
    const ts = Date.parse(row.at);
    if (Number.isFinite(ts) && ts < since) continue;
    out.push(row);
  }
  out.sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0));
  return Number(limit) > 0 ? out.slice(0, Number(limit)) : out;
}

/** 聚合：按 errorClass / tool 分组计数，便于一眼看出主要失败形态。 */
export function groupFailures(rows) {
  const byClass = new Map();
  const byTool = new Map();
  for (const r of rows) {
    const k = r.errorClass || 'Error';
    byClass.set(k, (byClass.get(k) || 0) + 1);
    const t = r.tool || 'unknown';
    byTool.set(t, (byTool.get(t) || 0) + 1);
  }
  const sortDesc = (m) => [...m.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count }));
  return { byClass: sortDesc(byClass), byTool: sortDesc(byTool) };
}