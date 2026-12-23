import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import plugin from "../provider.mjs";
import { SDK, buildModels, configModels, mergeModelTag } from "../models.mjs";

const BASE_URL = "https://fixture.invalid/v1";

test("context >= 1M is normalized to exactly 1,000,000", () => {
  const models = buildModels(
    ["million-free", "over-free"],
    {
      npm: SDK.chat,
      models: {
        "million-free": { cost: { input: 0, output: 0 }, limit: { context: 1_048_576 } },
        "over-free": { cost: { input: 0, output: 0 }, limit: { context: 4_194_304 } },
      },
    },
    {},
    BASE_URL,
  );
  assert.equal(models["million-free"].limit.context, 1_000_000);
  assert.equal(models["over-free"].limit.context, 1_000_000);
  assert.equal(models["million-free"].tag, undefined);
  assert.equal(models["over-free"].tag, undefined);
});

test("context < 1M keeps real value and gets a K tag", () => {
  const models = buildModels(
    ["small-free", "floor-free"],
    {
      npm: SDK.chat,
      models: {
        "small-free": { cost: { input: 0, output: 0 }, limit: { context: 262_144 } },
        "floor-free": { cost: { input: 0, output: 0 }, limit: { context: 200_000 } },
      },
    },
    {},
    BASE_URL,
  );
  assert.equal(models["small-free"].limit.context, 262_144);
  assert.equal(models["small-free"].tag, "262K");
  assert.equal(models["floor-free"].limit.context, 200_000);
  assert.equal(models["floor-free"].tag, "200K");
});

test("unknown context omits limit and never guesses 32768", () => {
  const models = buildModels(
    ["unknown-free"],
    {
      npm: SDK.chat,
      models: { "unknown-free": { cost: { input: 0, output: 0 } } },
    },
    {},
    BASE_URL,
  );
  assert.equal(models["unknown-free"].limit, undefined);
  assert.equal(models["unknown-free"].tag, undefined);
});

test("tags merge under the K tag, cap at 16 and keep surrogate pairs whole", () => {
  assert.equal(mergeModelTag("259K", "beta"), "259K · beta");
  const clipped = mergeModelTag("259K", "标签😀😀😀😀😀😀😀😀");
  assert.ok(clipped.length <= 16);
  assert.ok(!/(?:[\uD800-\uDBFF](?![\uDC00-\uDFFF]))|(?:(?<![\uD800-\uDBFF])[\uDC00-\uDFFF])/u.test(clipped));
  assert.equal(mergeModelTag("259K", ""), "259K");
  assert.equal(mergeModelTag("", "very-long-existing-tag-name"), "very-long-exist…");
});

test("deepseek floor 258624 is kept and tagged 259K", () => {
  const models = buildModels(
    ["deepseek-v4.1-flash-free"],
    {
      npm: SDK.chat,
      models: {
        "deepseek-v4.1-flash-free": { cost: { input: 0, output: 0 }, limit: { context: 200_000 } },
      },
    },
    {},
    BASE_URL,
  );
  assert.equal(models["deepseek-v4.1-flash-1214"].limit.context, 258_624);
  assert.equal(models["deepseek-v4.1-flash-1214"].tag, "259K");
  assert.equal(models["deepseek-v4.1-flash-1214"].api.id, "deepseek-v4.1-flash-free");
  assert.equal(models["deepseek-v4.1-flash-1214"].name, "DeepSeek V4.1 Flash 1214");
});

test("configModels keeps the computed tag", () => {
  const models = buildModels(
    ["small-free"],
    { npm: SDK.chat, models: { "small-free": { cost: { input: 0, output: 0 }, limit: { context: 258_624 } } } },
    {},
    BASE_URL,
  );
  assert.equal(configModels(models)["small-free"].tag, "259K");
});

async function loaderFor(t) {
  const dir = mkdtempSync(join(tmpdir(), "zen-free-echo-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const instance = await plugin.server(
    {},
    { baseURL: BASE_URL, cooldownFile: join(dir, "cooldown.json") },
  );
  const loader = await instance.auth.loader(async () => ({ type: "api", key: "public" }));
  return loader.fetch;
}

test("renamed model: public id, raw alias and api.id all forward the raw id upstream and echo the public id", async (t) => {
  const original = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith("/chat/completions")) {
      seen.push(JSON.parse(String(init.body)).model);
      return new Response(
        JSON.stringify({
          id: "chatcmpl-1",
          object: "chat.completion",
          model: "deepseek-ai/raw-pool-label",
          choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return original(url, init);
  };
  t.after(() => {
    globalThis.fetch = original;
  });
  const fetchImpl = await loaderFor(t);
  for (const requested of ["deepseek-v4.1-flash-1214", "deepseek-v4.1-flash-free"]) {
    const response = await fetchImpl(`${BASE_URL}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: requested, messages: [{ role: "user", content: "hi" }], stream: false }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.model, "deepseek-v4.1-flash-1214");
  }
  assert.deepEqual(seen, ["deepseek-v4.1-flash-free", "deepseek-v4.1-flash-free"]);
});

test("non-streaming JSON response echoes the requested public model id", async (t) => {
  const original = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        id: "chatcmpl-1",
        object: "chat.completion",
        model: "deepseek-ai/raw-pool-label",
        choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  t.after(() => {
    globalThis.fetch = original;
  });
  const fetchImpl = await loaderFor(t);
  const response = await fetchImpl(`${BASE_URL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "big-pickle", messages: [{ role: "user", content: "hi" }], stream: false }),
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.model, "big-pickle");
  assert.equal(body.choices[0].message.content, "ok");
});

test("SSE frames including final usage echo the requested public model id", async (t) => {
  const original = globalThis.fetch;
  const frames = [
    'data: {"id":"x","model":"vendor/raw","choices":[{"index":0,"delta":{"content":"hi"}}]}\n\n',
    'data: {"id":"x","model":"vendor/raw","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
    'data: {"id":"x","model":"vendor/raw","choices":[],"usage":{"prompt_tokens":1,"completion_tokens":1}}\n\n',
    "data: [DONE]\n\n",
  ];
  globalThis.fetch = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder();
          for (const frame of frames) controller.enqueue(encoder.encode(frame));
          controller.close();
        },
      }),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
  t.after(() => {
    globalThis.fetch = original;
  });
  const fetchImpl = await loaderFor(t);
  const response = await fetchImpl(`${BASE_URL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "big-pickle", messages: [{ role: "user", content: "hi" }], stream: true }),
  });
  assert.equal(response.status, 200);
  const text = await response.text();
  assert.ok(text.includes("data: [DONE]"));
  assert.equal(text.includes("vendor/raw"), false);
  const dataLines = text
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:") && !line.includes("[DONE]"));
  assert.ok(dataLines.length >= 3);
  for (const line of dataLines) {
    const payload = JSON.parse(line.slice(5).trim());
    assert.equal(payload.model, "big-pickle");
  }
});
