// The automation browser (agent-browser): the adapter (agent-browser.mjs) against a fake CLI speaking the real
// one's JSON, the tools on top of it (confirms, redaction, refusal paths), createTools' wiring, and — when Agent
// Browser is installed — a live pass against a controlled local page (skipped with JARVIS_BROWSER_LIVE=off, or
// when the CLI/its Chrome isn't there). Run: npm test (or node test/browser.test.mjs)
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { resolveToolSchema } from '@kenkaiiii/gg-ai';
import {
  agentBrowserAvailable, assertBrowserUrl, browserSessionName, createAgentBrowser, createBrowserTools,
  normalizeBrowserUrl, redactText, redactUrl, redactValue, resolveAgentBrowser,
} from '../agent-browser.mjs';
import { TYPE_TOOLS, toolsFor } from '../agents.mjs';
import { LITE_TOOLS } from '../lite.mjs';
import { liveDeclarations } from '../livebrain.mjs';
import { SLOW_TOOLS, createTools } from '../tools.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-browser-test-'));
const hasFfmpeg = await new Promise((res) => execFile('ffmpeg', ['-version'], { timeout: 5000, windowsHide: true }, (err, stdout) => res(!err && /ffmpeg version/i.test(String(stdout ?? '')))));
// The live client uses the bundled launcher when present, which also uses the bundled FFmpeg.
const liveHasFfmpeg = hasFfmpeg || (resolveAgentBrowser()?.source === 'bundled' && fs.existsSync(new URL('../bundled-assets/browser/ffmpeg.exe', import.meta.url)));

// ---------- pure helpers ----------

for (const off of ['off', '0', 'false', 'no', 'none', 'OFF']) assert.equal(resolveAgentBrowser({ env: { JARVIS_AGENT_BROWSER: off } }), null, `off: ${off}`);
assert.equal(browserSessionName('main'), 'jarvis-main');
assert.equal(browserSessionName('Agent 42!'), 'jarvis-agent-42');
assert.equal(browserSessionName(''), 'jarvis-main');
assert.equal(browserSessionName('a b/c:d'), 'jarvis-a-b-c-d');
assert.notEqual(browserSessionName('one'), browserSessionName('two'));

assert.equal(normalizeBrowserUrl('example.com'), 'https://example.com');
assert.equal(normalizeBrowserUrl('example.com/a?b=1'), 'https://example.com/a?b=1');
assert.equal(normalizeBrowserUrl('localhost:3000/x'), 'http://localhost:3000/x');
assert.equal(normalizeBrowserUrl('127.0.0.1:8765'), 'http://127.0.0.1:8765');
assert.equal(normalizeBrowserUrl('example.com:8080/x'), 'https://example.com:8080/x');
assert.equal(normalizeBrowserUrl('//localhost:3000/x'), 'http://localhost:3000/x');
assert.equal(normalizeBrowserUrl('http://127.0.0.1:8765/'), 'http://127.0.0.1:8765/', 'a full URL is untouched');
assert.equal(normalizeBrowserUrl('https://example.com/x'), 'https://example.com/x');
assert.equal(normalizeBrowserUrl('javascript:alert(1)'), 'javascript:alert(1)', 'a scheme is left for the safety check');
assert.equal(normalizeBrowserUrl(''), '');
assertBrowserUrl('http://localhost:5173/');
for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,<p>x</p>', 'https://user:pw@example.com/', 'http://', 'not a url'])
  assert.throws(() => assertBrowserUrl(bad), /Blocked for safety/, bad);

assert.ok(!redactText('token=supersecretvalue and Bearer abcdefghijklmnopqrstuvwxyz').includes('supersecretvalue'));
assert.ok(!redactText('token=supersecretvalue').includes('supersecretvalue'));
assert.ok(!redactText('Authorization: Bearer abcdefghijklmnopqrstuvwxyz').includes('abcdefghijklmnopqrstuvwxyz'));
assert.deepEqual(
  redactValue({ Authorization: 'Bearer abcdefghijklmnop', nested: { api_key: 'k', list: ['password=hunter2'] }, keep: 1 }),
  { Authorization: '[redacted]', nested: { api_key: '[redacted]', list: ['password=[redacted]'] }, keep: 1 });
const redactedUrl = redactUrl('https://user:pw@example.com/?token=secret&ok=1#access_token=zzz');
assert.ok(!redactedUrl.includes('pw@') && !redactedUrl.includes('secret') && !redactedUrl.includes('zzz') && redactedUrl.includes('ok=1'), redactedUrl);

// ---------- resolving the CLI (no shell involved) ----------

