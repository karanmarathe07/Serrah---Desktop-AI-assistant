# Token Optimization Implementation

All nine priorities implemented additively on top of existing infrastructure. Default on for Classic
non-Claude-Code turns; `JARVIS_TOKEN_OPT=0` or `tokenOpt:false` restores previous behaviour (full tools,
full prompt, no context transforms). Lite mode and Live mode are intentionally unchanged. Committed on
`feat/skills-runtime` together with the pre-existing user WIP, which was preserved.

## Priority status

| Priority | Feature | Implementation status | Verification status | Measured impact |
|---|---|---|---|---|
| P0 | Dynamic Tool Registry | Implemented | Verified (unit + bench + runtime smoke) | Full pool 13,923→673 tokens (bench); runtime 75 tools 15,418→759 (5 tools) |
| P0 | Context Management Engine | Implemented (stale-live strip, old-result compression, working memory; folding reused) | Verified (unit + runtime path) | Removes duplicated live/memory copies from model-facing history; durable history untouched |
| P0 | Tool Result Compression | Implemented (gg transform hook, artifact store, `read_artifact`, screenshot dedup) | Verified (unit round-trip + runtime smoke) | Results >per-kind limits stored whole, compact copy sent; smoke: 27,423→6,162 chars |
| P1 | Modular System Prompt | Implemented (anchor-based capability paragraphs; core/safety never removed) | Verified (unit core-intact + runtime smoke) | Up to ≈1,580 tok/turn removable on non-matching turns; smoke greeting dropped 994 tok |
| P1 | Adaptive Agent Loop | Partially implemented (per-complexity `maxTurns` + existing loopguard/recovery reused) | Verified (unit budgets; loopguard suite) | Call caps 4/8/16/24 by complexity |
| P1 | Intelligent Memory Retrieval | Implemented (`rankFacts`: idf overlap + recency + preference, near-dup suppression; trivial-turn aux-call skips) | Verified (unit) | Same 16-fact cap, better picks; no aux call for greetings |
| P2 | Swarm Context Isolation | Partially implemented (workers already brief-scoped; added artifact compression + `read_artifact`; no worker tool-gating) | Verified (existing swarm suites pass) | Worker results bounded; coordinator still gets bounded `finish` reports only |
| P2 | Token Budget Manager | Partially implemented (profiles wired to caps/strip behaviour; per-provider priors; `calibrate()` API present but not auto-wired — provider payload char counts aren't directly observable) | Verified (unit) | Profiles: Balanced/Quota Saver/Performance/Extended |
| P2 | Accurate Token Analytics | Implemented (panel total now includes cached reads + shows cached separately; `usage.jsonl` gains profile/route/context diagnostics; router decision in execution trace) | Verified (panelpages + suites) | Panel no longer under-reports by excluding cacheRead |

Status labels per spec. "Code existence alone is not proof" — the Verified column points at tests/bench above.
The local-provider end-to-end smoke (`bench/token-smoke.mjs`) passes; real-provider end-to-end numbers remain
unverified (see benchmark doc).

## Files

New: `showcase/tauri/sidecar/toolregistry.mjs` (registry, router, discovery tools, pool/resolveTool),
`contextengine.mjs`, `toolresult.mjs` (artifact store + compression), `promptmodules.mjs`,
`memoryrank.mjs`, `tokenbudget.mjs`, `bench/token-baseline.mjs`, `bench/token-smoke.mjs`, `test/tokenopt.test.mjs`, this doc set.

Modified (surgical): `sidekick.mjs` (imports, pool wiring after `guardTools`, route computation + rebuild
checks, `makeAgent` gated tools/hooks/adaptive turns/context assembly, modular `system()`, `rankFacts` in
livePrompt, trivial-turn guards for skill-selection and memory pass, accurate `usageToday` + panel state,
usage diagnostics, router trace record, config defaults `tokenOpt/tokenProfile`), `agentrun.mjs` (worker
artifact compression + `read_artifact`), `showcase/panel/panel.js` (usage line: total processed + cached),
tests `agentrun/e2e-classic/secondbrain` (expectations for new tool / prompt composition).

## Preserved functionality

Classic and Live modes, personalities (persona text untouched, safety core never module-dropped), voice,
browser/desktop tools (all reachable: routed, discovered, or resolved by name), Gmail/MCP/Google tools,
skills runtime/discovery, dependency management, recovery journal/checkpoints, self-learning gates, scheduling,
swarm (experimental flag unchanged), all providers incl. custom OpenAI-compatible endpoints, conversations and
memories on disk (transforms are copy-only), permissions (gating/activation changes visibility only; every
tool's own `safety.mjs` checks still run; artifact/retrieved text is labelled untrusted).

## Known limitations / unverified

- Real-provider T01–T25 runs and Tauri desktop build: not performed here (no credentials/quota; build is long).
  `npm run build` (sidecar bundle) passes. The runtime smoke uses a deterministic fake local provider, so it
  proves wiring/execution/byte reductions but not real-model schema adherence, latency or answer quality.
- Claude Code route keeps full tool listing (bridge limitation, verified in `claudecode.mjs`); fallback logged
  as `tool_route_fallback`. Live mode keeps full declarations/prompt by design (voice follow-ups need instant tools).
- Router is deterministic rules + context only (no LLM classifier, by design); misses recover via
  `discover_tools`/`activate_tool`/`resolveTool`, at the cost of extra calls when it happens.
- Adaptive budgets are set per turn at agent build; mid-run budget *expansion* is not supported by gg-agent's
  hard `maxTurns` (complex classification grants 24).
- `draw` schema not split: provider flat-schema constraint + existing tests assert one flat schema; instead
  `draw` is only routed in when drawing/desktop turns need it.
- Per-request diagnostics are in `usage.jsonl` (estimates labelled) and the execution trace router row; the
  panel itself shows only the corrected totals (minimal UI preserved).
- Pre-existing failures untouched: `prompt/cardsize/deep/listcard` tests fail on the tree's uncommitted
  draw-description rewrite (present before this work).

## Rollback

Set `JARVIS_TOKEN_OPT=0` (env) or `tokenOpt:false`; restart the sidecar. No data migration: artifacts under
`Data/artifacts/` are inert files. Revert commits/files above to remove code. Panel cached token total is
independent and may be kept either way.
