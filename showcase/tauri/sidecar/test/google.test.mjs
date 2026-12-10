// Google account isolation: no network or real credentials. Run through npm test.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGoogleAccounts, createGoogleTools, sanitizeGoogleAccount } from '../google.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-google-test-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
const file = path.join(tmp, 'google-accounts.json');
const one = sanitizeGoogleAccount({ id: 'a'.repeat(32), googleId: 'sub-a', email: 'a@example.test', nickname: 'Personal', credentialRef: 'google-a-tokens', status: 'connected' });
const two = sanitizeGoogleAccount({ id: 'b'.repeat(32), googleId: 'sub-b', email: 'b@example.test', nickname: 'University', credentialRef: 'google-b-tokens', status: 'connected' });
fs.writeFileSync(file, JSON.stringify({ version: 1, defaultAccountId: one.id, accounts: [one, two] }));
const kept = new Map([
  ['google-oauth-client', JSON.stringify({ clientId: 'client', clientSecret: 'secret' })],
  ['google-a-tokens', JSON.stringify({ access_token: 'access-a', refresh_token: 'refresh-a', expires_at: Date.now() + 3600_000 })],
  ['google-b-tokens', JSON.stringify({ access_token: 'expired-b', refresh_token: 'refresh-b', expires_at: 0 })],
]);
const secrets = { get: async (k) => kept.get(k) ?? null, set: async (k, v) => kept.set(k, v), delete: async (k) => kept.delete(k) };
const headers = [];
class Manager {
  async connectAllDetailed(cfgs) {
    const cfg = cfgs[0]; headers.push(cfg.headers.Authorization);
    const name = cfg.name;
    return [{ ok: true, tools: [{ name: `mcp__${name}__search_threads`, execute: async (args) => ({ account: name, args }) }] }];
  }
  async disconnect() {}
  async dispose() {}
}
const fetchImpl = async (_url, opts) => {
  const body = String(opts.body);
  if (body.includes('refresh_token=refresh-b')) return new Response(JSON.stringify({ access_token: 'access-b', expires_in: 3600 }), { status: 200 });
  throw new Error(`unexpected fetch: ${body}`);
};
const google = createGoogleAccounts({ secrets, file, loadManager: async () => Manager, fetchImpl });
assert.equal(google.status().accounts.length, 2, 'two independent identities are registered');
const [a, b] = await Promise.all([google.call(one.id, 'search_threads', { query: 'is:unread' }), google.call(two.id, 'search_threads', { query: 'is:unread' })]);
assert.match(a.account, /a{32}/); assert.match(b.account, /b{32}/);
assert.deepEqual(headers.sort(), ['Bearer access-a', 'Bearer access-b'], 'each MCP session received only its own access token');
assert.equal(JSON.parse(kept.get('google-b-tokens')).refresh_token, 'refresh-b', 'refresh does not discard Google\'s old refresh token');
const aiTools = Object.fromEntries(createGoogleTools({ google }).map((t) => [t.name, t]));
for (const [name, args] of [['google_accounts', {}], ['google_gmail_search', { query: 'is:unread', page_size: 10 }], ['google_gmail', { tool: 'search_threads', args: '{"query":"is:unread"}' }]]) {
  const result = await aiTools[name].execute(args);
  assert.equal(typeof result, 'string', `${name} returns text accepted by the AI tool pipeline`);
  assert.ok(JSON.parse(result), `${name} returns valid JSON`);
}
assert.ok(!JSON.stringify((await import('zod')).z.toJSONSchema(aiTools.google_gmail.parameters)).includes('propertyNames'), 'Gemini-compatible tool schema');
await google.update(two.id, { default: true, monitoring: { enabled: true, intervalMs: 1 } });
assert.equal(google.status().defaultAccountId, two.id, 'account switching is metadata-only and isolated');
await google.remove(one.id);
assert.equal(kept.has('google-a-tokens'), false, 'disconnect deletes only the selected account credentials');
assert.equal(kept.has('google-b-tokens'), true, 'disconnect does not delete another account credentials');
await google.dispose();
console.log('google account isolation tests: passed');
