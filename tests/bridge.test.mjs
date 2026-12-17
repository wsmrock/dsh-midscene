import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { RunnerBridge } from '../index.js';

const deadRunner = join(tmpdir(), 'dsh-midscene-no-such-runner.mjs');
const noEnv = join(tmpdir(), 'dsh-midscene-no-such.env');

function makeBridge(runnerPath = deadRunner) {
  return new RunnerBridge({ runnerPath, workspace: tmpdir(), envFile: noEnv });
}

test('stop() 会把在途调用以「插件已停止」拒绝，而不是等超时', async () => {
  const bridge = makeBridge();
  let rejection = null;
  let timer = null;
  const inflight = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), 5000);
    bridge.pending.set(42, { resolve: () => {}, reject: (err) => { rejection = err; reject(err); }, timer });
  });
  const guarded = inflight.catch((err) => err);
  bridge.stop();
  const err = await guarded;
  clearTimeout(timer);
  assert.ok(err instanceof Error);
  assert.match(err.message, /插件已停止/);
  assert.equal(bridge.child, null);
  assert.equal(bridge.pending.size, 0);
  assert.equal(rejection, err);
});

test('runner 拉起失败时 call() 以错误拒绝，不会悬挂', async () => {
  const bridge = makeBridge(deadRunner);
  try {
    let caught = null;
    try {
      await bridge.call('status', {}, 4000);
    } catch (err) {
      caught = err;
    }
    assert.ok(caught instanceof Error, '应以错误拒绝');
    assert.match(caught.message, /runner|意外退出|写入失败/);
  } finally {
    bridge.stop();
  }
});