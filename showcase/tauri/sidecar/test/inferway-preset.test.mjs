// Qwen3.8 27B Uncensored (Inferway) is a built-in custom model preset: existing installs gain it once, its key is
// pasted from the Panel's Model → Accounts list, and picking it stores the local custom runtime id. The real sidecar
// runs with a temp HOME/data dir and a fake key; no network request is made. Run: npm test
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SIDEKICK = fileURLToPath(new URL('../sidekick.mjs', import.meta.url));
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-inferway-'));
const data = path.join(home, 'data');
const settingsFile = path.join(data, 'Jarvis', 'Data', 'settings.json');
fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
fs.writeFileSync(settingsFile, JSON.stringify({
  onboarded: true, setupVersion: 2, voice: false, provider: null, model: null,
  customModels: [{
    id: 'nemotron-35-super-vl', provider: 'openai-compat', modelId: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    label: 'NVIDIA Nemotron 3.5 Super VL', baseUrl: 'https://integrate.api.nvidia.com/v1', images: true, ownKey: true,
  }],
  museEmberPreset: true, kimiK31Preset: true, nimPresets: true, nimSpeedPresets: true, deepseekV41Preset: true,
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
    out,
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

const QWEN_ID = 'qwen3-8-27b-uncensored';
const QWEN_RUNTIME = 'local/custom-qwen3-8-27b-uncensored/inferway/qwen3.8-27b-uncensored';
const QWEN4_ID = 'qwen4-35b-a3b-uncensored';
const QWEN4_RUNTIME = 'local/custom-qwen4-35b-a3b-uncensored/qwen/qwen4-35b-a3b-uncensored';
const FAKE_KEY = 'inferway_live_cp-test-not-a-real-key';
const s = start();
try {
  const from = s.out.length;
  s.send({ type: 'panel_open' });
  const stateMsg = await s.next((m) => m.type === 'panel' && m.msg?.kind === 'state' && Array.isArray(m.msg.state?.customModels), 'panel state', from);
  const st = stateMsg.msg.state;
  const qwen = st.customModels.find((x) => x.id === QWEN_ID);
  assert.ok(qwen, 'an existing install gains the Qwen3.8 preset');
  assert.equal(qwen.label, 'Qwen3.8 27B Uncensored');
  assert.equal(qwen.modelId, 'inferway/qwen3.8-27b-uncensored');
  assert.equal(qwen.baseUrl, 'https://api.inferway.ai/v1');
  assert.equal(qwen.images, true, 'the model accepts image input');
  assert.equal(qwen.ownKey, true, 'its Inferway key is its own');
  assert.equal(qwen.on, false, 'no key is connected yet');
  const qwen4 = st.customModels.find((x) => x.id === QWEN4_ID);
  assert.ok(qwen4, 'an existing install gains the Qwen4 preset');
  assert.equal(qwen4.label, 'Qwen4 35B-A3B Uncensored');
  assert.equal(qwen4.modelId, 'qwen/qwen4-35b-a3b-uncensored');
  assert.equal(qwen4.baseUrl, 'https://api.inferway.ai/v1');
  assert.equal(qwen4.ownKey, true, 'it shares the Inferway key slot');
  assert.equal(qwen4.on, false, 'no key is connected yet');
  assert.ok(st.customModels.some((x) => x.id === 'nemotron-35-super-vl'), 'existing custom models stay');
  const saved0 = await saved((c) => c.qwen38Preset === true && c.qwen4Preset === true && c.customModels.some((m) => m.id === QWEN_ID) && c.customModels.some((m) => m.id === QWEN4_ID), 'presets saved once');
  assert.deepEqual(saved0.customModels.map((m) => m.id).filter((id) => id === QWEN_ID).length, 1, 'the preset is not duplicated');
  assert.equal(saved0.customModels.filter((m) => m.id === QWEN4_ID)[0].keyOf, QWEN_ID, 'Qwen4 uses the Qwen3.8 Inferway key slot');

  // Pasting the key in the Panel connects both Inferway models and exposes them in the picker.
  const keyFrom = s.out.length;
  s.send({ type: 'panel_custom_key', id: QWEN_ID, key: FAKE_KEY });
  const note = await s.next((m) => m.type === 'panel' && m.msg?.kind === 'note' && /Updated key for Qwen3\.8 27B Uncensored/.test(m.msg.text ?? ''), 'key note', keyFrom);
  assert.equal(note.msg.bad, false);
  const connectedMsg = await s.next((m) => m.type === 'panel' && m.msg?.kind === 'state' && m.msg.state?.customModels?.find((x) => x.id === QWEN_ID)?.on === true && m.msg.state?.customModels?.find((x) => x.id === QWEN4_ID)?.on === true, 'connected state', keyFrom);
  const local = connectedMsg.msg.state.providers.find((p) => p.id === 'local');
  assert.equal(local.on, true, 'the local custom endpoint is connected');
  const pick = local.models.find((m) => m.id === QWEN_RUNTIME);
  assert.ok(pick, 'the model is runnable in the picker');
  assert.equal(pick.name, 'Qwen3.8 27B Uncensored');
  const pick4 = local.models.find((m) => m.id === QWEN4_RUNTIME);
  assert.ok(pick4, 'Qwen4 is runnable with the same Inferway key');
  assert.equal(pick4.name, 'Qwen4 35B-A3B Uncensored');

  // Choosing Qwen4 stores its runtime provider/model, and the key stays out of settings.json.
  s.send({ type: 'menu', id: `model:local:${QWEN4_RUNTIME}` });
  const chosen = await saved((c) => c.provider === 'local' && c.model === QWEN4_RUNTIME, 'Qwen4 picked as the default');
  assert.ok(!JSON.stringify(chosen).includes(FAKE_KEY), 'the API key is not written to settings.json');
  console.log('inferway preset tests: passed');
} finally {
  await s.stop();
  fs.rmSync(home, { recursive: true, force: true });
}
