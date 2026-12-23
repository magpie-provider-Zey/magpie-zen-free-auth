import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SECOND_MS = 1000;
const DAY_MS = 24 * 60 * 60 * SECOND_MS;
const MAX_SAVED_MS = 7 * DAY_MS;
const MIN_COOLDOWN_MS = SECOND_MS;
// A 429 header can name the next 00:00 UTC (tens of thousands of seconds).
// Header-derived cooldowns are capped so one reply cannot park the account
// for the rest of the day; the no-header fallback stays at 00:00 UTC.
export const DEFAULT_MAX_COOLDOWN_MS = 15 * 60 * SECOND_MS;
const MAX_COOLDOWN_ENV = "ZEN_FREE_MAX_COOLDOWN_MS";
const UNIT_MS = { ms: 1, s: SECOND_MS, m: 60 * SECOND_MS, h: 60 * 60 * SECOND_MS, d: DAY_MS, w: 7 * DAY_MS };
const DURATION = /^(?:\d+(?:\.\d+)?\s*(?:ms|w|d|h|m|s)\s*)+$/i;
const DURATION_PART = /(\d+(?:\.\d+)?)\s*(ms|w|d|h|m|s)/gi;
const NUMBER = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;
const DEFAULT_IDENTITY = "public";

export function defaultCooldownFile() {
  return join(tmpdir(), "magpie-opencode-zen-free-cooldown.json");
}

// Zen's free allowance resets at 00:00 UTC each day (see provider.mjs).
export function nextUtcMidnight(now = Date.now()) {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
}

// The cap from options.maxCooldownMs, else ZEN_FREE_MAX_COOLDOWN_MS, else 15 min.
// Infinity means no cap (used for replies that are not recorded as a cooldown).
export function configuredMaxCooldownMs(options = {}, env = process.env) {
  for (const value of [options?.maxCooldownMs, env?.[MAX_COOLDOWN_ENV]]) {
    if (value === undefined || value === null || value === "") continue;
    const number = Number(value);
    if (number === Infinity || (Number.isFinite(number) && number > 0)) return number;
  }
  return DEFAULT_MAX_COOLDOWN_MS;
}

function headerValue(headers, name) {
  if (!headers) return undefined;
  if (typeof headers.get === "function") return headers.get(name) ?? undefined;
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === name) return headers[key];
  }
  return undefined;
}

function durationMs(text) {
  if (!DURATION.test(text)) return undefined;
  let total = 0;
  for (const match of text.matchAll(DURATION_PART)) {
    total += Number(match[1]) * UNIT_MS[match[2].toLowerCase()];
  }
  return Number.isFinite(total) ? total : undefined;
}

function headerUntil(kind, text, now) {
  const numeric = NUMBER.test(text) ? Number(text) : undefined;
  if (kind === "ms") {
    if (numeric !== undefined) return now + numeric;
    const duration = durationMs(text);
    if (duration !== undefined) return now + duration;
    const date = Date.parse(text);
    return Number.isNaN(date) ? undefined : date;
  }
  if (kind === "retry-after") {
    // RFC 9110: delta-seconds, or an HTTP-date. Duration forms are accepted too.
    if (numeric !== undefined) return now + numeric * SECOND_MS;
    const duration = durationMs(text);
    if (duration !== undefined) return now + duration;
    const date = Date.parse(text);
    return Number.isNaN(date) ? undefined : date;
  }
  // x-ratelimit-reset headers: epoch seconds/milliseconds, a duration, or a date.
  if (numeric !== undefined) {
    const magnitude = Math.abs(numeric);
    if (magnitude >= 1e12) return numeric;
    if (magnitude >= 1e9) return numeric * SECOND_MS;
    return now + numeric * SECOND_MS;
  }
  const duration = durationMs(text);
  if (duration !== undefined) return now + duration;
  const date = Date.parse(text);
  return Number.isNaN(date) ? undefined : date;
}

// When a 429 FreeUsageLimitError lets the next request through: the upstream
// header if one parses, else 00:00 UTC. Headers are checked in specificity order.
// A header that reaches past maxCooldownMs is cut to now + maxCooldownMs.
export function cooldownUntilFromHeaders(headers, now = Date.now(), options = {}) {
  const cap = now + configuredMaxCooldownMs(options);
  const candidates = [
    ["retry-after-ms", "ms"],
    ["retry-after", "retry-after"],
    ["x-ratelimit-reset", "reset"],
    ["x-ratelimit-reset-requests", "reset"],
    ["x-rate-limit-reset", "reset"],
  ];
  for (const [name, kind] of candidates) {
    const value = headerValue(headers, name);
    if (value === undefined || value === null) continue;
    const text = String(value).trim();
    if (!text) continue;
    const until = headerUntil(kind, text, now);
    if (Number.isFinite(until)) return Math.min(until, cap);
  }
  return nextUtcMidnight(now);
}

export function limitUntilFromHeaders(headers, now = Date.now(), options = {}) {
  const until = cooldownUntilFromHeaders(headers, now, options);
  return Math.max(Number.isFinite(until) ? until : 0, now + MIN_COOLDOWN_MS);
}

