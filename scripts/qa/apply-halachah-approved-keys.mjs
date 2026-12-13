import 'reflect-metadata';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {MoodleQuestionSyncService} from '../../src/render/moodle-question-sync.service.ts';
import {contextForMoodle,readForm,serialize,editQuestionUrl} from './audit-berakhot-review.mjs';
import {approvedHalachaAnswerKeys} from './halachah-approved-answer-keys.mjs';

const base='output/qa/live/halacha-transfer-2026-10-19',origin=process.env.MOODLE_ORIGIN;
assert.equal(origin,'https://artzi.lms.education.gov.il');
const apply=process.argv.includes('--apply'),service=new MoodleQuestionSyncService({});
await service.listQuestions({worksheetUrl:`${origin}/mod/moeworksheets/edit.php?cmid=${approvedHalachaAnswerKeys[0].cmid}`});
const context=await contextForMoodle(),results=[];
const read=p=>JSON.parse(fs.readFileSync(p));
const save=(p,v)=>fs.writeFileSync(p,JSON.stringify(v,null,2));
const normalize=html=>String(html).replace(/(\/draftfile\.php\/\d+\/user\/draft\/)\d+\//gu,'$1{draft}/');
const plain=html=>{const d=new JSDOM(html);d.window.document.querySelectorAll('[hidden],[data-word-external-activity-prompt],script,style').forEach(n=>n.remove());const t=d.window.document.body.textContent.replace(/\s+/gu,' ').trim();d.window.close();return t;};
async function get(url){const r=await context.get(url,{timeout:120000});assert.ok(r.ok());assert.equal(new URL(r.url()).origin,origin);return new JSDOM(await r.text(),{url:r.url()});}
async function associations(cmid,pages){const rows=[];for(let p=1;p<=pages;p++){const d=await get(`${origin}/mod/moeworksheets/connect.php?cmid=${cmid}&page=${p}`);const s=d.window.document.querySelector('select[name=contents]');assert.ok(s);rows.push({page:p,id:s.value});d.window.close();}return rows;}
function contentShape(data){return data.contentPages.map(p=>({id:p.contentId,name:p.contentName,html:normalize(p.contentHtml)}));}
function layout(questions){return questions.map(q=>({slot:q.slotId,id:q.questionId,name:q.questionName,page:q.pageLabel}));}
async function submit(form,data){assert.equal(new URL(form.action).origin,origin);const r=await context.post(form.action,{form:Object.fromEntries(data),timeout:120000});assert.ok(r.ok());assert.equal(new URL(r.url()).origin,origin);const d=new JSDOM(await r.text());const errors=[...d.window.document.querySelectorAll('.invalid-feedback,.errormessage,.alert-danger')].map(e=>e.textContent.trim()).filter(Boolean);assert.deepEqual(errors,[]);d.window.close();}
async function checkQuestion(cmid,question,spec,key){
 const f=await readForm(context,editQuestionUrl(cmid,question.questionId));
 assert.equal(f.querySelector('[name=name]').value,spec.querySelector('name > text').textContent);
 assert.equal(plain(f.querySelector('[name="questiontext[text]"]').value),plain(spec.querySelector('questiontext > text').textContent));
 assert.equal(f.querySelector('[name=single]').value,'1');assert.equal(Number(f.querySelector('[name=defaultmark]').value),1);
 const actual=[...f.querySelectorAll('[name]')].filter(e=>/^answer\[\d+\]\[text\]$/u.test(e.name)&&plain(e.value)).map(e=>({text:plain(e.value),fraction:Number(f.querySelector(`[name="fraction[${e.name.match(/\d+/u)[0]}]"]`).value)}));
 assert.deepEqual(actual.map(a=>a.text),key.options);
 assert.deepEqual(actual.map(a=>a.fraction),key.options.map((_,i)=>key.correctOptionIndexes.includes(i)?1:0));
 f.ownerDocument.defaultView.close();return actual;
}
async function createApprovedQuestion(ledger,key,name,spec,before){
 // Import avoids the site's broken save-defaults handler for newly authored multichoice questions.
 const xml=new JSDOM('<quiz/>',{contentType:'text/xml'}),question=xml.window.document.importNode(spec,true);
 question.querySelector('idnumber').textContent=`${key.sourceItemId}_approved_20261019`;
 xml.window.document.documentElement.append(question);
 const result=await service.syncQuestions({editUrl:`${origin}/mod/moeworksheets/edit.php?cmid=${key.cmid}`,moduleXml:xml.serialize(),clearExisting:false,clearWorksheetQuestionBankCategory:false,normalizePageNumbers:false,respectPageNumbers:true,relaxedMatching:false});
 assert.equal(result.moduleQuestionCount,1);assert.equal(result.mappedQuestions,1);assert.deepEqual(result.missingQuestionNames,[]);xml.window.close();
 save(`${base}/${key.unit}/live/lesson-${key.lesson}.approved-key-import.json`,result);
 const after=await service.listQuestions({worksheetUrl:ledger.url}),oldSlots=new Set(before.questions.map(q=>q.slotId));
 const created=after.questions.filter(q=>!oldSlots.has(q.slotId));assert.equal(created.length,1,'Expected exactly one new worksheet slot');assert.equal(created[0].questionName,name);return created[0];
}
try{
 for(const key of approvedHalachaAnswerKeys){
  const root=`${base}/${key.unit}`,n=key.lesson,ledgerFile=`${root}/live/lesson-${n}.ledger.json`,ledger=read(ledgerFile);
  assert.equal(String(ledger.cmid),key.cmid);assert.equal(ledger.status,'verified');
  const render=read(`${root}/prepared/lesson-${n}.render.json`),xml=new JSDOM(render.moduleXml,{contentType:'text/xml'});
  const name=`עמוד ${key.page} | שאלה ${key.displayNumber} (חד ברירה)`,oldName=`עמוד ${key.page} | שאלה ${key.displayNumber} (סקר)`;
  const spec=[...xml.window.document.querySelectorAll('question[type=multichoice]')].find(q=>q.querySelector('name > text').textContent===name);assert.ok(spec);
  const expectedAnswers=[...spec.querySelectorAll('answer')];assert.deepEqual(expectedAnswers.map(a=>Number(a.getAttribute('fraction'))),key.options.map((_,i)=>key.correctOptionIndexes.includes(i)?100:0));
  let current=await service.listQuestions({worksheetUrl:ledger.url});
  const settings=await readForm(context,`${origin}/course/modedit.php?update=${key.cmid}&return=1`);assert.equal(settings.querySelector('[name=course]').value,'16856');settings.ownerDocument.defaultView.close();
  const stateFile=`${root}/live/lesson-${n}.approved-key-state.json`;
  let state=fs.existsSync(stateFile)?read(stateFile):null;
  if(!state){
   const old=current.questions.find(q=>q.questionName===oldName);assert.ok(old);assert.equal(old.questionType,'qtype_description');
   const originalXml=new JSDOM(read(`${root}/approved-key-backup-lesson-${n}/lesson-${n}.render.json`).moduleXml,{contentType:'text/xml'});
   const original=[...originalXml.window.document.querySelectorAll('question')].find(q=>q.querySelector('name > text')?.textContent===oldName);assert.ok(original);
   const originalForm=await readForm(context,editQuestionUrl(key.cmid,old.questionId));
   assert.equal(plain(originalForm.querySelector('[name="questiontext[text]"]').value),plain(original.querySelector('questiontext > text').textContent),'Existing question was manually changed; review before replacing');
   if(apply)fs.writeFileSync(`${root}/live/question-${old.questionId}.before-approved-key.html`,originalForm.outerHTML);
   originalForm.ownerDocument.defaultView.close();originalXml.window.close();
   const report=await get(`${origin}/mod/moeworksheets/report.php?id=${key.cmid}&mode=overview`);
   assert.match(report.window.document.querySelector('#region-main').textContent,/ניסיונות מענה:\s*0/u,'Learner attempts prevent replacing a slot');report.window.close();
   const activity=ledger.externalActivities.find(a=>a.sourceItemId===key.sourceItemId);assert.ok(activity);assert.equal(new URL(activity.viewUrl).searchParams.get('id'),key.activityCmid);
   const contents=await service.listContentPages({worksheetUrl:ledger.url});
   state={status:'prepared',approvedAt:key.approvedAt,cmid:key.cmid,old,activity,before:layout(current.questions),content:contentShape(contents),associations:await associations(key.cmid,render.previewPages.length)};
   if(apply)save(stateFile,state);
  }
  if(!apply){results.push({cmid:key.cmid,name,correctText:key.options[key.correctOptionIndexes[0]],operation:'replace ungraded link with graded multichoice in place; preserve old activity hidden'});xml.window.close();continue;}
  let created=current.questions.find(q=>q.questionName===name);
  if(!created){
   assert.notEqual(state.status,'verified');
   state.status='creating';save(stateFile,state);
   created=await createApprovedQuestion(ledger,key,name,spec,current);state.created=created;state.status='created';save(stateFile,state);
   current=await service.listQuestions({worksheetUrl:ledger.url});
  }
  await checkQuestion(key.cmid,created,spec,key);
  if(current.questions.some(q=>q.slotId===state.old.slotId)){
   const result=await service.deleteQuestions({worksheetUrl:ledger.url,slotIds:[state.old.slotId]});assert.equal(result.deletedCount,1);
  }
  const edit=await get(`${origin}/mod/moeworksheets/edit.php?cmid=${key.cmid}`),doc=edit.window.document;
  const config=JSON.parse([...doc.scripts].map(s=>s.textContent).join('\n').match(/init_section_toolbox\((\{[^\n]+?\})\);/u)[1]);
  assert.equal(config.ajaxurl,'/mod/moeworksheets/edit_rest.php');
  const sesskey=doc.querySelector('input[name=sesskey]').value;
  const node=doc.getElementById(`slot-${created.slotId}`);assert.ok(node);
  const sectionId=node.closest('li.section').id.replace('section-','');assert.match(sectionId,/^\d+$/u);
  const index=state.before.findIndex(q=>q.slot===state.old.slotId);assert.ok(index>0);
  const response=await context.post(`${origin}${config.ajaxurl}`,{form:{sesskey,courseid:'16856',moeworksheetsid:String(config.moeworksheetsid),class:'resource',field:'move',id:String(created.slotId),previousid:String(state.before[index-1].slot),page:String(key.page),sectionId}});assert.ok(response.ok());
  const moved=await response.json();assert.ok(!moved.error);edit.window.close();
  current=await service.listQuestions({worksheetUrl:ledger.url});
  const actual=layout(current.questions),expected=state.before.map(q=>q.slot===state.old.slotId?{slot:created.slotId,id:created.questionId,name,page:q.page}:q);
  assert.deepEqual(actual,expected,'Question order, other versions, and pages must remain unchanged');
  assert.deepEqual(contentShape(await service.listContentPages({worksheetUrl:ledger.url})),state.content,'Content pages changed');
  assert.deepEqual(await associations(key.cmid,render.previewPages.length),state.associations,'Content page connections changed');
  const activityUrl=`${origin}/course/modedit.php?update=${key.activityCmid}&return=1`;
  let activityForm=await readForm(context,activityUrl);assert.equal(activityForm.querySelector('[name=course]').value,'16856');
  const beforeIntro=normalize(activityForm.querySelector('[name="introeditor[text]"]').value);
  if(activityForm.querySelector('[name=visible]').value!=='0'){
   const backup=`${root}/live/activity-${key.activityCmid}.before-approved-key.html`;if(!fs.existsSync(backup))fs.writeFileSync(backup,activityForm.outerHTML);
   const data=serialize(activityForm);data.set('visible','0');await submit(activityForm,data);activityForm.ownerDocument.defaultView.close();activityForm=await readForm(context,activityUrl);
  }
  assert.equal(activityForm.querySelector('[name=visible]').value,'0');assert.equal(normalize(activityForm.querySelector('[name="introeditor[text]"]').value),beforeIntro);activityForm.ownerDocument.defaultView.close();
  if(ledger.externalActivities.some(a=>a.sourceItemId===key.sourceItemId)){
   ledger.externalActivities=ledger.externalActivities.filter(a=>a.sourceItemId!==key.sourceItemId);
   ledger.archivedExternalActivities??=[];ledger.archivedExternalActivities.push({...state.activity,hidden:true,reason:'Replaced by user-approved graded worksheet question'});
  }
  save(ledgerFile,ledger);save(`${root}/live/lesson-${n}.questions.json`,current);
  state.status='verified';state.created=created;state.correctText=key.options[key.correctOptionIndexes[0]];state.correctOptionIndexes=key.correctOptionIndexes;state.verifiedAt=new Date().toISOString();save(stateFile,state);
  results.push({unit:key.unit,lesson:n,cmid:key.cmid,questionId:created.questionId,slotId:created.slotId,correctText:state.correctText,correctOptionIndexes:key.correctOptionIndexes,oldActivityHidden:true,sourceQuestion:key.question,status:'verified'});
  console.log(JSON.stringify(results.at(-1)));save(`${base}/approved-answer-keys-applied.json`,results);xml.window.close();
 }
 if(!apply)console.log(JSON.stringify(results,null,2));
}finally{await context.dispose();}
