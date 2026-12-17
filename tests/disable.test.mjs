import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apply } from '../index.js';

function fakeCtx() {
  const registered = [];
  return {
    registered,
    logger: { warn() {}, info() {} },
    workingDirectory: { get: () => null },
    tools: {
      register: (def) => {
        registered.push(def.name);
        return () => {};
      },
      guard: () => () => {},
    },
    effect: () => {},
  };
}

test('DSH_MIDSCENE_DISABLE=1 时不注册任何 ui_* 工具，exec_* 保留', () => {
  process.env.DSH_MIDSCENE_DISABLE = '1';
  try {
    const ctx = fakeCtx();
    apply(ctx, { blockedUrlPatterns: [] });
    assert.ok(ctx.registered.includes('exec_ps'), 'exec_ps 应保留');
    assert.ok(ctx.registered.includes('exec_http'), 'exec_http 应保留');
    assert.equal(ctx.registered.filter((n) => n.startsWith('ui_')).length, 0);
  } finally {
    delete process.env.DSH_MIDSCENE_DISABLE;
  }
});

test('未禁用时注册 20 个 ui_* 与 2 个 exec_*', () => {
  const ctx = fakeCtx();
  apply(ctx, { blockedUrlPatterns: [] });
  assert.equal(ctx.registered.filter((n) => n.startsWith('ui_')).length, 20);
  assert.equal(ctx.registered.filter((n) => n.startsWith('exec_')).length, 2);
});
