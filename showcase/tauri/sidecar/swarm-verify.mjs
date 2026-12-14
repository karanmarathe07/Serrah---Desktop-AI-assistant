// Deterministic artifact integrity checks. Content-level acceptance still needs
// a reviewer; a valid container alone is never reported as full verification.
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';

const MAX_FILE = 50 << 20;
const MAX_EXPANDED = 100 << 20;
const MAX_ENTRIES = 2000;
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (bytes) => { let c = 0xffffffff; for (const b of bytes) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const fail = (reason) => ({ status: 'failed', checks: [], warnings: [], reason });

function unzip(bytes) {
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) if (bytes.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('ZIP directory is missing.');
  const count = bytes.readUInt16LE(eocd + 10), directory = bytes.readUInt32LE(eocd + 16);
  if (count > MAX_ENTRIES || directory >= eocd) throw new Error('ZIP directory is invalid or too large.');
  const entries = new Map(); let at = directory, expanded = 0;
  for (let n = 0; n < count; n++) {
    if (at + 46 > bytes.length || bytes.readUInt32LE(at) !== 0x02014b50) throw new Error('ZIP entry is invalid.');
    const flags = bytes.readUInt16LE(at + 8), method = bytes.readUInt16LE(at + 10), crc = bytes.readUInt32LE(at + 16);
    const packed = bytes.readUInt32LE(at + 20), size = bytes.readUInt32LE(at + 24);
    const nameLength = bytes.readUInt16LE(at + 28), extra = bytes.readUInt16LE(at + 30), comment = bytes.readUInt16LE(at + 32), offset = bytes.readUInt32LE(at + 42);
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    if (!name || name.startsWith('/') || name.split('/').includes('..') || flags & 1 || ![0, 8].includes(method) || size > MAX_FILE || expanded + size > MAX_EXPANDED) throw new Error('ZIP entry is unsafe or too large.');
    if (offset + 30 > bytes.length || bytes.readUInt32LE(offset) !== 0x04034b50) throw new Error('ZIP local entry is invalid.');
    const localNameLength = bytes.readUInt16LE(offset + 26);
    if (bytes.subarray(offset + 30, offset + 30 + localNameLength).toString('utf8') !== name) throw new Error('ZIP entry names disagree.');
    const start = offset + 30 + localNameLength + bytes.readUInt16LE(offset + 28);
    if (start + packed > bytes.length) throw new Error('ZIP entry is truncated.');
    const data = method === 0 ? bytes.subarray(start, start + packed) : inflateRawSync(bytes.subarray(start, start + packed), { maxOutputLength: MAX_FILE });
    if (data.length !== size || crc32(data) !== crc) throw new Error(`ZIP entry failed checksum: ${name}.`);
    if (entries.has(name)) throw Error('Duplicate ZIP part.');
    entries.set(name, data); expanded += size; at += 46 + nameLength + extra + comment;
  }
  return entries;
}

export async function verifyArtifact(file) {
  try {
    const stat = await fs.stat(file);
    if (stat.isDirectory()) {
      const names = await fs.readdir(file);
      return names.length ? { status: 'passed_with_warnings', checks: [`Directory contains ${names.length} item(s).`], warnings: ['Directory contents and acceptance criteria need review.'], reason: null } : fail('Directory is empty.');
    }
    if (!stat.isFile() || !stat.size || stat.size > MAX_FILE) return fail('File is empty, missing, or too large.');
    const bytes = await fs.readFile(file), ext = path.extname(file).toLowerCase();
    const digest = createHash('sha256').update(bytes).digest('hex');
    const checks = [`File exists (${stat.size} bytes).`];
    if (['.docx', '.pptx', '.xlsx'].includes(ext)) {
      const entries = unzip(bytes);
      const required = ext === '.docx' ? ['[Content_Types].xml', 'word/document.xml'] : ext === '.pptx' ? ['[Content_Types].xml', 'ppt/presentation.xml'] : ['[Content_Types].xml', 'xl/workbook.xml'];
      for (const name of required) if (!entries.has(name)) return fail(`Required OOXML part is missing: ${name}.`);
      const detail = ext === '.pptx' ? [...entries.keys()].filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).length : ext === '.xlsx' ? [...entries.keys()].filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).length : 1;
      if (!detail) return fail(ext === '.pptx' ? 'Presentation has no slides.' : 'Workbook has no sheets.');
      checks.push(`OOXML ZIP entries and checksums passed.`, ext === '.pptx' ? `${detail} slide(s) found.` : ext === '.xlsx' ? `${detail} worksheet(s) found.` : 'Document part found.');
      const parts = [...entries].filter(([key]) => /^(ppt\/slides\/slide\d+|xl\/(sharedStrings|worksheets\/sheet\d+)|word\/document)\.xml$/.test(key));
      const preview = parts.map(([key,data]) => key + ' ' + data.toString('utf8').replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim().slice(0,1800)).join('\n');
      checks.push('Untrusted document content: ' + preview.slice(0,9000));
    } else if (ext === '.pdf') {
      if (!bytes.subarray(0, 8).toString().startsWith('%PDF-') || !bytes.subarray(-1024).toString().includes('%%EOF')) return fail('PDF header or end marker is invalid.');
      checks.push('PDF header and end marker found.');
    } else if (['.txt', '.md', '.json', '.csv', '.html', '.htm', '.xml', '.js', '.mjs', '.ts', '.css'].includes(ext)) {
      const content = bytes.toString('utf8');
      if (!content.trim() || content.includes('\ufffd')) return fail('Text file is empty or has invalid UTF-8.');
      if (ext === '.json') JSON.parse(content);
      checks.push(ext === '.json' ? 'JSON parses.' : 'Text decodes and contains content.');
    } else checks.push('File bytes can be read.');
    return { status: 'passed_with_warnings', checks, digest, warnings: ['Content and acceptance criteria need independent review.'], reason: null };
  } catch (error) { return fail(String(error?.message ?? error).slice(0, 200)); }
}
