import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { guardTools } from '../loopguard.mjs';
import { createRecoveryJournal } from '../recovery-journal.mjs';

const task = (root, interrupt = false) => {
  const journal = createRecoveryJournal(path.join(root, 'checkpoint.json'));
  const [tool] = guardTools([{ name: 'fixture_write', execute: async ({ step }) => {
    appendFileSync(path.join(root, 'actions.txt'), `${step}\n`);
    if (interrupt && step === 'uncertain') process.exit(71);
    return 'Recorded';
  } }], { journal, request: () => 1 });
  return { journal, tool };
};

const [root] = process.argv.slice(2);
if (root) {
  const { tool } = task(root, true);
  await tool.execute({ step: 'completed' });
  await tool.execute({ step: 'uncertain' });
  throw new Error('The simulated app did not stop during the action');
}

const tmp = mkdtempSync(path.join(os.tmpdir(), 'jarvis-restart-test-'));
try {
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), tmp], { encoding: 'utf8' });
  assert.equal(child.status, 71, child.stderr);
  const { journal, tool } = task(tmp);
  assert.match(journal.summary(), /fixture_write: completed\nfixture_write: outcome needs verification/);
  await assert.rejects(tool.execute({ step: 'completed' }), /completed in the previous session/);
  await assert.rejects(tool.execute({ step: 'uncertain' }), /may have taken effect/);
  assert.equal(await tool.execute({ step: 'remaining' }), 'Recorded');
  await journal.finish(1);
  assert.equal(readFileSync(path.join(tmp, 'actions.txt'), 'utf8'), 'completed\nuncertain\nremaining\n');
  const checkpoint = readFileSync(path.join(tmp, 'checkpoint.json'), 'utf8');
  assert.doesNotMatch(checkpoint, /uncertain|remaining/);
  await journal.acknowledge();
  assert.equal(task(tmp).journal.summary(), '');
  console.log('restart recovery tests passed');
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
