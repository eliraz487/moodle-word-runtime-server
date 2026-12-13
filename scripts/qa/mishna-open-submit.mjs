import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {contextForMoodle,readForm,fields,serialize} from './audit-berakhot-review.mjs';
import {catalog,snapshot,doc,parse,slots,origin,value,canonical,digest} from './mishna-cross-unit-review.mjs';
import {semantic} from './mishna-detailed-review.mjs';
import {textOf,moodleWordCount} from './mishna-cross-unit-format.mjs';

export const root=path.resolve(process.env.MISHNA_SUBMIT_OUTPUT??'output/qa/live/mishna-open-submit-2026-11-04');
export const read=name=>JSON.parse(fs.readFileSync(path.join(root,name),'utf8'));
export const save=(name,data)=>{const file=path.join(root,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(data,null,2));};
const exists=name=>fs.existsSync(path.join(root,name));
const approved='215554';
const allowed=new Set(['218525','215555','218524','215560','215561']);
const isOpen=q=>/^qtype_essay(?:autograde)?$/u.test(q.type);
async function editing(c,on){
 const d=await doc(c,`${origin}/course/view.php?id=16845`),current=d.body.classList.contains('editing');
 if(current!==on){const f=d.querySelector('form[action$="/editmode.php"]');assert.ok(f);const data=serialize(f);data.delete('submitbutton');if(on)data.set('setmode','on');else data.delete('setmode');const r=await c.post(f.action,{data:data.toString(),headers:{'Content-Type':'application/x-www-form-urlencoded'}});assert.ok(r.ok()&&new URL(r.url()).origin===origin);}
 d.defaultView.close();return current;
}
export async function audit(c){
 const sections=await catalog(c);if(exists('catalog.json'))assert.deepEqual(sections,read('catalog.json'));else save('catalog.json',sections);
 const targets=sections.filter(s=>s.id===approved||allowed.has(s.id));const report=[];
 for(const s of targets)for(const module of s.modules){
  if(s.id!==approved&&module.type!=='moeworksheets')continue;
  const file=`before/module-${module.cmid}.json`,m=exists(file)?read(file):await snapshot(c,module,s);if(!exists(file))save(file,m);
  if(s.id!==approved){const d=await doc(c,`${origin}/mod/moeworksheets/report.php?id=${m.cmid}&mode=overview`),match=d.querySelector('#region-main')?.textContent.match(/ניסיונות מענה:\s*(\d+)/u);assert.ok(match,'A verified student attempt count is required');m.attempts=Number(match[1]);d.defaultView.close();save(file,m);}
  report.push({cmid:m.cmid,type:m.type,unit:m.unit,protected:m.protected,open:m.questions.filter(isOpen).length,questions:m.questions.length,attempts:m.attempts});save('audit.json',report);console.log(JSON.stringify(report.at(-1)));
 }
 const protectedModules=report.filter(m=>m.protected).map(m=>read(`before/module-${m.cmid}.json`));
 save('protected.json',{cmids:protectedModules.map(m=>m.cmid),entryIds:[...new Set(protectedModules.flatMap(m=>m.bank.map(q=>q.entryId).filter(Boolean)))],qids:[...new Set(protectedModules.flatMap(m=>m.questions.map(q=>q.qid)))]});
}
export function settingsFor(q){
 const v=n=>value(q.fields,n),text=textOf(v('questiontext[text]')??''),template=v('responsetemplate[text]')??'';
 const recording=/הקליטו|הקלטה של עצמכם|הקלטת(?:ם| קול)|הקליטו את עצמכם/u.test(text);
 const files=recording||Number(v('attachmentsrequired'))>0||v('responseformat')==='noinline';
 if(files)return{mode:'files',recording,values:{enableautograde:'1',itemtype:'5',itemcount:'1','correctfeedback[text]':'<p>הוגש</p>','partiallycorrectfeedback[text]':'','incorrectfeedback[text]':'',showfeedback:'0',showcalculation:'0',showtextstats:'0',showgradebands:'0',showtargetphrases:'0',errorpercent:'0',minwordenabled:false,minwordlimit:'0',maxwordenabled:false,responserequired:'0',attachments:v('attachments')==='-1'?'-1':String(Math.max(1,Number(v('attachments'))||0)),attachmentsrequired:String(Math.max(1,Number(v('attachmentsrequired'))||0))}};
 const values={enableautograde:'1',itemtype:'2',itemcount:'5','bandcount[0]':'5','bandpercent[0]':'100',addpartialgrades:'0','correctfeedback[text]':'<p>הוגש</p>','partiallycorrectfeedback[text]':'','incorrectfeedback[text]':'',showfeedback:'0',showcalculation:'0',showtextstats:'0',showgradebands:'0',showtargetphrases:'0',errorpercent:'0',minwordenabled:true,minwordlimit:String(5+moodleWordCount(template))};
 if(template)values.allowsimilarity='100';
 return{mode:'words',recording:false,values};
}

