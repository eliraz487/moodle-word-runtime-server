import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { JSDOM, VirtualConsole } from 'jsdom';
import { contextForMoodle } from './audit-berakhot-review.mjs';
import { MoodleQuestionSyncService } from '../../src/render/moodle-question-sync.service.ts';
import { planLessonFirstSectionOrder } from '../../src/render/moodle-section-order.ts';

const origin=process.env.MOODLE_ORIGIN;assert.ok(origin);
const base='output/qa/live/tefila-torah-transfer-2026-10-14';
const output=path.join(base,'lesson-first-order',new Date().toISOString().replace(/[:.]/gu,'-'));fs.mkdirSync(output,{recursive:true});
const apply=process.argv.includes('--apply'),c=await contextForMoodle(),service=new MoodleQuestionSyncService({});
async function snapshot(unit){
 const response=await c.get(`${origin}/course/view.php?id=16845&sectionid=${unit.sid}`);assert.ok(response.ok()&&new URL(response.url()).origin===origin);
 let d=new JSDOM(await response.text(),{url:response.url(),virtualConsole:new VirtualConsole()}).window.document;
 const cancel=[...d.querySelectorAll('a[href]')].map(a=>new URL(a.getAttribute('href'),response.url())).find(u=>u.searchParams.has('cancelcopy'));
 if(cancel){
  assert.equal(cancel.origin,origin);assert.equal(cancel.pathname,'/course/mod.php');
  const cancelled=await c.get(cancel.href);assert.ok(cancelled.ok());
  const clean=await c.get(response.url());assert.ok(clean.ok());
  d=new JSDOM(await clean.text(),{url:clean.url(),virtualConsole:new VirtualConsole()}).window.document;
 }
 const s=d.querySelector(`[data-id="${unit.sid}"]`)?.closest('li.section')??d.querySelector(`[data-sectionid="${unit.sid}"]`)?.closest('li.section');assert.ok(s);
 return [...s.querySelectorAll('[id^="module-"]')].map(e=>{const a=e.querySelector('a[href*="/mod/"][href*="view.php"]');return {cmid:e.id.replace('module-',''),kind:a?new URL(a.href).pathname.split('/')[2]:'',name:e.querySelector('.activity-item')?.getAttribute('data-activityname')??e.querySelector('.activityname,.instancename')?.textContent.replace(/\s+/gu,' ').trim(),url:a?.href};});
}
try{for(const unit of [{key:'tefila',sid:218524},{key:'torah-mitzvot',sid:215555}]){
 const report=JSON.parse(fs.readFileSync(path.join(base,unit.key,'prepared/preparation-report.json'))),ledger=JSON.parse(fs.readFileSync(path.join(base,unit.key,'live/lesson-1.ledger.json')));
 const before=await snapshot(unit),plan=planLessonFirstSectionOrder(before);
 const lessons=report.map(l=>String(JSON.parse(fs.readFileSync(path.join(base,unit.key,`live/lesson-${l.lessonNumber}.ledger.json`))).cmid));
 assert.ok(lessons.every(id=>before.some(item=>item.cmid===id)),'Every lesson must be present before ordering.');
 assert.equal(before.length,unit.key==='tefila'?13:26,'Unexpected section module count.');
 fs.writeFileSync(path.join(output,`${unit.key}-${apply?'before':'plan'}.json`),JSON.stringify({before,plan},null,2));
 console.log(JSON.stringify({unit:unit.key,moves:plan.moves.length,apply}));
 if(!apply)continue;
 const result=await service.orderWorksheetSectionActivities({worksheetUrl:ledger.url,authStorageState:await c.storageState()});
 const after=await snapshot(unit);assert.deepEqual(after.map(a=>a.cmid),plan.orderedIds);
 for(const old of before)assert.deepEqual(after.find(a=>a.cmid===old.cmid),old);
 assert.deepEqual(after.slice(0,lessons.length).map(a=>a.cmid),lessons);
 fs.writeFileSync(path.join(output,`${unit.key}-verified.json`),JSON.stringify({before,after,result,unchangedNamesAndLinks:true},null,2));
 console.log(JSON.stringify({unit:unit.key,lessonsFirst:lessons.length,activitiesAtEnd:after.length-lessons.length,moved:result.movedCount}));
}}finally{await c.dispose();}
