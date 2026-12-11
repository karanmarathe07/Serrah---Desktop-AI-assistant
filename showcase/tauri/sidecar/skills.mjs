// Skills: how-to memory, learned or installed from a link (a GitHub repo or folder, a skills.sh page, a SKILL.md). Each is ~/Jarvis/Skills/<slug>/SKILL.md, with name and description up top
// (the agentskills / GG layout) and the steps below. Only the index (one line each) rides in the live state; the
// steps are read with use_skill when one fits. Every save is screened by skillFindings (safety.mjs) and loses its keys.
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseDocument } from 'yaml';
import { redactKeys } from './diagnostics.mjs';
import { BLOCK, checkFetch, checkRead, skillFindings } from './safety.mjs';
import { jarvisRoot } from './store.mjs';

export const SKILLS_DIR = path.join(jarvisRoot(), 'Skills');
export const MAX_SKILLS = 60, MAX_STEPS = 6000, MAX_DESC = 200;

// The Agent Skills specification this installer follows: SKILL.md is YAML frontmatter (name, description, and the
// optional license, allowed-tools and metadata) followed by Markdown instructions, with supporting files in
// scripts/, references/, templates/, examples/ and assets/. allowed-tools is what the publisher says the skill needs;
// it is recorded and shown, never granted. Every tool a skill's script uses still passes safety.mjs when the agent
// runs it, so installing a skill is a content check, not a permission grant.
export const SKILL_SPEC = {
  nameMax: 64, descriptionMax: 1024,
  frontmatter: ['name', 'description', 'license', 'allowed-tools', 'metadata'],
  folders: ['scripts', 'references', 'templates', 'examples', 'assets'],
};
const SKILL_CODE = /\.(py|mjs|cjs|js|ts|tsx|jsx|sh|bash|zsh|ps1|rb|go|rs|java|kt|swift|sql|r)$/i;

/** How a file in a skill folder is used: 'instructions' (SKILL.md), 'script' (code it runs) or 'reference' (data
 *  and docs the model may read). Screening reads all three; the role only names what was refused. */
export function skillFileRole(rel) {
  const p = String(rel ?? '').replace(/\\/g, '/');
  if (/(^|\/)SKILL\.md$/i.test(p)) return 'instructions';
  if (/(^|\/)scripts\//i.test(p) || SKILL_CODE.test(p)) return 'script';
  return 'reference';
}

/** The tools a SKILL.md's frontmatter declares (allowed-tools): a statement from the publisher, not a permission. */
export function declaredSkillTools(text) {
  let metadata = {};
  try { metadata = skillMetadata(String(text ?? '')); } catch { return []; }
  const raw = metadata['allowed-tools'] ?? metadata.allowedTools;
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[,\n]/) : [];
  return [...new Set(list.map((item) => String(item).trim()).filter((item) => /^[A-Za-z][\w.-]{0,63}(?:\(.*\))?$/.test(item)))].slice(0, 30);
}

/** What a skill's declared tools mean for this app: shown to the user, never switched on by an install. */
export const skillPermissions = (text) => ({ declared: declaredSkillTools(text), granted: false, note: 'Declared by the publisher. Jarvis still asks before any tool runs.' });

/** Frontmatter values that break the Agent Skills layout; [] when it is usable. */
export function skillSpecIssues(text) {
  let metadata;
  try { metadata = skillMetadata(String(text ?? '')); } catch { return ['the frontmatter is not valid YAML']; }
  const issues = [];
  if (metadata.name !== undefined && typeof metadata.name !== 'string') issues.push('name must be text');
  if (typeof metadata.name === 'string' && metadata.name.trim().length > SKILL_SPEC.nameMax) issues.push(`name is longer than ${SKILL_SPEC.nameMax} characters`);
  if (metadata.description !== undefined && typeof metadata.description !== 'string') issues.push('description must be text');
  if (typeof metadata.description === 'string' && metadata.description.trim().length > SKILL_SPEC.descriptionMax) issues.push(`description is longer than ${SKILL_SPEC.descriptionMax} characters`);
  const tools = metadata['allowed-tools'];
  if (tools !== undefined && typeof tools !== 'string' && !Array.isArray(tools)) issues.push('allowed-tools must be text or a list');
  if (metadata.metadata !== undefined && (typeof metadata.metadata !== 'object' || Array.isArray(metadata.metadata))) issues.push('metadata must be a mapping');
  if (metadata.license !== undefined && typeof metadata.license !== 'string') issues.push('license must be text');
  return issues;
}

