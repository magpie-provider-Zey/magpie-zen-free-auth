import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import plugin from "../provider.mjs";
import { classifyErrorResponse } from "../errors.mjs";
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
