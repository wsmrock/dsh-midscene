/**
 * dsh-midscene —— 以自然语言看屏、操作的 UI 自动化插件（host 半身）。
 *
 * 设计（对应 docs/dsh-midscene-插件方案.md §2/§3）：
 *   agent → 本插件 10 个工具 → stdio JSON Lines → runner/bridge.mjs（常驻子进程）
 *   runner 持有 Playwright 自管 Chrome 与 Midscene agent；模型密钥只在 runner 子进程里注入。
 *
 * 工具面收敛为 8 个 UI 工具 + 2 个执行工具；pipeline 脚本不进工具面。
 * 统一返回壳：{ ok, runId, durationMs, summary, screenshot?, reportPath?, error? }。
 *
 * @module dsh-midscene
 */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { appendFileSync, existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { appendFailure, failureRecord, groupFailures, ledgerPath, readFailures } from './lib/ledger.mjs';
import { checkRunnerFile, firstErrorLine, resolveRunnerPath } from './lib/paths.mjs';
import {
  DEFAULT_BLOCKED_URL_PATTERNS,
  DEFAULT_HTTP_HOSTS,
  checkCommand,
  pickHeaders,
  postBlockedReason,
  tokenize,
  urlAllowed,
} from './lib/policy.mjs';
import { parseCredentials, missingCreds } from './lib/creds.mjs';

export const name = 'midscene';
export const inject = ['tools'];

/**
 * 可选加载 Schemastery：插件以目录 link 安装时裸导入解析不到，退回 profile 内的副本；
 * 都失败则 Config 为 undefined（插件照常工作，只是设置面板不可用）。
 */
async function loadSchemastery() {
  try {
    return (await import('@deepseek-ai/schemastery')).default;
  } catch {
    // 继续尝试 profile 内的副本
  }
  const profileDir = process.env.DSH_PROFILE_DIR;
  const candidates = [];
  if (profileDir) candidates.push(profileDir);
  try {
    const root = join(homedir(), '.dsh', 'profiles');
    for (const entry of readdirSync(root)) candidates.push(join(root, entry));
  } catch {
    // 读不到 profiles 目录就只试显式声明的那一个
  }
  for (const dir of candidates) {
    const file = join(dir, 'node_modules', '@deepseek-ai', 'schemastery', 'lib', 'index.mjs');
    try {
      return (await import(pathToFileURL(file).href)).default;
    } catch {
      // 忽略：没有 schema 也能工作
    }
  }
  return null;
}

const schema = await loadSchemastery();

/**
 * Host Config 契约。volatile 字段可被设置面板（settings）投影并原地更新，
 * 读取时用 `.get()`；未声明 Settings 面板的字段保持普通值。
 */
export const Config = schema
  ? schema.object({
    /** 工作区根（缺省为进程 cwd）。 */
    workspace: schema.string(),
    /** runner 入口路径（缺省 plugins/dsh-midscene/runner/bridge.mjs）。 */
    runnerPath: schema.string().volatile(),
    /** 插件自带 runner 的绝对路径（只读展示用：设置页 placeholder / ui_status）。 */
    runnerPathDefault: schema.string().volatile().default(resolve(dirname(fileURLToPath(import.meta.url)), 'runner', 'bridge.mjs')),
    /** Midscene 模型 env 文件路径（缺省 ~/.dsh/secrets/midscene-model.env）。 */
    envFile: schema.string().volatile(),
    /** 只读红线 URL 正则（每项为正则源码），命中即拒绝打开/登录。 */
    blockedUrlPatterns: schema.array(schema.string()).volatile(),
    /** 允许作为 ui_login 登录页的 host（默认只允许移动云，防止账号密码被填进任意站点）。 */
    loginHosts: schema.array(schema.string()).volatile().default(['ecloud.10086.cn']),
    /** 允许访问本机/私网地址（默认 false，防止把浏览器当内网探测器）。 */
    allowPrivateHosts: schema.boolean().volatile(),
    /** ui_upload 的目标站点 host 白名单（默认空=禁止上传，避免本地文件外发）。 */
    uploadHosts: schema.array(schema.string()).volatile(),
    /** 运行目录保留：最近 maxRuns 个 run 保留完整内容，更旧的瘦身；整体超过 maxMB 时从最旧整删。 */
    runRetention: schema.object({
      maxRuns: schema.number().min(1).step(1).default(50),
      maxMB: schema.number().min(0).step(1).default(500),
    }),
    /** 模型来源：`dsh`=复用 DSH 已配置模型；`custom`=页面直接填写；`envFile`=从 env 文件读取。 */
    modelMode: schema.string().volatile(),
    /** 复用模式下选择的 provider / model（空=跟随 DSH 默认模型）。 */
    dshProvider: schema.string().volatile(),
    dshModel: schema.string().volatile(),
    /** 自定义模式下直接填写的模型参数（密钥明文存于 profile 配置，注意外泄面）。 */
    customBaseUrl: schema.string().volatile(),
    customModel: schema.string().volatile(),
    customFamily: schema.string().volatile(),
    customApiKey: schema.string().volatile(),
  })
  : undefined;

/** 读取 volatile 配置引用或普通值。 */
export function configValue(value) {
  return value && typeof value.get === 'function' ? value.get() : value;
}

const SECRETS_DIR = join(homedir(), '.dsh', 'secrets');
const DEFAULT_ENV_FILE = join(SECRETS_DIR, 'midscene-model.env');

/**
 * 凭据默认路径：优先 DSH_MIDSCENE_CRED_FILE，其次 secrets 目录下首个 ecloud-ram-*.txt。
 * 不在仓库里写死任何账号名。
 */
function defaultCredFile() {
  if (process.env.DSH_MIDSCENE_CRED_FILE) return process.env.DSH_MIDSCENE_CRED_FILE;
  try {
    const hit = readdirSync(SECRETS_DIR)
      .filter((f) => /^ecloud-ram-.*\.txt$/.test(f))
      .sort()
      .pop();
    if (hit) return join(SECRETS_DIR, hit);
  } catch {
    // secrets 目录不存在：回退通用文件名
  }
  return join(SECRETS_DIR, 'ecloud-ram.txt');
}
const DEFAULT_BLOCKED = DEFAULT_BLOCKED_URL_PATTERNS;
/** DSH 的模型配置包：providers 是 volatile 引用，可实时读取。 */
const DSH_MODEL_PACKAGE = '@deepseek-ai/dsh-llm-pi-ai';
/** Midscene 不支持的 provider 协议（它只会用 OpenAI 兼容的 chat/completions）。 */
const UNSUPPORTED_PROTOCOLS = new Set(['anthropic-messages', 'google-generative-ai']);
const FAMILY_RULES = [
  [/deepseek/i, 'deepseek'],
  [/qwen/i, 'qwen3'],
  [/glm/i, 'glm-v'],
  [/doubao|seed/i, 'doubao-seed'],
];

/**
 * 读 DSH 已配置的模型 provider。
 *
 * profile 层的插件拿不到 app 层的 `config` 服务（跨 realm，ctx.get('config') 为 undefined），
 * 但 `configEditor` 与 `credentials` 可达：configEditor.configuration() 给出每行的
 * inherited/override 原始配置，从中取 llm-pi-ai 的 providers；密钥再走 credentials 解析。
 */
async function loadProviders(ctx) {
  const configService = ctx.get?.('config');
  if (configService?.resolveConfigByPackage) {
    const synced = configService.resolveConfigByPackage(DSH_MODEL_PACKAGE);
    const providers = synced?.providers?.get ? synced.providers.get() : undefined;
    if (providers) return providers;
  }
  const editor = ctx.get?.('configEditor');
  if (!editor?.configuration) throw new Error('当前 DSH 取不到模型配置（config/configEditor 均不可用）');
  let rows = [];
  try {
    rows = await editor.configuration();
  } catch (err) {
    throw new Error(`读取 DSH 配置失败：${err?.message || err}`);
  }
  const row = pickProvidersRow(rows);
  if (!row) {
    const seen = (Array.isArray(rows) ? rows : []).slice(0, 12).map((item) => ({
      id: item?.entry?.id,
      name: item?.entry?.name || item?.name,
      topKeys: Object.keys(item?.entry?.config || item?.inherited || item?.override || {}).slice(0, 6),
    }));
    throw new Error(`DSH 配置里没有 ${DSH_MODEL_PACKAGE} 这一行；实际行：${JSON.stringify(seen)}`);
  }
  const merged = mergeRowConfig(row);
  const providers = merged.providers || row?.entry?.config?.providers;
  if (!providers || typeof providers !== 'object') throw new Error('DSH 配置里没有 providers');
  return providers;
}

/** 从 configEditor.configuration() 的行里挑出模型配置行（按 entry id/name 匹配）。 */
export function pickProvidersRow(rows) {
  return (Array.isArray(rows) ? rows : []).find((item) => {
    const ident = `${item?.entry?.id || ''} ${item?.entry?.name || ''}`;
    return ident.includes('llm-pi-ai') || ident.includes(DSH_MODEL_PACKAGE);
  });
}

/** 合并一行的 entry.config / inherited / override（后者覆盖前者）。 */
export function mergeRowConfig(row) {
  return { ...(row?.entry?.config || {}), ...(row?.inherited || {}), ...(row?.override || {}) };
}

/** 从模型名推断 Midscene 的模型族；猜不出时用 deepseek（中文场景默认）。 */
export function inferFamily(modelName) {
  const name = String(modelName || '');
  for (const [re, family] of FAMILY_RULES) if (re.test(name)) return family;
  return 'deepseek';
}

function modelError(message, code) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/**
 * 纯函数：把设置页取值解析成 runner 需要的模型环境。
 * 返回 `{ source: 'env-file', envFile }` 或 `{ source: 'inline', vars, model }`；
 * 不可用情形抛错（`code` 以 `E_` 开头，由调用方映射成工具错误类）。
 */
export function modelEnvFrom({ mode = 'dsh', envFile, providers, selection, keys = {}, custom = {} } = {}) {
  if (mode === 'envFile') return { source: 'env-file', envFile };
  if (mode === 'custom') {
    const missing = ['customBaseUrl', 'customModel', 'customApiKey'].filter((k) => !String(custom[k] || '').trim());
    if (missing.length > 0) throw modelError(`自定义模型缺少 ${missing.join(' / ')}`, 'E_MODEL_NOT_CONFIGURED');
    const vars = {
      MIDSCENE_MODEL_BASE_URL: custom.customBaseUrl.trim(),
      MIDSCENE_MODEL_NAME: custom.customModel.trim(),
      MIDSCENE_MODEL_API_KEY: custom.customApiKey.trim(),
      MIDSCENE_MODEL_FAMILY: custom.customFamily?.trim() || inferFamily(custom.customModel),
    };
    return { source: 'inline', vars, model: { provider: 'custom', id: vars.MIDSCENE_MODEL_NAME, family: vars.MIDSCENE_MODEL_FAMILY } };
  }
  const providerName = String(selection?.provider || '').trim();
  const modelId = String(selection?.model || '').trim();
  if (!providerName || !modelId) throw modelError('复用的 DSH 模型未选定：请在设置页选择 provider 与 model', 'E_MODEL_NOT_CONFIGURED');
  const provider = providers?.[providerName];
  if (!provider) throw modelError(`DSH 中没有 provider「${providerName}」（可能已被删除，请重新选择）`, 'E_MODEL_NOT_CONFIGURED');
  if (UNSUPPORTED_PROTOCOLS.has(provider.api)) {
    throw modelError(`provider「${providerName}」使用 ${provider.api} 协议，Midscene 只支持 OpenAI 兼容接口`, 'E_MODEL_PROTOCOL');
  }
  if (!provider.baseURL) throw modelError(`provider「${providerName}」没有 baseURL`, 'E_MODEL_NOT_CONFIGURED');
  const model = (provider.models || []).find((m) => m && m.id === modelId);
  if (!model) throw modelError(`provider「${providerName}」下没有模型「${modelId}」`, 'E_MODEL_NOT_CONFIGURED');
  // 有些配置来源不声明 input；未声明时放行，交给运行时按真实能力报错。
  if (Array.isArray(model.input) && model.input.length > 0 && !model.input.includes('image')) {
    throw modelError(`模型「${modelId}」不支持图像输入，Midscene 需要视觉模型`, 'E_MODEL_NOT_VISION');
  }
  const apiKey = String(keys[providerName] || '').trim();
  if (!apiKey) throw modelError(`provider「${providerName}」的密钥未配置（${provider.apiKeyEnv?.value || 'apiKeyEnv'}）`, 'E_MODEL_NOT_CONFIGURED');
  const family = inferFamily(model.id || model.name);
  return {
    source: 'inline',
    vars: {
      MIDSCENE_MODEL_BASE_URL: provider.baseURL,
      MIDSCENE_MODEL_NAME: modelId,
      MIDSCENE_MODEL_API_KEY: apiKey,
      MIDSCENE_MODEL_FAMILY: family,
    },
    model: { provider: providerName, id: modelId, family },
  };
}

/** 插件自身目录：runner 与安装脚本都相对它定位，不依赖工作区布局。 */
const PLUGIN_ROOT = dirname(fileURLToPath(import.meta.url));
const DEFAULT_RUNNER_PATH = join(PLUGIN_ROOT, 'runner', 'bridge.mjs');
const RUNNER_DEPS_DIR = join(PLUGIN_ROOT, 'runner', 'node_modules', '@midscene', 'web');
const SETUP_HINT = `node "${join(PLUGIN_ROOT, 'scripts', 'setup.mjs')}"`;

/** 单个工具调用上限（方案 §3：模型慢调用 90s，执行工具 120s）。 */
const UI_CALL_TIMEOUT_MS = 100000;
const EXEC_CALL_TIMEOUT_MS = 120000;

/**
 * Host→runner 的 env 白名单：只透传运行子进程必需的键。
 * 此前用 `...process.env` 会把 ECLOUD_ACCESS_KEY 等宿主凭据一并交给 runner 及其依赖。
 */
const CHILD_ENV_EXACT = new Set(
  [
    'PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'TMPDIR',
    'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'HOME', 'APPDATA', 'LOCALAPPDATA',
    'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'OS', 'LANG', 'LC_ALL',
    'PLAYWRIGHT_BROWSERS_PATH',
    // DSH 宿主运行在 Electron 内：子进程必须带这个标记才会以纯 Node 方式执行
    'ELECTRON_RUN_AS_NODE',
  ],
);
const CHILD_ENV_PREFIXES = ['MIDSCENE_', 'DSH_MIDSCENE_'];

/** 构造 runner 的环境：白名单 + 工作区 + 上传白名单 + 保留策略。 */
export function childEnvFor(workspace, uploadHosts = [], retention = null) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    const upper = key.toUpperCase();
    if (CHILD_ENV_EXACT.has(upper)) env[upper] = value;
    else if (CHILD_ENV_PREFIXES.some((p) => upper.startsWith(p))) env[key] = value;
  }
  env.DSH_MIDSCENE_WORKSPACE = workspace;
  if (Array.isArray(uploadHosts) && uploadHosts.length > 0) env.MIDSCENE_UPLOAD_HOSTS = uploadHosts.join(',');
  if (retention) env.DSH_MIDSCENE_RUN_RETENTION = JSON.stringify(retention);
  return env;
}