{
  const jsPath = path.join(tmp, 'agent-browser.js');
  fs.writeFileSync(jsPath, '// fake launcher\n');
  const viaJs = resolveAgentBrowser({ env: { JARVIS_AGENT_BROWSER: jsPath }, execPath: '/fake/node' });
  assert.deepEqual(viaJs, { command: '/fake/node', prefix: [path.resolve(jsPath)], source: jsPath });
  assert.equal(resolveAgentBrowser({ env: { JARVIS_AGENT_BROWSER: path.join(tmp, 'missing.js') }, exists: () => false }), null);
  const ps1 = path.join(tmp, 'agent-browser.ps1');
  fs.writeFileSync(ps1, '# shim\n');
  assert.equal(resolveAgentBrowser({ env: { JARVIS_AGENT_BROWSER: ps1 }, exists: (p) => p === ps1 }), null, 'a PowerShell shim is never the launcher');

  // The native executable next to Node wins on Windows.
  const nodeBin = path.join(tmp, 'nodebin', 'node.exe');
  const native = path.join(tmp, 'nodebin', 'node_modules', 'agent-browser', 'bin', 'agent-browser-win32-x64.exe');
  const viaNative = resolveAgentBrowser({ platform: 'win32', arch: 'x64', execPath: nodeBin, env: { PATH: '' }, exists: (p) => p === native });
  assert.equal(viaNative.command, native);
  // A PATH shim with no extension (macOS/Linux) is run directly.
  const shimDir = path.join(tmp, 'shims');
  fs.mkdirSync(shimDir, { recursive: true });
  const shim = path.join(shimDir, 'agent-browser');
  fs.writeFileSync(shim, '#!/bin/sh\n');
  const viaShim = resolveAgentBrowser({ platform: 'linux', execPath: nodeBin, env: { PATH: shimDir } });
  assert.equal(viaShim.command, path.resolve(shim));
  // Nothing anywhere: null, and no tools upstream.
  assert.equal(resolveAgentBrowser({ execPath: nodeBin, home: tmp, env: { PATH: '' }, exists: () => false }), null);
  if (process.platform === 'win32') {
    // npm's .cmd wrapper points at the native exe; use that, never cmd.exe.
    const exe = path.join(tmp, 'pkg', 'agent-browser-win32-x64.exe');
    fs.mkdirSync(path.dirname(exe), { recursive: true });
    fs.writeFileSync(exe, '');
    const cmdPath = path.join(shimDir, 'agent-browser.cmd');
    fs.writeFileSync(cmdPath, `@ECHO off\r\n"${exe}" %*\r\n`);
    const viaCmd = resolveAgentBrowser({ platform: 'win32', execPath: nodeBin, env: { PATH: shimDir }, exists: (p) => p === exe || p === cmdPath });
    assert.equal(viaCmd.command, exe);
  }
  assert.throws(() => createAgentBrowser({ launcher: null }), /not installed/);
}
console.log('browser resolve tests: passed');

// ---------- adapter against a fake CLI ----------

