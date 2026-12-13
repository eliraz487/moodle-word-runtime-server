import 'reflect-metadata';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {contextForMoodle} from './audit-berakhot-review.mjs';
import {MoodleQuestionSyncService} from '../../src/render/moodle-question-sync.service.ts';
const {TemplateSettingsService}=await import('../../src/render/template-settings.service.ts');
const base='output/qa/live/halacha-transfer-2026-10-19/unit-1',file=base+'/live/lesson-1.ledger.json';
const ledger=JSON.parse(fs.readFileSync(file));assert.equal(ledger.status,'started');assert.deepEqual(ledger.before,[]);
const service=new MoodleQuestionSyncService(new TemplateSettingsService());
const origin=process.env.MOODLE_ORIGIN;assert.equal(origin,'https://artzi.lms.education.gov.il');
const c=await contextForMoodle();
try{
 const response=await c.get(origin+'/course/view.php?id=16856&sectionid=219243');
 const d=new JSDOM(await response.text(),{url:response.url()}).window.document;
 const section=d.querySelector('div[data-sectionid="219243"]')?.closest('li.section');assert.ok(section);
 const modules=[...section.querySelectorAll('[id^="module-"]')].map(e=>({cmid:e.id.replace('module-',''),name:(e.querySelector('.activity-item')?.getAttribute('data-activityname')??e.querySelector('.activityname,.instancename')?.textContent??'').replace(/\s+/gu,' ').trim(),viewUrl:e.querySelector("a[href*='/mod/'][href*='view.php']")?.href}));
 const worksheet=modules.find(m=>m.cmid==='1854174');assert.equal(worksheet?.name,ledger.name);
 const url=worksheet.viewUrl;assert.ok(url.includes('/mod/moeworksheets/'));
 const q=await service.listQuestions({worksheetUrl:url}),content=await service.listContentPages({worksheetUrl:url});
 assert.equal(q.questionCount,24);assert.equal(content.contentCount,10);
 const activities=modules.filter(m=>m.cmid!==worksheet.cmid);assert.equal(activities.length,2);assert.ok(activities.some(a=>a.viewUrl.includes('/choice/')));assert.ok(activities.some(a=>a.viewUrl.includes('/wordcloud/')));
 const order=await service.orderWorksheetSectionActivities({worksheetUrl:url,authStorageState:await c.storageState()});
 fs.writeFileSync(base+'/live/lesson-1.questions.json',JSON.stringify(q,null,2));fs.writeFileSync(base+'/live/lesson-1.content.json',JSON.stringify(content,null,2));
 Object.assign(ledger,{status:'verified',cmid:worksheet.cmid,url,questions:24,contentPages:10,externalActivities:activities,finished:new Date().toISOString(),recoveredAfterOrderingFailure:true,order});
 fs.writeFileSync(file,JSON.stringify(ledger,null,2));console.log(JSON.stringify({cmid:ledger.cmid,url,status:ledger.status,order}));
}finally{await c.dispose();}
