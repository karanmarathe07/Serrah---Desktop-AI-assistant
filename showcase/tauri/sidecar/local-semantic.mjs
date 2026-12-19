// Local-only semantic retrieval. Embeddings are held in memory and never sent to a provider.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const modelDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'model-cache', 'Xenova', 'all-MiniLM-L6-v2');
const cache = new Map();
let loader;
export function warmLocalSemantic() {
  if (!loader) loader = (async () => {
    if (!existsSync(path.join(modelDir, 'onnx', 'model_quantized.onnx'))) return null;
    const { pipeline } = await import('@huggingface/transformers');
    return pipeline('feature-extraction', modelDir, { dtype: 'q8', local_files_only: true, session_options: { intraOpNumThreads: 1, interOpNumThreads: 1, graphOptimizationLevel: 'basic' } });
  })().catch(() => null);
  return loader;
}
const contentText = (m) => typeof m?.content === 'string' ? m.content : Array.isArray(m?.content) ? m.content.filter((p) => p?.type === 'text').map((p) => p.text ?? '').join('\n') : '';
const keyOf = (text) => createHash('sha256').update(text).digest('hex');

/** Return ranked source indices or null if the local model is unavailable or too slow. */
export async function rankLocalSemantic(messages, query, { timeoutMs = 15000 } = {}) {
  const source = messages.flatMap((m, index) => {
    const text = (m.role === 'user' || m.role === 'assistant') ? contentText(m).trim() : '';
    if (!text) return [];
    const chunks = [];
    for (let offset = 0; offset < text.length && chunks.length < 12; offset += 320) {
      chunks.push({ index, offset, text: text.slice(offset, offset + 400) });
      if (offset + 400 >= text.length) break;
    }
    return chunks;
  }).slice(-256);
  if (!source.length || !String(query ?? '').trim()) return new Map();
  const work = async () => {
    const model = await warmLocalSemantic();
    if (!model) return null;
    const pending = [...new Map(source.map((item) => [keyOf(item.text), item.text]).filter(([key]) => !cache.has(key))).entries()];
    for (let i = 0; i < pending.length; i += 16) {
      const batch = pending.slice(i, i + 16);
      const vectors = (await model(batch.map((entry) => entry[1]), { pooling: 'mean', normalize: true })).tolist();
      for (let j = 0; j < batch.length; j++) cache.set(batch[j][0], vectors[j]);
      while (cache.size > 512) cache.delete(cache.keys().next().value);
    }
    const queryVector = (await model([String(query).slice(0, 2000)], { pooling: 'mean', normalize: true })).tolist()[0];
    const scores = new Map();
    for (const item of source) {
      const vector = cache.get(keyOf(item.text));
      if (vector) {
        const score = vector.reduce((sum, v, j) => sum + v * queryVector[j], 0);
        if (!scores.has(item.index) || score > scores.get(item.index).score) scores.set(item.index, { score, offset: item.offset });
      }
    }
    return scores;
  };
  let timer;
  try { return await Promise.race([work(), new Promise((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); })]); }
  catch { return null; }
  finally { clearTimeout(timer); }
}
