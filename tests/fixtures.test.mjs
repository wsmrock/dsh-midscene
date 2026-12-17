import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const FIXTURES = join(HERE, '..', 'fixtures');

const EXPECTED = {
  'form.html': ['name', 'password', 'region', 'agree', 'submit', 'disabled'],
  'table.html': ['grid', 'filter', 'count', 'refresh'],
  'states.html': ['off', 'aria-off', 'secret', 'slow', 'shadow-host', 'frame'],
  'tabs.html': ['tab-a', 'tab-b', 'panel-a', 'panel-b'],
};

test('fixtures 齐备且关键选择器存在（防夹具漂移）', () => {
  for (const [file, ids] of Object.entries(EXPECTED)) {
    const html = readFileSync(join(FIXTURES, file), 'utf8');
    for (const id of ids) {
      assert.ok(html.includes(`id="${id}"`), `${file} 缺少 #${id}`);
    }
  }
});

test('fixtures 都是自包含静态页（不含外链脚本/样式）', () => {
  for (const file of Object.keys(EXPECTED)) {
    const html = readFileSync(join(FIXTURES, file), 'utf8');
    assert.ok(!/<script[^>]+src=/.test(html), `${file} 不应引用外部脚本`);
    assert.ok(!/<link[^>]+href=/.test(html), `${file} 不应引用外部样式`);
  }
});