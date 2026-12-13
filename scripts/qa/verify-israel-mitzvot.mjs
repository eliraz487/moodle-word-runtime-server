import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {JSDOM,VirtualConsole} from 'jsdom';
import {chromium} from 'playwright';
import {root,load,save} from './israel-mitzvot-transfer.mjs';
import {contextForMoodle,readForm,fields,editQuestionUrl} from './audit-berakhot-review.mjs';
import {MoodleQuestionSyncService} from '../../src/render/moodle-question-sync.service.ts';

const origin='https://artzi.lms.education.gov.il';
const parse=(html,url=origin)=>new JSDOM(html,{url,virtualConsole:new VirtualConsole()}).window.document;
const key=s=>s.normalize('NFKD').replace(/[\u0591-\u05c7]/gu,'').replace(/[^\p{L}\p{N}]/gu,'');
const plain=html=>{const d=parse(html);d.querySelectorAll('[data-word-external-activity-prompt],style,script').forEach(e=>e.remove());return d.body.textContent;};
const c=await contextForMoodle(),browser=await chromium.launch({channel:'chrome',headless:true});
const b=await browser.newContext({storageState:await c.storageState(),viewport:{width:1440,height:1000}}),tab=await b.newPage();
async function get(url){const r=await c.get(url,{timeout:120000});assert.ok(r.ok());assert.equal(new URL(r.url()).origin,origin);return {r,d:parse(await r.text(),r.url())};}
try{
 const reports=[];
 for(const report of load('prepared/preparation-report.json')){
  const n=report.lessonNumber,ledger=load(`live/lesson-${n}.ledger.json`);assert.equal(ledger.status,'verified');const cmid=ledger.cmid;
  const render=load(`prepared/lesson-${n}.render.json`),x=new JSDOM(render.moduleXml,{contentType:'text/xml'}).window.document,qs=[...x.querySelectorAll('question:not([type=category])')];
  const refreshed=await new MoodleQuestionSyncService({}).listQuestions({worksheetUrl:ledger.url,authStorageState:await c.storageState()});save(`live/lesson-${n}.questions.json`,refreshed);
  const live=refreshed.questions,forms=[];
  const cached=fs.existsSync(path.join(root,`live/lesson-${n}.question-forms.json`))?load(`live/lesson-${n}.question-forms.json`):[];
  assert.equal(live.length,qs.length);
  const edit=await get(`${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`);
  const categoryLink=[...edit.d.querySelectorAll('a[href]')].map(a=>a.href).find(h=>h.includes('question/bank')&&h.includes('cat='));
  const marks=[...edit.d.querySelectorAll('li.slot')].map(e=>({slot:e.id,type:e.className,mark:Number(new URL(e.querySelector('a.preview').href).searchParams.get('maxmark'))}));
  for(const slot of marks)assert.ok(Math.abs(slot.mark-(/qtype_description/u.test(slot.type)?0:100/report.graded))<0.00001,'Every graded worksheet slot must have equal weight');save(`live/lesson-${n}.slot-marks.json`,marks);
  for(const q of live){
   const expected=qs.find(e=>e.querySelector('name>text').textContent===q.questionName);assert.ok(expected);
   const type=expected.getAttribute('type');assert.equal(q.questionType,`qtype_${type==='matching'?'match':type}`);
   const ff=cached.find(v=>String(v.questionId)===String(q.questionId))?.fields??fields(await readForm(c,editQuestionUrl(cmid,q.questionId))),value=name=>ff.find(f=>f.name===name)?.value;
   assert.equal(key(plain(value('questiontext[text]'))),key(plain(expected.querySelector('questiontext>text').textContent)),`Question text ${q.questionName}`);
   if(type!=='description'&&value('defaultmark')!==undefined)assert.ok(Math.abs(Number(value('defaultmark'))-100/report.graded)<0.00001,`Grade ${q.questionName}`);
   if(type==='essayautograde'){
    assert.equal(value('enableautograde'),'0');assert.equal(value('responsefieldlines'),expected.querySelector('responsefieldlines').textContent);
    if(expected.querySelector('responsetemplate>text').textContent.includes('<table'))assert.equal(key(plain(value('responsetemplate[text]'))),key(plain(expected.querySelector('responsetemplate>text').textContent)));
   }
   if(type==='matching')assert.deepEqual(ff.filter(f=>/^subanswers\[\d+\]$/u.test(f.name)&&f.value.trim()).map(f=>key(f.value)),[...expected.querySelectorAll('subquestion>answer>text')].map(t=>key(t.textContent)));
   if(type==='multichoice'){
    const correct=ff.filter(f=>/^fraction\[\d+\]$/u.test(f.name)&&Number(f.value)>0).map(f=>Number(f.name.match(/\d+/u)[0]));
    assert.deepEqual(correct,[...expected.querySelectorAll('answer')].flatMap((a,i)=>Number(a.getAttribute('fraction'))>0?[i]:[]));
   }
   forms.push({...q,fields:ff});console.log(JSON.stringify({n,question:q.order,type,status:'checked'}));
  }
  save(`live/lesson-${n}.question-forms.json`,forms);
  const contents=load(`live/lesson-${n}.content.json`).contentPages,expectedContents=load(`prepared/lesson-${n}.content.json`),associations=[];
  for(const content of contents){const expected=expectedContents.find(v=>v.contentName===content.contentName);assert.ok(expected);assert.equal(key(plain(content.contentHtml)),key(plain(expected.contentHtml)));}
  for(const p of render.previewPages){
   const {d}=await get(`${origin}/mod/moeworksheets/connect.php?cmid=${cmid}&page=${p.pageNumber}`),select=d.querySelector('select[name=contents]');assert.ok(select);
   const expected=expectedContents.find(v=>v.pageNumber===p.pageNumber),actual=expected?contents.find(v=>v.contentName===expected.contentName):null;
   assert.equal(Number(select.value),actual?.contentId??0,`Association page ${p.pageNumber}`);associations.push({page:p.pageNumber,contentId:Number(select.value)});
  }
  const {d}=await get(ledger.url);let form=[...d.forms].find(f=>new URL(f.action).pathname==='/mod/moeworksheets/startattempt.php');assert.ok(form);
  const previewPost=async f=>{
   assert.equal(new URL(f.action).origin,origin);assert.equal(new URL(f.action).pathname,'/mod/moeworksheets/startattempt.php');
   const values=Object.fromEntries([...f.querySelectorAll('input[name]')].map(e=>[e.name,e.value]));assert.equal(values.cmid,String(cmid));assert.match(f.textContent,/מקדימה|מוקדמת/u,'Only a teacher preview is allowed');
   const r=await c.post(f.action,{form:values,timeout:120000});assert.ok(r.ok());return r;
  };
  let response=await previewPost(form),doc=parse(await response.text(),response.url());
  form=[...doc.forms].find(f=>f.querySelector('input[name=forcenew][value="1"]'));if(form)response=await previewPost(form);
  const attempt=new URL(response.url());assert.equal(attempt.pathname,'/mod/moeworksheets/attempt.php');
  const pages=[];
  for(const p of render.previewPages){
   const url=new URL(attempt);url.searchParams.set('page',String(p.pageNumber-1));await tab.setViewportSize({width:1440,height:1000});await tab.goto(url.href,{waitUntil:'domcontentloaded',timeout:90000});
   await tab.locator('#moeworksheets_question,[data-rel=fatalerror]').first().waitFor({state:'attached',timeout:20000});assert.equal(await tab.locator('[data-rel=fatalerror]').count(),0);
   await tab.evaluate(()=>document.fonts.ready);
   const measure=()=>tab.evaluate(async()=>{
    const area=document.querySelector('#questions')??document.querySelector('#region-main');const images=[...area.querySelectorAll('img')];await Promise.all(images.map(i=>i.decode().catch(()=>{})));
    return {text:area.innerText,questions:area.querySelectorAll('.que').length,brokenImages:images.filter(i=>!i.naturalWidth).map(i=>({alt:i.alt,src:i.src.slice(0,140)})),scrollWidth:document.documentElement.scrollWidth,viewport:innerWidth};
   });
   const desktop=await measure(),expected=qs.filter(q=>q.querySelector('name>text').textContent.startsWith(`עמוד ${p.pageNumber} |`));assert.equal(desktop.questions,expected.length);
   const content=expectedContents.find(v=>v.pageNumber===p.pageNumber);if(content&&!expected.some(q=>q.getAttribute('type')==='moemarker'))assert.ok(key(desktop.text).includes(key(plain(content.contentHtml))),`Visible source page ${p.pageNumber}`);
   assert.equal(desktop.brokenImages.length,0);assert.ok(desktop.scrollWidth<=desktop.viewport+2);
   const summaryPlans=load(`live/lesson-${n}.summary-plan.json`);
   if(summaryPlans.some(s=>s.page===p.pageNumber)){
    const placement=await tab.evaluate(()=>{const questions=[...document.querySelectorAll('.que')],last=questions.at(-1);return{lastQuestionHasSummary:!!last?.querySelector('.word-toshba-page-summary,.word-toshba-summary'),totalSummaries:document.querySelectorAll('.word-toshba-page-summary,.word-toshba-summary').length,questionSummaries:document.querySelectorAll('.que .word-toshba-page-summary,.que .word-toshba-summary').length};});
    assert.ok(placement.lastQuestionHasSummary);assert.equal(placement.totalSummaries,placement.questionSummaries);
    await tab.locator('.que').last().scrollIntoViewIfNeeded();await tab.screenshot({path:path.join(root,`live/lesson-${n}-page-${p.pageNumber}-summary-left.png`),fullPage:true});
    await tab.locator('.que').first().scrollIntoViewIfNeeded();
   }
   await tab.screenshot({path:path.join(root,`live/lesson-${n}-page-${p.pageNumber}-desktop.png`),fullPage:true});
   fs.writeFileSync(path.join(root,`live/lesson-${n}-page-${p.pageNumber}.html`),await tab.content());
   await tab.setViewportSize({width:390,height:844});const mobile=await measure();assert.ok(mobile.scrollWidth<=mobile.viewport+2,`Mobile overflow ${n}/${p.pageNumber}`);assert.equal(mobile.brokenImages.length,0);
   await tab.screenshot({path:path.join(root,`live/lesson-${n}-page-${p.pageNumber}-mobile.png`),fullPage:true});
   const {text:dt,...desktopMetrics}=desktop,{text:mt,...mobileMetrics}=mobile;pages.push({page:p.pageNumber,desktop:desktopMetrics,mobile:mobileMetrics});console.log(JSON.stringify({n,page:p.pageNumber,status:'preview-checked'}));
  }
  const result={lesson:n,cmid,url:ledger.url,questions:forms.length,contentPages:contents.length,associations,pages,previewUrl:attempt.href,categoryLink};reports.push(result);save(`live/lesson-${n}.native-verified.json`,result);save('live/native-verification.json',reports);
 }
}finally{await browser.close();await c.dispose();}
