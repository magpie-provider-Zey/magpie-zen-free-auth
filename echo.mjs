// Rewrite the model name echoed by upstream 2xx responses to the public model
// id the caller requested. Applies to non-streaming JSON and every SSE data
// frame, including final usage frames, without touching other fields.

function rewriteModelFields(value, target) {
  let changed = false;
  if (Array.isArray(value)) {
    for (const item of value) {
      if (rewriteModelFields(item, target)) changed = true;
    }
    return changed;
  }
  if (!value || typeof value !== "object") return false;
  for (const key of Object.keys(value)) {
    if (key === "model" && typeof value[key] === "string") {
      if (value[key] !== target) {
        value[key] = target;
        changed = true;
      }
      continue;
    }
    if (rewriteModelFields(value[key], target)) changed = true;
  }
  return changed;
}

export function rewriteModelJsonText(text, requestedModel) {
  if (typeof text !== "string" || !text.trim() || !requestedModel) return text;
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return text;
  }
  if (!value || typeof value !== "object") return text;
  if (!rewriteModelFields(value, requestedModel)) return text;
  return JSON.stringify(value);
}

function rewriteSseFrame(frame, requestedModel) {
  const separatorMatch = /(\r\n\r\n|\n\n|\r\r)$/.exec(frame);
  if (!separatorMatch) return frame;
  const body = frame.slice(0, frame.length - separatorMatch[0].length);
  const separator = separatorMatch[0];
  const newline = body.includes("\r\n") ? "\r\n" : "\n";
  const lines = body.split(/\r?\n|\r/);
  const dataLines = [];
  let firstDataIndex = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (!lines[i].startsWith("data:")) continue;
    if (firstDataIndex < 0) firstDataIndex = i;
    let content = lines[i].slice(5);
    if (content.startsWith(" ")) content = content.slice(1);
    dataLines.push(content);
  }
  if (firstDataIndex < 0) return frame;
  const payload = dataLines.join("\n");
  if (!payload.trim() || payload.trim() === "[DONE]") return frame;
  let value;
  try {
    value = JSON.parse(payload);
  } catch {
    return frame;
  }
  if (!value || typeof value !== "object" || !rewriteModelFields(value, requestedModel)) return frame;
  const replacement = lines.slice(0, firstDataIndex);
  replacement.push(`data: ${JSON.stringify(value)}`);
  for (let i = firstDataIndex + 1; i < lines.length; i += 1) {
    if (!lines[i].startsWith("data:")) replacement.push(lines[i]);
  }
  return replacement.join(newline) + separator;
}

function normalizeSseBody(body, requestedModel) {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  function processFrame(frame) {
    return rewriteSseFrame(frame, requestedModel);
  }
  return body.pipeThrough(
    new TransformStream({
      transform(chunk, controller) {
        buffer += decoder.decode(chunk, { stream: true });
        for (;;) {
          const match = /(\r\n\r\n|\n\n|\r\r)/.exec(buffer);
          if (!match) break;
          const end = match.index + match[0].length;
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end);
          controller.enqueue(encoder.encode(processFrame(frame)));
        }
      },
      flush(controller) {
        buffer += decoder.decode();
        if (buffer) controller.enqueue(encoder.encode(processFrame(buffer)));
      },
    }),
  );
}

// Normalize a 2xx response. SSE stays streaming; JSON is parsed and rewritten
// only when a model field is present. Non-JSON/non-SSE bodies pass through.
export async function normalizeServedModelResponse(response, requestedModel) {
  if (!response || !response.ok || !response.body || !requestedModel) return response;
  const contentType = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  if (contentType === "text/event-stream") {
    return new Response(normalizeSseBody(response.body, requestedModel), {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
  const text = await response.text();
  const rewritten = rewriteModelJsonText(text, requestedModel);
  return new Response(rewritten, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
