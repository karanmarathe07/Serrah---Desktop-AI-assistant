// Opt-in isolated Brave fixture. No user profile, real page, or form submission is used.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {createTools} from '../tools.mjs';
import {guardTools} from '../loopguard.mjs';

const executablePath = 'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe';
const browser = await chromium.launch({executablePath, headless:true});
try {
  const page = await browser.newPage();
  await page.setContent(`<form><label for="experience">Professional Experience</label><textarea id="experience" aria-describedby="err"></textarea><span id="err"></span><label for="unrelated">Other field</label><input id="unrelated" value="keep unchanged"><button type="submit">Submit</button></form><script>window.submits=0; document.querySelector('form').addEventListener('submit', e => {e.preventDefault(); window.submits++}); const e=document.querySelector('#experience'), error=document.querySelector('#err'); e.addEventListener('input', () => {const count=e.value.trim().split(/\\s+/).filter(Boolean).length; error.textContent=count>300?'Maximum 300 words':''; e.setAttribute('aria-invalid', String(count>300));});</script>`);
  const noop = async () => {};
  const {tools} = createTools({allowActions:false, ui:()=>{}, ask:async()=>false, openUrl:noop, onCommitments:noop, showList:noop, fmtWhen:String, commitmentsText:()=>'', userName:'Test'});
  const observed = await page.locator('textarea, input').evaluateAll(elements => elements.map(e => ({id:e.id, label:e.labels?.[0]?.textContent?.trim() ?? '', role:'textbox'})));
  const matches = JSON.parse(await tools.find(tool => tool.name === 'find_form_field').execute({target:'Work Experience', controls:observed})).candidates;
  assert.equal(matches.length, 1);
  assert.equal(matches[0].id, 'experience');
  const field = page.getByRole('textbox', {name:matches[0].label});
  const original = Array.from({length:360}, (_, i) => `fact${i + 1}`).join(' ');
  await field.fill(original);
  assert.equal(await page.locator('#err').textContent(), 'Maximum 300 words');
  const check = tools.find(tool => tool.name === 'check_form_text_limit');
  const before = JSON.parse(await check.execute({text:await field.inputValue(), unit:'words', maximum:300}));
  assert.equal(before.actual, 360);
  assert.equal(before.withinLimit, false);
  // A fixture-only edit using existing tokens, for testing counts and event delivery.
  const replacement = original.split(/\s+/).slice(0, 294).join(' ');
  const checked = JSON.parse(await check.execute({text:replacement, unit:'words', maximum:300}));
  assert.equal(checked.withinLimit, true);
  await field.fill(replacement);
  assert.equal(await field.inputValue(), replacement);
  assert.equal(await page.locator('#err').textContent(), '');
  assert.equal(await page.locator('#experience').getAttribute('aria-invalid'), 'false');
  assert.equal(await page.locator('#unrelated').inputValue(), 'keep unchanged');
  assert.equal(await page.evaluate(() => window.submits), 0);
  await page.locator('#experience').evaluate(element => element.remove());
  let missingLookups = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    const controls = await page.locator('textarea, input').evaluateAll(elements => elements.map(e => ({id:e.id, label:e.labels?.[0]?.textContent?.trim() ?? '', role:'textbox'})));
    const result = JSON.parse(await tools.find(tool => tool.name === 'find_form_field').execute({target:'Work Experience', controls}));
    missingLookups++;
    assert.equal(result.candidates.length, 0, 'missing target has no candidate');
  }
  assert.equal(missingLookups, 2, 'the fixture makes one initial lookup and one retry');
  assert.equal(await page.locator('#unrelated').inputValue(), 'keep unchanged');
  assert.equal(await page.evaluate(() => window.submits), 0);
  await page.setContent('<style>body{margin:0}.section{height:1200px}</style><div class="section">Top</div><div class="section">Bottom</div>');
  let calls = 0;
  const [guarded] = guardTools([{name:'act_in_app', execute:async args => {
    calls++;
    await page.evaluate(direction => window.scrollTo(0, direction === 'down' ? 1200 : 0), args.steps[0].direction);
    const section = await page.evaluate(() => window.scrollY > 0 ? 'Bottom' : 'Top');
    return `Scrolled.\nNow showing: ${section}`;
  }}]);
  const scroll = direction => guarded.execute({target:'Brave fixture', steps:[{do:'scroll', direction}]}, {});
  for (const direction of ['down','up','down','up']) await scroll(direction);
  await assert.rejects(scroll('down'), /Repeated scrolling returned/);
  assert.equal(calls, 4);
  console.log(JSON.stringify({browser:'Brave isolated fixture', before:before.actual, after:checked.actual, unrelatedPreserved:true, submissions:0, missingLookups, scrollActions: calls, fifthScrollBlocked:true}));
} finally { await browser.close(); }
