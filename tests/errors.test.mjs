import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import plugin from "../provider.mjs";
import { classifyErrorResponse, withErrorModel } from "../errors.mjs";
import { redactText } from "../redact.mjs";

const BASE_URL = "https://fixture.invalid/v1";

function jsonResponse(obj, status) {
  return new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });
}

test("redactText 去掉 Bearer / JWT / key= / 手机号", () => {
  assert.ok(!redactText("Bearer abcdef123456").includes("abcdef123456"));
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop";
  assert.ok(!redactText(`x ${jwt}`).includes(jwt));
  assert.ok(!redactText("api_key=secret123").includes("secret123"));
  assert.ok(!redactText('"key": "k-123456"').includes("k-123456"));
  assert.ok(!redactText("phone 13800138000").includes("13800138000"));
  assert.equal(redactText("plain"), "plain");
  assert.equal(redactText(null), null);
});

for (const [status, expectedCode, expectedType] of [
  [401, "unauthorized", "authentication_error"],
  [402, "payment_required", "billing_error"],
  [403, "forbidden", "permission_error"],
  [404, "model_not_found", "not_found_error"],
  [410, "model_deprecated", "not_found_error"],
  [426, "upgrade_required", "upgrade_error"],
  [500, "upstream_5xx", "upstream_error"],
]) {
  test(`classifyErrorResponse ${status} -> ${expectedCode}`, async () => {
    const res = await classifyErrorResponse(jsonResponse({ error: { message: "upstream said Bearer abcdef123456" } }, status));
    assert.equal(res.status, status);
    const body = await res.json();
    assert.equal(body.type, "error");
    assert.equal(body.error.code, expectedCode);
    assert.equal(body.error.type, expectedType);
    assert.ok(body.error.message.includes(`HTTP ${status}`));
    assert.ok(!body.error.message.includes("abcdef123456"));
  });
}

test("403 FreeTierError -> free_tier_refused", async () => {
  const res = await classifyErrorResponse(jsonResponse({ type: "error", error: { type: "FreeTierError", message: "can only be used from within OpenCode" } }, 403));
  const body = await res.json();
  assert.equal(body.error.code, "free_tier_refused");
  assert.match(body.error.message, /FreeTierError|OpenCode/);
});

test("上游消息截断 200 字", async () => {
  const long = "x".repeat(500);
  const res = await classifyErrorResponse(jsonResponse({ error: { message: long } }, 500));
  const body = await res.json();
  assert.ok(body.error.message.length < 400);
  assert.ok(!body.error.message.includes("x".repeat(250)));
});