class RunnerBridge {
  constructor({ runnerPath, workspace, envFile, modelEnv, uploadHosts, retention }) {
    this.runnerPath = runnerPath;
    this.workspace = resolve(workspace);
    this.envFile = envFile;
    this.modelEnv = modelEnv || { source: 'env-file', envFile };
    this.uploadHosts = Array.isArray(uploadHosts) ? uploadHosts.slice() : [];
    this.retention = retention ? { maxRuns: Number(retention.maxRuns), maxMB: Number(retention.maxMB) } : null;
    this.child = null;
    this.rl = null;
    this.nextId = 1;
    this.pending = new Map();
    this.stderrTail = [];
  }

  /** 更新 ui_upload 目标站点白名单；已启动的 runner 需要重启才能生效（下次 close/open）。 */
  setUploadHosts(list) {
    this.uploadHosts = Array.isArray(list) ? list.slice() : [];
  }

  /** 更新运行目录保留策略；自管的 runner 需重启（下次 close/open）才生效。 */
  setRetention(retention) {
    this.retention = retention ? { maxRuns: Number(retention.maxRuns), maxMB: Number(retention.maxMB) } : null;
  }

  /** 子进程（runner 与 pipelines）应继承的环境：内联模型直接注入，文件模式传指针。 */
  childEnv() {
    const env = childEnvFor(this.workspace, this.uploadHosts, this.retention);
    if (this.modelEnv?.source === 'inline') {
      // 内联模型：显式覆盖，并清掉可能残留的 env 文件指针
      Object.assign(env, this.modelEnv.vars);
      delete env.MIDSCENE_MODEL_ENV;
    } else {
      env.MIDSCENE_MODEL_ENV = this.modelEnv?.envFile || this.envFile;
    }
    return env;
  }

  hasChild() {
    return !!this.child;
  }

  ensureChild() {
    if (this.child) return this.child;
    const problem = checkRunnerFile(this.runnerPath);
    if (!problem.ok) {
      const err = new Error(problem.message);
      err.dshClass = problem.code;
      err.__class = problem.code;
      throw err;
    }
    // 每次拉起都是新进程：清掉上一次的 stderr，避免崩溃信息串台。
    this.stderrTail = [];
    const env = this.childEnv();
    const child = spawn(process.execPath, [this.runnerPath], {
      cwd: this.workspace,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    child.stdin.on('error', (err) => {
      this.failPending(new Error('midscene runner stdin 写入失败：' + (err?.message || err)));
      this.child = null;
      this.rl = null;
    });
    this.rl = createInterface({ input: child.stdout });
    this.rl.on('line', (line) => this.onLine(line));
    child.stderr.on('data', (chunk) => {
      this.stderrTail.push(String(chunk));
      if (this.stderrTail.length > 40) this.stderrTail.shift();
    });
    const onGone = () => {
      // 旧进程的退出事件可能晚于新进程启动，不能误判新进程已死。
      if (this.child !== child) return;
      this.child = null;
      this.rl = null;
      this.failPending(new Error('midscene runner 意外退出：' + firstErrorLine(this.stderrTail.join(''))));
    };
    child.on('exit', onGone);
    child.on('error', onGone);
    return child;
  }

  /** 用会话工作区覆盖构建期推导值；runner 已启动时只允许同值（防证据落错目录）。 */
  useWorkspace(workspace) {
    if (typeof workspace !== 'string' || workspace.trim() === '') return;
    const next = resolve(workspace.trim());
    if (next === this.workspace) return;
    if (this.child) {
      const err = new Error(`会话工作区 ${next} 与已启动 runner 的工作区 ${this.workspace} 不一致，请先 ui_close`);
      err.dshClass = 'E_WORKSPACE_MISMATCH';
      throw err;
    }
    this.workspace = next;
  }

  /**
   * 应用最新配置（设置面板可改）。runner 已启动且入口路径变化时先停掉，
   * 下次调用用新入口重启；env 文件在每次 spawn 时重读，无需重启。
   */
  useSettings(settings) {
    if (!settings) return;
    // 先把 runner 入口算出来并校验，再动任何状态：坏路径不应顺带杀掉正在跑的浏览器。
    const nextRunner = resolveRunnerPath(settings.runnerPath, this.workspace, '');
    if (nextRunner !== '') {
      const problem = checkRunnerFile(nextRunner);
      if (!problem.ok) {
        const err = new Error(problem.message);
        err.dshClass = problem.code;
        err.__class = problem.code;
        throw err;
      }
    }
    if (settings.modelEnv) {
      const next = JSON.stringify(settings.modelEnv);
      const prev = JSON.stringify(this.modelEnv);
      if (next !== prev) {
        // 换模型或换来源：下一个调用用新环境重启 runner（旧浏览器会话保留给 close 处理）
        if (this.child) this.stop();
        this.modelEnv = settings.modelEnv;
      }
    }
    if (typeof settings.envFile === 'string' && settings.envFile.trim() !== '') {
      this.envFile = resolve(settings.envFile);
    }
    if (nextRunner !== '' && nextRunner !== this.runnerPath) {
      if (this.child) this.stop();
      this.runnerPath = nextRunner;
    }
  }

  failPending(err) {
    const reason = err instanceof Error ? err : new Error(String(err));
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(reason);
    }
    this.pending.clear();
  }

  onLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    const entry = this.pending.get(msg.id);
    if (!entry) return;
    this.pending.delete(msg.id);
    clearTimeout(entry.timer);
    if (msg.ok) entry.resolve(msg.result);
    else {
      const err = new Error(msg.error?.message || 'midscene runner 返回失败');
      err.dshClass = msg.error?.class || 'Error';
      entry.reject(err);
    }
  }

  async call(cmd, args = {}, timeoutMs = UI_CALL_TIMEOUT_MS) {
    if (this.child && (!this.child.stdin || !this.child.stdin.writable)) this.stop();
    const child = this.ensureChild();
    const id = this.nextId++;
    return new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        // 超时必须杀掉 runner：死进程占着管道时，下一次调用还会搭在它身上（H13）。
        try { this.stop(); } catch {}
        reject(new Error(`midscene runner 调用超时（${cmd}, ${Math.round(timeoutMs / 1000)}s），已重启 runner`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolvePromise, reject, timer });
      try {
        child.stdin.write(JSON.stringify({ id, cmd, args }) + '\n');
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(new Error('midscene runner 写入失败：' + (err?.message || err)));
      }
    });
  }

  stop() {
    const child = this.child;
    this.child = null;
    this.rl = null;
    this.stderrTail = [];
    this.failPending(new Error('插件已停止，进行中的 midscene 调用被取消'));
    if (child) {
      try { child.stdin.end(); } catch {}
      const timer = setTimeout(() => {
        try { if (!child.killed) child.kill(); } catch {}
      }, 800);
      timer.unref?.();
    }
  }
}

export function compileParameters(spec) {
  const properties = {};
  const required = [];
  for (const [key, prop] of Object.entries(spec)) {
    if (prop?.required === true) required.push(key);
    const node = {};
    for (const field of ['type', 'description', 'items', 'enum', 'default', 'minimum', 'maximum', 'minLength', 'maxLength', 'pattern', 'additionalProperties']) {
      if (prop?.[field] === undefined) continue;
      node[field] = structuredClone(prop[field]);
    }
    if (prop?.type === 'object' && prop.properties) node.properties = structuredClone(prop.properties);
    properties[key] = node;
  }
  return { type: 'object', properties, ...(required.length > 0 ? { required } : {}) };
}

function textRenderer(lines) {
  return (args, value) => {
    const out = lines(args, value).slice();
    const err = value && value.ok === false ? value.error : null;
    if (err) out.push(`error: ${err.class ?? 'Error'}: ${err.message ?? '-'}`);
    return [{ type: 'text', text: out.join('\n') }];
  };
}

function shell({ ok, runId = null, startedAt, data, summary, screenshot = null, reportPath = null, error = null }) {
  return {
    ok,
    runId,
    durationMs: startedAt ? Date.now() - startedAt : null,
    summary,
    ...(screenshot ? { screenshot } : {}),
    ...(reportPath ? { reportPath } : {}),
    ...(error ? { error } : ok ? {} : { error: { class: 'E_TOOL_FAILED', message: summary || '工具执行失败' } }),
    data,
  };
}

function asRecord(value) {
  return typeof value === 'object' && value !== null ? value : {};
}

function toErrorPayload(err) {
  // runner/旧代码用 __class 抛错，只认 dshClass 会把 E_ACT_STUCK 吞成 "Error"。
  return { class: err?.dshClass || err?.__class || err?.name || 'Error', message: String(err?.message || err).slice(0, 600) };
}

/** 运行目录占用（供 ui_stats 展示；读取失败返回 null，不影响统计）。 */
function runsDisk(workspace, retention) {
  try {
    const root = join(workspace, '_tmp', 'midscene_run');
    if (!existsSync(root)) return { runs: 0, mb: 0, maxRuns: retention?.maxRuns ?? '-', maxMB: retention?.maxMB ?? '-' };
    let runs = 0;
    let bytes = 0;
    for (const name of readdirSync(root)) {
      const dir = join(root, name);
      const st = statSync(dir, { throwIfNoEntry: false });
      if (!st?.isDirectory()) continue;
      runs += 1;
      bytes += dirBytes(dir);
    }
    return { runs, mb: Math.round((bytes / 1024 / 1024) * 10) / 10, maxRuns: retention?.maxRuns ?? '-', maxMB: retention?.maxMB ?? '-' };
  } catch {
    return null;
  }
}

function dirBytes(dir) {
  let sum = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    try {
      sum += entry.isDirectory() ? dirBytes(path) : statSync(path).size;
    } catch {}
  }
  return sum;
}

// 失败台账装饰器：工具自身把失败包成 { ok:false } 返回（不抛），所以在出口处记账。
function withFailureLedger(workspaceOf, tools) {
  for (const tool of tools) {
    const exec = tool.execute;
    tool.execute = async (args) => {
      const out = await exec(args);
      try {
        if (out && out.ok === false) {
          appendFailure(workspaceOf(), failureRecord({
            tool: tool.name,
            runId: out.runId,
            error: out.error,
            durationMs: out.durationMs,
            summary: out.summary,
          }));
        }
      } catch {
        // 记账失败不影响工具结果
      }
      return out;
    };
  }
  return tools;
}

