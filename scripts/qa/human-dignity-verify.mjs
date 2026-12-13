import 'reflect-metadata';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {JSDOM} from 'jsdom';
import {chromium} from 'playwright';
import {root,read,save} from './human-dignity-prepare.mjs';
import {origin,service,currentSection} from './human-dignity-publish.mjs';
import {contextForMoodle,readForm,fields,serialize} from './audit-berakhot-review.mjs';
import {doc,parse,slots,value} from './mishna-cross-unit-review.mjs';
import {textOf,headingSelector} from './mishna-cross-unit-format.mjs';
import {choiceAllowsMultiple} from '../../src/render/moodle-choice-selection.ts';

const key=s=>String(s??'').normalize('NFKD').replace(/[\u0591-\u05c7]/gu,'').replace(/[^\p{L}\p{N}]/gu,'');
function plain(html){const d=parse(html);d.querySelectorAll('[data-word-external-activity-prompt],style,script').forEach(e=>e.remove());const result=d.body.textContent;d.defaultView.close();return result;}
const exists=file=>fs.existsSync(path.join(root,file));
function xml(n){return new JSDOM(fs.readFileSync(path.join(root,`prepared/lesson-${n}.module.xml`),'utf8'),{contentType:'text/xml'}).window.document;}
const pageOf=q=>Number(q.querySelector('name>text').textContent.match(/^עמוד (\d+)/u)?.[1]);
function media(html){const d=parse(html),result={images:d.querySelectorAll('img').length,embeds:d.querySelectorAll('iframe,video,audio').length};d.defaultView.close();return result;}
function activeHints(ff){return ff.filter(f=>/^hint\[\d+\]\[text\]$/u.test(f.name)).filter(f=>{const i=f.name.match(/\d+/u)[0];return textOf(f.value)||ff.some(o=>new RegExp(`^hint(clearwrong|shownumcorrect|options)\\[${i}\\]$`,'u').test(o.name)&&o.checked);});}

