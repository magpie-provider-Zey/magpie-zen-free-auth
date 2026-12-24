import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_MAX_COOLDOWN_MS,
  cooldownUntilFromHeaders,
  configuredMaxCooldownMs,
  createCooldownGate,
  limitUntilFromHeaders,
  nextUtcMidnight,
  retryAfterAgreesWith,
  retryAfterSeconds,
} from "../cooldown.mjs";
import plugin, { LIMIT_NOTE, limitSaid } from "../provider.mjs";

const BASE_URL = "https://fixture.invalid/v1";
const FreeBody = JSON.stringify({
  type: "error",
  error: {
    type: "FreeUsageLimitError",
    message: "Free usage limit reached. Free models work in OpenCode.",
  },
});
const OkBody = JSON.stringify({
  id: "chatcmpl-test",
  object: "chat.completion",
  created: 1,
  model: "big-pickle",
  choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
});

function chatRequest(fetchFn, baseURL = BASE_URL) {
  return fetchFn(`${baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "big-pickle",
      messages: [{ role: "user", content: "hello" }],
      stream: false,
    }),
  });
}

async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "zen-free-cooldown-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "cooldown.json");
  const times = { now: Date.UTC(2026, 11, 17, 12, 0, 0) };
  const instance = await plugin.server(
    {},
    { baseURL: BASE_URL, cooldownFile: file, now: () => times.now },
  );
  const loader = await instance.auth.loader(async () => ({ type: "api", key: "public" }));
  return { file, times, fetch: loader.fetch };
}

function mockFetch(t, handler) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init) => {
    calls.push(String(input));
    return handler(calls.length, input, init);
  };
  t.after(() => {
    globalThis.fetch = original;
  });
  return calls;
}

test("Retry-After seconds starts the cooldown and is preserved", async () => {
  const now = Date.UTC(2026, 11, 17, 12, 0, 0);
  const gate = createCooldownGate({ file: null, now: () => now });
  const response = await limitSaid(
    new Response(FreeBody, {
      status: 429,
      headers: { "content-type": "application/json", "retry-after": "120" },
    }),
    gate,
  );
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), "120");
  const body = await response.json();
  assert.equal(body.type, "error");
  assert.equal(body.error.type, "FreeUsageLimitError");
  assert.ok(body.error.message.startsWith("Free usage limit reached."));
  assert.ok(body.error.message.endsWith(LIMIT_NOTE));
  const state = gate.state();
  assert.equal(state.active, true);
  assert.equal(state.until, now + 120_000);
  assert.equal(state.remainingSeconds, 120);
});

test("Retry-After HTTP-date is parsed as an absolute recovery time", async () => {
  const now = Date.UTC(2026, 11, 17, 12, 0, 0);
  const until = now + 90_000;
  const date = new Date(until).toUTCString();
  const gate = createCooldownGate({ file: null, now: () => now });
  const response = await limitSaid(
    new Response(FreeBody, {
      status: 429,
      headers: { "content-type": "application/json", "retry-after": date },
    }),
    gate,
  );
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), date);
  assert.equal(gate.state().until, until);
  assert.equal(gate.state().remainingSeconds, 90);
});

test("without recovery headers the cooldown ends at the next 00:00 UTC", async () => {
  const now = Date.UTC(2026, 11, 17, 12, 0, 0);
  assert.equal(nextUtcMidnight(now), Date.UTC(2026, 11, 18, 0, 0, 0));
  assert.equal(nextUtcMidnight(Date.UTC(2026, 11, 18, 0, 0, 0)), Date.UTC(2026, 11, 19, 0, 0, 0));
  const gate = createCooldownGate({ file: null, now: () => now });
  const response = await limitSaid(
    new Response(FreeBody, { status: 429, headers: { "content-type": "application/json" } }),
    gate,
  );
  assert.equal(response.status, 429);
  const expectedUntil = Date.UTC(2026, 11, 18, 0, 0, 0);
  assert.equal(response.headers.get("retry-after"), "43200");
  assert.equal(gate.state().until, expectedUntil);
  assert.equal(gate.state().remainingSeconds, 43200);
  const body = await response.json();
  assert.ok(body.error.message.startsWith("Free usage limit reached."));
});

test("parses retry-after-ms, x-ratelimit-reset and duration headers", () => {
  const now = Date.UTC(2026, 11, 17, 12, 0, 0);
  assert.equal(
    cooldownUntilFromHeaders(new Headers({ "retry-after-ms": "1500" }), now),
    now + 1500,
  );
  const resetSeconds = String(Math.floor((now + 300_000) / 1000));
  assert.equal(
    cooldownUntilFromHeaders(new Headers({ "x-ratelimit-reset": resetSeconds }), now),
    now + 300_000,
  );
  assert.equal(
    cooldownUntilFromHeaders(new Headers({ "x-ratelimit-reset": "1m30s" }), now),
    now + 90_000,
  );
  assert.equal(
    cooldownUntilFromHeaders(new Headers({ "x-ratelimit-reset-requests": "1m30s" }), now),
    now + 90_000,
  );
  assert.equal(
    cooldownUntilFromHeaders(new Headers({ "x-ratelimit-reset": "2m3s" }), now),
    now + 123_000,
  );
  assert.equal(
    cooldownUntilFromHeaders(new Headers({ "x-ratelimit-reset": "1h2m3s" }), now),
    now + DEFAULT_MAX_COOLDOWN_MS,
  );
  assert.equal(limitUntilFromHeaders(new Headers({ "retry-after": "0" }), now), now + 1000);
  assert.equal(retryAfterSeconds(now + 1500, now), 2);
  assert.equal(retryAfterSeconds(now - 10, now), 1);
});

test("Retry-After is added when recovery comes from another header", async () => {
  const now = Date.UTC(2026, 11, 17, 12, 0, 0);
  const gate = createCooldownGate({ file: null, now: () => now });
  const response = await limitSaid(
    new Response(FreeBody, {
      status: 429,
      headers: { "content-type": "application/json", "retry-after-ms": "1500" },
    }),
    gate,
  );
  assert.equal(response.headers.get("retry-after"), "2");
  assert.equal(gate.state().until, now + 1500);
});

test("limitSaid adds Retry-After when no gate is supplied", async () => {
  const response = await limitSaid(
    new Response(FreeBody, {
      status: 429,
      headers: { "content-type": "application/json", "retry-after": "45" },
    }),
  );
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), "45");
  const bounded = await limitSaid(
    new Response(FreeBody, { status: 429, headers: { "content-type": "application/json" } }),
  );
  assert.ok(Number(bounded.headers.get("retry-after")) >= 1);
});

test("cooldown blocks later requests locally without fetching upstream", async (t) => {
  const { file, times, fetch } = await setup(t);
  const calls = mockFetch(t, () => {
    return new Response(FreeBody, {
      status: 429,
      headers: { "content-type": "application/json", "retry-after": "300" },
    });
  });

  const first = await chatRequest(fetch);
  assert.equal(first.status, 429);
  assert.equal(first.headers.get("retry-after"), "300");
  assert.equal(calls.length, 1);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).until, times.now + 300_000);

  times.now += 60_000;
  const second = await chatRequest(fetch);
  assert.equal(second.status, 429);
  assert.equal(second.headers.get("retry-after"), "240");
  assert.equal(calls.length, 1);
  const body = await second.json();
  assert.equal(body.type, "error");
  assert.equal(body.error.type, "FreeUsageLimitError");
  assert.match(body.error.message, /Free usage limit reached\. Free models work in OpenCode/);
  assert.match(body.error.message, /quota is exhausted/);
  assert.ok(body.error.message.includes(new Date(times.now + 240_000).toISOString()));
  assert.match(body.error.message, /240 seconds remaining/);
});

test("requests resume after cooldown expiry and a 200 clears the state", async (t) => {
  const { file, times, fetch } = await setup(t);
  const calls = mockFetch(t, (count) => {
    if (count === 1) {
      return new Response(FreeBody, {
        status: 429,
        headers: { "content-type": "application/json", "retry-after": "30" },
      });
    }
    return new Response(OkBody, { status: 200, headers: { "content-type": "application/json" } });
  });

  const first = await chatRequest(fetch);
  assert.equal(first.status, 429);
  assert.equal(calls.length, 1);
  assert.equal(existsSync(file), true);

  times.now += 30_000;
  const second = await chatRequest(fetch);
  assert.equal(second.status, 200);
  assert.equal(calls.length, 2);
  assert.equal(existsSync(file), false);
  const body = await second.json();
  assert.equal(body.choices[0].message.content, "ok");
});

test("any 200 response clears an active cooldown and its saved state", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zen-free-cooldown-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "cooldown.json");
  const now = Date.UTC(2026, 11, 17, 12, 0, 0);
  const gate = createCooldownGate({ file, now: () => now });
  gate.noteLimit(new Headers({ "retry-after": "60" }));
  assert.equal(gate.state().active, true);
  assert.equal(existsSync(file), true);

  const response = await limitSaid(new Response("ok", { status: 200 }), gate);
  assert.equal(response.status, 200);
  assert.equal(gate.state().active, false);
  assert.equal(existsSync(file), false);
});

test("cooldown survives a new gate via the state file and expires cleanly", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zen-free-cooldown-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "cooldown.json");
  const times = { now: Date.UTC(2026, 11, 17, 12, 0, 0) };
  const first = createCooldownGate({ file, now: () => times.now });
  first.noteLimit(new Headers({ "retry-after": "600" }));
  assert.equal(existsSync(file), true);

  const restarted = createCooldownGate({ file, now: () => times.now });
  assert.equal(restarted.state().active, true);
  assert.equal(restarted.state().until, times.now + 600_000);
  assert.equal(restarted.blockedResponse().headers.get("retry-after"), "600");

  times.now += 600_000;
  assert.equal(restarted.state().active, false);
  assert.equal(existsSync(file), false);

  writeFileSync(file, "{not-json", "utf8");
  const corrupt = createCooldownGate({ file, now: () => times.now });
  assert.equal(corrupt.state().active, false);
  assert.equal(existsSync(file), false);
});

test("429 without FreeUsageLimitError does not start a cooldown", async (t) => {
  const { file, fetch } = await setup(t);
  const otherBody = JSON.stringify({
    type: "error",
    error: { type: "RateLimitError", message: "slow down" },
  });
  const calls = mockFetch(t, () => {
    return new Response(otherBody, {
      status: 429,
      headers: { "content-type": "application/json" },
    });
  });

  const first = await chatRequest(fetch);
  assert.equal(first.status, 429);
  assert.equal(first.headers.get("retry-after"), null);
  // 非 2xx 带出错的模型 id（头 + JSON 补 model），其余字段原样
  assert.equal(first.headers.get("x-magpie-error-model"), "big-pickle");
  const firstBody = await first.json();
  assert.equal(firstBody.error.type, "RateLimitError");
  assert.equal(firstBody.error.message, "slow down");
  assert.equal(firstBody.model, "big-pickle");
  assert.equal(firstBody.error.model, "big-pickle");
  const second = await chatRequest(fetch);
  assert.equal(second.status, 429);
  assert.equal(calls.length, 2);
  assert.equal(existsSync(file), false);

  const gate = createCooldownGate({ file: null });
  const direct = await limitSaid(new Response(otherBody, { status: 429 }), gate);
  assert.equal(direct.status, 429);
  assert.equal(direct.headers.get("retry-after"), null);
  assert.equal(gate.state().active, false);
});

test("201 and 202 responses also clear an active cooldown", async () => {
  for (const status of [201, 202]) {
    const gate = createCooldownGate({ file: null });
    gate.noteLimit(new Headers({ "retry-after": "60" }));
    assert.equal(gate.state().active, true);
    const response = await limitSaid(new Response("ok", { status }), gate);
    assert.equal(response.status, status);
    assert.equal(gate.state().active, false);
  }
});

test("cooldown is isolated per identity and the file keeps every identity", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zen-free-cooldown-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "cooldown.json");
  const times = { now: Date.UTC(2026, 11, 17, 12, 0, 0) };
  const gate = createCooldownGate({ file, now: () => times.now, identity: "public" });
  gate.noteLimit(new Headers({ "retry-after": "300" }), times.now, "public");
  gate.noteLimit(new Headers({ "retry-after": "60" }), times.now, "other");
  assert.equal(gate.state("public").until, times.now + 300_000);
  assert.equal(gate.state("other").until, times.now + 60_000);
  gate.clear("other");
  assert.equal(gate.state("other").active, false);
  assert.equal(gate.state("public").active, true);

  const restarted = createCooldownGate({ file, now: () => times.now, identity: "public" });
  assert.equal(restarted.state("public").until, times.now + 300_000);
  assert.equal(restarted.state("other").active, false);
  const saved = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(saved.until, times.now + 300_000);
  assert.equal(saved.entries.public, times.now + 300_000);
});

test("非额度型 429 无 Retry-After 但带超长 x-ratelimit-reset：补出的 Retry-After 不截断也不落盘", async (t) => {
  const now = Date.UTC(2026, 11, 17, 12, 0, 0);
  const dir = mkdtempSync(join(tmpdir(), "zen-free-cooldown-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "cooldown.json");
  const gate = createCooldownGate({ file, now: () => now });
  const other = JSON.stringify({
    type: "error",
    error: { type: "FreeUsageLimitError", message: "Tool call quota exceeded for this request" },
  });
  const response = await limitSaid(
    new Response(other, {
      status: 429,
      headers: { "content-type": "application/json", "x-ratelimit-reset": String(Math.floor((now + 50_000_000) / 1000)) },
    }),
    gate,
  );
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), "50000");
  assert.equal(gate.state().active, false);
  assert.equal(existsSync(file), false);
});

test("回给宿主的 Retry-After 与写盘一致：retry-after-ms 超长优先于上限内 retry-after", async () => {
  const now = Date.UTC(2026, 11, 17, 12, 0, 0);
  const gate = createCooldownGate({ file: null, now: () => now });
  const response = await limitSaid(
    new Response(FreeBody, {
      status: 429,
      headers: {
        "content-type": "application/json",
        "retry-after-ms": "50000000",
        "retry-after": "120",
      },
    }),
    gate,
  );
  assert.equal(gate.state().until, now + DEFAULT_MAX_COOLDOWN_MS);
  assert.equal(gate.state().remainingSeconds, 900);
  assert.equal(response.headers.get("retry-after"), "900");
  assert.equal(retryAfterAgreesWith(new Headers({ "retry-after": "120" }), now + DEFAULT_MAX_COOLDOWN_MS, now), false);
  assert.equal(retryAfterAgreesWith(new Headers({ "retry-after": "900" }), now + DEFAULT_MAX_COOLDOWN_MS, now), true);
  assert.equal(retryAfterAgreesWith(new Headers({ "retry-after": "soon" }), now + DEFAULT_MAX_COOLDOWN_MS, now), true);
  assert.equal(retryAfterAgreesWith(new Headers({}), now + DEFAULT_MAX_COOLDOWN_MS, now), false);
});

test("非额度型 429 的长 Retry-After 不截断也不落盘", async (t) => {
  const now = Date.UTC(2026, 11, 17, 12, 0, 0);
  const dir = mkdtempSync(join(tmpdir(), "zen-free-cooldown-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "cooldown.json");
  const gate = createCooldownGate({ file, now: () => now });
  const other = JSON.stringify({
    type: "error",
    error: { type: "FreeUsageLimitError", message: "Tool call quota exceeded for this request" },
  });
  const response = await limitSaid(
    new Response(other, {
      status: 429,
      headers: { "content-type": "application/json", "retry-after": "50000" },
    }),
    gate,
  );
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), "50000");
  assert.equal(gate.state().active, false);
  assert.equal(existsSync(file), false);
});

test("超长 Retry-After 截到上限：状态文件与回给宿主的 Retry-After 一致", async (t) => {
  const now = Date.UTC(2026, 11, 17, 12, 0, 0);
  const dir = mkdtempSync(join(tmpdir(), "zen-free-cooldown-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "cooldown.json");
  assert.equal(DEFAULT_MAX_COOLDOWN_MS, 900_000);

  const gate = createCooldownGate({ file, now: () => now });
  assert.equal(gate.maxCooldownMs, DEFAULT_MAX_COOLDOWN_MS);
  const response = await limitSaid(
    new Response(FreeBody, {
      status: 429,
      headers: { "content-type": "application/json", "retry-after": "50000" },
    }),
    gate,
  );
  assert.equal(response.status, 429);
  const capped = now + DEFAULT_MAX_COOLDOWN_MS;
  assert.equal(response.headers.get("retry-after"), "900");
  assert.equal(gate.state().until, capped);
  assert.equal(gate.state().remainingSeconds, 900);
  const saved = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(saved.until, capped);
  assert.equal(saved.entries.public, capped);
  assert.equal(gate.blockedResponse().headers.get("retry-after"), "900");

  assert.equal(
    cooldownUntilFromHeaders(new Headers({ "retry-after": "50000" }), now),
    capped,
  );
  assert.equal(
    cooldownUntilFromHeaders(new Headers({ "x-ratelimit-reset": String(Math.floor((now + 50_000_000) / 1000)) }), now),
    capped,
  );
  assert.equal(limitUntilFromHeaders(new Headers({ "retry-after": "50000" }), now), capped);
});

test("上限可配：options.maxCooldownMs 与环境变量 ZEN_FREE_MAX_COOLDOWN_MS", async (t) => {
  const now = Date.UTC(2026, 11, 17, 12, 0, 0);
  const gate = createCooldownGate({ file: null, now: () => now, maxCooldownMs: 60_000 });
  assert.equal(gate.maxCooldownMs, 60_000);
  const response = await limitSaid(
    new Response(FreeBody, {
      status: 429,
      headers: { "content-type": "application/json", "retry-after": "50000" },
    }),
    gate,
  );
  assert.equal(response.headers.get("retry-after"), "60");
  assert.equal(gate.state().until, now + 60_000);

  const previous = process.env.ZEN_FREE_MAX_COOLDOWN_MS;
  process.env.ZEN_FREE_MAX_COOLDOWN_MS = "30000";
  t.after(() => {
    if (previous === undefined) delete process.env.ZEN_FREE_MAX_COOLDOWN_MS;
    else process.env.ZEN_FREE_MAX_COOLDOWN_MS = previous;
  });
  assert.equal(configuredMaxCooldownMs(), 30_000);
  assert.equal(configuredMaxCooldownMs({ maxCooldownMs: 45_000 }), 45_000);
  const envGate = createCooldownGate({ file: null, now: () => now });
  assert.equal(envGate.noteLimit(new Headers({ "retry-after": "50000" })).remainingSeconds, 30);
  assert.equal(envGate.state().until, now + 30_000);
  const within = createCooldownGate({ file: null, now: () => now, maxCooldownMs: 600_000 });
  assert.equal(within.noteLimit(new Headers({ "retry-after": "120" })).remainingSeconds, 120);
  delete process.env.ZEN_FREE_MAX_COOLDOWN_MS;
  const envWithin = createCooldownGate({ file: null, now: () => now });
  assert.equal(envWithin.noteLimit(new Headers({ "retry-after": "120" })).remainingSeconds, 120);
});

test("插件入口把 options.maxCooldownMs 传给冷却并截断响应头与写盘", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zen-free-cooldown-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "cooldown.json");
  const times = { now: Date.UTC(2026, 11, 17, 12, 0, 0) };
  const instance = await plugin.server(
    {},
    { baseURL: BASE_URL, cooldownFile: file, now: () => times.now, maxCooldownMs: 60_000 },
  );
  const loader = await instance.auth.loader(async () => ({ type: "api", key: "public" }));
  const calls = mockFetch(
    t,
    () =>
      new Response(FreeBody, {
        status: 429,
        headers: { "content-type": "application/json", "retry-after": "50000" },
      }),
  );
  const first = await chatRequest(loader.fetch);
  assert.equal(first.status, 429);
  assert.equal(first.headers.get("retry-after"), "60");
  assert.equal(calls.length, 1);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).until, times.now + 60_000);

  const second = await chatRequest(loader.fetch);
  assert.equal(second.status, 429);
  assert.equal(second.headers.get("retry-after"), "60");
  assert.equal(calls.length, 1);
});

test("legacy cooldown files (number or {until}) still load as the default identity", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "zen-free-cooldown-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const now = Date.UTC(2026, 11, 17, 12, 0, 0);
  const a = join(dir, "a.json");
  writeFileSync(a, JSON.stringify(now + 60_000), "utf8");
  const gateA = createCooldownGate({ file: a, now: () => now });
  assert.equal(gateA.state().until, now + 60_000);
  const b = join(dir, "b.json");
  writeFileSync(b, JSON.stringify({ until: now + 90_000 }), "utf8");
  const gateB = createCooldownGate({ file: b, now: () => now });
  assert.equal(gateB.state().until, now + 90_000);
  assert.equal(gateB.blockedResponse().headers.get("retry-after"), "90");
});
