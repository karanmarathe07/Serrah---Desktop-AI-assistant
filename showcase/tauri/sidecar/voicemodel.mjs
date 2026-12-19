// The speech model for voice on Windows and Linux: Qwen3-ASR 0.6B Q8_0 GGUF,
// pinned to one commit and checked by SHA-256.
// Downloaded once into the user's local app data; interrupted downloads resume where they stopped.
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { dataPaths } from './datadir.mjs';

export const MODEL = {
  id: 'qwen3-asr-0.6b-q8_0',
  base: 'https://huggingface.co/handy-computer/Qwen3-ASR-0.6B-gguf/resolve/7e7c69a577fa2725dfedbe34b5e999336e30a19b/',
  files: [
    { name: 'Qwen3-ASR-0.6B-Q8_0.gguf', size: 850423456, sha256: 'f081b2d5e23bd669d92cc331d722a8a0681943b8e6f34b48996fd5c319b5acd8' },
  ],
};

export const totalBytes = (model = MODEL) => model.files.reduce((n, f) => n + f.size, 0);
export const sizeLabel = (model = MODEL) => `${Math.round(totalBytes(model) / 1e6)} MB`;

export function modelDir(model = MODEL) {
  const root = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Jarvis') : dataPaths().dir;
  return path.join(root, 'models', model.id);
}

const READY = 'ready.json';

/** Downloaded and verified: the marker is written only after every file's checksum matched. */
export function isReady(dir, model = MODEL) {
  try {
    if (JSON.parse(readFileSync(path.join(dir, READY), 'utf8')).id !== model.id) return false;
    return model.files.every((f) => statSync(path.join(dir, f.name)).size === f.size);
  } catch { return false; }
}

async function sha256(file) {
  const h = createHash('sha256');
  await pipeline(createReadStream(file), h);
  return h.digest('hex');
}

const fail = (code, message) => Object.assign(new Error(message), { code });

/** A complete model already on this computer, without copying or changing it. */
export function localModel(model = MODEL) {
  const file = model.files.length === 1 ? model.files[0] : null;
  if (!file) return null;
  const candidates = [
    process.env.JARVIS_VOICE_MODEL_FILE,
    path.join(path.dirname(fileURLToPath(import.meta.url)), 'bundled-assets', 'speech', file.name),
    path.join(modelDir(model), file.name),
    path.join(os.homedir(), 'Downloads', file.name),
    path.join(os.homedir(), 'Desktop', file.name),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (path.basename(candidate) === file.name && statSync(candidate).isFile() && statSync(candidate).size === file.size) return candidate;
    } catch {}
  }
  return null;
}

/** Bring a checked local GGUF into Jarvis's cache, linking when both paths share a volume. */
export async function importModel(dir, from, { model = MODEL } = {}) {
  const file = model.files.length === 1 ? model.files[0] : null;
  if (!file || path.basename(from) !== file.name) throw fail('model', 'That is not the expected voice model.');
  let source;
  try { source = await fs.stat(from); } catch { throw fail('model', 'The voice model file is missing.'); }
  if (!source.isFile() || source.size !== file.size || await sha256(from) !== file.sha256) throw fail('checksum', "The voice model didn't match its checksum.");
  await fs.mkdir(dir, { recursive: true });
  const destination = path.join(dir, file.name);
  try {
    const existing = await fs.stat(destination);
    if (existing.size !== file.size || await sha256(destination) !== file.sha256) await fs.rm(destination, { force: true });
  } catch {}
  if (!existsSync(destination)) {
    try { await fs.link(from, destination); }
    catch (e) {
      // Hard links can be prohibited by Windows policy, the filesystem, or the sandbox even on one volume.
      if (!['EXDEV', 'EPERM', 'EACCES', 'ENOTSUP', 'EOPNOTSUPP'].includes(e.code)) throw e;
      await fs.copyFile(from, destination);
    }
  }
  if ((await fs.stat(destination)).size !== file.size || await sha256(destination) !== file.sha256) {
    await fs.rm(destination, { force: true });
    throw fail('checksum', "The imported voice model didn't match its checksum.");
  }
  await fs.writeFile(path.join(dir, READY), JSON.stringify({ id: model.id, at: new Date().toISOString() }));
  return destination;
}

