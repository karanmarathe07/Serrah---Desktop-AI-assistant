import assert from 'node:assert/strict';
import { guardTools } from '../loopguard.mjs';

let attempts = 0;
const events = [];
const [inspection] = guardTools([{ name: 'browser_snapshot', execute: async () => {
  if (++attempts < 3) throw new Error('ECONNRESET');
  return 'page';
} }], { log: (kind, data) => events.push({ kind, ...data }) });
assert.equal(await inspection.execute({}), 'page');
assert.equal(attempts, 3);
assert.equal(events.filter((event) => event.kind === 'recovery_attempt').length, 2);

for (const [name, message] of [['browser_click', 'ECONNRESET'], ['browser_snapshot', 'permission denied: ECONNRESET'], ['browser_snapshot', 'user rejected: ECONNRESET']]) {
  let calls = 0;
  const [tool] = guardTools([{ name, execute: async () => { calls++; throw new Error(message); } }]);
  await assert.rejects(tool.execute({}));
  assert.equal(calls, 1);
}

let clears = 0;
const [clearLog] = guardTools([{ name: 'browser_console', execute: async () => { clears++; throw new Error('ECONNRESET'); } }]);
await assert.rejects(clearLog.execute({ clear: true }));
assert.equal(clears, 1);

const controller = new AbortController();
let calls = 0;
const [cancelled] = guardTools([{ name: 'browser_snapshot', execute: async () => { calls++; controller.abort(); throw new Error('ECONNRESET'); } }]);
await assert.rejects(cancelled.execute({}, { signal: controller.signal }));
assert.equal(calls, 1);

let sent = 0;
const [send] = guardTools([{ name: 'submit', execute: async () => { sent++; throw new Error('ETIMEDOUT'); } }]);
await assert.rejects(send.execute({ item: 1 }), /ETIMEDOUT/);
await assert.rejects(send.execute({ item: 1 }), /Check the previous outcome/);
assert.equal(sent, 1);
console.log('recovery tests: passed');