// The fake speaks agent-browser's JSON and logs every argv (one entry per invocation), so tests can check the exact
// argument arrays, the session isolation and that commands run in order on one session.
const fakePath = path.join(tmp, 'fake-agent-browser.mjs');
const logFile = path.join(tmp, 'calls.jsonl');
fs.writeFileSync(fakePath, `
import fs from 'node:fs';
const argv0 = process.argv.slice(2);
const log = process.env.FAKE_AB_LOG || '';
const stamp = (phase) => { if (log) { try { fs.appendFileSync(log, JSON.stringify({ phase, argv: argv0, t: Date.now() }) + '\\n'); } catch {} } };
stamp('start');
const delay = Number(process.env.FAKE_AB_DELAY_MS || 0);
if (delay) await new Promise((r) => setTimeout(r, delay));
const args = [];
for (let i = 0; i < argv0.length; i++) {
  if (argv0[i] === '--session') { i++; continue; }
  if (argv0[i] === '--json') continue;
  args.push(argv0[i]);
}
const out = (data) => console.log(JSON.stringify({ success: true, data, error: null }));
const fail = (error) => console.log(JSON.stringify({ success: false, data: null, error }));
stamp('end');
const mode = process.env.FAKE_AB_MODE || '';
if (mode === 'garbage') { console.log('definitely not json'); process.exit(0); }
if (mode === 'fail') { fail('Element not found: @e99. Verify the selector. token=shouldnotleak123'); process.exit(0); }
const cmd = args[0];
if (cmd === 'open') out({ url: args[1] || 'about:blank', title: 'Fake Page' });
else if (cmd === 'snapshot') out({ origin: 'http://127.0.0.1:8765/', refs: { e1: { name: 'Delete account', role: 'button' }, e2: { name: 'Password', role: 'textbox' }, e3: { name: 'Name', role: 'textbox' } }, snapshot: '- button "Delete account" [ref=e1]\\n- textbox "Password" [ref=e2]\\n- textbox "Name" [ref=e3]' });
else if (cmd === 'get') {
  const what = args[1];
  if (what === 'title') out({ title: 'Fake Page' });
  else if (what === 'url') out({ url: 'http://127.0.0.1:8765/?token=supersecretvalue' });
  else if (what === 'text') out({ text: 'hello token=supersecretvalue world' });
  else if (what === 'html') out({ html: '<p>hi</p>' });
  else if (what === 'value') out({ value: 'Ada' });
  else if (what === 'attr') out({ value: 'name' });
  else if (what === 'count') out({ count: 3 });
  else if (what === 'box') out({ x: 1, y: 2, width: 30, height: 40, lifecycle: { reused: true } });
  else if (what === 'styles') out({ styles: { color: 'rgb(1, 2, 3)' }, lifecycle: { reused: true } });
  else fail('unknown get ' + what);
}
else if (cmd === 'eval') {
  const bi = args.indexOf('-b');
  const script = bi >= 0 ? Buffer.from(args[bi + 1], 'base64').toString() : '';
  if (script.includes('leak')) out({ result: { token: 'supersecretvalue', nested: { Authorization: 'Bearer abcdefghijklmnop', ok: true } } });
  else if (script.includes('buttons')) out({ result: { buttons: 2 } });
  else out({ result: 'done' });
}
else if (cmd === 'console') out({ messages: [{ type: 'log', text: 'greeted token=supersecretvalue', args: [{ type: 'string', value: 'greeted' }] }] });
else if (cmd === 'errors') out({ errors: [{ message: 'boom failed' }] });
else if (cmd === 'network') out({ requests: [{ method: 'GET', status: 200, resourceType: 'fetch', mimeType: 'application/json', url: 'http://127.0.0.1:8765/api?token=supersecretvalue', headers: { Authorization: 'Bearer abcdefghij' }, responseHeaders: { 'x-secret': 'shh' }, requestId: 'r1', timestamp: 1 }] });
else if (cmd === 'screenshot') { const file = args[args.length - 1]; fs.writeFileSync(file, 'fake-jpeg-bytes'); out({ path: file }); }
else if (cmd === 'tab') {
  if (args[1] === 'list') out({ tabs: [{ tabId: 't1', active: true, title: 'Fake Page', url: 'http://127.0.0.1:8765/' }, { tabId: 't2', label: 'docs', title: 'Docs', url: 'https://example.com/?token=supersecretvalue' }] });
  else if (args[1] === 'new') out({ tabId: 't9', title: 'Fake Page', url: args.find((a) => /^https?:/.test(a)) || 'about:blank' });
  else if (args[1] === 'close') out({ closed: true, tabId: args[2] || 't1' });
  else out({ tabId: args[1], title: 'Fake Page' });
}
else if (cmd === 'a11y') out({ axeVersion: '4.12.1', url: 'http://127.0.0.1:8765/', counts: { violations: 1, passes: 3, incomplete: 0 }, violations: [{ id: 'html-has-lang', impact: 'serious', help: '<html> must have lang', nodeCount: 1, nodes: [{ target: ['html'], html: '<html>' }] }], incomplete: [] });
else if (cmd === 'record') out({ path: args[2] || null });
else if (cmd === 'close') out({ closed: true });
else if (cmd === 'back' || cmd === 'forward' || cmd === 'reload') out({ url: 'http://127.0.0.1:8765/' });
else if (['click', 'fill', 'type', 'press', 'scroll', 'wait', 'select'].includes(cmd)) out({});
else fail('unknown fake command ' + cmd);
`);
process.env.FAKE_AB_LOG = logFile;
const fakeLauncher = { command: process.execPath, prefix: [fakePath] };
const cliArgs = (argv) => { const a = []; for (let i = 0; i < argv.length; i++) { if (argv[i] === '--session') { i++; continue; } if (argv[i] === '--json') continue; a.push(argv[i]); } return a; };
const runLog = () => { try { return fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const starts = () => runLog().filter((e) => e.phase === 'start');
const calls = (name) => starts().filter((s) => cliArgs(s.argv)[0] === name);
const setMode = (m) => { if (m) process.env.FAKE_AB_MODE = m; else delete process.env.FAKE_AB_MODE; };
const setDelay = (ms) => { if (ms) process.env.FAKE_AB_DELAY_MS = String(ms); else delete process.env.FAKE_AB_DELAY_MS; };

const b = createAgentBrowser({ session: 'Test Agent 1', launcher: fakeLauncher });
assert.equal(b.session, 'jarvis-test-agent-1');
assert.deepEqual(await b.close(), { closed: false }, 'closing a session that never opened runs no command');
assert.equal(starts().length, 0);
await assert.rejects(b.open('javascript:alert(1)'), /Blocked for safety/);
await assert.rejects(b.open('file:///etc/passwd'), /Blocked for safety/);
await assert.rejects(b.open('data:text/html,<p>x</p>'), /Blocked for safety/);
await assert.rejects(b.open('https://user:pw@example.com/'), /Blocked for safety/);
assert.equal(starts().length, 0, 'a blocked URL never reaches the CLI');

const opened = await b.open('127.0.0.1:8765');
assert.deepEqual(opened, { url: 'http://127.0.0.1:8765', title: 'Fake Page', tabId: null });
assert.deepEqual(cliArgs(starts().at(-1).argv), ['open', 'http://127.0.0.1:8765'], 'one argv array, no shell string');
assert.deepEqual(starts().at(-1).argv.slice(0, 3), ['--session', 'jarvis-test-agent-1', '--json']);

const snap = await b.snapshot();
assert.equal(snap.origin, 'http://127.0.0.1:8765/');
assert.equal(b.labelFor('@e1'), 'Delete account', 'refs are passed as @e1 but stored as e1');
assert.equal(b.labelFor('e2'), 'Password');
assert.equal(b.labelFor('#name'), null);

assert.equal(await b.get('title'), 'Fake Page');
assert.ok(!(await b.get('text', { selector: 'body' })).includes('supersecretvalue'), 'page text is redacted');
assert.ok(!(await b.get('url')).includes('supersecretvalue'), 'the current URL is redacted');
assert.equal(await b.get('value', { selector: '#name' }), 'Ada');
assert.equal(await b.get('attr', { selector: '#name', attribute: 'id' }), 'name');
assert.equal(await b.get('count', { selector: 'button' }), 3);
assert.deepEqual(await b.get('box', { selector: '#greet' }), { x: 1, y: 2, width: 30, height: 40 }, 'no lifecycle block');
assert.deepEqual(await b.get('styles', { selector: '#greet' }), { color: 'rgb(1, 2, 3)' });

await b.click('@e1');
assert.deepEqual(cliArgs(calls('click').at(-1).argv), ['click', '@e1'], '@ref reaches the CLI as one argument (no shell to eat the @)');
await b.fill('@e3', 'Ada Lovelace & Co');
assert.ok(cliArgs(calls('fill').at(-1).argv).includes('Ada Lovelace & Co'), 'typed text is one argument, spaces and & included');
await b.type('#name', 'Grace', { clear: true });
assert.ok(cliArgs(calls('type').at(-1).argv).includes('Grace'));
await b.press('Enter');
await b.select('#color', ['blue']);
assert.deepEqual(cliArgs(calls('select').at(-1).argv), ['select', '#color', '--', 'blue']);
await b.scroll({ direction: 'down', amount: 200 });
await b.wait({ selector: '#out', state: 'visible' });
assert.equal((await b.back()).url, 'http://127.0.0.1:8765/');
await b.forward(); await b.reload();

assert.deepEqual(await b.eval('buttons'), { buttons: 2 });
const leak = await b.eval('leak()');
assert.equal(leak.token, '[redacted]');
assert.equal(leak.nested.Authorization, '[redacted]');
assert.equal(leak.nested.ok, true);
const evalArgv = cliArgs(calls('eval').at(-1).argv);
assert.equal(Buffer.from(evalArgv[evalArgv.indexOf('-b') + 1], 'base64').toString(), 'leak()', 'eval goes as base64, so quotes in the script survive');
const beforeCookie = starts().length;
await assert.rejects(b.eval('document.cookie'), /don't read cookies/);
await assert.rejects(b.eval('localStorage.getItem("x")'), /don't read cookies/);
assert.equal(starts().length, beforeCookie, 'a cookie/storage read never reaches the CLI');

const cons = await b.console();
assert.ok(!cons.messages[0].text.includes('supersecretvalue'));
assert.equal((await b.errors()).errors[0].message, 'boom failed');
const net = await b.network();
assert.equal(net.requests.length, 1);
assert.ok(!('headers' in net.requests[0]) && !('responseHeaders' in net.requests[0]), 'headers stay in the CLI');
assert.ok(!net.requests[0].url.includes('supersecretvalue') && net.requests[0].status === 200);

const shotPath = await b.screenshot();
assert.ok(fs.statSync(shotPath).size > 0, 'the fake screenshot file exists');
fs.unlinkSync(shotPath);
assert.ok(cliArgs(calls('screenshot').at(-1).argv).includes('--screenshot-format'));

const tabList = await b.tabs({ action: 'list' });
assert.equal(tabList.tabs.length, 2);
assert.equal((await b.tabs({ action: 'new', url: 'https://example.com/' })).tabId, 't9');
assert.equal((await b.tabs({ action: 'select', tab: 't2' })).tabId, 't2');
assert.equal((await b.tabs({ action: 'close', tab: 't9' })).closed, true);

const audit = await b.a11y({});
assert.equal(audit.counts.violations, 1);
assert.equal(audit.violations[0].id, 'html-has-lang');

await assert.rejects(b.record({ action: 'start', file: path.join(tmp, 'clip.txt') }), /\.webm or \.mp4/);
if (!hasFfmpeg) {
  const beforeRecord = calls('record').length;
  await assert.rejects(b.record({ action: 'start', file: path.join(tmp, 'clip.webm') }), /FFmpeg/);
  assert.equal(calls('record').length, beforeRecord, 'recording without FFmpeg never reaches the CLI');
} else {
  const rec = await b.record({ action: 'start', file: path.join(tmp, 'clip.webm') });
  assert.equal(rec.path, path.join(tmp, 'clip.webm'));
  assert.equal((await b.record({ action: 'stop' })).path, rec.path);
}

// Failure shapes: a refused command, garbage output, a missing CLI, a cancellation.
setMode('fail');
await assert.rejects(b.get('title'), (e) => /Element not found/.test(e.message) && !e.message.includes('shouldnotleak123'));
setMode('garbage');
await assert.rejects(b.get('title'), /Agent Browser failed/);
setMode('');
const missing = createAgentBrowser({ session: 'missing-test', launcher: { command: path.join(tmp, 'definitely-not-here'), prefix: [] } });
await assert.rejects(missing.open('https://example.com'), /not installed/);

const bCancel = createAgentBrowser({ session: 'cancel-test', launcher: fakeLauncher });
setDelay(3000);
const ctl = new AbortController();
const slow = bCancel.eval('slow()', { signal: ctl.signal });
setTimeout(() => ctl.abort(), 120);
await assert.rejects(slow, /cancelled/);
setDelay(0);
const beforeAbort = starts().length;
const preAborted = new AbortController(); preAborted.abort();
await assert.rejects(bCancel.get('title', { signal: preAborted.signal }), /cancelled/);
assert.equal(starts().length, beforeAbort, 'an already-cancelled call spawns nothing');

// Same session = in order, even when the model fires calls together; different sessions = different names.
const bSerial = createAgentBrowser({ session: 'serial-test', launcher: fakeLauncher });
setDelay(250);
const serialStart = runLog().length;
await Promise.all([bSerial.get('title'), bSerial.get('url')]);
setDelay(0);
const serialEntries = runLog().slice(serialStart);
const serialStarts = serialEntries.filter((e) => e.phase === 'start');
const serialEnds = serialEntries.filter((e) => e.phase === 'end');
assert.equal(serialStarts.length, 2);
assert.ok(serialStarts[1].t >= serialEnds[0].t - 20, `second call waited for the first (starts ${serialStarts[0].t}, ${serialStarts[1].t}; first ended ${serialEnds[0].t})`);
const alpha = createAgentBrowser({ session: 'alpha', launcher: fakeLauncher });
const beta = createAgentBrowser({ session: 'beta', launcher: fakeLauncher });
await Promise.all([alpha.open('https://example.com'), beta.open('https://example.org')]);
const sessionsSeen = new Set(starts().slice(-2).map((s) => s.argv[s.argv.indexOf('--session') + 1]));
assert.deepEqual(sessionsSeen, new Set(['jarvis-alpha', 'jarvis-beta']));

assert.equal((await b.close()).closed, true);
assert.equal(b.used, false);
assert.equal(b.labelFor('@e1'), null, 'refs are forgotten on close');
const beforeSecondClose = starts().length;
assert.equal((await b.close()).closed, false);
assert.equal(starts().length, beforeSecondClose);
console.log('browser adapter tests: passed');

// ---------- the tools on top of the adapter ----------

const ALL_BROWSER = ['browser_accessibility_audit', 'browser_back', 'browser_click', 'browser_close', 'browser_console', 'browser_errors', 'browser_eval', 'browser_fill', 'browser_forward', 'browser_get', 'browser_network', 'browser_open', 'browser_press', 'browser_record', 'browser_reload', 'browser_screenshot', 'browser_scroll', 'browser_select', 'browser_snapshot', 'browser_tab', 'browser_type', 'browser_wait'];
const bTools = createAgentBrowser({ session: 'tools-test', launcher: fakeLauncher });
let allowConfirm = false;
const asks = [];
let recordAllowed = false;
const tools = createBrowserTools({
  browser: bTools, userName: 'Ken', workdir: tmp,
  confirm: async (q) => { asks.push(q); return allowConfirm; },
  allowActions: () => recordAllowed,
});
const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
assert.deepEqual(tools.map((t) => t.name).sort(), ALL_BROWSER, 'exactly the verified tools');
assert.ok(!tools.some((t) => /react|vitals/.test(t.name)), 'no react/vitals tools: 0.45.0 has no such commands');
assert.deepEqual(createBrowserTools({ browser: null }), [], 'no adapter, no tools');

assert.match(await byName.browser_open.execute({ url: 'example.com' }, {}), /Opened "Fake Page" \(https:\/\/example\.com\/\)\./);
await assert.rejects(byName.browser_open.execute({ url: 'javascript:alert(1)' }, {}), /Blocked for safety/);
const snapText = await byName.browser_snapshot.execute({}, {});
assert.match(snapText, /Page: http:\/\/127\.0\.0\.1:8765\//);
assert.match(snapText, /Delete account/);

// A risky click (by ref label) and a password field both need Ken's yes; a no means nothing reaches the CLI.
allowConfirm = false;
const clicksBefore = calls('click').length;
await assert.rejects(byName.browser_click.execute({ selector: '@e1' }, {}), /Ken said no/);
assert.match(asks.at(-1), /Delete account/);
assert.equal(calls('click').length, clicksBefore);
await assert.rejects(byName.browser_click.execute({ selector: 'Submit' }, {}), /Ken said no/);
assert.equal(calls('click').length, clicksBefore, 'a denied submit does not run');
allowConfirm = true;
assert.match(await byName.browser_click.execute({ selector: '@e1' }, {}), /Clicked "Delete account"/);
const asksAfterRisky = asks.length;
assert.match(await byName.browser_click.execute({ selector: '#greet' }, {}), /Clicked #greet/);
assert.equal(asks.length, asksAfterRisky, 'an ordinary click asks nothing');

allowConfirm = false;
const fillsBefore = calls('fill').length;
await assert.rejects(byName.browser_fill.execute({ selector: '@e2', text: 'hunter2' }, {}), /Ken said no/);
assert.equal(calls('fill').length, fillsBefore);
await assert.rejects(byName.browser_type.execute({ selector: '#password', text: 'hunter2' }, {}), /Ken said no/);
allowConfirm = true;
const fillResult = await byName.browser_fill.execute({ selector: '@e3', text: 'Ada' }, {});
assert.match(fillResult, /Filled Name \(text not shown\)\./);
assert.ok(!fillResult.includes('Ada'), 'typed text is never echoed back');
await assert.rejects(byName.browser_get.execute({ what: 'value', selector: '@e2' }, {}), /don't read password/, 'a password value is refused outright, yes or no');

await assert.rejects(byName.browser_get.execute({ what: 'text' }, {}), /needs a selector/);
await assert.rejects(byName.browser_get.execute({ what: 'attr', selector: '#name' }, {}), /needs the attribute/);
assert.equal(await byName.browser_get.execute({ what: 'title' }, {}), 'Fake Page');
assert.ok(!(await byName.browser_get.execute({ what: 'text', selector: 'body' }, {})).includes('supersecretvalue'));

await assert.rejects(byName.browser_eval.execute({ script: 'document.cookie' }, {}), /don't read cookies/);
assert.match(await byName.browser_eval.execute({ script: 'buttons' }, {}), /"buttons": 2/);
await assert.rejects(byName.browser_wait.execute({}, {}), /needs a selector, ms/);
assert.match(await byName.browser_wait.execute({ ms: 10 }, {}), /Waited 10 ms\./);
assert.match(await byName.browser_press.execute({ key: 'Enter' }, {}), /Pressed Enter\./);
assert.match(await byName.browser_scroll.execute({ direction: 'down' }, {}), /Scrolled down/);
assert.match(await byName.browser_select.execute({ selector: '#color', values: ['blue'] }, {}), /Selected "blue"/);

const consoleText = await byName.browser_console.execute({}, {});
assert.match(consoleText, /greeted/);
assert.ok(!consoleText.includes('supersecretvalue'));
assert.match(await byName.browser_errors.execute({}, {}), /boom failed/);
const networkText = await byName.browser_network.execute({}, {});
assert.match(networkText, /GET 200 fetch/);
assert.ok(!networkText.includes('Authorization') && !networkText.includes('x-secret') && !networkText.includes('supersecretvalue'), 'no headers or tokens in the network tool');
const auditText = await byName.browser_accessibility_audit.execute({}, {});
assert.match(auditText, /1 violation/);
assert.match(auditText, /html-has-lang/);

const shotResult = await byName.browser_screenshot.execute({}, {});
assert.equal(shotResult.content[0].type, 'text');
assert.equal(shotResult.content[1].type, 'image');
assert.equal(Buffer.from(shotResult.content[1].data, 'base64').toString(), 'fake-jpeg-bytes');

await assert.rejects(byName.browser_tab.execute({ action: 'select' }, {}), /needs the tab id/);
const tabText = await byName.browser_tab.execute({ action: 'list' }, {});
assert.match(tabText, /t1 \(active\) Fake Page/);
assert.match(tabText, /t2 \[docs\] Docs/);
assert.ok(!tabText.includes('token=supersecretvalue'));

await assert.rejects(byName.browser_record.execute({ action: 'start', path: 'clip.webm' }, {}), /switched off/);
recordAllowed = true;
await assert.rejects(byName.browser_record.execute({ action: 'start', path: 'clip.txt' }, {}), /\.webm or \.mp4/);
// The root is outside home everywhere; the parent of home is still under /tmp on Linux, which checkWrite allows.
await assert.rejects(byName.browser_record.execute({ action: 'start', path: path.join(path.parse(os.homedir()).root, `jarvis-outside-${process.pid}.webm`) }, {}), /Blocked for safety/, 'recording outside the home folder is refused');
// Recording writes a file: an existing one asks first (in a folder under home, so the check itself passes here).
const recDir = path.join(os.homedir(), `jarvis-browser-record-test-${process.pid}`);
const recPath = path.join(recDir, 'clip.webm');
try {
  fs.mkdirSync(recDir, { recursive: true });
  fs.writeFileSync(recPath, 'old recording');
  allowConfirm = false;
  await assert.rejects(byName.browser_record.execute({ action: 'start', path: recPath }, {}), /Ken said no/);
  allowConfirm = true;
  if (!hasFfmpeg) await assert.rejects(byName.browser_record.execute({ action: 'start', path: recPath }, {}), /FFmpeg/);
  else assert.match(await byName.browser_record.execute({ action: 'start', path: recPath }, {}), /Recording to/);
} finally { fs.rmSync(recDir, { recursive: true, force: true }); }

assert.match(await byName.browser_back.execute({}, {}), /Went back/);
assert.match(await byName.browser_forward.execute({}, {}), /Went forward/);
assert.match(await byName.browser_reload.execute({}, {}), /Reloaded/);
assert.equal(await byName.browser_close.execute({}, {}), 'Closed the automation browser.');
assert.equal(bTools.used, false);
console.log('browser tool tests: passed');

// ---------- createTools wiring, agent permissions, schemas ----------

const baseArgs = { allowActions: false, ui: () => {}, ask: async () => 'yes', openUrl: async () => {}, onCommitments: () => {}, showList: () => {}, fmtWhen: String, commitmentsText: () => '', userName: 'Ken' };
let stubClicks = 0, stubClosed = false;
const stubAdapter = {
  labelFor: (s) => (String(s).replace(/^@/, '') === 'e1' ? 'Delete account' : null),
  click: async () => { stubClicks++; return {}; },
  close: async () => { stubClosed = true; return { closed: true }; },
  open: async () => ({ url: 'https://example.com', title: 'Stub' }),
};
{
  const made = createTools({ ...baseArgs, browser: stubAdapter });
  const names = made.tools.map((t) => t.name);
  for (const n of ALL_BROWSER) assert.ok(names.includes(n), `createTools offers ${n} with an adapter`);
  const click = made.tools.find((t) => t.name === 'browser_click');
  assert.match(await click.execute({ selector: '@e1' }, {}), /Clicked "Delete account"/, 'the chat confirm (ask: yes) covers the risky click');
  assert.equal(stubClicks, 1);
  await made.closeBrowser();
  assert.equal(stubClosed, true, 'closeBrowser reaches the adapter');

  const browserTools = made.tools.filter((t) => t.name.startsWith('browser_'));
  assert.deepEqual(liveDeclarations(browserTools)[0].functionDeclarations.map((d) => d.name), browserTools.map((t) => t.name), 'every browser tool is a Live declaration');
  const formats = [];
  const walk = (node) => { if (Array.isArray(node)) return node.forEach(walk); if (node && typeof node === 'object') for (const [k, v] of Object.entries(node)) { if (k === 'format' && typeof v === 'string') formats.push(v); walk(v); } };
  for (const t of browserTools) walk(resolveToolSchema(t));
  assert.deepEqual(formats, [], 'no browser tool schema uses a string format');

  // Agent permissions: makers get everything, researchers read/follow, operators interact (no eval/debug/record),
  // organizers get none — and every browser tool is somebody's, so none is dead weight.
  const BROWSER_READ = ['browser_open', 'browser_snapshot', 'browser_get', 'browser_back', 'browser_forward', 'browser_reload', 'browser_click', 'browser_wait', 'browser_scroll', 'browser_tab', 'browser_close'];
  const BROWSER_OPERATE = ['browser_open', 'browser_snapshot', 'browser_get', 'browser_click', 'browser_fill', 'browser_type', 'browser_press', 'browser_select', 'browser_wait', 'browser_scroll', 'browser_screenshot', 'browser_tab', 'browser_close'];
  const browserOf = (type) => toolsFor(type, made.tools).map((t) => t.name).filter((n) => n.startsWith('browser_')).sort();
  assert.deepEqual(TYPE_TOOLS.maker.filter((n) => n.startsWith('browser_')).sort(), ALL_BROWSER);
  assert.deepEqual(browserOf('maker'), ALL_BROWSER);
  assert.deepEqual(browserOf('researcher'), [...BROWSER_READ].sort());
  assert.deepEqual(browserOf('organizer'), []);
  assert.deepEqual(browserOf('operator'), [...BROWSER_OPERATE].sort());
  assert.ok(toolsFor('operator', made.tools).some((t) => t.name === 'open') && toolsFor('operator', made.tools).some((t) => t.name === 'take_screenshot'), 'the operator keeps its desktop tools (act_in_app follows the hands helper)');
  for (const n of ALL_BROWSER) assert.ok(!LITE_TOOLS.has(n), `Lite mode excludes ${n}`);
  for (const n of ['browser_open', 'browser_snapshot', 'browser_screenshot', 'browser_accessibility_audit', 'browser_eval', 'browser_record']) assert.ok(SLOW_TOOLS.has(n), `${n} is a slow tool`);
}
{
  // No session asked for: no browser tools (the unit tests above, and Lite). An explicit null stays off even with one.
  assert.ok(!createTools({ ...baseArgs }).tools.some((t) => t.name.startsWith('browser_')));
  assert.ok(!createTools({ ...baseArgs, browser: null, browserSession: 'main' }).tools.some((t) => t.name.startsWith('browser_')));
  const savedEnv = process.env.JARVIS_AGENT_BROWSER;
  process.env.JARVIS_AGENT_BROWSER = 'off';
  try {
    assert.ok(!createTools({ ...baseArgs, browserSession: 'main' }).tools.some((t) => t.name.startsWith('browser_')), 'JARVIS_AGENT_BROWSER=off turns the tools off');
  } finally {
    if (savedEnv === undefined) delete process.env.JARVIS_AGENT_BROWSER; else process.env.JARVIS_AGENT_BROWSER = savedEnv;
  }
  // With a session asked for, the tools are there exactly when the CLI really resolves.
  const available = agentBrowserAvailable();
  assert.equal(createTools({ ...baseArgs, browserSession: 'main' }).tools.some((t) => t.name === 'browser_open'), available);
}
console.log('browser wiring tests: passed');

// ---------- live: the real CLI against a controlled local page ----------

if (['off', '0'].includes(process.env.JARVIS_BROWSER_LIVE ?? '')) {
  console.log('live browser tests: skipped (JARVIS_BROWSER_LIVE)');
} else if (!agentBrowserAvailable()) {
  console.log('live browser tests: skipped (agent-browser not installed)');
} else {
  const page = '<!doctype html><html lang="en"><head><title>Live Test</title></head><body>'
    + '<h1>Live</h1><label>Name <input id="name"></label><button id="greet">Greet</button><div id="out"></div>'
    + '<a href="/next">Next</a><select id="color" aria-label="Color"><option value="red">Red</option><option value="blue">Blue</option></select>'
    + '<script>document.getElementById("greet").onclick = function () { document.getElementById("out").textContent = "Hello " + document.getElementById("name").value; console.log("greeted"); };'
    + 'fetch("/api").then(function (r) { return r.json(); }).then(function (d) { console.log("api", d.ok); }).catch(function () {});</script>'
    + '</body></html>';
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/api')) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true })); }
    else if (req.url.startsWith('/next')) { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<!doctype html><html lang="en"><head><title>Next Page</title></head><body><h1>Next</h1></body></html>'); }
    else if (req.url.startsWith('/favicon.ico')) { res.writeHead(204); res.end(); }
    else { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(page); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const live = createAgentBrowser({ session: `live-test-${process.pid}` });
  let liveOpened = false;
  try {
    await live.open(`${base}/`);
    liveOpened = true;
    assert.equal(await live.get('title'), 'Live Test');
    const liveSnap = await live.snapshot();
    const refByName = (name) => Object.entries(liveSnap.refs).find(([, v]) => v.name === name)?.[0];
    const nameRef = refByName('Name'), greetRef = refByName('Greet');
    assert.ok(nameRef && greetRef, `snapshot refs for Name/Greet: ${JSON.stringify(liveSnap.refs)}`);
    await live.fill(`@${nameRef}`, 'Ada');
    await live.click(`@${greetRef}`);
    await live.wait({ selector: '#out', state: 'visible' });
    assert.equal(await live.get('text', { selector: '#out' }), 'Hello Ada');
    await live.select('#color', ['blue']);
    assert.equal(await live.get('value', { selector: '#color' }), 'blue');
    await live.type('#name', 'Grace', { clear: true });
    assert.equal(await live.get('value', { selector: '#name' }), 'Grace');
    await live.press('Tab');
    await live.scroll({ direction: 'down', amount: 10 });
    assert.equal(await live.eval('document.querySelectorAll("button").length'), 1);
    const liveCons = await live.console();
    assert.ok(liveCons.messages.some((m) => String(m.text).includes('greeted')), JSON.stringify(liveCons.messages));
    assert.deepEqual((await live.errors()).errors, []);
    const liveNet = await live.network();
    assert.ok(liveNet.requests.some((r) => r.url.includes('/api') && r.status === 200), JSON.stringify(liveNet.requests));
    assert.ok(liveNet.requests.every((r) => !('headers' in r)));
    assert.equal(await live.get('attr', { selector: 'a', attribute: 'href' }), '/next');
    assert.equal(await live.get('count', { selector: 'button' }), 1);
    const liveBox = await live.get('box', { selector: '#greet' });
    assert.ok(liveBox.width > 0 && !('lifecycle' in liveBox));
    const liveStyles = await live.get('styles', { selector: '#greet' });
    assert.ok(liveStyles && typeof liveStyles === 'object' && Object.keys(liveStyles).length > 0);
    const liveShot = await live.screenshot();
    assert.ok(fs.statSync(liveShot).size > 0);
    fs.unlinkSync(liveShot);
    const liveTabs = await live.tabs({ action: 'list' });
    assert.ok(liveTabs.tabs.length >= 1);
    const newTab = await live.tabs({ action: 'new', url: `${base}/next` });
    assert.ok(newTab.tabId, JSON.stringify(newTab));
    assert.equal(await live.get('title'), 'Next Page');
    await live.tabs({ action: 'select', tab: 't1' });
    assert.equal(await live.get('title'), 'Live Test');
    await live.tabs({ action: 'close', tab: newTab.tabId });
    await live.reload();
    await live.wait({ load: 'load' });
    await live.open(`${base}/next`);
    assert.equal(await live.get('title'), 'Next Page');
    await live.back();
    assert.equal(await live.get('title'), 'Live Test');
    await live.forward();
    assert.equal(await live.get('title'), 'Next Page');
    await live.open(`${base}/`);
    const liveAudit = await live.a11y({});
    assert.ok(liveAudit.counts.passes > 0, JSON.stringify(liveAudit.counts));
    await assert.rejects(live.click('#nope-not-here-xyz'), /not found/i);
    await assert.rejects(live.wait({ selector: '#never-appears-xyz', timeoutMs: 1500 }), /timed out/i);
    if (!liveHasFfmpeg) {
      await assert.rejects(live.record({ action: 'start', file: path.join(tmp, 'live.webm') }), /FFmpeg/);
    } else {
      const clip = path.join(tmp, 'live.webm');
      await live.record({ action: 'start', file: clip });
      await live.record({ action: 'stop' });
      assert.ok(fs.statSync(clip).size > 0);
      fs.unlinkSync(clip);
    }
    console.log('live browser tests: passed');
  } catch (e) {
    // No Chrome for agent-browser yet (its first open downloads one): the fake-CLI tests above still cover the
    // contract. Once a page has opened, though, a failure is a real failure.
    if (liveOpened) throw e;
    console.log(`live browser tests: skipped (${String(e?.message ?? e).slice(0, 200)})`);
  } finally {
    await live.close().catch(() => {});
    await new Promise((r) => server.close(r));
  }
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log('browser tests: passed');
