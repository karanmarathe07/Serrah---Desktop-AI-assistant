// Opt-in live-provider check. Uses only synthetic history; never prints credentials or response text.
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openAuth } from '../providers.mjs';
import { storageKeyOf } from '../custommodels.mjs';
import { buildLocalContext } from '../local-memory.mjs';

const settings = JSON.parse(await readFile(path.join(os.homedir(), 'Jarvis', 'Data', 'settings.json'), 'utf8'));
const entry = settings.customModels?.find((m) => m.id === 'qwen3-8-27b-uncensored');
if (!entry || entry.modelId !== 'inferway/qwen3.8-27b-uncensored') throw Error('Expected Qwen model is not configured');
const url = new URL(entry.baseUrl);
if (url.protocol !== 'https:') throw Error('Expected an HTTPS provider endpoint');
const credentials = await openAuth().getCredentials(storageKeyOf(entry));
const key = credentials?.apiKey ?? credentials?.accessToken;
if (!key) throw Error('Qwen credential is unavailable');
const endpoint = `${entry.baseUrl.replace(/\/$/, '')}/chat/completions`;
const calls = [];
async function complete(messages) {
  const response = await fetch(endpoint, { method: 'POST', signal: AbortSignal.timeout(90000), headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify({ model: entry.modelId, messages, max_tokens: 1200, temperature: 0 }) });
  if (!response.ok) {
    const retryAfter = response.headers.get('retry-after');
    throw Error(`Provider returned HTTP ${response.status}${retryAfter && /^[\w, :+-]{1,80}$/.test(retryAfter) ? ` (retry-after: ${retryAfter})` : ''}`);
  }
  const body = await response.json();
  calls.push({ promptTokens: body.usage?.prompt_tokens ?? null, completionTokens: body.usage?.completion_tokens ?? null, finishReason: body.choices?.[0]?.finish_reason ?? null, contentLength: body.choices?.[0]?.message?.content?.length ?? 0 });
  return body.choices?.[0]?.message?.content ?? '';
}
if (process.argv.includes('--hi')) {
  try {
    const answer = await complete([{ role: 'user', content: 'Hi' }]);
    console.log(JSON.stringify({ model: entry.modelId, test: 'direct synthetic Hi', providerCalls: calls, answered: !!answer.trim() }));
  } catch (error) { console.log(JSON.stringify({ model: entry.modelId, test: 'direct synthetic Hi', error: error.message, providerCalls: calls })); process.exitCode = 1; }
  process.exit();
}
const messages = Array.from({ length: 25 }, (_, i) => [
  { role: 'user', content: `Synthetic request ${i}: ` + 'The project uses blue folders and the deadline is Friday. '.repeat(12) },
  { role: 'assistant', content: `Synthetic response ${i}: ` + 'The agreed plan preserves the deadline and the blue folders. '.repeat(12) },
]).flat();
messages.push({ role: 'user', content: 'What color are the project folders?' });
const result = buildLocalContext({ messages, modelWindow: 128000 });
if (!result.ok) { console.log(JSON.stringify({ reason: result.reason, providerCalls: calls })); process.exit(1); }
let answer;
try { answer = await complete([{ role: 'system', content: 'Answer using the conversation. Be concise.' }, ...result.messages]); }
catch (error) { console.log(JSON.stringify({ error: error.message, providerCalls: calls })); process.exit(1); }
console.log(JSON.stringify({ model: entry.modelId, strategy: 'local-retrieval', estimatedAnswerTokens: result.count.estimatedTokens, providerCalls: calls, answerContainsBlue: /\bblue\b/i.test(answer), syntheticDataOnly: true }));
if (!/\bblue\b/i.test(answer)) process.exitCode = 1;