// Whether the reply's own Retry-After still agrees with the until that was
// recorded (within one second, for whole-second rounding). A reply with no
// Retry-After, or one whose Retry-After reaches past the cap (or disagrees
// with a more specific header like retry-after-ms), gets the recorded seconds
// written instead. An unparseable value is kept as it came.
export function retryAfterAgreesWith(headers, until, now = Date.now()) {
  const raw = headerValue(headers, "retry-after");
  const text = String(raw ?? "").trim();
  if (!text) return false;
  const parsed = headerUntil("retry-after", text, now);
  if (!Number.isFinite(parsed)) return true;
  return Number.isFinite(until) && Math.abs(parsed - until) <= SECOND_MS;
}

export function retryAfterSeconds(until, now = Date.now()) {
  const remaining = Math.ceil((Number(until) - now) / SECOND_MS);
  return Number.isFinite(remaining) && remaining > 0 ? remaining : 1;
}

// Saved file: { entries: { <identity>: until } }. The older shapes
// (a number, or { until }) are read as the default identity.
function readEntries(file, now) {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    const entries = {};
    if (typeof parsed === "number") {
      if (Number.isFinite(parsed) && parsed > now && parsed - now <= MAX_SAVED_MS) entries[DEFAULT_IDENTITY] = parsed;
      return entries;
    }
    if (parsed && typeof parsed === "object") {
      if (parsed.entries && typeof parsed.entries === "object") {
        for (const [key, until] of Object.entries(parsed.entries)) {
          if (Number.isFinite(until) && until > now && until - now <= MAX_SAVED_MS) entries[key] = until;
        }
      } else if (typeof parsed.until === "number") {
        if (Number.isFinite(parsed.until) && parsed.until > now && parsed.until - now <= MAX_SAVED_MS) entries[DEFAULT_IDENTITY] = parsed.until;
      }
    }
    return entries;
  } catch {
    // Missing, unreadable or corrupt state is the same as no cooldown.
    return {};
  }
}

function removeFile(file) {
  try {
    unlinkSync(file);
  } catch {
    // Already absent or not removable; the in-memory state is authoritative.
  }
}

function saveEntries(file, entries) {
  try {
    // `until` mirrors the default identity for older readers; `entries` carries
    // every identity.
    writeFileSync(file, JSON.stringify({ until: entries[DEFAULT_IDENTITY] ?? 0, entries }), "utf8");
  } catch {
    // Persistence is best effort; the cooldown still applies in this process.
  }
}

export function createCooldownGate(options = {}) {
  const clock = typeof options.now === "function" ? options.now : () => Date.now();
  const file = options.file === undefined ? defaultCooldownFile() : options.file;
  const persist = options.persist !== false && typeof file === "string" && file.length > 0;
  const identity = typeof options.identity === "string" && options.identity ? options.identity : DEFAULT_IDENTITY;
  const maxCooldownMs = configuredMaxCooldownMs(options);
  const capOptions = { maxCooldownMs };
  const entries = persist ? readEntries(file, clock()) : {};
  let saved = Object.keys(entries).length > 0;
  if (persist && !saved) removeFile(file);

  const keyOf = (who) => (typeof who === "string" && who ? who : identity);

  function state(who = identity) {
    const key = keyOf(who);
    const current = clock();
    let until = entries[key] ?? 0;
    if (until && until <= current) {
      until = 0;
      delete entries[key];
      if (saved) {
        if (Object.keys(entries).length === 0) {
          saved = false;
          removeFile(file);
        } else if (persist) {
          saveEntries(file, entries);
        }
      }
    }
    const active = until > current;
    return {
      active,
      until: active ? until : 0,
      now: current,
      remainingSeconds: active ? retryAfterSeconds(until, current) : 0,
    };
  }

  function noteLimit(headers, at = clock(), who = identity) {
    const key = keyOf(who);
    const next = limitUntilFromHeaders(headers, at, capOptions);
    entries[key] = next;
    saved = true;
    if (persist) saveEntries(file, entries);
    return { active: true, until: next, now: at, remainingSeconds: retryAfterSeconds(next, at) };
  }

  function clear(who = identity) {
    const key = keyOf(who);
    const had = saved || entries[key] !== undefined;
    delete entries[key];
    if (persist && had) {
      if (Object.keys(entries).length === 0) {
        saved = false;
        removeFile(file);
      } else {
        saveEntries(file, entries);
      }
    }
  }

  function blockedResponse(who = identity) {
    const current = state(who);
    if (!current.active) return null;
    const seconds = current.remainingSeconds;
    const when = new Date(current.until).toISOString();
    return new Response(
      JSON.stringify({
        type: "error",
        error: {
          type: "FreeUsageLimitError",
          message: `Free usage limit reached. Free models work in OpenCode. OpenCode Zen Free quota is exhausted; retry after ${when} (${seconds} second${seconds === 1 ? "" : "s"} remaining).`,
        },
      }),
      {
        status: 429,
        statusText: "Too Many Requests",
        headers: {
          "content-type": "application/json",
          "retry-after": String(seconds),
        },
      },
    );
  }

  return { identity, maxCooldownMs, now: clock, state, noteLimit, clear, blockedResponse };
}
