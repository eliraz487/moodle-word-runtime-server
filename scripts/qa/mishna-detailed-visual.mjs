import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
import {read,save,root} from './mishna-detailed-review.mjs';
import {origin} from './mishna-cross-unit-review.mjs';
import {headingSelector} from './mishna-cross-unit-format.mjs';
const targets=new Map();
for(const receipt of read('field-receipts.json')){
 const m=read(`before/module-${receipt.cmid}.json`);if(m.type!=='moeworksheets')continue;
 const page=receipt.kind==='question'?m.slots.find(q=>q.slot===receipt.slot).page:m.connections.find(c=>c.contentId===receipt.id)?.page;
 if(page){if(!targets.has(receipt.cmid))targets.set(receipt.cmid,new Set());targets.get(receipt.cmid).add(page);}
}
for(const r of (fs.existsSync(path.join(root,'type-receipts.json'))?read('type-receipts.json'):[])){const m=read(`before/module-${r.cmid}.json`);if(!targets.has(r.cmid))targets.set(r.cmid,new Set());targets.get(r.cmid).add(m.slots.find(q=>q.slot===r.oldSlot).page);}
if(process.env.MISHNA_DETAIL_VISUAL_ALL==='1')for(const m of read('audit.json').filter(m=>!m.protected&&m.type==='moeworksheets'))targets.set(m.cmid,new Set(read(`before/module-${m.cmid}.json`).slots.map(q=>q.page)));
const width=Number(process.env.MISHNA_DETAIL_WIDTH??1440),file=`visual-${width}.json`,results=fs.existsSync(path.join(root,file))?read(file):[];
const focus=new Set((process.env.MISHNA_DETAIL_VISUAL_PAGES??'').split(',').filter(Boolean)),force=process.env.MISHNA_DETAIL_VISUAL_FORCE==='1';assert.ok(!force||focus.size,'Forced visual rechecks require an explicit page allowlist');
for(const [cmid,pages]of targets)if(focus.size){const selected=new Set([...pages].filter(page=>focus.has(`${cmid}:${page}`)));if(selected.size)targets.set(cmid,selected);else targets.delete(cmid);}
const measured=page=>!force&&results.some(r=>r.cmid===page.cmid&&r.page===page.page&&r.measurementVersion===2);
const b=await chromium.launch({headless:true});
try{
 const context=await b.newContext({storageState:process.env.MOODLE_STORAGE_STATE_PATH??'output/qa/live/moodle-storage-state.json',viewport:{width,height:1000},locale:'he-IL'}),p=await context.newPage();p.setDefaultTimeout(60000);
 for(const [cmid,pages]of targets){
  if([...pages].every(page=>measured({cmid,page})))continue;
  await p.goto(`${origin}/mod/moeworksheets/view.php?id=${cmid}`,{waitUntil:'domcontentloaded'});const cont=p.getByRole('button',{name:'המשך בצפיה המוקדמת האחרונה',exact:true});if(await cont.count()){await cont.click();await p.getByRole('button',{name:'צפיה־מקדימה חדשה',exact:true}).click();}else await p.getByRole('button',{name:'תצוגה מקדימה',exact:true}).click();await p.waitForURL('**/mod/moeworksheets/attempt.php?**');assert.ok(await p.getByRole('button',{name:'צפיה־מקדימה חדשה',exact:true}).count(),'Teacher preview only');const base=p.url();
  for(const page of [...pages].sort((a,b)=>a-b)){
   if(measured({cmid,page}))continue;
   const url=new URL(base);url.searchParams.set('page',String(page-1));await p.goto(url.href,{waitUntil:'domcontentloaded'});await p.locator('#region-main .que').first().waitFor();
   await p.evaluate(()=>Promise.race([document.fonts.ready,new Promise(r=>setTimeout(r,5000))]));
   if(process.env.MISHNA_DETAIL_EXPAND_DISCLOSURES==='1')for(let i=0;i<30&&await p.locator('#region-main details:not([open]) > summary').count();i++)await p.locator('#region-main details:not([open]) > summary').first().click();
   const editors=[];
   for(const q of await p.locator('#region-main .que').all()){
    const areas=await q.locator('textarea').all();let table=false;
    for(const area of areas)if(/<table\b/iu.test(await area.inputValue()))table=true;
    if(!table)continue;
    await q.scrollIntoViewIfNeeded();
    const locator=q.locator('.tox-edit-area iframe').first();await locator.waitFor({timeout:30000});
    const handle=await locator.elementHandle(),frame=await handle.contentFrame();assert.ok(frame);await frame.locator('body table').first().waitFor({timeout:30000});
    const measurement=await frame.evaluate(()=>({height:innerHeight,contentHeight:document.body.scrollHeight,tables:[...document.querySelectorAll('table')].map(t=>({height:t.getBoundingClientRect().height,bottom:t.getBoundingClientRect().bottom}))}));editors.push(measurement);
   }
   const metrics=await p.evaluate(async selector=>{const r=document.querySelector('#region-main'),images=[...r.querySelectorAll('img')];await Promise.race([Promise.all(images.map(i=>i.decode().catch(()=>{}))),new Promise(resolve=>setTimeout(resolve,15000))]);return{width:innerWidth,documentWidth:document.documentElement.scrollWidth,sourceText:document.querySelector('#additional_content')?.innerText??'',questions:[...r.querySelectorAll('.que')].map(q=>({text:q.querySelector('.qtext')?.innerText,clientWidth:q.clientWidth,scrollWidth:q.scrollWidth})),titles:[...r.querySelectorAll(selector)].filter(e=>e.textContent.trim()).map(e=>({text:e.textContent.trim(),size:getComputedStyle(e).fontSize})),brokenImages:images.filter(i=>!i.naturalWidth).map(i=>({alt:i.alt,src:i.src})),storyVisible:!!document.querySelector('.mishna-rav-pappa-story')};},headingSelector);
   const screenshot=`visual-${width}/${cmid}-${page}.png`;fs.mkdirSync(path.join(root,`visual-${width}`),{recursive:true});await p.screenshot({path:path.join(root,screenshot),fullPage:true,animations:'disabled'});
   const result={cmid,page,...metrics,editors,screenshot,measurementVersion:2},at=results.findIndex(r=>r.cmid===cmid&&r.page===page);if(at<0)results.push(result);else results[at]=result;save(file,results);console.log(JSON.stringify({cmid,page,questions:metrics.questions.length,tableEditors:editors.length,overflow:metrics.documentWidth>width+2,badImages:metrics.brokenImages.length,clippedTables:editors.filter(e=>e.tables.length&&e.contentHeight>e.height+15).length,story:metrics.storyVisible}));
  }
 }
}finally{await b.close();}
