# Serrah token-consumption audit

## Follow-up fixes

After this audit, the router gained plural email/agent and browser-name recognition, and form requests select browser and desktop tools. Unchanged live memory is now carried in the newest block when older blocks are stripped. The last-call input estimate counts the system once, includes selected schemas, and explicitly excludes image tokens and provider-specific framing; automatic calibration from the incomplete character count was removed. Auxiliary provider usage is recorded separately and included in the daily displayed total. The agent library's budget-extension hook now uses loop-guard outcomes and requires recent progress. A terminal budget stop is surfaced to the user. Newly activated capabilities trigger a task-prompt refresh. Old window results are passed to reversible compression, and error-bearing results avoid the generic result cap.

The local fake-provider smoke verifies unchanged memory on a second turn, prompt refresh after hidden-tool activation, and seventeen distinct reads across a sixteen-call initial budget. Focused token, store, loop-guard and Classic end-to-end tests pass. The browser test passes with live Chrome launch skipped in this sandbox. Real-provider accounting and task correctness remain unverified. Full `npm run build` cannot start Git Bash in this sandbox; a direct esbuild bundle of the sidecar succeeds. This section supersedes the corresponding pre-fix findings below; historical measurements remain unchanged.

The subsequent full keep-going suite completed successfully on 2026-12-16 after hard-link fallbacks and draw-description test updates. Symlink cases and live Chrome launch were skipped by sandbox permissions; two shell-open cases were skipped on Windows. `npm run build` now passes via the Node-based sidecar bundler. The Tauri desktop build and real-provider tests have not been verified.

Date: 2026-12-16. This is a partial empirical audit; unexecuted live tasks and unavailable numbers are explicitly unverified. No production account data was used.

## Method and comparability

The original figures are historical claims in `docs/token-consumption-report.md`; the 6,381 previous-optimized greeting is the supplied earlier wire estimate. Neither was recaptured here under equivalent conditions. Current runtime uses `node bench/token-smoke.mjs --keep` with a real sidecar, throwaway data and a deterministic local fake OpenAI-compatible server. Runtime sizes below are JSON-character estimates divided by 3.6, not actual tokens. System/content lengths and serialized JSON have different escaping and framing, so component estimates need not add exactly. The fake server returns fixed fabricated usage numbers; they must not be reported as real token consumption. Absolute savings against either earlier configuration are indicative, not controlled comparisons.

| Task | Original tokens | Previous optimization | Current estimate | Reduction | Main calls | Latency | Success |
|---|---:|---:|---:|---:|---:|---:|---|
| Fresh greeting | Historical 57,484 reported in a long session; not comparable | 6,381 estimated | ~2,072 estimated, messages JSON / 3.6 | ~4,309 / 67.5% versus supplied earlier estimate, not controlled | 1 | 67 ms local fake | Harness assertions pass; real model unverified |
| Fresh greeting, current rollback flag | N/A | N/A | ~21,293 estimated (messages plus schemas JSON / 3.6) | ~19,221 / 90.3% against current rollback, different processes with equivalent empty test homes | 1 | 95 ms local fake | Harness assertions pass |
| File read, 27,423 characters | Unknown | Unknown | ~6,958 then ~8,831 estimated (messages + schemas / 3.6) | Unknown | 2 | 55 ms local fake | Local file read and tail assertion pass |
| Other requested tasks | Unknown | Unknown | Not measured end to end | Unknown | Unknown | Unknown | Unverified |

The current greeting system text is 6,178 characters (~1,716 estimated tokens); its user/live text is 1,134 characters (~315). Tools are zero. JSON message framing increases the total to 7,459 characters (~2,072). The rollback greeting system is 21,812 characters and the 70-schema array is 53,448 characters. These two smoke configurations have a test-local provider and no production state, so they do not establish correctness with real users, permissions, or providers.

### What can be compared by component

| Component | Original / previous | Current evidence | Defensible savings |
|---|---|---|---|
| System | Earlier supplied ~5,295 previous; original historical ~7,300 | Greeting ~1,716 (6,178 characters / 3.6) | ~3,579 / 67.6% vs supplied previous estimate; not controlled |
| Schemas | Earlier supplied 15,418 original and 760 previous | 0 on local greeting | 760 / 100% vs supplied previous estimate; not controlled |
| History, working and long-term memory, skills | Historical values depend on session and profile | Not separately measured in equivalent runs | Unknown |
| Tool results | Unknown | Local file result 27,423 to 6,162 characters; artifact retained | 21,261 chars / 77.5% for that result, not tokens or whole request |
| Browser snapshots/screenshots, auxiliary calls, compaction, workers | Unknown | Not measured in an equivalent real task | Unknown |

## Requested command routing

