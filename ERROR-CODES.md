# 错误码规范

每条错误说清三件事：**状态码**、**稳定 code**、**message**（中文提示 + 脱敏后的上游消息，截断 200 字）。

## 本插件对外错误

| 场景 | 状态 | type / code | 说明 |
|---|---|---|---|
| 凭据不是公共凭据 public | 抛错 | — | `requirePublic`：提示启用 Zen 免费访问登录方式 |
| 端点/方法不支持 | 抛错 | — | 仅 `POST /chat/completions`、`/responses`、`/messages` |
| 请求不是免费模型 | 404 | `not_found_error` | 列出当前免费模型 id；只搁置该模型，不动账号 |
| 协议与模型不匹配 | 抛错 | — | 提示刷新模型列表 |
| 首包超时（60 秒） | 504 | `upstream_timeout` | 中文提示「上游 Zen 响应超时」 |
| 流式空闲超时（300 秒） | SSE 帧 | `stream_idle_timeout` | 补一条 error 帧后收尾（chat 再补 `[DONE]`） |
| 401 | 401 | `authentication_error` / `unauthorized` | 凭据被拒，重新启用公开登录方式 |
| 402 | 402 | `billing_error` / `payment_required` | 需要付费套餐 |
| 403（`FreeTierError`） | 403 | `permission_error` / `free_tier_refused` | 只接受 OpenCode 自己的请求 |
| 403（其它） | 403 | `permission_error` / `forbidden` | 上游拒绝 |
| 404 | 404 | `not_found_error` / `model_not_found` | 模型或端点不存在，刷新模型列表 |
| 410（`ModelDeprecated`） | 410 | `not_found_error` / `model_deprecated` | 模型已被 Zen 下线，刷新模型列表 |
| 426 | 426 | `upgrade_error` / `upgrade_required` | 客户端版本过旧 |
| 其他 4xx | 原状态 | `invalid_request_error` / `upstream_4xx` | 上游拒绝本次请求 |
| 5xx | 原状态 | `upstream_error` / `upstream_5xx` | 上游异常，可稍后重试 |
| 429 `FreeUsageLimitError`（额度型） | 429 | 保留上游 error.type | 记冷却并补 `Retry-After`；冷却期内本地直接回 429 |
| 429 非额度型 | 429 | 保留原样 | 只补 `Retry-After`，不冷却账号 |

## 模型归属

每个非 2xx 响应都带 `x-magpie-error-model` 头：实际发往上游的 raw id（本地 404 为请求的 id）。JSON 错误体顶层与 `error` 对象补 `model`（上游已有则不动）；非 JSON 错误体只加头。用于定位是哪个 id 导致的 403/404/410/429/5xx。

## 脱敏（`redact.mjs`）

`Bearer`/`Basic` 令牌、JWT、`access_token|refresh_token|id_token|token|api_key|secret|cookie|authorization|key` 键值对、11 位手机号、`sk-` 开头密钥 → `[redacted]`。

## 冷却

- 触发：`429 FreeUsageLimitError` 且 message 含 `Free usage limit` / `usage limit` / `Free models work in OpenCode`；工具被拒等其他 429 只补 `Retry-After`，不冷却。
- 时长：`Retry-After` / `retry-after-ms` / `x-ratelimit-reset*`，缺省下一个 00:00 UTC；最少 1 秒；响应头超过上限截到上限（默认 15 分钟，`options.maxCooldownMs` 或 `ZEN_FREE_MAX_COOLDOWN_MS` 调整），写盘与回给宿主的 `Retry-After` 同截。
- 范围：按凭据身份隔离（当前公共凭据单一身份）；持久化在系统临时目录，7 天内有效。
- 清除：任何 2xx（200/201/202）。
