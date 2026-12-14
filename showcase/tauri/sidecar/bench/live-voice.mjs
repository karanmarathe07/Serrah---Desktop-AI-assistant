// Real Live voice check: synthesize speech locally, stream it as mic audio into a real Gemini Live call
// (the same live.mjs the app uses), and require a spoken answer back. Needs a Gemini key in ~/.gg/auth.json.
// Usage: node bench/live-voice.mjs ["what to say"]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LIVE_IN_RATE, createLive, geminiConnect } from '../live.mjs';
import { DEFAULT_LIVE_MODEL } from '../voicemode.mjs';

const auth = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.gg', 'auth.json'), 'utf8'));
const key = auth['gemini-api']?.accessToken;
if (!key) throw Error('No Gemini key in ~/.gg/auth.json (gemini-api).');
const line = process.argv[2] || 'Hello Jarvis. Reply in one short spoken sentence and say which voice mode you are in.';
const slug = line.replace(/'/g, "''");
let voice = 'Charon';
try {
  const settings = JSON.parse(fs.readFileSync(path.join(os.homedir(), 'Jarvis', 'Data', 'settings.json'), 'utf8'));
  if (typeof settings.liveVoice === 'string' && settings.liveVoice) voice = settings.liveVoice;
} catch {}

// 1. Local speech, 16 kHz mono PCM, the rate the Live input expects.
const wav = path.join(os.tmpdir(), `jarvis-live-in-${Date.now()}.wav`);
execFileSync('powershell.exe', ['-NoProfile', '-Command',
  `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; ` +
  `$s.SetOutputToWaveFile('${wav}', (New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono))); ` +
  `$s.Speak('${slug}'); $s.Dispose()`], { stdio: 'pipe' });
const riff = fs.readFileSync(wav);
const at = riff.indexOf('data');
const pcm = riff.subarray(at + 8, at + 8 + riff.readUInt32LE(at + 4));
console.log(`wav ${wav} ${pcm.length} bytes ${(pcm.length / (LIVE_IN_RATE * 2)).toFixed(1)}s`);
if (!pcm.length) throw Error('Synthetic speech produced no samples.');

// 2. One real call, driven the way the app drives it.
const seen = { user: '', jarvis: '', audio: 0, rate: 0, tools: [], errors: [] };
let state = 'closed';
const live = createLive({
  key, model: DEFAULT_LIVE_MODEL, voice,
  systemInstruction: 'You are Jarvis, a concise voice assistant. Answer in one short spoken sentence.',
  ...(process.env.JARVIS_LIVE_DEBUG ? { connect: async (params) => {
    const original = params.callbacks?.onmessage;
    return geminiConnect(key)({ ...params, callbacks: { ...params.callbacks, onmessage: (m) => { console.log('raw', JSON.stringify(m).slice(0, 200)); original?.(m); } } });
  } } : {}),
  emit: (e) => {
    if (e.type === 'state') { state = e.state; console.log('state', e.state); }
    else if (e.type === 'caption' && e.done) { seen[e.who] = e.text; console.log(e.who, JSON.stringify(e.text)); }
    else if (e.type === 'audio') { seen.audio += Math.floor((e.pcm.length * 3) / 4); seen.rate = e.rate; }
    else if (e.type === 'audioEnd') console.log('audioEnd', seen.audio, 'bytes', seen.rate, 'Hz');
    else if (e.type === 'toolCall') seen.tools.push(...e.calls.map((c) => c.name));
    else if (e.type === 'error') { seen.errors.push(`${e.reason}: ${e.message}`); console.log('error', e.reason, e.message); }
  },
});
const until = async (check, ms, what) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (check()) return; await new Promise((r) => setTimeout(r, 100)); }
  throw Error(`Timed out waiting for ${what}.`);
};

await live.start();
await until(() => ['listening', 'speaking', 'thinking'].includes(state) || seen.errors.length, 20_000, 'the call to open');
if (seen.errors.length) { console.log(JSON.stringify(seen)); process.exit(1); }
// 100 ms of audio per tick, then silence so the server's voice detection closes the turn.
const chunk = LIVE_IN_RATE * 2 / 10;
const silence = Buffer.alloc(LIVE_IN_RATE * 2 * 3);
for (let i = 0; i < pcm.length; i += chunk) {
  live.pushAudio(pcm.subarray(i, i + chunk));
  await new Promise((r) => setTimeout(r, 100));
}
for (let i = 0; i < silence.length; i += chunk) {
  live.pushAudio(silence.subarray(i, i + chunk));
  await new Promise((r) => setTimeout(r, 100));
}
await until(() => (seen.jarvis && seen.audio) || seen.errors.length, 60_000, 'a spoken answer');
live.stop();

const ok = !seen.errors.length && seen.user.length > 3 && seen.jarvis.length > 0 && seen.audio > 0;
console.log(JSON.stringify({ ok, user: seen.user, jarvis: seen.jarvis, audioBytes: seen.audio, rate: seen.rate, tools: seen.tools, errors: seen.errors }, null, 2));
process.exitCode = ok ? 0 : 1;
