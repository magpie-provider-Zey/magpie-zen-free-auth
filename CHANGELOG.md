# CHANGELOG

## 0.1.36-local.20261223-r1 — 2026-12-23 私有 fork 首版

基线：`@magpie-community/opencode-zen-free-auth` 0.1.36（上游 `magpie-community/plugins` packages/zen-free）+ 0.1.36→local 补丁（cooldown / echo / models 1M·K / README）。

- 目录缓存：`provider.models` 走 10 分钟 TTL 缓存 + single-flight；失败保留 last-good 并标 `magpie.fellBack`，不写缓存；`readRemote` 响应体上限 2 MiB；`latestVersion` 请求带 OpenCode UA 与 `x-opencode-client: cli`。
- 流式：首包 60 秒超时返回 `504 upstream_timeout`；流式空闲 300 秒补一条 `stream_idle_timeout` 错误帧后收尾。
- 回显：`echo.mjs` 只改协议已知位置的 `model`（顶层 / `message.model` / `response.model`），不再递归改嵌套字段；SSE 逐帧保留分隔符与换行、reasoning 双向桥接、chat 流补 `[DONE]` 并在见到 `[DONE]` 后停读取消上游。
- 错误与脱敏：新增 `errors.mjs`（401/402/403/404/426/5xx 分类与中文提示，保留原状态码，`FreeTierError` → `free_tier_refused`）与 `redact.mjs`。
- 冷却：`cooldown.mjs` 按凭据身份隔离（文件同时保留 `until` 与 `entries`，兼容旧格式）；任何 2xx（含 201/202）清除；只有 message 含 usage limit / Free models work in OpenCode 的 `FreeUsageLimitError` 才记冷却，工具被拒等其他 429 只补 `Retry-After`。同一轮复审修复：空闲超时帧按协议形状（chat/Responses/Anthropic）；单飞发现不绑定单个调用者的取消信号；未知模型重查目录也走单飞；`redactText` 覆盖 `password` 与短值。
- 兜底表：`bootstrapProtocols` / `bootstrapProvider` 同步为 Zen 列出的 10 个免费模型（big-pickle、mimo-v2.6-flash-free、deepseek-v4.1-flash-free、iceman-free、nemotron-3.5-super-vl-free、hy4-flash-free、subq-savant-1.4-free、muse-ember-1.1-free、flint-v1.1-free、nemotron-3.5-lightning-free，全 chat 协议）；`deepseek-v4.1-flash-free` 保底 258,624。
- 元数据：`package.json` 版本 `0.1.36-local.20261223-r1`、author/engines/repository/homepage/bugs/files/scripts、`magpie.icon` data URI、`maxConcurrency: 2`；新增 NOTICE、PROVENANCE、ERROR-CODES、AGENTS、docs/protocol.md、registry-entry.json、scripts/check|doctor|probe-live.mjs、离线测试；README 长期化重写。

验证：`node --test`（离线测试）通过；`node scripts/check.mjs` 输出 CHECK_OK；`node scripts/doctor.mjs` 通过；`probe-live.mjs` 默认 dry-run。

未验证：真上游请求（目录发现、chat、工具策略、冷却）只用离线 mock 覆盖；3426 实机 `--live` 探测未在本仓库运行。
