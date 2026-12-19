import assert from 'node:assert/strict';
import { buildContext, commitCheckpoint, completedTurns, countPacket, maybeCompact, planCheckpoint, prepareExperimentalContext, retrieveExact } from '../context-v2.mjs';
import { limitFrom, recoveryModel, createLimits } from '../limits.mjs';

const turn = (n) => [{ role: 'user', content: `Request ${n}` }, { role: 'assistant', content: `Answer ${n}` }];
const messages = Array.from({ length: 9 }, (_, i) => turn(i)).flat();
messages.push({ role: 'user', content: 'Current request' });
const session = { id: 'session-one', messages };
const plan = planCheckpoint(messages);
assert.equal(plan.ok, true);
assert.equal(plan.end, 6, 'three oldest completed turns are eligible');
const summary = { goals: [{ text: 'Finish work', sourceIds: ['m1'] }], constraints: [], decisions: [], completed: [], blockers: [], pending: [] };
assert.equal(commitCheckpoint(session, plan, { ...summary, decisions: [{ text: 'invented', sourceIds: ['m999'] }] }).ok, false);
assert.equal(session.contextV2Checkpoint, undefined, 'invalid summaries do not advance coverage');
assert.equal(commitCheckpoint(session, plan, summary, { provider: 'local', model: 'example' }).ok, true);
assert.equal(commitCheckpoint(session, plan, summary).reason, 'revision_mismatch', 'stale checkpoint cannot overwrite a newer revision');
const packet = buildContext({ messages, checkpoint: session.contextV2Checkpoint, tools: [], modelWindow: 32000 });
assert.equal(buildContext({ messages, checkpoint: { ...session.contextV2Checkpoint, sourceIds: ['m999999'] } }).reason, 'invalid_checkpoint', 'checkpoint citations must refer to covered messages');
assert.equal(packet.ok, true);
assert.match(JSON.stringify(packet.messages), /Current request/);
assert.ok(!JSON.stringify(packet.messages).includes('Request 0'), 'covered turns are replaced by the checkpoint');
assert.equal(session.messages.length, 19, 'original transcript is untouched');
const edited = messages.map((m) => ({ ...m })); edited[0].content = 'changed';
assert.equal(buildContext({ messages: edited, checkpoint: session.contextV2Checkpoint }).reason, 'checkpoint_mismatch');
assert.equal(buildContext({ messages: [{ role: 'user', content: 'x'.repeat(30000) }], modelWindow: 32000 }).reason, 'essential_context_exceeds_budget');
assert.equal(buildContext({ messages: [{ role: 'user', content: [{ type: 'image', data: 'abc' }] }] }).reason, 'image_tokens_unknown');
assert.ok(countPacket({ messages, tools: [{ name: 'tool', schema: { type: 'object' } }] }).estimatedTokens > 0);
const incomplete = [{ role: 'user', content: 'do it' }, { role: 'assistant', content: [{ type: 'tool_call', id: 'x' }] }, { role: 'user', content: 'next' }];
assert.equal(completedTurns(incomplete)[0].complete, false, 'pending tool transaction cannot be summarized');
assert.equal(completedTurns([{ role: 'user', content: 'x' }, { role: 'assistant', content: [{ type: 'tool_call' }] }, { role: 'assistant', content: 'done' }])[0].complete, false, 'tool calls without IDs cannot be summarized');
assert.equal(completedTurns([{ role: 'user', content: 'x' }, { role: 'tool', content: [{ type: 'tool_result' }] }, { role: 'assistant', content: 'done' }])[0].complete, false, 'tool results without IDs cannot be summarized');
const exact = { id: 'only-this-session', messages: [{ role: 'user', content: 'Run PowerShell command: Get-Item C:\\work\\report.txt' }] };
const hit = retrieveExact(exact, 'PowerShell report');
assert.equal(hit[0].text, exact.messages[0].content, 'exact source is returned, not a summary');
assert.equal(retrieveExact({ ...exact, id: '' }, 'PowerShell').length, 0, 'session is required');
const ambiguous = { id: 'current-only', messages: [
  { role: 'user', content: 'Run PowerShell command: Get-Item C:\\work\\first.txt' },
  { role: 'user', content: 'Run PowerShell command: Get-Item C:\\work\\second.txt' },
] };
const matches = retrieveExact(ambiguous, 'PowerShell Get-Item');
assert.equal(matches.length, 2, 'ambiguous commands remain separate source hits');
assert.ok(matches.some((h) => h.text === ambiguous.messages[0].content));
assert.ok(matches.some((h) => h.text === ambiguous.messages[1].content));
const testSession = { id: 'test', messages: Array.from({ length: 9 }, (_, i) => turn(i)).flat().concat({ role: 'user', content: 'active' }) };
let saved = 0;
const bad = await maybeCompact(testSession, { summarize: async () => ({ text: 'not json' }), save: async () => { saved++; } });
assert.equal(bad.reason, 'summarization_failed');
assert.equal(saved, 0);
assert.equal(testSession.contextV2Checkpoint, undefined);
const failedSave = await maybeCompact(testSession, { summarize: async () => ({ text: JSON.stringify(summary) }), save: async () => { throw Error('disk'); } });
assert.equal(failedSave.reason, 'checkpoint_save_failed');
assert.equal(testSession.contextV2Checkpoint, undefined, 'failed persistence restores previous state');
const ok = await maybeCompact(testSession, { provider: 'local', model: 'm', summarize: async ({ system, text }) => {
  assert.match(system, /untrusted data/);
  assert.doesNotMatch(text, /Current request|active/);
  return { text: JSON.stringify(summary), model: 'm' };
}, save: async () => { saved++; } });
assert.equal(ok.ok, true);
assert.equal(saved, 1);
const concurrent = { id: 'race', messages: Array.from({ length: 9 }, (_, i) => turn(i)).flat().concat({ role: 'user', content: 'active' }) };
const stale = await maybeCompact(concurrent, { summarize: async () => { concurrent.messages[0].content = 'edited'; return { text: JSON.stringify(summary) }; }, save: async () => assert.fail('stale data must not be saved') });
assert.equal(stale.reason, 'revision_mismatch');
const sensitiveTurns = [{ role: 'user', content: 'Inspect the field' }, { role: 'assistant', content: [{ type: 'tool_call', id: 's', name: 'fill', args: { value: 'PRIVATE-FORM-VALUE' } }] }, { role: 'tool', content: [{ toolCallId: 's', content: 'PRIVATE-TOOL-OUTPUT' }] }, { role: 'assistant', content: 'The field was inspected.' }, ...Array.from({ length: 8 }, (_, i) => turn(i)).flat(), { role: 'user', content: 'current' }];
const sensitiveSession = { id: 'privacy', messages: sensitiveTurns };
const privacy = await maybeCompact(sensitiveSession, { summarize: async ({ text }) => {
  assert.doesNotMatch(text, /PRIVATE-FORM-VALUE|PRIVATE-TOOL-OUTPUT/, 'tool arguments and outputs never reach the summarizer');
  return { text: JSON.stringify(summary) };
}, save: async () => {} });
assert.equal(privacy.ok, true);
for (const turns of [30, 100]) {
  const long = { id: `long-${turns}`, contextV2: true, messages: Array.from({ length: turns }, (_, i) => [
    { role: 'user', content: `User ${i}: ${'context details '.repeat(45)}` },
    { role: 'assistant', content: `Assistant ${i}: ${'response detail '.repeat(45)}` },
  ]).flat().concat({ role: 'user', content: 'Keep the current request exactly' }) };
  const before = countPacket({ messages: long.messages }).estimatedTokens;
  const compacted = await prepareExperimentalContext(long, { modelWindow: 32000, provider: 'test', model: 'test',
    summarize: async () => ({ text: JSON.stringify(summary), model: 'test' }), save: async () => {} });
  assert.equal(compacted.ok, true, `${turns} turns fit after a validated summary`);
  assert.ok(compacted.count.estimatedTokens < before);
  assert.match(JSON.stringify(compacted.messages), /Keep the current request exactly/);
  assert.equal(long.messages.length, turns * 2 + 1, 'original conversation remains available');
}
const unavailable = { id: 'provider-error', contextV2: true, messages: Array.from({ length: 20 }, (_, i) => [
  { role: 'user', content: `Request ${i} ${'x'.repeat(1300)}` }, { role: 'assistant', content: `Answer ${i} ${'y'.repeat(1300)}` },
]).flat().concat({ role: 'user', content: 'current request' }) };
const original = JSON.stringify(unavailable.messages);
const providerError = await prepareExperimentalContext(unavailable, { modelWindow: 32000, summarize: async () => { throw Error('provider unavailable'); }, save: async () => assert.fail('failed summary must not be saved') });
assert.equal(providerError.reason, 'essential_context_exceeds_budget');
assert.equal(providerError.compactionFailure, 'summarization_failed');
assert.equal(unavailable.contextV2Checkpoint, undefined);
assert.equal(JSON.stringify(unavailable.messages), original, 'provider failure preserves the full transcript');
const rateLimit = Object.assign(new Error('Provider rate limited'), { status: 429, retryAfter: 120 });
const limitedPacket = await prepareExperimentalContext(unavailable, { modelWindow: 32000, summarize: async () => { throw rateLimit; }, save: async () => assert.fail('failed summary must not be saved') });
const wrapped = new Error('The conversation could not fit safely', { cause: limitedPacket.cause });
const limited = limitFrom(wrapped, 1000000);
assert.equal(limited?.kind, 'limit', 'provider failure remains recognizable to the existing failover route');
assert.equal(limited.until, 1120000, 'retry-after survives the context error wrapper');
const limits = createLimits({ now: () => 1000000 });
limits.mark('primary', limited.until, limited.kind);
const choices = [{ provider: 'primary', spec: 'primary:model' }, { provider: 'backup', spec: 'backup:model' }];
assert.equal(recoveryModel(choices, limits)?.spec, 'backup:model');
assert.equal(recoveryModel(choices, limits, { toolStarted: true }), null, 'an uncertain tool action cannot be replayed');
assert.equal((await prepareExperimentalContext({ id: 'off', messages: [] })).reason, 'disabled');
console.log('context v2 tests: passed');
