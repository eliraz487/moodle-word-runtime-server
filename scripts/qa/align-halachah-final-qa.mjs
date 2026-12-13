import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {contextForMoodle, readForm, serialize, editQuestionUrl} from './audit-berakhot-review.mjs';
import {MoodleQuestionSyncService} from '../../src/render/moodle-question-sync.service.ts';

const base='output/qa/live/halacha-transfer-2026-10-19';
const origin=process.env.MOODLE_ORIGIN;
assert.equal(origin,'https://artzi.lms.education.gov.il');
const apply=process.argv.includes('--apply');
const service=new MoodleQuestionSyncService({});
const context=await contextForMoodle();
const reportFile=path.join(base,apply?'final-qa-alignment.json':'final-qa-plan.json');
const reports=fs.existsSync(reportFile)?JSON.parse(fs.readFileSync(reportFile)):[];
const read=p=>JSON.parse(fs.readFileSync(p));
const plan=read(`${base}/preparation-report.json`);
const sourceIds=read(`${base}/manifest.json`).flatMap(u=>u.lessons.filter(l=>l.fileId).map(l=>l.fileId));
assert.deepEqual(plan.map(r=>r.sourceId).sort(),sourceIds.sort(),'Finish preparing every linked lesson before live alignment');
const plain=html=>{const d=new JSDOM(html);const t=d.window.document.body.textContent.replace(/\s+/gu,' ').trim();d.window.close();return t;};
const close=form=>form.ownerDocument.defaultView.close();
try {
 for(const unit of ['unit-1','unit-2'].filter(u=>!process.env.HALACHA_UNIT||u===process.env.HALACHA_UNIT))for(const row of plan.filter(r=>r.unit===unit&&(!process.env.HALACHA_LESSONS||process.env.HALACHA_LESSONS.split(',').includes(String(r.lessonNumber))))){
  const n=row.lessonNumber,root=`${base}/${unit}`,dir=`${root}/live`;
  const ledger=read(`${dir}/lesson-${n}.ledger.json`);assert.equal(ledger.status,'verified');
  let listing=await service.listQuestions({worksheetUrl:ledger.url});
  const xml=new JSDOM(read(`${root}/prepared/lesson-${n}.render.json`).moduleXml,{contentType:'text/xml'});
  const expected=[...xml.window.document.querySelectorAll('question:not([type=category])')];
  assert.equal(expected.length,listing.questionCount);
  const changes=[];
  for(const q of expected){
   const type=q.getAttribute('type');if(type==='description')continue;
   const name=q.querySelector('name > text').textContent;
   const live=listing.questions.find(q=>q.questionName===name);assert.ok(live);
   const form=await readForm(context,editQuestionUrl(ledger.cmid,live.questionId));
   const desired=q.querySelector('questiontext > text').textContent;
   const current=form.querySelector('[name="questiontext[text]"]').value;
   assert.equal(plain(current),plain(desired),`Concurrent prompt edit: ${name}`);
   const mark=Number(q.querySelector('defaultgrade').textContent);assert.ok(mark>0);
   const markField=form.querySelector('[name=defaultmark]');
   const currentMark=markField?Number(markField.value):null;
   const promptChanged=type==='gapfill'&&current!==desired;
   if(promptChanged||(currentMark!==null&&Math.abs(currentMark-mark)>0.0000001)){
    const backup=`${dir}/question-${live.questionId}.before-final-qa.html`;
    if(!fs.existsSync(backup))fs.writeFileSync(backup,form.outerHTML);
    changes.push({name,questionId:live.questionId,oldMark:currentMark,mark,promptChanged});
    if(apply){
     const data=serialize(form);if(markField)data.set('defaultmark',String(mark));
     if(promptChanged)data.set('questiontext[text]',desired);
     const r=await context.post(form.action,{form:Object.fromEntries(data),timeout:120000});assert.ok(r.ok());
     const d=new JSDOM(await r.text());
     const errors=[...d.window.document.querySelectorAll('.invalid-feedback,.errormessage,.alert-danger')].map(e=>e.textContent.trim()).filter(Boolean);
     assert.deepEqual(errors,[],`Native edit validation: ${name}`);
     assert.ok(!d.window.document.querySelector('[name="questiontext[text]"]'),'Question edit not saved');d.window.close();
    }
   }
   close(form);
  }
  listing=await service.listQuestions({worksheetUrl:ledger.url});
  const r=await context.get(`${origin}/mod/moeworksheets/edit.php?cmid=${ledger.cmid}`);
  const d=new JSDOM(await r.text(),{url:r.url()});
  const scripts=[...d.window.document.scripts].map(s=>s.textContent).join('\n');
  const config=JSON.parse(scripts.match(/init_section_toolbox\((\{[^\n]+?\})\);/u)[1]);
  assert.equal(config.ajaxurl,'/mod/moeworksheets/edit_rest.php');
  const sesskey=d.window.document.querySelector('input[name=sesskey]')?.value;
  assert.ok(sesskey);const slotChanges=[];
  for(const live of listing.questions){
   const q=expected.find(q=>q.querySelector('name > text').textContent===live.questionName);assert.ok(q);
   const mark=Number(q.querySelector('defaultgrade')?.textContent??0);
   const payload={class:'resource',field:'getmaxmark',id:String(live.slotId),sesskey,courseid:'',moeworksheetsid:String(config.moeworksheetsid)};
   const before=await context.post(`${origin}${config.ajaxurl}`,{form:payload});assert.ok(before.ok());
   const old=await before.json();assert.ok(!old.error);const current=Number(old.instancemaxmark);assert.ok(Number.isFinite(current));
   if(Math.abs(current-mark)>0.0000001){
    slotChanges.push({slot:live.slotId,name:live.questionName,oldMark:current,mark});
    if(apply){
     const changed=await context.post(`${origin}${config.ajaxurl}`,{form:{...payload,field:'updatemaxmark',maxmark:String(mark)}});assert.ok(changed.ok());
     const body=await changed.json();assert.ok(!body.error);
     const verified=await context.post(`${origin}${config.ajaxurl}`,{form:payload});assert.ok(verified.ok());
     const actual=await verified.json();assert.ok(Math.abs(Number(actual.instancemaxmark)-mark)<0.000001,JSON.stringify(actual));
    }
   }
  }
  d.window.close();xml.window.close();
  if(apply)fs.writeFileSync(`${dir}/lesson-${n}.questions.json`,JSON.stringify(listing,null,2));
  const record={unit,lesson:n,cmid:ledger.cmid,apply,changes,slotChanges};
  const previous=reports.findIndex(r=>r.unit===unit&&r.lesson===n);
  if(previous>=0)reports[previous]=record;else reports.push(record);
  fs.writeFileSync(`${dir}/lesson-${n}.final-qa-aligned.json`,JSON.stringify(record,null,2));
  fs.writeFileSync(reportFile,JSON.stringify(reports.sort((a,b)=>a.unit.localeCompare(b.unit)||a.lesson-b.lesson),null,2));
  console.log(JSON.stringify({unit,lesson:n,questionUpdates:changes.length,slotUpdates:slotChanges.length,applied:apply}));
 }
}finally{await context.dispose();}
