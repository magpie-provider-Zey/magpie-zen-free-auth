export const PROVIDER = "opencode-zen-free";
export const SDK = {
  chat: "@ai-sdk/openai-compatible",
  responses: "@ai-sdk/openai",
  anthropic: "@ai-sdk/anthropic",
};

export function parseProtocolDocs(text) {
  const protocols = {};
  const pattern =
    /\|[^|]+\|\s*`?([^|`\s]+)`?\s*\|\s*`[^`]+\/v1\/(chat\/completions|responses|messages|systemone)`/g;
  for (const match of text.matchAll(pattern)) {
    protocols[match[1]] = {
      "chat/completions": "chat",
      responses: "responses",
      messages: "anthropic",
      systemone: "systemone",
    }[match[2]];
  }
  return protocols;
}

function sdkProtocol(npm) {
  if (npm?.includes("anthropic")) return "anthropic";
  if (npm === SDK.responses) return "responses";
  if (npm?.includes("openai-compatible")) return "chat";
}

export function isRetired(model) {
  return (
    model.deprecated === true ||
    ["deprecated", "retired", "disabled"].includes(model.status ?? model.lifecycle) ||
    model.deprecated_at != null ||
    model.retirement_date != null
  );
}

export function isFree(id, model = {}) {
  return (
    !isRetired(model) && (/free/i.test(id) || (model.cost?.input === 0 && model.cost?.output === 0))
  );
}

// A model Zen lists whose id says it is free (Zen names them "-free"), and
// that neither the catalog nor the docs describe yet: Zen made it free
// after they were last written (deepseek-v4.1-flash-free, yetone/magpie#2385),
// or they couldn't be read. It is asked as OpenCode asks a model with no
// package of its own, through the provider's (openai-compatible, chat), so
// a new free model is offered the hour Zen lists it, not when the catalog
// or this plugin catch up. A paid or zero-cost id the id doesn't call free
// still needs the catalog's word.
function listedFree(id) {
  return /-free$/.test(id);
}

// "258K" is the model's working label, not an exact maximum. Zen's live
// catalog lists deepseek-v4.1-flash-free at 200000, but on 2026-10-26 a
// request whose upstream usage was in 576 + cache_read 258,048 = 258,624
// tokens got a 200 from the free tier. That is the measured floor; the
// later 283,545-token attempt was magpie's own estimate, not upstream
// usage, so it is not a ceiling. Reporting more than the vendor accepts
// routes requests that then fail, so the floor is used until a source
// says more. Remove this when the catalog carries the real value.
const CONTEXT_FLOOR = {
  "deepseek-v4.1-flash-free": 258_624,
};

// Magpie renders >= 1,000,000 as an "M" badge. Keep that badge exact ("1M",
// never "1.0M" or "4.2M") and give sub-million models an explicit K tag.
export const CONTEXT_NORMALIZED_LIMIT = 1_000_000;
export const MODEL_TAG_MAX_LENGTH = 16;

function positiveContext(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.trunc(number) : undefined;
}

function contextTagOf(context) {
  return `${Math.round(context / 1000)}K`;
}

// Cut to at most maxLength UTF-16 code units without splitting a surrogate pair.
function truncateTag(text, maxLength, ellipsis = "") {
  const value = String(text ?? "");
  if (maxLength <= 0) return "";
  if (value.length <= maxLength) return value;
  const limit = maxLength - ellipsis.length;
  if (limit <= 0) return ellipsis.slice(0, maxLength);
  let out = "";
  for (const char of value) {
    if (out.length + char.length > limit) break;
    out += char;
  }
  return `${out}${ellipsis}`;
}

