// One execution trace for Classic, Live and background work (Priority 4.5).
//
// The trace is observational only: it never runs, approves or retries an action. Every value that reaches the UI or
// the JSON file goes through an allowlist and a sanitizer here, not in the frontend. A tool result, prompt, page or
// error body is never stored raw: only a bounded, redacted preview where the request explicitly asks for one
// (terminal output and commands). No token-by-token events: callers report meaningful milestones.
import { createHash, randomUUID } from 'node:crypto';
import { describe } from './activity.mjs';

export const TRACE_SCHEMA = 1;
export const TRACE_LIMIT = 120;
const MAX_HISTORY = 12;
const MAX_EXECUTIONS = 80;
const MAX_OPS_PER_EXECUTION = 1000;
const MAX_AGE_MS = 30 * 60_000;
const MAX_TITLE = 100;
const MAX_OUTPUT = 320;

const ACTIVE = new Set(['queued', 'running', 'waiting', 'streaming', 'recovering', 'cancelling']);
const TERMINAL = new Set(['completed', 'recovered', 'failed', 'cancelled', 'interrupted', 'uncertain', 'partial', 'skipped']);
const STATUSES = new Set([...ACTIVE, ...TERMINAL]);
const CATEGORIES = new Set(['Execution', 'Agent', 'Swarm', 'Model', 'Router', 'Browser', 'Dependency', 'Skill', 'Terminal', 'Desktop', 'MCP', 'Memory', 'Checkpoint', 'Permission', 'Recovery', 'Tool']);
const MODES = new Set(['classic', 'live', 'background']);
const TOOL_NAMES = /^[\w.:-]{1,120}$/;
const ID = /^[\w./:-]{1,160}$/;

const str = (v) => (typeof v === 'string' ? v : '');
const number = (v) => Number.isSafeInteger(v) && Math.abs(v) < 1e12;
const bool = (v) => typeof v === 'boolean';
const hash = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 24);
const identifier = (s) => (typeof s === 'string' && ID.test(s) ? s : undefined);

