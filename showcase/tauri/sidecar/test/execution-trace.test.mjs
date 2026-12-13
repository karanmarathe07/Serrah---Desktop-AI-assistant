import assert from 'node:assert/strict';
import { createExecutionTrace, safeCommand, safeMetadata, safeOutput, safePath, safeUrl, validTraceEvent } from '../execution-trace.mjs';

let clock = 1_000;
const tick = () => (clock += 10);
const clockNow = () => tick();

// ---------- lifecycle, ordering and event shape ----------
{
  const emitted = [];
  const trace = createExecutionTrace({ emit: (e) => emitted.push(e), now: clockNow, limit: 50 });
  trace.begin('request-1', 'classic', { session: 'session-abc', conversation: 'conversation-1' });
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].event, 'execution.started');
  assert.equal(emitted[0].status, 'running');
  assert.equal(emitted[0].sessionId, 'session-abc');
  trace.record('request-1', 'model', 'Model', 'response', 'waiting', { provider: 'gemini', model: 'gemini-3.8-flash' });
  trace.record('request-1', 'model', 'Model', 'response', 'streaming');
  trace.record('request-1', 'model', 'Model', 'response', 'completed', { inputTokens: 12, outputTokens: 34 });
  trace.observe('tool_started', { turn: 'request-1', id: 'tool-1', name: 'run_command', args: { command: 'npm install' } });
  trace.observe('tool_outcome', { turn: 'request-1', id: 'tool-1', name: 'run_command', ok: true, ms: 412, exitCode: 0 });
  assert.equal(trace.finish('request-1'), 'completed');
  const snap = trace.snapshot();
  assert.ok(snap.length >= 3);
  const model = snap.find((e) => e.category === 'Model');
  assert.equal(model.status, 'completed');
  assert.equal(model.metadata.inputTokens, 12);
  assert.equal(model.metadata.outputTokens, 34);
  const tool = snap.find((e) => e.tool === 'run_command');
  assert.equal(tool.status, 'completed');
  assert.equal(tool.metadata.durationMs, 412);
  assert.equal(tool.metadata.exitCode, 0);
  assert.equal(tool.title, 'Ran a command');
  const execution = snap.find((e) => e.category === 'Execution' && e.status === 'completed');
  assert.ok(execution);
  assert.ok(execution.metadata.durationMs >= 0);
  assert.ok(execution.metadata.actionCount >= 2);
  for (let i = 1; i < emitted.length; i++) assert.ok(emitted[i].sequence > emitted[i - 1].sequence, 'sequence increases');
  for (const e of emitted) assert.ok(validTraceEvent(e), `valid event ${e.event}`);
  assert.equal(new Set(emitted.map((e) => e.eventId)).size, emitted.length, 'event ids are unique');
  const executions = trace.executions();
  assert.equal(executions.length, 1);
  assert.equal(executions[0].finalStatus, 'completed');
  assert.equal(executions[0].total, 3);
}