function buildUiTools(bridge, config, runnerInfo) {
  // volatile 字段可能被设置页实时改写：每次调用时再读，不能 capture 快照。
  const blockedNow = () => {
    const value = config.blockedUrlPatterns;
    return patternList(Array.isArray(value) && value.length > 0 ? value : DEFAULT_BLOCKED);
  };
  // 跨进程只能传字符串：RegExp 经 JSON 会变成 {}，runner 收到后再 new RegExp 就成了 /[object Object]/。
  const blockedSourcesNow = () => blockedNow().map((re) => (re instanceof RegExp ? re.source : String(re)));
  const allowPrivateNow = () => config.allowPrivateHosts === true;
  const tools = [];

  tools.push({
    name: 'ui_open',
    isConcurrencySafe: () => false,
    description:
      '打开或连接浏览器并可选导航。默认自管无头 Chrome；persistentProfile 传用户目录、storageStatePath 传登录态 JSON、cdpEndpoint 连接已开浏览器。首次调用时启动 runner。',
    parameters: compileParameters({
      url: { type: 'string', description: '要打开的地址；省略则复用当前页。' },
      storageStatePath: { type: 'string', description: '登录态 storageState JSON 路径（如 _tmp/storage-state.json）。' },
      persistentProfile: { type: 'string', description: 'Chrome 用户数据目录（持久化登录用）；与 storageStatePath 二选一。' },
      cdpEndpoint: { type: 'string', description: 'CDP 地址，如 http://127.0.0.1:9222 或 ws://...；用于接管已开浏览器。' },
      headless: { type: 'boolean', description: '是否无头，默认 true。' },
      viewport: {
        type: 'object',
        description: '视口尺寸 {w,h}。',
        properties: { w: { type: 'number' }, h: { type: 'number' } },
      },
    }),
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: textRenderer((args, value) => [
        `ui_open: ${asRecord(value).ok ? 'ok' : 'failed'}`,
        `url: ${asRecord(value).data?.url ?? '-'}`,
        `title: ${asRecord(value).data?.title ?? '-'}`,
        ...(asRecord(value).screenshot ? [`screenshot: ${asRecord(value).screenshot}`] : []),
      ]),
    },
    async execute(rawArgs) {
      const args = asRecord(rawArgs);
      const startedAt = Date.now();
      try {
        const data = await bridge.call('open', { ...args, blockedUrlPatterns: blockedSourcesNow() });
        return shell({ ok: true, runId: data.runId ?? null, data, startedAt, summary: `已打开 ${data.url}`, screenshot: data.screenshot ?? null });
      } catch (err) {
        return shell({ ok: false, data: null, startedAt, summary: 'open 失败', error: toErrorPayload(err) });
      }
    },
    guidance: {
      section: 'tools-midscene-ui',
      order: 'TOOL_COMPUTER_USE',
      text: 'dsh-midscene（ui_* 工具）：先 ui_open 打开页面。单步点击/输入一律用 ui_tap/ui_input（p50 约 6s，最确定），只有确实需要“看一步再决定下一步”的多步流程才用 ui_act（p50 约 9s、p95 约 25s，可能一次不做完）；是/否判断用 ui_boolean，断言用 ui_assert，取结构化数据用 ui_query。证据截图与报告落 _tmp/midscene_run/<runId>/。遇到灰置/禁用项不要反复硬点，改用 exec_ps 跑 DOM 探针取属性。',
    },
  });

  tools.push({
    name: 'ui_act',
    isConcurrencySafe: () => false,
    description:
      '用自然语言执行一次页面操作（点击/输入/滚动/拖拽等）。prompt 与 back 至少给其一；back=true 执行浏览器后退。deepThink 让模型先规划、deepLocate 增强元素定位；返回官方 act 摘要 + 截图 + 报告路径。',
    parameters: compileParameters({
      prompt: { type: 'string', description: '自然语言动作，如“点击登录按钮”。' },
      back: { type: 'boolean', description: '为 true 时执行 page.goBack()，此时 prompt 可省。' },
      deepThink: { type: 'boolean', description: '深度思考模式（更慢更准）。' },
      deepLocate: { type: 'boolean', description: '增强定位模式。' },
      timeoutMs: { type: 'number', description: '单次动作超时，默认 90000。' },
    }),
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: textRenderer((args, value) => [
        `ui_act: ${asRecord(value).ok ? 'ok' : 'failed'}`,
        `summary: ${asRecord(value).data?.summary ?? asRecord(value).summary ?? '-'}`,
        `url: ${asRecord(value).data?.url ?? '-'}`,
        ...(asRecord(value).screenshot ? [`screenshot: ${asRecord(value).screenshot}`] : []),
        ...(asRecord(value).reportPath ? [`report: ${asRecord(value).reportPath}`] : []),
      ]),
    },
    async execute(rawArgs) {
      const args = asRecord(rawArgs);
      const startedAt = Date.now();
      if (!args.prompt && !args.back) {
        return shell({
          ok: false, data: null, startedAt, summary: '参数错误：prompt 与 back 至少给其一',
          error: { class: 'E_INVALID_INPUT', message: 'prompt 与 back 至少给其一（本地拒绝，不发起模型调用）' },
        });
      }
      try {
        const timeoutMs = Math.min(Math.max(Number(args.timeoutMs) || 90000, 5000), 100000);
        const data = await bridge.call('act', args, timeoutMs);
        return shell({ ok: true, data, startedAt, summary: String(data.summary ?? '已执行'), screenshot: data.screenshot ?? null, reportPath: data.reportPath ?? null });
      } catch (err) {
        return shell({ ok: false, data: null, startedAt, summary: `act 失败：${String(err?.message || err).slice(0, 160)}`, screenshot: null, error: toErrorPayload(err) });
      }
    },
  });

  tools.push({
    name: 'ui_tap',
    isConcurrencySafe: () => false,
    description: '直接点击页面上描述的元素（即时操作，不经过规划，比 ui_act 快、确定性更高）。deepLocate 默认开，增强元素定位。',
    parameters: compileParameters({
      prompt: { type: 'string', required: true, description: '目标元素描述，如“登录按钮”。' },
      deepLocate: { type: 'boolean', description: '增强定位，默认 true。' },
      timeoutMs: { type: 'number', description: '超时，默认 60000。' },
    }),
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: textRenderer((args, value) => [
        `ui_tap: ${asRecord(value).ok ? 'ok' : 'failed'}`,
        `url: ${asRecord(value).data?.url ?? '-'}`,
        ...(asRecord(value).screenshot ? [`screenshot: ${asRecord(value).screenshot}`] : []),
      ]),
    },
    async execute(rawArgs) {
      const args = asRecord(rawArgs);
      const startedAt = Date.now();
      if (!args.prompt) {
        return shell({ ok: false, data: null, startedAt, summary: '参数错误：prompt 必填', error: { class: 'E_INVALID_INPUT', message: 'prompt 必填（本地拒绝）' } });
      }
      try {
        const timeoutMs = Math.min(Math.max(Number(args.timeoutMs) || 60000, 5000), 100000);
        const data = await bridge.call('tap', args, timeoutMs);
        return shell({ ok: true, data, startedAt, summary: `已点击：${args.prompt}`, screenshot: data.screenshot ?? null, reportPath: data.reportPath ?? null });
      } catch (err) {
        return shell({ ok: false, data: null, startedAt, summary: `tap 失败：${String(err?.message || err).slice(0, 160)}`, screenshot: null, error: toErrorPayload(err) });
      }
    },
  });

  tools.push({
    name: 'ui_input',
    isConcurrencySafe: () => false,
    description: '向页面上描述的元素输入文本（即时操作）。prompt 描述目标输入框，value 为要写入的内容。',
    parameters: compileParameters({
      prompt: { type: 'string', required: true, description: '目标输入框描述，如“搜索框”。' },
      value: { type: 'string', required: true, description: '要输入的文本。' },
      sensitive: { type: 'boolean', description: '敏感内容（密码/密钥）；回显与日志一律打码。' },
      timeoutMs: { type: 'number', description: '超时，默认 60000。' },
    }),
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: textRenderer((args, value) => [
        `ui_input: ${asRecord(value).ok ? 'ok' : 'failed'}`,
        `url: ${asRecord(value).data?.url ?? '-'}`,
      ]),
    },
    async execute(rawArgs) {
      const args = asRecord(rawArgs);
      const startedAt = Date.now();
      if (!args.prompt || typeof args.value !== 'string') {
        return shell({ ok: false, data: null, startedAt, summary: '参数错误：prompt 与 value 必填', error: { class: 'E_INVALID_INPUT', message: 'prompt 与 value 必填（本地拒绝）' } });
      }
      try {
        const timeoutMs = Math.min(Math.max(Number(args.timeoutMs) || 60000, 5000), 100000);
        const data = await bridge.call('input', args, timeoutMs);
        return shell({ ok: true, data, startedAt, summary: `已输入：${args.value.slice(0, 40)}`, screenshot: data.screenshot ?? null });
      } catch (err) {
        return shell({ ok: false, data: null, startedAt, summary: `input 失败：${String(err?.message || err).slice(0, 160)}`, screenshot: null, error: toErrorPayload(err) });
      }
    },
  });

  tools.push({
    name: 'ui_upload',
    isConcurrencySafe: () => false,
    description: '向页面上传文件：prompt 描述上传入口，files 给出本机已存在的绝对路径列表（非图片/图片均可）。先等文件选择框再点，无文件框时回退到首个 input[type=file]。',
    parameters: compileParameters({
      prompt: { type: 'string', required: true, description: '上传入口描述，如“上传附件按钮”。' },
      files: { type: 'array', required: true, description: '要上传的文件绝对路径，至少一个。' },
      timeoutMs: { type: 'number', description: '等待文件框超时，默认 15000（上限 60000）。' },
    }),
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: textRenderer((args, value) => [
        `ui_upload: ${asRecord(value).ok ? 'ok' : 'failed'}`,
        `url: ${asRecord(value).data?.url ?? '-'}`,
      ]),
    },
    async execute(rawArgs) {
      const args = asRecord(rawArgs);
      const startedAt = Date.now();
      const files = Array.isArray(args.files)
        ? args.files.filter((f) => typeof f === 'string' && f.trim()).map((f) => resolve(f))
        : [];
      if (!args.prompt || files.length === 0) {
        return shell({ ok: false, data: null, startedAt, summary: '参数错误：prompt 与 files 必填', error: { class: 'E_INVALID_INPUT', message: 'prompt 与 files（至少一个路径）必填（本地拒绝）' } });
      }
      const missing = files.filter((f) => {
        try { return !statSync(f).isFile(); } catch { return true; }
      });
      if (missing.length > 0) {
        return shell({ ok: false, data: null, startedAt, summary: '文件不存在', error: { class: 'E_INVALID_INPUT', message: `文件不存在或不是普通文件：${missing[0]}` } });
      }
      try {
        const waitMs = Math.min(Math.max(Number(args.timeoutMs) || 15000, 3000), 60000);
        const data = await bridge.call('upload', { ...args, files }, waitMs + 60000);
        return shell({ ok: true, data, startedAt, summary: `已上传 ${files.length} 个文件`, screenshot: data.screenshot ?? null });
      } catch (err) {
        return shell({ ok: false, data: null, startedAt, summary: `upload 失败：${String(err?.message || err).slice(0, 160)}`, screenshot: null, error: toErrorPayload(err) });
      }
    },
  });

  tools.push({
    name: 'ui_boolean',
    isConcurrencySafe: () => false,
    description: '判断页面是否满足某个条件，返回 true/false（不抛错，适合做分支）。',
    parameters: compileParameters({
      prompt: { type: 'string', required: true, description: '是/否问题，如“页面是否显示登录弹窗”。' },
      timeoutMs: { type: 'number', description: '超时，默认 60000。' },
    }),
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: textRenderer((args, value) => [
        `ui_boolean: ${asRecord(value).ok ? 'ok' : 'failed'}`,
        `answer: ${asRecord(value).data?.answer ?? '-'}`,
      ]),
    },
    async execute(rawArgs) {
      const args = asRecord(rawArgs);
      const startedAt = Date.now();
      if (!args.prompt) {
        return shell({ ok: false, data: null, startedAt, summary: '参数错误：prompt 必填', error: { class: 'E_INVALID_INPUT', message: 'prompt 必填（本地拒绝）' } });
      }
      try {
        const timeoutMs = Math.min(Math.max(Number(args.timeoutMs) || 60000, 5000), 100000);
        const data = await bridge.call('boolean', args, timeoutMs);
        return shell({ ok: true, data, startedAt, summary: `判定结果：${data.answer ? '是' : '否'}` });
      } catch (err) {
        return shell({ ok: false, data: null, startedAt, summary: 'boolean 失败', error: toErrorPayload(err) });
      }
    },
  });

  tools.push({
    name: 'ui_assert',
    isConcurrencySafe: () => false,
    description:
      '断言页面满足某个视觉/文案条件，失败时抛错并附截图。retries 次重试（每次都是一次模型调用），intervalMs 默认 3000；不带 timeoutMs（官方 assert 无超时参数）。',
    parameters: compileParameters({
      assertion: { type: 'string', required: true, description: '断言内容，如“页面包含‘登录成功’”。' },
      errorMsg: { type: 'string', description: '失败时自定义错误文案。' },
      retries: { type: 'number', description: '重试次数，默认 0。' },
      intervalMs: { type: 'number', description: '重试间隔，默认 3000。' },
      context: { type: 'string', description: '额外上下文提示。' },
    }),
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: textRenderer((args, value) => [
        `ui_assert: ${asRecord(value).ok ? 'pass' : 'fail'}`,
        `message: ${asRecord(value).data?.message ?? asRecord(value).error?.message ?? '-'}`,
        ...(asRecord(value).screenshot ? [`screenshot: ${asRecord(value).screenshot}`] : []),
      ]),
    },
    async execute(rawArgs) {
      const args = asRecord(rawArgs);
      const startedAt = Date.now();
      if (!args.assertion) {
        return shell({ ok: false, data: null, startedAt, summary: '参数错误：assertion 必填', error: { class: 'E_INVALID_INPUT', message: 'assertion 必填（本地拒绝）' } });
      }
      try {
        const data = await bridge.call('assert', args);
        return shell({ ok: true, data, startedAt, summary: '断言通过', screenshot: data.screenshot ?? null });
      } catch (err) {
        return shell({ ok: false, data: null, startedAt, summary: '断言失败', screenshot: null, error: toErrorPayload(err) });
      }
    },
  });

  tools.push({
    name: 'ui_query',
    isConcurrencySafe: () => false,
    description: '从页面结构化提取数据。demand 是自然语言或“字段→类型”映射（官方 dataDemand，不是 JSON Schema）。需要严格校验时由调用方对返回结果本地校验。',
    parameters: compileParameters({
      demand: { type: 'string', required: true, description: '提取需求，如“提取所有卡片标题和价格”。' },
      domIncluded: { type: 'boolean', description: '是否把 DOM 文本一并喂给模型。' },
      screenshotIncluded: { type: 'boolean', description: '是否附带截图，默认 true。' },
      context: { type: 'string', description: '额外上下文提示。' },
    }),
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: textRenderer((args, value) => [
        `ui_query: ${asRecord(value).ok ? 'ok' : 'failed'}`,
        'data: ' + JSON.stringify(asRecord(value).data?.data ?? null).slice(0, 1500),
        ...(asRecord(value).data?.warning ? [`warning: ${asRecord(value).data.warning}`] : []),
        ...(asRecord(value).screenshot ? [`screenshot: ${asRecord(value).screenshot}`] : []),
      ]),
    },
    async execute(rawArgs) {
      const args = asRecord(rawArgs);
      const startedAt = Date.now();
      if (!args.demand) {
        return shell({ ok: false, data: null, startedAt, summary: '参数错误：demand 必填', error: { class: 'E_INVALID_INPUT', message: 'demand 必填（本地拒绝）' } });
      }
      try {
        const data = await bridge.call('query', args);
        return shell({ ok: true, data, startedAt, summary: data.warning ?? '已提取', screenshot: data.screenshot ?? null });
      } catch (err) {
        return shell({ ok: false, data: null, startedAt, summary: 'query 失败', error: toErrorPayload(err) });
      }
    },
  });

  tools.push({
    name: 'ui_screenshot',
    isConcurrencySafe: () => false,
    description: '对当前页截图。outPath 可指定落盘位置（如 issues/<单>/logs/xxx.png）；不给时落本次 run 的 screenshots 目录。',
    parameters: compileParameters({
      outPath: { type: 'string', description: '截图输出路径（绝对路径或相对 workspace）。' },
      fullPage: { type: 'boolean', description: '是否整页截图（注意：本站滚动在内层容器，fullPage 通常无效）。' },
    }),
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: textRenderer((args, value) => [
        `ui_screenshot: ${asRecord(value).ok ? 'ok' : 'failed'}`,
        `file: ${asRecord(value).data?.file ?? asRecord(value).screenshot ?? '-'}`,
      ]),
    },
    async execute(rawArgs) {
      const args = asRecord(rawArgs);
      const startedAt = Date.now();
      try {
        const data = await bridge.call('screenshot', args);
        return shell({ ok: true, data, startedAt, summary: `已截图 ${data.file}`, screenshot: data.file ?? null });
      } catch (err) {
        return shell({ ok: false, data: null, startedAt, summary: 'screenshot 失败', error: toErrorPayload(err) });
      }
    },
  });

  tools.push({
    name: 'ui_probe',
    isConcurrencySafe: () => false,
    description:
      'DOM 探针：按 CSS selector 取元素属性（text/disabled/title/aria-label/aria-disabled/可见性/坐标/颜色/透明度）并汇总悬停 tooltip，返回 allInView 供“现象是否在屏内”判定。用于“灰置/无说明/半截图”类取证，代替手写 JS。',
    parameters: compileParameters({
      selector: { type: 'string', required: true, description: 'CSS 选择器，如 .provider-detail-item.disabled。' },
      limit: { type: 'number', description: '最多取多少个元素（1–50，默认 20）。' },
      hoverTooltip: { type: 'boolean', description: '是否悬停采样 tooltip（默认 true，最多前 5 个元素）。' },
    }),
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: textRenderer((args, value) => {
        const ok = asRecord(value).ok;
        const d = asRecord(value).data ?? {};
        const items = Array.isArray(d.items) ? d.items : [];
        const lines = [
          `ui_probe: ${ok ? 'ok' : 'failed'}`,
          `count: ${d.count ?? 0}  allInView: ${d.allInView === true}`,
          ...items.map((it) =>
            `<${it.tag}> "${String(it.text ?? '').slice(0, 80)}" x${it.rect?.x},y${it.rect?.y} ${it.rect?.w}×${it.rect?.h}` +
            ` visible=${it.visible} disabled=${it.disabled} title="${it.title ?? ''}" aria="${it.ariaLabel ?? ''}"`,
          ),
          ...(Array.isArray(d.tooltips) && d.tooltips.length ? d.tooltips.map((t) => `tooltip: ${t}`) : []),
        ];
        return lines;
      }),
    },
    async execute(rawArgs) {
      const startedAt = Date.now();
      try {
        const args = normalizeProbeArgs(rawArgs);
        const data = await bridge.call('probe', args);
        return shell({ ok: true, data, startedAt, summary: `探针命中 ${data.count} 个元素，allInView=${data.allInView}`, screenshot: data.screenshot ?? null });
      } catch (err) {
        return shell({ ok: false, data: null, startedAt, summary: 'probe 失败', error: toErrorPayload(err) });
      }
    },
  });

  tools.push({
    name: 'ui_network',
    isConcurrencySafe: () => false,
    description:
      '网络取证：汇总本次 run 的请求数、4xx/5xx 与失败请求、最慢 5 条；save=true 时把完整列表写到 <runId>/network.json，可直接作为问题单证据附件。',
    parameters: compileParameters({
      save: { type: 'boolean', description: '是否把完整请求列表写成 network.json（默认 false，只返回摘要）。' },
    }),
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: textRenderer((args, value) => {
        const ok = asRecord(value).ok;
        const d = asRecord(value).data ?? {};
        const failures = Array.isArray(d.failures) ? d.failures : [];
        const slowest = Array.isArray(d.slowest) ? d.slowest : [];
        const lines = [
          `ui_network: ${ok ? 'ok' : 'failed'}`,
          `total: ${d.total ?? 0}  failures: ${d.failuresCount ?? 0}`,
          ...failures.slice(0, 10).map((f) => `FAIL ${f.status ?? f.failure ?? '-'} ${f.method} ${String(f.url).slice(0, 120)}`),
          ...slowest.map((x) => `SLOW ${x.durMs ?? '-'}ms ${x.status ?? '-'} ${String(x.url).slice(0, 100)}`),
          ...(d.savedPath ? [`saved: ${d.savedPath}`] : []),
        ];
        return lines;
      }),
    },
    async execute(rawArgs) {
      const args = asRecord(rawArgs);
      const startedAt = Date.now();
      try {
        const data = await bridge.call('net', args);
        return shell({ ok: true, data, startedAt, summary: `网络 ${data.total} 条，失败 ${data.failuresCount} 条${data.savedPath ? '，已落盘' : ''}` });
      } catch (err) {
        return shell({ ok: false, data: null, startedAt, summary: 'net 失败', error: toErrorPayload(err) });
      }
    },
  });

  tools.push({
    name: 'ui_tabs',
    isConcurrencySafe: () => false,
    description: '列出所有标签页（index/url/title）；传 index 则切换到该标签页。',
    parameters: compileParameters({
      index: { type: 'number', description: '要切换到的标签页下标；省略则只列出。' },
    }),
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: textRenderer((args, value) => {
        const d = asRecord(value).data;
        if (Array.isArray(d?.tabs)) {
          return ['标签页：', ...d.tabs.map((t) => `- [${t.index}]${t.index === d.activeIndex ? '*' : ' '} ${t.title || '(无标题)'} ${t.url}`)];
        }
        return [`ui_tabs: ${asRecord(value).ok ? 'ok' : 'failed'}`, `url: ${d?.url ?? '-'}`];
      }),
    },
    async execute(rawArgs) {
      const args = asRecord(rawArgs);
      const startedAt = Date.now();
      try {
        const data = await bridge.call('tabs', args);
        const summary = args.index === undefined ? `共 ${data.tabs?.length ?? 0} 个标签页` : `已切到 ${data.url}`;
        return shell({ ok: true, data, startedAt, summary });
      } catch (err) {
        return shell({ ok: false, data: null, startedAt, summary: 'tabs 失败', error: toErrorPayload(err) });
      }
    },
  });

  tools.push({
    name: 'ui_switch_tab',
    isConcurrencySafe: () => false,
    description: '切换到指定下标的标签页并用它作为后续操作的页面（等价 ui_tabs 传 index，单独成工具便于连续切换）。',
    parameters: compileParameters({
      index: { type: 'number', required: true, description: '目标标签页下标（0 起）。' },
    }),
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: textRenderer((args, value) => [
        `ui_switch_tab: ${asRecord(value).ok ? 'ok' : 'failed'}`,
        `url: ${asRecord(value).data?.url ?? '-'}`,
      ]),
    },
    async execute(rawArgs) {
      const args = asRecord(rawArgs);
      const startedAt = Date.now();
      if (!Number.isInteger(Number(args.index))) {
        return shell({ ok: false, data: null, startedAt, summary: '参数错误：index 必填整数', error: { class: 'E_INVALID_INPUT', message: 'index 必须是整数（本地拒绝）' } });
      }
      try {
        const data = await bridge.call('tabs', { index: Number(args.index) });
        return shell({ ok: true, data, startedAt, summary: `已切到 ${data.url}` });
      } catch (err) {
        return shell({ ok: false, data: null, startedAt, summary: 'switch_tab 失败', error: toErrorPayload(err) });
      }
    },
  });

  tools.push({
    name: 'ui_record',
    isConcurrencySafe: () => false,
    description:
      '录屏控制：start=true 必须在 ui_open 之前调用（开启记录后才启动浏览器）；stop=true 关闭浏览器并返回 videoFile（webm）。转 mp4 用 D:/tools/ffmpeg/bin/ffmpeg.exe。',
    parameters: compileParameters({
      start: { type: 'boolean', description: '开始录制（须在 open 前）。' },
      stop: { type: 'boolean', description: '停止录制并关闭浏览器，返回视频路径。' },
      outDir: { type: 'string', description: '视频输出目录，默认本次 run 的 video/。' },
    }),
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: textRenderer((args, value) => [
        `ui_record: ${asRecord(value).ok ? 'ok' : 'failed'}`,
        `detail: ${JSON.stringify(asRecord(value).data ?? null)}`,
      ]),
    },
    async execute(rawArgs) {
      const args = asRecord(rawArgs);
      const startedAt = Date.now();
      if (!args.start && !args.stop) {
        return shell({ ok: false, data: null, startedAt, summary: '参数错误：start 或 stop 必填', error: { class: 'E_INVALID_INPUT', message: 'start 与 stop 至少给其一' } });
      }
      try {
        const data = await bridge.call('record', args);
        return shell({ ok: true, data, startedAt, summary: args.stop ? `已停止录制 ${data.videoFile ?? '(未拿到路径)'}` : `录制中 → ${data.dir}` });
      } catch (err) {
        return shell({ ok: false, data: null, startedAt, summary: 'record 失败', error: toErrorPayload(err) });
      }
    },
  });

  tools.push({
    name: 'ui_login',
    isConcurrencySafe: () => false,
    description:
      '登录移动云 RAM 账号（凭据默认读 ~/.dsh/secrets/ecloud-ram-*.txt，也可传参覆盖）。返回 stage=captcha 时，用 read_image 看 captchaImage 算出算术答案，再调 ui_login_code(code) 完成登录。',
    parameters: compileParameters({
      main: { type: 'string', description: '主账号名（省略则读凭据文件）。' },
      ramUser: { type: 'string', description: 'RAM 用户名（省略则读凭据文件）。' },
      password: { type: 'string', description: 'RAM 用户密码（省略则读凭据文件）。' },
      loginUrl: { type: 'string', description: '登录页地址，默认 https://ecloud.10086.cn/op-login-static/login/ram。' },
      storageStatePath: { type: 'string', description: '登录成功后导出登录态 JSON（工作区相对路径）。' },
      headless: { type: 'boolean', description: '是否无头，默认 true。' },
    }),
    output: {
      schema: {
        type: 'object',
        properties: {
          stage: { type: 'string' },
          url: { type: 'string' },
          storageStatePath: { type: 'string' },
          captchaImage: { type: 'string' },
          reportPath: { type: 'string' },
        },
        additionalProperties: true,
      },
      render(args, value) {
        const v = asRecord(value);
        return [
          { type: 'text', text: v.stage === 'captcha' ? '登录需要验证码' : '登录成功' },
          value,
        ];
      },
    },
    async execute(rawArgs) {
      const args = asRecord(rawArgs);
      const startedAt = Date.now();
      const credFile = resolve(String(config.credFile ?? defaultCredFile()));
      const creds = { main: args.main, ramUser: args.ramUser, password: args.password };
      let missing = missingCreds(creds);
      if (missing.length > 0) {
        let text = '';
        try {
          text = readFileSync(credFile, 'utf8');
        } catch {
          text = '';
        }
        const fromFile = parseCredentials(text);
        for (const k of missing) creds[k] = fromFile[k] ?? creds[k];
        missing = missingCreds(creds);
      }
      if (missing.length > 0) {
        return shell({
          ok: false,
          data: null,
          startedAt,
          summary: '凭据缺失',
          error: {
            class: 'E_INVALID_INPUT',
            message: `缺少凭据字段：${missing.join(', ')}；可在参数里直接传，或补到 ${credFile}`,
          },
        });
      }
      const loginUrl = String(args.loginUrl || 'https://ecloud.10086.cn/op-login-static/login/ram').trim();
      const hosts = [
        ...(Array.isArray(settingsNow().loginHosts) ? settingsNow().loginHosts : DEFAULT_LOGIN_HOSTS),
        ...String(process.env.DSH_MIDSCENE_LOGIN_HOSTS || '').split(',').map((h) => h.trim()).filter(Boolean),
      ];
      const loginReason = loginUrlReason(loginUrl, hosts.length ? hosts : DEFAULT_LOGIN_HOSTS);
      if (loginReason) {
        return shell({ ok: false, data: null, startedAt, summary: '登录地址被拒绝', error: { class: 'E_BLOCKED_LOGIN', message: loginReason } });
      }
      try {
        const data = await bridge.call(
          'login',
          { ...creds, loginUrl, storageStatePath: args.storageStatePath, headless: args.headless, blockedUrlPatterns: blockedSourcesNow() },
          130000,
        );
        return shell({
          ok: true,
          data,
          startedAt,
          summary: data.stage === 'captcha' ? '需要验证码：看 captchaImage 后调 ui_login_code' : '登录成功',
          screenshot: data.captchaImage ?? data.screenshot ?? null,
          reportPath: data.reportPath ?? null,
        });
      } catch (err) {
        return shell({ ok: false, data: null, startedAt, summary: '登录失败', error: toErrorPayload(err) });
      }
    },
  });

  tools.push({
    name: 'ui_login_code',
    isConcurrencySafe: () => false,
    description: '提交登录验证码（算术题答案）。失败会返回 retry=true 与新验证码图。',
    parameters: compileParameters({
      code: { type: 'string', description: '验证码答案（如 "14"）。' },
      storageStatePath: { type: 'string', description: '登录成功后导出登录态 JSON（工作区相对路径）。' },
    }),
    output: {
      schema: {
        type: 'object',
        properties: {
          stage: { type: 'string' },
          retry: { type: 'boolean' },
          url: { type: 'string' },
          storageStatePath: { type: 'string' },
          captchaImage: { type: 'string' },
        },
        additionalProperties: true,
      },
      render(args, value) {
        return [{ type: 'text', text: asRecord(value).stage === 'captcha' ? '验证码失败，请重试' : '登录成功' }, value];
      },
    },
    async execute(rawArgs) {
      const args = asRecord(rawArgs);
      const startedAt = Date.now();
      try {
        const data = await bridge.call(
          'login_code',
          { code: args.code, storageStatePath: args.storageStatePath, blockedUrlPatterns: blockedNow() },
          130000,
        );
        return shell({
          ok: true,
          data,
          startedAt,
          summary: data.stage === 'captcha' ? '验证码未通过，已生成新验证码图' : '登录成功',
          screenshot: data.captchaImage ?? data.screenshot ?? null,
        });
      } catch (err) {
        return shell({ ok: false, data: null, startedAt, summary: '验证码提交失败', error: toErrorPayload(err) });
      }
    },
  });

  tools.push({
    name: 'ui_login_state',
    isConcurrencySafe: () => false,
    description: '把当前浏览器登录态导出为 storageState JSON（默认 _tmp/storage-state.json），供后续 ui_open({storageStatePath}) 免登录复用。',
    parameters: compileParameters({
      outPath: { type: 'string', description: '导出路径（工作区相对），默认 _tmp/storage-state.json。' },
    }),
    output: {
      schema: {
        type: 'object',
        properties: { file: { type: 'string' } },
        additionalProperties: true,
      },
      render(args, value) {
        return [{ type: 'text', text: '已导出登录态' }, value];
      },
    },
    async execute(rawArgs) {
      const args = asRecord(rawArgs);
      const startedAt = Date.now();
      try {
        const data = await bridge.call('login_state', { outPath: args.outPath }, 15000);
        return shell({ ok: true, data, startedAt, summary: '已导出登录态：' + String(data.file ?? '') });
      } catch (err) {
        return shell({ ok: false, data: null, startedAt, summary: '导出登录态失败', error: toErrorPayload(err) });
      }
    },
  });


  tools.push({
    name: 'ui_stats',
    isConcurrencySafe: () => true,
    description:
      '运行统计：聚合同一工作区最近 N 天（默认 7）的 actions.jsonl，返回调用数、ok/失败率、p50/p95 耗时、按工具分布，以及运行目录磁盘占用（run 数/体积/保留策略）；save:true 时写 _analysis/midscene/stats.json。',
    parameters: compileParameters({
      days: { type: 'number', description: '统计窗口（天，1–90，默认 7）。' },
      save: { type: 'boolean', description: '是否把结果写入 _analysis/midscene/stats.json（默认 false）。' },
    }),
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: textRenderer((args, value) => {
        const ok = asRecord(value).ok;
        const d = asRecord(value).data ?? {};
        const byTool = Array.isArray(d.byTool) ? d.byTool : [];
        return [
          `ui_stats: ${ok ? 'ok' : 'failed'}`,
          `window: ${d.days ?? '-'} d  runs: ${d.runs ?? 0}  calls: ${d.calls ?? 0}  fail: ${d.fail ?? 0} (${d.failRate == null ? '-' : (d.failRate * 100).toFixed(1) + '%'})`,
          `latency: p50 ${d.p50 ?? '-'}ms  p95 ${d.p95 ?? '-'}ms`,
          ...(d.disk
            ? [`disk: ${d.disk.runs} runs  ${d.disk.mb}MB  (retention: 最近 ${d.disk.maxRuns} 个 / ≤${d.disk.maxMB}MB)`]
            : []),
          ...byTool.map((t) => `tool ${t.tool}: ${t.calls} calls, fail ${t.fail}, avg ${t.avgMs ?? '-'}ms`),
          ...(d.savedPath ? [`saved: ${d.savedPath}`] : []),
        ];
      }),
    },
    async execute(rawArgs) {
      const startedAt = Date.now();
      try {
        const data = await bridge.call('stats', asRecord(rawArgs));
        data.disk = runsDisk(bridge.workspace, bridge.retention);
        return shell({ ok: true, data, startedAt, summary: `${data.calls ?? 0} 次调用，失败 ${data.fail ?? 0}` });
      } catch (err) {
        return shell({ ok: false, data: null, startedAt, summary: 'stats 失败', error: toErrorPayload(err) });
      }
    },
  });

  tools.push({
    name: 'ui_failures',
    isConcurrencySafe: () => true,
    description:
      '失败台账：读取 <workspace>/_analysis/midscene/failures.jsonl，按天窗口（默认 7）返回失败总数、按 errorClass / 工具分组与最近若干条明细。',
    parameters: compileParameters({
      days: { type: 'number', description: '窗口天数（1–90，默认 7）。' },
      limit: { type: 'number', description: '返回明细条数（默认 20）。' },
    }),
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: textRenderer((args, value) => {
        const ok = asRecord(value).ok;
        const d = asRecord(value).data ?? {};
        const classes = Array.isArray(d.byClass) ? d.byClass : [];
        const tools = Array.isArray(d.byTool) ? d.byTool : [];
        const recent = Array.isArray(d.recent) ? d.recent : [];
        return [
          `ui_failures: ${ok ? 'ok' : 'failed'}`,
          `window: ${d.days ?? '-'} d  total: ${d.total ?? 0}  file: ${d.path ?? '-'}`,
          ...(classes.length ? [`by class: ${classes.map((x) => `${x.name}=${x.count}`).join(', ')}`] : []),
          ...(tools.length ? [`by tool: ${tools.map((x) => `${x.name}=${x.count}`).join(', ')}`] : []),
          ...recent.map((r) => `recent: ${r.at ?? '-'} ${r.tool} ${r.errorClass} ${r.message}`),
        ];
      }),
    },
    async execute(rawArgs) {
      const startedAt = Date.now();
      try {
        const args = asRecord(rawArgs);
        const days = Math.min(Math.max(Number(args.days) || 7, 1), 90);
        const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 200);
        const rows = readFailures(bridge.workspace, { days, limit });
        const groups = groupFailures(rows);
        return shell({
          ok: true,
          runId: null,
          startedAt,
          summary: `${rows.length} 条失败记录`,
          data: {
            days,
            total: rows.length,
            path: ledgerPath(bridge.workspace),
            byClass: groups.byClass,
            byTool: groups.byTool,
            recent: rows.slice(0, 10).map((r) => ({ at: r.at, tool: r.tool, errorClass: r.errorClass, message: r.message })),
          },
        });
      } catch (err) {
        return shell({ ok: false, data: null, startedAt, summary: '台账读取失败', error: toErrorPayload(err) });
      }
    },
  });

  tools.push({
    name: 'ui_close',
    isConcurrencySafe: () => false,
    description: '关闭浏览器与 Midscene 会话，释放 Chrome 进程。跨工作区被门禁拦住时可直接用它解锁（0.4.2 起 close/status 不受工作区校验）。keepState 预留（当前实现总是关闭）。',
    parameters: compileParameters({
      keepState: { type: 'boolean', description: '预留参数，当前未生效。' },
    }),
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: textRenderer((args, value) => [`ui_close: ${asRecord(value).ok ? 'ok' : 'failed'}`, `runId: ${asRecord(value).runId ?? '-'}`]),
    },
    async execute(rawArgs) {
      const startedAt = Date.now();
      try {
        const data = await bridge.call('close', asRecord(rawArgs));
        return shell({ ok: true, runId: data.runId ?? null, data, startedAt, summary: '已关闭浏览器会话' });
      } catch (err) {
        return shell({ ok: false, data: null, startedAt, summary: 'close 失败', error: toErrorPayload(err) });
      }
    },
  });

  tools.push({
    name: 'ui_status',
    isConcurrencySafe: () => true,
    description: '查看 Midscene 会话状态：模型配置是否就绪、浏览器是否在跑、当前页地址、本次 runId 与证据目录。',
    parameters: compileParameters({}),
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: textRenderer((args, value) => {
        const d = asRecord(value).data;
        return [
          `ui_status: ${asRecord(value).ok ? 'ok' : 'failed'}`,
          `model: ${d?.model?.ready ? 'ready' : 'not configured'}${d?.model?.name ? ` (${d.model.name})` : ''}${d?.model?.missing?.length ? ` (missing: ${d.model.missing.join(',')})` : ''}`,
          `browser: ${d?.browser ?? '-'}`,
          `page: ${d?.pageUrl ?? '-'}`,
          `runId: ${asRecord(value).runId ?? d?.runId ?? '-'}`,
          `runDir: ${d?.runDir ?? '-'}`,
          ...(d?.runner ? [`runner: ${d.runner.path} (${d.runner.source}, ${d.runner.check?.ok ? 'ok' : d.runner.check?.message})`] : []),
          ...(d?.stats ? [`stats: ${d.stats.calls} calls, ok ${Math.round((d.stats.okRate ?? 0) * 100)}%, p95 ${d.stats.p95ms}ms, fail ${d.stats.fail}`] : []),
          ...(d?.runStats ? [`metrics: ${d.runStats.calls} calls, okRate ${d.runStats.failRate == null ? '-' : Math.round((1 - d.runStats.failRate) * 100) + '%'}, p50 ${d.runStats.p50 ?? '-'}ms, p95 ${d.runStats.p95 ?? '-'}ms`] : []),
          ...(Array.isArray(d?.recent) ? d.recent.map((r) => `recent: #${r.seq ?? '-'} ${r.tool} ${r.ok ? 'ok' : 'fail'}${r.latencyMs != null ? ` ${r.latencyMs}ms` : ''}${r.errorClass ? ` ${r.errorClass}` : ''}`) : []),
          ...(d?.lastVideo ? [`video: ${d.lastVideo}`] : []),
          ...(d?.activeRecording ? ['recording: on'] : []),
          ...(d?.recordOrphan ? [`warn: 上次录制未收尾（runId ${d.recordOrphan.runId ?? '-'}，始于 ${d.recordOrphan.startedAt ?? '-'}），视频可能已丢失`] : []),
        ];
      }),
    },
    async execute(rawArgs) {
      const startedAt = Date.now();
      const runner = runnerInfo();
      try {
        const data = await bridge.call('status', asRecord(rawArgs));
        return shell({ ok: true, runId: data.runId ?? null, data: { ...data, runner }, startedAt, summary: `浏览器${data.browser === 'running' ? '运行中' : '未启动'}` });
      } catch (err) {
        return shell({ ok: false, runId: null, data: { runner }, startedAt, summary: 'status 失败', error: toErrorPayload(err) });
      }
    },
  });

  const reportTool = {
    name: 'ui_report',
    isConcurrencySafe: () => true,
    description: '返回本次会话的 Midscene HTML 报告、截图列表、actions.jsonl 路径与 runDir，供取证归档。prune=true 时清理本次 run（删 HTML 报告、截图只留 keep 张）。',
    parameters: compileParameters({
      prune: { type: 'boolean', description: '清理本次 run：删 HTML 报告、只保留最近 keep 张截图。' },
      keep: { type: 'number', description: 'prune 时保留的截图数（1–200，默认 20）。' },
    }),
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: textRenderer((args, value) => {
        const d = asRecord(value).data;
        return [
          `ui_report: ${asRecord(value).ok ? 'ok' : 'failed'}`,
          `runId: ${asRecord(value).runId ?? d?.runId ?? '-'}`,
          `report: ${d?.reportPath ?? '(暂无，先执行一次带模型的动作)'}`,
          `runDir: ${d?.runDir ?? '-'}`,
          `actions: ${d?.actionsFile ?? '-'}`,
          `screenshots: ${Array.isArray(d?.screenshots) ? d.screenshots.length : 0}`,
          ...(d?.video ? [`video: ${d.video}`] : []),
          ...(d?.pruned ? [`pruned: ${Math.round(d.pruned.bytesBefore / 1024)}KB → ${Math.round(d.pruned.bytesAfter / 1024)}KB（截图保留 ${d.pruned.keptScreenshots} 张）`] : []),
          ...(Array.isArray(d?.failures) && d.failures.length
            ? d.failures.map((f) => `failure: #${f.seq ?? '-'} ${f.tool} ${f.errorClass ?? ''} ${f.message ?? ''}`.trim())
            : ['failures: 0']),
        ];
      }),
    },
    async execute(rawArgs) {
      const startedAt = Date.now();
      try {
        const data = await bridge.call('report', normalizeReportArgs(rawArgs));
        return shell({ ok: true, runId: data.runId ?? null, data, startedAt, summary: data.pruned ? '报告已返回并完成清理' : '报告路径已返回' });
      } catch (err) {
        return shell({ ok: false, data: null, startedAt, summary: 'report 失败', error: toErrorPayload(err) });
      }
    },
  };
  tools.push(reportTool);

  const pipelineTool = {
    name: 'ui_pipeline',
    isConcurrencySafe: () => false,
    description:
      '运行内置流水线脚本：triage（按问题描述分类诊断并给探查计划）、eval（跑 golden 场景评估）、evidence（按选择器截取证图并出探针 JSON）。复用当前会话的模型配置（内联或 env 文件），产物默认落 _analysis/midscene/pipelines/。',
    parameters: compileParameters({
      pipeline: { type: 'string', required: true, description: 'triage | eval | evidence' },
      url: { type: 'string', description: 'triage / evidence 的目标地址' },
      problem: { type: 'string', description: 'triage 的问题描述' },
      out: { type: 'string', description: '输出路径（文件或目录）；缺省自动落 _analysis/midscene/pipelines/' },
      scenario: { type: 'string', description: 'eval 的场景 JSON 路径（缺省用内置 golden）' },
      selector: { type: 'string', description: 'evidence 的元素选择器' },
      anchor: { type: 'string', description: 'evidence 的文本锚点' },
      note: { type: 'string', description: 'evidence 的图内结论' },
      fileBase: { type: 'string', description: 'evidence 的产物文件基名' },
      width: { type: 'number', description: 'evidence 视口宽（默认 1600）' },
      height: { type: 'number', description: 'evidence 视口高（默认 950）' },
      storageState: { type: 'string', description: 'evidence 的登录态 JSON 路径' },
      settleMs: { type: 'number', description: 'evidence 等待渲染毫秒（默认 1500）' },
      headed: { type: 'boolean', description: 'evidence 用有头浏览器' },
      dryRun: { type: 'boolean', description: '只返回将要执行的命令与产物路径，不调用模型/浏览器、不落盘（默认 false）' },
    }),
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: textRenderer((args, value) => {
        const d = asRecord(value).data;
        return [
          `ui_pipeline: ${asRecord(value).ok ? 'ok' : 'failed'} (${d?.pipeline ?? '-'})`,
          `output: ${d?.output ?? '-'}`,
          ...(d?.stdoutTail ? [`stdout: ${String(d.stdoutTail).slice(-800)}`] : []),
        ];
      }),
    },
    async execute(rawArgs) {
      const startedAt = Date.now();
      const args = asRecord(rawArgs);
      const pipeline = String(args.pipeline || '').trim();
      if (!['triage', 'eval', 'evidence'].includes(pipeline)) {
        return shell({ ok: false, data: null, startedAt, summary: '参数错误：pipeline 必填', error: { class: 'E_INVALID_INPUT', message: 'pipeline 取值 triage | eval | evidence' } });
      }
      if (pipeline !== 'eval' && !String(args.url || '').trim()) {
        return shell({ ok: false, data: null, startedAt, summary: '参数错误：url 必填', error: { class: 'E_INVALID_INPUT', message: `${pipeline} 需要 url` } });
      }
      if (pipeline === 'evidence' && !String(args.selector || '').trim()) {
        return shell({ ok: false, data: null, startedAt, summary: '参数错误：evidence 需要 selector', error: { class: 'E_INVALID_INPUT', message: 'evidence 需要 selector（要截取/探针的元素，如 h1、.el-card）；anchor 只用于滚动定位' } });
      }
      const urlReason = pipeline === 'eval' ? null : blockedUrlReason(String(args.url || '').trim(), blockedNow(), { allowPrivate: allowPrivateNow() });
      if (urlReason) {
        return shell({ ok: false, data: null, startedAt, summary: '地址被只读红线拦截', error: { class: 'E_BLOCKED_URL', message: urlReason } });
      }
      if (pipeline === 'triage' && !String(args.problem || '').trim()) {
        return shell({ ok: false, data: null, startedAt, summary: '参数错误：problem 必填', error: { class: 'E_INVALID_INPUT', message: 'triage 需要 problem' } });
      }
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const defaultOut = pipeline === 'evidence'
        ? join(bridge.workspace, '_analysis', 'midscene', 'pipelines', `evidence-${stamp}`)
        : join(bridge.workspace, '_analysis', 'midscene', 'pipelines', `${pipeline}-${stamp}.json`);
      const out = String(args.out || defaultOut).trim();
      const rootDir = bridge.workspace;
      if (!withinRoot(rootDir, out)) {
        return shell({ ok: false, data: null, startedAt, summary: 'out 不在工作区内', error: { class: 'E_INVALID_INPUT', message: `out 只能位于工作区内：${out}` } });
      }
      const argv = [join(PLUGIN_ROOT, 'pipelines', `${pipeline}.mjs`)];
      const push = (flag, value) => { if (value !== undefined && value !== null && String(value).trim() !== '') argv.push(flag, String(value)); };
      if (pipeline === 'eval') {
        push('--scenario', args.scenario);
        push('--out', out);
        if (args.headed === true) argv.push('--headed', 'true');
      } else if (pipeline === 'triage') {
        push('--url', args.url);
        push('--problem', args.problem);
        push('--out', out);
      } else {
        push('--url', args.url);
        push('--out', out);
        push('--selector', args.selector);
        push('--anchor', args.anchor);
        push('--note', args.note);
        push('--name', args.fileBase);
        push('--width', args.width);
        push('--height', args.height);
        push('--storageState', args.storageState);
        push('--settleMs', args.settleMs);
      if (args.headed === true) argv.push('--headed', 'true');
      }
      if (args.dryRun === true) {
        return shell({
          ok: true,
          data: {
            pipeline,
            output: out,
            dryRun: true,
            command: [process.execPath, ...argv].join(' '),
            note: pipeline === 'triage' ? 'triage 会调用一次 LLM（分类 + 计划），dryRun 未调用' : 'dryRun 未启动浏览器/未调用模型',
          },
          startedAt,
          summary: `dryRun：${pipeline} 未执行（产物将写入 ${out}）`,
        });
      }
      const timeoutMs = pipeline === 'evidence' ? 150000 : 240000;
      const result = await new Promise((resolvePromise) => {
        let child;
        try {
          child = spawn(process.execPath, argv, {
            cwd: bridge.workspace,
            env: bridge.childEnv(),
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
          });
        } catch (err) {
          resolvePromise({ code: null, stdout: '', stderr: String(err?.message || err) });
          return;
        }
        let stdout = '';
        let stderr = '';
        const kill = () => {
          try { spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore' }).on('error', () => {}); } catch {}
          try { child.kill(); } catch {}
        };
        const timer = setTimeout(kill, timeoutMs);
        child.stdout.on('data', (c) => { stdout = (stdout + String(c)).slice(-8000); });
        child.stderr.on('data', (c) => { stderr = (stderr + String(c)).slice(-4000); });
        child.on('error', (err) => { clearTimeout(timer); resolvePromise({ code: null, stdout, stderr: String(err?.message || err) }); });
        child.on('close', (code) => { clearTimeout(timer); resolvePromise({ code: code ?? null, stdout: stdout.trim(), stderr: stderr.trim() }); });
      });
      let parsed = null;
      try {
        if (existsSync(out) && statSync(out).isFile()) parsed = JSON.parse(readFileSync(out, 'utf8'));
      } catch {
        parsed = null;
      }
      const ok = result.code === 0;
      return shell({
        ok,
        data: { pipeline, output: out, result: parsed, stdoutTail: result.stdout.slice(-3000), stderrTail: result.stderr.slice(-2000) },
        startedAt,
        summary: ok ? `${pipeline} 完成：${out}` : `${pipeline} 退出码 ${result.code}`,
        error: ok ? null : { class: 'E_PIPELINE_FAILED', message: (result.stderr.trim().split('\n').pop() || result.stdout.trim().slice(-300) || `退出码 ${result.code}`).slice(0, 300) },
      });
    },
  };
  tools.push(pipelineTool);

  return withFailureLedger(() => bridge.workspace, tools);
}


