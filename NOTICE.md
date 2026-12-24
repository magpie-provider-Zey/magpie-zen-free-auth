# NOTICE

本仓库是 OpenCode Zen Free 的 magpie / OpenCode 供应商插件私有维护版，基于上游仓库
`magpie-community/plugins` 的 `packages/zen-free`（`@magpie-community/opencode-zen-free-auth` 0.1.36，MIT）及 0.1.36→local 补丁改造。
包名保持 `@magpie-community/opencode-zen-free-auth`，provider id 保持 `opencode-zen-free`。

## 上游与补丁

- 上游来源：`magpie-community/plugins` packages/zen-free 0.1.36（基线提交 `fbdcba9`）；许可证 MIT，Copyright (c) 2026 xiaozhou26，全文见 [LICENSE](LICENSE)。
- 0.1.36→local 补丁（提交 `c38d021`）：`cooldown.mjs`、`echo.mjs`、`models.mjs` 1M/K 上下文规则、`provider.mjs` 冷却与回显、`assets/icon.svg`、`tests/cooldown.test.mjs`、`tests/models-echo.test.mjs`。
- 上游测试归档在 `tests/upstream/`（`*.upstream.mjs`），不随 `node --test` 运行。
- 本 fork 不跟随上游自动更新；本仓库是事实来源，变更见 [CHANGELOG.md](CHANGELOG.md) 与 [PROVENANCE.md](PROVENANCE.md)。

## 本地修改（相对上游 0.1.36）

- 目录发现：10 分钟 TTL 缓存 + single-flight + last-good（失败保留上次成功目录）；响应体读取上限 2 MiB；版本探测带 OpenCode UA 与 `x-opencode-client: cli`。
- 流式：首包 60 秒超时（504 `upstream_timeout`）与流式空闲 300 秒超时（`stream_idle_timeout` 错误帧 + `[DONE]`）。
- 回显：只改协议已知位置的 `model`；SSE 逐帧保留分隔符与换行；reasoning 双向桥接；chat 流补 `[DONE]` 并在见到 `[DONE]` 后停读。
- 错误与脱敏：新增 `errors.mjs` 与 `redact.mjs`，非 2xx（429 除外）保留状态码并给稳定 code 与中文提示；错误文本脱敏。
- 冷却：按凭据身份隔离，任何 2xx 清除；只有额度型 `FreeUsageLimitError` 才记冷却。
- 离线兜底表同步为当前 Zen 列出的 9 个免费模型（Muse Ember 1.1 Free 为 Responses 协议，其余 chat），上下文按 1M/K 规则构建。
- 包元数据、README、CHANGELOG、NOTICE、PROVENANCE、ERROR-CODES、AGENTS、docs/protocol.md、registry-entry.json、scripts/check|doctor|probe-live.mjs 与离线测试。

## 声明

本插件为非官方插件，与 OpenCode / anomalyco 没有隶属或合作关系。上游协议随时可能变化，使用风险自负。
插件只使用公共凭据 `public`，不保存个人凭据。私人仓库，仅限受邀成员使用，请勿外传或公开分发。
