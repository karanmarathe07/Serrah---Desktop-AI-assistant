// Opt-in visible Brave fixture with a temporary profile and synthetic field contents.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

process.env.JARVIS_HANDS = process.env.JARVIS_TEST_HANDS || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src-tauri/hands-win/target/debug/jarvis-hands.exe');
const {createTools} = await import('../tools.mjs');
const noop = async () => {};
let allowActions = false;
const {tools} = createTools({allowActions:()=>allowActions, ui:()=>{}, ask:async()=>false, openUrl:noop, onCommitments:noop, showList:noop, fmtWhen:String, commitmentsText:()=>'', userName:'Test'});
const browser = await chromium.launch({executablePath:'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe', headless:false, args:['--no-first-run', '--force-renderer-accessibility']});
try {
  const page = await browser.newPage();
  await page.setContent(`<title>Jarvis UIA Fixture</title><form><label for="experience">Professional Experience</label><textarea id="experience" rows="8" cols="65" aria-describedby="error"></textarea><span id="error" role="alert"></span><label for="other">Other field</label><input id="other" value="keep unchanged"><label for="password">Password</label><input id="password" type="password"><button type="submit">Submit</button></form><script>window.submissions=0; document.querySelector('form').addEventListener('submit',e=>{e.preventDefault();window.submissions++}); const f=document.querySelector('#experience'), e=document.querySelector('#error'); f.addEventListener('input',()=>{const n=f.value.trim().split(/\\s+/).filter(Boolean).length; e.textContent=n>300?'Maximum 300 words':''; f.setAttribute('aria-invalid',String(n>300));});</script>`);
  const text = Array.from({length:360}, (_, i) => `fact${i + 1}`).join(' ');
  await page.locator('#experience').fill(text);
  await page.bringToFront();
  await page.waitForTimeout(1200);
  const raw = await promisify(execFile)(process.env.JARVIS_HANDS, ['windows'], {windowsHide:true});
  const windows = JSON.parse(raw.stdout.trim().split('\n').at(-1)).windows ?? [];
  const matches = windows.filter(w => String(w.title ?? '').includes('Jarvis UIA Fixture'));
  if (matches.length !== 1) throw new Error(`Expected one fixture window, found ${matches.length}.`);
  const output = await tools.find(t => t.name === 'read_window').execute({target:`window:${matches[0].id}`});
  const limits = JSON.parse(await tools.find(t => t.name === 'find_form_text_limits').execute({message:output})).limits;
  assert.deepEqual(limits, [{unit:'words', maximum:300}]);
  const candidates = JSON.parse(await tools.find(t => t.name === 'find_window_form_field').execute({target:'Work Experience'})).candidates;
  if (candidates.length !== 1) throw new Error(`Expected one observed experience field, found ${candidates.length}.`);
  const id = Number(candidates[0].id);
  const result = JSON.parse(await tools.find(t => t.name === 'read_form_field').execute({id}));
  assert.equal(result.value, text);
  assert.equal(result.value.split(/\s+/).length, 360);
  const check = tools.find(t => t.name === 'check_form_text_limit');
  assert.equal(JSON.parse(await check.execute({text:result.value, ...limits[0]})).withinLimit, false);
  if (process.env.JARVIS_FIXTURE_READ_ONLY === '1') {
    console.log(JSON.stringify({browser:'Brave temporary profile', matchedField:true, fieldWords:360, detectedLimit:300, exactValue:true}));
  } else {
  const ui = JSON.parse((await promisify(execFile)(process.env.JARVIS_HANDS, ['ui', `window:${matches[0].id}`, 'controls'], {windowsHide:true})).stdout.trim().split('\n').at(-1));
  const password = ui.controls.find(c => /password/i.test(c.label ?? ''));
  if (!password) throw new Error('Fixture password field was not exposed by accessibility.');
  const native = async (field, label) => JSON.parse((await promisify(execFile)(process.env.JARVIS_HANDS, ['read-field', `window:${matches[0].id}`, String(field.id), label, field.role, JSON.stringify(field.bounds)], {windowsHide:true})).stdout.trim().split('\n').at(-1));
  const denied = await native(password, password.label);
  assert.equal(denied.ok, false);
  assert.equal('value' in denied, false);
  const field = ui.controls.find(c => c.id === id);
  const stale = await native(field, 'Wrong field');
  assert.equal(stale.ok, false);
  assert.equal('value' in stale, false);
  await page.locator('#experience').fill('x'.repeat(12001));
  await tools.find(t => t.name === 'read_window').execute({target:`window:${matches[0].id}`});
  try {
    const observed = JSON.parse(await tools.find(t => t.name === 'read_form_field').execute({id}));
    throw new Error(`Expected oversized field refusal, received ${observed.value.length} characters.`);
  } catch (error) { if (!/too large/i.test(error.message)) throw error; }
  await page.locator('#experience').fill(text);
  const beforeEdit = await tools.find(t => t.name === 'read_window').execute({target:`window:${matches[0].id}`});
  const editId = Number(beforeEdit.split('\n').find(s => /(?:text field|text area).*Professional Experience/i.test(s))?.match(/^\s*(\d+)/)?.[1]);
  assert.ok(editId);
  const replacement = text.split(/\s+/).slice(0,294).join(' ');
  assert.equal(JSON.parse(await check.execute({text:replacement, ...limits[0]})).withinLimit, true);
  await assert.rejects(tools.find(t => t.name === 'act_in_app').execute({target:`window:${matches[0].id}`, steps:[{do:'fill', id:editId, text:replacement}]}), /switched off/i);
  assert.equal(await page.locator('#experience').inputValue(), text);
  allowActions = true;
  await tools.find(t => t.name === 'act_in_app').execute({target:`window:${matches[0].id}`, steps:[{do:'fill', id:editId, text:replacement}]});
  allowActions = false;
  const after = await tools.find(t => t.name === 'read_window').execute({target:`window:${matches[0].id}`});
  const afterId = Number(after.split('\n').find(s => /(?:text field|text area).*Professional Experience/i.test(s))?.match(/^\s*(\d+)/)?.[1]);
  assert.equal(JSON.parse(await tools.find(t => t.name === 'read_form_field').execute({id:afterId})).value, replacement);
  assert.equal(await page.locator('#error').textContent(), '');
  assert.equal(await page.locator('#experience').getAttribute('aria-invalid'), 'false');
  assert.equal(await page.locator('#other').inputValue(), 'keep unchanged');
  assert.equal(await page.evaluate(() => window.submissions), 0);
  console.log(JSON.stringify({browser:'Brave temporary profile', fieldWords:360, detectedLimit:300, after:294, actionsOffRefused:true, jarvisFill:true, exactValue:true, truncated:false, passwordRefused:true, staleFieldRefused:true, oversizedRefused:true, unrelatedPreserved:true, submissions:0}));
  }
} finally { await browser.close(); }
