// 录制元数据（不依赖 @midscene/web，便于单测与跨进程识别）。
// 语义：开始录制时写 runDir/record.json；正常 stop/close 删除；进程重启后读它判断「上次录制没收尾」。
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function recordMetaPath(runDir) {
  return join(runDir, 'record.json');
}

export function readRecordMeta(runDir) {
  try {
    const file = recordMetaPath(runDir);
    if (!existsSync(file)) return null;
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function writeRecordMeta(runDir, { runId, dir }) {
  try {
    writeFileSync(recordMetaPath(runDir), JSON.stringify({ runId, dir, startedAt: new Date().toISOString() }) + '\n');
    return true;
  } catch {
    return false;
  }
}

export function clearRecordMeta(runDir) {
  try {
    rmSync(recordMetaPath(runDir), { force: true });
    return true;
  } catch {
    return false;
  }
}

/** 未收尾录制：只认同一 runId 的残留；不是本 run 的不打扰。 */
export function orphanRecord(runDir, runId) {
  const meta = readRecordMeta(runDir);
  if (!meta || !meta.runId) return null;
  if (runId && meta.runId !== runId) return null;
  return meta;
}