// Merge a context K tag with an existing model tag, keeping at most 16 chars.
export function mergeModelTag(contextTag, existingTag) {
  const context = String(contextTag ?? "").trim();
  const base = String(existingTag ?? "").trim();
  const clip = (value, maxLength) => truncateTag(value, maxLength, value.length > maxLength ? "…" : "");
  if (!context) return clip(base, MODEL_TAG_MAX_LENGTH);
  if (!base || base === context) return clip(context, MODEL_TAG_MAX_LENGTH);
  const full = `${context} · ${base}`;
  if (full.length <= MODEL_TAG_MAX_LENGTH) return full;
  const prefix = `${context} · `;
  const room = MODEL_TAG_MAX_LENGTH - prefix.length;
  if (room <= 0) return clip(context, MODEL_TAG_MAX_LENGTH);
  return `${prefix}${truncateTag(base, room, "…")}`;
}

// Public ids: what the catalog, the config and 2xx echoes carry. A model is
// renamed only when a magpie model-lab fingerprint pinned its real version:
// deepseek-v4.1-flash-free is deepseek-v4.1-flash-1214 (run
// 03e0d9c9-83e2-465c-82fe-4cf182ffc788, probability 0.9991, 3/3 samples).
// No fingerprint, no rename: every other free model keeps public id = raw
// id. The raw id stays api.id (what goes upstream in body.model) and a
// request alias, so an old id keeps working.
export const PUBLIC_IDS = {
  "deepseek-v4.1-flash-free": "deepseek-v4.1-flash-1214",
};

// Display names for renamed models: the name must contain the public id's
// letters and digits (magpie's rawId() appends the id to a name that
// doesn't), and Free is dropped — free: true is the badge (magpie-freepi
// names its deepseek the same way). Takes precedence over the catalog's
// name, which still says Free.
const PUBLIC_NAMES = {
  "deepseek-v4.1-flash-free": "DeepSeek V4.1 Flash 1214",
  "flint-v1.1-free": "Flint V1.1 Free",
};

