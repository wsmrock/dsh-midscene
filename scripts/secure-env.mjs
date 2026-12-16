#!/usr/bin/env node
/**
 * 收紧模型凭据文件权限。
 *
 * Windows：`icacls` 关闭继承、去掉 Everyone/Users 的访问，只保留当前用户的完全控制
 *   （其他账号不可读写；文件属主仍可修改/删除，便于轮换密钥）。
 * 其他平台：`chmod 600`。
 *
 * 用法：
 *   node scripts/secure-env.mjs [env 文件路径]
 * 默认路径：~/.dsh/secrets/midscene-model.env
 */
import { existsSync, chmodSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const target = resolve(process.argv[2] || join(homedir(), '.dsh', 'secrets', 'midscene-model.env'));

if (!existsSync(target)) {
  console.error(`凭据文件不存在：${target}`);
  process.exit(2);
}

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.status !== 0) {
    console.error(`[secure-env] ${command} ${args.join(' ')} 失败：\n${result.stderr || result.stdout}`);
    process.exit(1);
  }
  return (result.stdout || '').trim();
}

if (process.platform === 'win32') {
  const who = run('whoami', []); // 形如 wsmrock 或 DOMAIN\\user
  if (!who) {
    console.error('[secure-env] 无法获取当前用户（whoami 为空）');
    process.exit(2);
  }
  run('icacls', [target, '/inheritance:r']);
  run('icacls', [target, '/remove:g', 'Everyone', 'BUILTIN\\Users']);
  run('icacls', [target, '/grant:r', `${who}:F`]);
  console.log(run('icacls', [target]));
} else {
  chmodSync(target, 0o600);
  console.log(`已 chmod 600：${target}`);
}