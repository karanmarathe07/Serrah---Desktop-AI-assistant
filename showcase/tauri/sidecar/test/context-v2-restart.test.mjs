// Exercise a durable context checkpoint and an interrupted side effect across a real process restart.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildContext, commitCheckpoint, completedTurns, planCheckpoint } from '../context-v2.mjs';
import { guardTools } from '../loopguard.mjs';
import { createRecoveryJournal } from '../recovery-journal.mjs';
import { writeJson } from '../store.mjs';

const [root] = process.argv.slice(2);
if (root) {
  const messages = Array.from({ length: 9 }, (_, i) => [{ role: 'user', content: `request ${i}` }, { role: 'assistant', content: `answer ${i}` }]).flat();
  messages.push({ role: 'user', content: 'Perform the action' });
  const session = { id: 'fixture', messages };
  const summary = { goals: [{ text: 'Preserve the request', sourceIds: ['m1'] }], constraints: [], decisions: [], completed: [], blockers: [], pending: [] };
  assert.equal(commitCheckpoint(session, planCheckpoint(messages), summary).ok, true);
  messages.push({ role: 'assistant', content: [{ type: 'tool_call', id: 'action-1', name: 'fixture_write', args: { value: 'once' } }] });
  await writeJson(path.join(root, 'session.json'), session, { strict: true });
  const journal = createRecoveryJournal(path.join(root, 'recovery.json'));
  const [tool] = guardTools([{ name: 'fixture_write', execute: async () => { appendFileSync(path.join(root, 'actions.txt'), 'once\n'); process.exit(71); } }], { journal, request: () => 1 });
  await tool.execute({ value: 'once' });
  throw Error('Expected interruption');
}

const tmp = mkdtempSync(path.join(os.tmpdir(), 'jarvis-v2-restart-'));
try {
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), tmp], { encoding: 'utf8' });
  assert.equal(child.status, 71, child.stderr);
  const session = JSON.parse(readFileSync(path.join(tmp, 'session.json'), 'utf8'));
  assert.equal(session.contextV2Checkpoint.revision, 1);
  assert.equal(completedTurns(session.messages).at(-1).complete, false);
  const packet = buildContext({ messages: session.messages, checkpoint: session.contextV2Checkpoint });
  assert.equal(packet.ok, true);
  assert.match(JSON.stringify(packet.messages), /Perform the action/);
  assert.match(JSON.stringify(packet.messages), /action-1/);
  const journal = createRecoveryJournal(path.join(tmp, 'recovery.json'));
  assert.match(journal.summary(), /outcome needs verification/);
  const [tool] = guardTools([{ name: 'fixture_write', execute: async () => { appendFileSync(path.join(tmp, 'actions.txt'), 'duplicate\n'); } }], { journal, request: () => 2 });
  await assert.rejects(tool.execute({ value: 'once' }), /may have taken effect/);
  assert.equal(readFileSync(path.join(tmp, 'actions.txt'), 'utf8'), 'once\n');
  console.log('context v2 interrupted action restart: passed');
} finally { rmSync(tmp, { recursive: true, force: true }); }
