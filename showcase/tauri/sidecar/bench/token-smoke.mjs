// End-to-end smoke test for the token optimization work: the real sidekick.mjs, spawned exactly as the app
// launches it (stdio JSON protocol, throwaway HOME/data), talking to a local OpenAI-compatible fake model.
// No network, no real keys, no screen. It proves the production wiring, not just the new modules:
//   1. a greeting sends only the core tools and drops the draw/agents prompt paragraphs;
//   2. "read the file ..." routes the file tools, the tool runs for real, and the oversized result reaches the
//      model compressed with a read_artifact id (the original stays on disk);
//   3. a tool the router left out still executes when the model calls it (gg-agent resolveTool), so gating
//      trims schemas without removing capability;
//   4. usage.jsonl records the route/profile/toolSig the panel reports from;
//   5. with JARVIS_TOKEN_OPT=0 the same greeting sends the full tool set and the full prompt.
// Run: node bench/token-smoke.mjs   (add --keep to keep the temp folder and request log on success)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

// Optional bundle directory lets the same checks exercise the exact sidecar shipped in the desktop app.
const SIDECAR = process.env.JARVIS_SMOKE_SIDECAR || path.dirname(fileURLToPath(new URL('../sidekick.mjs', import.meta.url)));
const KEEP = process.argv.includes('--keep');
const MODEL = 'fake-model';
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-token-smoke-'));
const OUTPUT = path.join(ROOT, 'requests.jsonl');
fs.writeFileSync(OUTPUT, '');

// ---------- a local OpenAI-compatible model: /v1/models + streaming /v1/chat/completions ----------
const requests = [];
let hiddenToolArmed = false; // set by the test: the next greeting makes the fake model call a gated-out tool
let hiddenFile = '';
let budgetFiles = [], budgetMode = false, budgetIndex = 0;
let invalidSummary = false;
let recallMode = false;
const streamBase = () => ({ id: 'chatcmpl-token-smoke', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: MODEL });
function readBody(req) {
  return new Promise((resolve) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => resolve(b)); });
}
function sse(res, payload) { res.write(`data: ${JSON.stringify(payload)}\n\n`); }
function finish(res) { res.write('data: [DONE]\n\n'); res.end(); }
function textReply(res, text) {
  sse(res, { ...streamBase(), choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] });
  sse(res, { ...streamBase(), choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
  sse(res, { ...streamBase(), choices: [], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } });
  finish(res);
}
function sendToolCall(res, name, args) {
  sse(res, { ...streamBase(), choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'call_smoke_read', type: 'function', function: { name, arguments: '' } }] }, finish_reason: null }] });
  sse(res, { ...streamBase(), choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args) } }] }, finish_reason: null }] });
  sse(res, { ...streamBase(), choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
  sse(res, { ...streamBase(), choices: [], usage: { prompt_tokens: 400, completion_tokens: 20, total_tokens: 420 } });
  finish(res);
}
const readFileCall = (res, file) => sendToolCall(res, 'read_file', { path: file });

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (req.method === 'GET' && url.pathname === '/v1/models') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: [{ id: MODEL, object: 'model', owned_by: 'smoke', context_length: 131072 }] }));
    return;
  }
  if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
    const body = JSON.parse(await readBody(req));
    const index = requests.push(body) - 1;
    fs.appendFileSync(OUTPUT, `${JSON.stringify({ index, at: Date.now(), body })}\n`);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    const textOf = (m) => (typeof m?.content === 'string' ? m.content : (Array.isArray(m?.content) ? m.content.map((p) => p?.text ?? '').join(' ') : ''));
    const lastUser = [...body.messages].reverse().find((m) => m.role === 'user');
    const userText = textOf(lastUser);
    const lastMessage = body.messages.at(-1);
    const toolResult = lastMessage?.role === 'tool';
    const isSummary = body.messages.some((m) => m.role === 'system' && textOf(m).includes('Merge the previous checkpoint with the supplied completed turns'));
    if (isSummary) textReply(res, invalidSummary ? 'not valid JSON' : JSON.stringify({ goals: [{ text: 'Keep the earlier goal', sourceIds: ['m1'] }], constraints: [], decisions: [], completed: [], blockers: [], pending: [] }));
    else if (recallMode && !toolResult) sendToolCall(res, 'search_history', { query: 'V2-USER-0' });
    else if (recallMode && toolResult) { recallMode = false; textReply(res, 'Recall test complete.'); }
    else if (budgetMode && budgetIndex < budgetFiles.length) readFileCall(res, budgetFiles[budgetIndex++]);
    else if (budgetMode) { budgetMode = false; textReply(res, 'Budget test complete.'); }
    else if (toolResult) textReply(res, 'The file ends with SMOKE-TAIL.');
    else if (hiddenToolArmed && /\bHi\b/.test(userText)) { hiddenToolArmed = false; readFileCall(res, hiddenFile); }
    else if (/Read the file (.+?) and tell/i.test(userText)) readFileCall(res, /Read the file (.+?) and tell/i.exec(userText)[1]);
    else textReply(res, 'Hello! How can I help?');
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: { message: 'not found' } }));
});
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
const BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;

