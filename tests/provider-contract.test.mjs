import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import plugin from "../provider.mjs";
import { SDK, bootstrapProtocols, bootstrapProvider, buildModels, configModels } from "../models.mjs";
import { wireName, spaced, addEnvironment, statedDirectory, sessionID, realSessionID, opencodeID } from "../provider.mjs";

const BASE_URL = "https://fixture.invalid/v1";
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("package.json 与文档一致：包名、provider、版本、图标、maxConcurrency", () => {
  assert.equal(pkg.name, "@magpie-community/opencode-zen-free-auth");
  assert.match(pkg.version, /^0\.1\.36-local\.\d{8}-r\d+$/);  assert.equal(pkg.magpie.name, "OpenCode Zen Free");
  assert.ok(pkg.magpie.icon.startsWith("data:image/"));
  assert.equal(pkg.magpie.maxConcurrency, 2);
  assert.equal(plugin.id, "opencode-zen-free");
  assert.equal(typeof plugin.server, "function");
});

test("default.server config 生成模型表并满足 1M / K tag / 显示名规则", async () => {
  const server = await plugin.server({}, { baseURL: BASE_URL, cooldownFile: null });
  const cfg = {};
  await server.config(cfg);
  const models = cfg.provider["opencode-zen-free"].models;
  const alnum = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  assert.equal(Object.keys(models).length, Object.keys(bootstrapProvider.models).length);
  for (const [id, m] of Object.entries(models)) {
    assert.equal(m.id, id);
    // 显示名须含公开 id 的字母数字（去标点小写后互相包含），否则前端会把 raw id 当小字追加
    assert.ok(typeof m.name === "string" && m.name.trim().length > 0, `${id} 缺 name`);
    assert.ok(alnum(m.name).includes(alnum(id)), `${id} 显示名 ${m.name} 未含公开 id 字母数字`);
    assert.ok(!/^(zai|zaicoding)_/.test(id), `${id} 公开 id 不应带厂商前缀`);
    assert.equal(m.free, true);
    assert.equal(m.provider.api, BASE_URL);
    if (m.limit?.context >= 1_000_000) {
      assert.equal(m.limit.context, 1_000_000);
      assert.equal(m.tag, undefined);
    } else if (m.limit?.context > 0) {
      assert.ok(m.tag?.startsWith(`${Math.round(m.limit.context / 1000)}K`), `${id} tag ${m.tag}`);
    }
  }
  assert.equal(models["deepseek-v4.1-flash-1214"].limit.context, 258_624);
  assert.equal(models["deepseek-v4.1-flash-1214"].tag, "259K");
  assert.equal(models["deepseek-v4.1-flash-1214"].name, "DeepSeek V4.1 Flash 1214");
  assert.equal(Object.hasOwn(models, "deepseek-v4.1-flash-free"), false, "公开表不应再出现旧 raw id");
  assert.equal(models["big-pickle"].tag, "200K");
  assert.equal(models["nemotron-3.5-super-vl-free"].limit.context, 1_000_000);
});

test("bootstrap 表是 9 个当前免费模型；muse 走 responses，其余 chat", () => {
  const ids = Object.keys(bootstrapProvider.models).sort();
  assert.equal(ids.length, 9);
  for (const id of ids) {
    assert.equal(bootstrapProtocols[id], id === "muse-ember-1.1-free" ? "responses" : "chat", id);
  }
  // 已从 Zen 免费列表消失（目录 deprecated、上游 410 ModelDeprecated）的 subq 不再兜底
  assert.ok(!Object.hasOwn(bootstrapProvider.models, "subq-savant-1.4-free"));
  assert.ok(!Object.hasOwn(bootstrapProtocols, "subq-savant-1.4-free"));
  assert.ok(!Object.hasOwn(bootstrapProtocols, "jev-1.13-free"));
});

