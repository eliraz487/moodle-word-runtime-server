import assert from 'node:assert/strict';
import path from 'node:path';
import {chromium} from 'playwright';
import {read,save,root,origin,value} from './mishna-cross-unit-review.mjs';
import {textOf} from './mishna-cross-unit-format.mjs';

const cmid=1852736,baseline=read(`before/module-${cmid}.json`),source=baseline.questions.find(q=>q.page===1&&q.type==='qtype_essay'&&value(q.fields,'responseformat')==='plain');
assert.ok(source&&!baseline.protected);const sample='תשובת בדיקה לשמירה עבור המורה';
const b=await chromium.launch({channel:'chrome',headless:true});
try{
 const context=await b.newContext({storageState:process.env.MOODLE_STORAGE_STATE_PATH??'output/qa/live/moodle-storage-state.json',viewport:{width:1440,height:1000}}),p=await context.newPage();
 context.setDefaultNavigationTimeout(60000);context.setDefaultTimeout(60000);
 await p.goto(`${origin}/mod/moeworksheets/view.php?id=${cmid}`,{waitUntil:'domcontentloaded'});
 const cont=p.getByRole('button',{name:'המשך בצפיה המוקדמת האחרונה',exact:true});
 if(await cont.count()){await cont.click();await p.getByRole('button',{name:'צפיה־מקדימה חדשה',exact:true}).click();}else await p.getByRole('button',{name:'תצוגה מקדימה',exact:true}).click();
 await p.waitForURL('**/mod/moeworksheets/attempt.php?**');assert.ok(await p.getByRole('button',{name:'צפיה־מקדימה חדשה',exact:true}).count());
 const first=new URL(p.url());first.searchParams.set('page','0');await p.goto(first.href,{waitUntil:'networkidle'});
 const find=async()=>{for(const q of await p.locator('#region-main .que').all())if((await q.locator('.qtext').innerText()).replace(/\s+/gu,' ').includes(textOf(value(source.fields,'questiontext[text]'))))return q;throw new Error('Manual question missing');};
 const q=await find();await q.locator('textarea[name$="_answer"]').fill(sample);
 await p.locator('#navigation a.next-page').click();await p.waitForURL(url=>url.pathname==='/mod/moeworksheets/attempt.php'&&url.searchParams.get('page')==='1');await p.waitForLoadState('networkidle');
 await p.goto(first.href,{waitUntil:'networkidle'});const returned=await find(),response=await returned.locator('textarea[name$="_answer"]').inputValue();assert.equal(response,sample);
 save('manual-response-persistence.json',{cmid,slot:source.slot,teacherPreviewOnly:true,words:sample.split(' ').length,persistedAcrossPages:true,submitButtons:await returned.locator('[name$="-submit"]').count(),questionClass:await returned.getAttribute('class')});
 await p.screenshot({path:path.join(root,'manual-response-persistence.png'),fullPage:true});
 const last=new URL(first);last.searchParams.set('page',String(Math.max(...baseline.questions.map(q=>q.page))-1));await p.goto(last.href,{waitUntil:'networkidle'});
 save('manual-response-last-page-controls.json',await p.locator('button,input[type=submit],#navigation a').evaluateAll(elements=>elements.filter(e=>e.getBoundingClientRect().width>0).map(e=>({tag:e.tagName,name:e.getAttribute('name'),text:e.textContent.trim()||e.getAttribute('value'),title:e.getAttribute('title')}))));
 console.log(JSON.stringify({cmid,persistedAcrossPages:true}));
}finally{await b.close();}
