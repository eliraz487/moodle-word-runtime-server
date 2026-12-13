import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {JSDOM,VirtualConsole} from 'jsdom';
import {root,load,save} from './israel-mitzvot-transfer.mjs';
import {contextForMoodle,readForm,fields} from './audit-berakhot-review.mjs';
import {MoodleQuestionSyncService} from '../../src/render/moodle-question-sync.service.ts';
import {createToshbaTemplateSettings} from '../../src/word-lesson/template-settings/defaults.ts';
import {renderTemplateSection} from '../../src/word-lesson/template-settings/renderer.ts';
import {applyToshbaThemeHtml,resolveToshbaTheme} from '../../src/word-lesson/template-settings/toshbaTheme.ts';

const origin='https://artzi.lms.education.gov.il',course=16845,sid=215561;
const apply=process.argv.includes('--apply'),only=Number(process.env.WORD_ONLY_LESSON||0);
const template=`${origin}/course/modedit.php?update=1843923&return=1`,settings=createToshbaTemplateSettings();
const c=await contextForMoodle();
const service=new MoodleQuestionSyncService({
 getWorksheetTemplate:async()=>({sourceUrl:template,dynamicValues:[],sections:[]}),
 renderWorksheetInstructions:async(_profile,context)=>applyToshbaThemeHtml(renderTemplateSection(settings.templates.worksheet.examinerInstructions,context,[]).shellHtml,resolveToshbaTheme([context.meta.unitName])),
 getMoodleModuleTemplate:async(_profile,type)=>({sourceUrl:{choice:`${origin}/course/modedit.php?update=1844150&return=1`,stickynotes:`${origin}/course/modedit.php?update=1844149&return=1`,wordcloud:`${origin}/course/modedit.php?update=1844151&return=1`}[type]??null,dynamicValues:[],sections:[]}),
});
async function snapshot(){
 const response=await c.get(`${origin}/course/view.php?id=${course}&sectionid=${sid}`,{timeout:120000});assert.ok(response.ok());assert.equal(new URL(response.url()).origin,origin);
 const d=new JSDOM(await response.text(),{url:response.url(),virtualConsole:new VirtualConsole()}).window.document;
 const section=d.querySelector(`[data-id="${sid}"]`)?.closest('li.section')??d.querySelector(`[data-sectionid="${sid}"]`)?.closest('li.section')??[...d.querySelectorAll('a[href*="editsection.php"]')].find(a=>new URL(a.href).searchParams.get('id')===String(sid))?.closest('li.section');
 assert.ok(section,'Stable target section missing');const sectionNumber=Number(section.id.replace('section-',''));assert.ok(Number.isInteger(sectionNumber));
 const items=[...section.querySelectorAll('[id^="module-"]')].map(e=>{const a=e.querySelector('a[href*="/mod/"][href*="view.php"]');return{cmid:e.id.replace('module-',''),kind:a?new URL(a.href).pathname.split('/')[2]:'',name:e.querySelector('.activity-item')?.getAttribute('data-activityname')??e.querySelector('.activityname,.instancename')?.textContent.replace(/\s+/gu,' ').trim(),url:a?.href};});
 return {sectionNumber,items};
}
try{
 const reports=load('prepared/preparation-report.json'),audit=load('prepared/integrity-audit.json');assert.equal(audit.length,2);assert.ok(audit.every(a=>!a.missingText.length&&a.sourceImages===a.renderedSourceImages));
 const initial=await snapshot();save('live/preflight.json',initial);console.log(JSON.stringify({apply,section:initial.sectionNumber,existing:initial.items.length,lessons:reports.length}));
 for(const report of reports.filter(l=>!only||l.lessonNumber===only)){
  const n=report.lessonNumber,ledgerFile=`live/lesson-${n}.ledger.json`;
  if(fs.existsSync(path.join(root,ledgerFile))){const ledger=load(ledgerFile);assert.equal(ledger.status,'verified','Inspect incomplete import; do not create a duplicate');console.log(JSON.stringify({n,skipVerified:true,cmid:ledger.cmid}));continue;}
  const before=await snapshot();assert.ok(!before.items.some(e=>e.name===report.name),'Same lesson exists without a ledger');
  const parsed=load(`prepared/lesson-${n}.parsed.json`),render=load(`prepared/lesson-${n}.render.json`),content=load(`prepared/lesson-${n}.content.json`);
  if(!apply)continue;
  const target=`${origin}/course/modedit.php?add=moeworksheets&type&course=${course}&section=${before.sectionNumber}&return=0&beforemod=0`;
  const ledger={status:'started',started:new Date().toISOString(),name:report.name,target,before:before.items.map(e=>e.cmid)};save(ledgerFile,ledger);
  console.log(JSON.stringify({n,status:'importing',questions:report.renderedQuestions,pages:report.sourcePages}));
  const sync=await service.syncWorksheet({worksheetUrl:target,worksheetName:report.name,templateWorksheetUrl:template,templateProfile:'toshba',authStorageState:await c.storageState(),moduleXml:render.moduleXml,contentPages:content,clearWorksheetQuestionBankCategory:true,normalizePageNumbers:false,respectPageNumbers:true,prepareExternalActivities:true,worksheetExaminerInstructions:{...parsed.meta,numbering:String(n),workTitle:parsed.meta.lessonName}});
  save(`live/lesson-${n}.sync.json`,sync);Object.assign(ledger,{status:'created',cmid:sync.cmid,url:sync.worksheetCreatedUrl});save(ledgerFile,ledger);
  assert.ok(sync.worksheetCreatedFromTemplate);assert.equal(sync.finalQuestionCount,report.renderedQuestions);assert.equal(sync.finalContentCount,content.length);assert.equal(sync.missingQuestionCount,0);assert.equal(sync.createdExternalActivities.length,report.externalActivities);
  const questions=await service.listQuestions({worksheetUrl:ledger.url,authStorageState:await c.storageState()}),contents=await service.listContentPages({worksheetUrl:ledger.url,authStorageState:await c.storageState()});
  save(`live/lesson-${n}.questions.json`,questions);save(`live/lesson-${n}.content.json`,contents);
  assert.equal(questions.questionCount,report.renderedQuestions);assert.equal(contents.contentCount,content.length);
  const settings=fields(await readForm(c,`${origin}/course/modedit.php?update=${ledger.cmid}&return=1`));save(`live/lesson-${n}.settings.json`,settings);
  const after=await snapshot();assert.ok(after.items.some(e=>e.cmid===String(sync.cmid)));assert.ok(before.items.every(e=>after.items.some(a=>a.cmid===e.cmid&&a.name===e.name)));
  Object.assign(ledger,{status:'verified',finished:new Date().toISOString(),questions:questions.questionCount,contentPages:contents.contentCount,externalActivities:sync.createdExternalActivities});save(ledgerFile,ledger);save('live/section-after.json',after);
  console.log(JSON.stringify({n,status:'verified',url:ledger.url,questions:ledger.questions,content:ledger.contentPages,activities:ledger.externalActivities.length}));
 }
 if(apply&&!only){
  const before=await snapshot(),ledger=load('live/lesson-1.ledger.json');
  const order=await service.orderWorksheetSectionActivities({worksheetUrl:ledger.url,authStorageState:await c.storageState()});save('live/ordering.json',order);
  const after=await snapshot();assert.deepEqual(after.items.map(e=>e.cmid).sort(),before.items.map(e=>e.cmid).sort());
  assert.deepEqual(after.items.slice(0,2).map(e=>e.cmid),[1,2].map(n=>String(load(`live/lesson-${n}.ledger.json`).cmid)));
  assert.ok(after.items.slice(2).every(e=>['wordcloud','choice'].includes(e.kind)));assert.equal(after.items.length,5);
  save('live/section-verified.json',after);console.log(JSON.stringify({status:'ordered',lessonsFirst:2,activitiesAtEnd:3}));
 }
}finally{await c.dispose();}