test("chat.headers 设置会话头", async () => {
  const server = await plugin.server({}, { baseURL: BASE_URL, cooldownFile: null });
  const out = { headers: {} };
  await server["chat.headers"]({ model: { providerID: "opencode-zen-free" }, sessionID: "ses_abc" }, out);
  assert.equal(out.headers["x-session-id"], "ses_abc");
  assert.equal(out.headers["x-opencode-session"], "ses_abc");
  assert.equal(out.headers["x-session-affinity"], "ses_abc");
  const other = { headers: {} };
  await server["chat.headers"]({ model: { providerID: "other" }, sessionID: "ses_abc" }, other);
  assert.deepEqual(other.headers, {});
});

test("工具改名与空格替换", () => {
  assert.ok(wireName("Bash").startsWith("fn_"));
  assert.equal(wireName("Bash"), wireName("Bash"));
  assert.ok(spaced("a b c").includes("\u00A0"));
});

test("环境块只在缺失时补一份", () => {
  const body = { messages: [{ role: "user", content: "hi" }] };
  addEnvironment(body, "chat");
  assert.equal(body.messages[0].role, "system");
  assert.ok(body.messages[0].content.includes("Working directory:"));
  const first = body.messages[0].content;
  addEnvironment(body, "chat");
  assert.equal(body.messages[0].content, first);
});

test("session id 形状与工具改名函数导出", () => {
  const id = opencodeID("ses", true);
  assert.ok(id.startsWith("ses_"));
  assert.equal(realSessionID(id), true);
  assert.equal(realSessionID("ses_123456789abcAAAAAAAAAAAAAA"), false);
  const headers = new Headers({ "x-session-id": "ses_abcdefghijklmnopqrstuv" });
  const sid = sessionID(headers, { messages: [{ role: "user", content: "x" }] });
  assert.ok(typeof sid === "string");
  assert.ok(typeof statedDirectory === "function");
});

test("buildModels 不收录已下线或付费模型", () => {
  const built = buildModels(
    ["paid-model", "retired-free"],
    { npm: SDK.chat, models: { "paid-model": { cost: { input: 1, output: 1 } }, "retired-free": { cost: { input: 0, output: 0 }, status: "deprecated" } } },
    {},
    BASE_URL,
  );
  assert.deepEqual(Object.keys(built), []);
});

test("configModels 保留 tag 与 free 字段", () => {
  const built = buildModels(["x-free"], { npm: SDK.chat, models: { "x-free": { cost: { input: 0, output: 0 }, limit: { context: 200000, output: 32000 } } } }, {}, BASE_URL);
  const cfg = configModels(built);
  assert.equal(cfg["x-free"].tag, "200K");
  assert.equal(cfg["x-free"].free, true);
});

