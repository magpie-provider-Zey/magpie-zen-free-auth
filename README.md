<div align="center">

<img src="assets/icon.svg" width="112" alt="OpenCode Zen Free">

# OpenCode Zen Free for magpie

### Zen 免费模型池，公共凭据 `public`，原生三种协议（Chat Completions / Responses / Anthropic Messages）。

[![version](https://img.shields.io/badge/version-0.1.36--local-111111)](CHANGELOG.md)
[![channel](https://img.shields.io/badge/channel-OpenCode%20Zen-2f81f7)](#通道)
[![models](https://img.shields.io/badge/models-free%20catalog-6ea8fe)](#模型目录)
[![license](https://img.shields.io/badge/license-MIT-111111)](LICENSE)

<sub>私人仓库 · 仅限受邀成员使用 · 基于 <code>magpie-community/plugins</code> packages/zen-free 0.1.36 · 维护 <a href="https://github.com/Zey0829">Zey0829</a></sub>

</div>

---

> 非官方插件，与 OpenCode / anomalyco 没有隶属或合作关系。私人仓库，请勿外传或公开分发。

把 OpenCode Zen 的免费模型接进 [magpie](https://usemagpie.ai)（同时兼容 OpenCode）。provider id：`opencode-zen-free`，包名 `@magpie-community/opencode-zen-free-auth`。

## 通道

- 请求地址 `https://opencode.ai/inference/v1`，按模型用原生协议：Chat Completions（`/chat/completions`）、Responses（`/responses`）、Anthropic Messages（`/messages`）。
- 请求头照 OpenCode 2.2.5 自己发给 Zen 的样子：`User-Agent: opencode/latest/<版本>/cli`（版本从 OpenCode 自己的更新接口取，6 小时一查）、`b3` / `traceparent`、`x-opencode-client: cli`、`x-opencode-project`、`x-opencode-session` / `x-opencode-session-id` / `x-session-affinity` / `x-session-id`，`Authorization: Bearer public`（Anthropic 协议用 `x-api-key: public`）。调用方自带的 `x-opencode-parent-session-id` 与 `x-parent-session-id` 原样转发，其余宿主或 agent 自己的请求头不带。
- 流式请求带 `stream_options.include_usage`；非流式请求在插件内把上游 SSE 合成为普通 JSON。

## 登录

在密钥栏填 `public` 即可，无需个人 API Key，没有验证码，也没有账号。支持 magpie `keyless` / `single` 的宿主可直接启用；老宿主与 OpenCode 走 public-key 流程。自己的 OpenCode Key 请加到 magpie 内置的 OpenCode Zen 提供方，不归本插件管。

## 模型目录

目录从 Zen 的 `/models`、OpenCode 的 `api.json` 与协议文档三处实时发现，带 10 分钟缓存与 single-flight：缓存期内 0 次上游请求；并发请求共享一次发现；发现失败时保留上一次成功目录（last-good），不写缓存；从未成功过才用离线兜底表。

离线兜底表（公开 id 经模型实验室指纹核定后改名，上游 raw id 留在 `api.id` 并作为请求别名继续可用）：

| 公开 id | 显示名 | 上下文 | 标签 | 能力 |
|---|---|---|---|---|
| `big-pickle` | Big Pickle | 200,000 | `200K` | 文本 · 思考 |
| `mimo-v2.6-flash-free` | MiMo-V2.6-Flash Free | 200,000 | `200K` | 文本 + 图/音/视频 · 思考 |
| `deepseek-v4.1-flash-1214` | DeepSeek V4.1 Flash 1214 | 258,624 | `259K` | 文本 + 图片 · 思考（low / high / max） |
| `iceman-free` | Iceman Free | 262,144 | `262K` | 文本 · 思考 |
| `nemotron-3.5-super-vl-free` | Nemotron 3.5 Super VL Free | 1M | — | 文本 + 图片 · 思考（多档） |
| `hy4-flash-free` | Hy4.1 flash Free | 1M | — | 文本 + 图片 · 思考（none / high） |
| `muse-ember-1.1-free` | Muse Ember 1.1 Free | 1M | — | 文本 + 图/视/pdf · 思考（多档）；原生 Responses 协议 |
| `flint-v1.1-free` | Flint V1.1 Free | 262,144 | `262K` | 文本 · 思考 |
| `nemotron-3.5-lightning-free` | Nemotron 3.5 Lightning Free | 262,144 | `262K` | 文本 · 思考 |

目录以实时发现为准，兜底表只在读不到时用。Zen 列出的 `-free` 新模型即使目录与文档还没描述也会先以 Chat Completions 提供。已下线（retired）与 SystemOne 模型不列出。请求不是免费模型的 id 回 404 并列出可用免费模型；刚转免费的模型会先重查一次目录再服务（最多每分钟一次）。Muse Ember 1.1 Free 在 Zen 的实时目录里归 `responses`，插件按 Responses 协议发它。

### 上下文与 tag

- 真实上下文 ≥ 1,000,000 一律写 `limit.context = 1_000_000`（前端显示 1M），不写上下文 tag。
- < 1,000,000 保留真实值并写 `tag = Math.round(context / 1000) + "K"`；已有 tag 合并为 `K · 原tag`，不超过 16 字（码点安全截断）。
- `deepseek-v4.1-flash-1214`（上游 `deepseek-v4.1-flash-free`）的上下文取 258,624 保底（按上游真实用量取保底），标签 `259K`。
- 未知上下文不写 `limit`，不猜。

### 回显与流式

- 所有 2xx 响应（JSON 与 SSE）把 `model` 改写为请求的公开模型 id（顶层、`message.model`、`response.model`），嵌套业务字段不动；非 2xx 原样返回。
- SSE 逐帧处理并保留原分隔符与换行风格（LF / CRLF）；多行 `data:` 先拼接再解析；非 JSON 帧原样透传。
- `reasoning_content` ↔ `reasoning` 只有另一边为空时补写。
- chat 流缺 `data: [DONE]` 自动补一帧；见到 `[DONE]` 停止读取上游并取消 reader。
- 首包超时 60 秒：上游迟迟不回响应头时返回 `504 upstream_timeout`；流式空闲超时 300 秒：补一条 `stream_idle_timeout` 错误帧后收尾。

## 429 冷却

Zen 回 `429 FreeUsageLimitError` 且消息像额度耗尽时，插件按响应头（`Retry-After`、`retry-after-ms`、`x-ratelimit-reset`、`x-ratelimit-reset-requests`）或下一个 00:00 UTC 记录冷却；没有 `Retry-After` 的回复会补一个。响应头给出的时间长于上限时截到上限（默认 15 分钟，可用环境变量 `ZEN_FREE_MAX_COOLDOWN_MS` 调整，单位毫秒），写盘与回给宿主的 `Retry-After` 取同一个值；没有响应头时仍到下一个 00:00 UTC。冷却期内后续请求本地直接回 `429 FreeUsageLimitError` + `Retry-After`，不发给 Zen；任何 2xx 清除冷却。冷却状态按凭据身份隔离写入系统临时目录，重启宿主仍有效；旧格式（单值 `until`）仍可读。不像额度耗尽的 429（例如工具被拒）只补 `Retry-After`，不冷却账号。

## 错误分类

完整表见 [ERROR-CODES.md](ERROR-CODES.md)。要点：401 `unauthorized`、402 `payment_required`、403 `forbidden`（`FreeTierError` 时 `free_tier_refused`）、404 `model_not_found`、410 `model_deprecated`、426 `upgrade_required`、5xx `upstream_5xx`、超时 `upstream_timeout` / `stream_idle_timeout`。非 2xx（429 除外）保留原状态码，改写为 OpenAI 形状错误体，附中文提示与脱敏后的上游消息（截断 200 字）。错误与日志经 `redactText` 脱敏（Bearer / JWT / 凭据键值 / 手机号）。每个非 2xx（含本地 404 与冷却期 429）都带 `x-magpie-error-model` 响应头（实际发往上游的 raw id；本地 404 为请求的 id），JSON 错误体顶层与 `error` 对象补 `model`（上游已有不动）。

## 工具策略

- Zen 免费层只接受带工具的请求：自动补 OpenCode 2 的五个核心工具（`edit`、`glob`、`grep`、`read`、`shell`，标注为不可用）。
- agent 自己的工具（除 OpenCode 2 的 12 个核心名外）一律以 `fn_` + 名称 SHA-256 前 12 位发给 Zen，描述里的空格换成不换行空格；模型调用时再改回 agent 的原名。
- 调用方的工具没带 `parameters`（Anthropic 为 `input_schema`）时，按协议补 `{ type: "object", properties: {} }`；已带 schema 的原样保留。
- DSH / omp 的 `edit` / `read` 以 `fn_` 名称加原参数发送；被拒的描述改写为同义措辞。
- 系统消息里没有 OpenCode 环境块（`<env>` + `Working directory:`）时自动补一份；不写固定占位目录。
- 流被上游提前关闭时：已说过内容且没有未完成工具调用按普通回答收尾；否则报错写明回复 id 与已收到多少。

## 安装与测试

```sh
magpie plugin add github:magpie-provider-Zey/magpie-zen-free-auth
magpie plugin login opencode-zen-free
npm test           # node --test，离线单元测试
npm run check      # 形状 / 选项 / 文档事实检查
npm run doctor     # 离线只读体检
npm run probe      # 默认 dry-run；--live 才读 3426 shim /v1/models
```

## 目录结构

| 路径 | 内容 |
|---|---|
| `index.mjs` / `opencode.mjs` / `opencode2.mjs` | 入口（OpenCode 1.x / 2.x） |
| `provider.mjs` | 钩子、转发、错误分类、流超时、目录发现与缓存 |
| `models.mjs` | 模型构建、上下文 / tag 规则、离线兜底表 |
| `echo.mjs` | 2xx 回显归一与 SSE 安全网 |
| `cooldown.mjs` | 429 冷却（按身份隔离、持久化） |
| `errors.mjs` | 非 2xx 错误分类与中文提示 |
| `redact.mjs` | 错误文本脱敏 |
| `stream.mjs` / `tool-response.mjs` | 非流式合成与工具策略 |
| `assets/icon.svg` | 插件图标（与 `package.json` 的 data URI 同源） |
| `docs/protocol.md` | 端点、头指纹、环境块、工具改名、错误与冷却 |
| `scripts/` | `check.mjs`、`doctor.mjs`、`probe-live.mjs` |
| `tests/` | 离线测试；`tests/upstream/` 为上游测试归档（不随 `node --test` 运行） |

## 已知限制

- 可用性与速率由 Zen 决定，插件没有剩余额度数据。
- 实时目录依赖 Zen `/models`、`models.opencode.ai` 与 GitHub raw（协议文档）；读不到时用上一次成功目录或离线兜底表。

## 许可

MIT，见 [LICENSE](LICENSE) 与 [NOTICE.md](NOTICE.md)。
