// Synthetic context-builder benchmark, not provider tokens or end-to-end model latency.
import { performance } from 'node:perf_hooks';
import { buildLocalContext } from '../local-memory.mjs';
import { countPacket } from '../context-v2.mjs';
import { fitContext } from '../store.mjs';
import { assembleContext } from '../contextengine.mjs';
const percentile = (v, p) => [...v].sort((a, b) => a - b)[Math.ceil(v.length * p) - 1];
for (const turns of [30, 100]) {
  const messages = [], oldCounts = [], newCounts = [], oldTime = [], newTime = [];
  for (let i = 0; i < turns; i++) {
    messages.push({ role: 'user', content: `Project item ${i}: ${'task details and context '.repeat(24)}` });
    let t = performance.now();
    const old = assembleContext(fitContext(messages, { budgetTokens: 12000, preserveOldWindowReads: true }), { complexity: 'standard' }).messages;
    oldTime.push(performance.now() - t);
    t = performance.now();
    const local = buildLocalContext({ messages, modelWindow: 32000 });
    newTime.push(performance.now() - t);
    if (!local.ok) throw Error(`Turn ${i}: ${local.reason}`);
    oldCounts.push(countPacket({ messages: old }).estimatedTokens);
    newCounts.push(local.count.estimatedTokens);
    messages.push({ role: 'assistant', content: `Result ${i}: ${'completed work and details '.repeat(24)}` });
  }
  const sum = (v) => v.reduce((a, b) => a + b, 0);
  console.log(JSON.stringify({ turns, baselineEstimatedInput: sum(oldCounts), localEstimatedInput: sum(newCounts), estimatedReductionPct: +(100 * (1 - sum(newCounts) / sum(oldCounts))).toFixed(1), baselineP50Input: percentile(oldCounts, .5), baselineP95Input: percentile(oldCounts, .95), localP50Input: percentile(newCounts, .5), localP95Input: percentile(newCounts, .95), baselineP95BuildMs: +percentile(oldTime, .95).toFixed(2), localP95BuildMs: +percentile(newTime, .95).toFixed(2), note: 'UTF-8/2 estimates; no provider, full prompt, schemas, or end-to-end latency' }));
}
