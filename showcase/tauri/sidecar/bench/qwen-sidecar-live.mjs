// Real provider, isolated synthetic data. Never prints credentials, prompts, or response text.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { openAuth } from '../providers.mjs';
import { runtimeIdOf, saveCustomCredential, storageKeyOf } from '../custommodels.mjs';

const realHome = os.homedir();
const settings = JSON.parse(fs.readFileSync(path.join(realHome, 'Jarvis', 'Data', 'settings.json'), 'utf8'));
const entry = settings.customModels?.find((e) => e.id === 'qwen3-8-27b-uncensored');
if (!entry || entry.modelId !== 'inferway/qwen3.8-27b-uncensored' || new URL(entry.baseUrl).protocol !== 'https:') throw Error('Expected Qwen endpoint is unavailable');
const credential = await openAuth().getCredentials(storageKeyOf(entry));
const key = credential?.apiKey ?? credential?.accessToken;
if (!key) throw Error('Qwen credential is unavailable');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-qwen-isolated-'));
const data = path.join(root, 'data'), version = '0.0.0-qwen-test';
const settingsDir = path.join(data, 'Jarvis', 'Data');
const sidecar = process.env.JARVIS_SMOKE_SIDECAR || path.dirname(fileURLToPath(new URL('../sidekick.mjs', import.meta.url)));
const semanticTest = process.argv.includes('--semantic');
const memoryTest = process.argv.includes('--memory') || semanticTest;
let child;
try {
  fs.mkdirSync(settingsDir, { recursive: true });
  fs.mkdirSync(path.join(root, '.gg'), { recursive: true });
  const auth = openAuth(path.join(root, '.gg', 'auth.json'));
  await saveCustomCredential(auth, entry, key);
  fs.writeFileSync(path.join(settingsDir, 'settings.json'), JSON.stringify({ onboarded: true, setupVersion: 2, introDone: true, seenVersion: version, provider: 'local', model: runtimeIdOf(entry), customModels: [entry], voice: false, replies: 'text', autoListen: false, wakeWord: false, allowActions: false, learnSkills: false, tokenOpt: true, tokenProfile: 'balanced' }));
  fs.writeFileSync(path.join(settingsDir, 'memory.json'), JSON.stringify({ version: 1, commitments: [], facts: [] }));
  if (memoryTest) {
    const sessionDir = path.join(settingsDir, 'sessions'); fs.mkdirSync(sessionDir, { recursive: true });
    const messages = [{ role: 'user', content: semanticTest ? 'The presentation is saved at K:\\talks\\launch.pptx.' : 'The lighthouse project folders are blue.' }, { role: 'assistant', content: 'Understood.' }, ...Array.from({ length: 9 }, (_, i) => [{ role: 'user', content: `Discuss unrelated subject ${i}.` }, { role: 'assistant', content: 'Done.' }]).flat()];
    fs.writeFileSync(path.join(sessionDir, '20991231-235959-abcdef.json'), JSON.stringify({ version: 1, id: '20991231-235959-abcdef', startedAt: Date.now(), lastActiveAt: Date.now(), provider: 'local', model: runtimeIdOf(entry), messages }));
  }
  const env = { ...process.env, HOME: root, USERPROFILE: root, JARVIS_DATA_DIR: data, JARVIS_VERSION: version, JARVIS_BG: '1', JARVIS_USAGE: '1', JARVIS_TOKEN_OPT: '1', JARVIS_CONTEXT_V2: '1' };
  for (const k of Object.keys(env)) if (/_API_KEY$|^JARVIS_HANDS$|^JARVIS_FAKE_AGENT$|^JARVIS_SWARM$|^JARVIS_CONTINUOUS_LEARNING$/.test(k)) delete env[k];
  child = spawn(process.execPath, [path.join(sidecar, 'sidekick.mjs')], { cwd: sidecar, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let buffer = '', errorText = '';
  const events = [];
  child.stderr.on('data', (d) => { errorText += d; });
  child.stdout.on('data', (d) => { buffer += d; let i; while ((i = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, i); buffer = buffer.slice(i + 1); try { events.push(JSON.parse(line)); } catch {} } });
  const waitFor = async (predicate, start = 0, ms = 90000) => { const end = Date.now() + ms; while (Date.now() < end) { const found = events.slice(start).find(predicate); if (found) return found; if (child.exitCode != null) throw Error('Sidecar exited before test completed'); await sleep(50); } throw Error('Timed out waiting for sidecar event'); };
  await waitFor((m) => m.type === 'voice_config' || m.type === 'menu');
  child.stdin.write(JSON.stringify({ type: 'ui_ready' }) + '\n'); await sleep(300);
  const latencies = [], answers = [];
  const runs = memoryTest ? 1 : 3;
  for (let run = 0; run < runs; run++) {
    const start = events.length, t0 = performance.now();
    child.stdin.write(JSON.stringify({ type: 'voice', text: semanticTest ? 'Where is the slide deck?' : memoryTest ? 'What color are the lighthouse project folders?' : 'Hi' }) + '\n');
    const end = await waitFor((m) => m.type === 'ui' && m.msg?.kind === 'agent' && ['done', 'error'].includes(m.msg?.e?.type), start);
    latencies.push(Math.round(performance.now() - t0));
    if (end.msg.e.type === 'error') {
      const status = /\b(429|503|530)\b/.exec(String(end.msg.e.message ?? '') + ' ' + errorText)?.[1];
      const kind = /could not fit safely/i.test(errorText) ? 'context budget' : /cannot locate the active request/i.test(errorText) ? 'request marker' : /not signed in|credential/i.test(errorText) ? 'credentials' : 'details omitted';
      await sleep(200);
      const logDir = path.join(settingsDir, 'logs');
      if (fs.existsSync(logDir)) for (const file of fs.readdirSync(logDir)) for (const line of fs.readFileSync(path.join(logDir, file), 'utf8').split('\n')) {
        const match = / context_v2_failed (\{.*\})$/.exec(line);
        if (match) { try { console.log(JSON.stringify({ contextFailure: JSON.parse(match[1]) })); } catch {} }
      }
      throw Error(`Sidecar model request failed${status ? ` (HTTP ${status})` : ` (${kind})`}`);
    }
    answers.push(events.slice(start).filter((m) => m.type === 'ui' && m.msg?.kind === 'agent' && m.msg?.e?.type === 'text').map((m) => m.msg.e.text ?? '').join(''));
  }
  const usageFile = path.join(settingsDir, 'usage.jsonl');
  for (let i = 0; i < 100 && (!fs.existsSync(usageFile) || fs.readFileSync(usageFile, 'utf8').trim().split('\n').filter(Boolean).length < runs); i++) await sleep(50);
  const rows = fs.readFileSync(usageFile, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  assert.ok(rows.length >= runs, 'provider usage rows exist for each request');
  const usage = rows.slice(-runs).map((row) => ({ in: row.in ?? null, out: row.out ?? null, cacheRead: row.cacheRead ?? null, calls: row.calls ?? null, estimatedInputTokens: row.estimatedInputTokens ?? null, context: row.context ?? null }));
  const answerCorrect = memoryTest ? (semanticTest ? /launch\.pptx/i.test(answers[0]) : /\bblue\b/i.test(answers[0])) : undefined;
  console.log(JSON.stringify({ model: entry.modelId, test: semanticTest ? 'isolated Jarvis semantic recall' : memoryTest ? 'isolated Jarvis memory' : 'isolated Jarvis Hi', latenciesMs: latencies, usage, answerCorrect, syntheticDataOnly: true }));
  if (memoryTest) assert.equal(answerCorrect, true, 'model must recall the older synthetic fact');
} finally {
  if (child) { try { child.stdin.end(); child.kill(); } catch {} await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(3000)]); }
  fs.rmSync(root, { recursive: true, force: true });
}
