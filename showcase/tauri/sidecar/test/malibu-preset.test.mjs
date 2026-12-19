// The four Malibu models are built-in custom-model presets: an existing install gains them once, each
// preset's Malibu key is pasted from the Panel's Model → Accounts list, and picking one stores the local
// custom runtime id. The real sidecar runs with a temp HOME/data dir and a fake key; no network. Run: npm test
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SIDEKICK = fileURLToPath(new URL('../sidekick.mjs', import.meta.url));
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-malibu-'));
const data = path.join(home, 'data');
const settingsFile = path.join(data, 'Jarvis', 'Data', 'settings.json');
fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
fs.writeFileSync(settingsFile, JSON.stringify({
  onboarded: true, setupVersion: 2, voice: false, provider: null, model: null,
  customModels: [{
    id: 'nemotron-35-super-vl', provider: 'openai-compat', modelId: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    label: 'NVIDIA Nemotron 3.5 Super VL', baseUrl: 'https://integrate.api.nvidia.com/v1', images: true, ownKey: true,
  }],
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

const MALIBU = [
  ['malibu-glm-5-3-flash-uncensored', 'glm-5.3-flash-uncensored', 'GLM 5.3 Flash Uncensored', false],
  ['malibu-deepseek-v4-1-flash-uncensored', 'deepseek-v4.1-flash-uncensored', 'DeepSeek V4.1 Flash Uncensored', true],
  ['malibu-deepseek-v4-1-flash', 'deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', true],
  ['malibu-qwen-4-35b-uncensored', 'qwen-4-35b-uncensored', 'Qwen 4 35B A3B Uncensored', true],
];
const GLM_ID = 'malibu-glm-5-3-flash-uncensored';
const GLM_RUNTIME = 'local/custom-malibu-glm-5-3-flash-uncensored/glm-5.3-flash-uncensored';
const FAKE_KEY = 'malibu-test-key-not-real';
const s = start();
try {
  const from = s.out.length;
  s.send({ type: 'panel_open' });
  const stateMsg = await s.next((m) => m.type === 'panel' && m.msg?.kind === 'state' && Array.isArray(m.msg.state?.customModels), 'panel state', from);
  const st = stateMsg.msg.state;
  for (const [id, modelId, label, images] of MALIBU) {
    const found = st.customModels.filter((x) => x.id === id);
    assert.equal(found.length, 1, `exactly one preset for ${id}`);
    assert.equal(found[0].modelId, modelId);
    assert.equal(found[0].label, label);
    assert.equal(found[0].baseUrl, 'https://api.malibu.tech/v1', `${id} uses the Malibu endpoint`);
    assert.equal(found[0].images, images, `${id} vision flag`);
    assert.equal(found[0].ownKey, true, `${id} carries its own Malibu key slot`);
    assert.equal(found[0].on, false, `${id} starts unconnected`);
  }
  assert.ok(st.customModels.some((x) => x.id === 'nemotron-35-super-vl'), 'existing custom models stay');
  const saved0 = await saved((c) => c.malibuPresets === true && MALIBU.every(([id]) => c.customModels.some((m) => m.id === id)), 'presets saved once');
  assert.equal(saved0.customModels.filter((m) => m.id === GLM_ID).length, 1, 'a preset is not duplicated');

  const keyFrom = s.out.length;
  s.send({ type: 'panel_custom_key', id: GLM_ID, key: FAKE_KEY });
  const connectedMsg = await s.next((m) => m.type === 'panel' && m.msg?.kind === 'state' && m.msg.state?.customModels?.find((x) => x.id === GLM_ID)?.on === true, 'connected state', keyFrom);
  const local = connectedMsg.msg.state.providers.find((p) => p.id === 'local');
  const pick = local.models.find((m) => m.id === GLM_RUNTIME);
  assert.ok(pick, 'the Malibu GLM is runnable in the picker');
  assert.equal(pick.name, 'GLM 5.3 Flash Uncensored');

  s.send({ type: 'menu', id: `model:local:${GLM_RUNTIME}` });
  const chosen = await saved((c) => c.provider === 'local' && c.model === GLM_RUNTIME, 'Malibu GLM picked as the default');
  assert.ok(!JSON.stringify(chosen).includes(FAKE_KEY), 'the API key is not written to settings.json');
  console.log('malibu preset tests: passed');
} finally {
  await s.stop();
  fs.rmSync(home, { recursive: true, force: true });
}
