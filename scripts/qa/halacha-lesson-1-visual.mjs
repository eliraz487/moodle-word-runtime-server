import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import {root,load,save,origin,cmid} from './halacha-lesson-1-review.mjs';

const stage=process.argv[2]??'after',width=Number(process.env.HALACHA_VIEWPORT_WIDTH??1440);
assert.ok(['before','after'].includes(stage));
const focus=(process.env.HALACHA_FOCUS_PAGES??'').split(',').filter(Boolean).map(Number);
const report=focus.length&&fs.existsSync(path.join(root,`${stage}-visual-${width}.json`))?load(`${stage}-visual-${width}.json`):[];
const browser=await chromium.launch({channel:'msedge',headless:true});
try{
 const context=await browser.newContext({storageState:process.env.MOODLE_STORAGE_STATE_PATH??'output/qa/live/moodle-storage-state.json',viewport:{width,height:1050},locale:'he-IL'}),tab=await context.newPage();
 await tab.goto(`${origin}/mod/moeworksheets/view.php?id=${cmid}`,{waitUntil:'networkidle',timeout:90000});
 const folder=path.join(root,`${stage}-visual-${width}`);fs.mkdirSync(folder,{recursive:true});
 await tab.screenshot({path:path.join(folder,'intro.png'),fullPage:true});save(`${stage}-view.json`,{html:await tab.content()});
 const continuation=tab.getByRole('button',{name:'המשך בצפיה המוקדמת האחרונה',exact:true});
 if(await continuation.count()){await continuation.click();await tab.waitForLoadState('domcontentloaded');await tab.getByRole('button',{name:'צפיה־מקדימה חדשה',exact:true}).click();}
 else await tab.getByRole('button',{name:'תצוגה מקדימה',exact:true}).click();
 await tab.waitForURL('**/mod/moeworksheets/attempt.php?**',{timeout:60000});assert.ok(await tab.getByRole('button',{name:'צפיה־מקדימה חדשה',exact:true}).count());
 const base=new URL(tab.url());
 for(const con of load(`${stage}.json`).connections){
  if(focus.length&&!focus.includes(con.page))continue;
  const url=new URL(base);url.searchParams.set('page',String(con.page-1));await tab.goto(url.href,{waitUntil:'networkidle',timeout:90000});await tab.evaluate(()=>document.fonts.ready);
  const metrics=await tab.evaluate(()=>({viewport:innerWidth,documentWidth:document.documentElement.scrollWidth,contentText:document.querySelector('#additional_content')?.innerText??'',contentHtml:document.querySelector('#additional_content')?.innerHTML??'',
   questions:[...document.querySelectorAll('.que')].map(q=>({id:q.id,type:q.className,text:q.querySelector('.qtext')?.innerText,html:q.querySelector('.qtext')?.innerHTML,introduction:q.querySelector('.introduction')?.innerText,width:q.clientWidth,scrollWidth:q.scrollWidth,
    inputs:[...q.querySelectorAll('input[type=text],textarea')].map(e=>({name:e.name,width:e.clientWidth,height:e.clientHeight,rows:e.rows})),filePicker:q.querySelector('.attachments')?.outerHTML})),
   images:[...document.querySelectorAll('#region-main img')].map(e=>({alt:e.alt,src:e.src.startsWith('data:')?'data-image':e.src,loaded:e.naturalWidth>0})),
   iframes:[...document.querySelectorAll('#region-main iframe')].map(e=>({src:e.src,width:e.clientWidth,height:e.clientHeight})),
   scrollPanes:[...document.querySelectorAll('#region-main *')].filter(e=>e.clientHeight>150&&e.scrollHeight>e.clientHeight+100&&/auto|scroll/u.test(getComputedStyle(e).overflowY)).map(e=>({id:e.id,class:e.className,height:e.clientHeight,scrollHeight:e.scrollHeight}))
  }));
  const editors=[];
  for(const q of await tab.locator('.que').all())for(const iframe of await q.locator('.tox-edit-area iframe').all()){
   const frame=await(await iframe.elementHandle()).contentFrame();if(frame)editors.push({qid:await q.getAttribute('id'),...await frame.evaluate(()=>({height:innerHeight,bodyHeight:document.body.scrollHeight,text:document.body.innerText}))});
  }
  const file=`${stage}-visual-${width}/page-${con.page}.png`;await tab.screenshot({path:path.join(root,file),fullPage:true,animations:'disabled'});
  await tab.evaluate(()=>{for(const e of document.querySelectorAll('#region-main *'))if(e.clientHeight>150&&e.scrollHeight>e.clientHeight+100&&/auto|scroll/u.test(getComputedStyle(e).overflowY))e.scrollTop=e.scrollHeight;});
  await tab.screenshot({path:path.join(folder,`page-${con.page}-bottom.png`),fullPage:true,animations:'disabled'});
  const prior=report.findIndex(p=>p.page===con.page);if(prior>=0)report.splice(prior,1);
  report.push({page:con.page,...metrics,editors,screenshot:file});save(`${stage}-visual-${width}.json`,report);
  console.log(JSON.stringify({stage,page:con.page,questions:metrics.questions.length,overflow:metrics.questions.filter(q=>q.scrollWidth>q.width+4).length,badImages:metrics.images.filter(i=>!i.loaded).length}));
 }
}finally{await browser.close();}
