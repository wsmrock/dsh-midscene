/**
 * 运行目录保留策略（纯函数，便于单测）。
 *
 * 背景：`_tmp/midscene_run/` 每次调用都会落截图/报告/actions，实测 165 个 run
 * 累积 318.9MB，单次最大 68.3MB；报告对事后复盘价值有限，截图+actions 才是取证核心。
 * 策略：
 *   1) 只保留最近 maxRuns 个 run 的完整内容（截图 + 报告）；
 *   2) 更旧的 run 先「瘦身」：删 midscene/（报告+cache）与 screenshots/，保留 actions.jsonl；
 *   3) 若保留下来的完整 run 体积仍超 maxMB，从最旧的开始整目录删除（当前 run 永不删）。
 */

export const DEFAULT_RETENTION = { maxRuns: 50, maxMB: 500 };

import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/** 列出运行目录下的 run（按名字的时间戳排序由 planPrune 负责）。 */
export function listRuns(root) {
  const out = [];
  for (const name of readdirSync(root)) {
    if (!/^\d{8}T\d{6}-/.test(name)) continue;
    const dir = join(root, name);
    let bytes = 0;
    try {
      bytes = dirSize(dir);
    } catch {
      continue;
    }
    out.push({ name, dir, bytes });
  }
  return out;
}

function dirSize(dir) {
  let sum = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    sum += entry.isDirectory() ? dirSize(path) : statSync(path).size;
  }
  return sum;
}

const clampInt = (value, fallback, min, max) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
};

/** @param {string|undefined} raw `DSH_MIDSCENE_RUN_RETENTION` 的 JSON 文本 */
export function parseRetention(raw) {
  if (!raw) return { ...DEFAULT_RETENTION };
  try {
    const parsed = JSON.parse(raw);
    return {
      maxRuns: clampInt(parsed.maxRuns, DEFAULT_RETENTION.maxRuns, 1, 10_000),
      maxMB: clampInt(parsed.maxMB, DEFAULT_RETENTION.maxMB, 0, 1_000_000),
    };
  } catch {
    return { ...DEFAULT_RETENTION };
  }
}

/**
 * @param {Array<{name:string, dir:string, bytes:number}>} entries 按名字（时间戳）升序，越旧越靠前
 * @param {string|null} currentRunId
 * @param {{maxRuns:number,maxMB:number}} cfg
 * @returns {{strip:string[], remove:string[]}} 要瘦身/整删的 run 目录绝对路径
 */
export function planPrune(entries, currentRunId, cfg) {
  const { maxRuns, maxMB } = cfg;
  const ordered = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const keepFrom = Math.max(0, ordered.length - maxRuns);
  const strip = [];
  const remove = [];
  const kept = [];
  ordered.forEach((entry, index) => {
    if (entry.name === currentRunId) return; // 当前 run 既不瘦身也不删
    if (index < keepFrom) strip.push(entry.dir);
    else kept.push(entry);
  });
  // kept 体积超限：从最旧开始整删（跳过当前 run）。
  let bytes = kept.reduce((sum, entry) => sum + entry.bytes, 0);
  const limit = maxMB * 1024 * 1024;
  for (const entry of kept) {
    if (bytes <= limit) break;
    if (entry.name === currentRunId) continue;
    remove.push(entry.dir);
    bytes -= entry.bytes;
  }
  return { strip, remove };
}
