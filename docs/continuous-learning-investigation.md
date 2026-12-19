# Continuous learning investigation

## Hermes reference

Nous Research's Hermes Agent performs a background review of a completed turn in a separate agent context, with a single active review guarded by a run token and cancellation when superseded. Its review has a bounded input budget and a restricted tool allowlist. Skills use the Agent Skills format and load their instructions on demand. The reference implementation writes some review results directly to its stores. This project must instead keep generated candidates inactive until the validation and approval lifecycle required by the Priority 5 request has completed.

References: https://github.com/NousResearch/hermes-agent/blob/main/agent/background_review.py and https://github.com/NousResearch/hermes-agent/blob/main/website/docs/user-guide/features/skills.md.

The current skill store in `showcase/tauri/sidecar/skills.mjs` uses `~/Jarvis/Skills/<slug>/SKILL.md`. Discovery exposes an index and loads instructions on demand. `skilldeps.mjs` handles declarative compatibility and dependency checks. Skill tool declarations do not grant permissions. Existing safety checks and the normal tool permission gates remain authoritative.

Classic execution collects tool outcomes in `sidekick.mjs` and uses `shouldLearn` from `brain.mjs` to schedule a delayed model call. That call currently passes a bounded transcript to the model and saves a returned skill directly through `saveSkill`. A correction suppresses that pending learning pass. This path does not provide the required inactive candidate, independent review, evidence records or version rollback. It must not be represented as the requested learning engine.

The Live call is constructed in `livecall.mjs` and `livebrain.mjs`, with orchestration in `sidekick.mjs`. Its lifecycle needs separate integration so learning does not delay speech. `recovery-journal.mjs` and the existing data store provide recovery and atomic persistence patterns. `execution-trace.mjs` records request and tool progress. The Swarm coordinator, board, worker manager, artifact verifier and delivery controls are in the `swarm*.mjs`, `agents.mjs` and `agentrun.mjs` modules. These components should supply bounded evidence rather than full transcripts or raw tool output.

The existing implementation lacks the full requested candidate approval lifecycle, learning budgets, version comparison and rollback, preference controls, Swarm candidate review, and dedicated settings interface. Each requires implementation and verification before the acceptance criteria can be met.

## Partial implementation

With `JARVIS_CONTINUOUS_LEARNING=1`, Classic turns record a bounded set of counters, tool and skill identifiers, and an outcome under `Data/learning/experiences`. A normal response is marked unknown because response completion does not establish task success. Background proposals and explicit `save_skill` calls are written under `Data/learning/candidates` as pending after basic format, secret and safety screening. Identical candidates share a content hash and are published with an atomic hard link, preventing concurrent duplicate files on supported filesystems. This folder is outside the active skill library. The feature is off by default. These checks are a preliminary screen, not the full validation or approval pipeline. The existing learning path is unchanged when the flag is off.

Experience recording prunes matching experience files to 500 records and 90 days by default after each write. Concurrent writers can briefly exceed the limit and pruning uses file modification time. When a Swarm settles, bounded task summaries include worker attribution and mark a task successful only if the coordinator records an independent reviewer verdict. The Skills panel displays and deletes pending candidates and recent experience summaries while the flag is enabled. A candidate whose content no longer matches its ID is omitted. The background review defers while foreground work is busy, is cancelled by a new turn or shutdown, and has a 30-second timeout. Cancellation cannot undo a file publication already in progress.

The Skills panel can run a preliminary screen and display its persisted result. The screen applies the existing skill checks and conservatively flags commands, some paths and network references. It does not execute a skill, check every dependency or prove safety. A screened candidate remains inactive and still needs independent review, user approval and execution verification.

The experience summaries do not record task intent, correction content, verification evidence or provenance sufficient for reliable candidate generation. A correction marker records that a pending learning pass was rejected without keeping the correction text. Semantic duplicate detection, candidate approval, full security validation, versioning and rollback, retrieval, token budgets, Live learning, generation from Swarm evidence, and a complete settings interface remain outstanding. The generator sends a bounded, redacted transcript for its model call. Redaction cannot guarantee removal of every sensitive value. Do not enable this prototype for sensitive work or regard a pending candidate as validated. Unit tests exercise persistence, retention, concurrent writes, cancellation, exact deduplication and basic screening; no complete learning workflow has been verified.

## Validation on 2026-12-14

The full `npm.cmd test -- --keep-going` run exited 0. Its live-browser check skipped after a connection timeout and Windows-specific tests reported platform skips. A live provider benchmark ran two research workers and a reviewer and ended partially completed because the reviewer did not supply a passing structured verdict. It created three Swarm experience records and one Classic record. All four were correctly marked unverified with unknown outcomes. This checks real capture, but it does not demonstrate verified skill learning or reuse. The desktop debug build was run separately. Changes to correction tracking and panel presentation were made while the full suite was in progress and were checked with focused tests.

## Status on 2026-12-15

| Capability | Status | Evidence or gap |
|---|---|---|
| Structured experience capture | Partially implemented | Classic and Swarm counters are stored with retention. Intent and detailed provenance are missing. |
| Learning triggers | Partially implemented | The existing task threshold, explicit teaching and correction marker work. Verified evidence is not yet the source for generation. |
| Candidate generation | Partially implemented | Candidates are inactive and use SKILL.md. The requested structured metadata is incomplete. |
| Validation and security | Partially implemented | Preliminary screening is available. Independent review and execution verification are missing. |
| Storage | Partially implemented | Atomic records, basic retention and exact deduplication exist. Full lifecycle and concurrent transactional updates are missing. |
| Retrieval | Not implemented | Pending candidates are excluded from the skill runtime. |
| Continuous improvement | Not implemented | Version comparison, performance history and rollback are missing. |
| Swarm collective learning | Partially implemented | Task outcomes are recorded. Shared candidate review and publication are missing. |
| Resource management | Partially implemented | Background review has a time limit. Separate token and tool budgets are missing. |
| Preference learning | Not implemented | Explicit and inferred preference controls are missing. |
| Learning interface | Partially implemented | Users can inspect, screen and delete candidates and experience summaries. Approval, version and budget controls are missing. |
| Classic and Live integration | Partially implemented | Classic captures summaries and both modes stage explicit skill saves. Live experience capture is missing. |
