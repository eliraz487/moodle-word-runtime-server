import fs from 'node:fs';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {JSDOM} from 'jsdom';
import {approvedHalachaAnswerKeys} from './halachah-approved-answer-keys.mjs';

const base='output/qa/live/halacha-transfer-2026-10-19',origin=process.env.MOODLE_ORIGIN;
assert.equal(origin,'https://artzi.lms.education.gov.il');
const applied=JSON.parse(fs.readFileSync(`${base}/approved-answer-keys-applied.json`));
const browser=await chromium.launch({channel:'chrome',headless:true}),results=[];
const context=await browser.newContext({storageState:process.env.MOODLE_STORAGE_STATE_PATH,viewport:{width:1440,height:1000}});
try{
 for(const key of approvedHalachaAnswerKeys){
  const target=applied.find(r=>r.cmid===key.cmid);assert.ok(target);assert.equal(target.status,'verified');
  const response=await context.request.get(`${origin}/mod/moeworksheets/edit.php?cmid=${key.cmid}`);assert.ok(response.ok());
  const dom=new JSDOM(await response.text(),{url:response.url()}),preview=dom.window.document.querySelector(`#slot-${target.slotId} a[href*='preview.php']`)?.href;
  assert.ok(preview);assert.equal(new URL(preview).origin,origin);dom.window.close();
  for(const correct of [true,false]){
   const page=await context.newPage();
   try{
    await page.goto(preview,{waitUntil:'domcontentloaded'});
    const answers=await page.locator('.que .answer input[type=radio]').evaluateAll(inputs=>inputs.map(input=>({id:input.id,text:document.getElementById(input.getAttribute('aria-labelledby'))?.textContent.replace(/\s+/gu,' ').trim()})));
    assert.deepEqual(answers.map(a=>a.text).sort(),[...key.options].sort());
    const text=key.options[correct?key.correctOptionIndexes[0]:key.options.findIndex((_,i)=>!key.correctOptionIndexes.includes(i))];
    const answer=answers.find(a=>a.text===text);assert.ok(answer);
    await page.locator(`[id="${answer.id}"]`).check();
    await page.locator('[type=submit][name$="_-submit"]').click();
    if(!correct)await page.locator('[type=submit][name=finish]').click();
    await page.locator(correct?'.que.correct':'.que.incorrect').waitFor();
    const metrics=await page.locator('.que').evaluate(q=>({state:q.querySelector('.state')?.textContent.trim(),classes:q.className,overflow:document.documentElement.scrollWidth>innerWidth}));
    assert.equal(metrics.overflow,false);
    const path=`${base}/${key.unit}/live/lesson-${key.lesson}.approved-key-${correct?'correct':'incorrect'}`;
    await page.screenshot({path:`${path}.png`,fullPage:true});fs.writeFileSync(`${path}.html`,await page.content());
    results.push({cmid:key.cmid,questionId:target.questionId,selected:text,expectedCorrect:correct,...metrics});console.log(JSON.stringify(results.at(-1)));
   }catch(error){fs.writeFileSync(`${base}/${key.unit}/live/lesson-${key.lesson}.approved-key-grading-error.html`,await page.content());throw error;}finally{await page.close();}
  }
 }
 fs.writeFileSync(`${base}/approved-answer-keys-grading-qa.json`,JSON.stringify(results,null,2));
}finally{await context.close();await browser.close();}
