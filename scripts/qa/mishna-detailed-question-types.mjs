import 'reflect-metadata';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {MoodleQuestionSyncService} from '../../src/render/moodle-question-sync.service.ts';
import {contextForMoodle,readForm,fields} from './audit-berakhot-review.mjs';
import {read,save,root} from './mishna-detailed-review.mjs';
import {parse,slots,origin,value,canonical} from './mishna-cross-unit-review.mjs';
import {documentFor,textOf} from './mishna-cross-unit-format.mjs';

process.env.MOODLE_STORAGE_STATE_PATH??='output/qa/live/moodle-storage-state.json';
const service=new MoodleQuestionSyncService(undefined);
const worksheet=cmid=>`${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`;
const jobs=[{cmid:1847723,slot:'slot-204050',kind:'gapfill',answer:'ידך'},{cmid:1847726,slot:'slot-200307',kind:'gapfill',answer:'בליעל'},{cmid:1847723,slot:'slot-199945',kind:'ranking'},{cmid:1847745,slot:'slot-203590',kind:'submission'}];
async function layout(c,cmid){const r=await c.get(worksheet(cmid));assert.ok(r.ok());const html=await r.text(),d=parse(html,r.url()),questions=slots(d);return{html,d,questions};}
function payload(job,q,m){
 const d=documentFor(value(q.fields,'questiontext[text]')),common={'idnumber':`${value(q.fields,'idnumber')||q.slot}_review_20261104`,'generalfeedback[text]':value(q.fields,'generalfeedback[text]')??''};let mark=0,type='essay';
 if(job.kind==='gapfill'){
  assert.ok(['ידך','בליעל'].includes(job.answer));type='gapfill';
  const p=d.createElement('p');p.dir='rtl';p.style.cssText="font-family:'Assistant',Arial,sans-serif;font-size:1.125rem;line-height:1.7;margin:18px 0;";p.textContent=`המילה: [${job.answer}]`;d.body.append(p);
  const positive=m.slots.map(s=>Number(s.maxmark)).filter(n=>n>0);assert.ok(positive.length);mark=positive[0];
  Object.assign(common,{answerdisplay:'gapfill',delimitchars:'[]','wronganswers[text]':'',disableregex:'1',letterhints:'0',casesensitive:'0',penalty:'1','hint[0][text]':'','hint[1][text]':'','hintclearwrong[0]':'0','hintshownumcorrect[0]':'0','hintclearwrong[1]':'0','hintshownumcorrect[1]':'0','correctfeedback[text]':'<p>נכון.</p>','incorrectfeedback[text]':'<p>התשובה אינה נכונה. חזרו לפסוקים ובדקו את המילה.</p>'});
 }else{
  Object.assign(common,{responseformat:job.kind==='ranking'?'editor':'editorfilepicker',responserequired:'1',responsefieldlines:job.kind==='ranking'?'20':'10',attachments:job.kind==='submission'?'3':'0',attachmentsrequired:'0',minwordlimit:'0',maxwordlimit:'0'});
  if(job.kind==='ranking'){
   const source=q.fields.filter(f=>/^answer\[\d+\]\[text\]$/u.test(f.name)&&f.value).map(f=>textOf(f.value));assert.equal(source.length,7);
   const note=d.createElement('p');note.textContent='זהו דירוג אישי. אין סדר אחד נכון; מלאו לכל מצווה דירוג מ־1 עד 7, בלי לחזור על אותו מספר.';note.style.cssText="font-family:'Assistant',Arial,sans-serif;font-size:1.125rem;line-height:1.7;";d.body.append(note);
   const table=d.createElement('table');table.dir='rtl';table.style.cssText="width:100%;border-collapse:collapse;font-family:'Assistant',Arial,sans-serif;font-size:1.125rem;";
   const row=(a,b,head=false)=>{const tr=table.insertRow();for(const text of [a,b]){const td=d.createElement(head?'th':'td');td.style.cssText='border:1px solid #b8d4e5;padding:8px;min-width:70px;text-align:right;';td.textContent=text||'\u00a0';tr.append(td);}};row('המצווה','הדירוג שלי',true);for(const label of source)row(label,'');common['responsetemplate[text]']=table.outerHTML;
  }else{
   const p=d.createElement('p');p.textContent='הגישו כאן את הפרומפט, התוצר והרפלקציה. אפשר להקליד תשובה או לצרף קובץ באמצעות העורך. המורה יבדוק את התוצר.';p.style.cssText="font-family:'Assistant',Arial,sans-serif;font-size:1.125rem;line-height:1.7;font-weight:700;";d.body.append(p);mark=m.slots.map(s=>Number(s.maxmark)).find(n=>n>0);assert.ok(mark>0);
  }
 }
 const questionText=d.body.innerHTML;d.defaultView.close();return{questionType:type,questionName:q.name,questionText,defaultMark:mark,fieldValues:common,addonPage:q.page,worksheetUrl:worksheet(job.cmid)};
}
export async function run(c){
 const approved=read('protected.json'),receipts=fs.existsSync(`${root}/type-receipts.json`)?read('type-receipts.json'):[];
 for(const job of jobs){
  if(receipts.some(r=>r.cmid===job.cmid&&r.oldSlot===job.slot&&r.complete))continue;assert.ok(!approved.cmids.includes(job.cmid));
  const m=read(`before/module-${job.cmid}.json`),q=m.questions.find(q=>q.slot===job.slot);assert.ok(q&&!approved.entryIds.includes(q.entryId));
  const response=await c.get(`${origin}/mod/moeworksheets/report.php?id=${job.cmid}&mode=overview`),report=parse(await response.text(),response.url());assert.ok(/ניסיונות מענה:\s*0/u.test(report.querySelector('#region-main')?.textContent),'Existing student attempts: stop structural changes');report.defaultView.close();
  const current=await layout(c,job.cmid),old=current.questions.find(x=>x.slot===job.slot),key=`${job.cmid}-${job.slot}`,name=`types/${key}.json`;let state=fs.existsSync(`${root}/${name}`)?read(name):null;
  if(!state){assert.ok(old);const form=await readForm(c,old.url),f=fields(form);form.ownerDocument.defaultView.close();save(name,{job,original:q,currentBefore:current.questions,fieldsBefore:f,payload:payload(job,{...q,fields:f},m)});state=read(name);}
  let replacement=state.created;
  if(!replacement){assert.ok(old);const form=await readForm(c,old.url);assert.deepEqual(canonical(fields(form)),canonical(state.fieldsBefore),'Concurrent question edit detected');form.ownerDocument.defaultView.close();const result=await service.createQuestion(state.payload);assert.equal(result.createdQuestions.length,1);replacement=result.createdQuestions[0];state.created=replacement;save(name,state);}
  const live=await service.listQuestions({worksheetUrl:worksheet(job.cmid)}),next=live.questions.find(x=>x.slotId===replacement.slotId);assert.ok(next);assert.equal(next.questionType,`qtype_${state.payload.questionType}`);
  const fresh=await readForm(c,`${origin}/question/bank/editquestion/question.php?cmid=${job.cmid}&id=${next.questionId}&returnurl=${encodeURIComponent(`/mod/moeworksheets/edit.php?cmid=${job.cmid}`)}`),newFields=fields(fresh);fresh.ownerDocument.defaultView.close();
  assert.equal(textOf(value(newFields,'questiontext[text]')),textOf(state.payload.questionText));if(value(newFields,'defaultmark')!==undefined)assert.equal(Number(value(newFields,'defaultmark')),state.payload.defaultMark);
  if(job.kind==='gapfill'){assert.equal(value(newFields,'answerdisplay'),'gapfill');assert.ok(value(newFields,'questiontext[text]').includes(`[${job.answer}]`));assert.ok(!newFields.some(f=>/^hint\[\d+\]\[text\]$/u.test(f.name)&&textOf(f.value)));}
  else{assert.equal(value(newFields,'responseformat'),state.payload.fieldValues.responseformat);assert.equal(value(newFields,'responsefieldlines'),state.payload.fieldValues.responsefieldlines);}
  if(old){
   const now=await layout(c,job.cmid),el=now.d.getElementById(job.slot),remove=el?.querySelector('a[data-action="delete"]')?.href,config=JSON.parse(now.html.match(/init_resource_toolbox\((\{.*?\})\);/u)?.[1]??'null');assert.ok(remove&&config);const sectionId=el.closest('li.section')?.id.replace('section-','');assert.ok(sectionId);
   const moved=await c.post(new URL(config.ajaxurl,origin).href,{form:{sesskey:new URL(remove).searchParams.get('sesskey'),courseid:String(config.courseid),moeworksheetsid:String(config.moeworksheetsid),class:'resource',field:'move',id:String(replacement.slotId),previousid:job.slot.replace('slot-',''),page:String(q.page),sectionId}});assert.ok(moved.ok());assert.ok(!(await moved.json()).error);now.d.defaultView.close();
   const mark=await c.post(new URL(config.ajaxurl,origin).href,{form:{sesskey:new URL(remove).searchParams.get('sesskey'),courseid:String(config.courseid),moeworksheetsid:String(config.moeworksheetsid),class:'resource',field:'updatemaxmark',id:String(replacement.slotId),maxmark:String(state.payload.defaultMark)}});assert.ok(mark.ok());assert.ok(!(await mark.json()).error);
   const check=await layout(c,job.cmid),at=check.questions.findIndex(q=>q.slot===job.slot);assert.equal(check.questions[at+1].slot,`slot-${replacement.slotId}`);assert.equal(check.questions[at+1].page,q.page);check.d.defaultView.close();
   await service.deleteQuestions({worksheetUrl:worksheet(job.cmid),slotIds:[Number(job.slot.replace('slot-',''))]});
  }
  const after=await layout(c,job.cmid),expected=state.currentBefore.map(s=>s.slot===job.slot?{...s,slot:`slot-${replacement.slotId}`,type:`qtype_${state.payload.questionType}`,maxmark:String(state.payload.defaultMark)}:s);
  const simple=list=>list.map(({slot,page,type,name,maxmark})=>({slot,page,type,name,maxmark:Number(maxmark)}));assert.deepEqual(simple(after.questions),simple(expected),'Preserve all other question positions and marks');after.d.defaultView.close();current.d.defaultView.close();
  const receipt={cmid:job.cmid,oldSlot:job.slot,newSlot:`slot-${replacement.slotId}`,questionId:next.questionId,kind:job.kind,answer:job.answer,defaultMark:state.payload.defaultMark,complete:true,verifiedAt:new Date().toISOString()};receipts.push(receipt);save('type-receipts.json',receipts);console.log(JSON.stringify(receipt));
 }
}
assert.ok(process.argv.includes('--apply'),'Explicit write flag required');const c=await contextForMoodle();try{await run(c);}finally{await c.dispose();}
