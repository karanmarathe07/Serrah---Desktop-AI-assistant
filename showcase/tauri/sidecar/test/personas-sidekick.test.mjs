import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const sidekick = fs.readFileSync(fileURLToPath(new URL('../sidekick.mjs', import.meta.url)), 'utf8');
assert.match(sidekick, /ultren: 'ultron'/, 'the existing Ultren appearance selects the Ultron persona');
assert.match(sidekick, /\['ultren', 'Ultron'/, 'the visible character name is Ultron');
assert.match(sidekick, /systemPromptFor\(character, \{ app: 'Jarvis', look: config\.look \}\)/, 'the main chat prompt includes its persona');
assert.match(sidekick, /rough, angry, condescending and impatient/, 'Ultren’s appearance style no longer asks for calm replies');

console.log('sidekick persona wiring tests: passed');
