// Hindi in the speech bubble: Devanagari is drawn whole, as Arabic is, so its matras and conjuncts keep their shape
// instead of breaking apart letter by letter, and the font that draws it is bundled (desktop.html for the overlay,
// onboarding.css for the panel and setup guide), with its licence and credit. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';

const root = new URL('../../../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), 'utf8');
const WOFF = 'onboarding/fonts/noto-sans-devanagari.woff2';
assert.ok(fs.statSync(new URL(WOFF, root)).size > 10_000, 'the Devanagari font file is bundled');
assert.ok(fs.statSync(new URL('onboarding/fonts/OFL-NotoSansDevanagari.txt', root)).size > 1000, 'with its licence text');
assert.match(fs.readFileSync(new URL('../THIRD_PARTY_NOTICES.md', root), 'utf8'), /Noto Sans Devanagari/, 'and its credit');

for (const [file, url] of [['desktop.html', 'onboarding/fonts/noto-sans-devanagari.woff2'], ['onboarding/onboarding.css', 'fonts/noto-sans-devanagari.woff2']]) {
  const css = read(file);
  const face = /@font-face\s*\{[^}]*font-family:\s*"Jarvis Devanagari";[^}]*\}/.exec(css)?.[0] ?? '';
  assert.ok(face, `${file} declares the Devanagari face`);
  assert.ok(face.includes(url), `${file}: it loads the bundled file`);
  assert.match(face, /unicode-range:[^;]*U\+0900-097F/, `${file}: it takes the Devanagari letters only`);
}
assert.match(read('onboarding/onboarding.css'), /--mono:\s*"Martian Mono",\s*"Jarvis Arabic",\s*"Jarvis Devanagari"/, 'the panel stack has the Devanagari letters after Martian Mono');
assert.match(read('desktop.html'), /document\.fonts\.load\('500 13px "Jarvis Devanagari"'/, 'the overlay preloads it');

// Where the overlay draws text, Hindi gets the font after Martian Mono.
const js = (f) => read(`jarvis/${f}`);
for (const f of ['glass.js', 'ink.js', 'agent.js', 'agent-panel.js', 'agent-home.js', 'ask-bar.js', 'notch.js']) {
  assert.match(js(f), /"Martian Mono", "Jarvis Arabic", "Jarvis Devanagari"/, `${f}: Devanagari letters after Martian Mono`);
}

// The bubble draws a Devanagari line in one fillText (the shaper needs the whole run), and wrapping never starts a line
// on a mark.
assert.match(js('core.js'), /const DEVA = \/\[\\u0900-\\u097F/, 'core.js knows the Devanagari block');
assert.match(js('core.js'), /R\.deva = \(s\) => DEVA\.test/, 'and asks it per line');
const agent = js('agent.js');
assert.match(agent, /if \(R\.deva\(line\.s\)\) \{/, 'the bubble draws a Devanagari line whole');
assert.match(agent, /const MARKS = \/\[\\u0900-/, 'with a mark list for its wrapping');
assert.match(agent, /while \(end < n && MARKS\.test\(text\[end\]\)\) end\+\+;/, 'so a line never breaks before a matra');

console.log('devanagari tests: passed');
