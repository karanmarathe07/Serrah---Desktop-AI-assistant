import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { checkRead, checkWrite, SAFE } from './safety.mjs';

export async function deliverReviewed(state, { home, desktop, workerDir, readOnly, active }) {
  const files = state.artifacts.filter(a => ['passed','passed_with_warnings'].includes(a.validation) &&
    !state.artifacts.some(b => b.taskId === a.taskId && b.name === a.name && b.version > a.version));
  if (!files.length || state.destination !== 'desktop') throw Error('No reviewed files for Desktop.');
  const target = path.join(desktop, 'Swarm ' + state.id);
  const results = [];
  for (const a of files) {
    const owner = workerDir(a);
    if (!owner || !active()) throw Error('Delivery stopped. Check already copied files.');
    const root = await fs.realpath(owner);
    const file = await fs.realpath(a.path);
    const output = path.join(target, path.basename(file));
    if (!file.startsWith(path.join(root,'files') + path.sep) || checkRead(file,home).level !== SAFE ||
        checkWrite(output,home,{readOnly}).level !== SAFE || !/\.(xlsx|pptx|pdf|docx|csv|txt|md|json|png|jpe?g)$/i.test(file)) throw Error('File needs manual delivery.');
    if ((await fs.stat(file)).size > 50<<20) throw Error('File too large.');
    const bytes = await fs.readFile(file);
    if (createHash('sha256').update(bytes).digest('hex') !== a.digest) throw Error('Artifact changed since review.');
    if (!results.length) await fs.mkdir(target);
    if (!active() || (await fs.realpath(target)) !== path.join(await fs.realpath(desktop),path.basename(target))) throw Error('Delivery interrupted.');
    await fs.writeFile(output,bytes,{flag:'wx'});
    results.push(output);
  }
  return results;
}
