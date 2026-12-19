# Jarvis / Serrah development handover

Updated: 19 December 2026 (Asia/Calcutta).

## Publication update — 19 December 2026

The remaining working tree was consolidated into logical commits and pushed to Serrah `main` and `feat/skills-runtime`
(see `git log` for current HEAD). Release `v0.2.13` was tagged; the release workflow builds draft installers from that
tag. The historical snapshot notes below are retained as written; consult `git status` and `git log` for the published
state.

- Local maintenance scripts that read or modify this machine's own Jarvis data stay excluded through `.git/info/exclude`.
- The full sidecar suite passed locally except a bundled-FFmpeg branch in `browser.test.mjs`, which was corrected and re-run.
  Speaker tests pass. Windows hands logic tests (`cargo test --release` in `hands-win`) pass.
- Context v2/local retrieval and continuous-learning candidates remain opt-in experiments behind `JARVIS_CONTEXT_V2=1`
  and `JARVIS_CONTINUOUS_LEARNING=1`; their docs still record the outstanding verification limits.

## Publication update — 13 December 2026

The user requested that the current checkout be committed and pushed to Serrah `main`. The uncommitted/untracked descriptions below record the earlier handover snapshot; consult `git status` and `git log` for the published state. This publication includes subsequent local activity-UI, instrumentation, settings, tests, and model-preset changes as found in the checkout.

Fresh pre-push checks passed: execution-trace, recovery, restart-recovery, livecall, and safety tests. Windows symlink cases were skipped with EPERM. No full suite, desktop rebuild, or hosted runtime verification was repeated for this publication; the broader results below are historical reports. Publishing this snapshot does not remove the recorded runtime limitations or start Priority 5.

## Read this first

**Priority 4.5 is implemented in the working tree, the full automated suite and desktop build pass (except the deferred speaker fixture), and real packaged-app runtime checks were performed on 13 December 2026 — see "Verification performed" for exactly what was and was not proven.** Do not describe the current working tree as committed or released. Two honest limits remain: the overlay card cannot be screenshot-verified inside the packaged window because Jarvis excludes its own overlays from every capture (`main.rs` Windows display-affinity), and a spoken Live turn cannot be driven on the Windows build because the voice helper's Live mic/toggle are macOS-only (pre-existing platform limit, not a 4.5 regression).

- Repository: `K:\jarvis\jarvis` (the outer `K:\jarvis` directory is the workspace).
- Current branch: `feat/skills-runtime`.
- Current HEAD: `e93bb7a` — `✨ [feat] skills: complete safe dependency installation`.
- There are substantial **uncommitted and untracked** Priority 4 and Priority 4.5 changes. Preserve them. A fresh clone, branch name, or commit hash alone will NOT include this work.
- No commit, push, or new installer was made during this handover.
- Read `AGENTS.md` and `C:\Users\karan\.codex\RTK.md` before working.
- Full latest feature request is preserved in [PRIORITY-4.5-REQUEST.md](PRIORITY-4.5-REQUEST.md). Use it as the acceptance checklist.
- Do not start Priority 5. Leave the speaker test issue for now, as the user explicitly requested. Never weaken permissions or dependency safety checks to get tests green.

## Safe transfer to the next agent

Prefer opening this same checkout in the other coding agent and supplying this file plus the request. Do not reset, clean, checkout over changes, or reinstall dependencies unnecessarily. If transferring computers, copy the entire working directory including untracked source files and `.git`, or deliberately commit/review all intended source changes before transferring. `git diff` alone misses untracked files. Do not transfer auth stores or API keys in source archives.

Suggested first message:

> Continue in K:\jarvis\jarvis. Read HANDOVER.md, PRIORITY-4.5-REQUEST.md, AGENTS.md, and the referenced RTK instructions. Inspect all local changes before editing. Preserve Priority 4 recovery work. Priority 4.5 is wired across the sidecar and desktop overlay; verify it and fix anything remaining. Do not claim completion without real runtime testing. Leave the speaker test and do not start Priority 5.

## Actual architecture

This frontend is plain JavaScript, **not React**. Adapt the request to that fact; do not migrate the app.