/**
 * Fetches every missing file, verifies it and writes the ready marker.
 * onProgress({ done, total }) runs often; throttle it in the caller.
 * Errors carry a code: 'disk' (not enough space), 'checksum', 'network' or 'aborted'.
 */
export async function downloadModel(dir, { model = MODEL, onProgress = () => {}, signal, fetchImpl = fetch, retries = 4, retryDelay = 2000 } = {}) {
  await fs.mkdir(dir, { recursive: true });
  const total = totalBytes(model);
  const have = async (f) => {
    for (const p of [path.join(dir, f.name), path.join(dir, `${f.name}.part`)]) {
      try { return Math.min((await fs.stat(p)).size, f.size); } catch {}
    }
    return 0;
  };
  const counts = await Promise.all(model.files.map(have));
  let done = counts.reduce((a, b) => a + b, 0);
  try {
    const free = await fs.statfs(dir);
    // Room for what's left plus a little slack.
    if (free.bavail * free.bsize < total - done + 50e6) throw fail('disk', `Not enough free disk space: the voice model needs ${sizeLabel(model)}.`);
  } catch (e) { if (e.code === 'disk') throw e; }
  onProgress({ done, total });

  for (const f of model.files) {
    const final = path.join(dir, f.name), part = `${final}.part`;
    if (existsSync(final) && statSync(final).size === f.size) {
      if (await sha256(final) === f.sha256) continue;
      await fs.rm(final, { force: true });
      done -= f.size; onProgress({ done, total });
    }
    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) throw fail('aborted', 'Download stopped.');
      let start = 0;
      try { start = (await fs.stat(part)).size; } catch {}
      if (start > f.size) { await fs.rm(part, { force: true }); done -= start; start = 0; }
      try {
        if (start < f.size) {
          const res = await fetchImpl(model.base + f.name, { headers: start ? { Range: `bytes=${start}-` } : {}, signal, redirect: 'follow' });
          // 206: resuming. 200: the server sent it all, so start over. 416: what's there is already complete or wrong.
          if (res.status === 416) { await fs.rm(part, { force: true }); done -= start; onProgress({ done, total }); throw fail('network', 'Range not satisfiable'); }
          if (!res.ok || !res.body) throw fail('network', `HTTP ${res.status}`);
          const resumed = res.status === 206 && start > 0;
          if (!resumed && start) { done -= start; start = 0; }
          // Each chunk is written before the next is read, so a dropped connection keeps everything that arrived.
          const fh = await fs.open(part, resumed ? 'a' : 'w');
          try {
            for await (const chunk of res.body) { await fh.write(chunk); done += chunk.length; onProgress({ done, total }); }
          } finally { await fh.close(); }
        }
        if ((await fs.stat(part)).size !== f.size) throw fail('network', 'Download ended early');
        if (await sha256(part) !== f.sha256) {
          await fs.rm(part, { force: true });
          done -= f.size; onProgress({ done, total });
          throw fail('checksum', `${f.name} didn't match its checksum`);
        }
        await fs.rename(part, final);
        break;
      } catch (e) {
        if (signal?.aborted || e.name === 'AbortError') throw fail('aborted', 'Download stopped.');
        if (attempt >= retries) throw e.code === 'checksum' ? e : fail('network', `Couldn't download the voice model (${e.message}).`);
        await new Promise((r) => setTimeout(r, retryDelay * (attempt + 1)));
      }
    }
  }
  await fs.writeFile(path.join(dir, READY), JSON.stringify({ id: model.id, at: new Date().toISOString() }));
  onProgress({ done: total, total });
}
