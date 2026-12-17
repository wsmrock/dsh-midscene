
## §53 0.6.11（2026-12-17 18:23）：失败去重与 act 硬超时（已发布）

- **失败重复记账**：全量 143 run/487 行统计发现 assert 37 次 11 失败、act 30 次 1 失败、record 13 次 4 失败，其中失败行会被 handler 与分发层各记一次（`logAction(ok:false)` 后 throw，`handleLine` catch 再记）→ 失败率虚高一倍。修复：handler 抛错前打 `__logged`，分发层只记未标记的。
- **act 尾延迟**：p50 9.2s、p95 24.5s、max 47.5s（tap/input p50 6s）。`ActOptions` 支持 `abortSignal` → 预算 `timeoutMs`−10s（默认 60s）中止；`E_ACT_TIMEOUT` + 人类可读提示，abort 类错误不重试。
- 验证：`timeoutMs: 20000` 实测 10.06s 中止、`retried:false`、`actions.jsonl` 1 条失败行；单测 100/100、CI 9/9。
- 发布：PR #13 → `c2c5a7d`；annotated tag `v0.6.11`（对象 `11f9e56`）；Release 资产 `dsh-midscene-0.6.11.tgz` 129269B。
