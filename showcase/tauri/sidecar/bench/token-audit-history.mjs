// Synthetic context-transform benchmark; no provider calls or compaction loop.
import { assembleContext } from '../contextengine.mjs';
import { tokenProfile } from '../tokenbudget.mjs';
const chars = (messages) => JSON.stringify(messages).length;
for (const n of [10, 50, 100]) {
  const messages = [];
  for (let i = 0; i < n; i++) messages.push({ role: i % 2 ? 'assistant' : 'user', content: `Message ${i}: ${'ordinary conversation details '.repeat(12)}` });
  messages.push({ role: 'user', content: 'Hi' });
  const legacy = assembleContext(messages, { profile: tokenProfile({ contextStrategy: 'legacy' }) });
  const lean = assembleContext(messages, { profile: tokenProfile({ contextStrategy: 'lean' }) });
  console.log(JSON.stringify({ messages: n, legacyChars: chars(legacy.messages), leanChars: chars(lean.messages), estimatedLeanTokens: lean.diagnostics.estimatedHistoryTokens, overCap: lean.diagnostics.overCap }));
}
for (const n of [5, 10, 20]) {
  const messages = [{ role: 'user', content: 'Inspect this browser page.' }];
  const perCall = [];
  for (let i = 0; i < n; i++) {
    messages.push({ role: 'assistant', content: [{ type: 'tool_call', id: `call${i}`, name: 'browser_snapshot' }] });
    messages.push({ role: 'tool', content: [{ toolCallId: `call${i}`, content: `Snapshot ${i}: ${'page content '.repeat(300)}` }] });
    const out = assembleContext(messages, { profile: tokenProfile({ contextStrategy: 'lean' }) });
    perCall.push(out.diagnostics.estimatedHistoryTokens);
  }
  console.log(JSON.stringify({ syntheticBrowserOperations: n, perCallEstimatedTokens: perCall, cumulativeEstimatedTokens: perCall.reduce((a, b) => a + b, 0) }));
}