function runPs(command, timeoutMs, cwd) {
  const argv = tokenize(command);
  return new Promise((resolvePromise) => {
    let child;
    try {
      child = spawn(argv[0], argv.slice(1), { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], shell: false });
    } catch (err) {
      resolvePromise({ code: null, stdout: '', stderr: String(err?.message || err) });
      return;
    }
    let stdout = '';
    let stderr = '';
    let timer;
    const killTree = () => {
      try {
        const tk = spawn('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore' });
        tk.on('error', () => {});
      } catch {}
      try { child.kill(); } catch {}
    };
    timer = setTimeout(killTree, timeoutMs);
    child.stdout.on('data', (c) => { stdout = (stdout + String(c)).slice(-8000); });
    child.stderr.on('data', (c) => { stderr = (stderr + String(c)).slice(-4000); });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolvePromise({ code: null, stdout, stderr: String(err?.message || err) });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolvePromise({ code: code ?? null, stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });
}

function buildExecTools(config, workspace) {
  const allowHosts = Array.isArray(config.allowedHttpHosts) && config.allowedHttpHosts.length > 0
    ? config.allowedHttpHosts
    : DEFAULT_HTTP_HOSTS;
  const tools = [];

  tools.push({
    name: 'exec_ps',
    isConcurrencySafe: () => false,
    description:
      '在 workspace 下执行只读命令（白名单：python scripts/*.py、node scripts/*、git 只读子命令、rg、where、pytest）。禁止管道下载、递归删除、关机等。',
    parameters: compileParameters({
      command: { type: 'string', required: true, description: '要执行的命令（单条，白名单校验）。' },
      timeoutMs: { type: 'number', description: '超时，默认 120000。' },
    }),
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: textRenderer((args, value) => {
        const d = asRecord(value).data;
        const lines = [`exec_ps: ${asRecord(value).ok ? 'ok' : 'failed'} (exit ${d?.code ?? '-'})`];
        if (d?.stdout) lines.push('--- stdout ---', d.stdout.slice(-4000));
        if (d?.stderr) lines.push('--- stderr ---', d.stderr.slice(-2000));
        const e = asRecord(value).error;
        if (!asRecord(value).ok && e.class) lines.push(`error: ${e.class}: ${e.message ?? ''}`);
        return lines;
      }),
    },
    async execute(rawArgs) {
      const args = asRecord(rawArgs);
      const startedAt = Date.now();
      const command = typeof args.command === 'string' ? args.command.trim() : '';
      const verdict = checkCommand(command);
      if (verdict) {
        const summary =
          verdict.class === 'E_INVALID_INPUT' ? '参数错误：command 必填'
          : verdict.class === 'E_BLOCKED_COMMAND' ? '命令被安全闸拦截'
          : '命令不在白名单';
        return shell({ ok: false, data: null, startedAt, summary, error: verdict });
      }
      const timeoutMs = Math.min(Math.max(Number(args.timeoutMs) || EXEC_CALL_TIMEOUT_MS, 5000), 180000);
      let data;
      try {
        data = await runPs(command, timeoutMs, workspace);
      } catch (err) {
        return shell({ ok: false, data: null, startedAt, summary: 'exec_ps 异常', error: toErrorPayload(err) });
      }
      const ok = data.code === 0;
      return shell({
        ok,
        data,
        startedAt,
        summary: ok ? `命令完成：${command.slice(0, 80)}` : `命令退出码 ${data.code}`,
        error: ok ? null : { class: 'E_COMMAND_FAILED', message: String(data.stderr || '').slice(0, 300) || `退出码 ${data.code}` },
      });
    },
  });

  tools.push({
    name: 'exec_http',
    isConcurrencySafe: () => true,
    description:
      '只读 HTTP 请求（GET/HEAD），用于核对接口返回。域名白名单：ecloud.10086.cn、moma.cmecloud.cn（可在配置里扩展）。禁止 POST/PUT/DELETE。',
    parameters: compileParameters({
      method: { type: 'string', description: 'GET 或 HEAD，默认 GET。' },
      url: { type: 'string', required: true, description: '完整 URL。' },
      headers: { type: 'object', description: '附加请求头对象。', properties: {} },
      timeoutMs: { type: 'number', description: '超时，默认 30000。' },
    }),
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: textRenderer((args, value) => {
        const d = asRecord(value).data;
        const lines = [`exec_http: ${asRecord(value).ok ? 'ok' : 'failed'} ${d?.status ?? ''} ${d?.url ?? ''}`];
        const err = asRecord(value).error;
        if (err) lines.push(`error: ${err.class ?? ''} ${err.message ?? ''}`);
        if (d?.bodyPreview) lines.push(d.bodyPreview.slice(0, 1200));
        return lines;
      }),
    },
    async execute(rawArgs) {
      const args = asRecord(rawArgs);
      const startedAt = Date.now();
      const method = ['GET', 'HEAD'].includes(String(args.method || 'GET').toUpperCase()) ? String(args.method || 'GET').toUpperCase() : 'GET';
      const url = typeof args.url === 'string' ? args.url : '';
      if (!['GET', 'HEAD'].includes(method)) {
        return shell({ ok: false, data: null, startedAt, summary: '方法不在白名单', error: { class: 'E_NOT_ALLOWED', message: '只允许 GET/HEAD' } });
      }
      let parsed;
      try {
        parsed = new URL(url);
      } catch {
        return shell({ ok: false, data: null, startedAt, summary: 'URL 非法', error: { class: 'E_INVALID_INPUT', message: 'URL 非法：' + url.slice(0, 120) } });
      }
      if (!urlAllowed(parsed.host, allowHosts)) {
        return shell({ ok: false, data: null, startedAt, summary: '域名不在白名单', error: { class: 'E_NOT_ALLOWED', message: `域名 ${parsed.host} 不在白名单` } });
      }
      const timeoutMs = Math.min(Math.max(Number(args.timeoutMs) || 30000, 5000), 60000);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        let current = url;
        let usedMethod = method;
        let hops = 0;
        let resp;
        while (true) {
          resp = await fetch(current, {
            method,
            headers: { ...pickHeaders(args.headers), 'user-agent': 'dsh-midscene/0.1' },
            signal: controller.signal,
            redirect: 'manual',
          });
          const location = resp.headers.get('location');
          if (resp.status >= 300 && resp.status < 400 && location) {
            if (hops >= 5) throw Object.assign(new Error('重定向超过 5 跳'), { __class: 'E_REDIRECT_BLOCKED' });
            const next = new URL(location, current);
            if (!urlAllowed(next.host, allowHosts)) {
              throw Object.assign(new Error(`重定向目标 ${next.host} 不在白名单`), { __class: 'E_REDIRECT_BLOCKED' });
            }
            try { await resp.body?.cancel(); } catch {}
            current = next.href;
            hops += 1;
            if (resp.status === 303) usedMethod = 'GET';
            continue;
          }
          break;
        }
        const finalHost = new URL(resp.url || current).host;
        if (!urlAllowed(finalHost, allowHosts)) {
          throw Object.assign(new Error(`最终地址 ${finalHost} 不在白名单`), { __class: 'E_REDIRECT_BLOCKED' });
        }
        const text = method === 'HEAD' ? '' : (await resp.text()).slice(0, 8000);
        const data = { status: resp.status, url: resp.url || url, requestMethod: usedMethod, headers: Object.fromEntries(resp.headers.entries()), bodyPreview: text };
        return shell({ ok: resp.status < 400, data, startedAt, summary: `HTTP ${resp.status} ${url.slice(0, 100)}` });
      } catch (err) {
        return shell({ ok: false, data: null, startedAt, summary: '请求失败', error: toErrorPayload(err) });
      } finally {
        clearTimeout(timer);
      }
    },
  });

  return withFailureLedger(() => workspace, tools);
}

