// Experimental orchestration around the existing background agent runtime.
// Worker text and board messages are data; only the coordinator may change the graph.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { writeJson } from './store.mjs';
import { safeText } from './execution-trace.mjs';
import { MESSAGE_CHARS } from './swarm-board.mjs';

export const SWARM_SCHEMA = 1;

// Common multi-output workflow. The subject, selection criteria and constraints come from the request.
export function comparisonPlan(request) {
  if (!/\b(compare|comparison)\b/i.test(request) || !/\b(xlsx|excel|spreadsheet)\b/i.test(request) ||
      !/\b(pptx|powerpoint|slides)\b/i.test(request)) return null;
  const task = (id, role, description, dependencies = [], type = 'researcher') =>
    ({id, title: role, role, description, dependencies, type, acceptance: description});
  return [
    task('specs','Capability research','Analyze provided source data if available, otherwise fetch a primary source. Select suitable examples yourself if unspecified. Post a finding with names, capabilities and URLs to analyst. Finish immediately with the evidence.'),
    task('costs','Pricing research','Analyze supplied prices if available, otherwise fetch the official pricing table. Choose examples yourself if unspecified. Post a finding to analyst with comparable rates, units, item names and source URLs. Finish with evidence.'),
    task('analyst','Comparison analyst','Reconcile the supplied evidence into a compact table matching the request. Keep sources, prices, units and limitations. Finish with this table in report.', ['specs','costs']),
    {officeOnly:true,...task('sheet','Spreadsheet author','Call create_office_file with Comparison.xlsx and rows using the analyst table, headers, units and source URLs. Finish with the returned file.', ['analyst'],'maker')},
    {officeOnly:true,...task('deck','Presentation author','Call create_office_file with Comparison.pptx and slides using the analyst table. Include capabilities, pricing, tradeoffs and sources. Finish with the returned file.', ['analyst'],'maker')},
    {...task('review','Independent reviewer','Check both artifacts against the requirements and source evidence. Verify every file, inspect content and cross-check pricing. Finish with structured verification.', ['specs','costs','analyst','sheet','deck']),reviewer:true},
  ];
}
export const SWARM_STATES = ['created', 'planning', 'ready', 'running', 'waiting', 'needs_approval', 'recovering', 'verifying', 'paused', 'completed', 'partially_completed', 'failed', 'cancelled', 'interrupted'];
export const TASK_STATES = ['pending', 'ready', 'running', 'waiting', 'blocked', 'recovering', 'verifying', 'completed', 'failed', 'skipped', 'cancelled'];
const TERMINAL = new Set(['completed', 'failed', 'skipped', 'cancelled']);
const FINAL = new Set(['completed', 'partially_completed', 'failed', 'cancelled']);
const TRANSITIONS = {
  created: ['planning', 'ready', 'cancelled'], planning: ['ready', 'failed', 'cancelled'],
  ready: ['running', 'paused', 'cancelled'], running: ['waiting', 'needs_approval', 'recovering', 'verifying', 'paused', 'completed', 'partially_completed', 'failed', 'cancelled', 'interrupted'],
  waiting: ['running', 'needs_approval', 'paused', 'partially_completed', 'failed', 'cancelled', 'interrupted'],
  needs_approval: ['running', 'paused', 'partially_completed', 'failed', 'cancelled', 'interrupted'],
  recovering: ['running', 'paused', 'partially_completed', 'failed', 'cancelled', 'interrupted'],
  verifying: ['running', 'paused', 'completed', 'partially_completed', 'failed', 'cancelled', 'interrupted'],
  paused: ['running', 'partially_completed', 'failed', 'cancelled', 'interrupted'], interrupted: ['ready', 'cancelled'],
  completed: [], partially_completed: [], failed: [], cancelled: [],
};

const clean = (s, max = 2000) => String(s ?? '').slice(0, max);
const id = (s) => typeof s === 'string' && /^[\w-]{1,80}$/.test(s);
const lockOwner = (s) => typeof s === 'string' && /^[\w-]{1,200}$/.test(s);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
export function validateGraph(tasks, { maxTasks = 24 } = {}) {
  if (!Array.isArray(tasks) || !tasks.length || tasks.length > maxTasks) throw new Error('Invalid task count.');
  const byId = new Map();
  for (const task of tasks) {
    if (!id(task.id) || byId.has(task.id) || !clean(task.title).trim() || !clean(task.description).trim()) throw new Error('Invalid or duplicate task.');
    if (!Array.isArray(task.dependencies) || !task.dependencies.every(id)) throw new Error(`Invalid dependencies for ${task.id}.`);
    byId.set(task.id, task);
  }
  const seen = new Set(), active = new Set();
  function visit(key) {
    if (active.has(key)) throw new Error('Circular task dependency.');
    if (seen.has(key)) return;
    const task = byId.get(key);
    if (!task) throw new Error(`Unknown dependency ${key}.`);
    active.add(key);
    for (const dep of task.dependencies) visit(dep);
    active.delete(key); seen.add(key);
  }
  for (const key of byId.keys()) visit(key);
  return true;
}

