// A visible Kali (WSL) terminal on Windows. run_command's normal path is a hidden cmd.exe, so the user never sees the
// command run; this opens a real Kali window in front of them and still brings the output back to the chat (the window
// tees it to a log the sidecar reads). Windows only.
//
// Nothing here types into a terminal window: the command is the one the chat asked for, already checked by
// safety.mjs, and it is handed to bash as a script. The hands helper's terminal rule (HANDS_OFF) stays as it is.
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// What the window prints when the command is over; the sidecar watches the log for it.
export const DONE = '[jarvis: done]';

/** A Windows path as Kali (WSL) sees it: C:\Users\me → /mnt/c/Users/me. A Unix path is already one. */
export function wslPath(p) {
  const s = String(p ?? '').trim();
  const m = /^([a-zA-Z]):[\\/](.*)$/.exec(s);
  if (!m) return s.replace(/\\/g, '/');
  return `/mnt/${m[1].toLowerCase()}/${m[2].replace(/\\/g, '/')}`;
}

// A path as one safe single-quoted bash word (a quote in a folder name can't break out of the script).
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** The script the Kali window runs: the command, its output also to a log, the done marker, then a shell of their own. */
export function kaliScript(command, { cwd = '', log } = {}) {
  const dir = wslPath(cwd);
  return [
    // WSL sets the folder itself (--cd, see runInKaliWindow); this is the fallback for a folder it didn't get.
    dir ? `cd ${q(dir)} 2>/dev/null || cd ~` : 'cd ~',
    '{',
    String(command),
    `} 2>&1 | tee -a ${q(wslPath(log))}`,
    `printf '\\n%s\\n' ${q(DONE)} >> ${q(wslPath(log))}`,
    'echo',
    `echo '— Jarvis ran that. This Kali window is yours. —'`,
    'exec bash -i',
    '',
  ].join('\n');
}

/** Which of `wsl.exe -l -q`'s names is Kali ("kali-linux", "kali"…): null when there is none. */
export function kaliDistro(names) {
  const list = String(names ?? '').replace(/\0/g, '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  return list.find((n) => /kali/i.test(n)) ?? null;
}

let distros = null; // one `wsl -l -q` per sidecar process
function listDistros() {
  if (distros) return distros;
  distros = new Promise((resolve) => {
    execFile('wsl.exe', ['-l', '-q'], { timeout: 15_000, windowsHide: true, encoding: 'buffer' }, (err, out) => {
      const b = Buffer.from(out ?? '');
      // wsl.exe answers in UTF-16LE when a console isn't reading it.
      resolve(err && !b.length ? '' : b.length > 1 && b[1] === 0 ? b.toString('utf16le') : b.toString('utf8'));
    });
  });
  return distros;
}

/**
 * Run `command` in a visible Kali window and wait for its output.
 * → { output, finished, window }; finished is false when it was still running when we stopped waiting (the window
 * keeps going, and the user can watch it there).
 */
export async function runInKaliWindow(command, { cwd = os.homedir(), timeoutMs = 120_000, pollMs = 200 } = {}) {
  const name = kaliDistro(await listDistros());
  if (!name) throw new Error('There is no Kali Linux in WSL, so there is no Kali window to open. Install it (wsl --install -d kali-linux), or run the command in the background instead.');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-kali-'));
  const script = path.join(dir, 'run.sh');
  const log = path.join(dir, 'out.log');
  await fs.writeFile(log, '', 'utf8');
  await fs.writeFile(script, kaliScript(command, { cwd, log }), 'utf8'); // LF: CRLF breaks bash on /mnt/c
  // The window: Windows Terminal where it is installed (it always gets a window of its own, and hands the tab over at
  // once), else wsl.exe, which gets a console of its own because the sidecar has none.
  const wt = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'wt.exe') : '';
  const viaWt = !!wt && existsSync(wt);
  // The folder is set by WSL itself, which resolves it once the drive is really mounted (after a cold start a cd in
  // the script can lose that race). Only for a folder that is there: a stale one would stop the window opening at all.
  const at = existsSync(cwd) && /^[a-zA-Z]:[\\/]/.test(cwd) ? ['--cd', wslPath(cwd)] : [];
  const args = ['-d', name, ...at, '--', 'bash', wslPath(script)];
  const child = viaWt
    ? spawn(wt, ['new-tab', '--title', 'Kali — Jarvis', 'wsl.exe', ...args], { windowsHide: false, stdio: ['ignore', 'ignore', 'pipe'] })
    : spawn('wsl.exe', args, { windowsHide: false, stdio: ['ignore', 'ignore', 'pipe'] });
  let err = '';
  child.stderr?.on('data', (d) => { err += String(d).replace(/\0/g, ''); });
  let gone = null;
  child.on('error', (e) => { gone = e.message; });
  // Windows Terminal hands the tab over and exits 0 straight away: only its failure, or wsl.exe exiting, means the
  // window is gone before the command finished.
  child.on('exit', (code) => { if (!viaWt || code) gone = `The Kali window closed (${code ?? 'no exit code'})`; });
  const started = Date.now();
  for (;;) {
    const text = await fs.readFile(log, 'utf8').catch(() => '');
    const at = text.indexOf(`\n${DONE}\n`);
    if (at >= 0) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      return { output: text.slice(0, at).trim(), finished: true, window: name };
    }
    if (gone) throw new Error(`${gone}${err.trim() ? `: ${err.trim().slice(0, 300)}` : ''}`);
    if (Date.now() - started > timeoutMs) return { output: text.trim(), finished: false, window: name };
    await new Promise((r) => setTimeout(r, pollMs));
  }
}
