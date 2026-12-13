import fs from 'node:fs';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {contextForMoodle} from './audit-berakhot-review.mjs';

const base='output/qa/live/halacha-transfer-2026-10-19';
const origin=process.env.MOODLE_ORIGIN;assert.equal(origin,'https://artzi.lms.education.gov.il');
const read=p=>JSON.parse(fs.readFileSync(p));
const plan=read(`${base}/preparation-report.json`),aligned=read(`${base}/final-qa-alignment.json`);
assert.equal(plan.length,10);assert.equal(aligned.length,10);
const context=await contextForMoodle(),lessons=[],sections=[];
try{
 for(const row of plan){
  const root=`${base}/${row.unit}`,n=row.lessonNumber,ledger=read(`${root}/live/lesson-${n}.ledger.json`);
  const nativeFile=`${root}/live/lesson-${n}.native-verified.json`,native=read(nativeFile);
  assert.equal(native.formsChecked,row.renderedQuestions);assert.equal(native.pages.length,row.sourcePages);
  assert.ok(fs.statSync(nativeFile).mtimeMs>=fs.statSync(`${root}/prepared/lesson-${n}.render.json`).mtimeMs);
  const response=await context.get(`${origin}/mod/moeworksheets/edit.php?cmid=${ledger.cmid}`);assert.ok(response.ok());
  const dom=new JSDOM(await response.text(),{url:response.url()});
  const slots=[...dom.window.document.querySelectorAll('li.slot')].map(node=>({
   type:[...node.classList].find(c=>c.startsWith('qtype_')),
   maxmark:Number(new URL(node.querySelector('a.preview').href).searchParams.get('maxmark')),
  }));
  assert.equal(slots.length,row.renderedQuestions);
  for(const slot of slots)assert.equal(slot.maxmark,slot.type==='qtype_description'?0:1);
  const forms=read(`${root}/live/lesson-${n}.question-forms.json`);
  const open=forms.filter(f=>f.questionType==='qtype_essayautograde');
  assert.ok(open.every(f=>Number(f.fields.find(f=>f.name==='defaultmark').value)===1));
  lessons.push({unit:row.unit,lesson:n,cmid:ledger.cmid,pages:native.pages.length,questions:slots.length,graded:slots.filter(s=>s.maxmark>0).length,openGraded:open.length});
  dom.window.close();
 }
 for(const [unit,section,count] of [['unit-1',2,7],['unit-2',3,3]]){
  const response=await context.get(`${origin}/course/view.php?id=16856&section=${section}`);assert.ok(response.ok());
  const dom=new JSDOM(await response.text(),{url:response.url()});
  const rows=[...dom.window.document.querySelectorAll('li.activity[id^=module-]')].map(n=>({id:n.id.replace('module-',''),worksheet:n.classList.contains('modtype_moeworksheets')}));
  const expected=lessons.filter(r=>r.unit===unit).map(r=>String(r.cmid));
  assert.deepEqual(rows.slice(0,count).map(r=>r.id),expected);assert.ok(rows.slice(count).every(r=>!r.worksheet));
  sections.push({unit,section,lessonsFirst:count,activitiesAtEnd:rows.length-count,modules:rows.map(r=>r.id)});dom.window.close();
 }
 const prepared=read(`${base}/prepared-qa.json`);assert.equal(prepared.length,10);
 assert.ok(prepared.every(r=>!r.coverage.length&&!r.unauthorized.length&&!r.emptyQuestions.length&&r.visuals.every(v=>!v.overflow&&!v.brokenImages.length)));
 const images=read(`${base}/source-image-coverage.json`);
 const approved=fs.existsSync(`${base}/approved-answer-keys-applied.json`)?read(`${base}/approved-answer-keys-applied.json`):[];
 const pending=read(`${base}/answer-key-source-review.json`).filter(r=>!approved.some(a=>a.status==='verified'&&a.unit===r.unit&&a.sourceQuestion.trim()===r.question.trim()));
 const report={courseId:16856,checkedAt:new Date().toISOString(),lessons,sections,totalPages:lessons.reduce((n,r)=>n+r.pages,0),totalSlots:lessons.reduce((n,r)=>n+r.questions,0),gradedQuestions:lessons.reduce((n,r)=>n+r.graded,0),gradedOpenQuestions:lessons.reduce((n,r)=>n+r.openGraded,0),sourceImages:images.reduce((n,r)=>n+r.sourceImages,0),approvedAnswerKeys:approved,pendingKeyReview:pending.map(r=>({unit:r.unit,question:r.question,sourceUrl:r.sourceUrl})),deployed:false};
 fs.writeFileSync(`${base}/final-audit.json`,JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
}finally{await context.dispose();}
