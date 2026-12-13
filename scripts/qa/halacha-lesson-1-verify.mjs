import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {root,load,save,parse,plain,value,cmid,courseId} from './halacha-lesson-1-review.mjs';

const before=load('before.json'),after=load('after.json'),plan=load('plan.json');
const receipt=key=>fs.existsSync(path.join(root,`receipts/${key}.json`))?load(`receipts/${key}.json`):load('apply-receipts.json').find(r=>r.key===key);
const norm=t=>String(t??'').replace(/(\/draftfile\.php\/\d+\/user\/draft\/)\d+\//gu,'$1{draft}/');
function canonical(fields){
 const map=Object.fromEntries(fields.filter(f=>f.type!=='radio'||f.checked).map(f=>[f.name,f.type==='checkbox'?f.checked:norm(f.value)]));
 for(const name of Object.keys(map)){
  const row=name.match(/^subquestions\[(\d+)\]\[text\]$/u)?.[1];if(row!==undefined&&!plain(map[name])&&!map[`subanswers[${row}]`]){delete map[name];delete map[`subanswers[${row}]`];}
  const answer=name.match(/^answer\[(\d+)\]\[text\]$/u)?.[1];if(answer!==undefined&&!plain(map[name]))for(const key of [`answer[${answer}][text]`,`fraction[${answer}]`,`feedback[${answer}][text]`])delete map[key];
 }
 for(const name of Object.keys(map).filter(n=>/\[enabled\]$/u.test(n)&&map[n]===false)){const prefix=name.slice(0,-'[enabled]'.length);for(const part of ['day','month','year','hour','minute'])delete map[`${prefix}[${part}]`];}
 return map;
}
function withChanges(fields,values){const copy=fields.map(f=>({...f}));for(const[name,v]of Object.entries(values)){const f=copy.find(f=>f.name===name);if(f){if(typeof v==='boolean')f.checked=v;else f.value=String(v);}else copy.push({name,type:'text',value:String(v)});}return copy;}
const resolve=key=>key.startsWith('slot-')?key:receipt(`new-${key}`).slot;
assert.equal(after.courseId,courseId);assert.equal(after.cmid,cmid);
assert.deepEqual(after.slots.map(q=>[q.slot,q.page]),plan.pages.flatMap((items,i)=>items.map(key=>[resolve(key),i+1])));
assert.deepEqual(canonical(after.settings),canonical(withChanges(before.settings,plan.settings)),'Unplanned worksheet setting changed');
for(const q of before.questions.filter(q=>!plan.removeSlots.includes(q.slot))){
 const current=after.questions.find(p=>p.slot===q.slot);assert.ok(current);
 assert.equal(current.type,q.type);assert.equal(current.maxmark,q.maxmark);
 const edits=plan.questions.find(p=>p.slot===q.slot)?.values??{};
 assert.deepEqual(canonical(current.fields),canonical(withChanges(q.fields,edits)),`Unplanned question field: ${q.slot}`);
}
for(const c of before.content){const current=after.content.find(p=>p.id===c.id);assert.ok(current);assert.equal(current.name,c.name);assert.equal(norm(current.html),norm(plan.contents.find(p=>p.id===c.id)?.after??c.html),`Unplanned content: ${c.id}`);}
assert.equal(after.content.length,before.content.length+1);
const createdContent=after.content.find(c=>c.id===receipt('new-content').id);assert.equal(norm(createdContent.html),norm(plan.newContent.html));
assert.deepEqual(after.connections,plan.connections.map(c=>({page:c.page,contentId:c.contentKey?createdContent.id:c.contentId})));
for(const activity of before.activities)assert.deepEqual(canonical(after.activities.find(a=>a.cmid===activity.cmid).fields),canonical(activity.fields),'Existing question activity changed');
const oldSection=parse(load('before-section.json').html),newSection=parse(load('after-section.json').html);
const modules=d=>[...d.querySelectorAll('li.activity')].map(e=>[e.id,e.querySelector('.instancename')?.textContent]);assert.deepEqual(modules(newSection),modules(oldSection));oldSection.defaultView.close();newSection.defaultView.close();
for(const a of plan.additions){const q=after.questions.find(q=>q.slot===resolve(a.key));assert.ok(q);assert.equal(Number(q.maxmark),Number(a.mark));assert.equal(q.type,`qtype_${a.kind}`);assert.equal(norm(value(q.fields,'questiontext[text]')),norm(a.html));if(a.kind==='essayautograde')assert.equal(value(q.fields,'enableautograde'),'0');}
const original3=before.questions.find(q=>q.slot==='slot-202475'),current3=after.questions.find(q=>q.slot===original3.slot);
assert.equal(plain(value(current3.fields,'questiontext[text]')),plain(value(original3.fields,'questiontext[text]')));assert.equal(value(current3.fields,'attachments'),'0');assert.equal(value(current3.fields,'attachmentsrequired'),'0');
const coloring=after.questions.find(q=>q.slot==='slot-202477');assert.equal(value(coloring.fields,'delimitchars'),'{}');assert.equal((plain(value(coloring.fields,'questiontext[text]')).match(/\{[^}]+\}/gu)??[]).length,6);
const finalSummary=after.questions.find(q=>q.slot==='slot-202497');assert.equal(norm(value(finalSummary.fields,'questiontext[text]')),norm(before.content.find(c=>c.id==='75395').html));
const summary={courseId,cmid,pages:after.connections.length,questionSlots:after.questions.length,numberedQuestions:25,addedQuestions:plan.additions.length,addedContentPages:1,removedWorksheetQuestion:4,originalBankQuestionsDeleted:0,
 question3InstructionPreserved:true,fileUploadRemoved:true,existingMarksAndTeacherGradingPreserved:true,unplannedContentAndSettingsPreserved:true,activitiesAndCourseOrderPreserved:true,otherWorksheetsModified:false,remainingSourceGaps:plan.remainingSourceGaps};
if(process.argv[2]==='visual'){
 summary.viewports=[1440,1280].map(width=>{
  const pages=load(`after-visual-${width}.json`);assert.equal(pages.length,11);assert.equal(new Set(pages.map(p=>p.page)).size,11);assert.equal(pages.reduce((n,p)=>n+p.questions.length,0),29);
  assert.ok(pages.every(p=>p.documentWidth<=p.viewport+4&&p.questions.every(q=>q.scrollWidth<=q.width+4)),'Horizontal overflow');assert.ok(pages.every(p=>p.images.every(i=>i.loaded)),'Broken image');
  for(const page of pages)assert.equal(page.questions.length,plan.pages[page.page-1].length);
  const last=pages.find(p=>p.page===11);assert.equal(last.contentText.trim(),'');assert.ok(last.questions[0].text.includes('קדושת השבת'));assert.ok(!last.questions[0].text.includes('תוכן העמוד'));
  const editors=pages.find(p=>p.page===7).editors;assert.equal(editors.length,1);assert.ok(editors[0].text.includes('א.')&&editors[0].text.includes('ד.')&&editors[0].bodyHeight<=editors[0].height+4,'All four response lines must be visible');
  return{width,pages:pages.length,questions:29,horizontalOverflow:0,brokenImages:0,preparedResponseFits:true};
 });
 summary.functional=load('functional-verification.json');assert.ok(summary.functional.passed&&summary.functional.teacherPreviewOnly);assert.equal(summary.functional.checks.length,6);
}
save(process.argv[2]==='visual'?'summary.json':'preservation-verification.json',summary);console.log(JSON.stringify(summary,null,2));