- `showcase/desktop.html`: loads desktop overlay scripts, ending in `jarvis/host.js`.
- `showcase/jarvis/host.js`: existing Tauri bridge; `window.__jarvisHost` routes UI messages. `onAgent` handles Classic/Live conversation animation and speech bubbles.
- `showcase/jarvis/agent-panel.js`: existing research/answer card. Reuse design language and existing hit-region handling. The overlay is click-through; adding a DOM element without hit-test integration makes it unusable.
- `showcase/jarvis/core.js`: `hitTest` / `takesMouse`; `host.js` also publishes Linux hit rectangles. New interactive surfaces need both appropriate paths.
- `showcase/panel/panel.js`: settings/home window and existing recent activity. Not the desktop conversation UI.
- `showcase/tauri/sidecar/sidekick.mjs`: app orchestration, Classic pipeline, Live setup, UI IPC, settings, session persistence, approvals, logs.
- `activity.mjs`: existing simple recent activity summaries; do not duplicate execution logic.
- `loopguard.mjs`: common guarded tool execution, bounded recovery, journal integration; shared Classic/Live tools are wrapped in sidekick.
- `live.mjs`, `livebrain.mjs`, `livecall.mjs`: Live SDK connection, tool dispatch and application glue.
- `store.mjs`: atomic serialized JSON writes, strict optional failures, flushWrites on shutdown.
- `recovery-journal.mjs`: Priority 4 restart checkpoint safety, distinct from display-only traces.
- `tools.mjs`, skill runtime/discovery modules, dependency manager, browser/OS/MCP helpers: working execution implementations to instrument rather than replace.

## Priority 4 recovery work already present (uncommitted)

These changes preceded Priority 4.5. Inspect their diff and retain them:

- `limits.mjs`: bounded model fallback selection, prohibited once tools have started.
- `live.mjs`: bounded transient connection recovery; pending tool responses during reconnect; turn-completion callback.
- `livebrain.mjs`: running/completed/seen call tracking, bounded result retention, duplicate call protection, correct error outcomes, cancellation on provider error.
- `loopguard.mjs`: read-only inspection retry allowlist, bounded retries/backoff, global request retry budget, failure classification, hold after refusal/uncertain mutation, request call limit, checkpoint integration.
- `recovery-journal.mjs` (new): atomic restart safety records; hashed arguments rather than raw payloads; protects completed/uncertain operations; explicit review/dismissal.
- `store.mjs`: strict JSON/session writes when checkpoint correctness depends on persistence.
- `sidekick.mjs`: shared recovery instructions and journal; explicit `review_recovery` tool; model fallback restrictions; strict persistence before checkpoint cleanup.
- `tools.mjs`: approved recovery of exactly one supported missing skill dependency, verified before reloading the skill.

Recovery is conservative and bounded. It does not safely retry every operation, and should not be described as universal self-repair.

## Priority 4.5 changes actually applied

### `showcase/tauri/sidecar/execution-trace.mjs` (new)

Unified trace engine, schema version 1:

- Versioned events, random execution/event identifiers, hashed operation identifiers, monotonic sequence numbers.
- Modes: Classic, Live and background agents (an agent owns its own execution key).
- Operation state updates with terminal-state protection: a late event cannot turn a completed operation back to running; duplicate statuses are ignored (recovery repeats excepted).
- Strict metadata allowlist and server-side sanitization. Commands and terminal output are bounded and redacted; prompts, raw arguments, raw errors, tokens and reasoning never enter events or the file.
- Bounded aggregate counters per execution, independent of the 120-snapshot display history, so an evicted failure still makes the final status honest.
- Execution finish derives `failed` / `partial` / `uncertain` from counters; `finish()` never reports success while an operation is unresolved, and unresolved active rows become `uncertain`.
- Restore re-validates and re-sanitizes both operations and execution summaries; restored active rows become `interrupted`. No action is ever replayed.
- `observe(kind, data)` maps loopguard/skill/MCP/agent/permission/dependency milestones onto operations; callback failures are isolated.
- Public API: `begin`, `record`, `requestCancel`, `finish`, `hasUnresolved`, `interruptAll`, `observe`, `snapshot`, `executions`, `state`.

