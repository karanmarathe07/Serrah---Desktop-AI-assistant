// Synthetic, opt-in embedding feasibility probe. Does not access real conversations.
import { env, pipeline } from '@huggingface/transformers';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
env.cacheDir = path.resolve('model-cache');
const start = performance.now();
const embed = await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', { dtype: 'q8' });
const loadedMs = Math.round(performance.now() - start);
const documents = ['The service returned a 503 error.', 'Cancel the meeting with Alex on Friday.', 'The presentation is saved at K:\\talks\\launch.pptx.', 'I prefer a dark theme for the application.', 'The release ticket is CODE-4832.'];
const queries = ['What failure did the provider report?', 'What appointment did I ask you to call off?', 'Where is the slide deck?', 'What color scheme do I like?', 'Find ticket CODE-4832.'];
const t0 = performance.now();
const docs = (await embed(documents, { pooling: 'mean', normalize: true })).tolist();
const qs = (await embed(queries, { pooling: 'mean', normalize: true })).tolist();
let hits = 0;
for (let i = 0; i < qs.length; i++) {
  const scores = docs.map((doc) => doc.reduce((sum, n, j) => sum + n * qs[i][j], 0));
  const best = scores.indexOf(Math.max(...scores));
  if (best === i) hits++;
  console.log(JSON.stringify({ case: i + 1, topOneCorrect: best === i }));
}
console.log(JSON.stringify({ loadedMs, inferenceMs: Math.round(performance.now() - t0), topOne: hits, total: qs.length, syntheticDataOnly: true }));
if (hits !== qs.length) process.exitCode = 1;
