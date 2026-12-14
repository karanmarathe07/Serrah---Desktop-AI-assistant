import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {officeTool} from '../swarm-office.mjs';
import {verifyArtifact} from '../swarm-verify.mjs';
import {deliverReviewed} from '../swarm-delivery.mjs';

test('generated Office files contain the supplied data and delivery rejects changes',async t=>{
  const root=await fs.mkdtemp(path.resolve('swarm-office-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:4}));
  await fs.mkdir(path.join(root,'files'));
  const tool=officeTool({dir:root,readOnly:[]},()=>true,root);
  const state={id:'reviewed',destination:'desktop',artifacts:[]};
  const options={home:root,desktop:root,active:()=>true,workerDir:()=>root,readOnly:[]};
  for(const args of [{filename:'Compare.xlsx',rows:[['Model','Cost'],['Example',4]]},{filename:'Compare.pptx',slides:[{title:'Example',lines:['Cost 4']}]}]){
    const file=path.join(root,await tool.execute(args));
    const result=await verifyArtifact(file);
    assert.match(result.checks.join(' '),/Example/);
    state.artifacts.push({path:file,name:args.filename,digest:result.digest,validation:'passed'});
  }
  const delivered=await deliverReviewed(state,options);
  assert.equal(delivered.length,2);
  await assert.rejects(deliverReviewed(state,options),/EEXIST/);
  await fs.appendFile(state.artifacts[0].path,'changed');
  await assert.rejects(deliverReviewed({...state,id:'new'},options),/changed/);
});