async function native(c){
 const results=[];
 for(const report of read('prepared/render-report.json')){
  const n=report.lesson;if(!exists(`live/lesson-${n}.ledger.json`))continue;const ledger=read(`live/lesson-${n}.ledger.json`);if(ledger.status!=='verified')continue;
  if(exists(`live/lesson-${n}.native-verified.json`)&&!process.argv.includes(`--recheck-lesson=${n}`)){results.push(read(`live/lesson-${n}.native-verified.json`));continue;}
  const d=await doc(c,`${origin}/mod/moeworksheets/edit.php?cmid=${ledger.cmid}`),live=slots(d);d.defaultView.close();const x=xml(n),questions=[...x.querySelectorAll('question:not([type=category])')];assert.equal(live.length,questions.length);
  const forms=[],cached=exists(`live/lesson-${n}.question-forms.json`)?read(`live/lesson-${n}.question-forms.json`):[];
  for(const [index,q]of live.entries()){
   const expected=questions[index],type=expected.getAttribute('type');assert.equal(q.name,expected.querySelector('name>text').textContent);assert.equal(q.page,pageOf(expected));assert.equal(q.type,`qtype_${type==='matching'?'match':type}`);
   let ff=cached.find(v=>v.qid===q.qid)?.fields;if(!ff){const f=await readForm(c,q.url);ff=fields(f);f.ownerDocument.defaultView.close();}
   const html=value(ff,'questiontext[text]'),original=expected.querySelector('questiontext>text').textContent;
   assert.equal(key(plain(html)),key(plain(original)),`Question text ${n}/${q.slot}`);assert.ok(!/__WORD_EXTERNAL_ACTIVITY_URL_/u.test(html));
   assert.deepEqual(media(html),media(plainExternal(original)),`Question media ${n}/${q.slot}`);
   assert.ok(Math.abs(Number(q.maxmark)-(type==='description'?0:100/report.graded))<0.00001,`Slot grade ${n}/${q.slot}`);
   if(type==='essayautograde'){
    assert.equal(value(ff,'enableautograde'),'0');assert.equal(value(ff,'responsefieldlines'),expected.querySelector('responsefieldlines').textContent);
    assert.equal(key(plain(value(ff,'responsetemplate[text]'))),key(plain(expected.querySelector('responsetemplate>text').textContent)));
    const template=expected.querySelector('responsetemplate>text').textContent;assert.equal(media(value(ff,'responsetemplate[text]')).images,media(template).images);
    if(/הקליטו|הקלטה של עצמכם/u.test(textOf(original))){assert.equal(value(ff,'responseformat'),'editorfilepicker');assert.equal(value(ff,'attachmentsrequired'),'0');assert.ok(!ff.find(f=>f.name==='minwordenabled')?.checked);}
   }
   if(type==='matching'){
    assert.deepEqual(ff.filter(f=>/^subanswers\[\d+\]$/u.test(f.name)&&f.value.trim()).map(f=>key(f.value)),[...expected.querySelectorAll('subquestion>answer>text')].map(e=>key(e.textContent)));
    assert.deepEqual(ff.filter(f=>/^subquestions\[\d+\]\[text\]$/u.test(f.name)&&textOf(f.value)).map(f=>key(plain(f.value))),[...expected.querySelectorAll('subquestion>text')].map(e=>key(plain(e.textContent))));
   }
   if(type==='multichoice'){
    assert.deepEqual(ff.filter(f=>/^answer\[\d+\]\[text\]$/u.test(f.name)&&textOf(f.value)).map(f=>key(plain(f.value))),[...expected.querySelectorAll('answer>text')].map(e=>key(plain(e.textContent))));
    assert.deepEqual(ff.filter(f=>/^fraction\[\d+\]$/u.test(f.name)&&Number(f.value)>0).map(f=>Number(f.name.match(/\d+/u)[0])),[...expected.querySelectorAll('answer')].flatMap((a,i)=>Number(a.getAttribute('fraction'))>0?[i]:[]));
   }
   if(['matching','multichoice','gapfill','truefalse','wordselect','ordering'].includes(type))assert.equal(activeHints(ff).length,1,`Two attempts ${n}/${q.slot}`);
   forms.push({...q,fields:ff});save(`live/lesson-${n}.question-forms.json`,forms);console.log(JSON.stringify({lesson:n,question:index+1,total:live.length,status:'native-checked'}));
  }
  const content=(await service().listContentPages({worksheetUrl:ledger.url,authStorageState:await c.storageState()})).contentPages,expectedContent=read(`prepared/lesson-${n}.content.json`),connections=[];assert.equal(content.length,expectedContent.length);
  save(`live/lesson-${n}.content.json`,{contentPages:content,contentCount:content.length});
  for(const expected of expectedContent){const actual=content.find(p=>p.contentName===expected.contentName);assert.ok(actual);assert.equal(key(plain(actual.contentHtml)),key(plain(expected.contentHtml)));assert.deepEqual(media(actual.contentHtml),media(expected.contentHtml));}
  for(const p of read(`prepared/lesson-${n}.preview-pages.json`)){
   const d=await doc(c,`${origin}/mod/moeworksheets/connect.php?cmid=${ledger.cmid}&page=${p.pageNumber}`),select=d.querySelector('select[name=contents]');assert.ok(select);const expected=expectedContent.find(e=>e.pageNumber===p.pageNumber),actual=expected?content.find(e=>e.contentName===expected.contentName):null;assert.equal(Number(select.value),Number(actual?.contentId??0),`Content association ${n}/${p.pageNumber}`);connections.push({page:p.pageNumber,contentId:Number(select.value)});d.defaultView.close();
  }
  const f=await readForm(c,`${origin}/course/modedit.php?update=${ledger.cmid}&return=1`),settings=fields(f);assert.equal(value(settings,'attempts'),'0');assert.equal(value(settings,'preferredbehaviour'),'interactive');assert.equal(value(settings,'canredoquestions'),'0');assert.match(value(settings,'introeditor[text]'),/\/hands\.png/u);f.ownerDocument.defaultView.close();
  const section=await currentSection(c),activities=[];
  for(const q of questions){
   const hd=parse(q.querySelector('questiontext>text').textContent),node=hd.querySelector('[data-word-external-activity]');if(!node){hd.defaultView.close();continue;}
   const name=node.dataset.wordExternalName,type=node.dataset.wordExternalActivity,module=section.modules.filter(m=>m.name===name&&m.type===type);assert.equal(module.length,1);const cmid=module[0].cmid;
   const f=await readForm(c,`${origin}/course/modedit.php?update=${cmid}&return=1`),ff=fields(f),expectedPrompt=hd.querySelector('[data-word-external-activity-prompt]').innerHTML;assert.equal(key(plain(value(ff,'introeditor[text]'))),key(plain(expectedPrompt)));assert.deepEqual(media(value(ff,'introeditor[text]')),media(expectedPrompt));
   if(type==='choice'){assert.deepEqual(ff.filter(f=>/^option\[\d+\]$/u.test(f.name)&&f.value.trim()).map(f=>key(f.value)),JSON.parse(node.dataset.wordExternalOptions).map(key));assert.equal(value(ff,'allowmultiple'),choiceAllowsMultiple(expectedPrompt)?'1':'0');}
   activities.push({cmid,type,name});save(`live/activity-${cmid}.fields.json`,ff);f.ownerDocument.defaultView.close();hd.defaultView.close();
  }
  assert.equal(activities.length,report.externalActivities);
  const result={lesson:n,cmid:ledger.cmid,questions:forms.length,graded:report.graded,pages:report.worksheetPages,contentPages:content.length,connections,activities,status:'passed'};save(`live/lesson-${n}.native-verified.json`,result);results.push(result);save('live/verification.json',results);
 }
 save('live/verification.json',results);
}
function plainExternal(html){const d=parse(html);d.querySelectorAll('[data-word-external-activity-prompt]').forEach(e=>e.remove());const result=d.body.innerHTML;d.defaultView.close();return result;}

