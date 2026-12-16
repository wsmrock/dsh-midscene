// 录制元数据：跨进程重启后能识别「上次录制没收尾」，正常 stop/close 会清理。
// 只测纯函数（不拉起 runner，CI 无浏览器依赖也能跑）。
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';

import { clearRecordMeta, orphanRecord, readRecordMeta, recordMetaPath, writeRecordMeta } from '../runner/record-meta.mjs';

function makeRunDir(name) {
  const dir = join(tmpdir(), `dsh-midscene-rec-${name}-${Date.now()}`);
  mkdirSync(join(dir, 'screenshots'), { recursive: true });
  return dir;
}

test('write/read/clear 录制元数据', () => {
  const runDir = makeRunDir('basic');
  try {
    assert.equal(readRecordMeta(runDir), null);
    assert.equal(writeRecordMeta(runDir, { runId: 'r1', dir: join(runDir, 'video') }), true);
    const meta = readRecordMeta(runDir);
    assert.equal(meta.runId, 'r1');
    assert.ok(meta.startedAt);
    assert.equal(clearRecordMeta(runDir), true);
    assert.equal(existsSync(recordMetaPath(runDir)), false);
    assert.equal(readRecordMeta(runDir), null);
  } finally {
    try { rmSync(runDir, { recursive: true, force: true }); } catch {}
  }
});

test('损坏的 record.json 视为没有元数据', () => {
  const runDir = makeRunDir('broken');
  try {
    writeFileSync(recordMetaPath(runDir), '{not json');
    assert.equal(readRecordMeta(runDir), null);
    assert.equal(orphanRecord(runDir, 'r1'), null);
  } finally {
    try { rmSync(runDir, { recursive: true, force: true }); } catch {}
  }
});

test('orphanRecord 只认同一 runId 的残留', () => {
  const runDir = makeRunDir('orphan');
  try {
    writeFileSync(recordMetaPath(runDir), JSON.stringify({ runId: 'old-run', dir: join(runDir, 'video'), startedAt: '2026-12-16T00:00:00.000Z' }));
    assert.equal(orphanRecord(runDir, 'other-run'), null, '别的 run 的残留不提示');
    const orphan = orphanRecord(runDir, 'old-run');
    assert.equal(orphan.runId, 'old-run');
    // 等同于 status 输出的 recordOrphan 字段
    assert.equal(typeof orphan.startedAt, 'string');
  } finally {
    try { rmSync(runDir, { recursive: true, force: true }); } catch {}
  }
});