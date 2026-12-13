import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
import {contextForMoodle} from './audit-berakhot-review.mjs';
import {doc,slots,origin,value} from './mishna-cross-unit-review.mjs';
import {read,save,root} from './mishna-open-submit.mjs';

const chosen=[],keys=new Set(),receipts=read('receipts.json');
for(const job of read('plan.json')){
 const receipt=receipts.find(r=>r.cmid===job.cmid&&r.oldSlot===job.slot&&r.complete);if(!receipt)continue;
 const m=read(`before/module-${job.cmid}.json`),q=m.questions.find(q=>q.slot===job.slot),table=/<table\b/iu.test(value(q.fields,'responsetemplate[text]')??''),key=`${m.sectionId}:${job.mode}:${table}`;
 const sourceImages=/<img\b/iu.test(value(q.fields,'questiontext[text]')??'')&&job.type==='qtype_essay';
 if(keys.has(key)&&!sourceImages)continue;keys.add(key);chosen.push({job,receipt,table,sourceImages,format:value(q.fields,'responseformat')});
}
const browser=await chromium.launch({headless:true}),api=await contextForMoodle(),context=await browser.newContext({storageState:process.env.MOODLE_STORAGE_STATE_PATH??'output/qa/live/moodle-storage-state.json',viewport:{width:1440,height:1080}}),page=await context.newPage(),results=fs.existsSync(path.join(root,'visual.json'))?read('visual.json'):[],layouts=new Map();
fs.mkdirSync(path.join(root,'visual'),{recursive:true});
try{
 for(const item of chosen){
  const slot=item.receipt.newSlot??item.job.slot;if(results.some(r=>r.cmid===item.job.cmid&&r.slot===slot))continue;
  if(!layouts.has(item.job.cmid)){const d=await doc(api,`${origin}/mod/moeworksheets/edit.php?cmid=${item.job.cmid}`);layouts.set(item.job.cmid,slots(d));d.defaultView.close();}const q=layouts.get(item.job.cmid).find(q=>q.slot===slot);assert.ok(q);
  await page.goto(q.previewUrl,{waitUntil:'domcontentloaded',timeout:90000});assert.equal(new URL(page.url()).pathname,'/question/bank/previewquestion/preview.php');await page.locator('.que [name$="_-submit"]').waitFor();
  if(['editor','editorfilepicker'].includes(item.format))await page.locator('.que .tox-tinymce').first().waitFor();
  await page.evaluate(()=>Promise.race([document.fonts.ready,new Promise(resolve=>setTimeout(resolve,5000))]));
  await page.locator('.que').evaluate(el=>Promise.race([Promise.all([...el.querySelectorAll('.qtext img')].map(i=>i.decode().catch(()=>{}))),new Promise(resolve=>setTimeout(resolve,15000))]));
  let editor;
  if(item.table){await page.waitForFunction(()=>{const iframe=document.querySelector('.que iframe');return iframe?.contentDocument?.body.querySelector('table');});const handle=await page.locator('.que iframe').first().elementHandle(),frame=await handle.contentFrame();editor=await frame.evaluate(()=>({tables:document.querySelectorAll('table').length,height:innerHeight,contentHeight:document.body.scrollHeight}));assert.ok(editor.tables>0);assert.ok(editor.contentHeight<=editor.height+18,'Response table must remain fully visible');}
  const result=await page.locator('.que').evaluate(el=>({hasSubmit:!!el.querySelector('[name$="_-submit"]'),submitText:el.querySelector('[name$="_-submit"]')?.textContent.trim()||el.querySelector('[name$="_-submit"]')?.value,brokenImages:[...el.querySelectorAll('.qtext img')].filter(i=>i.getBoundingClientRect().height>0&&(!i.complete||i.naturalWidth===0)).map(i=>i.alt),horizontalOverflow:document.documentElement.scrollWidth>innerWidth+2}));
  assert.ok(result.hasSubmit);assert.equal(result.brokenImages.length,0);assert.equal(result.horizontalOverflow,false);
  await page.locator('.que').screenshot({path:path.join(root,'visual',`${item.job.cmid}-${q.slot}-1440.png`)});
  results.push({cmid:item.job.cmid,slot:q.slot,table:item.table,sourceImages:item.sourceImages,editor,...result});save('visual.json',results);console.log(JSON.stringify({cmid:item.job.cmid,slot:q.slot,table:item.table,verified:true,done:results.length}));
 }
}catch(error){console.error(JSON.stringify({error:error.name,message:error.message.split('\n')[0]}));process.exitCode=1;}finally{await context.close();await browser.close();await api.dispose();}
