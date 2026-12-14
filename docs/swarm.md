# Swarm rollout and validation

## Running the Windows build

Quit an existing Jarvis instance using the tray before launching `showcase/tauri/start-swarm.cmd`. Windows forwards a second launch to the existing process. The launcher sets `JARVIS_SWARM=1` and `JARVIS_SKILL_RUNTIME=1` for this session. Under General, turn on **Use Swarm** and **Allow file edits and commands**. Use a model that can call tools. Automatic activation defaults to off. Restart after changing limits, review requirements or retry policy.

In Classic, start a request with `/swarm`. For example, try “/swarm Compare the products in this table and make an Excel spreadsheet and PowerPoint presentation. Save both on my Desktop.” Include the source data. In Live, explicitly say “Use Swarm” with your request. Ask for status, pause, resume or cancellation by workflow ID. The progress card also offers Stop. A pause prevents scheduling new work. A stop cannot undo an action that has already committed.

## Execution path

The existing main model plans work through `start_swarm`. Explicit Classic comparison requests for a spreadsheet and presentation can use a six-task graph. The two researchers feed an analyst, then isolated Office workers build both files in parallel before review. The coordinator can append tasks through `expand_swarm`. Pending dependencies consume no worker calls. A worker can wait for a direct message from a running peer with a bounded timer. Circular waits fail. Workers have no worker-spawning tool.

The existing agent manager allocates folders, resolves credentials and models, and supervises child processes. It serializes startup, enforces the running limit and monitors heartbeat and progress. The coordinator additionally monitors deadlines, wait cycles, retry counts and aggregate usage. A transient research failure can use a configured backup on retry. Accounting is based on reported usage and can overshoot by in-flight calls. Custom endpoints must support tools.

Tool leases run through the shared guard and worker IPC. State-changing tools still pass through existing permission and safety controls. General side effects are serialized. Office-only workers have an exclusive-create writer restricted to their own files folder. Research and review cannot run commands or install dependencies. Rejection stops the workflow. A restart blocks uncertain actions for explicit outcome review. Checkpoints use the existing atomic store in Jarvis/Data/swarms. Keep these private as they contain requests, message content and output paths.

Reviewers see authorized dependency artifacts, integrity checks and bounded content previews. Review includes one local correction opportunity. A reviewer verdict cannot establish visual layout or every factual claim. For explicit Desktop requests, delivery checks ownership, current safety policy and file hashes before creating a unique folder. It refuses existing targets. Other destinations need separate delivery.

## Implementation inventory

| Area | Files |
|---|---|
| Coordination and persistence | swarm.mjs, sidekick.mjs |
| Workers and arbitration | agents.mjs, agentrun.mjs, loopguard.mjs |
| Artifact handling | swarm-office.mjs, swarm-verify.mjs, swarm-delivery.mjs |
| UI and tracing | execution-trace.mjs, showcase/jarvis/agent-home.js, showcase/jarvis/host.js, showcase/panel/panel.js |
| Build | bundle.mjs, package.json, package-lock.json, showcase/tauri/start-swarm.cmd |
| Validation | test/swarm.test.mjs, test/swarm-verify.test.mjs, test/swarm-office.test.mjs, test/swarm-worker.test.mjs, test/swarm-board.test.mjs, test/speaker.test.mjs, bench/swarm-live.mjs, bench/live-voice.mjs, bench/check-delivered.mjs, bench/recover-comparison.mjs, bench/probe-tool-args.mjs |

## Feature status

“Implemented and verified” applies to the behavior named in the evidence column. Scripted checks are local engineering evidence only.

| Feature | Status | Evidence and gaps |
|---|---|---|
| 1. Error recovery | Implemented but partially verified | Local retries, budget limits and correction tests passed, including correction routing to the maker named in the findings. A live correction pass has not completed end to end yet. Live provider stalls remain possible. |
| 2. Independent review | Implemented and verified | In the live catalog run the reviewer verified both artifacts (matching digests recorded), cross-checked the live API, and returned `passed_with_warnings`; the coordinator accepted the verdict and delivered. |
| 3. Coordinator lifecycle | Implemented and verified | The live catalog run ended `completed` with delivery `delivered` to a Desktop folder; `bench/check-delivered.mjs` re-opened both files and matched them to the reviewed digests and catalog rows. |
| 4. Dynamic workers | Implemented but partially verified | Real workers launched. Graph expansion tested locally. |
| 5. Shared board | Implemented and verified | Both live researchers posted findings for the analyst. Local isolation tests passed. |
| 6. Direct messages | Implemented but partially verified | Local reply and ownership checks passed. |
| 7. Dependency graph | Implemented and verified | Live analysis preceded Office tasks. Tests rejected missing and circular dependencies. |
| 8. Sleep and wake | Implemented but partially verified | Scripted replies woke waiting workers. Circular waits failed. |
| 9. Resource locks | Implemented but partially verified | Local file and desktop contention tests passed. Interactive desktop validation pending. |
| 10. Cancellation | Implemented but partially verified | Local tests preserved finished tasks and stopped scheduling. |
| 11. Persistent recovery | Implemented but partially verified | Local restart tests blocked uncertain actions and resumed after review. |
| 12. Monitoring | Implemented but partially verified | Coordinator watchdog interrupted a scripted stall. No separate model-based monitor was tested. |
| 13. Dashboard | Implemented but unverified | Built into the app. Interactive launch was intercepted by the installed instance. |