// ---------- a throwaway home/data with the fake model signed in ----------
const require = createRequire(path.join(SIDECAR, 'package.json'));
const { AuthStorage } = require('@kenkaiiii/gg-core');
const VERSION = '0.0.0-smoke';

function makeHome(name) {
  const home = path.join(ROOT, name);
  const data = path.join(home, 'data');
  const settings = path.join(data, 'Jarvis', 'Data', 'settings.json');
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  fs.mkdirSync(path.join(home, '.gg'), { recursive: true });
  fs.writeFileSync(settings, JSON.stringify({
    onboarded: true, setupVersion: 2, introDone: true, seenVersion: VERSION,
    provider: 'local', model: `local/fake/${MODEL}`,
    localServers: [{ id: 'fake', label: 'Smoke model', baseUrl: BASE_URL, images: true }],
    voice: false, replies: 'text', autoListen: false, wakeWord: false,
    allowActions: true, skipAllow: true, learnSkills: false,
    tokenOpt: true, tokenProfile: 'balanced',
  }, null, 2));
  fs.writeFileSync(path.join(path.dirname(settings), 'memory.json'), JSON.stringify({ version: 1, commitments: [], facts: [{ id: 'fabcdef', text: 'SMOKE-PREFERENCE prefers blue notebooks', createdAt: Date.now() }] }));
  return { home, data };
}

async function seedAuth(home) {
  const auth = new AuthStorage(path.join(home, '.gg', 'auth.json'));
  await auth.setLocalEndpoint('fake', BASE_URL);
}

