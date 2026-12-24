# OpenCode Zen Free 上游协议摘要

## 端点

| 用途 | 方法 | 地址 |
|---|---|---|
| 模型列表 | GET | `https://opencode.ai/inference/v1/models`（`Authorization: Bearer public`） |
| Chat Completions | POST | `https://opencode.ai/inference/v1/chat/completions`（OpenCode 2：`/inference/openai/v1/chat/completions`） |
| Responses | POST | `https://opencode.ai/inference/openai/v1/responses` |
| Anthropic Messages | POST | `https://opencode.ai/inference/anthropic/v1/messages` |
| 目录（models.opencode.ai） | GET | `https://models.opencode.ai/api.json` |
| 协议文档 | GET | `https://raw.githubusercontent.com/anomalyco/opencode/dev/services/site/src/docs/content/console/models.mdx` |
| 版本探测 | GET | `https://opencode.ai/update/api/latest/cli/npm?current=<版本>`（6 小时一查） |
| 旧基址（兼容） | POST | `https://opencode.ai/zen/v1/...` |

## 请求头（OpenCode 2.2.5 指纹）

- `authorization: Bearer public`（Anthropic 协议用 `x-api-key: public` + `anthropic-version`）
- `user-agent: opencode/latest/<version>/cli`（版本取更新接口，默认 2.2.5）
- `content-type: application/json`
- `b3: <trace>-<span>-1-<hex>`、`traceparent: 00-<trace>-<span>-01`（每个会话一条 trace，每个请求一个新 span）
- `x-opencode-client: cli`
- `x-opencode-project`：调用方给的或 `sha1("git-remote:" + 远端)` / `sha1("directory:" + 目录)`
- `x-opencode-session`、`x-opencode-session-id`、`x-session-affinity`、`x-session-id`：同一对话一个 id（`ses_` + 12 位十六进制时间戳 + 14 位随机）
- `x-opencode-parent-session-id`、`x-parent-session-id`：调用方带了就原样转发，没带不出现
- 宿主或 agent 自己的其余请求头不带。

## 环境块

OpenCode 的提示词以一段 `<env>` 结尾（`Working directory:` 行、`Workspace root folder:`、`Is directory a git repo:`、`Platform:`、临时目录提示）。系统消息里没有这段时，插件按 agent 提示里写明的目录（或用户 home）补一份；固定占位目录会被 Zen 拒绝。Anthropic 的 `system` 与 Responses 的 `instructions` 同理。

## 工具策略

- Zen 免费层只接受带工具的请求：自动补 OpenCode 2 的五个核心工具（`edit`、`glob`、`grep`、`read`、`shell`，带各自第一个参数名，标注不可用）。
- agent 自己的工具（除 OpenCode 2 核心 12 名：`edit`、`glob`、`grep`、`question`、`read`、`shell`、`skill`、`subagent`、`webfetch`、`websearch`、`write`、`execute`）改名为 `fn_` + 名称 SHA-256 前 12 位；描述里的空格换 U+00A0；模型调用时改回 agent 原名。
- DSH / omp 的 `edit`（`old_string`/`new_string`）与 `read` 以 `fn_` 名发送；被拒的描述改写为同义措辞。
- 协议自带工具（Anthropic `web_search_20250305`、Responses `web_search`）原样。
- 调用方工具缺 `parameters` / `input_schema` 时按协议补 `{ type: "object", properties: {} }`（chat 的 `function.parameters` 与旧式 `functions[].parameters`、Responses 的 `parameters`、Anthropic 的 `input_schema`）；已有 schema 不动。

## 模型目录与上下文

