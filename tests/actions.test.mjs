import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digestText, failureRows, parseActions, recentActions, summarize } from '../lib/actions.mjs';

test('parseActions 跳过坏行与空行', () => {
  const text = [
    '{"tool":"open","ok":true,"latencyMs":10,"seq":1}',
    '',
    '{"tool":"act","ok":false,"latencyMs":20,"seq":2,"error":{"class":"E_ACT_STUCK"}}',
    '{"tool":"trunc',
  ].join('\n');
  const rows = parseActions(text);
  assert.equal(rows.length, 2);
  assert.equal(rows[1].error.class, 'E_ACT_STUCK');
});

test('summarize 空日志返回零值', () => {
  const s = summarize([]);
  assert.deepEqual(
    { calls: s.calls, ok: s.ok, fail: s.fail, okRate: s.okRate, p95ms: s.p95ms },
    { calls: 0, ok: 0, fail: 0, okRate: 0, p95ms: 0 },
  );
  assert.deepEqual(s.tools, []);
});

test('summarize 统计全失败与未知 tool', () => {
  const rows = [
    { tool: 'open', ok: false, latencyMs: 5, error: { class: 'E_TIMEOUT' } },
    { ok: false, latencyMs: 7 },
    { tool: 'open', ok: true, latencyMs: 3 },
  ];
  const s = summarize(rows);
  assert.equal(s.calls, 3);
  assert.equal(s.fail, 2);
  assert.equal(s.okRate, 0.333);
  assert.equal(s.errorClasses.E_TIMEOUT, 1);
  const unknown = s.tools.find((t) => t.tool === 'unknown');
  assert.ok(unknown && unknown.calls === 1);
  assert.equal(s.p95ms, 7);
});

test('summarize 把缺省 ok 的 retention 记录计为成功', () => {
  const rows = [
    { tool: 'open', ok: true, latencyMs: 5 },
    { tool: 'retention', stripped: 2, removed: 1 },
  ];
  const s = summarize(rows);
  assert.equal(s.calls, 2);
  assert.equal(s.ok, 2);
  assert.equal(s.fail, 0);
  assert.equal(s.okRate, 1);
});

test('failureRows 忽略 retention 记录', () => {
  const rows = [
    { tool: 'retention', stripped: 1 },
    { tool: 'act', ok: false, error: { class: 'E_ACT_FAILED', message: 'x' } },
  ];
  assert.equal(failureRows(rows).length, 1);
});

test('recentActions 取末尾并倒序，字段裁剪', () => {
  const rows = [
    { seq: 1, tool: 'open', ok: true, latencyMs: 10, screenshot: '/big.png' },
    { seq: 2, tool: 'act', ok: false, latencyMs: 30, error: { class: 'E_ACT_STUCK', message: 'x' } },
  ];
  const recent = recentActions(rows, 2);
  assert.equal(recent.length, 2);
  assert.equal(recent[0].seq, 2);
  assert.equal(recent[0].ok, false);
  assert.equal(recent[0].errorClass, 'E_ACT_STUCK');
  assert.equal(recent[0].screenshot, undefined);
});

test('failureRows 只保留失败项并截断消息', () => {
  const rows = [
    { seq: 1, tool: 'open', ok: true },
    { seq: 2, tool: 'act', ok: false, error: { class: 'E_MODEL', message: 'm'.repeat(500) } },
  ];
  const failures = failureRows(rows);
  assert.equal(failures.length, 1);
  assert.equal(failures[0].message.length, 300);
});

test('failureRows 兼容 error 为字符串的旧记录', () => {
  const rows = [{ seq: 3, tool: 'assert', ok: false, error: 'assert failed: not found' }];
  const [f] = failureRows(rows);
  assert.equal(f.errorClass, null);
  assert.equal(f.message, 'assert failed: not found');
});

test('digestText 折叠空白并按上限截断', () => {
  assert.equal(digestText('  a\n\n  b\tc  '), 'a b c');
  assert.equal(digestText(''), '');
  const long = digestText('x'.repeat(500), 10);
  assert.equal(long, `${'x'.repeat(10)}…`);
  assert.equal(digestText('中文 页面', 4), '中文 页…');
});