### `showcase/tauri/sidecar/loopguard.mjs`

- `tool_started` / `tool_outcome` / `recovery_attempt` milestones go to both the daily log and the trace through a separate `activity` callback.
- The trace receives the call's arguments for human titles, and bounded command/output previews for Terminal only. Daily logs are unchanged.
- Failure classification becomes `errorCategory`; exit code and output are extracted from `run_command` failures, and a successful command's bounded output is attached too.

### `showcase/tauri/sidecar/sidekick.mjs`

- One `startRequest(mode)` path starts Classic requests and Live user turns, so both open a trace execution.
- Model waiting/streaming/completed/failed/cancelled states, Classic recovery notes and checkpoint saves, model fallback selection, permissions, skills, MCP connects, dependency progress and background agents are instrumented.
- Live `turnComplete` while a non-blocking tool still runs keeps the execution open (a pending set); it is settled when the tool result arrives. Hang-up/error ends unfinished Live turns as `interrupted`, never success.
- Events are coalesced for 100 ms (one event per operation) and sent as `execution_activity` UI messages with the current settings.
- The full `executionTrace.state()` (operations + execution counters) persists through the existing atomic JSON store at `DATA_DIR/execution-activity.json`; the batch is flushed and writes awaited on quit.
- `ui_ready` re-sends the sanitized snapshot (`replace: true`), so a reloaded/reconnected overlay recovers the last activity.
- Adds `showExecutionActivity` (default on) and `executionDetails` (default off) to `DEFAULTS`, the settings action handler (`activity`, `activitydetails`), the panel state and the panel's General page.

### `showcase/tauri/sidecar/livecall.mjs`

- New `onClose` callback fires on every closed call (tap, Esc, quit, provider error) so the trace can mark unfinished work as interrupted.

### `showcase/jarvis/execution-activity.js` (new)

- Shared plain-JS desktop card for Classic and Live. At most three recent meaningful operations, or one compact line once the execution has finished; the header expands into the full chronological list, each row into its technical fields.
- Built with `textContent` only; event HTML is never interpreted.
- Status icons/labels for every lifecycle state, accessible mode/summary text, `role="button"` header with Enter/Space/Escape, and `aria-expanded`.
- Click-through integration: `Jarvis.activityHit(x, y)`, `Jarvis.activityRect()`, plus `window.Jarvis.executionActivity` for the host; lights up host hit rectangles within 120 ms.
- Auto-folds 12 s after a finished run, except while the history is expanded.
- A summary acknowledges recoveries rather than hiding them (`Completed · 1 recovery`).

### `showcase/jarvis/core.js`, `showcase/jarvis/host.js`, `showcase/desktop.html`

- `hitTest`/`takesMouse` consult `activityHit`.
- Host routes `execution_activity` messages (including while another screen is held) and includes the activity rectangle in Linux `set_hit_rects`.
- Loads `jarvis/execution-activity.js` before `host.js`.

### `showcase/panel/panel.js`

- Home activity renderer reads the current schema (`metadata.durationMs`, counts, provider/model, exit code, output preview), groups by execution, and shows the newest three executions with expandable operations.
- General settings adds "Show execution activity" and "Open technical details" switches.

### `showcase/tauri/sidecar/test/execution-trace.test.mjs`

Expanded lifecycle tests: ordering, terminal protection, redaction/bounds, restore re-sanitization, eviction-independent counters, cancellation/uncertainty, concurrent executions, callback isolation and listener failure. Prints `execution trace tests passed`.

### `test/livecall.test.mjs`

Wiring assertions updated for the mode-aware `startRequest('live')`; no behavioural relaxation.

## What is still not implemented

