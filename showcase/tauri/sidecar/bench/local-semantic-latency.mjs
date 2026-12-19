// Local-only timing, excludes provider/network and sidecar startup.
import { performance } from 'node:perf_hooks';
import { rankLocalSemantic, warmLocalSemantic } from '../local-semantic.mjs';
const p = (a, q) => [...a].sort((x, y) => x - y)[Math.ceil(a.length * q) - 1];
const start = performance.now();
if (!await warmLocalSemantic()) throw Error('Local embedding model unavailable');
const loadMs = performance.now() - start;
for (const turns of [30, 100]) {
  const messages = Array.from({ length: turns }, (_, i) => [{ role: 'user', content: `Synthetic project note ${i}: task and progress.` }, { role: 'assistant', content: `Synthetic response ${i}.` }]).flat();
  const timings = [];
  for (let i = 0; i < 10; i++) {
    const t = performance.now();
    const result = await rankLocalSemantic(messages, 'Find project notes');
    timings.push(performance.now() - t);
    if (!result) throw Error('Local semantic retrieval timed out');
  }
  console.log(JSON.stringify({ turns, modelWarmupMs: Math.round(loadMs), firstIndexMs: Math.round(timings[0]), p50Ms: +p(timings, .5).toFixed(1), p95Ms: +p(timings, .95).toFixed(1), includesProvider: false }));
}
