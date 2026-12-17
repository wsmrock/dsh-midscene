import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DEFAULT_RETENTION, listRuns, parseRetention, planPrune } from '../runner/lib/retention.mjs';

test('parseRetention 缺省/非法/越界', () => {
  assert.deepEqual(parseRetention(undefined), DEFAULT_RETENTION);
  assert.deepEqual(parseRetention('not json'), DEFAULT_RETENTION);
  assert.deepEqual(parseRetention('{"maxRuns":0,"maxMB":-5}'), { maxRuns: 1, maxMB: 0 });
  assert.deepEqual(parseRetention('{"maxRuns":"10","maxMB":"200"}'), { maxRuns: 10, maxMB: 200 });
});

test('planPrune：超过 maxRuns 的旧 run 只瘦身、不整删', () => {
  const entries = ['r1', 'r2', 'r3', 'r4'].map((name) => ({ name, dir: `/x/${name}`, bytes: 1 }));
  const plan = planPrune(entries, 'r4', { maxRuns: 2, maxMB: 1000 });
  assert.deepEqual(plan.strip, ['/x/r1', '/x/r2']);
  assert.deepEqual(plan.remove, []);
});

test('planPrune：体积超限从最旧整删，且永不删当前 run', () => {
  const entries = [
    { name: 'r1', dir: '/x/r1', bytes: 80 * 1024 * 1024 },
    { name: 'r2', dir: '/x/r2', bytes: 80 * 1024 * 1024 },
    { name: 'r3', dir: '/x/r3', bytes: 80 * 1024 * 1024 },
  ];
  const plan = planPrune(entries, 'r3', { maxRuns: 3, maxMB: 100 });
  assert.deepEqual(plan.remove, ['/x/r1']);
  const current = planPrune([{ name: 'r1', dir: '/x/r1', bytes: 900 * 1024 * 1024 }], 'r1', { maxRuns: 5, maxMB: 1 });
  assert.deepEqual(current.remove, []);
});

test('listRuns 只认时间戳命名目录并统计体积', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-retention-'));
  try {
    mkdirSync(join(root, '20261217T101010-abcd', 'screenshots'), { recursive: true });
    writeFileSync(join(root, '20261217T101010-abcd', 'screenshots', 'a.png'), 'x'.repeat(1024));
    writeFileSync(join(root, '20261217T101010-abcd', 'actions.jsonl'), 'y'.repeat(1024));
    mkdirSync(join(root, 'not-a-run'), { recursive: true });
    const runs = listRuns(root);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].name, '20261217T101010-abcd');
    assert.equal(runs[0].bytes, 2048);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});