## Evidence and limits

Run from `showcase/tauri/sidecar` on Windows with Git Bash installed.

```powershell
npm.cmd test -- --keep-going
node --test test/swarm*.test.mjs
npm.cmd run build
cargo build --manifest-path ../src-tauri/Cargo.toml
$env:SWARM_TEST_BUNDLE='1'
node --test test/swarm-worker.test.mjs
```

The full runner exited 0 after rerunning with local servers and ordinary temporary folders accessible. Live browser daemon access timed out and symlink creation was unavailable. The speaker fixture now checks the six active looks and checks the retired voice if packaged. The focused Swarm suites pass: `node --test test/swarm*.test.mjs` runs 31 tests, and the two packaged worker tests pass after `npm.cmd run build`. Each Office writer finishes after one write. The reviewer rejects an unassigned path and a changed digest. The development build passed with Rust warnings. Its packaged Node runtime emitted the startup menu and exited 0. The installed copy intercepted GUI launch.

Live voice is checked without the GUI: `node bench/live-voice.mjs` synthesizes a sentence locally, streams it as 16 kHz PCM into a real Gemini Live call (the same `live.mjs` the app uses), and requires a spoken answer back. A run transcribed both sides ("Hello Jarvis, this is a live voice check..." / "Voice check successful, I am online and ready to assist.") and returned 178 KB of 24 kHz audio. This covers the Live transport, model, voice and transcription; a real desktop microphone and the Live panel still need a session on a machine without the installed instance.

The catalog benchmark now completes autonomously in one uninterrupted run. On the local Minimax model it ended `completed` (6 workers, 168,552 tokens): both researchers posted findings, the analyst reconciled the table, both Office authors wrote one file each, and the independent reviewer called `verify_artifact` on both files, cross-checked the live OpenRouter API with two fetches, and returned `passed_with_warnings`. The coordinator upgraded every task to that verdict and delivered `Comparison.xlsx` and `Comparison.pptx` to `Swarm 246a8f7a-ff07-4a81-ae4f-3b37d38bca8e` on the Desktop. `node bench/check-delivered.mjs <benchmark-data-directory>` confirms the delivered bytes match the reviewed digests, the workbook rows match the supplied catalog (context, modalities and both prices for all five models), and the deck contains all five models across 7 slides.

Getting there took fixing a class of harness rigidity, found by tracing raw tool arguments (`JARVIS_TRACE_TOOLS=1`): a rigid `swarm_post` schema rejected real research findings; `checkFinish` refused a reviewer's verdict because its report ran over 1,200 characters, so the reviewer retried six times until the token budget stopped the workflow; and verdicts worded `partial` or `pass_with_minor_issues` were downgraded to `unverified`. Long `outcome`/`report`/`needs_you` values are now clipped, board posts and verdict statuses are normalized from common shapes, reviewers no longer receive `swarm_post`, and a correction pass is routed to the maker whose files the findings actually name. The correction pass itself is covered by local tests; the final live run passed review without needing it.

Earlier runs failed differently and are kept for context. An open-ended model run hit a rigid `swarm_post` schema, slow web operations and budget or harness timeouts. A presentation worker repeated writes before the writer completed immediately after a successful Office write. A separate recovery command, `node bench/recover-comparison.mjs <benchmark-data-directory>`, validates analyst rows against the source, regenerates both outputs and delivers corrected files; it is not autonomous acceptance.

The following opt-in benchmarks use the configured account and can incur provider usage. They isolate Jarvis data and deny permission prompts.

```powershell
node bench/swarm-live.mjs
node bench/swarm-live.mjs --catalog
```

The open-ended model runs encountered a missing tool argument, slow web operations and budget or harness timeouts. In the catalog run the harness fetches the current OpenRouter model list, then the configured model runs the research, analysis and Office tasks through the Classic sidecar. The supplied snapshot is the only source; the live fetch inside the benchmark is for the harness's own rows.

## Remaining validation

Exercise the dashboard, browser and GUI permissions, a real microphone in the Live panel, and a live correction pass (reviewer `failed` → maker fix → second review) on a desktop without another instance. Further work includes capability negotiation across custom providers, richer reviewer checks for code and browser outcomes, and showing multiple workflows simultaneously.