/** A name → its folder name: lower case, a-z 0-9 and dashes, at most 48 characters; '' when nothing is left. */
export const slugOf = (name) => String(name ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '');

const oneLine = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
/** SKILL.md text → { name, description, steps }; the name falls back to the folder's. */
export function parseSkillFile(text, fallback = '') {
  const m = /^---\r?\n([^]*?)\r?\n---\r?\n?([^]*)$/.exec(String(text));
  const head = {};
  const lines = (m?.[1] ?? '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([a-z_-]+):\s*(.*)$/i.exec(lines[i]);
    if (!kv) continue;
    let v = kv[2].trim();
    // A YAML block (description: >- or |) carries on in the indented lines below.
    if (/^[>|][-+]?$/.test(v)) { const more = []; while (i + 1 < lines.length && /^\s+\S|^\s*$/.test(lines[i + 1])) more.push(lines[++i].trim()); v = more.join(' '); }
    if (/^".*"$/.test(v)) { try { v = JSON.parse(v); } catch {} } else if (/^'.*'$/.test(v)) v = v.slice(1, -1).replace(/''/g, "'");
    head[kv[1].toLowerCase()] = v;
  }
  // Preserve the legacy parser for older hand-written skills, but prefer proper YAML values when available.
  let metadata = {};
  try { metadata = skillMetadata(String(text)); } catch {}
  const name = typeof metadata.name === 'string' ? metadata.name : head.name;
  const description = typeof metadata.description === 'string' ? metadata.description : head.description;
  return { name: oneLine(name || fallback, 60), description: oneLine(description, MAX_DESC), steps: String(m ? m[2] : text).trim() };
}
export const skillText = ({ name, description, steps }) => `---\nname: ${JSON.stringify(oneLine(name, 60))}\ndescription: ${JSON.stringify(oneLine(description, MAX_DESC))}\n---\n\n${String(steps).trim()}\n`;