// ---------- redaction: payloads, prompts, tokens and query strings never enter the trace ----------
{
  const emitted = [];
  const trace = createExecutionTrace({ emit: (e) => emitted.push(e), now: clockNow });
  trace.begin('redact');
  trace.observe('tool_started', {
    turn: 'redact', id: 'r1', name: 'run_command',
    args: {
      command: 'curl -H "Authorization: Bearer abcdef123456789" "https://example.test/path?token=supersecret&x=1" npm --password hunter2 --registry=https://u:p@registry.test/',
      token: 'private-token-value', apiKey: 'sk-abcdefgh12345678', prompt: 'hidden system prompt',
    },
    prompt: 'hidden system prompt', stdout: 'raw output', authorization: 'Bearer abcdef123456789',
    workingDirectory: 'C:\\Users\\karan\\projects\\weather-app',
  });
  trace.observe('tool_outcome', { turn: 'redact', id: 'r1', name: 'run_command', ok: false, error: 'secret error body', output: 'API_KEY=abcdef123456\nsk-abcdefgh12345678\nnormal line' });
  const all = JSON.stringify(emitted);
  for (const secret of ['abcdef123456789', 'supersecret', 'hunter2', 'private-token-value', 'sk-abcdefgh12345678', 'hidden system prompt', 'secret error body', 'abcdef123456', 'u:p@registry']) {
    assert.doesNotMatch(all, new RegExp(secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `leaked ${secret}`);
  }
  const tool = trace.snapshot().find((e) => e.tool === 'run_command');
  assert.match(tool.metadata.command, /curl/);
  assert.match(tool.metadata.command, /\[redacted\]/);
  assert.doesNotMatch(tool.metadata.command, /\?token=/);
  assert.equal(tool.metadata.workingDirectory, '~\\projects\\weather-app');
  assert.equal(tool.metadata.token, undefined);
  assert.equal(tool.metadata.apiKey, undefined);
  assert.equal(tool.metadata.prompt, undefined);
  assert.equal(tool.metadata.authorization, undefined);
  assert.match(tool.metadata.output, /normal line/);
  assert.doesNotMatch(tool.metadata.output, /abcdef123456/);
}

assert.equal(safeUrl('https://example.test/a/b?token=abc&x=1#frag'), 'https://example.test/a/b');
assert.equal(safePath('C:\\Users\\karan\\Jarvis\\Data'), '~\\Jarvis\\Data');
assert.match(safeCommand('npm --password=hunter2 install'), /\[redacted\]/);
assert.doesNotMatch(safeCommand('npm --password=hunter2 install'), /hunter2/);
assert.match(safeOutput('token=abcdef123456\nhello'), /\[redacted\]/);
assert.doesNotMatch(safeOutput('token=abcdef123456\nhello'), /abcdef123456/);
assert.equal(safeMetadata('Browser', { url: 'https://x.test/?key=1', token: 'bad', app: 'Chrome' }).token, undefined);

// ---------- retry/recovery: original failure is visible and repeated notices do not duplicate history ----------
{
  const trace = createExecutionTrace({ emit: () => {}, now: clockNow });
  trace.begin('retry');
  trace.observe('tool_started', { turn: 'retry', id: 't', name: 'browser_snapshot', args: { url: 'https://example.test' } });
  trace.observe('recovery_attempt', { turn: 'retry', id: 't', name: 'browser_snapshot', attempt: 1, category: 'network' });
  trace.observe('recovery_attempt', { turn: 'retry', id: 't', name: 'browser_snapshot', attempt: 1, category: 'network' });
  trace.observe('recovery_attempt', { turn: 'retry', id: 't', name: 'browser_snapshot', attempt: 2, category: 'network' });
  trace.observe('tool_outcome', { turn: 'retry', id: 't', name: 'browser_snapshot', ok: true, ms: 250 });
  const snap = trace.snapshot();
  const tool = snap.find((e) => e.tool === 'browser_snapshot');
  assert.equal(tool.status, 'recovered');
  assert.equal(tool.history.filter((h) => h.status === 'recovering').length, 2, 'one entry per real retry, not per repeated log');
  const recovery = snap.find((e) => e.category === 'Recovery');
  assert.equal(recovery.status, 'completed');
  assert.equal(recovery.metadata.attempt, 2);
  assert.equal(tool.history.at(-1).status, 'recovered');
  assert.equal(trace.finish('retry'), 'completed');
}

// ---------- terminal protection, duplicate and late events ----------
{
  const trace = createExecutionTrace({ emit: () => {}, now: clockNow });
  trace.begin('terminal');
  trace.observe('tool_started', { turn: 'terminal', id: 'a', name: 'read_file' });
  trace.observe('tool_outcome', { turn: 'terminal', id: 'a', name: 'read_file', ok: true });
  const id = trace.snapshot().find((e) => e.tool === 'read_file').operationId;
  trace.observe('tool_started', { turn: 'terminal', id: 'a', name: 'read_file' });
  trace.finish('terminal', 'completed');
  const before = JSON.stringify(trace.snapshot());
  trace.observe('tool_outcome', { turn: 'terminal', id: 'a', name: 'read_file', ok: false, ms: 1 });
  trace.observe('tool_started', { turn: 'terminal', id: 'late', name: 'write_file' });
  assert.equal(JSON.stringify(trace.snapshot().filter((e) => e.operationId !== id)), JSON.stringify(JSON.parse(before).filter((e) => e.operationId !== id)));
  assert.equal(trace.snapshot().find((e) => e.operationId === id).status, 'completed');
  assert.equal(trace.snapshot().some((e) => e.tool === 'write_file'), false, 'late work after finish is not invented');
  trace.finish('terminal', 'failed'); // a second finish is a no-op
  assert.equal(trace.snapshot().find((e) => e.category === 'Execution').status, 'completed');
}

// ---------- aggregate final state survives snapshot eviction ----------
{
  const trace = createExecutionTrace({ emit: () => {}, now: clockNow, limit: 3 });
  trace.begin('evict');
  for (let i = 0; i < 12; i++) trace.observe('tool_started', { turn: 'evict', id: `x${i}`, name: 'run_command', args: { command: `echo ${i}` } });
  for (let i = 0; i < 12; i++) trace.observe('tool_outcome', { turn: 'evict', id: `x${i}`, name: 'run_command', ok: i === 11 });
  trace.record('evict', 'model', 'Model', 'response', 'completed');
  assert.ok(trace.snapshot().length <= 3, 'display snapshots stay bounded');
  assert.equal(trace.finish('evict'), 'partial', 'failed operations still count after their snapshots are evicted');
  const ex = trace.executions()[0];
  assert.equal(ex.counts.failed, 11);
  assert.equal(ex.counts.completed >= 1, true);
}

{
  const trace = createExecutionTrace({ emit: () => {}, now: clockNow, limit: 2 });
  trace.begin('all-fail');
  for (let i = 0; i < 5; i++) trace.observe('tool_outcome', { turn: 'all-fail', id: `f${i}`, name: 'write_file', ok: false });
  assert.equal(trace.finish('all-fail'), 'failed');
}

// ---------- uncertain and cancellation ----------
{
  const trace = createExecutionTrace({ emit: () => {}, now: clockNow });
  trace.begin('uncertain');
  trace.observe('tool_started', { turn: 'uncertain', id: 'u', name: 'write_file' });
  assert.equal(trace.hasUnresolved('uncertain'), true);
  assert.equal(trace.finish('uncertain', 'completed'), 'uncertain');
  assert.equal(trace.snapshot().find((e) => e.tool === 'write_file').status, 'uncertain');
  assert.equal(trace.hasUnresolved('uncertain'), false);
}

{
  const trace = createExecutionTrace({ emit: () => {}, now: clockNow });
  trace.begin('cancel');
  trace.observe('tool_started', { turn: 'cancel', id: 'done', name: 'read_file' });
  trace.observe('tool_outcome', { turn: 'cancel', id: 'done', name: 'read_file', ok: true });
  trace.observe('tool_started', { turn: 'cancel', id: 'running', name: 'run_command' });
  trace.requestCancel('cancel');
  assert.equal(trace.snapshot().find((e) => e.category === 'Execution').status, 'cancelling');
  assert.equal(trace.finish('cancel', 'cancelled'), 'cancelled');
  const snap = trace.snapshot();
  assert.equal(snap.find((e) => e.category === 'Execution').status, 'cancelled');
  assert.equal(snap.find((e) => e.tool === 'read_file').status, 'completed', 'completed work is preserved');
  assert.equal(snap.find((e) => e.tool === 'run_command').status, 'uncertain', 'an incomplete action is not called successful');
}

// ---------- concurrency ----------
{
  const trace = createExecutionTrace({ emit: () => {}, now: clockNow });
  trace.begin('one', 'classic');
  trace.begin('two', 'live');
  trace.observe('tool_started', { turn: 'one', id: 'a', name: 'read_file' });
  trace.observe('tool_started', { turn: 'two', id: 'b', name: 'browser_snapshot' });
  assert.equal(trace.finish('one'), 'uncertain');
  assert.equal(trace.snapshot().find((e) => e.tool === 'browser_snapshot').status, 'running');
  assert.equal(trace.finish('two', 'cancelled'), 'cancelled');
  const modes = new Map(trace.executions().map((e) => [e.key, e.mode]));
  assert.equal(modes.get('one'), 'classic');
  assert.equal(modes.get('two'), 'live');
}

// ---------- restore: active work becomes interrupted, no replay, metadata re-sanitized ----------
{
  const first = createExecutionTrace({ emit: () => {}, now: clockNow });
  first.begin('restore', 'classic', { session: 's', conversation: 'c' });
  first.observe('tool_started', { turn: 'restore', id: 'open', name: 'run_command', args: { command: 'npm test' } });
  const state = first.state();
  state.operations[state.operations.length - 1].metadata.token = 'must not survive';
  state.operations[state.operations.length - 1].metadata.command = 'npm test --token=abc123456';
  state.operations.push({ schemaVersion: 1, eventId: 'not-a-uuid', executionId: 'nope', operationId: 'bad', sequence: 1, timestamp: 1, status: 'running', category: 'Tool', tool: 'x', mode: 'classic', event: 'tool.started', startedAt: 1 });
  const second = createExecutionTrace({ emit: () => {}, now: clockNow, restored: state });
  const tool = second.snapshot().find((e) => e.tool === 'run_command');
  assert.equal(tool.status, 'interrupted');
  assert.equal(tool.history.at(-1).status, 'interrupted');
  assert.equal(tool.metadata.token, undefined);
  assert.doesNotMatch(tool.metadata.command, /abc123456/);
  assert.equal(second.snapshot().length, 2, 'invalid restored events are dropped');
  assert.equal(second.executions()[0].ended, true);
  assert.equal(second.executions()[0].finalStatus, 'interrupted');
  assert.equal(second.finish('restore', 'completed'), undefined, 'restored work is history, not a live execution');
  const legacy = createExecutionTrace({ emit: () => {}, now: clockNow, restored: state.operations.slice(0, 1) });
  assert.equal(legacy.snapshot()[0].status, 'interrupted');
}

// ---------- observer failures never break the caller ----------
{
  const trace = createExecutionTrace({ emit: () => { throw new Error('UI disconnected'); }, now: clockNow });
  assert.doesNotThrow(() => trace.observe('tool_started', { id: 'x', name: 'read_file' }));
  assert.doesNotThrow(() => trace.begin('emit-fail'));
  assert.doesNotThrow(() => trace.finish('emit-fail'));
  assert.doesNotThrow(() => trace.observe('tool_outcome', { junk: true }));
}

// ---------- background agents and direct milestones ----------
{
  const trace = createExecutionTrace({ emit: () => {}, now: clockNow });
  trace.observe('agent_start', { id: 'agent1', type: 'research', provider: 'anthropic', model: 'claude' });
  const key = 'agent:agent1';
  assert.equal(trace.snapshot().find((e) => e.category === 'Agent').status, 'running');
  trace.observe('tool_started', { turn: key, id: 't', name: 'web_search' });
  trace.observe('tool_outcome', { turn: key, id: 't', name: 'web_search', ok: true });
  trace.observe('agent_end', { id: 'agent1', state: 'done', type: 'research' });
  const ex = trace.executions().find((e) => e.key === key);
  assert.equal(ex.mode, 'background');
  assert.equal(ex.finalStatus, 'completed');
  assert.equal(trace.snapshot().find((e) => e.category === 'Agent').status, 'completed');
}

console.log('execution trace tests passed');