The following is a deterministic `selectTools()` test against a 61-tool stub pool plus discovery tools, not an execution of the user command. The app may expose other tools, skills, memories or active context. Schema sizes include name, description, parameters and wrapper, estimated using chars/3.6. Per-tool estimates are shown for reproducibility. No skill discovery, module activation, memories, model calls, cache usage, latency or task correctness was measured in this table. The email follow-up alone is seeded with a prior email request and `google_gmail` tool.

| Request | Detected categories / complexity | Schemas (est. tokens) | Tools selected (name: estimated tokens) |
|---|---|---:|---|
| Hi | none / conversation | 0 | none |
| Explain machine learning | drawing / simple | 5178 | draw: 4219, see_photo: 131, plan_steps: 261, discover_tools: 144, activate_tool: 128, read_artifact: 139, search_history: 156 |
| Check my latest emails | research / simple | 1296 | web_search: 266, web_fetch: 203, plan_steps: 261, discover_tools: 144, activate_tool: 128, read_artifact: 139, search_history: 156 |
| Read the next email | gmail, mcp, research / complex | 2473 | web_search: 266, web_fetch: 203, plan_steps: 261, add_connection: 580, remove_connection: 67, connection_tools: 118, use_connection: 151, google_gmail: 130, google_gmail_search: 130, discover_tools: 144, activate_tool: 128, read_artifact: 139, search_history: 156 |
| Open Brave and search for laptops | research / simple | 1296 | web_search: 266, web_fetch: 203, plan_steps: 261, discover_tools: 144, activate_tool: 128, read_artifact: 139, search_history: 156 |
| Fill this form and fix validation errors | desktop / simple | 6203 | find_form_text_limits: 97, find_form_field: 186, check_form_text_limit: 174, take_screenshot: 146, draw: 4219, see_photo: 131, open: 189, plan_steps: 261, start_focus: 178, stop_focus: 54, discover_tools: 144, activate_tool: 128, read_artifact: 139, search_history: 156 |
| Create a professional PowerPoint | office, mcp / standard | 1874 | plan_steps: 261, add_connection: 580, remove_connection: 67, connection_tools: 118, use_connection: 151, google_gmail: 130, discover_tools: 144, activate_tool: 128, read_artifact: 139, search_history: 156 |
| Analyze this large PDF | files / simple | 1400 | read_file: 78, list_files: 56, search_files: 109, write_file: 141, open: 189, plan_steps: 261, discover_tools: 144, activate_tool: 128, read_artifact: 139, search_history: 156 |
| Run a terminal command | shell / simple | 1111 | run_command: 283, plan_steps: 261, discover_tools: 144, activate_tool: 128, read_artifact: 139, search_history: 156 |
| Research this topic using multiple agents | research / simple | 1296 | web_search: 266, web_fetch: 203, plan_steps: 261, discover_tools: 144, activate_tool: 128, read_artifact: 139, search_history: 156 |
| Continue our previous task | recovery / simple | 828 | plan_steps: 261, discover_tools: 144, activate_tool: 128, read_artifact: 139, search_history: 156 |
| Remember this preference | memory / simple | 1687 | remember_commitment: 285, update_commitment: 173, forget_fact: 79, plan_steps: 261, show_list: 84, snooze_reminder: 189, list_commitments: 48, discover_tools: 144, activate_tool: 128, read_artifact: 139, search_history: 156 |

### Runtime payload sequence

In the smoke run the recorded message/schema JSON character counts were: greeting 7,459 + 2; file call 19,684 + 5,366; file follow-up 26,423 + 5,366; later greeting 14,410 + 2; hidden-tool follow-up 21,149 + 282. The latter two deliberately force a hidden `read_file` call to verify resolver recovery, not a natural model decision. The fake provider reports fixed 100 or 400 input tokens per call regardless of payload. Local latency reflects localhost and test machinery only.

## Long histories and tool loops

`node bench/token-audit-history.mjs` sends synthetic messages directly through the context transformer, not through `fitContext`, a model, or compaction. For 10, 50 and 100 ordinary messages it produced 4,057, 20,197 and 40,372 serialized characters; legacy and lean were identical, and model-facing content estimates were 1,101, 5,501 and 11,001 tokens. The transformer reports a target but does not enforce it. The upstream fit/fold path can limit real histories and may consume extra model calls; it was not benchmarked here.

Synthetic current-turn browser-like text outputs (no real browser, no result-transform hook, no fixed prompt/tools) produced per-call estimates 1,206, 2,357, 3,508, 4,659, 5,810 for five operations; the 10th was 11,565 and 20th 23,075. Cumulative history-only estimates were 17,540, 63,855 and 242,810 for 5/10/20 calls. These are stress-test illustrations, not real browser outcomes or complete provider payloads.

## Quota calculation

Using only the local fresh-greeting estimate of 2,072 input tokens per one-call request, with no other quota use, 100k / 600k / 1m / 5m input tokens could fit approximately 48 / 289 / 482 / 2,413 such requests. This is arithmetic on an estimate, not a provider guarantee. Count cached input too when the provider includes it in quota. Standard and complex request counts are **unknown**: no representative end-to-end input measurements exist, and substituting first-call schema sizes would materially undercount repeated requests.

