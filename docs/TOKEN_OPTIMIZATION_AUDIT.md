# Token Optimization Audit — Phase 0 baseline (verified against code, 16 Dec 2026)

Method: source inspection of `showcase/tauri/sidecar/sidekick.mjs`, `tools.mjs`, `store.mjs`, `brain.mjs`,
`loopguard.mjs`, `lite.mjs`, `agentrun.mjs`, `@kenkaiiii/gg-agent` dist types, plus
`node bench/token-baseline.mjs` (deterministic, estimator `chars/3.6` = `approxTokens` in `store.mjs`).
The supplied report (`docs/token-consumption-report.md`, pre-existing uncommitted work) was treated as claims
to verify, not ground truth.

## Verified baseline (measured now, current code)

| Item | Report claim | Measured now | Verdict |
|---|---:|---:|---|
| Tool count sent per Classic call | ~78 | 67 in bench scope (`createTools`+browser+MCP); the real runtime payload observed 75 (adds `about_jarvis`, agents' tools; opt-in swarm still separate) | Approximately right; exact count is platform/helper dependent |
| Tool-schema cost per call | ~19,400 tokens (69.9k chars, pre-trim) | 67-tool bench pool: 50,123 wire chars ≈ **13,923 tokens**; real 75-tool runtime payload: 55,504 chars ≈ **15,418 tokens** | Right order of magnitude; exact report figure not reproduced (pool/serialization differences). Earlier draft measured `resolveToolSchema` alone, which returns parameters only and under-counted descriptions ≈3× — corrected after the runtime smoke exposed it |
| `draw` schema | 18,983 chars pre-trim | 15,188 wire chars ≈ 4,219 tokens (largest single tool) | Confirmed largest; near the report's pre-trim figure |
| System prompt | ~26.2k chars ≈ 7,300 tokens | Paragraph anchors measured: draw guidance 1,946 chars, agents 1,725, fill-in 1,510, skills 513, memory 559 | Plausible; full prompt not extracted (built at runtime from persona/second-brain) |
| History in long session | ~20,500 tokens | Code-confirmed mechanism: `requestBudget()` = min(120k, window×0.5); compaction trigger 75% | Mechanism confirmed; live session size is user data, not measured here |
| Greeting input | 57,484 tokens (one observed call) | Not reproduced (no provider call) | Treated as a real observed data point from `usage.jsonl`, not a derivable constant |

## Confirmed root causes (code evidence)

1. **Every Classic call carried every tool.** `makeAgent` passed the full `tools` array (except Lite's 9-tool
   subset); gg-agent re-sends schemas on every tool-loop iteration (up to `maxTurns: 24`).
2. **History (incl. tool results) is resent whole** subject only to `fitContext` (budget halving, old
   `read_window` collapse, image keep-last-3). Old live-state/memory blocks persist inside earlier user
   messages by design (cache stability) — `withLive` re-adds blocks for older messages too.
3. **Auxiliary calls per request:** skills-selection one-shot whenever skills enabled and catalog non-empty
   (even for "hi"); memory-learning pass at conversation end; fold (compaction) one-shot at 75% budget.
4. **Panel under-reporting confirmed:** `usageToday.tokens += in + cacheWrite + out` — `cacheRead` excluded.
5. **gg-agent already supports the fix hooks** and Jarvis wasn't using them: `resolveTool` (lazy executable
   loading; contract: resolver must append to the live `tools` array), `transformToolResult` (sync result
   post-processing), `maxToolResultChars`. Claude Code route does **not** support them (its bridge lists all
   tools `alwaysLoad` at session start) — verified in `claudecode.mjs`.
6. **Existing partial mitigations already present** (reused, not replaced): Lite mode (9 tools, 6 turns),
   `fitContext`, folding with archived raw turns (`archiveFolded`), loopguard repeat/no-progress stops,
   `shouldLearn` gating (≥5 successful tools), `pickFacts` relevance cap (16), worker type-scoped tool sets
   (`toolsFor` in agentrun), worker `trimRun` budget.

## Entry points audited

Classic `prompt()`/`makeAgent`/`transformContext`; Live (`livecall`/`livebrain`, full declarations — separate
cost model, left full); background agents + swarm workers (`agentrun.mjs`, `priorMessages: []`, type-scoped
tools, `finish` report ≤1,200 chars); side calls (`brain.mjs` `oneShot`: fold, memory, skill selection/learn).

## Baseline test status (before changes, dirty tree)

Working tree already contained uncommitted user WIP (26 files). `prompt.test.mjs` already failed on it
(draw-description rewrite in uncommitted `tools.mjs`); the same WIP makes `cardsize`, `deep`, `listcard`
fail. Those four failures are **pre-existing and untouched by this work** (see implementation doc).