// A fair, abortable lock manager. Callers acquire resources in canonical sorted order,
// preventing cycles. Paths are resolved through the nearest existing ancestor so aliases
// through symlinks map to the same resource even before a new file is created.
export async function canonicalResource(resource) {
  if (!resource || typeof resource !== 'object') throw new Error('Invalid resource.');
  const mode = resource.mode === 'read' ? 'read' : 'write';
  if (resource.kind === 'file' || resource.kind === 'directory') {
    if (typeof resource.path !== 'string' || !resource.path.trim()) throw new Error('File resource needs a path.');
    let target = path.resolve(clean(resource.path, 2000));
    const suffix = [];
    for (;;) {
      try { target = await fs.realpath(target); break; }
      catch (e) { if (e.code !== 'ENOENT') throw e; const parent = path.dirname(target); if (parent === target) throw e; suffix.unshift(path.basename(target)); target = parent; }
    }
    const file = path.join(target, ...suffix);
    return { key: `file:${process.platform === 'win32' ? file.toLowerCase() : file}`, mode };
  }
  if (!['desktop', 'foreground', 'browser', 'terminal', 'install', 'settings', 'account'].includes(resource.kind) || typeof (resource.name ?? 'global') !== 'string' || resource.name?.length > 256) throw new Error('Invalid resource.');
  return { key: `${resource.kind}:${resource.name?.trim().toLowerCase() || 'global'}`, mode: ['desktop', 'foreground', 'install', 'settings', 'account'].includes(resource.kind) ? 'write' : mode };
}

export function createResourceLocks() {
  const locks = new Map();
  const state = (key) => { if (!locks.has(key)) locks.set(key, { owners: new Map(), queue: [] }); return locks.get(key); };
  const pump = (key) => {
    const s = state(key);
    while (s.queue.length) {
      const head = s.queue[0];
      if (s.owners.size && (head.mode === 'write' || [...s.owners.values()].some((x) => x.mode === 'write'))) break;
      s.queue.shift(); s.owners.set(head.owner, { mode: head.mode, count: 1 }); head.resolve();
      if (head.mode === 'write') break;
    }
    if (!s.queue.length && !s.owners.size) locks.delete(key);
  };
  async function acquireOne(key, mode, owner, { signal, timeoutMs = 30_000 } = {}) {
    if (signal?.aborted) throw new Error('Lock request cancelled.');
    const s = state(key);
    const held = s.owners.get(owner);
    if (held) {
      if (held.mode === 'read' && mode === 'write') throw new Error('Cannot upgrade a held read lock.');
      held.count++;
      return () => { if (--held.count === 0) { s.owners.delete(owner); pump(key); } };
    }
    let item, timer;
    const wait = new Promise((resolve, reject) => {
      item = { owner, mode, resolve, reject };
      s.queue.push(item);
      pump(key);
    });
    const stop = () => {
      const at = s.queue.indexOf(item);
      if (at >= 0) { s.queue.splice(at, 1); item.reject(new Error('Lock request cancelled or timed out.')); pump(key); }
    };
    signal?.addEventListener('abort', stop, { once: true });
    if (timeoutMs > 0) timer = setTimeout(stop, timeoutMs);
    try { await wait; return () => { const entry = s.owners.get(owner); if (entry && --entry.count === 0) { s.owners.delete(owner); pump(key); } }; }
    finally { clearTimeout(timer); signal?.removeEventListener('abort', stop); }
  }
  return {
    async acquire(resources, owner, options = {}) {
      if (!lockOwner(owner)) throw new Error('Invalid lock owner.');
      const normalized = await Promise.all(resources.map(canonicalResource));
      const merged = new Map();
      for (const r of normalized) merged.set(r.key, merged.get(r.key) === 'write' ? 'write' : r.mode);
      const releases = [];
      try {
        for (const [key, mode] of [...merged].sort(([a], [b]) => a.localeCompare(b))) releases.push(await acquireOne(key, mode, owner, options));
        return () => { for (const release of releases.reverse()) release(); };
      } catch (error) { for (const release of releases.reverse()) release(); throw error; }
    },
    snapshot: () => [...locks].map(([key, s]) => ({ key, owners: [...s.owners.keys()], waiting: s.queue.map((q) => q.owner) })),
  };
}

