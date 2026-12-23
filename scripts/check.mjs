#!/usr/bin/env node
// Static shape check for the OpenCode Zen Free private fork. Exit 0 only when
// every check passes; prints CHECK_OK at the end.

import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8")
const exists = (rel) => existsSync(path.join(ROOT, rel))
const problems = []
const fail = (msg) => problems.push(msg)

const pkg = JSON.parse(read("package.json"))
for (const f of ["name", "version", "type", "main", "exports", "license", "engines", "magpie", "author"]) if (!pkg[f]) fail(`package.json 缺 ${f}`)
if (pkg.name !== "@magpie-community/opencode-zen-free-auth") fail(`name 被改了：${pkg.name}`)
if (!/^0\.1\.36-local\.\d{8}-r\d+$/.test(pkg.version)) fail(`version 不合规范：${pkg.version}`)
if (pkg.type !== "module") fail("type 必须是 module")
if (!pkg.engines?.node) fail("缺 engines.node")
if (pkg.magpie?.name !== "OpenCode Zen Free") fail(`magpie.name=${pkg.magpie?.name}`)
if (typeof pkg.magpie?.icon !== "string" || !pkg.magpie.icon.startsWith("data:image/")) fail("magpie.icon 必须是 data:image/ data URI")
if (pkg.magpie?.maxConcurrency !== 2) fail(`magpie.maxConcurrency=${pkg.magpie?.maxConcurrency}`)
for (const s of ["test", "check", "doctor", "probe"]) if (!pkg.scripts?.[s]) fail(`缺 scripts.${s}`)
const mustFiles = ["index.mjs", "opencode.mjs", "opencode2.mjs", "provider.mjs", "cooldown.mjs", "echo.mjs", "errors.mjs", "redact.mjs", "models.mjs", "stream.mjs", "tool-response.mjs", "assets", "docs", "scripts", "tests", "README.md", "CHANGELOG.md", "NOTICE.md", "PROVENANCE.md", "ERROR-CODES.md", "AGENTS.md", "LICENSE", "registry-entry.json"]
for (const f of mustFiles) if (!pkg.files?.includes(f)) fail(`files 缺 ${f}`)
for (const f of mustFiles) if (!exists(f)) fail(`仓库缺文件 ${f}`)
for (const f of ["docs/protocol.md", "assets/icon.svg", "scripts/check.mjs", "scripts/doctor.mjs", "scripts/probe-live.mjs"]) if (!exists(f)) fail(`缺 ${f}`)

const reg = JSON.parse(read("registry-entry.json"))
if (reg.package !== pkg.name) fail("registry-entry.package 与 package.json 不一致")
if (JSON.stringify(reg.providers) !== JSON.stringify(["opencode-zen-free"])) fail("registry-entry.providers 不对")
if (!reg.summary?.zh || !reg.summary?.en) fail("registry-entry 缺 summary.zh/en")

const readme = read("README.md")
if (!readme.includes("assets/icon.svg")) fail("README.md 未引用 assets/icon.svg")
const stale = [/\b20\d\d-\d\d-\d\d\b/, /实测/, /测试通过/, /当前/, /待上游/]
for (const re of stale) { const m = readme.match(re); if (m) fail(`README.md 含过期文案：${m[0]}`) }
for (const id of ["big-pickle", "deepseek-v4.1-flash-1214", "iceman-free", "nemotron-3.5-super-vl-free", "hy4-flash-free", "subq-savant-1.4-free", "muse-ember-1.1-free", "flint-v1.1-free", "nemotron-3.5-lightning-free", "mimo-v2.6-flash-free"]) {
  if (!readme.includes(id)) fail(`README.md 模型表缺 ${id}`)
}

const targets = []
for (const dir of [".", "scripts", "tests"]) {
  const base = path.join(ROOT, dir)
  if (!existsSync(base)) continue
  for (const name of readdirSync(base)) {
    if (!name.endsWith(".mjs")) continue
    if (dir === "tests" && dir !== ".") { /* tests handled below */ }
    targets.push(dir === "." ? name : `${dir}/${name}`)
  }
}
for (const rel of targets) {
  const r = spawnSync(process.execPath, ["--check", path.join(ROOT, rel)], { encoding: "utf8" })
  if (r.status !== 0) fail(`node --check 失败：${rel}`)
}
const testFiles = readdirSync(path.join(ROOT, "tests")).filter((n) => n.endsWith(".test.mjs"))
if (testFiles.length < 4) fail(`tests 下测试文件只有 ${testFiles.length} 个`)