/** 本机/私网地址判定（SSRF 面：默认拒绝，allowPrivateHosts=true 才放行）。 */
export function isPrivateHost(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (h.startsWith('::ffff:')) return isPrivateHost(h.slice(7));
  if (!h) return false;
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (h === '::1' || h === '0.0.0.0') return true;
  return (
    /^127\./.test(h) ||
    /^10\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    /^169\.254\./.test(h)
  );
}

/** 校验 ui_login 的登录页地址：账号密码只会被填进白名单 host，防止被诱导到任意站点。 */
export const DEFAULT_LOGIN_HOSTS = ['ecloud.10086.cn'];

export function loginUrlReason(url, hosts = DEFAULT_LOGIN_HOSTS) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return `E_BLOCKED_LOGIN: 仅允许 http(s) 登录页（${url}）`;
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return `E_BLOCKED_LOGIN: 无法解析登录页地址（${url}）`;
  }
  const allow = (Array.isArray(hosts) ? hosts : []).map((h) => String(h).toLowerCase()).filter(Boolean);
  if (!allow.includes(host)) {
    return `E_BLOCKED_LOGIN: 不允许把登录凭据填进「${host}」；允许列表：${allow.join(', ') || '(空)'}（设置页「登录 host」或 DSH_MIDSCENE_LOGIN_HOSTS 可调整）`;
  }
  return null;
}