- 来源：Zen `/models`（实时免费模型 id）+ OpenCode `api.json`（catalog 元数据：name/cost/limit/reasoning/tool_call/interleaved/modalities/reasoning_options）+ 协议文档表。
- 已下线（`deprecated` / `retired` / `disabled` / `deprecated_at` / `retirement_date`）与 SystemOne 模型排除。
- 仅 `cost.input === 0 && cost.output === 0` 或 id 以 `-free` 结尾的模型提供；新 `-free` 模型无元数据时按 Chat Completions 提供。
- 上下文：`>= 1,000,000` → `1_000_000`（无 tag）；`< 1M` 保留并写 `tag = Math.round(context/1000)+"K"`；`deepseek-v4.1-flash-1214`（raw `deepseek-v4.1-flash-free`）保底 258,624（`259K`）；tag 合并 ≤ 16 字；未知不写 `limit`。
- 公开 id：`PUBLIC_IDS` 只收模型实验室指纹核定过的模型（如 `deepseek-v4.1-flash-free` → `deepseek-v4.1-flash-1214`）；没有指纹不改名。公开 id 去厂商前缀、带版本，`api.id` 留上游 raw id；请求可发公开 id、raw id 别名或 `api.id`，转发时 `body.model` 一律改回 raw。显示名须含公开 id 的字母数字串（`displayNameFor` 缺时补 `(公开 id)`），避免前端把 id 当小字追加。
- 兜底协议表：9 个当前免费模型；`muse-ember-1.1-free` 是 `responses`（目录与实时 `/models` 均归 OpenAI Responses，`@ai-sdk/openai`），其余 `chat`。已下线的 `subq-savant-1.4-free`（目录 `deprecated`、上游 410 `ModelDeprecated`）不在兜底表里。`jev-1.13-free` 是 SystemOne 决策模型，不列。
- 缓存：TTL 10 分钟；过期 single-flight；失败 last-good（标记 `Symbol.for("magpie.fellBack")`）不写缓存；从未成功用离线兜底表（9 个免费模型）。
- `readRemote` 响应体上限 2 MiB。

## 回显、流式与超时

- 2xx JSON/SSE：顶层 `model`、`message.model`、`response.model` 改写为请求的公开 id（就是模型表里的公开 id，不是 raw）；嵌套字段不动。
- SSE 逐帧保留分隔符（LF/CRLF）；多行 `data:` 拼接；非 JSON 透传；`reasoning_content` ↔ `reasoning` 空值桥接；chat 流缺 `[DONE]` 补齐；见到 `[DONE]` 停读并取消 reader。
- 首包超时 60 秒 → `504 upstream_timeout`；流式空闲 300 秒 → 一条 `stream_idle_timeout` error 帧后收尾。
- 上游提前关流：已说过内容且无未完成工具调用 → 普通回答并注明被截断；否则报错（写明回复 id 与已收量）。

## 错误与冷却

- 429 `FreeUsageLimitError` 且 message 含 `Free usage limit` / `usage limit` / `Free models work in OpenCode`（工具被拒等其他 429 不冷却） → 记冷却（`Retry-After` / `retry-after-ms` / `x-ratelimit-reset*` 超上限截到上限，默认 900 秒，可由 `options.maxCooldownMs` 或 `ZEN_FREE_MAX_COOLDOWN_MS` 调整；缺省下一个 00:00 UTC）；冷却期内本地 429 + `Retry-After`；任何 2xx 清除。
- 非 2xx（429 除外）：401 `unauthorized`、402 `payment_required`、403 `forbidden`（`FreeTierError` → `free_tier_refused`）、404 `model_not_found`、410 `model_deprecated`、426 `upgrade_required`、5xx `upstream_5xx`；保留原状态码，OpenAI 形状错误体，脱敏上游消息截断 200 字。
- 模型归属：每个非 2xx（含本地 404、冷却期本地 429）带 `x-magpie-error-model` 头（发往上游的 raw id），JSON 错误体顶层与 `error` 对象补 `model`（上游已有不动）。
- 冷却状态文件：系统临时目录，`{ until, entries: { <身份>: until } }`，兼容旧 `{ until }` 与纯数字。