async function startSidecar(home, data, tokenOpt) {
  const env = { ...process.env, HOME: home, USERPROFILE: home, JARVIS_DATA_DIR: data, JARVIS_VERSION: VERSION, JARVIS_BG: '1', JARVIS_USAGE: '1' };
  for (const k of Object.keys(env)) if (/_API_KEY$|^JARVIS_HANDS$|^JARVIS_FAKE_AGENT$|^JARVIS_SWARM$|^JARVIS_CONTINUOUS_LEARNING$/.test(k)) delete env[k];
  env.JARVIS_TOKEN_OPT = tokenOpt ? '1' : '0';
  const child = spawn(process.execPath, [path.join(SIDECAR, 'sidekick.mjs')], { cwd: SIDECAR, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const seen = [];
  let buf = '', stderr = '';
  const waiters = [];
  const feed = (line) => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    seen.push(msg);
    for (const w of [...waiters]) if (w.test(msg)) { waiters.splice(waiters.indexOf(w), 1); clearTimeout(w.timer); w.resolve(msg); }
  };
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); feed(line); }
  });
  child.stderr.on('data', (d) => { stderr += d; });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  return {
    child, seen, stderr: () => stderr, exited,
    send: (m) => child.stdin.write(`${JSON.stringify(m)}\n`),
    next: (test, ms = 40_000, from = seen.length) => new Promise((resolve, reject) => {
      for (let i = from; i < seen.length; i++) if (test(seen[i])) return resolve(seen[i]);
      const timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms; types: ${seen.slice(from).map((m) => m.type).join(', ')}\n${stderr.slice(-2000)}`)), ms);
      waiters.push({ test, resolve, timer });
    }),
    stop: async () => { try { child.stdin.end(); } catch {} child.kill(); await Promise.race([exited, sleep(3000)]); },
  };
}

async function waitForLines(file, count, ms = 8000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (fs.existsSync(file)) {
      const lines = fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean);
      if (lines.length >= count) return lines;
    }
    await sleep(50);
  }
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean) : [];
}
const textsSince = (events, from) => events.slice(from)
  .filter((m) => m.type === 'ui' && m.msg?.kind === 'agent' && m.msg?.e?.type === 'text')
  .map((m) => m.msg.e.text).join('');
const doneSince = (m) => m.type === 'ui' && m.msg?.kind === 'agent' && m.msg?.e?.type === 'done';

// A big file: a unique middle line that compression should drop, and a tail the model still needs.
const bigFile = path.join(ROOT, 'note.txt');
const filler = Array.from({ length: 500 }, (_, i) => `line ${i + 1}: the quick brown fox jumps over the lazy dog.`);
filler.splice(300, 0, 'SMOKE-MIDDLE-OMITTED');
filler.push('SMOKE-TAIL');
fs.writeFileSync(bigFile, filler.join('\n'));
const bigSize = fs.statSync(bigFile).size;
hiddenFile = bigFile;

let failed = false;
try {
  // ---------- run A: token optimization on ----------
  const A = makeHome('a');
  await seedAuth(A.home);
  const sk = await startSidecar(A.home, A.data, true);
  try {
    await sk.next((m) => m.type === 'voice_config' || m.type === 'menu', 60_000);
    sk.send({ type: 'ui_ready' });
    await sleep(300);

    const a0 = sk.seen.length;
    sk.send({ type: 'voice', text: 'Hi' });
    await sk.next((m) => doneSince(m), 40_000, a0);
    const hello = textsSince(sk.seen, a0);
    assert.match(hello, /Hello/, `the greeting reply reached the UI (got ${JSON.stringify(hello)})`);

    const greet = requests[0];
    assert.ok(greet, 'the fake model received the greeting request');
    const names = (greet.tools ?? []).map((t) => t.function?.name ?? t.name);
    assert.equal(names.length, 0, `a greeting carries no tool schemas (got ${names.join(',')})`);
    const systemText = (greet.messages ?? []).filter((m) => m.role === 'system' || m.role === 'developer').map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
    assert.ok(systemText.length > 500, 'the system prompt is present');
    assert.ok(!systemText.includes("Show, don't just tell."), 'the draw guidance paragraph is dropped for a greeting');
    assert.ok(!/\nSpeed: /.test(systemText), 'the work-speed paragraph is dropped for a greeting');
    assert.ok(!systemText.includes('Filling something in from what you know'), 'the fill-in paragraph is dropped for a greeting');
    assert.match(systemText, /Security:/, 'the safety core is still present');
    assert.match(systemText, /The ONLY BRAKES|## THE ONLY BRAKES/, 'the safety brakes are still present');
    assert.ok(systemText.length < 7_500, `the compact conversation prompt stays small (${systemText.length} chars)`);
    assert.match(JSON.stringify(greet.messages), /SMOKE-PREFERENCE/, 'first request carries the saved preference');
    const againAt = sk.seen.length, againReq = requests.length;
    sk.send({ type: 'voice', text: 'Hi' });
    await sk.next((m) => doneSince(m), 40_000, againAt);
    const againMessages = requests[againReq].messages;
    assert.match(JSON.stringify(againMessages.at(-1)), /SMOKE-PREFERENCE/, 'unchanged preference remains in the newest live block');
    assert.equal((JSON.stringify(againMessages).match(/SMOKE-PREFERENCE/g) ?? []).length, 1, 'older memory copy is stripped');

    const a1 = sk.seen.length;
    const a1req = requests.length;
    sk.send({ type: 'voice', text: `Read the file ${bigFile} and tell me what the last line says.` });
    await sk.next((m) => doneSince(m), 60_000, a1);
    const said = textsSince(sk.seen, a1);
    assert.match(said, /SMOKE-TAIL/, `the tool result came back to the reply (got ${JSON.stringify(said)})`);

    assert.ok(requests.length >= a1req + 2, 'the model was called again with the tool result');
    const fileCall = requests[a1req];
    const fileNames = (fileCall.tools ?? []).map((t) => t.function?.name ?? t.name);
    assert.ok(fileNames.includes('read_file'), `the file turn routes read_file (got ${fileNames.join(',')})`);
    assert.ok(!fileNames.includes('draw') && !fileNames.includes('act_in_app'), 'the file turn does not carry unrelated heavy tools');

    const toolReq = requests.slice(a1req).find((r) => r.messages.some((m) => m.role === 'tool'));
    assert.ok(toolReq, 'the model saw a tool result message');
    const toolJson = JSON.stringify(toolReq.messages);
    assert.ok(toolJson.includes('[Compressed:'), 'the oversized file result reached the model compressed');
    assert.ok(!toolJson.includes('SMOKE-MIDDLE-OMITTED'), 'the omitted middle is not in the model-facing copy');
    assert.ok(toolJson.includes('SMOKE-TAIL'), 'the tail the model needs is kept');
    const toolText = toolReq.messages.filter((m) => m.role === 'tool').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('');
    assert.ok(toolText.length < bigSize / 2, `the compressed result is under half the original (${toolText.length} vs ${bigSize})`);

    // The original is on disk, retrievable by the artifact id in the compressed note.
    const artDir = path.join(A.data, 'Jarvis', 'Data', 'artifacts');
    const artId = /artifact ([a-f0-9]{16})/.exec(toolJson)?.[1];
    assert.ok(artId, 'the compressed note names an artifact id');
    const artFile = path.join(artDir, `${artId}.txt`);
    assert.ok(fs.existsSync(artFile), 'the original result is stored as an artifact');
    assert.ok(fs.readFileSync(artFile, 'utf8').includes('SMOKE-MIDDLE-OMITTED'), 'the artifact keeps the full original');

    // usage.jsonl + logs: the production diagnostics the panel and support reports read.
    const usageFile = path.join(A.data, 'Jarvis', 'Data', 'usage.jsonl');
    const usage = (await waitForLines(usageFile, 3)).map((l) => JSON.parse(l));
    assert.ok(usage.length >= 3, `usage.jsonl has a line per request (got ${usage.length})`);
    assert.equal(usage[0].route?.complexity, 'conversation', 'usage records the greeting route');
    assert.equal(usage[0].profile, 'balanced', 'usage records the profile');
    assert.ok(usage[0].toolSig, 'usage records the routed tool signature');
    assert.ok(usage[2].route?.categories?.includes('files'), 'usage records the file route');
    assert.ok(usage[0].estimatedInputTokens < 3000, 'greeting estimate does not count the system twice');
    assert.equal(usage[0].imageInputUnestimated, false);

    const logDir = path.join(A.data, 'Jarvis', 'Data', 'logs');
    const logFile = fs.existsSync(logDir) ? path.join(logDir, fs.readdirSync(logDir).filter((f) => f.endsWith('.log')).sort().at(-1)) : '';
    const logText = logFile ? fs.readFileSync(logFile, 'utf8') : '';
    assert.match(logText, / tool_route /, 'the activity log records the router decision');
    assert.match(logText, / result_compressed /, 'the activity log records the compression');
    assert.match(logText, / prompt_modules /, 'the activity log records the dropped prompt paragraphs');

    // A tool not loaded for the turn still runs: the greeting carries no tool schemas at all, yet the fake model
    // calls read_file. gg-agent's resolveTool loads it from the pool mid-run — gating trims schemas, never capability.
    const a2 = sk.seen.length, a2req = requests.length;
    hiddenToolArmed = true;
    sk.send({ type: 'voice', text: 'Hi' });
    await sk.next((m) => doneSince(m), 60_000, a2);
    const hiddenSaid = textsSince(sk.seen, a2);
    assert.match(hiddenSaid, /SMOKE-TAIL/, `the hidden tool's result reached the reply (got ${JSON.stringify(hiddenSaid)})`);
    const hiddenCall = requests[a2req];
    assert.ok(hiddenCall, 'the greeting request arrived');
    const hiddenNames = (hiddenCall.tools ?? []).map((t) => t.function?.name ?? t.name);
    assert.equal(hiddenNames.length, 0, `the greeting exposes no tool schemas (got ${hiddenNames.join(',')})`);
    assert.ok(!hiddenNames.includes('read_file'), 'read_file is not visible before the call');
    const resolved = requests.slice(a2req + 1).find((r) => r.messages.some((m) => m.role === 'tool') && r.messages.at(-1)?.role === 'tool');
    assert.ok(resolved, 'the hidden tool call produced a result message');
    const resolvedNames = (resolved.tools ?? []).map((t) => t.function?.name ?? t.name);
    assert.ok(resolvedNames.includes('read_file'), `the resolved tool joins the live schema list (got ${resolvedNames.join(',')})`);
    const resolvedSystem = resolved.messages.find((m) => m.role === 'system')?.content ?? '';
    assert.ok(resolvedSystem.length > systemText.length && resolvedSystem.includes('Security:'), 'newly activated file capability loads the task prompt with its safety core');
    const lastTool = resolved.messages.filter((m) => m.role === 'tool').at(-1);
    const lastToolText = typeof lastTool.content === 'string' ? lastTool.content : JSON.stringify(lastTool.content);
    assert.ok(lastToolText.includes('SMOKE-TAIL'), 'the hidden tool really read the file');
    const logAfter = logFile ? fs.readFileSync(logFile, 'utf8') : '';
    assert.match(logAfter, / tool_activated /, 'the activity log records the just-in-time load');

    // Exceed the simple-task initial model-call budget with distinct successful reads. The agent library
    // must invoke the extension callback and continue after the standard budget of sixteen calls.
    budgetFiles = Array.from({ length: 17 }, (_, i) => { const f = path.join(ROOT, `budget-${i}.txt`); fs.writeFileSync(f, `distinct result ${i}`); return f; });
    budgetIndex = 0; budgetMode = true;
    const budgetAt = sk.seen.length, budgetReq = requests.length;
    sk.send({ type: 'voice', text: 'Read files' });
    await sk.next((m) => doneSince(m), 60_000, budgetAt);
    assert.match(textsSince(sk.seen, budgetAt), /Budget test complete/, 'productive task continues past its initial budget');
    assert.ok(requests.length - budgetReq >= 18, 'budget extension allowed all seventeen tool calls and the final response');
    const budgetLog = fs.readFileSync(logFile, 'utf8');
    assert.match(budgetLog, /execution_budget_decision .*"granted":true/, 'budget extension was granted on observed progress');

    // Build a long conversation, then check that a greeting sends a small model-facing window while the
    // next task can still access the earlier conversation. No real provider or user data is involved.
    for (let i = 0; i < 3; i++) {
      const mark = sk.seen.length;
      sk.send({ type: 'voice', text: `LONG-CONTEXT-${i} ${'long conversation detail '.repeat(320)}` });
      await sk.next((m) => doneSince(m), 60_000, mark);
    }
    const longAt = sk.seen.length, longReq = requests.length;
    sk.send({ type: 'voice', text: 'Hi' });
    await sk.next((m) => doneSince(m), 60_000, longAt);
    const longGreeting = requests[longReq];
    assert.ok(JSON.stringify(longGreeting.messages).length < 19000, 'long-session greeting sends a bounded context window');
    assert.ok(!JSON.stringify(longGreeting.messages).includes('LONG-CONTEXT-0'), 'older exchanges are not transmitted for a greeting');
    const followAt = sk.seen.length, followReq = requests.length;
    sk.send({ type: 'voice', text: 'Continue our previous task' });
    await sk.next((m) => doneSince(m), 60_000, followAt);
    assert.ok(JSON.stringify(requests[followReq].messages).includes('LONG-CONTEXT-0'), 'a later task can still access saved earlier exchanges');

    console.log(`token smoke A: greeting ${names.length} tools, file turn ${fileNames.length} tools, compressed ${bigSize} -> ${toolText.length} chars, artifact ${artId}; hidden read_file resolved (${resolvedNames.length} tools on the follow-up call)`);
  } finally {
    await sk.stop();
  }

  // ---------- run B: the rollback switch restores the full set and full prompt ----------
  const before = requests.length;
  const B = makeHome('b');
  await seedAuth(B.home);
  const off = await startSidecar(B.home, B.data, false);
  try {
    await off.next((m) => m.type === 'voice_config' || m.type === 'menu', 60_000);
    off.send({ type: 'ui_ready' });
    await sleep(300);
    const b0 = off.seen.length;
    off.send({ type: 'voice', text: 'Hi' });
    await off.next((m) => doneSince(m), 40_000, b0);
    const full = requests[before];
    assert.ok(full, 'the fake model received the rollback greeting');
    const fullNames = (full.tools ?? []).map((t) => t.function?.name ?? t.name);
    assert.ok(fullNames.length > 40, `JARVIS_TOKEN_OPT=0 sends the full tool set (got ${fullNames.length})`);
    assert.ok(fullNames.includes('draw') && fullNames.includes('browser_open') && fullNames.includes('read_file'), 'the full set includes draw/browser/files');
    const fullSystem = (full.messages ?? []).filter((m) => m.role === 'system' || m.role === 'developer').map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
    assert.ok(fullSystem.includes("Show, don't just tell."), 'the full prompt keeps the draw paragraph');
    const usageText = await waitForLines(path.join(B.data, 'Jarvis', 'Data', 'usage.jsonl'), 1);
    const usage = usageText.map((l) => JSON.parse(l));
    assert.equal(usage[0].route, null, 'rollback records no routed decision');
    assert.equal(usage[0].toolSig, null, 'rollback records no gated tool signature');
    console.log(`token smoke B: rollback sends ${fullNames.length} tools and the full prompt`);
  } finally {
    await off.stop();
  }

  // Context-v2 is opt-in. Start with a long durable transcript, let the fake current model summarize old
  // completed turns, and verify that the provider packet shrinks without replacing the saved transcript.
  const C = makeHome('c');
  const sessionDir = path.join(C.data, 'Jarvis', 'Data', 'sessions');
  fs.mkdirSync(sessionDir, { recursive: true });
  const sessionId = '20991231-235959-abcdef';
  const oldMessages = Array.from({ length: 24 }, (_, i) => [
    { role: 'user', content: `V2-USER-${i} ${'specific earlier context '.repeat(32)}` },
    { role: 'assistant', content: `V2-ANSWER-${i} ${'verified prior answer '.repeat(32)}` },
  ]).flat();
  oldMessages[0].content += ' lighthouse project path K:\\fixture\\index.html';
  oldMessages[2].content += ' The presentation is saved at K:\\fixture\\slides.pptx.';
  fs.writeFileSync(path.join(sessionDir, `${sessionId}.json`), JSON.stringify({ version: 1, id: sessionId, startedAt: Date.now(), lastActiveAt: Date.now(), provider: 'local', model: `local/fake/${MODEL}`, messages: oldMessages }));
  fs.writeFileSync(path.join(sessionDir, `${sessionId}.folded.jsonl`), JSON.stringify({ role: 'user', content: 'V2-USER-0 exact legacy archive value' }) + '\n');
  fs.writeFileSync(path.join(sessionDir, '20991230-235959-aaaaaa.folded.jsonl'), JSON.stringify({ role: 'user', content: 'V2-USER-0 OTHER SESSION SECRET' }) + '\n');
  await seedAuth(C.home);
  const savedV2 = process.env.JARVIS_CONTEXT_V2;
  process.env.JARVIS_CONTEXT_V2 = '1';
  let v2 = await startSidecar(C.home, C.data, true);
  try {
    await v2.next((m) => m.type === 'voice_config' || m.type === 'menu', 60_000);
    v2.send({ type: 'ui_ready' }); await sleep(300);
    const reqStart = requests.length, eventStart = v2.seen.length;
    v2.send({ type: 'voice', text: 'Hi' });
    await v2.next((m) => doneSince(m), 60_000, eventStart);
    const v2Requests = requests.slice(reqStart);
    assert.equal(v2Requests.length, 1, 'local retrieval makes no summary model call');
    assert.ok(Buffer.byteLength(JSON.stringify({ messages: v2Requests[0].messages, tools: v2Requests[0].tools ?? [] }), 'utf8') / 2 <= 12000, 'answer packet meets the experimental estimated cap');
    assert.ok(!JSON.stringify(v2Requests[0].messages).includes('V2-USER-0'), 'greeting omits old transcript');
    const persisted = JSON.parse(fs.readFileSync(path.join(sessionDir, `${sessionId}.json`), 'utf8'));
    assert.equal(persisted.contextV2Checkpoint, undefined, 'no model summary checkpoint is created');
    assert.equal(persisted.messages[0].content, oldMessages[0].content, 'the original history remains on disk');
    assert.ok(persisted.messages.some((m) => m.role === 'user' && String(m.content).includes('Hi')), 'the new request is persisted');
    await v2.stop();
    v2 = await startSidecar(C.home, C.data, true);
    await v2.next((m) => m.type === 'voice_config' || m.type === 'menu', 60_000);
    v2.send({ type: 'ui_ready' }); await sleep(300);
    const resumeReq = requests.length, resumeEvent = v2.seen.length;
    v2.send({ type: 'voice', text: 'Hi' });
    await v2.next((m) => doneSince(m), 60_000, resumeEvent);
    const resumed = requests.slice(resumeReq);
    assert.equal(resumed.length, 1, 'restart makes one answer call with no summary call');
    const savedAfterRestart = JSON.parse(fs.readFileSync(path.join(sessionDir, `${sessionId}.json`), 'utf8'));
    assert.equal(savedAfterRestart.messages[0].content, oldMessages[0].content, 'history remains intact after restart');
    const evidenceReq = requests.length, evidenceEvent = v2.seen.length;
    v2.send({ type: 'voice', text: 'Continue the lighthouse project' });
    await v2.next((m) => doneSince(m), 60_000, evidenceEvent);
    const evidenceRequests = requests.slice(evidenceReq);
    assert.equal(evidenceRequests.length, 1, 'retrieval does not invoke a summarizer');
    assert.ok(JSON.stringify(evidenceRequests[0].messages).includes('fixture'), 'old project path is supplied as retrieved evidence after restart');
    const semanticReq = requests.length, semanticEvent = v2.seen.length;
    v2.send({ type: 'voice', text: 'Where is the slide deck?' });
    await v2.next((m) => doneSince(m), 60_000, semanticEvent);
    const semanticRequests = requests.slice(semanticReq);
    assert.equal(semanticRequests.length, 1, 'semantic retrieval makes no additional model calls');
    assert.ok(JSON.stringify(semanticRequests[0].messages).includes('slides.pptx'), 'semantic retrieval finds paraphrased old evidence');
    const semanticTools = (semanticRequests[0].tools ?? []).map((tool) => tool.function?.name ?? tool.name);
    assert.ok(semanticTools.includes('discover_tools') && semanticTools.includes('activate_tool'), 'budget fallback keeps tool discovery and activation');
    recallMode = true;
    const recallReq = requests.length, recallEvent = v2.seen.length;
    v2.send({ type: 'voice', text: 'Hi' });
    await v2.next((m) => doneSince(m), 60_000, recallEvent);
    const recallResult = requests.slice(recallReq).flatMap((r) => r.messages.filter((m) => m.role === 'tool')).map((m) => JSON.stringify(m.content)).join(' ');
    assert.ok(recallResult.includes('V2-USER-0') && recallResult.includes('current-session'), 'session-scoped tool returns the exact original after restart');
    assert.ok(recallResult.includes('exact legacy archive value') && recallResult.includes('archive-1'), 'legacy archive content is retrieved with its source');
    assert.ok(!recallResult.includes('OTHER SESSION SECRET'), 'legacy archive retrieval cannot cross sessions');
    console.log('token smoke C: local retrieval, bounded packet and durable history passed');
  } finally {
    await v2.stop();
    if (savedV2 === undefined) delete process.env.JARVIS_CONTEXT_V2; else process.env.JARVIS_CONTEXT_V2 = savedV2;
  }

  const D = makeHome('d');
  const failedDir = path.join(D.data, 'Jarvis', 'Data', 'sessions');
  fs.mkdirSync(failedDir, { recursive: true });
  fs.writeFileSync(path.join(failedDir, `${sessionId}.json`), JSON.stringify({ version: 1, id: sessionId, startedAt: Date.now(), lastActiveAt: Date.now(), provider: 'local', model: `local/fake/${MODEL}`, messages: oldMessages }));
  await seedAuth(D.home);
  process.env.JARVIS_CONTEXT_V2 = '1';
  const failedV2 = await startSidecar(D.home, D.data, true);
  try {
    await failedV2.next((m) => m.type === 'voice_config' || m.type === 'menu', 60_000);
    failedV2.send({ type: 'ui_ready' }); await sleep(300);
    const reqStart = requests.length, eventStart = failedV2.seen.length;
    failedV2.send({ type: 'voice', text: 'X'.repeat(40000) });
    await failedV2.next((m) => m.type === 'ui' && m.msg?.kind === 'agent' && m.msg?.e?.type === 'error', 60_000, eventStart);
    assert.equal(requests.length - reqStart, 0, 'oversized essential request is not dispatched');
    const disk = JSON.parse(fs.readFileSync(path.join(failedDir, `${sessionId}.json`), 'utf8'));
    assert.equal(disk.contextV2Checkpoint, undefined, 'no checkpoint is created');
    assert.equal(disk.messages[0].content, oldMessages[0].content, 'failure retains original history');
    console.log('token smoke D: oversized request fails closed and preserves history');
  } finally {
    await failedV2.stop(); invalidSummary = false;
    if (savedV2 === undefined) delete process.env.JARVIS_CONTEXT_V2; else process.env.JARVIS_CONTEXT_V2 = savedV2;
  }

  server.closeAllConnections?.();
  server.close();
  if (!KEEP) fs.rmSync(ROOT, { recursive: true, force: true });
  console.log('token smoke: passed');
} catch (error) {
  failed = true;
  console.error(`token smoke: FAILED\n${error?.stack ?? error}`);
  console.error(`requests kept at ${OUTPUT}`);
  throw error;
} finally {
  if (failed) {
    server.closeAllConnections?.();
    server.close();
  }
}
