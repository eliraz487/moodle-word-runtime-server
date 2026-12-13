import 'reflect-metadata';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {root,read,save} from './human-dignity-prepare.mjs';
import {contextForMoodle,readForm,fields,serialize} from './audit-berakhot-review.mjs';
import {catalog,doc,parse,value,canonical,slots} from './mishna-cross-unit-review.mjs';
import {MoodleQuestionSyncService} from '../../src/render/moodle-question-sync.service.ts';
import {createToshbaTemplateSettings} from '../../src/word-lesson/template-settings/defaults.ts';
import {renderTemplateSection} from '../../src/word-lesson/template-settings/renderer.ts';
import {applyToshbaThemeHtml,resolveToshbaTheme} from '../../src/word-lesson/template-settings/toshbaTheme.ts';
import {textOf} from './mishna-cross-unit-format.mjs';
import {JSDOM} from 'jsdom';

export const origin=process.env.MOODLE_ORIGIN??'https://artzi.lms.education.gov.il';
assert.equal(origin,'https://artzi.lms.education.gov.il');
const sectionId='215560',course=16845,template=`${origin}/course/modedit.php?update=1843923&return=1`,settings=createToshbaTemplateSettings();
const baseline=read('live/course-before.json'),oldIds=new Set(baseline.sections.flatMap(s=>s.modules.map(m=>m.cmid)));
export function service(){return new MoodleQuestionSyncService({
 getWorksheetTemplate:async()=>({sourceUrl:template,dynamicValues:[],sections:[]}),
 renderWorksheetInstructions:async(_profile,context)=>applyToshbaThemeHtml(renderTemplateSection(settings.templates.worksheet.examinerInstructions,context,[]).shellHtml,resolveToshbaTheme([context.meta.unitName])),
 getMoodleModuleTemplate:async(_profile,type)=>({sourceUrl:{choice:`${origin}/course/modedit.php?update=1844150&return=1`,stickynotes:`${origin}/course/modedit.php?update=1844149&return=1`,forum:`${origin}/course/modedit.php?update=1844153&return=1`,wordcloud:`${origin}/course/modedit.php?update=1844151&return=1`}[type]??null,dynamicValues:[],sections:type==='forum'?[{fields:['completionusegrade','completionpassgrade'].map(name=>({name,kind:'checkbox',overrideValue:'0'}))}]:[]}),
});}
export async function currentSection(c){
 const sections=await catalog(c),target=sections.find(s=>s.id===sectionId);assert.ok(target&&target.title==='כבודו של אדם');
 assert.deepEqual(sections.filter(s=>s.id!==sectionId),baseline.sections.filter(s=>s.id!==sectionId),'An existing section changed; do not overwrite it');
 return target;
}
export async function postNative(c,form,data=serialize(form)){
 assert.equal(new URL(form.action).origin,origin);
 const r=await c.post(form.action,{data:data.toString(),headers:{'Content-Type':'application/x-www-form-urlencoded'},timeout:90000});
 assert.ok(r.ok()&&new URL(r.url()).origin===origin,'Native Moodle save failed');
 const html=await r.text(),d=parse(html,r.url()),forumView=new URL(r.url()).pathname==='/mod/forum/view.php';
 const rejected=!!d.querySelector('.errorbox,.alert-danger')||(!forumView&&!!d.querySelector('form.mform'));
 const errors=[...d.querySelectorAll('.invalid-feedback,.error,.errorbox,.alert-danger,[id^=id_error]')].map(e=>e.textContent.trim()).filter(Boolean);
 if(rejected){fs.writeFileSync(path.join(root,'live/validation-failure.html'),html);save('live/validation-failure.json',{responsePath:new URL(r.url()).pathname,errors,forms:[...d.forms].map(f=>({id:f.id,path:new URL(f.action).pathname}))});}
 assert.ok(!rejected,`Native validation failed: ${errors.join('; ')}`);return d;
}
export async function newModuleSettings(c,cmid,changes){
 assert.ok(!oldIds.has(Number(cmid)),'An existing course module is write-protected');
 const f=await readForm(c,`${origin}/course/modedit.php?update=${cmid}&return=1`);assert.equal(f.querySelector('[name=course]').value,'16845');const before=fields(f),data=serialize(f);data.delete('repaginatenow');
 if(f.querySelector('[name=modulename]')?.value==='forum'&&!f.querySelector('input[type=checkbox][name=completionusegrade]')?.checked)data.delete('completiongradeitemnumber');
 for(const [name,v]of Object.entries(changes)){assert.ok(f.querySelector(`[name="${name}"]`));if(typeof v==='boolean'){if(v)data.set(name,'1');else data.delete(name);}else data.set(name,String(v));}
 const selected=(ff,name)=>{const items=ff.filter(f=>f.name===name);return items[0]?.type==='radio'?items.find(f=>f.checked)?.value:items[0]?.type==='checkbox'?items[0].checked:value(ff,name);};
 if(Object.entries(changes).every(([name,v])=>selected(before,name)===(typeof v==='boolean'?v:String(v)))){f.ownerDocument.defaultView.close();return before;}
 const d=await postNative(c,f,data);d.defaultView.close();f.ownerDocument.defaultView.close();const check=await readForm(c,`${origin}/course/modedit.php?update=${cmid}&return=1`),after=fields(check),expected=canonical(before);for(const [name,v]of Object.entries(changes)){expected[name]=before.find(f=>f.name===name)?.type==='radio'?true:v;assert.equal(selected(after,name),typeof v==='boolean'?v:String(v));}assert.deepEqual(canonical(after),expected,'Only intended new-module settings may change');check.ownerDocument.defaultView.close();return after;
}
async function prepareForums(c,n){
 const x=new JSDOM(fs.readFileSync(path.join(root,`prepared/lesson-${n}.module.xml`),'utf8'),{contentType:'text/xml'}).window.document;
 for(const q of x.querySelectorAll('question')){
  const d=parse(q.querySelector('questiontext>text')?.textContent),node=d.querySelector('[data-word-external-activity=forum]');if(!node){d.defaultView.close();continue;}
  const name=node.dataset.wordExternalName,prompt=d.querySelector('[data-word-external-activity-prompt]').innerHTML;d.defaultView.close();
  let section=await currentSection(c),existing=section.modules.find(m=>m.type==='forum'&&m.name===name);
  if(!existing){
   const f=await readForm(c,`${origin}/course/modedit.php?add=forum&type&course=16845&section=9&return=0&beforemod=0`),tf=await readForm(c,`${origin}/course/modedit.php?update=1844153&return=1`),data=serialize(f);
   for(const field of fields(tf)){
    if(/^(name|introeditor|gradecat|completion|time|availability|cmidnumber)/u.test(field.name)||![...f.elements].some(e=>e.name===field.name&&e.type!=='hidden'))continue;
    if(field.type==='checkbox'){if(field.checked)data.set(field.name,field.value);else data.delete(field.name);}else if(field.type==='radio'){if(field.checked)data.set(field.name,field.value);}else if(field.type!=='select-multiple')data.set(field.name,field.value);
   }
   for(const key of [...data.keys()].filter(k=>k.startsWith('completion')))data.delete(key);
   data.set('name',name);data.set('introeditor[text]',prompt);data.set('type','qanda');data.set('completion','0');data.set('assessed','0');data.set('grade_forum[modgrade_type]','none');data.set('scale[modgrade_type]','none');
   const result=await postNative(c,f,data);result.defaultView.close();f.ownerDocument.defaultView.close();tf.ownerDocument.defaultView.close();section=await currentSection(c);const created=section.modules.filter(m=>m.type==='forum'&&m.name===name);assert.equal(created.length,1);existing=created[0];assert.ok(!oldIds.has(existing.cmid));
  }
  const view=await doc(c,`${origin}/mod/forum/view.php?id=${existing.cmid}`);let form=[...view.forms].find(f=>f.querySelector('[name=subject]'));
  if(!view.querySelector('a[href*="discuss.php"]')){
   let page=view;if(!form){const link=view.querySelector('a[href*="/mod/forum/post.php"]');assert.ok(link);page=await doc(c,link.href);form=[...page.forms].find(f=>f.querySelector('[name=subject]'));}assert.ok(form);const data=serialize(form);data.set('subject',name.slice(0,100));data.set('message[text]',prompt);data.set('message[format]','1');const result=await postNative(c,form,data);result.defaultView.close();if(page!==view)page.defaultView.close();
  }
  view.defaultView.close();save(`live/forum-${existing.cmid}.json`,{cmid:existing.cmid,name,prompt,lesson:n});
 }
}
async function publishWorksheets(c){
 const s=service();
 for(const report of read('prepared/render-report.json')){
  const n=report.lesson,file=`live/lesson-${n}.ledger.json`,previous=fs.existsSync(path.join(root,file))?read(file):null;if(previous?.status==='verified')continue;
  const before=await currentSection(c),matches=before.modules.filter(m=>m.type==='moeworksheets'&&m.name===report.name),resume=previous&&process.argv.includes('--resume-empty')&&matches.length===1;
  if(previous){assert.ok(process.argv.includes('--resume-empty')&&previous.status==='started'&&matches.length<=1,'Inspect partial creation before resuming; never create a duplicate');if(resume){assert.ok(!oldIds.has(matches[0].cmid)&&!previous.beforeIds.includes(matches[0].cmid));const a={worksheetUrl:`${origin}/mod/moeworksheets/edit.php?cmid=${matches[0].cmid}`,authStorageState:await c.storageState()};assert.equal((await s.listQuestions(a)).questionCount,0,'Only an independently verified empty new worksheet can resume');assert.equal((await s.listContentPages(a)).contentCount,0);}}
  else assert.equal(matches.length,0,'Lesson already exists without a receipt');
  const worksheet=read(`prepared/lesson-${n}.worksheet.json`),target=resume?`${origin}/mod/moeworksheets/edit.php?cmid=${matches[0].cmid}`:`${origin}/course/modedit.php?add=moeworksheets&type&course=${course}&section=${before.number}&return=0&beforemod=0`,ledger=previous??{status:'started',name:report.name,target,beforeIds:before.modules.map(m=>m.cmid),startedAt:new Date().toISOString()};if(resume){ledger.resumedCmid=matches[0].cmid;ledger.resumedAt=new Date().toISOString();}save(file,ledger);
  await prepareForums(c,n);
  console.log(JSON.stringify({lesson:n,status:'importing',questions:report.worksheetQuestions,pages:report.worksheetPages}));
  const sync=await s.syncWorksheet({worksheetUrl:target,worksheetName:report.name,templateWorksheetUrl:template,templateProfile:'toshba',authStorageState:await c.storageState(),moduleXml:fs.readFileSync(path.join(root,`prepared/lesson-${n}.module.xml`),'utf8'),contentPages:read(`prepared/lesson-${n}.content.json`),clearWorksheetQuestionBankCategory:true,normalizePageNumbers:false,respectPageNumbers:true,prepareExternalActivities:true,worksheetExaminerInstructions:{...worksheet.meta,numbering:String(n),workTitle:worksheet.meta.lessonName}});
  save(`live/lesson-${n}.sync.json`,sync);Object.assign(ledger,{status:'created',cmid:sync.cmid,url:sync.worksheetCreatedUrl??`${origin}/mod/moeworksheets/edit.php?cmid=${sync.cmid}`,activities:sync.createdExternalActivities});save(file,ledger);
  assert.ok((resume||sync.worksheetCreatedFromTemplate)&&sync.cmid&&!oldIds.has(Number(sync.cmid)));assert.equal(sync.finalQuestionCount,report.worksheetQuestions);assert.equal(sync.finalContentCount,report.contentPages);assert.equal(sync.missingQuestionCount,0);assert.equal(sync.createdExternalActivities.length,report.externalActivities);
  const f=await readForm(c,`${origin}/course/modedit.php?update=${sync.cmid}&return=1`),gradecat=[...f.querySelector('select[name=gradecat]').options].find(o=>o.textContent.trim()==='כבודו של אדם')?.value;f.ownerDocument.defaultView.close();
  const ff=await newModuleSettings(c,sync.cmid,{visible:'0',...(gradecat?{gradecat}:{}),attempts:'0'});assert.ok(value(ff,'introeditor[text]').includes('/hands.png'),'Worksheet must use its own unit image');save(`live/lesson-${n}.settings.json`,ff);
  const q=await s.listQuestions({worksheetUrl:ledger.url,authStorageState:await c.storageState()}),content=await s.listContentPages({worksheetUrl:ledger.url,authStorageState:await c.storageState()});save(`live/lesson-${n}.questions.json`,q);save(`live/lesson-${n}.content.json`,content);assert.equal(q.questionCount,report.worksheetQuestions);assert.equal(content.contentCount,report.contentPages);
  const after=await currentSection(c);assert.ok(before.modules.every(m=>after.modules.some(a=>a.cmid===m.cmid&&a.name===m.name)));Object.assign(ledger,{status:'verified',verifiedAt:new Date().toISOString()});save(file,ledger);console.log(JSON.stringify({lesson:n,status:'verified',cmid:sync.cmid,activities:ledger.activities.length}));
 }
}
async function publishExams(c){
 const tf=await readForm(c,`${origin}/course/modedit.php?update=1848554&return=1`),templateFields=fields(tf);tf.ownerDocument.defaultView.close();
 for(const report of read('prepared/render-report.json')){
  const n=report.lesson,file=`live/exam-${n}.ledger.json`,questions=read(`prepared/lesson-${n}.exam.json`),name=`${n}. ${read(`prepared/lesson-${n}.worksheet.json`).meta.lessonName} – שאלות בגרות (כבודו של אדם)`;let ledger=fs.existsSync(path.join(root,file))?read(file):null;
  if(!ledger){
   const before=await currentSection(c);assert.ok(!before.modules.some(m=>m.name===name),'Existing exam without a receipt');
   const f=await readForm(c,`${origin}/course/modedit.php?add=quiz&type&course=16845&section=${before.number}&return=0&beforemod=0`),data=serialize(f);
   for(const field of templateFields){
    if(field.type==='select-multiple'||/^(name|introeditor|gradecat|cmidnumber|visible|groupmode|groupingid|availability|completionexpected|timeopen|timeclose|timelimit|feedbacktext)/u.test(field.name)||![...f.elements].some(e=>e.name===field.name&&e.type!=='hidden'))continue;
    if(field.type==='checkbox'){if(field.checked)data.set(field.name,field.value);else data.delete(field.name);}else if(field.type==='radio'){if(field.checked)data.set(field.name,field.value);}else data.set(field.name,field.value);
   }
   data.set('name',name);data.set('visible','0');const cat=[...f.querySelector('select[name=gradecat]').options].find(o=>o.textContent.trim()==='כבודו של אדם')?.value;if(cat)data.set('gradecat',cat);
   data.set('introeditor[text]',`<div dir="rtl" style="font-family:'Assistant',Arial,sans-serif;font-size:1.125rem;line-height:1.7;text-align:right;">ענו על שאלות הבגרות בנושא ${name.replaceAll('&','&amp;').replaceAll('<','&lt;')}.</div>`);
   save(file,{status:'creating',name,beforeIds:before.modules.map(m=>m.cmid)});const d=await postNative(c,f,data);d.defaultView.close();f.ownerDocument.defaultView.close();const after=await currentSection(c),created=after.modules.filter(m=>!before.modules.some(a=>a.cmid===m.cmid)&&m.type==='quiz'&&m.name===name);assert.equal(created.length,1);ledger={status:'created',name,cmid:created[0].cmid,questions:[]};save(file,ledger);
  }
  assert.ok(!oldIds.has(Number(ledger.cmid))&&ledger.questions,'Inspect partial exam creation before resuming');
  for(const [index,q]of questions.entries()){
   if(ledger.questions.some(q=>q.index===index))continue;
   const edit=await doc(c,`${origin}/mod/quiz/edit.php?cmid=${ledger.cmid}`),before=slots(edit);assert.equal(before.length,ledger.questions.length,'Inspect an unrecorded save before adding anything');const link=edit.querySelector('a.addquestion[href*="category="]');assert.ok(link);const args=new URL(link.href).searchParams,url=new URL('/question/bank/editquestion/question.php',origin);
   for(const name of ['returnurl','cmid','category','addonpage','appendqnumstring'])if(args.has(name))url.searchParams.set(name,args.get(name));url.searchParams.set('qtype','essay');url.searchParams.set('courseid','16845');edit.defaultView.close();
   const f=await readForm(c,url.href),data=serialize(f);data.set('name',`${index+1}. שאלת בגרות – ${report.name}`);data.set('questiontext[text]',q.html);data.set('defaultmark',String(q.mark));data.set('idnumber',`human-dignity-20261104-${n}-exam-${index+1}`);data.set('responseformat','editor');data.set('responserequired','1');data.set('responsefieldlines','5');data.set('responsetemplate[text]','');data.set('graderinfo[text]','');data.set('minwordenabled','1');data.set('minwordlimit','5');data.set('attachments','0');data.set('attachmentsrequired','0');
   const saved=await postNative(c,f,data);saved.defaultView.close();f.ownerDocument.defaultView.close();const next=await doc(c,`${origin}/mod/quiz/edit.php?cmid=${ledger.cmid}`),created=slots(next).filter(s=>!before.some(b=>b.slot===s.slot));assert.equal(created.length,1);next.defaultView.close();const check=await readForm(c,created[0].url);assert.equal(textOf(check.querySelector('[name="questiontext[text]"]').value),textOf(q.html));assert.ok(Math.abs(Number(created[0].maxmark)-q.mark)<1e-5);check.ownerDocument.defaultView.close();ledger.questions.push({index,...created[0]});save(file,ledger);console.log(JSON.stringify({exam:ledger.cmid,lesson:n,question:index+1,total:questions.length}));
  }
  assert.equal(ledger.questions.length,report.examQuestions);ledger.status='verified';save(file,ledger);
 }
}
async function finish(c){
 assert.equal(read('live/verification.json').length,4,'All new lessons need native content verification first');assert.equal(read('live/visual.json').length,4,'All new lessons need preview verification first');assert.equal(read('live/exam-verification.json').length,4);assert.equal(read('live/activity-verification.json').length,16);
 const first=read('live/lesson-1.ledger.json'),ordered=await service().orderWorksheetSectionActivities({worksheetUrl:first.url,authStorageState:await c.storageState()});save('live/ordering.json',ordered);
 const lessons=[1,2,3,4].map(n=>read(`live/lesson-${n}.ledger.json`)),exams=[1,2,3,4].map(n=>read(`live/exam-${n}.ledger.json`));for(const m of [...lessons,...exams]){assert.equal(m.status,'verified');await newModuleSettings(c,m.cmid,{visible:'1'});}
 const section=await currentSection(c);assert.deepEqual(section.modules.slice(0,4).map(m=>m.cmid),lessons.map(m=>Number(m.cmid)),'All worksheets must come first in lesson order');const lessonAndExamIds=new Set([...lessons,...exams].map(m=>Number(m.cmid)));assert.ok(section.modules.slice(0,8).every(m=>lessonAndExamIds.has(m.cmid)),'All document activities must precede question activities');save('live/section-final.json',section);
}
async function finishActivities(c){
 const native=read('live/verification.json'),activities=native.flatMap(r=>r.activities),lessons=[1,2,3,4].map(n=>read(`live/lesson-${n}.ledger.json`)),exams=[1,2,3,4].map(n=>read(`live/exam-${n}.ledger.json`)),desired=[...lessons,...exams,...activities].map(m=>Number(m.cmid));
 assert.equal(new Set(desired).size,24);let section=await currentSection(c);assert.deepEqual(new Set(section.modules.map(m=>m.cmid)),new Set(desired));
 for(const a of activities){const ff=await newModuleSettings(c,a.cmid,{visible:'1',...(a.type==='stickynotes'?{completion:'0'}:{})});assert.equal(value(ff,'visible'),'1');save(`live/activity-${a.cmid}.final-settings.json`,ff);console.log(JSON.stringify({activity:a.cmid,status:'shown-in-course'}));}
 let current=await doc(c,`${origin}/course/view.php?id=16845&section=9`);
 for(const [index,cmid]of desired.entries()){
  const scope=current.querySelector('li.section[data-id="215560"]');assert.ok(scope);const ids=[...scope.querySelectorAll('[id^="module-"]')].map(m=>Number(m.id.replace('module-','')));if(ids[index]===cmid)continue;
  const beforeCmid=ids[index],control=[...scope.querySelector(`#module-${cmid}`).querySelectorAll('a[href]')].find(a=>new URL(a.href).searchParams.get('copy')===String(cmid));assert.ok(control);assert.equal(new URL(control.href).pathname,'/course/mod.php');let moved=await doc(c,control.href);moved.defaultView.close();const destinations=await doc(c,`${origin}/course/view.php?id=16845&section=9`),before=destinations.querySelector(`#module-${beforeCmid}`),destination=before?.previousElementSibling?.querySelector('a.movehere[href]');assert.ok(destination&&before.closest('li.section').dataset.id==='215560');assert.equal(new URL(destination.href).searchParams.get('moveto'),String(beforeCmid));moved=await doc(c,destination.href);moved.defaultView.close();destinations.defaultView.close();current.defaultView.close();current=await doc(c,`${origin}/course/view.php?id=16845&section=9`);
 }
 current.defaultView.close();section=await currentSection(c);assert.deepEqual(section.modules.map(m=>m.cmid),desired);save('live/section-final.json',section);save('live/visibility-and-order.json',{cmids:desired,status:'verified'});
}
if(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(import.meta.filename)){
 assert.ok(process.argv.includes('--apply'),'Explicit live-write flag required');const c=await contextForMoodle();try{const mode=process.argv[2];if(mode==='worksheets')await publishWorksheets(c);else if(mode==='exams')await publishExams(c);else if(mode==='finish')await finish(c);else if(mode==='activities')await finishActivities(c);else throw Error('Choose worksheets, exams, finish, or activities');}finally{await c.dispose();}
}