function upstreamFetch(t, requestLog) {
  const original = globalThis.fetch;
  const list = [
    { id: "chat-free" },
    { id: "resp-free" },
    { id: "msg-free" },
  ];
  const catalog = {
    opencode: {
      npm: SDK.chat,
      models: {
        "chat-free": { name: "Chat Free", cost: { input: 0, output: 0 }, limit: { context: 200000, output: 8192 } },
        "resp-free": { name: "Resp Free", cost: { input: 0, output: 0 }, provider: { npm: SDK.responses }, limit: { context: 200000, output: 8192 } },
        "msg-free": { name: "Msg Free", cost: { input: 0, output: 0 }, provider: { npm: SDK.anthropic }, limit: { context: 200000, output: 8192 } },
      },
    },
  };
  const docs = [
    "| Model | chat-free | `https://opencode.ai/zen/v1/chat/completions` | sdk |",
    "| Model | resp-free | `https://opencode.ai/zen/v1/responses` | sdk |",
    "| Model | msg-free | `https://opencode.ai/zen/v1/messages` | sdk |",
  ].join("\n");
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/models")) {
      return new Response(JSON.stringify({ data: list }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.includes("catalog.invalid")) {
      return new Response(JSON.stringify(catalog), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.includes("docs.invalid")) return new Response(docs, { status: 200 });
    requestLog.push({ url, headers: new Headers(init?.headers), body: JSON.parse(String(init?.body ?? "{}")) });
    return new Response(
      JSON.stringify({ id: "chatcmpl-1", object: "chat.completion", model: "chat-free", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  t.after(() => { globalThis.fetch = original; });
}

async function loadedFetch(t, requestLog) {
  upstreamFetch(t, requestLog);
  const server = await plugin.server({}, {
    baseURL: BASE_URL,
    catalogURL: "https://catalog.invalid/api.json",
    docsURL: "https://docs.invalid/models.mdx",
    cooldownFile: null,
  });
  const loader = await server.auth.loader(async () => ({ type: "api", key: "public" }));
  return loader.fetch;
}

const post = (fetchImpl, path, body, headers = {}) =>
  fetchImpl(`${BASE_URL}/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

test("调用方的 parent session 头原样转发，未携带时不出现", async (t) => {
  const requestLog = [];
  const fetchImpl = await loadedFetch(t, requestLog);

  const withParent = await post(
    fetchImpl,
    "chat/completions",
    { model: "chat-free", messages: [{ role: "user", content: "hi" }], stream: false },
    { "x-opencode-parent-session-id": "ses_parentAAA", "x-parent-session-id": "ses_parentBBB" },
  );
  assert.equal(withParent.status, 200);
  const first = requestLog[0].headers;
  assert.equal(first.get("x-opencode-parent-session-id"), "ses_parentAAA");
  assert.equal(first.get("x-parent-session-id"), "ses_parentBBB");

  const without = await post(fetchImpl, "chat/completions", {
    model: "chat-free",
    messages: [{ role: "user", content: "hi2" }],
    stream: false,
  });
  assert.equal(without.status, 200);
  const second = requestLog[1].headers;
  assert.equal(second.has("x-opencode-parent-session-id"), false);
  assert.equal(second.has("x-parent-session-id"), false);
});

test("无参数工具按协议补空 object schema，已有 schema 保留", async (t) => {
  const requestLog = [];
  const fetchImpl = await loadedFetch(t, requestLog);

  // chat: tools[].function.parameters + legacy functions[]
  const chat = await post(fetchImpl, "chat/completions", {
    model: "chat-free",
    messages: [{ role: "user", content: "hi" }],
    stream: false,
    tools: [
      { type: "function", function: { name: "noargs", description: "No args" } },
      { type: "function", function: { name: "withargs", description: "Has args", parameters: { type: "object", properties: { q: { type: "string" } }, required: ["q"] } } },
    ],
    functions: [{ name: "legacy_noargs", description: "Legacy no args" }],
  });
  assert.equal(chat.status, 200);
  const chatTools = requestLog[0].body.tools;
  assert.deepEqual(chatTools[0].function.parameters, { type: "object", properties: {} });
  assert.deepEqual(chatTools[1].function.parameters, { type: "object", properties: { q: { type: "string" } }, required: ["q"] });
  assert.deepEqual(requestLog[0].body.functions[0].parameters, { type: "object", properties: {} });

  // responses: tools[].parameters at top level
  const responses = await post(fetchImpl, "responses", {
    model: "resp-free",
    input: "hi",
    stream: false,
    tools: [
      { type: "function", name: "noargs", description: "No args" },
      { type: "function", name: "withargs", description: "Has args", parameters: { type: "object", properties: { q: { type: "string" } } } },
    ],
  });
  assert.equal(responses.status, 200);
  const respTools = requestLog[1].body.tools;
  assert.deepEqual(respTools[0].parameters, { type: "object", properties: {} });
  assert.equal(respTools[0].type, "function");
  assert.deepEqual(respTools[1].parameters, { type: "object", properties: { q: { type: "string" } } });

  // anthropic: tools[].input_schema
  const anthropic = await post(fetchImpl, "messages", {
    model: "msg-free",
    messages: [{ role: "user", content: "hi" }],
    stream: false,
    tools: [
      { name: "noargs", description: "No args" },
      { name: "withargs", description: "Has args", input_schema: { type: "object", properties: { q: { type: "string" } } } },
    ],
  });
  assert.equal(anthropic.status, 200);
  const msgTools = requestLog[2].body.tools;
  assert.deepEqual(msgTools[0].input_schema, { type: "object", properties: {} });
  assert.equal(msgTools[0].parameters, undefined);
  assert.deepEqual(msgTools[1].input_schema, { type: "object", properties: { q: { type: "string" } } });
});