/** 校验待打开/登录 URL：仅 http(s)、不得命中只读红线、默认拒绝本机/私网；返回拒绝原因或 null。 */
export function blockedUrlReason(url, patterns, opts = {}) {
  if (typeof url !== 'string' || url.trim() === '') return null;
  if (!/^https?:\/\//i.test(url)) return `E_BLOCKED_URL: 仅允许 http(s) 地址（${url}）`;
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {
    return `E_BLOCKED_URL: 无法解析地址（${url}）`;
  }
  if (opts.allowPrivate !== true && isPrivateHost(host)) {
    return `E_BLOCKED_URL: ${host} 是本机/私网地址；如确需访问，请把设置项 allowPrivateHosts 设为 true。`;
  }
  // R10：与动作后复检共用同一套归一化（大小写 + 百分号编码），避免 /PAY、/%70ay 绕过开屏拦截。
  const hit = postBlockedReason(url, patterns);
  if (hit) return `E_BLOCKED_URL: ${url} 命中只读红线（${hit}）`;
  return null;
}

/** 把配置里的字符串数组（或逗号分隔字符串）规范成去空的字符串列表。 */
export function toStringList(values) {
  if (Array.isArray(values)) return values.map((v) => String(v).trim()).filter(Boolean);
  if (typeof values === 'string' && values.trim()) return values.split(',').map((v) => v.trim()).filter(Boolean);
  return [];
}

/** 把配置项（数组或字符串源码）规范成 RegExp 列表。 */
export function patternList(values, fallback = DEFAULT_BLOCKED) {
  const source = Array.isArray(values) && values.length > 0 ? values : fallback;
  const out = [];
  for (const p of source) {
    if (p instanceof RegExp) { out.push(p); continue; }
    try {
      out.push(new RegExp(String(p)));
    } catch (err) {
      // 设置页手填正则可能写坏：跳过坏项而不是让 guard/工具整体抛错（P1-11）。
      process.stderr.write(`[dsh-midscene] 忽略非法 blockedUrlPatterns 项 ${JSON.stringify(String(p))}: ${err?.message || err}\n`);
    }
  }
  return out.length > 0 ? out : (source === fallback ? [] : patternList(fallback, []));
}

/** ui_probe 参数归一：selector 去空白、limit 1–50、hoverTooltip 默认 true。 */
function normalizeProbeArgs(raw) {
  const args = asRecord(raw);
  const selector = typeof args.selector === 'string' ? args.selector.trim() : '';
  if (!selector) {
    const e = new Error('probe 需要 selector');
    e.__class = 'E_INVALID_INPUT';
    throw e;
  }
  return {
    selector,
    limit: Math.min(Math.max(Number(args.limit) || 20, 1), 50),
    hoverTooltip: args.hoverTooltip !== false,
  };
}

/** ui_report 参数归一：prune 布尔、keep 1–200 默认 20。 */
function normalizeReportArgs(raw) {
  const args = asRecord(raw);
  return { ...args, prune: args.prune === true, keep: Math.min(Math.max(Number(args.keep) || 20, 1), 200) };
}


/** `ui_close` / `ui_status` 不受工作区门禁约束：跨工作区切换时它们是唯一的解锁手段。 */
export function isControlTool(name) {
  return name === 'ui_close' || name === 'ui_status';
}

/** 目标路径是否落在 root 目录内（含 root 自身与子目录）。 */
export function withinRoot(root, target) {
  if (typeof target !== 'string' || target.trim() === '') return false;
  if (typeof root !== 'string' || root.trim() === '') return false;
  const rootDir = resolve(root);
  const trimmed = target.trim();
  // 相对路径按工作区解析（此前按宿主 process.cwd 解析，导致工作区内的相对 outPath 被误拒）
  const absolute = isAbsolute(trimmed) ? resolve(trimmed) : resolve(rootDir, trimmed);
  const rel = relative(rootDir, absolute);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

export function apply(ctx, config = {}) {
  // runner 相对路径的解析根：初始化时为配置 workspace，会话确定后随 bridge.workspace 更新，
  // 保证 preflight 与真正 spawn 用的是同一个根（见评审 P1-3）。
  let runnerRoot = null;
  const settingsNow = () => ({
    runnerPath: resolveRunnerPath(configValue(config.runnerPath), runnerRoot ?? workspace, DEFAULT_RUNNER_PATH),
    envFile: resolve(configValue(config.envFile) || DEFAULT_ENV_FILE),
    blocked: patternList(configValue(config.blockedUrlPatterns)),
    allowPrivate: configValue(config.allowPrivateHosts) === true,
    uploadHosts: toStringList(configValue(config.uploadHosts)),
    retention: (() => {
      const raw = configValue(config.runRetention) ?? {};
      return {
        maxRuns: Number.isFinite(Number(raw.maxRuns)) ? Math.max(1, Math.trunc(Number(raw.maxRuns))) : 50,
        maxMB: Number.isFinite(Number(raw.maxMB)) ? Math.max(0, Math.trunc(Number(raw.maxMB))) : 500,
      };
    })(),
    model: {
      mode: String(configValue(config.modelMode) || 'dsh').trim() || 'dsh',
      dshProvider: String(configValue(config.dshProvider) || '').trim(),
      dshModel: String(configValue(config.dshModel) || '').trim(),
      customBaseUrl: String(configValue(config.customBaseUrl) || '').trim(),
      customModel: String(configValue(config.customModel) || '').trim(),
      customFamily: String(configValue(config.customFamily) || '').trim(),
      customApiKey: String(configValue(config.customApiKey) || '').trim(),
    },
  });
  /** 解析当前设置对应的模型环境（复用 DSH / 自定义 / env 文件）。 */
  const modelEnvNow = async () => {
    const settings = settingsNow();
    const mode = settings.model.mode === 'custom' ? 'custom' : settings.model.mode === 'envFile' ? 'envFile' : 'dsh';
    if (mode === 'envFile') return { source: 'env-file', envFile: settings.envFile };
    if (mode === 'custom') {
      return modelEnvFrom({ mode, custom: settings.model });
    }
    // 复用 DSH 模型：解析不到（未选、密钥缺失、协议不支持）时回退 env 文件，保证工具不中断。
    try {
      return await dshModelEnv(settings);
    } catch (err) {
      const fallback = settings.envFile || config.envFile;
      return {
        source: 'env-file',
        envFile: fallback,
        warning: `未能复用 DSH 模型（${err?.message || err}），本次改用 env 文件：${fallback}`,
      };
    }
  };

  const dshModelEnv = async (settings) => {
    const providers = await loadProviders(ctx);
    let selection = { provider: settings.model.dshProvider, model: settings.model.dshModel };
    if (!selection.provider || !selection.model) {
      const fallback = ctx.get?.('agentDefaultModel')?.currentSelection?.();
      if (fallback?.provider && fallback?.model) {
        selection = { provider: selection.provider || fallback.provider, model: selection.model || fallback.model };
      }
    }
    const keys = {};
    for (const [name, provider] of Object.entries(providers || {})) {
      const ref = provider?.apiKeyEnv?.value || provider?.apiKeyEnv;
      if (!ref) continue;
      try {
        const resolved = await ctx.get?.('credentials')?.resolve?.(ref);
        keys[name] = resolved?.value || '';
      } catch {
        keys[name] = '';
      }
    }
    return modelEnvFrom({ mode: 'dsh', providers, selection, keys });
  };
  const workspace = resolve(configValue(config.workspace) || process.cwd());
  const { runnerPath, envFile } = settingsNow();
  const startupCheck = checkRunnerFile(runnerPath);
  if (!startupCheck.ok) {
    ctx.logger?.warn?.(`[dsh-midscene] ${startupCheck.message}；调用 UI 工具时会再次校验。`);
  } else if (!existsSync(RUNNER_DEPS_DIR)) {
    ctx.logger?.warn?.(`[dsh-midscene] runner 依赖未安装，请先运行：${SETUP_HINT}`);
  }
  /** 每次调用前重算：覆盖「插件加载后改坏 runnerPath」的盲区。 */
  const runnerProblem = () => {
    const problem = checkRunnerFile(settingsNow().runnerPath);
    if (!problem.ok) return problem;
    if (!existsSync(RUNNER_DEPS_DIR)) {
      return { ok: false, code: 'E_RUNNER_DEPS_MISSING', message: `runner 依赖未安装：请先运行 ${SETUP_HINT}` };
    }
    return { ok: true, code: null, message: '' };
  };
  /** 设置页/ui_status 用的 runner 诊断快照。 */
  const runnerInfo = () => {
    const current = settingsNow().runnerPath;
    const configured = String(configValue(config.runnerPath) ?? '').trim() !== '';
    const check = checkRunnerFile(current);
    // 默认入口缺失 = 插件安装不完整，和“用户填错路径”是两类问题，提示要说清。
    if (!check.ok && !configured) {
      return {
        path: current,
        source: 'default',
        check: { ...check, message: `${check.message}（插件安装不完整：缺少自带的 runner/bridge.mjs，请重装插件）` },
      };
    }
    return { path: current, source: configured ? 'config' : 'default', check };
  };
  const bridge = new RunnerBridge({
    runnerPath,
    workspace,
    envFile,
    modelEnv: { source: 'env-file', envFile },
    retention: settingsNow().retention,
  });
  runnerRoot = bridge.workspace;
  const disabled = process.env.DSH_MIDSCENE_DISABLE === '1';
  if (disabled) {
    ctx.logger?.warn?.('[dsh-midscene] DSH_MIDSCENE_DISABLE=1，本次不注册任何 ui_* 工具（exec_ps/exec_http 保留）。');
  }
  // 会话工作区解析顺序对齐官方 fs/subprocess 工具：
  // 1) workingDirectory.ensure(agent)（Host 会把未设置 cwd 的会话落到其工作区）；
  // 2) session.cwd / header.cwd（Host 投影的字段）；
  // 3) null —— 调用方必须拒绝，避免证据静默落进宿主 profile 目录。
  const workspaceOf = async (exec) => {
    const session = exec?.agent?.session;
    const fromSession = sessionWorkspace(session);
    if (fromSession) return fromSession;
    const wd = ctx.get?.('workingDirectory');
    if (wd && typeof wd.ensure === 'function') {
      try {
        const ensured = await wd.ensure(exec?.agent);
        if (typeof ensured === 'string' && isAbsolute(ensured)) return ensured;
      } catch {
        // fall through to the projected session fields
      }
    }
    if (session && typeof wd?.get === 'function') {
      try {
        const got = await wd.get(session);
        if (typeof got === 'string' && isAbsolute(got)) return got;
      } catch {
        // session projections may be unavailable
      }
    }
    return null;
  };
  const uiTools = buildUiTools(bridge, config, runnerInfo);
  const activeUiTools = disabled ? [] : uiTools;
  const CONTROL_TOOLS = new Set(['ui_close', 'ui_status']);
  // R12：所有会写盘的路径参数都只允许落在当前工作区内。
  const PATH_ARGS = {
    ui_upload: 'files',
    ui_screenshot: 'outPath',
    ui_record: 'outDir',
    ui_login: 'storageStatePath',
    ui_login_code: 'storageStatePath',
    ui_login_state: 'outPath',
  };
  for (const tool of activeUiTools) {
    const run = tool.execute;
    tool.execute = async (args, exec) => {
      // 控制类工具（ui_status / ui_close）必须在 runner 不可用时仍能工作：
      // 它们自己的 try/catch 会把“入口不可用”转成 ok:false + runner 诊断。
      const control = CONTROL_TOOLS.has(tool.name);
      if (!control) {
        const preflight = runnerProblem();
        if (!preflight.ok) {
          throw Object.assign(new Error(preflight.message), {
            __class: preflight.code,
            dshClass: preflight.code,
          });
        }
      }
      const ws = await workspaceOf(exec);
      if (!control && !ws) {
        throw Object.assign(
          new Error(
            '无法确定当前会话的工作区（session.cwd / header.cwd / workingDirectory.ensure 均不可用）；' +
              '为避免证据落进宿主 profile 目录，已拒绝执行。请切换到带工作区的会话后重试。',
          ),
          { __class: 'E_WORKSPACE_UNKNOWN' },
        );
      }
      const settings = settingsNow();
      let modelEnv = null;
      if (ws) { bridge.useWorkspace(ws); runnerRoot = bridge.workspace; }
      if (tool.name === "ui_status" && !ws && !bridge.hasChild()) {
        return shell({
          ok: true,
          runId: null,
          startedAt: Date.now(),
          summary: "runner 未启动（无法确定工作区）",
          data: {
            browser: "stopped",
            pageUrl: null,
            runId: null,
            runDir: null,
            workspace: null,
            note: "无法确定会话工作区，未启动 runner；请在有工作区的会话里调用。",
          },
        });
      }
      if (!control) {
        try {
          modelEnv = await modelEnvNow();
        } catch (err) {
          throw Object.assign(new Error(err?.message || '模型配置不可用'), { __class: err?.code || 'E_MODEL_NOT_CONFIGURED' });
        }
        if (process.env.DSH_MIDSCENE_DEBUG === '1') {
          try {
            appendFileSync(
              join(workspace, '_tmp', 'midscene-model-resolve.log'),
              `${new Date().toISOString()}\t${JSON.stringify({ source: modelEnv.source, model: modelEnv.model || null, warning: modelEnv.warning || null })}\n`,
            );
          } catch {
            // 诊断日志失败不影响调用
          }
        }
      bridge.useSettings({ runnerPath: settings.runnerPath, modelEnv });
      bridge.setUploadHosts(settings.uploadHosts);
      bridge.setRetention(settings.retention);
        if (tool.name === 'ui_open' || tool.name === 'ui_login') {
          const a = args || {};
          const target =
            typeof a.url === 'string' && a.url ? a.url : typeof a.loginUrl === 'string' && a.loginUrl ? a.loginUrl : null;
          const reason = blockedUrlReason(target, settings.blocked, { allowPrivate: settings.allowPrivate });
          if (reason) throw Object.assign(new Error(reason), { __class: 'E_BLOCKED_URL' });
        }
        // P1：上传文件与证据落盘只允许写进当前工作区
        const field = PATH_ARGS[tool.name];
        if (field) {
          const value = args?.[field];
          const list = Array.isArray(value) ? value : typeof value === 'string' && value.trim() ? [value] : [];
          const rootDir = ws || bridge.workspace;
          for (const item of list) {
            if (!withinRoot(rootDir, item)) {
              throw Object.assign(new Error(`${tool.name} 的 ${field} 只能位于当前工作区内：${item}`), {
                __class: 'E_INVALID_INPUT',
              });
            }
          }
        }
      }
      const result = await run.call(tool, args, exec);
      if (tool.name === 'ui_status' && result && result.data && typeof result.data === 'object') {
        const sessionWorkspace = ws || null;
        result.data = {
          ...result.data,
          sessionWorkspace,
          workspace: bridge.workspace,
          mismatch: !!bridge.child && !!sessionWorkspace && resolve(sessionWorkspace) !== resolve(bridge.workspace),
        };
      }
      if (tool.name === 'ui_close' && ws) {
        // close 结束会话后 runner 不再持有页面状态，先停进程再重绑工作区，
        // 否则下一次调用会因“runner 与当前会话工作区不一致”被拒。
        bridge.stop();
        bridge.useWorkspace(ws);
      }
      if (control) return result;
      // P1：动作执行后再复核一次地址，防止 act/tap/input 绕过开屏红线
      const url = result?.data?.url;
      if (url && (tool.name === 'ui_act' || tool.name === 'ui_tap' || tool.name === 'ui_input')) {
      const reason = blockedUrlReason(url, settings.blocked, { allowPrivate: settings.allowPrivate });
        if (reason) {
          return {
            ...result,
            ok: false,
            error: { class: 'E_BLOCKED_URL_AFTER_ACTION', message: `动作已执行，但页面进入了受限地址：${reason}` },
            summary: `动作已执行，但页面进入了受限地址，请人工确认：${url}`,
          };
        }
      }
      // 告诉调用方这次用的哪个模型来源（便于自助排查，不泄露密钥）。
      if (result && typeof result === 'object' && result.data && typeof result.data === 'object') {
        result.data = {
          ...result.data,
          model: modelEnv?.model || { source: modelEnv?.source || 'unknown' },
        };
      }
      // 复用 DSH 模型失败时的回退说明：附在结果里让调用方知道这次走的是 env 文件。
      if (modelEnv?.warning && result && typeof result === 'object') {
        const base = typeof result.summary === 'string' && result.summary ? `${result.summary}；` : '';
        return { ...result, note: modelEnv.warning, summary: `${base}${modelEnv.warning}` };
      }
      return result;
    };
  }

  const execTools = buildExecTools({ ...config, blockedUrlPatterns: settingsNow().blocked }, workspace);
  const all = [...activeUiTools, ...execTools];
  if (config.enableExecDb) {
    ctx.logger?.info?.('[dsh-midscene] enableExecDb 已开启，但 exec_db 尚未实现，跳过注册');
  }
  const disposers = [];
  for (const definition of all) {
    disposers.push(ctx.tools.register({
      ...definition,
      output: definition.output ?? { schema: { type: 'object', additionalProperties: true } },
    }));
  }
  if (typeof ctx.tools.guard === 'function') {
    const guardDisposer = ctx.tools.guard((exec) => {
      const name = exec?.definition?.name;
      if (name !== 'ui_open' && name !== 'ui_login') return undefined;
      const a = exec.arguments || {};
      const url =
        typeof a.url === 'string' && a.url ? a.url : typeof a.loginUrl === 'string' && a.loginUrl ? a.loginUrl : null;
      const current = settingsNow();
      const reason = blockedUrlReason(url, current.blocked, { allowPrivate: current.allowPrivate });
      if (reason) {
        // guard 拒绝发生在 execute 之前，台账在这里补一笔，保证被拦的尝试也有记录。
        try {
          // guard 是同步回调，不能 await workspaceOf；用 session header / 已知 workspace 兜底。
          let ws = bridge.workspace;
          try {
            const got = exec?.agent?.session?.header?.cwd;
            if (typeof got === 'string' && got) ws = got;
          } catch {
            // header 不可用时退到 bridge.workspace
          }
          appendFailure(ws, failureRecord({ tool: name, error: { class: 'E_BLOCKED_URL', message: reason } }));
        } catch {
          // 记录失败不影响拒绝
        }
        return reason;
      }
      return undefined;
    });
    if (typeof guardDisposer === 'function') disposers.push(guardDisposer);
  }


  const teardown = () => {

    bridge.stop();
    for (const dispose of disposers) dispose();
  };
  if (typeof ctx.effect === 'function') ctx.effect(() => teardown, 'midscene.tools()');
  else if (typeof ctx.on === 'function') ctx.on('dispose', teardown);
}

/**
 * 从 session header 取会话创建时的工作目录（header.cwd）。
 * Header 是 DSH 唯一稳定暴露“本会话目录”的字段（workingDirectory.get 在
 * 未注册 projection 时会抛错或返回宿主默认目录）。
 *
 * @param {object | undefined} session 会话对象（exec.agent.session）。
 * @returns {string | null} 绝对路径；不可用时 null。
 */
export function sessionWorkspace(session) {
  const headerCwd = session?.header?.cwd;
  if (typeof headerCwd === 'string' && isAbsolute(headerCwd)) return headerCwd;
  return null;
}

export {
  RunnerBridge,
  buildUiTools,
  buildExecTools,
  DEFAULT_RUNNER_PATH,
  PLUGIN_ROOT,
  normalizeProbeArgs,
  normalizeReportArgs,
};
