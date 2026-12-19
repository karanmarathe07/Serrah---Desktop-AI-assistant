// Removing a custom model from the Panel (menu id `custom:remove:<id>`) actually removes it: out of
// settings.json, out of the panel state and picker, with its credential cleared. Regression: the removal
// called clearRuntimeModels without importing it, threw a ReferenceError after deleting the credential,
// and stranded the model on the list. The real sidecar runs with a temp HOME/data dir and a fake key.
// Run: npm test
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SIDEKICK = fileURLToPath(new URL('../sidekick.mjs', import.meta.url));
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-custom-remove-'));
const data = path.join(home, 'data');
const settingsFile = path.join(data, 'Jarvis', 'Data', 'settings.json');
fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
const TARGET = {
  id: 'remove-me-model', provider: 'openai-compat', modelId: 'vendor/remove-me',
  label: 'Remove Me Model', baseUrl: 'https://api.inferway.ai/v1', images: true, ownKey: true,
};
const KEEP = {
  id: 'keep-me-model', provider: 'openai-compat', modelId: 'vendor/keep-me',
  label: 'Keep Me Model', baseUrl: 'https://api.inferway.ai/v1', images: true, ownKey: true,
};
const TARGET_RUNTIME = 'local/custom-remove-me-model/vendor/remove-me';
fs.writeFileSync(settingsFile, JSON.stringify({
  onboarded: true, setupVersion: 2, voice: false, provider: 'local', model: TARGET_RUNTIME,
  customModels: [TARGET, KEEP],
  museEmberPreset: true, kimiK31Preset: true, nimPresets: true, nimSpeedPresets: true, deepseekV41Preset: true, qwen38Preset: true,
}));

function start() {
  const env = { ...process.env, HOME: home, USERPROFILE: home, JARVIS_DATA_DIR: data };
  for (const k of Object.keys(env)) if (/_API_KEY$|^JARVIS_HANDS$|^JARVIS_AGENT$/.test(k)) delete env[k];
  const child = spawn(process.execPath, [SIDEKICK], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const out = [], waiters = [];
  let buf = '', err = '';
  child.stderr.on('data', (d) => { err += d; });
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      let m; try { m = JSON.parse(line); } catch { continue; }
      out.push(m);
      for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.res(m); }
    }
  });
  return {
    out, stderr: () => err,
    send: (m) => child.stdin.write(`${JSON.stringify(m)}\n`),
    next(pred, what, from = out.length, ms = 45000) {
      const seen = out.slice(from).find(pred);
      if (seen) return Promise.resolve(seen);
      return new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error(`timed out waiting for ${what}\nstderr:\n${err.slice(-2000)}`)), ms);
        waiters.push({ pred, res: (m) => { clearTimeout(t); res(m); } });
      });
    },
    async stop() {
      child.stdin.end(); child.kill();
      await new Promise((r) => (child.exitCode != null ? r() : child.once('exit', r)));
    },
  };
}

const readConfig = () => JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
const settle = (ms = 100) => new Promise((r) => setTimeout(r, ms));
async function saved(pred, what) {
  for (let i = 0; i < 100; i++) {
    try { if (pred(readConfig())) return readConfig(); } catch {}
    await settle();
  }
  assert.fail(`${what}: settings were not saved`);
}

const FAKE_KEY = 'remove-test-key-not-real';
const s = start();
try {
  const from = s.out.length;
  s.send({ type: 'panel_open' });
  const stateMsg = await s.next((m) => m.type === 'panel' && m.msg?.kind === 'state' && Array.isArray(m.msg.state?.customModels), 'panel state', from);
  assert.ok(stateMsg.msg.state.customModels.some((x) => x.id === TARGET.id), 'the model starts on the list');

  // Connect it (so removal also has a credential and a picker entry to clear), then remove it via the menu id
  // the Panel's Remove button sends.
  s.send({ type: 'panel_custom_key', id: TARGET.id, key: FAKE_KEY });
  await s.next((m) => m.type === 'panel' && m.msg?.kind === 'state' && m.msg.state?.customModels?.find((x) => x.id === TARGET.id)?.on === true, 'connected state', from);
  const removeFrom = s.out.length;
  s.send({ type: 'menu', id: `custom:remove:${TARGET.id}` });
  const note = await s.next((m) => m.type === 'panel' && m.msg?.kind === 'note' && /Remove Me Model is removed/.test(m.msg.text ?? ''), 'removed note', removeFrom);
  assert.equal(note.msg.bad, false);
  const afterMsg = await s.next((m) => m.type === 'panel' && m.msg?.kind === 'state' && Array.isArray(m.msg.state?.customModels)
    && !m.msg.state.customModels.some((x) => x.id === TARGET.id), 'state without the model', removeFrom);
  const local = afterMsg.msg.state.providers.find((p) => p.id === 'local');
  assert.ok(!(local?.models || []).some((m) => m.id === TARGET_RUNTIME), 'the removed model leaves the picker runtime registry');
  assert.ok(afterMsg.msg.state.customModels.some((x) => x.id === KEEP.id), 'other custom models stay');

  const saved0 = await saved((c) => !(c.customModels || []).some((m) => m.id === TARGET.id), 'removal saved');
  assert.ok(!(saved0.model === TARGET_RUNTIME), 'the removed (selected) model is no longer the selected model');
  assert.ok(!JSON.stringify(saved0).includes(FAKE_KEY), 'the API key is not written to settings.json');
  assert.ok(!/clearRuntimeModels is not defined/.test(s.stderr()), 'no ReferenceError from the removal path');
  console.log('custom remove tests: passed');
} finally {
  await s.stop();
  fs.rmSync(home, { recursive: true, force: true });
}
