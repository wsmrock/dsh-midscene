import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildExecTools, buildUiTools } from '../index.js';

const stubBridge = {
  calls: [],
  async call(cmd, args) {
    this.calls.push({ cmd, args });
    return { runId: 'r1', url: 'https://ecloud.10086.cn/', title: 't' };
  },
};

const config = { blockedUrlPatterns: [] };

test('UI 工具面固定为 18 个且带 DSH 工具形状', async () => {
  const tools = buildUiTools(stubBridge, config);
  assert.deepEqual(
    tools.map((t) => t.name),
    [
      'ui_open',
      'ui_act',
      'ui_tap',
      'ui_input',
      'ui_upload',
      'ui_boolean',
      'ui_assert',
      'ui_query',
      'ui_screenshot',
      'ui_tabs',
      'ui_switch_tab',
      'ui_record',
      'ui_login',
      'ui_login_code',
      'ui_login_state',
      'ui_close',
      'ui_status',
      'ui_report',
    ],
  );
  for (const tool of tools) {
    assert.equal(typeof tool.description, 'string');
    assert.equal(typeof tool.execute, 'function');
    assert.equal(typeof tool.output.render, 'function');
    assert.equal(tool.parameters.type, 'object');
  }
  const open = tools.find((t) => t.name === 'ui_open');
  const res = await open.execute({ url: 'https://ecloud.10086.cn' });
  assert.equal(res.ok, true);
  assert.equal(res.runId, 'r1');
  assert.equal(stubBridge.calls[0].cmd, 'open');
  assert.equal(stubBridge.calls[0].args.url, 'https://ecloud.10086.cn');
  // 缺省时注入插件级 blockedUrlPatterns
  const blocked = tools.find((t) => t.name === 'ui_open');
  await blocked.execute({ url: 'https://ecloud.10086.cn/pay/x' });
  assert.ok(Array.isArray(stubBridge.calls[1].args.blockedUrlPatterns));
});

test('UI 工具执行失败返回统一错误壳而不抛异常', async () => {
  const broken = {
    async call() {
      throw Object.assign(new Error('boom'), { dshClass: 'E_INVALID_STATE' });
    },
  };
  const tools = buildUiTools(broken, config);
  for (const tool of tools) {
    const res = await tool.execute({});
    assert.equal(res.ok, false, tool.name);
    assert.equal(typeof res.error.class, 'string', tool.name);
    assert.equal(typeof res.error.message, 'string');
  }
});

test('exec 工具面固定为 2 个', () => {
  const tools = buildExecTools({ allowedHttpHosts: [] }, process.cwd());
  assert.deepEqual(
    tools.map((t) => t.name),
    ['exec_ps', 'exec_http'],
  );
});

test('exec_ps 拦截空命令、禁用命令与非白名单命令', async () => {
  const [ps] = buildExecTools({}, process.cwd());
  assert.equal((await ps.execute({ command: '' })).ok, false);
  const rm = await ps.execute({ command: 'rm -rf build' });
  assert.equal(rm.ok, false);
  assert.equal(rm.error.class, 'E_BLOCKED_COMMAND');
  const echo = await ps.execute({ command: 'echo hi' });
  assert.equal(echo.ok, false);
  assert.equal(echo.error.class, 'E_NOT_ALLOWED');
});

test('exec_http 拒绝非白名单域名（不发起网络请求）', async () => {
  const [, http] = buildExecTools({ allowedHttpHosts: [] }, process.cwd());
  const res = await http.execute({ url: 'https://example.com/' });
  assert.equal(res.ok, false);
  assert.equal(res.error.class, 'E_NOT_ALLOWED');
});

test('ui_upload 校验文件存在并透传绝对路径', async () => {
  const calls = [];
  const bridge = { async call(cmd, args) { calls.push({ cmd, args }); return { url: 'http://x/', summary: 'ok', screenshot: null }; } };
  const tool = buildUiTools(bridge, config).find((t) => t.name === 'ui_upload');
  const missing = await tool.execute({ prompt: '上传', files: ['_tmp/definitely-missing-file-xyz.txt'] });
  assert.equal(missing.ok, false);
  assert.equal(missing.error.class, 'E_INVALID_INPUT');
  const ok = await tool.execute({ prompt: '上传', files: ['package.json'] });
  assert.equal(ok.ok, true);
  assert.equal(calls.at(-1).cmd, 'upload');
  assert.ok(calls.at(-1).args.files[0].endsWith('package.json'));
  assert.equal((await tool.execute({ prompt: '上传', files: [] })).ok, false);
});
