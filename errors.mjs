// Upstream error classification for OpenCode Zen Free (fork addition).
// Non-2xx (except 429, handled by limitSaid) replies are wrapped into the
// OpenAI error shape with a stable code and a short Chinese hint. The
// upstream status is kept; the upstream message is redacted and clipped.

import { redactText } from "./redact.mjs";

const CLASSES = {
  401: { type: "authentication_error", code: "unauthorized", hint: "OpenCode Zen 拒绝了凭据：本插件只用公共凭据 public，请重新启用 Zen 免费访问登录方式。" },
  402: { type: "billing_error", code: "payment_required", hint: "Zen 免费额度需要付费套餐，当前公共凭据被要求付费。" },
  403: { type: "permission_error", code: "forbidden", hint: "Zen 拒绝了这次请求（HTTP 403）。" },
  404: { type: "not_found_error", code: "model_not_found", hint: "请求的模型或端点不存在，请刷新 Zen 免费模型列表。" },
  426: { type: "upgrade_error", code: "upgrade_required", hint: "客户端版本过旧，需要更新插件/客户端指纹。" },
};

function classOf(status) {
  if (CLASSES[status]) return CLASSES[status];
  if (status >= 500) return { type: "upstream_error", code: "upstream_5xx", hint: "Zen 上游暂时异常，可稍后重试。" };
  if (status >= 400) return { type: "invalid_request_error", code: "upstream_4xx", hint: "Zen 拒绝了这次请求。" };
  return null;
}

function upstreamMessage(text) {
  let message = "";
  try {
    const value = JSON.parse(text);
    const error = value?.error && typeof value.error === "object" ? value.error : value;
    if (typeof error?.message === "string") message = error.message;
  } catch {}
  if (!message && typeof text === "string") message = text;
  return redactText(String(message || "").trim()).slice(0, 200);
}

export async function classifyErrorResponse(response) {
  const status = response.status;
  const cls = classOf(status);
  if (!cls) return response;
  const text = await response.text().catch(() => "");
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  headers.set("content-type", "application/json");
  const isFreeTier = status === 403 && /FreeTierError/i.test(text);
  const type = isFreeTier ? "permission_error" : cls.type;
  const code = isFreeTier ? "free_tier_refused" : cls.code;
  const hint = isFreeTier
    ? "Zen 只接受 OpenCode 自己的请求（FreeTierError）；当前请求指纹未被接受。"
    : cls.hint;
  const detail = upstreamMessage(text);
  const message = detail ? `${hint}（上游 HTTP ${status}：${detail}）` : `${hint}（上游 HTTP ${status}）`;
  return new Response(JSON.stringify({ type: "error", error: { type, code, message } }), {
    status,
    statusText: response.statusText,
    headers,
  });
}
