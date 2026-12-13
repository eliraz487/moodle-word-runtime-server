import assert from 'node:assert/strict';
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
const host=process.env.PROD_SSH_HOST,key=process.env.PROD_SSH_KEY,web=process.env.PROD_PUBLIC_URL;
assert.ok(host&&key&&web,'Set PROD_SSH_HOST, PROD_SSH_KEY and PROD_PUBLIC_URL');
const code=`
import 'reflect-metadata';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {DiagnosticsService} from './src/diagnostics/diagnostics.service.ts';
const origin='http://127.0.0.1:'+(process.env.PORT||3001),headers={'Content-Type':'application/json','x-word-automation-key':process.env.WORD_AUTOMATION_API_KEY||''};
const ready=await fetch(origin+'/ready');assert.equal(ready.status,200);const readiness=await ready.json();
const requestId=randomUUID(),rejected=await fetch(origin+'/render/parsed-lesson',{method:'POST',headers:{...headers,'x-request-id':requestId},body:'{}'});
assert.equal(rejected.status,400);assert.equal(rejected.headers.get('x-request-id'),requestId);
const id=rejected.headers.get('x-incident-id');assert.ok(id);
const before=await(await fetch(origin+'/diagnostics',{headers})).json(),incident=before.incidents.find(i=>i.id===id);assert.ok(incident);assert.ok(incident.frames?.length);
assert.equal((await fetch(origin+'/diagnostics/incidents/'+id+'/resolve',{method:'POST',headers})).status,201);
const browser=await(await fetch(origin+'/diagnostics/client-events',{method:'POST',headers,body:JSON.stringify({code:'client_error',operation:'/word-flow?password=PROD_QA_PRIVATE_VALUE',message:'PROD_QA_PRIVATE_VALUE',requestId:randomUUID()})})).json();assert.ok(browser.accepted);
await fetch(origin+'/diagnostics/incidents/'+browser.id+'/resolve',{method:'POST',headers});
await new Promise(r=>setTimeout(r,150));
const history=new DiagnosticsService();await history.onModuleInit();assert.ok(history.recent().find(i=>i.id===id)?.resolved);assert.ok(history.recent().find(i=>i.id===browser.id)?.resolved);assert.ok(!JSON.stringify(history.recent()).includes('PROD_QA_PRIVATE_VALUE'));await history.onModuleDestroy();
const report=await(await fetch(origin+'/diagnostics',{headers})).json();assert.ok(report.system.ready);
console.log(JSON.stringify({status:'passed',release:readiness.release,checks:['readiness','server-error-captured','request-id','source-location','client-error-captured','redaction','resolve','cold-history-replay'],system:report.system,testIncidentsResolved:[id,browser.id]}));
`;
const output=execFileSync('ssh',['-i',key,'-o','BatchMode=yes','-o','IdentitiesOnly=yes',`${process.env.PROD_SSH_USER??'root'}@${host}`,'docker exec -i word-automation-server node --import tsx --input-type=module'],{input:code,encoding:'utf8',timeout:60000});
const result=JSON.parse(output.trim().split('\n').findLast(line=>line.startsWith('{')&&line.includes('"checks"')));
result.publicChecks=[];
for(const [endpoint,status] of [['/healthz',200],['/readyz',200],['/api/diagnostics',401]]){
 const response=await fetch(new URL(endpoint,web),{signal:AbortSignal.timeout(15000)});await response.arrayBuffer();assert.equal(response.status,status);result.publicChecks.push({endpoint,status:response.status});
}
fs.mkdirSync('output/deploy/20261020',{recursive:true});fs.writeFileSync('output/deploy/20261020/production-diagnostics-verification.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));
