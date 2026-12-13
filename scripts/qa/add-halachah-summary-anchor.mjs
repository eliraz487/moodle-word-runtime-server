import 'reflect-metadata';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {MoodleQuestionSyncService} from '../../src/render/moodle-question-sync.service.ts';
const {TemplateSettingsService}=await import('../../src/render/template-settings.service.ts');
const base='output/qa/live/halacha-transfer-2026-10-19/unit-1/live',file=base+'/lesson-1.ledger.json';
const ledger=JSON.parse(fs.readFileSync(file));assert.equal(String(ledger.cmid),'1854174');assert.equal(ledger.status,'verified');
const service=new MoodleQuestionSyncService(new TemplateSettingsService());
const before=await service.listQuestions({worksheetUrl:ledger.url});
const name='עמוד 10 | תוכן העמוד';
if(!before.questions.some(q=>q.questionName===name)){
 assert.equal(before.questionCount,24);
 const result=await service.createQuestion({worksheetUrl:ledger.url,addonPage:10,defaultMark:0,questionName:name,questionText:'<span data-word-content-page-anchor="true" hidden="hidden">תוכן העמוד</span>',questionType:'description'});
 fs.writeFileSync(base+'/lesson-1.anchor-create.json',JSON.stringify(result,null,2));
}
const after=await service.listQuestions({worksheetUrl:ledger.url});assert.equal(after.questionCount,25);assert.ok(before.questions.every(q=>after.questions.some(a=>a.questionId===q.questionId)));
fs.writeFileSync(base+'/lesson-1.questions.json',JSON.stringify(after,null,2));ledger.questions=25;ledger.summaryAnchorAdded=true;fs.writeFileSync(file,JSON.stringify(ledger,null,2));
console.log(JSON.stringify({cmid:ledger.cmid,before:before.questionCount,after:after.questionCount,anchor:after.questions.find(q=>q.questionName===name)}));
