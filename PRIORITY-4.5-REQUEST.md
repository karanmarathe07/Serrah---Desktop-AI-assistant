# Priority 4.5 — Unified Execution Trace & Ambient Activity Feedback

## 1. Objective

Implement a production-quality, real-time execution visibility system inside the existing Serrah/Jarvis desktop application.

Currently, many backend operations happen silently. Users cannot easily understand what the assistant is doing, which tools it is executing, whether it is waiting for a model, whether an operation has failed, or whether automatic recovery is happening.

I want Serrah to acknowledge its activities continuously through a minimalistic, understandable, technically informative interface.

The core design principle is:

**Simple at first glance. Technical when expanded. Accurate at all times.**

This feature must work across both Classic and Live modes and integrate with existing capabilities without breaking their functionality.

## 2. Inspect the Existing Architecture First

Before implementing anything, thoroughly inspect the existing repository.

Identify:

- React frontend architecture and existing UI components.
- Tauri IPC and event communication mechanisms.
- Node.js sidecar architecture.
- Classic and Live execution pipelines.
- Model routing and fallback mechanisms.
- Tool execution lifecycle.
- Windows and OS-level automation.
- Browser automation and Agent Browser integration.
- Project creation and terminal execution.
- Universal Skill Runtime.
- Smart Skill Discovery.
- Dependency Manager.
- Error Recovery mechanisms.
- Existing checkpoints and restart recovery.
- MCP integrations.
- Memory and context retrieval.
- Existing logging and telemetry infrastructure.
- Cancellation and permission systems.

Reuse existing infrastructure wherever possible.

Do not create duplicate execution systems, unnecessary services, or parallel tool implementations.

Do not redesign the existing application.

## 3. Minimalistic Activity Interface

Implement a lightweight activity component inside the existing conversation interface.

The component must display meaningful execution activities in real time.

### Example: Project creation

```text
✓ Planning execution
✓ Skill · React Best Practices loaded
✓ Terminal · Creating Vite project
◌ Terminal · Installing dependencies
```

### Example: Browser automation

```text
✓ Skill · Agent Browser loaded
✓ Browser · Navigated to website
✓ Browser · DOM snapshot captured
◌ Browser · Extracting information
```

### Example: OS-level automation

```text
✓ Windows · File Explorer located
✓ Filesystem · Downloads directory inspected
◌ Filesystem · Organizing files
```

### Example: Document creation

```text
✓ Skill · DOCX loaded
✓ Filesystem · Document structure created
◌ Document · Generating report
```

### Example: Error recovery

```text
⚠ Browser · Element not found
↻ Recovery · Refreshing DOM snapshot
✓ Recovery · Alternative element located
◌ Browser · Resuming execution
```

### Example: Model fallback

```text
⚠ Gemini · HTTP 429
↻ Router · Selecting backup model
✓ Model · Backup connected
◌ Generating response
```

These are illustrative examples, not hardcoded activity sequences.

Actual activities must reflect real backend execution.

## 4. Visual Design Requirements

Preserve Serrah's existing visual identity.

The interface must be:

- Minimalistic.
- Compact.
- Non-intrusive.
- Responsive.
- Compatible with existing themes.
- Visually consistent with the existing chat and Live interfaces.

Use:

- Small typography, approximately 12–13px, adjusted to the existing design system.
- Muted secondary text.
- Subtle status icons.
- Lightweight loading animations.
- Monospace typography for commands and technical identifiers.
- Smooth activity transitions.
- Accessible status colors and labels.

Avoid:

- Large dashboard cards.
- Excessive borders.
- Large progress bars.
- Bright, distracting animations.
- Permanent developer consoles.
- Unnecessary notifications.
- Excessive vertical space.
- Artificial progress percentages.

Show approximately two or three recent meaningful activities by default.

Older activities should remain accessible through an expandable history.

After completion, collapse the activity into a compact summary such as:

```text
✓ Completed · 24.3s · 8 actions
```

For partial completion:

```text
⚠ Partially completed · 6 of 8 actions
```

For failure:

```text
✕ Execution failed · View details
```

For cancellation:

```text
■ Cancelled · View completed actions
```

