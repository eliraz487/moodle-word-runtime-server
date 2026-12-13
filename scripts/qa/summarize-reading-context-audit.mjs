import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const root='output/qa/live/content-integrity-2026-10-14';
const before=JSON.parse(fs.readFileSync(path.join(root,'before/audit.json')));
const after=JSON.parse(fs.readFileSync(path.join(root,process.env.CONTENT_INTEGRITY_FINAL_DIR??'after','audit.json')));
const plan=JSON.parse(fs.readFileSync(process.env.CONTENT_REPAIR_PLAN??path.join(root,'applied/plan.json')));
assert.equal(after.length,9);assert.ok(plan.every(p=>p.status==='verified'&&p.changes.every(c=>c.verified)));
const sourceGaps=[];
const signature=q=>{
 const value={id:q.id.split('-').at(-1),text:q.text,type:q.type};
 if(q.type.includes('gapfill')){
  const parts=q.text.split(/\n\s*\n/u),bank=parts.pop();
  value.text=parts.join('\n\n');value.randomizedBankCharacters=[...bank].sort().join('');
 }
 if(q.type.includes('ordering'))value.text=q.text.split('\n').sort().join('\n');
 return value;
};
for(const lesson of after){
 const previous=before.find(p=>p.unit===lesson.unit&&p.lesson===lesson.lesson);assert.ok(previous);
 assert.deepEqual(lesson.nativePages.map(p=>p.questions.map(signature)),previous.nativePages.map(p=>p.questions.map(signature)),'Question prompts, order or type changed.');
 assert.ok(lesson.nativePages.every(p=>p.width<=p.viewport&&p.images.every(i=>i.loaded)));
 const base=path.join('output/qa/live/tefila-torah-transfer-2026-10-14',lesson.unit,'prepared');
 const parsed=JSON.parse(fs.readFileSync(path.join(base,`lesson-${lesson.lesson}.parsed.json`)));
 const report=JSON.parse(fs.readFileSync(path.join(base,'preparation-report.json'))).find(l=>l.lessonNumber===lesson.lesson);
 for(const page of parsed.pages){
  const text=page.contentBlocks.map(b=>b.text).join('\n');
  const gap=/(?:לינק|קישור).*(?:יושלם|יושלמו|חסר|יצורף|בהמשך)/u.test(text)?'opening-video':/הסבר המוקלט/u.test(text)&&!page.contentBlocks.some(b=>b.presentation==='audio')?'recorded-explanation':null;
  if(gap&&!sourceGaps.some(g=>g.unit===lesson.unit&&g.lesson===lesson.lesson&&g.kind===gap))sourceGaps.push({unit:lesson.unit,lesson:lesson.lesson,sourcePage:page.pageNumber,kind:gap,sourceFileId:report.sourceId});
 }
}
const summary={verifiedAt:new Date().toISOString(),lessons:after.length,pages:after.reduce((n,l)=>n+l.nativePages.length,0),updatedContentPages:plan.reduce((n,l)=>n+l.changes.length,0),allQuestionPromptsTypesAndOrderUnchanged:true,allReadingContextRepairsVisible:true,noBrokenImagesOrHorizontalOverflow:true,sourceGaps,automationCodeDeployed:false};
fs.writeFileSync(path.join(root,'summary.json'),JSON.stringify(summary,null,2));console.log(JSON.stringify(summary,null,2));
