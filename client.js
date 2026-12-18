/**
 * dsh-midscene —— 设置页（client 半身）。
 *
 * 注册 `settings.section` 的「Midscene UI」条目，管理本插件 volatile Config：
 *   模型来源（dsh/custom/envFile）、DSH provider/model、自定义 baseURL/密钥/模型/族别，
 *   以及高级项 runnerPath、envFile、只读红线正则。
 *
 * 数据来源：provider/model 下拉走 `ctx.remote.llm.listProviders()` 与
 * `ctx.remote.llm.discoverModels(...)`；两者不可用时自动降级为纯文本输入，页面仍可保存。
 * 写入走 `ctx.configForms`（revision-fenced，只保存一次、离开即丢弃草稿）。
 */
window.__ModuleLoader__.load({
  id: 'dsh-midscene',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useEffect, useMemo, useState } = React;

    const ENTRY_ID = 'midscene';
    const MODE_DSH = 'dsh';
    const MODE_CUSTOM = 'custom';
    const MODE_ENV = 'envFile';
    const FAMS = ['deepseek', 'qwen3', 'glm-v', 'doubao-seed'];

    const ADVANCED_FIELDS = [
      { key: 'runnerPath', label: 'runner 入口（排障用，一般留空）', hint: '留空=插件自带 runner（设置的 placeholder 就是默认路径）；相对路径按工作区解析；必须是 .mjs/.js 文件。改动会重启 runner，浏览器会话会丢失。' },
      { key: 'envFile', label: '自定义 env 文件', hint: '仅「模型来源=env 文件」时生效；留空用 ~/.dsh/secrets/midscene-model.env' },
    ];

    /** 逐行校验正则；返回去掉空行后的规则与错误说明。 */
    function ruleErrors(text) {
      const lines = String(text || '').split('\n').map((line) => line.trim()).filter(Boolean);
      const errors = [];
      lines.forEach((line, index) => {
        try {
          new RegExp(line);
        } catch (err) {
          errors.push(`第 ${index + 1} 行不是合法正则：${line}`);
        }
      });
      return { lines, errors };
    }

    function seed(value) {
      const v = value && typeof value === 'object' ? value : {};
      const text = (key) => (typeof v[key] === 'string' ? v[key] : '');
      return {
        modelMode: text('modelMode') || MODE_DSH,
        dshProvider: text('dshProvider'),
        dshModel: text('dshModel'),
        customBaseUrl: text('customBaseUrl'),
        customModel: text('customModel'),
        customFamily: text('customFamily'),
        customApiKey: text('customApiKey'),
        runnerPath: text('runnerPath'),
        // 只读展示字段（placeholder 用）：不进 KEYS，也不会被 buildOps 下发到 profile。
        runnerPathDefault: text('runnerPathDefault'),
        envFile: text('envFile'),
        blockedUrlPatterns: Array.isArray(v.blockedUrlPatterns) ? v.blockedUrlPatterns.join('\n') : '',
      };
    }

    const READONLY_KEYS = new Set(['runnerPathDefault']);
    const KEYS = Object.keys(seed({})).filter((key) => !READONLY_KEYS.has(key));

    function sameSeed(a, b) {
      return KEYS.every((key) => a[key] === b[key]);
    }

    /**
     * 把「草稿 vs 已生效」算成配置变更 ops（纯函数，供单测与保存共用）。
     * 约定：空串且原值非空 → unset；非空且变化 → set；规则数组按行比较。
     */
    function buildOps(current, effective, lines) {
      const ops = [];
      for (const key of KEYS) {
        const value = key === 'blockedUrlPatterns' ? lines : String(current[key] || '').trim();
        const before = key === 'blockedUrlPatterns'
          ? effective.blockedUrlPatterns.split('\n').filter(Boolean).join('\n')
          : effective[key];
        const now = key === 'blockedUrlPatterns' ? value.join('\n') : value;
        if (now === '' && before !== '') ops.push({ op: 'unset', path: [key] });
        else if (now !== '' && now !== before) ops.push({ op: 'set', path: [key], value });
      }
      return ops;
    }

    function inputStyle(multiline) {
      return {
        width: '100%',
        boxSizing: 'border-box',
        padding: '6px 8px',
        borderRadius: 6,
        border: '1px solid var(--border, #d0d5dd)',
        background: 'var(--bg-elevated, transparent)',
        color: 'inherit',
        fontFamily: 'inherit',
        fontSize: 13,
        minHeight: multiline ? 76 : undefined,
        resize: multiline ? 'vertical' : undefined,
      };
    }

    async function remoteProviderList(ctx) {
      // 官方模型页把「已注册的运行态 provider」与「配置里声明的 provider」拼在一起：
      // ydy-deepseek 这类用户自建 provider 只出现在 listConfigurableProviders 里。
      const settled = await Promise.allSettled([
        ctx.remote.llm.listProviders(),
        ctx.remote.llm.listConfigurableProviders(),
      ]);
      const registered = settled[0].status === 'fulfilled' && settled[0].value?.ok
        ? settled[0].value.value || []
        : [];
      const declared = settled[1].status === 'fulfilled' && settled[1].value?.ok
        ? settled[1].value.value || []
        : [];
      if (registered.length === 0 && declared.length === 0) return null;
      const rows = new Map();
      for (const entry of declared) {
        const id = entry?.provider;
        if (!id) continue;
        rows.set(id, { id, name: entry.displayName || id, settingsNs: entry.settingsNs });
      }
      for (const provider of registered) {
        const id = provider?.id;
        if (!id) continue;
        const existing = rows.get(id);
        if (!existing) rows.set(id, { id, name: provider.name || id });
      }
      return [...rows.values()];
    }

    async function remoteModelList(ctx, providerId, settingsNs) {
      if (!providerId) return null;
      // 首选 Host 的模型目录（设置页/模型选择器同源），按 provider 分组取。
      try {
        const catalog = await ctx.remote.models.catalog();
        if (catalog && catalog.ok && catalog.value && Array.isArray(catalog.value.groups)) {
          const groups = catalog.value.groups;
          const group = groups.find((g) => g.id === providerId)
            || groups.find((g) => String(g.id).includes(providerId));
          if (group && Array.isArray(group.models) && group.models.length > 0) {
            return group.models.map((m) => ({
              id: m.id,
              name: m.name || m.id,
              vision: Array.isArray(m.inputModalities) ? m.inputModalities.includes('image') : undefined,
            }));
          }
        }
      } catch {
        // 目录不可用：再试 adapter 的发现接口
      }
      try {
        // 首参是 provider 的 settingsNs（不同配置行不同），写死 'llm-pi-ai' 时自建 provider 永远发现失败。
        const found = await ctx.remote.llm.discoverModels(settingsNs || 'llm-pi-ai', { provider: providerId });
        if (found && found.ok && Array.isArray(found.value)) {
          const mapped = found.value.map((m) => ({
            id: m.id,
            name: m.name || m.id,
            vision: Array.isArray(m.inputModalities) ? m.inputModalities.includes('image') : undefined,
          }));
          return mapped.length > 0 ? mapped : null;
        }
      } catch {
        // 同上：拿不到就让用户手填
      }
      return null;
    }

    function MidsceneSettings(props) {
      const { ctx } = props;
      const form = useMemo(() => ctx.configForms.get(ENTRY_ID), [ctx]);
      const [snapshot, setSnapshot] = useState(() => form.getSnapshot());
      const [draft, setDraft] = useState(null);
      const [providers, setProviders] = useState(undefined);
      const [models, setModels] = useState(undefined);
      const [saving, setSaving] = useState(false);
      const [message, setMessage] = useState('');
      const [remoteError, setRemoteError] = useState('');

      useEffect(() => form.subscribe(() => setSnapshot(form.getSnapshot())), [form]);
      useEffect(() => {
        if (snapshot.status !== 'ready') return;
        setDraft((current) => (current === null ? seed(snapshot.value) : current));
      }, [snapshot]);
      useEffect(() => {
        let alive = true;
        remoteProviderList(ctx).then((list) => {
          if (!alive) return;
          setProviders(list);
          setRemoteError(list === null
            ? '读不到 DSH 模型目录（ctx.remote.llm 不可用），已降级为手填；DSH 升级后请反馈。'
            : '');
        }).catch(() => {
          if (!alive) return;
          setProviders(null);
          setRemoteError('读取 DSH 模型目录失败（远端接口异常），已降级为手填。');
        });
        return () => { alive = false; };
      }, [ctx]);

      const current = draft || (snapshot.status === 'ready' ? seed(snapshot.value) : null);

      useEffect(() => {
        if (!current || current.modelMode !== MODE_DSH || !current.dshProvider) { setModels(undefined); return; }
        let alive = true;
        let settled = false;
        setModels(undefined);
        // 目录读取可能被拒或超时：2 秒后仍无结果就降级为手填，避免下拉永远空白。
        const timer = setTimeout(() => {
          if (alive && !settled) { settled = true; setModels(null); }
        }, 2000);
        const row = Array.isArray(providers)
          ? providers.find((p) => p.id === current.dshProvider)
          : undefined;
        remoteModelList(ctx, current.dshProvider, row && row.settingsNs).then((list) => {
          if (!alive || settled) return;
          settled = true;
          clearTimeout(timer);
          setModels(list);
        }).catch(() => {
          if (!alive || settled) return;
          settled = true;
          clearTimeout(timer);
          setModels(null);
        });
        return () => { alive = false; clearTimeout(timer); };
      }, [ctx, current && current.modelMode, current && current.dshProvider, providers]);

      if (snapshot.status === 'loading') return h('p', { role: 'status' }, '正在读取插件配置…');
      if (snapshot.status === 'unavailable') {
        return h('p', { role: 'status' },
          `dsh-midscene 的配置条目「${ENTRY_ID}」未暴露给本页面：请确认插件已启用、且 cordis.patch.yml 中该行 id 与 ENTRY_ID 一致。`);
      }

      const effective = seed(snapshot.value);
      const dirty = !sameSeed(current, effective);
      const set = (patch) => setDraft({ ...current, ...patch });
      const disabled = !snapshot.writable || saving;

      const save = async () => {
        if (saving || !dirty) return;
        const rules = ruleErrors(current.blockedUrlPatterns);
        if (rules.errors.length > 0) {
          setMessage(rules.errors[0] + '（未保存）');
          return;
        }
        const rawRunner = String(current.runnerPath || '').trim();
        if (rawRunner !== '' && !/\.(mjs|js)$/i.test(rawRunner)) {
          setMessage('runner 入口必须是 .mjs/.js 文件（相对路径按工作区解析）；留空即用插件自带 runner。（未保存）');
          return;
        }
        const ops = buildOps(current, effective, rules.lines);
        if (ops.length === 0) { setDraft(effective); return; }
        setSaving(true);
        setMessage('');
        try {
          const ok = await form.mutate(ops, snapshot.revision);
          setMessage(ok ? '已保存，下一次调用生效' : '保存被 Host 拒绝（配置已变更），请重试');
          if (ok) setDraft(null);
        } catch (err) {
          setMessage('保存失败：' + (err && err.message ? err.message : String(err)));
        } finally {
          setSaving(false);
        }
      };

      const field = (key, label, hint, control, extra) => h('div', { key, style: { marginBottom: 14 } },
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' } },
          h('span', { style: { fontWeight: 600, fontSize: 13 } }, label),
          extra || null),
        hint ? h('div', { style: { fontSize: 12, opacity: 0.7, margin: '2px 0 6px' } }, hint) : null,
        control);

      const textField = (key, label, hint, opts = {}) => field(key, label, hint,
        h('input', {
          type: opts.secret ? 'password' : 'text',
          style: inputStyle(false),
          value: String(current[key] || ''),
          disabled,
          placeholder: opts.placeholder,
          onChange: (e) => set({ [key]: e.target.value }),
        }));

      const selectField = (key, label, hint, options, onPick) => field(key, label, hint,
        h('select', {
          style: inputStyle(false),
          value: String(current[key] || ''),
          disabled,
          onChange: (e) => onPick(e.target.value),
        }, h('option', { value: '' }, options.emptyLabel),
          options.items.map((item) => h('option', { key: item.value, value: item.value }, item.label))));

      const modeRow = h('div', { style: { display: 'flex', gap: 16, margin: '4px 0 12px', flexWrap: 'wrap' } },
        [[MODE_DSH, '复用 DSH 已配置模型'], [MODE_CUSTOM, '自定义模型（直接填写）'], [MODE_ENV, 'env 文件']].map(([value, label]) =>
          h('label', { key: value, style: { display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 } },
            h('input', {
              type: 'radio',
              name: 'midscene-model-mode',
              checked: current.modelMode === value,
              disabled,
              onChange: () => set({ modelMode: value }),
            }),
            label)));

      // —— 复用 DSH 模型 ——
      const dshBlock = current.modelMode !== MODE_DSH ? null : h('div', null,
        providers === null
          ? textField('dshProvider', 'provider', '当前部署拿不到 provider 列表，请直接填 provider id')
          : selectField('dshProvider', 'provider', '来自 DSH 模型配置；留空=跟随当前默认模型', {
            emptyLabel: '跟随 DSH 默认模型',
            items: (providers || []).map((p) => ({ value: p.id, label: p.name })),
          }, (value) => set({ dshProvider: value, dshModel: '' })),
        models === null
          ? textField('dshModel', 'model', '拿不到模型目录，请直接填模型 id')
          : selectField('dshModel', 'model', '只列出 provider 下的模型；非视觉模型 Host 会拒绝', {
            emptyLabel: current.dshProvider ? '请选择模型' : '先选 provider（或留空跟随默认）',
            items: (models || []).map((m) => ({
              value: m.id,
              label: m.vision === false ? `${m.name}（不支持图像输入）` : m.name,
            })),
          }, (value) => set({ dshModel: value })),
        h('div', { style: { fontSize: 12, opacity: 0.7 } },
          '密钥与接口地址取自该 provider 的 DSH 配置（凭据服务），此处不重复填写。'));

      // —— 自定义模型 ——
      const customBlock = current.modelMode !== MODE_CUSTOM ? null : h('div', null,
        textField('customBaseUrl', 'API 地址（Base URL）', 'OpenAI 兼容的 chat/completions 前辍，例如 https://host/v1',
          { placeholder: 'https://moma.cmecloud.cn/v1' }),
        textField('customModel', '模型名', '例如 deepseek-v4.1-flash-1017'),
        textField('customApiKey', 'API 密钥', '明文保存在本插件配置中；复用 DSH 模型时不需要填这里', { secret: true }),
        field('customFamily', '模型族（Midscene family）', '决定 Midscene 用哪套提示词；留空按模型名自动推断',
          h('select', { style: inputStyle(false), value: String(current.customFamily || ''), disabled,
            onChange: (e) => set({ customFamily: e.target.value }) },
            h('option', { value: '' }, '自动推断'),
            FAMS.map((f) => h('option', { key: f, value: f }, f)))));

      const envBlock = current.modelMode !== MODE_ENV ? null : h('div', null,
        textField('envFile', 'env 文件路径', '含 MIDSCENE_MODEL_* 的文件；留空用默认 ~/.dsh/secrets/midscene-model.env'));

      const rules = ruleErrors(current.blockedUrlPatterns);
      const security = h('div', { style: { marginTop: 18 } },
        h('div', { style: { fontWeight: 600, fontSize: 13, marginBottom: 2 } }, '安全：只读红线（URL 阻断）'),
        h('div', { style: { fontSize: 12, opacity: 0.7, margin: '2px 0 6px' } },
          '每行一个 JS 正则源码，命中即拒绝 ui_open / ui_login；留空使用默认 4 条（/order /pay /refund /bill）。拦截发生在动作之后（事后审计），不会预测用户要做什么。'),
        h('textarea', {
          style: inputStyle(true),
          value: String(current.blockedUrlPatterns || ''),
          disabled,
          placeholder: '/order\n/pay\n/refund\n/bill',
          onChange: (e) => set({ blockedUrlPatterns: e.target.value }),
        }),
        rules.errors.length
          ? h('div', { style: { color: 'var(--danger, #d92d20)', fontSize: 12, marginTop: 4 } }, rules.errors.join('；'))
          : null,
        h('div', { style: { fontSize: 12, opacity: 0.7, marginTop: 4 } },
          `当前 ${rules.lines.length > 0 ? rules.lines.length : '默认 4'} 条规则；保存后下一次工具调用生效（不需重启 runner）。`));

      const advanced = h('details', { style: { marginTop: 6 } },
        h('summary', { style: { cursor: 'pointer', fontSize: 13, opacity: 0.85 } }, '高级（runner 路径 / 模型 env 文件）'),
        h('div', { style: { marginTop: 10 } },
          ADVANCED_FIELDS.filter((f) => f.key !== 'envFile').map((f) => f.key === 'runnerPath'
            ? field(f.key, f.label, f.hint, h('input', {
              type: 'text',
              style: inputStyle(false),
              value: String(current[f.key] || ''),
              disabled,
              placeholder: String(current.runnerPathDefault || 'plugins/dsh-midscene/runner/bridge.mjs'),
              onChange: (e) => set({ [f.key]: e.target.value }),
            }))
            : textField(f.key, f.label, f.hint))));

      return h('div', { style: { padding: '4px 2px', maxWidth: 760 } },
        h('p', { style: { fontSize: 13, opacity: 0.75, marginTop: 0 } },
          '保存后立即生效：换模型会重启 runner；红线正则即时生效（已打开的浏览器不受影响）。'),
        !snapshot.writable
          ? h('p', { role: 'status', style: { fontSize: 12, opacity: 0.8 } }, '当前部署的配置为只读，无法在此保存。')
          : null,
        h('div', { style: { fontWeight: 600, fontSize: 13, marginBottom: 2 } }, '模型来源'),
        remoteError
          ? h('p', { role: 'alert', style: { fontSize: 12, color: '#b45309', margin: '2px 0 8px' } }, remoteError)
          : null,
        modeRow,
        dshBlock, customBlock, envBlock,
        security,
        advanced,
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 12, marginTop: 14, flexWrap: 'wrap' } },
          h('button', { type: 'button', onClick: save, disabled: !dirty || saving || !snapshot.writable,
            style: {
              padding: '6px 14px', borderRadius: 6, border: '1px solid var(--border, #d0d5dd)',
              background: 'var(--accent, #2563eb)', color: '#fff',
              cursor: saving || !dirty ? 'default' : 'pointer', opacity: !dirty || saving ? 0.6 : 1, fontSize: 13,
            } }, saving ? '保存中…' : '保存'),
          h('button', { type: 'button', onClick: () => { setDraft(null); setMessage(''); }, disabled: !dirty || saving,
            style: { padding: '6px 12px', borderRadius: 6, border: '1px solid var(--border, #d0d5dd)', background: 'transparent', color: 'inherit', fontSize: 13 } },
          '放弃修改'),
          message ? h('span', { role: 'status', style: { fontSize: 12, opacity: 0.8 } }, message) : null));
    }

    // 测试钩子：仅在 window.__MIDSCENE_TEST__ 时暴露纯函数，生产环境不挂任何全局
    if (typeof window !== 'undefined' && window.__MIDSCENE_TEST__) {
      window.__midsceneClientTest = { ruleErrors, seed, sameSeed, KEYS, buildOps };
    }

    return {
    inject: ['slots', 'configForms', 'remote', 'remote.llm', 'remote.models'],
      apply(ctx) {
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: ENTRY_ID,
          order: 55,
          label: () => 'Midscene UI',
        }, () => h(MidsceneSettings, { ctx })));
      },
    };
  },
});
