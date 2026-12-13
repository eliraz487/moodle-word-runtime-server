import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { JSDOM, VirtualConsole } from 'jsdom';
import { chromium } from 'playwright';
import { contextForMoodle } from './audit-berakhot-review.mjs';

const base='output/qa/live/tefila-torah-transfer-2026-10-14';
const output=process.env.CONTENT_INTEGRITY_OUTPUT??`output/qa/live/content-integrity-2026-10-14/${new Date().toISOString().replace(/[:.]/gu,'-')}`;
fs.mkdirSync(output,{recursive:true});
const origin=process.env.MOODLE_ORIGIN;assert.ok(origin);
const read=file=>JSON.parse(fs.readFileSync(file));
const parse=(s,u=origin)=>new JSDOM(s,{url:u,virtualConsole:new VirtualConsole()}).window.document;
const plain=s=>parse(s??'').body.textContent.replace(/\s+/gu,' ').trim();
const key=s=>s.normalize('NFD').replace(/[\u0591-\u05c7]/gu,'').replace(/[^\p{L}\p{N}]/gu,'');
const all=[];
const repairPlan=process.env.CONTENT_REPAIR_PLAN?read(process.env.CONTENT_REPAIR_PLAN):[];
const cachedAudit=process.env.CONTENT_AUDIT_CACHE?read(process.env.CONTENT_AUDIT_CACHE):[];
const previousRepairPlan=process.env.CONTENT_PREVIOUS_REPAIR_PLAN?read(process.env.CONTENT_PREVIOUS_REPAIR_PLAN):[];
const live=process.argv.includes('--live');
const c=live?await contextForMoodle():null;
const browser=live?await chromium.launch({channel:'chrome',headless:true}):null;
async function doc(url){const r=await c.get(url,{timeout:120000});assert.ok(r.ok()&&new URL(r.url()).origin===origin);return {doc:parse(await r.text(),r.url()),url:r.url()};}
try{
 for(const unit of ['tefila','torah-mitzvot']){
  const root=path.join(base,unit);
  for(const report of read(path.join(root,'prepared/preparation-report.json'))){
   const n=report.lessonNumber;
   if(process.env.ONLY_UNIT&&process.env.ONLY_UNIT!==unit)continue;
   if(process.env.ONLY_LESSON&&Number(process.env.ONLY_LESSON)!==n)continue;
   const parsed=read(path.join(root,`prepared/lesson-${n}.parsed.json`));
   const render=read(path.join(root,`prepared/lesson-${n}.render.json`));
   const xml=new JSDOM(render.moduleXml,{contentType:'text/xml'}).window.document;
   const learnerQuestions=[...xml.querySelectorAll('question:not([type="category"])')].map(q=>({name:q.querySelector('name > text').textContent,type:q.getAttribute('type'),html:q.querySelector('questiontext > text').textContent}));
   const ledger=read(path.join(root,`live/lesson-${n}.ledger.json`));
   const result={unit,lesson:n,cmid:ledger.cmid,localPages:[],nativePages:[],contentForms:[]};
   for(const p of parsed.pages){
    const sources=p.contentBlocks.filter(b=>['mishnaSource','earlyCommentary','lateCommentary','scripture','mishnaCommentary'].includes(b.presentation)&&key(b.text??'').length>35);
    const available=key(render.previewPages.map(p=>plain(p.html)).join(' '));
    result.localPages.push({sourcePage:p.pageNumber,title:p.pageTitle,missingBlocks:sources.filter(b=>!available.includes(key(b.text))).map(b=>({presentation:b.presentation,text:b.text})),referenceQuestions:p.questions.filter(q=>/משנה|קראו|עיינו|סרטון|איור|תמונה|האזינו|הקליטו/u.test(q.questionText)).map(q=>({type:q.questionType,text:q.questionText}))});
   }
   if(live){
    const known=read(path.join(root,`live/lesson-${n}.content.json`));
    const expectedChanges=repairPlan.find(p=>p.unit===unit&&p.lesson===n)?.changes??[];
    for(const change of expectedChanges)if(!known.contentPages.some(p=>p.contentId===change.contentId))known.contentPages.push({contentId:change.contentId,contentHtml:change.after,editUrl:`${origin}/mod/moeworksheets/editcontent.php?cmid=${ledger.cmid}&id=${change.contentId}`});
    for(const content of known.contentPages){
     const current=await doc(content.editUrl),form=current.doc.querySelector('textarea[name="html_editor[text]"]')?.form;assert.ok(form);
     const html=form.querySelector('textarea[name="html_editor[text]"]').value;
     result.contentForms.push({contentId:content.contentId,name:form.querySelector('[name=additionalcontentname]').value,html,originalHtml:content.contentHtml,sameAsImported:key(plain(html))===key(plain(content.contentHtml))});
    }
    let start=await doc(ledger.url);
    for(let attempt=0;attempt<2;attempt++){
     const form=[...start.doc.forms].find(f=>new URL(f.action).pathname==='/mod/moeworksheets/startattempt.php');
     if(!form)break;
     const data=Object.fromEntries([...form.querySelectorAll('input[name]')].map(e=>[e.name,e.value]));assert.equal(data.cmid,String(ledger.cmid));
     const r=await c.post(form.action,{form:data});start={doc:parse(await r.text(),r.url()),url:r.url()};
    }
    assert.equal(new URL(start.url).pathname,'/mod/moeworksheets/attempt.php');
    const bc=await browser.newContext({storageState:await c.storageState(),viewport:{width:1440,height:1000}}),tab=await bc.newPage();
    try{for(const preview of render.previewPages){
     const previousLesson=cachedAudit.find(l=>l.unit===unit&&l.lesson===n);
     const cachedPage=previousLesson?.nativePages.find(p=>p.page===preview.pageNumber);
     const nextChange=expectedChanges.find(p=>p.page===preview.pageNumber);
     const previousChange=previousRepairPlan.find(l=>l.unit===unit&&l.lesson===n)?.changes.find(p=>p.page===preview.pageNumber);
     const currentContent=result.contentForms.find(p=>p.name===`עמוד ${preview.pageNumber}`);
     const cachedContent=previousLesson?.contentForms.find(p=>p.name===`עמוד ${preview.pageNumber}`);
     if(cachedPage&&nextChange?.after===previousChange?.after&&currentContent?.html===cachedContent?.html){
      result.nativePages.push({...cachedPage,reusedPreviousVisualCheck:true});continue;
     }
     const url=new URL(start.url);url.searchParams.set('page',String(preview.pageNumber-1));
     await tab.goto(url.href,{waitUntil:'domcontentloaded',timeout:60000});await tab.locator('#moeworksheets_question').waitFor({state:'attached'});
     await tab.evaluate(()=>document.fonts.ready);
     const metrics=await tab.evaluate(async()=>{
      const content=document.querySelector('#additional_content'),questions=[...document.querySelectorAll('.que')];
      const region=document.querySelector('#region-main');await Promise.all([...region.querySelectorAll('img')].map(i=>i.decode().catch(()=>{})));
      return {contentText:content?.innerText??'',contentHtml:content?.innerHTML??'',contentHeight:content?.clientHeight??0,contentScrollHeight:content?.scrollHeight??0,questions:questions.map(q=>({id:q.id,text:q.querySelector('.qtext')?.innerText??'',type:q.className})),images:[...region.querySelectorAll('img')].map(i=>({src:i.src.startsWith('data:')?'data-image':i.src,alt:i.alt,loaded:i.naturalWidth>0})),iframes:[...region.querySelectorAll('iframe')].map(f=>({src:f.src,width:f.clientWidth,height:f.clientHeight})),width:document.documentElement.scrollWidth,viewport:innerWidth};
     });
     const expected=learnerQuestions.filter(q=>q.name.startsWith(`עמוד ${preview.pageNumber} |`));
     assert.ok(metrics.questions.length>=expected.length);
     const promptText=key(metrics.questions.map(q=>q.text).join(' ')+' '+metrics.contentText);
     for(const question of expected.filter(q=>q.type!=='gapfill')){
      const d=parse(question.html);d.querySelectorAll('[data-word-external-activity-prompt],script,style,[hidden]').forEach(n=>n.remove());
      assert.ok(promptText.includes(key(d.body.textContent)),`Question prompt not visible: ${unit}/${n}/${question.name}`);
     }
     const updated=expectedChanges.find(change=>change.page===preview.pageNumber);
     if(updated)assert.ok(key(metrics.contentText).includes(key(plain(updated.after))),`Reading source not visible: ${unit}/${n}/${preview.pageNumber}`);
     result.nativePages.push({page:preview.pageNumber,url:url.href,...metrics});
     await tab.screenshot({path:path.join(output,`${unit}-${n}-page-${preview.pageNumber}.png`),fullPage:true});
    }}finally{await bc.close();}
   }
   all.push(result);fs.writeFileSync(path.join(output,'audit.json'),JSON.stringify(all,null,2));
   console.log(JSON.stringify({unit,lesson:n,missingBlocks:result.localPages.flatMap(p=>p.missingBlocks).length,pages:result.nativePages.length,changedContents:result.contentForms.filter(p=>!p.sameAsImported).map(p=>p.contentId)}));
  }
 }
}finally{if(browser)await browser.close();if(c)await c.dispose();}