async function layout(c,cmid){
 const d=await doc(c,`${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`);return{d,questions:slots(d)};
}
const comparable=list=>list.map(({slot,page,type,name,maxmark})=>({slot,page,type,name,maxmark:Number(maxmark)}));
export function submissionBody(form,values){
 const body=serialize(form);for(const [n,v]of Object.entries(values)){if(v===false)body.delete(n);else body.set(n,v===true?'1':v);}
 return body;
}
async function postForm(c,form,values){
 const body=submissionBody(form,values);
 const r=await c.post(form.action,{data:body.toString(),headers:{'Content-Type':'application/x-www-form-urlencoded'},timeout:90000});assert.ok(r.ok()&&new URL(r.url()).origin===origin);
 const d=parse(await r.text(),r.url());const f=d.querySelector('form.mform');
 if(f){const error=[...f.querySelectorAll('.error,.invalid-feedback,[id^="id_error_"]')].map(e=>e.textContent.trim()).filter(Boolean).join(' ');assert.fail(`Native form rejected: ${error.slice(0,300)}`);}
 return d;
}
async function rest(c,d,parameters){
 const html=d.documentElement.innerHTML,config=JSON.parse(html.match(/init_resource_toolbox\((\{.*?\})\);/u)?.[1]??'null'),remove=d.querySelector('a[data-action="delete"][href*="sesskey="]');assert.ok(config&&remove,'Native worksheet controls are required');
 const r=await c.post(new URL(config.ajaxurl,origin).href,{form:{sesskey:new URL(remove.href).searchParams.get('sesskey'),courseid:String(config.courseid),moeworksheetsid:String(config.moeworksheetsid),class:'resource',...parameters},timeout:60000});assert.ok(r.ok()&&new URL(r.url()).origin===origin);const data=await r.json();assert.ok(!data.error,`Worksheet action failed: ${parameters.field}`);
}
const sharedNames=new Set(['category','name','status','defaultmark','generalfeedback[text]','responseformat','responserequired','responsefieldlines','minwordenabled','minwordlimit','maxwordenabled','maxwordlimit','attachments','attachmentsrequired','filetypeslist[filetypes]','maxbytes','responsetemplate[text]','graderinfo[text]','questiontext[text]','tags[]']);
function stable(ff){const values=semantic(ff);if(values.maxwordenabled===false&&values.maxwordlimit==='')values.maxwordlimit='0';return values;}
function sharedFields(ff){return stable(ff.filter(f=>sharedNames.has(f.name)));}
function changedFields(ff,values){return ff.map(f=>{if(!(f.name in values))return f;return typeof values[f.name]==='boolean'?{...f,checked:values[f.name]}:{...f,value:values[f.name]};});}
function replacementId(q){const original=value(q.fields,'idnumber')??'';return `${original.slice(0,65)||q.slot}_submit_20261104`;}
function ledger(){return exists('receipts.json')?read('receipts.json'):[];}
function expectedSlots(m){
 const receipts=ledger();return m.slots.map(q=>{const receipt=receipts.find(r=>r.cmid===m.cmid&&r.oldSlot===q.slot&&r.complete);return receipt?.newSlot?{...q,slot:receipt.newSlot,type:'qtype_essayautograde'}:q;});
}
async function checkNoAttempts(c,cmid){
 const d=await doc(c,`${origin}/mod/moeworksheets/report.php?id=${cmid}&mode=overview`),match=d.querySelector('#region-main')?.textContent.match(/ניסיונות מענה:\s*(\d+)/u);assert.ok(match);assert.equal(Number(match[1]),0,'Do not replace slots with existing student attempts');d.defaultView.close();
}
async function convert(c,m,job){
 const q=m.questions.find(q=>q.slot===job.slot),key=`conversion/${job.cmid}-${job.slot}.json`;let state=exists(key)?read(key):{cmid:m.cmid,oldSlot:q.slot};
 let current=await layout(c,m.cmid);const old=current.questions.find(q=>q.slot===job.slot);assert.ok(old||state.created,'Original slot must exist until replacement is verified');
 if(!state.created){
  assert.deepEqual(comparable(current.questions),comparable(expectedSlots(m)),'Concurrent worksheet structure change');
  const oldForm=await readForm(c,old.url),ff=fields(oldForm);assert.equal(digest(canonical(ff)),job.beforeHash,'Concurrent question edit');
  const category=current.d.querySelector('.addnewquestion input[name=category]')?.value??new URL(current.d.querySelector('a.addquestion[href*="category="]').href).searchParams.get('category');assert.ok(category);
  const u=new URL('/question/bank/editquestion/question.php',origin);for(const [k,v]of Object.entries({courseid:'16845',category,cmid:String(m.cmid),returnurl:`/mod/moeworksheets/edit.php?cmid=${m.cmid}&addonpage=${q.page}`,appendqnumstring:'addquestion',qtype:'essayautograde'}))u.searchParams.set(k,v);
  const form=await readForm(c,u.href),values={};
  for(const f of ff.filter(f=>sharedNames.has(f.name)))values[f.name]=f.checked??f.value;
  Object.assign(values,job.values,{idnumber:replacementId(q),penalty:'1'});
  if(job.mode==='words'&&form.querySelector('[name=countbands]'))values.countbands='1';
  // Copy each native draft area with its HTML so question images survive the type conversion.
  for(const e of oldForm.querySelectorAll('[name$="[itemid]"]')){const prefix=e.name.slice(0,-'[itemid]'.length);if(sharedNames.has(`${prefix}[text]`))values[e.name]=e.value;}
  state.baseline=ff;state.values=job.values;save(key,state);
  const createdDoc=await postForm(c,form,values),created=slots(createdDoc).filter(s=>!current.questions.some(q=>q.slot===s.slot));assert.equal(created.length,1,'Exactly one replacement must be created');assert.equal(created[0].type,'qtype_essayautograde');
  state.created=created[0];save(key,state);current.d.defaultView.close();current={d:createdDoc,questions:slots(createdDoc)};form.ownerDocument.defaultView.close();oldForm.ownerDocument.defaultView.close();
 }
 const next=current.questions.find(q=>q.slot===state.created.slot);assert.ok(next);
 const newForm=await readForm(c,next.url),after=fields(newForm);newForm.ownerDocument.defaultView.close();assert.deepEqual(sharedFields(after),sharedFields(changedFields(state.baseline,job.values)),'Replacement must preserve all shared question fields');
 for(const [name,v]of Object.entries(job.values)){const f=after.find(f=>f.name===name);assert.ok(f,`Saved autograde setting: ${name}`);assert.equal(f.checked??f.value,v,`Saved autograde setting: ${name}`);}
 assert.equal(value(after,'idnumber'),replacementId(q));assert.equal(value(after,'penalty'),'1');
 const oldNow=current.questions.find(q=>q.slot===job.slot);
 if(oldNow){
  const element=current.d.getElementById(job.slot),sectionId=element.closest('li.section')?.id.replace('section-','');assert.ok(sectionId);
  const i=current.questions.findIndex(q=>q.slot===job.slot);
  if(current.questions[i+1]?.slot!==next.slot)await rest(c,current.d,{field:'move',id:next.slot.replace('slot-',''),previousid:job.slot.replace('slot-',''),page:String(q.page),sectionId});
  if(Number(next.maxmark)!==Number(q.maxmark))await rest(c,current.d,{field:'updatemaxmark',id:next.slot.replace('slot-',''),maxmark:q.maxmark});
  current.d.defaultView.close();current=await layout(c,m.cmid);const at=current.questions.findIndex(s=>s.slot===job.slot);assert.equal(current.questions[at+1].slot,next.slot);assert.equal(current.questions[at+1].page,q.page);assert.equal(Number(current.questions[at+1].maxmark),Number(q.maxmark));
  await rest(c,current.d,{field:'deletemultiple',ids:job.slot.replace('slot-','')});
 }
 current.d.defaultView.close();
 const final=await layout(c,m.cmid),desired=expectedSlots(m).map(s=>s.slot===job.slot?{...s,slot:next.slot,type:'qtype_essayautograde'}:s);assert.deepEqual(comparable(final.questions),comparable(desired),'Preserve page/order/marks and all other slots');final.d.defaultView.close();
 const receipts=ledger(),receipt={cmid:m.cmid,oldSlot:job.slot,newSlot:next.slot,oldQuestionId:q.qid,newQuestionId:next.qid,mode:job.mode,recording:job.recording,values:job.values,complete:true,verifiedAt:new Date().toISOString()};receipts.push(receipt);save('receipts.json',receipts);
 return receipt;
}
async function update(c,m,job){
 const q=m.questions.find(q=>q.slot===job.slot),current=await layout(c,m.cmid),active=current.questions.find(q=>q.slot===job.slot);assert.ok(active);assert.deepEqual(comparable(current.questions),comparable(expectedSlots(m)));current.d.defaultView.close();
 const f=await readForm(c,active.url),before=fields(f),desired=stable(changedFields(q.fields,job.values)),already=digest(stable(before))===digest(desired);
 let layoutAfter;
 if(!already){assert.equal(digest(canonical(before)),job.beforeHash,'Concurrent question edit');const d=await postForm(c,f,job.values);layoutAfter={d,questions:slots(d)};}else layoutAfter=await layout(c,m.cmid);f.ownerDocument.defaultView.close();
 const activeAfter=layoutAfter.questions.find(q=>q.slot===job.slot);assert.ok(activeAfter);assert.deepEqual(comparable(layoutAfter.questions),comparable(expectedSlots(m)));layoutAfter.d.defaultView.close();
 const updated=await readForm(c,activeAfter.url),after=fields(updated);assert.deepEqual(stable(after),desired,'Only approved submission settings may change');updated.ownerDocument.defaultView.close();
 const receipts=ledger(),receipt={cmid:m.cmid,oldSlot:job.slot,newQuestionId:activeAfter.qid,mode:job.mode,recording:job.recording,values:job.values,complete:true,verifiedAt:new Date().toISOString()};receipts.push(receipt);save('receipts.json',receipts);return receipt;
}
export async function apply(c){
 const jobs=read('plan.json'),protection=read('protected.json'),limit=Number(process.env.MISHNA_SUBMIT_LIMIT??0),cmids=[...new Set(jobs.map(j=>j.cmid))];let done=0,cursor=0,failure;
 for(const receipt of ledger()){const job=jobs.find(j=>j.cmid===receipt.cmid&&j.slot===receipt.oldSlot);assert.ok(job,'An applied receipt must belong to the current plan');assert.deepEqual(receipt.values,job.values,'Never change an applied plan in place; use a fresh audit directory');}
 // Work on separate worksheets concurrently; never race two structural edits on the same worksheet.
 await Promise.all(Array.from({length:limit?1:2},async()=>{
  while(!failure&&cursor<cmids.length){const cmid=cmids[cursor++],m=read(`before/module-${cmid}.json`),pending=jobs.filter(j=>j.cmid===cmid&&!ledger().some(r=>r.cmid===j.cmid&&r.oldSlot===j.slot&&r.complete));
   try{
    assert.ok(allowed.has(m.sectionId)&&m.type==='moeworksheets');if(pending.some(j=>j.type==='qtype_essay'))await checkNoAttempts(c,cmid);
    for(const job of pending){if(failure)return;assert.ok(!protection.cmids.includes(job.cmid)&&!protection.entryIds.includes(job.entryId));
     const result=job.type==='qtype_essay'?await convert(c,m,job):await update(c,m,job);
     console.log(JSON.stringify({updated:`${m.cmid}/${job.slot}`,mode:result.mode,replaced:!!result.newSlot,done:ledger().length,total:jobs.length}));if(limit&&++done>=limit){cursor=cmids.length;return;}
    }
   }catch(e){failure??=e;}
  }
 }));if(failure)throw failure;
}
export async function verify(c){
 assert.deepEqual(await catalog(c),read('catalog.json'),'Course module order must remain unchanged');const receipts=ledger(),fingerprint=digest(receipts),result=exists('verification.json')&&exists('verification-plan.json')&&read('verification-plan.json').fingerprint===fingerprint?read('verification.json'):[];save('verification-plan.json',{fingerprint});
 const inspect=async item=>{
  if(result.some(r=>r.cmid===item.cmid&&r.verified))return;
  const before=read(`before/module-${item.cmid}.json`),section=read('catalog.json').find(s=>s.id===before.sectionId),after=await snapshot(c,before,section);save(`after/module-${item.cmid}.json`,after);
  assert.deepEqual(stable(after.settings),stable(before.settings),'Worksheet settings unchanged');assert.deepEqual(after.connections,before.connections,'Page/content associations unchanged');assert.deepEqual(after.content.map(p=>({id:p.id,fields:stable(p.fields)})),before.content.map(p=>({id:p.id,fields:stable(p.fields)})),'All content pages unchanged');
  assert.deepEqual(comparable(after.slots),comparable(expectedSlots(before)),'Question order/page/marks unchanged');
  for(const q of before.questions){const receipt=receipts.find(r=>r.cmid===before.cmid&&r.oldSlot===q.slot),next=after.questions.find(s=>s.slot===(receipt?.newSlot??q.slot));assert.ok(next);
   if(receipt?.newSlot){assert.deepEqual(sharedFields(next.fields),sharedFields(changedFields(q.fields,receipt.values)));assert.equal(next.type,'qtype_essayautograde');assert.equal(value(next.fields,'idnumber'),replacementId(q));for(const [n,v]of Object.entries(receipt.values)){const f=next.fields.find(f=>f.name===n);assert.equal(f?.checked??f?.value,v);}}
   else{assert.equal(next.entryId,q.entryId);assert.deepEqual(stable(next.fields),stable(changedFields(q.fields,receipt?.values??{})),'All unchanged fields must be preserved');}
  }
  result.push({cmid:item.cmid,unit:item.unit,protected:item.protected,questions:after.questions.length,content:after.content.length,pages:after.connections.length,updated:receipts.filter(r=>r.cmid===item.cmid).length,verified:true});save('verification.json',result);console.log(JSON.stringify(result.at(-1)));if(global.gc)global.gc();
 };
 const items=read('audit.json');let cursor=0,failure;
 await Promise.all(Array.from({length:2},async()=>{while(!failure&&cursor<items.length){try{await inspect(items[cursor++]);}catch(e){failure??=e;}}}));if(failure)throw failure;
}
export function plan(){
 const protection=read('protected.json'),jobs=[],notes=[];
 for(const item of read('audit.json').filter(m=>!m.protected)){
  const m=read(`before/module-${item.cmid}.json`);assert.ok(allowed.has(m.sectionId)&&m.type==='moeworksheets');
  for(const q of m.questions.filter(isOpen)){
   assert.ok(q.entryId&&!protection.entryIds.includes(q.entryId)&&!protection.qids.includes(q.qid),'Never modify a protected shared bank entry');
   const config=settingsFor(q),values=Object.fromEntries(Object.entries(config.values).filter(([n])=>q.fields.some(f=>f.name===n)));
   if(q.type==='qtype_essay'&&m.attempts>0){notes.push({cmid:m.cmid,slot:q.slot,reason:'Existing student attempts prevent safe type replacement'});continue;}
   if(q.type==='qtype_essayautograde'){
    const extra=q.fields.filter(f=>/^(?:bandcount|phrasefeedback)\[[1-9]\d*\]/u.test(f.name)&&f.value&&f.value!=='0');assert.equal(extra.length,0,'Review extra grading bands before enabling automation');
    for(const f of q.fields.filter(f=>/^hint\[\d+\]\[text\]$/u.test(f.name)&&f.value))values[f.name]='';
    if(q.fields.some(f=>f.name==='penalty'))values.penalty='1';
   }
   jobs.push({cmid:m.cmid,slot:q.slot,entryId:q.entryId,type:q.type,mode:config.mode,recording:config.recording,values:q.type==='qtype_essay'?config.values:values,beforeHash:digest(canonical(q.fields))});
  }
 }
 save('plan.json',jobs);save('notes.json',notes);const counts={};for(const j of jobs){const key=`${j.type}:${j.mode}`;counts[key]=(counts[key]??0)+1;}console.log(JSON.stringify({questions:jobs.length,counts,notes}));
}

async function main(){
 const mode=process.argv[2];if(mode==='plan')return plan();assert.ok(['audit','apply','verify'].includes(mode));if(mode==='apply')assert.ok(process.argv.includes('--apply'));const c=await contextForMoodle();let original;
 try{original=await editing(c,true);if(mode==='audit')await audit(c);else if(mode==='apply')await apply(c);else await verify(c);}finally{if(original!==undefined)await editing(c,original);await c.dispose();}
}
if(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(import.meta.filename))try{await main();}catch(error){console.error(JSON.stringify({error:error.name,message:error.message.split('\n')[0]}));process.exitCode=1;}