const FILE_READ = new Set(['read_file', 'list_files', 'search_files', 'verify_artifact']);
const NO_LOCK = new Set(['web_search', 'web_fetch', 'expand_swarm', 'swarm_wait', 'answer_agent', 'stop_agent', 'plan', 'finish', 'start_swarm', 'swarm_status', 'control_swarm', 'review_swarm_interruption', 'swarm_post', 'swarm_read', 'swarm_artifacts', 'swarm_acknowledge']);
const SCREEN_READ = new Set(['take_screenshot', 'read_window', 'list_windows']);
const BROWSER_READ = new Set(['browser_snapshot', 'browser_get', 'browser_back', 'browser_forward', 'browser_reload', 'browser_wait', 'browser_scroll', 'browser_console', 'browser_errors', 'browser_network', 'browser_screenshot', 'browser_accessibility_audit']);
const toolPath = (raw, workdir) => path.resolve(workdir ?? process.cwd(), String(raw ?? '.').replace(/^~(?=$|[\\/])/, os.homedir()));
export function resourcesForTool(name, args = {}, { workdir, browserSession = 'main' } = {}) {
  if (NO_LOCK.has(name)) return [];
  if (FILE_READ.has(name)) return [{ kind: 'file', path: toolPath(args.path ?? args.dir, workdir), mode: 'read' }];
  if (SCREEN_READ.has(name)) return [{ kind: 'desktop', name: 'physical', mode: 'read' }];
  if (BROWSER_READ.has(name)) return [{ kind: 'browser', name: browserSession, mode: 'read' }];
  const global = { kind: 'desktop', name: 'side-effects', mode: 'write' };
  if (name === 'write_file') return [global, { kind: 'file', path: toolPath(args.path, workdir), mode: 'write' }];
  if (name === 'act_in_app' || name === 'open') return [global, { kind: 'desktop', name: 'physical', mode: 'write' }];
  if (name.startsWith('browser_')) return [global, { kind: 'browser', name: browserSession, mode: 'write' }];
  if (/dependency|install_skill|install/.test(name)) return [global, { kind: 'install', name: 'global' }];
  return [global];
}

export function classifyFailure(error) {
  const message = clean(error?.message ?? error, 500).toLowerCase();
  if (/permission|said no|denied|rejected/.test(message)) return { category: 'permission_rejection', retry: false };
  if (/429|rate.limit|quota/.test(message)) return { category: 'rate_limit', retry: true };
  if (/invalid.*(model|response|json)|malformed.*(model|response)/.test(message)) return { category: 'invalid_model_response', retry: false };
  if (/invalid.*(tool|argument|parameter)/.test(message)) return { category: 'invalid_tool_argument', retry: false };
  if (/timeout|timed out|stuck|froze/.test(message)) return { category: 'timeout', retry: true };
  if (/network|econn|enotfound|fetch failed/.test(message)) return { category: 'network', retry: true };
  if (/model|provider|api/.test(message)) return { category: 'model_api', retry: true };
  if (/browser/.test(message)) return { category: 'browser', retry: false };
  if (/dependency|install/.test(message)) return { category: 'dependency', retry: false };
  if (/lock|resource/.test(message)) return { category: 'resource_conflict', retry: true };
  if (/crash|terminated|process exited/.test(message)) return { category: 'unexpected_termination', retry: false };
  if (/tool|command/.test(message)) return { category: 'tool_execution', retry: false };
  return { category: 'worker_failure', retry: false };
}

const validTask = (t) => ({
  id: t.id, title: clean(t.title, 100), description: clean(t.description, 8000), dependencies: t.dependencies ?? [],
  type: ['maker', 'researcher', 'organizer', 'operator'].includes(t.type) ? t.type : 'researcher',
  role: clean(t.role || 'Worker', 80), model: clean(t.model, 80), priority: Number.isInteger(t.priority) ? t.priority : 0,
  reviewer: t.reviewer === true, officeOnly: t.officeOnly === true && t.type === 'maker',
  acceptance: clean(t.acceptance, 2000), resources: Array.isArray(t.resources) ? t.resources.slice(0, 12) : [],
  status: 'pending', attempt: 0, workerId: null, result: null, verification: null, error: null,
});

