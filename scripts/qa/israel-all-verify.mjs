import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {JSDOM} from 'jsdom';
import {chromium} from 'playwright';
import {root,read,save,key} from './israel-all-prepare.mjs';
import {section,origin,postNative} from './israel-all-publish.mjs';
import {contextForMoodle,fields,readForm} from './audit-berakhot-review.mjs';
import {doc,slots,snapshot,value} from './mishna-cross-unit-review.mjs';
import {textOf} from './mishna-cross-unit-format.mjs';

export async function verify(c,n){
 const report=read(`prepared/lesson-${n}.render-report.json`),ledger=read(`live/lesson-${n}.ledger.json`);assert.equal(ledger.status,'verified');
 const s=await section(c),module=s.modules.find(m=>m.cmid===Number(ledger.cmid));assert.ok(module);const m=await snapshot(c,module,s);save(`live/lesson-${n}.native.json`,m);
 const d=new JSDOM(fs.readFileSync(path.join(root,`prepared/lesson-${n}.module.xml`),'utf8'),{contentType:'text/xml'}).window.document,expected=[...d.querySelectorAll('question:not([type=category])')],content=read(`prepared/lesson-${n}.content.json`);
 assert.equal(m.questions.length,expected.length);assert.equal(m.content.length,content.length);
 for(const [i,q]of m.questions.entries()){
  const e=expected[i];assert.equal(q.name,e.querySelector('name>text').textContent);let type=e.getAttribute('type');if(type==='matching')type='match';assert.equal(q.type,`qtype_${type}`);
  const prompt=source=>{const d=new JSDOM(source).window.document;d.querySelectorAll('[data-word-external-activity-prompt]').forEach(e=>e.remove());const out=d.body.textContent;d.defaultView.close();return out;};
  assert.equal(key(prompt(value(q.fields,'questiontext[text]'))),key(prompt(e.querySelector('questiontext>text').textContent)),`Prompt changed ${n}/${q.name}`);
  if(type==='wordselect'){assert.equal(key(textOf(value(q.fields,'introduction[text]'))),key(textOf(e.querySelector('introduction').textContent)));assert.equal(value(q.fields,'delimitchars'),e.querySelector('delimitchars').textContent);}
  assert.ok(Math.abs(Number(q.maxmark)-(type==='description'?0:100/report.graded))<0.0001);
  if(type==='multichoice'){const a=q.fields.filter(f=>/^fraction\[\d+\]$/u.test(f.name)&&Number(f.value)>0).map(f=>Number(f.name.match(/\d+/u)[0])),b=[...e.querySelectorAll('answer')].flatMap((a,i)=>Number(a.getAttribute('fraction'))>0?[i]:[]);assert.deepEqual(a,b);}
  if(type==='match')assert.deepEqual(q.fields.filter(f=>/^subanswers\[\d+\]$/u.test(f.name)&&f.value.trim()).map(f=>key(f.value)),[...e.querySelectorAll('subquestion>answer>text')].map(t=>key(t.textContent)));
  if(type==='essayautograde'){assert.equal(value(q.fields,'enableautograde'),e.querySelector('enableautograde').textContent);assert.equal(value(q.fields,'responsefieldlines'),e.querySelector('responsefieldlines').textContent);const expectedTemplate=e.querySelector('responsetemplate>text')?.textContent??'';assert.equal(key(textOf(value(q.fields,'responsetemplate[text]')??'')),key(textOf(expectedTemplate)));}
 }
 for(const p of content){const a=m.content.find(a=>a.name===p.contentName);assert.ok(a);assert.equal(key(textOf(value(a.fields,'html_editor[text]'))),key(textOf(p.contentHtml)));const association=m.connections.find(c=>c.page===p.pageNumber);assert.equal(association?.contentId,a.id,`Content page ${n}/${p.pageNumber} not linked`);}
 for(const q of m.questions.filter(q=>q.type==='qtype_moemarker')){assert.equal(m.slots.filter(v=>v.page===q.page).length,1,'Marker must have its own page');assert.ok(value(q.fields,'questiontext[text]').includes('word-moemarker-instruction'));assert.ok(value(q.fields,'questiontext[text]').includes('word-moemarker-source'));assert.match(textOf(value(q.fields,'questiontext[text]')),/משנה/u);}
 const qbank=new Set(m.bank.map(q=>q.qid));for(const q of m.questions)assert.ok(qbank.has(q.qid),'Question missing from worksheet bank');
 const result={lesson:n,cmid:ledger.cmid,questions:m.questions.length,pages:Math.max(...m.slots.map(q=>q.page)),content:m.content.length,activities:ledger.activities.length,contentAndPrompts:true,keysAndMarks:true,markerSeparated:true};save(`live/lesson-${n}.verified.json`,result);console.log(JSON.stringify(result));d.defaultView.close();return m;
}
async function visual(c,n){
 const ledger=read(`live/lesson-${n}.ledger.json`),native=read(`live/lesson-${n}.native.json`),view=await doc(c,`${origin}/mod/moeworksheets/view.php?id=${ledger.cmid}`);let f=[...view.forms].find(f=>new URL(f.action).pathname==='/mod/moeworksheets/startattempt.php');assert.ok(f&&/מקדימה|מוקדמת/u.test(f.textContent),'Teacher preview only');
 async function start(f){assert.equal(new URL(f.action).pathname,'/mod/moeworksheets/startattempt.php');const data=Object.fromEntries([...f.querySelectorAll('input[name]')].map(e=>[e.name,e.value]));assert.equal(data.cmid,String(ledger.cmid));const r=await c.post(f.action,{form:data,timeout:120000});assert.ok(r.ok());return{url:r.url(),d:new JSDOM(await r.text(),{url:r.url()}).window.document};}
 let result=await start(f);view.defaultView.close();f=[...result.d.forms].find(f=>f.querySelector('input[name=forcenew][value="1"]'));if(f){const next=await start(f);result.d.defaultView.close();result=next;}assert.equal(new URL(result.url).pathname,'/mod/moeworksheets/attempt.php');result.d.defaultView.close();
 const browser=await chromium.launch({channel:'chrome',headless:true});try{const b=await browser.newContext({storageState:await c.storageState(),viewport:{width:1440,height:1000}}),tab=await b.newPage(),pages=[];
 for(const p of [...new Set(native.slots.map(q=>q.page))]){
  const url=new URL(result.url);url.searchParams.set('page',String(p-1));await tab.setViewportSize({width:1440,height:1000});await tab.goto(url.href,{waitUntil:'domcontentloaded',timeout:90000});await tab.locator('#moeworksheets_question,[data-rel=fatalerror]').first().waitFor({state:'attached',timeout:30000});assert.equal(await tab.locator('[data-rel=fatalerror]').count(),0);await tab.evaluate(()=>document.fonts.ready);for(const summary of await tab.locator('#additional_content details:not([open]) > summary').all())await summary.click();
  const metrics=await tab.evaluate(async()=>{const area=document.querySelector('#region-main')??document.body,images=[...area.querySelectorAll('img')];await Promise.all(images.map(i=>Promise.race([i.decode().catch(()=>{}),new Promise(r=>setTimeout(r,8000))])));return{text:area.innerText,contentText:document.querySelector('#additional_content')?.textContent??'',questions:area.querySelectorAll('.que').length,images:images.filter(i=>i.getBoundingClientRect().width>1).map(i=>({alt:i.alt,loaded:i.naturalWidth>1,width:i.naturalWidth})),overflow:document.documentElement.scrollWidth-innerWidth,iframes:[...area.querySelectorAll('iframe:not(.tox-edit-area__iframe)')].map(e=>({src:e.src,width:e.getBoundingClientRect().width,height:e.getBoundingClientRect().height})),emptyBoxes:[...area.querySelectorAll('.word-toshba-mishna,.word-toshba-video,.word-toshba-commentary')].filter(e=>!e.innerText.trim()&&!e.querySelector('img,iframe,video,audio')).length};});
  assert.equal(metrics.questions,native.slots.filter(q=>q.page===p).length);assert.ok(metrics.images.every(i=>i.loaded),`Broken image ${n}/${p}`);assert.ok(metrics.overflow<3,`Horizontal overflow ${n}/${p}`);
  const source=native.content.find(cp=>cp.id===native.connections.find(a=>a.page===p)?.contentId);if(source){const expected=key(textOf(value(source.fields,'html_editor[text]')));assert.ok(key(metrics.contentText).includes(expected),`Source not present ${n}/${p}`);assert.ok(key(metrics.text).includes(expected.slice(0,45)),`Source heading not visible ${n}/${p}`);}
  await tab.screenshot({path:path.join(root,`live/lesson-${n}-page-${p}-desktop.png`),fullPage:true});
  await tab.setViewportSize({width:1280,height:900});const narrow=await tab.evaluate(()=>({overflow:document.documentElement.scrollWidth-innerWidth}));assert.ok(narrow.overflow<3);await tab.screenshot({path:path.join(root,`live/lesson-${n}-page-${p}-1280.png`),fullPage:true});
  const{text,contentText,...safe}=metrics;pages.push({page:p,...safe,narrow});save(`live/lesson-${n}.visual.json`,{previewUrl:result.url,pages});console.log(JSON.stringify({lesson:n,page:p,preview:'checked'}));
 }
 await b.close();}finally{await browser.close();}
}
if(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(import.meta.filename)){const c=await contextForMoodle();try{for(const n of [3,4,5,6]){if(process.env.ISRAEL_ONLY_LESSON&&n!==Number(process.env.ISRAEL_ONLY_LESSON))continue;if(process.argv.includes('--visual'))await visual(c,n);else await verify(c,n);}}finally{await c.dispose();}}