Never report successful completion when unresolved failures remain.

## 5. Expandable Technical Details

Each relevant activity should support expandable technical information.

Keep technical details hidden by default.

### Terminal execution

```text
⌄ Terminal · Installing dependencies

Command: npm install
Directory: K:\projects\weather-app
Status: Running
Elapsed: 4.2s
Process ID: 14280
```

After completion, display the actual exit code, duration and available sanitized output.

### Browser execution

```text
⌄ Browser · Inspecting page

Tool: Agent Browser
Action: snapshot
Status: Completed
Duration: 340ms
```

### Skill execution

```text
⌄ Skill · Agent Browser

Source: Installed skill
Dependency: agent-browser
Version: Detected installed version
Action: snapshot
Status: Executing
```

### Model request

```text
⌄ Model · Generating response

Provider: Active provider
Model: Active model identifier
Mode: Classic
Status: Streaming
Elapsed: 2.4s
```

### Error recovery

```text
⌄ Recovery · Browser element not found

Error category: ElementNotFound
Failed action: Read element
Recovery strategy: Refresh page snapshot
Attempt: 1
Status: Recovered
```

Only display fields that are genuinely available.

Never invent process IDs, model names, token counts, timings, versions, commands, or recovery strategies.

## 6. Centralized Execution Event System

Implement or extend a unified execution event system shared across all supported execution pipelines.

Preferred conceptual architecture:

```text
Classic Execution Pipeline ──┐
Live Execution Pipeline ─────┤
Model Router ────────────────┤
Tool Executor ───────────────┤
Browser Automation ──────────┤
Windows Automation ──────────┤
Terminal Executor ───────────┼── Unified Execution Events
Skill Runtime ───────────────┤             │
Dependency Manager ──────────┤             ▼
Error Recovery ──────────────┤      Existing IPC Bridge
MCP Integrations ────────────┤             │
Memory / Checkpoints ────────┘             ▼
                                    React Activity UI
```

Adapt this architecture to the actual repository.

Use the existing event transport if it supports the required functionality.

Do not introduce unnecessary networking services, polling systems, or external telemetry dependencies.

## 7. Structured Event Schema

Define a consistent, validated, versioned event schema.

An illustrative event structure:

```javascript
{
  schemaVersion: 1,
  eventId: "unique-event-id",
  executionId: "execution-id",
  sessionId: "session-id",
  conversationId: "conversation-id",
  parentOperationId: null,
  operationId: "operation-id",
  sequence: 12,

  mode: "classic",
  category: "terminal",
  event: "operation.started",
  status: "running",

  title: "Installing dependencies",
  summary: "Running npm install",

  timestamp: Date.now(),

  metadata: {
    tool: "terminal",
    command: "npm install",
    workingDirectory: "K:\\projects\\weather-app"
  }
}
```

Adapt field names and types to existing repository conventions.

Support operation lifecycle events including:

```text
execution.started
execution.completed
execution.failed
execution.cancelled
execution.interrupted

operation.queued
operation.started
operation.progress
operation.waiting
operation.completed
operation.failed
operation.cancelled
operation.skipped

model.request.started
model.streaming
model.request.completed
model.request.failed
model.fallback.started
model.fallback.completed

tool.started
tool.completed
tool.failed

skill.discovered
skill.selected
skill.loaded
skill.execution.started
skill.execution.completed
skill.execution.failed

dependency.detected
dependency.missing
dependency.install.started
dependency.install.completed
dependency.install.failed
dependency.verified

recovery.started
recovery.retrying
recovery.completed
recovery.failed

permission.requested
permission.approved
permission.denied

checkpoint.saved
checkpoint.restored
```

This list is a reference, not a requirement to create redundant event types.

Prefer a coherent schema with category, lifecycle state and structured metadata.

## 8. Execution Categories

Instrument all existing supported capabilities.

### Model and provider activity

Expose:

- Active model identifier.
- Provider.
- Request started.
- Waiting for response.
- Streaming started.
- Request duration.
- API errors.
- Rate limits.
- Timeouts.
- Fallback selection.
- Fallback success or failure.
- Token usage when actually available.

