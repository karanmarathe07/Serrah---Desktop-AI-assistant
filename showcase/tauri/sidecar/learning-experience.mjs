// Bounded operational evidence. Free-form requests and tool results are intentionally excluded.
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { writeJson } from './store.mjs';
import { redact } from './diagnostics.mjs';
import { skillFindings } from './safety.mjs';
import { skillText, skillSpecIssues, parseSkillFile, slugOf } from './skills.mjs';

const identifier = value => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,63}$/i.test(value) ? value : null;
const count = value => Number.isSafeInteger(value) && value >= 0 ? Math.min(value, 10_000_000) : 0;
const names = value => Array.isArray(value) ? [...new Set(value.map(identifier).filter(Boolean))].slice(0, 24) : [];

export function summarizeExperience(input = {}) {
  const outcome = ['success', 'failure', 'cancelled', 'unknown'].includes(input.outcome) ? input.outcome : 'unknown';
  return {
    version: 1, id: randomUUID(), createdAt: new Date().toISOString(),
    mode: ['classic', 'live', 'swarm'].includes(input.mode) ? input.mode : 'classic',
    outcome, tools: names(input.tools), skills: names(input.skills),
    durationMs: count(input.durationMs), modelCalls: count(input.modelCalls),
    toolCalls: count(input.toolCalls), inputTokens: count(input.inputTokens), outputTokens: count(input.outputTokens),
    verified: input.verified === true, recovered: input.recovered === true, corrected: input.corrected === true,
    workerId: typeof input.workerId === 'string' && /^a[a-z0-9]{3}$/.test(input.workerId) ? input.workerId : null,
  };
}

export function swarmTaskExperience(task = {}) {
  const verified = task.status === 'completed' && !task.reviewer && ['passed', 'passed_with_warnings'].includes(task.verification?.status)
    && /^Reviewed by [\w-]+\.$/.test(task.verification?.findings?.[0] ?? '');
  return {mode:'swarm', workerId:task.workerId, verified,
    outcome: verified ? 'success' : task.status === 'failed' ? 'failure' : task.status === 'cancelled' ? 'cancelled' : 'unknown',
    durationMs: Number.isFinite(task.started) && Number.isFinite(task.ended) ? Math.max(0, Math.round(task.ended - task.started)) : 0,
    recovered: verified && Number.isInteger(task.attempt) && task.attempt > 1};
}

// Unique immutable files avoid read-modify-write races between workers.
export async function recordExperience(directory, input, {maxRecords = 500, maxAgeDays = 90} = {}) {
  if (!Number.isInteger(maxRecords) || maxRecords < 1 || maxRecords > 10000 || !Number.isFinite(maxAgeDays) || maxAgeDays <= 0) throw Error('Invalid experience retention');
  const record = summarizeExperience(input);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  await writeJson(path.join(directory, `${record.id}.json`), record, { strict: true });
  await pruneExperiences(directory, {maxRecords, maxAgeDays});
  return record;
}

export async function pruneExperiences(directory, {maxRecords = 500, maxAgeDays = 90} = {}) {
  if (!Number.isInteger(maxRecords) || maxRecords < 1 || maxRecords > 10000 || !Number.isFinite(maxAgeDays) || maxAgeDays <= 0) throw Error('Invalid experience retention');
  const names = (await fs.readdir(directory)).filter(name => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.json$/i.test(name));
  const entries = (await Promise.all(names.map(async name => {
    try { const info = await fs.lstat(path.join(directory, name)); return info.isFile() ? {name, time: info.mtimeMs} : null; }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }))).filter(Boolean).sort((a, b) => b.time - a.time || a.name.localeCompare(b.name));
  const cutoff = Date.now() - maxAgeDays * 86400000;
  await Promise.all(entries.filter((entry, index) => index >= maxRecords || entry.time < cutoff).map(entry => fs.unlink(path.join(directory, entry.name)).catch(error => { if (error.code !== 'ENOENT') throw error; })));
}

export async function deleteExperience(directory, id) {
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) throw Error('Invalid experience ID');
  try { await fs.unlink(path.join(directory, `${id}.json`)); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

export async function listExperiences(directory, limit = 50) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw Error('Invalid experience limit');
  let files;
  try { files = await fs.readdir(directory); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const records = [];
  for (const name of files.filter(name => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.json$/i.test(name))) {
    try {
      const file = path.join(directory, name);
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.size > 4096) continue;
      const item = JSON.parse(await fs.readFile(file, 'utf8'));
      if (item.id !== name.slice(0, -5) || typeof item.createdAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(item.createdAt) || !Number.isFinite(Date.parse(item.createdAt))) continue;
      const safe = summarizeExperience(item);
      records.push({...safe, id: item.id, createdAt: item.createdAt});
    } catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
  }
  return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
}

