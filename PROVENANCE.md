# Provenance

This repository is an independent private fork maintained under the GitHub organization
[magpie-provider-Zey](https://github.com/magpie-provider-Zey). It no longer follows upstream
updates automatically; this repository is the source of truth.

- Upstream origin (baseline import, commit 1): github:magpie-community/plugins packages/zen-free @ 0.1.36 (`fbdcba9`)
- Local patch set before this fork (commit 2): `opencode-zen-free-auth-0.1.36-to-local` (`c38d021`)
- Local polish (commit 3): 2026-12-23, against the magpie plugin standards (catalog cache, SSE safety net, error classes, per-identity cooldown, 1M/K context)
- Current package: `@magpie-community/opencode-zen-free-auth` 0.1.36-local.20261224-r4, repo `github:magpie-provider-Zey/magpie-zen-free-auth`
- Upstream test archive: `tests/upstream/` (node:test, `*.upstream.mjs`, not run by `node --test`)
- Offline test suite: `node --test` (offline unit tests; no network, no credentials)
- Live acceptance: not run from this repository; the magpie 3426 shim `/v1/models` is checked by `scripts/probe-live.mjs --live`
- Maintainer: Zey0829 (org member)
