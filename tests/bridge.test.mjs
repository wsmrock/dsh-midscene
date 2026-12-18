import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, writeFileSync } from 'node:fs';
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
    // call() 是 async：入口不合法时应返回“拒绝的 Promise”，而不是同步抛。
    const pending = bridge.call('status', {}, 4000);
    assert.ok(pending instanceof Promise, 'call() 必须返回 Promise');
    await assert.rejects(pending, /runner 入口不存在|runner|意外退出|写入失败/);
  } finally {
    bridge.stop();
  }
});

test('runner 崩溃时取最近一条 Error 行，重启后不残留旧错误', async () => {
  const crashDir = mkdtempSync(join(tmpdir(), 'dsh-midscene-crash-'));
  const crashOnce = join(crashDir, 'crash-a.mjs');
  writeFileSync(crashOnce, "process.stderr.write('Error: 第一次崩溃\\n');\nprocess.exit(1);\n");
  const crashTwice = join(crashDir, 'crash-b.mjs');
  writeFileSync(crashTwice, "process.stderr.write('Error: 第二次崩溃\\n');\nprocess.exit(1);\n");

  const bridge = makeBridge(crashOnce);
  try {
    await assert.rejects(bridge.call('status', {}, 4000), /第一次崩溃/);
    // 换入口再崩一次：缓冲必须清空，报错只能来自新进程。
    bridge.useSettings({ runnerPath: crashTwice });
    await assert.rejects(bridge.call('status', {}, 4000), (err) => {
      assert.match(err.message, /第二次崩溃/);
      assert.ok(!/第一次崩溃/.test(err.message), '旧错误不应残留');
      return true;
    });
  } finally {
    bridge.stop();
  }
});
