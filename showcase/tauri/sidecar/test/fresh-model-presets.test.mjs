// Fresh isolated profile: model choices are present, but no account is preconnected.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-fresh-presets-'));
const data = path.join(root, 'data'), dir = path.join(data, 'Jarvis', 'Data');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ onboarded: true, setupVersion: 2, introDone: true }));
const env = { ...process.env, HOME: root, USERPROFILE: root, JARVIS_DATA_DIR: data, JARVIS_BG: '1', JARVIS_BROWSER_LIVE: 'off' };
for (const key of Object.keys(env)) if (/_API_KEY$|^JARVIS_CONTEXT_V2$|^JARVIS_HANDS$/.test(key)) delete env[key];
const entry = process.env.JARVIS_SMOKE_SIDECAR ? path.join(process.env.JARVIS_SMOKE_SIDECAR, 'sidekick.mjs') : fileURLToPath(new URL('../sidekick.mjs', import.meta.url));
const child = spawn(process.execPath, [entry], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
let buffer = '', stderr = '';
const events = [];
child.stdout.on('data', (part) => { buffer += part; let i; while ((i = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, i); buffer = buffer.slice(i + 1); try { events.push(JSON.parse(line)); } catch {} } });
child.stderr.on('data', (part) => { stderr += part; });
async function waitFor(predicate) { const until = Date.now() + 60000; while (Date.now() < until) { const item = events.find(predicate); if (item) return item; if (child.exitCode != null) throw Error('Sidecar exited early'); await new Promise((resolve) => setTimeout(resolve, 50)); } throw Error(`Fresh profile timed out: ${stderr.slice(-500)}`); }
try {
  await waitFor((m) => m.type === 'menu' || m.type === 'voice_config');
  child.stdin.write(JSON.stringify({ type: 'panel_open' }) + '\n');
  const state = (await waitFor((m) => m.type === 'panel' && m.msg?.kind === 'state' && Array.isArray(m.msg.state?.customModels))).msg.state;
  const expected = ['nvidia/nemotron-3.5-super-vl-120b-a12b', 'meta/muse-ember-1.1:free', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', 'nvidia/nemotron-3-ultra-550b-a55b', 'nvidia/nemotron-3.5-lightning-30b-a3b', 'minimaxai/minimax-m3.1-flash', 'deepseek-ai/deepseek-v4.1-flash', 'inferway/qwen3.8-27b-uncensored', 'qwen/qwen4-35b-a3b-uncensored', 'deepseek/deepseek-v4.1-flash:free'];
  for (const modelId of expected) { const model = state.customModels.find((item) => item.modelId === modelId); assert.ok(model, `Fresh preset missing: ${modelId}`); assert.equal(model.on, false, `Fresh preset must not have a credential: ${modelId}`); }
  const fakeKey = 'numes_fixture_not_a_real_api_key_2026';
  child.stdin.write(JSON.stringify({ type: 'panel_custom_key', id: 'deepseek-deepseek-v4-1-flash', key: fakeKey }) + '\n');
  await waitFor((m) => m.type === 'panel' && m.msg?.kind === 'state' && m.msg.state?.customModels?.find((item) => item.id === 'deepseek-deepseek-v4-1-flash')?.on === true);
  assert.ok(!fs.readFileSync(path.join(dir, 'settings.json'), 'utf8').includes(fakeKey), 'pasted key must not be saved to settings');
  console.log('fresh model presets and empty credentials: passed');
} finally {
  child.kill(); await Promise.race([new Promise((resolve) => child.once('exit', resolve)), new Promise((resolve) => setTimeout(resolve, 3000))]);
  fs.rmSync(root, { recursive: true, force: true });
}