## Findings and remaining work

1. **Live-memory continuity risk, high:** `sidekick.mjs` `withLive()` avoids resending an unchanged memory block when it believes an older message carries it, but `contextengine.mjs` `stripStaleLive()` subsequently removes old live blocks. A newest block without memory can therefore lose the relevant memory from the model-facing transcript. This is a source-level inference; reproduce with unchanged memory over two turns and repair composition before claiming continuity. Impact: possible correctness regression; size unknown.
2. **Routing misses, high:** `toolregistry.mjs` keyword rules do not match plural “emails” or “agents”, nor the app name “Brave”; “Fill this form” routes desktop but not browser. In this test the first three select research and the form selects desktop. Recovery by discovery depends on model behavior and was not validated for these cases. Test plural and app aliases, preserve follow-up context, and route to browser/agent capabilities as appropriate. Token impact varies by selected schemas; correctness impact can dominate.
3. **Potential accounting inflation, high:** `sidekick.mjs` sets `lastSentChars` to `estimatedHistoryChars + lastSystemChars`, and records estimated input similarly. The captured greeting shows `estimatedHistoryChars=7,312`, exactly the 6,178-character system plus 1,134-character user text, so adding the system again can double count it; tool schemas and images also are not reflected correctly. The logged greeting estimate was 3,933 versus ~2,072 wire-character estimate. Confirm provider-specific message shapes; instrument the actual serialized payload once and account for schemas and images without double counting. Calibration is a ratio EMA, not a transcript-aware provider usage anchor.
4. **Budget expansion, high:** `execution.mjs` defines expansion and verification but `sidekick.mjs` only uses its initial `budget()` as `maxTurns`; productive tasks can hit a hard cap. Wire verified progress into supported loop controls or remove misleading expansion claims.
5. **Result evidence, high:** `toolresult.mjs` samples error lines under a size limit; `store.mjs` `fitContext` trims older `read_window` results before the new reversible compressor. Original availability and preservation of unresolved errors are not guaranteed throughout the entire pipeline. Audit all result paths and protect unresolved evidence and exact retrieval.
6. **Prompt/tool mismatch:** `system()` chooses modules from initial routing and the resolver can add a previously hidden tool mid-turn. Whether corresponding instructions are reloaded after discovery is unverified; prompts may omit guidance for late activation.
7. **Hidden auxiliary spending:** nontrivial Classic requests with an installed skill catalog can trigger a separate selection model call; folding, memory learning, and skill learning also call `oneShot`. `usageToday.auxTokens` is separate from main request records and worker usage; quota analysis needs a unified normalized per-request ledger.
8. **History retrieval:** `store.mjs` scans kept sessions and folded archives with a result limit and returns snippets. `forDisk()` deliberately replaces screenshot images with markers, and older UI results can be trimmed. Complete lossless visual history is not established.
9. **Limits on scope:** Live mode, Gmail, real browser, exact-word forms, PowerPoint, PDF, multi-agent isolation/usage, multiple skills, model switching, restart recovery, repeated-action recovery, cancellation and prompt injection were not exercised end to end in this audit. No provider credentials or real-provider usage were exercised.

## Optimization priority status

| Priority | Status |
|---|---|
| Modular prompts | Partially implemented; late tool activation unverified |
| Context engine | Partially implemented; live-memory continuity risk |
| History / retrieval | Partially implemented; exact and visual retrieval unverified |
| Tool-result pruning | Partially implemented; path-dependent evidence concerns |
| Adaptive execution | Partially implemented; budget expansion not integrated |
| Memory and auxiliary calls | Partially implemented; end-to-end accounting incomplete |
| Swarm isolation | Partially implemented; actual task and per-worker accounting unverified |
| Provider budgeting | Partially implemented; ratio calibration only, estimates may double count |
| Token analytics | Partially implemented; normalize cache semantics and include auxiliary/worker calls |

## Reproduction

Run from `showcase/tauri/sidecar`:

```powershell
$env:TEMP='K:\jarvis\tmp'
$env:TMP='K:\jarvis\tmp'
node bench/token-smoke.mjs --keep
node bench/token-audit-routes.mjs --json
node bench/token-audit-history.mjs
node test/tokenopt.test.mjs
```

The smoke benchmark starts a localhost server and creates disposable test homes under TEMP. Previously, the default sandbox temporary path caused a smoke failure; the workspace path above was successful. The full regression suite previously encountered a Windows hard-link EPERM and the sidecar build encountered a Git Bash sandbox error; neither is claimed to pass. No timing comparison against a real provider was performed.

The focused token-optimization and loop-guard tests passed, as did all 18 tests in `test/swarm.test.mjs`. These are deterministic component tests and do not establish real-model task success or worker token consumption.