const provider = await import(pathToFileURL(path.join(ROOT, "provider.mjs")).href)
const models = await import(pathToFileURL(path.join(ROOT, "models.mjs")).href)
const echo = await import(pathToFileURL(path.join(ROOT, "echo.mjs")).href)
const cooldown = await import(pathToFileURL(path.join(ROOT, "cooldown.mjs")).href)
const errors = await import(pathToFileURL(path.join(ROOT, "errors.mjs")).href)
const redact = await import(pathToFileURL(path.join(ROOT, "redact.mjs")).href)
for (const [name, fn] of [["normalizeServedModelResponse", echo.normalizeServedModelResponse], ["rewriteModelJsonText", echo.rewriteModelJsonText], ["createCooldownGate", cooldown.createCooldownGate], ["classifyErrorResponse", errors.classifyErrorResponse], ["redactText", redact.redactText], ["buildModels", models.buildModels], ["configModels", models.configModels], ["mergeModelTag", models.mergeModelTag], ["limitSaid", provider.limitSaid], ["guardStreamIdle", provider.guardStreamIdle]]) {
  if (typeof fn !== "function") fail(`缺导出函数 ${name}`)
}
if (provider.default?.id !== "opencode-zen-free") fail(`default.id=${provider.default?.id}`)

const server = await provider.default.server({}, { baseURL: "https://fixture.invalid/v1", cooldownFile: null })
const cfg = {}
await server.config(cfg)
const cfgModels = cfg.provider?.["opencode-zen-free"]?.models ?? {}
if (Object.keys(cfgModels).length === 0) fail("config 模型表为空")
const alnum = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "")
for (const [id, m] of Object.entries(cfgModels)) {
  if (m.id !== id) fail(`模型 ${id} id 不一致`)
  if (typeof m.name !== "string" || !m.name.trim()) fail(`模型 ${id} 缺 name`)
  if (!alnum(m.name).includes(alnum(id))) fail(`模型 ${id} 显示名 ${m.name} 未含公开 id 字母数字（前端会追加 raw id）`)
  if (/^(zai|zaicoding)_/.test(id)) fail(`模型 ${id} 公开 id 带厂商前缀`)
  if (!/^[a-z0-9][a-z0-9.\-]*$/.test(id)) fail(`模型 ${id} 公开 id 不是干净 slug`)
  if (m.limit?.context >= 1_000_000) {
    if (m.limit.context !== 1_000_000) fail(`模型 ${id} >=1M 未归一`)
    if (m.tag) fail(`模型 ${id} >=1M 不应有 tag`)
  } else if (m.limit?.context > 0) {
    const want = `${Math.round(m.limit.context / 1000)}K`
    if (!String(m.tag ?? "").startsWith(want)) fail(`模型 ${id} tag 应以 ${want} 开头，实际 ${m.tag}`)
  }
  if (m.tag && m.tag.length > 16) fail(`模型 ${id} tag 超 16 字`)
  if (!m.provider?.api) fail(`config 模型 ${id} 缺 provider.api`)
}
for (const [id, m] of Object.entries(models.bootstrapProvider.models)) {
  const publicId = models.publicIdOf(id)
  if (!cfgModels[publicId]) fail(`bootstrap 模型 ${id}（公开 ${publicId}）不在 config 表里`)
}
// Renamed models: public id differs from raw; raw stays api.id and a request alias.
for (const [rawId, publicId] of Object.entries(models.PUBLIC_IDS)) {
  const built = models.buildModels([rawId], models.bootstrapProvider, models.bootstrapProtocols, "https://fixture.invalid/v1")[publicId]
  if (!built) { fail(`PUBLIC_IDS ${rawId} → ${publicId} 未出现在 buildModels 结果里`); continue }
  if (built.api?.id !== rawId) fail(`模型 ${publicId} 的 api.id 应为 raw id ${rawId}，实际 ${built.api?.id}`)
  if (built.id !== publicId) fail(`模型 ${publicId} id 不一致`)
  if (!alnum(built.name ?? "").includes(alnum(publicId))) fail(`模型 ${publicId} 显示名 ${built.name} 未含公开 id 字母数字`)
  if (models.apiIdOf(publicId) !== rawId) fail(`apiIdOf(${publicId}) 应回 raw id ${rawId}`)
  if (models.apiIdOf(rawId) !== rawId) fail(`apiIdOf(${rawId}) 应保持 ${rawId}`)
  if (new Set(Object.values(models.PUBLIC_IDS)).size !== Object.keys(models.PUBLIC_IDS).length) fail("PUBLIC_IDS 有公开 id 重名")
}
if (models.PUBLIC_IDS["deepseek-v4.1-flash-free"] !== "deepseek-v4.1-flash-1214") fail("deepseek 公开 id 不是模型实验室指纹核定的 deepseek-v4.1-flash-1214")
const merged = models.mergeModelTag("131K", "很长很长的标签名称测试")
if (merged.length > 16) fail("mergeModelTag 超 16")
if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(merged)) fail("mergeModelTag 产生孤立代理对")

const text = read("provider.mjs")
for (const marker of ["CATALOG_TTL_MS", "cachedModels", "guardStreamIdle", "classifyErrorResponse", "headerTimeoutMs", "REMOTE_BYTES", "quotaLike"]) {
  if (!text.includes(marker)) fail(`provider.mjs 缺标记 ${marker}`)
}
if (!read("cooldown.mjs").includes("DEFAULT_IDENTITY")) fail("cooldown.mjs 缺 DEFAULT_IDENTITY")

if (problems.length) {
  console.error(`FAIL ${problems.length} 项：`)
  for (const p of problems) console.error(`  - ${p}`)
  process.exit(1)
}
console.log("CHECK_OK")
