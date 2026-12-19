// Explicit real-provider smoke run with isolated application settings and normal credential resolution.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
const {provider: configuredProvider, model: configuredModel, customModels, allowActions} = JSON.parse(fs.readFileSync(path.join(os.homedir(),'Jarvis','Data','settings.json')));
const provider = process.env.JARVIS_BENCH_PROVIDER || configuredProvider;
const model = process.env.JARVIS_BENCH_MODEL || configuredModel;
if (!allowActions || !provider || !model) throw Error('Select a model and enable agents first.');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-swarm-live-'));
const data = path.join(root,'Jarvis','Data');
fs.mkdirSync(data,{recursive:true});
fs.writeFileSync(path.join(data,'settings.json'), JSON.stringify({provider,model,customModels,allowActions,skipAllow:false,voice:false,onboarded:true,setupVersion:2,swarmEnabled:true,swarmWorkers:10,swarmTokens:500000,learnSkills:process.env.JARVIS_CONTINUOUS_LEARNING === '1'}));
console.log(data);
const child = spawn(process.execPath,[fileURLToPath(new URL('../sidekick.mjs',import.meta.url))],{env:{...process.env,JARVIS_DATA_DIR:root,JARVIS_SWARM:'1',JARVIS_SKILL_RUNTIME:'1',JARVIS_AGENT_BROWSER:'off',JARVIS_FAKE_AGENT:''},stdio:['pipe','pipe','pipe']});
const stderrLog = fs.createWriteStream(path.join(data,'sidecar.stderr.log'));
child.stderr.pipe(stderrLog);
const eventsLog = fs.createWriteStream(path.join(data,'bench-events.jsonl'));
const send = m => child.stdin.write(JSON.stringify(m)+'\n');
let request = process.argv[2] || '/swarm Use start_swarm for two read-only researchers. Have one check the Node.js homepage and another the Rust homepage using web_fetch, then post a finding each and have a third independent reviewer cross-check both sources. No other actions.';
if (request === '--catalog') {
  const url = 'https://openrouter.ai/api/v1/models';
  const { checkFetch } = await import('../safety.mjs');
  if ((await checkFetch(url)).level !== 'safe') throw Error('Catalog unavailable.');
  const response = await fetch(url,{redirect:'error',signal:AbortSignal.timeout(20000)});
  const models = (await response.json()).data.filter(m=>/^[a-z0-9-]+\/[a-zA-Z0-9._-]+$/.test(m.id) &&
    Number(m.pricing.prompt)>0 && Number(m.pricing.completion)>0 && m.architecture.output_modalities.join()==='text');
  const rows = models.filter((m,i)=>models.findIndex(n=>n.id.split('/')[0]===m.id.split('/')[0])===i).slice(0,5).map(m=>[
    m.id,m.context_length,m.architecture.input_modalities.join('+'),m.supported_parameters.includes('tools'),
    Number((1e6*m.pricing.prompt).toFixed(6)),Number((1e6*m.pricing.completion).toFixed(6))]);
  if (rows.length!==5) throw Error('Insufficient catalog data.');
  fs.writeFileSync(path.join(data,'catalog.json'), JSON.stringify({url,rows,date:new Date()}));
  request = '/swarm Research and compare these five AI models using the attached live public data. Create an Excel spreadsheet and PowerPoint presentation, independently review both and save in a folder on my Desktop. Use only this source snapshot, already fetched. Do not ask for more information. Each researcher post one finding then finish. Source '+url+' accessed '+new Date().toISOString().slice(0,10)+'. Columns: ID, context tokens, inputs, tools supported, USD per million input tokens, USD per million output tokens. '+JSON.stringify(rows);
}
const timer = setTimeout(()=>child.stdin.end(), 900000);
process.exitCode=1;
child.on('exit',()=>clearTimeout(timer));
let started=false;
readline.createInterface({input:child.stdout}).on('line', line=>{
  let m;
  try { m=JSON.parse(line); } catch {return;}
  if (!started && m.type==='menu') {started=true;send({type:'voice',text:request});}
  const event=m.msg?.event;
  if (m.msg?.kind==='swarm' && event) {
    eventsLog.write(JSON.stringify({at:new Date().toISOString(),...event})+'\n');
    console.log(event.state,event.event,event.taskId || '');
    if (['completed','partially_completed','failed','cancelled'].includes(event.state)) {
      console.log('data', data);
      process.exitCode=event.state==='completed'?0:1;
      setTimeout(()=>child.stdin.end(),1500);
    }
  }
  if(m.msg?.kind==='agents' && m.msg.e?.type==='ask') send({type:'agent_answer',id:m.msg.e.agent.id,allow:false});
  if(m.msg?.kind==='ask') send({type:'answer',id:m.msg.id,text:null});
});
