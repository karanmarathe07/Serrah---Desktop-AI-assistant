# Token Benchmark Results

Reproduce: `cd showcase/tauri/sidecar && node bench/token-baseline.mjs [--json]` (no provider calls).
Estimator: chars/3.6 (the app's `approxTokens`). Full **bench pool** measured: 67 tools, 50,123 wire chars ≈
**13,923 tokens/call** — the live app also carries `about_jarvis`, agents' tools and opt-in swarm, and its real
75-tool request payload measured 55,504 chars ≈ **15,418 tokens**. See the measurement note below and the audit
for the report's 19,400 claim.

**Measurement note (corrected 16 Dec).** gg-ai's `resolveToolSchema(t)` returns only the *parameters* schema;
the provider also receives each tool's name and description. An earlier draft of these numbers measured only
the parameters, under-reporting schema cost ≈3×. Every number below now counts the full wire object
`{type:'function', function:{name, description, parameters}}`; the runtime smoke's log estimate (759) matches
the captured request payload (760) to rounding.

## Measured (local, deterministic — schema tokens per call)

| Scenario | Before (67-tool bench pool) | After (routed) | Schema-token reduction |
|---|---:|---:|---:|
| T01 Greeting "Hi" | 13,923 | 673 (discovery core only) | −95% |
| T02 Knowledge question | 13,923 | 1,141 (research) | −92% |
| T04 Gmail read | 13,923 | 1,849 (gmail+mcp) | −87% |
| T05 Gmail follow-up "Read the next one" | 13,923 | 1,849 (context retained) | −87% |
| T06 Browser open+search | 13,923 | 4,034 (browser+research) | −71% |
| T10 PowerPoint request | 13,923 | 1,719 (office+mcp; creation itself runs via a maker agent, existing design) | −88% |
| T21 Unloaded-capability request | 13,923 | 2,290 (files+office+mcp, complex) | −84% |

Runtime payload check (real 75-tool set): 15,418 tokens before routing → 760 on the greeting turn (−95%).

Prompt-module savings when categories don't need them (measured paragraph sizes): draw guidance ≈541 tokens,
agents paragraph ≈479, fill-in ≈419, skills guide ≈143 — removed only per routed turn, core/safety intact
(unit-tested).

These are schema-side numbers only. End-to-end input totals also include system prompt, history and live
blocks; the context engine reduces the latter two on the model-facing copy (stale live copies, old results).
**No real-provider run was performed in this environment** (no credentials/quota exercised), so the report's
57,484-token greeting and the acceptance targets in the spec are *not* re-verified end-to-end — mark: unverified.

## End-to-end runtime smoke (real sidecar, fake local model)

Reproduce: `cd showcase/tauri/sidecar && node bench/token-smoke.mjs` (≈3 s; add `--keep` to inspect the
request log). It spawns the real `sidekick.mjs` exactly as the app does (stdio JSON protocol, throwaway
HOME/`JARVIS_DATA_DIR`, local OpenAI-compatible server; no network, no real keys), drives real voice turns,
and inspects the provider payloads, `usage.jsonl`, activity log and artifact store.

| What was checked | Observed |
|---|---|
| Greeting tool schemas | 5 visible (core + discovery), 759 estimated / 760 wire tokens; no draw/browser/read_file |
| Greeting system prompt | draw + agents paragraphs dropped (`prompt_modules`, 994 tokens saved); `Security:` intact |
| File turn routing | `read_file` visible (10 tools, 1,332 wire tokens); tool executes; 27,423-char result → 6,162 chars sent (77.5% smaller), artifact `c3f2b8affd900c72`; original kept whole on disk |
| Hidden tool resolution | greeting exposed 5 tools without `read_file`; a model-emitted `read_file` call still executed through `resolveTool` (`tool_activated` logged), and the live list grew to 6 on the follow-up call |
| Diagnostics | `usage.jsonl` carries `route`, `toolSig`, `profile`, estimated `context` and usage (cacheRead field present; 0 with the fake provider); logs carry `tool_route`, `prompt_modules`, `result_compressed`, `tool_activated` |
| Rollback (`JARVIS_TOKEN_OPT=0`) | 75 tools, 15,418 wire tokens, and the full system prompt (draw paragraph present); usage records `route:null`, `toolSig:null` |

The bench's greeting (673) measures the 4-tool bench pool; the live app also ships `about_jarvis`, which is
why the runtime greeting is 5 tools and 759–760 tokens. Scope: the model is a deterministic fake provider, so
this proves wiring, routing, execution and byte-level reductions — not schema adherence, latency or answer
quality of a real model.

## T01–T25 status

Mocked = covered by unit/existing tests with fake tools/agents. Real = needs a live provider/browser/app.

| ID | Scenario | Mocked | Real provider |
|---|---|---|---|
| T01 | Greeting | ✅ bench (673 tok, 4 tools) + runtime smoke (5 tools, 759–760 tok, no aux calls) | unverified |
| T02 | Knowledge question | ✅ routed research | unverified |
| T03 | Follow-up context | ✅ tokenopt follow-up routing | unverified |
| T04/T05 | Gmail + follow-up | ✅ routing retains gmail/mcp | unverified (needs Gmail connection) |
| T06 | Browser navigation/search | ✅ routing; browser.test passes | unverified |
| T07 | Form with exact word limit | ✅ existing form-constraints tests pass | unverified |
| T08 | Missing browser element recovery | ✅ loopguard/browser tests pass | unverified |
| T09 | Repeated scrolling detection | ✅ loopguard + e2e CP-7 pass | unverified |
| T10 | Create PowerPoint | ✅ routed; swarm-worker creates .pptx (mocked IPC) | unverified |
| T11 | Large document analysis | ⚠️ read ranges exist; runtime smoke compresses 27,423→6,162 chars and keeps the original | unverified |
| T12/T13 | Shell command + recovery | ✅ loopguard/execution tests pass | unverified |
| T14 | Install+execute skill | ✅ skills tests pass; selection call skipped only for trivial turns | unverified |
| T15 | Multiple tool categories | ✅ bench broad-task expansion test | unverified |
| T16 | Long-term memory retrieval | ✅ memoryrank tests (relevance, dedupe) | unverified |
| T17 | Resume interrupted task | ✅ recovery tests pass (unchanged path) | unverified |
| T18 | Multi-agent swarm | ✅ swarm/swarm-worker tests pass | unverified |
| T19 | Switch models mid-conversation | ✅ agent-rebuild path unchanged; route sig rebuild added | unverified |
| T20 | Live mode task | ✅ e2e-live/livebrain pass (Live keeps full tools/prompt by design) | unverified |
| T21 | Discover unloaded tool | ✅ tokenopt discovery/activation; runtime smoke executed a gated-out `read_file` via `resolveTool` | unverified |
| T22 | Malicious tool-output instructions | ✅ existing safety rules unchanged; compressed/artifact text labelled untrusted | unverified |
| T23 | Retrieve original compressed result | ✅ tokenopt artifact round-trip; runtime smoke stored the full 27,423-char original under the referenced id | unverified |
| T24 | Continue after compaction | ✅ store fold tests pass (unchanged) | unverified |
| T25 | Cancel during tool execution | ✅ existing abort paths/tests pass | unverified |

## Tests run (this change)

- New: `test/tokenopt.test.mjs` — passes.
- New: `bench/token-smoke.mjs` (end-to-end: real sidecar + fake local provider) — passes: routing, prompt
  module filtering, compression + artifact, hidden-tool resolution, usage/log diagnostics, rollback switch.
- Full sidecar suite (`node test/run.mjs --keep-going`): all pass except `prompt`, `cardsize`, `deep`,
  `listcard` — **pre-existing failures** from the uncommitted draw-description rewrite already in the tree
  before this work (verified: `prompt.test` failed before any edits here; this work did not modify `tools.mjs`).
- `npm run build` (sidecar bundle): passes. Tauri desktop build: not run (unverified).
