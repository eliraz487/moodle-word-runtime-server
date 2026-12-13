import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {parseLessonDocx} from '../../src/word-lesson/parseLessonDocx.ts';
import {applyApprovedHalachaAnswerKeys} from './halachah-approved-answer-keys.mjs';
const root='output/qa/live/halacha-transfer-2026-10-19',results=[];
const shape=lesson=>lesson.pages.map(p=>({number:p.pageNumber,title:p.pageTitle,blocks:p.contentBlocks.map(b=>({text:b.text,presentation:b.presentation,formattedHtml:b.formattedHtml})),questions:p.questions.map(q=>({number:q.questionNumber,type:q.questionType,text:q.questionText,data:q.parsed,prompt:q.raw.promptHtml,response:q.raw.responseTemplateHtml}))}));
for(const unit of JSON.parse(fs.readFileSync(path.join(root,'manifest.json'))))for(const lesson of unit.lessons.filter(l=>l.fileId)){
 const dir=path.join(root,unit.key),actual=await parseLessonDocx(fs.readFileSync(path.join(dir,lesson.fileId+'.docx'))),expected=JSON.parse(fs.readFileSync(path.join(dir,'prepared',`lesson-${lesson.number}.parsed.json`)));
 const approved=applyApprovedHalachaAnswerKeys(actual,lesson.fileId);
 assert.deepEqual(shape(actual),shape(expected),`${unit.key} / ${lesson.number}: core parsing plus explicit approved keys must match the audited import`);
 const result={unit:unit.key,lesson:Number(lesson.number),pages:actual.pages.length,questions:actual.pages.reduce((n,p)=>n+p.questions.length,0),approvedKeys:approved.length,status:'same-as-audited-import'};results.push(result);console.log(JSON.stringify(result));
}
fs.writeFileSync(path.join(root,'core-reader-verification.json'),JSON.stringify(results,null,2));
