import test from "node:test";
import assert from "node:assert/strict";
import { normalizeServedModelResponse, rewriteModelJsonText } from "../echo.mjs";

function sse(chunks, status = 200) {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, { status, headers: { "content-type": "text/event-stream" } });
}

async function readAll(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let out = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    out += decoder.decode(value, { stream: true });
  }
  return out + decoder.decode();
}

test("SSE 逐帧改写 model 并保留 CRLF", async () => {
  const res = sse([
    'data: {"id":"1","model":"up","choices":[{"delta":{"content":"a"}}]}\r\n\r\n',
    "data: [DONE]\r\n\r\n",
  ]);
  const out = await normalizeServedModelResponse(res, "pub");
  const text = await readAll(out);
  assert.ok(text.includes("\r\n\r\n"));
  assert.ok(text.includes('"model":"pub"'));
  assert.ok(!text.includes('"model":"up"'));
});

test("多行 data 帧拼接后解析并改写", async () => {
  const res = sse([
    'data: {"id":"1",\ndata: "model":"up","choices":[{"delta":{}}]}\n\n',
    "data: [DONE]\n\n",
  ]);
  const text = await readAll(await normalizeServedModelResponse(res, "pub"));
  assert.ok(text.includes('data: {"id":"1","model":"pub","choices":[{"delta":{}}]}'));
});

test("缺 [DONE] 的 chat 流补齐一帧", async () => {
  const res = sse(['data: {"model":"up","object":"chat.completion.chunk","choices":[{"delta":{}}]}\n\n']);
  const text = await readAll(await normalizeServedModelResponse(res, "pub"));
  assert.ok(text.includes("data: [DONE]\n\n"));
});

test("[DONE] 后停止读取并取消上游 reader", async () => {
  let pulls = 0;
  let cancelled = false;
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    pull(controller) {
      pulls++;
      if (pulls === 1) {
        controller.enqueue(encoder.encode('data: {"model":"up","choices":[{"delta":{}}]}\n\ndata: [DONE]\n\n'));
        return;
      }
      // should never be reached after [DONE]
      controller.enqueue(encoder.encode('data: {"model":"tail","choices":[]}\n\n'));
    },
    cancel() {
      cancelled = true;
    },
  });
  const res = new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
  const text = await readAll(await normalizeServedModelResponse(res, "pub"));
  assert.ok(text.includes("data: [DONE]"));
  assert.ok(!text.includes("tail"));
  // reader.cancel() may race with one already-scheduled pull; the stream ends here.
  assert.ok(pulls <= 2);
  assert.equal(cancelled, true);
});

test("非 JSON 帧原样透传", async () => {
  const res = sse(["event: ping\n\n", "data: not-json\n\n", "data: [DONE]\n\n"]);
  const text = await readAll(await normalizeServedModelResponse(res, "pub"));
  assert.ok(text.includes("event: ping\n\n"));
  assert.ok(text.includes("data: not-json\n\n"));
});

test("嵌套工具参数里的 model 不被改", () => {
  const payload = {
    model: "up",
    choices: [{ message: { tool_calls: [{ function: { arguments: JSON.stringify({ model: "inner" }) } }] } }],
  };
  const out = JSON.parse(rewriteModelJsonText(JSON.stringify(payload), "pub"));
  assert.equal(out.model, "pub");
  assert.equal(out.choices[0].message.tool_calls[0].function.arguments, JSON.stringify({ model: "inner" }));
});

test("reasoning 双向桥接只在另一边为空时", () => {
  const a = JSON.parse(rewriteModelJsonText(JSON.stringify({ model: "m", choices: [{ message: { reasoning_content: "t" } }] }), "p"));
  assert.equal(a.choices[0].message.reasoning, "t");
  const b = JSON.parse(rewriteModelJsonText(JSON.stringify({ model: "m", choices: [{ message: { reasoning: "r1", reasoning_content: "r2" } }] }), "p"));
  assert.equal(b.choices[0].message.reasoning, "r1");
  assert.equal(b.choices[0].message.reasoning_content, "r2");
});

test("非 2xx 不处理；201/202 处理", async () => {
  const res500 = new Response(JSON.stringify({ model: "up" }), { status: 500, headers: { "content-type": "application/json" } });
  assert.equal(await normalizeServedModelResponse(res500, "pub"), res500);
  const res201 = new Response(JSON.stringify({ model: "up" }), { status: 201, headers: { "content-type": "application/json" } });
  assert.equal((await (await normalizeServedModelResponse(res201, "pub")).json()).model, "pub");
  const res202 = new Response(JSON.stringify({ response: { model: "up" } }), { status: 202, headers: { "content-type": "application/json" } });
  assert.equal((await (await normalizeServedModelResponse(res202, "pub")).json()).response.model, "pub");
});
