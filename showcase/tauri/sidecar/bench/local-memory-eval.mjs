// Diagnostic source-retrieval checks. These are synthetic and do not grade model answers.
import { buildLocalContext } from '../local-memory.mjs';
import { rankLocalSemantic } from '../local-semantic.mjs';

const fillers = Array.from({ length: 30 }, (_, i) => [
  { role: 'user', content: `Discuss unrelated subject ${i}.` },
  { role: 'assistant', content: `Unrelated answer ${i}.` },
]).flat();
const cases = [
  { name: 'exact command', old: 'Run PowerShell command Get-Item C:\\reports\\alpha.txt.', query: 'What PowerShell command did I give you?' },
  { name: 'exact project', old: 'Website project directory is K:\\work\\website.', query: 'Continue the website project.' },
  { name: 'paraphrased career', old: 'Professional experience must be 300 words.', query: 'Continue editing my employment history.' },
  { name: 'date concept', old: 'The project deadline is Friday.', query: 'What was the date?' },
  { name: 'unmapped synonym', old: 'The automobile registration expires in October.', query: 'When does the car paperwork expire?' },
  { name: 'implicit reference', old: 'The laptop has 32 GB of RAM.', query: 'How much memory did I say it has?' },
  { name: 'old explicit constraint', old: 'Do not ever send the draft email without asking.', query: 'Please continue working on the draft email.' },
  { name: 'large source', old: `${'Background context. '.repeat(140)}The project key is ORANGE-ORBIT.`, query: 'What is the ORANGE-ORBIT project key?' },
  { name: 'correction retains evidence', old: 'The website deadline is Tuesday.', correction: 'Correction: the website deadline is Friday.', query: 'What is the website deadline?', both: true },
  { name: 'ambiguous exact sources', old: 'The website project path is K:\\alpha.', correction: 'The website project path is K:\\beta.', query: 'What are the website project paths?', both: true },
  { name: 'holdout issue terminology', old: 'The service returned a 503 error.', query: 'What failure did the provider report?' },
  { name: 'holdout cancellation', old: 'Cancel the meeting with Alex on Friday.', query: 'What appointment did I ask you to call off?' },
  { name: 'holdout location', old: 'The presentation is saved at K:\\talks\\launch.pptx.', query: 'Where is the slide deck?' },
  { name: 'holdout preference', old: 'I prefer a dark theme for the application.', query: 'What color scheme do I like?' },
  { name: 'holdout exact identifier', old: 'The release ticket is CODE-4832.', query: 'Find ticket CODE-4832.' },
  { name: 'new holdout food', old: 'The user is allergic to peanuts.', query: 'Which food must I avoid?' },
  { name: 'new holdout transportation', old: 'The train departs at 8:30 in the morning.', query: 'What time does the railway trip leave?' },
  { name: 'new holdout software defect', old: 'The login page returns HTTP 500.', query: 'What was broken during sign in?' },
  { name: 'new holdout name', old: 'The client contact is called Priya.', query: 'Who is the customer contact?' },
  { name: 'new holdout expense', old: 'The monthly subscription costs 500 rupees.', query: 'How much is the recurring fee?' },
];
let passed = 0;
for (const test of cases) {
  const prefix = [{ role: 'user', content: test.old }, { role: 'assistant', content: 'Understood.' }];
  if (test.correction) prefix.push({ role: 'user', content: test.correction }, { role: 'assistant', content: 'Understood.' });
  const messages = [...prefix, ...fillers, { role: 'user', content: test.query }];
  const semanticScores = await rankLocalSemantic(messages.slice(0, -1), test.query);
  if (!semanticScores) throw Error('Local embedding model unavailable or timed out');
  const result = buildLocalContext({ messages, modelWindow: 32000, semanticScores });
  const ids = result.retrieved?.map((item) => item.sourceId) ?? [];
  const ok = result.ok && ids.includes('m1') && (!test.both || ids.includes('m3'));
  if (ok) passed++;
  console.log(JSON.stringify({ case: test.name, expectedSourcesPresent: ok }));
}
console.log(JSON.stringify({ passed, total: cases.length, interpretation: 'Synthetic source recall only; no provider or task-success assessment.' }));
if (passed !== cases.length) process.exitCode = 1;
