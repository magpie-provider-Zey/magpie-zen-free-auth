import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SECOND_MS = 1000;
const DAY_MS = 24 * 60 * 60 * SECOND_MS;
const MAX_SAVED_MS = 7 * DAY_MS;
const MIN_COOLDOWN_MS = SECOND_MS;
const UNIT_MS = { ms: 1, s: SECOND_MS, m: 60 * SECOND_MS, h: 60 * 60 * SECOND_MS, d: DAY_MS, w: 7 * DAY_MS };
const DURATION = /^(?:\d+(?:\.\d+)?\s*(?:ms|w|d|h|m|s)\s*)+$/i;
const DURATION_PART = /(\d+(?:\.\d+)?)\s*(ms|w|d|h|m|s)/gi;
const NUMBER = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;

export function defaultCooldownFile() {
  return join(tmpdir(), "magpie-opencode-zen-free-cooldown.json");
}

// Zen's free allowance resets at 00:00 UTC each day (see provider.mjs).
export function nextUtcMidnight(now = Date.now()) {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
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
export function cooldownUntilFromHeaders(headers, now = Date.now()) {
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
    if (Number.isFinite(until)) return until;
  }
  return nextUtcMidnight(now);
}

export function limitUntilFromHeaders(headers, now = Date.now()) {
  const until = cooldownUntilFromHeaders(headers, now);
  return Math.max(Number.isFinite(until) ? until : 0, now + MIN_COOLDOWN_MS);
}

export function retryAfterSeconds(until, now = Date.now()) {
  const remaining = Math.ceil((Number(until) - now) / SECOND_MS);
  return Number.isFinite(remaining) && remaining > 0 ? remaining : 1;
}

function loadSaved(file, now) {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    const until = typeof parsed === "number" ? parsed : parsed?.until;
    if (Number.isFinite(until) && until > now && until - now <= MAX_SAVED_MS) return until;
  } catch {
    // Missing, unreadable or corrupt state is the same as no cooldown.
  }
  return 0;
}

function removeFile(file) {
  try {
    unlinkSync(file);
  } catch {
    // Already absent or not removable; the in-memory state is authoritative.
  }
}

function saveFile(file, until) {
  try {
    writeFileSync(file, JSON.stringify({ until }), "utf8");
  } catch {
    // Persistence is best effort; the cooldown still applies in this process.
  }
}

export function createCooldownGate(options = {}) {
  const clock = typeof options.now === "function" ? options.now : () => Date.now();
  const file = options.file === undefined ? defaultCooldownFile() : options.file;
  const persist = options.persist !== false && typeof file === "string" && file.length > 0;
  let until = persist ? loadSaved(file, clock()) : 0;
  let saved = until > 0;
  if (persist && !until) removeFile(file);

  function state() {
    const current = clock();
    if (until && until <= current) {
      until = 0;
      if (saved) {
        saved = false;
        removeFile(file);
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

  function noteLimit(headers, at = clock()) {
    const next = limitUntilFromHeaders(headers, at);
    until = next;
    saved = true;
    if (persist) saveFile(file, next);
    return { active: true, until: next, now: at, remainingSeconds: retryAfterSeconds(next, at) };
  }

  function clear() {
    const had = saved || until !== 0;
    until = 0;
    saved = false;
    if (persist && had) removeFile(file);
  }

  function blockedResponse() {
    const current = state();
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

  return { state, noteLimit, clear, blockedResponse };
}
