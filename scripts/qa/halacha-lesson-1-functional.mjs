import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
import {contextForMoodle} from './audit-berakhot-review.mjs';
import {root,load,save,documentAt,origin,cmid,plain,value} from './halacha-lesson-1-review.mjs';

const key=t=>String(t??'').normalize('NFKD').replace(/[\u0591-\u05c7]/gu,'').replace(/[^\p{L}\p{N}]/gu,'');
const cases=['slot-202477','slot-202481','slot-202486','slot-202494','slot-202495','slot-202484'];
const context=await contextForMoodle(),previews={};
try{const d=await documentAt(context,`${origin}/mod/moeworksheets/edit.php?cmid=${cmid}`);for(const id of cases){const url=d.getElementById(id).querySelector('a.preview').href;assert.equal(new URL(url).pathname,'/question/bank/previewquestion/preview.php');previews[id]=url;}d.defaultView.close();}finally{await context.dispose();}
const browser=await chromium.launch({channel:'msedge',headless:true}),checks=[];
save('functional-verification.json',{passed:false,teacherPreviewOnly:true,plannedCases:cases,checks});
try{
 const c=await browser.newContext({storageState:process.env.MOODLE_STORAGE_STATE_PATH??'output/qa/live/moodle-storage-state.json',viewport:{width:1280,height:1100},locale:'he-IL'}),tab=await c.newPage();
 for(const slot of cases){
  await tab.goto(previews[slot],{waitUntil:'networkidle',timeout:90000});assert.equal(new URL(tab.url()).pathname,'/question/bank/previewquestion/preview.php');const q=tab.locator('.que');await q.waitFor({state:'visible'});
  const expected=load('after.json').questions.find(q=>q.slot===slot),html=value(expected.fields,'questiontext[text]');
  if(slot==='slot-202477'){
   const wanted=['זכרון','למעשה','בראשית','זכר','ליציאת','מצרים'];let selected=0;
   for(const word of await q.locator('span.selectable').all())if(wanted.includes(key(await word.innerText()))){await word.click();selected++;}
   assert.equal(selected,6);assert.equal(await q.locator('span.selectable[aria-checked=true]').count(),6);
  }else if(expected.type==='qtype_gapfill'){
   const words=[...plain(html).matchAll(/\[([^\]]+)\]/gu)].map(m=>m[1]),inputs=q.locator('input.droptarget');assert.equal(await inputs.count(),words.length);assert.equal(words.length,slot==='slot-202481'?10:5);
   for(const[i,word]of words.entries()){
    let option;for(const item of await q.locator('.answeroptions [draggable=true]').all())if((await item.innerText()).trim()===word){option=item;break;}
    assert.ok(option,`Draggable answer missing: ${word}`);await option.dragTo(inputs.nth(i));assert.equal((await inputs.nth(i).inputValue()).trim(),word);
   }
  }else if(expected.type==='qtype_match'){
   const selects=q.locator('select[name]');assert.equal(await selects.count(),4);
   for(let i=0;i<4;i++)await selects.nth(i).selectOption({label:value(expected.fields,`subanswers[${i}]`)});
  }else{
   assert.equal(await q.locator('input[type=radio]:not([value="-1"])').count(),3);const correct=expected.fields.find(f=>/^fraction\[\d+\]$/u.test(f.name)&&Number(f.value)===1),index=correct.name.match(/\d+/u)[0],answer=plain(value(expected.fields,`answer[${index}][text]`));
   const option=q.getByRole('radio',{name:answer,exact:true});assert.equal(await option.count(),1);await option.check();
  }
  await q.locator('[name$="_-submit"]').click();await tab.waitForLoadState('networkidle');assert.equal(new URL(tab.url()).pathname,'/question/bank/previewquestion/preview.php');
  const feedback=await q.innerText();assert.match(feedback,/תשובתכם נכונה/u);assert.doesNotMatch(feedback,/התשובה נכונה חלקית|לא נורא/u);
  const screenshot=`functional/${slot}.png`;fs.mkdirSync(path.dirname(path.join(root,screenshot)),{recursive:true});await q.screenshot({path:path.join(root,screenshot)});
  checks.push({slot,teacherBankPreview:true,realSelectionOrDrag:true,correctAnswerAccepted:true,screenshot});save('functional-verification.json',{passed:false,teacherPreviewOnly:true,plannedCases:cases,checks});console.log(JSON.stringify({slot,correctAnswerAccepted:true}));
 }
 save('functional-verification.json',{passed:true,teacherPreviewOnly:true,studentAttemptsSubmitted:0,checks});
}finally{await browser.close();}