// A proposal has no path under Skills and cannot be discovered by the runtime. Unsafe input is
// rejected before any text is written. A later approval process must add its own review gates.
export async function stageCandidate(directory, proposal, {signal} = {}) {
  signal?.throwIfAborted();
  const {name, description, steps} = proposal ?? {};
  if (![name, description, steps].every(v => typeof v === 'string' && v.trim())) throw Error('Incomplete candidate');
  if (name.length > 60 || description.length > 200 || steps.length > 6000 || !slugOf(name)) throw Error('Invalid candidate size or name');
  const body = `${name}\n${description}\n${steps}`;
  if (redact(body) !== body) throw Error('Candidate contains sensitive information');
  if (skillFindings(body).length) throw Error('Candidate failed safety screening');
  const text = skillText({ name, description, steps });
  if (skillSpecIssues(text).length) throw Error('Invalid skill format');
  const id = createHash('sha256').update(text).digest('hex');
  const candidate = {version: 1, id, createdAt: new Date().toISOString(), status: 'pending', text};
  await fs.mkdir(directory, {recursive: true, mode: 0o700});
  const temporary = path.join(directory, `.${randomUUID()}.tmp`);
  const target = path.join(directory, `${id}.json`);
  let duplicate = false;
  try {
    const handle = await fs.open(temporary, 'wx', 0o600);
    try { await handle.writeFile(JSON.stringify(candidate, null, 2)); await handle.sync(); }
    finally { await handle.close(); }
    signal?.throwIfAborted();
    try { await fs.link(temporary, target); }
    catch (error) {
      if (error.code === 'EEXIST') duplicate = true;
      else if (['EXDEV', 'EPERM', 'EACCES', 'ENOTSUP', 'EOPNOTSUPP'].includes(error.code)) {
        // Some Windows filesystems and sandbox policies prohibit hard links. COPYFILE_EXCL keeps
        // concurrent proposals from replacing one another. Readers validate complete JSON and hash.
        try { await fs.copyFile(temporary, target, constants.COPYFILE_EXCL); }
        catch (copyError) { if (copyError.code !== 'EEXIST') throw copyError; duplicate = true; }
      } else throw error;
    }
  } finally { await fs.unlink(temporary).catch(() => {}); }
  return {id, status: 'pending', duplicate};
}

// A new foreground turn supersedes the old background review. A token keeps an old
// review's cleanup from clearing a newer review.
export function createReviewGate() {
  let current = null;
  return {
    start() { current?.abort(); const controller = new AbortController(); current = controller; return controller; },
    cancel() { current?.abort(); current = null; },
    finish(controller) { if (current === controller) current = null; },
  };
}

// Only names generated by this module are addressable. Callers must expose these operations
// through a user-authorized interface, never through a model-facing publishing tool.
export async function listCandidates(directory) {
  let files;
  try { files = await fs.readdir(directory); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const result = [];
  for (const name of files.filter(name => /^[a-f0-9]{64}\.json$/.test(name)).sort()) {
    try {
      const file = path.join(directory, name);
      const info = await fs.lstat(file);
      if (!info.isFile() || info.size > 16000) continue;
      const item = JSON.parse(await fs.readFile(file, 'utf8'));
      if (item.id === name.slice(0, -5) && item.status === 'pending' && typeof item.text === 'string' && item.text.length <= 7000 && createHash('sha256').update(item.text).digest('hex') === item.id) result.push(item);
    } catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
  }
  return result;
}

export async function deleteCandidate(directory, id) {
  if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw Error('Invalid candidate ID');
  try { await fs.unlink(path.join(directory, `${id}.json`)); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

// This screen never activates a skill. It is a conservative preliminary check, not a
// substitute for independent review, approval, execution tests, or normal tool permissions.
export function screenCandidateText(text) {
  const issues = [];
  if (typeof text !== 'string' || text.length > 7000) return {status:'rejected', issues:['Invalid candidate size']};
  const parsed = parseSkillFile(text);
  if (!/^---\r?\n/.test(text) || !parsed.name || !parsed.description || !parsed.steps || skillSpecIssues(text).length) issues.push('Invalid skill format');
  if (redact(text) !== text) issues.push('Potential sensitive information');
  if (skillFindings(text).length) issues.push('Existing skill safety checks failed');
  if (/(?:^|[\s"'`(])(?:\.\.\/|\.\.\\|[a-z]:[\\/]|\/(?:users|home|etc|var|windows)\/)/im.test(text)) issues.push('Path requires review');
  if (/\b(?:https?:\/\/|curl\b|wget\b|invoke-webrequest\b|invoke-restmethod\b)/i.test(text)) issues.push('Network access requires review');
  if (/```|\b(?:powershell|cmd\.exe|bash|sh\s+-c|sudo|rm\s+-|del\s+\/|format\s+[a-z]:|reg\s+(?:add|delete))\b/i.test(text)) issues.push('Command requires review');
  return {status: issues.length ? 'rejected' : 'screened', issues, limitations:['Independent review, user approval and execution verification are still required']};
}

export async function screenCandidate(candidateDirectory, reportDirectory, id) {
  if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw Error('Invalid candidate ID');
  const candidate = (await listCandidates(candidateDirectory)).find(item => item.id === id);
  if (!candidate) throw Error('Candidate is missing or has changed');
  const result = screenCandidateText(candidate.text);
  const report = {version:1, candidateId:id, checkedAt:new Date().toISOString(), ...result};
  await writeJson(path.join(reportDirectory, `${id}.json`), report, {strict:true});
  return report;
}

export async function readCandidateScreen(reportDirectory, id) {
  if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw Error('Invalid candidate ID');
  try {
    const file = path.join(reportDirectory, `${id}.json`);
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > 4096) return null;
    const result = JSON.parse(await fs.readFile(file, 'utf8'));
    if (result.candidateId !== id || !['screened', 'rejected'].includes(result.status)) return null;
    return {status:result.status, issues:Array.isArray(result.issues) ? result.issues.filter(s => typeof s === 'string' && s.length <= 100).slice(0, 12) : []};
  } catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return null; throw error; }
}
