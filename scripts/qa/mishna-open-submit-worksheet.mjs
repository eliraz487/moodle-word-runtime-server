import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
import {origin,value} from './mishna-cross-unit-review.mjs';
import {textOf} from './mishna-cross-unit-format.mjs';
import {read,save,root} from './mishna-open-submit.mjs';

const targets=[],units=new Set();
for(const job of read('plan.json')){
 const m=read(`before/module-${job.cmid}.json`),q=m.questions.find(q=>q.slot===job.slot);
 if(units.has(m.sectionId)||job.mode!=='words'||value(q.fields,'responseformat')!=='plain'||value(q.fields,'responsetemplate[text]'))continue;
 assert.ok(read('receipts.json').some(r=>r.cmid===job.cmid&&r.oldSlot===job.slot&&r.complete));units.add(m.sectionId);targets.push({job,m,q});
}
assert.equal(targets.length,5);const browser=await chromium.launch({headless:true}),context=await browser.newContext({storageState:process.env.MOODLE_STORAGE_STATE_PATH??'output/qa/live/moodle-storage-state.json',viewport:{width:1440,height:1080},locale:'he-IL'}),page=await context.newPage(),results=[];
const key=s=>s.replace(/\s+/gu,'').trim();fs.mkdirSync(path.join(root,'worksheet-preview'),{recursive:true});
try{
 for(const {job,m,q}of targets){
  await page.goto(`${origin}/mod/moeworksheets/view.php?id=${job.cmid}`,{waitUntil:'domcontentloaded',timeout:60000});
  const previous=page.getByRole('button',{name:'המשך בצפיה המוקדמת האחרונה',exact:true});
  if(await previous.count()){await previous.click();await page.waitForLoadState('domcontentloaded');await page.getByRole('button',{name:'צפיה־מקדימה חדשה',exact:true}).click();}
  else await page.getByRole('button',{name:'תצוגה מקדימה',exact:true}).click();
  await page.waitForURL('**/mod/moeworksheets/attempt.php?**',{timeout:60000});assert.ok(await page.getByRole('button',{name:'צפיה־מקדימה חדשה',exact:true}).count(),'Teacher worksheet preview only');
  const url=new URL(page.url());url.searchParams.set('page',String(q.page-1));await page.goto(url.href,{waitUntil:'domcontentloaded',timeout:60000});await page.locator('#region-main .que.essayautograde').first().waitFor();
  const expected=m.questions.filter(s=>s.page===q.page&&/^qtype_essay(?:autograde)?$/u.test(s.type)).length,actual=await page.locator('#region-main .que.essayautograde').count();assert.equal(actual,expected);assert.equal(await page.locator('#region-main .que.essayautograde [name$="_-submit"]').count(),expected,'Every open question on the worksheet page needs its own button');
  const questionNodes=page.locator('#region-main .que.essayautograde');let match;
  for(const candidate of await questionNodes.all()){if(key(await candidate.locator('.qtext').innerText())===key(textOf(value(q.fields,'questiontext[text]')))){match=candidate;break;}}
  assert.ok(match,'Original question text must still be present on its original page');const id=await match.getAttribute('id'),stable=page.locator(`[id="${id}"]`);
  await stable.locator('textarea[name$="_answer"]').fill('זוהי תשובה קצרה לבדיקה בלבד');await stable.locator('[name$="_-submit"]').click();
  await stable.locator('.outcome').filter({hasText:'הוגש'}).waitFor({timeout:30000});
  const result={cmid:job.cmid,unit:m.unit,page:q.page,openQuestions:actual,submitButtons:expected,submittedOnWorksheet:true,acknowledged:true,teacherPreview:true};
  await stable.screenshot({path:path.join(root,'worksheet-preview',`${job.cmid}-submitted.png`)});results.push(result);save('worksheet-preview.json',results);console.log(JSON.stringify(result));
  await page.getByRole('button',{name:'צפיה־מקדימה חדשה',exact:true}).click();await page.waitForLoadState('domcontentloaded');
 }
}catch(error){console.error(JSON.stringify({error:error.name,message:error.message.split('\n')[0]}));process.exitCode=1;}finally{await context.close();await browser.close();}
