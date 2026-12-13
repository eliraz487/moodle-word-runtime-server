import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { JSDOM, VirtualConsole } from 'jsdom';
import { contextForMoodle } from './audit-berakhot-review.mjs';

const origin=process.env.MOODLE_ORIGIN;assert.ok(origin);
const base='output/qa/live/tefila-torah-transfer-2026-10-14';
const read=file=>JSON.parse(fs.readFileSync(file));
const clean=s=>(s??'').replace(/\s+/gu,' ').trim();
const c=await contextForMoodle(),report={courseId:16845,units:[],missingSourceLesson:'תורה ומצוות 6',sourceMediaGaps:[],responsive:read(path.join(base,'responsive-verification.json')),berakhot:read(path.join(base,'berakhot-preservation.json'))};
async function doc(url){const r=await c.get(url,{timeout:120000});assert.ok(r.ok()&&new URL(r.url()).origin===origin);return new JSDOM(await r.text(),{url:r.url(),virtualConsole:new VirtualConsole()}).window.document;}
try{
 for(const unit of [{key:'tefila',name:'תפילה',sid:218524,count:4},{key:'torah-mitzvot',name:'תורה ומצוות',sid:215555,count:5}]){
  const root=path.join(base,unit.key),prepared=read(path.join(root,'prepared/preparation-report.json')),live=path.join(root,'live');assert.equal(prepared.length,unit.count);
  const course=await doc(`${origin}/course/view.php?id=16845&sectionid=${unit.sid}`),section=course.querySelector(`[data-sectionid="${unit.sid}"]`)?.closest('li.section');assert.ok(section);
  const actual=[...section.querySelectorAll('[id^="module-"]')].map(e=>e.id.replace('module-','')),result={name:unit.name,sectionId:unit.sid,url:`${origin}/course/view.php?id=16845&sectionid=${unit.sid}`,lessons:[],activities:read(path.join(live,'activities-verified.json')).length};
  for(const l of prepared){
   const n=l.lessonNumber,ledger=read(path.join(live,`lesson-${n}.ledger.json`)),native=read(path.join(live,`lesson-${n}.native-verified.json`));assert.equal(ledger.status,'verified');assert.ok(actual.includes(String(ledger.cmid)));assert.equal(native.formsChecked,l.renderedQuestions);assert.equal(native.pages.length,l.previewPages);assert.ok(native.pages.every(p=>p.brokenImages.length===0&&p.scrollWidth<=p.viewport+2));
   const settings=await doc(`${origin}/course/modedit.php?update=${ledger.cmid}&return=1`);assert.equal(settings.querySelector('[name=course]').value,'16845');assert.equal(settings.querySelector('[name=name]').value,l.name);
   const edit=await doc(`${origin}/mod/moeworksheets/edit.php?cmid=${ledger.cmid}`),slots=[...edit.querySelectorAll('li.slot')];assert.equal(slots.length,l.renderedQuestions);
   const xml=new JSDOM(read(path.join(root,`prepared/lesson-${n}.render.json`)).moduleXml,{contentType:'text/xml'}).window.document;
   const expectedGrades=new Map([...xml.querySelectorAll('question:not([type="category"])')].map(q=>[q.querySelector('name > text').textContent,Number(q.querySelector('defaultgrade')?.textContent??0)]));
   const marks=slots.map(e=>{const mark=Number(new URL(e.querySelector('a.preview').href).searchParams.get('maxmark')),name=e.querySelector('.questionname').textContent.trim();assert.ok(Math.abs(mark-expectedGrades.get(name))<0.0001,`${name}: Moodle score differs from template`);return mark;});
   assert.ok(Math.abs(marks.reduce((n,m)=>n+m,0)-100)<0.001,'Lesson grade budget differs from 100');
   result.lessons.push({number:n,name:l.name,url:ledger.url,cmid:ledger.cmid,questions:slots.length,contentPages:ledger.contentPages,previewPages:native.pages.length,gradedQuestions:marks.filter(m=>m>0).length,totalPoints:marks.reduce((n,m)=>n+m,0),nativePreviewVerified:true});
   report.sourceMediaGaps.push(...l.notes.filter(n=>n.sourceGap).map(note=>({unit:unit.name,lesson:n,...note})));
  }
  assert.ok(result.lessons.every((l,i)=>i===0||actual.indexOf(String(result.lessons[i-1].cmid))<actual.indexOf(String(l.cmid))),'Lessons out of order');
  report.units.push(result);
 }
 assert.equal(report.berakhot.missing.length,0);assert.equal(report.berakhot.added.length,0);assert.ok(report.responsive.every(p=>p.scrollWidth<=p.width+2&&p.brokenImages.length===0));
 report.totals={lessons:report.units.reduce((n,u)=>n+u.lessons.length,0),questions:report.units.flatMap(u=>u.lessons).reduce((n,l)=>n+l.questions,0),contentPages:report.units.flatMap(u=>u.lessons).reduce((n,l)=>n+l.contentPages,0),previewPages:report.units.flatMap(u=>u.lessons).reduce((n,l)=>n+l.previewPages,0),activities:report.units.reduce((n,u)=>n+u.activities,0)};
 report.verifiedAt=new Date().toISOString();fs.writeFileSync(path.join(base,'final-verification.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({totals:report.totals,units:report.units.map(u=>({name:u.name,url:u.url,lessons:u.lessons.length})),sourceGaps:report.sourceMediaGaps,berakhotPreserved:true},null,2));
}finally{await c.dispose();}