async function teacherPreview(c,cmid,type='moeworksheets'){
 let d=await doc(c,`${origin}/mod/${type}/view.php?id=${cmid}`),form=[...d.forms].find(f=>new URL(f.action).pathname===`/mod/${type}/startattempt.php`);assert.ok(form,'Teacher preview form required');
 for(let i=0;i<2;i++){
  assert.match(form.textContent,/מקדימה|מוקדמת/u);const data=serialize(form);assert.equal(data.get('cmid'),String(cmid));const r=await c.post(form.action,{data:data.toString(),headers:{'Content-Type':'application/x-www-form-urlencoded'},timeout:90000});assert.ok(r.ok());d.defaultView.close();d=parse(await r.text(),r.url());form=[...d.forms].find(f=>f.querySelector('input[name=forcenew][value="1"]'));
  if(!form||i===1){assert.equal(new URL(r.url()).pathname,`/mod/${type}/attempt.php`);d.defaultView.close();return r.url();}
 }
 throw Error('Teacher preview did not start');
}
async function visual(c){
 const results=[],browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const bc=await browser.newContext({storageState:await c.storageState(),viewport:{width:1440,height:1000},locale:'he-IL'}),tab=await bc.newPage();
  for(const report of read('prepared/render-report.json')){
   const n=report.lesson;if(!exists(`live/lesson-${n}.native-verified.json`))continue;const ledger=read(`live/lesson-${n}.ledger.json`),expectedContent=read(`prepared/lesson-${n}.content.json`),questions=[...xml(n).querySelectorAll('question:not([type=category])')],base=await teacherPreview(c,ledger.cmid),forms=read(`live/lesson-${n}.question-forms.json`),pages=[];
   for(const p of read(`prepared/lesson-${n}.preview-pages.json`)){
    const file=`live/lesson-${n}-page-${p.pageNumber}.visual.json`;if(exists(file)&&!process.argv.includes(`--recheck-page=${n}:${p.pageNumber}`)){pages.push(read(file));continue;}
    const expected=questions.filter(q=>pageOf(q)===p.pageNumber),url=new URL(base);url.searchParams.set('page',String(p.pageNumber-1));await tab.setViewportSize({width:1440,height:1000});await tab.goto(url.href,{waitUntil:'domcontentloaded',timeout:90000});await tab.locator('#region-main .que').first().waitFor({timeout:30000});await tab.evaluate(()=>Promise.race([document.fonts.ready,new Promise(r=>setTimeout(r,5000))]));
    for(let i=0;i<30&&await tab.locator('#region-main details:not([open]) > summary').count();i++)await tab.locator('#region-main details:not([open]) > summary').first().click();
    const metrics=await tab.evaluate(async selector=>{
     const area=document.querySelector('#region-main'),images=[...area.querySelectorAll('img')];await Promise.race([Promise.all(images.map(i=>i.decode().catch(()=>{}))),new Promise(r=>setTimeout(r,15000))]);const qs=[...area.querySelectorAll('.que')];
     return{source:document.querySelector('#additional_content')?.innerText??'',questionText:qs.map(q=>q.querySelector('.qtext')?.innerText??''),count:qs.length,documentWidth:document.documentElement.scrollWidth,viewport:innerWidth,brokenImages:images.filter(i=>!i.naturalWidth).map(i=>({alt:i.alt,src:i.src.slice(0,120)})),titles:[...area.querySelectorAll(selector)].filter(e=>e.textContent.trim()).map(e=>({text:e.textContent.slice(0,100),size:getComputedStyle(e).fontSize})),summaryCount:area.querySelectorAll('.word-toshba-page-summary,.word-toshba-summary').length,sourceSummaries:document.querySelector('#additional_content')?.querySelectorAll('.word-toshba-page-summary,.word-toshba-summary').length??0,lastHasSummary:!!qs.at(-1)?.querySelector('.word-toshba-page-summary,.word-toshba-summary')};
    },headingSelector);
    save(`live/lesson-${n}-page-${p.pageNumber}.preview-text.json`,metrics);await tab.screenshot({path:path.join(root,`live/lesson-${n}-page-${p.pageNumber}-desktop.png`),fullPage:true,animations:'disabled'});
    assert.equal(metrics.count,expected.length,`Question count ${n}/${p.pageNumber}`);assert.ok(metrics.documentWidth<=metrics.viewport+2);assert.deepEqual(metrics.brokenImages,[]);
    for(const [i,q]of expected.entries()){
     const text=plain(q.querySelector('questiontext>text').textContent),parts=q.getAttribute('type')==='gapfill'?text.split(/\[[^\]]+\]/gu):[text];
     for(const part of parts.filter(p=>key(p)))assert.ok(key(metrics.questionText[i]).includes(key(part)),`Visible question text ${n}/${p.pageNumber}/${i}`);
    }
    const content=expectedContent.find(p2=>p2.pageNumber===p.pageNumber);if(content)assert.ok(key(metrics.source).includes(key(plain(content.contentHtml))),`Visible source ${n}/${p.pageNumber}`);
    if(expected.some(q=>q.getAttribute('type')==='moemarker')){assert.equal(expected.length,1);assert.ok(!content);}
    assert.equal(metrics.sourceSummaries,0);if(read(`prepared/lesson-${n}.summaries.json`).some(s=>s.page===p.pageNumber))assert.ok(metrics.lastHasSummary);
    for(const title of metrics.titles)assert.equal(title.size,'24px',`Heading ${n}/${p.pageNumber}: ${title.text}`);
    const editors=[];
    for(const q of forms.filter(q=>q.page===p.pageNumber&&/<table\b/iu.test(value(q.fields,'responsetemplate[text]')??''))){
     const el=tab.locator(`#question-${q.slot.replace(/^slot-/u,'')}`);let container=el;if(!await container.count())container=tab.locator('#region-main .que').nth(forms.filter(e=>e.page===p.pageNumber).findIndex(e=>e.slot===q.slot));
     await container.locator('.tox-tinymce').first().waitFor({timeout:30000});const handle=await container.locator('.tox-edit-area iframe').first().elementHandle(),frame=await handle.contentFrame();await frame.locator('body table').first().waitFor({timeout:20000});const measure=await frame.evaluate(()=>({height:innerHeight,bodyHeight:document.body.scrollHeight,tableBottom:Math.max(...[...document.querySelectorAll('table')].map(t=>t.getBoundingClientRect().bottom))}));save(`live/table-${n}-${q.slot}.json`,{lesson:n,page:p.pageNumber,slot:q.slot,...measure});assert.ok(measure.tableBottom<=measure.height+4,`Response table clipped ${n}/${q.slot}: ${JSON.stringify(measure)}`);editors.push({slot:q.slot,...measure});
    }
    const shot=`live/lesson-${n}-page-${p.pageNumber}-desktop.png`;await tab.screenshot({path:path.join(root,shot),fullPage:true,animations:'disabled'});
    if(metrics.lastHasSummary){await tab.locator('#region-main .que').last().scrollIntoViewIfNeeded();await tab.screenshot({path:path.join(root,`live/lesson-${n}-page-${p.pageNumber}-summary.png`),fullPage:true});}
    await tab.setViewportSize({width:1280,height:900});assert.ok(await tab.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));
    const {source,questionText,...compact}=metrics,result={page:p.pageNumber,...compact,editors,screenshot:shot,status:'passed'};save(file,result);pages.push(result);console.log(JSON.stringify({lesson:n,page:p.pageNumber,status:'preview-checked'}));
   }
   const result={lesson:n,cmid:ledger.cmid,pages,previewUrl:base,status:'passed'};save(`live/lesson-${n}.visual.json`,result);results.push(result);save('live/visual.json',results);
  }
 }finally{await browser.close();}
 save('live/visual.json',results);
}
async function exams(c){
 const result=[],browser=await chromium.launch({channel:'chrome',headless:true}),bc=await browser.newContext({storageState:await c.storageState(),viewport:{width:1440,height:1000},locale:'he-IL'}),tab=await bc.newPage();
 try{
 for(let n=1;n<=4;n++){
  const ledger=read(`live/exam-${n}.ledger.json`),expected=read(`prepared/lesson-${n}.exam.json`);assert.equal(ledger.status,'verified');const d=await doc(c,`${origin}/mod/quiz/edit.php?cmid=${ledger.cmid}`),live=slots(d);d.defaultView.close();assert.equal(live.length,expected.length);
  for(const [i,q]of live.entries()){const f=await readForm(c,q.url),ff=fields(f);assert.equal(q.type,'qtype_essay');assert.equal(key(plain(value(ff,'questiontext[text]'))),key(plain(expected[i].html)));assert.equal(value(ff,'responsefieldlines'),'5');assert.equal(value(ff,'attachments'),'0');assert.equal(value(ff,'attachmentsrequired'),'0');assert.ok(Math.abs(Number(q.maxmark)-expected[i].mark)<0.00001);assert.equal(textOf(value(ff,'responsetemplate[text]')),'');f.ownerDocument.defaultView.close();}
  const base=await teacherPreview(c,ledger.cmid,'quiz'),pages=[];
  for(const page of [...new Set(live.map(q=>q.page))]){
   const url=new URL(base);url.searchParams.set('page',String(page-1));await tab.goto(url.href,{waitUntil:'domcontentloaded',timeout:60000});await tab.locator('#region-main .que').first().waitFor({timeout:30000});const texts=await tab.locator('#region-main .que .qtext').allInnerTexts(),source=live.filter(q=>q.page===page);assert.equal(texts.length,source.length);for(const [index,q]of source.entries())assert.ok(key(texts[index]).includes(key(plain(expected[live.findIndex(l=>l.slot===q.slot)].html))));assert.ok(await tab.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));await tab.screenshot({path:path.join(root,`live/exam-${n}-page-${page}.png`),fullPage:true,animations:'disabled'});pages.push(page);
  }
  result.push({lesson:n,cmid:ledger.cmid,questions:live.length,pages,previewUrl:base,status:'passed'});save('live/exam-verification.json',result);
 }
 }finally{await browser.close();}
}
async function activities(c){
 const browser=await chromium.launch({channel:'chrome',headless:true}),results=[];
 try{
  const bc=await browser.newContext({storageState:await c.storageState(),viewport:{width:1440,height:1000},locale:'he-IL'}),tab=await bc.newPage();
  for(const lesson of read('live/verification.json'))for(const a of lesson.activities){
   const ff=read(`live/activity-${a.cmid}.fields.json`),expected=plain(value(ff,'introeditor[text]'));await tab.goto(`${origin}/mod/${a.type}/view.php?id=${a.cmid}`,{waitUntil:'domcontentloaded',timeout:60000});await tab.locator('#region-main').waitFor({timeout:20000});
   const metrics=await tab.evaluate(async()=>{const main=document.querySelector('#region-main'),images=[...main.querySelectorAll('img')];await Promise.race([Promise.all(images.map(i=>i.decode().catch(()=>{}))),new Promise(r=>setTimeout(r,10000))]);return{text:main.innerText,brokenImages:images.filter(i=>!i.naturalWidth).map(i=>i.alt),overflow:document.documentElement.scrollWidth>innerWidth+2};});assert.ok(key(metrics.text).includes(key(expected)),`Activity prompt not visible: ${a.cmid}`);assert.deepEqual(metrics.brokenImages,[]);assert.equal(metrics.overflow,false);await tab.screenshot({path:path.join(root,`live/activity-${a.cmid}.png`),fullPage:true,animations:'disabled'});results.push({...a,lesson:lesson.lesson,status:'passed'});save('live/activity-verification.json',results);console.log(JSON.stringify({activity:a.cmid,type:a.type,status:'preview-checked'}));
  }
 }finally{await browser.close();}
 assert.equal(results.length,16);
}
const c=await contextForMoodle();try{const mode=process.argv[2];await currentSection(c);if(mode==='native')await native(c);else if(mode==='visual')await visual(c);else if(mode==='exams')await exams(c);else if(mode==='activities')await activities(c);else throw Error('Choose native, visual, exams, or activities');}finally{await c.dispose();}