// ---------- redaction and bounded previews ----------
// These are deliberately conservative. A secret-looking value is replaced, not shortened. We do not try to detect every
// possible credential (that would redact ordinary prose); the trace only accepts known fields, and everything else is
// dropped before it gets here.
const CREDENTIAL = /(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{12,}|AIza[0-9A-Za-z_-]{20,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})/g;
const NAMED_SECRET = /\b(api[_-]?key|secret|token|password|passwd|pwd|authorization|cookie|credential|client[_-]?secret)\b(\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi;
const BEARER_SECRET = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi;
const ENV_SECRET = /\b([A-Za-z_][A-Za-z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASS|PWD|AUTH|COOKIE|CREDENTIAL)[A-Za-z0-9_]*)\s*=\s*("[^"]*"|'[^']*'|[^\s]+)/g;
const FLAG_SECRET = /(^|\s)(--?(?:password|passwd|pwd|token|secret|api-?key|auth|authorization|key|cookie|session)(?:=|\s+))("[^"]*"|'[^']*'|[^\s]+)/gi;
const QUERY_SECRET = /([?&](?:key|token|secret|password|passwd|pwd|access[_-]?token|api[_-]?key|apikey|auth|code|state|session)=)[^&\s#]*/gi;
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]/g;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

// Order matters: a header value such as "Bearer <token>" must lose the token before the header name is redacted.
const redactSecrets = (s) => s
  .replace(CREDENTIAL, '[redacted]')
  .replace(BEARER_SECRET, (whole, scheme) => `${scheme} [redacted]`)
  .replace(ENV_SECRET, '$1=[redacted]')
  .replace(FLAG_SECRET, '$1$2[redacted]')
  .replace(NAMED_SECRET, (whole, name, sep) => `${name}${sep}[redacted]`);

export function safeText(value, max = 160) {
  const s = redactSecrets(String(value ?? '').replace(ANSI, '').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim());
  return s.length > max ? `${s.slice(0, Math.max(0, max - 1))}…` : s;
}

// A URL's origin and path are useful; its query can carry a token, so it is dropped.
export function safeUrl(value) {
  const s = String(value ?? '').trim();
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return safeText(s, 160);
    return safeText(`${u.origin}${u.pathname}`, 160);
  } catch {
    return safeText(s.replace(/[?#].*$/, ''), 160);
  }
}

// Commands are shown, because that is what the request asks for, but secrets and query strings are removed first.
export function safeCommand(value, max = 240) {
  let s = safeText(value, Math.max(max * 2, 240));
  s = s.replace(QUERY_SECRET, '$1[redacted]')
    .replace(/\bhttps?:\/\/[^\s"'`]+/gi, (u) => safeUrl(u));
  s = redactSecrets(s);
  return s.length > max ? `${s.slice(0, Math.max(0, max - 1))}…` : s;
}

// A local path, with the user's home folder shortened. No path is guessed from a command.
export function safePath(value) {
  let s = safeText(value, 200);
  s = s.replace(/\b[A-Za-z]:\\Users\\[^\\/:*?"<>|]+/g, '~')
    .replace(/^\/(?:Users|home)\/[^/]+/g, '~');
  return s;
}

export function safeOutput(value) {
  const s = redactSecrets(String(value ?? '').replace(ANSI, '').replace(CONTROL, '').replace(QUERY_SECRET, '$1[redacted]'));
  return s.length > MAX_OUTPUT ? `${s.slice(0, MAX_OUTPUT - 1)}…` : s;
}

// Strict metadata allowlist. Fields not named here never reach an event, the UI or the file.
export function safeMetadata(category, input) {
  const out = {};
  const data = input && typeof input === 'object' ? input : {};
  const text = (key, max = 160) => { const v = safeText(data[key], max); if (v) out[key] = v; };
  const ident = (key) => { const v = identifier(data[key]); if (v) out[key] = v; };
  const int = (key) => { if (number(data[key])) out[key] = data[key]; };
  const flag = (key) => { if (bool(data[key])) out[key] = data[key]; };
  for (const key of ['provider', 'model', 'version', 'errorCategory', 'strategy', 'decision', 'server', 'mcpTool', 'action', 'skill', 'dependency', 'executable', 'manager', 'package', 'reason', 'swarmId', 'workerId', 'taskId', 'parentExecutionId', 'messageId', 'artifactId', 'resourceId']) ident(key);
  for (const key of ['durationMs', 'attempt', 'retryAttempt', 'exitCode', 'pid', 'inputTokens', 'outputTokens', 'cachedTokens', 'totalTokens', 'count', 'actionCount', 'completedCount', 'failedCount', 'uncertainCount']) int(key);
  for (const key of ['changed', 'verified', 'killed', 'abortedBefore']) flag(key);
  if (['Terminal', 'Dependency'].includes(category)) {
    const command = safeCommand(data.command ?? '');
    const cwd = safePath(data.workingDirectory ?? '');
    const output = safeOutput(data.output ?? '');
    if (command) out.command = command;
    if (cwd) out.workingDirectory = cwd;
    if (output) out.output = output;
  }
  if (['Browser', 'MCP', 'Desktop', 'Tool'].includes(category)) {
    const url = safeUrl(data.url ?? '');
    if (url) out.url = url;
    text('target', 120);
    text('app', 80);
  }
  // A short, sanitized error sentence is useful only for the Recovery category; raw errors stay out of every category.
  if (category === 'Recovery' || category === 'Dependency' || category === 'Permission' || category === 'Router' || category === 'Checkpoint') text('summary', 160);
  return out;
}

// ---------- event shape ----------
function eventName(category, status) {
  if (category === 'Execution') return status === 'running' ? 'execution.started' : status === 'cancelling' ? 'execution.cancelling' : `execution.${status}`;
  if (category === 'Model') return status === 'waiting' ? 'model.request.started' : status === 'streaming' ? 'model.streaming' : status === 'completed' ? 'model.request.completed' : status === 'failed' ? 'model.request.failed' : status === 'cancelled' ? 'model.request.cancelled' : 'model.request.updated';
  if (category === 'Router') return status === 'completed' || status === 'recovered' ? 'model.fallback.completed' : 'model.fallback.started';
  if (category === 'Recovery') return status === 'running' || status === 'queued' ? 'recovery.started' : status === 'recovering' ? 'recovery.retrying' : status === 'completed' || status === 'recovered' ? 'recovery.completed' : status === 'failed' ? 'recovery.failed' : 'recovery.updated';
  if (category === 'Permission') return status === 'waiting' || status === 'queued' ? 'permission.requested' : status === 'completed' ? 'permission.approved' : status === 'cancelled' || status === 'failed' ? 'permission.denied' : 'permission.updated';
  if (category === 'Dependency') return status === 'waiting' ? 'dependency.detected' : status === 'running' ? 'dependency.install.started' : status === 'completed' || status === 'recovered' ? 'dependency.install.completed' : status === 'failed' ? 'dependency.install.failed' : 'dependency.updated';
  if (category === 'Skill') return status === 'running' ? 'skill.execution.started' : status === 'completed' || status === 'recovered' ? 'skill.execution.completed' : status === 'failed' ? 'skill.execution.failed' : 'skill.updated';
  if (category === 'Checkpoint') return status === 'completed' || status === 'recovered' ? 'checkpoint.saved' : status === 'interrupted' ? 'checkpoint.restored' : 'checkpoint.updated';
  if (category === 'Tool') return `tool.${status}`;
  return `operation.${status}`;
}

const human = (name) => String(name ?? 'operation').replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
function titleOf(category, tool, args, status) {
  if (category === 'Execution') return 'Execution';
  if (category === 'Recovery') return safeText(`Recovery · ${human(tool)}`, MAX_TITLE);
  if (category === 'Permission') return safeText(`Permission · ${human(tool)}`, MAX_TITLE);
  if (category === 'Checkpoint') return safeText(`Checkpoint · ${human(tool)}`, MAX_TITLE);
  let d = null;
  try { d = describe(tool, args); } catch {}
  // describe() has [while running, once done]; a failure still reads better as what it was trying to do.
  const words = d ? (TERMINAL.has(status) && status !== 'failed' && status !== 'cancelled' && status !== 'interrupted' && status !== 'uncertain' ? d[1] : d[0]) : human(tool);
  return safeText(words, MAX_TITLE);
}
function summaryOf(status, data, category) {
  if ((category === 'Permission' || category === 'Recovery' || category === 'Dependency' || category === 'Router' || category === 'Checkpoint') && data?.summary) return safeText(data.summary, 160);
  if (status === 'queued') return 'Queued';
  if (status === 'running') return 'Running';
  if (status === 'waiting') return 'Waiting';
  if (status === 'streaming') return 'Streaming';
  if (status === 'recovering') return 'Recovering';
  if (status === 'cancelling') return 'Cancelling';
  if (status === 'completed') return 'Completed';
  if (status === 'recovered') return 'Recovered';
  if (status === 'failed') return data?.errorCategory ? `Failed · ${safeText(data.errorCategory, 60)}` : 'Failed';
  if (status === 'cancelled') return 'Cancelled';
  if (status === 'interrupted') return 'Interrupted';
  if (status === 'uncertain') return 'Outcome uncertain';
  if (status === 'partial') return 'Partly completed';
  if (status === 'skipped') return 'Skipped';
  return status;
}

export function validTraceEvent(e) {
  return !!e && e.schemaVersion === TRACE_SCHEMA && /^[a-f\d-]{36}$/.test(e.eventId)
    && /^[a-f\d-]{36}$/.test(e.executionId) && /^[a-f\d]{24}$/.test(e.operationId)
    && Number.isSafeInteger(e.sequence) && e.sequence > 0 && Number.isFinite(e.timestamp)
    && STATUSES.has(e.status) && CATEGORIES.has(e.category) && TOOL_NAMES.test(e.tool)
    && MODES.has(e.mode) && typeof e.event === 'string' && e.event.length <= 80
    && (e.parentOperationId == null || /^[a-f\d]{24}$/.test(e.parentOperationId))
    && Number.isFinite(e.startedAt);
}

export function createExecutionTrace({ emit, now = Date.now, limit = TRACE_LIMIT, restored = [], maxAgeMs = MAX_AGE_MS } = {}) {
  let sequence = 0, current = null;
  const operations = new Map(); // display snapshots, bounded
  const executions = new Map(); // key → execution summary + counters (independent of evicted snapshots)
  const byId = new Map(); // execution id → execution summary
  const publish = (event) => { try { emit?.(event); } catch {} };
  const keyOfId = new Map();

  const isTerminal = (s) => TERMINAL.has(s);
  const activeCount = (execution) => { let n = 0; for (const s of execution.ops.values()) if (ACTIVE.has(s)) n++; return n; };

  function trim() {
    const cutoff = now() - maxAgeMs;
    for (const [id, e] of operations) {
      if (isTerminal(e.status) && e.timestamp < cutoff) operations.delete(id);
    }
    while (operations.size > limit) {
      let victim = null;
      // Prefer a finished operation from a finished execution; never let a snapshot edge out live work first.
      for (const [id, e] of operations) {
        const ex = byId.get(e.executionId);
        if (isTerminal(e.status) && ex?.ended) { victim = id; break; }
      }
      if (!victim) for (const [id, e] of operations) if (isTerminal(e.status)) { victim = id; break; }
      if (!victim) victim = operations.keys().next().value;
      operations.delete(victim);
    }
  }

  function trimExecutions() {
    while (executions.size > MAX_EXECUTIONS) {
      let victim = null;
      for (const [key, ex] of executions) if (ex.ended) { victim = key; break; }
      if (victim == null) victim = executions.keys().next().value;
      const ex = executions.get(victim);
      executions.delete(victim);
      if (ex) { byId.delete(ex.id); keyOfId.delete(ex.id); }
    }
  }

  function newExecution(key, mode, options) {
    const id = randomUUID();
    const at = now();
    const execution = {
      id, key, mode: MODES.has(mode) ? mode : 'classic', startedAt: at, endedAt: null, ended: false, finalStatus: null,
      sessionId: identifier(options.session) ?? null, conversationId: identifier(options.conversation) ?? null,
      parentOperationId: identifier(options.parent) ?? null,
      ops: new Map(), // operationId → latest status, including snapshots evicted from display
      opStart: new Map(), // operationId → first seen time (kept after the snapshot is evicted)
      counts: { queued: 0, running: 0, waiting: 0, streaming: 0, recovering: 0, cancelling: 0, completed: 0, recovered: 0, failed: 0, cancelled: 0, interrupted: 0, uncertain: 0, partial: 0, skipped: 0 },
      total: 0, lateEvents: 0,
    };
    executions.set(key, execution);
    byId.set(id, execution); keyOfId.set(id, key);
    trimExecutions();
    return execution;
  }

  function setStatus(execution, operationId, next, priorStatus) {
    if (next !== priorStatus) {
      if (priorStatus && Object.hasOwn(execution.counts, priorStatus)) execution.counts[priorStatus] = Math.max(0, execution.counts[priorStatus] - 1);
      if (Object.hasOwn(execution.counts, next)) execution.counts[next]++;
    }
    if (!execution.ops.has(operationId)) execution.total++;
    execution.ops.set(operationId, next);
    if (execution.ops.size > MAX_OPS_PER_EXECUTION) execution.ops.delete(execution.ops.keys().next().value);
  }

  function apply(execution, id, category, tool, status, data = {}, parentOperationId = null) {
    if (!execution || execution.ended || !CATEGORIES.has(category) || !TOOL_NAMES.test(tool) || !STATUSES.has(status)) return null;
    if (category === 'Execution' && !['running', 'cancelling', 'completed', 'failed', 'cancelled', 'interrupted', 'uncertain', 'partial'].includes(status)) return null;
    const operationId = hash(`${execution.id}:${id}`);
    const priorStatus = execution.ops.get(operationId);
    if (priorStatus && isTerminal(priorStatus)) return null;
    if (priorStatus === status && status !== 'recovering') return null;
    const prior = operations.get(operationId);
    const timestamp = now();
    if (priorStatus && !execution.opStart.has(operationId)) execution.opStart.set(operationId, timestamp);
    if (!execution.opStart.has(operationId)) execution.opStart.set(operationId, timestamp);
    const meta = safeMetadata(category, { ...(data.args && typeof data.args === 'object' ? data.args : {}), ...data });
    // History keeps meaningful transitions, not a replay of repeated retry notices or identical progress ticks.
    const history = Array.isArray(prior?.history) ? [...prior.history] : [];
    const beforeHistory = history.length;
    const last = history.at(-1);
    if (!last || last.status !== status || JSON.stringify(last.metadata ?? {}) !== JSON.stringify(meta)) {
      history.push({ status, timestamp, event: eventName(category, status), metadata: meta });
      if (history.length > MAX_HISTORY) history.splice(0, history.length - MAX_HISTORY);
    }
    // Repeated recovery notices and identical progress ticks are not new events.
    if (prior && priorStatus === status && history.length === beforeHistory) return null;
    const startedAt = Number.isFinite(prior?.startedAt) ? prior.startedAt : (execution.opStart.get(operationId) ?? timestamp);
    const enriched = {
      ...meta,
      ...(category === 'Execution' ? {
        durationMs: Math.max(0, timestamp - execution.startedAt),
        actionCount: Math.max(0, execution.total - 1),
        completedCount: execution.counts.completed,
        failedCount: execution.counts.failed,
        uncertainCount: execution.counts.uncertain,
      } : {}),
    };
    const event = {
      schemaVersion: TRACE_SCHEMA,
      eventId: randomUUID(),
      executionId: execution.id,
      sessionId: execution.sessionId,
      conversationId: execution.conversationId,
      parentOperationId: parentOperationId && /^[a-f\d]{24}$/.test(parentOperationId) ? parentOperationId : null,
      operationId,
      sequence: ++sequence,
      mode: execution.mode,
      category,
      event: eventName(category, status),
      tool,
      status,
      title: titleOf(category, tool, data.args, status),
      summary: summaryOf(status, data, category),
      timestamp,
      startedAt: Math.min(startedAt, timestamp),
      metadata: { ...(prior?.metadata ?? {}), ...enriched },
      history,
    };
    setStatus(execution, operationId, status, priorStatus);
    operations.set(operationId, event);
    trim();
    if (category === 'Execution' && isTerminal(status)) {
      execution.ended = true;
      execution.endedAt = timestamp;
      execution.finalStatus = status;
      if (execution.ops.get(operationId) === status) execution.ops.set(operationId, status);
    }
    publish(structuredClone(event));
    return event;
  }

  // Restore is data only: no action is replayed. Every field is re-validated and metadata is re-sanitized.
  const stateInput = Array.isArray(restored) ? { operations: restored } : (restored && typeof restored === 'object' ? restored : {});
  const restoredOperations = Array.isArray(stateInput.operations) ? stateInput.operations : [];
  const restoredExecutions = Array.isArray(stateInput.executions) ? stateInput.executions : [];
  for (const e of restoredExecutions.slice(-MAX_EXECUTIONS)) {
    if (!e || !/^[a-f\d-]{36}$/.test(e.id) || !MODES.has(e.mode) || !Number.isFinite(e.startedAt)) continue;
    if (executions.has(e.key)) continue;
    const execution = newExecution(String(e.key ?? `restored-${e.id}`), e.mode, { session: e.sessionId, conversation: e.conversationId, parent: e.parentOperationId });
    execution.id = e.id; byId.delete(execution.id); byId.set(e.id, execution); keyOfId.set(e.id, execution.key);
    execution.startedAt = e.startedAt;
    execution.ended = true; execution.endedAt = Number.isFinite(e.endedAt) ? e.endedAt : e.startedAt;
    execution.finalStatus = isTerminal(e.finalStatus) ? e.finalStatus : 'interrupted';
    if (e.counts && typeof e.counts === 'object') for (const s of STATUSES) if (number(e.counts[s]) && e.counts[s] >= 0) execution.counts[s] = e.counts[s];
    if (number(e.total)) execution.total = e.total;
  }
  for (const e of restoredOperations.slice(-limit)) {
    if (!validTraceEvent(e)) continue;
    sequence = Math.max(sequence, e.sequence);
    const execution = byId.get(e.executionId) ?? (() => {
      const ex = newExecution(`restored-${e.executionId}`, e.mode, {});
      ex.id = e.executionId; byId.delete(ex.id); byId.set(e.executionId, ex); keyOfId.set(e.executionId, ex.key);
      ex.startedAt = e.startedAt; ex.ended = true; ex.endedAt = e.timestamp; ex.finalStatus = 'interrupted';
      return ex;
    })();
    const status = isTerminal(e.status) ? e.status : 'interrupted';
    if (isTerminal(e.status) && !execution.ops.has(e.operationId)) setStatus(execution, e.operationId, status, undefined);
    const meta = safeMetadata(e.category, e.metadata ?? {});
    const history = (Array.isArray(e.history) ? e.history : []).slice(-MAX_HISTORY)
      .filter((h) => h && STATUSES.has(h.status) && Number.isFinite(h.timestamp))
      .map((h) => ({ status: h.status, timestamp: h.timestamp, event: typeof h.event === 'string' ? safeText(h.event, 80) : eventName(e.category, h.status), metadata: safeMetadata(e.category, h.metadata ?? {}) }));
    if (!isTerminal(e.status)) history.push({ status: 'interrupted', timestamp: e.timestamp, event: 'operation.interrupted', metadata: {} });
    const event = {
      ...e, status, event: eventName(e.category, status), title: safeText(e.title || human(e.tool), MAX_TITLE),
      summary: status === 'interrupted' ? 'Interrupted by restart' : summaryOf(status, meta, e.category),
      startedAt: Number.isFinite(e.startedAt) ? e.startedAt : e.timestamp,
      metadata: meta, history: history.slice(-MAX_HISTORY), parentOperationId: e.parentOperationId ?? null,
    };
    operations.set(event.operationId, event);
    if (!execution.ended) execution.ended = true;
    trim();
  }
  for (const [id, e] of operations) if (!byId.has(e.executionId)) operations.delete(id);

  const keyFor = (request) => request ?? current;
  return {
    begin(request = current ?? randomUUID(), mode = 'classic', options = {}) {
      const key = request;
      current = key;
      const existing = executions.get(key);
      if (existing && !existing.ended) return key;
      const execution = newExecution(key, mode, options);
      // The execution row itself is an operation so the UI has one ordered entry for the whole run.
      apply(execution, 'execution', 'Execution', 'execution', 'running');
      return key;
    },
    record(request, id, category, tool, status, data) { return apply(executions.get(keyFor(request)), id, category, tool, status, data); },
    /** A cancellation was requested but not yet confirmed. */
    requestCancel(request = current) {
      const ex = executions.get(keyFor(request));
      if (!ex || ex.ended) return;
      apply(ex, 'execution', 'Execution', 'execution', 'cancelling');
    },
    /** Finish one execution. Terminal status is computed from counters, not from retained display snapshots. */
    finish(request = current, status = 'completed') {
      const ex = executions.get(keyFor(request));
      if (!ex || ex.ended) return;
      if (!['completed', 'failed', 'cancelled', 'interrupted', 'uncertain', 'partial'].includes(status)) status = 'completed';
      const at = now();
      for (const [operationId, currentStatus] of [...ex.ops]) {
        if (!ACTIVE.has(currentStatus) || operationId === hash(`${ex.id}:execution`)) continue;
        const prior = operations.get(operationId);
        if (prior) {
          const next = {
            ...prior, eventId: randomUUID(), sequence: ++sequence, timestamp: at, status: 'uncertain',
            event: eventName(prior.category, 'uncertain'), summary: 'Outcome uncertain',
            history: [...prior.history, { status: 'uncertain', timestamp: at, event: eventName(prior.category, 'uncertain'), metadata: {} }].slice(-MAX_HISTORY),
          };
          operations.set(operationId, next);
          publish(structuredClone(next));
        }
        setStatus(ex, operationId, 'uncertain', currentStatus);
      }
      const c = ex.counts;
      let final = status;
      if (c.uncertain > 0 || c.interrupted > 0) final = status === 'completed' ? 'uncertain' : status;
      else if (status === 'completed') {
        if (c.failed > 0 && c.completed + c.recovered > 0) final = 'partial';
        else if (c.failed > 0 && c.completed + c.recovered === 0) final = 'failed';
      }
      apply(ex, 'execution', 'Execution', 'execution', final, { durationMs: 0 });
      // apply marks ended and publishes the row; expose the counters for the panel and future restores.
      ex.finalStatus = final;
      ex.endedAt = at;
      return final;
    },
    /** Live's turnComplete can arrive while a non-blocking tool is still running: don't freeze it too early. */
    hasUnresolved(request = current) {
      const ex = executions.get(keyFor(request));
      return !!ex && !ex.ended && activeCount(ex) > 0;
    },
    /** Every unfinished execution at shutdown/disconnect becomes interrupted; nothing is marked failed without evidence. */
    interruptAll() {
      for (const ex of [...executions.values()]) if (!ex.ended) this.finish(ex.key, 'interrupted');
    },
    observe(kind, data = {}) {
      try {
        if (!kind || !data || typeof data !== 'object') return;
        // Background agents own an execution keyed by the agent, not by the chat turn that spawned them.
        if (kind === 'agent_start') {
          const key = `agent:${data.id ?? randomUUID()}`;
          this.begin(key, 'background', { conversation: data.id });
          const ex = executions.get(key);
          return ex ? apply(ex, `agent:${data.id ?? key}`, 'Agent', identifier(data.type) ?? 'agent', 'running', { ...data, provider: data.provider, model: data.model }, null) : undefined;
        }
        const request = data.turn ?? current;
        // Before the first request (and in a child process) there is no execution to attach an observation to.
        if (request == null || request === 0) return;
        if (!executions.has(request)) this.begin(request, data.mode === 'live' ? 'live' : 'classic', { session: data.session, conversation: data.conversation });
        const ex = executions.get(request);
        if (!ex || ex.ended) { if (ex) ex.lateEvents++; return; }
        const name = identifier(data.name) ?? identifier(data.tool) ?? 'tool';
        const skillTool = identifier(data.skill) || name;
        const opId = `tool:${data.id ?? name}`;
        const category = data.category && CATEGORIES.has(data.category) ? data.category : categoryFor(name);
        const parent = data.parent ? hash(`${ex.id}:${data.parent}`) : null;
        switch (kind) {
          case 'tool_started':
            return apply(ex, opId, category, name, 'running', { ...data, durationMs: data.ms ?? data.durationMs, errorCategory: data.category ?? data.errorCategory }, parent);
          case 'tool_progress':
            return apply(ex, opId, category, name, 'running', { ...data, durationMs: data.ms ?? data.durationMs, errorCategory: data.category ?? data.errorCategory }, parent);
          case 'tool_outcome': {
            const recovered = !!data.ok && ex.ops.get(hash(`${ex.id}:${opId}`)) === 'recovering';
            const status = data.abortedBefore ? 'cancelled' : data.reason === 'aborted' ? 'uncertain' : data.ok ? (recovered ? 'recovered' : 'completed') : 'failed';
            const result = apply(ex, opId, category, name, status, { ...data, durationMs: data.ms ?? data.durationMs, errorCategory: data.category ?? data.errorCategory }, parent);
            // Settle the paired recovery row (if any) with the tool's outcome.
            const recoveryId = hash(`${ex.id}:recovery:${data.id ?? name}`);
            if (ex.ops.has(recoveryId)) apply(ex, `recovery:${data.id ?? name}`, 'Recovery', name, data.ok ? 'completed' : 'failed', { ...data, durationMs: data.ms ?? data.durationMs, errorCategory: data.category ?? data.errorCategory, strategy: data.strategy }, hash(`${ex.id}:${opId}`));
            return result;
          }
          case 'recovery_attempt': {
            apply(ex, opId, category, name, 'recovering', { ...data, attempt: data.attempt, errorCategory: data.category ?? data.errorCategory }, parent);
            return apply(ex, `recovery:${data.id ?? name}`, 'Recovery', name, 'recovering', { ...data, strategy: data.strategy ?? 'bounded_read_retry', attempt: data.attempt, errorCategory: data.category ?? data.errorCategory, summary: data.summary }, hash(`${ex.id}:${opId}`));
          }
          case 'terminal_started':
            return apply(ex, opId, 'Terminal', name, 'running', { ...data, durationMs: data.ms ?? data.durationMs }, parent);
          case 'terminal_exited':
            return apply(ex, opId, 'Terminal', name, data.ok ? 'completed' : 'failed', { ...data, durationMs: data.ms ?? data.durationMs, errorCategory: data.category ?? data.errorCategory }, parent);
          case 'permission_requested':
            return apply(ex, `permission:${data.id ?? opId}`, 'Permission', name, 'waiting', data, parent);
          case 'permission_resolved':
            return apply(ex, `permission:${data.id ?? opId}`, 'Permission', name, data.ok ? 'completed' : 'failed', data, parent);
          case 'dependency_progress':
            return apply(ex, `dependency:${data.id ?? name}:${data.executable ?? 'dependency'}`, 'Dependency', name, data.status ?? 'running', data, parent);
          case 'mcp_connect':
            return apply(ex, `mcp:${data.name ?? 'connection'}`, 'MCP', `mcp:${data.name ?? 'connection'}`, data.ok ? 'completed' : 'failed', { ...data, mcpTool: data.tool, server: data.name }, parent);
          case 'skill_load_requested':
            return apply(ex, `skill:${data.skill ?? name}`, 'Skill', skillTool, 'running', { ...data, skill: data.skill }, parent);
          case 'skill_load_result': {
            const status = data.status === 'needs_setup' ? 'waiting' : data.status === 'blocked' || data.status === 'rejected' ? 'failed' : 'completed';
            return apply(ex, `skill:${data.skill ?? name}`, 'Skill', skillTool, status, { ...data, skill: data.skill }, parent);
          }
          case 'skill_selected':
            return apply(ex, `skill-selected:${data.skill ?? name}`, 'Skill', skillTool, 'completed', { ...data, skill: data.skill }, parent);
          case 'skills_discovered':
            return apply(ex, 'skills-discovered', 'Skill', 'skills', 'completed', { count: Array.isArray(data.skills) ? data.skills.length : data.count }, parent);
          case 'agent_end': {
            const key = `agent:${data.id}`;
            if (!executions.has(key)) return;
            const ex2 = executions.get(key);
            apply(ex2, `agent:${data.id}`, 'Agent', data.type ?? 'agent', data.state === 'done' || data.state === 'completed' ? 'completed' : data.state === 'stopped' || data.state === 'cancelled' ? 'cancelled' : 'failed', data);
            return this.finish(key, data.state === 'done' || data.state === 'completed' ? 'completed' : data.state === 'stopped' || data.state === 'cancelled' ? 'cancelled' : 'failed');
          }
          default:
            return;
        }
      } catch { /* the observer must never break the caller */ }
    },
    snapshot() { trim(); return structuredClone([...operations.values()]); },
    executions() {
      trimExecutions();
      return structuredClone([...executions.values()].map((ex) => ({
        id: ex.id, key: ex.key, mode: ex.mode, startedAt: ex.startedAt, endedAt: ex.endedAt, ended: ex.ended,
        finalStatus: ex.finalStatus, sessionId: ex.sessionId, conversationId: ex.conversationId, total: ex.total,
        counts: { ...ex.counts }, lateEvents: ex.lateEvents,
      })));
    },
    state() { return { schemaVersion: TRACE_SCHEMA, savedAt: now(), executions: this.executions(), operations: this.snapshot() }; },
  };
}

function categoryFor(name) {
  if (name.startsWith('browser_')) return 'Browser';
  if (name.includes('dependency')) return 'Dependency';
  if (name.includes('skill')) return 'Skill';
  if (name === 'run_command') return 'Terminal';
  if (/window|screenshot|act_in_app/.test(name)) return 'Desktop';
  if (/connection|mcp/.test(name)) return 'MCP';
  if (/remember|forget|commitment|memory/.test(name)) return 'Memory';
  return 'Tool';
}
