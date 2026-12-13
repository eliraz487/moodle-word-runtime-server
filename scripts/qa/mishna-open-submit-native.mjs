import assert from 'node:assert/strict';
import fs from 'node:fs';
import {contextForMoodle} from './audit-berakhot-review.mjs';
import {doc,parse,slots,origin,value} from './mishna-cross-unit-review.mjs';
import {read,save,root} from './mishna-open-submit.mjs';

function objectAfter(text,marker){
 const at=text.indexOf(marker);assert.ok(at>=0,`Missing native initializer ${marker}`);const start=text.indexOf('{',at);let depth=0,quoted=false,escape=false;
 for(let i=start;i<text.length;i++){const c=text[i];if(escape){escape=false;continue;}if(quoted&&c==='\\'){escape=true;continue;}if(c==='"'){quoted=!quoted;continue;}if(!quoted){if(c==='{')depth++;else if(c==='}'&&--depth===0)return JSON.parse(text.slice(start,i+1));}}
 assert.fail('Unterminated native initializer');
}
async function submit(c,d){
 const button=d.querySelector('.que [name$="_-submit"]');assert.ok(button&&!button.disabled,'A real per-question submit control is required');const form=button.form;assert.equal(new URL(form.action).pathname,'/question/bank/previewquestion/preview.php');
 const data=new URLSearchParams();for(const e of form.querySelectorAll('input[name],textarea[name],select[name]')){if(e.disabled||['submit','button','reset','file'].includes(e.type)||(['checkbox','radio'].includes(e.type)&&!e.checked))continue;data.append(e.name,e.value);}data.set(button.name,button.value);
 const r=await c.post(form.action,{data:data.toString(),headers:{'Content-Type':'application/x-www-form-urlencoded'},timeout:60000});assert.ok(r.ok());assert.equal(new URL(r.url()).pathname,'/question/bank/previewquestion/preview.php');return parse(await r.text(),r.url());
}
const observe=d=>({state:d.querySelector('.que .state')?.textContent.trim(),feedback:d.querySelector('.que .outcome')?.textContent.trim()??'',validation:d.querySelector('.que .validationerror')?.textContent.trim()??'',correct:d.querySelector('.que')?.classList.contains('correct')??false,submitted:/הוגש/u.test(d.querySelector('.que .outcome')?.textContent??'')});
async function attach(c,d){
 const cfg=objectAfter(d.documentElement.innerHTML,'M.form_filemanager.init(Y,'),repository=Object.values(cfg.filepicker.repositories).find(r=>r.type==='upload');assert.ok(repository);
 const sesskey=d.querySelector('input[name=sesskey]')?.value??d.documentElement.innerHTML.match(/"sesskey":"([^"]+)"/u)?.[1];assert.ok(sesskey);
 const accepted=cfg.accepted_types??['*'];let file={name:'qa-submission.txt',mimeType:'text/plain',buffer:Buffer.from('Teacher-preview QA attachment only. No student submission.\n')},accept='*';
 if(!accepted.includes('*')&&!accepted.includes('.txt')){
  if(accepted.includes('.wav')||accepted.includes('audio')){const buffer=Buffer.alloc(16044);buffer.write('RIFF');buffer.writeUInt32LE(buffer.length-8,4);buffer.write('WAVEfmt ',8);buffer.writeUInt32LE(16,16);buffer.writeUInt16LE(1,20);buffer.writeUInt16LE(1,22);buffer.writeUInt32LE(8000,24);buffer.writeUInt32LE(16000,28);buffer.writeUInt16LE(2,32);buffer.writeUInt16LE(16,34);buffer.write('data',36);buffer.writeUInt32LE(16000,40);file={name:'qa-submission.wav',mimeType:'audio/wav',buffer};accept='.wav';}
  else if(accepted.includes('.png')||accepted.includes('image')){file={name:'qa-submission.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1ZkAAAAASUVORK5CYII=','base64')};accept='.png';}
  else assert.fail(`No valid QA fixture for these accepted types: ${JSON.stringify(accepted)}`);
 }else if(!accepted.includes('*'))accept='.txt';
 const r=await c.post(`${origin}/repository/repository_ajax.php?action=upload`,{multipart:{repo_upload_file:file,repo_id:String(repository.id),p:'0',page:'',env:'filemanager',sesskey,client_id:cfg.client_id,itemid:String(cfg.itemid),maxbytes:String(cfg.maxbytes),areamaxbytes:String(cfg.areamaxbytes),ctx_id:String(cfg.context?.id??cfg.context),savepath:'/',license:cfg.defaultlicense??'allrightsreserved',author:'',title:file.name,'accepted_types[]':accept},timeout:60000});assert.ok(r.ok());const data=await r.json();assert.ok(!data.error&&data.url,'Native upload must succeed');
}
const results=fs.existsSync(`${root}/native-qa.json`)?read('native-qa.json'):[],selected=(process.env.MISHNA_SUBMIT_QA_CMIDS??'').split(',').filter(Boolean).map(Number),limit=Number(process.env.MISHNA_SUBMIT_QA_LIMIT??0),sample=process.env.MISHNA_SUBMIT_QA_SAMPLE==='1',sampleKeys=new Set();
const c=await contextForMoodle(),jobs=read('plan.json');let cursor=0,done=0,failure;
async function worker(){let currentModule,activeSlots;
 while(!failure&&cursor<jobs.length){const job=jobs[cursor++];try{
  if(selected.length&&!selected.includes(job.cmid))continue;
  if(sample){const m=read(`before/module-${job.cmid}.json`),q=m.questions.find(q=>q.slot===job.slot),key=[m.sectionId,job.mode,job.recording,value(q.fields,'responseformat'),Number(q.maxmark)===0,/<table\b/iu.test(value(q.fields,'responsetemplate[text]')??'')].join(':');if(sampleKeys.has(key)&&!(/<img\b/iu.test(value(q.fields,'questiontext[text]')??'')&&job.type==='qtype_essay'))continue;sampleKeys.add(key);}
  const receipt=read('receipts.json').find(r=>r.cmid===job.cmid&&r.oldSlot===job.slot&&r.complete);if(!receipt)continue;
  if(results.some(r=>r.cmid===job.cmid&&r.oldSlot===job.slot&&r.passed))continue;
  if(currentModule!==job.cmid){const d=await doc(c,`${origin}/mod/moeworksheets/edit.php?cmid=${job.cmid}`);activeSlots=slots(d);currentModule=job.cmid;d.defaultView.close();}
  let q=activeSlots.find(s=>s.slot===(receipt.newSlot??job.slot));
  if(!q||q.qid!==receipt.newQuestionId){const d=await doc(c,`${origin}/mod/moeworksheets/edit.php?cmid=${job.cmid}`);activeSlots=slots(d);d.defaultView.close();q=activeSlots.find(s=>s.slot===(receipt.newSlot??job.slot));}
  assert.ok(q&&q.type==='qtype_essayautograde');let p=await doc(c,q.previewUrl);assert.equal(new URL(p.URL).pathname,'/question/bank/previewquestion/preview.php');assert.ok(p.querySelector('.que [name$="_-submit"]'));
  const result={cmid:job.cmid,oldSlot:job.slot,slot:q.slot,qid:q.qid,mode:job.mode,checks:[]};
  if(job.mode==='words'){
   const original=read(`before/module-${job.cmid}.json`).questions.find(q=>q.slot===job.slot),template=value(original.fields,'responsetemplate[text]')??'',format=value(original.fields,'responseformat');
   for(const [words,text]of [[0,''],[4,'זוהי תשובה לבדיקה בלבד'],[5,'זוהי תשובה קצרה לבדיקה בלבד']]){
    const input=p.querySelector('.que textarea[name$="_answer"]');assert.ok(input);input.value=['editor','editorfilepicker'].includes(format)?`${template}<p>${text}</p>`:`${template}${template?'\n':''}${text}`;
    const next=await submit(c,p);p.defaultView.close();p=next;const state=observe(p);result.checks.push({words,...state});assert.equal(state.submitted,words===5,'Acknowledge only five student words, not prepared table text');if(words===5&&Number(q.maxmark)>0)assert.ok(state.correct);
   }
  }else{
   let next=await submit(c,p);p.defaultView.close();p=next;const empty=observe(p);assert.equal(empty.submitted,false,'Do not acknowledge an absent file');result.checks.push({file:false,...empty});
   await attach(c,p);next=await submit(c,p);p.defaultView.close();p=next;const attached=observe(p);assert.ok(attached.submitted&&(attached.correct||Number(q.maxmark)===0),'A real attached file must be acknowledged without typing words');result.checks.push({file:true,...attached});
  }
  result.passed=true;results.push(result);save('native-qa.json',results);p.defaultView.close();console.log(JSON.stringify({cmid:job.cmid,slot:q.slot,mode:job.mode,passed:true,done:results.length}));if(limit&&++done>=limit)break;
 }catch(e){failure??=e;}}
}
try{await Promise.all(Array.from({length:limit?1:2},()=>worker()));if(failure)throw failure;}catch(error){console.error(JSON.stringify({error:error.name,message:error.message.split('\n')[0]}));process.exitCode=1;}finally{await c.dispose();}
