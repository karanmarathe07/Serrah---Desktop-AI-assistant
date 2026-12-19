// Deterministic synthetic benchmark. No provider calls; token values are UTF-8 byte estimates.
// Run: node bench/context-v2-bench.mjs
import { performance } from 'node:perf_hooks';
import { countPacket, prepareExperimentalContext } from '../context-v2.mjs';
const quantile = (a, p) => [...a].sort((x, y) => x - y)[Math.ceil(a.length * p) - 1];
for (const turns of [30, 100]) {
  const session = { id: `bench-${turns}`, contextV2: true, messages: [] };
  let baseline = 0, optimized = 0, summaryInput = 0, summaryOutput = 0, summaryCalls = 0;
  const tokens = [], timings = [];
  for (let i = 0; i < turns; i++) {
    session.messages.push({ role: 'user', content: `Request ${i}: ${'task context '.repeat(50)}` });
    const t0 = performance.now();
    baseline += countPacket({ messages: session.messages }).estimatedTokens;
    const packet = await prepareExperimentalContext(session, { modelWindow: 32000, system: 'Identity and safety.', provider: 'fake', model: 'fake', save: async () => {}, summarize: async ({ system, text }) => {
      summaryCalls++;
      summaryInput += countPacket({ messages: [{ role: 'system', content: system }, { role: 'user', content: text }] }).estimatedTokens;
      const result = JSON.stringify({ goals: [{ text: 'Complete the task', sourceIds: ['m1'] }], constraints: [], decisions: [], completed: [], blockers: [], pending: [] });
      summaryOutput += Math.ceil(Buffer.byteLength(result, 'utf8') / 2);
      return { text: result, model: 'fake' };
    } });
    if (!packet.ok) throw new Error(`Turn ${i}: ${packet.reason} ${packet.compactionFailure ?? ''}`);
    timings.push(performance.now() - t0); tokens.push(packet.count.estimatedTokens); optimized += packet.count.estimatedTokens;
    session.messages.push({ role: 'assistant', content: `Response ${i}: ${'result details '.repeat(50)}` });
  }
  console.log(JSON.stringify({ turns, baselineEstimatedInput: baseline, answerEstimatedInput: optimized, summaryEstimatedInput: summaryInput, summaryEstimatedOutput: summaryOutput,
    totalEstimatedInput: optimized + summaryInput, estimatedReductionPct: Math.round(1000 * (1 - (optimized + summaryInput) / baseline)) / 10,
    summaryCalls, p50Input: quantile(tokens, .5), p95Input: quantile(tokens, .95), p50BuildMs: Number(quantile(timings, .5).toFixed(2)), p95BuildMs: Number(quantile(timings, .95).toFixed(2)), actualProviderUsage: null }));
}