- Spoken activity acknowledgements (explicitly optional in the request). Visual activity works independently.
- Memory-pass/context retrieval rows. The memory pass runs after the request execution has finished and uses a separate session; attaching it would either reopen a closed execution or invent a new one, so it is deliberately not shown.
- Per-attempt dependency rows: a retry of `setup_skill_dependency` after a terminal failure updates the tool result but does not add a second dependency row (the operation id is stable).
- A dedicated background-agent viewer in the overlay. Background agents create their own execution rows in the trace, but their child-process tool events do not stream into the overlay.
- Visual verification of the activity card inside the packaged Tauri window: impossible to screenshot because the Windows shell excludes its overlays from all captures (`src-tauri/src/main.rs`, "leaves an overlay out of every capture"). The card's DOM behavior was verified in a browser tab with real trace-engine events, and its packaged wiring was verified end-to-end through the persisted trace (below). A human looking at the screen can still confirm the card visually.
- A spoken Live turn on the Windows build: the voice helper's `live_capture`/PCM streaming and chord `live_toggle` are macOS-helper only (see the comments at `main.rs` "live_capture" / "Live mode"), and onSpoken text always takes the Classic path. There is currently no Windows path that starts a Live user turn, so none could be driven in the packaged app. This is pre-existing platform scope, not a Priority 4.5 change.

## Verification performed at handover

Executed 13 December 2026, on this dirty working tree:

