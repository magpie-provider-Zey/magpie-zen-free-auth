# AGENTS.md —— 给 AI 执行者的入口

本仓库是 OpenCode Zen Free 的 magpie / OpenCode 供应商插件私有维护版，provider id `opencode-zen-free`，只用公共凭据 `public`。

## 命令

```sh
npm test           # node --test：离线单元测试（tests/*.test.mjs）
node --test tests/xxx.test.mjs   # 单个文件
npm run check      # 形状 / 选项 / 文档事实检查（输出 CHECK_OK）
npm run doctor     # 离线只读体检，输出 JSON
npm run probe      # 默认 dry-run；node scripts/probe-live.mjs --live 才读 3426 shim /v1/models
```

## 仓库布局

| 路径 | 管什么 |
|---|---|
| `provider.mjs` | 钩子、转发、错误分类、首包/空闲超时、目录发现与缓存 |
| `models.mjs` | 模型构建、上下文/tag 规则、离线兜底表 |
| `echo.mjs` | 2xx 回显归一、SSE `[DONE]` 安全网、reasoning 桥接 |
| `cooldown.mjs` | 429 冷却（按身份隔离、持久化） |
| `errors.mjs` | 非 2xx 错误分类与中文提示 |
| `redact.mjs` | 错误文本脱敏 |
| `stream.mjs` / `tool-response.mjs` | 非流式合成、工具策略 |
| `docs/protocol.md` | 端点、头、环境块、工具改名、错误与冷却 |
| `tests/upstream/` | 上游测试归档（`*.upstream.mjs`），不随 `node --test` 运行 |

## 不能改坏的规则

1. **不碰凭据**：只用常量 `public`；不改 `~/.config/magpie/**`；不打印凭据。
2. **上下文与 tag**：>= 1,000,000 写 `1_000_000`；< 1M 保留真实值并写 `tag = Math.round(context/1000)+"K"`；tag <= 16 字且不拆代理对；未知不写 `limit`；`deepseek-v4.1-flash-1214`（raw `deepseek-v4.1-flash-free`）保底 258,624。兜底表 9 个当前免费模型；`muse-ember-1.1-free` 走 `responses`，其余 `chat`。
3. **回显**：仅 2xx 且只改协议已知位置的 `model`（顶层 / `message.model` / `response.model`）；SSE 逐帧保留分隔符与换行；`[DONE]` 后停读；缺 `[DONE]` 的 chat 流补齐；非 JSON 帧透传。
4. **目录缓存**：TTL 10 分钟；过期 single-flight；失败 last-good 不写缓存；响应体上限 2 MiB；版本探测带 OpenCode UA 与 `x-opencode-client: cli`。
5. **冷却**：只有额度型 `FreeUsageLimitError` 才记冷却；任何 2xx 清除；通过 `limitSaid` 走，不要绕过；响应头超上限截到 `configuredMaxCooldownMs`（默认 15 分钟，`options.maxCooldownMs` / `ZEN_FREE_MAX_COOLDOWN_MS`），写盘与 `Retry-After` 同截。
6. **错误**：非 2xx（429 除外）分类包装保留原状态（410 为 `model_deprecated`）；上游消息经 `redactText` 截断；不要泄露 URL 查询串；每个非 2xx 带 `x-magpie-error-model`（发往上游的 raw id），JSON 错误体补 `model`/`error.model`。
7. **工具策略**：`fn_` 改名、核心五工具、拒绝清单、环境块照旧；调用方工具缺 schema 按协议补空 object schema，已有 schema 不动；`x-opencode-parent-session-id` / `x-parent-session-id` 原样转发；测试别发真实网络请求。
8. **上游归档不动**：`tests/upstream/` 不改内容。
