/**
 * dsh-midscene —— 设置页（client 半身）。
 *
 * 注册 `settings.section` 的一个条目「Midscene UI」，读写本插件的 volatile Config：
 *   runnerPath / envFile / blockedUrlPatterns
 * 写入走 `ctx.configForms`（Host 端 SettingsForms 的 revision-fenced 通道），
 * 只保存一次、离开即丢弃草稿（与官方插件设置页同一约定）。
 *
 * 说明：条目 id 与 profile 的 cordis.patch.yml 里插件行 id 一致（默认 `midscene`）；
 * 改行 id 时这里要同步改 ENTRY_ID 与 locale。
 */
window.__ModuleLoader__.load({
  id: 'dsh-midscene',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useEffect, useMemo, useState } = React;

    const ENTRY_ID = 'midscene';
    const FIELDS = [
      {
        key: 'runnerPath',
        label: 'runner 入口',
        hint: 'bridge.mjs 的绝对路径；留空恢复默认（plugins/dsh-midscene/runner/bridge.mjs）',
        multiline: false,
      },
      {
        key: 'envFile',
        label: '模型 env 文件',
        hint: '含 MIDSCENE_MODEL_* 的 env 文件；留空恢复默认（~/.dsh/secrets/midscene-model.env）',
        multiline: false,
      },
      {
        key: 'blockedUrlPatterns',
        label: '只读红线正则',
        hint: '每行一个正则源码，命中即拒绝 ui_open / ui_login；留空恢复默认',
        multiline: true,
      },
    ];

    function seed(value) {
      const v = value && typeof value === 'object' ? value : {};
      return {
        runnerPath: typeof v.runnerPath === 'string' ? v.runnerPath : '',
        envFile: typeof v.envFile === 'string' ? v.envFile : '',
        blockedUrlPatterns: Array.isArray(v.blockedUrlPatterns) ? v.blockedUrlPatterns.join('\n') : '',
      };
    }

    function sameSeed(a, b) {
      return a.runnerPath === b.runnerPath
        && a.envFile === b.envFile
        && a.blockedUrlPatterns === b.blockedUrlPatterns;
    }

    function fieldStyles(multiline) {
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

    /** 设置页主体：展示状态、三个字段与一次保存。 */
    function MidsceneSettings(props) {
      const { ctx } = props;
      const form = useMemo(() => ctx.configForms.get(ENTRY_ID), [ctx]);
      const [snapshot, setSnapshot] = useState(() => form.getSnapshot());
      const [draft, setDraft] = useState(null);
      const [saving, setSaving] = useState(false);
      const [message, setMessage] = useState('');

      useEffect(() => form.subscribe(() => setSnapshot(form.getSnapshot())), [form]);

      useEffect(() => {
        if (snapshot.status !== 'ready') return;
        setDraft((current) => (current === null ? seed(snapshot.value) : current));
      }, [snapshot]);

      if (snapshot.status === 'loading') return h('p', { role: 'status' }, '正在读取插件配置…');
      if (snapshot.status === 'unavailable') {
        return h('p', { role: 'status' },
          `dsh-midscene 的配置条目「${ENTRY_ID}」未暴露给本页面：请确认插件已启用、且 cordis.patch.yml 中该行 id 与 ENTRY_ID 一致。`);
      }

      const effective = seed(snapshot.value);
      const current = draft || effective;
      const dirty = !sameSeed(current, effective);

      const save = async () => {
        if (saving || !dirty) return;
        const ops = [];
        for (const field of FIELDS) {
          const text = String(current[field.key] || '').split('\n').map((s) => s.trim()).filter(Boolean);
          const value = field.multiline ? text : (text[0] || '');
          const before = effective[field.key];
          if (value === '' && before !== '') {
            ops.push({ op: 'unset', path: [field.key] });
          } else if (value !== '' && value !== before) {
            ops.push({ op: 'set', path: [field.key], value });
          }
        }
        if (ops.length === 0) { setDraft(effective); return; }
        setSaving(true);
        setMessage('');
        try {
          const ok = await form.mutate(ops, snapshot.revision);
          setMessage(ok ? '已保存' : '保存被 Host 拒绝（可能配置已变更），请重试');
          if (ok) setDraft(null);
        } catch (err) {
          setMessage('保存失败：' + (err && err.message ? err.message : String(err)));
        } finally {
          setSaving(false);
        }
      };

      const rows = FIELDS.map((field) => {
        const id = 'midscene-' + field.key;
        const value = String(current[field.key] || '');
        const control = field.multiline
          ? h('textarea', {
            id,
            style: fieldStyles(true),
            value,
            disabled: !snapshot.writable || saving,
            onChange: (e) => setDraft({ ...current, [field.key]: e.target.value }),
          })
          : h('input', {
            id,
            type: 'text',
            style: fieldStyles(false),
            value,
            disabled: !snapshot.writable || saving,
            onChange: (e) => setDraft({ ...current, [field.key]: e.target.value }),
          });
        return h('div', { key: field.key, style: { marginBottom: 14 } },
          h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 8 } },
            h('label', { htmlFor: id, style: { fontWeight: 600, fontSize: 13 } }, field.label),
            effective[field.key] === ''
              ? h('span', { style: { fontSize: 12, opacity: 0.65 } }, '默认')
              : h('span', { style: { fontSize: 12, opacity: 0.65 } }, '已自定义')),
          h('div', { style: { fontSize: 12, opacity: 0.7, margin: '2px 0 6px' } }, field.hint),
          control);
      });

      return h('div', { style: { padding: '4px 2px', maxWidth: 720 } },
        h('p', { style: { fontSize: 13, opacity: 0.75, marginTop: 0 } },
          '配置改动在保存后立即生效：env 文件在下次拉起 runner 时重读；runner 入口变化会重启 runner；已打开的浏览器不受影响。'),
        !snapshot.writable
          ? h('p', { role: 'status', style: { fontSize: 12, opacity: 0.8 } }, '当前部署的配置为只读，无法在此保存。')
          : null,
        rows,
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 12 } },
          h('button', {
            type: 'button',
            onClick: save,
            disabled: !dirty || saving || !snapshot.writable,
            style: {
              padding: '6px 14px',
              borderRadius: 6,
              border: '1px solid var(--border, #d0d5dd)',
              background: 'var(--accent, #2563eb)',
              color: '#fff',
              cursor: saving || !dirty ? 'default' : 'pointer',
              opacity: !dirty || saving ? 0.6 : 1,
              fontSize: 13,
            },
          }, saving ? '保存中…' : '保存'),
          h('button', {
            type: 'button',
            onClick: () => { setDraft(null); setMessage(''); },
            disabled: !dirty || saving,
            style: { padding: '6px 12px', borderRadius: 6, border: '1px solid var(--border, #d0d5dd)', background: 'transparent', color: 'inherit', cursor: dirty ? 'pointer' : 'default', fontSize: 13 },
          }, '放弃修改'),
          message ? h('span', { role: 'status', style: { fontSize: 12, opacity: 0.8 } }, message) : null),
      );
    }

    return {
      inject: ['slots', 'configForms'],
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