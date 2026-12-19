import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-learning-tool-'));
process.env.JARVIS_DATA_DIR = root;
process.env.JARVIS_CONTINUOUS_LEARNING = '1';
const {createTools} = await import('../tools.mjs');
const {listSkills} = await import('../skills.mjs');
const {listCandidates} = await import('../learning-experience.mjs');
const {DATA_DIR} = await import('../datadir.mjs');

test('save_skill stages teaching without exposing an active skill', async t => {
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  const noop = async () => {};
  let reported = 0;
  const {tools} = createTools({allowActions:false, ui:()=>{}, ask:async()=>false, openUrl:noop, onCommitments:noop, showList:noop, fmtWhen:String, commitmentsText:()=>'', userName:'Test', skills:{changed:()=>{}, candidate:()=>reported++}});
  const result = await tools.find(tool => tool.name === 'save_skill').execute({name:'Export table', description:'Export a table as CSV', steps:'Choose a table and export as CSV.'});
  assert.match(result, /inactive learning candidate/);
  assert.equal(reported, 1);
  assert.equal(listSkills().length, 0);
  assert.equal((await listCandidates(path.join(DATA_DIR, 'learning', 'candidates'))).length, 1);
  delete process.env.JARVIS_CONTINUOUS_LEARNING;
  const legacy = await tools.find(tool => tool.name === 'save_skill').execute({name:'Export report', description:'Export a report as CSV', steps:'Choose a report and export as CSV.'});
  assert.match(legacy, /Learned the skill/);
  assert.equal(listSkills().length, 1);
});
