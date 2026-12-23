#!/usr/bin/env node
// Offline read-only health check. Never fetches, never reads credentials.

import { readFileSync, existsSync } from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"))
const provider = await import(pathToFileURL(path.join(ROOT, "provider.mjs")).href)
const models = await import(pathToFileURL(path.join(ROOT, "models.mjs")).href)

const issues = []
const nodeMajor = Number(process.versions.node.split(".")[0])
if (nodeMajor < 22) issues.push(`Node ${process.versions.node} 低于要求（>=22）`)
if (!String(pkg.magpie?.icon ?? "").startsWith("data:image/")) issues.push("magpie.icon 不是 data URI")
if (!existsSync(path.join(ROOT, "assets/icon.svg"))) issues.push("缺 assets/icon.svg")
if (pkg.magpie?.maxConcurrency !== 2) issues.push("maxConcurrency 不是 2")

let ids = []
try {
  const server = await provider.default.server({}, { baseURL: "https://fixture.invalid/v1", cooldownFile: null })
  const cfg = {}
  await server.config(cfg)
  ids = Object.keys(cfg.provider?.["opencode-zen-free"]?.models ?? {})
} catch (e) {
  issues.push(`config 生成失败：${e?.message ?? e}`)
}
if (ids.length === 0) issues.push("config 模型表为空")

const result = {
  ok: issues.length === 0,
  package: pkg.name,
  version: pkg.version,
  runtime: { node: process.versions.node, platform: process.platform },
  provider: "opencode-zen-free",
  models: { count: ids.length, ids },
  options: {},
  scripts: Object.keys(pkg.scripts ?? {}),
  assets: ["assets/icon.svg"],
  issues,
}
console.log(JSON.stringify(result, null, 2))
process.exit(result.ok ? 0 : 1)
