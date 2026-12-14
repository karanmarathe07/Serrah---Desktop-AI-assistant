import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import fs from 'node:fs/promises';
import path from 'node:path';
import {test} from 'node:test';
import {createResourceLocks} from '../swarm.mjs';
import {createAgents} from '../agents.mjs';
import * as safety from '../safety.mjs';
import {verifyArtifact} from '../swarm-verify.mjs';

for (const artifact of [
  {filename:'Data.xlsx',rows:[['Model','Cost'],['Sample','0.024']]},
  {filename:'Data.pptx',slides:[{title:'Sample',lines:['Cost 0.024']}]}
]) test(`real child IPC generates and reviews ${artifact.filename} without a follow-up writer call`, {timeout:30000}, async t=>{
  const root=await fs.mkdtemp(path.resolve('swarm-worker-'));
  const fake=path.join(root,'model.mjs');
  await fs.writeFile(fake,`export default class {
    constructor(options){this.tools=options.tools}
    prompt(){
      const tools=this.tools;
      async function* run(){
        const verify=tools.find(t=>t.name==='verify_artifact');
        if(verify){
          if(tools.some(t=>['run_command','write_file','create_office_file','setup_skill_dependency'].includes(t.name))) throw Error('Reviewer can mutate');
          const file=process.env.ASSIGNED;
          try {
            await verify.execute({path:process.env.UNASSIGNED},{});
            throw Error('Reviewer was able to verify an unassigned file');
          } catch(e) { if(!e.message.includes('not assigned')) throw e; }
          const evidence=JSON.parse(await verify.execute({path:file},{}));
          if(!evidence.digest) throw Error('Missing evidence');
          yield {type:'tool_call_start',name:'finish',toolCallId:'b'};
          await tools.find(t=>t.name==='finish').execute({outcome:'Checked',report:'File opened.',verification:{status:'passed_with_warnings',findings:evidence.checks.slice(0,2)}},{});
          yield {type:'tool_call_end',toolCallId:'b'};
          return;
        }
        if(tools.some(t=>['write_file','run_command','send_agent'].includes(t.name))) throw Error('Excess capability');
        const name='create_office_file';
        yield {type:'tool_call_start',name,toolCallId:'a'};
        await tools.find(t=>t.name===name).execute(${JSON.stringify(artifact)},{});
        yield {type:'tool_call_end',name,toolCallId:'a'};
        throw Error('Unexpected additional model call');
      }
      return {[Symbol.asyncIterator]:run,then:()=>Promise.resolve()};
    }
  }`);
  const locks=createResourceLocks();
  let assigned;
  const manager=createAgents({root,home:root,safety,userName:'Test',ui:()=>{},
    runner:fileURLToPath(new URL(process.env.SWARM_TEST_BUNDLE ? '../dist/agentrun.mjs':'../agentrun.mjs', import.meta.url)),
    fork:(file,args,options)=>fork(file,args,{...options,env:{...options.env,ASSIGNED:assigned,UNASSIGNED:fake,USERPROFILE:root,HOME:root,JARVIS_DATA_DIR:root,JARVIS_FAKE_AGENT:fake,JARVIS_AGENT_BROWSER:'off'}}),
    config:{allowActions:()=>true,resourceLocks:locks,model:async()=>({provider:'test',model:'test',route:'api'})}});
  t.after(async()=>{manager.stopAll();await fs.rm(root,{recursive:true,force:true,maxRetries:5});});
  const ended=new Promise(resolve=>manager.onSettled(resolve));
  const a=await manager.start({swarmId:'workflow',taskId:'writer',officeOnly:true,type:'maker',title:artifact.filename,brief:'Make the file.'});
  const result=await ended;
  assert.equal(result.state,'done',result.reason);
  assert.deepEqual(locks.snapshot(),[]);
  const file=manager.get(a.id).result.files[0].path;
  assert.match((await verifyArtifact(file)).checks.join(' '),/0\.024/);
  assigned=file;
  const reviewed=new Promise(resolve=>manager.onSettled(resolve));
  const reviewer=await manager.start({swarmId:'workflow',taskId:'review',swarmReadOnly:true,reviewArtifacts:[file],type:'researcher',title:'Review',brief:'Check the file.'});
  const final=await reviewed;
  assert.equal(final.state,'done',final.reason);
  assert.deepEqual(manager.get(reviewer.id).checkedArtifacts,[file]);
  assert.equal(manager.get(reviewer.id).result.verification.status,'passed_with_warnings');
  assert.deepEqual(locks.snapshot(),[]);
});