export function createSwarmCoordinator({ directory, deliver, runTask, stopTask = () => {}, emit = () => {}, locks = createResourceLocks(), now = () => Date.now(), limits = {} }) {
  const cap = { concurrent: Math.min(3, limits.concurrent ?? 3), tasks: limits.tasks ?? 24, workers: limits.workers ?? 10, messages: limits.messages ?? 120, retries: limits.retries ?? 1, durationMs: limits.durationMs ?? 30 * 60_000, modelRequests: limits.modelRequests ?? 80, toolCalls: limits.toolCalls ?? 200, tokens: limits.tokens ?? 200_000, requireReviewer: limits.requireReviewer === true };
  const swarms = new Map(), controllers = new Map(), active = new Map(), writes = new Map();
  const sleepers = new Map(), deadlines = new Map();
  function monitor(s) {
    clearTimeout(deadlines.get(s.id));
    if (FINAL.has(s.state)) return deadlines.delete(s.id);
    const timer = setTimeout(() => {
      if (FINAL.has(s.state)) return;
      for (const t of s.tasks) if (!TERMINAL.has(t.status)) {
        t.error = active.get(s.id).has(t.id) ? 'Deadline reached. Check any external effects.' : 'Time budget exhausted.';
        t.status = 'skipped';
        controllers.get(s.id + ':' + t.id)?.abort();
      }
      transition(s, s.tasks.some(t => t.status === 'completed') ? 'partially_completed' : 'failed');
      void publish(s, 'deadline_exhausted');
    }, Math.max(1, cap.durationMs - (now() - s.created)));
    timer.unref?.();
    deadlines.set(s.id, timer);
  }
  async function waitMessage(sid, tid, from, timeoutMs = 30000) {
    const s = swarms.get(sid), key = sid + ':' + tid;
    const task = s?.tasks.find(t => t.id === tid);
    const peer = s?.tasks.find(t => t.id === from);
    const signal = controllers.get(key)?.signal;
    if (!signal || signal.aborted || task.status !== 'running' || !peer || from === tid) throw Error('Invalid message wait.');
    const existing = read(sid, tid).find(m => m.taskId === from && m.recipientId === tid && !m.acknowledged);
    if (existing) return existing;
    if (!active.get(sid).has(from)) throw Error('Peer is inactive. Report the missing dependency.');
    for (let next = from; next; next = sleepers.get(sid + ':' + next)?.from) {
      if (next === tid) throw Error('Circular worker wait prevented.');
    }
    task.status = 'waiting';
    task.waitingFor = from;
    const reply = new Promise((resolve, reject) => {
      const abort = () => finish(null);
      const timer = setTimeout(abort, Math.min(60000, Math.max(1, timeoutMs)));
      function finish(message) {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        sleepers.delete(key);
        delete task.waitingFor;
        if (task.status === 'waiting') task.status = 'running';
        if (message) resolve(message);
        else reject(Error('Peer unavailable, wait cancelled or timed out.'));
      }
      sleepers.set(key, { from, finish });
      signal.addEventListener('abort', abort, { once: true });
    });
    void publish(s, 'sleep', { taskId: tid });
    try { return await reply; }
    finally { await publish(s, 'wake', { taskId: tid }); }
  }
  async function expand(sid, additions) {
    const s = swarms.get(sid);
    if (!s || !['running','paused','waiting'].includes(s.state) || !additions.length) throw Error('No active plan to extend.');
    const graph = [...s.tasks, ...additions];
    validateGraph(graph, { maxTasks: cap.tasks });
    if (cap.requireReviewer && additions.some(t => !t.reviewer && !additions.some(v => v.reviewer && v.dependencies.includes(t.id)))) throw Error('New work requires review.');
    s.tasks.push(...additions.map(validTask));
    await publish(s, 'expanded');
    await schedule(sid);
    return s.tasks.length;
  }
  const snapshot = (s) => JSON.parse(JSON.stringify(s));
  const persist = (s) => {
    const previous = writes.get(s.id) ?? Promise.resolve();
    const value = snapshot(s);
    const next = previous.then(() => writeJson(path.join(directory, `${s.id}.json`), value, { strict: true }));
    writes.set(s.id, next.catch(() => {}));
    return next;
  };
  const publish = (s, event, detail = {}) => {
    s.updated = now();
    const tasks = s.tasks.map(t => ({
      id: t.id, title: safeText(t.title, 100), role: safeText(t.role, 80), workerId: t.workerId,
      status: t.status, attempt: t.attempt, dependencies: t.dependencies, waitingFor: t.waitingFor,
      elapsed: t.started ? Math.round(((t.ended ?? now()) - t.started)/1000) : 0,
      model: t.engine, tool: t.tool, verification: t.verification?.status, reason: safeText(t.error ?? '', 160),
    }));
    emit({ swarmId:s.id, event, state:s.state, tasks, budget:{...s.budget}, delivery:s.delivery?.status,
      messages:s.messages.slice(-6).map(m=>[m.taskId,m.recipientId,m.type].join(' → ')),
      artifacts:s.artifacts.map(a=>safeText(a.name,80)), ...detail });
    return persist(s);
  };
  function progress(agent, tool) {
    const s = swarms.get(agent.swarmId);
    const t = s?.tasks.find(t=>t.id === agent.taskId);
    if (!t || TERMINAL.has(t.status)) return;
    t.workerId = agent.id;
    t.engine = safeText(agent.model.provider + '/' + agent.model.model,100);
    t.tool = safeText(tool || '',60);
    t.permissionPending = agent.state === 'waiting';
    if (t.permissionPending && s.state === 'running') transition(s, 'needs_approval');
    if (s.state === 'needs_approval' && !s.tasks.some(t=>t.permissionPending)) transition(s, 'running');
    return publish(s, t.permissionPending ? 'approval_required' : 'worker_progress', {taskId:t.id,workerId:t.workerId});
  }
  const transition = (s, next) => { if (s.state !== next) { if (!TRANSITIONS[s.state]?.includes(next)) throw new Error(`Invalid Swarm transition ${s.state} → ${next}.`); s.state = next; if (FINAL.has(next)) monitor(s); } };
  async function load() {
    await fs.mkdir(directory, { recursive: true });
    for (const name of await fs.readdir(directory)) {
      if (!name.endsWith('.json')) continue;
      try {
        const data = JSON.parse(await fs.readFile(path.join(directory, name), 'utf8'));
        if (name !== data.id + '.json' || data.schema !== SWARM_SCHEMA || !id(data.id) || !SWARM_STATES.includes(data.state) || !Array.isArray(data.tasks) || !Array.isArray(data.messages) || !Array.isArray(data.artifacts) || data.messages.length > cap.messages || data.artifacts.length > cap.tasks * 20) throw new Error('Invalid checkpoint');
        validateGraph(data.tasks, { maxTasks: cap.tasks });
        for (const t of data.tasks) {
          if (!TASK_STATES.includes(t.status)) throw new Error('Invalid task state');
          if (['running', 'waiting', 'recovering', 'verifying'].includes(t.status)) { t.status = 'blocked'; t.error = 'Interrupted; verify the previous action before resuming.'; }
        }
        for (const t of data.tasks) { t.permissionPending = false; delete t.waitingFor; }
        if (!FINAL.has(data.state)) data.state = 'interrupted';
        data.budget ??= { workers: 0, modelRequests: 0, toolCalls: 0, tokens: 0 };
        swarms.set(data.id, data); active.set(data.id, new Set());
        await publish(data, 'restored');
      } catch (error) { emit({ event: 'checkpoint_error', file: name, error: clean(error.message, 200) }); }
    }
  }
  function taskReady(s, task) { return task.status === 'pending' && task.dependencies.every((dep) => s.tasks.find((x) => x.id === dep)?.status === 'completed'); }
  async function settle(s) {
    if (FINAL.has(s.state) || s.state === 'paused' || s.state === 'interrupted') return;
    if (active.get(s.id)?.size || s.state === 'verifying') return;
    if (s.state === 'needs_approval' || s.state === 'recovering') transition(s,'running');
    for (let pass = 0; pass < s.tasks.length; pass++) {
      const before = s.tasks.filter(t => t.status === 'pending').length;
      for (const t of s.tasks) if (t.status === 'pending' && t.dependencies.some((dep) => ['failed', 'skipped', 'cancelled', 'blocked'].includes(s.tasks.find((x) => x.id === dep)?.status))) { t.status = 'skipped'; t.error = 'Required predecessor did not complete.'; }
      if (before === s.tasks.filter(t => t.status === 'pending').length) break;
    }
    if (s.tasks.every((t) => t.status === 'completed')) {
      const verified = (t) => ['passed', 'passed_with_warnings'].includes(t.verification?.status);
      const good = cap.requireReviewer ? s.tasks.some((t) => t.reviewer && verified(t)) && s.tasks.every((t) => !t.reviewer && !(t.result?.files?.length) && t.type !== 'operator' || verified(t)) : s.tasks.every(verified);
      if (good && deliver && s.destination && !s.delivery) {
        transition(s, 'verifying');
        s.delivery = { status: 'pending' };
        await publish(s, 'delivery_started');
        try {
          const files = await deliver(snapshot(s), () => s.state === 'verifying');
          s.delivery = { status: 'delivered', files };
        } catch (error) {
          s.delivery = { status: 'uncertain', error: safeText(error.message) };
        }
        if (s.state !== 'verifying') { await publish(s, 'delivery_interrupted'); return; }
      }
      transition(s, good && (!s.destination || s.delivery?.status === 'delivered') ? 'completed' : 'partially_completed');
    }
    else if (s.tasks.every((t) => TERMINAL.has(t.status))) transition(s, s.tasks.some((t) => t.status === 'completed') ? 'partially_completed' : 'failed');
    else if (!s.tasks.some((t) => taskReady(s, t))) transition(s, 'waiting');
    await publish(s, 'settled');
  }
  async function launch(s, task) {
    task.status = 'running'; task.attempt++; task.started = now(); task.error = null;
    const ctl = new AbortController(); controllers.set(`${s.id}:${task.id}`, ctl);
    active.get(s.id).add(task.id);
    let release;
    try {
      await publish(s, 'task_started', { taskId: task.id });
      if (ctl.signal.aborted) throw Error('Task cancelled.');
      // Unknown command and desktop effects are conservatively serialized. Pure research
      // can run concurrently; tool-level safety remains authoritative in agentrun.
      const resources = task.type === 'researcher' || task.officeOnly ? task.resources : [{ kind: 'desktop', name: 'side-effects' }, ...task.resources];
      release = await locks.acquire(resources, `${s.id}-${task.id}`, { signal: ctl.signal, timeoutMs: 60_000 });
      const result = await runTask({ swarm: snapshot(s), task: snapshot(task), signal: ctl.signal });
      if (ctl.signal.aborted) throw new Error('Task cancelled.');
      task.workerId = result?.workerId ?? null;
      task.result = result?.result ?? null;
      task.verification = result?.verification ?? { status: 'unverified', findings: ['No independent check was supplied.'] };
      for (const correction of result?.correctedTaskResults ?? []) {
        const original = task.dependencies.includes(correction.taskId) && s.tasks.find((t) => t.id === correction.taskId);
        if (!original || original.status !== 'completed') continue;
        original.result = correction.result; original.workerId = correction.workerId;
        for (const file of correction.result?.files ?? []) {
          const version = 1 + Math.max(0, ...s.artifacts.filter((a) => a.taskId === original.id && a.name === file.name).map((a) => a.version));
          s.artifacts.push({ id: randomUUID(), swarmId: s.id, workerId: correction.workerId, taskId: original.id, digest: file.digest, name: clean(file.name, 200), path: clean(file.path, 2000), type: path.extname(file.name).slice(1).toLowerCase() || 'file', created: now(), version, validation: 'unverified', authorizedConsumers: s.tasks.filter((t) => t.dependencies.includes(original.id)).map((t) => t.id) });
        }
      }
      if (result?.ok === false) throw new Error(result.error || 'Worker failed.');
      if (task.reviewer && ['passed', 'passed_with_warnings'].includes(task.verification.status)) for (const reviewedId of result?.reviewedTaskIds ?? []) {
        if (!task.dependencies.includes(reviewedId)) continue;
        const reviewed = s.tasks.find((t) => t.id === reviewedId);
        for (const artifact of artifactsFor(s.id, task.id)) if (artifact.taskId === reviewedId) s.artifacts.find(a => a.id === artifact.id).validation = task.verification.status;
        if (reviewed?.status === 'completed') reviewed.verification = { status: task.verification.status, findings: [`Reviewed by ${task.id}.`, ...(task.verification.findings ?? []).slice(0, 5)] };
      }
      for (const file of task.result?.files ?? []) {
        if (!file?.path || !file?.name) continue;
        const version = 1 + Math.max(0, ...s.artifacts.filter((a) => a.taskId === task.id && a.name === file.name).map((a) => a.version));
        s.artifacts.push({ id: randomUUID(), swarmId: s.id, workerId: task.workerId, taskId: task.id, digest: file.digest, name: clean(file.name, 200), path: clean(file.path, 2000), type: path.extname(file.name).slice(1).toLowerCase() || 'file', created: now(), version, validation: task.verification.status, authorizedConsumers: s.tasks.filter((t) => t.dependencies.includes(task.id)).map((t) => t.id) });
      }
      task.permissionPending = false; task.tool = null;
      task.status = 'completed'; task.ended = now();
      await publish(s, 'task_completed', { taskId: task.id });
    } catch (error) {
      if (ctl.signal.aborted || s.state === 'cancelled') { if (!TERMINAL.has(task.status)) task.status = 'cancelled'; }
      else {
        const failure = classifyFailure(error);
        task.error = clean(error.message ?? error, 300); task.failureCategory = failure.category;
        // Side effects may already have happened. They require outcome review, never an automatic retry.
        if (task.type === 'researcher' && !task.reviewer && failure.retry && task.attempt <= cap.retries && now() - s.created < cap.durationMs) {
          task.status = 'recovering'; if (s.state === 'running') transition(s, 'recovering');
          await publish(s, 'task_retry', { taskId: task.id, retryAttempt: task.attempt });
          await new Promise((resolve) => { const timer = setTimeout(resolve, Math.min(30_000, 1000 * 2 ** (task.attempt - 1)) + Math.floor(Math.random() * 250)); ctl.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true }); });
          if (!ctl.signal.aborted) task.status = 'pending';
        } else { task.status = 'failed'; await publish(s, 'task_failed', { taskId: task.id }); }
      }
    } finally {
      release?.(); controllers.delete(`${s.id}:${task.id}`); active.get(s.id).delete(task.id);
      for (const [k, wait] of sleepers) if (k.startsWith(s.id + ':') && wait.from === task.id) wait.finish(null);
      if (!FINAL.has(s.state) && s.state !== 'paused' && s.state !== 'interrupted') queueMicrotask(() => schedule(s.id).catch((error) => emit({ swarmId: s.id, event: 'scheduler_error', error: clean(error.message, 200) })));
    }
  }
  async function schedule(swarmId) {
    const s = swarms.get(swarmId); if (!s || FINAL.has(s.state) || s.state === 'paused' || s.state === 'interrupted') return;
    if (!deadlines.has(s.id)) monitor(s);
    if (['ready', 'waiting', 'recovering'].includes(s.state)) transition(s, 'running');
    const running = active.get(s.id);
    for (const task of [...s.tasks].sort((a, b) => b.priority - a.priority)) {
      if (running.size >= cap.concurrent) break;
      if (taskReady(s, task)) void launch(s, task);
    }
    await settle(s);
  }
  async function create({ request, tasks, destination = null }) {
    validateGraph(tasks, { maxTasks: cap.tasks });
    if (cap.requireReviewer) {
      const reviewers = tasks.filter((t) => t.reviewer === true);
      if (!reviewers.some((t) => t.dependencies.length)) throw new Error('A Swarm plan needs an independent reviewer task that depends on completed work.');
      for (const task of tasks) {
        if (task.reviewer || (task.type === 'researcher' && !task.acceptance)) continue;
        if (!reviewers.some((reviewer) => reviewer.dependencies.includes(task.id))) throw new Error(`Task ${task.id} needs a direct independent reviewer dependency.`);
      }
    }
    const s = { destination, schema: SWARM_SCHEMA, id: randomUUID(), request: clean(request, 8000), state: 'created', created: now(), updated: now(), tasks: tasks.map(validTask), messages: [], artifacts: [], budget: { workers: 0, modelRequests: 0, toolCalls: 0, tokens: 0 } };
    swarms.set(s.id, s); active.set(s.id, new Set());
    await publish(s, 'created'); transition(s, 'planning'); await publish(s, 'planning'); transition(s, 'ready'); await publish(s, 'ready'); await schedule(s.id);
    return snapshot(s);
  }
  function reserveWorker(swarmId) {
    const s = swarms.get(swarmId);
    if (!s || FINAL.has(s.state) || s.budget.workers >= cap.workers) throw new Error('Swarm worker budget exhausted.');
    s.budget.workers++;
    void publish(s, 'worker_reserved');
  }
  async function recordUsage(swarmId, { kind, tokens = 0 } = {}) {
    const s = swarms.get(swarmId);
    if (!s || FINAL.has(s.state)) return;
    if (kind === 'model') { s.budget.modelRequests++; s.budget.tokens += Math.max(0, Math.trunc(tokens) || 0); }
    if (kind === 'tool') s.budget.toolCalls++;
    if (s.budget.modelRequests > cap.modelRequests || s.budget.toolCalls > cap.toolCalls || s.budget.tokens > cap.tokens) {
      transition(s, s.tasks.some((t) => t.status === 'completed') ? 'partially_completed' : 'failed');
      for (const [key, ctl] of controllers) if (key.startsWith(`${swarmId}:`)) { ctl.abort(); stopTask(key); }
      for (const task of s.tasks) if (!TERMINAL.has(task.status)) { task.status = 'skipped'; task.error = 'Swarm execution budget exhausted.'; }
      await publish(s, 'budget_exhausted');
    } else await persist(s);
  }
  async function post(swarmId, { senderId, recipientId = 'all', taskId = null, type, content, artifactIds = [] }) {
    const s = swarms.get(swarmId);
    if (!s || !id(senderId) || (recipientId !== 'all' && !id(recipientId)) || !id(type) || !Array.isArray(artifactIds)) throw new Error('Invalid Swarm message.');
    if (taskId && !s.tasks.some((t) => t.id === taskId)) throw new Error('Unknown sending task.');
    if (recipientId !== 'all' && recipientId !== 'coordinator' && !s.tasks.some((t) => t.id === recipientId)) throw new Error(`Unknown recipient task. Valid IDs: ${['all', 'coordinator', ...s.tasks.map((t) => t.id)].join(', ')}.`);
    if (artifactIds.length && (!taskId || artifactIds.some(ref => !artifactsFor(swarmId,taskId).some(a =>
      a.id === ref && (recipientId === 'coordinator' || a.authorizedConsumers.includes(recipientId)))))) throw Error('Artifact is not authorized for this recipient.');
    if (s.messages.length >= cap.messages) throw new Error('Swarm message budget exhausted.');
    if (s.messages.some((m) => m.senderId === senderId && m.recipientId === recipientId && m.type === type && m.content === safeText(content, MESSAGE_CHARS))) throw new Error('Duplicate message.');
    const msg = { id: randomUUID(), swarmId, senderId, recipientId, taskId, type, at: now(), content: safeText(content, MESSAGE_CHARS), artifactIds: artifactIds.slice(0, 12), acknowledged: false };
    s.messages.push(msg); const waiter = sleepers.get(swarmId + ':' + recipientId);
    if (waiter && waiter.from === taskId) waiter.finish(msg);
    await publish(s, 'message', { messageId: msg.id }); return msg;
  }
  function read(swarmId, taskId) {
    const s = swarms.get(swarmId);
    if (!s || !s.tasks.some((t) => t.id === taskId)) throw new Error('Unknown Swarm task.');
    return s.messages.filter((m) => m.recipientId === 'all' || m.recipientId === taskId || m.taskId === taskId).slice(-40).map((m) => ({ ...m }));
  }
  function artifactsFor(swarmId, taskId) {
    const s = swarms.get(swarmId);
    if (!s || !s.tasks.some((t) => t.id === taskId)) throw new Error('Unknown Swarm task.');
    return s.artifacts.filter((a) => a.taskId === taskId || a.authorizedConsumers.includes(taskId)).filter(a => !s.artifacts.some(b => b.taskId === a.taskId && b.name === a.name && b.version > a.version)).map((a) => ({ ...a }));
  }
  async function acknowledge(swarmId, taskId, messageId) {
    const s = swarms.get(swarmId);
    const m = read(swarmId, taskId).find((x) => x.id === messageId);
    if (!m || (m.recipientId !== taskId && m.recipientId !== 'all')) throw new Error('Message is not visible to this task.');
    const entry = s.messages.find((x) => x.id === messageId);
    entry.acknowledged = true; await publish(s, 'message_acknowledged', { messageId }); return true;
  }
  async function cancel(swarmId) {
    const s = swarms.get(swarmId); if (!s || FINAL.has(s.state)) return false;
    transition(s, 'cancelled');
    for (const [key, ctl] of controllers) if (key.startsWith(`${swarmId}:`)) { ctl.abort(); stopTask(key); }
    for (const t of s.tasks) if (!TERMINAL.has(t.status)) t.status = 'cancelled';
    await publish(s, 'cancelled'); return true;
  }
  async function cancelTask(swarmId, taskId) {
    const s = swarms.get(swarmId), task = s?.tasks.find((t) => t.id === taskId);
    if (!s || FINAL.has(s.state) || !task || TERMINAL.has(task.status)) return false;
    const key = `${swarmId}:${taskId}`;
    controllers.get(key)?.abort(); stopTask(key);
    task.status = 'cancelled'; task.ended = now();
    await publish(s, 'task_cancelled', { taskId });
    await schedule(swarmId); return true;
  }
  async function resolveInterrupted(swarmId, taskId, decision, evidence) {
    const s = swarms.get(swarmId), task = s?.tasks.find((t) => t.id === taskId);
    if (!s || s.state !== 'interrupted' || task?.status !== 'blocked' || !['completed', 'retry', 'failed'].includes(decision) || !clean(evidence, 300).trim()) throw new Error('Interrupted task needs a valid reviewed outcome and evidence.');
    if (decision === 'retry' && task.type !== 'researcher' && !task.reviewer) throw new Error('Side-effectful work cannot be retried automatically. Verify its outcome first.');
    task.status = decision === 'retry' ? 'pending' : decision;
    task.error = decision === 'retry' ? null : decision === 'failed' ? 'Earlier action failed after interruption.' : null;
    task.verification = decision === 'completed' ? { status: 'unverified', findings: [`Outcome reviewed: ${clean(evidence, 300)}`] } : null;
    task.reviewEvidence = clean(evidence, 300);
    await publish(s, 'interruption_reviewed', { taskId });
    return true;
  }
  async function pause(swarmId) { const s = swarms.get(swarmId); if (!s || FINAL.has(s.state)) return false; transition(s, 'paused'); await publish(s, 'paused'); return true; }
  async function resume(swarmId) { const s = swarms.get(swarmId); if (!s || !['paused', 'interrupted'].includes(s.state)) return false; if (s.tasks.some((t) => t.status === 'blocked')) throw new Error('Interrupted actions need outcome review before resume.'); transition(s, s.state === 'interrupted' ? 'ready' : 'running'); await publish(s, 'resumed'); await schedule(s.id); return true; }
  return { create, progress, expand, waitMessage, load, schedule, reserveWorker, recordUsage, resolveInterrupted, post, read, acknowledge, artifactsFor, cancel, cancelTask, pause, resume, flush: () => Promise.all([...writes.values()]), get: (swarmId) => { const s = swarms.get(swarmId); return s && snapshot(s); }, list: () => [...swarms.values()].map(snapshot), locks };
}
