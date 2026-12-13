import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { JSDOM } from 'jsdom';
import { parseLessonDocx } from '../../src/word-lesson/parseLessonDocx.ts';
import { buildModuleArtifactsFromParsedLesson } from '../../src/word-lesson/lessonModuleArtifacts.ts';
import { createHalachaTemplateSettings } from '../../src/word-lesson/template-settings/halacha.ts';
import { normalizeHalachaMarker, normalizeHalachaQuestions } from '../../src/word-lesson/halachaReading.ts';
import { applyApprovedHalachaAnswerKeys } from './halachah-approved-answer-keys.mjs';

const base='output/qa/live/halacha-transfer-2026-10-19',units=JSON.parse(fs.readFileSync(path.join(base,'manifest.json')));
const read=p=>JSON.parse(fs.readFileSync(p));
const save=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value,null,2));};
if(!process.env.HALACHA_FILE_ID){
 const summaries=[];
 for(const unit of units)for(const lesson of unit.lessons.filter(l=>l.fileId)){
  const result=spawnSync(process.execPath,[...process.execArgv,fileURLToPath(import.meta.url)],{stdio:'inherit',env:{...process.env,HALACHA_FILE_ID:lesson.fileId}});assert.equal(result.status,0,lesson.name);
  summaries.push(read(path.join(base,unit.key,'prepared',`lesson-${lesson.number}.report.json`)));
  save(path.join(base,'preparation-report.json'),summaries);
 }
 process.exit(0);
}
for(const unit of units)for(const lesson of unit.lessons.filter(l=>l.fileId===process.env.HALACHA_FILE_ID)){
 const root=path.join(base,unit.key),out=path.join(root,'prepared'),zip=await JSZip.loadAsync(fs.readFileSync(path.join(root,`${lesson.fileId}.docx`)));
 const dom=new JSDOM(await zip.file('word/document.xml').async('string'),{contentType:'text/xml'}),changes=[];
 for(const p of dom.window.document.getElementsByTagName('w:p')){
  const ts=[...p.getElementsByTagName('w:t')],text=ts.map(t=>t.textContent).join('').trim(),next=normalizeHalachaMarker(text);
  if(next!==undefined&&ts.length){ts[0].textContent=next;ts.slice(1).forEach(t=>t.textContent='');changes.push({text,next});}
 }
 zip.file('word/document.xml',dom.serialize());dom.window.close();
 const parsed=await parseLessonDocx(await zip.generateAsync({type:'nodebuffer'}));
 parsed.meta.unitName=unit.name;parsed.meta.lessonNumber=lesson.number;
 const readingNotes=normalizeHalachaQuestions(parsed);
 readingNotes.push(...applyApprovedHalachaAnswerKeys(parsed,lesson.fileId));
 const settings=createHalachaTemplateSettings();
 const artifacts=buildModuleArtifactsFromParsedLesson(parsed,{designProfile:'toshba',templateSettings:settings,contentPlacementMode:'sourcePages',includePageDescriptionQuestions:false,resolveRemoteUrls:false,categoryPath:`$course$/Imported/הלכה/${unit.name}/${lesson.number}`});
 const content=artifacts.splitPageEmbeds.map(p=>({pageNumber:p.pageNumber,contentName:`עמוד ${p.pageNumber}`,contentHtml:p.contentHtml}));
 const xml=new JSDOM(artifacts.moduleXml,{contentType:'text/xml'}).window.document,qs=[...xml.querySelectorAll('question:not([type=category])')];
 save(path.join(out,`lesson-${lesson.number}.parsed.json`),parsed);save(path.join(out,`lesson-${lesson.number}.render.json`),{moduleXml:artifacts.moduleXml,previewPages:artifacts.pageEmbeds,contentPages:content});save(path.join(out,`lesson-${lesson.number}.content.json`),content);
 for(const p of artifacts.pageEmbeds)save(path.join(out,`lesson-${lesson.number}-preview-${p.pageNumber}.html`),p.html);
 const warnings=parsed.pages.flatMap(p=>p.questions.flatMap(q=>{
  const a=q.parsed,issues=[];
  if(/ברירה/.test(q.questionType)&&(!a.options?.length||!a.correctOptionIndexes?.length))issues.push('missing-choice-options-or-correct-answer');
  if(/התאמה|מיון|נכון או לא נכון/.test(q.questionType)&&!a.pairs?.length)issues.push('missing-pairs');
  if(/תרמילון|השלמה/.test(q.questionType)&&!a.missingWords?.length)issues.push('missing-gap-answers');
  return issues.map(issue=>({page:p.pageNumber,question:q.questionNumber,type:q.questionType,text:q.questionText,issue}));
 }));
 const report={unit:unit.key,lessonNumber:Number(lesson.number),name:`${lesson.number}. ${parsed.meta.lessonName} (${unit.name})`,sourceId:lesson.fileId,sourcePages:parsed.pages.length,previewPages:artifacts.pageEmbeds.length,parsedQuestions:parsed.pages.reduce((s,p)=>s+p.questions.length,0),renderedQuestions:qs.length,contentPages:content.length,types:Object.fromEntries([...new Set(qs.map(q=>q.getAttribute('type')))].map(t=>[t,qs.filter(q=>q.getAttribute('type')===t).length])),changes,readingNotes,warnings};
 save(path.join(out,`lesson-${lesson.number}.report.json`),report);console.log(JSON.stringify({...report,changes:changes.length,warnings:report.warnings}));
}
const current=[];
for(const unit of units)for(const lesson of unit.lessons.filter(l=>l.fileId)){
 const file=path.join(base,unit.key,'prepared',`lesson-${lesson.number}.report.json`);
 if(fs.existsSync(file))current.push(read(file));
}
save(path.join(base,'preparation-report.json'),current);
for(const unit of units.filter(u=>u.lessons.some(l=>l.fileId)))save(path.join(base,unit.key,'prepared','preparation-report.json'),current.filter(r=>r.unit===unit.key));
