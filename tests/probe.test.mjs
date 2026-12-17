import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeProbeArgs, normalizeReportArgs } from '../index.js';

test('probe：selector 去空白、limit 夹取 1–50、hoverTooltip 默认 true', () => {
  assert.deepEqual(normalizeProbeArgs({ selector: '  .item.disabled  ' }), {
    selector: '.item.disabled',
    limit: 20,
    hoverTooltip: true,
  });
  assert.equal(normalizeProbeArgs({ selector: 'a', limit: 999 }).limit, 50);
  assert.equal(normalizeProbeArgs({ selector: 'a', limit: 0 }).limit, 20);
  assert.equal(normalizeProbeArgs({ selector: 'a', limit: 3 }).limit, 3);
  assert.equal(normalizeProbeArgs({ selector: 'a', hoverTooltip: false }).hoverTooltip, false);
});

test('probe：缺 selector 抛 E_INVALID_INPUT', () => {
  for (const bad of [undefined, null, {}, { selector: '   ' }, { selector: 42 }]) {
    assert.throws(
      () => normalizeProbeArgs(bad),
      (err) => err.__class === 'E_INVALID_INPUT' && /selector/.test(err.message),
      `should reject ${JSON.stringify(bad)}`,
    );
  }
});

test('report：prune 布尔化、keep 夹取 1–200 默认 20', () => {
  assert.deepEqual(normalizeReportArgs({}).prune, false);
  assert.equal(normalizeReportArgs({}).keep, 20);
  assert.equal(normalizeReportArgs({ prune: true }).prune, true);
  assert.equal(normalizeReportArgs({ prune: 'true' }).prune, false);
  assert.equal(normalizeReportArgs({ keep: 500 }).keep, 200);
  assert.equal(normalizeReportArgs({ keep: -2 }).keep, 1);
  assert.equal(normalizeReportArgs({ keep: 5 }).keep, 5);
});
