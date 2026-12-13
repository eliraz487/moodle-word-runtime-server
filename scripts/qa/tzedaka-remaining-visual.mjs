import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {chromium} from 'playwright';
import {root,read,save} from './tzedaka-remaining-deck.mjs';
import {origin} from './mishna-cross-unit-review.mjs';

const width=Number(process.env.TZEDAKA_VISUAL_WIDTH??1440),only=(process.env.TZEDAKA_VISUAL_PAGES??'').split(',').filter(Boolean);
const browser=await chromium.launch({headless:true}),context=await browser.newContext({storageState:'output/qa/live/moodle-storage-state.json',viewport:{width,height:1080},locale:'he-IL'}),page=await context.newPage();
const filename=`visual-${width}.json`,results=fs.existsSync(path.join(root,filename))?read(filename):[];
try{
 for(const cmid of [1847723,1847726,1847730,1847736,1847741,1847745]){
  const baseline=read(`before/module-${cmid}.json`),split=cmid===1847745&&fs.existsSync(path.join(root,'page-split-verification.json')),count=Math.max(...baseline.slots.map(q=>q.page))+Number(split);
  const pages=Array.from({length:count},(_,i)=>i+1).filter(p=>!only.length||only.includes(`${cmid}:${p}`)).filter(p=>!results.some(r=>r.cmid===cmid&&r.page===p));if(!pages.length)continue;
  await page.goto(`${origin}/mod/moeworksheets/view.php?id=${cmid}`,{waitUntil:'domcontentloaded',timeout:60000});
  const previous=page.getByRole('button',{name:'המשך בצפיה המוקדמת האחרונה',exact:true});
  if(await previous.count()){await previous.click();await page.waitForLoadState('domcontentloaded');await page.getByRole('button',{name:'צפיה־מקדימה חדשה',exact:true}).click();}
  else await page.getByRole('button',{name:'תצוגה מקדימה',exact:true}).click();
  await page.waitForURL('**/mod/moeworksheets/attempt.php?**',{timeout:60000});assert.ok(await page.getByRole('button',{name:'צפיה־מקדימה חדשה',exact:true}).count(),'Never run student attempts');const base=page.url();
  for(const n of pages){
   const url=new URL(base);url.searchParams.set('page',String(n-1));await page.goto(url.href,{waitUntil:'domcontentloaded',timeout:60000});await page.locator('#region-main .que').first().waitFor({timeout:30000});
   await page.evaluate(()=>Promise.race([document.fonts.ready,new Promise(r=>setTimeout(r,4000))]));
   await page.waitForFunction(()=>[...document.querySelectorAll('.tox-tinymce')].every(e=>e.querySelector('.tox-edit-area iframe')?.contentDocument?.body&&e.querySelectorAll('button[aria-label]').length>10),{},{timeout:20000}).catch(()=>{});
   const metrics=await page.evaluate(async()=>{
    const region=document.querySelector('#region-main'),images=[...region.querySelectorAll('.qtext img,#additional_content img')];await Promise.race([Promise.all(images.map(i=>i.decode().catch(()=>{}))),new Promise(r=>setTimeout(r,10000))]);
    const visible=e=>e.getBoundingClientRect().width>0&&getComputedStyle(e).visibility!=='hidden';
    return{viewport:innerWidth,documentWidth:document.documentElement.scrollWidth,questions:[...region.querySelectorAll('.que')].map(q=>({id:q.id,type:q.className,text:q.querySelector('.qtext')?.innerText,buttons:q.querySelectorAll('[name$="_-submit"]:not([disabled])').length,attachments:q.querySelectorAll('[name$="_attachments"] .filemanager').length})),contentText:region.querySelector('#additional_content')?.innerText??'',
     headings:[...region.querySelectorAll('.word-toshba-segment-title,.word-toshba-page-title,.word-toshba-section-title')].map(e=>({text:e.textContent.trim(),size:getComputedStyle(e).fontSize})),
     brokenImages:images.filter(i=>visible(i)&&!i.naturalWidth).map(i=>({alt:i.alt,path:new URL(i.src,location.href).pathname})),
     overflow:[...region.querySelectorAll('.qtext,#additional_content')].filter(visible).filter(e=>e.scrollWidth>e.clientWidth+5).map(e=>({class:e.className,width:e.clientWidth,scrollWidth:e.scrollWidth})),
     frames:[...region.querySelectorAll('iframe')].map(e=>({title:e.title,path:new URL(e.src||'about:blank',location.href).pathname})),
    };
   });
   assert.ok(metrics.questions.length);assert.ok(metrics.documentWidth<=width+3,`Page overflow ${cmid}:${n}`);assert.equal(metrics.brokenImages.length,0,`Broken image ${cmid}:${n}`);assert.equal(metrics.overflow.length,0,`Clipped question/content ${cmid}:${n}`);
   const expectedSlots=baseline.slots.filter((q,i)=>{let page=q.page;if(split&&i>=baseline.slots.findIndex(q=>q.slot==='slot-190676'))page++;return page===n;});assert.equal(metrics.questions.length,expectedSlots.length,'Every question remains visible on the intended page');
   if(split&&n===7){assert.ok(!metrics.contentText.includes('נלמד את דבריו של הרב שמואל'));assert.ok(metrics.frames.some(f=>!f.path.startsWith('/lib/editor/')));}
   if(split&&n===8){assert.ok(metrics.contentText.includes('נלמד את דבריו של הרב שמואל'));assert.equal(expectedSlots.length,4);}
   const screenshot=`visual/${width}/${cmid}-page-${n}.png`;fs.mkdirSync(path.dirname(path.join(root,screenshot)),{recursive:true});await page.screenshot({path:path.join(root,screenshot),fullPage:true,animations:'disabled'});
   const result={cmid,page:n,...metrics,screenshot,teacherPreview:true,verifiedAt:new Date().toISOString()};results.push(result);save(filename,results);console.log(JSON.stringify({cmid,page:n,questions:metrics.questions.length,headings:metrics.headings.length,passed:true}));
  }
 }
}catch(e){console.error(JSON.stringify({error:e.name,message:e.message.split('\n')[0]}));process.exitCode=1;}finally{await context.close();await browser.close();}
