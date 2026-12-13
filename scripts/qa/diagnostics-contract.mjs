import 'reflect-metadata';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import net from 'node:net';
import {DiagnosticsService,classifyFailure,safeOperation} from '../../src/diagnostics/diagnostics.service.ts';

const directory=await fs.mkdtemp(path.join(os.tmpdir(),'word-diagnostics-'));
process.env.DIAGNOSTICS_DIR=directory;
const secret='PRIVATE_LESSON_PASSWORD_123';
assert.equal(safeOperation(`/word-flow/drafts/${randomUUID()}?password=${secret}`),'word-flow/drafts/:id');
assert.equal(classifyFailure(new Error(`HTTP 403 ${secret}`),400),'upstream_auth');
assert.equal(classifyFailure(new Error(`ENOSPC ${secret}`),500),'storage_error');
let service=new DiagnosticsService();await service.onModuleInit();
const incident=service.record({source:'server',code:classifyFailure(new Error(secret),500),operation:`/render/${randomUUID()}?password=${secret}`,requestId:randomUUID(),status:500});
assert.equal(service.resolve(incident.id),true);assert.equal(service.resolve('missing'),false);
await service.onModuleDestroy();
assert.ok(!(await fs.readFile(path.join(directory,'incidents.jsonl'),'utf8')).includes(secret));
service=new DiagnosticsService();await service.onModuleInit();assert.equal(service.recent()[0].resolved,true);await service.onModuleDestroy();

const socket=net.createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));
const key=randomUUID(),origin=`http://127.0.0.1:${port}`;
const child=spawn(process.execPath,['--import','tsx','src/main.ts'],{env:{...process.env,PORT:String(port),WORD_AUTOMATION_API_KEY:key,DIAGNOSTICS_DIR:directory},stdio:['ignore','pipe','pipe']});
let output='';child.stdout.on('data',d=>{output+=d;});child.stderr.on('data',d=>{output+=d;});
try{
 const deadline=Date.now()+30000;let ready=false;
 while(Date.now()<deadline){try{const r=await fetch(`${origin}/ready`,{signal:AbortSignal.timeout(1500)});if(r.ok){ready=true;break;}}catch{}if(child.exitCode!==null)break;await new Promise(r=>setTimeout(r,200));}
 assert.ok(ready,`API failed to start: ${output.slice(-1500)}`);
 assert.equal((await fetch(`${origin}/diagnostics`)).status,401);
 const headers={'x-word-automation-key':key,'Content-Type':'application/json'};
 const id=randomUUID();
 const rejected=await fetch(`${origin}/render/parsed-lesson`,{method:'POST',headers:{...headers,'x-request-id':id},body:'{}'});
 assert.equal(rejected.status,400);assert.equal(rejected.headers.get('x-request-id'),id);assert.ok(rejected.headers.get('x-incident-id'));
 const browser=await fetch(`${origin}/diagnostics/client-events`,{method:'POST',headers,body:JSON.stringify({code:'client_error',operation:`/word-flow?password=${secret}`,message:secret,requestId:randomUUID()})});assert.equal(browser.status,201);
 const invalid=await fetch(`${origin}/diagnostics/client-events`,{method:'POST',headers,body:JSON.stringify({code:secret,operation:'/word-flow'})});assert.equal(invalid.status,400);
 const json=await(await fetch(`${origin}/diagnostics`,{headers})).json();assert.ok(json.system.ready);assert.ok(json.incidents.some(e=>e.requestId===id));assert.ok(!JSON.stringify(json).includes(secret));assert.equal(json.incidents.filter(e=>e.source==='browser').length,1);
 const newest=json.incidents[0];assert.equal((await fetch(`${origin}/diagnostics/incidents/${newest.id}/resolve`,{method:'POST',headers})).status,201);
 assert.ok((await(await fetch(`${origin}/diagnostics`,{headers})).json()).incidents.find(e=>e.id===newest.id).resolved);
 console.log(JSON.stringify({status:'passed',checks:['classification','redaction','persistent-history','resolution-restart','api-authentication','public-readiness','request-correlation','client-report','invalid-report','resolve-readback']}));
}finally{
 child.kill();await new Promise(resolve=>{if(child.exitCode!==null)resolve();else child.once('exit',resolve);});
 assert.equal(path.dirname(path.resolve(directory)),path.resolve(os.tmpdir()));assert.ok(path.basename(directory).startsWith('word-diagnostics-'));
 await fs.rm(directory,{recursive:true,force:true});
}
