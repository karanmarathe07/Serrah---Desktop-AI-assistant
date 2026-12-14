// Rebuild a defective benchmark comparison from the checked analyst table. Preserve the original checkpoint.
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import Excel from 'exceljs';
import { officeTool } from '../swarm-office.mjs';
import { verifyArtifact } from '../swarm-verify.mjs';
import { deliverReviewed } from '../swarm-delivery.mjs';
import { desktopDir } from '../secondbrain.mjs';
import { checkRead, checkWrite } from '../safety.mjs';

const home = os.homedir();
const data = await fs.realpath(process.argv[2]);
assert.ok(path.basename(path.dirname(path.dirname(data))).startsWith('jarvis-swarm-live-'));
async function read(file) {
  assert.equal(checkRead(file,home).level,'safe');
  return JSON.parse(await fs.readFile(file,'utf8'));
}
const [name] = await fs.readdir(path.join(data,'swarms'));
const state = await read(path.join(data,'swarms',name));
assert.equal(name,state.id+'.json');
assert.match(state.id,/^[a-f0-9-]{36}$/);
assert.ok(state.tasks.some(t=>t.id==='analyst' && t.status==='completed'));
assert.ok(!state.delivery);
assert.match(state.request,/save in a folder on my Desktop/i);
const {rows,date,url} = await read(path.join(data,'catalog.json'));
assert.equal(url,'https://openrouter.ai/api/v1/models');
assert.equal(rows.length,5);
const analyst = state.tasks.find(t=>t.id==='analyst');
assert.equal(analyst.status,'completed');
const report = analyst.result.report.replaceAll(',','');
for (const [id,context,inputs,tools,input,output] of rows) {
  const line = report.split('\n').find(l=>l.includes(id));
  assert.ok(line && line.includes(String(context)) && line.includes(inputs) && tools && /yes/i.test(line),id);
  const rates = line.split('|').slice(5,7).map(s=>Number(s.trim().replace('$','')));
  assert.deepEqual(rates,[input,output]);
}
const dir = await fs.mkdtemp(path.join(data,'..','Agents','recovered-'));
assert.equal(checkWrite(path.join(dir,'files','Comparison.xlsx'),home).level,'safe');
await fs.mkdir(path.join(dir,'files'),{recursive:true});
const tool = officeTool({dir,readOnly:[]},()=>true);
const source = url+' · '+date.slice(0,10);
const ordered = [...rows].sort((a,b)=>a[4]+a[5]-b[4]-b[5]);
const sheet = {filename:'Comparison.xlsx',rows:[
  ['Model','Context tokens','Inputs','Tool calls','Input USD / 1M','Output USD / 1M','Cost for 1M of each','Source'],
  ...ordered.map(([id,c,m,t,i,o])=>[id,c,m,t?'Yes':'No',i,o,Number((i+o).toFixed(6)),source])]};
const deck = {filename:'Comparison.pptx',slides:[
  {title:'Five AI models compared',lines:['All five list tool support and a context window of at least one million tokens.',
    'The lowest combined price for one million input and one million output tokens is $'+sheet.rows[1][6]+' for '+ordered[0][0]+'.',
    'Prices are published catalog rates. Actual charges depend on token mix and routing.',source]},
  {title:'Input and output prices',lines:['USD per million tokens   /   Input   /   Output',...ordered.map(([id,,,,i,o])=>id+'   /   $'+i+'   /   $'+o)]},
  {title:'Context and supported inputs',lines:ordered.map(([id,c,m])=>id+'   /   '+c.toLocaleString('en-US')+' tokens   /   '+m.replaceAll('+',', '))},
  {title:'How to use this comparison',lines:['Filter by the inputs your task needs, then estimate cost with your expected token mix.',
    'Cost = input millions × input rate + output millions × output rate.',
    'Quality, throughput, and latency were outside the catalog data. Test those on your workload before choosing.',
    'Source: '+source]}]};
deck.slides.splice(3,0,{title:'What changes with the token mix?',lines:[
  'At one million input tokens, the highest listed rate is '+(ordered.at(-1)[4]/ordered[0][4]).toFixed(1)+' times the lowest.',
  'At one million output tokens, the highest listed rate is '+(ordered.at(-1)[5]/ordered[0][5]).toFixed(1)+' times the lowest.',
  'With equal input and output volumes, the five costs per million of each are',
  ...[sheet.rows.slice(1).map(r=>r[0].split('/')[1]+' $'+r[6]).join('  •  ')]
]});
const artifacts = await Promise.all([sheet,deck].map(async args=>{
  const file = path.join(dir,await tool.execute(args));
  const check = await verifyArtifact(file);
  assert.ok(check.digest);
  const text = check.checks.join(' ');
  assert.ok(text.includes(url));
  if (file.endsWith('.xlsx')) {
    const book = new Excel.Workbook();
    await book.xlsx.readFile(file);
    assert.deepEqual(book.worksheets[0].getSheetValues().slice(1).map(row=>row.slice(1)),sheet.rows);
  } else {
    assert.match(text,/5 slide/);
    assert.ok(text.includes((Math.max(...rows.map(r=>r[4]))/Math.min(...rows.map(r=>r[4]))).toFixed(1)+' times'));
    assert.ok(text.includes((Math.max(...rows.map(r=>r[5]))/Math.min(...rows.map(r=>r[5]))).toFixed(1)+' times'));
    for(const [id,c,m,,i,o] of ordered) {
      assert.ok(text.includes(id+' / $'+i+' / $'+o));
      assert.ok(text.includes(id+' / '+c.toLocaleString('en-US')+' tokens / '+m.replaceAll('+',', ')));
    }
  }
  return {path:file,name:args.filename,validation:'passed_with_warnings',digest:check.digest};
}));
console.log(await deliverReviewed({id:state.id,destination:'desktop',artifacts},{home,desktop:desktopDir(home),workerDir:()=>dir,readOnly:[],active:()=>true}));
