// client.js 纯函数测试：在 Node 里用假 window/React 载入浏览器端脚本，
// 只验证「校验 / 草稿 / 变更 ops」这类无 DOM 依赖的逻辑，不渲染组件。
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLIENT = resolve(HERE, '..', 'client.js');

/** 载入 client.js，返回其 factory 暴露的测试钩子与注册信息。 */
async function loadClient() {
  let registered = null;
  const reactStub = {
    createElement: (...args) => ({ type: 'el', args }),
    useEffect: () => {},
    useMemo: (fn) => fn(),
    useState: (init) => [init, () => {}],
  };
  globalThis.window = {
    __MIDSCENE_TEST__: true,
    __ModuleLoader__: { load: (desc) => { registered = desc; } },
  };
  try {
    await import(pathToFileURL(CLIENT).href + '?v=' + (loadClient.seq = (loadClient.seq || 0) + 1));
    assert.ok(registered, 'client.js 应向 __ModuleLoader__ 注册自身');
    const exported = registered.factory((name) => {
      if (name === 'react') return reactStub;
      throw new Error(`unexpected require(${name})`);
    });
    return { registered, hook: globalThis.window.__midsceneClientTest, exported };
  } finally {
    delete globalThis.window;
  }
}

test('注册信息：id 与 inject 声明', async () => {
  const { registered, exported } = await loadClient();
  assert.equal(registered.id, 'dsh-midscene');
  assert.deepEqual(exported.inject, ['slots', 'configForms', 'remote', 'remote.llm', 'remote.models']);
  assert.equal(typeof exported.apply, 'function');
});

test('ruleErrors：合法多行、空行剔除、非法行定位', async () => {
  const { hook } = await loadClient();
  const ok = hook.ruleErrors('/a|b/i\n\n  /c/  ');
  assert.deepEqual(ok.lines, ['/a|b/i', '/c/']);
  assert.equal(ok.errors.length, 0);

  const bad = hook.ruleErrors('/ok/\n/([/');
  assert.equal(bad.errors.length, 1);
  assert.match(bad.errors[0], /第 2 行不是合法正则/);
});

test('seed：默认值、类型兜底、规则数组合并成行', async () => {
  const { hook } = await loadClient();
  const empty = hook.seed(undefined);
  assert.equal(empty.modelMode, 'dsh');
  assert.equal(empty.blockedUrlPatterns, '');
  const filled = hook.seed({ modelMode: 42, blockedUrlPatterns: ['/a/', '/b/'], runnerPath: 'x.mjs' });
  assert.equal(filled.modelMode, 'dsh', '非字符串回落到默认 dsh');
  assert.equal(filled.blockedUrlPatterns, '/a/\n/b/');
  assert.equal(filled.runnerPath, 'x.mjs');
});

test('sameSeed：逐字段比较', async () => {
  const { hook } = await loadClient();
  const a = hook.seed({ customModel: 'm1' });
  assert.equal(hook.sameSeed(a, hook.seed({ customModel: 'm1' })), true);
  assert.equal(hook.sameSeed(a, hook.seed({ customModel: 'm2' })), false);
});

test('buildOps：新增用 set、清空用 unset、未变不下发', async () => {
  const { hook } = await loadClient();
  const effective = hook.seed({ dshProvider: 'ydy-deepseek', blockedUrlPatterns: ['/order/'] });
  const current = { ...effective, dshProvider: 'ydy-deepseek', dshModel: 'deepseek-v4.1-flash-1017' };
  const ops = hook.buildOps(current, effective, ['/order/']);
  assert.deepEqual(ops, [{ op: 'set', path: ['dshModel'], value: 'deepseek-v4.1-flash-1017' }]);

  const cleared = hook.buildOps({ ...effective, dshProvider: '' }, effective, ['/order/']);
  assert.deepEqual(cleared, [{ op: 'unset', path: ['dshProvider'] }]);

  const patterns = hook.buildOps(effective, effective, ['/pay/']);
  assert.deepEqual(patterns, [{ op: 'set', path: ['blockedUrlPatterns'], value: ['/pay/'] }]);

  assert.deepEqual(hook.buildOps(effective, effective, ['/order/']), [], '完全未变时不下发任何 op');
});