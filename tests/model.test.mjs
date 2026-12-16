/**
 * 模型来源解析的单元测试：inferFamily + modelEnvFrom。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { inferFamily, mergeRowConfig, modelEnvFrom, pickProvidersRow } from '../index.js';

const PROVIDER = {
  ydy: {
    api: 'openai-completions',
    baseURL: 'https://moma.cmecloud.cn/v1',
    apiKeyEnv: { value: 'YDY_DEEPSEEK_API_KEY' },
    models: [
      { id: 'deepseek-v4.1-flash-1017', input: ['text', 'image'] },
      { id: 'text-only-model', input: ['text'] },
    ],
  },
  claude: {
    api: 'anthropic-messages',
    baseURL: 'https://example.invalid/v1',
    apiKeyEnv: { value: 'ANTHROPIC_API_KEY' },
    models: [{ id: 'claude-x', input: ['text', 'image'] }],
  },
};

test('inferFamily 按模型名匹配常见族别，未知回退 deepseek', () => {
  assert.equal(inferFamily('deepseek-v4.1-flash-1017'), 'deepseek');
  assert.equal(inferFamily('qwen3-vl-plus'), 'qwen3');
  assert.equal(inferFamily('glm-4v'), 'glm-v');
  assert.equal(inferFamily('doubao-seed-1.6-vision'), 'doubao-seed');
  assert.equal(inferFamily('mystery-model'), 'deepseek');
  assert.equal(inferFamily(''), 'deepseek');
});

test('env 文件模式原样返回文件路径', () => {
  const env = modelEnvFrom({ mode: 'envFile', envFile: 'C:/secrets/custom.env' });
  assert.deepEqual(env, { source: 'env-file', envFile: 'C:/secrets/custom.env' });
});

test('自定义模式拼出四个变量，族别可自动推断', () => {
  const env = modelEnvFrom({
    mode: 'custom',
    custom: { customBaseUrl: 'https://moma.cmecloud.cn/v1', customModel: 'deepseek-v4.1-flash-1017', customApiKey: 'sk-x' },
  });
  assert.equal(env.source, 'inline');
  assert.deepEqual(env.vars, {
    MIDSCENE_MODEL_BASE_URL: 'https://moma.cmecloud.cn/v1',
    MIDSCENE_MODEL_NAME: 'deepseek-v4.1-flash-1017',
    MIDSCENE_MODEL_API_KEY: 'sk-x',
    MIDSCENE_MODEL_FAMILY: 'deepseek',
  });
  assert.equal(env.model.provider, 'custom');
});

test('自定义模式支持手选族别', () => {
  const env = modelEnvFrom({
    mode: 'custom',
    custom: { customBaseUrl: 'https://x/v1', customModel: 'glm-4v', customApiKey: 'k', customFamily: 'glm-v' },
  });
  assert.equal(env.vars.MIDSCENE_MODEL_FAMILY, 'glm-v');
});

test('自定义模式缺字段报 E_MODEL_NOT_CONFIGURED', () => {
  assert.throws(
    () => modelEnvFrom({ mode: 'custom', custom: { customBaseUrl: 'https://x/v1' } }),
    (err) => err.code === 'E_MODEL_NOT_CONFIGURED' && /customModel/.test(err.message),
  );
});

test('复用 DSH：provider + model + 凭据齐全时拼出内联变量', () => {
  const env = modelEnvFrom({
    mode: 'dsh',
    providers: PROVIDER,
    selection: { provider: 'ydy', model: 'deepseek-v4.1-flash-1017' },
    keys: { ydy: 'sk-ydy' },
  });
  assert.equal(env.vars.MIDSCENE_MODEL_BASE_URL, 'https://moma.cmecloud.cn/v1');
  assert.equal(env.vars.MIDSCENE_MODEL_NAME, 'deepseek-v4.1-flash-1017');
  assert.equal(env.vars.MIDSCENE_MODEL_API_KEY, 'sk-ydy');
  assert.equal(env.vars.MIDSCENE_MODEL_FAMILY, 'deepseek');
  assert.equal(env.model.provider, 'ydy');
});

test('复用 DSH：未选 provider/model 报 E_MODEL_NOT_CONFIGURED', () => {
  assert.throws(() => modelEnvFrom({ mode: 'dsh', providers: PROVIDER }), (err) => err.code === 'E_MODEL_NOT_CONFIGURED');
});

test('复用 DSH：provider 不存在报 E_MODEL_NOT_CONFIGURED', () => {
  assert.throws(
    () => modelEnvFrom({ mode: 'dsh', providers: PROVIDER, selection: { provider: 'ghost', model: 'x' }, keys: {} }),
    (err) => err.code === 'E_MODEL_NOT_CONFIGURED' && /ghost/.test(err.message),
  );
});

test('复用 DSH：anthropic 协议被拒绝（E_MODEL_PROTOCOL）', () => {
  assert.throws(
    () => modelEnvFrom({ mode: 'dsh', providers: PROVIDER, selection: { provider: 'claude', model: 'claude-x' }, keys: { claude: 'k' } }),
    (err) => err.code === 'E_MODEL_PROTOCOL',
  );
});

test('复用 DSH：非视觉模型被拒绝（E_MODEL_NOT_VISION）', () => {
  assert.throws(
    () => modelEnvFrom({ mode: 'dsh', providers: PROVIDER, selection: { provider: 'ydy', model: 'text-only-model' }, keys: { ydy: 'k' } }),
    (err) => err.code === 'E_MODEL_NOT_VISION' && /text-only-model/.test(err.message),
  );
});

test('复用 DSH：模型未声明 input 时放行（交给运行时判断）', () => {
  const providers = {
    ydy: { ...PROVIDER.ydy, models: [{ id: 'no-modalities' }] },
  };
  const env = modelEnvFrom({ mode: 'dsh', providers, selection: { provider: 'ydy', model: 'no-modalities' }, keys: { ydy: 'k' } });
  assert.equal(env.vars.MIDSCENE_MODEL_NAME, 'no-modalities');
});

test('复用 DSH：密钥缺失报 E_MODEL_NOT_CONFIGURED 并点名 apiKeyEnv', () => {
  assert.throws(
    () => modelEnvFrom({ mode: 'dsh', providers: PROVIDER, selection: { provider: 'ydy', model: 'deepseek-v4.1-flash-1017' }, keys: {} }),
    (err) => err.code === 'E_MODEL_NOT_CONFIGURED' && /YDY_DEEPSEEK_API_KEY/.test(err.message),
  );
});

test('configEditor 行：pickProvidersRow 只认 llm-pi-ai 行', () => {
  const rows = [
    { entry: { id: 'include:llm', config: {} } },
    { entry: { id: 'include:llm-pi-ai', config: { providers: { a: {} } } } },
    { entry: { id: 'include:session' } },
  ];
  const row = pickProvidersRow(rows);
  assert.equal(row.entry.id, 'include:llm-pi-ai');
  assert.equal(pickProvidersRow([{ entry: { id: 'include:llm' } }]), undefined);
});

test('configEditor 行：mergeRowConfig 以 override > inherited > entry.config 合并', () => {
  const row = {
    entry: { config: { providers: { a: 1 }, extra: 'entry' } },
    inherited: { providers: { a: 2 }, extra: 'inherited' },
    override: { providers: { a: 3 } },
  };
  const merged = mergeRowConfig(row);
  assert.equal(merged.providers.a, 3);
  assert.equal(merged.extra, 'inherited');
  assert.equal(mergeRowConfig(undefined).providers, undefined);
});
