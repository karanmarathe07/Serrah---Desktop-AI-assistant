// Check a finished --catalog benchmark independently of the workers and reviewer:
// the delivered Desktop files must match the reviewed digests and the catalog rows that were supplied.
// Usage: node bench/check-delivered.mjs <benchmark-data-directory>
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Excel from 'exceljs';
import { desktopDir } from '../secondbrain.mjs';
import { verifyArtifact } from '../swarm-verify.mjs';
import { checkRead } from '../safety.mjs';

const home = os.homedir();
const data = await fs.realpath(process.argv[2]);
assert.match(path.basename(path.dirname(path.dirname(data))), /^jarvis-swarm-live-/);
const [name] = await fs.readdir(path.join(data, 'swarms'));
const state = JSON.parse(await fs.readFile(path.join(data, 'swarms', name), 'utf8'));
assert.equal(state.state, 'completed', `swarm ended ${state.state}`);
assert.equal(state.delivery?.status, 'delivered');

const { rows } = JSON.parse(await fs.readFile(path.join(data, 'catalog.json'), 'utf8'));
assert.equal(rows.length, 5);
const folder = path.join(desktopDir(home), 'Swarm ' + state.id);
const delivered = state.delivery.files;
assert.equal(delivered.length, 2, 'two files delivered');
for (const file of delivered) {
  assert.equal(checkRead(file, home).level, 'safe');
  assert.equal(path.dirname(file), folder);
  const bytes = await fs.readFile(file);
  const digest = createHash('sha256').update(bytes).digest('hex');
  const artifact = state.artifacts.find((a) => a.digest === digest && path.basename(a.path) === path.basename(file));
  assert.ok(artifact, `${path.basename(file)} matches no reviewed artifact digest`);
  assert.ok(['passed', 'passed_with_warnings'].includes(artifact.validation), `${path.basename(file)} was not approved by the reviewer`);
}

const book = new Excel.Workbook();
await book.xlsx.readFile(delivered.find((f) => f.endsWith('.xlsx')));
const cells = book.worksheets[0].getSheetValues().filter(Boolean).map((row) => row.map((v) => (v?.richText ? v.richText.map((r) => r.text).join('') : v)).filter((v) => v !== undefined));
for (const [id, context, inputs, , input, output] of rows) {
  const line = cells.find((row) => row.some((v) => String(v).includes(id)));
  assert.ok(line, `workbook is missing ${id}`);
  const text = line.map(String).join(' | ');
  assert.ok(text.includes(String(context)), `${id} context ${context} missing: ${text}`);
  assert.ok(text.replaceAll(',', '').includes(String(input)), `${id} input rate ${input} missing: ${text}`);
  assert.ok(text.replaceAll(',', '').includes(String(output)), `${id} output rate ${output} missing: ${text}`);
  assert.ok(text.includes(inputs.split('+')[0]), `${id} input modalities missing: ${text}`);
}

const deck = await verifyArtifact(delivered.find((f) => f.endsWith('.pptx')));
assert.ok(deck.digest && /slide/.test(deck.checks.join(' ')));
const slides = deck.checks.join(' ');
for (const [id] of rows) assert.ok(slides.includes(id), `deck is missing ${id}`);
console.log(JSON.stringify({ ok: true, folder, files: delivered.map((f) => path.basename(f)), slides: deck.checks.find((c) => /slide\(s\)/.test(c)) ?? null }));
