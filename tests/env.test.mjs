import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadModelEnv, missingModelVars, parseEnvFile, REQUIRED_MODEL_VARS } from '../runner/lib/env.mjs';

const KEYS = ['MIDSCENE_MODEL_BASE_URL', 'MIDSCENE_MODEL_API_KEY', 'MIDSCENE_MODEL_NAME', 'MIDSCENE_MODEL_FAMILY'];

function withEnvFile(lines, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-midscene-'));
  const file = join(dir, 'midscene-model.env');
  writeFileSync(file, lines.join('\n'), 'utf8');
  try {
    return fn(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('parseEnvFile 支持注释、带引号的值与空值', () => {
  const parsed = withEnvFile(
    [
      '# 注释行',
      'MIDSCENE_MODEL_BASE_URL=https://example.test/v1',
      'MIDSCENE_MODEL_API_KEY="sk-123"',
      "MIDSCENE_MODEL_NAME='qwen3'",
      'EMPTY=',
      'NOEQ',
    ],
    parseEnvFile,
  );
  assert.equal(parsed.MIDSCENE_MODEL_BASE_URL, 'https://example.test/v1');
  assert.equal(parsed.MIDSCENE_MODEL_API_KEY, 'sk-123');
  assert.equal(parsed.MIDSCENE_MODEL_NAME, 'qwen3');
  assert.equal(parsed.EMPTY, undefined);
  assert.equal(parsed.NOEQ, undefined);
});

test('parseEnvFile 对不存在的文件返回空对象', () => {
  assert.deepEqual(parseEnvFile(join(tmpdir(), 'definitely-not-exists.env')), {});
});
test('loadModelEnv 注入文件值且不覆盖已有环境变量', () => {
  withEnvFile(['MIDSCENE_MODEL_NAME=from-file', 'MIDSCENE_MODEL_FAMILY=deepseek'], (file) => {
    const prevName = process.env.MIDSCENE_MODEL_NAME;
    const prevFamily = process.env.MIDSCENE_MODEL_FAMILY;
    process.env.MIDSCENE_MODEL_NAME = 'from-env';
    delete process.env.MIDSCENE_MODEL_FAMILY;
    try {
      const keys = loadModelEnv(file);
      assert.deepEqual(keys.sort(), ['MIDSCENE_MODEL_FAMILY', 'MIDSCENE_MODEL_NAME']);
      assert.equal(process.env.MIDSCENE_MODEL_NAME, 'from-env');
      assert.equal(process.env.MIDSCENE_MODEL_FAMILY, 'deepseek');
    } finally {
      if (prevName === undefined) delete process.env.MIDSCENE_MODEL_NAME;
      else process.env.MIDSCENE_MODEL_NAME = prevName;
      if (prevFamily === undefined) delete process.env.MIDSCENE_MODEL_FAMILY;
      else process.env.MIDSCENE_MODEL_FAMILY = prevFamily;
    }
  });
});

test('missingModelVars 精确指出缺失项', () => {
  assert.deepEqual(missingModelVars({}), KEYS);
  assert.deepEqual(missingModelVars({ MIDSCENE_MODEL_BASE_URL: 'x', MIDSCENE_MODEL_API_KEY: 'y' }), [
    'MIDSCENE_MODEL_NAME',
    'MIDSCENE_MODEL_FAMILY',
  ]);
  assert.deepEqual(missingModelVars(Object.fromEntries(KEYS.map((k) => [k, 'v']))), []);
  assert.ok(REQUIRED_MODEL_VARS.includes('MIDSCENE_MODEL_FAMILY'));
});