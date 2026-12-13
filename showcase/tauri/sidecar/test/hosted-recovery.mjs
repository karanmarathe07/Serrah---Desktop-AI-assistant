// Opt-in paid/hosted test. Uses Jarvis's existing Gemini credential or a key supplied in the environment.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { Agent } from '@kenkaiiii/gg-agent';
import { AuthStorage, getDefaultModel, registerRuntimeModels } from '@kenkaiiii/gg-core';
import { agentEvents } from '../agentstream.mjs';
import { DATA_DIR } from '../datadir.mjs';
import { createLimits, limitFrom, recoveryModel } from '../limits.mjs';
import { createLive } from '../live.mjs';
import { createSecrets } from '../secrets.mjs';
import { DEFAULT_LIVE_MODEL } from '../voicemode.mjs';

const auth = new AuthStorage();
const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY
  || (await auth.resolveApiKey('gemini').catch(() => null))?.accessToken
  || await createSecrets({ dataDir: DATA_DIR }).get('gemini-tts').catch(() => null);
if (!key) {
  console.error('Hosted recovery blocked: no Gemini API key is configured.');
  process.exit(2);
}

const model = getDefaultModel('gemini');
const missing = 'gemini-jarvis-nonexistent-recovery-model';
registerRuntimeModels([{ ...model, id: missing, name: 'Missing recovery model' }]);

async function classic(modelId) {
  const agent = new Agent({ provider: 'gemini', model: modelId, system: 'Give a short plain text answer.', maxTurns: 1, tools: [],
    resolveCredentials: async () => ({ apiKey: key }), signal: AbortSignal.timeout(30_000) });
  let output = '';
  for await (const event of agentEvents(agent.prompt('Say Ready.'))) {
    if (event.type === 'error') throw event.error;
    if (event.type === 'text_delta') output += event.text;
  }
  return output;
}

const failure = await classic(missing).then(() => null, (error) => error);
const limit = limitFrom(failure);
assert.equal(limit?.kind, 'missing', 'The hosted Classic client must receive a missing-model response');
const limits = createLimits();
const primary = { provider: 'gemini', spec: `gemini:${missing}`, model: missing };
const backup = { provider: 'gemini', spec: `gemini:${model.id}`, model: model.id };
limits.mark(primary.spec, limit.until, limit.kind);
const chosen = recoveryModel([primary, backup], limits);
assert.ok((await classic(chosen.model).catch(() => '')).trim(), 'The hosted Classic backup must reply');
console.log('Hosted Classic: missing model classified and backup replied');

async function liveRound(modelId) {
  const events = [];
  const live = createLive({ key, model: modelId, emit: (event) => events.push(event), systemInstruction: 'Reply briefly.' });
  try {
    await Promise.race([live.start(), sleep(25_000, null, { ref: false })]);
    if (live.state !== 'listening') return { error: events.find((event) => event.type === 'error') };
    live.pushNote('Say Ready.');
    const until = Date.now() + 25_000;
    while (!events.some((event) => event.type === 'audio' || event.type === 'error') && Date.now() < until) await sleep(100);
    return { audio: events.some((event) => event.type === 'audio') };
  } finally { live.stop(); }
}

const rejected = await liveRound(missing);
assert.ok(rejected.error && /model|not found|unsupported/i.test(rejected.error.message) && !['key', 'quota'].includes(rejected.error.reason), 'The hosted Live service must reject the missing model');
assert.ok((await liveRound(process.env.JARVIS_HOSTED_LIVE_MODEL || DEFAULT_LIVE_MODEL)).audio, 'The next hosted Live call must produce audio');
console.log('Hosted Live: missing model rejected and a new call produced audio');
