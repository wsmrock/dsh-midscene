import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendFailure, failureRecord, groupFailures, ledgerPath, readFailures } from '../lib/ledger.mjs';

test('台账：记录字段稳定，append 后可读回', () => {
  const dir = mkdtempSync(join(tmpdir(), 'midscene-ledger-'));
  try {
    const rec = failureRecord({ tool: 'ui_open', runId: 'r1', error: { class: 'E_BLOCKED_URL', message: '被拦' }, durationMs: 12 });
    assert.equal(rec.tool, 'ui_open');
    assert.equal(rec.runId, 'r1');
    assert.equal(rec.errorClass, 'E_BLOCKED_URL');
    assert.equal(rec.durationMs, 12);
    assert.ok(rec.at);
    const file = appendFailure(dir, rec);
    assert.equal(file, ledgerPath(dir));
    const rows = readFailures(dir, { days: 7, limit: 10 });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].message, '被拦');
    assert.equal(readFileSync(file, 'utf8').trim().split('\n').length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('台账：按天窗口过滤，坏行跳过，按时间倒序', () => {
  const dir = mkdtempSync(join(tmpdir(), 'midscene-ledger-'));
  try {
    const old = { ...failureRecord({ tool: 'ui_act', error: { class: 'E_ACT_STUCK' } }), at: new Date(Date.now() - 30 * 86_400_000).toISOString() };
    const fresh = failureRecord({ tool: 'ui_query', error: { class: 'E_QUERY_FAILED' } });
    appendFailure(dir, old);
    appendFailure(dir, fresh);
    appendFileSync(ledgerPath(dir), 'not-json\n', 'utf8');
    const rows = readFailures(dir, { days: 7, limit: 10 });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].tool, 'ui_query');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('台账：分组统计按次数倒序', () => {
  const rows = [
    { tool: 'ui_open', errorClass: 'E_SECURITY_VIOLATION' },
    { tool: 'ui_open', errorClass: 'E_SECURITY_VIOLATION' },
    { tool: 'ui_act', errorClass: 'E_ACT_STUCK' },
  ];
  const g = groupFailures(rows);
  assert.deepEqual(g.byClass[0], { name: 'E_SECURITY_VIOLATION', count: 2 });
  assert.deepEqual(g.byTool[0], { name: 'ui_open', count: 2 });
});

test('台账：工作区为空时 append 不抛、返回 null', () => {
  assert.equal(appendFailure('', failureRecord({ tool: 'x', error: {} })), null);
});