Do not emit an activity event for every streamed token.

### Tool execution

Expose:

- Actual tool name.
- Human-readable action.
- Sanitized arguments.
- Execution duration.
- Completion status.
- Error classification.
- Available result summary.

### Terminal and project creation

Expose:

- Actual commands.
- Working directory.
- Process start and exit.
- Exit codes.
- Bounded stdout and stderr.
- File scaffolding.
- Dependency installation.
- Build and test execution.
- Development server startup.
- Verification results.

Do not claim that a project works merely because files were created.

### Browser automation

Expose:

- Browser launch.
- Navigation.
- Page inspection.
- DOM or accessibility snapshot.
- Element interaction.
- Data extraction.
- Browser errors.
- Recovery attempts.

### OS-level automation

Expose:

- Application detection.
- Application launch.
- Window inspection.
- UI interaction.
- File operations.
- Process management.
- OS-level errors.
- Permission requests.
- Verification of completed actions.

### Skill Runtime and Smart Skill Discovery

Integrate with the existing Hermes-inspired skill system.

Expose:

- Skill discovery.
- Skill selection.
- Skill loading.
- Supporting resource loading.
- Dependency checking.
- Skill execution.
- Skill completion or failure.
- Skill rejection or safety blocking.

### Dependency Manager

Expose:

- Dependency detection.
- Installed version when available.
- Missing dependencies.
- Approval requirements.
- Installation progress.
- Verification.
- Rollback.
- Failed or unverified installation status.

Do not mark dependencies ready before verification succeeds.

### Error Recovery

Integrate directly with Priority 4.

Expose:

- Original failure.
- Error classification.
- Recovery strategy.
- Retry attempts.
- Alternative execution path.
- Recovery result.
- Resumed execution.
- Unresolved failures.
- Uncertain side effects requiring verification.

Do not hide failures simply because recovery succeeded.

### MCP

Expose:

- Server connection.
- Authentication requirements.
- Tool discovery.
- Tool invocation.
- Response status.
- Connection failures.

### Memory and context

Expose meaningful operations such as:

```text
✓ Memory · Relevant context retrieved
✓ Context · Project information loaded
```

Do not display private memory contents in activity previews.

### Checkpoints

Where supported by existing infrastructure, expose:

- Checkpoint saved.
- Execution interrupted.
- Previous execution restored.
- Completed operations preserved.
- Uncertain operations requiring review.

Do not implement the entire future Persistent Checkpoints priority as part of this feature.

## 9. Classic Mode Integration

In Classic mode:

- Show activity feedback as soon as real execution begins.
- Associate activities with the correct assistant response and execution.
- Update activities during streaming and tool calls.
- Allow multiple sequential or concurrent tool operations.
- Preserve activity history when the final response appears.
- Collapse completed execution into a compact summary.
- Allow users to reopen technical details.

Activity feedback must not block normal response rendering.

## 10. Live Mode Integration

In Live mode:

- Display the same shared activity component within the existing Live interface.
- Update activities while the user and assistant are communicating.
- Preserve correct execution state during interruptions.
- Support multiple operations within a voice session.
- Avoid interfering with audio playback, microphone capture, or real-time conversation.

Implement optional spoken acknowledgements for significant execution milestones, if compatible with the existing Live architecture.

Examples:

```text
"The project structure is ready."

"The installation failed. I'm checking the cause."

"I've recovered from the error and resumed the task."
```

Spoken acknowledgements must:

- Be triggered by actual execution events.
- Be concise.
- Be configurable.
- Be rate-limited.
- Avoid repeating every technical event.
- Never interrupt the user unnecessarily.
- Never create recursive model or tool calls.
- Respect existing interruption and audio queue behavior.

Visual activity feedback must remain functional even if spoken acknowledgements are disabled.

## 11. Accuracy and Execution Integrity

This is the most important requirement.

The activity system must be event-driven, not simulated by the language model.

Never generate fake progress messages.

Never claim:

- A file was created before successful creation.
- A command succeeded before its result is known.
- A dependency is ready before verification.
- A model fallback succeeded before a valid response.
- A recovery succeeded before its result is confirmed.
- A task is complete while required operations remain unresolved.

