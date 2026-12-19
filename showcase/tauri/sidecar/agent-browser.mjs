// Vercel Agent Browser (agent-browser) adapter and tools.
//
// Agent Browser is a CLI that drives an isolated Chrome/Chromium over CDP. Jarvis uses it for web pages that need
// reading, clicking, typing or testing; its own `open` tool still opens links in the user's browser. Every command
// goes through execFile with an argument array (never a shell string), a bounded buffer and a timeout. Sessions are
// per chat/agent (`--session jarvis-…`), so nothing touches the user's normal Chrome profile, cookies or logins.
//
// The CLI's own JSON output is the contract. Only commands verified against agent-browser 0.45.0 are exposed: a11y
// (axe) is there; `react`/`vitals` are not commands in this version, so no tools claim them.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { checkBrowserUrl, checkWrite, isRiskyClick, riskyKind } from './safety.mjs';

const OFF = new Set(['off', '0', 'false', 'no', 'none']);
const MAX_OUTPUT = 2 << 20; // 2 MB: a snapshot/console is bounded before it reaches the model
const DEFAULT_TIMEOUT = 45_000;
const MAX_TEXT = 60_000;
const SECRET_KEY = /^(authorization|proxy-authorization|cookie|set-cookie|password|passwd|secret|token|access_token|refresh_token|id_token|api[-_]?key|apikey|auth|x-api-key|client_secret)$/i;
const SECRET_PARAM = /^(access_token|auth|authorization|api[-_]?key|apikey|code|cookie|id_token|key|password|passwd|refresh_token|secret|session|sig|signature|token)$/i;
const EVAL_SECRET = /document\s*\.\s*cookie|localStorage|sessionStorage|indexedDB|navigator\s*\.\s*credentials|cookieStore|type\s*=\s*['"]?password|input\s*\[\s*type\s*=\s*['"]?password/i;
const SENSITIVE_FIELD = /password|passcode|passwd|credit card|card number|cvv|cvc|security code|ssn|social security|iban|account number|routing number|secret|api key|access token|auth token/i;

/** Strip token-looking values from text that may reach the model or the activity log. */
export function redactText(value) {
  return String(value ?? '')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[redacted token]')
    .replace(/((?:password|passwd|pwd|token|api[_-]?key|secret|authorization|cookie)\s*[=:]\s*)([^\s&;,"'<>]{3,})/gi, '$1[redacted]');
}

/** Recursively hide secret-named fields and token-looking strings in parsed JSON. */
export function redactValue(value, depth = 0) {
  if (depth > 8) return '[too deep]';
  if (typeof value === 'string') return redactText(value);
  if (Array.isArray(value)) return value.map((v) => redactValue(v, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEY.test(k) ? '[redacted]' : redactValue(v, depth + 1);
    return out;
  }
  return value;
}

/** A URL for display: passwords, token query parameters and token fragments never reach the model. */
export function redactUrl(value) {
  try {
    const u = new URL(String(value));
    if (u.username || u.password) { u.username = ''; u.password = ''; }
    for (const [k] of u.searchParams) if (SECRET_PARAM.test(k)) u.searchParams.set(k, '[redacted]');
    if (u.hash && /(?:access_token|auth|api[-_]?key|cookie|password|secret|session|token)/i.test(u.hash)) u.hash = '#[redacted]';
    return u.toString();
  } catch { return redactText(value); }
}

/** `example.com` → https, localhost/IP → http, anything with a scheme is left for the safety check. Host-with-port
 *  spellings (`localhost:3000`, `127.0.0.1:8765`) are checked before the scheme rule, which would otherwise read
 *  `localhost:` as a scheme. */
export function normalizeBrowserUrl(value) {
  const t = String(value ?? '').trim();
  if (!t) return '';
  if (/^\/\//.test(t)) return /^\s*\/\/(?:localhost|127(?:\.\d{1,3}){3}|\[?::1\]?)/i.test(t) ? `http:${t}` : `https:${t}`;
  if (/^(?:localhost|127(?:\.\d{1,3}){3}|\[?::1\]?|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(?:[/?#]\S*)?$/i.test(t)) return `http://${t}`;
  if (/^(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?$/i.test(t)) return `https://${t}`;
  if (/^[a-z0-9][a-z0-9-]*(?::\d+)?(?:[/?#]\S*)?$/i.test(t)) return `http://${t}`;
  if (/^[a-z][a-z0-9+.-]*:/i.test(t)) return t;
  return t;
}

/** Throws the same "Blocked for safety" error the other tools use when a URL isn't a web page. */
export function assertBrowserUrl(value) {
  const v = checkBrowserUrl(value);
  if (v.level === 'block') throw new Error(`Blocked for safety: ${v.reason}`);
}

const nativeName = (root, platform, arch, exists = existsSync) => {
  if (platform !== 'win32') return null;
  for (const a of [...new Set([arch, 'x64', 'arm64'])]) {
    const p = path.join(root, 'bin', `agent-browser-win32-${a}.exe`);
    if (exists(p)) return p;
  }
  return null;
};

/** A .cmd wrapper's native .exe, when npm installed one. Never run the .cmd itself. */
function fromCmd(file, exists) {
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { return null; }
  const m = /"([^"]+?\.exe)"/i.exec(text) ?? /([A-Za-z]:\\[^\r\n"']+?\.exe)/i.exec(text);
  if (!m) return null;
  const exe = m[1].replace(/%~dp0/ig, `${path.dirname(file)}${path.sep}`);
  const abs = path.isAbsolute(exe) ? exe : path.resolve(path.dirname(file), exe);
  return exists(abs) ? { command: abs, prefix: [], source: file } : null;
}

function launcherFrom(file, { platform, execPath, exists }) {
  let abs = path.resolve(String(file));
  if (!exists(abs)) return null;
  if (/\.(?:c|m)?js$/i.test(abs)) return { command: execPath, prefix: [abs], source: file };
  if (platform === 'win32' && /\.(?:cmd|bat)$/i.test(abs)) return fromCmd(abs, exists);
  if (/\.ps1$/i.test(abs)) return null;
  return { command: abs, prefix: [], source: file };
}

/** Find agent-browser without a shell: a native .exe, its Node entry, or a package next to Node/npm. */
export function resolveAgentBrowser({ platform = process.platform, arch = process.arch, execPath = process.execPath, env = process.env, home = os.homedir(), exists = existsSync } = {}) {
  const set = String(env.JARVIS_AGENT_BROWSER ?? '').trim();
  if (OFF.has(set.toLowerCase())) return null;
  if (set) return launcherFrom(set, { platform, execPath, exists });
  if (platform === 'win32' && arch === 'x64') {
    const bundled = path.join(path.dirname(fileURLToPath(import.meta.url)), 'bundled-assets', 'browser', 'agent-browser.exe');
    if (exists(bundled)) return { command: bundled, prefix: [], source: 'bundled' };
  }
  const roots = [];
  const add = (p) => { if (p && !roots.includes(p)) roots.push(p); };
  add(path.join(path.dirname(execPath), 'node_modules', 'agent-browser'));
  if (env.npm_config_prefix) add(path.join(String(env.npm_config_prefix), 'node_modules', 'agent-browser'));
  if (env.APPDATA) add(path.join(String(env.APPDATA), 'npm', 'node_modules', 'agent-browser'));
  add(path.join(home, '.npm-global', 'lib', 'node_modules', 'agent-browser'));
  add('/usr/local/lib/node_modules/agent-browser');
  add('/opt/homebrew/lib/node_modules/agent-browser');
  add('/usr/lib/node_modules/agent-browser');
  for (const root of roots) {
    const native = nativeName(root, platform, arch, exists);
    if (native) return { command: native, prefix: [], source: root };
    const js = path.join(root, 'bin', 'agent-browser.js');
    if (exists(js)) return { command: execPath, prefix: [js], source: root };
  }
  const dirs = String(env.PATH ?? env.Path ?? '').split(path.delimiter);
  for (const raw of dirs) {
    const dir = raw.trim().replace(/^"|"$/g, '');
    if (!dir) continue;
    if (platform === 'win32') {
      const exe = path.join(dir, 'agent-browser.exe');
      if (exists(exe)) return { command: exe, prefix: [], source: dir };
      const cmd = path.join(dir, 'agent-browser.cmd');
      if (exists(cmd)) {
        const found = fromCmd(cmd, exists);
        if (found) return found;
      }
    } else {
      const bin = path.join(dir, 'agent-browser');
      if (exists(bin)) return launcherFrom(bin, { platform, execPath, exists });
    }
  }
  return null;
}

export const agentBrowserAvailable = (opts) => !!resolveAgentBrowser(opts);

/** Locate the app's clean, bundled Chromium, never a user's browser profile. */
export function bundledChromium(root = path.join(path.dirname(fileURLToPath(import.meta.url)), 'bundled-assets', 'playwright')) {
  try {
    for (const name of readdirSync(root).filter((item) => /^chromium-\d+$/.test(item)).sort().reverse()) {
      const exe = path.join(root, name, 'chrome-win64', 'chrome.exe');
      if (existsSync(exe)) return exe;
    }
  } catch {}
  return null;
}

/** A session name the CLI accepts, namespaced so two Jarvis agents can never share a browser. */
export function browserSessionName(id = 'main') {
  const s = String(id ?? '').trim().toLowerCase().replace(/[^a-z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 56);
  return `jarvis-${s || 'main'}`;
}

function parseJsonOutput(stdout) {
  const lines = String(stdout ?? '').replace(/\x1b\[[0-9;]*m/g, '').trim().split(/\r?\n/).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try { return JSON.parse(lines[i]); } catch { /* not the JSON line */ }
  }
  return null;
}

function cleanError(text, fallback) {
  const t = redactText(String(text ?? '')).replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, 500) : fallback;
}

const clip = (text, n = MAX_TEXT) => {
  const t = String(text ?? '');
  return t.length > n ? `${t.slice(0, n)}\n…(${t.length - n} more characters)` : t;
};

const lines = (items, n) => (items.length > n ? [...items.slice(0, n), `…and ${items.length - n} more`] : items);

/**
 * One Agent Browser session. Commands on it are serialized: the model can ask for a click and a snapshot in the same
 * turn, and they must happen in the order it asked. Different agents have different sessions, so they run in parallel.
 * launcher: { command, prefix } from resolveAgentBrowser (tests may pass a fake).
 */
export function createAgentBrowser({ session = 'main', launcher = resolveAgentBrowser(), timeoutMs = DEFAULT_TIMEOUT, maxOutput = MAX_OUTPUT, cwd } = {}) {
  if (!launcher) throw new Error('Agent Browser is not installed. Install it with `npm i -g agent-browser` (or set JARVIS_AGENT_BROWSER), then ask again.');
  const name = browserSessionName(session);
  const refs = new Map();
  let queue = Promise.resolve();
  let used = false;
  let recording = null;
  let lastUrl = null;

  function serial(fn) {
    const mine = queue.then(fn, fn);
    queue = mine.then(() => {}, () => {});
    return mine;
  }

  function runOnce(args, { signal, timeout = timeoutMs } = {}) {
    if (signal?.aborted) return Promise.reject(new Error('That was cancelled.'));
    used = true;
    const full = [...(launcher.prefix ?? []), '--session', name, '--json', ...args];
    return new Promise((resolve, reject) => {
      let done = false;
      const browserExecutable = launcher.source === 'bundled' && !process.env.AGENT_BROWSER_EXECUTABLE_PATH ? bundledChromium() : null;
      const bundledBin = path.join(path.dirname(fileURLToPath(import.meta.url)), 'bundled-assets', 'browser');
      const bundledFfmpeg = launcher.source === 'bundled' && existsSync(path.join(bundledBin, 'ffmpeg.exe'));
      const child = execFile(launcher.command, full, {
        timeout,
        maxBuffer: maxOutput,
        windowsHide: true,
        ...(cwd ? { cwd } : {}),
        env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', ...(browserExecutable ? { AGENT_BROWSER_EXECUTABLE_PATH: browserExecutable } : {}), ...(bundledFfmpeg ? { PATH: `${bundledBin}${path.delimiter}${process.env.PATH ?? ''}` } : {}) },
        ...(signal ? { signal } : {}),
      }, (err, stdout, stderr) => {
        if (done) return;
        done = true;
        const out = String(stdout ?? '');
        const parsed = parseJsonOutput(out);
        if (parsed) {
          if (parsed.success === false) {
            reject(new Error(cleanError(parsed.error ?? parsed.message, 'Agent Browser refused the command.')));
          } else {
            resolve(parsed.data ?? parsed.result ?? {});
          }
          return;
        }
        if (signal?.aborted || err?.name === 'AbortError') return reject(new Error('That was cancelled.'));
        if (err?.code === 'ENOENT') return reject(new Error('Agent Browser is not installed. Install it with `npm i -g agent-browser` (or set JARVIS_AGENT_BROWSER), then ask again.'));
        if (err?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return reject(new Error('Agent Browser returned too much for one call. Narrow the page, snapshot or filter.'));
        const timedOut = err && (err.killed || err.signal === 'SIGTERM');
        if (timedOut) return reject(new Error(`Agent Browser didn't answer within ${Math.round(timeout / 1000)} seconds. It may be waiting for a page, a selector or a download.`));
        const why = cleanError(stderr, cleanError(out, ''));
        reject(new Error(`Agent Browser failed${why ? `: ${why}` : '.'}`));
      });
      child.on('error', (err) => {
        if (done) return;
        done = true;
        if (signal?.aborted || err?.name === 'AbortError') return reject(new Error('That was cancelled.'));
        reject(new Error(err?.code === 'ENOENT'
          ? 'Agent Browser is not installed. Install it with `npm i -g agent-browser` (or set JARVIS_AGENT_BROWSER), then ask again.'
          : `Agent Browser couldn't start: ${cleanError(err?.message, 'unknown error')}`));
      });
    });
  }

  const command = (args, opts) => serial(() => runOnce(args, opts));

  return {
    session: name,
    get used() { return used; },
    get refs() { return new Map(refs); },
    /** The visible name of a snapshot ref, for risky-click and sensitive-field checks. Refs come back as `e1` but are
     *  passed around as `@e1`, so both spellings find the label (a miss here would skip the user's yes). */
    labelFor(selector) { return refs.get(String(selector ?? '').trim().replace(/^@/, ''))?.name ?? null; },

    async open(url, { newTab = false, signal } = {}) {
      const clean = normalizeBrowserUrl(url);
      if (clean) assertBrowserUrl(clean);
      if (newTab) {
        const d = await command(['tab', 'new', ...(clean ? [clean] : [])], { signal, timeout: 60_000 });
        lastUrl = d.url ?? clean ?? lastUrl;
        return { url: lastUrl, title: d.title ?? null, tabId: d.tabId ?? null };
      }
      const d = await command(['open', ...(clean ? [clean] : [])], { signal, timeout: 60_000 });
      if (clean && d.url && !/^https?:/i.test(String(d.url))) throw new Error(`The page ended up at ${redactUrl(d.url)}, which isn't a web page, so it isn't being used.`);
      lastUrl = d.url ?? clean ?? lastUrl;
      return { url: lastUrl, title: d.title ?? null, tabId: d.tabId ?? null };
    },

    back({ signal } = {}) { return command(['back'], { signal }).then((d) => ({ ...d, url: d.url ?? lastUrl })); },
    forward({ signal } = {}) { return command(['forward'], { signal }).then((d) => ({ ...d, url: d.url ?? lastUrl })); },
    reload({ signal } = {}) { return command(['reload'], { signal }).then((d) => ({ ...d, url: d.url ?? lastUrl })); },

    async snapshot({ interactive = true, selector, depth, compact, urls, signal } = {}) {
      const args = ['snapshot'];
      if (interactive) args.push('-i');
      if (selector) args.push('-s', selector);
      if (depth != null) args.push('--depth', String(depth));
      if (compact) args.push('--compact');
      if (urls) args.push('--urls');
      const d = await command(args, { signal, timeout: 60_000 });
      refs.clear();
      for (const [ref, info] of Object.entries(d.refs ?? {})) refs.set(ref, info);
      if (d.origin) lastUrl = d.origin;
      return { origin: d.origin ? redactUrl(d.origin) : null, snapshot: redactText(d.snapshot ?? ''), refs: d.refs ?? {}, removedRefs: d.removedRefs ?? [] };
    },

    async get(what, { selector, attribute, signal } = {}) {
      const args = ['get', what];
      if (selector) args.push(selector);
      if (attribute) args.push(attribute);
      const d = await command(args, { signal, timeout: 30_000 });
      if (what === 'title') return redactText(d.title ?? '');
      if (what === 'url') return redactUrl(d.url ?? lastUrl ?? '');
      if (what === 'text') return clip(redactText(d.text ?? ''));
      if (what === 'html') return clip(redactText(d.html ?? ''));
      if (what === 'value') return redactText(d.value ?? '');
      if (what === 'attr') return redactText(d.value ?? d.attribute ?? d.attr ?? '');
      if (what === 'count') return d.count ?? 0;
      // The CLI adds a `lifecycle` block to every reply; it says how the daemon reused its browser, which the model
      // doesn't need and which would crowd out the box/styles it asked for.
      const { lifecycle: _lifecycle, ...own } = d;
      if (what === 'box') return own;
      if (what === 'styles') return d.styles ?? own;
      return redactValue(d);
    },

    async click(selector, { button, modifiers = [], newTab = false, signal } = {}) {
      const args = ['click', selector];
      if (button && button !== 'left') args.push('--button', button);
      if (modifiers.length) args.push('--modifiers', modifiers.join(','));
      if (newTab) args.push('--new-tab');
      return command(args, { signal });
    },

    fill(selector, text, { signal } = {}) { return command(['fill', selector, '--', String(text)], { signal }); },
    type(selector, text, { clear = false, delay, signal } = {}) {
      const args = ['type', selector];
      if (clear) args.push('--clear');
      if (delay != null) args.push('--delay', String(delay));
      args.push('--', String(text));
      return command(args, { signal });
    },
    press(key, { signal } = {}) { return command(['press', key], { signal }); },
    select(selector, values, { by, signal } = {}) {
      const args = ['select', selector];
      if (by) args.push('--by', by);
      args.push('--', ...values.map(String));
      return command(args, { signal });
    },

    async wait({ selector, ms, state, text, url, load, fn, timeoutMs: waitTimeout, signal } = {}) {
      const args = ['wait'];
      if (selector) args.push(selector);
      else if (ms != null) args.push(String(ms));
      if (state) args.push('--state', state);
      if (text) args.push('--text', text);
      if (url) args.push('--url', url);
      if (load) args.push('--load', load);
      if (fn) args.push('--fn', fn);
      if (waitTimeout != null) args.push('--timeout', String(waitTimeout));
      const timeout = Math.max(timeoutMs, Math.min((waitTimeout ?? 30_000) + 10_000, 120_000));
      return command(args, { signal, timeout });
    },

    scroll({ direction = 'down', amount, selector, signal } = {}) {
      const args = ['scroll', direction];
      if (amount != null) args.push(String(amount));
      if (selector) args.push('--selector', selector);
      return command(args, { signal });
    },

    async eval(script, { signal } = {}) {
      if (EVAL_SECRET.test(String(script))) throw new Error("I don't read cookies, stored sign-in data, credentials or password fields from the page.");
      const d = await command(['eval', '-b', Buffer.from(String(script)).toString('base64')], { signal, timeout: 60_000 });
      return redactValue(d.result);
    },

    async console({ clear = false, signal } = {}) {
      const d = await command(['console', ...(clear ? ['--clear'] : [])], { signal, timeout: 30_000 });
      return { messages: redactValue(d.messages ?? []), cleared: clear };
    },
    async errors({ clear = false, signal } = {}) {
      const d = await command(['errors', ...(clear ? ['--clear'] : [])], { signal, timeout: 30_000 });
      return { errors: redactValue(d.errors ?? []), cleared: clear };
    },
    async network({ filter, type, method, status, clear = false, signal } = {}) {
      const args = ['network', 'requests'];
      if (filter) args.push('--filter', filter);
      if (type) args.push('--type', type);
      if (method) args.push('--method', method);
      if (status) args.push('--status', status);
      if (clear) args.push('--clear');
      const d = await command(args, { signal, timeout: 45_000 });
      const requests = (d.requests ?? []).map((r) => ({
        method: r.method ?? '', status: r.status ?? 0, resourceType: r.resourceType ?? '', mimeType: r.mimeType ?? '',
        url: redactUrl(r.url ?? ''), requestId: r.requestId ?? null, timestamp: r.timestamp ?? null,
      }));
      return { requests, cleared: clear };
    },

    async screenshot({ full = false, selector, signal } = {}) {
      const file = path.join(os.tmpdir(), `jarvis-browser-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`);
      const args = ['screenshot'];
      if (full) args.push('--full');
      if (selector) args.push(selector);
      args.push('--screenshot-format', 'jpeg', '--screenshot-quality', '80', file);
      const d = await command(args, { signal, timeout: 60_000 });
      return path.resolve(d.path ?? file);
    },

    async tabs({ action = 'list', tab, url, label, signal } = {}) {
      if (action === 'new') {
        const clean = normalizeBrowserUrl(url);
        if (clean) assertBrowserUrl(clean);
        const args = ['tab', 'new'];
        if (label) args.push('--label', label);
        if (clean) args.push(clean);
        return command(args, { signal, timeout: 60_000 });
      }
      if (action === 'select') return command(['tab', String(tab)], { signal, timeout: 45_000 });
      if (action === 'close') return command(['tab', 'close', ...(tab ? [String(tab)] : [])], { signal, timeout: 45_000 });
      return command(['tab', 'list'], { signal, timeout: 30_000 });
    },

    async a11y({ tags, selector, signal } = {}) {
      const args = ['a11y'];
      if (tags) args.push('--tags', tags);
      if (selector) args.push('--selector', selector);
      const d = await command(args, { signal, timeout: 90_000 });
      return {
        axeVersion: d.axeVersion ?? null, url: d.url ? redactUrl(d.url) : null,
        counts: d.counts ?? {}, violations: redactValue(d.violations ?? []), incomplete: redactValue(d.incomplete ?? []),
      };
    },

    async record({ action = 'start', file, fps, cursor = false, url, signal } = {}) {
      if (action === 'stop') {
        const d = await command(['record', 'stop'], { signal, timeout: 30_000 });
        const saved = recording;
        recording = null;
        return { ...d, path: saved ?? d.path ?? null };
      }
      if (!file) throw new Error('Recording needs a path ending in .webm or .mp4.');
      if (!/\.(?:webm|mp4)$/i.test(file)) throw new Error('Recording needs a path ending in .webm or .mp4.');
      const clean = normalizeBrowserUrl(url);
      if (clean) assertBrowserUrl(clean);
      const packagedFfmpeg = path.join(path.dirname(fileURLToPath(import.meta.url)), 'bundled-assets', 'browser', 'ffmpeg.exe');
      const ffmpeg = launcher.source === 'bundled' && existsSync(packagedFfmpeg) ? packagedFfmpeg : 'ffmpeg';
      const ok = await new Promise((resolve) => execFile(ffmpeg, ['-version'], { timeout: 5_000, windowsHide: true }, (err, stdout) => resolve(!err && /ffmpeg version/i.test(String(stdout ?? '')))));
      if (!ok) throw new Error("Recording needs FFmpeg on PATH (with libvpx and libx264). Install it, then ask again; everything else in the browser works without it.");
      const args = ['record', 'start', file];
      if (clean) args.push(clean);
      if (fps != null) args.push('--fps', String(fps));
      if (cursor) args.push('--cursor');
      const d = await command(args, { signal, timeout: 30_000 });
      recording = d.path ?? file;
      return { ...d, path: recording };
    },

    async close({ signal } = {}) {
      if (!used) { refs.clear(); return { closed: false }; }
      try {
        const d = await command(['close'], { signal, timeout: 20_000 });
        return { ...d, closed: d.closed ?? true };
      } finally {
        used = false;
        refs.clear();
        recording = null;
        lastUrl = null;
      }
    },
  };
}

const clipText = (text, n = MAX_TEXT) => clip(text, n);
const pretty = (v) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2));

/**
 * The tools the model sees. browser: an adapter from createAgentBrowser (or a fake in tests). confirm: the chat's
 * yes/no (risky clicks and password/payment fields). allowActions: on for recording a file.
 */
export function createBrowserTools({ browser, confirm = async () => true, userName = 'The user', allowActions = () => true, workdir = os.homedir() } = {}) {
  if (!browser) return [];
  const ask = (q, ctx) => (typeof confirm === 'function' ? confirm(q, ctx) : true);
  const labelOf = (selector) => browser.labelFor?.(selector) ?? null;
  const riskyClick = (selector) => {
    const label = labelOf(selector) ?? String(selector ?? '');
    return isRiskyClick(label) ? { label, kind: riskyKind(label) } : null;
  };
  const sensitive = (selector) => {
    const label = labelOf(selector) ?? '';
    return SENSITIVE_FIELD.test(`${selector ?? ''} ${label}`);
  };
  const needConfirm = async (q, ctx) => {
    if (!(await ask(q, ctx))) throw new Error(`${userName} said no, so nothing was typed or clicked.`);
  };
  const actionsOff = 'File edits and commands are switched off. Tell the user to turn on "Allow File Edits & Commands" in the menu if they want this.';
  const canAct = () => (typeof allowActions === 'function' ? allowActions() : !!allowActions);

  return [
    {
      name: 'browser_open',
      description: 'Open a web page in the automation browser: a separate, isolated Chromium that never touches the user\'s own Chrome profile, cookies or logins. Use this when you need to read, click, fill in, test or debug a site. To just show the user a page, use open (their browser) instead. Leaves out https:// for plain addresses; http and https only.',
      parameters: z.object({ url: z.string().max(4000).optional(), new_tab: z.boolean().optional() }),
      executionMode: 'sequential',
      execute: async ({ url, new_tab }, ctx) => {
        const r = await browser.open(url, { newTab: new_tab, signal: ctx?.signal });
        if (!url) return 'Started the automation browser.';
        return `Opened ${r.title ? `"${r.title}"` : 'the page'}${r.url ? ` (${redactUrl(r.url)})` : ''}.`;
      },
    },
    {
      name: 'browser_back', description: 'Go back one page in the automation browser.',
      parameters: z.object({}), executionMode: 'sequential',
      execute: async (_args, ctx) => {
        const r = await browser.back({ signal: ctx?.signal });
        return `Went back${r.url ? ` to ${redactUrl(r.url)}` : ''}.`;
      },
    },
    {
      name: 'browser_forward', description: 'Go forward one page in the automation browser.',
      parameters: z.object({}), executionMode: 'sequential',
      execute: async (_args, ctx) => {
        const r = await browser.forward({ signal: ctx?.signal });
        return `Went forward${r.url ? ` to ${redactUrl(r.url)}` : ''}.`;
      },
    },
    {
      name: 'browser_reload', description: 'Reload the current page in the automation browser.',
      parameters: z.object({}), executionMode: 'sequential',
      execute: async (_args, ctx) => {
        const r = await browser.reload({ signal: ctx?.signal });
        return `Reloaded${r.url ? ` ${redactUrl(r.url)}` : ' the page'}.`;
      },
    },
    {
      name: 'browser_snapshot',
      description: 'List the page\'s elements with refs (@e1, @e2…) for browser_click, browser_fill and browser_select. Interactive elements only by default. Call this before clicking or filling by ref, and again after a navigation or a page change: old refs go stale. For all text/structure instead, use full: true (or browser_get with what "text").',
      parameters: z.object({ interactive: z.boolean().optional(), full: z.boolean().optional(), selector: z.string().max(500).optional(), depth: z.number().int().min(0).max(50).optional(), compact: z.boolean().optional(), urls: z.boolean().optional() }),
      executionMode: 'sequential',
      execute: async ({ interactive = true, full, selector, depth, compact, urls }, ctx) => {
        const r = await browser.snapshot({ interactive: full ? false : interactive, selector, depth, compact, urls, signal: ctx?.signal });
        if (!r.snapshot) return `Page${r.origin ? ` ${r.origin}` : ''} has no interactive elements. Use browser_get with what "text" and selector "body" to read it.`;
        const removed = r.removedRefs?.length ? `\n${r.removedRefs.length} ref${r.removedRefs.length === 1 ? '' : 's'} went away.` : '';
        return `${r.origin ? `Page: ${r.origin}\n` : ''}${clipText(r.snapshot, 45_000)}${removed}`;
      },
    },
    {
      name: 'browser_get',
      description: 'Read from the page: what "title", "url", "text", "html", "value", "attr", "count", "box" or "styles". selector is required for everything except title/url (e.g. "body", "#main", or @e1 from browser_snapshot); attr also needs attribute. Text and HTML are clipped; pass a selector to keep them small.',
      parameters: z.object({ what: z.enum(['title', 'url', 'text', 'html', 'value', 'attr', 'count', 'box', 'styles']), selector: z.string().max(500).optional(), attribute: z.string().max(100).optional() }),
      executionMode: 'sequential',
      execute: async ({ what, selector, attribute }, ctx) => {
        if (what !== 'title' && what !== 'url' && !selector) throw new Error(`browser_get ${what} needs a selector (like "body" or @e1).`);
        if (what === 'attr' && !attribute) throw new Error('browser_get attr needs the attribute name (like "href").');
        if (what === 'value' && sensitive(selector)) throw new Error("I don't read password or payment fields.");
        const v = await browser.get(what, { selector, attribute, signal: ctx?.signal });
        if (v == null || v === '') return `Nothing found${selector ? ` for ${selector}` : ''}.`;
        return clipText(typeof v === 'string' ? v : pretty(v), 30_000);
      },
    },
    {
      name: 'browser_click',
      description: 'Click an element in the automation browser, by @ref from browser_snapshot or a CSS/text selector. Clicks on delete, pay, send, sign-out and similar buttons ask the user first. A click can navigate or change the page: call browser_snapshot again before using old refs.',
      parameters: z.object({ selector: z.string().min(1).max(500), button: z.enum(['left', 'right', 'middle', 'back', 'forward']).optional(), modifiers: z.array(z.enum(['alt', 'control', 'meta', 'shift'])).max(4).optional(), new_tab: z.boolean().optional() }),
      executionMode: 'sequential',
      execute: async ({ selector, button, modifiers, new_tab }, ctx) => {
        const risky = riskyClick(selector);
        if (risky) await needConfirm(`Click "${risky.label}" in the automation browser? It could delete, pay, send or sign out.`, ctx);
        const r = await browser.click(selector, { button, modifiers, newTab: new_tab, signal: ctx?.signal });
        return `Clicked ${risky?.label ? `"${risky.label}"` : selector}${r?.url ? `; now on ${redactUrl(r.url)}` : ''}.`;
      },
    },
    {
      name: 'browser_fill',
      description: 'Replace the text in a field (by @ref from browser_snapshot or a CSS selector). It checks the field took it. One field per call; for a search box, filling and then browser_press "Enter" is usually enough. Passwords and payment fields ask the user first.',
      parameters: z.object({ selector: z.string().min(1).max(500), text: z.string().max(8000) }),
      executionMode: 'sequential',
      execute: async ({ selector, text }, ctx) => {
        if (sensitive(selector)) await needConfirm(`Fill the "${labelOf(selector) ?? selector}" field in the automation browser? It looks like a password or payment field.`, ctx);
        await browser.fill(selector, text, { signal: ctx?.signal });
        return `Filled ${labelOf(selector) ?? selector} (text not shown).`;
      },
    },
    {
      name: 'browser_type',
      description: 'Type text into a field without replacing what is there, by @ref from browser_snapshot or a CSS selector. clear: true replaces it first. Passwords and payment fields ask the user first.',
      parameters: z.object({ selector: z.string().min(1).max(500), text: z.string().max(8000), clear: z.boolean().optional(), delay: z.number().int().min(0).max(1000).optional() }),
      executionMode: 'sequential',
      execute: async ({ selector, text, clear, delay }, ctx) => {
        if (sensitive(selector)) await needConfirm(`Type into the "${labelOf(selector) ?? selector}" field in the automation browser? It looks like a password or payment field.`, ctx);
        await browser.type(selector, text, { clear, delay, signal: ctx?.signal });
        return `Typed into ${labelOf(selector) ?? selector} (text not shown).`;
      },
    },
    {
      name: 'browser_press',
      description: 'Press one key or chord in the automation browser: Enter, Tab, Escape, Control+a, Shift+Tab and so on.',
      parameters: z.object({ key: z.string().min(1).max(60) }), executionMode: 'sequential',
      execute: async ({ key }, ctx) => { await browser.press(key, { signal: ctx?.signal }); return `Pressed ${key}.`; },
    },
    {
      name: 'browser_select',
      description: 'Choose one or more options in a dropdown by value (default) or visible label, by @ref from browser_snapshot or a CSS selector.',
      parameters: z.object({ selector: z.string().min(1).max(500), values: z.array(z.string().max(200)).min(1).max(20), by: z.enum(['value', 'label']).optional() }),
      executionMode: 'sequential',
      execute: async ({ selector, values, by }, ctx) => {
        await browser.select(selector, values, { by, signal: ctx?.signal });
        return `Selected ${values.map((v) => `"${v}"`).join(', ')} in ${labelOf(selector) ?? selector}.`;
      },
    },
    {
      name: 'browser_wait',
      description: 'Wait for a selector (optionally visible/attached/hidden/detached), milliseconds (ms), text, URL pattern, load state (load, domcontentloaded, networkidle), or a page function (fn). Use after an action that loads content, instead of guessing with screenshots.',
      parameters: z.object({ selector: z.string().max(500).optional(), ms: z.number().int().min(0).max(30_000).optional(), state: z.enum(['visible', 'attached', 'hidden', 'detached']).optional(), text: z.string().max(500).optional(), url: z.string().max(500).optional(), load: z.enum(['load', 'domcontentloaded', 'networkidle']).optional(), fn: z.string().max(4000).optional(), timeout_ms: z.number().int().min(0).max(120_000).optional() }),
      executionMode: 'sequential',
      execute: async (args, ctx) => {
        if (!args.selector && args.ms == null && !args.text && !args.url && !args.load && !args.fn) throw new Error('browser_wait needs a selector, ms, text, url, load or fn to wait for.');
        await browser.wait({ ...args, timeoutMs: args.timeout_ms, signal: ctx?.signal });
        if (args.selector) return `Waited for ${args.selector}${args.state ? ` (${args.state})` : ''}.`;
        if (args.ms != null) return `Waited ${args.ms} ms.`;
        if (args.text) return `Waited for the text "${args.text}".`;
        if (args.url) return `Waited for the URL ${args.url}.`;
        if (args.load) return `Waited for ${args.load}.`;
        return 'Waited for the page function.';
      },
    },
    {
      name: 'browser_scroll',
      description: 'Scroll the page (or one element, with selector) down, up, left or right by an amount in pixels. Pages that load more as you scroll need this before another snapshot.',
      parameters: z.object({ direction: z.enum(['down', 'up', 'left', 'right']).optional(), amount: z.number().int().min(0).max(10_000).optional(), selector: z.string().max(500).optional() }),
      executionMode: 'sequential',
      execute: async ({ direction = 'down', amount, selector }, ctx) => {
        await browser.scroll({ direction, amount, selector, signal: ctx?.signal });
        return `Scrolled ${direction}${amount != null ? ` ${amount} px` : ''}${selector ? ` in ${selector}` : ''}.`;
      },
    },
    {
      name: 'browser_eval',
      description: 'Run JavaScript in the page for testing and debugging (returns the result). It cannot read cookies, localStorage/sessionStorage, credentials or password fields. Use browser_get first for simple reads.',
      parameters: z.object({ script: z.string().min(1).max(20_000) }), executionMode: 'sequential',
      execute: async ({ script }, ctx) => {
        const v = await browser.eval(script, { signal: ctx?.signal });
        if (v === undefined) return 'undefined';
        return clipText(typeof v === 'string' ? v : pretty(v), 30_000);
      },
    },
    {
      name: 'browser_console',
      description: 'Read the page\'s console messages (type and text). clear: true empties the log after reading. Token-like values are redacted.',
      parameters: z.object({ clear: z.boolean().optional() }), executionMode: 'sequential',
      execute: async ({ clear }, ctx) => {
        const r = await browser.console({ clear, signal: ctx?.signal });
        if (!r.messages.length) return clear ? 'Console cleared. It had no messages.' : 'No console messages.';
        const out = lines(r.messages.map((m) => `[${m.type ?? 'log'}] ${redactText(m.text ?? (m.args ?? []).map((a) => a?.value ?? '').join(' '))}`), 100);
        return `${out.join('\n')}${clear ? '\n(cleared)' : ''}`;
      },
    },
    {
      name: 'browser_errors',
      description: 'Read the page\'s JavaScript errors. clear: true empties the log after reading. Token-like values are redacted.',
      parameters: z.object({ clear: z.boolean().optional() }), executionMode: 'sequential',
      execute: async ({ clear }, ctx) => {
        const r = await browser.errors({ clear, signal: ctx?.signal });
        if (!r.errors.length) return clear ? 'Errors cleared. There were none.' : 'No page errors.';
        const out = lines(r.errors.map((e) => redactText(e.message ?? e.text ?? String(e))), 50);
        return `${out.join('\n')}${clear ? '\n(cleared)' : ''}`;
      },
    },
    {
      name: 'browser_network',
      description: 'List the page\'s network requests (method, status, type and URL). Headers, cookies and auth tokens are left out. filter is a URL substring; type/method/status narrow it (type "xhr,fetch", status "2xx" or "500"). clear: true empties the log.',
      parameters: z.object({ filter: z.string().max(500).optional(), type: z.string().max(100).optional(), method: z.string().max(20).optional(), status: z.string().max(20).optional(), clear: z.boolean().optional() }),
      executionMode: 'sequential',
      execute: async ({ filter, type, method, status, clear }, ctx) => {
        const r = await browser.network({ filter, type, method, status, clear, signal: ctx?.signal });
        if (!r.requests.length) return clear ? 'Network log cleared. It had no requests.' : 'No network requests.';
        const out = r.requests.map((q) => `${q.method} ${q.status} ${q.resourceType || q.mimeType || 'request'} ${q.url}`);
        return `${lines(out, 120).join('\n')}${clear ? '\n(cleared)' : ''}`;
      },
    },
    {
      name: 'browser_screenshot',
      description: 'Take a screenshot of the automation browser\'s page (full page or one selector) and look at it. For the user\'s screen, use take_screenshot instead. Use this to check visual layout or something a snapshot cannot describe.',
      parameters: z.object({ full: z.boolean().optional(), selector: z.string().max(500).optional() }),
      executionMode: 'sequential',
      execute: async ({ full, selector }, ctx) => {
        const file = await browser.screenshot({ full, selector, signal: ctx?.signal });
        try {
          const data = (await fs.readFile(file)).toString('base64');
          return { content: [{ type: 'text', text: `Screenshot of the automation browser page${selector ? ` (${selector})` : ''}${full ? ', full page' : ''}.` }, { type: 'image', mediaType: 'image/jpeg', data }] };
        } finally { await fs.unlink(file).catch(() => {}); }
      },
    },
    {
      name: 'browser_tab',
      description: 'Manage the automation browser\'s tabs: list them, open a new one (with an optional URL and label), switch to one (tab id or label), or close one (no tab closes the active one).',
      parameters: z.object({ action: z.enum(['list', 'new', 'select', 'close']), tab: z.string().max(200).optional(), url: z.string().max(4000).optional(), label: z.string().max(80).optional() }),
      executionMode: 'sequential',
      execute: async ({ action, tab, url, label }, ctx) => {
        if (action === 'select' && !tab) throw new Error('browser_tab select needs the tab id or label from browser_tab list.');
        const r = await browser.tabs({ action, tab, url, label, signal: ctx?.signal });
        if (action === 'list') {
          const tabs = r.tabs ?? [];
          if (!tabs.length) return 'No tabs open.';
          return tabs.map((t) => `${t.tabId}${t.active ? ' (active)' : ''}${t.label ? ` [${t.label}]` : ''} ${t.title || t.url || ''}${t.url ? ` — ${redactUrl(t.url)}` : ''}`).join('\n');
        }
        if (action === 'new') return `Opened tab ${r.tabId ?? ''}${r.title ? `: ${r.title}` : ''}${r.url ? ` — ${redactUrl(r.url)}` : ''}.`;
        if (action === 'select') return `Switched to tab ${r.tabId ?? tab}${r.title ? `: ${r.title}` : ''}.`;
        return `Closed ${r.tabId ? `tab ${r.tabId}` : 'the active tab'}.`;
      },
    },
    {
      name: 'browser_accessibility_audit',
      description: 'Run an axe accessibility audit on the current page (WCAG rules). Returns violation counts and the first few violations with their target selectors. tags narrows the rule set (e.g. "wcag2a,wcag2aa"); selector audits one part of the page.',
      parameters: z.object({ tags: z.string().max(300).optional(), selector: z.string().max(500).optional() }),
      executionMode: 'sequential',
      execute: async ({ tags, selector }, ctx) => {
        const r = await browser.a11y({ tags, selector, signal: ctx?.signal });
        const c = r.counts ?? {};
        const head = `Accessibility audit${r.axeVersion ? ` (axe ${r.axeVersion})` : ''}: ${c.violations ?? 0} violation${c.violations === 1 ? '' : 's'}, ${c.passes ?? 0} passes, ${c.incomplete ?? 0} incomplete.`;
        if (!r.violations?.length) return `${head}\nNo violations found.`;
        const out = r.violations.slice(0, 12).map((v) => {
          const nodes = (v.nodes ?? []).slice(0, 3).map((n) => (n.target ?? []).join(' ') || n.html || '').filter(Boolean);
          return `- [${v.impact ?? 'unknown'}] ${v.id ?? v.help ?? 'rule'}: ${v.help ?? ''}${v.nodeCount ? ` (${v.nodeCount} node${v.nodeCount === 1 ? '' : 's'})` : ''}${nodes.length ? `\n  ${nodes.join('\n  ')}` : ''}`;
        });
        return `${head}\n${out.join('\n')}${r.violations.length > 12 ? `\n…and ${r.violations.length - 12} more violations.` : ''}`;
      },
    },
    {
      name: 'browser_record',
      description: 'Record the automation browser page to a video (webm or mp4), for a demo or a bug report. start needs path (relative paths are from your working folder); stop saves it. Needs FFmpeg installed; everything else works without it.',
      parameters: z.object({ action: z.enum(['start', 'stop']), path: z.string().max(1000).optional(), fps: z.number().int().min(1).max(60).optional(), cursor: z.boolean().optional(), url: z.string().max(4000).optional() }),
      executionMode: 'sequential',
      execute: async ({ action, path: p, fps, cursor, url }, ctx) => {
        if (!canAct()) throw new Error(actionsOff);
        if (action === 'start') {
          if (!p) throw new Error('browser_record start needs a path ending in .webm or .mp4.');
          const file = path.isAbsolute(p) || /^[a-z]:[\\/]/i.test(p) ? p : path.resolve(workdir, p);
          if (!/\.(?:webm|mp4)$/i.test(file)) throw new Error('browser_record start needs a path ending in .webm or .mp4.');
          // Recording writes a file, so it goes through the same write rules as write_file (inside home; an
          // existing recording outside the working folder asks first).
          const verdict = checkWrite(file, os.homedir(), { exists: existsSync(file), own: workdir });
          if (verdict.level === 'block') throw new Error(`Blocked for safety: ${verdict.reason}`);
          if (verdict.level === 'ask') await needConfirm(`Record over ${file} in the automation browser?`, ctx);
          await fs.mkdir(path.dirname(file), { recursive: true });
          const r = await browser.record({ action, file, fps, cursor, url, signal: ctx?.signal });
          return `Recording to ${r.path ?? file}. Call browser_record stop when done.`;
        }
        const r = await browser.record({ action: 'stop', signal: ctx?.signal });
        return `Recording saved to ${r.path ?? 'the requested file'}.`;
      },
    },
    {
      name: 'browser_close',
      description: 'Close this automation browser session and free its memory. Use when the browser work is done; the next browser_open starts a fresh session.',
      parameters: z.object({}), executionMode: 'sequential',
      execute: async (_args, ctx) => { await browser.close({ signal: ctx?.signal }); return 'Closed the automation browser.'; },
    },
  ];
}
