import assert from 'node:assert/strict';
import path from 'node:path';
import {chromium} from 'playwright';
import {root,read,save,origin} from './mishna-cross-unit-review.mjs';
import {contextForMoodle} from './audit-berakhot-review.mjs';
import {doc,slots} from './mishna-cross-unit-review.mjs';

const cmid=Number(process.env.MISHNA_PROBE_CMID??1855573),slot=process.env.MISHNA_PROBE_SLOT??'slot-204423';
const addedWords=Number(process.env.MISHNA_PROBE_WORDS??0);assert.ok([0,1,5].includes(addedWords));
const label=process.env.MISHNA_PROBE_LABEL??'before';assert.match(label,/^[a-z0-9-]+$/u);
assert.ok(!read('protected.json').cmids.includes(cmid),'Approved unit is read-only');
const request=await contextForMoodle();let previewUrl;
try{const d=await doc(request,`${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`);previewUrl=slots(d).find(q=>q.slot===slot)?.previewUrl;d.defaultView.close();assert.ok(previewUrl);}finally{await request.dispose();}
const b=await chromium.launch({channel:'chrome',headless:true});
try{
 const context=await b.newContext({storageState:process.env.MOODLE_STORAGE_STATE_PATH??'output/qa/live/moodle-storage-state.json',viewport:{width:1440,height:1000}}),p=await context.newPage();
 await p.goto(previewUrl,{waitUntil:'networkidle',timeout:60000});assert.equal(new URL(p.url()).pathname,'/question/bank/previewquestion/preview.php');
 const restart=p.locator('[name=restart]');if(await restart.isEnabled())await restart.click();
 const iframe=p.locator('.que .tox-edit-area iframe');await iframe.waitFor();const frame=await(await iframe.elementHandle()).contentFrame();await frame.locator('body table').first().waitFor();
 const initial=await frame.locator('body').innerText();
 if(addedWords){const cell=frame.locator('td').filter({has:frame.locator('p')}).first();await cell.click();await frame.locator('body').press('End');await frame.locator('body').pressSequentially(addedWords===1?' בדיקה':' בדיקה אחת שתיים שלוש ארבע');}
 await p.evaluate(()=>{for(const editor of window.tinymce?.editors??[])editor.save();});await p.locator('.qtext').click();
 await p.locator('[name=finish]').click();await p.waitForLoadState('networkidle');
 const result={cmid,slot,addedWords,initial,state:await p.locator('.que .state').innerText(),question:await p.locator('.que').innerText()};
 save(`table-probe-${label}-${addedWords}.json`,result);await p.screenshot({path:path.join(root,`table-probe-${label}-${addedWords}.png`),fullPage:true});console.log(JSON.stringify({cmid,slot,addedWords,state:result.state,validation:result.question.includes('מספיק מילים')}));
}finally{await b.close();}