Clearly distinguish:

```text
Planned
Queued
Running
Waiting
Completed
Failed
Recovering
Recovered
Skipped
Cancelled
Interrupted
Uncertain
```

An operation being planned does not mean it has started.

An operation returning successfully does not necessarily mean the user's overall task has succeeded.

Support partial completion and uncertain execution states.

## 12. Security and Privacy

Technical transparency must not compromise security.

Sanitize sensitive information before it reaches the frontend, persisted traces, or exported logs.

Never expose:

- API keys.
- Authorization headers.
- OAuth tokens.
- Passwords.
- Session cookies.
- Authentication credentials.
- Secret environment variables.
- Private system prompts.
- Hidden model reasoning or chain-of-thought.
- Sensitive tool payloads.
- Unnecessary private user information.

Sanitize:

- Command-line arguments.
- URLs and query parameters.
- HTTP headers.
- Terminal output.
- Error messages.
- Tool arguments.
- Tool responses.
- Nested metadata objects.

Apply bounded output limits.

Do not rely exclusively on frontend masking.

Ensure untrusted tool output is rendered as data, not executable HTML or instructions.

Do not weaken existing permission checks, skill safety screening, dependency installation restrictions, or execution safeguards.

The activity system must be observational and must not grant additional execution permissions.

## 13. Performance Requirements

The activity system must not noticeably slow down Serrah.

Implement:

- Lightweight event emission.
- Efficient frontend state updates.
- Event batching for high-frequency output.
- Bounded terminal output buffers.
- Event deduplication.
- Bounded activity history.
- Listener cleanup.
- Protection against memory leaks.
- Efficient handling of long-running tasks.
- Correct handling of concurrent operations.

Do not send individual events for every token, terminal character, mouse movement, or audio frame.

Prefer meaningful milestones and throttled progress updates.

Telemetry failures must not crash or block the main execution pipeline.

## 14. Reliability and Lifecycle Management

Handle:

- Multiple simultaneous executions.
- Nested tool calls.
- Concurrent operations.
- Duplicate events.
- Out-of-order events.
- Delayed events.
- Conversation switching.
- Live session interruption.
- User cancellation.
- Sidecar disconnection.
- Frontend reconnection.
- Application restart.
- Tool timeout.
- Model timeout.
- Recovery failure.

Use stable execution and operation identifiers.

Use sequence information or another reliable ordering mechanism.

Ensure a late event cannot incorrectly change a completed operation back to running.

If the frontend disconnects, recover available execution state on reconnection using existing infrastructure or a bounded state snapshot.

If execution is interrupted and its result is unknown, display an interrupted or uncertain state rather than falsely reporting success or failure.

The trace system must never replay tool actions merely to reconstruct UI history.

## 15. Cancellation and Permissions

Integrate with existing cancellation and approval mechanisms.

When execution is cancelled:

- Display cancellation requested.
- Display confirmed cancellation when acknowledged.
- Preserve previously completed operations.
- Identify operations whose outcomes remain uncertain.
- Prevent stale running indicators.

If an operation requires approval:

```text
◌ Permission · Waiting for approval
```

Use the existing approval interface.

Do not introduce automatic approval or bypass security restrictions.

If cancellation is not supported by a particular operation, accurately display that limitation.

## 16. Activity History

Provide a compact expandable history for each execution.

History should include:

- Chronological operations.
- Technical details.
- Execution duration.
- Failed operations.
- Recovery attempts.
- Completed operations.
- Final execution state.

Reuse existing conversation persistence where appropriate.

If persistent activity history is introduced, implement bounded retention and sanitize information before storage.

Do not store unlimited raw terminal output.

Do not send execution telemetry to external services.

## 17. User Settings

Integrate lightweight settings into the existing settings interface where appropriate.

Suggested options:

```text
Show execution activity: On
Show technical details by default: Off
Spoken activity acknowledgements: Off
```

The default experience must remain minimalistic.

Technical details should be available on demand without requiring a developer mode.

Avoid adding a large dedicated settings section unless necessary.

## 18. Testing Requirements

Do not mark this feature complete based solely on mocked events or successful compilation.
