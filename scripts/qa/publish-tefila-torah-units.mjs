import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { JSDOM, VirtualConsole } from 'jsdom';
import { contextForMoodle, serialize } from './audit-berakhot-review.mjs';
import { MoodleQuestionSyncService } from '../../src/render/moodle-question-sync.service.ts';
import { createToshbaTemplateSettings } from '../../src/word-lesson/template-settings/defaults.ts';
import { renderTemplateSection } from '../../src/word-lesson/template-settings/renderer.ts';

const origin=process.env.MOODLE_ORIGIN;
assert.ok(origin,'MOODLE_ORIGIN required');
const base=path.resolve('output/qa/live/tefila-torah-transfer-2026-10-14');
const apply=process.argv.includes('--apply');
const unitFilter=process.env.WORD_UNIT;
const only=Number(process.env.WORD_ONLY_LESSON||0);
const units=[{key:'tefila',name:'תפילה',section:12,sid:218524},{key:'torah-mitzvot',name:'תורה ומצוות',section:2,sid:215555}];
const save=(file,data)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof data==='string'?data:JSON.stringify(data,null,2));};
const dom=(h,url=origin)=>new JSDOM(h,{url,virtualConsole:new VirtualConsole()}).window.document;
const clean=s=>(s??'').replace(/\s+/gu,' ').trim();
const template=`${origin}/course/modedit.php?update=1843923&return=1`;
const moduleTemplate=type=>({sourceUrl:{choice:`${origin}/course/modedit.php?update=1844150&return=1`,stickynotes:`${origin}/course/modedit.php?update=1844149&return=1`,wordcloud:`${origin}/course/modedit.php?update=1844151&return=1`}[type]??null,dynamicValues:[],sections:[]});
const settings=createToshbaTemplateSettings();
const service=new MoodleQuestionSyncService({
 getWorksheetTemplate:async()=>({sourceUrl:template,dynamicValues:[],sections:[]}),
 renderWorksheetInstructions:async(_profile,context)=>renderTemplateSection(settings.templates.worksheet.examinerInstructions,context,[]).shellHtml,
 getMoodleModuleTemplate:async(_profile,type)=>moduleTemplate(type),
});
const c=await contextForMoodle();
async function get(url){const r=await c.get(url,{timeout:120000});assert.ok(r.ok()&&new URL(r.url()).origin===origin,'Moodle authentication or access failed');return dom(await r.text(),r.url());}
async function section(unit){
 const d=await get(`${origin}/course/view.php?id=16845&sectionid=${unit.sid}`);
 const anchor=d.querySelector(`[data-sectionid="${unit.sid}"]`);
 const s=anchor?.closest('li.section') ?? [...d.querySelectorAll('a[href*="editsection.php"]')].find(a=>new URL(a.href).searchParams.get('id')===String(unit.sid))?.closest('li.section');
 assert.ok(s,'Stable target section absent');
 unit.section=Number(s.id.replace('section-',''));assert.ok(Number.isInteger(unit.section));
 return [...s.querySelectorAll('[id^="module-"]')].map(e=>({cmid:e.id.replace('module-',''),name:clean(e.querySelector('.activityname,.instancename')?.textContent),url:e.querySelector("a[href*='/mod/'][href*='view.php']")?.href}));
}
async function nameSection(unit){
 const url=`${origin}/course/editsection.php?id=${unit.sid}`,d=await get(url),f=[...d.forms].find(f=>f.querySelector('[name="_qf__editsection_form"]'));assert.ok(f);assert.equal(f.querySelector('[name=course]').value,'16845');
 const current=f.querySelector('[name=name]').value.trim();
 if(current===unit.name)return;
 assert.equal(unit.key,'torah-mitzvot');assert.equal(current,'');assert.equal((await section(unit)).length,0,'Only an empty default section may be named');
 save(path.join(base,'section-2-before-edit.html'),d.documentElement.outerHTML);
 const data=serialize(f);data.set('name',unit.name);
 const r=await c.post(f.action,{form:Object.fromEntries(data)});assert.ok(r.ok());
 const after=await get(url);assert.equal(after.querySelector('[name=name]').value,unit.name);
 save(path.join(base,'section-2-renamed.json'),{sid:unit.sid,name:unit.name,at:new Date().toISOString()});
}
async function verifyIntro(ledger,parsed,n,live){
 const d=await get(`${origin}/course/modedit.php?update=${ledger.cmid}&return=1`),f=[...d.forms].find(f=>f.querySelector('[name="introeditor[text]"]'));assert.ok(f);
 const current=f.querySelector('[name="introeditor[text]"]').value;
 if(clean(dom(current).body.textContent).includes(parsed.meta.lessonName))return;
 const expected=await service.renderWorksheetExaminerInstructions({...parsed.meta,numbering:String(n),workTitle:parsed.meta.lessonName},'toshba');assert.ok(expected);
 save(path.join(live,`lesson-${n}.intro-before.html`),current);
 const data=serialize(f);data.set('introeditor[text]',expected);
 const r=await c.post(f.action,{form:Object.fromEntries(data)});assert.ok(r.ok());
 const a=await get(`${origin}/course/modedit.php?update=${ledger.cmid}&return=1`);assert.ok(clean(dom(a.querySelector('[name="introeditor[text]"]').value).body.textContent).includes(parsed.meta.lessonName));
}
try {
 for(const unit of units.filter(u=>!unitFilter||u.key===unitFilter)) {
  const root=path.join(base,unit.key),live=path.join(root,'live');fs.mkdirSync(live,{recursive:true});
  const read=name=>JSON.parse(fs.readFileSync(path.join(root,'prepared',name)));
  const report=read('preparation-report.json');assert.equal(report.length,unit.key==='tefila'?4:5);
  const existing=await section(unit);if(!fs.existsSync(path.join(live,'initial-section.json')))save(path.join(live,'initial-section.json'),existing);
  console.log(JSON.stringify({unit:unit.name,section:unit.section,prepared:report.length,existing:existing.length,apply}));
  for(const l of report) {
   const r=read(`lesson-${l.lessonNumber}.render.json`),d=new JSDOM(r.moduleXml,{contentType:'text/xml'}).window.document;
   assert.equal(d.querySelectorAll('parsererror').length,0);assert.equal([...d.querySelectorAll('question')].filter(q=>q.getAttribute('type')!=='category').length,l.renderedQuestions);
   for(const q of d.querySelectorAll('question:not([type=category])')) {
    assert.ok(clean(dom(q.querySelector('questiontext > text').textContent).body.textContent).length>2);
    if(q.getAttribute('type')==='multichoice')assert.ok([...q.querySelectorAll('answer')].some(a=>Number(a.getAttribute('fraction'))>0));
   }
  }
  if(!apply)continue;
  await nameSection(unit);
  for(const l of report.filter(l=>!only||l.lessonNumber===only)) {
   const n=l.lessonNumber,ledgerFile=path.join(live,`lesson-${n}.ledger.json`);
   if(fs.existsSync(ledgerFile)){const ledger=JSON.parse(fs.readFileSync(ledgerFile));assert.equal(ledger.status,'verified','Inspect incomplete import before resuming');await verifyIntro(ledger,read(`lesson-${n}.parsed.json`),n,live);console.log(JSON.stringify({unit:unit.name,n,skipVerified:true,url:ledger.url}));continue;}
   const before=await section(unit);assert.ok(!before.some(e=>e.name===l.name),'Lesson already exists without a ledger');
   const target=`${origin}/course/modedit.php?add=moeworksheets&type&course=16845&section=${unit.section}&return=0&beforemod=0`;
   const parsed=read(`lesson-${n}.parsed.json`),r=read(`lesson-${n}.render.json`),contentPages=read(`lesson-${n}.content.json`);
   const ledger={status:'started',started:new Date().toISOString(),name:l.name,target,before:before.map(e=>e.cmid)};save(ledgerFile,ledger);
   const sync=await service.syncWorksheet({worksheetUrl:target,worksheetName:l.name,templateWorksheetUrl:template,templateProfile:'toshba',authStorageState:await c.storageState(),moduleXml:r.moduleXml,contentPages,clearWorksheetQuestionBankCategory:true,normalizePageNumbers:false,respectPageNumbers:true,prepareExternalActivities:true,worksheetExaminerInstructions:{cluster:parsed.meta.cluster,description:parsed.meta.description,lessonType:parsed.meta.lessonType,mishnaReference:parsed.meta.mishnaReference,numbering:String(n),pair:parsed.meta.pair,unitName:parsed.meta.unitName,workTitle:parsed.meta.lessonName}});
   save(path.join(live,`lesson-${n}.sync.json`),sync);Object.assign(ledger,{status:'created',cmid:sync.cmid,url:sync.worksheetCreatedUrl});save(ledgerFile,ledger);
   assert.ok(sync.worksheetCreatedFromTemplate);assert.equal(sync.finalQuestionCount,l.renderedQuestions);assert.equal(sync.finalContentCount,contentPages.length);assert.equal(sync.missingQuestionCount,0);
   assert.equal(sync.createdExternalActivities.length,(r.moduleXml.match(/data-word-external-activity=/gu)??[]).length);
   const questions=await service.listQuestions({worksheetUrl:ledger.url}),contents=await service.listContentPages({worksheetUrl:ledger.url});
   save(path.join(live,`lesson-${n}.questions.json`),questions);save(path.join(live,`lesson-${n}.content.json`),contents);
   assert.equal(questions.questionCount,l.renderedQuestions);assert.equal(contents.contentCount,contentPages.length);
   const after=await section(unit);assert.ok(after.some(e=>String(e.cmid)===String(sync.cmid)));assert.ok(before.every(e=>after.some(a=>e.cmid===a.cmid)));
   Object.assign(ledger,{status:'verified',finished:new Date().toISOString(),questions:questions.questionCount,contentPages:contents.contentCount,externalActivities:sync.createdExternalActivities});save(ledgerFile,ledger);save(path.join(live,'final-section.json'),after);
   console.log(JSON.stringify({unit:unit.name,n,url:ledger.url,questions:ledger.questions,content:ledger.contentPages,activities:ledger.externalActivities.length,status:'verified'}));
  }
 }
}finally{await c.dispose();}
