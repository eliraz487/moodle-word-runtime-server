import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {contextForMoodle} from './audit-berakhot-review.mjs';
import {MoodleQuestionSyncService} from '../../src/render/moodle-question-sync.service.ts';
const {TemplateSettingsService}=await import('../../src/render/template-settings.service.ts');

const origin=process.env.MOODLE_ORIGIN;assert.equal(origin,'https://artzi.lms.education.gov.il');
const base='output/qa/live/halacha-transfer-2026-10-19',apply=process.argv.includes('--apply');
const profile=JSON.parse(fs.readFileSync(path.join(base,'profile.json'))).id;
const settings=new TemplateSettingsService(),service=new MoodleQuestionSyncService(settings);
const profileState=await settings.get(profile);assert.equal(profileState.label,'הלכה');assert.equal(profileState.settings.stylePolicy,'configured-only');
const units=[{key:'unit-1',name:'שפת השבת',sid:219243,expectedSection:2},{key:'unit-2',name:'חשמל בשבת',sid:219244,expectedSection:3}];
const save=(f,d)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,typeof d==='string'?d:JSON.stringify(d,null,2));};
const read=f=>JSON.parse(fs.readFileSync(f)),clean=s=>(s??'').replace(/\s+/gu,' ').trim();
const context=await contextForMoodle();
async function section(unit){
 const r=await context.get(`${origin}/course/view.php?id=16856&sectionid=${unit.sid}`,{timeout:120000});assert.ok(r.ok());assert.equal(new URL(r.url()).origin,origin);
 const dom=new JSDOM(await r.text(),{url:r.url()}),doc=dom.window.document;
 const node=doc.querySelector(`div[data-sectionid="${unit.sid}"]`)?.closest('li.section')
  ??[...doc.querySelectorAll('a[href*="editsection.php"]')].find(a=>new URL(a.href).searchParams.get('id')===String(unit.sid))?.closest('li.section');
 assert.ok(node,`Target section missing: ${unit.sid}`);assert.equal(clean(node.querySelector('.sectionname')?.textContent),unit.name);
 unit.section=Number(node.id.replace('section-',''));assert.equal(unit.section,unit.expectedSection);
 const items=[...node.querySelectorAll('[id^="module-"]')].map(e=>({cmid:e.id.replace('module-',''),name:clean(e.querySelector('.activity-item')?.getAttribute('data-activityname')??e.querySelector('.activityname,.instancename')?.textContent),url:e.querySelector("a[href*='/mod/'][href*='view.php']")?.href}));
 dom.window.close();return items;
}
try{
 const reports=read(path.join(base,'preparation-report.json'));assert.equal(reports.length,10);
 for(const u of units.filter(u=>!process.env.HALACHA_UNIT||u.key===process.env.HALACHA_UNIT)){
  const root=path.join(base,u.key),live=path.join(root,'live');fs.mkdirSync(live,{recursive:true});
  const existing=await section(u);if(!fs.existsSync(path.join(live,'initial-section.json')))save(path.join(live,'initial-section.json'),existing);
  console.log(JSON.stringify({unit:u.name,section:u.section,existing:existing.length,apply}));
  for(const plan of reports.filter(r=>r.unit===u.key&&(!process.env.HALACHA_LESSON||r.lessonNumber===Number(process.env.HALACHA_LESSON)))){
   const report=read(path.join(root,'prepared',`lesson-${plan.lessonNumber}.report.json`));
   assert.deepEqual(report.warnings,[]);const n=report.lessonNumber,ledgerFile=path.join(live,`lesson-${n}.ledger.json`);
   if(fs.existsSync(ledgerFile)){
    const prior=read(ledgerFile);
    if(prior.status==='created'){
     const sync=read(path.join(live,`lesson-${n}.sync.json`));assert.equal(String(sync.cmid),String(prior.cmid));assert.equal(prior.sourceId,report.sourceId);
     const questions=await service.listQuestions({worksheetUrl:prior.url}),content=await service.listContentPages({worksheetUrl:prior.url});
     assert.equal(questions.questionCount,report.renderedQuestions);assert.equal(content.contentCount,report.contentPages);assert.equal(sync.missingQuestionCount,0);
     const current=await section(u);assert.ok(prior.before.every(id=>current.some(item=>item.cmid===id)));
     save(path.join(live,`lesson-${n}.questions.json`),questions);save(path.join(live,`lesson-${n}.content.json`),content);
     Object.assign(prior,{status:'verified',questions:questions.questionCount,contentPages:content.contentCount,externalActivities:sync.createdExternalActivities,finished:new Date().toISOString(),resumedWithoutReimport:true});save(ledgerFile,prior);
    }
    assert.equal(prior.status,'verified','An incomplete import must be inspected before resuming');console.log(JSON.stringify({unit:u.key,n,skip:true,url:prior.url}));continue;
   }
   const parsed=read(path.join(root,'prepared',`lesson-${n}.parsed.json`)),render=read(path.join(root,'prepared',`lesson-${n}.render.json`));
   const xd=new JSDOM(render.moduleXml,{contentType:'text/xml'}),x=xd.window.document;
   assert.equal(x.querySelectorAll('parsererror').length,0);assert.equal(x.querySelectorAll('question:not([type=category])').length,report.renderedQuestions);
   assert.doesNotMatch(render.moduleXml,/https?:\/\/lomdot\.education\.gov\.il\/sulamot\/tenlamilim/iu);xd.window.close();
   if(!apply)continue;
   const before=await section(u);assert.ok(!before.some(e=>e.name===report.name),'Existing lesson without ledger; do not create duplicate');
   const target=`${origin}/course/modedit.php?add=moeworksheets&type&course=16856&section=${u.section}&return=0&beforemod=0`;
   const ledger={status:'started',name:report.name,sourceId:report.sourceId,started:new Date().toISOString(),target,before:before.map(e=>e.cmid)};save(ledgerFile,ledger);
   const sync=await service.syncWorksheet({worksheetUrl:target,worksheetName:report.name,templateProfile:profile,authStorageState:await context.storageState(),moduleXml:render.moduleXml,contentPages:render.contentPages,clearWorksheetQuestionBankCategory:true,normalizePageNumbers:false,respectPageNumbers:true,prepareExternalActivities:true,worksheetExaminerInstructions:{...parsed.meta,numbering:String(n),workTitle:parsed.meta.lessonName}});
   save(path.join(live,`lesson-${n}.sync.json`),sync);Object.assign(ledger,{status:'created',cmid:sync.cmid,url:sync.worksheetCreatedUrl});save(ledgerFile,ledger);
   assert.equal(sync.finalQuestionCount,report.renderedQuestions);assert.equal(sync.finalContentCount,render.contentPages.length);assert.equal(sync.missingQuestionCount,0);
   assert.equal(sync.createdExternalActivities.length,(render.moduleXml.match(/data-word-external-activity=/gu)??[]).length);
   const questions=await service.listQuestions({worksheetUrl:ledger.url}),content=await service.listContentPages({worksheetUrl:ledger.url});
   save(path.join(live,`lesson-${n}.questions.json`),questions);save(path.join(live,`lesson-${n}.content.json`),content);
   assert.equal(questions.questionCount,report.renderedQuestions);assert.equal(content.contentCount,render.contentPages.length);
   const after=await section(u);assert.ok(before.every(e=>after.some(a=>a.cmid===e.cmid)));assert.ok(after.some(e=>e.cmid===String(sync.cmid)));
   Object.assign(ledger,{status:'verified',finished:new Date().toISOString(),questions:questions.questionCount,contentPages:content.contentCount,externalActivities:sync.createdExternalActivities});save(ledgerFile,ledger);save(path.join(live,'final-section.json'),after);
   console.log(JSON.stringify({unit:u.key,n,url:ledger.url,questions:ledger.questions,content:ledger.contentPages,activities:ledger.externalActivities.length,status:ledger.status}));
  }
 }
}finally{await context.dispose();}
