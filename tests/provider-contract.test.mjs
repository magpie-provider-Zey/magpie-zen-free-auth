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

test("bootstrap 表是 10 个免费模型，全 chat 协议", () => {
  const ids = Object.keys(bootstrapProvider.models).sort();
  assert.equal(ids.length, 10);
  for (const id of ids) assert.equal(bootstrapProtocols[id], "chat", id);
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
