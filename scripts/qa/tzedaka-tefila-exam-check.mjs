import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { root,load,save,origin,plain } from './tzedaka-tefila-review.mjs';

const key=t=>String(t??'').normalize('NFKD').replace(/[\u0591-\u05c7]/gu,'').replace(/[^\p{L}\p{N}]/gu,'');
const browser=await chromium.launch({channel:'msedge',headless:true});
const report=[];
try{
  const context=await browser.newContext({storageState:process.env.MOODLE_STORAGE_STATE_PATH??'output/qa/live/moodle-storage-state.json',viewport:{width:1280,height:1050},locale:'he-IL'});
  const tab=await context.newPage();
  for(const state of load('exams/ledger.json')){
    assert.ok(state.complete);const plan=load('exam-plan.json').find(p=>p.unit===state.unit&&p.lesson===state.lesson);
    await tab.goto(`${origin}/mod/quiz/view.php?id=${state.cmid}`,{waitUntil:'networkidle',timeout:90000});
    const preview=tab.getByRole('button',{name:'תצוגה מקדימה',exact:true});
    if(await preview.count())await preview.click();else{
      await tab.getByRole('button',{name:/המשך.*מוקדמת/}).click();
    }
    await tab.waitForURL('**/mod/quiz/attempt.php?**',{timeout:60000});
    await tab.waitForLoadState('networkidle');
    assert.ok(await tab.locator('form[action*="/mod/quiz/startattempt.php"] input[name="forcenew"][value="1"]').count(),'Teacher preview only');
    const u=new URL(tab.url());u.searchParams.set('showall','1');await tab.goto(u.href,{waitUntil:'networkidle',timeout:90000});await tab.evaluate(()=>document.fonts.ready);
    const metrics=await tab.evaluate(()=>({questions:[...document.querySelectorAll('.que')].map(e=>({text:e.querySelector('.qtext')?.innerText,width:e.clientWidth,scrollWidth:e.scrollWidth})),viewport:innerWidth,documentWidth:document.documentElement.scrollWidth,images:[...document.querySelectorAll('#region-main img')].map(e=>({alt:e.alt,loaded:e.naturalWidth>0}))}));
    assert.equal(metrics.questions.length,plan.questions.length);
    for(const [i,q]of plan.questions.entries())assert.equal(key(metrics.questions[i].text),key(plain(q.html)),`Native exam question differs: ${state.unit}/${state.lesson}/${i}`);
    assert.ok(metrics.questions.every(q=>q.scrollWidth<=q.width+3));assert.ok(metrics.images.every(e=>e.loaded));
    const screenshot=`exams/preview-${state.unit}-${state.lesson}.png`;fs.mkdirSync(path.dirname(path.join(root,screenshot)),{recursive:true});await tab.screenshot({path:path.join(root,screenshot),fullPage:true,animations:'disabled'});
    report.push({unit:state.unit,lesson:state.lesson,cmid:state.cmid,name:state.name,questions:metrics.questions.length,marks:plan.questions.map(q=>Number(q.mark)),nativePromptEquality:true,teacherPreview:true,screenshot,...metrics});save('exams/preview-verification.json',report);
    console.log(JSON.stringify({unit:state.unit,lesson:state.lesson,quiz:state.cmid,questions:metrics.questions.length,passed:true}));
  }
}finally{await browser.close();}
