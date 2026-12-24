# CHANGELOG

## 0.1.36-local.20261224-r4 — 2026-12-24 模型 id 与过时能力位排查

全插件模型 id 映射 / 过时探测结论排查（OfficeAce 429 同类问题）。公开 id 与发往上游的 raw id 映射本身正确（唯一映射 `deepseek-v4.1-flash-1214` → `deepseek-v4.1-flash-free`，3426 实发公开 id 与 raw 别名都 200）；修掉的是离线兜底表与错误归属：

- 兜底表去掉 `subq-savant-1.4-free`：OpenCode 目录标 `status: deprecated`，Zen `/models` 已不列它，直发上游 410 `ModelDeprecated`；读不到目录时原先把一个已下线模型当免费模型提供。兜底表 10 → 9 个。
- `muse-ember-1.1-free` 兜底协议 `chat` → `responses`：Zen 实时 `/models` 的 `recommended_api` / `api` 与 OpenCode 目录 `provider.npm`（`@ai-sdk/openai`）都是 Responses，文档表也写 `responses`；原先只在文档可达时对，文档读不到就按 chat 发。实时目录命中的模型本来就走 `responses`（未改）。
- 兜底显示名 `Hy4 flash Free` → `Hy4.1 flash Free`，与实时目录 / 目录 / 文档一致（公开 id 不变）。
- 模型归属：`errors.mjs` 新增 `withErrorModel`，每个非 2xx（含本地未知名 404、冷却期本地 429、429 非额度型）带 `x-magpie-error-model` 头（实际发往上游的 raw id），JSON 错误体顶层与 `error` 对象补 `model`（上游已有不动），非 JSON 只加头；410 `ModelDeprecated` 归类为 `not_found_error` / `model_deprecated`（保留 410）。
- 测试：`tests/errors.test.mjs` 增 410、归属与插件入口（公开 id → raw、410、403 RegionError、非额度 429、冷却本地 429、本地 404）；`tests/cooldown.test.mjs` 非额度 429 断言改为 JSON 比较并验归属；`tests/provider-contract.test.mjs` 兜底表断言改 9 个 + muse responses + subq 不在表；`scripts/check.mjs` 去掉 subq 的 README 断言。
- 文档：README 兜底表、ERROR-CODES、docs/protocol.md、NOTICE、AGENTS；版本 `0.1.36-local.20261224-r4`。

验证：`node --test` 70/70；`node scripts/check.mjs` CHECK_OK；`node scripts/doctor.mjs` ok。

未验证：muse-ember-1.1-free 与 jev-1.13-free 在本机出口属地区受控（直发上游 403 `RegionError`，本机区域不可用，不是 id 映射问题）；其余 8 个兜底模型直发上游在本次探测时撞到免费额度 429（同日 3426 实发 deepseek 公开 id 与 raw 别名非流式/流式 200）。

## 0.1.36-local.20261223-r3 — 2026-12-23 冷却上限、父会话头转发、无参数工具 schema

- 冷却上限：`cooldown.mjs` 新增 `configuredMaxCooldownMs`（默认 15 分钟 `DEFAULT_MAX_COOLDOWN_MS`，可用 `options.maxCooldownMs` 或环境变量 `ZEN_FREE_MAX_COOLDOWN_MS` 覆盖，单位毫秒）；`cooldownUntilFromHeaders` / `limitUntilFromHeaders` 把超出上限的响应头时间截到 `now + cap`，缺省 00:00 UTC 分支不变；`limitSaid` 对额度型 429 校验回给宿主的 `Retry-After` 与写盘值一致（超上限或与更具体的 `retry-after-ms` 不一致时写成截断后的秒数，一致或无法解析时原样透传），非 429 原样返回，非额度型 429 仅在缺 `Retry-After` 时按全部响应头补提示且不截断、不落盘。
- 父会话头：`provider.mjs` 保留调用方自带的 `x-opencode-parent-session-id` 与 `x-parent-session-id` 原值转发，未携带时不出现；其余调用方头仍不带。
- 无参数工具：`normalizeTools` 先给缺 `parameters` / `input_schema` 的调用方工具补 `{ type: "object", properties: {} }`（chat 的 `function.parameters`、Responses 的 `parameters`、Anthropic 的 `input_schema`，以及 chat 旧式 `functions[].parameters`），已带 schema 的工具不动。
- 测试：`tests/cooldown.test.mjs` 增超长 `Retry-After` 截断与写盘/响应头一致、上限可配（options 与环境变量）、插件入口传递上限；`tests/provider-contract.test.mjs` 增父会话头转发与三协议无参数 schema。

验证：`node --test` 67/67；`node scripts/check.mjs` CHECK_OK。

未验证：上游 Zen 对父会话头与空 schema 的实际接受情况，以及 429 截断后的实际恢复时刻，只用离线 mock 覆盖；3426 实机未在本仓库运行。

## 0.1.36-local.20261223-r2 — 2026-12-23 模型名按标准对齐

按模型命名标准（先看指纹、公开 id 去厂商前缀带版本、显示名含公开 id 字母数字串）改名：

- 公开 id：`deepseek-v4.1-flash-free` → `deepseek-v4.1-flash-1214`（模型实验室指纹 run `03e0d9c9-83e2-465c-82fe-4cf182ffc788`，`decision=scored`，概率 0.9991，3/3 样本）；显示名 `DeepSeek V4.1 Flash 1214`（去掉 Free，free 由 `free: true` 标示）。其余没指纹的模型不改名。
- 映射分离：`PUBLIC_IDS` / `PUBLIC_NAMES` / `publicIdOf` / `apiIdOf`（`models.mjs`）；`api.id` 留上游 raw id，`body.model` 转发前改回 raw；请求发公开 id、raw 别名或 `api.id` 都认；2xx JSON/SSE 回显归一到公开 id。
- 显示名规则：`displayNameFor` 在目录名缺公开 id 字母数字串时补 `(公开 id)`（`flint-v1.1-free` 目录名 `Flint 1.1 Free` 缺 `v`，改为 `Flint V1.1 Free`），避免前端 `rawId()` 把 id 当小字追加。
- 检查加严：`scripts/check.mjs` 增「显示名含公开 id 字母数字串」「公开 id 纯 slug 无厂商前缀」「PUBLIC_IDS 的 api.id=raw 且 apiIdOf 互通」「bootstrap 模型按公开 id 出现在 config 表」；测试同步更新。
- 文档：README 模型表与兜底表说明、docs/protocol.md、AGENTS.md 同步。

验证：`node --test` 59/59；`node scripts/check.mjs` CHECK_OK；`node scripts/doctor.mjs` ok。

未验证：改名后的 3426 实机显示与本仓库 `--live` 探测（部署重载后另跑）。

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
