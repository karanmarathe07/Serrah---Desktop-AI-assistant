// The four renamed characters: their names, genders and pronouns agree everywhere the app names them, their
// personalities and voices stay their own, and no earlier name survives in a prompt, greeting or UI label.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { opener, showcaseBeats } from '../intro.mjs';

const src = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const side = src('../sidekick.mjs');
const panel = src('../../../panel/panel.js');
const guide = src('../../../onboarding/onboarding.js');
const host = src('../../../jarvis/host.js');
const people = src('../../../jarvis/people.js');
const geminiVoices = src('../gemini.mjs');
const whatsnew = src('../../../panel/whatsnew.json');

// Existing character -> new identity. Look ids are stable keys: settings, sprites and voices stay attached to them.
const MAP = [
  ['glayos', 'Peter', 'man', 'he/him'],
  ['sarah', 'Shinchan', 'man', 'he/him'],
  ['adrian', 'Gojo', 'man', 'he/him'],
  ['rita', 'Mandy', 'woman', 'she/her'],
];
const obj = (text, name) => new Function(`return ${text.match(new RegExp(`const ${name} = (\\{[^}]*\\})`))[1]}`)();
const lookBlock = side.slice(side.indexOf('const LOOKS = ['), side.indexOf('];', side.indexOf('const LOOKS = [')));
const labels = [...lookBlock.matchAll(/\['(\w+)', '([^']+)'/g)].map((m) => [m[1], m[2]]);
const greetings = obj(side, 'LOOK_GREETINGS'), styles = obj(side, 'LOOK_STYLE'), bodies = obj(side, 'LOOK_BODY');

assert.deepEqual(labels, [['jarvis', 'JARVIS'], ['glayos', 'Peter'], ['ultren', 'Ultron'], ['sarah', 'Shinchan'], ['adrian', 'Gojo'], ['rita', 'Mandy']], 'the roster keeps every character, in its old order, under its new name');
for (const [id, name, gender, pronoun] of MAP) {
  // The sidecar's name, UI labels, setup guide and voice picker all use the new identity.
  assert.match(lookBlock, new RegExp(`\\['${id}', '${name}',`), `${id} is named ${name}`);
  assert.ok(panel.includes(`['${id}', '${name}']`), `Settings offers ${name}`);
  assert.ok(guide.includes(`['${id}', '${name}']`), `the setup guide offers ${name}`);
  assert.ok(host.includes(`${id}: '${name}'`), `the overlay labels ${id} ${name}`);
  assert.ok(side.includes(`name: '${name}'`), `the Fish voice picker names ${name}`);
  // Self-introduction: the spoken greeting, the conversation opener and the showcase wrap-up all say the new name.
  assert.ok(greetings[id].includes(name), `${name} introduces itself in its greeting`);
  assert.match(opener('Alex', name), new RegExp(`^Hi Alex, I'm ${name}! `), `${name} introduces itself in the opener`);
  assert.match(showcaseBeats('Alex', name).at(-1).say, new RegExp(name), `${name} is named at the end of a conversation`);
  // Identity and pronouns in the prompt, and no drift into the other characters' identities.
  assert.match(styles[id], new RegExp(`you are ${name}, a ${gender} \\(${pronoun}\\)`), `${name} is ${gender} (${pronoun})`);
  if (gender === 'man') assert.doesNotMatch(styles[id], /a woman|\bshe\/her\b/, `${name} is never described as a woman`);
  else assert.doesNotMatch(styles[id], /a man|\bhe\/him\b/, `${name} is never described as a man`);
  for (const [other, otherName] of MAP) if (other !== id) assert.ok(!styles[id].includes(`you are ${otherName}`), `${name} does not become ${otherName}`);
}
assert.equal(bodies.sarah, 'a pixel man', 'Shinchan is drawn and described in the male form');
assert.equal(bodies.adrian, 'a pixel man', 'Gojo is drawn and described in the male form');
assert.equal(bodies.rita, 'a pixel secretary in cat-eye glasses', 'Mandy keeps her existing look');

// Voices are associations by stable look id: each keeps the same Fish and Gemini voice it had before the rename.
const VOICES = {
  glayos: ['ee885900b0874d12b1c3439d1e56cc95', 'Erinome'],
  ultren: ['06cfdb3653a4496983d6ad77f98cc184', 'Algenib'],
  sarah: ['933563129e564b19a115bedd57b7406a', 'Sulafat'],
  adrian: ['bf322df2096a46f18c579d0baa36f41d', 'Achird'],
  rita: ['84aadb575ed74e9aa44ba7ab8619d1a1', 'Despina'],
};
for (const [id, [fish, gem]] of Object.entries(VOICES)) {
  assert.ok(lookBlock.includes(`'${fish}'`), `${id} keeps its Fish voice`);
  assert.match(geminiVoices, new RegExp(`${id}: '${gem}'`), `${id} keeps its Gemini voice`);
}

// None of the previous names survives in anything a character prompt, greeting or UI label can show.
for (const old of ['GlayOS', 'Glayos', 'Rita X', 'Sarah', 'Adrian', 'Rita']) {
  assert.doesNotMatch([side, panel, guide, host, people, geminiVoices, whatsnew].join('\n'), new RegExp(`\\b${old.replace(' ', '\\s+')}\\b`), `${old} is gone from active text`);
}

// Switching characters still reaches the same five drawings; the rename did not merge or remove anyone.
for (const id of ['sarah', 'adrian', 'rita', 'ultren', 'glayos']) assert.match(people, new RegExp(`${id}: person\\('${id}'\\)`), `${id} still has its own drawing`);
console.log('character identity tests: passed');
