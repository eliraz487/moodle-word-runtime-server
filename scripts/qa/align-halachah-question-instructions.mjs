import 'reflect-metadata';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {contextForMoodle,readForm,serialize,editQuestionUrl} from './audit-berakhot-review.mjs';
import {MoodleQuestionSyncService} from '../../src/render/moodle-question-sync.service.ts';
const root='output/qa/live/halacha-transfer-2026-10-19/unit-1',n=6;
const ledger=JSON.parse(fs.readFileSync(`${root}/live/lesson-${n}.ledger.json`));assert.equal(ledger.status,'verified');assert.equal(String(ledger.cmid),'1854192');
const before=new JSDOM(JSON.parse(fs.readFileSync(`${root}/prepared/lesson-${n}.render.before-instruction.json`)).moduleXml,{contentType:'text/xml'}).window.document;
const after=new JSDOM(JSON.parse(fs.readFileSync(`${root}/prepared/lesson-${n}.render.json`)).moduleXml,{contentType:'text/xml'}).window.document;
const service=new MoodleQuestionSyncService({});
let listing=await service.listQuestions({worksheetUrl:ledger.url});
const questions=listing.questions;
const key=s=>String(s??'').normalize('NFD').replace(/[\u0591-\u05c7]/gu,'').replace(/[^\p{L}\p{N}]/gu,'');
const plain=s=>{const d=new JSDOM(s);const t=d.window.document.body.textContent;d.window.close();return t;};
const context=await contextForMoodle(),changes=[];
try{
 for(const q of after.querySelectorAll('question[type=essayautograde]')){
  const name=q.querySelector('name > text').textContent,old=[...before.querySelectorAll('question')].find(p=>p.querySelector('name > text')?.textContent===name);assert.ok(old);
  const oldPrompt=old.querySelector('questiontext > text').textContent,prompt=q.querySelector('questiontext > text').textContent;if(prompt===oldPrompt)continue;
  const live=questions.find(p=>p.questionName===name);assert.ok(live);
  const url=editQuestionUrl(ledger.cmid,live.questionId);let form=await readForm(context,url);
  const oldTemplate=old.querySelector('responsetemplate > text')?.textContent??'',template=q.querySelector('responsetemplate > text')?.textContent??'';
  const current=form.querySelector('[name="questiontext[text]"]').value;
  assert.ok([key(plain(oldPrompt)),key(plain(prompt))].includes(key(plain(current))),'Unexpected concurrent question edit');
  if(key(plain(current))!==key(plain(prompt))){
   const currentTemplate=form.querySelector('[name="responsetemplate[text]"]').value;assert.equal(key(plain(currentTemplate)),key(plain(oldTemplate)));
   const backup=`${root}/live/question-${live.questionId}.before-instruction.html`;if(!fs.existsSync(backup))fs.writeFileSync(backup,form.outerHTML);
   const data=serialize(form);data.set('questiontext[text]',prompt);data.set('responsetemplate[text]',template);
   const r=await context.post(form.action,{form:Object.fromEntries(data)});assert.ok(r.ok());
   const body=await r.text();fs.writeFileSync(`${root}/live/question-${live.questionId}.instruction-post.html`,body);
   const postDom=new JSDOM(body);const errors=[...postDom.window.document.querySelectorAll('.invalid-feedback,.alert-danger,.errormessage')].map(e=>e.textContent.trim()).filter(Boolean);postDom.window.close();assert.deepEqual(errors,[],'Moodle question edit validation');
   listing=await service.listQuestions({worksheetUrl:ledger.url});
   const latest=listing.questions.find(p=>p.questionName===name);assert.ok(latest);
   form=await readForm(context,editQuestionUrl(ledger.cmid,latest.questionId));
  }
  assert.equal(key(plain(form.querySelector('[name="questiontext[text]"]').value)),key(plain(prompt)));
  assert.equal(key(plain(form.querySelector('[name="responsetemplate[text]"]').value)),key(plain(template)));
  changes.push({id:live.questionId,name,instructionMoved:true});
 }
 assert.equal(changes.length,1);fs.writeFileSync(`${root}/live/lesson-${n}.questions.json`,JSON.stringify(listing,null,2));fs.writeFileSync(`${root}/live/instruction-alignment.json`,JSON.stringify(changes,null,2));console.log(JSON.stringify(changes));
}finally{await context.dispose();}
