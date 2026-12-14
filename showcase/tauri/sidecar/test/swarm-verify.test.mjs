import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { verifyArtifact } from '../swarm-verify.mjs';

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function zip(files) {
  const local = [], central = []; let offset = 0;
  for (const [name, value] of Object.entries(files)) {
    const n = Buffer.from(name), b = Buffer.from(value), hash = crc(b);
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt32LE(hash, 14); l.writeUInt32LE(b.length, 18); l.writeUInt32LE(b.length, 22); l.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt32LE(hash, 16); c.writeUInt32LE(b.length, 20); c.writeUInt32LE(b.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
    local.push(l, n, b); central.push(c, n); offset += l.length + n.length + b.length;
  }
  const dir = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, dir, end]);
}
const temp = async (fn) => { const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'swarm-verify-')); try { return await fn(dir); } finally { await fs.rm(dir, { recursive: true, force: true }); } };

test('valid OOXML containers are checked independently', () => temp(async (dir) => {
  const pptx = path.join(dir, 'deck.pptx');
  await fs.writeFile(pptx, zip({ '[Content_Types].xml': '<Types/>', 'ppt/presentation.xml': '<p:presentation/>', 'ppt/slides/slide1.xml': '<p:sld/>' }));
  const result = await verifyArtifact(pptx);
  assert.equal(result.status, 'passed_with_warnings');
  assert.match(result.checks.join(' '), /1 slide/);
  assert.match(result.warnings.join(' '), /Content/);
  const corrupt = await fs.readFile(pptx); corrupt[30 + Buffer.byteLength('[Content_Types].xml')] ^= 1; await fs.writeFile(pptx, corrupt);
  assert.equal((await verifyArtifact(pptx)).status, 'failed');
}));

test('missing workbook parts and invalid text fail', () => temp(async (dir) => {
  const xlsx = path.join(dir, 'book.xlsx'); await fs.writeFile(xlsx, zip({ '[Content_Types].xml': '<Types/>' }));
  assert.match((await verifyArtifact(xlsx)).reason, /workbook/);
  const json = path.join(dir, 'data.json'); await fs.writeFile(json, '{bad');
  assert.equal((await verifyArtifact(json)).status, 'failed');
  await fs.writeFile(json, '{"ok":true}');
  assert.equal((await verifyArtifact(json)).status, 'passed_with_warnings');
}));
