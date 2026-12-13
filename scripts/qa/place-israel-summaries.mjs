import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {root,load,save,extractSummaries,appendSummaries} from './israel-mitzvot-transfer.mjs';
import {MoodleQuestionSyncService} from '../../src/render/moodle-question-sync.service.ts';
const service=new MoodleQuestionSyncService({});
const plain=html=>new JSDOM(html).window.document.body.textContent.replace(/\s+/gu,' ').trim();
const reports=load('prepared/preparation-report.json');
for(const n of [1,2]){
 const ledger=load(`live/lesson-${n}.ledger.json`),parsed=load(`prepared/lesson-${n}.parsed.json`);assert.equal(ledger.status,'verified');
 const planFile=`live/lesson-${n}.summary-plan.json`;
 if(!fs.existsSync(path.join(root,planFile))){
  const contents=await service.listContentPages({worksheetUrl:ledger.url}),questions=await service.listQuestions({worksheetUrl:ledger.url});
  save(`live/lesson-${n}.before-summary-content.json`,contents);save(`live/lesson-${n}.before-summary-questions.json`,questions);
  const mapped=contents.contentPages.map(c=>{const p=load(`prepared/lesson-${n}.content.json`).find(p=>p.contentName===c.contentName);assert.ok(p);return{...c,pageNumber:p.pageNumber};});
  const plans=extractSummaries(mapped,parsed);assert.equal(plans.length,4);save(planFile,plans.map(p=>({...p,contentId:contents.contentPages.find(c=>c.contentName===p.contentName).contentId,status:'planned'})));
 }
 const plans=load(planFile);
 for(const plan of plans){
  let questions=await service.listQuestions({worksheetUrl:ledger.url}),question=questions.questions.find(q=>q.questionName===plan.name);
  if(!question){
   assert.equal(plan.status,'planned');plan.status='creating';save(planFile,plans);
   const result=await service.createQuestion({worksheetUrl:ledger.url,addonPage:plan.page,questionName:plan.name,questionType:'description',questionText:plan.html,defaultMark:0,fieldValues:{idnumber:`israel-${n}-page-${plan.page}-summary`}});save(`live/lesson-${n}.summary-${plan.page}-created.json`,result);
   questions=await service.listQuestions({worksheetUrl:ledger.url});question=questions.questions.find(q=>q.questionName===plan.name);assert.ok(question);
  }
  assert.equal(question.questionType,'qtype_description');plan.questionId=question.questionId;plan.slotId=question.slotId;plan.status='created';save(planFile,plans);
  const before=await service.listContentPages({worksheetUrl:ledger.url}),current=before.contentPages.find(c=>c.contentId===plan.contentId);assert.ok(current);
  if(current.contentHtml.trim()!==plan.after){
   assert.equal(current.contentHtml,plan.before,'Content changed since plan');const result=await service.updateContentPage({worksheetUrl:ledger.url,contentId:plan.contentId,contentHtml:plan.after});assert.equal(plain(result.updatedContentPage.contentHtml),plain(plan.after));
  }
  plan.status='verified';save(planFile,plans);console.log(JSON.stringify({n,page:plan.page,summaryAtEnd:true}));
 }
 const questions=await service.listQuestions({worksheetUrl:ledger.url}),contents=await service.listContentPages({worksheetUrl:ledger.url});
 const before=load(`live/lesson-${n}.before-summary-questions.json`);for(const old of before.questions)assert.ok(questions.questions.some(q=>q.slotId===old.slotId&&q.questionId===old.questionId&&q.questionName===old.questionName));
 const render=load(`prepared/lesson-${n}.render.json`);render.moduleXml=appendSummaries(render.moduleXml,plans);save(`prepared/lesson-${n}.render.json`,render);save(`prepared/lesson-${n}.module.xml`,render.moduleXml);
 const content=load(`prepared/lesson-${n}.content.json`);extractSummaries(content,parsed);save(`prepared/lesson-${n}.content.json`,content);
 save(`live/lesson-${n}.questions.json`,questions);save(`live/lesson-${n}.content.json`,contents);
 const report=reports.find(r=>r.lessonNumber===n);report.renderedQuestions=questions.questionCount;report.types.description=questions.questions.filter(q=>q.questionType==='qtype_description').length;save('prepared/preparation-report.json',reports);
 ledger.questions=questions.questionCount;save(`live/lesson-${n}.ledger.json`,ledger);
}