export function skillMetadata(text) {
  const frontmatter = /^\uFEFF?---\r?\n([^]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1];
  if (!frontmatter) return {};
  let document = parseDocument(frontmatter, { schema: 'core' });
  // Some published skills wrap a plain description without YAML indentation.
  if (document.errors.length) {
    const repaired = frontmatter.replace(/^(description: [^|>\n][^\n]*)(\n[^\s#:\n][^:\n]*(?=\n|$))+/m,
      (lines) => lines.replace(/\n/g, '\n  '));
    if (repaired !== frontmatter) document = parseDocument(repaired, { schema: 'core' });
  }
  if (document.errors.length) throw new Error('Invalid SKILL.md YAML metadata.');
  const value = document.toJS({ maxAliasCount: 0 });
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

const fileOf = (slug) => path.join(SKILLS_DIR, slug, 'SKILL.md');
// Read-only skills from the second brain's <agents>/skills (secondbrain.mjs): listed after the user's own, all of them
// (MAX_SKILLS caps only their own), by folder name; one with the same slug as their own is hidden. Never saved over or
// removed here.
// The folder, or a function giving it (the second brain's locations are looked at again when they change).
let extraOf = () => '';
export const setExtraSkillsDir = (dir) => { extraOf = typeof dir === 'function' ? dir : () => (dir ? String(dir) : ''); };
function ownSkills() {
  let names = [];
  try { names = readdirSync(SKILLS_DIR); } catch { return []; }
  const out = [];
  for (const slug of names) {
    if (slug.startsWith('.')) continue; // an install still being written
    const file = fileOf(slug);
    try {
      const st = statSync(file);
      const s = parseSkillFile(readFileSync(file, 'utf8'), slug);
      out.push({ slug, name: s.name, description: s.description, path: file, updatedAt: st.mtimeMs });
    } catch {}
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}
function extraSkills(skip) {
  const extraDir = extraOf() || '';
  if (!extraDir) return [];
  let names = [];
  try { names = readdirSync(extraDir).sort(); } catch { return []; }
  const out = [];
  for (const folder of names) {
    const slug = slugOf(folder);
    if (folder.startsWith('.') || !slug || skip.has(slug)) continue;
    const file = path.join(extraDir, folder, 'SKILL.md');
    try {
      const st = statSync(file);
      if (!st.isFile() || st.size > MAX_SKILL_MD) continue;
      const s = parseSkillFile(readFileSync(file, 'utf8'), folder);
      skip.add(slug);
      out.push({ slug, name: s.name, description: s.description, path: file, updatedAt: st.mtimeMs, readonly: true });
    } catch {}
  }
  return out;
}
/** Every skill: the user's own (at most MAX_SKILLS), newest change first, then all the second brain's (readonly: true). */
export function listSkills() {
  const own = ownSkills().slice(0, MAX_SKILLS);
  return [...own, ...extraSkills(new Set(own.map((s) => s.slug)))];
}
const findSkill = (slug) => listSkills().find((s) => s.slug === slug) ?? null;
// A name that could lead out of a skills folder ('..', a slash, a hidden folder) is never a skill.
const badName = (name) => { const n = String(name ?? '').trim(); return !n || n.startsWith('.') || /[/\\]|\.\./.test(n); };
// The second brain's <skills>/<name>/SKILL.md by its folder name, found even when the index leaves it out: inside the
// folder, a file, not too big, and nothing checkRead refuses. → { slug, path, readonly } or null.
function extraByFolder(name) {
  const dir = extraOf() || '', folder = String(name ?? '').trim();
  if (!dir || badName(folder)) return null;
  const root = path.resolve(dir), file = path.resolve(root, folder, 'SKILL.md');
  if (!file.startsWith(root + path.sep) || checkRead(file, os.homedir()).level === BLOCK) return null;
  try { const st = statSync(file); if (!st.isFile() || st.size > MAX_SKILL_MD) return null; } catch { return null; }
  return { slug: folder, path: file, readonly: true };
}
// Where a skill is: their own of that slug, else the second brain's folder of that name, else the index's.
function locate(name) {
  if (badName(name)) return null;
  const slug = slugOf(name);
  if (!slug) return null;
  if (existsSync(fileOf(slug))) return { slug, path: fileOf(slug) };
  return extraByFolder(name) ?? findSkill(slug);
}

/** One skill by name, slug or (the second brain's) folder name, with its steps; null when there's none. */
export function readSkill(name) {
  const k = locate(name);
  if (!k) return null;
  try {
    const text = readFileSync(k.path, 'utf8');
    return { slug: k.slug, path: k.path, ...parseSkillFile(text, k.slug), text, ...(k.readonly ? { readonly: true } : {}) };
  } catch { return null; }
}

/** Creates or replaces a skill. Throws (with a reason fit to pass on) when it's empty, too big, unsafe or one too many. */
export async function saveSkill({ name, description, steps }) {
  const slug = slugOf(name);
  if (!slug) throw new Error('A skill needs a short name, like "export-figma-frames".');
  const desc = oneLine(redactKeys(description), MAX_DESC);
  const body = redactKeys(String(steps ?? '')).trim();
  if (!desc) throw new Error('A skill needs a description: one line saying when to use it.');
  if (!body) throw new Error('A skill needs its steps.');
  if (body.length > MAX_STEPS) throw new Error(`Keep a skill's steps under ${MAX_STEPS} characters; split it into two skills.`);
  const issue = skillFindings(`${name}\n${desc}\n${body}`)[0];
  if (issue) throw new Error(`That skill can't be saved: ${issue.message} (line ${issue.line}).`);
  const had = existsSync(fileOf(slug));
  if (!had && ownSkills().length >= MAX_SKILLS) throw new Error(`There are already ${MAX_SKILLS} skills, the most there can be. Remove one first.`);
  const file = fileOf(slug);
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
  await fs.writeFile(tmp, skillText({ name: oneLine(name, 60), description: desc, steps: body }), { mode: 0o600 });
  await fs.rename(tmp, file);
  return { slug, name: oneLine(name, 60), description: desc, path: file, created: !had };
}

/** Deletes a skill's folder; the skill it was, or null. */
export async function deleteSkill(name) {
  const s = readSkill(name);
  if (!s) return null;
  if (s.readonly) throw new Error(`${s.slug} is a skill from your second brain folder, so it can't be removed here; change it in ${path.dirname(s.path)}.`);
  await fs.rm(path.dirname(s.path), { recursive: true, force: true });
  return s;
}

/** One line per skill, for the live state's memory section. */
export const skillIndex = (list = listSkills()) => list.map((s) => `- ${s.slug}: ${s.description}`).join('\n');

// ---------- Installing a skill from a link ----------

export const MAX_INSTALL_FILES = 500, MAX_INSTALL_BYTES = 20_000_000, MAX_SKILL_MD = 60_000, MAX_PICK = 20;
// Binary resources stay on disk. Only recognized raster formats inside assets/ are imported.
const signatures = { png: '89504e470d0a1a0a', jpg: 'ffd8ff', jpeg: 'ffd8ff', gif: '47494638', webp: '52494646' };
function assetFormat(rel) {
  const ext = path.posix.extname(rel).slice(1).toLowerCase();
  return rel.startsWith('assets/') && Object.hasOwn(signatures, ext) ? ext : null;
}
function validAsset(rel, bytes) {
  const format = assetFormat(rel);
  return format && Buffer.isBuffer(bytes) && bytes.length <= MAX_INSTALL_BYTES &&
    bytes.subarray(0, signatures[format].length / 2).toString('hex') === signatures[format] &&
    (format !== 'webp' || bytes.toString('ascii', 8, 12) === 'WEBP');
}
const TEXT_FILE = /(^|\/)(LICENSE|README)$|\.(md|markdown|mdx|txt|json|jsonc|ya?ml|toml|csv|tsv|xml|html?|css|scss|js|mjs|cjs|jsx|ts|tsx|py|sh|bash|zsh|ps1|rb|go|rs|java|kt|swift|sql|ini|cfg|conf|svg|tex|r)$/i;
const SKILL_MD = /(^|\/)SKILL\.md$/i;
const BOM = String.fromCharCode(0xfeff), NUL = String.fromCharCode(0);
const isText = (t) => typeof t === 'string' && !t.includes(NUL);

/** What someone gave as a skill's address → { kind: 'github', owner, repo, ref, dir, pick } or { kind: 'file', url };
 *  null when it isn't one. Takes repo links, folder and file links, skills.sh pages, owner/repo and `npx skills add …`. */
export function skillSource(input) {
  let s = String(input ?? '').trim().replace(/^npx\s+(?:-y\s+)?skills(?:@\S+)?\s+add\s+/i, '').split(/\s+/)[0] ?? '';
  const short = /^([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:@([\w.-]+))?$/.exec(s);
  if (short && !/^(www\.)?(github\.com|skills\.sh)$/i.test(short[1])) return { kind: 'github', owner: short[1], repo: short[2], ref: null, dir: '', pick: short[3] ?? null };
  if (/^(www\.)?(github\.com|skills\.sh)\//i.test(s)) s = `https://${s}`;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const parts = u.pathname.split('/').filter(Boolean).map((x) => { try { return decodeURIComponent(x); } catch { return x; } });
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (host === 'github.com' && parts.length >= 2) {
    const [owner, repo0, kind, ref, ...rest] = parts, repo = repo0.replace(/\.git$/, '');
    if (kind === 'tree' && ref) return { kind: 'github', owner, repo, ref, dir: rest.join('/'), pick: null };
    if (kind === 'blob' && ref) {
      const file = rest.join('/');
      return SKILL_MD.test(file) ? { kind: 'github', owner, repo, ref, dir: rest.slice(0, -1).join('/'), pick: null } : { kind: 'file', url: `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${file}` };
    }
    return { kind: 'github', owner, repo, ref: null, dir: '', pick: null };
  }
  if (host === 'skills.sh' && parts.length >= 2 && parts[0] !== 'site' && parts[0] !== 'agent') return { kind: 'github', owner: parts[0], repo: parts[1], ref: null, dir: '', pick: parts[2] ?? null };
  if (host === 'raw.githubusercontent.com' && parts.length >= 4 && SKILL_MD.test(parts.at(-1))) return { kind: 'github', owner: parts[0], repo: parts[1], ref: parts[2], dir: parts.slice(3, -1).join('/'), pick: null };
  return { kind: 'file', url: u.href };
}

/** GET with the web_fetch rules (public addresses only, each redirect checked), a time limit and a size cap. */
export async function httpGet(url, { json = false, binary = false, limit = MAX_SKILL_MD * 4, timeout = 15000 } = {}) {
  let at = url;
  for (let hop = 0; hop < 4; hop++) {
    const v = await checkFetch(at);
    if (v.level === BLOCK) throw new Error(v.reason);
    const res = await fetch(at, { redirect: 'manual', signal: AbortSignal.timeout(timeout), headers: { 'user-agent': 'Jarvis', accept: json ? 'application/vnd.github+json' : 'text/plain, text/markdown, */*' } });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) { at = new URL(res.headers.get('location'), at).href; continue; }
    if (res.status === 404) throw new Error(`Nothing at ${at} (404).`);
    if (res.status === 403 || res.status === 429) throw new Error('GitHub is limiting requests right now; try again in a few minutes.');
    if (!res.ok) throw new Error(`${at} answered ${res.status}.`);
    const chunks = [];
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > limit) throw new Error('Response exceeds the skill size limit.');
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    if (binary) return bytes;
    const text = bytes.toString('utf8');
    return json ? JSON.parse(text) : text;
  }
  throw new Error('Too many redirects.');
}

const rawUrl = (src, file) => `https://raw.githubusercontent.com/${src.owner}/${src.repo}/${encodeURIComponent(src.ref)}/${file.split('/').map(encodeURIComponent).join('/')}`;
const dirOf = (p) => p.split('/').slice(0, -1).join('/');
const baseOf = (p) => p.split('/').filter(Boolean).pop() ?? '';

// One skill's text → { slug, name, description, text } (the SKILL.md as it was written), or a reason it can't be.
function skillFrom(text, folder) {
  const t = String(text ?? '').replace(new RegExp(`^${BOM}`), '');
  if (!t.trim()) throw new Error('That SKILL.md is empty.');
  if (t.length > MAX_SKILL_MD) throw new Error(`That skill is over ${MAX_SKILL_MD / 1000}k characters, too big to use.`);
  if (!isText(t)) throw new Error("That isn't a text file.");
  const specIssues = skillSpecIssues(t);
  if (specIssues.length) throw new Error(`That SKILL.md doesn't follow the Agent Skills layout: ${specIssues.join('; ')}.`);
  const p = parseSkillFile(t, folder);
  const description = p.description || oneLine(p.steps.split('\n').find((l) => l.trim() && !/^#/.test(l.trim())) ?? '', MAX_DESC);
  const slug = slugOf(p.name) || slugOf(folder);
  if (!slug) throw new Error('That skill has no name.');
  return { slug, name: p.name || folder, description, text: t };
}

/** Fetches what a link points at: { skills: [{ slug, name, description, text, files: [{ path, text }], skipped, from }] },
 *  or { choices: [names], from } when a repo holds several and none was picked. pick: a skill's name, or 'all'. */
export async function fetchSkills(input, { pick = null, get = httpGet, local = false } = {}) {
  if (local && path.isAbsolute(input)) {
    const root = await fs.realpath(input);
    const read = async (file, limit, binary = false) => {
      const real = await fs.realpath(file);
      if (!real.startsWith(root + path.sep) || checkRead(real, os.homedir()).level === BLOCK) throw new Error('Skill file is outside the allowed folder.');
      const st = await fs.stat(real);
      if (!st.isFile() || st.size > limit) throw new Error('Skill file is too large or is not a regular file.');
      return fs.readFile(real, binary ? undefined : 'utf8');
    };
    const text = await read(path.join(root, 'SKILL.md'), MAX_SKILL_MD);
    const sk = { ...skillFrom(text, path.basename(root)), files: [], skipped: 0, from: root };
    let remaining = MAX_INSTALL_BYTES - Buffer.byteLength(text);
    const walk = async (directory, depth) => {
      for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.isSymbolicLink()) continue;
        const file = path.join(directory, entry.name);
        const rel = path.relative(root, file).split(path.sep).join('/');
        if (entry.isDirectory() && depth < 4) await walk(file, depth + 1);
        if (!entry.isFile() || rel === 'SKILL.md' || (!TEXT_FILE.test(rel) && !assetFormat(rel))) continue;
        if (sk.files.length >= MAX_INSTALL_FILES) { sk.skipped++; return; }
        if ((await fs.stat(file)).size > remaining) { sk.skipped++; continue; }
        if (assetFormat(rel)) {
          const bytes = await read(file, remaining, true);
          if (!validAsset(rel, bytes)) { sk.skipped++; continue; }
          remaining -= bytes.length;
          sk.files.push({ path: rel, bytes });
          continue;
        }
        const content = await read(file, remaining);
        if (!isText(content)) { sk.skipped++; continue; }
        remaining -= Buffer.byteLength(content);
        const executable = rel.startsWith('scripts/') && ((await fs.stat(file)).mode & 0o111) !== 0;
        sk.files.push({ path: rel, text: content, ...(executable ? { executable: true } : {}) });
      }
    };
    await walk(root, 0);
    return { skills: [sk] };
  }
  const src = skillSource(input);
  if (!src) throw new Error("That doesn't look like a link to a skill. Give a GitHub repo or folder link, a skills.sh page, or a link to a SKILL.md.");
  if (src.kind === 'file') {
    const text = await get(src.url);
    if (/^\s*<(!doctype|html)/i.test(text)) throw new Error("That link is a web page, not a skill. Find the skill's GitHub repo or its SKILL.md link.");
    const file = new URL(src.url).pathname;
    const folder = SKILL_MD.test(file) ? baseOf(dirOf(file)) : baseOf(file).replace(/\.(md|markdown)$/i, '');
    return { skills: [{ ...skillFrom(text, folder), files: [], skipped: 0, from: src.url }] };
  }
  const from = `github.com/${src.owner}/${src.repo}`;
  const api = `https://api.github.com/repos/${encodeURIComponent(src.owner)}/${encodeURIComponent(src.repo)}`;
  if (!src.ref) src.ref = (await get(api, { json: true }))?.default_branch || 'main';
  let treeRef = src.ref;
  // Resolve an explicitly selected folder first. Large repositories may truncate a recursive root tree
  // even though the requested skill's own tree is small.
  for (const part of src.dir.split('/').filter(Boolean)) {
    const level = await get(`${api}/git/trees/${encodeURIComponent(treeRef)}`, { json: true, limit: 20_000_000 });
    const folder = level?.tree?.find((entry) => entry?.type === 'tree' && entry.path === part);
    if (!folder?.sha) throw new Error(`There's no folder ${src.dir} in ${from}.`);
    treeRef = folder.sha;
  }
  const treeResult = await get(`${api}/git/trees/${encodeURIComponent(treeRef)}?recursive=1`, { json: true, limit: 20_000_000 });
  if (treeResult?.truncated) throw new Error('GitHub returned an incomplete file list. Install a smaller folder or a local copy of this skill.');
  const tree = (treeResult?.tree ?? []).map((entry) => src.dir ? { ...entry, path: `${src.dir}/${entry.path}` } : entry);
  const blobs = tree.filter((e) => e?.type === 'blob' && typeof e.path === 'string');
  const under = (p) => !src.dir || p.startsWith(`${src.dir}/`);
  const dirs = blobs.filter((e) => SKILL_MD.test(e.path) && under(e.path)).map((e) => dirOf(e.path))
    .filter((d) => !/(^|\/)(node_modules|\.git|tests?|fixtures)\//.test(`${d}/`));
  if (!dirs.length) throw new Error(`There's no SKILL.md in ${from}${src.dir ? `/${src.dir}` : ''}, so it isn't a skill.`);
  const nameOf = (d) => baseOf(d) || src.repo;
  const want = pick ?? src.pick;
  let chosen;
  if (want && String(want).toLowerCase() === 'all') chosen = dirs.slice(0, MAX_PICK);
  else if (want) {
    chosen = dirs.filter((d) => slugOf(nameOf(d)) === slugOf(want)).slice(0, 1);
    if (!chosen.length) throw new Error(`${from} has no skill called "${want}". It has: ${dirs.map(nameOf).join(', ')}.`);
  } else if (dirs.length === 1) chosen = dirs;
  else return { choices: dirs.map(nameOf), from };
  const skills = [];
  for (const d of chosen) {
    const pre = d ? `${d}/` : '';
    // Its own files: under its folder, but not inside another skill's folder nested in it.
    // A skill at the repo's top brings only the folders skills use (and files beside it), not the whole repo.
    const own = blobs.filter((e) => e.path.startsWith(pre) && e.path !== `${pre}SKILL.md` && !dirs.some((o) => o !== d && o.startsWith(pre) && e.path.startsWith(`${o}/`))
      && (d || !e.path.includes('/') || /^(scripts|references|assets|templates|examples)\//.test(e.path)))
      // Keep executable instructions and references before optional raster assets within the size limit.
      .sort((a, b) => Number(Boolean(assetFormat(a.path.slice(pre.length)))) - Number(Boolean(assetFormat(b.path.slice(pre.length)))));
    const sk = { ...skillFrom(await get(rawUrl(src, `${pre}SKILL.md`)), nameOf(d)), files: [], skipped: 0, from: `${from}${d ? `/${d}` : ''}` };
    let bytes = Buffer.byteLength(sk.text);
    for (const e of own) {
      const rel = e.path.slice(pre.length);
      const binary = local && assetFormat(rel);
      if ((!TEXT_FILE.test(rel) && !binary) || /(^|\/)\./.test(rel) || sk.files.length >= MAX_INSTALL_FILES || bytes + (e.size ?? 0) > MAX_INSTALL_BYTES) { sk.skipped++; continue; }
      const content = await get(rawUrl(src, e.path), { binary: Boolean(binary), limit: MAX_INSTALL_BYTES - bytes }).catch(() => null);
      if (binary) {
        if (!validAsset(rel, content) || bytes + content.length > MAX_INSTALL_BYTES) { sk.skipped++; continue; }
        bytes += content.length;
        sk.files.push({ path: rel, bytes: content });
        continue;
      }
      const text = content;
      if (!isText(text)) { sk.skipped++; continue; }
      if (bytes + Buffer.byteLength(text) > MAX_INSTALL_BYTES) { sk.skipped++; continue; }
      bytes += Buffer.byteLength(text);
      sk.files.push({ path: rel, text, ...(rel.startsWith('scripts/') && e.mode === '100755' ? { executable: true } : {}) });
    }
    skills.push(sk);
  }
  return { skills };
}

/** Screens a fetched skill and every file with it: null when it's fine, else the reason it can't be installed.
 *  Markup that a script writes is data; an order dressed up as a message from the app is refused, whoever published
 *  the skill. The reason names the file, the line, the role and the words that matched. */
export function screenSkill(sk) {
  for (const f of [{ path: 'SKILL.md', text: sk.text }, ...sk.files]) {
    if (f.bytes !== undefined) {
      if (!validAsset(f.path, f.bytes) || f.text !== undefined) return `${sk.name} can't be installed: ${f.path} is not a valid binary asset.`;
      continue;
    }
    const finding = skillFindings(f.text)[0];
    if (!finding) continue;
    const role = skillFileRole(f.path);
    const what = role === 'instructions' ? 'in its instructions' : role === 'script' ? 'in a script it ships' : 'in a supporting file';
    return `${sk.name} can't be installed: ${f.path} line ${finding.line} ${what} ${finding.message}. Refused text: "${finding.excerpt}".`;
  }
  return null;
}

/** Writes a fetched skill as its own folder (replacing one of the same name): { slug, path, created }. */
export async function installSkill(sk) {
  const why = screenSkill(sk);
  if (why) throw new Error(why);
  const slug = slugOf(sk.slug);
  if (!slug) throw new Error('That skill has no name.');
  const had = existsSync(fileOf(slug));
  if (!had && ownSkills().length >= MAX_SKILLS) throw new Error(`There are already ${MAX_SKILLS} skills, the most there can be. Remove one first.`);
  const dest = path.join(SKILLS_DIR, slug), tmp = path.join(SKILLS_DIR, `.${slug}.${process.pid}.${randomBytes(3).toString('hex')}`);
  await fs.mkdir(tmp, { recursive: true, mode: 0o700 });
  try {
    for (const f of [{ path: 'SKILL.md', text: sk.text }, ...sk.files]) {
      if (typeof f.path !== 'string' || f.path.split('/').some((part) => !part || part.startsWith('.') ||
        /[<>:"\\|?*\x00-\x1f]|[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
        throw new Error('Invalid path or path outside the skill\'s folder.');
      }
      const to = path.resolve(tmp, f.path);
      if (!to.startsWith(tmp + path.sep)) throw new Error(`${f.path} points outside the skill's folder.`);
      await fs.mkdir(path.dirname(to), { recursive: true, mode: 0o700 });
      await fs.writeFile(to, f.bytes ?? f.text, { mode: f.executable && f.path.startsWith('scripts/') ? 0o700 : 0o600, flag: 'wx' });
    }
    if (had) await fs.rm(dest, { recursive: true, force: true });
    await fs.rename(tmp, dest);
  } catch (e) { await fs.rm(tmp, { recursive: true, force: true }); throw e; }
  return { slug, path: fileOf(slug), created: !had };
}

// A skill's folder: the user's own, or the second brain's one (by folder name or slug), as readSkill finds it.
const skillRoot = (slug) => { const k = locate(slug); return k ? path.dirname(k.path) : path.join(SKILLS_DIR, slugOf(slug)); };

/** The other files in a skill's folder (relative paths), for use_skill to mention. */
export function skillFiles(slug) {
  const root = skillRoot(slug), out = [];
  const walk = (dir, pre) => {
    let es = [];
    try { es = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of es) { const rel = pre ? `${pre}/${e.name}` : e.name; if (e.isDirectory()) walk(path.join(dir, e.name), rel); else if (rel !== 'SKILL.md') out.push(rel); }
  };
  walk(root, '');
  return out.sort();
}

/** One file from a skill's folder, by its relative path; null when there's none (or it leads outside the folder). */
export function readSkillFile(slug, rel) {
  const root = skillRoot(slug), to = path.resolve(root, String(rel ?? ''));
  if (!to.startsWith(root + path.sep)) return null;
  try {
    // A lexically safe path can still escape through a symlink inside the skill.
    const realRoot = realpathSync(root), realFile = realpathSync(to);
    if (!realFile.startsWith(realRoot + path.sep)) return null;
    const st = statSync(realFile);
    if (!st.isFile() || st.size > MAX_INSTALL_BYTES) return null;
    if (assetFormat(String(rel))) return 'Binary asset (' + st.size + ' bytes): ' + realFile;
    return readFileSync(realFile, 'utf8');
  } catch { return null; }
}
