// One call against /chat/completions to prove the key, base URL and model work.
// Run: node --env-file=.env scripts/venice-smoke.mjs
import { chat, BASE_URL, DEFAULT_MODEL } from './venice.mjs';

const reply = await chat([{ role: 'user', content: 'Reply with exactly: venice ok' }], {
  temperature: 0,
  maxTokens: 20,
});

console.log('base url:', BASE_URL);
console.log('requested model:', DEFAULT_MODEL);
console.log('reply:', JSON.stringify(reply.choices?.[0]?.message?.content ?? null));
console.log('served model:', reply.model, '| usage:', JSON.stringify(reply.usage));
