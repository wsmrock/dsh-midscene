import test from 'node:test';
import assert from 'node:assert/strict';
import { buildUiTools, buildExecTools } from '../index.js';

const bridgeStub = () => ({
  workspace: process.cwd(),
  child: null,
  useSettings() {},
  useWorkspace() {},
});

const CONFIG = { envFile: '', blocked: [], runnerPath: '' };

test('UI 工具数量与名称固定（防工具面漂移）', () => {
  const tools = buildUiTools(bridgeStub(), CONFIG);
  const names = tools.map((tool) => tool.name);
  assert.deepEqual(names, [
    'ui_open',
    'ui_act',
    'ui_tap',
    'ui_input',
    'ui_upload',
    'ui_boolean',
    'ui_assert',
    'ui_query',
    'ui_screenshot',
    'ui_probe',
    'ui_network',
    'ui_tabs',
    'ui_switch_tab',
    'ui_record',
    'ui_login',
    'ui_login_code',
    'ui_login_state',
    'ui_stats',
    'ui_failures',
    'ui_close',
    'ui_status',
    'ui_report',
    'ui_pipeline',
  ]);
  assert.equal(tools.length, 23);
});

test('命令工具仅 exec_ps / exec_http，且无 UI 前缀', () => {
  const tools = buildExecTools({ allowedHttpHosts: [], psAllow: [], psForbid: [] }, process.cwd());
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ['exec_ps', 'exec_http'],
  );
});

test('工具总面 25 个 = 23 UI + 2 命令（与 compatibility.md 一致）', () => {
  const total = buildUiTools(bridgeStub(), CONFIG).length + buildExecTools({ allowedHttpHosts: [], psAllow: [], psForbid: [] }, process.cwd()).length;
  assert.equal(total, 25);
});
