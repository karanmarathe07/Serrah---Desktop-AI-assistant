// Tiny diagnostic fixture; a passing case means the exact source was selected, not that an agent answered correctly.
import { buildLocalContext } from '../local-memory.mjs';
const tests = [
  ['exact project', 'Website project uses blue folders.', 'Continue the website project'],
  ['exact path', 'Report path is K:\\work\\report.txt.', 'Find the report path'],
  ['constraint', 'Website project: do not submit the form.', 'Continue the website project'],
  ['synonym', 'Professional experience must be 300 words.', 'Continue editing my employment history'],
  ['implicit reference', 'The project deadline is Friday.', 'What was the date?'],
];
let passed = 0;
for (const [name, statement, query] of tests) {
  const messages = [{ role: 'user', content: statement }, { role: 'assistant', content: 'Understood.' }, ...Array.from({ length: 8 }, (_, i) => [{ role: 'user', content: `Other subject ${i}` }, { role: 'assistant', content: 'Done.' }]).flat(), { role: 'user', content: query }];
  const packet = buildLocalContext({ messages });
  const found = packet.ok && packet.retrieved.some((h) => h.sourceId === 'm1');
  if (found) passed++;
  console.log(JSON.stringify({ case: name, originalSourceRetrieved: found }));
}
console.log(JSON.stringify({ passed, total: tests.length, interpretation: 'small local source-retrieval fixture; not model answer accuracy' }));
