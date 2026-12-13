import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {JSDOM} from 'jsdom';
import {root,read,save} from './human-dignity-prepare.mjs';
import {textOf} from './mishna-cross-unit-format.mjs';

const results=[];
for(const report of read('prepared/render-report.json')){
 const n=report.lesson,coverage=read(`prepared/lesson-${n}.coverage.json`);assert.deepEqual(coverage.missingParagraphs,[]);assert.deepEqual(coverage.missingImages,[]);
 const d=new JSDOM(fs.readFileSync(path.join(root,`prepared/lesson-${n}.module.xml`),'utf8'),{contentType:'text/xml'}).window.document,questions=[...d.querySelectorAll('question:not([type=category])')],contents=read(`prepared/lesson-${n}.content.json`),pages=read(`prepared/lesson-${n}.preview-pages.json`),exams=read(`prepared/lesson-${n}.exam.json`);
 assert.equal(questions.length,report.worksheetQuestions);assert.equal(contents.length,report.contentPages);assert.equal(exams.length,report.examQuestions);assert.equal(pages.length,report.worksheetPages);
 assert.equal(read(`prepared/lesson-${n}.parsed.json`).pages.reduce((sum,p)=>sum+p.questions.length,0),report.graded+report.externalActivities+report.examQuestions,'Every source question must have exactly one destination');
 const questionPage=q=>Number(q.querySelector('name>text').textContent.match(/^עמוד (\d+)/u)?.[1]);
 const graded=questions.filter(q=>q.getAttribute('type')!=='description');assert.equal(graded.length,report.graded);assert.ok(Math.abs(graded.reduce((a,q)=>a+Number(q.querySelector('defaultgrade').textContent),0)-100)<0.00001);
 for(const q of questions){
  const type=q.getAttribute('type'),text=q.querySelector('questiontext>text').textContent;assert.ok(textOf(text));
  if(type==='multichoice'){assert.ok(q.querySelectorAll('answer').length>=2);assert.ok([...q.querySelectorAll('answer')].some(a=>Number(a.getAttribute('fraction'))>0));}
  if(type==='matching'){assert.ok(q.querySelectorAll('subquestion').length>=2);for(const p of q.querySelectorAll('subquestion'))assert.ok(textOf(p.querySelector('text').textContent)&&textOf(p.querySelector('answer>text').textContent));}
  if(type==='moemarker'){assert.equal(questions.filter(v=>questionPage(v)===questionPage(q)).length,1);assert.ok(!contents.some(c=>c.pageNumber===questionPage(q)));assert.match(text,/classe-moemarker-instruction|moemarker-instruction/u);}
  if(type==='essayautograde'){assert.equal(q.querySelector('enableautograde').textContent,'0');assert.ok(Number(q.querySelector('responsefieldlines').textContent)>=5);}
  if(['matching','multichoice','gapfill','moemarker'].includes(type))assert.equal(q.querySelectorAll('hint').length,1);
 }
 for(const p of pages){assert.ok(questions.some(q=>questionPage(q)===p.pageNumber));assert.ok(textOf(p.html));}
 for(const p of contents)assert.ok(textOf(p.contentHtml)||/<(?:iframe|video|audio|img)\b/u.test(p.contentHtml));
 for(const q of exams){assert.ok(textOf(q.html));assert.ok(q.mark>0);assert.ok(!questions.some(e=>textOf(e.querySelector('questiontext>text').textContent)===textOf(q.html)),'Exam must not be duplicated in the worksheet');}
 assert.ok(Math.abs(exams.reduce((sum,q)=>sum+q.mark,0)-100)<0.00001);
 results.push({...report,status:'passed'});
}
save('prepared/contract-results.json',results);console.log(JSON.stringify({lessons:results.length,questions:results.reduce((s,r)=>s+r.worksheetQuestions,0),examQuestions:results.reduce((s,r)=>s+r.examQuestions,0),status:'passed'}));
