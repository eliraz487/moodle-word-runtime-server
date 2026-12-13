import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {JSDOM,VirtualConsole} from 'jsdom';
import {contextForMoodle,readForm,fields,serialize} from './audit-berakhot-review.mjs';
import {normalizeHeadings,addRecordingHelp,addTemplateHelp,textOf,moodleWordCount,resourceSignature} from './mishna-cross-unit-format.mjs';

export const origin=process.env.MOODLE_ORIGIN??'https://artzi.lms.education.gov.il';
assert.equal(origin,'https://artzi.lms.education.gov.il');
export const root=path.resolve(process.env.MISHNA_CROSS_OUTPUT??'output/qa/live/mishna-cross-unit-2026-11-03');
export const read=name=>JSON.parse(fs.readFileSync(path.join(root,name),'utf8'));
export const save=(name,data)=>{const file=path.join(root,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(data,null,2));};
export const parse=(html,url=origin)=>new JSDOM(html??'',{url,virtualConsole:new VirtualConsole()}).window.document;
export const value=(items,name)=>items.find(f=>f.name===name)?.value;
export const normalize=text=>String(text??'').replace(/(\/draftfile\.php\/\d+\/user\/draft\/)\d+\//gu,'$1{draft}/');
export const digest=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex');
async function mapBounded(items,callback){
 const result=new Array(items.length);let cursor=0,error;
 await Promise.all(Array.from({length:Math.min(3,items.length)},async()=>{while(!error&&cursor<items.length){const i=cursor++;try{result[i]=await callback(items[i],i);}catch(e){error??=e;}}}));
 if(error)throw error;return result;
}
export function canonical(items){
 const result={};
 for(const field of items){if(field.type==='radio'&&!field.checked)continue;result[field.name]=field.checked??normalize(field.value);}
 // Moodle supplies the current clock for date controls that are explicitly disabled.
 for(const [name,v]of Object.entries(result))if(v===false&&name.endsWith('[enabled]')){
  const prefix=name.slice(0,-'[enabled]'.length);for(const part of ['day','month','year','hour','minute'])delete result[`${prefix}[${part}]`];
 }
 if(result.ratingtime===false)for(const prefix of ['assesstimestart','assesstimefinish'])for(const part of ['day','month','year','hour','minute'])delete result[`${prefix}[${part}]`];
 return result;
}
export async function doc(c,url){
 const r=await c.get(url,{timeout:60000});assert.ok(r.ok()&&new URL(r.url()).origin===origin,'Authenticated Moodle session required');return parse(await r.text(),r.url());
}
export async function catalog(c){
 const d=await doc(c,`${origin}/course/view.php?id=16845`);assert.match(d.title,/משנה/u);
 assert.ok(d.body.classList.contains('editing'),'Enable the native edit view before the read-only inventory');
 const sections=[...d.querySelectorAll('li.section[id^="section-"]')].map(s=>({
  number:Number(s.id.replace('section-','')),id:s.dataset.id??s.querySelector('[data-id]')?.dataset.id,
  title:s.querySelector('.sectionname,.section-title')?.textContent.trim(),
  modules:[...s.querySelectorAll('[id^="module-"]')].map(m=>{const a=m.querySelector('a[href*="/mod/"][href*="view.php"]');return{cmid:Number(m.id.replace('module-','')),type:a?new URL(a.href).pathname.split('/')[2]:'label',name:m.querySelector('.activity-item')?.dataset.activityname??m.querySelector('.instancename')?.textContent.trim()};}),
 }));d.defaultView.close();
 const protectedSection=sections.find(s=>s.id==='215554');assert.ok(protectedSection&&/ברכות/u.test(protectedSection.title));
 assert.equal(sections.filter(s=>/ברכות/u.test(s.title)).length,1);
 return sections;
}
export function slots(d){
 let page=0;
 return [...d.querySelectorAll('li.page,li.slot')].flatMap(el=>{
  if(el.classList.contains('page')){page++;return [];}
  const a=el.querySelector('.activityinstance a');assert.ok(a);const preview=el.querySelector('a.preview');
  return[{slot:el.id,page:page||1,qid:new URL(a.href).searchParams.get('id'),url:a.href,type:[...el.classList].find(c=>c.startsWith('qtype_')),name:el.querySelector('.questionname')?.textContent,maxmark:preview?new URL(preview.href).searchParams.get('maxmark'):null,previewUrl:preview?.href}];
 });
}
export async function snapshot(c,module,section){
 const f=await readForm(c,`${origin}/course/modedit.php?update=${module.cmid}&return=1`);assert.equal(f.querySelector('[name=course]').value,'16845');
 const result={...module,section:section.number,sectionId:section.id,unit:section.title,protected:section.id==='215554',settings:fields(f),slots:[],questions:[],content:[],connections:[],bank:[]};f.ownerDocument.defaultView.close();
 if(!['moeworksheets','quiz'].includes(module.type))return result;
 const d=await doc(c,`${origin}/mod/${module.type}/edit.php?cmid=${module.cmid}`);result.slots=slots(d);
 const connections=[...new Set([...d.querySelectorAll('a[href*="connect.php"]')].map(a=>a.href))];d.defaultView.close();
 const bank=await doc(c,`${origin}/question/edit.php?cmid=${module.cmid}&qperpage=1000`);
 result.bank=[...bank.querySelectorAll('input[type=checkbox]')].filter(e=>/^q\d+$/u.test(e.name)).map(e=>{
  const row=e.closest('tr'),history=row.querySelector('a[href*="/history/history.php"]')?.href;
  return{qid:e.name.slice(1),entryId:history?new URL(history).searchParams.get('entryid'):null,usage:row.querySelector('.questionusage')?.textContent.trim()};
 });bank.defaultView.close();
 result.questions=await mapBounded(result.slots,async q=>{const form=await readForm(c,q.url);const question={...q,entryId:result.bank.find(b=>b.qid===q.qid)?.entryId??null,fields:fields(form)};form.ownerDocument.defaultView.close();return question;});
 result.connections=await mapBounded(connections,async url=>{const con=await doc(c,url);const connection={page:Number(new URL(url).searchParams.get('page')),contentId:con.querySelector('[name=contents]')?.value};con.defaultView.close();return connection;});
 if(module.type==='moeworksheets'){
  const list=await doc(c,`${origin}/mod/moeworksheets/additionalcontentlist.php?cmid=${module.cmid}`);
  const urls=[...new Set([...list.querySelectorAll('.content a[href*="editcontent.php"][href*="id="]')].map(a=>a.href))];
  result.content=await mapBounded(urls,async url=>{const id=new URL(url).searchParams.get('id'),cd=await doc(c,url),form=cd.querySelector('[name="html_editor[text]"]')?.form;assert.ok(form);const content={id,url,name:form.querySelector('[name=additionalcontentname]').value,fields:fields(form)};cd.defaultView.close();return content;});list.defaultView.close();
 }
 return result;
}
export async function audit(c){
 const sections=await catalog(c);if(fs.existsSync(path.join(root,'before/catalog.json')))assert.deepEqual(sections,read('before/catalog.json'),'Catalog changed while auditing');else save('before/catalog.json',sections);
 const modules=sections.filter(s=>s.number>0).flatMap(section=>section.modules.map(m=>({section,module:m}))),report=[];
 // The approved unit is backed up first, and its question bank entries are a write denylist.
 modules.sort((a,b)=>Number(b.section.id==='215554')-Number(a.section.id==='215554'));
 for(const {section,module}of modules){
  const file=`before/module-${module.cmid}.json`,data=fs.existsSync(path.join(root,file))?read(file):await snapshot(c,module,section);if(!fs.existsSync(path.join(root,file)))save(file,data);
  report.push({cmid:module.cmid,type:module.type,name:module.name,unit:section.title,protected:data.protected,questions:data.questions.length,content:data.content.length,pages:data.connections.length});save('audit.json',report);
  console.log(JSON.stringify(report.at(-1)));
 }
 const protectedModules=report.filter(m=>m.protected).map(m=>read(`before/module-${m.cmid}.json`));
 save('protected.json',{sectionId:'215554',cmids:protectedModules.map(m=>m.cmid),qids:[...new Set(protectedModules.flatMap(m=>m.questions.map(q=>q.qid)))],entryIds:[...new Set(protectedModules.flatMap(m=>m.bank.map(q=>q.entryId).filter(Boolean)))]});
 console.log(JSON.stringify({status:'audited',modules:report.length,targetWorksheets:report.filter(m=>!m.protected&&m.type==='moeworksheets').length}));
}

export function plan(){
 const report=read('audit.json'),protectedData=read('protected.json'),protectedEntries=new Set(protectedData.entryIds),protectedQids=new Set(protectedData.qids),protectedContent=new Set(report.filter(m=>m.protected).flatMap(m=>read(`before/module-${m.cmid}.json`).content.map(p=>p.id)));
 const measurements=fs.existsSync(path.join(root,'visual-before-1440-tables.json'))?read('visual-before-1440-tables.json').flatMap(p=>p.editors.map(e=>({...e,cmid:p.cmid}))):[];
 const patches=[],notes=[],summary={modules:0,headings:0,recordings:0,templateHints:0,recordingWordLimits:0,manualQuestions:0,tableEditors:0,oneWordResponses:0};
 for(const item of report.filter(m=>!m.protected)){
  const m=read(`before/module-${item.cmid}.json`);assert.ok(!protectedData.cmids.includes(m.cmid));summary.modules++;
  for(const q of m.questions){
   const values={},reasons=[],beforeHtml=value(q.fields,'questiontext[text]')??'',titles=normalizeHeadings(beforeHtml);let html=titles.html;
   if(titles.changed){summary.headings+=titles.headings;reasons.push('uniform-mishna-heading-size');}
   const open=/^qtype_essay(?:autograde)?$/u.test(q.type),recording=open&&/הקליטו|הקלטה של עצמכם/u.test(textOf(beforeHtml)),template=value(q.fields,'responsetemplate[text]')??'';
   if(open){summary.manualQuestions+=Number(q.type==='qtype_essay'||value(q.fields,'enableautograde')==='0');}
   if(recording){
    const help=addRecordingHelp(html);html=help.html;if(help.changed){summary.recordings++;reasons.push('microphone-instructions');}
    if(q.fields.find(f=>f.name==='minwordenabled')?.checked){values.minwordenabled=false;values.minwordlimit='0';summary.recordingWordLimits++;reasons.push('audio-response-is-not-a-written-word-count');}
   }else if(open&&/<table\b/iu.test(template)&&q.fields.find(f=>f.name==='minwordenabled')?.checked){
    let difference=Number(value(q.fields,'minwordlimit'))-moodleWordCount(template);
    if(difference===0&&fs.existsSync(path.join(root,'table-probe-before-5.json'))&&fs.existsSync(path.join(root,'table-probe-before-1.json'))){
     const valid=read('table-probe-before-5.json'),short=read('table-probe-before-1.json');
     if(valid.cmid===m.cmid&&valid.slot===q.slot&&short.cmid===m.cmid&&short.slot===q.slot&&valid.state==='הושלם'&&short.state==='לא נענה')difference=5;
    }
    const help=addTemplateHelp(html,difference);html=help.html;if(help.changed){summary.templateHints++;reasons.push('explain-new-words-in-response-template');}
    else if(difference<1||difference>10)notes.push({cmid:m.cmid,slot:q.slot,reason:'word-limit-requires-specific-review',difference});
   }
   if(open&&!recording&&!textOf(template)&&q.fields.find(f=>f.name==='minwordenabled')?.checked&&Number(value(q.fields,'minwordlimit'))>1&&/מהי המילה\?|(?:ענו|כתבו) במילה אחת/u.test(textOf(beforeHtml))){values.minwordlimit='1';summary.oneWordResponses++;reasons.push('allow-the-explicitly-requested-one-word-answer');}
   if(html!==beforeHtml)values['questiontext[text]']=html;
   const measured=measurements.find(e=>e.cmid===m.cmid&&e.slot===q.slot);
   if(measured&&measured.bodyHeight>measured.height+15){
    const current=Number(value(q.fields,'responsefieldlines')),required=Math.ceil(current+(measured.bodyHeight-measured.height+24)/26.4);
    const next=q.fields.find(f=>f.name==='responsefieldlines').options.map(o=>Number(o.value)).sort((a,b)=>a-b).find(n=>n>current&&n>=required);
    if(next){values.responsefieldlines=String(next);summary.tableEditors++;reasons.push('fit-complete-response-table');}
    else notes.push({cmid:m.cmid,slot:q.slot,reason:'response-table-exceeds-available-editor-height'});
   }
   if(Object.keys(values).length){
    if(!q.entryId||protectedEntries.has(q.entryId)||protectedQids.has(q.qid)){notes.push({cmid:m.cmid,slot:q.slot,reason:q.entryId?'protected-shared-bank-entry':'bank-entry-not-resolved'});continue;}
    patches.push({kind:'question',cmid:m.cmid,moduleType:m.type,slot:q.slot,qid:q.qid,entryId:q.entryId,page:q.page,values,reasons,beforeHash:digest(canonical(q.fields))});
   }
  }
  const used=new Set(m.connections.map(p=>p.contentId));
  for(const content of m.content.filter(p=>used.has(p.id))){
   const beforeHtml=value(content.fields,'html_editor[text]'),titles=normalizeHeadings(beforeHtml);if(!titles.changed)continue;
   if(protectedContent.has(content.id)){notes.push({cmid:m.cmid,contentId:content.id,reason:'protected-shared-content'});continue;}
   summary.headings+=titles.headings;patches.push({kind:'content',cmid:m.cmid,id:content.id,url:content.url,values:{'html_editor[text]':titles.html},reasons:['uniform-mishna-heading-size'],beforeHash:digest(canonical(content.fields))});
  }
  if(!['label','book'].includes(m.type)){
   const original=value(m.settings,'introeditor[text]');if(original){const titles=normalizeHeadings(original);if(titles.changed){summary.headings+=titles.headings;patches.push({kind:'module',cmid:m.cmid,values:{'introeditor[text]':titles.html},reasons:['uniform-mishna-heading-size'],beforeHash:digest(canonical(m.settings))});}}
  }
 }
 save('plan.json',patches);save('plan-notes.json',notes);save('plan-summary.json',{...summary,patches:patches.length,questions:patches.filter(p=>p.kind==='question').length,content:patches.filter(p=>p.kind==='content').length,activitySettings:patches.filter(p=>p.kind==='module').length,blocked:notes.length});console.log(JSON.stringify(read('plan-summary.json')));
}
function expectedFields(before,changes){const result=canonical(before);for(const [name,v]of Object.entries(changes))result[name]=typeof v==='boolean'?v:normalize(v);if(result.minwordenabled===false&&result.minwordlimit==='')result.minwordlimit='0';return result;}
function currentFields(items){const result=canonical(items);if(result.minwordenabled===false&&result.minwordlimit==='')result.minwordlimit='0';return result;}
async function currentQuestion(c,m,patch){const d=await doc(c,`${origin}/mod/${m.type}/edit.php?cmid=${m.cmid}`),q=slots(d).find(q=>q.slot===patch.slot);d.defaultView.close();const before=m.questions.find(q=>q.slot===patch.slot);assert.ok(q);for(const name of ['page','type','name','maxmark'])assert.equal(q[name],before[name],`Assignment changed: ${patch.slot} ${name}`);return q;}
async function patchForm(c,patch,m){
 let url,q;
 if(patch.kind==='question'){q=await currentQuestion(c,m,patch);url=q.url;}
 else if(patch.kind==='module')url=`${origin}/course/modedit.php?update=${patch.cmid}&return=1`;
 else url=patch.url;
 const d=patch.kind==='content'?await doc(c,url):null,form=d?d.querySelector('[name="html_editor[text]"]')?.form:await readForm(c,url);assert.ok(form);
 return{form,q};
}
export async function apply(c){
 const protection=read('protected.json'),catalogBefore=read('before/catalog.json');assert.deepEqual(await catalog(c),catalogBefore,'Course structure changed since audit');
 const ledger=fs.existsSync(path.join(root,'receipts.json'))?read('receipts.json'):[];
 let newlyApplied=0;const limit=Number(process.env.MISHNA_CROSS_LIMIT??0);
 for(const patch of read('plan.json')){
  assert.ok(!protection.cmids.includes(patch.cmid),'Approved unit is write-protected');
  if(patch.kind==='question'){assert.ok(patch.entryId&&!protection.entryIds.includes(patch.entryId));assert.ok(!protection.qids.includes(patch.qid));}
  const receiptKey=`${patch.kind}:${patch.cmid}:${patch.slot??patch.id??''}`,previous=ledger.find(r=>r.key===receiptKey);if(previous&&JSON.stringify(previous.values)===JSON.stringify(patch.values))continue;
  if(previous)for(const [name,v]of Object.entries(previous.values)){
   if(['questiontext[text]','html_editor[text]'].includes(name)&&patch.values[name]!==v){assert.equal(textOf(patch.values[name]),textOf(v),'Typography extensions must preserve previous text');assert.deepEqual(resourceSignature(patch.values[name]),resourceSignature(v),'Typography extensions must preserve resources');}
   else assert.deepEqual(patch.values[name],v,'Never overwrite a prior approved setting while extending the plan');
  }
  const m=read(`before/module-${patch.cmid}.json`);assert.ok(!m.protected&&catalogBefore.some(s=>s.id===m.sectionId&&s.id!=='215554'&&s.modules.some(module=>module.cmid===m.cmid)));
  const allowed=patch.kind==='question'?new Set(['questiontext[text]','minwordenabled','minwordlimit','generalfeedback[text]','responsefieldlines','responseformat']):patch.kind==='content'?new Set(['html_editor[text]']):new Set(['introeditor[text]','generalfeedbackimmediately','generalfeedbackopen']);
  assert.ok(Object.keys(patch.values).every(name=>allowed.has(name)),'Unexpected mutation outside the approved review fields');
  const before=patch.kind==='question'?m.questions.find(q=>q.slot===patch.slot).fields:patch.kind==='content'?m.content.find(p=>p.id===patch.id).fields:m.settings;
  const {form}=await patchForm(c,patch,m),current=fields(form);assert.deepEqual(currentFields(current),expectedFields(before,previous?.values??{}),'Concurrent manual edit detected; preserve it');
  const data=serialize(form);for(const [name,next]of Object.entries(patch.values)){
   assert.ok(form.querySelector(`[name="${name}"]`),`Missing native field ${name}`);
   if(typeof next==='boolean'){if(next)data.set(name,'1');else data.delete(name);}else data.set(name,next);
  }
  const response=await c.post(form.action,{data:data.toString(),headers:{'Content-Type':'application/x-www-form-urlencoded'},timeout:90000});assert.ok(response.ok()&&new URL(response.url()).origin===origin,'Native save failed');const saved=parse(await response.text(),response.url());assert.ok(!saved.querySelector('form.mform'),'Native validation rejected the change');saved.defaultView.close();form.ownerDocument.defaultView.close();
  const check=await patchForm(c,patch,m),after=fields(check.form);assert.deepEqual(currentFields(after),expectedFields(before,patch.values),'Unexpected field changed during save');check.form.ownerDocument.defaultView.close();
  const receipt={key:receiptKey,...patch,qidAfter:check.q?.qid,verifiedAt:new Date().toISOString()};if(previous)ledger[ledger.indexOf(previous)]=receipt;else ledger.push(receipt);save('receipts.json',ledger);console.log(JSON.stringify({updated:receiptKey,reasons:patch.reasons,done:ledger.length,total:read('plan.json').length}));newlyApplied++;if(limit&&newlyApplied>=limit)break;
 }
}

export async function verify(c){
 const sections=read('before/catalog.json');assert.deepEqual(await catalog(c),sections,'Course catalog changed');
 const ledger=read('receipts.json'),patches=read('plan.json'),readyOnly=process.env.MISHNA_CROSS_VERIFY_READY==='1';
 const applied=patch=>{const key=`${patch.kind}:${patch.cmid}:${patch.slot??patch.id??''}`,receipt=ledger.find(r=>r.key===key);return receipt&&digest(receipt.values)===digest(patch.values);};
 if(!readyOnly)for(const patch of patches)assert.ok(applied(patch),`Unapplied patch ${patch.cmid} ${patch.slot??patch.id??''}`);
 const results=fs.existsSync(path.join(root,'verification.json'))?read('verification.json'):[];
 for(const item of read('audit.json')){
  const modulePatches=patches.filter(p=>p.cmid===item.cmid);if(!modulePatches.every(applied))continue;
  const fingerprint=digest(modulePatches),previous=results.find(r=>r.cmid===item.cmid),latestSave=ledger.filter(r=>r.cmid===item.cmid).map(r=>r.verifiedAt).sort().at(-1)??'';
  if(previous?.fingerprint===fingerprint&&previous.verifiedAt>=latestSave)continue;
  const before=read(`before/module-${item.cmid}.json`),section=sections.find(s=>s.id===before.sectionId),after=await snapshot(c,before,section);save(`after/module-${item.cmid}.json`,after);
  const moduleReceipt=ledger.find(r=>r.kind==='module'&&r.cmid===item.cmid);
  assert.deepEqual(currentFields(after.settings),expectedFields(before.settings,moduleReceipt?.values??{}),`Module settings ${item.cmid}`);
  const assignment=list=>list.map(({slot,page,type,name,maxmark})=>({slot,page,type,name,maxmark}));
  assert.deepEqual(assignment(after.slots),assignment(before.slots),`Question assignments ${item.cmid}`);
  assert.deepEqual(after.connections,before.connections,`Content assignments ${item.cmid}`);
  assert.deepEqual(after.content.map(p=>p.id),before.content.map(p=>p.id),`Content catalog ${item.cmid}`);
  for(const q of before.questions){
   const next=after.questions.find(s=>s.slot===q.slot),receipt=ledger.find(r=>r.kind==='question'&&r.cmid===item.cmid&&r.slot===q.slot);
   assert.ok(next);assert.equal(next.qid,receipt?.qidAfter??q.qid,`Question version ${item.cmid} ${q.slot}`);
   assert.equal(next.entryId,q.entryId,`Question bank entry ${item.cmid} ${q.slot}`);
   assert.deepEqual(currentFields(next.fields),expectedFields(q.fields,receipt?.values??{}),`Question fields ${item.cmid} ${q.slot}`);
  }
  for(const content of before.content){const next=after.content.find(p=>p.id===content.id),receipt=ledger.find(r=>r.kind==='content'&&r.cmid===item.cmid&&r.id===content.id);assert.deepEqual(currentFields(next.fields),expectedFields(content.fields,receipt?.values??{}),`Content fields ${item.cmid} ${content.id}`);}
  const result={cmid:item.cmid,protected:before.protected,questions:after.questions.length,content:after.content.length,fingerprint,verifiedAt:new Date().toISOString()};if(previous)results[results.indexOf(previous)]=result;else results.push(result);save('verification.json',results);console.log(JSON.stringify({verified:item.cmid,protected:before.protected,done:results.length,total:read('audit.json').length}));
 }
 save('verification-summary.json',{modules:results.length,complete:results.length===read('audit.json').length&&patches.every(applied),protectedModules:results.filter(r=>r.protected).length,questions:results.reduce((n,r)=>n+r.questions,0),content:results.reduce((n,r)=>n+r.content,0),patches:patches.length,completedAt:new Date().toISOString()});
}

if(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(import.meta.filename)){
 const mode=process.argv[2];if(mode==='plan')plan();else{assert.ok(['audit','apply','verify'].includes(mode),'Choose audit, plan, verify, or apply --apply');if(mode==='apply')assert.ok(process.argv.includes('--apply'),'Explicit write flag required');const c=await contextForMoodle();try{if(mode==='audit')await audit(c);else if(mode==='verify')await verify(c);else await apply(c);}finally{await c.dispose();}}
}
