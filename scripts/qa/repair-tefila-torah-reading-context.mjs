import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';
import { buildModuleArtifactsFromParsedLesson } from '../../src/word-lesson/lessonModuleArtifacts.ts';
import { createToshbaTemplateSettings } from '../../src/word-lesson/template-settings/defaults.ts';
import { MoodleQuestionSyncService } from '../../src/render/moodle-question-sync.service.ts';
import { contextForMoodle, serialize } from './audit-berakhot-review.mjs';
import { transform } from './update-berakhot-design-october12.mjs';

const base='output/qa/live/tefila-torah-transfer-2026-10-14';
const output=process.env.CONTENT_REPAIR_OUTPUT??'output/qa/live/content-integrity-2026-10-14/repair';
const before=JSON.parse(fs.readFileSync('output/qa/live/content-integrity-2026-10-14/before/audit.json'));
const previousPlan=process.env.CONTENT_PREVIOUS_REPAIR_PLAN?JSON.parse(fs.readFileSync(process.env.CONTENT_PREVIOUS_REPAIR_PLAN)):[];
const origin=process.env.MOODLE_ORIGIN;assert.ok(origin);
fs.mkdirSync(output,{recursive:true});
const apply=process.argv.includes('--apply');
const read=file=>JSON.parse(fs.readFileSync(file));
const parse=(s,u=origin)=>new JSDOM(s,{url:u,virtualConsole:new VirtualConsole()}).window.document;
const key=s=>s.normalize('NFD').replace(/[\u0591-\u05c7]/gu,'').replace(/[^\p{L}\p{N}]/gu,'');
const plain=s=>parse(s??'').body.textContent.replace(/\s+/gu,' ').trim();
const questionSignature=xml=>[...new JSDOM(xml,{contentType:'text/xml'}).window.document.querySelectorAll('question:not([type="category"])')].map(q=>({name:q.querySelector('name > text').textContent,type:q.getAttribute('type'),text:q.querySelector('questiontext > text').textContent}));
const restyle=value=>/word-toshba-(?:segment-title|instructions|gather|practice-exam|page-summary|summary-pill|concept)|__WORD_EXTERNAL_ACTIVITY_URL_|\/mod\/(?:choice|wordcloud|stickynotes)\//u.test(value)?transform(value).html:value;
const results=[];
if(!process.env.ONLY_UNIT&&!process.env.ONLY_LESSON){
 const combined=[];
 for(const unit of ['tefila','torah-mitzvot'])for(const lesson of read(path.join(base,unit,'prepared/preparation-report.json'))){
  const childOutput=path.join(output,`${unit}-${lesson.lessonNumber}`);
  // Bound JSDOM/render memory to a single lesson in each process.
  const child=spawnSync(process.execPath,[...process.execArgv,fileURLToPath(import.meta.url),...process.argv.slice(2)],{stdio:'inherit',env:{...process.env,ONLY_UNIT:unit,ONLY_LESSON:String(lesson.lessonNumber),CONTENT_REPAIR_OUTPUT:childOutput}});
  assert.equal(child.status,0,`${unit}/${lesson.lessonNumber}: repair worker failed`);
  combined.push(...read(path.join(childOutput,'plan.json')));
  fs.writeFileSync(path.join(output,'plan.json'),JSON.stringify(combined,null,2));
 }
 process.exit(0);
}
const c=apply?await contextForMoodle():null;
async function doc(url){const r=await c.get(url,{timeout:120000});assert.ok(r.ok()&&new URL(r.url()).origin===origin);return {doc:parse(await r.text(),r.url()),url:r.url()};}
function slots(d){return [...d.querySelectorAll('li.slot')].map(e=>{const a=e.querySelector('a.preview'),u=a?new URL(a.href):null;return {id:e.id,name:e.querySelector('.questionname')?.textContent,previewId:u?.searchParams.get('id'),mark:u?.searchParams.get('maxmark')};});}
try{
 for(const unit of ['tefila','torah-mitzvot']){
  const root=path.join(base,unit);
  for(const report of read(path.join(root,'prepared/preparation-report.json'))){
   if(process.env.ONLY_UNIT&&process.env.ONLY_UNIT!==unit)continue;
   if(process.env.ONLY_LESSON&&Number(process.env.ONLY_LESSON)!==report.lessonNumber)continue;
   const n=report.lessonNumber,parsed=read(path.join(root,`prepared/lesson-${n}.parsed.json`));
   const old=read(path.join(root,`prepared/lesson-${n}.render.json`));
   const artifact=buildModuleArtifactsFromParsedLesson(parsed,{categoryPath:`$course$/Imported/${parsed.meta.unitName}/${n}`,designProfile:'toshba',templateSettings:createToshbaTemplateSettings(),includePageDescriptionQuestions:false,contentPlacementMode:'sourcePages',resolveRemoteUrls:false});
   const oldQs=questionSignature(old.moduleXml),newQs=questionSignature(artifact.moduleXml);
   assert.deepEqual(newQs.map(q=>({...q,text:plain(q.text)})),oldQs.map(q=>({...q,text:plain(q.text)})),'Question content, types and numbering must not change.');
   assert.equal(artifact.pageEmbeds.length,old.previewPages.length);
   const audit=before.find(a=>a.unit===unit&&a.lesson===n);assert.ok(audit);
   const changes=[];
   for(const page of artifact.splitPageEmbeds){
    const nextHtml=restyle(page.contentHtml),current=audit.contentForms.find(c=>c.name===`עמוד ${page.pageNumber}`);
    if(current&&key(plain(nextHtml))===key(plain(current.html)))continue;
    if(current){
     assert.ok(current.sameAsImported,'Do not overwrite manual content changes.');
     const oldDoc=parse(current.html),nextKey=key(plain(nextHtml));
     for(const text of [...oldDoc.querySelectorAll('p,h1,h2,h3,h4,li')].map(n=>key(n.textContent)).filter(Boolean)) assert.ok(nextKey.includes(text),'Existing content must be retained.');
     for(const media of oldDoc.querySelectorAll('img[src],iframe[src],a[href]')) {
      const attribute=media.tagName==='A'?'href':'src';
      assert.ok([...parse(nextHtml).querySelectorAll(`${media.tagName.toLowerCase()}[${attribute}]`)].some(n=>n.getAttribute(attribute)===media.getAttribute(attribute)),'Existing media and links must be retained.');
     }
    }
    const previousChange=previousPlan.find(l=>l.unit===unit&&l.lesson===n)?.changes.find(c=>c.page===page.pageNumber);
    changes.push({page:page.pageNumber,contentId:current?.contentId??previousChange?.contentId??null,name:`עמוד ${page.pageNumber}`,before:current?.html??'',after:nextHtml,expectedCurrent:previousChange?.after??current?.html??''});
   }
   const entry={unit,lesson:n,cmid:audit.cmid,changes,status:apply?'pending':'planned'};results.push(entry);
   fs.writeFileSync(path.join(output,'plan.json'),JSON.stringify(results,null,2));
   console.log(JSON.stringify({unit,lesson:n,changedPages:changes.map(c=>c.page),create:changes.filter(c=>!c.contentId).length,apply}));
   if(!apply||!changes.length)continue;
   const editUrl=`${origin}/mod/moeworksheets/edit.php?cmid=${audit.cmid}`;
   const originalSlots=slots((await doc(editUrl)).doc);
   fs.writeFileSync(path.join(output,`${unit}-${n}-slots-before.json`),JSON.stringify(originalSlots,null,2));
   for(const change of changes){
    if(!change.contentId){
     const service=new MoodleQuestionSyncService({});
     const result=await service.createContentPage({worksheetUrl:editUrl,contentName:change.name,contentHtml:change.after,contentType:'0',pageNumber:change.page});
     assert.equal(result.createdContentPages.length,1);change.contentId=result.createdContentPages[0].contentId;
    }else{
     const url=`${origin}/mod/moeworksheets/editcontent.php?cmid=${audit.cmid}&id=${change.contentId}`;
     const current=await doc(url),form=current.doc.querySelector('textarea[name="html_editor[text]"]')?.form;assert.ok(form);
     assert.equal(key(plain(form.querySelector('textarea[name="html_editor[text]"]').value)),key(plain(change.expectedCurrent)),'Live content changed since audit.');
     fs.writeFileSync(path.join(output,`${unit}-${n}-content-${change.contentId}-before.html`),form.querySelector('textarea[name="html_editor[text]"]').value);
     if(key(plain(form.querySelector('textarea[name="html_editor[text]"]').value))!==key(plain(change.after))){
      const fields=serialize(form);fields.set('html_editor[text]',change.after);
      const action=new URL(form.action,current.url);assert.equal(action.origin,origin);assert.equal(action.pathname,'/mod/moeworksheets/editcontent.php');
      const response=await c.post(action.href,{form:Object.fromEntries(fields),timeout:120000});assert.ok(response.ok());
      const saved=await doc(url);assert.equal(key(plain(saved.doc.querySelector('textarea[name="html_editor[text]"]').value)),key(plain(change.after)));
     }
    }
    const connect=await doc(`${origin}/mod/moeworksheets/connect.php?cmid=${audit.cmid}&page=${change.page}`);
    assert.equal(Number(connect.doc.querySelector('select[name=contents]').value),change.contentId);
    change.verified=true;
    fs.writeFileSync(path.join(output,'plan.json'),JSON.stringify(results,null,2));
   }
   assert.deepEqual(slots((await doc(editUrl)).doc),originalSlots,'Question IDs, order, marks and names must stay unchanged.');
   entry.status='verified';fs.writeFileSync(path.join(output,'plan.json'),JSON.stringify(results,null,2));
  }
 }
}finally{if(c)await c.dispose();}