test("429 额度型触发冷却、非额度型不冷却", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zen-free-errors-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cooldownFile = join(dir, "cooldown.json");
  const instance = await plugin.server({}, { baseURL: BASE_URL, cooldownFile });
  const loader = await instance.auth.loader(async () => ({ type: "api", key: "public" }));
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });

  globalThis.fetch = async () => jsonResponse({ type: "error", error: { type: "FreeUsageLimitError", message: "Free usage limit reached. Free models work in OpenCode." } }, 429);
  const first = await loader.fetch(`${BASE_URL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "big-pickle", messages: [{ role: "user", content: "hi" }], stream: false }),
  });
  assert.equal(first.status, 429);
  assert.ok(Number(first.headers.get("retry-after")) >= 1);

  globalThis.fetch = async () => jsonResponse({ type: "error", error: { type: "FreeUsageLimitError", message: "Tool call quota exceeded for this request; use fewer tools" } }, 429);
  const instance2 = await plugin.server({}, { baseURL: BASE_URL, cooldownFile: join(dir, "c2.json") });
  const loader2 = await instance2.auth.loader(async () => ({ type: "api", key: "public" }));
  const toolRefused = await loader2.fetch(`${BASE_URL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "big-pickle", messages: [{ role: "user", content: "hi" }], stream: false }),
  });
  assert.equal(toolRefused.status, 429);
  // second call still hits upstream (no cooldown)
  const again = await loader2.fetch(`${BASE_URL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "big-pickle", messages: [{ role: "user", content: "hi" }], stream: false }),
  });
  assert.equal(again.status, 429);
});
test("非额度型 429（含 quota 字样但非 usage limit）不触发冷却", async () => {
  const { createCooldownGate } = await import("../cooldown.mjs");
  const { limitSaid } = await import("../provider.mjs");
  const gate = createCooldownGate({ file: null });
  const res = new Response(JSON.stringify({ type: "error", error: { type: "FreeUsageLimitError", message: "Tool call quota exceeded for this request" } }), { status: 429, headers: { "content-type": "application/json" } });
  const out = await limitSaid(res, gate);
  assert.equal(out.status, 429);
  assert.equal(gate.state().active, false);
});

test("非 2xx 带出错模型 id：x-magpie-error-model 头 + JSON 补 model，已有 model 不动，非 JSON 只加头", async () => {
  const raw = jsonResponse({ type: "error", error: { type: "ModelDeprecated", message: "Model x has been deprecated." } }, 410);
  const out = await withErrorModel(raw, "subq-savant-1.4-free");
  assert.equal(out.status, 410);
  assert.equal(out.headers.get("x-magpie-error-model"), "subq-savant-1.4-free");
  const body = await out.json();
  assert.equal(body.model, "subq-savant-1.4-free");
  assert.equal(body.error.model, "subq-savant-1.4-free");
  assert.equal(body.error.type, "ModelDeprecated");

  const hasModel = jsonResponse({ error: { message: "m", model: "upstream-said" }, model: "top" }, 400);
  const kept = await (await withErrorModel(hasModel, "x-free")).json();
  assert.equal(kept.model, "top");
  assert.equal(kept.error.model, "upstream-said");

  const plain = new Response("plain failure", { status: 502, headers: { "content-type": "text/plain" } });
  const plainOut = await withErrorModel(plain, "x-free");
  assert.equal(plainOut.headers.get("x-magpie-error-model"), "x-free");
  assert.equal(await plainOut.text(), "plain failure");

  const ok = new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  assert.equal(await withErrorModel(ok, "x-free"), ok);
  const noModel = new Response("{}", { status: 400, headers: { "content-type": "application/json" } });
  assert.equal(await withErrorModel(noModel, undefined), noModel);
});

test("插件入口：上游 403/410/429 与本地 404/冷却 429 都标出发往上游的 id", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zen-free-errors-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const post = (fetchImpl, model) => fetchImpl(`${BASE_URL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }], stream: false }),
  });

  let reply = jsonResponse({ type: "error", error: { type: "RegionError", message: "This model is not available in your country" } }, 403);
  globalThis.fetch = async () => reply;
  const instance = await plugin.server({}, { baseURL: BASE_URL, cooldownFile: join(dir, "c.json") });
  const loader = await instance.auth.loader(async () => ({ type: "api", key: "public" }));
  // 公开 id 请求 -> 发上游 raw id，错误里写的是 raw id
  const region = await post(loader.fetch, "deepseek-v4.1-flash-1214");
  assert.equal(region.status, 403);
  assert.equal(region.headers.get("x-magpie-error-model"), "deepseek-v4.1-flash-free");
  const regionBody = await region.json();
  assert.equal(regionBody.model, "deepseek-v4.1-flash-free");
  assert.equal(regionBody.error.model, "deepseek-v4.1-flash-free");
  assert.equal(regionBody.error.code, "forbidden");

  // 兜底表与目录都已不含 subq：请求落在本地 404，并标出请求的 id
  const gone = await post(loader.fetch, "subq-savant-1.4-free");
  assert.equal(gone.status, 404);
  assert.equal(gone.headers.get("x-magpie-error-model"), "subq-savant-1.4-free");
  assert.equal((await gone.json()).model, "subq-savant-1.4-free");

  // 仍在目录里的模型上游回 410 ModelDeprecated：分类保留 410，id 照标
  reply = jsonResponse({ type: "error", error: { type: "ModelDeprecated", message: "Model iceman-free has been deprecated." }, metadata: { model: "iceman-free" } }, 410);
  const deprecated = await post(loader.fetch, "iceman-free");
  assert.equal(deprecated.status, 410);
  assert.equal(deprecated.headers.get("x-magpie-error-model"), "iceman-free");
  const goneBody = await deprecated.json();
  assert.equal(goneBody.error.code, "model_deprecated");
  assert.match(goneBody.error.message, /ModelDeprecated/);

  reply = jsonResponse({ type: "error", error: { type: "FreeUsageLimitError", message: "Tool call quota exceeded for this request" } }, 429);
  const limited = await post(loader.fetch, "big-pickle");
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("x-magpie-error-model"), "big-pickle");
  assert.equal((await limited.json()).error.model, "big-pickle");

  reply = jsonResponse({ type: "error", error: { type: "FreeUsageLimitError", message: "Free usage limit reached. Free models work in OpenCode." } }, 429);
  const quota = await post(loader.fetch, "big-pickle");
  assert.equal(quota.status, 429);
  assert.equal(quota.headers.get("x-magpie-error-model"), "big-pickle");
  // 冷却期本地 429 也标出请求的模型 id（公开 id）
  const local = await post(loader.fetch, "deepseek-v4.1-flash-1214");
  assert.equal(local.status, 429);
  assert.equal(local.headers.get("x-magpie-error-model"), "deepseek-v4.1-flash-free");
  const localBody = await local.json();
  assert.equal(localBody.model, "deepseek-v4.1-flash-free");
  assert.equal(localBody.error.model, "deepseek-v4.1-flash-free");

  // 冷却期内未知模型也先被本地冷却挡住：标出请求的 id，错误仍是额度型
  const during = await post(loader.fetch, "no-such-model-xyz");
  assert.equal(during.status, 429);
  assert.equal(during.headers.get("x-magpie-error-model"), "no-such-model-xyz");
  assert.equal((await during.json()).model, "no-such-model-xyz");

  // 换一个没有冷却的实例：未知模型回本地 404 并标出请求的 id
  const fresh = await plugin.server({}, { baseURL: BASE_URL, cooldownFile: join(dir, "fresh.json") });
  const freshLoader = await fresh.auth.loader(async () => ({ type: "api", key: "public" }));
  const unknown = await post(freshLoader.fetch, "no-such-model-xyz");
  assert.equal(unknown.status, 404);
  assert.equal(unknown.headers.get("x-magpie-error-model"), "no-such-model-xyz");
  assert.equal((await unknown.json()).model, "no-such-model-xyz");
});

test("空闲超时帧按协议形状输出", async () => {
  const { guardStreamIdle } = await import("../provider.mjs");
  const encoder = new TextEncoder();
  function hanging() {
    const body = new ReadableStream({
      start(controller) { controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"a"}}]}\n\n')); },
    });
    return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  }
  for (const [protocol, check] of [
    ["chat", (v) => v.error?.code === "stream_idle_timeout"],
    ["responses", (v) => v.type === "error" && v.code === "stream_idle_timeout"],
    ["anthropic", (v) => v.type === "error" && v.error?.type === "api_error"],
  ]) {
    const out = guardStreamIdle(hanging(), 30, protocol);
    const text = await out.text();
    const values = text.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).filter((d) => d.startsWith("{")).map((d) => JSON.parse(d))
    assert.ok(values.some(check), protocol + " frame " + text)
  }
});
