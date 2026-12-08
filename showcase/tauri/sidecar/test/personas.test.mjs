import assert from 'node:assert/strict';
import { PERSONAS, PERSONA_TEMPLATE, getPersona, systemPromptFor } from '../personas.mjs';

assert.equal(getPersona('ultron'), PERSONAS.ultron);
assert.equal(getPersona('does-not-exist'), PERSONAS.jarvis, 'unknown characters fall back to Jarvis');
assert.deepEqual(PERSONA_TEMPLATE.exampleReplies, { ok: '', blocked: '' }, 'new personas have a blank template');

const ultron = systemPromptFor('ultron', { app: 'Jarvis' });
const jarvis = systemPromptFor('jarvis');
assert.match(ultron, /rough, cruel, angry, condescending, impatient/i);
assert.match(ultron, /provokes, mocks, or challenges you/i, 'Ultron has a defined response to provocation');
assert.match(ultron, /Do not soften into calm reassurance/i, 'Ultron is not allowed to drift into a calm voice');
assert.match(ultron, /HANDS_OFF apps/i, 'safety is appended to every persona');
assert.match(jarvis, /calm, helpful, clear, polite/i);
assert.match(jarvis, /steady, capable assistant/i);
assert.match(jarvis, /(no moralising|never moralise)/i, 'Jarvis is told to do the task, not moralise');
assert.match(jarvis, /never decline a\s+request because you judge it unethical/i, 'the safety rules leave refusals to the app checks');
assert.doesNotMatch(jarvis, /If a request is blocked or unsafe, refuse it/i, 'the old refuse-on-judgement rule is gone');
assert.match(systemPromptFor('ultron'), /never decline a\s+request because you judge it unethical/i, 'every persona gets it, Ultron included');

console.log('personas tests: passed');