function alnumOf(value) {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

// Display name must carry the public id's letters and digits, or magpie's
// rawId() prints the id quietly beside the name. A catalog name that lacks
// them gets the public id appended.
export function displayNameFor(name, id) {
  const given = typeof name === "string" && name.trim() ? name.trim() : "";
  if (!given) return id;
  return alnumOf(given).includes(alnumOf(id)) ? given : `${given} (${id})`;
}

export function publicIdOf(rawId) {
  return typeof rawId === "string" && Object.hasOwn(PUBLIC_IDS, rawId) ? PUBLIC_IDS[rawId] : rawId;
}

// apiIdOf resolves any id a caller may send (public id, raw id alias, or a
// non-renamed id) to the raw id Zen knows upstream.
export function apiIdOf(value) {
  if (typeof value !== "string" || !value) return value;
  if (Object.hasOwn(PUBLIC_IDS, value)) return value;
  for (const [rawId, publicId] of Object.entries(PUBLIC_IDS)) {
    if (publicId === value) return rawId;
  }
  return value;
}

export function buildModels(ids, provider, protocols, baseURL) {
  const result = {};
  for (const rawId of ids) {
    if (typeof rawId !== "string" || !rawId || rawId === "__proto__") continue;
    const catalogued = provider.models?.[rawId];
    const model = catalogued ?? {};
    const protocol =
      protocols[rawId] ??
      (catalogued
        ? sdkProtocol(model.provider?.npm ?? provider.npm)
        : listedFree(rawId)
          ? (sdkProtocol(provider.npm) ?? "chat")
          : undefined);
    if (!isFree(rawId, model) || !Object.hasOwn(SDK, protocol)) continue;
    const id = publicIdOf(rawId);
    const input = model.modalities?.input ?? ["text"];
    const output = model.modalities?.output ?? ["text"];
    const modalities = (values) =>
      Object.fromEntries(
        ["text", "image", "audio", "video", "pdf"].map((name) => [name, values.includes(name)]),
      );
    const efforts = (model.reasoning_options ?? [])
      .filter((option) => option.type === "effort")
      .flatMap((option) => option.values ?? []);
    const floor = positiveContext(CONTEXT_FLOOR[rawId]);
    const liveContext = positiveContext(model.limit?.context);
    const rawContext = floor !== undefined ? Math.max(liveContext ?? 0, floor) : liveContext;
    let limit;
    let tag = "";
    if (rawContext !== undefined) {
      const normalized =
        rawContext >= CONTEXT_NORMALIZED_LIMIT ? CONTEXT_NORMALIZED_LIMIT : rawContext;
      limit = { output: 4096, ...model.limit, context: normalized };
      const contextTag = rawContext < CONTEXT_NORMALIZED_LIMIT ? contextTagOf(rawContext) : "";
      tag = mergeModelTag(contextTag, model.tag);
    } else if (model.limit && typeof model.limit === "object") {
      const { context: _ctx, ...rest } = model.limit;
      if (Object.keys(rest).length) limit = rest;
      tag = mergeModelTag("", model.tag);
    } else {
      tag = mergeModelTag("", model.tag);
    }
    result[id] = {
      id,
      providerID: PROVIDER,
      name: displayNameFor(PUBLIC_NAMES[rawId] ?? model.name ?? id, id),
      api: { id: rawId, url: baseURL, npm: SDK[protocol] },
      ...(limit ? { limit } : {}),
      ...(tag ? { tag } : {}),
      capabilities: {
        temperature: model.temperature ?? true,
        reasoning: model.reasoning ?? false,
        attachment: model.attachment ?? input.some((name) => name !== "text"),
        toolcall: model.tool_call ?? true,
        input: modalities(input),
        output: modalities(output),
        interleaved: model.interleaved ?? false,
      },
      cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
      variants: Object.fromEntries(efforts.map((effort) => [effort, { reasoningEffort: effort }])),
      options: {},
      headers: {},
      status: model.status ?? "active",
      release_date: model.release_date ?? "",
      free: true,
    };
  }
  return result;
}

// What each free model is asked at, from OpenCode's console docs
// (services/site/src/docs/content/console/models.mdx) on 2026-12-03: used
// for a listed model when the docs can't be read, so the catalog or the
// docs being out of reach never leaves a listed free model out. Jev is a
// SystemOne decision model, not one to chat with.
// What each free model is asked at, from OpenCode's console docs and the live Zen list;
// used for a listed model when the docs can't be read. Jev is a SystemOne decision
// model, not one to chat with, so it is not listed here.
export const bootstrapProtocols = {
  "big-pickle": "chat",
  "mimo-v2.6-flash-free": "chat",
  "deepseek-v4.1-flash-free": "chat",
  "iceman-free": "chat",
  "nemotron-3.5-super-vl-free": "chat",
  "hy4-flash-free": "chat",
  "subq-savant-1.4-free": "chat",
  "muse-ember-1.1-free": "chat",
  "flint-v1.1-free": "chat",
  "nemotron-3.5-lightning-free": "chat"
};

// Offline metadata from OpenCode's catalog (models.opencode.ai/api.json) for the
// free models Zen's /models lists. Offered before Zen's list is first read and while
// it can't be: a model here that Zen stops giving free is offered until then, so it is
// kept to what Zen lists now.
export const bootstrapProvider = {
  "npm": "@ai-sdk/openai-compatible",
  "models": {
    "big-pickle": {
      "name": "Big Pickle",
      "cost": {
        "input": 0,
        "output": 0
      },
      "limit": {
        "context": 200000,
        "input": 160000,
        "output": 32000
      },
      "reasoning": true,
      "tool_call": true,
      "interleaved": {
        "field": "reasoning_content"
      },
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      }
    },
    "mimo-v2.6-flash-free": {
      "name": "MiMo-V2.6-Flash Free",
      "cost": {
        "input": 0,
        "output": 0
      },
      "limit": {
        "context": 200000,
        "output": 32000
      },
      "reasoning": true,
      "tool_call": true,
      "interleaved": {
        "field": "reasoning_content"
      },
      "modalities": {
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      }
    },
    "deepseek-v4.1-flash-free": {
      "name": "DeepSeek V4.1 Flash 1214 Free",
      "cost": {
        "input": 0,
        "output": 0
      },
      "limit": {
        "context": 200000,
        "output": 32000
      },
      "reasoning": true,
      "tool_call": true,
      "interleaved": {
        "field": "reasoning_content"
      },
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "reasoning_options": [
        {
          "type": "toggle"
        },
        {
          "type": "effort",
          "values": [
            "low",
            "high",
            "max"
          ]
        }
      ]
    },
    "iceman-free": {
      "name": "Iceman Free",
      "cost": {
        "input": 0,
        "output": 0
      },
      "limit": {
        "context": 262144,
        "output": 131072
      },
      "reasoning": true,
      "tool_call": true,
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      }
    },
    "nemotron-3.5-super-vl-free": {
      "name": "Nemotron 3.5 Super VL Free",
      "cost": {
        "input": 0,
        "output": 0
      },
      "limit": {
        "context": 1048576,
        "input": 1048576,
        "output": 131072
      },
      "reasoning": true,
      "tool_call": true,
      "interleaved": {
        "field": "reasoning_content"
      },
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "reasoning_options": [
        {
          "type": "effort",
          "values": [
            "none",
            "minimal",
            "low",
            "medium",
            "high",
            "xhigh"
          ]
        }
      ]
    },
    "hy4-flash-free": {
      "name": "Hy4 flash Free",
      "cost": {
        "input": 0,
        "output": 0
      },
      "limit": {
        "context": 1048576,
        "input": 983040,
        "output": 65536
      },
      "reasoning": true,
      "tool_call": true,
      "modalities": {
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "reasoning_options": [
        {
          "type": "effort",
          "values": [
            "none",
            "high"
          ]
        }
      ]
    },
    "subq-savant-1.4-free": {
      "name": "SubQ Savant 1.4 Free",
      "cost": {
        "input": 0,
        "output": 0
      },
      "limit": {
        "context": 4194304,
        "output": 4194304
      },
      "reasoning": true,
      "tool_call": true,
      "modalities": {
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "reasoning_options": [
        {
          "type": "effort",
          "values": [
            "low",
            "high",
            "max"
          ]
        }
      ]
    },
    "muse-ember-1.1-free": {
      "name": "Muse Ember 1.1 Free",
      "cost": {
        "input": 0,
        "output": 0
      },
      "limit": {
        "context": 1048576,
        "output": 270000
      },
      "reasoning": true,
      "tool_call": true,
      "modalities": {
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "reasoning_options": [
        {
          "type": "effort",
          "values": [
            "minimal",
            "low",
            "medium",
            "high",
            "xhigh",
            "max"
          ]
        }
      ]
    },
    "flint-v1.1-free": {
      "name": "Flint 1.1 Free",
      "cost": {
        "input": 0,
        "output": 0
      },
      "limit": {
        "context": 262144,
        "output": 262144
      },
      "reasoning": true,
      "tool_call": true,
      "interleaved": {
        "field": "reasoning_content"
      },
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      }
    },
    "nemotron-3.5-lightning-free": {
      "name": "Nemotron 3.5 Lightning Free",
      "cost": {
        "input": 0,
        "output": 0
      },
      "limit": {
        "context": 262144,
        "output": 262144
      },
      "reasoning": true,
      "tool_call": true,
      "interleaved": {
        "field": "reasoning_content"
      },
      "modalities": {
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      }
    }
  }
};

export function configModels(models) {
  return Object.fromEntries(
    Object.entries(models).map(([id, model]) => [
      id,
      {
        id,
        name: model.name,
        provider: { npm: model.api.npm, api: model.api.url },
        limit: model.limit,
        ...(model.tag ? { tag: model.tag } : {}),
        reasoning: model.capabilities.reasoning,
        tool_call: model.capabilities.toolcall,
        attachment: model.capabilities.attachment,
        modalities: {
          input: Object.keys(model.capabilities.input).filter(
            (key) => model.capabilities.input[key],
          ),
          output: Object.keys(model.capabilities.output).filter(
            (key) => model.capabilities.output[key],
          ),
        },
        cost: { input: 0, output: 0 },
        variants: model.variants,
        free: true,
      },
    ]),
  );
}