| Check | Actual result |
| --- | --- |
| `node --check` on `execution-trace.mjs`, `sidekick.mjs`, `loopguard.mjs`, `tools.mjs`, `panel.js` | Passed |
| `node test/execution-trace.test.mjs` | Passed: `execution trace tests passed` |
| `node test/livecall.test.mjs` | Passed: `livecall tests passed` (wiring assertion updated for the mode-aware `startRequest('live')`) |
| Full suite `node test/run.mjs --keep-going` from `showcase/tauri/sidecar` (with `rg` on PATH) | Completed. **Every suite passed except `speaker.test.mjs`**, which fails only on the deferred `drama-3` beats fixture (`beats for 7a66d7be… on drama-3`). This includes `execution-trace`, `livecall`, `e2e-live` (all CP checks), `e2e-classic` (15 critical paths), `regress-live`, `recovery`, `restart-recovery`, security/safety suites and prompt suites. Exit code 1 solely from `speaker.test.mjs`. |
| Skips inside the full suite (not passes) | Windows symlink cases skipped with EPERM; `live browser tests: skipped` (connection timed out); `CP-14 browser open: skipped on Windows` (opens through the shell, not PATH) |
| Desktop card in a browser tab (mocked events, not the packaged app) | Generated real trace-engine events (running Classic and finished/partial Live) were rendered by `execution-activity.js`: correct summaries, ≤3 recent rows, expand/collapse with `aria-expanded`, per-operation details, Escape closes, hit-rect inside=true/outside=false, `show:false` hides the card, no console errors. The temporary preview page was deleted afterwards. |
| Desktop build `./build.sh dev` | Passed (final rebuild after the last fixes, including the `activitydetails` toggle fix found by the runtime test below). Bundled sidecar in `target/debug/sidecar/sidekick.mjs` confirmed to contain the fix. Only pre-existing warnings (redundant homepage, unused `mut`, dead `TRAY_ART`/`tray_image`). |
| Real packaged Classic runtime (debug build, isolated copy of the user's data) | **Verified.** Launched `target/debug/jarvis.exe` with `JARVIS_DATA_DIR` pointing at a copy of `~/Jarvis` + `~/.gg/auth.json`. Drove the real type-to-ask bar (Ctrl+Shift tap): asked it to run `echo jarvis-trace-check` via `run_command`. The daily log shows `tool_started`/`tool_outcome ok` (103 ms) and `request_done`; `execution-activity.json` persisted a completed Classic execution (durationMs 5594, 3 actions completed, 0 failed) with Terminal operation `{command: "echo jarvis-trace-check", exitCode: 0, output: "jarvis-trace-check"}`, Model completed (gemini) and Checkpoint completed. No false success: every recorded state genuinely happened. |
| Trace persistence across restart | **Verified.** After quitting and relaunching the debug build on the same isolated data, the restored state still contained the Classic execution and it was re-saved intact. |
| Real packaged Live runtime (same debug build, isolated copy set to `voiceMode: "live"`) | **Partially verified — call lifecycle yes, spoken turn impossible on Windows.** Triggered the area-snap shortcut (Ctrl+Shift+A) and dragged a selection: the sidecar opened a real Gemini Live call (`live_start`, skills discovered in live mode), pushed the image, produced no model turn from the lone frame (`turns: 0`), and Esc hung up cleanly (`live_end {"why":"esc",...}`). No Live execution was recorded, correctly — no user turn ever started. A spoken Live turn cannot be driven on Windows (macOS-only helper features; see limitations). |
| Hosted real-credential checks (`node test/hosted-recovery.mjs`, isolated auth copy) | Passed: `Hosted Classic: missing model classified and backup replied`; `Hosted Live: missing model rejected and a new call produced audio`. This exercises the real Gemini sockets directly, not the packaged GUI. |
| Settings toggles (standalone bundled sidecar over real IPC, fresh isolated data) | **Verified, one bug found and fixed.** `ui_ready` emits a `replace` snapshot. Menu `activity` flipped `showExecutionActivity` on→false→true in persisted settings and emitted matching `{show, details}` settings messages. Menu `activitydetails` initially never turned details on (`config.executionDetails === true` instead of `!== true`); fixed in `sidekick.mjs`, rebuilt, re-tested: now flips false→true and emits `{show: true, details: true}`. The panel window itself could not be click-driven in this automated session (it blur-closes when synthetic input leaves focus on the host app), so the toggle switches' visuals were not click-verified in the packaged panel; the full action→config→settings-message path above is the same path the panel uses. |
| Cleanup after runtime checks | Isolated data copies (which contained credential copies) were deleted. The user's installed Jarvis (`AppData\Local\Jarvis\jarvis.exe`, stopped only because single-instance would intercept the debug launch) was relaunched and is running again. |
| Installed app updated in place (13 Dec, after the checks above) | The release build was copied into `AppData\Local\Jarvis` (old exes kept as `jarvis-before-45.exe`, `jarvis-45-v1.exe`, `jarvis-45-v2.exe`, `jarvis-45-v3.exe`, `jarvis-45-v4.exe`) as fixes landed: the 4.5 build itself, the activity-card ✕ close button, and the Muse Ember 1.1 preset below. The ✕ was verified on the installed build via DevTools DOM (`beforeOn: true → afterOn: false` after clicking `.ea-close`). |
| Panel Home blank — fixed (reported by the user, same evening) | `panel.js` `opRow` built metadata pairs as `[k, v]` then used the dropped `label` variable → `ReferenceError: label is not defined` whenever any activity op carried metadata, blanking the whole Home page (other pages unaffected; captured live over CDP). Fixed by carrying `[label, v]` pairs, plus a `safeActivity()` guard so a bad activity datum can never blank Home again. Verified on the installed build over CDP: Home renders Actions/Recent/Execution activity with no exceptions. Lesson: structural panel tests don't render Home with real trace data — keep an eye on renderers fed by persisted files. At the same time Gemini returned quota 429s (`resetsAt` ≈ 20:12 IST that evening) and the saved model had been switched to the Nemotron custom model; unrelated to the blank page. |
| Muse Ember 1.1 preset custom model (added at the user's request after Priority 4.5) | Built-in custom-model entry in `sidekick.mjs` (`MUSE_EMBER_1_1`): provider `openai-compat`, base URL `https://openrouter.ai/api/v1`, modelId `meta/muse-ember-1.1:free` (confirmed in OpenRouter's live catalog), label "Muse Ember 1.1", images on, `ownKey` — the key is added by the user in Panel → Model page ("Change key"), same flow as Nemotron. It first pointed at OpenCode's inference endpoint (`muse-ember-1.1-free`, confirmed in their live list), but a keyless probe returned `FreeUsageLimitError` and there is no Zen key page anymore, so it moved to OpenRouter free; a sync on config load rewrites a saved entry's endpoint/modelId/label when they differ (removal still sticks). A once-only migration (`museEmberPreset` absent in saved settings) adds it to existing installs; verified on a copy of the user's real settings and then on the real installed app after reinstall (entry now OpenRouter). The user still needs to paste their own OpenRouter key. |
| Kimi K3.1 Pro (NIM) preset (added at the user's request, same evening) | Built-in custom-model entry `KIMI_K3_1_PRO` in `sidekick.mjs`: `openai-compat`, `https://integrate.api.nvidia.com/v1`, modelId `moonshotai/kimi-k3.1-pro` (confirmed in NVIDIA's live `/v1/models` list: `model_type: vlm`, tools supported → images on), label "Kimi K3.1 Pro", `ownKey` (same NVIDIA key as Nemotron, pasted separately per entry). Same once-only `kimiK31Preset` migration + endpoint sync as Muse; verified on a copy of the user's real settings and on the installed app after reinstall (backup `jarvis-45-v5.exe`). End-to-end live test (hybrid routing off, real `run_command` echo turn, trace-verified): Kimi, Nemotron Super VL and Muse Ember 1.1 all completed with exit 0 and correct output; Omniroute `localhost:20128` refused connections (server app not running). Kimi latency is dominated by uncached ~44–50k-token prompts per turn (NIM custom endpoint has no prompt cache; Gemini shows ~50k cacheRead) plus thinking/queue variance — 53s for a 2-char "hi" turn vs 3.8s for the next, in the user's own log. |
| Three more NIM presets + role setup (added at the user's request, same evening) | `NEMOTRON_3_NANO_OMNI` (images on), `GLM_5_3_FLASH`, `NEMOTRON_3_ULTRA` (images off until verified), all `openai-compat` on `https://integrate.api.nvidia.com/v1`, `ownKey` each (user pastes the same NVIDIA key per entry). One-time `nimPresets` migration also assigns hybrid roles: code/agents → Kimi, computer/draw → Nemotron Super VL, web → Nano Omni (swarm slots and the current default model untouched; routing falls back to the default until a slot's key exists). Verified on a copy of the user's real settings and on the installed app after reinstall (backup `jarvis-45-v6.exe`); `route`/`settingsexamples` tests pass. Tool support for GLM Flash / Ultra is **not yet live-verified** — run the echo-tool test per model after adding keys. |
| Lightning + MiniMax Flash presets and measured speeds (added at the user's request, same evening) | `NEMOTRON_3_5_LIGHTNING` and `MINIMAX_M3_1_FLASH` presets (own-key slots; `nimSpeedPresets` once-only migration + sync, same pattern). Direct endpoint probes (user's NVIDIA key, 16-token replies): Lightning 0.6s small / 1.6s @45k, Nano Omni 0.8/2.3, MiniMax 1.0/2.9, Ultra 1.1/2.2; Gemma 3 12B returned 404 (not enabled on the user's account) and was not preset. Clean in-Jarvis echo-tool tests (isolated copy, hybrid+fallbacks off, slots registered via the real `panel_custom_key` path): Nano Omni 11.6s, Ultra 12.6s, Lightning 13.1s, MiniMax 21.1s trace duration — all completed exit 0 with the Model row naming the preset. (First harness attempt cloned credentials without endpoint registration → `Local provider requires a baseUrl` hangs; that was a test-copy bug, not model slowness.) Installed by copying the rebuilt sidecar bundle into `AppData\Local\Jarvis\sidecar` (exe unchanged; previous bundle kept as `sidekick-v6.mjs`); real settings verified to contain both entries with `nimSpeedPresets: true`. User still needs to paste the NVIDIA key into the two new slots in the Panel. Latency chart: `model-speed.canvas.tsx` (user's canvases folder). A later full sweep of all 8 local presets (same protocol): Nano Omni 8.2s, Super VL 8.3s, Ultra 16.0s, Muse 16.6s, Lightning 19.3s, MiniMax 43.8s — all completed exit 0; Kimi and GLM exceeded the 240s harness ceiling this run (real-log medians GLM 86.5s, Kimi 53–189s). Omniroute (`localhost:20128`) refused connections during testing (server app not running), so its models were not tested. |

## Earlier verification context (not revalidated at handover)

These results were recorded in the earlier development session. Treat them as historical, not proof the current changes pass:

- Dependency runtime checks: mcporter, uv and Go successful; xurl requires manual handling due to install scripts. Stable Go was installed at `K:\jarvis\go-toolchain-1.27.5\go\bin` and added to user PATH. Verify current environment rather than installing again.
- Real Agent Browser with Chrome executable `C:\Program Files\Google\Chrome\Application\chrome.exe`; earlier version observed 0.45.0.
- Classic/Live recovery harnesses exercised a real browser selector failure, snapshot and corrected title read.
- Hosted Gemini tests passed after the user added the API key. Classic: invalid hosted model rejected, backup returned response. Live: invalid hosted model rejected, **a new valid call** produced audio; this does not prove hosted reconnect under an injected fault.
- SDK HTTP/WebSocket local fault fixtures passed bounded reconnect/fallback checks.
- Debug desktop builds passed before Priority 4.5.
- Prior full suite had a known speaker fixture problem (`drama-3`); user explicitly deferred that. A prior intermittent agents test passed isolated. Windows symlink security cases may skip with EPERM. Do not label a skipped check passed.
- The browser/model checks were harness-based. They did not establish visual in-app behavior in both modes.

## Commands and environment for continuation

From repo root:

```powershell
git status --short
git diff --stat
```

From `showcase/tauri/sidecar`:

```powershell
node test/execution-trace.test.mjs
node test/recovery.test.mjs
node test/restart-recovery.test.mjs
node test/model-recovery.test.mjs
node test/hosted-recovery.mjs
node test/run.mjs --keep-going
npm run build
```

The full runner isolates HOME/USERPROFILE in temporary test directories. Prefer it for tests that load stores. Inspect standalone tests before executing against real user data. Hosted test calls use actual credentials and network; do not dump keys, environment or auth files. The key has already been configured by the user; use existing secrets/auth storage.

For earlier real-browser harness paths, `JARVIS_REAL_RECOVERY=1` enables real failure checks in the e2e files; `AGENT_BROWSER_EXECUTABLE_PATH` identifies Chrome. Inspect `test/reset-browser.mjs` for environment handling before running.

From `showcase/tauri`:

```powershell
& 'C:\Program Files\Git\bin\bash.exe' ./build.sh dev
```

Network/native services may require sandbox escalation. Do not interpret a sandbox denial as an application bug or bypass existing runtime approval mechanisms. Do not print saved credentials.

## Modified/untracked source inventory at handover

Tracked modifications:

```text
showcase/desktop.html
showcase/jarvis/core.js
showcase/jarvis/host.js
showcase/panel/panel.js
showcase/tauri/sidecar/limits.mjs
showcase/tauri/sidecar/live.mjs
showcase/tauri/sidecar/livebrain.mjs
showcase/tauri/sidecar/livecall.mjs
showcase/tauri/sidecar/loopguard.mjs
showcase/tauri/sidecar/sidekick.mjs
showcase/tauri/sidecar/store.mjs
showcase/tauri/sidecar/test/e2e-classic.test.mjs
showcase/tauri/sidecar/test/e2e-live.test.mjs
showcase/tauri/sidecar/test/live.test.mjs
showcase/tauri/sidecar/test/livecall.test.mjs
showcase/tauri/sidecar/test/skill-real-deps.mjs
showcase/tauri/sidecar/test/skilldeps.test.mjs
showcase/tauri/sidecar/tools.mjs
```

New untracked files:

```text
HANDOVER.md
PRIORITY-4.5-REQUEST.md
showcase/jarvis/execution-activity.js
showcase/tauri/sidecar/execution-trace.mjs
showcase/tauri/sidecar/recovery-journal.mjs
showcase/tauri/sidecar/test/execution-trace.test.mjs
showcase/tauri/sidecar/test/hosted-recovery.mjs
showcase/tauri/sidecar/test/model-recovery.test.mjs
showcase/tauri/sidecar/test/recovery.test.mjs
showcase/tauri/sidecar/test/reset-browser.mjs
showcase/tauri/sidecar/test/restart-recovery.test.mjs
```

No secrets are intentionally included in these handover documents. Verify the actual git diff before any commit; preserve required upstream attribution and the user's Serrah repository links.
