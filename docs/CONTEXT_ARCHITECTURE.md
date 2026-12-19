# Context Architecture (after token optimization)

Five layers, assembled per model call. Durable storage (session files, folded archive, memory.json,
recovery checkpoint, artifacts) is never mutated by assembly — every transform works on the model-facing copy.

| Layer | Source | Sent when | Code |
|---|---|---|---|
| Core | identity, reply style, operating rules, safety paragraph, persona (last), current request | always | `stablePrompt()` + `system()` in sidekick.mjs; droppable paragraphs handled by `promptmodules.mjs` |
| Recent conversation | newest exchanges verbatim | always (subject to `fitContext` hard budget) | `store.mjs fitContext` |
| Working memory | objective (newest request), tools in play, recent errors — extracted deterministically | only when work is in flight (errors, or assistant turns since newest request) | `contextengine.mjs workingMemory()` appended to newest user message |
| Long-term memory | facts/commitments/agents/jobs/skills index picked for this request | newest live block only; stale copies stripped from older messages (profile permitting) | `memoryrank.mjs rankFacts` → `livePrompt()`; `contextengine.stripStaleLive` |
| Artifacts | full tool outputs/screenshots on disk under `Data/artifacts/` (chat) or `<agent>/.artifacts/` (workers) | referenced by id in compressed results; retrieved in ranges | `toolresult.mjs createArtifactStore`, `read_artifact` tool |

## Flow per Classic turn

1. `prompt()` routes the turn (`toolregistry.routeIntent` + `recentRouteCtx()` from the saved session:
   last user text, recent tool names → active categories). News/system/intro turns are unrouted (full set).
2. `readyAgent()` rebuilds the agent iff the route signature (complexity + categories) changed.
3. `makeAgent()` builds with the routed visible array bound live (`toolPool.bindLive`), gg-agent
   `resolveTool` + `transformToolResult` hooks, and adaptive `maxTurns` (`tokenbudget.callBudget`).
   Claude Code route and Lite keep their existing full/subset behaviour (fallback logged).
4. Per call: `fitContext` (existing hard budget) → `withLive` (existing fresh newest block) →
   `assembleContext` (strip stale live copies per profile; compress pre-current-request tool results;
   working-memory note) → provider.
5. Compaction remains the existing folding path (summary merged incrementally, raw turns archived);
   `contextengine.foldPreserve` extracts ids/artifact refs deterministically. Nothing is deleted to save tokens.

## Budgets (expandable targets, not hard cuts of the current exchange)

Complexity is router-derived (conversation/simple/standard/complex). History caps (`tokenbudget`):
conversation 4k, simple 8k, standard 16k, complex 32k, extended unbounded — scaled by profile
(Quota Saver ×0.5, Performance ×1.25, Extended ×2.5 and no old-result compression), always also bounded by
the existing provider-window budget (`requestBudget()` = min(120k, window×0.5)) and never compressing
results from the current request. Call budgets: 4 / 8 / 16 / 24.

## Profiles (`tokenProfile` setting or `JARVIS_TOKEN_PROFILE`)

Balanced (default: strip stale live, compress old results) · Quota Saver (halved caps) ·
Performance (keeps stale live copies for prompt-cache prefix stability; caps ×1.25) ·
Extended Context (caps ×2.5, no old-result compression). Switching profile/model never loses the conversation:
the agent rebuilds from saved messages. Estimated tokens use conservative per-provider priors
(`tokenbudget.PRIORS`); provider-reported usage remains the accounting truth.

## Rollback

`JARVIS_TOKEN_OPT=0` env, or `tokenOpt: false` in settings: full tool set, full prompt, no context-engine
transforms, old `pickFacts`, old aux-call behaviour. Panel total then still includes cached reads (that fix
is independent and kept). No data migration is involved in either direction.
