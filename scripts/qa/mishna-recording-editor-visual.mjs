import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
import {contextForMoodle} from './audit-berakhot-review.mjs';
import {doc,slots,origin} from './mishna-cross-unit-review.mjs';
import {root,read,save} from './mishna-recording-editor.mjs';

const targets=[],units=new Set();for(const p of read('field-plan.json')){const m=read(`before/module-${p.cmid}.json`);if(!units.has(m.sectionId)){targets.push({...p,unit:m.unit});units.add(m.sectionId);}}
const browser=await chromium.launch({headless:true}),api=await contextForMoodle(),context=await browser.newContext({storageState:process.env.MOODLE_STORAGE_STATE_PATH??'output/qa/live/moodle-storage-state.json',viewport:{width:1440,height:1080},locale:'he-IL'}),page=await context.newPage(),results=[];fs.mkdirSync(path.join(root,'visual'),{recursive:true});
try{
 for(const p of targets){
  const d=await doc(api,`${origin}/mod/moeworksheets/edit.php?cmid=${p.cmid}`),q=slots(d).find(q=>q.slot===p.slot);d.defaultView.close();assert.ok(q);
  await page.goto(q.previewUrl,{waitUntil:'domcontentloaded',timeout:60000});assert.equal(new URL(page.url()).pathname,'/question/bank/previewquestion/preview.php');await page.locator('.que .tox-tinymce').first().waitFor();
  await page.waitForFunction(()=>document.querySelector('.que .tox-edit-area iframe')?.contentDocument?.body&&document.querySelectorAll('.que .tox-tinymce button[aria-label],.que .tox-tinymce button[title]').length>10);
  await page.evaluate(()=>Promise.race([document.fonts.ready,new Promise(resolve=>setTimeout(resolve,5000))]));
  const result=await page.locator('.que').evaluate(el=>{const controls=[...el.querySelectorAll('.tox-tinymce button')].map(b=>b.getAttribute('title')??b.getAttribute('aria-label')??'');return{manualAnswer:el.classList.contains('manualgraded'),hasSeparateFileInput:!!el.querySelector('[name$="_attachments"],.filemanager'),audioRecording:controls.some(s=>/audio|קול|שמע/iu.test(s)),mediaInsertion:controls.some(s=>/media|מדיה|וידי?או|סרטון/iu.test(s)),horizontalOverflow:document.documentElement.scrollWidth>innerWidth+2,controls};});
  save('visual-diagnostics.json',{cmid:p.cmid,slot:p.slot,...result});await page.locator('.que').screenshot({path:path.join(root,'visual','latest-check.png')});
  assert.ok(result.manualAnswer&&!result.hasSeparateFileInput&&result.audioRecording&&result.mediaInsertion&&!result.horizontalOverflow,`Ordinary rich media answer: ${JSON.stringify(result)}`);
  await page.locator('.que').screenshot({path:path.join(root,'visual',`${p.cmid}-${p.slot}.png`)});results.push({cmid:p.cmid,slot:p.slot,unit:p.unit,...result,passed:true});save('visual-qa.json',results);console.log(JSON.stringify({cmid:p.cmid,unit:p.unit,manualAnswer:true,noSeparateFileInput:true,audioRecordingAndMediaInsertion:true,passed:true}));
 }
}catch(e){console.error(JSON.stringify({error:e.name,message:e.message.split('\n')[0]}));process.exitCode=1;}finally{await context.close();await browser.close();await api.dispose();}
